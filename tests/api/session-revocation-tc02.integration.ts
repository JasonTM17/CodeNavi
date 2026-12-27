/**
 * TC-02 delivery evidence (Phase 02 S1/S2) on a real MongoDB.
 *
 * Provision: two independent app instances, each with its own MongoClient and
 * its own in-process objects (service, auth, limiter wrapper), sharing only the
 * MongoMemoryServer database. That is the "two processes share one state source"
 * condition without spawning children: session rows, records, tasks and the
 * idempotency ledger are read from the shared store, so a revocation committed
 * by instance A is visible to instance B.
 *
 * Scenarios:
 *   A. Two tabs, revoke on A before B writes (password change, admin suspension,
 *      role downgrade). Each denied write must leave 0 records, 0 tasks and
 *      0 operation rows.
 *   B. Deterministic barrier: revocation committed before request dispatch (20
 *      iterations) must create 0 records/jobs. A test-only store wrapper also
 *      pauses the session lookup after the row was read; revoking the session
 *      from the other instance before the write decision must then be refused
 *      at the operation-time re-check (0 records/jobs/operations), while the
 *      same seam without a revocation still admits the write (positive control).
 *   C. Real write routes with valid cookie + Origin but no X-CodeNavi-CSRF.
 *   D. Two-process shared submit budget (MongoSlidingRateLimiter).
 *
 * Synthetic users/passwords only; no production source is touched.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { MongoClient } from 'mongodb';
import { MongoStore } from '../../apps/api/src/platform/store.ts';
import { AuthService } from '../../apps/api/src/contexts/identity/service/auth-service.ts';
import { buildUser } from '../../apps/api/src/domain/constants.ts';
import { createApp } from '../../apps/api/src/app.ts';

const API = '/codenavi/api/v1';
const DOMAIN = 'default';
const PROBLEM_ID = 7;
const SESSION_SECRET = 'tc02-wave13-session-secret-at-least-32-chars';
const RUNTIME_DIGEST = `sha256:${'b'.repeat(64)}`;
const EXECUTOR_VERSION = 'tc02-trusted-executor-v1';
const MUTANT_MARKER = 'TRUSTED_MUTANT_MARKER';
const databaseName = `codenavi_tc02_${randomUUID().replaceAll('-', '')}`;

interface Counts {
    records: number;
    tasks: number;
    operations: number;
}

interface BarrierHooks {
    armed: boolean;
    entered: Promise<void> | null;
    gate: Promise<void> | null;
    resolveEntered: (() => void) | null;
    releaseGate: (() => void) | null;
}

const barrierHooks: BarrierHooks = {
    armed: false,
    entered: null,
    gate: null,
    resolveEntered: null,
    releaseGate: null,
};

let mongod: { getUri: () => string; stop: () => Promise<void> } | undefined;
let clientA: MongoClient;
let clientB: MongoClient;
let db: any;
let appA: any;
let appB: any;
let infoA: { origin: string };
let infoB: { origin: string };
let testAuth: AuthService;
let publishedRevisionId = '';

function manifestFor(title: string) {
    return {
        contractVersion: 1,
        title,
        statement: { vi: 'TC-02 synthetic fixture; no learner data' },
        mode: 'stdin_stdout',
        runtimes: ['python'],
        difficulty: 'easy',
        tags: ['tc02'],
        limits: { cpuMs: 1000, wallMs: 2000, memoryMb: 128, pids: 16, outputBytes: 10000, compileMs: 1000, maxSourceBytes: 10000 },
        algorithm: { version: 1, mode: 'stdin_stdout', comparison: { kind: 'tokens' } },
        samples: [{ input: 'PUBLIC_SAMPLE', expected: 'PUBLIC_EXPECTED' }],
        testcases: [{ id: 'private-1', input: 'HIDDEN_INPUT', expected: 'HIDDEN_EXPECTED', hidden: true }],
        starterCode: { python: 'TRUSTED_STARTER_MARKER' },
        referenceSolutions: { python: 'TRUSTED_REFERENCE_MARKER' },
        mutantSolutions: { python: [MUTANT_MARKER] },
        provenance: { author: 'CodeNavi TC-02 fixture', license: 'CC0-1.0', origin: 'original' },
    };
}

/** Trusted fixture executor: never evaluates learner source; mutants are rejected. */
const trustedExecute = async (job: any) => ({
    verdict: job.source === MUTANT_MARKER ? 'WA' : 'AC',
    reasonCode: 'TRUSTED_TC02_TEST',
    timeMs: 1,
    memoryKiB: 1,
});

async function registerTrustedExecutor(service: any) {
    await service.registerExecutor('stdin_stdout', 'python', {
        execute: trustedExecute,
        version: EXECUTOR_VERSION,
        runtimeDigest: RUNTIME_DIGEST,
        verified: true,
        cancellationSafe: true,
        evidenceRef: 'integration:tc02-trusted-function-no-source-execution',
    });
}

async function seedPublishedProblem(service: any) {
    await service.createProblemDoc(DOMAIN, 3, manifestFor('TC-02 seeded problem'), { problemId: PROBLEM_ID, hidden: false });
    const draft = await service.createDraft(DOMAIN, PROBLEM_ID, 3, manifestFor('TC-02 seeded problem'));
    await service.validateDraft(DOMAIN, PROBLEM_ID, draft.revisionId, 3);
    await service.publish(DOMAIN, PROBLEM_ID, draft.revisionId, 3);
    return String(draft.revisionId);
}

/**
 * Test-only store facade. Everything delegates to the real MongoStore, except
 * the session `findOne`: when armed it returns the already-read document only
 * after the barrier is released. No production file is modified.
 */
function barrierStore(real: MongoStore, hooks: BarrierHooks) {
    const sessionCollection = 'codenavi.auth.sessions';
    return {
        get kind() {
            return real.kind;
        },
        collection(name: string) {
            const collection = (real.collection as any).call(real, name);
            if (name !== sessionCollection) return collection;
            return new Proxy(collection, {
                get(target, property) {
                    if (property === 'findOne') {
                        return async (...args: any[]) => {
                            const doc = await (target as any).findOne(...args);
                            if (hooks.armed) {
                                // Disarm on the first intercept: exactly one session read
                                // pauses per armed window, so the operation-time re-check
                                // runs unimpeded against the real store after release.
                                hooks.armed = false;
                                hooks.resolveEntered?.();
                                await hooks.gate;
                            }
                            return doc;
                        };
                    }
                    const value = (target as any)[property];
                    return typeof value === 'function' ? value.bind(target) : value;
                },
            });
        },
        catalogQuery: (params: any) => (real.catalogQuery as any).call(real, params),
        ping: () => real.ping(),
        close: () => real.close(),
    } as any;
}

function armBarrier(hooks: BarrierHooks) {
    hooks.armed = true;
    let resolveEntered!: () => void;
    let releaseGate!: () => void;
    hooks.entered = new Promise<void>((done) => {
        resolveEntered = done;
    });
    hooks.gate = new Promise<void>((done) => {
        releaseGate = done;
    });
    hooks.resolveEntered = resolveEntered;
    hooks.releaseGate = releaseGate;
}

function releaseBarrier(hooks: BarrierHooks) {
    hooks.armed = false;
    hooks.releaseGate?.();
}

interface RawInit {
    cookie?: string;
    csrf?: string | null;
    originHeader?: string | null;
    contentType?: string | null;
    body?: unknown;
}

async function request(origin: string, method: string, path: string, init: RawInit = {}) {
    const headers: Record<string, string> = {};
    if (init.cookie) headers.Cookie = init.cookie;
    let payload: string | undefined;
    if (method !== 'GET') {
        const contentType = init.contentType === undefined ? 'application/json' : init.contentType;
        if (contentType !== null) headers['Content-Type'] = contentType;
        const originHeader = init.originHeader === undefined ? origin : init.originHeader;
        if (originHeader !== null) headers.Origin = originHeader;
        if (init.csrf) headers['X-CodeNavi-CSRF'] = init.csrf;
        payload = JSON.stringify(init.body ?? {});
    }
    const response = await fetch(`${origin}${path}`, { method, headers, body: payload, redirect: 'manual' });
    const text = await response.text();
    let json: any = null;
    try {
        json = JSON.parse(text);
    } catch {}
    return { status: response.status, json, text };
}

function cookieFor(sid: string) {
    return `codenavi_sid=${sid}`;
}

/** Synthetic account created through the real service (no HTTP rate limit involved). */
async function makeUser(username: string) {
    const password = `tc02 password for ${username}`;
    const user = await testAuth.register(DOMAIN, {
        username,
        displayName: `TC02 ${username}`,
        password,
    });
    const session = await testAuth.createSession(DOMAIN, user);
    return { user, session, password };
}

/** Two independent session rows for one account: the two-tab state. */
async function makeTabs(uid: number, name: string, role: 'learner' | 'author' | 'admin' = 'learner') {
    const user = buildUser(uid, name, role);
    const tabA = await testAuth.createSession(DOMAIN, user);
    const tabB = await testAuth.createSession(DOMAIN, user);
    return { tabA, tabB };
}

function submissionBody(idempotencyKey: string) {
    return {
        problemId: PROBLEM_ID,
        revisionId: publishedRevisionId,
        runtimeId: 'python',
        source: 'print("tc02")',
        idempotencyKey,
    };
}

async function counts(uid?: number): Promise<Counts> {
    return {
        records:
            uid === undefined
                ? await db.collection('records').countDocuments({ domainId: DOMAIN })
                : await db.collection('records').countDocuments({ domainId: DOMAIN, uid }),
        tasks: await db.collection('tasks').countDocuments({ type: 'codenavi' }),
        operations: await db.collection('codenavi.operations').countDocuments(),
    };
}

function assertNoWrite(before: Counts, after: Counts, label: string) {
    assert.equal(after.records, before.records, `${label}: 0 new records`);
    assert.equal(after.tasks, before.tasks, `${label}: 0 new jobs (tasks)`);
    assert.equal(after.operations, before.operations, `${label}: 0 new admission operations`);
}

async function sessionsFor(uid: number) {
    return db.collection('codenavi.auth.sessions').countDocuments({ domainId: DOMAIN, uid });
}

/** Submit over the HTTP edge with the caller's real session cookie as `sid`. */
async function submitWith(origin: string, sid: string, csrf: string | null, key: string) {
    return request(origin, 'POST', `${API}/submissions`, {
        cookie: cookieFor(sid),
        csrf,
        body: submissionBody(key),
    });
}

describe('TC-02 session revocation across two app instances on real Mongo', { concurrency: false, timeout: 120000 }, () => {
    before(async () => {
        const externalMongoUrl = process.env.CODENAVI_MONGO_URL || process.env.MONGO_URL;
        let uri: string;
        if (externalMongoUrl) {
            uri = externalMongoUrl;
        } else {
            const { MongoMemoryServer } = await import('mongodb-memory-server');
            mongod = await MongoMemoryServer.create({
                binary: { version: process.env.MONGOMS_VERSION || '7.0.24' },
                instance: { dbName: databaseName },
            });
            uri = mongod.getUri();
        }
        clientA = await MongoClient.connect(uri);
        clientB = await MongoClient.connect(uri);
        db = clientA.db(databaseName);
        const storeA = new MongoStore(db, clientA);
        const storeB = new MongoStore(db, clientB);
        appA = createApp({
            store: storeA,
            devLocal: false,
            port: 0,
            worker: false,
            seedProblems: false,
            judgeRoster: false,
            sessionSecret: SESSION_SECRET,
            domainId: DOMAIN,
            maxPendingPerUser: 100,
        });
        appB = createApp({
            store: barrierStore(storeB, barrierHooks),
            devLocal: false,
            port: 0,
            worker: false,
            seedProblems: false,
            judgeRoster: false,
            sessionSecret: SESSION_SECRET,
            domainId: DOMAIN,
            maxPendingPerUser: 100,
        });
        infoA = (await appA.start()) as any;
        infoB = (await appB.start()) as any;
        await registerTrustedExecutor(appA.service);
        await registerTrustedExecutor(appB.service);
        publishedRevisionId = await seedPublishedProblem(appA.service);
        testAuth = new AuthService(storeA, SESSION_SECRET);
        await testAuth.initialize();
        await testAuth.ensureBootstrapAdmin(DOMAIN, 'tc02 bootstrap admin password');
    }, { timeout: 90000 });

    after(async () => {
        releaseBarrier(barrierHooks);
        await appA?.close();
        await appB?.close();
        await clientA?.close();
        await clientB?.close();
        if (mongod) await mongod.stop();
    });

    it('A1: a password change on tab A revokes tab B before it writes; the denied write creates zero records, jobs and operations', async () => {
        const { user, password } = await makeUser('tc02-tab-password');
        const { tabA, tabB } = await makeTabs(user.id, user.name);
        const rotated = 'tc02 rotated password long enough';

        // Control: while both sessions are live, tab B can write through the edge.
        const control = await submitWith(infoB.origin, tabB.sid, tabB.csrfToken, `control-${randomUUID()}`);
        assert.equal(control.status, 202, `tab B control write must be admitted (${control.status})`);
        const afterControl = await counts(user.id);
        assert.equal(afterControl.records, 1, 'the control write created exactly one record');

        // Tab A revokes every session of the account (password rotation is the real mechanism).
        const changed = await request(infoA.origin, 'POST', `${API}/auth/password/change`, {
            cookie: cookieFor(tabA.sid),
            csrf: tabA.csrfToken,
            body: { currentPassword: password, newPassword: rotated },
        });
        assert.equal(changed.status, 200, `password change on tab A must succeed (${changed.status})`);
        assert.equal(await sessionsFor(user.id), 0, 'revocation removed both tab session rows');

        const beforeDenied = await counts(user.id);

        // Tab B (a different app instance) now presents a pre-revocation cookie + token.
        const denied = await submitWith(infoB.origin, tabB.sid, tabB.csrfToken, `revoked-${randomUUID()}`);
        assert.equal(denied.status, 401, `revoked tab B write must be refused (${denied.status})`);
        assert.equal(denied.json?.error?.code, 'AUTHENTICATION_REQUIRED', 'public error code proves the auth guard');

        const afterDenied = await counts(user.id);
        assertNoWrite(beforeDenied, afterDenied, 'post-revocation tab B write');

        // The public session read agrees: the revoked sid no longer resolves the account.
        const sessionRead = await request(infoA.origin, 'GET', `${API}/session`, { cookie: cookieFor(tabB.sid) });
        assert.equal(sessionRead.status, 200);
        assert.equal(sessionRead.json.user, null, 'revoked sid resolves as a guest');

        // Tab A was revoked by the same rotation, so it cannot write either.
        const tabABefore = await counts(user.id);
        const tabADenied = await submitWith(infoA.origin, tabA.sid, tabA.csrfToken, `revoked-a-${randomUUID()}`);
        assert.equal(tabADenied.status, 401, 'the rotating tab session is revoked too');
        assert.equal(tabADenied.json?.error?.code, 'AUTHENTICATION_REQUIRED');
        assertNoWrite(tabABefore, await counts(user.id), 'rotating tab write (self check)');
    });

    it('A2: admin suspension revokes both tab sessions and the suspended account cannot write', async () => {
        const { user } = await makeUser('tc02-tab-suspend');
        const { tabA, tabB } = await makeTabs(user.id, user.name);

        const control = await submitWith(infoB.origin, tabB.sid, tabB.csrfToken, `control-${randomUUID()}`);
        assert.equal(control.status, 202, `tab B control write must be admitted (${control.status})`);
        const afterControl = await counts(user.id);
        assert.equal(afterControl.records, 1);

        const adminDoc = await db.collection('codenavi.auth.users').findOne({ domainId: DOMAIN, username: 'admin' });
        assert.ok(adminDoc, 'bootstrap admin exists');
        const adminSession = await testAuth.createSession(DOMAIN, buildUser(adminDoc.uid, 'TC02 Admin', 'admin'));
        const suspended = await request(infoA.origin, 'POST', `${API}/admin/users/${user.id}/status`, {
            cookie: cookieFor(adminSession.sid),
            csrf: adminSession.csrfToken,
            body: { status: 'suspended', reason: 'tc02 revocation drill' },
        });
        assert.equal(suspended.status, 200, `admin suspension must succeed (${suspended.status})`);
        assert.equal(suspended.json.changed, true);
        assert.equal(await sessionsFor(user.id), 0, 'suspension removed both tab session rows');

        const beforeDenied = await counts(user.id);
        const denied = await submitWith(infoB.origin, tabB.sid, tabB.csrfToken, `suspend-${randomUUID()}`);
        assert.equal(denied.status, 401, `suspended account write must be refused (${denied.status})`);
        assert.equal(denied.json?.error?.code, 'AUTHENTICATION_REQUIRED');
        assertNoWrite(beforeDenied, await counts(user.id), 'suspended tab B write');

        // The suspension decision is on the account, not only the deleted session row.
        const sessionRead = await request(infoB.origin, 'GET', `${API}/session`, { cookie: cookieFor(tabA.sid) });
        assert.equal(sessionRead.json?.user, null, 'suspended account cannot resolve its own session');
    });

    it('A3: a role downgrade is re-checked at the operation, so the still-live session loses authoring rights', async () => {
        const { user } = await makeUser('tc02-role-downgrade');
        await db.collection('codenavi.auth.users').updateOne(
            { domainId: DOMAIN, uid: user.id },
            { $set: { role: 'author' } },
        );
        const tabs = await makeTabs(user.id, user.name, 'author');
        const problems = () => db.collection('problems').countDocuments({ domainId: DOMAIN, owner: user.id });
        const revisions = () => db.collection('codenavi.revisions').countDocuments({ domainId: DOMAIN });
        const beforeAuthoring = { problems: await problems(), revisions: await revisions() };

        const created = await request(infoA.origin, 'POST', `${API}/authoring/problems`, {
            cookie: cookieFor(tabs.tabB.sid),
            csrf: tabs.tabB.csrfToken,
            body: { manifest: manifestFor('TC-02 authoring fixture') },
        });
        assert.equal(created.status, 201, `author must create a problem while the role is held (${created.status})`);
        assert.equal(await problems(), beforeAuthoring.problems + 1, 'the allowed author write created one problem');
        assert.equal(await revisions(), beforeAuthoring.revisions + 1, 'the allowed author write created one revision');

        // Downgrade the account while the same session row stays in place.
        await db.collection('codenavi.auth.users').updateOne(
            { domainId: DOMAIN, uid: user.id },
            { $set: { role: 'learner' } },
        );
        const sessionRow = await db
            .collection('codenavi.auth.sessions')
            .findOne({ _id: createHmac('sha256', SESSION_SECRET).update(tabs.tabB.sid).digest('hex') });
        assert.ok(sessionRow, 'the session row is still present');
        assert.equal(sessionRow.role, 'author', 'the stored session row still carries the old role (stale snapshot)');
        assert.equal(sessionRow.uid, user.id, 'the stale row still belongs to the downgraded account');

        const beforeDenied = { problems: await problems(), revisions: await revisions() };
        const denied = await request(infoA.origin, 'POST', `${API}/authoring/problems`, {
            cookie: cookieFor(tabs.tabB.sid),
            csrf: tabs.tabB.csrfToken,
            body: { manifest: manifestFor('TC-02 authoring fixture after downgrade') },
        });
        assert.equal(denied.status, 403, `downgraded session must be refused at the route (${denied.status})`);
        assert.equal(denied.json?.error?.code, 'PERMISSION_DENIED', 'public error code proves the permission guard');
        assert.equal(await problems(), beforeDenied.problems, 'no problem was created after the downgrade');
        assert.equal(await revisions(), beforeDenied.revisions, 'no revision was created after the downgrade');

        const sessionRead = await request(infoA.origin, 'GET', `${API}/session`, { cookie: cookieFor(tabs.tabB.sid) });
        assert.equal(sessionRead.json?.user?.id, user.id, 'the downgraded session still resolves the same account');
    });

    it('C: real write routes refuse a missing CSRF token and leave zero records, jobs and operations', async () => {
        const { user, session } = await makeUser('tc02-missing-csrf');
        const before = await counts(user.id);
        const emailBefore = await db.collection('codenavi.auth.users').findOne({ domainId: DOMAIN, uid: user.id });

        const attempts = [
            { path: `${API}/submissions`, body: submissionBody(`csrf-submit-${randomUUID()}`) },
            { path: `${API}/submissions/runs`, body: submissionBody(`csrf-run-${randomUUID()}`) },
            { path: `${API}/game/runs`, body: { levelId: String(PROBLEM_ID), runtimeId: 'python', source: 'print("tc02")', idempotencyKey: `csrf-game-${randomUUID()}`, topology: 'default' } },
            { path: `${API}/auth/email/update`, body: { email: 'tc02-missing-csrf@example.invalid' } },
        ];

        for (const attempt of attempts) {
            const response = await request(infoB.origin, 'POST', attempt.path, {
                cookie: cookieFor(session.sid),
                csrf: null,
                body: attempt.body,
            });
            assert.equal(response.status, 403, `${attempt.path}: missing CSRF must fail closed (${response.status})`);
            assert.equal(response.json?.error?.code, 'CSRF', `${attempt.path}: refused by the CSRF guard`);
            assertNoWrite(before, await counts(user.id), `${attempt.path} token-less write`);
        }

        const emailAfter = await db.collection('codenavi.auth.users').findOne({ domainId: DOMAIN, uid: user.id });
        assert.equal(emailAfter.email, emailBefore.email, 'the token-less /auth/email/update wrote nothing');

        // Control: the same submission body with the real token is admitted, proving the guard is the only refusal.
        const beforeControl = await counts(user.id);
        const control = await submitWith(infoB.origin, session.sid, session.csrfToken, `csrf-control-${randomUUID()}`);
        assert.equal(control.status, 202, `tokened control write must be admitted (${control.status})`);
        const afterControl = await counts(user.id);
        assert.equal(afterControl.records, beforeControl.records + 1, 'the tokened control created one record');
        assert.equal(afterControl.tasks, beforeControl.tasks + 1, 'the tokened control created one queued job');
        assert.equal(afterControl.operations, beforeControl.operations + 1, 'the tokened control created one admission row');
    });

    it('B1: revocation committed before dispatch blocks the write in 20 deterministic iterations', async () => {
        const users = [] as Array<{ user: any; password: string }>;
        for (const index of [0, 1, 2]) {
            const created = await makeUser(`tc02-iter-${index}`);
            users.push({ user: created.user, password: created.password });
        }
        const owners = new Map<number, { records: number; tasks: number; operations: number }>();
        for (const entry of users) {
            owners.set(entry.user.id, await counts(entry.user.id));
        }

        const observed: Array<{ iteration: number; status: number; code: string | null }> = [];
        for (let iteration = 0; iteration < 20; iteration += 1) {
            const entry = users[iteration % users.length];
            const { tabA, tabB } = await makeTabs(entry.user.id, entry.user.name);
            const nextPassword = `tc02 iter ${iteration} password long`;
            const revokedAt = new Date().toISOString();
            const changed = await request(infoA.origin, 'POST', `${API}/auth/password/change`, {
                cookie: cookieFor(tabA.sid),
                csrf: tabA.csrfToken,
                body: { currentPassword: entry.password, newPassword: nextPassword },
            });
            assert.equal(changed.status, 200, `iteration ${iteration}: password change must succeed (${changed.status})`);
            entry.password = nextPassword;
            assert.equal(await sessionsFor(entry.user.id), 0, `iteration ${iteration}: both sessions revoked before dispatch`);

            const before = await counts(entry.user.id);
            const denied = await submitWith(infoB.origin, tabB.sid, tabB.csrfToken, `iter-${iteration}-${randomUUID()}`);
            const after = await counts(entry.user.id);
            observed.push({ iteration, status: denied.status, code: denied.json?.error?.code ?? null });

            assert.equal(
                denied.status,
                401,
                `iteration ${iteration}: dispatch after revocation must be refused at ${revokedAt} (${denied.status})`,
            );
            assert.equal(denied.json?.error?.code, 'AUTHENTICATION_REQUIRED', `iteration ${iteration}: auth guard code`);
            assertNoWrite(before, after, `iteration ${iteration} (revoked ${revokedAt})`);
        }

        assert.equal(observed.filter((row) => row.status === 401).length, 20, 'all 20 pre-dispatch revocations were refused');
        assert.equal(observed.filter((row) => row.status >= 500).length, 0, 'no server error surfaced in the drill');
    });

    it('B2: a revocation committed between the session read and the write decision refuses the in-flight write', async (t) => {
        const { user, password } = await makeUser('tc02-barrier');
        const { tabA, tabB } = await makeTabs(user.id, user.name);
        const before = await counts(user.id);

        // Control: the same writer session is admitted while no revocation is in flight.
        const control = await submitWith(infoB.origin, tabB.sid, tabB.csrfToken, `barrier-control-${randomUUID()}`);
        assert.equal(control.status, 202, `control write must be admitted (${control.status})`);
        const afterControl = await counts(user.id);
        assert.equal(afterControl.records, before.records + 1, 'control write created one record');

        // Arm the test-only seam: the session row is read, then the request waits.
        armBarrier(barrierHooks);
        const inFlightKey = `barrier-inflight-${randomUUID()}`;
        const inFlight = submitWith(infoB.origin, tabB.sid, tabB.csrfToken, inFlightKey);
        let outcome: Awaited<ReturnType<typeof submitWith>> | null = null;
        let revokedAt = '';
        try {
            await barrierHooks.entered;
            revokedAt = new Date().toISOString();

            // Revoke from the other instance while the writer holds a pre-revocation snapshot.
            const revoked = await request(infoA.origin, 'POST', `${API}/auth/password/change`, {
                cookie: cookieFor(tabA.sid),
                csrf: tabA.csrfToken,
                body: { currentPassword: password, newPassword: 'tc02 barrier rotated password' },
            });
            assert.equal(revoked.status, 200, `barrier revocation must succeed (${revoked.status})`);
            assert.equal(await sessionsFor(user.id), 0, 'revocation committed before the write decision');
        } finally {
            // The paused request is always released and consumed, so a failed assertion
            // can never strand a later test behind the barrier.
            releaseBarrier(barrierHooks);
            outcome = await inFlight.catch((error: any) => ({ status: 0, json: null, text: String(error) }));
        }
        assert.ok(outcome, 'the in-flight request must be observed');
        const after = await counts(user.id);
        const created = after.records - afterControl.records;

        // The operation-time re-check must observe the revocation committed while the
        // request held a pre-revocation session snapshot: no admission row, record or
        // job may be created after the session row is gone.
        assert.equal(
            outcome.status,
            401,
            `an in-flight revoked write must be refused at the write decision (${outcome.status}; ` +
                `recordsCreated=${created} tasksCreated=${after.tasks - afterControl.tasks} ` +
                `operationsCreated=${after.operations - afterControl.operations})`,
        );
        assert.equal(outcome.json?.error?.code, 'AUTHENTICATION_REQUIRED', 'the refusal uses the auth guard code');
        assertNoWrite(afterControl, after, 'refused in-flight write');

        t.diagnostic(
            `B2 in-flight revocation at ${revokedAt}: status=${outcome.status} ` +
                `recordsCreated=${created} tasksCreated=${after.tasks - afterControl.tasks} ` +
                `operationsCreated=${after.operations - afterControl.operations}`,
        );

        // After the release the revoked cookie must be dead through either instance.
        const afterBefore = await counts(user.id);
        const afterwards = await submitWith(infoA.origin, tabB.sid, tabB.csrfToken, `barrier-after-${randomUUID()}`);
        assert.equal(afterwards.status, 401, 'post-revocation dispatch is always refused');
        assert.equal(afterwards.json?.error?.code, 'AUTHENTICATION_REQUIRED');
        assertNoWrite(afterBefore, await counts(user.id), 'post-revocation write');
    });

    it('B3: a live session passes the same in-flight re-check, so the write is still admitted', async (t) => {
        const { user } = await makeUser('tc02-barrier-live');
        const { tabB } = await makeTabs(user.id, user.name);
        const before = await counts(user.id);

        // Same barrier seam as B2, but nothing is revoked while the read is paused.
        armBarrier(barrierHooks);
        const inFlightKey = `barrier-live-${randomUUID()}`;
        const inFlight = submitWith(infoB.origin, tabB.sid, tabB.csrfToken, inFlightKey);
        let outcome: Awaited<ReturnType<typeof submitWith>> | null = null;
        try {
            await barrierHooks.entered;
        } finally {
            releaseBarrier(barrierHooks);
            outcome = await inFlight.catch((error: any) => ({ status: 0, json: null, text: String(error) }));
        }
        assert.ok(outcome, 'the in-flight request must be observed');
        assert.equal(outcome.status, 202, `an unrevoked in-flight write must still be admitted (${outcome.status})`);
        const after = await counts(user.id);
        assert.equal(after.records, before.records + 1, 'the admitted in-flight write created one record');
        assert.equal(after.tasks, before.tasks + 1, 'the admitted in-flight write created one job');
        assert.equal(after.operations, before.operations + 1, 'the admitted in-flight write created one admission row');
        t.diagnostic(`B3 live in-flight control: status=${outcome.status} recordsCreated=${after.records - before.records}`);
    });

    it('D: two app instances share one submit budget through MongoSlidingRateLimiter', async () => {
        const { user, session } = await makeUser('tc02-shared-limit');
        const limit = 20;
        const accepted = [] as number[];
        for (let index = 0; index < limit; index += 1) {
            // Alternate instances: a per-process limiter would admit 20 each.
            const origin = index % 2 === 0 ? infoA.origin : infoB.origin;
            const response = await submitWith(origin, session.sid, session.csrfToken, `limit-${index}-${randomUUID()}`);
            accepted.push(response.status);
            assert.equal(response.status, 202, `attempt ${index + 1} on ${origin} within the joint budget (${response.status})`);
        }
        const beforeOverflow = await counts(user.id);
        assert.equal(beforeOverflow.records, limit, 'the joint budget admitted exactly 20 records');

        const overflowA = await submitWith(infoA.origin, session.sid, session.csrfToken, `limit-over-a-${randomUUID()}`);
        const overflowB = await submitWith(infoB.origin, session.sid, session.csrfToken, `limit-over-b-${randomUUID()}`);
        assert.equal(overflowA.status, 429, `the 21st submit on A is refused (${overflowA.status})`);
        assert.equal(overflowA.json?.error?.code, 'RATE_LIMITED');
        assert.equal(overflowB.status, 429, `the 22nd submit on B is refused (${overflowB.status})`);
        assert.equal(overflowB.json?.error?.code, 'RATE_LIMITED');

        const afterOverflow = await counts(user.id);
        assertNoWrite(beforeOverflow, afterOverflow, 'rate-limited submit');
        assert.equal(accepted.filter((status) => status === 202).length, limit);
    });
});
