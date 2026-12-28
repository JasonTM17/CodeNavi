/**
 * Shared argv-based process command runner for operational scripts.
 *
 * It never invokes a shell, exposes exit status/signal on failures, forwards
 * captured output only for non-inherited failing commands, and filters
 * configured secret values out of captured streams before they are printed or
 * attached to errors.
 */
import { spawnSync } from 'node:child_process';

export class CommandError extends Error {
    constructor(argv, { status = null, signal = null, stdout = '', stderr = '' } = {}) {
        const exit = status === null ? (signal ? `signal ${signal}` : 'no exit status') : `exit ${status}`;
        super(`Command failed (${exit}): ${argv.join(' ')}`);
        this.name = 'CommandError';
        this.argv = [...argv];
        this.status = status;
        this.signal = signal;
        this.stdout = stdout;
        this.stderr = stderr;
    }
}

export function filterCommandOutput(text, { redact = [] } = {}) {
    let output = text === undefined || text === null ? '' : String(text);
    for (const value of redact ?? []) {
        if (typeof value !== 'string' || value.length === 0) continue;
        output = output.split(value).join('[redacted]');
    }
    return output;
}

export function createCommandRunner({
    cwd = process.cwd(),
    env = process.env,
    spawnImpl = spawnSync,
    redact = [],
    writeStdout = (text) => process.stdout.write(text),
    writeStderr = (text) => process.stderr.write(text),
} = {}) {
    const run = (argv, options = {}) => {
        if (!Array.isArray(argv) || argv.length === 0 || argv.some((part) => typeof part !== 'string')) {
            throw new TypeError('run expects a non-empty argv array of strings');
        }
        const inherit = options.inherit === true;
        const result = spawnImpl(argv[0], argv.slice(1), {
            cwd: options.cwd ?? cwd,
            encoding: 'utf8',
            stdio: inherit ? 'inherit' : 'pipe',
            env: options.env ?? env,
        });
        if (result?.error) {
            throw new CommandError(argv, { status: null, signal: null, stderr: result.error.message });
        }
        const status = typeof result?.status === 'number' ? result.status : null;
        const stdout = filterCommandOutput(result?.stdout, { redact });
        const stderr = filterCommandOutput(result?.stderr, { redact });
        const allowed = Array.isArray(options.allowExitCodes) ? options.allowExitCodes : [0];
        if (status === null || !allowed.includes(status)) {
            if (!inherit) {
                if (stderr) writeStderr(stderr);
                if (stdout) writeStdout(stdout);
            }
            throw new CommandError(argv, {
                status,
                signal: result?.signal ?? null,
                stdout,
                stderr,
            });
        }
        return stdout.trim();
    };
    return { run };
}
