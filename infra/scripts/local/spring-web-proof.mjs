import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { lstat, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, isAbsolute, relative } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { startSpringWebProxy } from './spring-web-proxy.mjs';
import { runBrowserSmoke, withPracticeBrowser, readPracticeFixtures, createBrowserAttempt, verifyBrowserAttempt } from './spring-web-browser.mjs';

const spring = process.env.CODENAVI_SPRING_URL;
const worker = process.env.CN_LOCAL_GO_RUNNER;
assert.ok(process.env.CODENAVI_WORKER_TOKEN && worker && isAbsolute(worker));
const actualEngine = fileURLToPath(new URL('./spring-judge-engine.mjs', import.meta.url));
const webRoot = fileURLToPath(new URL('../../../apps/web/', import.meta.url));

async function startWorker(mode, runtimeId, { engine = actualEngine, name = 'web-' + mode, ttl = 30, deadline, springUrl = spring } = {}) {
    const child = spawn(worker, [
        '-node', process.execPath, '-local-engine', engine, '-worker-id', name,
        '-spring-url', springUrl,
        '-capability', mode + ':' + runtimeId, '-lease-ttl-seconds', String(ttl),
        ...(deadline ? ['-task-deadline', deadline] : []),
    ], { stdio: ['ignore', 'ignore', 'inherit'], windowsHide: true });
    await once(child, 'spawn');
    return async () => {
        if (child.exitCode === null && child.signalCode === null) {
            const stopped = once(child, 'exit');
            child.kill();
            await stopped;
        }
    };
}

async function markerEngine(dir, name, stall) {
    const script = join(dir, name + '.mjs');
    const marker = join(dir, name + '.json');
    // This temporary shim observes a claim, then stalls or calls the real adapter.
    const code = `import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { writeFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
if (process.argv[2] === 'probe') {
    await import(${JSON.stringify(pathToFileURL(actualEngine).href)});
} else {
    const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
    const closed = once(input, 'close');
    const [line] = await once(input, 'line');
    const { taskId, recordId, generation, attempt, leaseHash, jobPayload } = JSON.parse(line);
    await writeFile(${JSON.stringify(marker)}, JSON.stringify({
        taskId, recordId, generation, attempt, leaseHash, revisionId: jobPayload.revisionId,
    }), { flag: 'wx', mode: 0o600 });
    if (${stall}) {
        await closed;
    } else {
        const engine = spawn(process.execPath, [${JSON.stringify(actualEngine)}, 'execute', process.argv[3]], {
            stdio: ['pipe', 'inherit', 'inherit'], windowsHide: true,
        });
        engine.stdin.write(line + '\\n');
        void closed.then(() => engine.stdin.end());
        const [exit] = await once(engine, 'exit');
        input.close();
        process.stdin.pause();
        process.exitCode = exit ?? 1;
    }
}`;
    await writeFile(script, code, { flag: 'wx' });
    return { script, marker };
}

async function waitForClaim(path, timeout) {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
        try {
            const claim = JSON.parse(await readFile(path, 'utf8'));
            assert.ok(claim.taskId && claim.recordId && claim.leaseHash);
            return claim;
        } catch (err) {
            if (err.code !== 'ENOENT' && !(err instanceof SyntaxError)) throw err;
        }
        await delay(80);
    }
    throw new Error('Timed out waiting for the worker claim marker');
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

async function recoverLease(page) {
    const temp = await realpath(tmpdir());
    const checkout = await realpath(fileURLToPath(new URL('../../..', import.meta.url)));
    const rel = relative(checkout, temp);
    // The proof may be run from an isolated checkout within the OS temp root.
    assert.ok(rel.startsWith('..') || isAbsolute(rel), 'proof markers require a temp root outside the checkout');
    const prefix = 'cn-web-lease-';
    const dir = await mkdtemp(join(temp, prefix));
    try {
        assert.equal(await realpath(dir), dir);
        const held = await markerEngine(dir, 'held', true);
        const resumed = await markerEngine(dir, 'resumed', false);
        const fixture = (await readPracticeFixtures()).find(({ mode }) => mode === 'system_design');
        assert.ok(fixture);
        const stopFirst = await startWorker(fixture.mode, fixture.runtimeId, { engine: held.script, name: 'web-lease-held', ttl: 5 });
        let original;
        let recordId;
        try {
            recordId = await createBrowserAttempt(page, fixture, 'submit', fixture.reference);
            original = await waitForClaim(held.marker, 15_000);
            assert.equal(original.recordId, recordId);
        } finally {
            await stopFirst();
        }
        const stopSecond = await startWorker(fixture.mode, fixture.runtimeId, {
            engine: resumed.script, name: 'web-lease-replacement',
        });
        try {
            const changed = await waitForClaim(resumed.marker, 20_000);
            assert.equal(changed.taskId, original.taskId);
            assert.equal(changed.recordId, original.recordId);
            assert.equal(changed.generation, original.generation);
            assert.equal(changed.attempt, original.attempt + 1);
            assert.ok(changed.leaseHash !== original.leaseHash, 'replacement must have a fresh lease');
            const stale = await fetch(new URL('/internal/judging/result', spring), {
                method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8000),
                headers: { 'content-type': 'application/json', 'X-CodeNavi-Worker-Token': process.env.CODENAVI_WORKER_TOKEN },
                body: JSON.stringify({ taskId: original.taskId, attempt: original.attempt, leaseHash: original.leaseHash,
                    revisionId: original.revisionId, verdict: 'WA', publicResult: {}, privateResult: {} }),
            });
            assert.equal(stale.status, 409);
            assert.equal((await stale.json()).error?.code, 'STALE_REJECTED');
            await verifyBrowserAttempt(page, recordId, 'AC');
            console.log(JSON.stringify({ stoppedWorker: 'PASS', attempts: [original.attempt, changed.attempt],
                sameRecord: true, staleResult: 409, finalVerdict: 'AC', browserReload: 'PASS' }));
        } finally {
            await stopSecond();
        }
    } finally {
        await removeTempDir(dir, temp, prefix);
    }
}

const proxy = await startSpringWebProxy({ spring, webRoot });
try {
    if (process.argv.includes('--runtime-load')) {
        const { runRuntimeLoad } = await import('./spring-runtime-load.mjs');
        await runRuntimeLoad({ spring, startWorker });
    } else if (process.argv.includes('--ide')) {
        const { runIde } = await import('./spring-ide-browser.mjs');
        await withPracticeBrowser({ url: proxy.url }, page => runIde({ page, spring, startWorker }));
    } else {
        await runBrowserSmoke({ url: proxy.url, startWorker });
        await withPracticeBrowser({ url: proxy.url }, recoverLease);
    }
} finally {
    await proxy.close();
}
