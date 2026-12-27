import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import * as sqlFacade from '../../apps/api/src/executors/sql-executor.ts';
import * as sqlExecutor from '../../apps/api/src/executors/sql/executor.ts';
import {
    requiredSqlChecks as certificateChecks,
    validateSqlCertificate as validateCertificate,
} from '../../apps/api/src/executors/sql/certificate.ts';
import {
    assertSqlResultIdentity,
    sqlJob as protocolSqlJob,
    resultForCore as protocolResultForCore,
} from '../../apps/api/src/executors/sql/protocol-adapter.ts';
import {
    sqlJob,
    resultForCore,
    createSqlExecutor,
    validateSqlCertificate,
    requiredSqlChecks,
} from '../../apps/api/src/executors/sql-executor.ts';

test('SQL facade and track executor re-export certificate and protocol modules by identity', () => {
    assert.equal(sqlFacade.sqlJob, protocolSqlJob);
    assert.equal(sqlFacade.resultForCore, protocolResultForCore);
    assert.equal(sqlFacade.validateSqlCertificate, validateCertificate);
    assert.equal(sqlFacade.requiredSqlChecks, certificateChecks);
    assert.equal(sqlExecutor.sqlJob, protocolSqlJob);
    assert.equal(sqlExecutor.resultForCore, protocolResultForCore);
    assert.equal(sqlExecutor.validateSqlCertificate, validateCertificate);
    assert.equal(sqlExecutor.requiredSqlChecks, certificateChecks);
    assert.equal(sqlFacade.createSqlExecutor, sqlExecutor.createSqlExecutor);
    assert.equal(sqlFacade.registerSqlExecutors, sqlExecutor.registerSqlExecutors);
    assert.deepEqual(certificateChecks, [
        'native reference, null, duplicate, bigint',
        'native protocol and privilege defense',
        'native cancel + destruction',
        'native watchdog + destruction',
        'two concurrent slots preserve separate state',
        'expired manifest recovers abandoned slot',
    ]);
});

test('protocol adapter rejects a response before result conversion when identity does not match', () => {
    const valid = {
        contractVersion: 1,
        identity: { ...identity, sequence: 2 },
        verdict: 'AC',
        reasonCode: 'ACCEPTED',
        passed: 1,
        total: 1,
    };
    assert.equal(protocolResultForCore(job, valid).verdict, 'AC');
    const alternates: Record<string, unknown> = {
        recordId: 'd'.repeat(24),
        domainId: 'other',
        attemptId: 'd'.repeat(32),
        generation: 3,
        leaseToken: 'd'.repeat(48),
    };
    for (const [field, value] of Object.entries(alternates)) {
        const mismatched = { ...valid, identity: { ...valid.identity, [field]: value } };
        assert.throws(() => assertSqlResultIdentity(job, mismatched), /WORKER_IDENTITY_MISMATCH/);
        assert.throws(() => protocolResultForCore(job, mismatched), /WORKER_IDENTITY_MISMATCH/);
    }
    assert.throws(
        () => protocolResultForCore(job, { ...valid, identity: { ...valid.identity, sequence: 1 } }),
        /WORKER_PROTOCOL_MISMATCH/,
    );
});

test('executor rejects a mismatched worker identity response before recording a result', async () => {
    let canceled = false;
    const executor = createSqlExecutor({
        endpoint: 'http://worker:8110',
        token: 't'.repeat(32),
        dialect: 'postgresql',
        runtimeDigest: `sha256:${'1'.repeat(64)}`,
        evidenceRef: 'test',
        fetchImpl: async (url: any) => {
            if (String(url).endsWith('/cancel')) {
                canceled = true;
                return new Response('{"cancelRequested":true}');
            }
            return new Response(
                JSON.stringify({
                    contractVersion: 1,
                    identity: { ...identity, sequence: 2, generation: 3 },
                    verdict: 'AC',
                    reasonCode: 'ACCEPTED',
                    passed: 1,
                    total: 1,
                }),
            );
        },
    });
    await assert.rejects(
        executor.execute(job, new AbortController().signal),
        (error: any) =>
            error.cleanupPending === true &&
            error.code === 'WORKER_CLEANUP_UNCONFIRMED' &&
            error.cause?.message === 'WORKER_IDENTITY_MISMATCH',
    );
    assert.equal(canceled, true);
});

const identity = {
    recordId: 'a'.repeat(24),
    domainId: 'school',
    attemptId: 'b'.repeat(32),
    generation: 2,
    leaseToken: 'c'.repeat(48),
    sequence: 1,
};
const job = {
    ...identity,
    mode: 'sql_query',
    runtimeId: 'postgresql',
    purpose: 'submit',
    source: 'SELECT n FROM nums',
    revisionId: 'r',
    execution: {
        limits: { wallMs: 2000, maxSourceBytes: 65536, outputBytes: 1000000 },
        sql: { dialects: { postgresql: { dialect: 'postgresql', tables: ['nums'], columns: [{ name: 'n', type: 'integer' }] } } },
        testcases: [
            {
                id: 'h',
                hidden: true,
                input: { postgresql: { schema: ['CREATE TABLE nums(n BIGINT)'], seed: ['INSERT INTO nums VALUES(9007199254740993)'] } },
                expected: { postgresql: { columns: [{ name: 'n', type: 'integer' }], rows: [[{ type: 'integer', value: '9007199254740993' }]] } },
            },
        ],
    },
};

test('native SQL adapter retains dialect, private identity, precision and digest', () => {
    const wire = sqlJob(job);
    assert.equal(wire.datasets[0].visibility, 'hidden');
    assert.equal(wire.datasets[0].expected.rows[0][0].value, '9007199254740993');
    assert.match(wire.testPackageDigest, /^sha256:[a-f0-9]{64}$/);
    assert.throws(() => sqlJob({ ...job, runtimeId: 'mysql' }));
});

test('worker identity and private diagnostics cannot bypass finalizer', () => {
    const response = {
        contractVersion: 1,
        identity: { ...identity, sequence: 2 },
        verdict: 'WA',
        reasonCode: 'RESULT_MISMATCH',
        timingMs: { query: 2, prepare: 100 },
        stdout: 'HIDDEN_CANARY',
        feedback: [{ actual: 'HIDDEN_CANARY' }],
    };
    assert.equal(JSON.stringify(resultForCore(job, response)).includes('HIDDEN_CANARY'), false);
    assert.equal(resultForCore(job, response).timeMs, 2);
    assert.throws(() => resultForCore(job, { ...response, identity: { ...response.identity, generation: 1 } }));
});

test('cancel sends explicit full-identity request and waits for terminal worker cleanup', async () => {
    const controller = new AbortController();
    let finish: () => void;
    const calls: string[] = [];
    const fetchImpl = async (url: any) => {
        calls.push(String(url));
        if (String(url).endsWith('/execute')) {
            return await new Promise<Response>((resolve) => {
                finish = () =>
                    resolve(
                        new Response(
                            JSON.stringify({
                                contractVersion: 1,
                                identity: { ...identity, sequence: 2 },
                                verdict: 'SE',
                                reasonCode: 'CANCELED',
                                timingMs: { query: 0 },
                            }),
                        ),
                    );
            });
        }
        finish!();
        return new Response('{"cancelRequested":true}');
    };
    const executor = createSqlExecutor({
        endpoint: 'http://worker:8110',
        token: 't'.repeat(32),
        dialect: 'postgresql',
        runtimeDigest: `sha256:${'1'.repeat(64)}`,
        evidenceRef: 'test',
        fetchImpl,
    });
    const promise = executor.execute(job, controller.signal);
    controller.abort();
    await promise;
    assert.ok(calls.some((x) => x.endsWith('/v1/cancel')));
});

test('pre-existing abort cancel is reused once when identity mismatch rejects', async () => {
    const controller = new AbortController();
    let cancelCalls = 0;
    let executeStarted!: () => void;
    let resolveExecute!: (response: Response) => void;
    let releaseCancel!: () => void;
    const started = new Promise<void>((resolve) => {
        executeStarted = resolve;
    });
    const cancelGate = new Promise<void>((resolve) => {
        releaseCancel = resolve;
    });
    const executor = createSqlExecutor({
        endpoint: 'http://worker:8110',
        token: 't'.repeat(32),
        dialect: 'postgresql',
        runtimeDigest: `sha256:${'1'.repeat(64)}`,
        evidenceRef: 'test',
        fetchImpl: async (url: any) => {
            if (String(url).endsWith('/cancel')) {
                cancelCalls += 1;
                await cancelGate;
                return new Response('{"cancelRequested":true}');
            }
            executeStarted();
            return await new Promise<Response>((resolve) => {
                resolveExecute = resolve;
            });
        },
    });
    const promise = executor.execute(job, controller.signal);
    await started;
    controller.abort();
    resolveExecute(
        new Response(
            JSON.stringify({
                contractVersion: 1,
                identity: { ...identity, sequence: 2, generation: 3 },
                verdict: 'AC',
                reasonCode: 'ACCEPTED',
                passed: 1,
                total: 1,
            }),
        ),
    );
    // The abort already created the cancel promise; releasing it lets cleanup confirm.
    setImmediate(releaseCancel);
    await assert.rejects(
        promise,
        (error: any) =>
            error.cleanupPending === true &&
            error.code === 'WORKER_CLEANUP_UNCONFIRMED' &&
            error.cause?.message === 'WORKER_IDENTITY_MISMATCH',
    );
    assert.equal(cancelCalls, 1);
});

test('WA completed dataset is not a passed dataset', () => {
    const response = {
        contractVersion: 1,
        identity: { ...identity, sequence: 2 },
        verdict: 'WA',
        reasonCode: 'RESULT_MISMATCH',
        completedDatasets: 1,
        totalDatasets: 3,
        passed: 0,
        total: 3,
    };
    assert.equal(resultForCore(job, response).passed, 0);
});

test('transport failure requests cancel and reports cleanup uncertainty', async () => {
    let canceled = false;
    const executor = createSqlExecutor({
        endpoint: 'http://worker:8110',
        token: 't'.repeat(32),
        dialect: 'postgresql',
        runtimeDigest: `sha256:${'1'.repeat(64)}`,
        evidenceRef: 'test',
        fetchImpl: async (url: any, options: any) => {
            if (String(url).endsWith('/cancel')) {
                canceled = true;
                return new Response('{}');
            }
            assert.equal(JSON.parse(options.body).runtimeImageDigest, `sha256:${'1'.repeat(64)}`);
            throw new Error('network lost');
        },
    });
    await assert.rejects(executor.execute(job, new AbortController().signal), (e: any) => e.cleanupPending === true);
    assert.equal(canceled, true);
});

test('SQL certification binds exact evidence, deployed source and native cancellation gates', () => {
    const report = {
        contractVersion: 1,
        gate: 'sql-native',
        passed: true,
        status: 'pass',
        sourceCommit: 'a'.repeat(40),
        sourceTreeVerified: true,
        dialect: 'postgresql',
        checks: requiredSqlChecks.map((gate) => ({ gate, status: 'pass' })),
        environment: {
            hostPlatform: 'linux',
            hostOs: 'posix',
            containerNetwork: 'none',
            databaseTransport: 'unix-socket',
            socketMountPresent: true,
            productionIsolationEvidence: true,
        },
        dialects: {
            postgresql: {
                passed: true,
                cancellationSafe: true,
                imageId: `sha256:${'b'.repeat(64)}`,
                runtimeDigest: `sha256:${'c'.repeat(64)}`,
                evidenceRef: 'native-pg.json',
            },
        },
    };
    const bytes = Buffer.from(JSON.stringify(report));
    const config = {
        sourceCommit: report.sourceCommit,
        evidenceSha256: `sha256:${createHash('sha256').update(bytes).digest('hex')}`,
    };
    assert.equal(validateSqlCertificate(bytes, config).dialects.postgresql.cancellationSafe, true);
    assert.throws(() => validateSqlCertificate(bytes, { ...config, sourceCommit: 'd'.repeat(40) }));
    assert.throws(() => validateSqlCertificate(Buffer.from(JSON.stringify({ ...report, gate: 'sql-content-native' })), config));
    const unverifiedBytes = Buffer.from(JSON.stringify({ ...report, sourceTreeVerified: false }));
    assert.throws(
        () =>
            validateSqlCertificate(unverifiedBytes, {
                ...config,
                evidenceSha256: `sha256:${createHash('sha256').update(unverifiedBytes).digest('hex')}`,
            }),
        (error: any) => error.message === 'SQL_SOURCE_TREE_UNVERIFIED',
    );
    const windowsBytes = Buffer.from(
        JSON.stringify({
            ...report,
            environment: {
                hostPlatform: 'win32',
                hostOs: 'nt',
                containerNetwork: 'bridge',
                databaseTransport: 'loopback-tcp',
                socketMountPresent: false,
                productionIsolationEvidence: false,
            },
        }),
    );
    assert.throws(
        () =>
            validateSqlCertificate(windowsBytes, {
                ...config,
                evidenceSha256: `sha256:${createHash('sha256').update(windowsBytes).digest('hex')}`,
            }),
        (error: any) => error.message === 'SQL_ISOLATION_ENVIRONMENT_UNVERIFIED',
    );
    const missing = Buffer.from(JSON.stringify({ ...report, checks: [] }));
    assert.throws(() =>
        validateSqlCertificate(missing, { ...config, evidenceSha256: `sha256:${createHash('sha256').update(missing).digest('hex')}` }),
    );
});
