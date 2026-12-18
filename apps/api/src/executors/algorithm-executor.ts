import { createHash, randomUUID } from 'node:crypto';
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
    checkStructured,
    codecLimits,
    generateHarness,
    plain,
    projectCustomRunOutput,
    RUNTIMES,
    stringifyWire,
    validateAlgorithmSpec,
    validateCustomInput,
    validateInput,
} from '@codenavi/algorithm';
import type { AlgorithmRunOutput, AlgorithmSpec, HarnessPlan, Runtime, Verdict } from '@codenavi/algorithm';
import type { ExecutorRegistryPort } from '../platform/ports.ts';

export interface ExecutionLimits {
    cpuMs: number;
    wallMs: number;
    memoryMb: number;
    pids: number;
    outputBytes: number;
    compileMs: number;
    maxSourceBytes: number;
}

export interface SandboxOutcome {
    verdict: 'OK' | 'CE' | 'RE' | 'TLE' | 'MLE' | 'OLE' | 'SE';
    stdout: string;
    actual?: string | Uint8Array;
    timeMs: number;
    memoryKiB: number;
}

export interface NativeSandboxPort {
    capabilities: {
        compileIsolation: boolean;
        runIsolation: boolean;
        cancellationSafe: boolean;
        completeLimits: boolean;
        customRunVerified?: boolean;
    };
    compile(plan: HarnessPlan, limits: ExecutionLimits, signal: AbortSignal): Promise<unknown>;
    run(compiled: unknown, input: string, limits: ExecutionLimits, signal: AbortSignal): Promise<SandboxOutcome>;
    dispose(compiled: unknown): Promise<void>;
}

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

function normalizeGoJudgeStatus(status: unknown): string {
    return String(status || '').replace(/\s+/g, '');
}

export class SandboxExecutionError extends Error {
    verdict: Verdict;
    constructor(verdict: Verdict, message: string) {
        super(message);
        this.verdict = verdict;
    }
}

export class SandboxCleanupUnconfirmedError extends Error {
    readonly code = 'WORKER_CLEANUP_UNCONFIRMED';
    readonly cleanupPending = true;
    constructor(message: string, cause?: unknown) {
        super(message, { cause });
    }
}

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

export interface AttestationConfig {
    runtimeImageDigest: string;
    sourceCommit: string;
    evidenceSha256: string;
}

export function validateRuntimeAttestation(bytes: Uint8Array, config: AttestationConfig) {
    if (bytes.byteLength > 4 * 1024 * 1024) throw new Error('Runtime evidence is oversized');
    for (const value of [config.runtimeImageDigest, config.evidenceSha256]) {
        if (!/^sha256:[0-9a-f]{64}$/.test(value)) throw new Error('A resolved SHA-256 identity is required');
    }
    if (!/^[0-9a-f]{40}$/.test(config.sourceCommit)) throw new Error('An exact release commit is required');
    if (`sha256:${createHash('sha256').update(bytes).digest('hex')}` !== config.evidenceSha256) {
        throw new Error('Runtime evidence digest differs');
    }
    const evidence = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    if (
        evidence.gate !== 'P04_ALGORITHM_MATRIX' ||
        evidence.status !== 'pass' ||
        evidence.dirty !== false ||
        evidence.commit !== config.sourceCommit ||
        evidence.runtimeImageDigest !== config.runtimeImageDigest ||
        evidence.harnessVersion !== 'codenavi-harness/1' ||
        evidence.contractVersion !== 1 ||
        evidence.cancellation?.status !== 'pass' ||
        evidence.resources?.status !== 'pass' ||
        evidence.sandbox?.seccomp !== true ||
        evidence.sandbox?.fixSymlinkEscape !== true ||
        !Array.isArray(evidence.runs)
    ) {
        throw new Error('Runtime evidence does not certify this release');
    }
    for (const runtime of RUNTIMES) {
        for (const mode of ['stdin_stdout', 'function', 'class_sequence']) {
            for (const kind of ['reference', 'mutant']) {
                if (
                    !evidence.runs.some(
                        (r: any) =>
                            r.runtime === runtime &&
                            r.mode === mode &&
                            r.kind === kind &&
                            r.status === 'pass' &&
                            r.testcases > 0,
                    )
                ) {
                    throw new Error('Runtime matrix has an uncertified cell');
                }
            }
        }
    }
    let customRunVerified = false;
    if (Object.hasOwn(evidence, 'customRun')) {
        const custom = evidence.customRun;
        const modes = ['stdin_stdout', 'function', 'class_sequence'];
        if (
            !custom ||
            custom.version !== 'codenavi-custom-run/1' ||
            custom.status !== 'pass' ||
            !Array.isArray(custom.cells) ||
            custom.cells.length !== RUNTIMES.length * modes.length ||
            evidence.cancellation?.acknowledged !== true ||
            !Number.isFinite(evidence.cancellation.elapsedMs) ||
            evidence.cancellation.elapsedMs < 0 ||
            evidence.cancellation.elapsedMs >= 5000
        ) {
            throw new Error('Custom Run evidence is incomplete');
        }
        const cells = new Set<string>();
        for (const cell of custom.cells) {
            if (
                !cell ||
                !RUNTIMES.includes(cell.runtime) ||
                !modes.includes(cell.mode) ||
                cell.status !== 'pass' ||
                !Number.isSafeInteger(cell.executions) ||
                cell.executions < 2 ||
                cell.completedWithoutOracle !== true ||
                cell.wrongAnswerUngraded !== true ||
                cells.has(`${cell.runtime}:${cell.mode}`)
            ) {
                throw new Error('Custom Run matrix has an uncertified cell');
            }
            cells.add(`${cell.runtime}:${cell.mode}`);
        }
        customRunVerified = true;
    }
    return { ...evidence, customRunVerified };
}

type FileEntry = { content: string } | { fileId: string };
interface Artifact {
    plan: HarnessPlan;
    copyIn: Record<string, FileEntry>;
    fileIds: string[];
}

export class GoJudgeClient {
    readonly endpoint: string;
    private knownFiles = new Set<string>();
    private healthy = true;
    private ports = new Set<NativeSandboxPort>();
    private readonly onQuarantine?: () => void;

    constructor(endpoint: string, onQuarantine?: () => void) {
        const url = new URL(endpoint);
        if (
            !['http:', 'https:'].includes(url.protocol) ||
            url.username ||
            url.password ||
            url.search ||
            url.hash ||
            url.pathname !== '/'
        ) {
            throw new Error('Invalid sandbox endpoint');
        }
        this.endpoint = url.origin;
        this.onQuarantine = onQuarantine;
    }

    private quarantine() {
        if (!this.healthy) return;
        this.healthy = false;
        for (const port of this.ports) {
            for (const key of Object.keys(port.capabilities) as (keyof NativeSandboxPort['capabilities'])[]) {
                port.capabilities[key] = false;
            }
        }
        this.onQuarantine?.();
    }

    private cleanupUnconfirmed(message: string, cause?: unknown) {
        this.quarantine();
        return new SandboxCleanupUnconfirmedError(message, cause);
    }

    async inspect() {
        const fetchJSON = async (path: string): Promise<any> => {
            const res = await fetch(`${this.endpoint}/${path}`, {
                signal: AbortSignal.timeout(5000),
                redirect: 'error',
            });
            if (!res.ok) throw new Error('Sandbox readiness request failed');
            return res.json();
        };
        const [version, config] = await Promise.all([fetchJSON('version'), fetchJSON('config')]);
        const runner = config.runnerConfig || {};
        const controllers = runner.cgroupControllers || [];
        if (
            !/(?:^|\s|\/)v?1\.14\.0(?:$|\s|[+-])/.test(String(version.buildVersion)) ||
            config.fixSymlinkEscape !== true ||
            runner.seccomp !== true ||
            ![1, 2].includes(runner.cgroupType) ||
            !controllers.includes('memory') ||
            !controllers.includes('pids')
        ) {
            throw new Error('Sandbox isolation capability is missing or unverified');
        }
        return {
            buildVersion: version.buildVersion,
            cgroupType: runner.cgroupType,
            controllers,
            seccomp: runner.seccomp,
            fixSymlinkEscape: config.fixSymlinkEscape,
        };
    }

    private async runCommand(
        args: string[],
        copyIn: Record<string, FileEntry>,
        input: string,
        limits: ExecutionLimits,
        output: string[],
        cached: string[],
        signal: AbortSignal,
        compile = false,
    ): Promise<any> {
        signal.throwIfAborted();
        const cpuMs = compile ? limits.compileMs : limits.cpuMs;
        const wallMs = compile ? Math.max(limits.compileMs * 3, limits.wallMs) : limits.wallMs;
        const request = {
            requestId: randomUUID(),
            cmd: [
                {
                    args,
                    env: ['PATH=/usr/bin:/bin', 'LANG=C.UTF-8', 'LC_ALL=C.UTF-8', 'PYTHONHASHSEED=0'],
                    files: [
                        { content: input },
                        { name: 'stdout', max: limits.outputBytes },
                        { name: 'stderr', max: Math.min(limits.outputBytes, 65536) },
                    ],
                    cpuLimit: cpuMs * 1000000,
                    clockLimit: wallMs * 1000000,
                    memoryLimit: (compile ? Math.max(512, limits.memoryMb) : limits.memoryMb) * 1024 * 1024,
                    procLimit: limits.pids,
                    stackLimit: 64 * 1024 * 1024,
                    copyIn,
                    copyOut: output,
                    copyOutCached: cached,
                    copyOutMax: compile ? 32 * 1024 * 1024 : limits.outputBytes,
                },
            ],
        };
        if (!this.healthy) throw new Error('Sandbox connection requires operator reconciliation');
        const { results: result, timedOut } = await this.requestWithAcknowledgedCancel(
            request,
            wallMs + 10000,
            signal,
        );
        for (const id of Object.values(result[0].fileIds || {})) {
            if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,200}$/.test(id)) {
                throw this.cleanupUnconfirmed('Invalid sandbox file identity');
            }
            this.knownFiles.add(id);
        }
        if (signal.aborted || timedOut) {
            await this.deleteFiles(Object.values(result[0].fileIds || {}) as string[]);
            throw signal.aborted ? signal.reason || new Error('Attempt canceled') : new Error('Sandbox response deadline exceeded');
        }
        return result[0];
    }

    private requestWithAcknowledgedCancel(
        request: any,
        timeoutMs: number,
        signal: AbortSignal,
    ): Promise<{ results: any[]; timedOut: boolean }> {
        return new Promise((resolve, reject) => {
            const socket = new WebSocket(`${this.endpoint.replace(/^http/, 'ws')}/ws`);
            socket.binaryType = 'arraybuffer';
            let settled = false;
            let sent = false;
            let timedOut = false;
            let terminal = false;
            let cancelTimer: ReturnType<typeof setTimeout> | undefined;
            const finish = (error?: unknown, results?: any[]) => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                clearTimeout(cancelTimer);
                signal.removeEventListener('abort', cancel);
                try {
                    socket.close();
                } catch {}
                if (error) {
                    reject(
                        sent && !terminal
                            ? this.cleanupUnconfirmed('Sandbox execution ended without terminal cleanup acknowledgment', error)
                            : error,
                    );
                } else {
                    resolve({ results: results!, timedOut });
                }
            };
            const cancel = () => {
                if (settled) return;
                if (!sent) {
                    finish(signal.reason || new Error('Attempt canceled before dispatch'));
                    return;
                }
                if (socket.readyState === WebSocket.OPEN) {
                    try {
                        socket.send(JSON.stringify({ cancelRequestId: request.requestId }));
                    } catch (error) {
                        finish(error);
                        return;
                    }
                }
                if (!cancelTimer) {
                    cancelTimer = setTimeout(() => {
                        finish(new Error('Sandbox did not acknowledge cancellation; worker quarantined'));
                    }, 5000);
                }
            };
            const timer = setTimeout(() => {
                timedOut = true;
                cancel();
            }, timeoutMs);
            signal.addEventListener('abort', cancel, { once: true });
            socket.onopen = () => {
                if (signal.aborted) {
                    cancel();
                    return;
                }
                sent = true;
                try {
                    socket.send(JSON.stringify(request));
                } catch (error) {
                    finish(error);
                }
            };
            socket.onmessage = (event) => {
                try {
                    const text =
                        typeof event.data === 'string'
                            ? event.data
                            : new TextDecoder('utf-8', { fatal: true }).decode(event.data as ArrayBuffer);
                    if (Buffer.byteLength(text) > 8 * 1024 * 1024) {
                        throw new Error('Sandbox response exceeded transport budget');
                    }
                    const response = JSON.parse(text);
                    if (response.requestId !== request.requestId) {
                        throw new Error('Mismatched sandbox request identity');
                    }
                    if (response.error) {
                        terminal = true;
                        if (signal.aborted) finish(signal.reason || new Error('Attempt canceled'));
                        else finish(new Error('Sandbox request failed'));
                        return;
                    }
                    if (
                        !Array.isArray(response.results) ||
                        response.results.length !== 1 ||
                        typeof response.results[0]?.status !== 'string'
                    ) {
                        throw new Error('Malformed sandbox response');
                    }
                    terminal = true;
                    finish(undefined, response.results);
                } catch (error) {
                    this.quarantine();
                    finish(error);
                }
            };
            socket.onerror = () => {
                this.quarantine();
                finish(new Error('Sandbox transport failed'));
            };
            socket.onclose = () => {
                if (!settled) {
                    this.quarantine();
                    finish(new Error('Sandbox closed before terminal acknowledgment'));
                }
            };
            if (signal.aborted) cancel();
        });
    }

    async compile(plan: HarnessPlan, limits: ExecutionLimits, signal: AbortSignal): Promise<Artifact> {
        const copyIn = Object.fromEntries(
            Object.entries(plan.files).map(([name, content]) => [name, { content }]),
        );
        if (!plan.compileArgv) return { plan, copyIn, fileIds: [] };
        const result = await this.runCommand(
            plan.compileArgv,
            copyIn,
            '',
            limits,
            [],
            [`${plan.entrypoint}?`],
            signal,
            true,
        );
        const fileIds = Object.values(result.fileIds || {}) as string[];
        const compileStatus = normalizeGoJudgeStatus(result.status);
        if (compileStatus !== 'Accepted' || result.exitStatus !== 0 || !result.fileIds?.[plan.entrypoint]) {
            await this.deleteFiles(fileIds);
            if (['InternalError', 'FileError'].includes(compileStatus)) {
                throw new SandboxExecutionError('SE', 'Compiler infrastructure failed');
            }
            throw new SandboxExecutionError('CE', 'Compilation failed');
        }
        return {
            plan,
            copyIn: { [plan.entrypoint]: { fileId: result.fileIds[plan.entrypoint] } },
            fileIds,
        };
    }

    async run(artifact: Artifact, input: string, limits: ExecutionLimits, signal: AbortSignal): Promise<SandboxOutcome> {
        const args = [...artifact.plan.runArgv];
        if (artifact.plan.runtime === 'java') {
            args[2] = `-Xmx${Math.max(16, Math.floor(limits.memoryMb * 0.6))}m`;
        }
        const result = await this.runCommand(
            args,
            artifact.copyIn,
            input,
            limits,
            artifact.plan.resultFile ? [`${artifact.plan.resultFile}?`] : [],
            [],
            signal,
        );
        const verdicts = {
            Accepted: 'OK',
            TimeLimitExceeded: 'TLE',
            MemoryLimitExceeded: 'MLE',
            OutputLimitExceeded: 'OLE',
            NonzeroExitStatus: 'RE',
            Signalled: 'RE',
            InternalError: 'SE',
            FileError: 'SE',
        } as const;
        const normalizedStatus = normalizeGoJudgeStatus(result.status);
        const verdict = verdicts[normalizedStatus as keyof typeof verdicts] || 'SE';
        return {
            verdict,
            stdout: result.files?.stdout || '',
            actual: result.files?.['result.json'],
            timeMs: result.time / 1000000,
            memoryKiB: result.memory / 1024,
        };
    }

    private async deleteFiles(ids: string[]) {
        const results = await Promise.allSettled(
            ids.map(async (id) => {
                if (!this.knownFiles.has(id)) throw new Error('Cannot delete an unowned sandbox artifact');
                const res = await fetch(`${this.endpoint}/file/${encodeURIComponent(id)}`, {
                    method: 'DELETE',
                    signal: AbortSignal.timeout(5000),
                    redirect: 'error',
                });
                if (!res.ok && res.status !== 404) throw new Error('Sandbox artifact cleanup failed');
                this.knownFiles.delete(id);
            }),
        );
        if (results.some((r) => r.status === 'rejected')) {
            throw this.cleanupUnconfirmed('Sandbox cleanup incomplete');
        }
    }

    async dispose(artifact: Artifact) {
        await this.deleteFiles(artifact.fileIds);
    }

    async close() {
        await this.deleteFiles([...this.knownFiles]);
    }

    port(certification: {
        cancellationVerified: boolean;
        resourceLimitsVerified: boolean;
        customRunVerified?: boolean;
    }): NativeSandboxPort {
        const port: NativeSandboxPort = {
            capabilities: {
                compileIsolation: this.healthy,
                runIsolation: this.healthy,
                cancellationSafe: this.healthy && certification.cancellationVerified,
                completeLimits: this.healthy && certification.resourceLimitsVerified,
                customRunVerified: this.healthy && certification.customRunVerified === true,
            },
            compile: (plan, limits, signal) => this.compile(plan, limits, signal),
            run: (artifact, input, limits, signal) => this.run(artifact as Artifact, input, limits, signal),
            dispose: (artifact) => this.dispose(artifact as Artifact),
        };
        this.ports.add(port);
        return port;
    }
}

export const DEV_ALGORITHM_DIGEST = `sha256:${createHash('sha256').update('codenavi-dev-local-algorithm-v1').digest('hex')}` as const;

function terminateChildTree(child: ChildProcess): Promise<boolean> {
    const pid = child.pid;
    if (!pid || child.exitCode !== null || child.signalCode !== null) return Promise.resolve(true);
    if (process.platform === 'win32') {
        return new Promise((resolve) => {
            execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, (error) => {
                if (error) {
                    try {
                        child.kill('SIGKILL');
                    } catch {
                        try {
                            child.kill();
                        } catch {}
                    }
                }
                resolve(!error);
            });
        });
    }
    try {
        process.kill(-pid, 'SIGKILL');
        return Promise.resolve(true);
    } catch (error: any) {
        try {
            child.kill('SIGKILL');
        } catch {}
        return Promise.resolve(error?.code === 'ESRCH');
    }
}

function execLocalChild(
    cmd: string,
    args: string[],
    cwd: string,
    stdin: string,
    timeoutMs: number,
    maxOutputBytes: number,
    signal: AbortSignal,
): Promise<{ exitCode: number | null; stdout: string; stderr: string; timedOut: boolean; ole: boolean; elapsedMs: number }> {
    return new Promise((resolve, reject) => {
        if (signal.aborted) {
            reject(signal.reason || new Error('Aborted'));
            return;
        }
        const started = performance.now();
        const child = spawn(cmd, args, {
            cwd,
            stdio: ['pipe', 'pipe', 'pipe'],
            windowsHide: true,
            detached: process.platform !== 'win32',
        });
        const stdoutChunks: Buffer[] = [];
        const stderrChunks: Buffer[] = [];
        let outBytes = 0;
        let errBytes = 0;
        let timedOut = false;
        let ole = false;
        let settled = false;
        let abortReason: unknown;
        let treeTermination: Promise<boolean> | undefined;
        let killConfirmTimer: ReturnType<typeof setTimeout> | undefined;
        const done = (err?: unknown, res?: any) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            if (killConfirmTimer) clearTimeout(killConfirmTimer);
            signal.removeEventListener('abort', onAbort);
            if (err) reject(err);
            else resolve(res);
        };
        const requestKill = (reason?: unknown) => {
            if (reason !== undefined && abortReason === undefined) abortReason = reason;
            if (!treeTermination) treeTermination = terminateChildTree(child);
            if (!killConfirmTimer) {
                killConfirmTimer = setTimeout(() => {
                    done(new SandboxCleanupUnconfirmedError('Dev-local guest process tree did not confirm termination'));
                }, 5000);
                killConfirmTimer.unref?.();
            }
        };
        const onAbort = () => requestKill(signal.reason || new Error('Aborted'));
        signal.addEventListener('abort', onAbort, { once: true });
        const timer = setTimeout(() => {
            timedOut = true;
            requestKill();
        }, timeoutMs);
        child.stdout.on('data', (chunk: Buffer) => {
            outBytes += chunk.byteLength;
            if (outBytes > maxOutputBytes) {
                ole = true;
                requestKill();
                return;
            }
            stdoutChunks.push(chunk);
        });
        child.stderr.on('data', (chunk: Buffer) => {
            errBytes += chunk.byteLength;
            if (errBytes <= 65536) stderrChunks.push(chunk);
        });
        child.on('error', (err) => done(err));
        child.on('close', (code) => {
            const settleClose = () => {
                if (abortReason !== undefined) {
                    done(abortReason);
                    return;
                }
                done(undefined, {
                    exitCode: code,
                    stdout: Buffer.concat(stdoutChunks).toString('utf8'),
                    stderr: Buffer.concat(stderrChunks).toString('utf8'),
                    timedOut,
                    ole,
                    elapsedMs: Math.max(1, Math.round(performance.now() - started)),
                });
            };
            if (treeTermination) {
                void treeTermination.then((treeConfirmed) => {
                    if (!treeConfirmed) {
                        done(new SandboxCleanupUnconfirmedError('Dev-local guest process tree termination was not confirmed'));
                        return;
                    }
                    settleClose();
                });
            } else settleClose();
        });
        child.stdin.on('error', () => {});
        child.stdin.end(stdin, 'utf8');
    });
}

/**
 * Unsandboxed dev-only local port for JavaScript & Python algorithm runs when
 * explicitly running with CODENAVI_DEV_LOCAL=1. Never enabled in production.
 */
export function createDevLocalAlgorithmPort(): NativeSandboxPort {
    if (process.env.CODENAVI_DEV_LOCAL !== '1') {
        throw new Error('Dev-local algorithm port requires CODENAVI_DEV_LOCAL=1');
    }
    const pythonCmd = process.env.CODENAVI_PYTHON_BIN || 'python';
    return {
        capabilities: {
            compileIsolation: true,
            runIsolation: true,
            cancellationSafe: true,
            completeLimits: true,
            customRunVerified: true,
        },
        async compile(plan: HarnessPlan) {
            const dir = mkdtempSync(join(tmpdir(), 'codenavi-dev-algo-'));
            for (const [name, content] of Object.entries(plan.files)) {
                writeFileSync(join(dir, name), content, 'utf8');
            }
            return { dir, plan };
        },
        async run(compiled: any, input: string, limits: ExecutionLimits, signal: AbortSignal): Promise<SandboxOutcome> {
            const { dir, plan } = compiled as { dir: string; plan: HarnessPlan };
            if (plan.resultFile) {
                rmSync(join(dir, plan.resultFile), { force: true });
            }
            const cmd = plan.runtime === 'javascript' ? process.execPath : pythonCmd;
            const entry = plan.runArgv[plan.runArgv.length - 1];
            const args = plan.runtime === 'javascript' ? [entry] : ['-I', entry];
            const res = await execLocalChild(cmd, args, dir, input, limits.wallMs, limits.outputBytes, signal);
            if (res.timedOut) return { verdict: 'TLE', stdout: '', timeMs: res.elapsedMs, memoryKiB: 0 };
            if (res.ole) return { verdict: 'OLE', stdout: '', timeMs: res.elapsedMs, memoryKiB: 0 };
            if (res.exitCode !== 0) return { verdict: 'RE', stdout: res.stdout, timeMs: res.elapsedMs, memoryKiB: 0 };
            let actual: string | undefined;
            if (plan.resultFile) {
                try {
                    actual = readFileSync(join(dir, plan.resultFile), 'utf8');
                } catch {}
            }
            return { verdict: 'OK', stdout: res.stdout, actual, timeMs: res.elapsedMs, memoryKiB: 0 };
        },
        async dispose(compiled: any) {
            rmSync((compiled as { dir: string }).dir, { recursive: true, force: true });
        },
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
        for (const runtimeId of RUNTIMES) {
            for (const mode of ['stdin_stdout', 'function', 'class_sequence']) {
                dispose.push(
                    await service.registerExecutor(mode, runtimeId, {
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
