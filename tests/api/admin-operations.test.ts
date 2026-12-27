/**
 * F4 protection column for the admin read-only surface
 * (`GET /admin/operations`, `GET /admin/audit`, `GET /admin/users`).
 *
 * The deny side already lives in `authorization-matrix.test.ts`; this suite
 * proves the *allow* side and the boundaries that only a real payload can
 * show: per-domain scoping, an operational response allowlist (no learner
 * source, credential, docker, socket, shell or host-path material), explicit
 * degraded signalling instead of fabricated numbers, read-only route shape,
 * and the fact that audit export is not mounted at all.
 *
 * Fixtures are MemoryStore only, bind `port: 0`, and never touch Mongo,
 * Docker or a fixed port.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createApp, type AppOptions } from '../../apps/api/src/app.ts';
import { MemoryStore, ObjectId } from '../../apps/api/src/platform/store.ts';
import { buildUser, type AuthUser } from '../../apps/api/src/domain/constants.ts';
import { discoverRouteInventory } from './route-inventory.ts';

const require = createRequire(import.meta.url);
const domain = require('../../apps/api/src/domain/validation.cjs');

const API = '/codenavi/api/v1';
const RUNTIME_DIGEST = `sha256:${'b'.repeat(64)}`;
const LEARNER_SOURCE_MARKER = 'LEARNER_SOURCE_BYTES_MUST_STAY_PRIVATE_F4';
const ADMIN_SOURCE_MARKER = 'ADMIN_OWN_SOURCE_BYTES_MUST_NOT_LEAK_F4';
const ALPHA_AUDIT_MARKER = 'ALPHA_ONLY_AUDIT_SUBJECT';
const BETA_AUDIT_MARKER = 'BETA_ONLY_AUDIT_SUBJECT';

/** Header identity overlay, mirroring the deny-side matrix fixture. */
function identityFor(req: any): AuthUser | null {
    const role = String(req.headers['x-test-role'] || '');
    if (!role) return null;
    const uid = Number(req.headers['x-test-uid'] || '') || (role === 'admin' ? 900 : 501);
    if (role === 'admin') return buildUser(uid, 'Administrator', 'admin');
    if (role === 'author') return buildUser(uid, 'Author', 'author');
    if (role === 'learner') return buildUser(uid, 'Learner', 'learner');
    return null;
}

class ClientJar {
    cookie = '';
    csrfToken = '';
    readonly origin: string;
    constructor(origin: string) {
        this.origin = origin;
    }

    async req(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
        const requestHeaders: Record<string, string> = { ...headers };
        if (this.cookie) requestHeaders.Cookie = this.cookie;
        let payload: string | undefined;
        if (method !== 'GET' && method !== 'HEAD') {
            requestHeaders.Origin ||= this.origin;
            requestHeaders['Content-Type'] ||= 'application/json';
            if (this.csrfToken) requestHeaders['X-CodeNavi-CSRF'] ||= this.csrfToken;
            payload = JSON.stringify(body ?? {});
        }
        const res = await fetch(`${this.origin}${path}`, {
            method,
            headers: requestHeaders,
            body: payload,
            redirect: 'manual',
        });
        const setCookie = res.headers.get('set-cookie');
        if (setCookie) this.cookie = setCookie.split(';')[0];
        const text = await res.text();
        let json: any = null;
        try {
            json = JSON.parse(text);
        } catch {}
        return { status: res.status, headers: res.headers, json, text };
    }

    async session() {
        const res = await this.req('GET', `${API}/session`);
        assert.equal(res.status, 200);
        this.csrfToken = res.json.csrfToken;
        return res.json;
    }
}

const ADMIN_HEADERS = { 'x-test-role': 'admin', 'x-test-uid': '900' };
const AUTHOR_HEADERS = { 'x-test-role': 'author', 'x-test-uid': '501' };
const LEARNER_HEADERS = { 'x-test-role': 'learner', 'x-test-uid': '601' };

function createFixture() {
    const store = new MemoryStore();
    const base: AppOptions = {
        store,
        devLocal: false,
        port: 0,
        worker: false,
        seedProblems: false,
        judgeRoster: false,
        authenticate: (req) => identityFor(req),
    };
    return {
        store,
        alpha: createApp({ ...base, domainId: 'alpha' }),
        beta: createApp({ ...base, domainId: 'beta' }),
    };
}

function docs(store: MemoryStore, name: string): any[] {
    return (store.collection(name) as any).docs;
}

function manifest() {
    return {
        contractVersion: 1,
        title: 'Admin operations fixture',
        mode: 'stdin_stdout',
        runtimes: ['python'],
        statement: { vi: 'Fixture statement' },
        difficulty: 'easy',
        tags: ['f4'],
        limits: {
            cpuMs: 1000,
            wallMs: 2000,
            memoryMb: 64,
            pids: 16,
            outputBytes: 65536,
            compileMs: 1000,
            maxSourceBytes: 65536,
        },
        samples: [{ input: '1 2', expected: '3' }],
        testcases: [{ id: 'hidden', input: 'HIDDEN_CASE_MARKER_F4', expected: '9', hidden: true }],
        starterCode: { python: 'print(3)' },
        provenance: { author: 'fixture', license: 'CC0', origin: 'unit-test' },
        mutantSolutions: { python: ['print(0)'] },
        algorithm: { version: 1, mode: 'stdin_stdout', comparison: { kind: 'tokens' } },
    };
}

function revision(id: string, domainId: string, problemId: number, status: string, createdBy: number) {
    const m = manifest();
    const digest = domain.digest(m);
    return {
        _id: id,
        domainId,
        problemId,
        status,
        manifest: m,
        digest,
        createdBy,
        createdAt: new Date(),
        certificate: {
            contractVersion: 1,
            manifestDigest: digest,
            runtimes: {
                python: {
                    referencePassed: true,
                    mutantsRejected: true,
                    executorVersion: 'test-v1',
                    runtimeDigest: RUNTIME_DIGEST,
                },
            },
        },
    };
}

async function seedProblem(
    store: MemoryStore,
    input: { domainId: string; docId: number; owner: number; hidden: boolean; revisionId: string; status?: string },
) {
    await store.collection('problems').insertOne({
        domainId: input.domainId,
        docId: input.docId,
        title: `Problem ${input.docId}`,
        content: '',
        tag: [],
        hidden: input.hidden,
        owner: input.owner,
        codenavi: { managed: true },
        createdAt: new Date(),
    });
    await store.collection('codenavi.revisions').insertOne(
        revision(input.revisionId, input.domainId, input.docId, input.status || 'published', input.owner),
    );
    if ((input.status || 'published') === 'published') {
        await store.collection('codenavi.publications').insertOne({
            domainId: input.domainId,
            problemId: input.docId,
            revisionId: input.revisionId,
        });
    }
}

/** A finished submission record; `publicRecord` projects it without source bytes. */
function record(input: { domainId: string; uid: number; pid: number; code: string; revisionId: string }) {
    const now = new Date();
    return {
        _id: new ObjectId(),
        domainId: input.domainId,
        pid: input.pid,
        uid: input.uid,
        lang: 'python',
        code: input.code,
        status: 1,
        score: 0,
        time: 12,
        memory: 1024,
        judger: null,
        judgeAt: null,
        rejudged: false,
        codenavi: {
            contractVersion: 1,
            purpose: 'submit',
            mode: 'stdin_stdout',
            runtimeId: 'python',
            revisionId: input.revisionId,
            revisionDigest: domain.digest(manifest()),
            lifecycle: 'finished',
            verdict: 'AC',
            reasonCode: 'OK',
            generation: 1,
            attemptId: 'attempt-1',
            sequence: 0,
            retryCount: 0,
            createdAt: now,
            updatedAt: now,
        },
    };
}

function assertDenied(res: { status: number; json: any; text: string }, status: number, code: string) {
    assert.equal(res.status, status, `expected ${status}, got ${res.status}: ${res.text.slice(0, 200)}`);
    assert.equal(res.json?.error?.code, code, `expected error code ${code}, got ${res.text.slice(0, 200)}`);
}

function walkJson(value: any, visit: (key: string | null, value: any, path: string) => void, path = '$') {
    if (Array.isArray(value)) {
        value.forEach((entry, index) => walkJson(entry, visit, `${path}[${index}]`));
        return;
    }
    if (value && typeof value === 'object') {
        for (const [key, entry] of Object.entries(value)) {
            visit(key, entry, `${path}.${key}`);
            walkJson(entry, visit, `${path}.${key}`);
        }
        return;
    }
    visit(null, value, path);
}

/**
 * Keys that must never cross the admin read projection: learner source, code
 * blobs, credential material, session/CSRF tokens, secrets, docker/socket/shell
 * handles and impersonation fields.
 */
const FORBIDDEN_KEYS = new Set([
    'source',
    'code',
    'password',
    'passwordHash',
    'passwordVersion',
    'token',
    'tokens',
    'csrfToken',
    'secret',
    'secrets',
    'clientSecret',
    'dockerSocket',
    'dockerHost',
    'socket',
    'socketPath',
    'shell',
    'env',
    'environment',
    'cmd',
    'command',
    'hostPath',
    'absolutePath',
    'impersonate',
    'impersonation',
]);

const HOST_PATH = /(^[A-Za-z]:[\\/]|(^|[\s"'])\.{0,2}[\\/]{1}[A-Za-z]:[\\/]|\/etc\/|\/var\/run\/docker\.sock|docker\.sock)/i;

function assertAllowlistedPayload(payload: any, label: string, extraForbiddenKeys: string[] = []) {
    const seen: string[] = [];
    walkJson(payload, (key, value, path) => {
        if (key === null) {
            if (typeof value === 'string') {
                assert.equal(HOST_PATH.test(value), false, `${label}: host path leaked at ${path}: ${value}`);
                assert.equal(
                    value.includes(LEARNER_SOURCE_MARKER),
                    false,
                    `${label}: learner source bytes leaked at ${path}`,
                );
                assert.equal(
                    value.includes(ADMIN_SOURCE_MARKER),
                    false,
                    `${label}: submission source bytes leaked at ${path}`,
                );
            }
            return;
        }
        seen.push(key);
        assert.equal(FORBIDDEN_KEYS.has(key), false, `${label}: forbidden key '${key}' at ${path}`);
        assert.equal(
            extraForbiddenKeys.includes(key),
            false,
            `${label}: key '${key}' is outside this endpoint's allowlist at ${path}`,
        );
    });
    return seen;
}

function sortedKeys(value: Record<string, unknown>) {
    return Object.keys(value).sort();
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/;

test('guest, learner and a problem-owning author get 403 on all three admin reads', async () => {
    const { store, alpha } = createFixture();
    await seedProblem(store, { domainId: 'alpha', docId: 100, owner: 501, hidden: false, revisionId: 'rev-100' });
    // The author's queue and history are readable inside its own scope, so the
    // admin denial below is a scope boundary and not a broken identity.
    await store.collection('records').insertOne(
        record({ domainId: 'alpha', uid: 501, pid: 100, code: LEARNER_SOURCE_MARKER, revisionId: 'rev-100' }),
    );
    const info = await alpha.start();
    const guest = new ClientJar(info.origin);
    const learner = new ClientJar(info.origin);
    const author = new ClientJar(info.origin);
    try {
        await guest.session();
        await learner.session();
        await author.session();

        for (const path of ['/admin/operations', '/admin/audit', '/admin/users']) {
            assertDenied(await guest.req('GET', `${API}${path}`), 403, 'PERMISSION_DENIED');
            assertDenied(await learner.req('GET', `${API}${path}`, undefined, LEARNER_HEADERS), 403, 'PERMISSION_DENIED');
            assertDenied(await author.req('GET', `${API}${path}`, undefined, AUTHOR_HEADERS), 403, 'PERMISSION_DENIED');
        }
        for (const path of ['/admin/operations', '/admin/audit', '/admin/users']) {
            const deniedAsAuthor = await author.req('GET', `${API}${path}`, undefined, AUTHOR_HEADERS);
            assert.equal(deniedAsAuthor.text.includes(ALPHA_AUDIT_MARKER), false, `${path}: denied author sees no audit subject`);
            assert.equal(deniedAsAuthor.text.includes(LEARNER_SOURCE_MARKER), false, `${path}: denied author sees no source`);
        }

        // Creator-scope control: the author really owns problem 100.
        const ownRevisions = await author.req('GET', `${API}/authoring/problems/100/revisions`, undefined, AUTHOR_HEADERS);
        assert.equal(ownRevisions.status, 200, ownRevisions.text);

        assert.equal(docs(store, 'codenavi.audit').length, 0, 'denied admin reads write no audit row');
        assert.equal(docs(store, 'codenavi.auth.users').length, 0, 'denied admin reads write no user row');
    } finally {
        await alpha.close();
    }
});

test('admin reads are domain-scoped: domain B sees only B users, audit rows and queue', async () => {
    const { store, alpha, beta } = createFixture();
    await seedProblem(store, { domainId: 'alpha', docId: 100, owner: 501, hidden: false, revisionId: 'rev-100' });
    // Beta-only account, inserted directly so the uid is domain-distinct.
    await store.collection('codenavi.auth.users').insertOne({
        domainId: 'beta',
        uid: 2002,
        username: 'beta-ops-user',
        displayName: 'Beta Ops User',
        role: 'learner',
        status: 'active',
        passwordHash: null,
        passwordVersion: 0,
        createdAt: new Date(),
        updatedAt: new Date(),
    });
    // Alpha-scoped credentials and source never belong to the beta admin read.
    for (const [action, subject, createdAt] of [
        ['revision.full-export', ALPHA_AUDIT_MARKER, new Date('2026-12-01T00:00:00Z')],
        ['admin.user.status', '1001:suspended:alpha', new Date('2026-12-02T00:00:00Z')],
    ] as const) {
        await store.collection('codenavi.audit').insertOne({ domainId: 'alpha', uid: 900, action, subject, createdAt });
    }
    await store.collection('codenavi.audit').insertOne({
        domainId: 'beta',
        uid: 900,
        action: 'revision.full-export',
        subject: BETA_AUDIT_MARKER,
        createdAt: new Date('2026-12-03T00:00:00Z'),
    });
    await store.collection('records').insertOne(
        record({ domainId: 'alpha', uid: 601, pid: 100, code: LEARNER_SOURCE_MARKER, revisionId: 'rev-100' }),
    );

    const alphaInfo = await alpha.start();
    const betaInfo = await beta.start();
    const alphaAdmin = new ClientJar(alphaInfo.origin);
    const betaAdmin = new ClientJar(betaInfo.origin);
    try {
        await alphaAdmin.session();
        await betaAdmin.session();

        // Register one learner per domain so both /admin/users views are non-empty.
        const alphaLearner = await alphaAdmin.req('POST', `${API}/auth/register`, {
            username: 'alpha-learner',
            displayName: 'Alpha Learner',
            password: 'alpha learner password long enough',
        });
        assert.equal(alphaLearner.status, 201, alphaLearner.text);
        alphaAdmin.csrfToken = alphaLearner.json.csrfToken;
        const betaLearner = await betaAdmin.req('POST', `${API}/auth/register`, {
            username: 'beta-learner',
            displayName: 'Beta Learner',
            password: 'beta learner password long enough',
        });
        assert.equal(betaLearner.status, 201, betaLearner.text);
        betaAdmin.csrfToken = betaLearner.json.csrfToken;

        const alphaUsers = await alphaAdmin.req('GET', `${API}/admin/users`, undefined, ADMIN_HEADERS);
        assert.equal(alphaUsers.status, 200);
        const alphaUsernames = alphaUsers.json.items.map((row: any) => row.username);
        assert.equal(alphaUsernames.includes('alpha-learner'), true, 'alpha admin sees its own learner');
        assert.equal(alphaUsernames.includes('beta-learner'), false, 'alpha admin never sees beta learner');
        assert.equal(alphaUsernames.includes('beta-ops-user'), false, 'alpha admin never sees beta account');

        const betaUsers = await betaAdmin.req('GET', `${API}/admin/users`, undefined, ADMIN_HEADERS);
        assert.equal(betaUsers.status, 200);
        const betaUsernames = betaUsers.json.items.map((row: any) => row.username);
        assert.equal(betaUsernames.includes('beta-ops-user'), true, 'beta admin sees beta account');
        assert.equal(betaUsernames.includes('beta-learner'), true, 'beta admin sees its own learner');
        assert.equal(betaUsernames.includes('alpha-learner'), false, 'beta admin never sees alpha learner');
        assert.deepEqual(
            betaUsers.json.items.filter((row: any) => row.id === 1001).map((row: any) => row.username),
            ['beta-learner'],
            'same numeric uid 1001 exists only inside its domain',
        );

        const alphaAudit = await alphaAdmin.req('GET', `${API}/admin/audit`, undefined, ADMIN_HEADERS);
        assert.equal(alphaAudit.status, 200);
        const alphaSubjects = alphaAudit.json.items.map((row: any) => row.subject);
        assert.deepEqual(alphaSubjects.sort(), [ALPHA_AUDIT_MARKER, '1001:suspended:alpha'].sort(), 'alpha audit is alpha only');
        assert.equal(alphaSubjects.includes(BETA_AUDIT_MARKER), false);

        const betaAudit = await betaAdmin.req('GET', `${API}/admin/audit`, undefined, ADMIN_HEADERS);
        assert.equal(betaAudit.status, 200);
        assert.deepEqual(betaAudit.json.items.map((row: any) => row.subject), [BETA_AUDIT_MARKER], 'beta audit is beta only');
        assert.equal(betaAudit.text.includes(ALPHA_AUDIT_MARKER), false);
        for (const row of betaAudit.json.items) assert.equal('domainId' in row, false, 'audit rows never carry domainId');

        // Read surfaces for domain A stay empty on the domain B app.
        const betaReset = new ClientJar(betaInfo.origin);
        await betaReset.session();
        const betaAuditOfOtherDomain = await betaReset.req('GET', `${API}/admin/audit?action=admin.user.status`, undefined, ADMIN_HEADERS);
        assert.equal(betaAuditOfOtherDomain.status, 200);
        assert.equal(betaAuditOfOtherDomain.json.items.length, 0, 'domain A action rows are empty in domain B');

        // The one documented write is domain-scoped too: uid 2002 is unknown in alpha.
        assertDenied(
            await alphaAdmin.req('POST', `${API}/admin/users/2002/status`, { status: 'suspended' }, ADMIN_HEADERS),
            404,
            'USER_NOT_FOUND',
        );
        const betaStatus = await betaAdmin.req('POST', `${API}/admin/users/2002/status`, { status: 'suspended' }, ADMIN_HEADERS);
        assert.equal(betaStatus.status, 200, betaStatus.text);
        assert.equal((await store.collection('codenavi.auth.users').findOne({ domainId: 'beta', uid: 2002 })).status, 'suspended');
        assert.equal(
            (await store.collection('codenavi.auth.users').findOne({ domainId: 'alpha', uid: 2002 })),
            null,
            'no alpha row was created or touched',
        );
    } finally {
        await beta.close();
        await alpha.close();
    }
});

test('admin payloads expose only operational fields: no source, secrets, docker, socket, shell or host paths', async () => {
    const { store, alpha } = createFixture();
    await seedProblem(store, { domainId: 'alpha', docId: 100, owner: 501, hidden: false, revisionId: 'rev-100' });
    const learnerRecord = record({ domainId: 'alpha', uid: 601, pid: 100, code: LEARNER_SOURCE_MARKER, revisionId: 'rev-100' });
    const adminRecord = record({ domainId: 'alpha', uid: 900, pid: 100, code: ADMIN_SOURCE_MARKER, revisionId: 'rev-100' });
    await store.collection('records').insertOne(learnerRecord);
    await store.collection('records').insertOne(adminRecord);
    await store.collection('codenavi.audit').insertOne({
        domainId: 'alpha',
        uid: 900,
        action: 'admin.user.status',
        subject: '1001:suspended:fixture-reason',
        createdAt: new Date('2026-12-01T00:00:00Z'),
    });
    const info = await alpha.start();
    const admin = new ClientJar(info.origin);
    try {
        await admin.session();
        const registered = await admin.req('POST', `${API}/auth/register`, {
            username: 'allowlist-learner',
            displayName: 'Allowlist Learner',
            password: 'allowlist learner password long enough',
        });
        assert.equal(registered.status, 201, registered.text);

        const ops = await admin.req('GET', `${API}/admin/operations`, undefined, ADMIN_HEADERS);
        assert.equal(ops.status, 200, ops.text);
        // Exact top-level shape: an operator view of queue pressure, nothing else.
        assert.deepEqual(sortedKeys(ops.json), ['activeValidations', 'capabilities', 'limitations', 'ownRecentSubmissions']);
        assert.deepEqual(sortedKeys(ops.json.ownRecentSubmissions), ['items', 'page', 'pageSize', 'total']);
        assert.equal(ops.json.ownRecentSubmissions.items.length, 1, 'the admin sees its own queue row only');
        const historyRow = ops.json.ownRecentSubmissions.items[0];
        const HISTORY_KEYS = [
            'createdAt',
            'cleanupPending',
            'generation',
            'lifecycle',
            'memoryKiB',
            'mode',
            'problemId',
            'purpose',
            'reasonCode',
            'recordId',
            'revisionId',
            'runtimeId',
            'sequence',
            'timeMs',
            'updatedAt',
            'verdict',
        ];
        for (const key of Object.keys(historyRow)) {
            assert.equal(HISTORY_KEYS.includes(key), true, `queue row carries unexpected key '${key}'`);
        }
        assert.equal(historyRow.source, undefined, 'queue rows never carry source bytes');
        assert.equal(historyRow.code, undefined);
        assert.equal(historyRow.recordId, String(adminRecord._id), 'queue is owner scoped to the requesting admin');
        assert.equal(
            ops.text.includes(String(learnerRecord._id)),
            false,
            'another user\'s record id never appears in the admin queue view',
        );
        for (const capability of ops.json.capabilities) {
            assert.deepEqual(sortedKeys(capability), ['available', 'customRunAvailable', 'mode', 'runtimeId', 'version']);
        }
        assertAllowlistedPayload(ops.json, '/admin/operations', ['email', 'domainId']);
        assert.equal(ops.text.includes(LEARNER_SOURCE_MARKER), false, 'learner source never crosses operations');
        assert.equal(ops.text.includes(ADMIN_SOURCE_MARKER), false, 'own source bytes never cross operations');

        const audit = await admin.req('GET', `${API}/admin/audit`, undefined, ADMIN_HEADERS);
        assert.equal(audit.status, 200, audit.text);
        assert.deepEqual(sortedKeys(audit.json), ['items', 'limit']);
        assert.equal(audit.json.items.length, 1);
        assert.deepEqual(sortedKeys(audit.json.items[0]), ['action', 'createdAt', 'subject', 'uid']);
        assert.match(audit.json.items[0].createdAt, ISO_DATE, 'audit createdAt is a real ISO-8601 instant');
        assert.equal('domainId' in audit.json.items[0], false, 'domainId never crosses the audit DTO');
        assert.equal('_id' in audit.json.items[0], false, 'store id never crosses the audit DTO');
        assertAllowlistedPayload(audit.json, '/admin/audit', ['email', 'domainId', 'source']);

        const users = await admin.req('GET', `${API}/admin/users`, undefined, ADMIN_HEADERS);
        assert.equal(users.status, 200, users.text);
        const learnerRow = users.json.items.find((row: any) => row.username === 'allowlist-learner');
        assert.ok(learnerRow, 'registered learner is visible');
        // `email` is the single allowlisted personal field here: it is pinned by
        // tests/api/auth.test.ts:519 as the operational account identity.
        assert.deepEqual(sortedKeys(learnerRow), ['createdAt', 'email', 'id', 'name', 'role', 'status', 'suspended', 'username']);
        assert.equal(learnerRow.email, null);
        assert.equal(users.text.includes('passwordHash'), false);
        assert.equal(users.text.includes('passwordVersion'), false);
        assertAllowlistedPayload(users.json, '/admin/users', ['passwordHash', 'csrfToken', 'tenantId']);
        for (const row of users.json.items) {
            assert.equal('domainId' in row, false, 'user rows never carry domainId');
            assert.equal('passwordHash' in row, false, 'credential material never crosses the user DTO');
        }
    } finally {
        await alpha.close();
    }
});

test('degraded operational state is explicit and counters are never a fabricated constant', async () => {
    const { store, alpha } = createFixture();
    // One active validation and no live capability registration: the operator
    // view must say so instead of silently claiming a healthy queue.
    await store.collection('codenavi.revisions').insertOne({
        domainId: 'alpha',
        problemId: 100,
        status: 'draft',
        validationActive: true,
        createdAt: new Date(),
    });
    const info = await alpha.start();
    const admin = new ClientJar(info.origin);
    try {
        await admin.session();

        const degraded = await admin.req('GET', `${API}/admin/operations`, undefined, ADMIN_HEADERS);
        assert.equal(degraded.status, 200, degraded.text);
        assert.equal(Array.isArray(degraded.json.capabilities), true);
        assert.equal(degraded.json.capabilities.length, 0, 'no capability registration exists in this fixture');
        // The limitations channel names the degraded feature instead of hiding it.
        assert.deepEqual(degraded.json.limitations, ['CUSTOM_INPUT_NOT_CERTIFIED']);
        assert.equal(typeof degraded.json.activeValidations, 'number');
        assert.equal(degraded.json.activeValidations, 1, 'active validations come from the store, not a constant');

        await store.collection('codenavi.revisions').deleteOne({ domainId: 'alpha', validationActive: true });
        const empty = await admin.req('GET', `${API}/admin/operations`, undefined, ADMIN_HEADERS);
        assert.equal(empty.json.activeValidations, 0, 'a true zero is reported after the row is gone');
        assert.deepEqual(empty.json.limitations, ['CUSTOM_INPUT_NOT_CERTIFIED']);

        // DOCUMENTED LIMITATION (judging-dto.ts:21-31, capabilities fields at
        // judging-context.ts:302-318): the DTO has no updatedAt/stale/heartbeat
        // field, so a stale capability registration cannot be distinguished
        // from a live one. The exact-shape assertions above are the tripwire:
        // adding staleness must be a deliberate contract change, not a silent
        // default of 0 or `available: true`.
        for (const key of ['updatedAt', 'stale', 'heartbeat', 'heartbeatAt', 'lastSeenAt']) {
            assert.equal(key in degraded.json, false, `no fabricated staleness field '${key}' is invented today`);
        }

        // Audit: an empty archive is an empty list with an explicit bound, never
        // synthetic placeholder rows.
        const emptyAudit = await admin.req('GET', `${API}/admin/audit`, undefined, ADMIN_HEADERS);
        assert.equal(emptyAudit.status, 200);
        assert.deepEqual(emptyAudit.json, { items: [], limit: 50 });
        assert.equal(emptyAudit.text.includes('createdAt'), false, 'no placeholder audit row is fabricated');
    } finally {
        await alpha.close();
    }
});

test('the surface is read-only: only GET reads plus the documented user-status-{uid} action', async () => {
    const inventory = discoverRouteInventory();
    const adminRoutes = inventory.filter((route) => /\/admin(\/|$)/.test(route.normalized));
    // Exact allowlist with provenance. Every entry is either a GET read or the
    // two documented staff actions; anything else must fail this test loudly.
    const allowed = [
        `GET ${API}/admin/audit`,
        `GET ${API}/admin/audit/logs`,
        `GET ${API}/admin/judging/operations`,
        `GET ${API}/admin/operations`,
        `GET ${API}/admin/users`,
        `POST ${API}/admin/users/:param/status`,
        `POST ${API}/admin/submissions/:param/rejudge`,
    ];
    assert.deepEqual(
        adminRoutes.map((route) => route.key).sort(),
        [...allowed].sort(),
        `admin route inventory changed: ${adminRoutes.map((route) => `${route.key} (${route.source}:${route.line})`).join(', ')}`,
    );

    const readPrefixes = ['/admin/operations', '/admin/audit', '/admin/users'];
    const readRoutes = adminRoutes.filter((route) => readPrefixes.some((prefix) => route.normalized === `${API}${prefix}` || route.normalized.startsWith(`${API}${prefix}/`)));
    const mutatingReadSurfaces = readRoutes.filter((route) => route.method !== 'GET' && route.key !== `POST ${API}/admin/users/:param/status`);
    assert.deepEqual(mutatingReadSurfaces, [], 'no POST/PUT/PATCH/DELETE under the read prefixes beyond user status');
    assert.equal(
        adminRoutes.some((route) => /\/admin\/users\/:param\/(sessions|revoke|logout)$/.test(route.normalized)),
        false,
        'no separate session-revoke endpoint exists; suspend revokes sessions inside setUserStatus (auth-service.ts:270)',
    );
    assert.equal(
        adminRoutes.some((route) => /\/(export|download)$/.test(route.normalized)),
        false,
        'no audit export endpoint is mounted',
    );

    const { store, alpha } = createFixture();
    await store.collection('codenavi.audit').insertOne({
        domainId: 'alpha',
        uid: 900,
        action: 'revision.full-export',
        subject: 'read-only-probe',
        createdAt: new Date('2026-12-01T00:00:00Z'),
    });
    const info = await alpha.start();
    const admin = new ClientJar(info.origin);
    try {
        await admin.session();
        const before = docs(store, 'codenavi.audit').length;
        assert.equal(before, 1, 'fixture audit row is the only row before any read');
        assert.equal((await admin.req('GET', `${API}/admin/operations`, undefined, ADMIN_HEADERS)).status, 200);
        assert.equal((await admin.req('GET', `${API}/admin/audit`, undefined, ADMIN_HEADERS)).status, 200);
        assert.equal((await admin.req('GET', `${API}/admin/users`, undefined, ADMIN_HEADERS)).status, 200);
        assert.equal(docs(store, 'codenavi.audit').length, before, 'the three GET reads are write-free');

        // Non-GET methods on the read paths are not mounted at all.
        for (const [method, path] of [
            ['POST', '/admin/operations'],
            ['PUT', '/admin/operations'],
            ['POST', '/admin/audit'],
            ['PUT', '/admin/audit'],
            ['DELETE', '/admin/audit'],
            ['PATCH', '/admin/audit'],
            ['POST', '/admin/users'],
            ['DELETE', '/admin/users'],
        ] as const) {
            assertDenied(await admin.req(method, `${API}${path}`, {}, ADMIN_HEADERS), 404, 'ROUTE_NOT_FOUND');
        }
        assert.equal(docs(store, 'codenavi.audit').length, before, 'no write method created an audit row');
        assert.equal(docs(store, 'codenavi.auth.users').length, 0, 'no write method created a user row');
    } finally {
        await alpha.close();
    }
});

test('audit export is not mounted, admin reads write nothing, and malformed queries fail closed', async () => {
    const { store, alpha } = createFixture();
    for (const [action, subject] of [
        ['admin.user.status', '1001:suspended:spam'],
        ['revision.full-export', ALPHA_AUDIT_MARKER],
        ['submission.cancel', 'record-1'],
    ] as const) {
        await store.collection('codenavi.audit').insertOne({
            domainId: 'alpha',
            uid: 900,
            action,
            subject,
            createdAt: new Date('2026-12-01T00:00:00Z'),
        });
    }
    const info = await alpha.start();
    const admin = new ClientJar(info.origin);
    const learner = new ClientJar(info.origin);
    const author = new ClientJar(info.origin);
    try {
        await admin.session();
        await learner.session();
        await author.session();
        const before = docs(store, 'codenavi.audit').length;

        // No export route exists, so it cannot be reached by any role: the deny
        // is structural, not a bypassable permission check.
        for (const [jar, headers] of [
            [admin, ADMIN_HEADERS],
            [learner, LEARNER_HEADERS],
            [author, AUTHOR_HEADERS],
        ] as const) {
            assertDenied(await jar.req('GET', `${API}/admin/audit/export`, undefined, headers), 404, 'ROUTE_NOT_FOUND');
            assertDenied(await jar.req('GET', `${API}/admin/audit.csv`, undefined, headers), 404, 'ROUTE_NOT_FOUND');
        }
        // Learners and authors still cannot read the audit list itself.
        assertDenied(await learner.req('GET', `${API}/admin/audit`, undefined, LEARNER_HEADERS), 403, 'PERMISSION_DENIED');
        assertDenied(await author.req('GET', `${API}/admin/audit`, undefined, AUTHOR_HEADERS), 403, 'PERMISSION_DENIED');

        // Reading is not exporting: the store count never moves on a read.
        const read = await admin.req('GET', `${API}/admin/audit`, undefined, ADMIN_HEADERS);
        assert.equal(read.status, 200);
        assert.equal(read.json.items.length, 3);
        assert.equal(docs(store, 'codenavi.audit').length, before, 'admin audit reads write no row');
        assert.equal(
            docs(store, 'codenavi.audit').filter((row) => /^audit\.export/.test(String(row.action))).length,
            0,
            'no audit-export action row exists because no export endpoint is mounted',
        );

        // Filter contract.
        const byAction = await admin.req('GET', `${API}/admin/audit?action=admin.user.status`, undefined, ADMIN_HEADERS);
        assert.equal(byAction.status, 200);
        assert.equal(byAction.json.items.length, 1);
        assert.equal(byAction.json.items.every((row: any) => row.action === 'admin.user.status'), true);
        const byUid = await admin.req('GET', `${API}/admin/audit?uid=900`, undefined, ADMIN_HEADERS);
        assert.equal(byUid.json.items.length, 3);
        const bounded = await admin.req('GET', `${API}/admin/audit?limit=1`, undefined, ADMIN_HEADERS);
        assert.equal(bounded.json.items.length, 1);
        assert.equal(bounded.json.limit, 1);

        // Malformed or oversized query values are rejected, never coerced into a
        // broad default read.
        for (const [query, code] of [
            ['?action=INVALID%2FACTION', 'INVALID_AUDIT_ACTION'],
            ['?action=x', 'INVALID_AUDIT_ACTION'],
            [`?action=${'a'.repeat(120)}`, 'INVALID_AUDIT_ACTION'],
            ['?uid=0', 'INVALID_USER_ID'],
            ['?uid=abc', 'INVALID_USER_ID'],
            ['?uid=1.5', 'INVALID_USER_ID'],
            ['?limit=0', 'INVALID_LIMIT'],
            ['?limit=abc', 'INVALID_LIMIT'],
            ['?limit=1.5', 'INVALID_LIMIT'],
        ] as const) {
            const res = await admin.req('GET', `${API}/admin/audit${query}`, undefined, ADMIN_HEADERS);
            assert.equal(res.status, 400, `${query} must be rejected, got ${res.status}: ${res.text.slice(0, 160)}`);
            assert.equal(res.json?.error?.code, code, `${query} must report ${code}`);
        }
        // Oversized limit is bounded rather than accepted unbounded.
        const clamped = await admin.req('GET', `${API}/admin/audit?limit=500`, undefined, ADMIN_HEADERS);
        assert.equal(clamped.status, 200);
        assert.equal(clamped.json.limit, 100);
        assert.equal(docs(store, 'codenavi.audit').length, before, 'rejected queries write no row');
    } finally {
        await alpha.close();
    }
});
