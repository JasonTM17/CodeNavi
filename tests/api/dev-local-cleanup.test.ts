import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { setTimeout as delay } from 'node:timers/promises';
import type { HarnessPlan } from '@codenavi/algorithm';
import {
    createAlgorithmExecutor,
    createDevLocalAlgorithmPort,
    DEV_ALGORITHM_DIGEST,
    type ExecutionLimits,
} from '../../apps/api/src/modules/judges/algorithm-executor.ts';
import { MemoryStore } from '../../apps/api/src/repositories/store.ts';
import { CodeNaviService } from '../../apps/api/src/modules/core/codenavi-service.ts';


const require = createRequire(import.meta.url);
const domain = require('../../apps/api/src/domain/validation.cjs');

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

test('service cancellation clears cleanupPending only after dev-local process-tree death', { timeout: 10000 }, async () => {
    const previousDevLocal = process.env.CODENAVI_DEV_LOCAL;
    const previousMarker = process.env.CODENAVI_CLEANUP_MARKER;
    process.env.CODENAVI_DEV_LOCAL = '1';
    const tempDir = mkdtempSync(join(tmpdir(), 'codenavi-service-clean-'));
    const markerPath = join(tempDir, 'service-pids.json');
    process.env.CODENAVI_CLEANUP_MARKER = markerPath;
    let pids: { parent: number; child: number } | undefined;
    let service: CodeNaviService | undefined;
    try {
        service = new CodeNaviService(new MemoryStore(), { worker: false });
        await service.initialize();
        const execute = createAlgorithmExecutor(createDevLocalAlgorithmPort());
        service.capabilities.set('stdin_stdout:javascript', {
            execute,
            version: 'codenavi-dev-local/1',
            runtimeDigest: DEV_ALGORITHM_DIGEST,
            verified: true,
            cancellationSafe: true,
            customRunVerified: true,
            evidenceRef: 'dev-local:unsandboxed',
        });
        const manifest = {
            contractVersion: 1,
            title: 'Cancellation cleanup fixture',
            statement: { vi: 'Fixture tin cậy.' },
            mode: 'stdin_stdout',
            runtimes: ['javascript'],
            difficulty: 'easy',
            tags: ['integration'],
            algorithm: { version: 1, mode: 'stdin_stdout', comparison: { kind: 'tokens' } },
            limits,
            samples: [{ input: '', expected: 'OK' }],
            testcases: [{ id: 'hidden', input: '', expected: 'OK', hidden: true }],
            starterCode: { javascript: '' },
            referenceSolutions: { javascript: "console.log('OK')" },
            mutantSolutions: { javascript: ["console.log('BAD')"] },
            provenance: { author: 'CodeNavi test fixture', license: 'CC0-1.0', origin: 'original' },
        };
        const digest = domain.digest(manifest);
        await service.revisions.insertOne({
            _id: 'cleanup-revision',
            domainId: 'one',
            problemId: 7,
            status: 'published',
            manifest,
            digest,
            certificate: {
                contractVersion: 1,
                manifestDigest: digest,
                runtimes: {
                    javascript: {
                        referencePassed: true,
                        mutantsRejected: true,
                        executorVersion: 'codenavi-dev-local/1',
                        runtimeDigest: DEV_ALGORITHM_DIGEST,
                        evidenceRef: 'dev-local:unsandboxed',
                    },
                },
            },
        });
        await service.publications.insertOne({ domainId: 'one', problemId: 7, revisionId: 'cleanup-revision' });
        const guestSource = `
const fs = require('node:fs');
const { spawn } = require('node:child_process');
const child = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore', windowsHide: true });
fs.writeFileSync(process.env.CODENAVI_CLEANUP_MARKER, JSON.stringify({ parent: process.pid, child: child.pid }));
setInterval(() => {}, 1000);
`;
        const saved = await service.submit('one', 3, 'submit', {
            problemId: 7,
            revisionId: 'cleanup-revision',
            runtimeId: 'javascript',
            source: guestSource,
            idempotencyKey: 'service-cleanup-drill',
        });
        const task = await service.queue.findOne({ type: 'codenavi', status: 'pending' });
        assert.ok(task);
        const executing = service.executeTask(task);
        pids = await waitForPids(markerPath);
        const canceled = await service.cancel('one', saved.recordId, 3);
        assert.equal(canceled.lifecycle, 'canceled');
        assert.equal(canceled.cleanupPending, true);
        await executing;
        const record = await service.getRecord('one', saved.recordId, 3);
        assert.equal(record.codenavi.lifecycle, 'canceled');
        assert.equal(record.codenavi.cleanupPending, false);
        assertPidGone(pids.parent, 'service parent guest');
        assertPidGone(pids.child, 'service grandchild guest');
    } finally {
        if (pids) {
            for (const pid of [pids.parent, pids.child]) {
                try { process.kill(pid, 'SIGKILL'); } catch {}
            }
        }
        if (service) await service.destroy();
        if (previousDevLocal === undefined) delete process.env.CODENAVI_DEV_LOCAL;
        else process.env.CODENAVI_DEV_LOCAL = previousDevLocal;
        if (previousMarker === undefined) delete process.env.CODENAVI_CLEANUP_MARKER;
        else process.env.CODENAVI_CLEANUP_MARKER = previousMarker;
        rmSync(tempDir, { recursive: true, force: true });
    }
});
