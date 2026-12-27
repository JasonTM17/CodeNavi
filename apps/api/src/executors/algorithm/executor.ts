import {
    checkStructured,
    codecLimits,
    generateHarness,
    plain,
    projectCustomRunOutput,
    validateAlgorithmSpec,
} from '@codenavi/algorithm';
import type { AlgorithmRunOutput, AlgorithmSpec, Runtime, Verdict } from '@codenavi/algorithm';
import type { ExecutorRegistryPort } from '../../platform/contracts/ports.ts';
import { CasePlanRejectedError, prepareCasePlan } from './case-plan.ts';
import type { PreparedCasePlan } from './case-plan.ts';
import { registerAlgorithmExecutors as registerAlgorithmRuntime } from './registration.ts';
import type { AlgorithmPluginConfig } from './registration.ts';
import { SandboxCleanupUnconfirmedError, SandboxExecutionError } from './sandbox-contract.ts';
import type { ExecutionLimits, NativeSandboxPort, SandboxOutcome } from './sandbox-contract.ts';

export type { ExecutionLimits, NativeSandboxPort, SandboxOutcome } from './sandbox-contract.ts';
export { SandboxCleanupUnconfirmedError, SandboxExecutionError } from './sandbox-contract.ts';
export type { AttestationConfig } from './executor-attestation.ts';
export { validateRuntimeAttestation } from './executor-attestation.ts';
export { GoJudgeClient } from './gojudge-client.ts';
export { createDevLocalAlgorithmPort, DEV_ALGORITHM_DIGEST } from './dev-local-sandbox.ts';
export type { AlgorithmPluginConfig };

export interface AlgorithmJob {
    mode: 'stdin_stdout' | 'function' | 'class_sequence';
    runtimeId: Runtime;
    source: string;
    purpose?: 'run' | 'submit' | 'validate';
    execution: { algorithm: AlgorithmSpec; limits: ExecutionLimits } & (
        | {
              runKind?: 'samples';
              customInput?: never;
              testcases: Array<{ id: string | number; input: unknown; expected: unknown; hidden: boolean }>;
          }
        | { runKind: 'custom'; customInput: unknown; testcases?: never }
    );
}

export type ExecutionFailure = Exclude<Verdict, 'AC' | 'WA'>;
export interface CheckedAlgorithmResult {
    verdict: Verdict;
    reason: string;
    timeMs: number;
    memoryKiB: number;
    passed: number;
    total: number;
}
export interface CustomRunSuccess {
    verdict: null;
    executionStatus: 'completed';
    reasonCode: 'CUSTOM_RUN_COMPLETED';
    timeMs: number;
    memoryKiB: number;
    runOutput: AlgorithmRunOutput;
}
export interface CustomRunFailure {
    verdict: ExecutionFailure;
    executionStatus: 'failed';
    reasonCode: string;
    timeMs: number;
    memoryKiB: number;
}
export type AlgorithmResult = CheckedAlgorithmResult | CustomRunSuccess | CustomRunFailure;

const executionFailures: readonly string[] = ['CE', 'RE', 'TLE', 'MLE', 'OLE', 'SE'];

function validateLimits(value: ExecutionLimits): ExecutionLimits {
    if (!value || typeof value !== 'object') throw new Error('Missing server limits');
    const maxima: ExecutionLimits = {
        cpuMs: 60000,
        wallMs: 180000,
        memoryMb: 2048,
        pids: 128,
        outputBytes: 1048576,
        compileMs: 60000,
        maxSourceBytes: 262144,
    };
    for (const key of Object.keys(maxima) as (keyof ExecutionLimits)[]) {
        if (!Number.isSafeInteger(value[key]) || value[key] < 1 || value[key] > maxima[key]) {
            throw new Error('Invalid server execution limits');
        }
    }
    if (value.wallMs < value.cpuMs) throw new Error('Wall budget cannot be smaller than CPU budget');
    return { ...value };
}

export function createAlgorithmExecutor(port: NativeSandboxPort) {
    return async (job: AlgorithmJob, signal: AbortSignal): Promise<AlgorithmResult> => {
        const custom = job.execution?.runKind === 'custom';
        const metrics = { timeMs: 0, memoryKiB: 0 };
        let passed = 0;
        const total = job.execution?.testcases?.length || 0;
        const fail = (verdict: ExecutionFailure, reasonCode: string): AlgorithmResult =>
            custom
                ? { ...metrics, verdict, executionStatus: 'failed', reasonCode }
                : { ...metrics, verdict, reason: reasonCode, passed, total };
        if (
            !(['compileIsolation', 'runIsolation', 'cancellationSafe', 'completeLimits'] as const).every(
                (key) => port.capabilities[key] === true,
            )
        ) {
            return fail('SE', 'SANDBOX_CAPABILITY_UNVERIFIED');
        }
        if (custom && port.capabilities.customRunVerified !== true) {
            return fail('SE', 'CUSTOM_RUN_CAPABILITY_UNVERIFIED');
        }
        let compiled: unknown;
        let initialized = false;
        try {
            plain(job.execution);
            const spec = validateAlgorithmSpec(job.execution.algorithm);
            if (spec.mode !== job.mode) throw new Error('Mode and contract differ');
            const limits = validateLimits(job.execution.limits);
            if (Buffer.byteLength(job.source) > limits.maxSourceBytes) return fail('CE', 'SOURCE_LIMIT');
            let plan: PreparedCasePlan;
            try {
                plan = prepareCasePlan(spec, job.execution, job.purpose);
            } catch (error) {
                if (error instanceof CasePlanRejectedError) return fail('SE', error.code);
                throw error;
            }
            signal.throwIfAborted();
            compiled = await port.compile(generateHarness(spec, job.runtimeId, job.source), limits, signal);
            initialized = true;
            const account = (actual: SandboxOutcome) => {
                if (
                    !Number.isFinite(actual.timeMs) ||
                    actual.timeMs < 0 ||
                    !Number.isFinite(actual.memoryKiB) ||
                    actual.memoryKiB < 0
                ) {
                    throw new Error('Invalid resource accounting');
                }
                metrics.timeMs += actual.timeMs;
                metrics.memoryKiB = Math.max(metrics.memoryKiB, actual.memoryKiB);
            };
            if (plan.kind === 'custom') {
                const actual = await port.run(compiled, plan.encodedInput, limits, signal);
                signal.throwIfAborted();
                account(actual);
                if (actual.verdict !== 'OK') {
                    const v = executionFailures.includes(actual.verdict) ? actual.verdict : 'SE';
                    return fail(v as ExecutionFailure, `SANDBOX_${v}`);
                }
                const stdoutMax =
                    spec.mode === 'stdin_stdout'
                        ? Math.min(limits.outputBytes, codecLimits(spec.limits).maxBytes)
                        : limits.outputBytes;
                if (
                    Buffer.byteLength(actual.stdout) > stdoutMax ||
                    (actual.actual !== undefined &&
                        Buffer.byteLength(actual.actual) > Math.min(limits.outputBytes, codecLimits(spec.limits).maxBytes))
                ) {
                    return fail('OLE', 'OUTPUT_LIMIT');
                }
                try {
                    const runOutput = projectCustomRunOutput(spec, plan.customInput, actual);
                    return {
                        ...metrics,
                        verdict: null,
                        executionStatus: 'completed',
                        reasonCode: 'CUSTOM_RUN_COMPLETED',
                        runOutput,
                    };
                } catch {
                    return fail('RE', 'INVALID_CUSTOM_RESULT');
                }
            }
            for (const testcase of plan.cases) {
                signal.throwIfAborted();
                const actual = await port.run(compiled, testcase.encoded, limits, signal);
                signal.throwIfAborted();
                account(actual);
                if (actual.verdict !== 'OK') {
                    const v = executionFailures.includes(actual.verdict) ? actual.verdict : 'SE';
                    return fail(v as ExecutionFailure, `SANDBOX_${v}`);
                }
                const bytes = spec.mode === 'stdin_stdout' ? actual.stdout : actual.actual;
                if (bytes === undefined) {
                    return { ...metrics, verdict: 'WA', reason: 'MISSING_RESULT', passed, total };
                }
                if (Buffer.byteLength(bytes) > limits.outputBytes) return fail('OLE', 'OUTPUT_LIMIT');
                const check = checkStructured(spec, testcase.input, bytes, testcase.expected);
                if (check.verdict !== 'AC') return { ...metrics, ...check, passed, total };
                passed++;
            }
            return { ...metrics, verdict: 'AC', reason: 'ALL_TESTS_MATCH', passed, total };
        } catch (error) {
            if ((error as { cleanupPending?: boolean })?.cleanupPending === true) throw error;
            if (signal.aborted) throw signal.reason || new Error('Attempt canceled');
            const verdict =
                error instanceof SandboxExecutionError && executionFailures.includes(error.verdict)
                    ? (error.verdict as ExecutionFailure)
                    : 'SE';
            return fail(verdict, error instanceof SandboxExecutionError ? `SANDBOX_${verdict}` : 'EXECUTION_SYSTEM_ERROR');
        } finally {
            if (initialized) {
                try {
                    await port.dispose(compiled);
                } catch (error) {
                    throw new SandboxCleanupUnconfirmedError('Sandbox artifact cleanup was not confirmed', error);
                }
            }
        }
    };
}

export async function registerAlgorithmExecutors(
    service: ExecutorRegistryPort,
    config: AlgorithmPluginConfig = {},
): Promise<() => Promise<void>> {
    return registerAlgorithmRuntime(service, createAlgorithmExecutor, config);
}
