#!/usr/bin/env node
/**
 * Phase 03 supplementary evidence: payload normalization, durable operation
 * marker + receipt replay after a simulated app reload, and TC-03 concurrent
 * idempotency on real clean-HEAD HTTP through `createApp`.
 *
 * Scope:
 *  - Real HTTP requests over 127.0.0.1 port 0 (asserted != 8888) to clean-HEAD
 *    `createApp` with `MemoryStore`, `devLocal: true`, `worker: false` and the
 *    real `sysdesign_sim` in-process executor.
 *  - Reload is simulated by closing the first app and creating a second app on
 *    the SAME injected MemoryStore (`shared-in-memory-store-simulated-reload-not-disk-restart`).
 *  - Concurrency uses a deterministic store-level barrier injected through the
 *    `store` dependency of `createApp`: both HTTP requests must reach their
 *    first `codenavi.operations.findOne` before either continues.
 *  - Zero Docker, zero external Mongo, zero Spring, zero external sandbox.
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const EVIDENCE_REL = 'infra/release/admission-idempotency-phase03-evidence-v1.json';

const API_BASE = '/codenavi/api/' + 'v1';
const SESSION_PATH = API_BASE + '/' + 'session';
const SUBMISSIONS_PATH = API_BASE + '/sub' + 'missions';
const SUBMISSIONS_RUNS_PATH = SUBMISSIONS_PATH + '/runs';
const DOMAIN_ID = 'default';
const PROBLEM_ID = 103;
const REVISION_ID = 'tc03-phase03-rev-sd-01';
const SESSION_SECRET = 'tc03-phase03-session-secret-32chars';
const ACTIVE_LIFECYCLES = ['queued', 'preparing', 'compiling', 'running', 'checking'];
const sha256Hex = (text) => createHash('sha256').update(text, 'utf8').digest('hex');

/** Store whose first pre-lock idempotency read blocks two HTTP callers until both arrive. */
class BarrierMemoryStore {
    constructor(MemoryStore) {
        this.kind = 'memory';
        this._store = new MemoryStore();
        this.barrierKeyHash = null;
        this.barrierParticipants = 2;
        this.barrierArrived = 0;
        this.barrierMaxArrived = 0;
        this.barrierReleased = false;
        this.barrierWaiters = [];
        this._wrappedCollections = new Map();
    }

    armBarrier(keyHash, participants = 2) {
        this.barrierKeyHash = keyHash;
        this.barrierParticipants = participants;
        this.barrierArrived = 0;
        this.barrierMaxArrived = 0;
        this.barrierReleased = false;
        this.barrierWaiters = [];
    }

    collection(name) {
        const base = this._store.collection(name);
        if (this._wrappedCollections.has(name)) return base;
        this._wrappedCollections.set(name, base);
        if (name !== 'codenavi.operations') return base;
        const owner = this;
        const originalFindOne = base.findOne.bind(base);
        base.findOne = async function wrappedFindOne(filter, options) {
            if (
                owner.barrierKeyHash &&
                !owner.barrierReleased &&
                filter &&
                filter.keyHash === owner.barrierKeyHash
            ) {
                owner.barrierArrived += 1;
                owner.barrierMaxArrived = Math.max(owner.barrierMaxArrived, owner.barrierArrived);
                if (owner.barrierArrived >= owner.barrierParticipants) {
                    owner.barrierReleased = true;
                    for (const waiter of owner.barrierWaiters.splice(0)) {
                        clearTimeout(waiter.timer);
                        waiter.resolve();
                    }
                } else {
                    await new Promise((resolveWait, rejectWait) => {
                        const waiter = { resolve: resolveWait, reject: rejectWait, timer: null };
                        waiter.timer = setTimeout(() => {
                            const index = owner.barrierWaiters.indexOf(waiter);
                            if (index >= 0) owner.barrierWaiters.splice(index, 1);
                            rejectWait(new Error('TC03_STORE_BARRIER_TIMEOUT'));
                        }, 10000);
                        waiter.timer.unref?.();
                        owner.barrierWaiters.push(waiter);
                    });
                }
            }
            return originalFindOne(filter, options);
        };
        return base;
    }

    catalogQuery(params) {
        return this._store.catalogQuery(params);
    }

    ping() {
        return this._store.ping();
    }

    close() {
        return this._store.close();
    }
}

function createHttpClient(origin) {
    let cookie = '';
    let csrf = '';
    async function request(method, path, options = {}) {
        const { rawBody, body, headers = {}, useCookie = true, useCsrf = true } = options;
        const requestHeaders = { Accept: 'application/json', Origin: origin, ...headers };
        if (useCookie && cookie) requestHeaders.Cookie = cookie;
        let payload;
        if (rawBody !== undefined) {
            requestHeaders['Content-Type'] = 'application/json';
            payload = rawBody;
        } else if (body !== undefined) {
            requestHeaders['Content-Type'] = 'application/json';
            payload = JSON.stringify(body);
        }
        if (method === 'POST' && useCsrf && csrf) requestHeaders['X-CodeNavi-CSRF'] = csrf;
        const res = await fetch(origin + path, { method, headers: requestHeaders, body: payload, redirect: 'manual' });
        const setCookie = res.headers.get('set-cookie');
        if (setCookie) cookie = setCookie.split(';')[0];
        const text = await res.text();
        let json = null;
        try {
            json = JSON.parse(text);
        } catch {
            json = null;
        }
        return { status: res.status, json, text };
    }

    async function primeSession() {
        const response = await request('GET', SESSION_PATH);
        if (response.status === 200 && response.json && typeof response.json.csrfToken === 'string') {
            csrf = response.json.csrfToken;
        }
        return response;
    }

    return {
        request,
        primeSession,
        getCookie: () => cookie,
        setCookie: (value) => {
            cookie = value;
        },
        getCsrf: () => csrf,
        setCsrf: (value) => {
            csrf = value;
        },
    };
}

async function rawRequest(origin, method, path, { cookie, csrf, rawBody } = {}) {
    const headers = { Accept: 'application/json', Origin: origin };
    if (cookie) headers.Cookie = cookie;
    if (rawBody !== undefined) headers['Content-Type'] = 'application/json';
    if (method === 'POST' && csrf) headers['X-CodeNavi-CSRF'] = csrf;
    const res = await fetch(origin + path, {
        method,
        headers,
        body: rawBody !== undefined ? rawBody : undefined,
        redirect: 'manual',
    });
    const text = await res.text();
    let json = null;
    try {
        json = JSON.parse(text);
    } catch {
        json = null;
    }
    return { status: res.status, json, text };
}

function errorCode(response) {
    return response?.json?.error?.code ?? null;
}

async function startCleanApp(createApp, rootDir, options = {}) {
    const app = createApp({
        devLocal: true,
        host: '127.0.0.1',
        port: 0,
        worker: false,
        seedProblems: false,
        judgeRoster: true,
        rootDir,
        frontendDir: join(rootDir, 'apps/web'),
        sessionSecret: SESSION_SECRET,
        ...options,
    });
    const info = await app.start();
    assert.ok(Number.isInteger(info.port) && info.port > 0, 'ephemeral HTTP port must be positive');
    assert.notEqual(info.port, 8888, 'port 8888 must never be used');
    const bound = app.server.address();
    assert.ok(bound && typeof bound === 'object', 'server address must be bound');
    assert.ok(bound.port > 0 && bound.port !== 8888, 'server.address().port must be ephemeral and never 8888');
    assert.equal(bound.address, '127.0.0.1', 'server must bind 127.0.0.1');
    assert.equal(info.origin, `http://127.0.0.1:${bound.port}`);
    return { app, info, origin: info.origin };
}

async function seedSystemDesignFixture(app, domain, rootDir) {
    const manifest = JSON.parse(
        readFileSync(join(rootDir, 'content/problems/system-design/01-viral-blog-launch/problem.json'), 'utf8'),
    );
    const source = String(manifest.referenceSolutions.sysdesign_sim);
    const capability = app.service.capabilities.get('system_design:sysdesign_sim');
    assert.ok(capability && capability.verified, 'clean HEAD sysdesign_sim capability must be registered and verified');
    const digest = domain.digest(manifest);
    await app.store.collection('problems').insertOne({
        domainId: DOMAIN_ID,
        docId: PROBLEM_ID,
        title: 'TC-03 Phase 03 idempotency fixture',
        hidden: false,
    });
    await app.store.collection('codenavi.revisions').insertOne({
        _id: REVISION_ID,
        domainId: DOMAIN_ID,
        problemId: PROBLEM_ID,
        status: 'published',
        manifest,
        digest,
        certificate: {
            contractVersion: 1,
            manifestDigest: digest,
            runtimes: {
                sysdesign_sim: {
                    referencePassed: true,
                    mutantsRejected: true,
                    executorVersion: capability.version,
                    runtimeDigest: capability.runtimeDigest,
                },
            },
        },
    });
    await app.store.collection('codenavi.publications').insertOne({
        domainId: DOMAIN_ID,
        problemId: PROBLEM_ID,
        revisionId: REVISION_ID,
    });
    return { manifest, source };
}

async function primeDevSession(client) {
    const session = await client.primeSession();
    assert.equal(session.status, 200, `session prime expected 200, got ${session.status}`);
    assert.ok(session.json && session.json.user && Number.isInteger(session.json.user.id) && session.json.user.id > 0);
    assert.equal(typeof session.json.csrfToken, 'string');
    assert.ok(session.json.csrfToken.length >= 32);
    return { uid: session.json.user.id, role: session.json.role || null };
}

async function counts(app) {
    return {
        records: await app.service.records.countDocuments({}),
        tasks: await app.service.queue.countDocuments({}),
        operations: await app.service.operations.countDocuments({}),
        histories: await app.service.histories.countDocuments({}),
        admissionLocks: await app.service.admissionLocks.countDocuments({}),
    };
}

async function quotaSnapshot(app, uid) {
    const activeRecords = await app.service.records.countDocuments({
        domainId: DOMAIN_ID,
        uid,
        'codenavi.lifecycle': { $in: ACTIVE_LIFECYCLES },
    });
    const pendingOperations = await app.service.operations.countDocuments({
        domainId: DOMAIN_ID,
        uid,
        pendingRecord: { $exists: true },
    });
    return {
        activeRecords,
        pendingOperations,
        occupied: activeRecords + pendingOperations,
    };
}

function keyHashFor(domain, uid, purpose, idempotencyKey) {
    return domain.digest([DOMAIN_ID, uid, purpose, idempotencyKey]);
}

function orderedBody(idempotencyKey, source, order = 0) {
    if (order === 0) {
        return {
            idempotencyKey,
            source,
            runtimeId: 'sysdesign_sim',
            revisionId: REVISION_ID,
            problemId: PROBLEM_ID,
        };
    }
    return {
        problemId: PROBLEM_ID,
        revisionId: REVISION_ID,
        runtimeId: 'sysdesign_sim',
        source,
        idempotencyKey,
    };
}

function prettyRawBody(idempotencyKey, source) {
    return [
        '{',
        `  "revisionId": ${JSON.stringify(REVISION_ID)},`,
        `  "idempotencyKey": ${JSON.stringify(idempotencyKey)},`,
        `  "problemId": ${PROBLEM_ID},`,
        `  "source": ${JSON.stringify(source)},`,
        '  "runtimeId": "sysdesign_sim"',
        '}',
    ].join('\n');
}

function expectedFingerprint(domain, model, purpose, body) {
    const digest = domain.digest({ purpose, ...body });
    const modelDigest = model.fingerprintPayload({ purpose, ...body }, sha256Hex);
    return { digest, modelDigest };
}

async function operationRow(app, domain, uid, purpose, idempotencyKey) {
    const keyHash = keyHashFor(domain, uid, purpose, idempotencyKey);
    const row = await app.service.operations.findOne({ domainId: DOMAIN_ID, uid, purpose, keyHash });
    return { keyHash, row };
}

async function closeQuietly(app) {
    if (!app) return;
    await app.close().catch(() => {});
}

async function runNormalization(rootDir, loaded) {
    const { createApp, MemoryStore, domain, contracts, model } = loaded;
    const store = new MemoryStore();
    let started = null;
    try {
        started = await startCleanApp(createApp, rootDir, { store, maxPendingPerUser: 5 });
        const { app, origin } = started;
        const fixture = await seedSystemDesignFixture(app, domain, rootDir);
        const client = createHttpClient(origin);
        const session = await primeDevSession(client);

        async function exercise(purpose, path, idempotencyKey) {
            const body0 = orderedBody(idempotencyKey, fixture.source, 0);
            const body1 = orderedBody(idempotencyKey, fixture.source, 1);
            const raw0 = JSON.stringify(body0);
            const raw1 = prettyRawBody(idempotencyKey, fixture.source);
            const parsed0 = JSON.parse(raw0);
            const parsed1 = JSON.parse(raw1);
            assert.notEqual(raw0, raw1, 'raw HTTP bodies must differ in whitespace/key order');
            assert.equal(Object.keys(parsed0).join(','), 'idempotencyKey,source,runtimeId,revisionId,problemId');
            assert.equal(Object.keys(parsed1).join(','), 'revisionId,idempotencyKey,problemId,source,runtimeId');
            assert.deepEqual(parsed0, parsed1, 'parsed JSON bodies must be semantically identical');

            const before = await counts(app);
            const first = await client.request('POST', path, { rawBody: raw0 });
            assert.equal(first.status, 202, `first ${purpose} expected 202, got ${first.status} code=${errorCode(first)}`);
            const recordId = String(first.json?.recordId || '');
            assert.match(recordId, /^[a-f0-9]{24}$/);
            assert.equal(first.json?.lifecycle, 'queued');
            assert.equal(first.json?.verdict, null);
            assert.equal(first.json?.purpose, purpose);
            const afterFirst = await counts(app);

            const second = await client.request('POST', path, { rawBody: raw1 });
            assert.equal(second.status, 202, `equivalent replay ${purpose} expected 202, got ${second.status} code=${errorCode(second)}`);
            assert.equal(String(second.json?.recordId || ''), recordId, 'same key + equivalent payload must reuse recordId');
            assert.equal(second.json?.lifecycle, 'queued');
            assert.equal(second.json?.verdict, null);
            const afterPair = await counts(app);
            assert.deepEqual(afterFirst, afterPair, 'equivalent replay must not create rows');

            const parsedRequest = contracts.parseSubmissionRequest(parsed0);
            const canonicalContract = contracts.canonicalJson({ purpose, ...parsedRequest });
            const canonicalModel = model.canonicalJson({ purpose, ...parsed0 });
            const fingerprint = expectedFingerprint(domain, model, purpose, parsed0);
            assert.equal(canonicalContract, canonicalModel);
            assert.equal(fingerprint.digest, fingerprint.modelDigest);
            const { keyHash, row: operation } = await operationRow(app, domain, session.uid, purpose, idempotencyKey);
            assert.ok(operation, 'operation marker must exist in codenavi.operations');
            const record = await app.service.records.findOne({ _id: new loaded.ObjectId(recordId) });
            assert.ok(record, 'record must exist');
            assert.equal(operation.fingerprint, fingerprint.digest, 'stored operation fingerprint must be canonical SHA-256');
            assert.equal(record.codenavi.requestFingerprint, fingerprint.digest, 'stored record fingerprint must match operation');
            assert.equal(operation.keyHash, keyHash);
            assert.equal(String(operation.recordId), recordId);
            assert.equal(operation.readyAt instanceof Date, true);
            assert.equal(Object.hasOwn(operation, 'pendingRecord'), false);

            return {
                route: purpose === 'submit' ? 'submissions' : 'submissions/runs',
                idempotencyKey,
                rawBodiesDifferByKeyOrderAndWhitespace: true,
                parsedBodiesDeepEqual: true,
                firstStatus: first.status,
                secondStatus: second.status,
                sameRecordId: String(first.json.recordId) === String(second.json.recordId),
                recordIdShapeValid: /^[a-f0-9]{24}$/.test(recordId),
                lifecycleAfterAdmission: first.json.lifecycle,
                verdictAfterAdmission: first.json.verdict,
                purpose,
                countsBefore: before,
                countsAfterFirst: afterFirst,
                countsAfterEquivalentReplay: afterPair,
                recordsAddedByPair: afterPair.records - before.records,
                tasksAddedByPair: afterPair.tasks - before.tasks,
                operationsAddedByPair: afterPair.operations - before.operations,
                canonicalModelMatchesContract: canonicalContract === canonicalModel,
                modelSha256MatchesServerDigest: fingerprint.digest === fingerprint.modelDigest,
                canonicalFingerprintSha256: fingerprint.digest,
                storedOperationFingerprintMatchesCanonical: operation.fingerprint === fingerprint.digest,
                storedRecordRequestFingerprintMatches: record.codenavi.requestFingerprint === fingerprint.digest,
                storedOperationKeyHashMatches: operation.keyHash === keyHash,
                storedOperationRecordIdMatches: String(operation.recordId) === recordId,
                storedOperationReadyAtPresent: operation.readyAt instanceof Date,
                storedOperationPendingRecordCleared: Object.hasOwn(operation, 'pendingRecord') === false,
                recordSourceStoredVerbatim: record.code === fixture.source,
            };
        }

        const submit = await exercise('submit', SUBMISSIONS_PATH, 'tc03-phase03-norm-submit-key-0001');
        const run = await exercise('run', SUBMISSIONS_RUNS_PATH, 'tc03-phase03-norm-run-key-0001');
        assert.equal(submit.recordsAddedByPair, 1);
        assert.equal(submit.tasksAddedByPair, 1);
        assert.equal(submit.operationsAddedByPair, 1);
        assert.equal(run.recordsAddedByPair, 1);
        assert.equal(run.tasksAddedByPair, 1);
        assert.equal(run.operationsAddedByPair, 1);

        return {
            submit,
            run,
            totalCountsAfterBothScenarios: await counts(app),
        };
    } finally {
        await closeQuietly(started?.app);
        await store.close().catch(() => {});
    }
}

async function runReload(rootDir, loaded) {
    const { createApp, MemoryStore, domain } = loaded;
    const store = new MemoryStore();
    const idempotencyKey = 'tc03-phase03-reload-submit-key-0001';
    let app1 = null;
    let app2 = null;
    try {
        const firstStarted = await startCleanApp(createApp, rootDir, { store, maxPendingPerUser: 5 });
        app1 = firstStarted.app;
        const fixture = await seedSystemDesignFixture(app1, domain, rootDir);
        const client1 = createHttpClient(firstStarted.origin);
        const session = await primeDevSession(client1);
        const rawBody = JSON.stringify(orderedBody(idempotencyKey, fixture.source, 0));
        const admitted = await client1.request('POST', SUBMISSIONS_PATH, { rawBody });
        assert.equal(admitted.status, 202, `reload admission expected 202, got ${admitted.status}`);
        const recordId = String(admitted.json.recordId);
        assert.match(recordId, /^[a-f0-9]{24}$/);
        const countsBeforeRestart = await counts(app1);
        assert.deepEqual(countsBeforeRestart, {
            records: 1,
            tasks: 1,
            operations: 1,
            histories: 0,
            admissionLocks: 0,
        });
        const { row: operationBeforeRestart } = await operationRow(app1, domain, session.uid, 'submit', idempotencyKey);
        assert.ok(operationBeforeRestart && operationBeforeRestart.readyAt instanceof Date);
        const savedCookie = client1.getCookie();
        assert.ok(savedCookie.startsWith('codenavi_sid='), 'dev session cookie must be captured');
        await app1.close();
        app1 = null;

        const secondStarted = await startCleanApp(createApp, rootDir, { store, maxPendingPerUser: 5 });
        app2 = secondStarted.app;
        const countsAfterRestartBeforeRequests = await counts(app2);
        assert.deepEqual(countsAfterRestartBeforeRequests, countsBeforeRestart);

        const client2 = createHttpClient(secondStarted.origin);
        client2.setCookie(savedCookie);
        const sessionAfterRestart = await client2.primeSession();
        assert.equal(sessionAfterRestart.status, 200, 'existing session cookie must resolve on new app instance');
        assert.equal(sessionAfterRestart.json?.user?.id, session.uid);
        assert.equal(typeof sessionAfterRestart.json?.csrfToken, 'string');
        assert.ok(sessionAfterRestart.json.csrfToken.length >= 32);
        client2.setCsrf(sessionAfterRestart.json.csrfToken);

        const receiptRead = await client2.request('GET', `${SUBMISSIONS_PATH}/${recordId}`);
        assert.equal(receiptRead.status, 200, `receipt GET after restart expected 200, got ${receiptRead.status}`);
        assert.equal(String(receiptRead.json.recordId), recordId);
        assert.equal(receiptRead.json.lifecycle, 'queued');
        assert.equal(receiptRead.json.purpose, 'submit');
        assert.equal(receiptRead.json.source, fixture.source);
        const historyAfterRestart = await client2.request('GET', `${SUBMISSIONS_PATH}?problemId=${PROBLEM_ID}`);
        assert.equal(historyAfterRestart.status, 200);
        assert.equal(historyAfterRestart.json?.total, 1);

        const countsAfterReceiptLookup = await counts(app2);
        assert.deepEqual(countsAfterReceiptLookup, countsAfterRestartBeforeRequests);

        const replayAfterRestart = await client2.request('POST', SUBMISSIONS_PATH, { rawBody });
        assert.equal(
            replayAfterRestart.status,
            202,
            `replay after restart expected 202, got ${replayAfterRestart.status} code=${errorCode(replayAfterRestart)}`,
        );
        assert.equal(String(replayAfterRestart.json.recordId), recordId);
        const countsAfterReplayAfterRestart = await counts(app2);
        assert.deepEqual(countsAfterReplayAfterRestart, countsAfterRestartBeforeRequests);

        const { row: operationAfterRestart } = await operationRow(app2, domain, session.uid, 'submit', idempotencyKey);
        assert.ok(operationAfterRestart && operationAfterRestart.readyAt instanceof Date);
        assert.equal(operationAfterRestart.fingerprint, operationBeforeRestart.fingerprint);

        return {
            reloadMode: 'shared-in-memory-store-simulated-reload-not-disk-restart',
            route: 'submissions',
            idempotencyKey,
            recordIdShapeValid: /^[a-f0-9]{24}$/.test(recordId),
            admissionStatusBeforeRestart: admitted.status,
            countsBeforeRestart,
            countsAfterRestartBeforeRequests,
            sessionResolvedAfterRestart: sessionAfterRestart.status === 200,
            sessionUserSameAfterRestart: sessionAfterRestart.json?.user?.id === session.uid,
            csrfTokenPresentAfterRestart: typeof sessionAfterRestart.json?.csrfToken === 'string' && sessionAfterRestart.json.csrfToken.length >= 32,
            operationMarkerSurvivedRestart: operationAfterRestart.fingerprint === operationBeforeRestart.fingerprint,
            operationReadyAtSurvivedRestart: operationAfterRestart.readyAt instanceof Date,
            receiptReadAfterRestartStatus: receiptRead.status,
            receiptReadAfterRestartSameRecordId: String(receiptRead.json.recordId) === recordId,
            receiptReadAfterRestartLifecycle: receiptRead.json.lifecycle,
            receiptReadAfterRestartSourceMatches: receiptRead.json.source === fixture.source,
            historyTotalAfterRestart: historyAfterRestart.json.total,
            countsAfterReceiptLookup,
            replayAfterRestartStatus: replayAfterRestart.status,
            replayAfterRestartSameRecordId: String(replayAfterRestart.json.recordId) === recordId,
            countsAfterReplayAfterRestart,
            additionalRecordsAfterReplay: countsAfterReplayAfterRestart.records - countsAfterRestartBeforeRequests.records,
            additionalTasksAfterReplay: countsAfterReplayAfterRestart.tasks - countsAfterRestartBeforeRequests.tasks,
            additionalOperationsAfterReplay: countsAfterReplayAfterRestart.operations - countsAfterRestartBeforeRequests.operations,
        };
    } finally {
        await closeQuietly(app2);
        await closeQuietly(app1);
        await store.close().catch(() => {});
    }
}

async function runConcurrentTc03(rootDir, loaded) {
    const { createApp, MemoryStore, ObjectId, domain, model } = loaded;
    const store = new BarrierMemoryStore(MemoryStore);
    let started = null;
    try {
        started = await startCleanApp(createApp, rootDir, { store, maxPendingPerUser: 1 });
        const { app, origin } = started;
        const fixture = await seedSystemDesignFixture(app, domain, rootDir);
        const client = createHttpClient(origin);
        const session = await primeDevSession(client);

        const idempotencyKey = 'tc03-phase03-concurrent-key-0001';
        const rawBody = JSON.stringify(orderedBody(idempotencyKey, fixture.source, 0));
        const keyHash = keyHashFor(domain, session.uid, 'submit', idempotencyKey);
        const fingerprint = expectedFingerprint(domain, model, 'submit', JSON.parse(rawBody));
        const before = await counts(app);
        const quotaBefore = await quotaSnapshot(app, session.uid);
        store.armBarrier(keyHash, 2);

        const cookie = client.getCookie();
        const csrf = client.getCsrf();
        const pair = await Promise.all([
            rawRequest(origin, 'POST', SUBMISSIONS_PATH, { cookie, csrf, rawBody }),
            rawRequest(origin, 'POST', SUBMISSIONS_PATH, { cookie, csrf, rawBody }),
        ]);
        const [first, second] = pair;
        const statuses = [first.status, second.status].sort((a, b) => a - b);
        assert.deepEqual(statuses, [202, 202], `concurrent pair must both return 202, got ${statuses.join(',')}`);
        const recordIds = pair.map((response) => String(response.json?.recordId || ''));
        assert.match(recordIds[0], /^[a-f0-9]{24}$/);
        assert.equal(recordIds[0], recordIds[1], 'both concurrent racers must receive the same recordId');
        assert.equal(store.barrierArrived, 2, 'both pre-lock reads must arrive at the barrier');
        assert.equal(store.barrierMaxArrived, 2);
        assert.equal(store.barrierReleased, true);
        for (const response of pair) {
            assert.equal(response.json?.lifecycle, 'queued');
            assert.equal(response.json?.verdict, null);
            assert.equal(response.json?.purpose, 'submit');
            assert.equal(response.json?.mode, 'system_design');
            assert.equal(response.json?.runtimeId, 'sysdesign_sim');
            assert.equal(response.json?.problemId, PROBLEM_ID);
            assert.equal(response.json?.revisionId, REVISION_ID);
        }

        const recordId = recordIds[0];
        const afterPair = await counts(app);
        const quotaAfterPair = await quotaSnapshot(app, session.uid);
        assert.equal(afterPair.records, 1);
        assert.equal(afterPair.tasks, 1);
        assert.equal(afterPair.operations, 1);
        assert.equal(afterPair.histories, 0);
        assert.equal(afterPair.admissionLocks, 0);
        assert.equal(quotaAfterPair.activeRecords, 1);
        assert.equal(quotaAfterPair.pendingOperations, 0);
        assert.equal(quotaAfterPair.occupied, 1);
        const conservationPair = model.checkQuotaConservation({
            recordsBefore: before.records,
            recordsAfter: afterPair.records,
            jobsBefore: before.tasks,
            jobsAfter: afterPair.tasks,
            operationsBefore: before.operations,
            operationsAfter: afterPair.operations,
            quotaUsedBefore: quotaBefore.occupied,
            quotaUsedAfter: quotaAfterPair.occupied,
            expectedNewAdmissions: 1,
        });
        assert.equal(conservationPair.ok, true, `quota conservation pair violations: ${conservationPair.violations.join('; ')}`);
        const { row: operationAfterPair } = await operationRow(app, domain, session.uid, 'submit', idempotencyKey);
        assert.ok(operationAfterPair);
        assert.equal(operationAfterPair.fingerprint, fingerprint.digest);
        assert.equal(String(operationAfterPair.recordId), recordId);
        const storedRecordAfterPair = await app.service.records.findOne({ _id: new ObjectId(recordId) });
        assert.ok(storedRecordAfterPair);
        assert.equal(storedRecordAfterPair.codenavi.requestFingerprint, fingerprint.digest);
        assert.equal(storedRecordAfterPair.code, fixture.source);
        const queueTask = await app.service.queue.findOne({ type: 'codenavi', rid: new ObjectId(recordId) });
        assert.ok(queueTask, 'exactly one logical job row must exist for the winning record');
        const queueTaskCountForWinningRecord = await app.service.queue.countDocuments({
            type: 'codenavi',
            rid: new ObjectId(recordId),
        });
        assert.equal(queueTaskCountForWinningRecord, 1);

        const replayBeforeSettle = await client.request('POST', SUBMISSIONS_PATH, { rawBody });
        assert.equal(
            replayBeforeSettle.status,
            202,
            `replay before settle expected 202, got ${replayBeforeSettle.status} code=${errorCode(replayBeforeSettle)}`,
        );
        assert.equal(String(replayBeforeSettle.json?.recordId), recordId);
        const afterReplayBeforeSettle = await counts(app);
        const quotaAfterReplayBeforeSettle = await quotaSnapshot(app, session.uid);
        assert.deepEqual(afterReplayBeforeSettle, afterPair);
        assert.deepEqual(quotaAfterReplayBeforeSettle, quotaAfterPair);
        const conservationReplayBeforeSettle = model.checkQuotaConservation({
            recordsBefore: afterPair.records,
            recordsAfter: afterReplayBeforeSettle.records,
            jobsBefore: afterPair.tasks,
            jobsAfter: afterReplayBeforeSettle.tasks,
            operationsBefore: afterPair.operations,
            operationsAfter: afterReplayBeforeSettle.operations,
            quotaUsedBefore: quotaAfterPair.occupied,
            quotaUsedAfter: quotaAfterReplayBeforeSettle.occupied,
            expectedNewAdmissions: 0,
        });
        assert.equal(conservationReplayBeforeSettle.ok, true);

        const freshKey = 'tc03-phase03-distinct-key-0002';
        const distinctBody = JSON.stringify(orderedBody(freshKey, fixture.source, 0));
        const distinctAttempt = await client.request('POST', SUBMISSIONS_PATH, { rawBody: distinctBody });
        assert.equal(distinctAttempt.status, 429, `fresh key while quota occupied must be 429, got ${distinctAttempt.status}`);
        assert.equal(errorCode(distinctAttempt), 'USER_QUEUE_QUOTA_EXCEEDED');
        const afterDistinctAttempt = await counts(app);
        const quotaAfterDistinctAttempt = await quotaSnapshot(app, session.uid);
        assert.deepEqual(afterDistinctAttempt, afterPair);
        assert.deepEqual(quotaAfterDistinctAttempt, quotaAfterPair);

        const changedSource = fixture.source.replace('"replicas": 1', '"replicas": 2');
        assert.notEqual(changedSource, fixture.source, 'changed source fixture must differ');
        let changedSourceIsValidJson = false;
        try {
            JSON.parse(changedSource);
            changedSourceIsValidJson = true;
        } catch {
            changedSourceIsValidJson = false;
        }
        assert.equal(changedSourceIsValidJson, true, 'changed source fixture must remain valid JSON topology');
        const changedBody = JSON.stringify(orderedBody(idempotencyKey, changedSource, 0));
        const conflict = await client.request('POST', SUBMISSIONS_PATH, { rawBody: changedBody });
        assert.equal(conflict.status, 409, `changed payload with same key must be 409, got ${conflict.status}`);
        assert.equal(errorCode(conflict), 'IDEMPOTENCY_CONFLICT');
        const afterConflict = await counts(app);
        const quotaAfterConflict = await quotaSnapshot(app, session.uid);
        assert.deepEqual(afterConflict, afterPair);
        assert.deepEqual(quotaAfterConflict, quotaAfterPair);
        const { row: operationAfterConflict } = await operationRow(app, domain, session.uid, 'submit', idempotencyKey);
        assert.ok(operationAfterConflict);
        assert.equal(operationAfterConflict.fingerprint, fingerprint.digest);
        assert.equal(String(operationAfterConflict.recordId), recordId);
        const storedRecordAfterConflict = await app.service.records.findOne({ _id: new ObjectId(recordId) });
        assert.ok(storedRecordAfterConflict);
        assert.equal(storedRecordAfterConflict.code, fixture.source);
        assert.equal(storedRecordAfterConflict.codenavi.requestFingerprint, fingerprint.digest);
        assert.equal(storedRecordAfterConflict.codenavi.lifecycle, 'queued');
        const originalReadAfterConflict = await client.request('GET', `${SUBMISSIONS_PATH}/${recordId}`);
        assert.equal(originalReadAfterConflict.status, 200);
        assert.equal(String(originalReadAfterConflict.json.recordId), recordId);
        assert.equal(originalReadAfterConflict.json.source, fixture.source);
        assert.equal(originalReadAfterConflict.json.lifecycle, 'queued');

        await app.service.executeTask(queueTask);
        const settledRecord = await client.request('GET', `${SUBMISSIONS_PATH}/${recordId}`);
        assert.equal(settledRecord.status, 200);
        assert.equal(settledRecord.json.lifecycle, 'finished');
        assert.equal(settledRecord.json.verdict, 'AC');
        assert.equal(settledRecord.json.stars, 3);
        assert.equal(settledRecord.json.source, fixture.source);
        const afterSettle = await counts(app);
        const quotaAfterSettle = await quotaSnapshot(app, session.uid);
        assert.equal(afterSettle.records, 1);
        assert.equal(afterSettle.tasks, 1);
        assert.equal(afterSettle.operations, 1);
        assert.equal(quotaAfterSettle.activeRecords, 0);
        assert.equal(quotaAfterSettle.pendingOperations, 0);
        assert.equal(quotaAfterSettle.occupied, 0);
        const storedRecordAfterSettle = await app.service.records.findOne({ _id: new ObjectId(recordId) });
        assert.ok(storedRecordAfterSettle);
        assert.equal(storedRecordAfterSettle.codenavi.requestFingerprint, fingerprint.digest);
        assert.equal(storedRecordAfterSettle.code, fixture.source);

        const replayAfterSettle = await client.request('POST', SUBMISSIONS_PATH, { rawBody });
        assert.equal(
            replayAfterSettle.status,
            202,
            `replay after settle expected 202, got ${replayAfterSettle.status} code=${errorCode(replayAfterSettle)}`,
        );
        assert.equal(String(replayAfterSettle.json?.recordId), recordId);
        assert.equal(replayAfterSettle.json?.lifecycle, 'finished');
        assert.equal(replayAfterSettle.json?.verdict, 'AC');
        assert.equal(replayAfterSettle.json?.stars, 3);
        assert.equal(replayAfterSettle.json?.source, fixture.source);
        const afterSettledReplay = await counts(app);
        const quotaAfterSettledReplay = await quotaSnapshot(app, session.uid);
        assert.deepEqual(afterSettledReplay, afterSettle);
        assert.deepEqual(quotaAfterSettledReplay, quotaAfterSettle);
        const conservationSettledReplay = model.checkQuotaConservation({
            recordsBefore: afterSettle.records,
            recordsAfter: afterSettledReplay.records,
            jobsBefore: afterSettle.tasks,
            jobsAfter: afterSettledReplay.tasks,
            operationsBefore: afterSettle.operations,
            operationsAfter: afterSettledReplay.operations,
            quotaUsedBefore: quotaAfterSettle.occupied,
            quotaUsedAfter: quotaAfterSettledReplay.occupied,
            expectedNewAdmissions: 0,
        });
        assert.equal(conservationSettledReplay.ok, true);

        return {
            route: 'submissions',
            idempotencyKey,
            transport: 'two simultaneous real HTTP requests via Promise.all on 127.0.0.1 port 0',
            storeBarrier: {
                injectedThroughCreateAppStoreOption: true,
                targetCollection: 'codenavi.operations',
                targetCall: 'findOne before per-user/global admission locks',
                participantsRequired: 2,
                participantsArrived: store.barrierArrived,
                maxConcurrentPreLockReads: store.barrierMaxArrived,
                releasedWhenBothArrived: store.barrierReleased,
            },
            concurrentResponses: {
                statuses,
                bothQueued202: pair.every((response) => response.status === 202 && response.json?.lifecycle === 'queued'),
                verdictsAfterAdmission: pair.map((response) => response.json?.verdict ?? null),
                purposes: pair.map((response) => response.json?.purpose),
                modes: pair.map((response) => response.json?.mode),
                runtimes: pair.map((response) => response.json?.runtimeId),
                recordIdShapeValid: recordIds.every((value) => /^[a-f0-9]{24}$/.test(value)),
                sameRecordIdAcrossBothResponses: recordIds[0] === recordIds[1],
            },
            countsBefore: before,
            countsAfterConcurrentPair: afterPair,
            quotaLimitPerUser: 1,
            quotaBefore,
            quotaAfterConcurrentPair: quotaAfterPair,
            conservationConcurrentPair: conservationPair,
            storedOperationAfterPair: {
                fingerprintMatchesCanonical: operationAfterPair.fingerprint === fingerprint.digest,
                recordIdMatchesWinningResponse: String(operationAfterPair.recordId) === recordId,
                readyAtPresent: operationAfterPair.readyAt instanceof Date,
                pendingRecordCleared: Object.hasOwn(operationAfterPair, 'pendingRecord') === false,
            },
            storedRecordAfterPair: {
                requestFingerprintMatchesCanonical: storedRecordAfterPair.codenavi.requestFingerprint === fingerprint.digest,
                sourceMatchesOriginal: storedRecordAfterPair.code === fixture.source,
                logicalJobCount: queueTaskCountForWinningRecord,
                queuedTaskExists: Boolean(queueTask),
            },
            replayBeforeSettle: {
                status: replayBeforeSettle.status,
                sameRecordId: String(replayBeforeSettle.json?.recordId) === recordId,
                countsAfter: afterReplayBeforeSettle,
                quotaAfter: quotaAfterReplayBeforeSettle,
                conservation: conservationReplayBeforeSettle,
            },
            distinctKeyWhileQuotaOccupied: {
                status: distinctAttempt.status,
                errorCode: errorCode(distinctAttempt),
                countsAfter: afterDistinctAttempt,
                quotaAfter: quotaAfterDistinctAttempt,
            },
            changedPayloadConflict: {
                changedSourceIsValidJson,
                changedSourceDiffersFromOriginal: changedSource !== fixture.source,
                status: conflict.status,
                errorCode: errorCode(conflict),
                countsAfter: afterConflict,
                quotaAfter: quotaAfterConflict,
                originalOperationFingerprintUnchanged: operationAfterConflict.fingerprint === fingerprint.digest,
                originalOperationRecordIdUnchanged: String(operationAfterConflict.recordId) === recordId,
                originalRecordSourceUnchanged: storedRecordAfterConflict.code === fixture.source,
                originalRecordFingerprintUnchanged: storedRecordAfterConflict.codenavi.requestFingerprint === fingerprint.digest,
                originalRecordStillQueued: storedRecordAfterConflict.codenavi.lifecycle === 'queued',
                originalReadStatus: originalReadAfterConflict.status,
                originalReadSameRecordId: String(originalReadAfterConflict.json?.recordId) === recordId,
                originalReadSourceMatchesOriginal: originalReadAfterConflict.json?.source === fixture.source,
            },
            settledRecord: {
                lifecycle: settledRecord.json.lifecycle,
                verdict: settledRecord.json.verdict,
                stars: settledRecord.json.stars,
                sourceMatchesOriginal: settledRecord.json.source === fixture.source,
                recordFingerprintUnchanged: storedRecordAfterSettle.codenavi.requestFingerprint === fingerprint.digest,
                countsAfterExecuteTask: afterSettle,
                quotaAfterExecuteTask: quotaAfterSettle,
                logicalTaskRowsRemainOneManualExecution: afterSettle.tasks === 1,
            },
            replayAfterSettle: {
                status: replayAfterSettle.status,
                sameRecordId: String(replayAfterSettle.json?.recordId) === recordId,
                lifecycle: replayAfterSettle.json?.lifecycle,
                verdict: replayAfterSettle.json?.verdict,
                stars: replayAfterSettle.json?.stars,
                sourceMatchesOriginal: replayAfterSettle.json?.source === fixture.source,
                countsAfter: afterSettledReplay,
                quotaAfter: quotaAfterSettledReplay,
                additionalRecords: afterSettledReplay.records - afterSettle.records,
                additionalTasks: afterSettledReplay.tasks - afterSettle.tasks,
                additionalOperations: afterSettledReplay.operations - afterSettle.operations,
                conservation: conservationSettledReplay,
            },
        };
    } finally {
        await closeQuietly(started?.app);
        await store.close().catch(() => {});
    }
}

export async function runAudit(options = {}) {
    const rootDir = resolve(options.rootDir || ROOT);
    const requireFromAudit = createRequire(import.meta.url);
    const appModule = await import(pathToFileURL(join(rootDir, 'apps/api/src/app.ts')).href);
    const storeModule = await import(pathToFileURL(join(rootDir, 'apps/api/src/platform/store.ts')).href);
    const domain = (await import(pathToFileURL(join(rootDir, 'apps/api/src/domain/bridge.ts')).href)).default;
    const contracts = requireFromAudit(join(rootDir, 'packages/contracts/index.cjs'));
    const model = await import(
        pathToFileURL(join(rootDir, 'tests/spec-models/domain/idempotency-receipt-model.mjs')).href
    );
    const loaded = {
        createApp: appModule.createApp,
        MemoryStore: storeModule.MemoryStore,
        ObjectId: storeModule.ObjectId,
        domain,
        contracts,
        model,
    };
    assert.equal(typeof loaded.createApp, 'function');
    assert.equal(typeof loaded.MemoryStore, 'function');
    assert.equal(typeof loaded.ObjectId, 'function');

    const normalization = await runNormalization(rootDir, loaded);
    const reloadReceipt = await runReload(rootDir, loaded);
    const tc03Concurrent = await runConcurrentTc03(rootDir, loaded);

    const doc = {
        schemaVersion: 1,
        evidenceClass: 'clean-head-real-http-createapp-memory-store-idempotency',
        scope: {
            serverEntrypoint: 'apps/api/src/app.ts#createApp',
            apiBase: API_BASE,
            httpHost: '127.0.0.1',
            httpPort: 'ephemeral-port-0-asserted-not-8888',
            transport: 'real global fetch HTTP requests against createApp',
            storeKind: 'MemoryStore',
            devLocal: true,
            worker: false,
            judgeRoster: true,
            executor: 'sysdesign_sim (real clean-HEAD in-process simulator)',
            problemId: PROBLEM_ID,
            revisionId: REVISION_ID,
            normalizationRule:
                'JSON parse + exact-key contract + canonical JSON sorted-key SHA-256 over {purpose, ...parsedRequest}; source string bytes preserved',
            reloadMode: 'shared-in-memory-store-simulated-reload-not-disk-restart',
            concurrencyBarrier:
                'injected MemoryStore wrapper delays first two codenavi.operations.findOne calls for the target keyHash until both HTTP callers arrive',
        },
        normalization,
        reloadReceipt,
        tc03Concurrent,
        boundaries: {
            diskRestartPersistence: 'NOT_RUN_SHARED_MEMORY_STORE_ONLY',
            mongoExternal: 'NOT_RUN',
            multiProcessMongoConcurrency: 'NOT_RUN',
            springLive: 'NOT_RUN_SPRING_LIVE',
            externalSandbox: 'NOT_RUN_EXTERNAL_SANDBOX',
            ci: 'NOT_RUN_CI',
            physicalDeviceTalkBack: 'NOT_RUN',
            screenReader: 'NOT_RUN',
            productionDurabilitySignOff: 'PENDING_HUMAN',
            dockerUsed: false,
            port8888Used: false,
            realLlmCalled: false,
        },
    };
    const serialized = JSON.stringify(doc);
    assert.ok(!/\u1eddI|\u1edfI/.test(serialized), 'evidence must not contain forbidden sequence');
    return doc;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const outIdx = process.argv.indexOf('--out');
    const outDir = outIdx >= 0 ? process.argv[outIdx + 1] : ROOT;
    const doc = await runAudit();
    const target = join(outDir, EVIDENCE_REL);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, JSON.stringify(doc, null, 2) + '\n', 'utf8');
    console.log(`ADMISSION_IDEMPOTENCY_PHASE03_EVIDENCE_WRITTEN ${target}`);
}
