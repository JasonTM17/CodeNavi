import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createApp, type AppOptions } from '../../apps/api/src/app.ts';
import { MemoryStore, ObjectId } from '../../apps/api/src/platform/store.ts';
import { buildUser, type AuthUser } from '../../apps/api/src/domain/constants.ts';

const require = createRequire(import.meta.url);
const domain = require('../../apps/api/src/domain/validation.cjs');

const RUNTIME_DIGEST = `sha256:${'a'.repeat(64)}`;
const HIDDEN_CASE_MARKER = 'HIDDEN_CASE_MARKER_NEVER_PUBLIC';

/** Deny-side matrix fixture: one deterministic app per test, MemoryStore only. */
class ClientJar {
    cookie = '';
    csrfToken = '';
    readonly origin: string;
    constructor(origin: string) { this.origin = origin; }
    async req(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
        const requestHeaders: Record<string, string> = { ...headers };
        if (this.cookie) requestHeaders.Cookie = this.cookie;
        let payload: string | undefined;
        if (method === 'POST') {
            requestHeaders.Origin ||= this.origin;
            requestHeaders['Content-Type'] ||= 'application/json';
            if (this.csrfToken) requestHeaders['X-CodeNavi-CSRF'] ||= this.csrfToken;
            payload = JSON.stringify(body ?? {});
        }
        const res = await fetch(`${this.origin}${path}`, { method, headers: requestHeaders, body: payload, redirect: 'manual' });
        const setCookie = res.headers.get('set-cookie');
        if (setCookie) this.cookie = setCookie.split(';')[0];
        const text = await res.text();
        let json: any = null;
        try { json = JSON.parse(text); } catch {}
        return { status: res.status, headers: res.headers, json, text };
    }
    async session() {
        const res = await this.req('GET', '/codenavi/api/v1/session');
        assert.equal(res.status, 200);
        this.csrfToken = res.json.csrfToken;
        return res.json;
    }
}

function identityFor(req: any): AuthUser | null {
    const role = String(req.headers['x-test-role'] || '');
    if (!role) return null;
    const uid = Number(req.headers['x-test-uid'] || '') || (role === 'admin' ? 900 : 501);
    if (role === 'author') return buildUser(uid, 'Author', 'author');
    if (role === 'admin') return buildUser(uid, 'Administrator', 'admin');
    if (role === 'author-no-data') {
        const user = buildUser(uid, 'Publish Only', 'author');
        user.permissions.readProblemData = false;
        return user;
    }
    return null;
}

function createFixture(domainId = 'alpha') {
    const store = new MemoryStore();
    const options: AppOptions = {
        store,
        domainId,
        devLocal: false,
        port: 0,
        worker: false,
        seedProblems: false,
        judgeRoster: false,
        authenticate: (req) => identityFor(req),
    };
    return { store, app: createApp(options) };
}

function manifest() {
    return {
        contractVersion: 1,
        title: 'Authorization fixture',
        mode: 'stdin_stdout',
        runtimes: ['python'],
        statement: { vi: 'Fixture statement' },
        difficulty: 'easy',
        tags: ['auth'],
        limits: { cpuMs: 1000, wallMs: 2000, memoryMb: 64, pids: 16, outputBytes: 65536, compileMs: 1000, maxSourceBytes: 65536 },
        samples: [{ input: '1 2', expected: '3' }],
        testcases: [{ id: 'hidden', input: HIDDEN_CASE_MARKER, expected: '9', hidden: true }],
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

function record(input: {
    domainId: string;
    uid: number;
    pid: number;
    code: string;
    revisionId: string;
}) {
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
        time: 0,
        memory: 0,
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

function docs(store: MemoryStore, name: string): any[] {
    return (store.collection(name) as any).docs;
}

function assertDenied(res: { status: number; json: any; text: string }, status: number, code: string) {
    assert.equal(res.status, status, `expected ${status}, got ${res.status}: ${res.text.slice(0, 200)}`);
    assert.equal(res.json?.error?.code, code, `expected error code ${code}, got ${res.text.slice(0, 200)}`);
}

const LEARNER_PASSWORD = 'learner password with enough length';

async function registerLearner(client: ClientJar, username: string) {
    const registered = await client.req('POST', '/codenavi/api/v1/auth/register', {
        username,
        displayName: username,
        password: LEARNER_PASSWORD,
    });
    assert.equal(registered.status, 201);
    client.csrfToken = registered.json.csrfToken;
    return registered.json.user as { id: number; name: string; role: string };
}

test('guest cannot write anything while public reads and hidden data stay fused', async () => {
    const { store, app } = createFixture();
    await seedProblem(store, { domainId: 'alpha', docId: 100, owner: 501, hidden: false, revisionId: 'rev-100' });
    await seedProblem(store, { domainId: 'alpha', docId: 101, owner: 502, hidden: true, revisionId: 'rev-101' });
    const info = await app.start();
    const guest = new ClientJar(info.origin);
    try {
        await guest.session();

        const list = await guest.req('GET', '/codenavi/api/v1/problems');
        assert.equal(list.status, 200);
        assert.equal(list.json.items.some((item: any) => item.problemId === 100), true);
        assert.equal(list.json.items.some((item: any) => item.problemId === 101), false, 'hidden problem never appears in the catalog');

        const detail = await guest.req('GET', '/codenavi/api/v1/problems/100');
        assert.equal(detail.status, 200);
        assert.equal(detail.text.includes(HIDDEN_CASE_MARKER), false, 'hidden testcases never cross the public projection');

        assertDenied(await guest.req('GET', '/codenavi/api/v1/problems/101'), 404, 'PROBLEM_NOT_FOUND');

        assertDenied(await guest.req('POST', '/codenavi/api/v1/submissions', { problemId: 100 }), 401, 'AUTHENTICATION_REQUIRED');
        assertDenied(await guest.req('POST', '/codenavi/api/v1/runs', { problemId: 100 }), 401, 'AUTHENTICATION_REQUIRED');
        assertDenied(await guest.req('POST', '/codenavi/api/v1/problems/100/bookmark', { bookmarked: true }), 401, 'AUTHENTICATION_REQUIRED');
        assertDenied(await guest.req('POST', '/codenavi/api/v1/contests/spring-2026/register', {}), 401, 'AUTHENTICATION_REQUIRED');
        assertDenied(await guest.req('POST', '/codenavi/api/v1/contests/spring-2026/clarifications', { body: 'question' }), 401, 'AUTHENTICATION_REQUIRED');

        assert.equal(docs(store, 'records').length, 0, 'no task was created by a denied guest');
        assert.equal(docs(store, 'tasks').length, 0, 'no task was created by a denied guest');
        assert.equal(docs(store, 'bookmarks').length, 0, 'no bookmark was created by a denied guest');
        assert.equal(docs(store, 'codenavi.contest.registrations').length, 0, 'no contest registration was created');
        assert.equal(docs(store, 'codenavi.contest.clarifications').length, 0, 'no clarification was created');
    } finally {
        await app.close();
    }
});

test('learner cannot read another learner record or any source bytes and cannot read hidden or admin data', async () => {
    const { store, app } = createFixture();
    await seedProblem(store, { domainId: 'alpha', docId: 100, owner: 501, hidden: false, revisionId: 'rev-100' });
    await seedProblem(store, { domainId: 'alpha', docId: 101, owner: 502, hidden: true, revisionId: 'rev-101' });
    const info = await app.start();
    const learnerA = new ClientJar(info.origin);
    const learnerB = new ClientJar(info.origin);
    try {
        await learnerA.session();
        await learnerB.session();
        const userA = await registerLearner(learnerA, 'matrix-learner-a');
        const userB = await registerLearner(learnerB, 'matrix-learner-b');

        const otherRecord = record({ domainId: 'alpha', uid: userB.id, pid: 100, code: 'SECRET_SOURCE_OF_LEARNER_B', revisionId: 'rev-100' });
        const ownRecord = record({ domainId: 'alpha', uid: userA.id, pid: 100, code: 'OWN_SOURCE_MARKER', revisionId: 'rev-100' });
        await store.collection('records').insertOne(otherRecord);
        await store.collection('records').insertOne(ownRecord);

        const foreign = await learnerA.req('GET', `/codenavi/api/v1/submissions/${otherRecord._id}`);
        assertDenied(foreign, 404, 'RECORD_NOT_FOUND');
        assert.equal(foreign.text.includes('SECRET_SOURCE_OF_LEARNER_B'), false, 'another learner source bytes never leak');

        const own = await learnerA.req('GET', `/codenavi/api/v1/submissions/${ownRecord._id}`);
        assert.equal(own.status, 200, 'a learner may read its own record metadata');
        assert.equal(own.json.recordId, String(ownRecord._id));
        // `readRecordCode` is the cross-owner record-read grant (passed as the
        // `staff` flag below); the owner always receives its own `source`
        // (plan U4). History stays metadata-only, so it carries no source bytes.

        const history = await learnerA.req('GET', '/codenavi/api/v1/submissions');
        assert.equal(history.status, 200);
        assert.equal(history.json.items.some((item: any) => item.recordId === String(otherRecord._id)), false, 'history is owner scoped');
        const ownRow = history.json.items.find((item: any) => item.recordId === String(ownRecord._id));
        assert.ok(ownRow);
        assert.equal(ownRow.source, undefined, 'history never carries source bytes');

        assertDenied(await learnerA.req('GET', '/codenavi/api/v1/problems/101'), 404, 'PROBLEM_NOT_FOUND');
        const catalog = await learnerA.req('GET', '/codenavi/api/v1/problems');
        assert.equal(catalog.json.items.some((item: any) => item.problemId === 101), false);
        assertDenied(await learnerA.req('GET', '/codenavi/api/v1/admin/users'), 403, 'PERMISSION_DENIED');

        assert.equal(docs(store, 'records').length, 2, 'denied reads do not delete or rewrite records');
        assert.equal((await store.collection('records').findOne({ _id: otherRecord._id })).code, 'SECRET_SOURCE_OF_LEARNER_B');
    } finally {
        await app.close();
    }
});

test('learner cannot publish, archive, rejudge or reach staff operations and the deny leaves no trace', async () => {
    const { store, app } = createFixture();
    await seedProblem(store, { domainId: 'alpha', docId: 100, owner: 501, hidden: false, revisionId: 'rev-100' });
    const info = await app.start();
    app.service.capabilities.set('stdin_stdout:python', {
        verified: true,
        cancellationSafe: true,
        version: 'test-v1',
        runtimeDigest: RUNTIME_DIGEST,
        evidenceRef: 'unit:fixture',
        execute: async () => ({ verdict: 'AC' }),
    } as any);
    const learner = new ClientJar(info.origin);
    try {
        await learner.session();
        await registerLearner(learner, 'matrix-learner-writer');

        assertDenied(await learner.req('POST', '/codenavi/api/v1/authoring/problems/100/revisions/rev-100/publish', {}), 403, 'PERMISSION_DENIED');
        assertDenied(await learner.req('POST', '/codenavi/api/v1/authoring/problems/100/revisions/rev-100/archive', {}), 403, 'PERMISSION_DENIED');
        assertDenied(await learner.req('POST', '/codenavi/api/v1/admin/submissions/507f1f77bcf86cd799439011/rejudge', {}), 403, 'PERMISSION_DENIED');
        assertDenied(await learner.req('GET', '/codenavi/api/v1/admin/operations'), 403, 'PERMISSION_DENIED');
        assertDenied(await learner.req('GET', '/codenavi/api/v1/admin/audit'), 403, 'PERMISSION_DENIED');

        const rev = await store.collection('codenavi.revisions').findOne({ _id: 'rev-100' });
        assert.equal(rev.status, 'published', 'a denied publish leaves the revision untouched');
        assert.equal(docs(store, 'codenavi.publications').length, 1, 'a denied publish creates no publication lease');
        assert.equal(docs(store, 'records').length, 0, 'a denied rejudge creates no record');
        assert.equal(docs(store, 'tasks').length, 0, 'a denied rejudge creates no task');
        assert.equal(docs(store, 'codenavi.audit').length, 0, 'a denied authoring action logs nothing');
    } finally {
        await app.close();
    }
});

test('author cannot publish or archive another author problem, cannot use staff routes, and export needs readProblemData', async () => {
    const { store, app } = createFixture();
    await seedProblem(store, { domainId: 'alpha', docId: 100, owner: 501, hidden: false, revisionId: 'rev-100' });
    await seedProblem(store, { domainId: 'alpha', docId: 101, owner: 502, hidden: true, revisionId: 'rev-101' });
    await seedProblem(store, { domainId: 'alpha', docId: 102, owner: 501, hidden: true, revisionId: 'rev-102' });
    await seedProblem(store, { domainId: 'alpha', docId: 103, owner: 502, hidden: true, revisionId: 'rev-103', status: 'validated' });
    const info = await app.start();
    app.service.capabilities.set('stdin_stdout:python', {
        verified: true,
        cancellationSafe: true,
        version: 'test-v1',
        runtimeDigest: RUNTIME_DIGEST,
        evidenceRef: 'unit:fixture',
        execute: async () => ({ verdict: 'AC' }),
    } as any);
    const author = new ClientJar(info.origin);
    const publishOnly = new ClientJar(info.origin);
    const admin = new ClientJar(info.origin);
    const authorHeaders = { 'x-test-role': 'author', 'x-test-uid': '501' };
    const publishOnlyHeaders = { 'x-test-role': 'author-no-data', 'x-test-uid': '501' };
    const adminHeaders = { 'x-test-role': 'admin', 'x-test-uid': '900' };
    try {
        await author.session();
        await publishOnly.session();
        await admin.session();

        assertDenied(
            await author.req('POST', '/codenavi/api/v1/authoring/problems/103/revisions/rev-103/publish', {}, authorHeaders),
            403,
            'PERMISSION_DENIED',
        );
        assertDenied(
            await author.req('POST', '/codenavi/api/v1/authoring/problems/101/revisions/rev-101/archive', {}, authorHeaders),
            403,
            'PERMISSION_DENIED',
        );
        assertDenied(
            await author.req('GET', '/codenavi/api/v1/authoring/problems/101/revisions', undefined, authorHeaders),
            403,
            'PERMISSION_DENIED',
        );

        assertDenied(await author.req('GET', '/codenavi/api/v1/admin/users', undefined, authorHeaders), 403, 'PERMISSION_DENIED');
        assertDenied(await author.req('GET', '/codenavi/api/v1/admin/audit', undefined, authorHeaders), 403, 'PERMISSION_DENIED');
        assertDenied(await author.req('GET', '/codenavi/api/v1/admin/operations', undefined, authorHeaders), 403, 'PERMISSION_DENIED');
        assertDenied(
            await author.req('POST', '/codenavi/api/v1/admin/users/1001/status', { status: 'suspended' }, authorHeaders),
            403,
            'PERMISSION_DENIED',
        );

        const fullExport = await publishOnly.req(
            'GET',
            '/codenavi/api/v1/authoring/problems/102/revisions/rev-102/export?full=true',
            undefined,
            publishOnlyHeaders,
        );
        assertDenied(fullExport, 403, 'PERMISSION_DENIED');
        assert.equal(fullExport.text.includes(HIDDEN_CASE_MARKER), false, 'a denied export returns no hidden testcase bytes');

        // Gating, not blanket refusal: a staff actuator still reaches the operational view.
        const operations = await admin.req('GET', '/codenavi/api/v1/admin/operations', undefined, adminHeaders);
        assert.equal(operations.status, 200);

        const foreign = await store.collection('codenavi.revisions').findOne({ _id: 'rev-103' });
        assert.equal(foreign.status, 'validated', 'a denied cross-author publish leaves the revision untouched');
        assert.equal(docs(store, 'codenavi.publications').some((row) => row.problemId === 103), false, 'a denied cross-author publish creates no lease');
        const foreignArchive = await store.collection('codenavi.revisions').findOne({ _id: 'rev-101' });
        assert.equal(foreignArchive.status, 'published', 'a denied cross-author archive leaves the revision published');
        assert.equal(
            docs(store, 'codenavi.audit').some((row) => row.action === 'revision.full-export'),
            false,
            'a denied full export writes no audit row',
        );

        // Over-restriction guard: the same author still publishes the problem it owns.
        const own = await author.req('POST', '/codenavi/api/v1/authoring/problems/100/revisions/rev-100/publish', {}, authorHeaders);
        assert.equal(own.status, 200, own.text);
        assert.equal((await store.collection('codenavi.revisions').findOne({ _id: 'rev-100' })).status, 'published');
    } finally {
        await app.close();
    }
});

test('a record owned by another user or another domain is invisible', async () => {
    const { store, app } = createFixture('alpha');
    await seedProblem(store, { domainId: 'alpha', docId: 100, owner: 501, hidden: false, revisionId: 'rev-100' });
    await seedProblem(store, { domainId: 'beta', docId: 900, owner: 501, hidden: false, revisionId: 'rev-900' });
    const info = await app.start();
    const learner = new ClientJar(info.origin);
    try {
        await learner.session();
        const user = await registerLearner(learner, 'matrix-domain-learner');

        const ownAlpha = record({ domainId: 'alpha', uid: user.id, pid: 100, code: 'ALPHA_OWN_CODE', revisionId: 'rev-100' });
        const foreignOwner = record({ domainId: 'alpha', uid: user.id + 1, pid: 100, code: 'FOREIGN_OWNER_CODE', revisionId: 'rev-100' });
        const sameUserOtherDomain = record({ domainId: 'beta', uid: user.id, pid: 900, code: 'BETA_SAME_USER_CODE', revisionId: 'rev-900' });
        await store.collection('records').insertOne(ownAlpha);
        await store.collection('records').insertOne(foreignOwner);
        await store.collection('records').insertOne(sameUserOtherDomain);

        const allow = await learner.req('GET', `/codenavi/api/v1/submissions/${ownAlpha._id}`);
        assert.equal(allow.status, 200, 'the control record in the same domain and owner stays readable');

        assertDenied(await learner.req('GET', `/codenavi/api/v1/submissions/${foreignOwner._id}`), 404, 'RECORD_NOT_FOUND');
        const crossDomain = await learner.req('GET', `/codenavi/api/v1/submissions/${sameUserOtherDomain._id}`);
        assertDenied(crossDomain, 404, 'RECORD_NOT_FOUND');
        assert.equal(crossDomain.text.includes('BETA_SAME_USER_CODE'), false, 'a cross-domain record leaks no source');

        assertDenied(await learner.req('GET', '/codenavi/api/v1/problems/900'), 404, 'PROBLEM_NOT_FOUND');
        const catalog = await learner.req('GET', '/codenavi/api/v1/problems');
        assert.equal(catalog.json.items.some((item: any) => item.problemId === 900), false, 'a foreign-domain problem is not listed');

        assert.equal(docs(store, 'records').length, 3, 'denied cross-scope reads rewrite nothing');
        assert.equal((await store.collection('records').findOne({ _id: sameUserOtherDomain._id })).code, 'BETA_SAME_USER_CODE');
    } finally {
        await app.close();
    }
});

test('a revoked session cannot perform a state-changing write', async () => {
    const { store, app } = createFixture();
    const info = await app.start();
    const loggedOut = new ClientJar(info.origin);
    const suspendedLearner = new ClientJar(info.origin);
    const admin = new ClientJar(info.origin);
    const adminHeaders = { 'x-test-role': 'admin', 'x-test-uid': '900' };
    try {
        await loggedOut.session();
        await registerLearner(loggedOut, 'matrix-logout-learner');
        const logout = await loggedOut.req('POST', '/codenavi/api/v1/auth/logout', {});
        assert.equal(logout.status, 200);
        assertDenied(
            await loggedOut.req('POST', '/codenavi/api/v1/submissions', { problemId: 100 }),
            401,
            'AUTHENTICATION_REQUIRED',
        );

        await suspendedLearner.session();
        const suspended = await registerLearner(suspendedLearner, 'matrix-suspend-learner');
        await admin.session();
        const suspend = await admin.req(
            'POST',
            `/codenavi/api/v1/admin/users/${suspended.id}/status`,
            { status: 'suspended' },
            adminHeaders,
        );
        assert.equal(suspend.status, 200);
        assertDenied(
            await suspendedLearner.req('POST', '/codenavi/api/v1/runs', { problemId: 100 }),
            401,
            'AUTHENTICATION_REQUIRED',
        );

        assert.equal(docs(store, 'records').length, 0, 'a revoked session creates no record');
        assert.equal(docs(store, 'tasks').length, 0, 'a revoked session creates no task');
    } finally {
        await app.close();
    }
});
