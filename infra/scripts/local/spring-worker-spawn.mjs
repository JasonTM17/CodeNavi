/**
 * Canonical worker argv for the local proof lanes (audit finding A29).
 *
 * `sql_query:*` belongs to `python -m codenavi_sql.cli pull-worker` (workers/sql), and
 * every other judged capability belongs to the native Go runner. The retired
 * `-local-engine`/`-node` shims and the minted `sql-judge-v1` key must never reach a
 * child process again, so the mapping is a pure function that offline tests can pin
 * instead of a convention repeated in five scripts.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO_ROOT = fileURLToPath(new URL('../../..', import.meta.url));
export const SQL_WORKER_PYTHON_PATH = resolve(REPO_ROOT, 'workers', 'sql', 'src');
export const SQL_CAPABILITY = /^sql_query:(postgresql|mysql)$/;

/**
 * @returns {{transport: 'sql-pull-worker'|'go-runner', command: string, args: string[], env: Record<string,string|undefined>}}
 */
export function workerCommand({
    mode, runtimeId, name, springUrl, token, goRunner, sqlPython, ttlSeconds = 30, deadline, slots = 1,
}) {
    assert.ok(typeof mode === 'string' && mode.length > 0, 'capability mode is required');
    assert.ok(typeof runtimeId === 'string' && runtimeId.length > 0, 'capability runtime is required');
    assert.ok(typeof name === 'string' && name.length > 0, 'worker identity is required');
    assert.ok(typeof springUrl === 'string' && springUrl.length > 0, 'spring URL is required');
    assert.ok(typeof token === 'string' && token.length > 0, 'worker token is required');
    const capability = `${mode}:${runtimeId}`;

    if (mode === 'sql_query') {
        // The SQL worker owns both dialects; a single dialect key is its only contract.
        assert.match(capability, SQL_CAPABILITY, `sql_query capability must be ${SQL_CAPABILITY}`);
        assert.ok(sqlPython && isAbsolute(sqlPython), 'CN_LOCAL_SQL_PYTHON must be an absolute interpreter for sql_query lanes');
        return {
            transport: 'sql-pull-worker',
            command: sqlPython,
            args: [
                '-m', 'codenavi_sql.cli', 'pull-worker',
                '--spring-url', springUrl,
                '--worker-id', name,
                '--capability', capability,
                '--slots', String(slots),
                '--poll-seconds', '0.5',
            ],
            env: { PYTHONPATH: SQL_WORKER_PYTHON_PATH, CODENAVI_WORKER_TOKEN: token },
        };
    }

    assert.ok(goRunner && isAbsolute(goRunner), 'CN_LOCAL_GO_RUNNER must point to the built native runner');
    assert.ok(!/^sql_query/.test(mode), `${capability} is not owned by the Go runner`);
    return {
        transport: 'go-runner',
        command: goRunner,
        args: [
            '-worker-id', name,
            '-spring-url', springUrl,
            '-token', token,
            '-capability', capability,
            '-lease-ttl-seconds', String(ttlSeconds),
            ...(deadline ? ['-task-deadline', deadline] : []),
        ],
        env: {},
    };
}

/** Spawns the canonical worker and returns the child plus an awaited stop(). */
export async function startWorkerProcess(options) {
    const spec = workerCommand(options);
    const child = spawn(spec.command, spec.args, {
        stdio: ['ignore', 'ignore', 'inherit'],
        windowsHide: true,
        env: { ...process.env, ...spec.env },
    });
    await once(child, 'spawn');
    return {
        child,
        transport: spec.transport,
        stop: async () => {
            if (child.exitCode === null && child.signalCode === null) {
                const stopped = once(child, 'exit');
                child.kill();
                await stopped;
            }
        },
    };
}
