import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { MemoryStore } from '../../apps/api/src/repositories/store.ts';
import { CodeNaviService } from '../../apps/api/src/modules/core/codenavi-service.ts';
import { ContestService } from '../../apps/api/src/modules/contest/contest-service.ts';
import { buildUser, STATUS } from '../../apps/api/src/domain/constants.ts';

const require = createRequire(import.meta.url);
const domain = require('../../apps/api/src/domain/validation.cjs');

const DOMAIN = 'one';
const PROBLEM_ID = 7;

const author = () => buildUser(3, 'Author', 'author');
const learner = () => buildUser(4, 'Learner', 'learner');
const admin = () => buildUser(1, 'Admin', 'admin');
const guest = () => buildUser(0, 'Guest', 'guest');

function contestBody(overrides: Record<string, unknown> = {}) {
    return {
        title: 'Weekly Cup',
        slug: 'weekly-cup',
        startAt: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
        endAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
        problemIds: [PROBLEM_ID],
        ...overrides,
    };
}

/** Direct record insert; the judge is never called. */
function recordDoc(uid: number, purpose: 'submit' | 'run', createdAt: Date) {
    return {
        domainId: DOMAIN,
        pid: PROBLEM_ID,
        uid,
        lang: 'python',
        code: 'print(3)',
        status: STATUS.STATUS_ACCEPTED,
        score: 100,
        time: 1,
        memory: 1,
        judgeTexts: ['secret judge text'],
        compilerTexts: ['secret compiler text'],
        testCases: [{ id: 'hidden', input: '4 5', expected: '9', hidden: true }],
        codenavi: { purpose, lifecycle: 'finished', verdict: 'AC', createdAt },
    };
}

async function setup() {
    const store = new MemoryStore();
    const service = new CodeNaviService(store, { worker: false });
    await service.initialize();
    const contests = new ContestService(service);
    await contests.initialize();

    // Seed one published problem the same way tests/api/service.test.ts does.
    const manifest = {
        contractVersion: 1,
        title: 'Tổng',
        mode: 'stdin_stdout',
        runtimes: ['python'],
        algorithm: { version: 1, mode: 'stdin_stdout', comparison: { kind: 'tokens' } },
        limits: { maxSourceBytes: 10000 },
        samples: [{ input: '1 2', expected: '3' }],
        testcases: [{ id: 'hidden', input: '4 5', expected: '9', hidden: true }],
    };
    const digest = domain.digest(manifest);
    const revision = {
        _id: 'revision-one',
        domainId: DOMAIN,
        problemId: PROBLEM_ID,
        status: 'published',
        manifest,
        digest,
        certificate: {
            contractVersion: 1,
            manifestDigest: digest,
            runtimes: {
                python: {
                    referencePassed: true,
                    mutantsRejected: true,
                    executorVersion: 'test-v1',
                    runtimeDigest: `sha256:${'a'.repeat(64)}`,
                },
            },
        },
    };
    await store.collection('codenavi.revisions').insertOne(revision);
    await store.collection('codenavi.publications').insertOne({ domainId: DOMAIN, problemId: PROBLEM_ID, revisionId: revision._id });
    await store.collection('problems').insertOne({ domainId: DOMAIN, docId: PROBLEM_ID, owner: 3, hidden: false, title: manifest.title, tag: [] });

    return { store, service, contests, manifest };
}

async function publishedContest() {
    const ctx = await setup();
    const created = await ctx.contests.create(DOMAIN, author(), contestBody());
    const published = await ctx.contests.publish(DOMAIN, author(), created.contestId);
    return { ...ctx, created, published };
}

test('create requires a signed-in author and stores a draft', async () => {
    const { contests } = await setup();
    await assert.rejects(() => contests.create(DOMAIN, guest(), contestBody()), {
        code: 'AUTHENTICATION_REQUIRED',
        status: 401,
    });
    await assert.rejects(() => contests.create(DOMAIN, learner(), contestBody()), {
        code: 'PERMISSION_DENIED',
        status: 403,
    });

    const created = await contests.create(DOMAIN, author(), contestBody());
    assert.equal(created.status, 'draft');
    assert.equal(created.slug, 'weekly-cup');
    assert.equal(created.title, 'Weekly Cup');
    assert.equal(created.visibility, 'public');
    assert.equal(created.freezeMinutes, 0);
    assert.ok(created.startAt instanceof Date);
    assert.ok(created.endAt instanceof Date);
    assert.ok(created.freezeAt instanceof Date);
    assert.equal(created.ownerId, 3);
    assert.deepEqual(created.problems.map((p) => p.label), ['A']);
    assert.equal(created.problems[0].problemId, PROBLEM_ID);
    assert.equal(created.problems[0].title, 'Tổng');
    assert.equal(created.registered, false);
    assert.equal(created.registrationCount, 0);
    assert.equal(created.canManage, true);
    assert.match(created.contestId, /^[a-f0-9]{24}$/);
});

test('create rejects a duplicate slug and unexpected body fields', async () => {
    const { contests } = await setup();
    await contests.create(DOMAIN, author(), contestBody());
    await assert.rejects(() => contests.create(DOMAIN, author(), contestBody({ title: 'Other' })), {
        code: 'CONTEST_SLUG_TAKEN',
        status: 409,
    });
    await assert.rejects(() => contests.create(DOMAIN, author(), contestBody({ unexpected: true })), {
        code: 'UNEXPECTED_FIELD',
        status: 400,
    });
    await assert.rejects(() => contests.create(DOMAIN, author(), contestBody({ slug: 'Bad_Slug' })), {
        code: 'INVALID_CONTEST',
        status: 400,
    });
    await assert.rejects(() => contests.create(DOMAIN, author(), contestBody({ problemIds: [PROBLEM_ID, PROBLEM_ID] })), {
        code: 'INVALID_CONTEST_PROBLEMS',
        status: 400,
    });
});

test('a draft is hidden from outsiders with 404, not 403', async () => {
    const { contests } = await setup();
    const created = await contests.create(DOMAIN, author(), contestBody());

    await assert.rejects(() => contests.get(DOMAIN, learner(), created.contestId), {
        code: 'CONTEST_NOT_FOUND',
        status: 404,
    });
    assert.equal((await contests.list(DOMAIN, learner())).items.length, 0);
    assert.equal((await contests.list(DOMAIN, author())).items.length, 1);
    assert.equal((await contests.list(DOMAIN, admin())).items.length, 1);
    assert.equal((await contests.get(DOMAIN, author(), created.contestId)).status, 'draft');
});

test('publish is one-way draft -> published and opens visibility', async () => {
    const { contests, created } = await publishedContest();
    assert.equal(created.status, 'draft');
    assert.equal((await contests.get(DOMAIN, learner(), created.contestId)).status, 'published');
    assert.equal((await contests.get(DOMAIN, learner(), created.contestId)).canManage, false);
    await assert.rejects(() => contests.publish(DOMAIN, author(), created.contestId), {
        code: 'CONTEST_IMMUTABLE',
        status: 409,
    });
    await assert.rejects(() => contests.publish(DOMAIN, learner(), created.contestId), {
        code: 'PERMISSION_DENIED',
        status: 403,
    });
});

test('register is idempotent and reflected on the public contest', async () => {
    const { contests, published } = await publishedContest();
    const first = await contests.register(DOMAIN, learner(), published.contestId);
    const second = await contests.register(DOMAIN, learner(), published.contestId);
    assert.deepEqual(first, { contestId: published.contestId, registered: true });
    assert.deepEqual(second, first);

    const seen = await contests.get(DOMAIN, learner(), published.contestId);
    assert.equal(seen.registered, true);
    assert.equal(seen.registrationCount, 1);
    assert.equal((await contests.get(DOMAIN, author(), published.contestId)).registered, false);

    await assert.rejects(() => contests.register(DOMAIN, guest(), published.contestId), {
        code: 'AUTHENTICATION_REQUIRED',
        status: 401,
    });
});

// projectStandings stamps generatedAt from the caller's `now`; replay identity
// covers the projection itself, so the wall-clock stamp is normalized away.
function withoutStamp(standings: any) {
    return { ...standings, generatedAt: '' };
}

test('standings change on a finished AC record, replay identically, and ignore run records', async () => {
    const { store, contests, published } = await publishedContest();
    const user = learner();
    await contests.register(DOMAIN, user, published.contestId);

    const before = await contests.standings(DOMAIN, user, published.contestId, 'public');
    assert.equal(before.contestId, published.contestId);
    assert.equal(before.view, 'public');
    assert.match(before.generatedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    assert.equal(before.rows.length, 1);
    assert.equal(before.rows[0].uid, user.id);
    assert.equal(before.rows[0].solved, 0);

    await store.collection('records').insertOne(recordDoc(user.id, 'submit', new Date(Date.now() - 30 * 60 * 1000)));
    const after = await contests.standings(DOMAIN, user, published.contestId, 'public');
    assert.equal(after.rows.length, 1);
    assert.equal(after.rows[0].solved, 1);
    assert.equal(after.rows[0].problems.A.solved, true);
    assert.notDeepEqual(withoutStamp(after), withoutStamp(before));

    // Projecting the same records again must be identical: no double counting.
    const replay = await contests.standings(DOMAIN, user, published.contestId, 'public');
    assert.deepEqual(withoutStamp(replay), withoutStamp(after));
    assert.equal(replay.rows[0].solved, 1);

    // A run record never scores.
    await store.collection('records').insertOne(recordDoc(user.id, 'run', new Date(Date.now() - 20 * 60 * 1000)));
    const afterRun = await contests.standings(DOMAIN, user, published.contestId, 'public');
    assert.deepEqual(withoutStamp(afterRun), withoutStamp(after));

    // Source and judge internals never leak into the projection.
    const encoded = JSON.stringify(after);
    assert.equal(encoded.includes('print(3)'), false);
    assert.equal(encoded.includes('secret judge text'), false);
    assert.equal(encoded.includes('secret compiler text'), false);
    assert.equal(encoded.includes('4 5'), false);
});

test('live standings require canManage and are not silently downgraded', async () => {
    const { contests, published } = await publishedContest();
    const user = learner();
    await contests.register(DOMAIN, user, published.contestId);
    await assert.rejects(() => contests.standings(DOMAIN, user, published.contestId, 'live'), {
        code: 'PERMISSION_DENIED',
        status: 403,
    });
    const live = await contests.standings(DOMAIN, author(), published.contestId, 'live');
    assert.equal(live.view, 'live');
    const adminLive = await contests.standings(DOMAIN, admin(), published.contestId, 'live');
    assert.equal(adminLive.view, 'live');
});

test('archive is one-way published -> archived and closes registration', async () => {
    const { contests, published } = await publishedContest();
    const user = learner();
    await contests.register(DOMAIN, user, published.contestId);

    const archived = await contests.archive(DOMAIN, author(), published.contestId);
    assert.equal(archived.status, 'archived');
    await assert.rejects(() => contests.archive(DOMAIN, author(), published.contestId), {
        code: 'CONTEST_IMMUTABLE',
        status: 409,
    });
    await assert.rejects(() => contests.register(DOMAIN, user, published.contestId), {
        code: 'CONTEST_CLOSED',
        status: 409,
    });

    // Archived public contests stay visible and their standings stay readable.
    assert.equal((await contests.get(DOMAIN, user, published.contestId)).status, 'archived');
    assert.equal((await contests.list(DOMAIN, user)).items.length, 1);
    const standings = await contests.standings(DOMAIN, user, published.contestId, 'public');
    assert.equal(standings.contestId, published.contestId);
});
