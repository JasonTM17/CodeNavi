/**
 * Phase 41 authoring lifecycle additions: optimistic expectedVersion,
 * audit metadata (actor/reason/requestId) without private leakage, archived
 * revision restore, and the decoupled post-commit publication hook.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../../apps/api/src/app.ts';
import { MemoryStore, ObjectId } from '../../apps/api/src/platform/store.ts';
import { MetricsRegistry } from '../../apps/api/src/platform/observability/index.ts';
import { buildUser, STATUS, type AuthUser } from '../../apps/api/src/domain/constants.ts';

const API = '/codenavi/api/v1';
const DOMAIN = 'alpha';
const RUNTIME_DIGEST = `sha256:${'a'.repeat(64)}`;
const EXECUTOR_VERSION = 'phase41-fixture-v1';
const HIDDEN_INPUT = 'PHASE41_HIDDEN_INPUT_MARKER';
const HIDDEN_EXPECTED = 'PHASE41_HIDDEN_EXPECTED_MARKER';
const REFERENCE_SOLUTION = 'PHASE41_REFERENCE_SECRET_MARKER';
const MUTANT_SOLUTION = 'PHASE41_MUTANT_SECRET_MARKER';
const STARTER_SOURCE = 'PHASE41_STARTER_SECRET_MARKER';
const PRIVATE_SENTINELS = [HIDDEN_INPUT, HIDDEN_EXPECTED, REFERENCE_SOLUTION, MUTANT_SOLUTION, STARTER_SOURCE];

const AUTHOR = { 'x-test-role': 'author', 'x-test-uid': '501' };
const ADMIN = { 'x-test-role': 'admin', 'x-test-uid': '900' };
const LEARNER = { 'x-test-role': 'learner', 'x-test-uid': '701' };

function identityFor(req: any): AuthUser | null {
    const role = String(req.headers['x-test-role'] || '');
    const uid = Number(req.headers['x-test-uid'] || '');
    if (!role || !Number.isSafeInteger(uid) || uid < 1) return null;
    if (role === 'author') return buildUser(uid, 'Author', 'author');
    if (role === 'admin') return buildUser(uid, 'Administrator', 'admin');
    if (role === 'learner') return buildUser(uid, 'Learner', 'learner');
    if (role === 'reviewer') return buildUser(uid, 'Reviewer', 'reviewer');
    return null;
}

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
        try { json = JSON.parse(text); } catch {}
        return { status: res.status, headers: res.headers, json, text };
    }
    async session() {
        const res = await this.req('GET', `${API}/session`);
        assert.equal(res.status, 200, res.text);
        this.csrfToken = res.json.csrfToken;
        return res.json;
    }
}

function manifest(n: number) {
    return {
        contractVersion: 1,
        title: `Phase 41 Revision ${n}`,
        statement: { vi: `Câu lệnh Phase 41 bản ${n}`, en: `Phase 41 statement ${n}` },
        mode: 'stdin_stdout',
        runtimes: ['python'],
        difficulty: 'easy',
        tags: ['phase41', `rev-${n}`],
        limits: { cpuMs: 1000, wallMs: 2000, memoryMb: 128, pids: 16, outputBytes: 10000, compileMs: 1000, maxSourceBytes: 10000 },
        algorithm: { version: 1, mode: 'stdin_stdout', comparison: { kind: 'tokens' } },
        samples: [{ input: `SAMPLE_INPUT_${n}`, expected: `SAMPLE_EXPECTED_${n}` }],
        testcases: [{ id: `hidden-${n}`, input: `${HIDDEN_INPUT}_${n}`, expected: `${HIDDEN_EXPECTED}_${n}`, hidden: true }],
        starterCode: { python: `${STARTER_SOURCE}_${n}` },
        referenceSolutions: { python: `${REFERENCE_SOLUTION}_${n}` },
        mutantSolutions: { python: [`${MUTANT_SOLUTION}_${n}`] },
        provenance: { author: 'phase41 fixture', license: 'CC0-1.0', origin: 'unit-test' },
    };
}

function fixture() {
    const store = new MemoryStore();
    const app = createApp({
        store,
        domainId: DOMAIN,
        devLocal: false,
        port: 0,
        worker: false,
        seedProblems: false,
        judgeRoster: false,
        authenticate: identityFor,
    });
    return { store, app };
}

/** Starter code is public preview data; keep it non-secret so PRIVATE_SENTINELS are judge-only. */
function reviewerManifest(n: number) {
    const m = manifest(n);
    return { ...m, starterCode: { python: `# public starter ${n}` } };
}

const PUBLIC_PREVIEW_KEYS = [
    'algorithm',
    'bestStars',
    'bookmarked',
    'constraints',
    'designPattern',
    'difficulty',
    'editorial',
    'limits',
    'mode',
    'patternFamily',
    'problemId',
    'progress',
    'provenance',
    'revisionId',
    'runtimes',
    'samples',
    'sqlSchema',
    'starterCode',
    'statement',
    'systemDesign',
    'tags',
    'title',
    'world',
];

const REVIEWER_DETAIL_KEYS = [
    'createdAt',
    'digest',
    'preview',
    'publicationVersion',
    'publishedAt',
    'revisionId',
    'status',
    'updatedAt',
];

const AUTHOR_DETAIL_KEYS = ['digest', 'manifest', 'publicationVersion', 'revisionId', 'status'];

/** Real dev-local sessions so `/dev/role` acceptance is exercised over HTTP. */
function devFixture() {
    const store = new MemoryStore();
    const app = createApp({
        store,
        domainId: DOMAIN,
        devLocal: true,
        port: 0,
        worker: false,
        seedProblems: false,
        judgeRoster: false,
    });
    return { store, app };
}

async function becomeRole(jar: ClientJar, body: Record<string, unknown>) {
    const res = await jar.req('POST', `${API}/dev/role`, body);
    assert.equal(res.status, 200, res.text);
    return res;
}

function installExecutor(app: ReturnType<typeof createApp>) {
    app.service.capabilities.set('stdin_stdout:python', {
        version: EXECUTOR_VERSION,
        runtimeDigest: RUNTIME_DIGEST,
        verified: true,
        cancellationSafe: true,
        evidenceRef: 'unit:authoring-phase41-no-source-execution',
        execute: async (job: any) => ({
            verdict: String(job.source).includes(MUTANT_SOLUTION) ? 'WA' : 'AC',
            reasonCode: 'FIXTURE_VERDICT',
            timeMs: 1,
            memoryKiB: 1,
        }),
    } as any);
}

function coll(store: MemoryStore, name: string) {
    return store.collection(name) as any;
}

function expectError(res: { status: number; json: any; text: string }, status: number, code: string) {
    assert.equal(res.status, status, `expected ${status}, got ${res.status}: ${res.text.slice(0, 300)}`);
    assert.equal(res.json?.error?.code, code, `expected ${code}, got ${res.text.slice(0, 300)}`);
}

async function createProblem(jar: ClientJar, m: any, headers: Record<string, string> = AUTHOR) {
    const res = await jar.req('POST', `${API}/authoring/problems`, { manifest: m }, headers);
    assert.equal(res.status, 201, res.text);
    return { problemId: res.json.problemId as number, revisionId: res.json.revisionId as string };
}

async function createDraft(jar: ClientJar, pid: number, m: any, headers: Record<string, string> = AUTHOR) {
    const res = await jar.req('POST', `${API}/authoring/problems/${pid}/revisions`, { manifest: m }, headers);
    assert.equal(res.status, 201, res.text);
    return res.json.revisionId as string;
}

async function validateRevision(
    jar: ClientJar,
    pid: number,
    revisionId: string,
    body: unknown = {},
    headers: Record<string, string> = AUTHOR,
) {
    return jar.req('POST', `${API}/authoring/problems/${pid}/revisions/${revisionId}/validate`, body, headers);
}

async function publishRevision(
    jar: ClientJar,
    pid: number,
    revisionId: string,
    body: unknown = {},
    headers: Record<string, string> = AUTHOR,
) {
    return jar.req('POST', `${API}/authoring/problems/${pid}/revisions/${revisionId}/publish`, body, headers);
}

async function archiveRevision(
    jar: ClientJar,
    pid: number,
    revisionId: string,
    body: unknown = {},
    headers: Record<string, string> = AUTHOR,
) {
    return jar.req('POST', `${API}/authoring/problems/${pid}/revisions/${revisionId}/archive`, body, headers);
}

async function restoreRevision(
    jar: ClientJar,
    pid: number,
    revisionId: string,
    body: unknown = {},
    headers: Record<string, string> = AUTHOR,
) {
    return jar.req('POST', `${API}/authoring/problems/${pid}/revisions/${revisionId}/restore`, body, headers);
}

function publicationOf(store: MemoryStore, pid: number) {
    return coll(store, 'codenavi.publications').docs.find(
        (row: any) => row.domainId === DOMAIN && row.problemId === pid,
    );
}

function record(input: { revisionId: string; revisionDigest: string; uid?: number; pid: number }) {
    const now = new Date();
    return {
        _id: new ObjectId(),
        domainId: DOMAIN,
        pid: input.pid,
        uid: input.uid ?? 701,
        lang: 'python',
        code: 'PHASE41_SUBMISSION_SOURCE',
        status: STATUS.STATUS_ACCEPTED,
        score: 100,
        time: 5,
        memory: 10,
        judger: 'fixture',
        judgeAt: now,
        rejudged: false,
        codenavi: {
            contractVersion: 1,
            purpose: 'submit',
            mode: 'stdin_stdout',
            runtimeId: 'python',
            revisionId: input.revisionId,
            revisionDigest: input.revisionDigest,
            lifecycle: 'finished',
            verdict: 'AC',
            reasonCode: 'OK',
            generation: 1,
            attemptId: 'phase41-attempt-1',
            sequence: 1,
            retryCount: 0,
            createdAt: now,
            updatedAt: now,
        },
    };
}

test('expectedVersion matches and increments publicationVersion; stale value conflicts without moving the pointer', async () => {
    const { store, app } = fixture();
    installExecutor(app);
    const info = await app.start();
    try {
        const author = new ClientJar(info.origin);
        const admin = new ClientJar(info.origin);
        await author.session();
        await admin.session();
        const created = await createProblem(author, manifest(1));
        const pid = created.problemId;
        const rev1 = created.revisionId;

        assert.equal((await validateRevision(author, pid, rev1, { reason: 'initial validation' })).status, 200);
        const detailBefore = await author.req('GET', `${API}/authoring/problems/${pid}/revisions/${rev1}`, undefined, AUTHOR);
        assert.equal(detailBefore.status, 200, detailBefore.text);
        assert.equal(detailBefore.json.publicationVersion, 0, 'never-published problem defaults to version 0');

        const published = await publishRevision(
            author,
            pid,
            rev1,
            { expectedVersion: 0, reason: 'approved by reviewer' },
            { ...AUTHOR, 'X-Request-Id': 'phase41-expected-v1-0001' },
        );
        assert.equal(published.status, 200, published.text);
        assert.equal(published.json.status, 'published');
        assert.equal(published.json.revisionId, rev1);
        assert.equal(published.json.publicationVersion, 1);
        assert.equal(publicationOf(store, pid).revisionId, rev1);
        assert.equal(publicationOf(store, pid).publicationVersion, 1);

        const detailAfter = await author.req('GET', `${API}/authoring/problems/${pid}/revisions/${rev1}`, undefined, AUTHOR);
        assert.equal(detailAfter.json.publicationVersion, 1);
        const list = await author.req('GET', `${API}/authoring/problems/${pid}/revisions`, undefined, AUTHOR);
        assert.equal(list.json.publicationVersion, 1);

        const rev2 = await createDraft(author, pid, manifest(2));
        assert.equal((await validateRevision(author, pid, rev2)).status, 200);
        const stale = await publishRevision(author, pid, rev2, { expectedVersion: 0 });
        expectError(stale, 409, 'VERSION_CONFLICT');
        assert.equal(publicationOf(store, pid).revisionId, rev1, 'stale expectedVersion leaves the active pointer untouched');
        assert.equal(publicationOf(store, pid).publicationVersion, 1, 'stale expectedVersion never increments the version');
        assert.equal(coll(store, 'codenavi.revisions').docs.find((row: any) => row._id === rev2).status, 'validated');

        const secondPublish = await publishRevision(author, pid, rev2, { expectedVersion: 1 });
        assert.equal(secondPublish.status, 200, secondPublish.text);
        assert.equal(secondPublish.json.publicationVersion, 2);
        assert.equal(publicationOf(store, pid).revisionId, rev2);
        assert.equal(publicationOf(store, pid).publicationVersion, 2);

        for (const invalid of [-1, 1.5, '1', null, true, [2], { v: 2 }]) {
            const res = await publishRevision(admin, pid, rev2, { expectedVersion: invalid }, ADMIN);
            expectError(res, 400, 'INVALID_EXPECTED_VERSION');
        }
        assert.equal(publicationOf(store, pid).revisionId, rev2, 'invalid expectedVersion types never mutate the pointer');
        assert.equal(publicationOf(store, pid).publicationVersion, 2);
    } finally {
        await app.close();
    }
});

test('audit events carry actor, sanitized reason and requestId with zero private sentinel leakage', async () => {
    const { store, app } = fixture();
    installExecutor(app);
    const info = await app.start();
    try {
        const author = new ClientJar(info.origin);
        const admin = new ClientJar(info.origin);
        await author.session();
        await admin.session();
        const created = await createProblem(author, manifest(1));
        const pid = created.problemId;
        const rev1 = created.revisionId;

        const validated = await validateRevision(
            author,
            pid,
            rev1,
            { reason: '  automated\n validation\u0007 ok  ' },
            { ...AUTHOR, 'X-Request-Id': 'phase41-audit-val-0001' },
        );
        assert.equal(validated.status, 200, validated.text);
        const published = await publishRevision(
            author,
            pid,
            rev1,
            { reason: 'release candidate' },
            { ...AUTHOR, 'X-Request-Id': 'phase41-audit-pub-0001' },
        );
        assert.equal(published.status, 200, published.text);
        const exported = await author.req(
            'GET',
            `${API}/authoring/problems/${pid}/revisions/${rev1}/export?full=true&reason=judge%20review`,
            undefined,
            { ...AUTHOR, 'X-Request-Id': 'phase41-audit-exp-0001' },
        );
        assert.equal(exported.status, 200, exported.text);
        const archived = await archiveRevision(
            author,
            pid,
            rev1,
            { reason: 'retire old' },
            { ...AUTHOR, 'X-Request-Id': 'phase41-audit-arc-0001' },
        );
        assert.equal(archived.status, 200, archived.text);
        const restored = await restoreRevision(
            author,
            pid,
            rev1,
            { reason: 'rollback' },
            { ...AUTHOR, 'X-Request-Id': 'phase41-audit-res-0001' },
        );
        assert.equal(restored.status, 200, restored.text);

        // Invalid and oversized reasons are rejected before any audit mutation.
        expectError(
            await archiveRevision(author, pid, rev1, { reason: 42 }, { ...AUTHOR, 'X-Request-Id': 'phase41-audit-bad-0001' }),
            400,
            'INVALID_REASON',
        );
        expectError(
            await archiveRevision(
                author,
                pid,
                rev1,
                { reason: 'x'.repeat(201) },
                { ...AUTHOR, 'X-Request-Id': 'phase41-audit-big-0001' },
            ),
            400,
            'INVALID_REASON',
        );

        const auditRes = await admin.req('GET', `${API}/admin/audit/logs?limit=100`, undefined, ADMIN);
        assert.equal(auditRes.status, 200, auditRes.text);
        const rows = auditRes.json.items as any[];
        const find = (action: string) => rows.find((row) => row.action === action && row.subject === rev1);
        const expected: Array<[string, string | undefined, string]> = [
            ['revision.validate', 'automated validation ok', 'phase41-audit-val-0001'],
            ['revision.publish', 'release candidate', 'phase41-audit-pub-0001'],
            ['revision.full-export', 'judge review', 'phase41-audit-exp-0001'],
            ['revision.archive', 'retire old', 'phase41-audit-arc-0001'],
            ['revision.restore', 'rollback', 'phase41-audit-res-0001'],
        ];
        for (const [action, reason, requestId] of expected) {
            const row = find(action);
            assert.ok(row, `missing audit action ${action}`);
            assert.equal(row.uid, 501, `${action} records actor uid`);
            assert.equal(row.reason, reason, `${action} stores sanitized reason`);
            assert.equal(row.requestId, requestId, `${action} records requestId`);
        }

        const serializedHttp = JSON.stringify(auditRes.json);
        const serializedStore = JSON.stringify(coll(store, 'codenavi.audit').docs);
        for (const sentinel of PRIVATE_SENTINELS) {
            assert.equal(serializedHttp.includes(sentinel), false, `HTTP audit leaks ${sentinel}`);
            assert.equal(serializedStore.includes(sentinel), false, `stored audit leaks ${sentinel}`);
        }
        assert.equal(serializedStore.includes('manifest'), false, 'audit never stores manifests');
        assert.equal(serializedStore.includes('testcases'), false, 'audit never stores testcases');
    } finally {
        await app.close();
    }
});

test('archived revision restore keeps revisionId/digest and historical submissions and emits revision.restore', async () => {
    const { store, app } = fixture();
    installExecutor(app);
    const info = await app.start();
    try {
        const author = new ClientJar(info.origin);
        await author.session();
        const created = await createProblem(author, manifest(1));
        const pid = created.problemId;
        const rev1 = created.revisionId;
        assert.equal((await validateRevision(author, pid, rev1)).status, 200);
        const published = await publishRevision(author, pid, rev1);
        assert.equal(published.status, 200, published.text);
        assert.equal(published.json.publicationVersion, 1);

        const beforeRevision = coll(store, 'codenavi.revisions').docs.find((row: any) => row._id === rev1);
        const originalDigest = beforeRevision.digest;
        const originalManifest = structuredClone(beforeRevision.manifest);
        const historical = record({ revisionId: rev1, revisionDigest: originalDigest, pid });
        await coll(store, 'records').insertOne(historical);
        const recordsBefore = JSON.stringify(coll(store, 'records').docs);

        const archived = await archiveRevision(
            author,
            pid,
            rev1,
            { reason: 'retire for now' },
            { ...AUTHOR, 'X-Request-Id': 'phase41-restore-arc-1' },
        );
        assert.equal(archived.status, 200, archived.text);
        assert.equal(archived.json.status, 'archived');
        assert.equal(archived.json.publicationVersion, 2);

        const restored = await restoreRevision(
            author,
            pid,
            rev1,
            { reason: 'restore archived revision' },
            { ...AUTHOR, 'X-Request-Id': 'phase41-restore-res-1' },
        );
        assert.equal(restored.status, 200, restored.text);
        assert.equal(restored.json.revisionId, rev1, 'restore keeps the same revisionId');
        assert.equal(restored.json.status, 'validated');
        assert.equal(restored.json.publicationVersion, 3);

        const detail = await author.req('GET', `${API}/authoring/problems/${pid}/revisions/${rev1}`, undefined, AUTHOR);
        assert.equal(detail.status, 200, detail.text);
        assert.equal(detail.json.revisionId, rev1);
        assert.equal(detail.json.status, 'validated');
        assert.equal(detail.json.digest, originalDigest, 'restore keeps the immutable digest');
        assert.deepEqual(detail.json.manifest, originalManifest, 'restore keeps the immutable manifest');
        assert.equal(detail.json.publicationVersion, 3);
        assert.equal(JSON.stringify(coll(store, 'records').docs), recordsBefore, 'historical submissions remain untouched');
        const storedRecord = coll(store, 'records').docs.find((row: any) => String(row._id) === String(historical._id));
        assert.equal(storedRecord.codenavi.revisionId, rev1);
        assert.equal(storedRecord.codenavi.revisionDigest, originalDigest);

        expectError(await restoreRevision(author, pid, rev1), 409, 'INVALID_REVISION_STATE');
        expectError(await restoreRevision(author, pid, '00000000-0000-4000-8000-000000000000'), 404, 'REVISION_NOT_FOUND');

        const audit = coll(store, 'codenavi.audit').docs;
        const restoreEvents = audit.filter((row: any) => row.action === 'revision.restore' && row.subject === rev1);
        assert.equal(restoreEvents.length, 1);
        assert.equal(restoreEvents[0].uid, 501);
        assert.equal(restoreEvents[0].reason, 'restore archived revision');
        assert.equal(restoreEvents[0].requestId, 'phase41-restore-res-1');

        // The restored validated revision can be published again with the optimistic version.
        const republished = await publishRevision(author, pid, rev1, { expectedVersion: 3 });
        assert.equal(republished.status, 200, republished.text);
        assert.equal(republished.json.publicationVersion, 4);
        assert.equal(publicationOf(store, pid).revisionId, rev1);
    } finally {
        await app.close();
    }
});

test('concurrent publish race with expectedVersion admits strictly one winner', async () => {
    const { store, app } = fixture();
    installExecutor(app);
    const info = await app.start();
    try {
        const author = new ClientJar(info.origin);
        const admin = new ClientJar(info.origin);
        const learner = new ClientJar(info.origin);
        await author.session();
        await admin.session();
        await learner.session();
        const created = await createProblem(author, manifest(1));
        const pid = created.problemId;
        const rev1 = created.revisionId;
        assert.equal((await validateRevision(author, pid, rev1)).status, 200);

        const [first, second] = await Promise.all([
            publishRevision(author, pid, rev1, { expectedVersion: 0 }, { ...AUTHOR, 'X-Request-Id': 'phase41-race-author-1' }),
            publishRevision(admin, pid, rev1, { expectedVersion: 0 }, { ...ADMIN, 'X-Request-Id': 'phase41-race-admin-01' }),
        ]);
        const statuses = [first.status, second.status].sort((a, b) => a - b);
        assert.deepEqual(statuses, [200, 409]);
        const loser = first.status === 409 ? first : second;
        assert.ok(['PUBLICATION_BUSY', 'VERSION_CONFLICT'].includes(loser.json?.error?.code), loser.text);
        assert.equal(publicationOf(store, pid).revisionId, rev1);
        assert.equal(publicationOf(store, pid).publicationVersion, 1);
        const publishAudit = coll(store, 'codenavi.audit').docs.filter(
            (row: any) => row.action === 'revision.publish' && row.subject === rev1,
        );
        assert.equal(publishAudit.length, 1);
        const publicView = await learner.req('GET', `${API}/problems/${pid}`, undefined, LEARNER);
        assert.equal(publicView.status, 200, publicView.text);
        assert.equal(publicView.json.revisionId, rev1);
    } finally {
        await app.close();
    }
});

test('post-commit onPublicationChanged hook receives the decoupled event and failures never roll back publish', async () => {
    const { store, app } = fixture();
    installExecutor(app);
    const info = await app.start();
    try {
        const author = new ClientJar(info.origin);
        await author.session();
        const created = await createProblem(author, manifest(1));
        const pid = created.problemId;
        const rev1 = created.revisionId;
        assert.equal((await validateRevision(author, pid, rev1)).status, 200);
        const authoring = (app.service as any).authoringContext;

        const events: any[] = [];
        const pointerAtHook: any[] = [];
        authoring.onPublicationChanged = (event: any) => {
            const publication = publicationOf(store, pid);
            pointerAtHook.push({ revisionId: publication?.revisionId, publicationVersion: publication?.publicationVersion });
            events.push(event);
        };
        const published = await publishRevision(
            author,
            pid,
            rev1,
            { expectedVersion: 0 },
            { ...AUTHOR, 'X-Request-Id': 'phase41-hook-publish-1' },
        );
        assert.equal(published.status, 200, published.text);
        assert.equal(events.length, 1);
        assert.deepEqual(Object.keys(events[0]).sort(), ['problemId', 'publicationVersion', 'requestId', 'revisionId', 'status']);
        assert.deepEqual(events[0], {
            problemId: pid,
            revisionId: rev1,
            publicationVersion: 1,
            status: 'published',
            requestId: 'phase41-hook-publish-1',
        });
        assert.equal(pointerAtHook[0].revisionId, rev1, 'pointer is already committed before the hook runs');
        assert.equal(pointerAtHook[0].publicationVersion, 1);
    } finally {
        await app.close();
    }
});

test('default wired onPublicationChanged records metrics/logs and preserves service-level override', async () => {
    const store = new MemoryStore();
    const metrics = new MetricsRegistry(Date.now());
    const logs: Array<{ level: string; event: string; payload: Record<string, unknown> }> = [];
    const logger = {
        log(level: string, event: string, payload: Record<string, unknown> = {}) {
            logs.push({ level, event, payload });
        },
        info(event: string, payload: Record<string, unknown> = {}) {
            logs.push({ level: 'info', event, payload });
        },
        warn(event: string, payload: Record<string, unknown> = {}) {
            logs.push({ level: 'warn', event, payload });
        },
        error(event: string, payload: Record<string, unknown> = {}) {
            logs.push({ level: 'error', event, payload });
        },
    } as any;
    const app = createApp({
        store,
        domainId: DOMAIN,
        devLocal: false,
        port: 0,
        worker: false,
        seedProblems: false,
        judgeRoster: false,
        authenticate: identityFor,
        metrics,
        logger,
    });
    installExecutor(app);
    const info = await app.start();
    try {
        const author = new ClientJar(info.origin);
        await author.session();
        const created = await createProblem(author, manifest(1));
        const pid = created.problemId;
        const rev1 = created.revisionId;
        assert.equal((await validateRevision(author, pid, rev1)).status, 200);
        assert.equal(typeof app.service.onPublicationChanged, 'function');

        const published = await publishRevision(
            author,
            pid,
            rev1,
            { expectedVersion: 0 },
            { ...AUTHOR, 'X-Request-Id': 'phase41-default-hook-1' },
        );
        assert.equal(published.status, 200, published.text);
        const archived = await archiveRevision(
            author,
            pid,
            rev1,
            { expectedVersion: 1 },
            { ...AUTHOR, 'X-Request-Id': 'phase41-default-hook-2' },
        );
        assert.equal(archived.status, 200, archived.text);

        const pubLogs = logs.filter((entry) => entry.event === 'authoring.publication.changed');
        assert.equal(pubLogs.length, 2);
        assert.deepEqual(pubLogs[0].payload, {
            problemId: pid,
            revisionId: rev1,
            publicationVersion: 1,
            status: 'published',
            requestId: 'phase41-default-hook-1',
        });
        assert.deepEqual(pubLogs[1].payload, {
            problemId: pid,
            revisionId: rev1,
            publicationVersion: 2,
            status: 'archived',
            requestId: 'phase41-default-hook-2',
        });
        const serializedLogs = JSON.stringify(pubLogs);
        for (const sentinel of PRIVATE_SENTINELS) {
            assert.equal(serializedLogs.includes(sentinel), false, `publication log leaks ${sentinel}`);
        }
        const exposition = metrics.renderPrometheus();
        assert.match(exposition, /codenavi_publication_changes_total\{status="published"\} 1/);
        assert.match(exposition, /codenavi_publication_changes_total\{status="archived"\} 1/);

        // Caller override on CodeNaviService replaces the default listener cleanly.
        const overridden: any[] = [];
        app.service.onPublicationChanged = (event) => {
            overridden.push(event);
        };
        const restored = await restoreRevision(
            author,
            pid,
            rev1,
            { expectedVersion: 2 },
            { ...AUTHOR, 'X-Request-Id': 'phase41-default-hook-3' },
        );
        assert.equal(restored.status, 200, restored.text);
        assert.equal(overridden.length, 1);
        assert.equal(overridden[0].status, 'validated');
        assert.equal(overridden[0].publicationVersion, 3);
        assert.equal(logs.filter((entry) => entry.event === 'authoring.publication.changed').length, 2);
    } finally {
        await app.close();
    }
});

test('throwing, rejecting or slow post-commit hooks never roll back or block a committed publish', async () => {
    const { store, app } = fixture();
    installExecutor(app);
    const info = await app.start();
    try {
        const author = new ClientJar(info.origin);
        await author.session();
        const created = await createProblem(author, manifest(1));
        const pid = created.problemId;
        const rev1 = created.revisionId;
        assert.equal((await validateRevision(author, pid, rev1)).status, 200);
        const authoring = (app.service as any).authoringContext;

        // A synchronous throwing hook never fails or rolls back the committed publish.
        authoring.onPublicationChanged = () => {
            throw new Error('index refresh exploded');
        };
        const first = await publishRevision(author, pid, rev1, { expectedVersion: 0 });
        assert.equal(first.status, 200, first.text);
        assert.equal(first.json.publicationVersion, 1);
        assert.equal(publicationOf(store, pid).revisionId, rev1);
        assert.equal(publicationOf(store, pid).publicationVersion, 1);

        // An asynchronously rejecting hook is swallowed without an unhandled rejection.
        authoring.onPublicationChanged = async () => {
            throw new Error('async index refresh exploded');
        };
        const rev2 = await createDraft(author, pid, manifest(2));
        assert.equal((await validateRevision(author, pid, rev2)).status, 200);
        const second = await publishRevision(author, pid, rev2, { expectedVersion: 1 });
        assert.equal(second.status, 200, second.text);
        assert.equal(second.json.publicationVersion, 2);
        assert.equal(publicationOf(store, pid).revisionId, rev2);
        assert.equal(publicationOf(store, pid).publicationVersion, 2);
        await new Promise((resolve) => setTimeout(resolve, 10));

        // A slow hook does not block the publish response.
        let releaseHook: () => void = () => {};
        authoring.onPublicationChanged = () => new Promise<void>((resolve) => { releaseHook = resolve; });
        const rev3 = await createDraft(author, pid, manifest(3));
        assert.equal((await validateRevision(author, pid, rev3)).status, 200);
        const started = Date.now();
        const third = await publishRevision(author, pid, rev3, { expectedVersion: 2 });
        const elapsed = Date.now() - started;
        assert.equal(third.status, 200, third.text);
        assert.ok(elapsed < 2000, `publish should not await the index hook (took ${elapsed}ms)`);
        assert.equal(publicationOf(store, pid).revisionId, rev3);
        assert.equal(publicationOf(store, pid).publicationVersion, 3);
        releaseHook();
    } finally {
        await app.close();
    }
});

test('/dev/role accepts reviewer; reviewer lists/previews/reads hidden draft revisions with a distinct reviewerRevisionDto and zero private leakage', async () => {
    const { app } = devFixture();
    const info = await app.start();
    try {
        const author = new ClientJar(info.origin);
        const reviewer = new ClientJar(info.origin);
        await author.session();
        await reviewer.session();
        const authorSession = await becomeRole(author, { role: 'author', id: 501, name: 'Author' });
        assert.equal(authorSession.json.role, 'author');
        const reviewerSession = await becomeRole(reviewer, { role: 'reviewer' });
        assert.equal(reviewerSession.json.role, 'reviewer');
        assert.equal(reviewerSession.json.user.id, 3, 'dev reviewer defaults to uid 3');
        assert.deepEqual(reviewerSession.json.permissions, { author: false, publish: false, rejudge: false });
        const reviewerUser = buildUser(3, 'Người duyệt', 'reviewer');
        assert.deepEqual(reviewerUser.permissions, {
            view: true,
            viewProblem: true,
            viewHidden: true,
            submit: false,
            author: false,
            publish: false,
            rejudge: false,
            readRecordCode: false,
            readProblemData: false,
        });

        const created = await createProblem(author, reviewerManifest(1), {});
        const pid = created.problemId;
        const rev1 = created.revisionId;
        const revUrl = `${API}/authoring/problems/${pid}/revisions/${rev1}`;

        const list = await reviewer.req('GET', `${API}/authoring/problems/${pid}/revisions`);
        assert.equal(list.status, 200, list.text);
        assert.deepEqual(Object.keys(list.json).sort(), [
            'hasMore',
            'items',
            'nextCursor',
            'pageSize',
            'publicationVersion',
        ]);
        assert.equal(list.json.items.length, 1);
        assert.equal(list.json.items[0].revisionId, rev1);
        assert.equal(list.json.items[0].status, 'draft');
        assert.equal(Object.hasOwn(list.json.items[0], 'manifest'), false);
        for (const sentinel of PRIVATE_SENTINELS) {
            assert.equal(list.text.includes(sentinel), false, `reviewer list leaks ${sentinel}`);
        }

        const preview = await reviewer.req('GET', `${revUrl}/preview`);
        assert.equal(preview.status, 200, preview.text);
        assert.deepEqual(Object.keys(preview.json).sort(), PUBLIC_PREVIEW_KEYS);
        assert.equal(preview.json.starterCode.python, '# public starter 1', 'starter code stays in the public preview');
        for (const key of ['manifest', 'testcases', 'referenceSolutions', 'mutantSolutions']) {
            assert.equal(Object.hasOwn(preview.json, key), false, `reviewer preview must not expose ${key}`);
        }
        for (const sentinel of PRIVATE_SENTINELS) {
            assert.equal(preview.text.includes(sentinel), false, `reviewer preview leaks ${sentinel}`);
        }

        const detail = await reviewer.req('GET', revUrl);
        assert.equal(detail.status, 200, detail.text);
        assert.deepEqual(Object.keys(detail.json).sort(), REVIEWER_DETAIL_KEYS);
        assert.equal(detail.json.revisionId, rev1);
        assert.equal(detail.json.status, 'draft');
        assert.equal(detail.json.publicationVersion, 0);
        assert.equal(detail.json.publishedAt, null);
        assert.deepEqual(Object.keys(detail.json.preview).sort(), PUBLIC_PREVIEW_KEYS);
        assert.deepEqual(detail.json.preview, preview.json);
        assert.equal(Object.hasOwn(detail.json, 'manifest'), false);
        for (const sentinel of PRIVATE_SENTINELS) {
            assert.equal(detail.text.includes(sentinel), false, `reviewer detail leaks ${sentinel}`);
        }

        const authorDetail = await author.req('GET', revUrl);
        assert.equal(authorDetail.status, 200, authorDetail.text);
        assert.deepEqual(Object.keys(authorDetail.json).sort(), AUTHOR_DETAIL_KEYS);
        assert.notDeepEqual(REVIEWER_DETAIL_KEYS, AUTHOR_DETAIL_KEYS);
        assert.notDeepEqual(REVIEWER_DETAIL_KEYS, PUBLIC_PREVIEW_KEYS);
        assert.notDeepEqual(PUBLIC_PREVIEW_KEYS, AUTHOR_DETAIL_KEYS);
        assert.equal(authorDetail.json.manifest.testcases[0].hidden, true);
    } finally {
        await app.close();
    }
});

test('reviewer publish/archive/restore/createDraft/full-export attempts are denied 403 while author owner and admin receive exact revisionDetailDto', async () => {
    const { store, app } = devFixture();
    installExecutor(app);
    const info = await app.start();
    try {
        const author = new ClientJar(info.origin);
        const admin = new ClientJar(info.origin);
        const reviewer = new ClientJar(info.origin);
        await author.session();
        await admin.session();
        await reviewer.session();
        await becomeRole(author, { role: 'author', id: 501, name: 'Author' });
        await becomeRole(admin, { role: 'admin', id: 900, name: 'Administrator' });
        await becomeRole(reviewer, { role: 'reviewer' });

        const created = await createProblem(author, reviewerManifest(1), {});
        const pid = created.problemId;
        const rev1 = created.revisionId;
        const revUrl = `${API}/authoring/problems/${pid}/revisions/${rev1}`;
        const revisionsBefore = JSON.stringify(coll(store, 'codenavi.revisions').docs);
        const auditCountBefore = coll(store, 'codenavi.audit').docs.length;

        expectError(await reviewer.req('POST', `${revUrl}/publish`, {}), 403, 'PERMISSION_DENIED');
        expectError(await reviewer.req('POST', `${revUrl}/archive`, {}), 403, 'PERMISSION_DENIED');
        expectError(await reviewer.req('POST', `${revUrl}/restore`, {}), 403, 'PERMISSION_DENIED');
        expectError(await reviewer.req('POST', `${revUrl}/validate`, {}), 403, 'PERMISSION_DENIED');
        expectError(
            await reviewer.req('POST', `${API}/authoring/problems/${pid}/revisions`, { manifest: reviewerManifest(2) }),
            403,
            'PERMISSION_DENIED',
        );
        expectError(
            await reviewer.req('POST', `${API}/authoring/problems/${pid}/import`, { manifest: reviewerManifest(2) }),
            403,
            'PERMISSION_DENIED',
        );
        expectError(
            await reviewer.req('POST', `${API}/authoring/problems`, { manifest: reviewerManifest(2) }),
            403,
            'PERMISSION_DENIED',
        );
        const fullExport = await reviewer.req('GET', `${revUrl}/export?full=true`);
        expectError(fullExport, 403, 'PERMISSION_DENIED');
        for (const sentinel of PRIVATE_SENTINELS) {
            assert.equal(fullExport.text.includes(sentinel), false, `denied full export leaks ${sentinel}`);
        }

        assert.equal(JSON.stringify(coll(store, 'codenavi.revisions').docs), revisionsBefore, 'denied reviewer mutations leave revisions untouched');
        assert.equal(coll(store, 'codenavi.publications').docs.length, 0, 'denied reviewer publish creates no publication pointer');
        assert.equal(coll(store, 'codenavi.audit').docs.length, auditCountBefore, 'denied reviewer attempts write no audit rows');
        assert.equal(
            coll(store, 'codenavi.audit').docs.some((row: any) => row.action === 'revision.full-export'),
            false,
            'denied reviewer full export writes no audit row',
        );

        const authorDetail = await author.req('GET', revUrl);
        const adminDetail = await admin.req('GET', revUrl);
        assert.equal(authorDetail.status, 200, authorDetail.text);
        assert.equal(adminDetail.status, 200, adminDetail.text);
        assert.deepEqual(Object.keys(authorDetail.json).sort(), AUTHOR_DETAIL_KEYS);
        assert.deepEqual(Object.keys(adminDetail.json).sort(), AUTHOR_DETAIL_KEYS);
        assert.deepEqual(adminDetail.json, authorDetail.json, 'author owner and admin receive the exact same revisionDetailDto');
        assert.equal(authorDetail.json.revisionId, rev1);
        assert.equal(authorDetail.json.status, 'draft');
        assert.equal(authorDetail.json.publicationVersion, 0);
        assert.equal(Array.isArray(authorDetail.json.manifest.testcases), true);
    } finally {
        await app.close();
    }
});

test('reviewer role: dev/role accepts reviewer, revisions use distinct reviewerRevisionDto, and writes/full-export stay 403', async () => {
    const store = new MemoryStore();
    const app = createApp({
        store,
        domainId: DOMAIN,
        devLocal: true,
        port: 0,
        worker: false,
        seedProblems: false,
        judgeRoster: false,
    });
    const info = await app.start();
    try {
        const author = new ClientJar(info.origin);
        const reviewer = new ClientJar(info.origin);
        const admin = new ClientJar(info.origin);
        await author.session();
        await reviewer.session();
        await admin.session();

        const setAuthor = await author.req('POST', `${API}/dev/role`, { role: 'author', id: 501, name: 'Author' });
        assert.equal(setAuthor.status, 200, setAuthor.text);
        const setAdmin = await admin.req('POST', `${API}/dev/role`, { role: 'admin', id: 900, name: 'Administrator' });
        assert.equal(setAdmin.status, 200, setAdmin.text);

        const created = await createProblem(author, manifest(7));
        const pid = created.problemId;
        const rev1 = created.revisionId;

        const setReviewer = await reviewer.req('POST', `${API}/dev/role`, { role: 'reviewer', id: 301, name: 'Reviewer' });
        assert.equal(setReviewer.status, 200, setReviewer.text);
        assert.equal(setReviewer.json.role, 'reviewer');
        assert.equal(setReviewer.json.devLocal, true);
        assert.deepEqual(setReviewer.json.permissions, { author: false, publish: false, rejudge: false });

        const authorDetail = await author.req('GET', `${API}/authoring/problems/${pid}/revisions/${rev1}`);
        const adminDetail = await admin.req('GET', `${API}/authoring/problems/${pid}/revisions/${rev1}`);
        assert.equal(authorDetail.status, 200, authorDetail.text);
        assert.equal(adminDetail.status, 200, adminDetail.text);
        const detailKeys = ['digest', 'manifest', 'publicationVersion', 'revisionId', 'status'];
        assert.deepEqual(Object.keys(authorDetail.json).sort(), detailKeys);
        assert.deepEqual(Object.keys(adminDetail.json).sort(), detailKeys);
        assert.equal(authorDetail.text.includes(HIDDEN_INPUT), true, 'author still sees the raw hidden manifest');

        const reviewerList = await reviewer.req('GET', `${API}/authoring/problems/${pid}/revisions`);
        assert.equal(reviewerList.status, 200, reviewerList.text);
        assert.deepEqual(Object.keys(reviewerList.json).sort(), ['hasMore', 'items', 'nextCursor', 'pageSize', 'publicationVersion']);
        assert.equal(reviewerList.json.items.some((item: any) => item.revisionId === rev1), true);

        const reviewerDetail = await reviewer.req('GET', `${API}/authoring/problems/${pid}/revisions/${rev1}`);
        assert.equal(reviewerDetail.status, 200, reviewerDetail.text);
        const reviewerKeys = Object.keys(reviewerDetail.json).sort();
        assert.deepEqual(reviewerKeys, [
            'createdAt',
            'digest',
            'preview',
            'publicationVersion',
            'publishedAt',
            'revisionId',
            'status',
            'updatedAt',
        ]);
        assert.notDeepEqual(reviewerKeys, detailKeys, 'reviewer DTO is distinct from author/admin revisionDetailDto');
        assert.equal(reviewerDetail.json.revisionId, rev1);
        assert.equal(reviewerDetail.json.status, 'draft');
        assert.equal(reviewerDetail.json.publicationVersion, 0);
        assert.equal(Object.hasOwn(reviewerDetail.json, 'manifest'), false);
        assert.equal(Object.hasOwn(reviewerDetail.json.preview, 'manifest'), false);
        assert.equal(Object.hasOwn(reviewerDetail.json.preview, 'testcases'), false);
        assert.equal(Object.hasOwn(reviewerDetail.json.preview, 'referenceSolutions'), false);
        assert.equal(Object.hasOwn(reviewerDetail.json.preview, 'mutantSolutions'), false);
        assert.equal(Object.hasOwn(reviewerDetail.json.preview, 'hiddenWaves'), false);

        const reviewerPreview = await reviewer.req('GET', `${API}/authoring/problems/${pid}/revisions/${rev1}/preview`);
        assert.equal(reviewerPreview.status, 200, reviewerPreview.text);
        const previewKeys = Object.keys(reviewerPreview.json).sort();
        assert.deepEqual(Object.keys(reviewerDetail.json.preview).sort(), previewKeys);
        assert.notDeepEqual(previewKeys, detailKeys, 'public preview stays distinct from author/admin detail');
        assert.notDeepEqual(previewKeys, reviewerKeys, 'public preview stays distinct from reviewerRevisionDto');

        const judgeSentinels = [HIDDEN_INPUT, HIDDEN_EXPECTED, REFERENCE_SOLUTION, MUTANT_SOLUTION];
        for (const sentinel of judgeSentinels) {
            assert.equal(reviewerList.text.includes(sentinel), false, `reviewer list leaks ${sentinel}`);
            assert.equal(reviewerDetail.text.includes(sentinel), false, `reviewer detail leaks ${sentinel}`);
            assert.equal(reviewerPreview.text.includes(sentinel), false, `reviewer preview leaks ${sentinel}`);
        }

        // Unlike authors/admins, a reviewer cannot mutate revision state or read raw judge data.
        const reviewerPublicExport = await reviewer.req('GET', `${API}/authoring/problems/${pid}/revisions/${rev1}/export`);
        assert.equal(reviewerPublicExport.status, 200, reviewerPublicExport.text);
        assert.deepEqual(Object.keys(reviewerPublicExport.json).sort(), previewKeys);
        expectError(
            await reviewer.req('POST', `${API}/authoring/problems/${pid}/revisions/${rev1}/publish`, {}),
            403,
            'PERMISSION_DENIED',
        );
        expectError(
            await reviewer.req('POST', `${API}/authoring/problems/${pid}/revisions/${rev1}/archive`, {}),
            403,
            'PERMISSION_DENIED',
        );
        expectError(
            await reviewer.req('POST', `${API}/authoring/problems/${pid}/revisions/${rev1}/restore`, {}),
            403,
            'PERMISSION_DENIED',
        );
        expectError(
            await reviewer.req('POST', `${API}/authoring/problems/${pid}/revisions`, { manifest: manifest(8) }),
            403,
            'PERMISSION_DENIED',
        );
        expectError(
            await reviewer.req('POST', `${API}/authoring/problems`, { manifest: manifest(8) }),
            403,
            'PERMISSION_DENIED',
        );
        expectError(
            await reviewer.req('POST', `${API}/authoring/problems/${pid}/revisions/${rev1}/validate`, {}),
            403,
            'PERMISSION_DENIED',
        );
        const reviewerFullExport = await reviewer.req(
            'GET',
            `${API}/authoring/problems/${pid}/revisions/${rev1}/export?full=true`,
        );
        expectError(reviewerFullExport, 403, 'PERMISSION_DENIED');
        for (const sentinel of judgeSentinels) {
            assert.equal(reviewerFullExport.text.includes(sentinel), false, `denied full export leaks ${sentinel}`);
        }
        expectError(await reviewer.req('GET', `${API}/admin/users`), 403, 'PERMISSION_DENIED');
        expectError(await reviewer.req('GET', `${API}/admin/audit/logs`), 403, 'PERMISSION_DENIED');

        const revisionRows = coll(store, 'codenavi.revisions').docs.filter((row: any) => row._id === rev1);
        assert.equal(revisionRows.length, 1);
        assert.equal(revisionRows[0].status, 'draft', 'reviewer denials leave revision state untouched');
        assert.equal(publicationOf(store, pid), undefined, 'reviewer denials create no publication pointer');

        // Author owner still receives the exact full revisionDetailDto afterwards.
        const authorAfter = await author.req('GET', `${API}/authoring/problems/${pid}/revisions/${rev1}`);
        assert.equal(authorAfter.status, 200, authorAfter.text);
        assert.deepEqual(Object.keys(authorAfter.json).sort(), detailKeys);
        assert.deepEqual(authorAfter.json.manifest, manifest(7));
    } finally {
        await app.close();
    }
});
