import type { DesignPatternPhasePreview, Purpose, Verdict } from '@codenavi/contracts';
import { buildPatternHarness, parseHarnessOutput } from './harness.ts';
import { GoJudgePatternClient } from './gojudge-client.ts';
import { createLocalPatternPort } from './local-port.ts';
import { buildSanitizedPreview } from './preview.ts';
import { PatternSandboxCleanupError, PatternSandboxExecutionError } from './sandbox-errors.ts';
import { analyzeDesignPatternStructure } from './structural-analyzer.ts';
import type {
    DesignPatternExecutionResult,
    DesignPatternJob,
    DesignPatternSpec,
    ExecutionLimits,
    PatternRuntime,
    PatternSandboxPort,
} from './types.ts';
import { PATTERN_RUNTIMES } from './types.ts';

export { GoJudgePatternClient } from './gojudge-client.ts';
export { createLocalPatternPort } from './local-port.ts';
export { PatternSandboxCleanupError, PatternSandboxExecutionError } from './sandbox-errors.ts';

function skippedPhase(reasonCode: string, totalCount: number): DesignPatternPhasePreview {
    return { passed: false, passedCount: 0, totalCount: Math.max(1, totalCount || 1), reasonCode };
}

function skippedPhasesFor(spec: DesignPatternSpec, purpose: Purpose, reasonCode: string) {
    return {
        phaseA: skippedPhase(reasonCode, spec.phases.phaseA.totalCount),
        phaseB: skippedPhase(reasonCode, spec.phases.phaseB.totalCount),
        ...(purpose !== 'run' && spec.phases.phaseC
            ? { phaseC: skippedPhase(reasonCode, spec.phases.phaseC.totalCount) }
            : {}),
    };
}

function validateLimits(value: ExecutionLimits): ExecutionLimits {
    if (!value || typeof value !== 'object') throw new Error('Missing execution limits');
    const maxima: ExecutionLimits = {
        cpuMs: 60000,
        wallMs: 180000,
        memoryMb: 2048,
        pids: 128,
        outputBytes: 4 * 1024 * 1024,
        compileMs: 60000,
        maxSourceBytes: 262144,
    };
    for (const key of Object.keys(maxima) as (keyof ExecutionLimits)[]) {
        if (!Number.isSafeInteger(value[key]) || value[key] < 1 || value[key] > maxima[key]) {
            throw new Error(`Invalid execution limit: ${key}`);
        }
    }
    if (value.wallMs < value.cpuMs) throw new Error('wallMs cannot be smaller than cpuMs');
    return { ...value };
}

export interface PatternExecutorOptions {
    port?: PatternSandboxPort;
    goJudgeUrl?: string;
    cancellationVerified?: boolean;
    resourceLimitsVerified?: boolean;
    allowLocalCert?: boolean;
}

function resolveSandboxPort(options: PatternExecutorOptions): PatternSandboxPort | null {
    if (options.port) return options.port;
    const goJudgeUrl = options.goJudgeUrl ?? process.env.GO_JUDGE_URL;
    if (goJudgeUrl) {
        return new GoJudgePatternClient(goJudgeUrl).port({
            cancellationVerified: options.cancellationVerified === true,
            resourceLimitsVerified: options.resourceLimitsVerified === true,
        });
    }
    if (options.allowLocalCert || process.env.CODENAVI_LOCAL_PATTERN_CERT === '1') {
        return createLocalPatternPort();
    }
    return null;
}

export function createPatternExecutor(options: PatternExecutorOptions = {}) {
    const port = resolveSandboxPort(options);

    return async (job: DesignPatternJob, signal: AbortSignal = new AbortController().signal): Promise<DesignPatternExecutionResult> => {
        const purpose: Purpose = job.purpose || 'submit';
        const spec = job.execution?.designPattern;
        if (!spec || spec.version !== 1 || !PATTERN_RUNTIMES.includes(job.runtimeId as PatternRuntime)) {
            throw new Error('Invalid design_pattern job specification');
        }
        if (!port || !(['compileIsolation', 'runIsolation', 'cancellationSafe', 'completeLimits'] as const).every((k) => port.capabilities[k] === true)) {
            return {
                verdict: 'SE',
                reasonCode: 'SANDBOX_NOT_CONFIGURED',
                timeMs: 0,
                memoryKiB: 0,
                passed: 0,
                total: 0,
                designPatternPreview: buildSanitizedPreview(spec, purpose, [], undefined),
            };
        }

        const limits = validateLimits(job.execution.limits);
        if (Buffer.byteLength(job.source, 'utf8') > limits.maxSourceBytes) {
            return {
                verdict: 'CE',
                reasonCode: 'SOURCE_LIMIT',
                timeMs: 0,
                memoryKiB: 0,
                passed: 0,
                total: 0,
                designPatternPreview: buildSanitizedPreview(spec, purpose, [], undefined, skippedPhasesFor(spec, purpose, 'SKIPPED_SOURCE_LIMIT')),
            };
        }

        const analysis = analyzeDesignPatternStructure(job.source, job.runtimeId, spec.structuralRules);
        if (!analysis.passed) {
            const structPassed = analysis.checks.filter((c) => c.passed).length;
            const totalChecks = analysis.checks.length + (purpose === 'run' ? 2 : (spec.phases.phaseC ? 3 : 2));
            return {
                verdict: 'WA',
                reasonCode: analysis.reasonCode || 'STRUCTURAL_RULE_FAILED',
                timeMs: 1,
                memoryKiB: 0,
                passed: structPassed,
                total: totalChecks,
                designPatternPreview: buildSanitizedPreview(spec, purpose, analysis.checks, analysis.metrics, {
                    phaseA: { passed: false, passedCount: 0, totalCount: spec.phases.phaseA.totalCount, reasonCode: 'SKIPPED_STRUCTURAL_FAIL' },
                    phaseB: { passed: false, passedCount: 0, totalCount: spec.phases.phaseB.totalCount, reasonCode: 'SKIPPED_STRUCTURAL_FAIL' },
                    ...(purpose !== 'run' && spec.phases.phaseC
                        ? { phaseC: { passed: false, passedCount: 0, totalCount: spec.phases.phaseC.totalCount, reasonCode: 'SKIPPED_STRUCTURAL_FAIL' } }
                        : {}),
                }),
            };
        }

        let compiled: unknown;
        let initialized = false;
        try {
            signal.throwIfAborted();
            const plan = buildPatternHarness(spec, job.runtimeId, job.source, purpose);
            compiled = await port.compile(plan, limits, signal);
            initialized = true;
            signal.throwIfAborted();

            const outcome = await port.run(compiled, `${plan.nonce}\n`, limits, signal);
            signal.throwIfAborted();

            if (outcome.verdict !== 'OK') {
                const v = outcome.verdict as Verdict;
                return {
                    verdict: v,
                    reasonCode: `SANDBOX_${v}`,
                    timeMs: outcome.timeMs,
                    memoryKiB: outcome.memoryKiB,
                    passed: analysis.checks.length,
                    total: analysis.checks.length + (purpose === 'run' ? 2 : 3),
                    designPatternPreview: buildSanitizedPreview(
                        spec,
                        purpose,
                        analysis.checks,
                        analysis.metrics,
                        v === 'CE' ? skippedPhasesFor(spec, purpose, 'SKIPPED_COMPILE_ERROR') : undefined,
                    ),
                };
            }

            const parsed = parseHarnessOutput(outcome.stdout, plan.nonce, purpose);
            if (!parsed.valid || !parsed.phaseA || !parsed.phaseB) {
                return {
                    verdict: 'RE',
                    reasonCode: parsed.reasonCode || 'HARNESS_PROTOCOL_VIOLATION',
                    timeMs: outcome.timeMs,
                    memoryKiB: outcome.memoryKiB,
                    passed: analysis.checks.length,
                    total: analysis.checks.length + (purpose === 'run' ? 2 : 3),
                    designPatternPreview: buildSanitizedPreview(spec, purpose, analysis.checks, analysis.metrics),
                };
            }

            const phasesPassed = [parsed.phaseA.passed, parsed.phaseB.passed, ...(purpose !== 'run' && parsed.phaseC ? [parsed.phaseC.passed] : [])];
            const phasePassedCount = phasesPassed.filter(Boolean).length;
            const totalCount = analysis.checks.length + phasesPassed.length;
            const passedCount = analysis.checks.length + phasePassedCount;

            let verdict: Verdict = 'AC';
            let reasonCode = 'ALL_PATTERN_CHECKS_PASSED';
            if (!parsed.phaseA.passed) {
                verdict = 'WA';
                reasonCode = parsed.phaseA.reasonCode || 'FUNCTIONAL_PARITY_FAILED';
            } else if (!parsed.phaseB.passed) {
                verdict = 'WA';
                reasonCode = parsed.phaseB.reasonCode || 'PATTERN_INVARIANT_FAILED';
            } else if (purpose !== 'run' && parsed.phaseC && !parsed.phaseC.passed) {
                verdict = 'WA';
                reasonCode = parsed.phaseC.reasonCode || 'OCP_EXTENSION_PROBE_FAILED';
            }

            const designPatternPreview = buildSanitizedPreview(spec, purpose, analysis.checks, analysis.metrics, {
                phaseA: parsed.phaseA,
                phaseB: parsed.phaseB,
                ...(purpose !== 'run' && parsed.phaseC ? { phaseC: parsed.phaseC } : {}),
            });

            return {
                verdict,
                reasonCode,
                timeMs: outcome.timeMs,
                memoryKiB: outcome.memoryKiB,
                passed: passedCount,
                total: totalCount,
                designPatternPreview,
            };
        } catch (error) {
            if ((error as { cleanupPending?: boolean })?.cleanupPending === true) throw error;
            if (signal.aborted) throw signal.reason || new Error('Attempt canceled');
            if (error instanceof PatternSandboxExecutionError) {
                return {
                    verdict: error.verdict,
                    reasonCode: error.verdict === 'CE' ? 'COMPILE_ERROR' : `SANDBOX_${error.verdict}`,
                    timeMs: 0,
                    memoryKiB: 0,
                    passed: 0,
                    total: analysis.checks.length + (purpose === 'run' ? 2 : 3),
                    designPatternPreview: buildSanitizedPreview(
                        spec,
                        purpose,
                        analysis.checks,
                        analysis.metrics,
                        error.verdict === 'CE' ? skippedPhasesFor(spec, purpose, 'SKIPPED_COMPILE_ERROR') : undefined,
                    ),
                };
            }
            return {
                verdict: 'SE',
                reasonCode: 'PATTERN_EXECUTION_ERROR',
                timeMs: 0,
                memoryKiB: 0,
                passed: 0,
                total: 0,
                designPatternPreview: buildSanitizedPreview(spec, purpose, analysis.checks, analysis.metrics),
            };
        } finally {
            if (initialized) {
                try { await port.dispose(compiled); }
                catch (err) { throw new PatternSandboxCleanupError('Sandbox artifact cleanup failed', err); }
            }
        }
    };
}