import { randomUUID } from 'node:crypto';
import type { HarnessPlan } from '@codenavi/algorithm';
import {
    SandboxCleanupUnconfirmedError,
    SandboxExecutionError,
} from './sandbox-contract.ts';
import type { ExecutionLimits, NativeSandboxPort, SandboxOutcome } from './sandbox-contract.ts';

function normalizeGoJudgeStatus(status: unknown): string {
    return String(status || '').replace(/\s+/g, '');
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
            const xmxArg = `-Xmx${Math.max(16, Math.floor(limits.memoryMb * 0.6))}m`;
            const xmxIdx = args.findIndex((arg) => arg.startsWith('-Xmx'));
            if (xmxIdx >= 0) {
                args[xmxIdx] = xmxArg;
            } else {
                const insertIdx = Math.max(1, args.findIndex((arg) => arg === '-jar' || arg === '-cp' || arg === '-classpath'));
                args.splice(insertIdx, 0, xmxArg);
            }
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
