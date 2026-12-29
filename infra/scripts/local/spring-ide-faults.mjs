import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { lstat, mkdtemp, readFile, realpath, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const adapter = new URL('./spring-judge-engine.mjs', import.meta.url);
const exclusive = { flag: 'wx', mode: 0o600 };

async function waitForFile(path, timeout = 20_000) {
    const end = performance.now() + timeout;
    while (performance.now() < end) {
        try {
            return JSON.parse(await readFile(path, 'utf8'));
        } catch (error) {
            if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
        }
        await delay(25);
    }
    throw new Error('Timed out waiting for the local fault checkpoint ' + path.split(sep).pop());
}

// Entry point of the temporary adapter run by Go, without Spring credentials.
export async function checkpoint(prefix, resume) {
    if (process.argv[2] === 'probe') return import(adapter.href);
    const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
    const closed = once(input, 'close');
    const [line] = await once(input, 'line');
    const { taskId, recordId, generation, attempt, leaseHash, jobPayload } = JSON.parse(line);
    await writeFile(prefix + '.claim', JSON.stringify({
        taskId, recordId, generation, attempt, leaseHash, revisionId: jobPayload.revisionId,
    }), exclusive);
    if (!resume) {
        // Go signals task deadline or lost lease by closing the input pipe.
        await closed;
        await writeFile(prefix + '.closed', 'true', exclusive);
        return;
    }
    // Ensure the old result arrives while the next lease is active, before AC.
    await waitForFile(prefix + '.release', 12_000);
    await unlink(prefix + '.release');
    if (input.closed) return;
    const child = spawn(process.execPath, [fileURLToPath(adapter), 'execute', process.argv[3]], {
        stdio: ['pipe', 'inherit', 'inherit'], windowsHide: true,
    });
    child.stdin.write(line + '\n');
    void closed.then(() => child.stdin.end());
    const [exit] = await once(child, 'exit');
    input.close();
    process.stdin.pause();
    process.exitCode = exit ?? 1;
}

async function launch({ startWorker, fixture }, dir, name, resume, deadline) {
    const prefix = join(dir, name);
    const engine = prefix + '.mjs';
    const code = 'import { checkpoint } from ' + JSON.stringify(import.meta.url) +
        ';\nawait checkpoint(' + JSON.stringify(prefix) + ', ' + resume + ');\n';
    await writeFile(engine, code, exclusive);
    const stop = await startWorker(fixture.mode, fixture.runtimeId, {
        engine, name, ttl: resume ? 30 : 5, deadline,
    });
    return {
        stop,
        async claim() {
            const path = prefix + '.claim';
            const claim = await waitForFile(path);
            assert.equal(await realpath(path), path);
            await unlink(path);
            assert.ok(claim.taskId && claim.recordId && claim.leaseHash && claim.revisionId);
            return claim;
        },
        closed: () => waitForFile(prefix + '.closed', 7_000),
        release: () => writeFile(prefix + '.release', 'true', exclusive),
    };
}

async function rejectStale(spring, { taskId, attempt, leaseHash, revisionId }) {
    const result = await fetch(new URL('/internal/judging/result', spring), {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8000),
        headers: { 'content-type': 'application/json', 'X-CodeNavi-Worker-Token': process.env.CODENAVI_WORKER_TOKEN },
        body: JSON.stringify({ taskId, attempt, leaseHash, revisionId, verdict: 'WA', publicResult: {}, privateResult: {} }),
    });
    assert.equal(result.status, 409);
    assert.equal((await result.json()).error?.code, 'STALE_REJECTED');
}

async function exercise(context, dir, fault) {
    const { page, fixture, create, verify, spring } = context;
    const held = await launch(context, dir, 'ide-' + fault, false, fault === 'deadline' ? '1s' : undefined);
    let first;
    let eofMs;
    let stopped;
    try {
        const id = await create(page, fixture, 'submit', fixture.reference);
        first = await held.claim();
        const claimed = performance.now();
        assert.equal(first.recordId, id);
        assert.equal(first.attempt, 1);
        if (fault === 'cancel') {
            const [response] = await Promise.all([
                page.waitForResponse((res) => res.request().method() === 'POST' &&
                    new URL(res.url()).pathname.endsWith('/submissions/' + id + '/cancel')),
                page.locator('[data-action="cancel"]').click(),
            ]);
            assert.ok(response.ok(), 'cancel failed with HTTP ' + response.status());
            await rejectStale(spring, first);
            await held.closed();
            await verify(page, id, 'canceled');
            return { fault, staleResult: 409, leaseLost: true, browserReload: 'PASS' };
        }
        if (fault === 'deadline') {
            // Do not stop the worker until its own deadline closes the pipe.
            await held.closed();
            eofMs = Math.round(performance.now() - claimed);
        }
    } finally {
        stopped = performance.now();
        await held.stop();
    }
    const stopMs = Math.round(performance.now() - stopped);
    const next = await launch(context, dir, 'ide-' + fault + '-next', true);
    try {
        const second = await next.claim();
        const claimMs = Math.round(performance.now() - stopped);
        assert.equal(second.recordId, first.recordId);
        assert.equal(second.taskId, first.taskId);
        assert.equal(second.generation, first.generation);
        assert.equal(second.attempt, first.attempt + 1);
        assert.ok(second.leaseHash !== first.leaseHash, 'expected a fresh lease');
        await rejectStale(spring, first);
        await next.release();
        let visibleMs;
        await verify(page, first.recordId, 'AC', () => { visibleMs = Math.round(performance.now() - stopped); });
        const reloadMs = Math.round(performance.now() - stopped);
        return { fault, eofMs, stopMs, claimMs, visibleMs, reloadMs, attempts: [first.attempt, second.attempt],
            staleResult: 409, verdict: 'AC',
            ...(context.measurement?.transport === 'http' ? { httpReread: 'PASS' } : { browserReload: 'PASS' }) };
    } finally {
        await next.stop();
    }
}

async function removeTempDir(dir, parent, prefix) {
    const info = await lstat(dir).catch((error) => {
        if (error.code === 'ENOENT') return null;
        throw error;
    });
    if (!info || info.isSymbolicLink() || !info.isDirectory()) return;
    const resolved = await realpath(dir);
    assert.equal(resolved, dir);
    assert.equal(dirname(resolved), parent);
    assert.ok(basename(resolved).startsWith(prefix));
    await rm(resolved, { recursive: true, force: true });
}

async function withCheckpointDir(run) {
    const temp = await realpath(tmpdir());
    const checkout = await realpath(fileURLToPath(new URL('../../..', import.meta.url)));
    const rel = relative(checkout, temp);
    assert.ok(rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel));
    const prefix = 'cn-ide-faults-';
    const dir = await mkdtemp(join(temp, prefix));
    try {
        assert.equal(await realpath(dir), dir);
        return await run(dir);
    } finally {
        await removeTempDir(dir, temp, prefix);
    }
}

export function withLoadWorkers(lanes, startWorker, run) {
    return withCheckpointDir(async dir => {
        const workers = [];
        try {
            for (const { fixture, name } of lanes) {
                workers.push(await launch({ startWorker, fixture }, dir, 'load-' + name, true));
            }
            await run(async ids => {
                const claims = await Promise.all(workers.map(worker => worker.claim()));
                assert.deepEqual(claims.map(c => c.recordId), ids);
                assert.equal(new Set(claims.map(c => c.taskId)).size, ids.length);
                assert.equal(new Set(claims.map(c => c.leaseHash)).size, ids.length);
                assert.ok(claims.every(c => c.attempt === 1));
                await Promise.all(workers.map(worker => worker.release()));
            });
        } finally {
            await Promise.all(workers.map(worker => worker.stop()));
        }
    });
}

export async function runFaults(context, repeat = 0) {
    const origin = new URL(context.spring);
    assert.ok(origin.protocol === 'http:' && origin.hostname === '127.0.0.1' && origin.port);
    assert.ok(process.env.CODENAVI_WORKER_TOKEN);
    if (!repeat) assert.equal(context.fixture.mode, 'system_design');
    return withCheckpointDir(async dir => {
        const results = [];
        if (repeat) {
            assert.ok(Number.isInteger(repeat) && repeat >= 30 && repeat <= 100);
            for (let i = 1; i <= repeat; i++) {
                const sample = await exercise(context, await mkdtemp(join(dir, 'sample-')), 'stop');
                assert.ok(Number.isFinite(sample.visibleMs));
                results.push(sample);
                console.log(JSON.stringify({ sample: i, mode: context.fixture.mode,
                    runtime: context.fixture.runtimeId, ...sample, ...context.measurement }));
            }
            const summary = { mode: context.fixture.mode, runtime: context.fixture.runtimeId,
                count: results.length, leaseSeconds: 5, method: 'nearest-rank', ...context.measurement };
            for (const field of ['stopMs', 'claimMs', 'visibleMs', 'reloadMs']) {
                const sorted = results.map(r => r[field]).sort((a, b) => a - b);
                const rank = p => sorted[Math.ceil(p * sorted.length) - 1];
                summary[field] = { p50: rank(.50), p95: rank(.95), max: sorted.at(-1) };
            }
            console.log(JSON.stringify(summary));
            return results;
        }
        for (const fault of ['stop', 'deadline', 'cancel']) {
            const result = await exercise(context, dir, fault);
            console.log(JSON.stringify(result));
            results.push(result);
        }
        return results;
    });
}
