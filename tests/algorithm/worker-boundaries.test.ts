import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import * as algorithmExecutor from '../../apps/api/src/executors/algorithm-executor.ts';
import {
    GoJudgeClient,
    createAlgorithmExecutor,
    validateRuntimeAttestation,
} from '../../apps/api/src/executors/algorithm-executor.ts';
import { createDevLocalAlgorithmPort, DEV_ALGORITHM_DIGEST } from '../../apps/api/src/executors/algorithm/dev-local-sandbox.ts';
import {
    isReleaseCommit as attestationIsReleaseCommit,
    isSha256Identity as attestationIsSha256Identity,
    sha256EvidenceDigest as attestationSha256EvidenceDigest,
    validateRuntimeAttestation as validateAttestationModule,
} from '../../apps/api/src/executors/algorithm/executor-attestation.ts';
import {
    isReleaseCommit,
    isSha256Identity,
    sha256EvidenceDigest,
} from '../../apps/api/src/platform/execution/evidence-identity.ts';
import { GoJudgeClient as GoJudgeClientModule } from '../../apps/api/src/executors/algorithm/gojudge-client.ts';
import {
    SandboxCleanupUnconfirmedError,
    SandboxExecutionError,
} from '../../apps/api/src/executors/algorithm/sandbox-contract.ts';
import { RUNTIMES } from '../../packages/judge-algorithm/src/index.ts';
import type { HarnessPlan } from '../../packages/judge-algorithm/src/index.ts';

test('executor orchestration delegates to bounded transport, sandbox and attestation modules', () => {
    assert.equal(algorithmExecutor.GoJudgeClient, GoJudgeClientModule);
    assert.equal(algorithmExecutor.validateRuntimeAttestation, validateAttestationModule);
    assert.equal(algorithmExecutor.createDevLocalAlgorithmPort, createDevLocalAlgorithmPort);
    assert.equal(algorithmExecutor.DEV_ALGORITHM_DIGEST, DEV_ALGORITHM_DIGEST);
    assert.equal(algorithmExecutor.SandboxCleanupUnconfirmedError, SandboxCleanupUnconfirmedError);
    assert.equal(algorithmExecutor.SandboxExecutionError, SandboxExecutionError);
    assert.equal(typeof algorithmExecutor.createAlgorithmExecutor, 'function');
    assert.equal(typeof algorithmExecutor.registerAlgorithmExecutors, 'function');

    const facade = readFileSync(
        new URL('../../apps/api/src/executors/algorithm-executor.ts', import.meta.url),
        'utf8',
    );
    assert.match(facade, /\.\/algorithm\/executor\.ts/, 'the root algorithm executor must stay a thin facade');
    const source = readFileSync(
        new URL('../../apps/api/src/executors/algorithm/executor.ts', import.meta.url),
        'utf8',
    );
    assert.equal(source.includes('class GoJudgeClient'), false, 'GoJudgeClient must live in its transport module');
    assert.equal(source.includes('function execLocalChild'), false, 'dev-local process code must live in its sandbox module');
    assert.equal(
        source.includes('function validateRuntimeAttestation'),
        false,
        'attestation validation must live in the shared attestation module',
    );
    assert.ok(source.split('\n').length < 450, 'algorithm-executor.ts must remain a bounded orchestrator');
});

test('shared evidence identity lives in platform and stays re-exported by algorithm attestation', () => {
    assert.equal(attestationIsReleaseCommit, isReleaseCommit);
    assert.equal(attestationIsSha256Identity, isSha256Identity);
    assert.equal(attestationSha256EvidenceDigest, sha256EvidenceDigest);
    const commit = 'a'.repeat(40);
    const digest = `sha256:${'b'.repeat(64)}`;
    assert.equal(isReleaseCommit(commit), true);
    assert.equal(isReleaseCommit('A'.repeat(40)), false);
    assert.equal(isSha256Identity(digest), true);
    assert.equal(isSha256Identity('sha256:short'), false);
    const bytes = new Uint8Array([1, 2, 3]);
    assert.equal(sha256EvidenceDigest(bytes), `sha256:${createHash('sha256').update(bytes).digest('hex')}`);
});

const limits = { cpuMs: 1000, wallMs: 3000, memoryMb: 256, pids: 32, outputBytes: 1024, compileMs: 5000, maxSourceBytes: 262144 };

test('sandbox endpoint is operator configuration with no injected credentials or paths', () => {
    for (const url of ['file:///tmp/a', 'http://user:pass@localhost:5050', 'http://localhost:5050/run', 'http://localhost:5050/?token=x']) {
        assert.throws(() => new GoJudgeClient(url));
    }
    assert.equal(new GoJudgeClient('http://127.0.0.1:5050').endpoint, 'http://127.0.0.1:5050');
});

test('cancellation waits for terminal acknowledgment and removes returned compile cache', async () => {
    const originalWebSocket = globalThis.WebSocket;
    const originalFetch = globalThis.fetch;
    const messages: any[] = [];
    const deleted: string[] = [];
    const controller = new AbortController();
    let resultSent = false;
    let request: any;
    class FakeSocket {
        static OPEN = 1;
        readyState = 1;
        binaryType = 'arraybuffer';
        onopen: any;
        onmessage: any;
        onerror: any;
        onclose: any;
        constructor() {
            queueMicrotask(() => this.onopen?.());
        }
        send(text: string) {
            const message = JSON.parse(text);
            messages.push(message);
            if (message.cmd) {
                request = message;
                queueMicrotask(() => controller.abort(new Error('test cancellation')));
            } else {
                assert.equal(message.cancelRequestId, request.requestId);
                setTimeout(() => {
                    resultSent = true;
                    this.onmessage({
                        data: JSON.stringify({
                            requestId: request.requestId,
                            results: [{ status: 'Signalled', exitStatus: 9, time: 10, memory: 1024, fileIds: { program: 'owned-compile-id' } }],
                        }),
                    });
                }, 10);
            }
        }
        close() {
            this.readyState = 3;
            queueMicrotask(() => this.onclose?.());
        }
    }
    globalThis.WebSocket = FakeSocket as any;
    globalThis.fetch = (async (url: any, options: any) => {
        assert.equal(options.method, 'DELETE');
        deleted.push(String(url));
        assert.ok(resultSent);
        return new Response('', { status: 200 });
    }) as any;
    try {
        const client = new GoJudgeClient('http://127.0.0.1:5050');
        const plan: HarnessPlan = {
            version: 'codenavi-harness/1',
            runtime: 'cpp',
            files: { 'submission.cpp': 'trusted test fixture' },
            sourceFile: 'submission.cpp',
            entrypoint: 'program',
            compileArgv: ['/usr/bin/g++', 'submission.cpp'],
            runArgv: ['./program'],
        };
        await assert.rejects(client.compile(plan, limits, controller.signal), /test cancellation/);
        assert.equal(messages.length, 2);
        assert.ok(resultSent);
        assert.deepEqual(deleted, ['http://127.0.0.1:5050/file/owned-compile-id']);
        await client.close();
        assert.equal(deleted.length, 1);
    } finally {
        globalThis.WebSocket = originalWebSocket;
        globalThis.fetch = originalFetch;
    }
});

test('readiness accepts prefixed and plain pinned version and rejects missing isolation', async () => {
    const originalFetch = globalThis.fetch;
    try {
        let version = '1.14.0';
        let pids = true;
        globalThis.fetch = (async (url: any) =>
            new Response(
                JSON.stringify(
                    String(url).endsWith('/version')
                        ? { buildVersion: version }
                        : { fixSymlinkEscape: true, runnerConfig: { seccomp: true, cgroupType: 2, cgroupControllers: pids ? ['memory', 'pids'] : ['memory'] } },
                ),
                { status: 200 },
            )) as any;
        const client = new GoJudgeClient('http://127.0.0.1:5050');
        await client.inspect();
        version = 'v1.14.0';
        await client.inspect();
        pids = false;
        await assert.rejects(client.inspect(), /capability/);
    } finally {
        globalThis.fetch = originalFetch;
    }
});

test('GoJudge statuses are normalized before compile and verdict mapping', async () => {
    const client = new GoJudgeClient('http://127.0.0.1:5050');
    const plan: HarnessPlan = {
        version: 'codenavi-harness/1',
        runtime: 'cpp',
        files: { 'submission.cpp': 'trusted test fixture' },
        sourceFile: 'submission.cpp',
        entrypoint: 'program',
        compileArgv: ['/usr/bin/g++', 'submission.cpp'],
        runArgv: ['./program'],
    };
    const signal = new AbortController().signal;
    (client as any).deleteFiles = async () => {};
    (client as any).runCommand = async () => ({
        status: ' Accepted ', exitStatus: 0, time: 100, memory: 1024, fileIds: { program: 'owned-compile-id' },
    });
    const artifact = await client.compile(plan, limits, signal);
    assert.deepEqual(artifact.fileIds, ['owned-compile-id']);

    (client as any).runCommand = async () => ({
        status: ' Time Limit Exceeded ', exitStatus: 0, time: 1000000, memory: 1024, files: { stdout: '' },
    });
    const outcome = await client.run(artifact, '', limits, signal);
    assert.equal(outcome.verdict, 'TLE');

    (client as any).runCommand = async () => ({ status: ' Internal Error ', exitStatus: 1, fileIds: {} });
    await assert.rejects(client.compile(plan, limits, signal), (error: any) => error.verdict === 'SE');
});

test('dispatched connection loss preserves cleanup uncertainty after cancellation and revokes ports', async () => {
    const originalWebSocket = globalThis.WebSocket;
    const controller = new AbortController();
    let quarantined = 0;
    class LostSocket {
        static OPEN = 1;
        readyState = 1;
        binaryType = 'arraybuffer';
        onopen: any;
        onmessage: any;
        onerror: any;
        onclose: any;
        constructor() {
            queueMicrotask(() => this.onopen?.());
        }
        send(text: string) {
            if (JSON.parse(text).cmd) {
                queueMicrotask(() => {
                    controller.abort(new Error('cancel requested'));
                    this.readyState = 3;
                    this.onclose?.();
                });
            }
        }
        close() {
            this.readyState = 3;
        }
    }
    globalThis.WebSocket = LostSocket as any;
    try {
        const client = new GoJudgeClient('http://127.0.0.1:5050', () => quarantined++);
        const legacyPort = client.port({ cancellationVerified: true, resourceLimitsVerified: true });
        assert.equal(legacyPort.capabilities.customRunVerified, false);
        const port = client.port({ cancellationVerified: true, resourceLimitsVerified: true, customRunVerified: true });
        assert.equal(port.capabilities.customRunVerified, true);
        const execute = createAlgorithmExecutor(port);
        await assert.rejects(
            execute(
                {
                    mode: 'stdin_stdout',
                    runtimeId: 'cpp',
                    source: 'trusted fixture, never compiled',
                    execution: {
                        algorithm: { version: 1, mode: 'stdin_stdout', comparison: { kind: 'exact' } },
                        limits,
                        testcases: [{ id: 'case', input: '', expected: '', hidden: false }],
                    },
                },
                controller.signal,
            ),
            (error: any) => error.code === 'WORKER_CLEANUP_UNCONFIRMED' && error.cleanupPending === true,
        );
        assert.equal(quarantined, 1);
        assert(Object.values(port.capabilities).every((value) => value === false));
        assert(Object.values(legacyPort.capabilities).every((value) => value === false));
        assert(
            Object.values(
                client.port({ cancellationVerified: true, resourceLimitsVerified: true, customRunVerified: true }).capabilities,
            ).every((value) => value === false),
        );
    } finally {
        globalThis.WebSocket = originalWebSocket;
    }
});

test('failed owned cache disposal quarantines the sandbox and fences task retry', async () => {
    const originalWebSocket = globalThis.WebSocket;
    const originalFetch = globalThis.fetch;
    let quarantined = 0;
    class FinishedSocket {
        static OPEN = 1;
        readyState = 1;
        binaryType = 'arraybuffer';
        onopen: any;
        onmessage: any;
        onerror: any;
        onclose: any;
        constructor() {
            queueMicrotask(() => this.onopen?.());
        }
        send(text: string) {
            const request = JSON.parse(text);
            queueMicrotask(() =>
                this.onmessage?.({
                    data: JSON.stringify({
                        requestId: request.requestId,
                        results: [{ status: 'Accepted', exitStatus: 0, time: 100, memory: 1024, fileIds: { program: 'owned-cache' } }],
                    }),
                }),
            );
        }
        close() {
            this.readyState = 3;
        }
    }
    globalThis.WebSocket = FinishedSocket as any;
    globalThis.fetch = (async () => new Response('', { status: 500 })) as any;
    try {
        const client = new GoJudgeClient('http://127.0.0.1:5050', () => quarantined++);
        const plan: HarnessPlan = {
            version: 'codenavi-harness/1',
            runtime: 'cpp',
            files: {},
            sourceFile: 'submission.cpp',
            entrypoint: 'program',
            compileArgv: ['/usr/bin/g++', 'submission.cpp'],
            runArgv: ['./program'],
        };
        const artifact = await client.compile(plan, limits, new AbortController().signal);
        await assert.rejects(
            client.dispose(artifact),
            (error: any) => error.cleanupPending === true && error.code === 'WORKER_CLEANUP_UNCONFIRMED',
        );
        assert.equal(quarantined, 1);
    } finally {
        globalThis.WebSocket = originalWebSocket;
        globalThis.fetch = originalFetch;
    }
});

test('executor never converts a disposal failure to an accepted result', async () => {
    const execute = createAlgorithmExecutor({
        capabilities: { compileIsolation: true, runIsolation: true, cancellationSafe: true, completeLimits: true },
        compile: async () => ({}),
        run: async () => ({ verdict: 'OK', stdout: 'correct', timeMs: 1, memoryKiB: 1 }),
        dispose: async () => {
            throw new Error('fixture cleanup failure');
        },
    });
    await assert.rejects(
        execute(
            {
                mode: 'stdin_stdout',
                runtimeId: 'python',
                source: 'not executed',
                execution: {
                    algorithm: { version: 1, mode: 'stdin_stdout', comparison: { kind: 'exact' } },
                    limits,
                    testcases: [{ id: 'case', input: '', expected: 'correct', hidden: false }],
                },
            },
            new AbortController().signal,
        ),
        (error: any) => error.cleanupPending === true && error.code === 'WORKER_CLEANUP_UNCONFIRMED',
    );
});

test('capability attestation is bound to exact clean source, runtime and complete evidence', () => {
    const commit = 'a'.repeat(40);
    const digest = `sha256:${'b'.repeat(64)}`;
    const evidence: any = {
        gate: 'P04_ALGORITHM_MATRIX',
        status: 'pass',
        dirty: false,
        commit,
        runtimeImageDigest: digest,
        harnessVersion: 'codenavi-harness/1',
        contractVersion: 1,
        cancellation: { status: 'pass' },
        resources: { status: 'pass' },
        sandbox: { seccomp: true, fixSymlinkEscape: true },
        runs: RUNTIMES.flatMap((runtime) =>
            ['stdin_stdout', 'function', 'class_sequence'].flatMap((mode) =>
                ['reference', 'mutant'].map((kind) => ({ runtime, mode, kind, status: 'pass', testcases: 2 })),
            ),
        ),
    };
    const verify = (data: any, config: any = {}) => {
        const bytes = Buffer.from(JSON.stringify(data));
        return validateRuntimeAttestation(bytes, {
            runtimeImageDigest: digest,
            sourceCommit: commit,
            evidenceSha256: `sha256:${createHash('sha256').update(bytes).digest('hex')}`,
            ...config,
        });
    };
    assert.equal(verify(evidence).commit, commit);
    assert.equal(verify(evidence).customRunVerified, false);
    assert.equal(verify({ ...evidence, customRunVerified: true }).customRunVerified, false);
    assert.throws(() => verify({ ...evidence, dirty: true }));
    assert.throws(() => verify({ ...evidence, runs: evidence.runs.slice(1) }));
    assert.throws(() => verify({ ...evidence, cancellation: { status: 'not-run' } }));
    assert.throws(() => verify(evidence, { runtimeImageDigest: `sha256:${'c'.repeat(64)}` }));
    assert.throws(() => verify(evidence, { evidenceSha256: `sha256:${'0'.repeat(64)}` }));

    const custom: any = {
        ...evidence,
        cancellation: { status: 'pass', acknowledged: true, elapsedMs: 100 },
        customRun: {
            version: 'codenavi-custom-run/1',
            status: 'pass',
            cells: RUNTIMES.flatMap((runtime) =>
                ['stdin_stdout', 'function', 'class_sequence'].map((mode) => ({
                    runtime,
                    mode,
                    status: 'pass',
                    executions: 2,
                    completedWithoutOracle: true,
                    wrongAnswerUngraded: true,
                })),
            ),
        },
    };
    assert.equal(verify(custom).customRunVerified, true);
    for (const mutation of [
        (data: any) => {
            data.customRun.cells.pop();
        },
        (data: any) => {
            data.customRun.cells[1] = data.customRun.cells[0];
        },
        (data: any) => {
            data.customRun.cells[0].runtime = 'unverified';
        },
        (data: any) => {
            data.customRun.cells[0].executions = 1;
        },
        (data: any) => {
            data.customRun.cells[0].executions = 2.5;
        },
        (data: any) => {
            delete data.customRun.cells[0].completedWithoutOracle;
        },
        (data: any) => {
            data.customRun.cells[0].wrongAnswerUngraded = false;
        },
        (data: any) => {
            data.customRun.version = 'future';
        },
        (data: any) => {
            data.customRun.status = 'not-run';
        },
        (data: any) => {
            data.cancellation.acknowledged = false;
        },
        (data: any) => {
            data.cancellation.elapsedMs = 5000;
        },
    ]) {
        const invalid = structuredClone(custom);
        mutation(invalid);
        assert.throws(() => verify(invalid));
    }
});
