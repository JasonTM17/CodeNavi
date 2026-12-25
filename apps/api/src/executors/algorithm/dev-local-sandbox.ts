import { createHash } from 'node:crypto';
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { HarnessPlan } from '@codenavi/algorithm';
import { SandboxCleanupUnconfirmedError } from './sandbox-contract.ts';
import type { ExecutionLimits, NativeSandboxPort, SandboxOutcome } from './sandbox-contract.ts';

export const DEV_ALGORITHM_DIGEST = `sha256:${createHash('sha256').update('codenavi-dev-local-algorithm-v1').digest('hex')}` as const;

function processGroupAlive(pid: number): boolean {
    try {
        process.kill(-pid, 0);
        return true;
    } catch (error: any) {
        return error?.code !== 'ESRCH';
    }
}

async function waitForProcessGroupDeath(pid: number, timeoutMs = 5000): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        if (!processGroupAlive(pid)) return true;
        await new Promise((resolve) => setTimeout(resolve, 25));
    }
    return !processGroupAlive(pid);
}

async function terminateChildTree(child: ChildProcess): Promise<boolean> {
    const pid = child.pid;
    if (!pid || child.exitCode !== null || child.signalCode !== null) return true;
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
    } catch (error: any) {
        if (error?.code === 'ESRCH') return true;
        try {
            child.kill('SIGKILL');
        } catch {}
    }
    // Signal delivery is not death confirmation: wait until every member of the detached
    // process group (including grandchildren) has exited and been reaped before releasing the attempt.
    return waitForProcessGroupDeath(pid);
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
