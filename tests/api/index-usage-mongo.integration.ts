/** Real Mongo index-usage drill (roadmap D3): every non-_id index the product
 * creates must exist exactly, and the hot queries are measured at realistic volume.
 * The inventory is derived from a real `createApp().start()` bootstrap (port 0),
 * so identity and HTTP rate-limit indexes are covered too, not just CodeNaviService. */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { MongoClient, ObjectId } from 'mongodb';
import { createApp } from '../../apps/api/src/app.ts';
import { MongoStore } from '../../apps/api/src/platform/store.ts';

const databaseName = `codenavi_index_usage_${randomUUID().replaceAll('-', '')}`;
const DOMAINS = ['school', 'work'];
const USERS = 200;
const PROBLEMS = 300;
const RECORDS = 20_000;
const TASKS = 5_000;
const AUDIT_ROWS = 2_000;
const OPERATIONS = 1_000;
const REGISTRATIONS = 600;
const SEED_START = new Date('2026-01-02T00:00:00.000Z').getTime();
const MINUTE = 60_000;
const RUNTIME_DIGEST = `sha256:${'c'.repeat(64)}`;

let mongod: { getUri: () => string, stop: () => Promise<void> } | undefined;
let client: MongoClient;
let db: any;
let app: ReturnType<typeof createApp> | undefined;

interface DeclaredIndex {
    collection: string;
    key: Record<string, 1 | -1>;
    /** Custom index name; auto-named indexes derive their name from the key. */
    name?: string;
    unique?: boolean;
    ttl?: boolean;
    owner: string;
}

/** Every non-_id index the product creates, with the file:line that declares it.
 * Collections absent from this list may only carry the default `_id_` index. */
const DECLARED_INDEXES: DeclaredIndex[] = [
    // apps/api/src/contexts/catalog/repository/catalog-repository.ts:19-20
    { collection: 'problems', key: { domainId: 1, docId: 1 }, unique: true, owner: 'catalog-repository.ts:19' },
    { collection: 'bookmarks', key: { domainId: 1, pid: 1, uid: 1 }, unique: true, owner: 'catalog-repository.ts:20' },
    // apps/api/src/contexts/audit/repository/audit-repository.ts:16
    { collection: 'codenavi.audit', key: { domainId: 1, createdAt: -1, _id: -1 }, owner: 'audit-repository.ts:16' },
    // apps/api/src/contexts/authoring/repository/authoring-repository.ts:23-32
    {
        collection: 'codenavi.revisions',
        key: { domainId: 1, problemId: 1, createdAt: -1, _id: -1 },
        name: 'codenavi_revision_cursor_v1',
        owner: 'authoring-repository.ts:26-29',
    },
    { collection: 'codenavi.publications', key: { domainId: 1, problemId: 1 }, unique: true, owner: 'authoring-repository.ts:30' },
    // apps/api/src/contexts/submission/repository/submission-repository.ts:176-197
    { collection: 'record.histories', key: { rid: 1, 'codenavi.generation': 1 }, unique: true, owner: 'submission-repository.ts:179' },
    { collection: 'codenavi.operations', key: { domainId: 1, uid: 1, purpose: 1, keyHash: 1 }, unique: true, owner: 'submission-repository.ts:180' },
    { collection: 'codenavi.operations', key: { readyAt: 1, createdAt: 1 }, owner: 'submission-repository.ts:181' },
    { collection: 'codenavi.admission.locks', key: { expiresAt: 1 }, ttl: true, owner: 'submission-repository.ts:182' },
    // History cursor: the shipped newest-first list is served by the index order.
    {
        collection: 'records',
        key: { domainId: 1, uid: 1, 'codenavi.createdAt': -1, _id: -1 },
        name: 'codenavi_history_cursor_v1',
        owner: 'submission-repository.ts:183-186',
    },
    { collection: 'records', key: { 'codenavi.lifecycle': 1, 'codenavi.leaseUntil': 1 }, owner: 'submission-repository.ts:187' },
    { collection: 'records', key: { domainId: 1, 'codenavi.purpose': 1, pid: 1, 'codenavi.createdAt': 1 }, owner: 'submission-repository.ts:188' },
    {
        collection: 'records',
        key: { domainId: 1, 'codenavi.purpose': 1, 'codenavi.lifecycle': 1, 'codenavi.createdAt': 1, _id: 1 },
        owner: 'submission-repository.ts:189-195',
    },
    // apps/api/src/contexts/judging/repository/judging-repository.ts:27-31
    { collection: 'tasks', key: { type: 1, status: 1, priority: 1, createdAt: 1 }, owner: 'judging-repository.ts:27' },
    { collection: 'tasks', key: { type: 1, status: 1, capabilityKey: 1, priority: 1, createdAt: 1 }, owner: 'judging-repository.ts:28' },
    { collection: 'codenavi.executor.capabilities', key: { key: 1, instanceId: 1 }, unique: true, owner: 'judging-repository.ts:29' },
    { collection: 'codenavi.executor.capabilities', key: { expiresAt: 1 }, ttl: true, owner: 'judging-repository.ts:30' },
    { collection: 'codenavi.executor.capabilities', key: { key: 1, expiresAt: 1 }, owner: 'judging-repository.ts:31' },
    // apps/api/src/contexts/leaderboard/repository/leaderboard-repository.ts:21
    { collection: 'codenavi.user.profiles', key: { domainId: 1, uid: 1 }, unique: true, owner: 'leaderboard-repository.ts:21' },
    // apps/api/src/contexts/contest/repository/contest-repository.ts:35-38
    { collection: 'codenavi.contests', key: { domainId: 1, status: 1, startAt: -1 }, owner: 'contest-repository.ts:35' },
    { collection: 'codenavi.contest.registrations', key: { domainId: 1, contestId: 1, uid: 1 }, unique: true, owner: 'contest-repository.ts:36' },
    { collection: 'codenavi.contest.registrations', key: { domainId: 1, contestId: 1, joinedAt: 1 }, owner: 'contest-repository.ts:37' },
    { collection: 'codenavi.contest.clarifications', key: { domainId: 1, contestId: 1, createdAt: -1 }, owner: 'contest-repository.ts:38' },
    // apps/api/src/contexts/game/repository/game-repository.ts:47-52
    { collection: 'codenavi.game.runs', key: { domainId: 1, uid: 1, dayKey: 1 }, owner: 'game-repository.ts:49' },
    { collection: 'codenavi.game.hintunlocks', key: { domainId: 1, uid: 1, levelId: 1, tier: 1 }, unique: true, owner: 'game-repository.ts:50' },
    // apps/api/src/contexts/identity: AuthService.initialize() at auth-service.ts:105-112
    { collection: 'codenavi.auth.users', key: { domainId: 1, username: 1 }, unique: true, owner: 'user-repository.ts:22 (auth-service.ts:107)' },
    { collection: 'codenavi.auth.users', key: { domainId: 1, uid: 1 }, unique: true, owner: 'user-repository.ts:23 (auth-service.ts:107)' },
    { collection: 'codenavi.auth.sessions', key: { domainId: 1, uid: 1 }, owner: 'session-repository.ts:30 (auth-service.ts:108)' },
    { collection: 'codenavi.auth.sessions', key: { expiresAt: 1 }, ttl: true, owner: 'session-repository.ts:31 (auth-service.ts:108)' },
    { collection: 'codenavi.auth.resets', key: { expiresAt: 1 }, ttl: true, owner: 'token-repository.ts:18 (auth-service.ts:109)' },
    { collection: 'codenavi.auth.resets', key: { domainId: 1, uid: 1, createdAt: -1 }, owner: 'token-repository.ts:19 (auth-service.ts:109)' },
    { collection: 'codenavi.auth.resets', key: { tokenHash: 1, domainId: 1 }, owner: 'token-repository.ts:20 (auth-service.ts:109)' },
    { collection: 'codenavi.auth.emailtokens', key: { expiresAt: 1 }, ttl: true, owner: 'token-repository.ts:70 (auth-service.ts:110)' },
    { collection: 'codenavi.auth.emailtokens', key: { tokenHash: 1, domainId: 1 }, owner: 'token-repository.ts:71 (auth-service.ts:110)' },
    // apps/api/src/contexts/identity/service/oidc-service.ts:62-64 (wired via app.ts:328 start())
    { collection: 'codenavi.auth.oidcstates', key: { expiresAt: 1 }, ttl: true, owner: 'oidc-state-repository.ts:37 (app.ts:328)' },
    // apps/api/src/app.ts:217-222 — HTTP composition-root rate limiter bootstrap, not part of service.initialize().
    { collection: 'codenavi.ratelimits', key: { expiresAt: 1 }, ttl: true, owner: 'app.ts:217-222' },
];

/** Collections that carry no declared index: only `_id_` may exist. */
const DECLARED_EMPTY = ['codenavi.auth.counters', 'codenavi.auth.externals'];

/** Every collection the product is allowed to open in this database. */
const DECLARED_COLLECTIONS = new Set([
    ...DECLARED_INDEXES.map((entry) => entry.collection),
    ...DECLARED_EMPTY,
]);

interface Measurement {
    label: string;
    expectedIndexes: string[];
    chosenIndexes: string[];
    stages: string[];
    docsExamined: number;
    keysExamined: number;
    returned: number;
    executionTimeMillis: number;
}

const measurements: Measurement[] = [];
const limitations: Measurement[] = [];

function walkPlan(value: any, stages: string[], indexes: string[]) {
    if (Array.isArray(value)) {
        for (const entry of value) walkPlan(entry, stages, indexes);
        return;
    }
    if (!value || typeof value !== 'object') return;
    if (typeof value.stage === 'string') stages.push(value.stage);
    if (typeof value.indexName === 'string' && !indexes.includes(value.indexName)) indexes.push(value.indexName);
    for (const [field, child] of Object.entries(value)) {
        if (field === 'stage' || field === 'indexName' || field === 'keyPattern') continue;
        if (child && typeof child === 'object') walkPlan(child, stages, indexes);
    }
}

async function measure(
    label: string,
    collection: any,
    filter: any,
    sort: any,
    limit: number,
    expectedIndexes: string[],
): Promise<Measurement> {
    const explained = await collection.find(filter).sort(sort).limit(limit).explain('executionStats');
    const stages: string[] = [];
    const chosenIndexes: string[] = [];
    walkPlan(explained.queryPlanner.winningPlan, stages, chosenIndexes);
    const stats = explained.executionStats;
    return {
        label,
        expectedIndexes,
        chosenIndexes,
        stages,
        docsExamined: stats.totalDocsExamined ?? 0,
        keysExamined: stats.totalKeysExamined ?? 0,
        returned: stats.nReturned ?? 0,
        executionTimeMillis: stats.executionTimeMillis ?? 0,
    };
}

function detail(measurement: Measurement) {
    return (
        `${measurement.label}: plan ${measurement.stages.join(' > ')} via ` +
        `${measurement.chosenIndexes.join('|') || '(none)'}; docs=${measurement.docsExamined} ` +
        `keys=${measurement.keysExamined} returned=${measurement.returned} ` +
        `time=${measurement.executionTimeMillis}ms expected=${measurement.expectedIndexes.join('|')}`
    );
}

/** D3 acceptance rule for a query the app actually sends and that must be index-served. */
function assertIndexServed(measurement: Measurement) {
    assert.ok(!measurement.stages.includes('COLLSCAN'), `COLLSCAN in ${detail(measurement)}`);
    assert.ok(
        measurement.docsExamined <= measurement.keysExamined + 5,
        `documents examined without index keys in ${detail(measurement)}`,
    );
    assert.ok(
        measurement.expectedIndexes.some((name) => measurement.chosenIndexes.includes(name)),
        `wrong index in ${detail(measurement)}`,
    );
}

function autoName(key: Record<string, 1 | -1>) {
    return Object.entries(key).map(([field, direction]) => `${field}_${direction}`).join('_');
}

function indexSignature(index: { name: string; key: Record<string, number>; unique?: boolean; ttl?: boolean }) {
    return JSON.stringify({
        name: index.name,
        key: Object.entries(index.key).map(([field, direction]) => `${field}:${direction}`),
        unique: index.unique === true,
        ttl: index.ttl === true,
    });
}

/** Index list for a collection that may not exist yet (a bootstrap-only product run never
 * touches e.g. `record.histories`); MongoDB answers NamespaceNotFound with code 26. */
async function existingIndexes(collectionName: string) {
    try {
        return await db.collection(collectionName).indexes();
    } catch (error: any) {
        if (error?.code === 26 || error?.codeName === 'NamespaceNotFound') return [];
        throw error;
    }
}

/** Every collection in the test database must be declared; an undeclared one is
 * a blind spot the per-collection index equality could never see (for example,
 * a new collection introduced by a future feature or plugin). */
async function assertDeclaredCollections() {
    const listed = (await db.listCollections({}, { nameOnly: true }).toArray())
        .map((entry: any) => String(entry.name))
        .filter((name: string) => !name.startsWith('system.'));
    const undeclared = listed.filter((name: string) => !DECLARED_COLLECTIONS.has(name)).sort();
    assert.deepEqual(
        undeclared,
        [],
        `undeclared collection(s) in ${databaseName}: [${undeclared.join(', ')}]; ` +
            `declared collections=${DECLARED_COLLECTIONS.size}, found=${listed.length}`,
    );
    const declaredWithIndexes = [...new Set(DECLARED_INDEXES.map((entry) => entry.collection))];
    const missing = declaredWithIndexes.filter((name) => !listed.includes(name)).sort();
    assert.deepEqual(
        missing,
        [],
        `declared indexed collection(s) missing from ${databaseName}: [${missing.join(', ')}]`,
    );
}

/** Per-collection index set equality: name, key order/direction, uniqueness and TTL. */
async function assertDeclaredIndexSets() {
    const collections = new Map<string, DeclaredIndex[]>();
    for (const declared of DECLARED_INDEXES) {
        collections.set(declared.collection, [...(collections.get(declared.collection) || []), declared]);
    }
    let declaredCount = 0;
    for (const [collectionName, declared] of collections) {
        const actualIndexes = (await existingIndexes(collectionName)).filter((index: any) => index.name !== '_id_');
        const actual = actualIndexes.map((index: any) => ({
            name: index.name,
            key: index.key,
            unique: index.unique === true,
            ttl: index.expireAfterSeconds === 0,
        }));
        const expected = declared.map((entry) => ({
            name: entry.name ?? autoName(entry.key),
            key: entry.key as Record<string, number>,
            unique: entry.unique === true,
            ttl: entry.ttl === true,
        }));
        declaredCount += declared.length;

        const actualSignatures = actual.map(indexSignature).sort();
        const expectedSignatures = expected.map(indexSignature).sort();
        assert.equal(
            actualSignatures.length,
            expectedSignatures.length,
            `${collectionName}: extra or missing index. actual=[${actualSignatures.join(', ')}] declared=[${expectedSignatures.join(', ')}] (${declared.map((entry) => entry.owner).join('; ')})`,
        );
        assert.deepEqual(
            actualSignatures,
            expectedSignatures,
            `${collectionName}: index name/key/uniqueness drifted from its declaration (${declared.map((entry) => entry.owner).join('; ')})`,
        );
    }
    for (const collectionName of DECLARED_EMPTY) {
        const names = (await existingIndexes(collectionName)).map((index: any) => index.name);
        assert.deepEqual(
            names.filter((name: string) => name !== '_id_'),
            [],
            `${collectionName} declares no index; only _id_ may exist`,
        );
    }
    return declaredCount;
}

async function waitForIndex(collection: string, name: string, timeoutMs = 5000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        const names = (await existingIndexes(collection)).map((index: any) => index.name);
        if (names.includes(name)) return;
        await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert.fail(`index ${name} on ${collection} was not created within ${timeoutMs}ms`);
}

function seedRecord(index: number) {
    const domainId = DOMAINS[index % DOMAINS.length];
    const uid = (index % USERS) + 1;
    const pid = ((index * 7 + Math.floor(index / USERS)) % PROBLEMS) + 1;
    const purpose = index % 5 === 4 ? 'run' : 'submit';
    const createdAt = new Date(SEED_START + index * MINUTE);
    const lifecycle = index % 10 < 6 ? 'finished' : index % 10 < 9 ? 'queued' : 'running';
    const leaseUntil = lifecycle === 'running'
        ? new Date(index % 20 === 19 ? SEED_START - MINUTE : SEED_START + 400 * 365 * 24 * 60 * MINUTE)
        : undefined;
    const finished = lifecycle === 'finished';
    return {
        domainId,
        pid,
        uid,
        lang: 'python',
        code: 'print(1)',
        status: finished ? 4 : 0,
        score: finished && purpose === 'submit' && index % 4 === 0 ? 100 : 0,
        time: index % 900,
        memory: index % 4000,
        judgeTexts: [],
        compilerTexts: [],
        testCases: [],
        judger: null,
        judgeAt: finished ? createdAt : null,
        rejudged: false,
        codenavi: {
            contractVersion: 1,
            purpose,
            mode: 'stdin_stdout',
            runtimeId: 'python',
            revisionId: `revision-${pid}-v1`,
            revisionDigest: `sha256:${'d'.repeat(64)}`,
            lifecycle,
            generation: 1,
            attemptId: randomUUID(),
            sequence: 0,
            retryCount: 0,
            verdict: finished ? (purpose === 'submit' && index % 4 === 0 ? 'AC' : 'WA') : undefined,
            reasonCode: finished ? 'SEEDED' : undefined,
            stars: finished && purpose === 'submit' && index % 4 === 0 ? 3 : undefined,
            ...(leaseUntil ? { leaseUntil } : {}),
            createdAt,
            updatedAt: createdAt,
            requestFingerprint: `sha256:${'e'.repeat(64)}`,
        },
    };
}

function seedAuditRows() {
    return Array.from({ length: AUDIT_ROWS }, (_, index) => ({
        domainId: index % 3 === 0 ? 'work' : 'school',
        uid: (index % USERS) + 1,
        action: index % 4 === 0 ? 'revision.publish' : 'submission.finalize',
        subject: `subject-${index}`,
        createdAt: new Date(SEED_START + index * 30_000),
    }));
}

async function seedVolume() {
    const records = Array.from({ length: RECORDS }, (_, index) => seedRecord(index));
    await db.collection('records').insertMany(records, { ordered: false });

    const capabilityKeys = ['stdin_stdout:python', 'function:javascript', 'sql_query:python'];
    const tasks = Array.from({ length: TASKS }, (_, index) => ({
        _id: `task-${index}`,
        type: 'codenavi',
        status: index % 10 === 9 ? 'claimed' : 'pending',
        rid: records[index % records.length]._id,
        domainId: DOMAINS[index % DOMAINS.length],
        generation: 1,
        capabilityKey: capabilityKeys[index % capabilityKeys.length],
        executorVersion: 'exec-v1',
        runtimeDigest: RUNTIME_DIGEST,
        priority: index % 6 === 5 ? -20 : 0,
        createdAt: new Date(SEED_START + index * 1000),
    }));
    await db.collection('tasks').insertMany(tasks, { ordered: false });

    await db.collection('codenavi.audit').insertMany(seedAuditRows(), { ordered: false });

    const operations = Array.from({ length: OPERATIONS }, (_, index) => ({
        domainId: DOMAINS[index % DOMAINS.length],
        uid: (index % USERS) + 1,
        purpose: 'submit',
        keyHash: `sha256:${index.toString(16).padStart(64, '0')}`,
        fingerprint: `sha256:${'f'.repeat(64)}`,
        recordId: records[index]._id,
        createdAt: new Date(SEED_START + index * MINUTE),
        readyAt: new Date(SEED_START + index * MINUTE),
    }));
    await db.collection('codenavi.operations').insertMany(operations, { ordered: false });

    const registrations = Array.from({ length: REGISTRATIONS }, (_, index) => ({
        domainId: DOMAINS[index % DOMAINS.length],
        contestId: `contest-${index % 3}`,
        uid: (index % USERS) + 1,
        joinedAt: new Date(SEED_START + index * MINUTE),
        frozenScore: index % 17,
    }));
    await db.collection('codenavi.contest.registrations').insertMany(registrations, { ordered: false });

    const contests = Array.from({ length: 30 }, (_, index) => ({
        domainId: DOMAINS[index % DOMAINS.length],
        contestId: `contest-${index % 3}`,
        title: `Contest ${index}`,
        status: index % 2 === 0 ? 'published' : 'finished',
        startAt: new Date(SEED_START + index * 3600_000),
        endAt: new Date(SEED_START + (index + 1) * 3600_000),
        problemIds: [1, 2, 3],
    }));
    await db.collection('codenavi.contests').insertMany(contests, { ordered: false });
}

describe('Mongo index usage at volume', { concurrency: false, timeout: 180000 }, () => {
    before(async () => {
        const externalMongoUrl = process.env.CODENAVI_MONGO_URL || process.env.MONGO_URL;
        let uri = externalMongoUrl;
        if (!uri) {
            const { MongoMemoryServer } = await import('mongodb-memory-server');
            mongod = await MongoMemoryServer.create({
                binary: { version: process.env.MONGOMS_VERSION || '7.0.24' },
                instance: { dbName: databaseName },
            });
            uri = mongod.getUri();
        }
        client = await MongoClient.connect(uri);
        db = client.db(databaseName);
        // Simulate an upgraded database: the superseded newest-first history index and
        // the superseded authoring revision prefix index still exist before boot, so
        // both drop-at-boot paths are exercised by the real bootstrap and the
        // exact-inventory assertion below covers them either way.
        await db.collection('records').createIndex({ domainId: 1, uid: 1, 'codenavi.createdAt': -1 });
        await db.collection('codenavi.revisions').createIndex({ domainId: 1, problemId: 1, createdAt: -1 });
        // The real product bootstrap: service.initialize() + auth.initialize() + oidc.init()
        // + the HTTP rate-limit TTL index. Port 0 keeps the listener ephemeral.
        app = createApp({
            store: new MongoStore(db, client),
            devLocal: false,
            seedProblems: false,
            worker: false,
            judgeRoster: false,
            port: 0,
            sessionSecret: 'index-usage-test-secret-with-at-least-32-chars',
        });
        await app.start();
        await waitForIndex('codenavi.ratelimits', 'expiresAt_1');
        await seedVolume();
    }, { timeout: 180000 });

    after(async () => {
        await app?.close();
        try {
            await client?.db(databaseName).dropDatabase();
        } finally {
            await client?.close();
            await mongod?.stop();
        }
    });

    it('creates exactly the declared index set and no undeclared collection', async () => {
        const declaredCount = await assertDeclaredIndexSets();
        await assertDeclaredCollections();
        assert.equal(declaredCount, DECLARED_INDEXES.length, 'the declared inventory is complete');
        assert.ok(declaredCount >= 33, `declared inventory covers the whole product: ${declaredCount}`);
    });

    it('drops the superseded history index at boot on an upgraded database', async () => {
        const names = (await db.collection('records').listIndexes().toArray()).map((index: any) => String(index.name));
        assert.ok(names.includes('codenavi_history_cursor_v1'), 'the current cursor index exists');
        assert.equal(
            names.includes('domainId_1_uid_1_codenavi.createdAt_-1'),
            false,
            'the seeded legacy index was dropped by the bootstrap, not left beside the new one',
        );
        const keys = (await db.collection('records').listIndexes().toArray())
            .find((index: any) => index.name === 'codenavi_history_cursor_v1')?.key;
        assert.deepEqual(keys, { domainId: 1, uid: 1, 'codenavi.createdAt': -1, _id: -1 });
    });

    it('drops the superseded revision prefix index at boot on an upgraded database', async () => {
        const indexes = await db.collection('codenavi.revisions').listIndexes().toArray();
        const names = indexes.map((index: any) => String(index.name));
        assert.ok(names.includes('codenavi_revision_cursor_v1'), 'the current cursor index exists');
        assert.equal(
            names.includes('domainId_1_problemId_1_createdAt_-1'),
            false,
            'the seeded legacy prefix index was dropped by the bootstrap, not left beside the cursor index',
        );
        const cursor = indexes.find((index: any) => index.name === 'codenavi_revision_cursor_v1');
        assert.deepEqual(cursor?.key, { domainId: 1, problemId: 1, createdAt: -1, _id: -1 });
    });

    it('fails the inventory when an undeclared collection appears, and recovers when it is dropped', async () => {
        // Negative control: a brand-new undeclared collection (e.g. one introduced by a
        // future plugin) must not slip past the collection-set equality.
        const probe = db.collection('codenavi.probe_undeclared');
        await probe.insertOne({ domainId: 'school', marker: 'negative-control' });
        await assert.rejects(
            () => assertDeclaredCollections(),
            (error: any) => {
                const message = String(error?.message || error);
                assert.match(message, /codenavi\.probe_undeclared/, 'the failure names the undeclared collection');
                return true;
            },
        );
        await probe.drop();
        await assertDeclaredCollections();
        await assertDeclaredIndexSets();
    });

    it('serves every hot query the app sends from an index without over-examining documents', async () => {
        const records = db.collection('records');
        const now = new Date();
        const headObjectId = new ObjectId();

        // Shipped history page: submission-repository.ts findHistoryPage filter {domainId,uid}
        // sorted by codenavi.createdAt -1, _id -1, which codenavi_history_cursor_v1 covers directly.
        const historyShipped = await measure(
            'history page (cursor index)',
            records,
            { domainId: 'school', uid: 7, codenavi: { $exists: true } },
            { 'codenavi.createdAt': -1, _id: -1 },
            20,
            ['codenavi_history_cursor_v1'],
        );
        assert.equal(historyShipped.returned, 20, 'a full history page is returned');
        assert.ok(
            !historyShipped.stages.includes('SORT'),
            `the history order comes from the cursor index, not a blocking SORT: ${detail(historyShipped)}`,
        );
        assert.ok(!historyShipped.stages.includes('COLLSCAN'), `no COLLSCAN in ${detail(historyShipped)}`);
        assert.ok(
            historyShipped.docsExamined <= 25,
            `the history page examines only the returned slice: ${detail(historyShipped)}`,
        );

        // 2. Worker queue claim: judging-repository.ts:42-48 sort {priority,createdAt}.
        const claim = await measure(
            'queue claim',
            db.collection('tasks'),
            {
                type: 'codenavi',
                status: 'pending',
                $or: [
                    { capabilityKey: 'stdin_stdout:python', executorVersion: 'exec-v1', runtimeDigest: RUNTIME_DIGEST },
                    { capabilityKey: 'function:javascript', executorVersion: 'exec-v1', runtimeDigest: RUNTIME_DIGEST },
                ],
            },
            { priority: 1, createdAt: 1 },
            1,
            ['type_1_status_1_capabilityKey_1_priority_1_createdAt_1', 'type_1_status_1_priority_1_createdAt_1'],
        );
        measurements.push(claim);
        assertIndexServed(claim);
        assert.ok(
            claim.chosenIndexes.includes('type_1_status_1_capabilityKey_1_priority_1_createdAt_1'),
            `queue claim must use the capability route index: ${claim.chosenIndexes.join('|')}`,
        );

        // 3. Idempotency replay lookup: submission-repository.ts:256-258 on the unique key.
        const operation = await seededOperation();
        const idempotency = await measure(
            'idempotency lookup',
            db.collection('codenavi.operations'),
            { domainId: operation.domainId, uid: operation.uid, purpose: operation.purpose, keyHash: operation.keyHash },
            {},
            1,
            ['domainId_1_uid_1_purpose_1_keyHash_1'],
        );
        measurements.push(idempotency);
        assert.equal(idempotency.returned, 1, 'the seeded operation resolves');
        assertIndexServed(idempotency);

        // 4. Contest/campaign projection replay: submission-repository.ts:107-118, 120-135.
        const projection = await measure(
            'finished projection',
            records,
            {
                domainId: 'school',
                'codenavi.purpose': 'submit',
                'codenavi.lifecycle': 'finished',
                'codenavi.createdAt': { $lte: now },
                _id: { $lte: headObjectId },
            },
            { 'codenavi.createdAt': 1, _id: 1 },
            5_000,
            ['domainId_1_codenavi.purpose_1_codenavi.lifecycle_1_codenavi.createdAt_1__id_1'],
        );
        measurements.push(projection);
        assert.ok(!projection.stages.includes('SORT'), `finished projection must be index-ordered: ${detail(projection)}`);
        assertIndexServed(projection);

        // 5. Staff audit page: audit-repository.ts:23-28 sort {createdAt:-1,_id:-1} limit 50.
        const audit = await measure(
            'audit page',
            db.collection('codenavi.audit'),
            { domainId: 'school' },
            { createdAt: -1, _id: -1 },
            50,
            ['domainId_1_createdAt_-1__id_-1'],
        );
        measurements.push(audit);
        assert.equal(audit.returned, 50, 'a full audit page is returned');
        assert.ok(!audit.stages.includes('SORT'), `audit page must be index-ordered: ${detail(audit)}`);
        assertIndexServed(audit);

        // 6. Expired-lease scan: submission-record-store.ts:189-197.
        const leases = await measure(
            'expired leases',
            records,
            {
                'codenavi.lifecycle': { $in: ['preparing', 'compiling', 'running', 'checking'] },
                'codenavi.leaseUntil': { $lte: now },
            },
            {},
            100,
            ['codenavi.lifecycle_1_codenavi.leaseUntil_1'],
        );
        measurements.push(leases);
        assert.ok(leases.returned > 0, 'seeded expired leases are found');
        assertIndexServed(leases);

        // 7. Authoring revision page: authoring-repository.ts findRevisionPage filters
        // {domainId, problemId} and sorts {createdAt:-1,_id:-1} with simple collation.
        await db.collection('codenavi.revisions').insertMany(
            Array.from({ length: 40 }, (_, index) => ({
                _id: `revision-page-${String(index).padStart(2, '0')}`,
                domainId: 'school',
                problemId: 7,
                status: index === 0 ? 'published' : 'draft',
                digest: `sha256:${'a'.repeat(64)}`,
                createdAt: new Date(SEED_START + index * MINUTE),
            })),
            { ordered: false },
        );
        const revisionPage = await measure(
            'authoring revision page (cursor index)',
            db.collection('codenavi.revisions'),
            { domainId: 'school', problemId: 7 },
            { createdAt: -1, _id: -1 },
            11,
            ['codenavi_revision_cursor_v1'],
        );
        measurements.push(revisionPage);
        assert.equal(revisionPage.returned, 11, 'a full revision page plus the continuation probe is returned');
        assert.ok(!revisionPage.stages.includes('SORT'), `the revision order comes from the cursor index: ${detail(revisionPage)}`);
        assertIndexServed(revisionPage);

        // The shipped history page is measured above with codenavi_history_cursor_v1;
        // a second candidate-sort probe would now just repeat the shipped query.

        console.log(`INDEX_USAGE_TABLE ${JSON.stringify([
            { query: 'history page (cursor index)', ...historyShipped },
            ...measurements,
        ].map(tableRow))}`);
        console.log(`INDEX_LIMITATION_TABLE ${JSON.stringify(limitations.map(tableRow))}`);
    });

    it('reproduces the audit index change before and after on a fresh seeded collection', async () => {
        const probe = db.collection('codenavi.audit_preupgrade_probe');
        const rows = seedAuditRows();
        await probe.insertMany(rows, { ordered: false });
        const schoolRows = rows.filter((row) => row.domainId === 'school').length;
        const page = { filter: { domainId: 'school' }, sort: { createdAt: -1, _id: -1 }, limit: 50 };

        // BEFORE: the index the product shipped before this drill.
        await probe.createIndex({ domainId: 1, createdAt: -1 });
        const before = await measure('audit page (old index only)', probe, page.filter, page.sort, page.limit, ['domainId_1_createdAt_-1']);
        limitations.push(before);
        assert.ok(before.stages.includes('SORT'), `old audit index must require a blocking SORT: ${detail(before)}`);
        assert.equal(before.returned, 50, 'the page still returns 50 rows');
        assert.equal(before.docsExamined, schoolRows, `old index sorts the whole domain history: ${detail(before)}`);
        assert.equal(before.keysExamined, schoolRows, `old index scans every domain audit key: ${detail(before)}`);

        // AFTER: the fix, added while the old index still exists as a live upgrade would leave it.
        await probe.createIndex({ domainId: 1, createdAt: -1, _id: -1 });
        const after = await measure('audit page (old + new index)', probe, page.filter, page.sort, page.limit, ['domainId_1_createdAt_-1__id_-1']);
        assert.ok(!after.stages.includes('SORT'), `new audit index must be order-capable: ${detail(after)}`);
        assert.equal(after.returned, 50, 'the page still returns 50 rows');
        assert.ok(after.docsExamined <= 60, `new audit index examines only the page plus slack: ${detail(after)}`);
        assert.ok(after.keysExamined <= 60, `new audit index scans only the page plus slack: ${detail(after)}`);
        assert.ok(after.chosenIndexes.includes('domainId_1_createdAt_-1__id_-1'), `new audit index is chosen: ${detail(after)}`);

        console.log(`AUDIT_INDEX_PROBE ${JSON.stringify({ schoolRows, before: tableRow(before), after: tableRow(after) })}`);
    });
});

function tableRow(measurement: Measurement) {
    return {
        query: measurement.label,
        expected: measurement.expectedIndexes.join(' | '),
        chosen: measurement.chosenIndexes.join(' | '),
        stages: measurement.stages.join(' > '),
        docs: measurement.docsExamined,
        keys: measurement.keysExamined,
        returned: measurement.returned,
        ms: measurement.executionTimeMillis,
    };
}

/** Reads back one seeded operation row so the idempotency lookup uses real data. */
async function seededOperation() {
    const row = await db.collection('codenavi.operations').find({}).sort({ createdAt: 1 }).limit(1).next();
    assert.ok(row, 'seeded operation exists');
    return row;
}
