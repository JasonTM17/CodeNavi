import { randomUUID } from 'node:crypto';
import { PatternSandboxCleanupError, PatternSandboxExecutionError } from './sandbox-errors.ts';
import type {
    ExecutionLimits,
    HarnessPlan,
    PatternSandboxOutcome,
    PatternSandboxPort,
} from './types.ts';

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
