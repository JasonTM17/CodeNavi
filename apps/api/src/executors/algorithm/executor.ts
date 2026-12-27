import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import {
    checkStructured,
    codecLimits,
    generateHarness,
    plain,
    projectCustomRunOutput,
    stringifyWire,
    validateAlgorithmSpec,
    validateCustomInput,
    validateInput,
} from '@codenavi/algorithm';
import type { AlgorithmRunOutput, AlgorithmSpec, Runtime, Verdict } from '@codenavi/algorithm';
import type { ExecutorRegistryPort } from '../../platform/contracts/ports.ts';
import { createDevLocalAlgorithmPort, DEV_ALGORITHM_DIGEST } from './dev-local-sandbox.ts';
import { validateRuntimeAttestation } from './executor-attestation.ts';
import { GoJudgeClient } from './gojudge-client.ts';
import { SandboxCleanupUnconfirmedError, SandboxExecutionError } from './sandbox-contract.ts';
import type { ExecutionLimits, NativeSandboxPort, SandboxOutcome } from './sandbox-contract.ts';

const require = createRequire(import.meta.url);
// Registration is derived from the versioned contracts table, never from a
// literal RUNTIMES x modes product: a future stdin/stdout-only runtime gets
// exactly the modes the table declares.
const { algorithmModeRuntimePairs } = require('../../../../../packages/contracts/index.cjs') as {
    algorithmModeRuntimePairs(): ReadonlyArray<{ readonly mode: 'stdin_stdout' | 'function' | 'class_sequence'; readonly runtime: Runtime }>;
};

export type { ExecutionLimits, NativeSandboxPort, SandboxOutcome } from './sandbox-contract.ts';
export { SandboxCleanupUnconfirmedError, SandboxExecutionError } from './sandbox-contract.ts';
export type { AttestationConfig } from './executor-attestation.ts';
export { validateRuntimeAttestation } from './executor-attestation.ts';
export { GoJudgeClient } from './gojudge-client.ts';
export { createDevLocalAlgorithmPort, DEV_ALGORITHM_DIGEST } from './dev-local-sandbox.ts';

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
            const encodeInput = (input: unknown): string => {
                const encoded =
                    typeof input === 'string' && spec.mode === 'stdin_stdout'
                        ? input
                        : stringifyWire(input, spec.limits);
                if (Buffer.byteLength(encoded) > codecLimits(spec.limits).maxBytes) {
                    throw new Error('Input exceeds contract budget');
                }
                return encoded;
            };
            let customInput: unknown;
            let cases: Array<{ input: unknown; expected: unknown; encoded: string }> = [];
            if (job.execution.runKind === 'custom') {
                if (
                    job.purpose !== 'run' ||
                    !Object.hasOwn(job.execution, 'customInput') ||
                    Object.keys(job.execution).some(
                        (key) => !['algorithm', 'limits', 'runKind', 'customInput'].includes(key),
                    )
                ) {
                    return fail('SE', 'INVALID_CUSTOM_RUN_JOB');
                }
                try {
                    customInput = validateCustomInput(spec, job.execution.customInput);
                } catch {
                    return fail('SE', 'INVALID_CUSTOM_INPUT');
                }
            } else {
                if (
                    Object.hasOwn(job.execution, 'customInput') ||
                    ![undefined, 'samples'].includes(job.execution.runKind)
                ) {
                    throw new Error('Unexpected custom input or run kind');
                }
                if (
                    !Array.isArray(job.execution.testcases) ||
                    !job.execution.testcases.length ||
                    job.execution.testcases.length > 10000
                ) {
                    throw new Error('Invalid testcase count');
                }
                cases = job.execution.testcases.map((c) => ({
                    ...c,
                    encoded: encodeInput(validateInput(spec, c.input)),
                }));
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
            if (custom) {
                const actual = await port.run(compiled, encodeInput(customInput), limits, signal);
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
                    const runOutput = projectCustomRunOutput(spec, customInput, actual);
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
            for (const testcase of cases) {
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

export interface AlgorithmPluginConfig {
    enabled?: boolean;
    endpoint?: string;
    attestationFile?: string;
    evidenceSha256?: string;
    sourceCommit?: string;
    runtimeImageDigest?: string;
    devLocal?: boolean;
}

export async function registerAlgorithmExecutors(
    service: ExecutorRegistryPort,
    config: AlgorithmPluginConfig = {},
): Promise<() => Promise<void>> {
    if (config.enabled) {
        if (!config.attestationFile || !config.endpoint || !config.evidenceSha256 || !config.sourceCommit || !config.runtimeImageDigest) {
            throw new Error('Algorithm runtime attestation and endpoint are required');
        }
        const evidence = validateRuntimeAttestation(readFileSync(config.attestationFile), {
            evidenceSha256: config.evidenceSha256,
            sourceCommit: config.sourceCommit,
            runtimeImageDigest: config.runtimeImageDigest,
        });
        const dispose: Array<() => void | Promise<void>> = [];
        const unregister = () => {
            for (const remove of dispose.splice(0)) void remove();
        };
        const sandbox = new GoJudgeClient(config.endpoint, unregister);
        const observed = await sandbox.inspect();
        if (
            observed.buildVersion !== evidence.sandbox.buildVersion ||
            observed.cgroupType !== evidence.sandbox.cgroupType
        ) {
            throw new Error('Live sandbox differs from certified sandbox');
        }
        const execute = createAlgorithmExecutor(
            sandbox.port({
                cancellationVerified: true,
                resourceLimitsVerified: true,
                customRunVerified: evidence.customRunVerified,
            }),
        );
        for (const pair of algorithmModeRuntimePairs()) {
            dispose.push(
                await service.registerExecutor(pair.mode, pair.runtime, {
                    execute,
                    version: 'codenavi-harness/1',
                    runtimeDigest: config.runtimeImageDigest,
                    verified: true,
                    cancellationSafe: true,
                    customRunVerified: evidence.customRunVerified,
                    evidenceRef: config.evidenceSha256,
                }),
            );
        }
        return async () => {
            unregister();
            await sandbox.close();
        };
    }

    if (config.devLocal && process.env.CODENAVI_DEV_LOCAL === '1') {
        const execute = createAlgorithmExecutor(createDevLocalAlgorithmPort());
        const dispose: Array<() => void | Promise<void>> = [];
        for (const runtimeId of ['javascript', 'python'] as const) {
            for (const mode of ['stdin_stdout', 'function', 'class_sequence']) {
                dispose.push(
                    await service.registerExecutor(mode, runtimeId, {
                        execute,
                        version: 'codenavi-dev-local/1',
                        runtimeDigest: DEV_ALGORITHM_DIGEST,
                        verified: true,
                        cancellationSafe: true,
                        customRunVerified: true,
                        evidenceRef: 'dev-local:unsandboxed',
                    }),
                );
            }
        }
        return async () => {
            for (const remove of dispose.splice(0)) await remove();
        };
    }

    return async () => {};
}
