import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../../apps/api/src/app.ts';
import { MemoryStore } from '../../apps/api/src/platform/store.ts';
import { SubmissionRepository } from '../../apps/api/src/contexts/submission/repository/submission-repository.ts';

// Canaries embedded in record fields the practice leaderboard never needs.
const CANARIES = {
    code: 'CANARY_CODE_DO_NOT_SERVE',
    output: 'CANARY_OUTPUT_DO_NOT_SERVE',
    preview: 'CANARY_PREVIEW_DO_NOT_SERVE',
    customInput: 'CANARY_CUSTOM_INPUT_DO_NOT_SERVE',
    runOutput: 'CANARY_RUN_OUTPUT_DO_NOT_SERVE',
    systemDesignPreview: 'CANARY_SYSTEM_DESIGN_DO_NOT_SERVE',
    designPatternPreview: 'CANARY_DESIGN_PATTERN_DO_NOT_SERVE',
} as const;

const BASE = '/codenavi/api/v1';

function leakedCanaries(value: unknown) {
    const text = typeof value === 'string' ? value : JSON.stringify(value);
    return Object.entries(CANARIES)
        .filter(([, canary]) => text.includes(canary))
        .map(([field]) => field);
}

/** A finished submit record carrying every optional artifact the store can hold. */
function secretRecord(uid: number, pid: number, createdAt: Date, verdict: string, overrides: Record<string, any> = {}) {
    return {
        domainId: 'default',
        uid,
        pid,
        lang: 'python',
        code: CANARIES.code,
        output: CANARIES.output,
        judgeTexts: [CANARIES.output],
        testCases: [{ stdout: CANARIES.output }],
        codenavi: {
            purpose: 'submit',
            lifecycle: 'finished',
            verdict,
            createdAt,
            updatedAt: createdAt,
            preview: { stdout: CANARIES.preview, tests: [{ output: CANARIES.preview }] },
            customInput: { stdin: CANARIES.customInput },
            customInputDigest: 'sha256:custom',
            runOutput: { stdout: CANARIES.runOutput },
            systemDesignPreview: { note: CANARIES.systemDesignPreview },
            designPatternPreview: { note: CANARIES.designPatternPreview },
            ...overrides,
        },
    };
}

test('finishedSubmitRecords projects identity, verdict and createdAt only', async () => {
    const store = new MemoryStore();
    const records = store.collection('records');
    const t0 = new Date('2026-01-01T00:00:00.000Z');
    const inputs = [
        secretRecord(2, 1, t0, 'WA'),
        secretRecord(2, 1, new Date(+t0 + 60_000), 'AC'),
        secretRecord(3, 9, new Date(+t0 + 120_000), 'AC'),
    ];
    for (const doc of inputs) await records.insertOne(doc);

    const repository = new SubmissionRepository(store);
    const rows = await repository.finishedSubmitRecords('default');

    assert.equal(rows.length, 3, 'the filter still returns every finished submit record');
    assert.deepEqual(
        rows.map((row: any) => row.uid),
        [2, 2, 3],
        'createdAt ordering is preserved',
    );
    for (const row of rows as any[]) {
        assert.deepEqual(
            Object.keys(row).sort(),
            ['_id', 'codenavi', 'pid', 'uid'],
            'no top-level submission field (code/output/judge texts) is fetched',
        );
        assert.deepEqual(
            Object.keys(row.codenavi).sort(),
            ['createdAt', 'verdict'],
            'the codenavi subdocument is narrowed to the two leaderboard fields',
        );
        assert.ok(row.codenavi.createdAt instanceof Date);
        assert.equal(leakedCanaries(row).length, 0, `no secret field survives projection: ${leakedCanaries(row).join(', ')}`);
    }

    // The practice reducer consumes exactly this reduced shape (regression guard:
    // narrowing must not drop a field computeLeaderboard reads).
    const { computeLeaderboard } = (await import('node:module')).createRequire(import.meta.url)(
        '../../apps/api/src/domain/leaderboard.cjs',
    );
    const board = computeLeaderboard(rows, [{ uid: 2, displayName: 'Alice' }], new Date('2026-02-01T00:00:00.000Z'));
    assert.deepEqual(board.rows.map((row: any) => row.uid), [3, 2]);
    assert.equal(board.rows[0].solved, 1);
    assert.equal(board.rows[0].submissions, 1);
    assert.equal(board.rows[0].accepted, 1);
    assert.equal(board.rows[1].submissions, 2, 'the WA+AC pair still counts as two submissions');
});

test('practice leaderboard HTTP response keeps its public shape and never exposes record secrets', async () => {
    const app = createApp({ devLocal: true, port: 0, worker: false, judgeRoster: false, seedProblems: false });
    const info = await app.start();
    try {
        const domainId = 'default';
        await app.service.problems.insertOne({ domainId, docId: 1, title: 'Public problem', hidden: false });
        await app.service.problems.insertOne({ domainId, docId: 2, title: 'Hidden problem', hidden: true });

        const t0 = new Date('2026-01-01T00:00:00.000Z');
        for (const doc of [
            secretRecord(2, 1, t0, 'WA'),
            secretRecord(2, 1, new Date(+t0 + 60_000), 'AC'),
            // Hidden problem: must not contribute to the public board.
            secretRecord(3, 2, new Date(+t0 + 120_000), 'AC'),
            // Run and unfinished records: excluded by the query, not the projection.
            secretRecord(4, 1, new Date(+t0 + 180_000), 'AC', { purpose: 'run' }),
            secretRecord(4, 1, new Date(+t0 + 240_000), 'AC', { lifecycle: 'queued' }),
        ]) {
            await app.service.records.insertOne(doc);
        }

        // Public reader: a brand-new guest session, no sign-in and no profile row.
        const response = await fetch(`${info.origin}${BASE}/leaderboard/practice`);
        assert.equal(response.status, 200);
        const body = await response.json();

        assert.deepEqual(Object.keys(body).sort(), ['generatedAt', 'items', 'projection', 'total']);
        assert.deepEqual(Object.keys(body.projection).sort(), ['authoritativeRecords', 'replaySafe', 'source']);
        assert.equal(body.projection.replaySafe, true);
        assert.equal(body.projection.source, 'finished-public-submit-records');
        assert.equal(body.total, 1, 'only the public problem contributes a row');
        assert.equal(body.items.length, 1);

        const row = body.items[0];
        assert.equal(row.uid, 2);
        assert.deepEqual(
            Object.keys(row).sort(),
            ['acceptanceRate', 'accepted', 'displayName', 'lastActivityAt', 'rank', 'solved', 'submissions', 'uid'],
            'practice row shape is unchanged',
        );
        assert.equal(row.rank, 1);
        assert.equal(row.displayName, null, 'a guest reader has no profile name to leak');
        assert.equal(row.solved, 1);
        assert.equal(row.submissions, 2, 'run and unfinished records are excluded');
        assert.equal(row.accepted, 1);
        assert.equal(row.acceptanceRate, 50);
        assert.equal(row.lastActivityAt, new Date(+t0 + 60_000).toISOString());
        assert.equal(leakedCanaries(body).length, 0, `response leaks: ${leakedCanaries(body).join(', ')}`);
        assert.equal('codenavi' in row, false);

        // Legacy alias serves the identical projection.
        const legacy = await fetch(`${info.origin}${BASE}/leaderboard?limit=100`);
        assert.equal(legacy.status, 200);
        const legacyBody = await legacy.json();
        assert.deepEqual(legacyBody.items, body.items);
        assert.equal(leakedCanaries(legacyBody).length, 0);
    } finally {
        await app.close();
    }
});
