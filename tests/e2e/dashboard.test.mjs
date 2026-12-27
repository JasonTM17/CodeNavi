import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
    AC_RATE_WINDOW_DAYS,
    LOW_DATA_ATTEMPTS,
    effectiveRecords,
    acRate,
    weakTopics,
    continueWhereLeftOff,
    pillarProgress,
    reviewList,
    recomputeOnRejudge,
    totals,
    learningDashboard,
} from '../../apps/web/src/domain/dashboard.mjs';
import { computeEngagement } from '../../apps/web/src/domain/engagement.mjs';

const NOW = new Date('2026-06-15T00:00:00Z');
const OPTIONS = Object.freeze({ now: NOW, windowDays: AC_RATE_WINDOW_DAYS, catalog: null });

const record = (recordId, problemId, overrides = {}) => ({
    recordId,
    problemId,
    revisionId: 'a1b2c3d4-0000-4000-8000-000000000001',
    runtimeId: 'python',
    mode: 'stdin_stdout',
    purpose: 'submit',
    lifecycle: 'finished',
    generation: 1,
    sequence: 4,
    verdict: 'WA',
    reasonCode: 'JUDGE_RESULT',
    timeMs: 5,
    memoryKiB: 64,
    createdAt: '2026-06-01T01:00:00.000Z',
    ...overrides,
});

const spam = Array.from({ length: 20 }, (_, index) =>
    record(`r-spam-${index + 1}`, 77, {
        createdAt: `2026-06-04T00:${String(index).padStart(2, '0')}:00.000Z`,
    }),
);

const CATALOG = Object.freeze([
    { problemId: 77, title: 'Graph walk', mode: 'stdin_stdout', tags: ['graphs'] },
    { problemId: 100, title: 'Sum', mode: 'stdin_stdout', tags: ['arrays'] },
    { problemId: 101, title: 'Coins', mode: 'stdin_stdout', tags: ['dp'] },
    { problemId: 102, title: 'Prime', mode: 'stdin_stdout', tags: ['math'] },
    { problemId: 103, title: 'Sort', mode: 'stdin_stdout', tags: ['sorting'] },
    { problemId: 104, title: 'Broken judge', mode: 'stdin_stdout', tags: ['dp'] },
    { problemId: 110, title: 'Strings 1', mode: 'stdin_stdout', tags: ['strings'] },
    { problemId: 111, title: 'Strings 2', mode: 'stdin_stdout', tags: ['strings'] },
    { problemId: 112, title: 'Strings 3', mode: 'stdin_stdout', tags: ['strings'] },
    { problemId: 120, title: 'Old solved', mode: 'stdin_stdout', tags: ['math'] },
    { problemId: 200, title: 'Join 1', mode: 'sql_query', tags: ['joins'] },
    { problemId: 201, title: 'Join 2', mode: 'sql_query', tags: ['joins'] },
    { problemId: 300, title: 'Cache 1', mode: 'system_design', tags: ['caching'] },
    { problemId: 301, title: 'Cache 2', mode: 'system_design', tags: ['caching'] },
    { problemId: 302, title: 'Cache 3', mode: 'system_design', tags: ['caching'] },
    { problemId: 303, title: 'Cache 4', mode: 'system_design', tags: ['caching'] },
    { problemId: 400, title: 'Factory 1', mode: 'design_pattern', tags: ['factory'] },
    { problemId: 401, title: 'Factory 2', mode: 'design_pattern', tags: ['factory'] },
]);

/**
 * Fixed history bundle (plan F2 bullet 4): newcomer activity, a four-pillar
 * learner, one problem spammed 20x, one verdict flip (rejudge bump), a stale
 * duplicate copy, a system error and one custom Run.
 */
function fixture() {
    return [
        record('r-a1', 100, { verdict: 'AC' }),
        record('r-a2', 101, { createdAt: '2026-06-02T01:00:00.000Z' }),
        record('r-a3', 102, { verdict: 'AC', createdAt: '2026-06-03T01:00:00.000Z' }),
        // Stale duplicate judge document of the same record (lower sequence fences it out).
        record('r-a3', 102, { sequence: 2, createdAt: '2026-06-03T01:00:00.000Z' }),
        ...spam,
        // One verdict flip: the rejudge bumps generation/sequence in place.
        record('r-flip', 103, { sequence: 4, createdAt: '2026-06-05T01:00:00.000Z' }),
        record('r-flip', 103, {
            verdict: 'AC',
            generation: 2,
            sequence: 6,
            createdAt: '2026-06-05T01:02:00.000Z',
        }),
        record('r-se', 104, { verdict: 'SE', createdAt: '2026-06-07T01:00:00.000Z' }),
        record('r-c', 105, {
            lifecycle: 'canceled',
            verdict: null,
            sequence: 0,
            createdAt: '2026-06-07T02:00:00.000Z',
        }),
        record('r-run', 100, {
            purpose: 'run',
            runKind: 'custom',
            verdict: null,
            executionStatus: 'completed',
            createdAt: '2026-06-08T01:00:00.000Z',
        }),
        record('r-sample', 106, {
            purpose: 'run',
            runKind: 'samples',
            verdict: null,
            createdAt: '2026-06-08T02:00:00.000Z',
        }),
        record('r-sq1', 200, {
            mode: 'sql_query',
            runtimeId: 'postgresql',
            verdict: 'AC',
            createdAt: '2026-06-10T01:00:00.000Z',
        }),
        record('r-sq2', 201, {
            mode: 'sql_query',
            runtimeId: 'postgresql',
            createdAt: '2026-06-10T02:00:00.000Z',
        }),
        record('r-sd1', 300, {
            mode: 'system_design',
            runtimeId: 'sysdesign_sim',
            verdict: 'AC',
            stars: 3,
            createdAt: '2026-06-10T03:00:00.000Z',
        }),
        record('r-sd2', 301, {
            mode: 'system_design',
            runtimeId: 'sysdesign_sim',
            verdict: 'AC',
            stars: 1,
            createdAt: '2026-06-10T04:00:00.000Z',
        }),
        record('r-sd3', 302, {
            mode: 'system_design',
            runtimeId: 'sysdesign_sim',
            createdAt: '2026-06-10T05:00:00.000Z',
        }),
        record('r-p1', 400, {
            mode: 'design_pattern',
            runtimeId: 'javascript',
            verdict: 'AC',
            stars: 2,
            createdAt: '2026-06-10T06:00:00.000Z',
        }),
        record('r-p2', 401, {
            mode: 'design_pattern',
            runtimeId: 'javascript',
            createdAt: '2026-06-14T01:00:00.000Z',
        }),
        record('r-st1', 110, { createdAt: '2026-06-09T01:00:00.000Z' }),
        record('r-st2', 111, { createdAt: '2026-06-09T02:00:00.000Z' }),
        record('r-st3', 112, { createdAt: '2026-06-09T03:00:00.000Z' }),
        // Outside the 30-day window: still solved, never part of the AC rate.
        record('r-old', 120, { verdict: 'AC', createdAt: '2026-01-10T01:00:00.000Z' }),
    ];
}

function dashboardOf(records) {
    return learningDashboard(records, { ...OPTIONS, catalog: CATALOG });
}

test('AC rate denominator excludes Run, canceled, system error and superseded duplicates', () => {
    const noisy = [
        record('r-ok', 130, { verdict: 'AC' }),
        record('r-wa', 131, { sequence: 2 }),
        // Same record judged twice: only the fenced final version is eligible.
        record('r-wa', 131, { sequence: 4 }),
        record('r-run-ac', 132, { purpose: 'run', runKind: 'samples', verdict: 'AC' }),
        // A graded Run may even expose stars; it still never earns one.
        record('r-run-stars', 135, { purpose: 'run', mode: 'system_design', stars: 3, verdict: 'AC' }),
        // A future non-submit purpose (the executor already has `validate`)
        // must not become a solve either.
        record('r-validate', 136, { purpose: 'validate', verdict: 'AC' }),
        record('r-huy', 133, { lifecycle: 'canceled', verdict: null }),
        record('r-se', 134, { verdict: 'SE' }),
    ];
    const rate = acRate(noisy, { now: NOW, windowDays: 30 });
    assert.deepEqual(rate, {
        numerator: 1,
        denominator: 2,
        rate: 0.5,
        windowDays: 30,
        lowData: true,
    });
    // A graded Run can carry "AC" (and stars) on the server; neither the
    // dashboard nor engagement may count it as a solve.
    const engagement = computeEngagement({ submissions: noisy });
    assert.equal(engagement.acceptedCount, 1);
    assert.equal(engagement.totalStars, 0);
    assert.equal(totals(noisy).solved, 1);
});

test('fixed bundle produces exact denominators, non-trivial weak topics and resume point', () => {
    const records = fixture();
    const dash = dashboardOf(records);

    assert.equal(AC_RATE_WINDOW_DAYS, 30);
    assert.equal(LOW_DATA_ATTEMPTS, 5);
    assert.deepEqual(dash.acRate, {
        numerator: 3,
        denominator: 27,
        rate: 0.111,
        windowDays: 30,
        lowData: false,
    });
    // 27 attempts = a1 + a2 + a3 + 20 spam + flip + 3 strings; the January AC is
    // outside the window and every ineligible kind is already excluded.
    assert.deepEqual(dash.totals, {
        records: 41,
        uniqueRecords: 39,
        collapsedDuplicates: 2,
        runs: 2,
        canceled: 1,
        systemErrors: 1,
        eligibleSubmissions: 36,
        solved: 8,
        attempted: 16,
    });

    assert.equal(dash.weakTopics.length, 6);
    assert.deepEqual(dash.weakTopics[0], {
        topic: 'strings',
        problemCount: 3,
        problemIds: [110, 111, 112],
    });
    const graphs = dash.weakTopics.find((row) => row.topic === 'graphs');
    // #77 was submitted 20 times and still counts as ONE distinct problem.
    assert.deepEqual(graphs, { topic: 'graphs', problemCount: 1, problemIds: [77] });
    assert.ok(dash.weakTopics.indexOf(graphs) > 0);

    assert.deepEqual(dash.continueFrom, {
        problemId: 401,
        recordId: 'r-p2',
        mode: 'design_pattern',
        verdict: 'WA',
        createdAt: '2026-06-14T01:00:00.000Z',
    });

    assert.deepEqual(dash.pillars, {
        algorithmSolved: 4,
        algorithmAttempted: 9,
        sqlSolved: 1,
        sqlAttempted: 2,
        systemDesignSolved: 2,
        systemDesignAttempted: 3,
        systemDesignStars: 4,
        systemDesignGoals: { cleared: 2, total: 4 },
        patternSolved: 1,
        patternAttempted: 2,
        patternStars: 2,
    });
});

test('mark / defer / skip and a later AC remove items from the review queue', () => {
    const records = fixture();
    assert.deepEqual(
        reviewList(records).items.map((item) => item.problemId),
        [77, 101, 110, 111, 112, 201, 302, 401],
    );
    const marked = reviewList(records, { marked: [101], deferred: [110], skipped: [111] });
    assert.deepEqual(
        marked.items.map((item) => [item.problemId, item.state]),
        [
            [77, 'open'],
            [101, 'marked'],
            [112, 'open'],
            [201, 'open'],
            [302, 'open'],
            [401, 'open'],
        ],
    );
    assert.deepEqual(marked.deferred, [110]);
    assert.deepEqual(marked.skipped, [111]);
    assert.equal(marked.items.length, 6);

    // Solving #101 correctly removes it; nothing else moves.
    const solvedLater = [...records, record('r-a2-fix', 101, { verdict: 'AC', createdAt: '2026-06-13T01:00:00.000Z' })];
    const after = reviewList(solvedLater);
    assert.deepEqual(
        after.items.map((item) => item.problemId),
        [77, 110, 111, 112, 201, 302, 401],
    );
    assert.equal(after.items.length, 7);
    assert.equal(after.items.some((item) => item.problemId === 101), false);
});

test('rejudge recomputes from the new stored records and the flip moves exact numbers', () => {
    const postFlip = fixture();
    const preFlip = postFlip.filter(
        (item) => !(item.recordId === 'r-flip' && item.verdict === 'AC'),
    );
    const result = recomputeOnRejudge(preFlip, postFlip, { ...OPTIONS, catalog: CATALOG });
    assert.deepEqual(result.before.acRate, {
        numerator: 2,
        denominator: 27,
        rate: 0.074,
        windowDays: 30,
        lowData: false,
    });
    assert.equal(result.before.solved, 7);
    assert.equal(result.before.reviewCount, 9);
    assert.deepEqual(result.after.acRate, {
        numerator: 3,
        denominator: 27,
        rate: 0.111,
        windowDays: 30,
        lowData: false,
    });
    assert.equal(result.after.totals.solved, 8);
    assert.equal(result.after.review.items.length, 8);
    // The old projection is not reused: after == fresh recompute from stored records.
    assert.deepEqual(result.after, dashboardOf(postFlip));
});

test('dashboard, history and game agree on the same fixture, also after a stored-data reload', () => {
    const dash = dashboardOf(fixture());
    const engagement = computeEngagement({ submissions: fixture() });
    assert.deepEqual(
        {
            solved: dash.totals.solved,
            accepted: engagement.acceptedCount,
            stars: engagement.totalStars,
            xp: engagement.xp,
        },
        { solved: 8, accepted: 8, stars: 4, xp: 1000 },
    );
    assert.deepEqual(
        {
            unique: dash.totals.uniqueRecords,
            runs: dash.totals.runs,
            submits: dash.totals.uniqueRecords - dash.totals.runs,
            graded: dash.totals.eligibleSubmissions,
            canceled: dash.totals.canceled,
        },
        { unique: 39, runs: 2, submits: 37, graded: 36, canceled: 1 },
    );

    // "After re-login": the exact stored rows (Dates serialized, parsed back) recompute to the same projection.
    const stored = JSON.parse(
        JSON.stringify(fixture().map((item) => ({ ...item, createdAt: new Date(item.createdAt) }))),
    );
    assert.deepEqual(learningDashboard(stored, { ...OPTIONS, catalog: CATALOG }), dash);
    assert.deepEqual(JSON.parse(JSON.stringify(dash)), dash);
    // Same input twice is the same projection (deterministic ordering).
    assert.deepEqual(dashboardOf(fixture()), dash);
});

test('newcomer bundle reports the low-data state instead of inventing a rate', () => {
    const newcomer = [
        record('n-1', 500, { verdict: 'AC', createdAt: '2026-06-12T01:00:00.000Z' }),
        record('n-2', 501, { createdAt: '2026-06-13T01:00:00.000Z' }),
    ];
    const dash = learningDashboard(newcomer, {
        now: NOW,
        catalog: [
            { problemId: 500, title: 'Easy', mode: 'stdin_stdout', tags: ['arrays'] },
            { problemId: 501, title: 'Harder', mode: 'stdin_stdout', tags: ['arrays'] },
        ],
    });
    assert.deepEqual(dash.acRate, {
        numerator: 1,
        denominator: 2,
        rate: 0.5,
        windowDays: 30,
        lowData: true,
    });
    assert.deepEqual(
        dash.review.items.map((item) => item.problemId),
        [501],
    );
    assert.equal(dash.weakTopics[0].problemCount, 1);
    assert.deepEqual(effectiveRecords([]), {
        records: [],
        rawCount: 0,
        uniqueCount: 0,
        collapsedDuplicates: 0,
    });
    assert.deepEqual(acRate(null, { now: NOW }).denominator, 0);
    assert.equal(pillarProgress([]).algorithmSolved, 0);
    assert.equal(continueWhereLeftOff([]), null);
});
