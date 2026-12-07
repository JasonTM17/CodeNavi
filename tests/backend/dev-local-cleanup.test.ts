import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { HarnessPlan } from '@codenavi/algorithm';
import { createDevLocalAlgorithmPort, type ExecutionLimits } from '../../backend/src/modules/judges/algorithm-executor.ts';

const limits: ExecutionLimits = {
    cpuMs: 1000,
    wallMs: 10000,
    memoryMb: 128,
    pids: 16,
    outputBytes: 10000,
    compileMs: 1000,
    maxSourceBytes: 10000,
};

async function waitForPids(path: string) {
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
        if (existsSync(path)) {
            const parsed = JSON.parse(readFileSync(path, 'utf8'));
            if (Number.isSafeInteger(parsed.parent) && Number.isSafeInteger(parsed.child)) return parsed;
        }
        await delay(25);
    }
    assert.fail('guest process tree did not report its pids');
}

function assertPidGone(pid: number, label: string) {
    try {
        process.kill(pid, 0);
        assert.fail(`${label} pid ${pid} is still alive`);
    } catch (error: any) {
        assert.equal(error?.code, 'ESRCH', `${label} pid ${pid} should not exist`);
    }
}

test('dev-local cancellation waits for process-tree death before releasing the attempt', { timeout: 10000 }, async () => {
    const previousDevLocal = process.env.CODENAVI_DEV_LOCAL;
    process.env.CODENAVI_DEV_LOCAL = '1';
    let pids: { parent: number; child: number } | undefined;
    let compiled: any;
    try {
        const port = createDevLocalAlgorithmPort();
        const guestSource = `
const fs = require('node:fs');
const { spawn } = require('node:child_process');
const child = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore', windowsHide: true });
fs.writeFileSync('pids.json', JSON.stringify({ parent: process.pid, child: child.pid }));
setInterval(() => {}, 1000);
`;
        const plan: HarnessPlan = {
            version: 'codenavi-harness/1',
            runtime: 'javascript',
            files: { 'main.js': guestSource },
            sourceFile: 'main.js',
            entrypoint: 'main.js',
            runArgv: ['main.js'],
        };
        compiled = await port.compile(plan, limits, new AbortController().signal);
        const controller = new AbortController();
        const running = port.run(compiled, '', limits, controller.signal);
        pids = await waitForPids(join(compiled.dir, 'pids.json'));
        controller.abort(new Error('test cancellation'));
        const outcome = await running.then(
            () => ({ resolved: true as const, error: undefined }),
            (error) => ({ resolved: false as const, error }),
        );
        assert.equal(outcome.resolved, false, 'canceled run must not resolve as a learner result');
        assert.match(String(outcome.error?.message), /test cancellation/);
        assertPidGone(pids.parent, 'parent guest');
        assertPidGone(pids.child, 'grandchild guest');
        await port.dispose(compiled);
        assert.equal(existsSync(compiled.dir), false, 'workspace disposal must be confirmed');
        compiled = undefined;
    } finally {
        if (pids) {
            for (const pid of [pids.parent, pids.child]) {
                try { process.kill(pid, 'SIGKILL'); } catch {}
            }
        }
        if (compiled) {
            try { await createDevLocalAlgorithmPort().dispose(compiled); } catch {}
        }
        if (previousDevLocal === undefined) delete process.env.CODENAVI_DEV_LOCAL;
        else process.env.CODENAVI_DEV_LOCAL = previousDevLocal;
    }
});
