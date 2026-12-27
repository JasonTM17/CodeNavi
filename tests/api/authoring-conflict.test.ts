/**
 * Two-author revision-conflict contract (plan F5 / E21, E08 clause matrix).
 *
 * Revisions are immutable manifest snapshots, so two authors never overwrite
 * each other's draft: every POST /revisions appends one. The shared, mutable
 * state machine is validation / publication / archive, and that is where the
 * 409 REVISION_CONFLICT fence lives (`authoring-context.ts` line 196/257/292).
 * This suite drives those transitions over real HTTP on MemoryStore and asserts
 * the stored rows, not only the status codes.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createApp } from '../../apps/api/src/app.ts';
import { MemoryStore, ObjectId } from '../../apps/api/src/platform/store.ts';
import { buildUser, STATUS, type AuthUser } from '../../apps/api/src/domain/constants.ts';
import { queueId } from '../../apps/api/src/platform/execution/grading-ids.ts';
import { AuthoringRepository } from '../../apps/api/src/contexts/authoring/repository/authoring-repository.ts';

const require = createRequire(import.meta.url);
const domain = require('../../apps/api/src/domain/validation.cjs');

const API = '/codenavi/api/v1';
const DOMAIN = 'alpha';
const RUNTIME_DIGEST = `sha256:${'a'.repeat(64)}`;
const EXECUTOR_VERSION = 'conflict-fixture-v1';
const HIDDEN_INPUT = 'HIDDEN_INPUT_MARKER';
const HIDDEN_EXPECTED = 'HIDDEN_EXPECTED_MARKER';
const REFERENCE_SOLUTION = 'REFERENCE_SECRET_MARKER';
const MUTANT_SOLUTION = 'MUTANT_SECRET_MARKER';
const PUBLIC_SECRETS = [HIDDEN_INPUT, HIDDEN_EXPECTED, REFERENCE_SOLUTION, MUTANT_SOLUTION];

const AUTHOR = { 'x-test-role': 'author', 'x-test-uid': '501' };
const ADMIN = { 'x-test-role': 'admin', 'x-test-uid': '900' };
const LEARNER = { 'x-test-role': 'learner', 'x-test-uid': '701' };

/** Per-request identity: two authors and a learner act in the same fixture. */
function identityFor(req: any): AuthUser | null {
    const role = String(req.headers['x-test-role'] || '');
    const uid = Number(req.headers['x-test-uid'] || '');
    if (!role || !Number.isSafeInteger(uid) || uid < 1) return null;
    if (role === 'author') return buildUser(uid, 'Author', 'author');
    if (role === 'admin') return buildUser(uid, 'Administrator', 'admin');
    if (role === 'learner') return buildUser(uid, 'Learner', 'learner');
    return null;
}

/** Cookie + CSRF jar, same shape the deny-side matrix uses. */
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
        const res = await this.req('GET', `${API}/session`);
        assert.equal(res.status, 200, res.text);
        this.csrfToken = res.json.csrfToken;
        return res.json;
    }
}

function manifest(n: number) {
    return {
        contractVersion: 1,
        title: `Revision ${n}`,
        statement: { vi: `Câu lệnh bản ${n}`, en: `Statement ${n}` },
        mode: 'stdin_stdout',
        runtimes: ['python'],
        difficulty: 'easy',
        tags: ['conflict', `rev-${n}`],
        limits: { cpuMs: 1000, wallMs: 2000, memoryMb: 128, pids: 16, outputBytes: 10000, compileMs: 1000, maxSourceBytes: 10000 },
        algorithm: { version: 1, mode: 'stdin_stdout', comparison: { kind: 'tokens' } },
        samples: [{ input: `SAMPLE_INPUT_${n}`, expected: `SAMPLE_EXPECTED_${n}` }],
        testcases: [{ id: `hidden-${n}`, input: `${HIDDEN_INPUT}_${n}`, expected: `${HIDDEN_EXPECTED}_${n}`, hidden: true }],
        starterCode: { python: `print(${n})` },
        referenceSolutions: { python: `${REFERENCE_SOLUTION}_${n}` },
        mutantSolutions: { python: [`${MUTANT_SOLUTION}_${n}`] },
        provenance: { author: 'conflict fixture', license: 'CC0-1.0', origin: 'unit-test' },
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

/** Trusted fixture executor; `hook` may block a validation to open a race window. */
function installExecutor(app: ReturnType<typeof createApp>) {
    const state: { calls: any[]; hook: ((job: any) => Promise<any> | any) | null } = { calls: [], hook: null };
    app.service.capabilities.set('stdin_stdout:python', {
        version: EXECUTOR_VERSION,
        runtimeDigest: RUNTIME_DIGEST,
        verified: true,
        cancellationSafe: true,
        evidenceRef: 'unit:authoring-conflict-no-source-execution',
        execute: async (job: any) => {
            state.calls.push(job);
            if (state.hook) return state.hook(job);
            return {
                verdict: String(job.source).includes(MUTANT_SOLUTION) ? 'WA' : 'AC',
                reasonCode: 'FIXTURE_VERDICT',
                timeMs: 1,
                memoryKiB: 1,
            };
        },
    } as any);
    return state;
}

function coll(store: MemoryStore, name: string) {
    return store.collection(name) as any;
}

function expectError(res: { status: number; json: any; text: string }, status: number, code: string) {
    assert.equal(res.status, status, `expected ${status}, got ${res.status}: ${res.text.slice(0, 300)}`);
    assert.equal(res.json?.error?.code, code, `expected ${code}, got ${res.text.slice(0, 300)}`);
}

async function createProblem(jar: ClientJar, headers: Record<string, string>, m: any) {
    const res = await jar.req('POST', `${API}/authoring/problems`, { manifest: m }, headers);
    assert.equal(res.status, 201, res.text);
    return { problemId: res.json.problemId as number, revisionId: res.json.revisionId as string };
}

async function createDraft(jar: ClientJar, headers: Record<string, string>, pid: number, m: any) {
    const res = await jar.req('POST', `${API}/authoring/problems/${pid}/revisions`, { manifest: m }, headers);
    assert.equal(res.status, 201, res.text);
    return res.json.revisionId as string;
}

async function validateRevision(jar: ClientJar, headers: Record<string, string>, pid: number, revisionId: string) {
    return jar.req('POST', `${API}/authoring/problems/${pid}/revisions/${revisionId}/validate`, {}, headers);
}

async function publishRevision(jar: ClientJar, headers: Record<string, string>, pid: number, revisionId: string) {
    return jar.req('POST', `${API}/authoring/problems/${pid}/revisions/${revisionId}/publish`, {}, headers);
}

async function archiveRevision(jar: ClientJar, headers: Record<string, string>, pid: number, revisionId: string) {
    return jar.req('POST', `${API}/authoring/problems/${pid}/revisions/${revisionId}/archive`, {}, headers);
}

async function publishValidated(jar: ClientJar, headers: Record<string, string>, pid: number, revisionId: string) {
    const validated = await validateRevision(jar, headers, pid, revisionId);
    assert.equal(validated.status, 200, validated.text);
    assert.deepEqual(validated.json.runtimes, ['python']);
    const published = await publishRevision(jar, headers, pid, revisionId);
    assert.equal(published.status, 200, published.text);
    assert.equal(published.json.status, 'published');
}

/** A finished record bound to one revision, the same shape the rejudge use case reads. */
function record(input: { domainId: string; uid: number; pid: number; revisionId: string; revisionDigest: string; score: number; code: string }) {
    const now = new Date();
    return {
        _id: new ObjectId(),
        domainId: input.domainId,
        pid: input.pid,
        uid: input.uid,
        lang: 'python',
        code: input.code,
        status: STATUS.STATUS_ACCEPTED,
        score: input.score,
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
            attemptId: 'fixture-attempt-1',
            sequence: 1,
            retryCount: 0,
            createdAt: now,
            updatedAt: now,
        },
    };
}

test('two authors keep both drafts while a validation/archive race returns REVISION_CONFLICT 409', async () => {
    const { store, app } = fixture();
    const executor = installExecutor(app);
    const info = await app.start();
    try {
        const author = new ClientJar(info.origin);
        const editor = new ClientJar(info.origin);
        await author.session();
        await editor.session();

        const created = await createProblem(author, AUTHOR, manifest(1));
        const pid = created.problemId;

        // Author and staff editor append their own revision to the same problem at once.
        const [second, third] = await Promise.all([
            author.req('POST', `${API}/authoring/problems/${pid}/revisions`, { manifest: manifest(2) }, AUTHOR),
            editor.req('POST', `${API}/authoring/problems/${pid}/revisions`, { manifest: manifest(3) }, ADMIN),
        ]);
        assert.equal(second.status, 201, second.text);
        assert.equal(third.status, 201, third.text);
        const revisionIds = [created.revisionId, second.json.revisionId, third.json.revisionId];
        assert.equal(new Set(revisionIds).size, 3, 'each author gets a distinct revision id');

        const revisions = coll(store, 'codenavi.revisions');
        assert.equal(revisions.docs.length, 3, 'three immutable drafts are stored');
        for (const row of revisions.docs) {
            assert.equal(row.domainId, DOMAIN);
            assert.equal(row.problemId, pid);
            assert.equal(row.status, 'draft');
            assert.equal(row.digest, domain.digest(row.manifest), 'stored digest matches the author manifest');
        }
        const rev2 = revisions.docs.find((row: any) => row._id === second.json.revisionId);
        const rev3 = revisions.docs.find((row: any) => row._id === third.json.revisionId);
        assert.equal(rev2.manifest.title, 'Revision 2', 'the first author draft keeps its own manifest');
        assert.equal(rev3.manifest.title, 'Revision 3', 'the second author draft keeps its own manifest');
        assert.notEqual(rev2.digest, rev3.digest, 'conflicting edits never collapse into one digest');

        for (const [revisionId, title, headers] of [
            [second.json.revisionId, 'Revision 2', AUTHOR],
            [third.json.revisionId, 'Revision 3', ADMIN],
        ] as const) {
            const read = await editor.req('GET', `${API}/authoring/problems/${pid}/revisions/${revisionId}`, undefined, headers);
            assert.equal(read.status, 200, read.text);
            assert.equal(read.json.manifest.title, title, 'each draft stays privately retrievable');
        }

        // Same revision, two authors, two transitions: validation loses to archive.
        let started: () => void = () => {};
        const validationStarted = new Promise<void>((resolve) => { started = resolve; });
        let release: () => void = () => {};
        const gate = new Promise<void>((resolve) => { release = resolve; });
        executor.hook = async (job: any) => {
            started();
            await gate;
            return { verdict: String(job.source).includes(MUTANT_SOLUTION) ? 'WA' : 'AC', reasonCode: 'FIXTURE_VERDICT' };
        };

        const validation = validateRevision(author, AUTHOR, pid, second.json.revisionId);
        await validationStarted;
        const archived = await archiveRevision(editor, ADMIN, pid, second.json.revisionId);
        assert.equal(archived.status, 200, archived.text);
        assert.equal(archived.json.status, 'archived');
        release();
        const lost = await validation;
        executor.hook = null;

        expectError(lost, 409, 'REVISION_CONFLICT');
        assert.equal(executor.calls.length, 3, 'the losing validation ran its reference/mutant checks before the fence refused the write');

        const lostRow = revisions.docs.find((row: any) => row._id === second.json.revisionId);
        assert.equal(lostRow.status, 'archived', 'the winning archive is the only state change');
        assert.ok(lostRow.archivedAt instanceof Date);
        assert.equal(lostRow.certificate, undefined, 'the losing validation writes no certificate');
        assert.equal(lostRow.validationActive, false, 'the validation lease is released after the conflict');
        assert.equal(lostRow.digest, rev2.digest, 'the losing validation never rewrites the draft');

        const winnerDraft = revisions.docs.find((row: any) => row._id === third.json.revisionId);
        assert.equal(winnerDraft.status, 'draft', 'the other author revision is untouched');
        assert.equal(revisions.docs.find((row: any) => row._id === created.revisionId).status, 'draft');

        const publications = coll(store, 'codenavi.publications');
        assert.equal(publications.docs.length, 1, 'the archive lease row exists');
        assert.equal(publications.docs[0].revisionId, undefined, 'the conflict published nothing');
        assert.equal(publications.docs[0].lockToken, undefined);
        assert.equal(publications.docs[0].lockUntil, undefined);

        const audit = coll(store, 'codenavi.audit').docs;
        assert.equal(audit.filter((row: any) => row.action === 'revision.archive').length, 1);
        assert.equal(audit.filter((row: any) => row.action === 'revision.validate').length, 0, 'a conflicted validation logs no success');
        assert.equal(audit.filter((row: any) => row.action === 'revision.create').length, 3);
    } finally {
        await app.close();
    }
});

test('a stale draft publish is rejected with 409 and never replaces the published revision', async () => {
    const { store, app } = fixture();
    installExecutor(app);
    const info = await app.start();
    try {
        const author = new ClientJar(info.origin);
        const learner = new ClientJar(info.origin);
        await author.session();
        await learner.session();

        const created = await createProblem(author, AUTHOR, manifest(1));
        const pid = created.problemId;
        const staleId = await createDraft(author, AUTHOR, pid, manifest(2));
        await publishValidated(author, AUTHOR, pid, created.revisionId);

        const revisions = coll(store, 'codenavi.revisions');
        const publications = coll(store, 'codenavi.publications');
        const publishedRow = () => revisions.docs.find((row: any) => row._id === created.revisionId);
        const activeRow = () => publications.docs.find((row: any) => row.domainId === DOMAIN && row.problemId === pid);
        const learnerView = async (label: string) => {
            const res = await learner.req('GET', `${API}/problems/${pid}`, undefined, LEARNER);
            assert.equal(res.status, 200, `${label}: ${res.text}`);
            assert.equal(res.json.revisionId, created.revisionId, `${label}: the learner keeps the published revision`);
            return res;
        };

        const before = await learnerView('after first publish');
        assert.equal(before.json.title, 'Revision 1');
        assert.equal(activeRow().revisionId, created.revisionId);
        assert.equal(publishedRow().status, 'published');
        const publishedDigest = publishedRow().digest;
        const publishedAt = publishedRow().publishedAt;

        // The stale revision was created before the publish and never validated.
        expectError(await publishRevision(author, AUTHOR, pid, staleId), 409, 'VALIDATED_REVISION_REQUIRED');
        assert.equal(activeRow().revisionId, created.revisionId);
        assert.equal(publishedRow().status, 'published');
        assert.equal(publishedRow().digest, publishedDigest, 'a rejected publish never rewrites the version');
        assert.equal(publishedRow().publishedAt, publishedAt);
        assert.equal(revisions.docs.find((row: any) => row._id === staleId).status, 'draft');
        await learnerView('after stale publish');

        // A revision id that never existed is rejected the same way.
        expectError(
            await publishRevision(author, AUTHOR, pid, '00000000-0000-4000-8000-000000000000'),
            409,
            'VALIDATED_REVISION_REQUIRED',
        );
        assert.equal(activeRow().revisionId, created.revisionId);
        assert.equal(revisions.docs.length, 2);

        // A retired (archived) revision cannot be resurrected by publish either.
        const archivedStale = await archiveRevision(author, AUTHOR, pid, staleId);
        assert.equal(archivedStale.status, 200, archivedStale.text);
        expectError(await publishRevision(author, AUTHOR, pid, staleId), 409, 'VALIDATED_REVISION_REQUIRED');
        assert.equal(activeRow().revisionId, created.revisionId, 'the active pointer stays on the published revision');
        assert.equal(revisions.docs.find((row: any) => row._id === staleId).status, 'archived');

        // Documented counter-path: re-publishing the active revision is the update/restore path.
        const republish = await publishRevision(author, AUTHOR, pid, created.revisionId);
        assert.equal(republish.status, 200, republish.text);
        assert.equal(activeRow().revisionId, created.revisionId);
        assert.equal(publishedRow().status, 'published');
        assert.equal(publishedRow().digest, publishedDigest);
        await learnerView('after republish');

        assert.equal(publications.docs.length, 1, 'one lease row per problem');
        assert.equal(publications.docs[0].lockToken, undefined, 'every publish releases the lease');
    } finally {
        await app.close();
    }
});

test('a learner cannot read an unpublished revision and hidden judge data stays out of public projections', async () => {
    const { store, app } = fixture();
    installExecutor(app);
    const info = await app.start();
    try {
        const author = new ClientJar(info.origin);
        const learner = new ClientJar(info.origin);
        await author.session();
        await learner.session();

        const created = await createProblem(author, AUTHOR, manifest(1));
        const pid = created.problemId;
        await publishValidated(author, AUTHOR, pid, created.revisionId);
        const draftId = await createDraft(author, AUTHOR, pid, manifest(2));

        for (const path of [
            `${API}/authoring/problems/${pid}/revisions/${draftId}`,
            `${API}/authoring/problems/${pid}/revisions/${draftId}/preview`,
            `${API}/authoring/problems/${pid}/revisions`,
        ]) {
            expectError(await learner.req('GET', path, undefined, LEARNER), 403, 'PERMISSION_DENIED');
        }

        const publicProblem = await learner.req('GET', `${API}/problems/${pid}`, undefined, LEARNER);
        assert.equal(publicProblem.status, 200, publicProblem.text);
        assert.equal(publicProblem.json.revisionId, created.revisionId);
        assert.equal(publicProblem.text.includes('Revision 2'), false, 'the draft never enters the learner view');

        const catalog = await learner.req('GET', `${API}/problems`, undefined, LEARNER);
        assert.equal(catalog.status, 200, catalog.text);
        assert.equal(catalog.text.includes('Revision 2'), false);

        for (const response of [publicProblem, catalog]) {
            for (const secret of PUBLIC_SECRETS) {
                assert.equal(response.text.includes(secret), false, `public projection leaks ${secret}`);
            }
        }

        // Judge-side author reads the draft: detail keeps it private, preview/export project it publicly.
        const draftDetail = await author.req('GET', `${API}/authoring/problems/${pid}/revisions/${draftId}`, undefined, AUTHOR);
        assert.equal(draftDetail.status, 200, draftDetail.text);
        assert.equal(draftDetail.json.status, 'draft');
        assert.equal(draftDetail.json.manifest.testcases[0].input, `${HIDDEN_INPUT}_2`, 'private detail is judge-side');

        for (const path of [
            `${API}/authoring/problems/${pid}/revisions/${draftId}/preview`,
            `${API}/authoring/problems/${pid}/revisions/${draftId}/export`,
        ]) {
            const res = await author.req('GET', path, undefined, AUTHOR);
            assert.equal(res.status, 200, res.text);
            for (const secret of PUBLIC_SECRETS) {
                assert.equal(res.text.includes(secret), false, `public author projection from ${path} leaks ${secret}`);
            }
        }

        const revisions = coll(store, 'codenavi.revisions');
        assert.equal(revisions.docs.length, 2);
        assert.equal(revisions.docs.find((row: any) => row._id === draftId).status, 'draft');
        assert.equal(coll(store, 'codenavi.publications').docs[0].revisionId, created.revisionId);
    } finally {
        await app.close();
    }
});

test('rejudge after a second publish rescores only the record whose stored revision matches', async () => {
    const { store, app } = fixture();
    installExecutor(app);
    const info = await app.start();
    try {
        const author = new ClientJar(info.origin);
        await author.session();
        const created = await createProblem(author, AUTHOR, manifest(1));
        const pid = created.problemId;
        const secondId = await createDraft(author, AUTHOR, pid, manifest(2));
        await publishValidated(author, AUTHOR, pid, created.revisionId);
        await publishValidated(author, AUTHOR, pid, secondId);

        const revisions = coll(store, 'codenavi.revisions');
        const rev1 = revisions.docs.find((row: any) => row._id === created.revisionId);
        const rev2 = revisions.docs.find((row: any) => row._id === secondId);
        const pubOf = (problemId: number) =>
            coll(store, 'codenavi.publications').docs.find((row: any) => row.problemId === problemId);
        assert.equal(pubOf(pid).revisionId, secondId, 'the second publish is active');
        assert.equal(rev1.status, 'published', 'the superseded revision keeps its published status for history');

        // A second published problem: its records must never be selected by this problem's rejudge.
        const otherProblem = await createProblem(author, AUTHOR, manifest(9));
        await publishValidated(author, AUTHOR, otherProblem.problemId, otherProblem.revisionId);

        const records = coll(store, 'records');
        const rec1 = record({ domainId: DOMAIN, uid: 701, pid, revisionId: rev1._id, revisionDigest: rev1.digest, score: 100, code: 'REC1_SOURCE' });
        const rec2 = record({ domainId: DOMAIN, uid: 702, pid, revisionId: rev2._id, revisionDigest: rev2.digest, score: 100, code: 'REC2_SOURCE' });
        const foreign = record({
            domainId: DOMAIN,
            uid: 703,
            pid: otherProblem.problemId,
            revisionId: rev1._id,
            revisionDigest: rev1.digest,
            score: 100,
            code: 'FOREIGN_SOURCE',
        });
        await records.insertOne(rec1);
        await records.insertOne(rec2);
        await records.insertOne(foreign);

        const tasks = coll(store, 'tasks');
        const histories = coll(store, 'record.histories');
        // MemoryStore clones documents on insert, so compare ids by value, not reference.
        const rowOf = (rid: any) => records.docs.find((row: any) => String(row._id) === String(rid));
        const taskRows = () => tasks.docs.filter((row: any) => String(row.rid) === String(rec1._id));

        // No explicit revision: the use case resolves `old.codenavi.revisionId`, not the active revision.
        const firstJudged = await author.req('POST', `${API}/admin/submissions/${rec1._id}/rejudge`, {}, ADMIN);
        assert.equal(firstJudged.status, 200, firstJudged.text);
        assert.equal(rowOf(rec1._id).codenavi.generation, 2);
        assert.equal(rowOf(rec1._id).codenavi.revisionId, rev1._id, 'the record stays on its own revision, not the active one');
        assert.equal(rowOf(rec1._id).codenavi.revisionDigest, rev1.digest);
        assert.equal(rowOf(rec1._id).score, 0);
        assert.equal(rowOf(rec1._id).codenavi.lifecycle, 'queued');

        const untouched2 = rowOf(rec2._id);
        assert.equal(untouched2.codenavi.generation, 1, 'no other record is rescored');
        assert.equal(untouched2.codenavi.revisionId, rev2._id);
        assert.equal(untouched2.score, 100, 'the matching-revision record keeps its old score');
        assert.equal(rowOf(foreign._id).codenavi.generation, 1);
        assert.equal(rowOf(foreign._id).codenavi.revisionId, rev1._id, 'records of another problem are never selected');

        assert.equal(histories.docs.length, 1);
        assert.equal(String(histories.docs[0]._id), String(queueId(rec1._id, 1)));
        assert.equal(histories.docs[0].score, 100, 'the outgoing attempt is snapshotted before rescoring');
        assert.equal(histories.docs[0].codenavi.revisionId, rev1._id);
        assert.equal(tasks.docs.length, 1);
        assert.equal(taskRows().length, 1, 'exactly one queue task carries the rejudged record id');

        // Offline stand-in for the judge worker finishing the requeued attempt.
        Object.assign(rowOf(rec1._id).codenavi, { lifecycle: 'finished', verdict: 'AC', reasonCode: 'OK' });
        rowOf(rec1._id).score = 100;

        // The second record is rejudged on its own revision only.
        const secondJudged = await author.req('POST', `${API}/admin/submissions/${rec2._id}/rejudge`, {}, ADMIN);
        assert.equal(secondJudged.status, 200, secondJudged.text);
        assert.equal(rowOf(rec2._id).codenavi.generation, 2);
        assert.equal(rowOf(rec2._id).codenavi.revisionId, rev2._id);
        assert.equal(rowOf(rec1._id).codenavi.generation, 2, 'the first rejudged record is not touched again');
        assert.equal(rowOf(rec1._id).codenavi.revisionId, rev1._id);
        assert.equal(tasks.docs.length, 2);
        assert.equal(histories.docs.length, 2);

        // Explicit revision moves exactly the addressed record and keeps the other one.
        const migrated = await author.req('POST', `${API}/admin/submissions/${rec1._id}/rejudge`, { revisionId: secondId }, ADMIN);
        assert.equal(migrated.status, 200, migrated.text);
        assert.equal(rowOf(rec1._id).codenavi.generation, 3);
        assert.equal(rowOf(rec1._id).codenavi.revisionId, secondId);
        assert.equal(rowOf(rec1._id).codenavi.revisionDigest, rev2.digest);
        assert.equal(rowOf(rec2._id).codenavi.generation, 2, 'the explicit revision touched one record only');
        assert.equal(histories.docs.length, 3);
        assert.equal(String(histories.docs[2]._id), String(queueId(rec1._id, 2)));
        assert.equal(tasks.docs.length, 3);

        const remainingRev1 = records.docs.filter((row: any) => row.pid === pid && row.codenavi.revisionId === rev1._id);
        assert.equal(remainingRev1.length, 0, 'the selection predicate {pid, revisionId} now matches no record');
        assert.equal(records.docs.filter((row: any) => row.codenavi.revisionId === secondId).length, 2);

        // Problem scoping is part of the selection predicate: a foreign pid cannot target revision 2.
        expectError(
            await author.req('POST', `${API}/admin/submissions/${foreign._id}/rejudge`, { revisionId: secondId }, ADMIN),
            409,
            'REVISION_UNAVAILABLE',
        );
        assert.equal(rowOf(foreign._id).codenavi.generation, 1);
        assert.equal(tasks.docs.length, 3, 'a rejected rejudge enqueues nothing');
    } finally {
        await app.close();
    }
});

test('an archived problem keeps its revision for history and rejects new submissions', async () => {
    const { store, app } = fixture();
    installExecutor(app);
    const info = await app.start();
    try {
        const author = new ClientJar(info.origin);
        const learner = new ClientJar(info.origin);
        await author.session();
        await learner.session();

        const created = await createProblem(author, AUTHOR, manifest(1));
        const pid = created.problemId;
        await publishValidated(author, AUTHOR, pid, created.revisionId);

        const submit = await learner.req('POST', `${API}/submissions`, {
            problemId: pid,
            revisionId: created.revisionId,
            runtimeId: 'python',
            source: 'print(1)',
            idempotencyKey: 'archive-clause-1',
        }, LEARNER);
        assert.equal(submit.status, 202, submit.text);
        const recordId = submit.json.recordId;

        const beforeHistory = await learner.req('GET', `${API}/submissions`, undefined, LEARNER);
        assert.equal(beforeHistory.status, 200, beforeHistory.text);
        assert.ok(beforeHistory.json.items.some((item: any) => item.recordId === recordId));

        const archived = await archiveRevision(author, AUTHOR, pid, created.revisionId);
        assert.equal(archived.status, 200, archived.text);
        assert.equal(archived.json.status, 'archived');

        const problems = coll(store, 'problems');
        const publications = coll(store, 'codenavi.publications');
        const revisions = coll(store, 'codenavi.revisions');
        assert.equal(problems.docs[0].hidden, true, 'archive hides the problem from the catalog');
        assert.equal(publications.docs[0].revisionId, undefined, 'the active pointer is cleared');
        assert.equal(publications.docs[0].lockToken, undefined);
        const archivedRow = revisions.docs.find((row: any) => row._id === created.revisionId);
        assert.equal(archivedRow.status, 'archived');
        assert.ok(archivedRow.archivedAt instanceof Date);
        assert.equal(archivedRow.digest, domain.digest(archivedRow.manifest), 'revision bytes are preserved');

        expectError(await learner.req('GET', `${API}/problems/${pid}`, undefined, LEARNER), 404, 'PROBLEM_NOT_FOUND');
        expectError(await author.req('GET', `${API}/problems/${pid}`, undefined, AUTHOR), 404, 'PROBLEM_NOT_PUBLISHED');
        expectError(await learner.req('POST', `${API}/submissions`, {
            problemId: pid,
            revisionId: created.revisionId,
            runtimeId: 'python',
            source: 'print(2)',
            idempotencyKey: 'archive-clause-2',
        }, LEARNER), 404, 'PROBLEM_NOT_FOUND');

        assert.equal(coll(store, 'records').docs.length, 1, 'the rejected submission creates no record');
        assert.equal(coll(store, 'tasks').docs.length, 1, 'the rejected submission enqueues no task');
        assert.equal(coll(store, 'codenavi.operations').docs.length, 1, 'the rejected submission writes no admission ledger row');

        const history = await learner.req('GET', `${API}/submissions`, undefined, LEARNER);
        assert.equal(history.status, 200, history.text);
        assert.ok(history.json.items.some((item: any) => item.recordId === recordId), 'the old attempt stays in history');

        // Author history: the archived revision stays readable with its manifest and timestamps.
        const list = await author.req('GET', `${API}/authoring/problems/${pid}/revisions`, undefined, AUTHOR);
        assert.equal(list.status, 200, list.text);
        assert.equal(list.json.items.length, 1);
        assert.equal(list.json.items[0].revisionId, created.revisionId);
        assert.equal(list.json.items[0].status, 'archived');
        assert.ok(list.json.items[0].archivedAt, 'archivedAt is recorded for the revision history');

        const detail = await author.req('GET', `${API}/authoring/problems/${pid}/revisions/${created.revisionId}`, undefined, AUTHOR);
        assert.equal(detail.status, 200, detail.text);
        assert.equal(detail.json.status, 'archived');
        assert.equal(detail.json.manifest.title, 'Revision 1');

        const preview = await author.req('GET', `${API}/authoring/problems/${pid}/revisions/${created.revisionId}/preview`, undefined, AUTHOR);
        assert.equal(preview.status, 200, preview.text);
        assert.equal(preview.json.revisionId, created.revisionId);
        // The archived problem is now hidden, so the guard answers 404 before any
        // author-scope check: a learner cannot reach the retired revision at all.
        expectError(
            await learner.req('GET', `${API}/authoring/problems/${pid}/revisions/${created.revisionId}`, undefined, LEARNER),
            404,
            'PROBLEM_NOT_FOUND',
        );

        const audit = coll(store, 'codenavi.audit').docs;
        assert.equal(audit.filter((row: any) => row.action === 'revision.archive').length, 1);
        assert.equal(audit.filter((row: any) => row.action === 'revision.publish').length, 1);
    } finally {
        await app.close();
    }
});

test('authoring index maintenance ignores only absent-index errors and surfaces other drop failures', async () => {
    const indexStore = (dropError: unknown) => {
        const calls: string[] = [];
        const collection = (name: string) => ({
            collectionName: name,
            dropIndex: async (indexName: string) => {
                calls.push(`drop:${indexName}`);
                throw dropError;
            },
            createIndex: async () => {
                calls.push(`create:${name}`);
                return name;
            },
        });
        return { calls, store: { kind: 'memory', collection } as any };
    };

    const unauthorized = indexStore(Object.assign(new Error('not authorized'), { code: 13, codeName: 'Unauthorized' }));
    await assert.rejects(
        new AuthoringRepository(unauthorized.store).createIndexes(),
        (error: any) => error?.code === 13 && error?.codeName === 'Unauthorized',
        'a permission failure must not be mistaken for a missing index',
    );
    assert.equal(
        unauthorized.calls.some((call) => call.startsWith('create:')),
        false,
        'index creation must not be reported as successful after a failed drop',
    );

    for (const [code, codeName] of [[26, 'NamespaceNotFound'], [27, 'IndexNotFound'], [26, 'IndexNotFound']]) {
        const absent = indexStore(Object.assign(new Error('absent'), { code, codeName }));
        await new AuthoringRepository(absent.store).createIndexes();
        assert.ok(absent.calls.includes('drop:domainId_1_problemId_1_createdAt_-1'), `${codeName} must attempt the drop`);
        assert.ok(absent.calls.includes('create:codenavi.revisions'), `${codeName} must still create the cursor index`);
        assert.ok(absent.calls.includes('create:codenavi.publications'), `${codeName} must still create the publication index`);
    }
});
