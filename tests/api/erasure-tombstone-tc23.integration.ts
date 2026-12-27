/**
 * TC-23 integration evidence on real MongoMemoryServer 7.0.24 (Phase 23, S5).
 *
 * Proves against the REAL HTTP app (port: 0), real MongoStore collections and a
 * trusted in-process fixture executor (never executes learner source):
 *   - A learner submission's source is stored in exactly 3 server-side Mongo
 *     locations: `records.code`, `record.histories.code` (rejudge snapshot) and
 *     `codenavi.operations.pendingRecord.code` (unmaterialized crash reservation).
 *     Queue `tasks` documents do NOT persist source code.
 *   - Erasing learner A redacts all 3 source copies (preserving score/verdict
 *     metadata and audit rows without code) and invalidates reader cache.
 *   - Restoring a pre-erasure backup resurrects the canary in all 3 locations;
 *     BEFORE `replayAfterRestore` completes, the read gate is closed and readers
 *     are refused even though canary bytes are physically back in Mongo. After
 *     replay + verification, all 3 locations (and the whole main DB) have 0 canary
 *     bytes, cache serves none, and a second replay yields identical digest/counts.
 *   - Negative controls: cross-user, cross-domain, forged recordIds, post-erasure
 *     new submissions under an out-of-order older tombstone, malformed tombstones
 *     and missing-key fail-closed gate behavior.
 *
 * Isolation: MongoMemoryServer ONLY (never env Mongo URLs, never port 8888).
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { MongoClient, ObjectId } from 'mongodb';
import { MongoStore } from '../../apps/api/src/platform/store.ts';
import { AuthService } from '../../apps/api/src/contexts/identity/service/auth-service.ts';
import { buildUser } from '../../apps/api/src/domain/constants.ts';
import { createApp } from '../../apps/api/src/app.ts';
import { DATA_OWNERSHIP } from '../../infra/scripts/gates/boundaries.mjs';
import {
    SCOPE_SUBMISSION_SOURCE,
    TOMBSTONE_COLLECTION,
    applyTombstones,
    computeStateDigest,
    computeSubjectHash,
    countCanaryInThreeLocations,
    createReadGate,
    createSourceReader,
    ensureTombstoneLedger,
    eraseLearnerSource,
    exportDatabaseSnapshot,
    recordTombstone,
    replayAfterRestore,
    scanCollectionsForMarkers,
    validateTombstone,
    writeSnapshotFile,
} from './erasure-tombstone-tc23-helper.ts';

const API = '/codenavi/api/v1';
const DOMAIN = 'default';
const OTHER_DOMAIN = 'school';
const PROBLEM_ID = 77;
const SESSION_SECRET = 'tc23-erasure-session-secret-at-least-32-chars';
const ADMIN_PASSWORD = 'tc23 bootstrap admin password long';
const RUNTIME_DIGEST = `sha256:${'c'.repeat(64)}`;
const EXECUTOR_VERSION = 'tc23-trusted-executor-v1';
const ERASURE_KEY = 'tc23-synthetic-erasure-hmac-key-32bytes-minimum!!';
const ERASURE_KEY_ID = 'tc23-key-2026-12';

const suffix = randomUUID().replaceAll('-', '');
const mainDbName = `codenavi_tc23_${suffix}`;
const ledgerDbName = `codenavi_erasure_ledger_${suffix}`;
const indexDbName = `codenavi_tc23_idx_${suffix}`;
const scratchDbName = `codenavi_tc23_scratch_${suffix}`;
const scratchLedgerDbName = `codenavi_erasure_ledger_neg_${suffix.slice(0, 16)}`;
const missingKeyLedgerDbName = `codenavi_erasure_ledger_miss_${suffix.slice(0, 20)}`;

let mongod: any;
let client: MongoClient;
let idxClient: MongoClient;
let db: any;
let ledgerDb: any;
let store: MongoStore;
let app: any;
let info: { origin: string; port: number };
let testAuth: AuthService;
let publishedRevisionId = '';
let tmpDir = '';

let userA: any;
let userB: any;
let uidA = 0;
let uidB = 0;
let sessionA: any;
let sessionB: any;
let adminSession: any;

const canaryA = `CANARY_CODE_${randomUUID()}`;
const canaryB = `CANARY_CODE_B_${randomUUID()}`;
const newPostErasureCanary = `NEW_POST_ERASE_${randomUUID()}`;
const sourceA = `print("hello")\n# ${canaryA}\n`;
const sourceB = `print("other")\n# ${canaryB}\n`;
const sourceANew = `print("fresh")\n# ${newPostErasureCanary}\n`;

let recordIdA1 = '';
let recordIdB1 = '';
let crashedOpRecordIdA = '';
let crashedIdempotencyKey = '';
let crossDomainOid = new ObjectId();
let auditRowCountBeforeErase = 0;
let learnerAFinishedSubmitCountBefore = 0;
let preEraseReader: any;
let readGate: any;
let reader: any;

let indexInventory: any[] = [];
let indexExtraCollectionsAtBoot: string[] = [];

const executedSources: string[] = [];

function manifestFor(title: string) {
    return {
        contractVersion: 1,
        title,
        statement: { vi: 'TC-23 synthetic fixture; no real learner data' },
        mode: 'stdin_stdout',
        runtimes: ['python'],
        difficulty: 'easy',
        tags: ['tc23'],
        limits: { cpuMs: 1000, wallMs: 2000, memoryMb: 128, pids: 16, outputBytes: 10000, compileMs: 1000, maxSourceBytes: 10000 },
        algorithm: { version: 1, mode: 'stdin_stdout', comparison: { kind: 'tokens' } },
        samples: [{ input: 'PUBLIC_SAMPLE', expected: 'PUBLIC_EXPECTED' }],
        testcases: [{ id: 'private-1', input: 'HIDDEN_INPUT', expected: 'HIDDEN_EXPECTED', hidden: true }],
        starterCode: { python: 'TRUSTED_STARTER_MARKER' },
        referenceSolutions: { python: 'TRUSTED_REFERENCE_MARKER' },
        mutantSolutions: { python: ['TRUSTED_MUTANT_MARKER'] },
        provenance: { author: 'CodeNavi TC-23 fixture', license: 'CC0-1.0', origin: 'original' },
    };
}

/** Trusted fixture executor: never evaluates learner source. */
const trustedExecute = async (job: any) => {
    executedSources.push(job.source);
    return {
        verdict: job.source === 'TRUSTED_MUTANT_MARKER' ? 'WA' : 'AC',
        reasonCode: 'TRUSTED_TC23_TEST',
        timeMs: 1,
        memoryKiB: 1,
    };
};

/**
 * Synchronous worker drain over the REAL judging queue for `worker: false` apps.
 * Uses the exact claim -> executeTask -> deleteClaimedTask flow of `drainQueue()`
 * without starting the 5s reconcile timer, so crashed `pendingRecord` operations
 * stay unmaterialized until the test explicitly chooses (no timer race).
 */
async function drainManually(): Promise<number> {
    const jc = (app.service as any).judgingContext;
    const routes = [...jc.capabilities].map(([capabilityKey, executor]: [string, any]) => ({
        capabilityKey,
        executorVersion: executor.version,
        runtimeDigest: executor.runtimeDigest,
    }));
    let drained = 0;
    for (let guard = 0; guard < 100; guard++) {
        const task = await jc.repository.claimNextTask(routes);
        if (!task) break;
        await jc.executeTask(task);
        await jc.repository.deleteClaimedTask(task._id);
        drained += 1;
    }
    return drained;
}

async function request(origin: string, method: string, path: string, init: { cookie?: string; csrf?: string; body?: any } = {}) {
    const headers: Record<string, string> = { accept: 'application/json' };
    if (init.cookie) headers.Cookie = init.cookie;
    let payload: string | undefined;
    if (method !== 'GET') {
        headers['Content-Type'] = 'application/json';
        headers.Origin = origin;
        if (init.csrf) headers['X-CodeNavi-CSRF'] = init.csrf;
        payload = JSON.stringify(init.body ?? {});
    }
    const response = await fetch(`${origin}${path}`, { method, headers, body: payload, redirect: 'manual' });
    const text = await response.text();
    let json: any = null;
    try {
        json = JSON.parse(text);
    } catch {
        json = { raw: text.slice(0, 200) };
    }
    return { status: response.status, json };
}

function cookieFor(sid: string) {
    return `codenavi_sid=${sid}`;
}

async function submitHttp(sid: string, csrf: string, source: string, idempotencyKey: string) {
    return request(info.origin, 'POST', `${API}/submissions`, {
        cookie: cookieFor(sid),
        csrf,
        body: { problemId: PROBLEM_ID, revisionId: publishedRevisionId, runtimeId: 'python', source, idempotencyKey },
    });
}

async function waitRecordFinished(sid: string, rid: string) {
    for (let i = 0; i < 40; i++) {
        const res = await request(info.origin, 'GET', `${API}/submissions/${rid}`, { cookie: cookieFor(sid) });
        if (res.status === 200 && res.json?.lifecycle === 'finished') return res.json;
        await drainManually();
        await new Promise((resolveWait) => setTimeout(resolveWait, 50));
    }
    throw new Error(`record ${rid} did not finish`);
}

async function listIndexesSafe(targetDb: any, name: string) {
    try {
        const rows = await targetDb.collection(name).listIndexes().toArray();
        return {
            exists: true,
            indexes: rows.map((ix: any) => ({
                name: ix.name,
                key: ix.key,
                ...(ix.unique === true ? { unique: true } : {}),
                ...(ix.expireAfterSeconds !== undefined ? { expireAfterSeconds: ix.expireAfterSeconds } : {}),
            })),
        };
    } catch (err: any) {
        if (err?.code === 26 || err?.codeName === 'NamespaceNotFound') return { exists: false, indexes: [] };
        throw err;
    }
}

function indexHas(ix: any, key: Record<string, number>, ttl?: number) {
    return ix.indexes.some(
        (entry: any) =>
            JSON.stringify(entry.key) === JSON.stringify(key) &&
            (ttl === undefined || entry.expireAfterSeconds === ttl),
    );
}

describe('TC-23 data ownership, S5 source erasure and post-restore tombstone replay on MongoDB 7.0.24', { concurrency: false, timeout: 240000 }, () => {
    before(async () => {
        const { MongoMemoryServer } = await import('mongodb-memory-server');
        mongod = await MongoMemoryServer.create({
            binary: { version: process.env.MONGOMS_VERSION || '7.0.24' },
            instance: { dbName: mainDbName },
        });
        const uri = mongod.getUri(); // in-memory test URI only, never logged
        client = await MongoClient.connect(uri);
        db = client.db(mainDbName);
        ledgerDb = client.db(ledgerDbName); // INDEPENDENT database on same mongod
        await ensureTombstoneLedger(ledgerDb);

        tmpDir = await mkdtemp(join(tmpdir(), 'codenavi-tc23-'));
        store = new MongoStore(db, client);
        app = createApp({
            store,
            devLocal: false,
            port: 0,
            worker: false,
            seedProblems: false,
            judgeRoster: false,
            bootstrapAdminPassword: ADMIN_PASSWORD,
            sessionSecret: SESSION_SECRET,
            domainId: DOMAIN,
            maxPendingPerUser: 100,
        });
        info = await app.start();
        assert.notEqual(info.port, 8888, 'never binds production port 8888');
        assert.ok(info.port > 0, 'app listened on an ephemeral port');

        await app.service.registerExecutor('stdin_stdout', 'python', {
            execute: trustedExecute,
            version: EXECUTOR_VERSION,
            runtimeDigest: RUNTIME_DIGEST,
            verified: true,
            cancellationSafe: true,
            evidenceRef: 'integration:tc23-trusted-function-no-source-execution',
        });
        await app.service.createProblemDoc(DOMAIN, 3, manifestFor('TC-23 seeded problem'), { problemId: PROBLEM_ID, hidden: false });
        const draft = await app.service.createDraft(DOMAIN, PROBLEM_ID, 3, manifestFor('TC-23 seeded problem'));
        await app.service.validateDraft(DOMAIN, PROBLEM_ID, draft.revisionId, 3);
        await app.service.publish(DOMAIN, PROBLEM_ID, draft.revisionId, 3);
        publishedRevisionId = String(draft.revisionId);

        testAuth = new AuthService(store, SESSION_SECRET);
        await testAuth.initialize();
        const unameA = `tc23-learner-a-${suffix.slice(0, 8)}`;
        const unameB = `tc23-learner-b-${suffix.slice(0, 8)}`;
        userA = await testAuth.register(DOMAIN, { username: unameA, displayName: 'TC23 Learner A', password: `password for ${unameA}` });
        userB = await testAuth.register(DOMAIN, { username: unameB, displayName: 'TC23 Learner B', password: `password for ${unameB}` });
        uidA = userA.id;
        uidB = userB.id;
        sessionA = await testAuth.createSession(DOMAIN, userA);
        sessionB = await testAuth.createSession(DOMAIN, userB);

        const adminDoc = await db.collection('codenavi.auth.users').findOne({ domainId: DOMAIN, username: 'admin' });
        assert.ok(adminDoc, 'bootstrap admin exists');
        adminSession = await testAuth.createSession(DOMAIN, buildUser(adminDoc.uid, 'TC23 Admin', 'admin'));

        // Isolated app boot on its own fresh DB solely for listIndexes() ground truth.
        idxClient = await MongoClient.connect(uri);
        const idxDb = idxClient.db(indexDbName);
        const idxApp = createApp({
            store: new MongoStore(idxDb, idxClient),
            devLocal: false,
            port: 0,
            worker: false,
            seedProblems: false,
            judgeRoster: false,
            sessionSecret: SESSION_SECRET,
            domainId: DOMAIN,
        });
        try {
            await idxApp.start();
            // `codenavi.ratelimits` TTL index is created fire-and-forget in createApp; wait for it.
            let rl: any = { indexes: [] };
            for (let attempt = 0; attempt < 50; attempt++) {
                rl = await listIndexesSafe(idxDb, 'codenavi.ratelimits');
                if (indexHas(rl, { expiresAt: 1 }, 0)) break;
                await new Promise((resolveWait) => setTimeout(resolveWait, 100));
            }
            const collections = [...DATA_OWNERSHIP.map((row) => row.collection), 'codenavi.ratelimits'];
            const owners = new Map(DATA_OWNERSHIP.map((row) => [row.collection, row.owner]));
            for (const name of collections) {
                const listed = name === 'codenavi.ratelimits' ? rl : await listIndexesSafe(idxDb, name);
                indexInventory.push({
                    collection: name,
                    owner: owners.get(name) || 'platform/infra',
                    existsAtBoot: listed.exists,
                    indexesAtBoot: listed.indexes,
                });
            }
            const listedNames = (await idxDb.listCollections({}, { nameOnly: true }).toArray()).map((r: any) => r.name);
            indexExtraCollectionsAtBoot = listedNames
                .filter((n: string) => !n.startsWith('system.') && !collections.includes(n))
                .sort();
        } finally {
            await idxApp.close();
            await idxClient.close();
        }
    }, { timeout: 120000 });

    after(async () => {
        if (readGate) readGate.open = false;
        await app?.close();
        try {
            if (client) {
                for (const name of [scratchDbName, scratchLedgerDbName, missingKeyLedgerDbName]) {
                    await client.db(name).dropDatabase().catch(() => {});
                }
            }
        } finally {
            await client?.close();
            if (tmpDir) await rm(tmpDir, { recursive: true, force: true });
            if (mongod) await mongod.stop();
        }
    });

    it('0: real listIndexes() on isolated app boot verifies TTL/index truth across 24+1 collections', async () => {
        assert.equal(DATA_OWNERSHIP.length, 24, 'DATA_OWNERSHIP holds 24 business collections');
        assert.equal(indexInventory.length, 25, '24 business + codenavi.ratelimits infra inspected');
        assert.deepEqual(indexExtraCollectionsAtBoot, [], 'no undeclared extra collections/indexes created at boot');

        // Enrich with post-seed main DB listIndexes() for collections not created at boot (e.g. auth.counters).
        const merged = [];
        for (const row of indexInventory) {
            const postSeed = await listIndexesSafe(db, row.collection);
            merged.push({
                collection: row.collection,
                owner: row.owner,
                existsAtBoot: row.existsAtBoot,
                existsPostSeed: postSeed.exists,
                indexCount: postSeed.exists ? postSeed.indexes.length : row.indexesAtBoot.length,
                indexes: postSeed.exists ? postSeed.indexes : row.indexesAtBoot,
            });
        }
        indexInventory = merged;

        const byName = new Map(merged.map((row) => [row.collection, row]));
        const oidcStates = byName.get('codenavi.auth.oidcstates');
        assert.ok(indexHas(oidcStates, { expiresAt: 1 }, 0), 'oidcstates TTL index {expiresAt:1} expireAfterSeconds:0 exists at startup via oidc.init()');
        assert.ok(oidcStates.existsAtBoot, 'oidcstates collection + TTL index exists right after app.start()');

        const histories = byName.get('record.histories');
        assert.equal(histories.indexCount, 2, 'record.histories has exactly 2 indexes total (_id + unique generation index)');
        assert.ok(indexHas(histories, { rid: 1, 'codenavi.generation': 1 }) &&
            histories.indexes.some((ix: any) => ix.unique === true && ix.key.rid === 1), 'record.histories unique {rid, generation} index present');

        const ops = byName.get('codenavi.operations');
        assert.equal(ops.indexes.filter((ix: any) => ix.expireAfterSeconds !== undefined).length, 0, 'codenavi.operations has ZERO TTL indexes today');
        assert.ok(indexHas(ops, { readyAt: 1, createdAt: 1 }) &&
            ops.indexes.some((ix: any) => JSON.stringify(ix.key) === JSON.stringify({ readyAt: 1, createdAt: 1 }) && !ix.expireAfterSeconds),
            'operations {readyAt,createdAt} index is a regular compound index, NOT TTL');

        assert.ok(indexHas(byName.get('codenavi.ratelimits'), { expiresAt: 1 }, 0), 'codenavi.ratelimits TTL exists');
        const recordsIdx = byName.get('records');
        assert.ok(recordsIdx.indexes.some((ix: any) => ix.name === 'codenavi_history_cursor_v1'), 'codenavi_history_cursor_v1 present');
        assert.ok(!recordsIdx.indexes.some((ix: any) => ix.name === 'domainId_1_uid_1_codenavi.createdAt_-1'), 'superseded records index dropped at boot');

        for (const row of merged) {
            console.log(`TC23_INDEX ${row.collection} owner=${row.owner} existsAtBoot=${row.existsAtBoot} count=${row.indexCount} :: ${JSON.stringify(row.indexes)}`);
        }
        console.log(`TC23_INDEX_SUMMARY_JSON:${JSON.stringify(merged)}`);
    });

    it('1: HTTP submissions place canary in exactly the 3 source locations before erase', async (t) => {
        // 1) Submit A1 through real HTTP and let it finish -> records.code + ready operation (pendingRecord unset).
        const subA1 = await submitHttp(sessionA.sid, sessionA.csrfToken, sourceA, `tc23-a1-${randomUUID()}`);
        assert.equal(subA1.status, 202, `A1 admitted (${subA1.status}: ${JSON.stringify(subA1.json)})`);
        recordIdA1 = String(subA1.json.recordId);
        await drainManually();
        const detailA1 = await waitRecordFinished(sessionA.sid, recordIdA1);
        assert.equal(detailA1.verdict, 'AC');
        assert.equal(detailA1.source, sourceA, 'owner detail read returns records.code mapped to source');
        assert.ok(executedSources.includes(sourceA), 'in-memory judge job carried source from records.code');
        assert.equal(await db.collection('tasks').countDocuments({ code: { $exists: true } }), 0, 'tasks never persist a code field');

        // 2) Admin HTTP rejudge of A1 -> archiveRecordSnapshot copies full record (incl. code) into record.histories.
        const rej = await request(info.origin, 'POST', `${API}/admin/submissions/${recordIdA1}/rejudge`, {
            cookie: cookieFor(adminSession.sid),
            csrf: adminSession.csrfToken,
            body: {},
        });
        assert.equal(rej.status, 200, `rejudge admitted (${rej.status}: ${JSON.stringify(rej.json)})`);
        await drainManually();
        await waitRecordFinished(sessionA.sid, recordIdA1);
        const historyDocs = await db.collection('record.histories').find({ rid: new ObjectId(recordIdA1) }).toArray();
        assert.ok(historyDocs.length >= 1, 'rejudge archived a snapshot into record.histories');
        assert.ok(historyDocs.some((d: any) => d.code === sourceA), 'record.histories.code holds the canary source');
        assert.ok(historyDocs.every((d: any) => d.domainId === DOMAIN && d.uid === uidA), 'history snapshot carries domainId and uid fields');

        // 3) Crashed admission after insertPendingOperation but before materializeOperation leaves
        //    codenavi.operations.pendingRecord.code on disk (real recovery state, worker:false prevents auto-reconcile).
        const origMaterialize = app.service.materializeOperation;
        crashedIdempotencyKey = `tc23-crashed-${randomUUID()}`;
        let crashedStatus = 0;
        try {
            app.service.materializeOperation = async () => {
                throw new Error('SIMULATED_PROCESS_CRASH_AFTER_RESERVATION_INSERT');
            };
            const crashed = await submitHttp(sessionA.sid, sessionA.csrfToken, sourceA, crashedIdempotencyKey);
            crashedStatus = crashed.status;
        } finally {
            app.service.materializeOperation = origMaterialize;
        }
        assert.ok(crashedStatus >= 500, `crashed admission failed after reservation insert (status=${crashedStatus})`);
        const pendingOps = await db.collection('codenavi.operations')
            .find({ domainId: DOMAIN, uid: uidA, 'pendingRecord.code': sourceA })
            .toArray();
        assert.ok(pendingOps.length >= 1, 'unmaterialized operation persisted pendingRecord.code');
        const pendingForA2 = pendingOps.find((op: any) => op.readyAt === undefined || op.readyAt === null);
        assert.ok(pendingForA2, 'pendingRecord operation is genuinely unmaterialized (readyAt absent)');
        crashedOpRecordIdA = String(pendingForA2.recordId);

        // Learner B control submission + rejudge so learner B has code in records.code and record.histories.code.
        const subB1 = await submitHttp(sessionB.sid, sessionB.csrfToken, sourceB, `tc23-b1-${randomUUID()}`);
        assert.equal(subB1.status, 202);
        recordIdB1 = String(subB1.json.recordId);
        await drainManually();
        await waitRecordFinished(sessionB.sid, recordIdB1);
        const rejB = await request(info.origin, 'POST', `${API}/admin/submissions/${recordIdB1}/rejudge`, {
            cookie: cookieFor(adminSession.sid),
            csrf: adminSession.csrfToken,
            body: {},
        });
        assert.equal(rejB.status, 200);
        await drainManually();
        await waitRecordFinished(sessionB.sid, recordIdB1);

        // Cross-domain control row (domain 'school', same numeric uidA) — kept OUT of canaryA global scan by marker.
        crossDomainOid = new ObjectId();
        await db.collection('records').insertOne({
            _id: crossDomainOid,
            domainId: OTHER_DOMAIN,
            uid: uidA,
            pid: PROBLEM_ID,
            lang: 'python',
            code: `print("school") # SCHOOL_CODE_${randomUUID()}`,
            schoolMarkerCanary: 'SCHOOL_DOMAIN_CANARY_KEPT',
            status: 1,
            score: 100,
            codenavi: {
                purpose: 'submit',
                lifecycle: 'finished',
                generation: 1,
                verdict: 'AC',
                createdAt: new Date(),
            },
        });

        const locCounts = await countCanaryInThreeLocations(db, canaryA);
        assert.ok(locCounts['records.code'] >= 1, 'canary present in records.code before erase');
        assert.ok(locCounts['record.histories.code'] >= 1, 'canary present in record.histories.code before erase');
        assert.ok(locCounts['codenavi.operations.pendingRecord.code'] >= 1, 'canary present in codenavi.operations.pendingRecord.code before erase');
        assert.ok(locCounts.totalAcrossThree >= 3, `at least 3 source-bearing docs hold canary (${locCounts.totalAcrossThree})`);

        const fullScan = await scanCollectionsForMarkers(db, [canaryA]);
        assert.ok(fullScan.totalOccurrences >= 3, 'full DB marker scan finds canary before erase');
        assert.equal(fullScan.byCollection.tasks || 0, 0, 'tasks queue holds zero canary bytes');

        const auditRows = await db.collection('codenavi.audit').find({ domainId: DOMAIN }).toArray();
        auditRowCountBeforeErase = auditRows.length;
        assert.ok(auditRowCountBeforeErase >= 2, 'real audit rows exist from rejudge/cancel');
        assert.equal(await db.collection('codenavi.audit').countDocuments({ action: 'submission.rejudge', subject: recordIdA1 }), 1);
        learnerAFinishedSubmitCountBefore = await db.collection('records').countDocuments({
            domainId: DOMAIN,
            uid: uidA,
            'codenavi.purpose': 'submit',
            'codenavi.lifecycle': 'finished',
        });
        assert.ok(learnerAFinishedSubmitCountBefore >= 1);

        readGate = createReadGate(true, 'live-open-pre-erasure');
        reader = createSourceReader({ targetDbOrStore: store, readGate });
        const preRead = await reader.read(DOMAIN, recordIdA1, uidA);
        assert.ok(preRead.source.includes(canaryA));
        assert.ok(reader.cacheHas(DOMAIN, recordIdA1), 'reader cache holds pre-erasure source');

        // Backup archive contains code (models mongo.archive.gz pre-erasure contents).
        const snapshotPath = join(tmpDir, 'pre-erasure-backup.ejson.json');
        await writeSnapshotFile(await exportDatabaseSnapshot(db), snapshotPath);
        const rawSnapshotText = await readFile(snapshotPath, 'utf8');
        assert.ok(rawSnapshotText.includes(canaryA), 'pre-erasure backup archive contains raw learner source');

        t.diagnostic(`3 source locations verified pre-erase: records.code=${locCounts['records.code']}, record.histories.code=${locCounts['record.histories.code']}, operations.pendingRecord.code=${locCounts['codenavi.operations.pendingRecord.code']}`);
        console.log(`TC23_BEFORE_ERASE_LOCATIONS ${JSON.stringify(locCounts)}`);
        console.log(`TC23_BEFORE_ERASE_FULL_SCAN ${JSON.stringify({ totalOccurrences: fullScan.totalOccurrences, byFieldPath: fullScan.byFieldPath, tasksOccurrences: fullScan.byCollection.tasks || 0 })}`);
        console.log(`TC23_PRE_ERASE_META ${JSON.stringify({ auditRowCountBeforeErase, learnerAFinishedSubmitCountBefore, historyDocsForA1: historyDocs.length, crashedPendingOps: pendingOps.length })}`);
    });

    it('2: live S5 erasure removes all 3 source copies, flushes cache, keeps score/audit exceptions and B code', async () => {
        const result = await eraseLearnerSource({
            targetDbOrStore: store,
            ledgerDb,
            domainId: DOMAIN,
            uid: uidA,
            hmacKey: ERASURE_KEY,
            keyId: ERASURE_KEY_ID,
            cache: reader.cacheAdapter,
            readGate,
            forbiddenMarkers: [canaryA],
        });
        assert.equal(readGate.isOpen(), true, 'live read gate reopens only after erase + ledger write + verification');
        const ts = result.tombstone;
        assert.equal(ts.schemaVersion, 1);
        assert.equal(ts.scope, SCOPE_SUBMISSION_SOURCE);
        assert.equal(ts.subjectHash, computeSubjectHash(ERASURE_KEY, DOMAIN, uidA));
        assert.ok(!ts.tombstoneId.includes(String(uidA)), 'tombstoneId does not embed plaintext uid');

        // Independent tombstone DB holds it; main business DB never stores the ledger collection.
        const ledgerCount = await ledgerDb.collection(TOMBSTONE_COLLECTION).countDocuments({});
        assert.equal(ledgerCount, 1, 'exactly one tombstone persisted in independent ledger DB');
        assert.equal(await db.listCollections({ name: TOMBSTONE_COLLECTION }).hasNext(), false, 'no erasure_tombstones collection in main DB');

        const afterLoc = await countCanaryInThreeLocations(db, canaryA);
        assert.deepEqual(afterLoc, {
            'records.code': 0,
            'record.histories.code': 0,
            'codenavi.operations.pendingRecord.code': 0,
            totalAcrossThree: 0,
        }, '0 canary in all 3 source locations immediately after live erase');
        const afterScan = await scanCollectionsForMarkers(db, [canaryA]);
        assert.equal(afterScan.totalOccurrences, 0, '0 canary bytes anywhere in the entire main DB after live erase');

        // Code field physically removed; score/verdict/lifecycle metadata preserved (D6 + standings replay).
        const redactedRecord = await db.collection('records').findOne({ _id: new ObjectId(recordIdA1) });
        assert.ok(redactedRecord, 'record row kept for score history & contest/leaderboard replay');
        assert.equal('code' in redactedRecord, false, 'records.code field removed, not merely hidden');
        assert.equal(redactedRecord.codenavi.verdict, 'AC');
        assert.equal(redactedRecord.codenavi.lifecycle, 'finished');
        assert.equal(redactedRecord.score, 100);
        assert.equal(redactedRecord.codenavi.sourceErased, true);

        const redactedHistories = await db.collection('record.histories').find({ rid: new ObjectId(recordIdA1) }).toArray();
        assert.ok(redactedHistories.length >= 1);
        assert.ok(redactedHistories.every((d: any) => !('code' in d) && d.codenavi.generation >= 1));

        const redactedOps = await db.collection('codenavi.operations').find({ domainId: DOMAIN, uid: uidA }).toArray();
        assert.ok(redactedOps.length >= 2);
        assert.ok(redactedOps.every((op: any) => op.pendingRecord === undefined), 'pendingRecord removed from all learner A operations');

        // Cache invalidated and cannot return erased code.
        assert.equal(reader.cacheHas(DOMAIN, recordIdA1), false, 'erasure invalidated cached record source');
        const postRead = await reader.read(DOMAIN, recordIdA1, uidA);
        assert.equal(postRead.source, null);
        assert.equal(postRead.sourceErased, true);
        assert.equal(postRead.verdict, 'AC');
        assert.ok(!JSON.stringify(postRead).includes(canaryA));

        // Minimal justified exceptions: audit event metadata (action, subject, uid, createdAt), NO source code.
        const auditRowsAfter = await db.collection('codenavi.audit').find({ domainId: DOMAIN }).toArray();
        assert.equal(auditRowsAfter.length, auditRowCountBeforeErase, 'audit rows neither deleted nor duplicated by source erasure');
        assert.ok(auditRowsAfter.some((r: any) => r.action === 'submission.rejudge' && r.subject === recordIdA1 && typeof r.createdAt !== 'undefined'));
        assert.ok(auditRowsAfter.every((r: any) => !JSON.stringify(r).includes(canaryA)), 'audit rows contain zero source code');

        // Scoreboard / standings input invariance (D6): finished submit count & verdicts unchanged.
        const learnerAFinishedAfter = await db.collection('records').countDocuments({
            domainId: DOMAIN,
            uid: uidA,
            'codenavi.purpose': 'submit',
            'codenavi.lifecycle': 'finished',
        });
        assert.equal(learnerAFinishedAfter, learnerAFinishedSubmitCountBefore, 'finished submit count for contest/leaderboard replay unchanged');

        // Cross-user isolation on live erasure: learner B code intact in records and histories.
        assert.ok((await db.collection('records').findOne({ _id: new ObjectId(recordIdB1) })).code.includes(canaryB));
        assert.ok((await db.collection('record.histories').findOne({ rid: new ObjectId(recordIdB1) })).code.includes(canaryB));
        assert.equal((await scanCollectionsForMarkers(db, [canaryB])).totalOccurrences >= 2, true);

        console.log(`TC23_AFTER_LIVE_ERASE ${JSON.stringify({ afterLoc, fullDbCanaryOccurrences: afterScan.totalOccurrences, auditRowsRetained: auditRowsAfter.length, learnerAFinishedSubmitCountBefore, learnerAFinishedAfter, learnerBCodeIntact: true })}`);
    });

    it('3: disaster restore resurrects canary but read gate blocks access until idempotent replay erases all 3 copies', async () => {
        const snapshotPath = join(tmpDir, 'pre-erasure-backup.ejson.json');
        // Prime stale pre-restore cache with the OLD source so we prove restore+replay cannot serve stale cached code.
        reader.cacheAdapter.clear();
        reader.primeCacheForTest(DOMAIN, recordIdA1, {
            recordId: recordIdA1,
            domainId: DOMAIN,
            uid: uidA,
            source: sourceA,
            verdict: 'AC',
            lifecycle: 'finished',
            sourceErased: false,
        });
        assert.ok(reader.cacheHas(DOMAIN, recordIdA1));

        let releaseBarrier!: () => void;
        let reachedBarrier!: () => void;
        const barrierReached = new Promise<void>((resolveReached) => { reachedBarrier = resolveReached; });
        const barrierRelease = new Promise<void>((resolveRelease) => { releaseBarrier = resolveRelease; });

        // Synchronous fail-closed check: gate must be closed immediately on call (before first await).
        const firstReplayPromise = replayAfterRestore({
            backupSnapshot: snapshotPath,
            liveTombstoneLog: ledgerDb,
            targetDb: db,
            readGate,
            cache: reader.cacheAdapter,
            hmacKeysByKeyId: { [ERASURE_KEY_ID]: ERASURE_KEY },
            forbiddenMarkers: [canaryA],
            hooks: {
                beforeApplyTombstones: async () => {
                    reachedBarrier();
                    await barrierRelease;
                },
            },
        });
        assert.equal(readGate.open, false, 'read gate closed synchronously before replayAfterRestore first await');

        await barrierReached;
        try {
            assert.equal(readGate.isOpen(), false, 'read gate still closed after snapshot restore while canary is back in Mongo');

            // Non-vacuity: pre-restore backup resurrected canary in ALL 3 source locations.
            const resurrectedLoc = await countCanaryInThreeLocations(db, canaryA);
            assert.ok(resurrectedLoc['records.code'] >= 1, 'restored snapshot resurrected canary in records.code');
            assert.ok(resurrectedLoc['record.histories.code'] >= 1, 'restored snapshot resurrected canary in record.histories.code');
            assert.ok(resurrectedLoc['codenavi.operations.pendingRecord.code'] >= 1, 'restored snapshot resurrected canary in operations.pendingRecord.code');
            console.log(`TC23_AFTER_RESTORE_BEFORE_REPLAY_LOCATIONS ${JSON.stringify(resurrectedLoc)}`);

            // While canary bytes exist in Mongo and replay is paused, readers are refused at the gate.
            await assert.rejects(
                reader.read(DOMAIN, recordIdA1, uidA),
                (err: any) => err?.code === 'READ_GATE_CLOSED',
                'reader cannot access resurrected canary before replay completes',
            );
            assert.equal(reader.cacheHas(DOMAIN, recordIdA1), false, 'stale pre-restore cache entry flushed at replay start');
        } finally {
            releaseBarrier();
        }

        const r1 = await firstReplayPromise;
        assert.equal(r1.readGateOpen, true);
        assert.equal(readGate.isOpen(), true, 'gate opens only after replay + verification');
        assert.equal(r1.verification.markerOccurrences, 0);
        assert.equal(r1.verification.residualCodeFields, 0);

        const afterReplay1Loc = await countCanaryInThreeLocations(db, canaryA);
        assert.deepEqual(afterReplay1Loc, {
            'records.code': 0,
            'record.histories.code': 0,
            'codenavi.operations.pendingRecord.code': 0,
            totalAcrossThree: 0,
        });
        const fullAfter1 = await scanCollectionsForMarkers(db, [canaryA]);
        assert.equal(fullAfter1.totalOccurrences, 0, '0 canary bytes in entire restored+replayed main DB');

        // Cache lookup after replay returns no erased code and is backed by DB (cache was cleared).
        const cachedRead = await reader.read(DOMAIN, recordIdA1, uidA);
        assert.equal(cachedRead.source, null);
        assert.equal(cachedRead.sourceErased, true);
        assert.equal(cachedRead.fromCache, false);
        assert.ok(!reader.cacheValues().some((entry: any) => String(entry.source || '').includes(canaryA)), 'no cache value contains erased canary');

        // Learner B data & audit exception survived restore+replay untouched.
        assert.ok((await db.collection('records').findOne({ _id: new ObjectId(recordIdB1) })).code.includes(canaryB));
        assert.ok((await db.collection('record.histories').findOne({ rid: new ObjectId(recordIdB1) })).code.includes(canaryB));
        assert.ok((await db.collection('codenavi.audit').countDocuments({ action: 'submission.rejudge', subject: recordIdA1 })) >= 1);

        // SECOND full restore+replay cycle -> identical document counts and content digest.
        const r2 = await replayAfterRestore({
            backupSnapshot: snapshotPath,
            liveTombstoneLog: ledgerDb,
            targetDb: db,
            readGate,
            cache: reader.cacheAdapter,
            hmacKey: ERASURE_KEY,
            forbiddenMarkers: [canaryA],
        });
        assert.equal(r2.digest, r1.digest, 'second full restore+replay produces identical content digest');
        assert.deepEqual(r2.counts, r1.counts, 'second full restore+replay produces identical per-collection document counts');

        // Pure re-application of tombstones on the already-erased DB is a 0-modification no-op.
        const ledgerDocs = await ledgerDb.collection(TOMBSTONE_COLLECTION).find({}).toArray();
        const reapply = await applyTombstones(db, ledgerDocs, { hmacKey: ERASURE_KEY, cache: reader.cacheAdapter });
        assert.equal(reapply.records.modified, 0);
        assert.equal(reapply.histories.modified, 0);
        assert.equal(reapply.operations.modified, 0);
        assert.equal(reapply.tasksDeleted, 0);
        const digestAfterReapply = await computeStateDigest(db);
        assert.equal(digestAfterReapply.digest, r1.digest, 'idempotent applyTombstones leaves digest unchanged');

        console.log(`TC23_REPLAY_SUMMARY ${JSON.stringify({
            canaryBeforeReplayInAllThree: true,
            canaryAfterReplay1: afterReplay1Loc,
            canaryAfterReplay2DigestEqual: r2.digest === r1.digest,
            digest1: r1.digest,
            digest2: r2.digest,
            countsEqual: JSON.stringify(r2.counts) === JSON.stringify(r1.counts),
            reapplyModified: { records: reapply.records.modified, histories: reapply.histories.modified, operations: reapply.operations.modified },
            auditRowsAfterRestore: await db.collection('codenavi.audit').countDocuments({ domainId: DOMAIN }),
        })}`);
    });

    it('4: negative controls — cross-user/cross-domain/tampered recordIds, out-of-order watermark and fail-closed key/gate', async () => {
        const scratchDb = client.db(scratchDbName);
        const scratchLedgerDb = client.db(scratchLedgerDbName);
        await ensureTombstoneLedger(scratchLedgerDb);
        try {
            const t0 = new Date('2026-12-27T10:00:00.000Z');
            const t1 = new Date('2026-12-27T11:00:00.000Z');
            const t2 = new Date('2026-12-27T12:00:00.000Z');

            const mkRecord = (id: ObjectId, domainId: string, uid: number, code: string, createdAt: Date) => ({
                _id: id,
                domainId,
                uid,
                pid: PROBLEM_ID,
                lang: 'python',
                code,
                score: 100,
                codenavi: { purpose: 'submit', lifecycle: 'finished', generation: 1, verdict: 'AC', createdAt },
            });
            const mkHistory = (recordId: ObjectId, domainId: string, uid: number, code: string, createdAt: Date) => ({
                _id: `${recordId.toHexString()}_1`,
                rid: recordId,
                domainId,
                uid,
                code,
                codenavi: { generation: 1, createdAt },
            });
            const mkOp = (recordId: ObjectId, domainId: string, uid: number, code: string, createdAt: Date) => ({
                _id: new ObjectId(),
                domainId,
                uid,
                purpose: 'submit',
                keyHash: createHashLike(recordId),
                recordId,
                pendingRecord: { _id: recordId, domainId, uid, code, codenavi: { createdAt } },
                createdAt,
            });

            const recAOld = new ObjectId();
            const recB = new ObjectId();
            const recSchool = new ObjectId(); // SAME numeric uidA, DIFFERENT domain, IDENTICAL canaryA source!
            const recANew = new ObjectId(); // post-erasure legitimate re-submission at t2 (12:00)
            const newSource = sourceANew;

            await scratchDb.collection('records').insertMany([
                mkRecord(recAOld, DOMAIN, uidA, sourceA, t0),
                mkRecord(recB, DOMAIN, uidB, sourceB, t0),
                mkRecord(recSchool, OTHER_DOMAIN, uidA, sourceA, t0),
                mkRecord(recANew, DOMAIN, uidA, newSource, t2),
            ]);
            await scratchDb.collection('record.histories').insertMany([
                mkHistory(recAOld, DOMAIN, uidA, sourceA, t0),
                mkHistory(recB, DOMAIN, uidB, sourceB, t0),
                mkHistory(recSchool, OTHER_DOMAIN, uidA, sourceA, t0),
            ]);
            await scratchDb.collection('codenavi.operations').insertMany([
                mkOp(recAOld, DOMAIN, uidA, sourceA, t0),
                mkOp(recB, DOMAIN, uidB, sourceB, t0),
                mkOp(recSchool, OTHER_DOMAIN, uidA, sourceA, t0),
                mkOp(recANew, DOMAIN, uidA, newSource, t2),
            ]);

            // A) Tampered tombstone: learner A's subjectHash/domainId, but recordIds includes learner B's record
            //    and a 'school' domain record that even holds IDENTICAL canaryA bytes.
            const tampered = {
                tombstoneId: `ts-tampered-${randomUUID()}`,
                subjectHash: computeSubjectHash(ERASURE_KEY, DOMAIN, uidA),
                keyId: ERASURE_KEY_ID,
                domainId: DOMAIN,
                erasedAt: t1.toISOString(),
                scope: SCOPE_SUBMISSION_SOURCE,
                recordIds: [recAOld.toHexString(), recB.toHexString(), recSchool.toHexString()].sort(),
                schemaVersion: 1,
            };
            const s1 = await applyTombstones(scratchDb, [tampered], { hmacKey: ERASURE_KEY });
            assert.ok(s1.records.modified === 1, 'only recAOld redacted among the 3 listed records');
            assert.deepEqual(s1.skippedForeignRecordIds, [recB.toHexString(), recSchool.toHexString()].sort(), 'B and school recordIds reported skipped, never touched');
            assert.equal((await scratchDb.collection('records').findOne({ _id: recAOld })).code, undefined);
            assert.equal((await scratchDb.collection('records').findOne({ _id: recB })).code, sourceB, 'learner B record untouched');
            assert.equal((await scratchDb.collection('records').findOne({ _id: recSchool })).code, sourceA, 'foreign-domain record untouched even with identical canary bytes and explicit recordId');
            assert.equal((await scratchDb.collection('record.histories').findOne({ rid: recB })).code, sourceB);
            assert.equal((await scratchDb.collection('codenavi.operations').findOne({ recordId: recSchool })).pendingRecord.code, sourceA);
            // Cross-user B and cross-domain school canary bytes still present in scratch DB; A's old bytes only in school row.
            const recANewIntact = await scratchDb.collection('records').findOne({ _id: recANew });
            assert.equal(recANewIntact.code, newSource, 'post-watermark recANew not in recordIds and created after erasedAt -> untouched');

            // B) Forged recordIds with mismatched subjectHash: B's hash + A's new recordId cannot redact A's record.
            const forgedHash = {
                ...tampered,
                tombstoneId: `ts-forged-hash-${randomUUID()}`,
                subjectHash: computeSubjectHash(ERASURE_KEY, DOMAIN, uidB),
                recordIds: [recANew.toHexString()],
                erasedAt: t1.toISOString(),
            };
            const sForged = await applyTombstones(scratchDb, [forgedHash], { hmacKey: ERASURE_KEY });
            assert.equal(sForged.records.modified, 0, 'mismatched subjectHash prevents targeting another uid record');
            assert.deepEqual(sForged.skippedForeignRecordIds, [recANew.toHexString()]);

            // C) Out-of-order older tombstone (erasedAt t1 < recANew createdAt t2) never deletes post-erasure code:
            //    C1 watermark-only selector (recordIds omitted) and C2 even if newer recordId explicitly injected.
            const oldWatermarkOnly = {
                tombstoneId: `ts-old-watermark-${randomUUID()}`,
                subjectHash: computeSubjectHash(ERASURE_KEY, DOMAIN, uidA),
                keyId: ERASURE_KEY_ID,
                domainId: DOMAIN,
                erasedAt: t1.toISOString(),
                scope: SCOPE_SUBMISSION_SOURCE,
                schemaVersion: 1, // recordIds omitted -> watermark selector
            };
            await applyTombstones(scratchDb, [oldWatermarkOnly], { hmacKey: ERASURE_KEY });
            assert.equal((await scratchDb.collection('records').findOne({ _id: recANew })).code, newSource, 'watermark rule preserves post-erasure re-submission');

            const oldExplicitNewer = {
                ...oldWatermarkOnly,
                tombstoneId: `ts-old-explicit-newer-${randomUUID()}`,
                recordIds: [recANew.toHexString()],
            };
            const sPost = await applyTombstones(scratchDb, [oldExplicitNewer], { hmacKey: ERASURE_KEY });
            assert.equal((await scratchDb.collection('records').findOne({ _id: recANew })).code, newSource, 'explicit newer recordId still bounded by erasedAt watermark');
            assert.deepEqual(sPost.skippedPostWatermarkRecordIds, [recANew.toHexString()]);

            // D) Malformed / injection-shaped recordIds, unsupported scope, and bad subjectHash rejected before any write.
            const ledgerBeforeRejects = await scratchLedgerDb.collection(TOMBSTONE_COLLECTION).countDocuments({});
            await assert.rejects(
                recordTombstone(scratchLedgerDb, { ...oldWatermarkOnly, recordIds: ['../../etc/passwd'] }),
                (err: any) => err?.code === 'ERASURE_TOMBSTONE_INVALID',
            );
            await assert.rejects(
                applyTombstones(scratchDb, [{ ...tampered, recordIds: ['not-an-objectid'] }], { hmacKey: ERASURE_KEY }),
                (err: any) => err?.code === 'ERASURE_TOMBSTONE_INVALID',
            );
            await assert.rejects(
                applyTombstones(scratchDb, [{ ...tampered, scope: 'future-unknown-scope' }], { hmacKey: ERASURE_KEY }),
                (err: any) => err?.code === 'ERASURE_TOMBSTONE_SCOPE_UNSUPPORTED',
            );
            assert.throws(
                () => validateTombstone({ ...tampered, subjectHash: 'abcd' }),
                (err: any) => err?.code === 'ERASURE_TOMBSTONE_INVALID',
            );
            assert.equal(
                await scratchLedgerDb.collection(TOMBSTONE_COLLECTION).countDocuments({}),
                ledgerBeforeRejects,
                'rejected tombstones never enter append-only ledger',
            );

            // E) Append-only ledger idempotency: same tombstoneId + same payload OK; same id + altered payload conflicts.
            const persisted1 = await recordTombstone(scratchLedgerDb, tampered);
            const persisted2 = await recordTombstone(scratchLedgerDb, tampered);
            assert.equal(persisted1.tombstoneId, persisted2.tombstoneId);
            assert.equal(
                await scratchLedgerDb.collection(TOMBSTONE_COLLECTION).countDocuments({ tombstoneId: tampered.tombstoneId }),
                1,
                'duplicate tombstone append is idempotent (unique tombstoneId)',
            );
            await assert.rejects(
                recordTombstone(scratchLedgerDb, { ...tampered, erasedAt: t2.toISOString() }),
                (err: any) => err?.code === 'ERASURE_TOMBSTONE_CONFLICT',
            );

            // F) Replay fail-closed on missing HMAC key for a rotated keyId -> gate stays closed.
            const missingKeyLedgerDb = client.db(missingKeyLedgerDbName);
            await ensureTombstoneLedger(missingKeyLedgerDb);
            try {
                await recordTombstone(missingKeyLedgerDb, {
                    ...tampered,
                    tombstoneId: `ts-missing-key-${randomUUID()}`,
                    keyId: 'erasure-key-rotated-away',
                });
                const closedGate = createReadGate(true, 'should-be-closed-by-failure');
                await assert.rejects(
                    replayAfterRestore({
                        backupSnapshot: { version: 1, collections: { records: [mkRecord(new ObjectId(), DOMAIN, uidA, sourceA, t0)] } },
                        liveTombstoneLog: missingKeyLedgerDb,
                        targetDb: scratchDb,
                        readGate: closedGate,
                        hmacKeysByKeyId: { [ERASURE_KEY_ID]: ERASURE_KEY }, // deliberately lacks rotated-away key
                        forbiddenMarkers: [canaryA],
                    }),
                    (err: any) => err?.code === 'ERASURE_KEY_NOT_FOUND',
                );
                assert.equal(closedGate.isOpen(), false, 'gate stays closed when a tombstone key cannot be resolved');

                // G) Shared-namespace ledger (tombstone log inside restored DB) rejected fail-closed.
                const sharedGate = createReadGate(true, 'should-refuse-shared-db');
                await assert.rejects(
                    replayAfterRestore({
                        backupSnapshot: { version: 1, collections: {} },
                        liveTombstoneLog: scratchDb, // main target DB itself — forbidden
                        targetDb: scratchDb,
                        readGate: sharedGate,
                        hmacKey: ERASURE_KEY,
                    }),
                    (err: any) => err?.code === 'ERASURE_LEDGER_NOT_INDEPENDENT',
                );
                assert.equal(sharedGate.isOpen(), false, 'gate stays closed on shared-namespace ledger violation');
            } finally {
                await missingKeyLedgerDb.dropDatabase();
            }

            console.log(`TC23_NEGATIVE_CONTROLS ${JSON.stringify({
                crossUserBCodePreserved: true,
                crossDomainSchoolCodePreserved: true,
                skippedForeignCount: s1.skippedForeignRecordIds.length,
                postWatermarkNewCodePreserved: true,
                malformedRejected: 4,
                missingKeyKeptGateClosed: true,
                sharedLedgerRejected: true,
            })}`);
        } finally {
            await scratchDb.dropDatabase();
            await scratchLedgerDb.dropDatabase();
        }
    });
});

function createHashLike(id: ObjectId): string {
    // Deterministic non-code placeholder key hash for scratch operations rows.
    return id.toHexString().repeat(2).slice(0, 64);
}
