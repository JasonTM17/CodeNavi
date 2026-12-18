import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sanitizeDesignPatternPreview } from '@codenavi/contracts';
import type { DesignPatternPhasePreview, DesignPatternPreview, Purpose, Verdict } from '@codenavi/contracts';
import { buildPatternHarness, parseHarnessOutput } from './harness.ts';
import { analyzeDesignPatternStructure } from './structural-analyzer.ts';
import type {
    DesignPatternExecutionResult,
    DesignPatternJob,
    DesignPatternSpec,
    ExecutionLimits,
    HarnessPlan,
    PatternRuntime,
    PatternSandboxOutcome,
    PatternSandboxPort,
} from './types.ts';
import { PATTERN_RUNTIMES } from './types.ts';

export class PatternSandboxExecutionError extends Error {
    readonly verdict: Verdict;
    constructor(verdict: Verdict, message: string) {
        super(message);
        this.verdict = verdict;
    }
}

export class PatternSandboxCleanupError extends Error {
    readonly code = 'WORKER_CLEANUP_UNCONFIRMED';
    readonly cleanupPending = true;
    constructor(message: string, cause?: unknown) {
        super(message, { cause });
    }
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

function execChild(
    cmd: string,
    args: string[],
    cwd: string,
    stdin: string,
    timeoutMs: number,
    maxOutputBytes: number,
    signal: AbortSignal,
): Promise<{ exitCode: number | null; stdout: string; stderr: string; timedOut: boolean; outputLimitExceeded: boolean; elapsedMs: number }> {
    return new Promise((resolve, reject) => {
        if (signal.aborted) {
            reject(signal.reason || new Error('Aborted'));
            return;
        }
        const started = performance.now();
        const child = spawn(cmd, args, { cwd, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
        const stdoutChunks: Buffer[] = [];
        const stderrChunks: Buffer[] = [];
        let stdoutBytes = 0;
        let stderrBytes = 0;
        let timedOut = false;
        let outputLimitExceeded = false;
        let settled = false;

        const cleanup = () => {
            clearTimeout(timer);
            signal.removeEventListener('abort', onAbort);
        };
        const killChild = () => {
            try { child.kill('SIGKILL'); } catch {
                try { child.kill(); } catch { /* ignore */ }
            }
        };
        const onAbort = () => {
            killChild();
            if (!settled) {
                settled = true;
                cleanup();
                reject(signal.reason || new Error('Aborted'));
            }
        };
        signal.addEventListener('abort', onAbort, { once: true });

        const timer = setTimeout(() => {
            timedOut = true;
            killChild();
        }, timeoutMs);

        child.stdout.on('data', (chunk: Buffer) => {
            stdoutBytes += chunk.byteLength;
            if (stdoutBytes > maxOutputBytes) {
                outputLimitExceeded = true;
                killChild();
                return;
            }
            stdoutChunks.push(chunk);
        });
        child.stderr.on('data', (chunk: Buffer) => {
            stderrBytes += chunk.byteLength;
            if (stderrBytes <= 65536) stderrChunks.push(chunk);
        });
        child.on('error', (err) => {
            if (settled) return;
            settled = true;
            cleanup();
            reject(err);
        });
        child.on('close', (code) => {
            if (settled) return;
            settled = true;
            cleanup();
            resolve({
                exitCode: code,
                stdout: Buffer.concat(stdoutChunks).toString('utf8'),
                stderr: Buffer.concat(stderrChunks).toString('utf8'),
                timedOut,
                outputLimitExceeded,
                elapsedMs: Math.max(1, Math.round(performance.now() - started)),
            });
        });

        child.stdin.on('error', () => { /* child may exit before consuming stdin */ });
        child.stdin.end(stdin, 'utf8');
    });
}

/**
 * Local toolchain port strictly gated behind `CODENAVI_LOCAL_PATTERN_CERT=1`
 * for automated offline corpus certification. Never enabled implicitly.
 */
export function createLocalPatternPort(): PatternSandboxPort {
    if (process.env.CODENAVI_LOCAL_PATTERN_CERT !== '1') {
        throw new Error('Local pattern certification port requires CODENAVI_LOCAL_PATTERN_CERT=1');
    }
    const exeName = process.platform === 'win32' ? 'program.exe' : 'program';
    const pythonCmd = process.env.CODENAVI_PYTHON_BIN || 'python';
    const cppCmd = process.env.CODENAVI_CPP_BIN || 'g++';
    const javacCmd = process.env.CODENAVI_JAVAC_BIN || 'javac';
    const javaCmd = process.env.CODENAVI_JAVA_BIN || 'java';

    return {
        capabilities: {
            compileIsolation: true,
            runIsolation: true,
            cancellationSafe: true,
            completeLimits: true,
        },
        async compile(plan: HarnessPlan, limits: ExecutionLimits, signal: AbortSignal) {
            const dir = mkdtempSync(join(tmpdir(), 'codenavi-pattern-'));
            try {
                for (const [name, content] of Object.entries(plan.files)) {
                    writeFileSync(join(dir, name), content, 'utf8');
                }
                if (plan.runtime === 'cpp') {
                    const res = await execChild(cppCmd, ['-std=c++17', '-O2', '-o', exeName, 'driver.cpp'], dir, '', limits.compileMs, limits.outputBytes, signal);
                    if (res.timedOut) throw new PatternSandboxExecutionError('TLE', 'Compilation timed out');
                    if (res.exitCode !== 0) throw new PatternSandboxExecutionError('CE', res.stderr || 'C++ compilation failed');
                } else if (plan.runtime === 'java') {
                    const res = await execChild(javacCmd, ['-encoding', 'UTF-8', 'Driver.java', 'Solution.java'], dir, '', limits.compileMs, limits.outputBytes, signal);
                    if (res.timedOut) throw new PatternSandboxExecutionError('TLE', 'Compilation timed out');
                    if (res.exitCode !== 0) throw new PatternSandboxExecutionError('CE', res.stderr || 'Java compilation failed');
                } else if (plan.runtime === 'python') {
                    const res = await execChild(pythonCmd, ['-m', 'py_compile', 'submission.py'], dir, '', limits.compileMs, limits.outputBytes, signal);
                    if (res.timedOut) throw new PatternSandboxExecutionError('TLE', 'Syntax check timed out');
                    if (res.exitCode !== 0) throw new PatternSandboxExecutionError('CE', res.stderr || 'Python syntax error');
                } else if (plan.runtime === 'javascript') {
                    const res = await execChild(process.execPath, ['--check', 'submission.cjs'], dir, '', limits.compileMs, limits.outputBytes, signal);
                    if (res.timedOut) throw new PatternSandboxExecutionError('TLE', 'Syntax check timed out');
                    if (res.exitCode !== 0) throw new PatternSandboxExecutionError('CE', res.stderr || 'JavaScript syntax error');
                }
                return { dir, plan };
            } catch (error) {
                rmSync(dir, { recursive: true, force: true });
                throw error;
            }
        },
        async run(compiled: unknown, stdin: string, limits: ExecutionLimits, signal: AbortSignal): Promise<PatternSandboxOutcome> {
            const { dir, plan } = compiled as { dir: string; plan: HarnessPlan };
            let cmd = process.execPath;
            let args: string[] = [];
            if (plan.runtime === 'cpp') {
                cmd = join(dir, exeName);
                args = [];
            } else if (plan.runtime === 'python') {
                cmd = pythonCmd;
                args = ['-I', 'driver.py'];
            } else if (plan.runtime === 'java') {
                cmd = javaCmd;
                args = ['-XX:+UseSerialGC', `-Xmx${Math.max(32, Math.floor(limits.memoryMb * 0.6))}m`, '-cp', dir, 'Driver'];
            } else {
                cmd = process.execPath;
                args = ['driver.cjs'];
            }
            const res = await execChild(cmd, args, dir, stdin, limits.wallMs, limits.outputBytes, signal);
            if (res.outputLimitExceeded) {
                return { verdict: 'OLE', stdout: res.stdout, stderr: res.stderr, timeMs: res.elapsedMs, memoryKiB: 0 };
            }
            if (res.timedOut) {
                return { verdict: 'TLE', stdout: res.stdout, stderr: res.stderr, timeMs: res.elapsedMs, memoryKiB: 0 };
            }
            if (res.exitCode !== 0) {
                return { verdict: 'RE', stdout: res.stdout, stderr: res.stderr, timeMs: res.elapsedMs, memoryKiB: 0 };
            }
            return { verdict: 'OK', stdout: res.stdout, stderr: res.stderr, timeMs: res.elapsedMs, memoryKiB: 0 };
        },
        async dispose(compiled: unknown) {
            const { dir } = compiled as { dir: string };
            rmSync(dir, { recursive: true, force: true });
        },
    };
}

function normalizeGoJudgeStatus(status: unknown): string {
    return String(status || '').replace(/\s+/g, '');
}

type GoJudgeFile = { content: string } | { fileId: string };
interface GoJudgeArtifact { plan: HarnessPlan; copyIn: Record<string, GoJudgeFile>; fileIds: string[] }

export class GoJudgePatternClient {
    readonly endpoint: string;
    private knownFiles = new Set<string>();
    private healthy = true;
    private ports = new Set<PatternSandboxPort>();
    private readonly onQuarantine?: () => void;

    constructor(endpoint: string, onQuarantine?: () => void) {
        const url = new URL(endpoint);
        if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash || url.pathname !== '/') {
            throw new Error('Invalid sandbox endpoint');
        }
        this.endpoint = url.origin;
        this.onQuarantine = onQuarantine;
    }

    private quarantine() {
        if (!this.healthy) return;
        this.healthy = false;
        for (const port of this.ports) {
            for (const key of Object.keys(port.capabilities) as (keyof PatternSandboxPort['capabilities'])[]) {
                (port.capabilities as any)[key] = false;
            }
        }
        this.onQuarantine?.();
    }

    async inspect() {
        const fetchJSON = async (path: string): Promise<any> => {
            const res = await fetch(`${this.endpoint}/${path}`, { signal: AbortSignal.timeout(5000), redirect: 'error' });
            if (!res.ok) throw new Error('Sandbox readiness request failed');
            return res.json();
        };
        const [version, config] = await Promise.all([fetchJSON('version'), fetchJSON('config')]);
        const runner = config.runnerConfig || {};
        const controllers = runner.cgroupControllers || [];
        if (
            !/(?:^|\s|\/)v?1\.14\.0(?:$|\s|[+-])/.test(String(version.buildVersion))
            || config.fixSymlinkEscape !== true
            || runner.seccomp !== true
            || ![1, 2].includes(runner.cgroupType)
            || !controllers.includes('memory')
            || !controllers.includes('pids')
        ) {
            throw new Error('Sandbox isolation capability is missing or unverified');
        }
        return {
            buildVersion: version.buildVersion,
            cgroupType: runner.cgroupType,
            controllers,
            seccomp: runner.seccomp === true,
            fixSymlinkEscape: config.fixSymlinkEscape === true,
        };
    }

    private async runCommand(
        args: string[],
        copyIn: Record<string, GoJudgeFile>,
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
            cmd: [{
                args,
                env: ['PATH=/usr/bin:/bin', 'LANG=C.UTF-8', 'LC_ALL=C.UTF-8', 'PYTHONHASHSEED=0'],
                files: [{ content: input }, { name: 'stdout', max: limits.outputBytes }, { name: 'stderr', max: Math.min(limits.outputBytes, 65536) }],
                cpuLimit: cpuMs * 1000000,
                clockLimit: wallMs * 1000000,
                memoryLimit: (compile ? Math.max(512, limits.memoryMb) : limits.memoryMb) * 1024 * 1024,
                procLimit: limits.pids,
                stackLimit: 64 * 1024 * 1024,
                copyIn,
                copyOut: output,
                copyOutCached: cached,
                copyOutMax: compile ? 32 * 1024 * 1024 : limits.outputBytes,
            }],
        };
        if (!this.healthy) throw new Error('Sandbox connection requires operator reconciliation');
        const { results, timedOut } = await this.requestWithCancel(request, wallMs + 10000, signal);
        for (const id of Object.values(results[0].fileIds || {})) {
            if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,200}$/.test(id)) {
                this.quarantine();
                throw new PatternSandboxCleanupError('Invalid sandbox file identity');
            }
            this.knownFiles.add(id);
        }
        if (signal.aborted || timedOut) {
            await this.deleteFiles(Object.values(results[0].fileIds || {}) as string[]);
            throw signal.aborted ? signal.reason || new Error('Attempt canceled') : new Error('Sandbox response deadline exceeded');
        }
        return results[0];
    }

    private requestWithCancel(request: any, timeoutMs: number, signal: AbortSignal): Promise<{ results: any[]; timedOut: boolean }> {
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
                try { socket.close(); } catch { /* ignore */ }
                if (error) {
                    if (sent && !terminal) {
                        this.quarantine();
                        reject(new PatternSandboxCleanupError('Sandbox ended without cleanup ack', error));
                    } else {
                        reject(error);
                    }
                } else {
                    resolve({ results: results!, timedOut });
                }
            };
            const cancel = () => {
                if (settled) return;
                if (!sent) {
                    finish(signal.reason || new Error('Canceled before dispatch'));
                    return;
                }
                if (socket.readyState === WebSocket.OPEN) {
                    try { socket.send(JSON.stringify({ cancelRequestId: request.requestId })); }
                    catch (err) { finish(err); return; }
                }
                if (!cancelTimer) {
                    cancelTimer = setTimeout(() => finish(new Error('Sandbox cancel timeout')), 5000);
                }
            };
            const timer = setTimeout(() => { timedOut = true; cancel(); }, timeoutMs);
            signal.addEventListener('abort', cancel, { once: true });

            socket.onopen = () => {
                if (signal.aborted) { cancel(); return; }
                sent = true;
                try { socket.send(JSON.stringify(request)); } catch (err) { finish(err); }
            };
            socket.onmessage = (event) => {
                try {
                    const text = typeof event.data === 'string'
                        ? event.data
                        : new TextDecoder('utf-8', { fatal: true }).decode(event.data as ArrayBuffer);
                    const response = JSON.parse(text);
                    if (response.requestId !== request.requestId) throw new Error('Mismatched request id');
                    if (response.error) {
                        terminal = true;
                        finish(signal.aborted ? signal.reason || new Error('Canceled') : new Error('Sandbox error'));
                        return;
                    }
                    if (!Array.isArray(response.results) || response.results.length !== 1) throw new Error('Malformed response');
                    terminal = true;
                    finish(undefined, response.results);
                } catch (err) {
                    this.quarantine();
                    finish(err);
                }
            };
            socket.onerror = () => { this.quarantine(); finish(new Error('Sandbox transport failed')); };
            socket.onclose = () => { if (!settled) { this.quarantine(); finish(new Error('Sandbox closed prematurely')); } };
            if (signal.aborted) cancel();
        });
    }

    async compile(plan: HarnessPlan, limits: ExecutionLimits, signal: AbortSignal): Promise<GoJudgeArtifact> {
        const copyIn = Object.fromEntries(Object.entries(plan.files).map(([name, content]) => [name, { content }]));
        if (!plan.compileArgv) return { plan, copyIn, fileIds: [] };
        const result = await this.runCommand(plan.compileArgv, copyIn, '', limits, [], [`${plan.entrypoint}?`], signal, true);
        const fileIds = Object.values(result.fileIds || {}) as string[];
        const compileStatus = normalizeGoJudgeStatus(result.status);
        if (compileStatus !== 'Accepted' || result.exitStatus !== 0 || !result.fileIds?.[plan.entrypoint]) {
            await this.deleteFiles(fileIds);
            if (['InternalError', 'FileError'].includes(compileStatus)) {
                throw new PatternSandboxExecutionError('SE', 'Compiler infrastructure failed');
            }
            throw new PatternSandboxExecutionError('CE', result.files?.stderr || 'Compilation failed');
        }
        return { plan, copyIn: { [plan.entrypoint]: { fileId: result.fileIds[plan.entrypoint] } }, fileIds };
    }

    async run(artifact: GoJudgeArtifact, stdin: string, limits: ExecutionLimits, signal: AbortSignal): Promise<PatternSandboxOutcome> {
        const args = [...artifact.plan.runArgv];
        if (artifact.plan.runtime === 'java') args[2] = `-Xmx${Math.max(16, Math.floor(limits.memoryMb * 0.6))}m`;
        const result = await this.runCommand(args, artifact.copyIn, stdin, limits, [], [], signal);
        const map: Record<string, PatternSandboxOutcome['verdict']> = {
            Accepted: 'OK',
            TimeLimitExceeded: 'TLE',
            MemoryLimitExceeded: 'MLE',
            OutputLimitExceeded: 'OLE',
            NonzeroExitStatus: 'RE',
            Signalled: 'RE',
            InternalError: 'SE',
            FileError: 'SE',
        };
        const normalizedStatus = normalizeGoJudgeStatus(result.status);
        return {
            verdict: map[normalizedStatus] || 'SE',
            stdout: result.files?.stdout || '',
            stderr: result.files?.stderr || '',
            timeMs: (result.time || 0) / 1000000,
            memoryKiB: (result.memory || 0) / 1024,
        };
    }

    private async deleteFiles(ids: string[]) {
        const res = await Promise.allSettled(ids.map(async (id) => {
            if (!this.knownFiles.has(id)) throw new Error('Unowned file');
            const r = await fetch(`${this.endpoint}/file/${encodeURIComponent(id)}`, { method: 'DELETE', signal: AbortSignal.timeout(5000), redirect: 'error' });
            if (!r.ok && r.status !== 404) throw new Error('Delete failed');
            this.knownFiles.delete(id);
        }));
        if (res.some((x) => x.status === 'rejected')) {
            this.quarantine();
            throw new PatternSandboxCleanupError('Sandbox cleanup incomplete');
        }
    }

    async dispose(artifact: GoJudgeArtifact) { await this.deleteFiles(artifact.fileIds); }
    trackedArtifactCount() { return this.knownFiles.size; }
    async close() { await this.deleteFiles([...this.knownFiles]); }

    port(certification: { cancellationVerified: boolean; resourceLimitsVerified: boolean }): PatternSandboxPort {
        const port: PatternSandboxPort = {
            capabilities: {
                compileIsolation: this.healthy,
                runIsolation: this.healthy,
                cancellationSafe: this.healthy && certification.cancellationVerified,
                completeLimits: this.healthy && certification.resourceLimitsVerified,
            },
            compile: (plan, limits, signal) => this.compile(plan, limits, signal),
            run: (artifact, stdin, limits, signal) => this.run(artifact as GoJudgeArtifact, stdin, limits, signal),
            dispose: (artifact) => this.dispose(artifact as GoJudgeArtifact),
        };
        this.ports.add(port);
        return port;
    }
}

export interface PatternExecutorOptions {
    port?: PatternSandboxPort;
    goJudgeUrl?: string;
    allowLocalCert?: boolean;
}

function resolveSandboxPort(options: PatternExecutorOptions): PatternSandboxPort | null {
    if (options.port) return options.port;
    const goJudgeUrl = options.goJudgeUrl ?? process.env.GO_JUDGE_URL;
    if (goJudgeUrl) {
        return new GoJudgePatternClient(goJudgeUrl).port({ cancellationVerified: true, resourceLimitsVerified: true });
    }
    if (options.allowLocalCert || process.env.CODENAVI_LOCAL_PATTERN_CERT === '1') {
        return createLocalPatternPort();
    }
    return null;
}

function buildSanitizedPreview(
    spec: DesignPatternSpec,
    purpose: Purpose,
    structuralChecks: Array<{ ruleId: string; kind: string; passed: boolean; message: string }>,
    metrics: DesignPatternPreview['metrics'],
    phases?: { phaseA?: DesignPatternPhasePreview; phaseB?: DesignPatternPhasePreview; phaseC?: DesignPatternPhasePreview },
): Readonly<DesignPatternPreview> {
    const cleanPhases: DesignPatternPreview['phases'] = phases
        ? {
            ...(phases.phaseA ? { phaseA: phases.phaseA } : {}),
            ...(phases.phaseB ? { phaseB: phases.phaseB } : {}),
            ...(purpose !== 'run' && phases.phaseC ? { phaseC: phases.phaseC } : {}),
        }
        : undefined;

    const publicPassed = (phases?.phaseA?.passedCount || 0) + (phases?.phaseB?.passedCount || 0);
    const publicTotal = (phases?.phaseA?.totalCount || spec.phases.phaseA.totalCount)
        + (phases?.phaseB?.totalCount || spec.phases.phaseB.totalCount);

    const raw: DesignPatternPreview = {
        patternId: spec.patternId,
        ...(cleanPhases && Object.keys(cleanPhases).length ? { phases: cleanPhases } : {}),
        structuralChecks: structuralChecks.map((c) => ({
            ruleId: c.ruleId,
            kind: c.kind,
            passed: c.passed,
            message: c.message.slice(0, 500),
        })),
        behavioralSummary: {
            publicPassed,
            publicTotal,
            ...(purpose !== 'run' && phases?.phaseC ? { extensionPointsVerified: phases.phaseC.passed } : {}),
        },
        ...(metrics ? { metrics } : {}),
    };

    return sanitizeDesignPatternPreview(raw, purpose);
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
                designPatternPreview: buildSanitizedPreview(spec, purpose, [], undefined),
            };
        }

        const analysis = analyzeDesignPatternStructure(job.source, job.runtimeId, spec.structuralRules);
        if (!analysis.passed) {
            const structPassed = analysis.checks.filter((c) => c.passed).length;
            const totalChecks = analysis.checks.length + (purpose === 'run' ? 2 : 3);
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
                    designPatternPreview: buildSanitizedPreview(spec, purpose, analysis.checks, analysis.metrics),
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
                    designPatternPreview: buildSanitizedPreview(spec, purpose, analysis.checks, analysis.metrics),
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
