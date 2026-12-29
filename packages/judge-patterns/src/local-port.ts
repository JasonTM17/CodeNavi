import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PatternSandboxExecutionError } from './sandbox-errors.ts';
import type {
    ExecutionLimits,
    HarnessPlan,
    PatternSandboxOutcome,
    PatternSandboxPort,
} from './types.ts';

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
        const env: NodeJS.ProcessEnv = {};
        for (const key of ['PATH', 'PATHEXT', 'SYSTEMROOT', 'WINDIR', 'SystemDrive', 'COMSPEC', 'TEMP', 'TMP', 'TMPDIR', 'HOME', 'USERPROFILE', 'LOCALAPPDATA', 'LANG', 'LC_ALL']) {
            if (process.env[key] !== undefined) env[key] = process.env[key];
        }
        const child = spawn(cmd, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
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
                    if (!/^[A-Za-z0-9._-]+$/.test(name) || name === '.' || name === '..') {
                        throw new PatternSandboxExecutionError('SE', `Invalid harness filename: ${name}`);
                    }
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
