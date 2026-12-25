import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
    RECOMMENDATION_LIMIT,
    trackProgress,
    recommendProblems,
    recommendNextProblem,
    nextRecommendation,
} from '../../apps/web/src/domain/recommendations.mjs';
import { setLocale } from '../../apps/web/src/core/i18n/i18n.mjs';

const problem = (problemId, overrides = {}) => ({
    problemId,
    title: `Problem ${problemId}`,
    mode: 'stdin_stdout',
    difficulty: 'easy',
    progress: null,
    bookmarked: false,
    bestStars: 0,
    tags: [],
    ...overrides,
});

test('sanitizes malformed input, dedupes and sorts deterministically', () => {
    const items = [
        null,
        undefined,
        'nope',
        { problemId: -1, title: 'negative' },
        { problemId: 0, title: 'zero' },
        { problemId: 1.5, title: 'fraction' },
        { problemId: '2', title: 'string id' },
        { problemId: 3, title: '' },
        { problemId: 4 },
        problem(20, { tags: 'not-an-array' }),
        problem(10, {
            mode: 'unknown_mode',
            bestStars: 'two',
            difficulty: 'weird',
            bookmarked: true,
        }),
        problem(10, { title: 'duplicate should be ignored' }),
        problem(30, { tags: ['graphs', null, 7, '  graphs  ', 'dp'] }),
    ];

    const result = recommendProblems(items, { limit: 3 });
    assert.deepEqual(
        result.map((r) => r.problemId),
        [10, 20, 30],
    );
    assert.equal(new Set(result.map((r) => r.problemId)).size, result.length);
    assert.ok(result.every((r) => r.reasonKey && r.reason && Array.isArray(r.tags)));

    const unknownMode = result.find((r) => r.problemId === 10);
    assert.equal(unknownMode.track, 'algorithm');
    assert.equal(unknownMode.difficulty, 'medium');
    assert.equal(unknownMode.mode, 'unknown_mode');
    assert.deepEqual(unknownMode.tags, []);

    const tagItem = recommendProblems([problem(30, { tags: ['graphs', 7, null, 'dp'] })], {
        limit: 1,
    })[0];
    assert.deepEqual(tagItem.tags, ['graphs', 'dp']);

    assert.deepEqual(recommendProblems(null), []);
    assert.deepEqual(recommendProblems('nope'), []);
    assert.deepEqual(recommendProblems([]), []);
    assert.deepEqual(recommendProblems({}), []);
    assert.equal(RECOMMENDATION_LIMIT, 3);

    // trackProgress also handles malformed input and reports all four tracks.
    const progress = trackProgress([null, { problemId: 1 }, problem(5, { mode: 'mystery' })]);
    assert.deepEqual(Object.keys(progress).sort(), [
        'algorithm',
        'design_pattern',
        'sql',
        'system_design',
    ]);
    assert.deepEqual(progress.algorithm, { total: 1, solved: 0, attempted: 0, ratio: 0 });
    assert.equal(trackProgress(null).sql.total, 0);
});

test('attempted > bookmarked > same-track priority with honest reasons', () => {
    const items = [
        problem(1, { tags: ['graphs'] }),
        problem(2, { difficulty: 'hard', progress: 'attempted', bookmarked: true }),
        problem(3, { bookmarked: true }),
        problem(4),
    ];

    const result = recommendProblems(items, { currentProblemId: 1, limit: 3 });
    assert.deepEqual(
        result.map((r) => r.problemId),
        [2, 3, 4],
    );
    assert.equal(result[0].reasonKey, 'continue-attempt');
    assert.equal(result[0].reason, 'Đang làm dở — hoàn thành nốt');
    assert.equal(result[1].reasonKey, 'bookmarked');
    assert.equal(result[1].reason, 'Bạn đã đánh dấu bài này');
    assert.equal(result[2].reasonKey, 'same-track');
    assert.match(result[2].reason, /Thuật toán/);
    assert.match(result[2].reason, /#1/);
});

test('tie-break is difficulty easy < medium < hard then problemId', () => {
    const items = [
        problem(1),
        problem(2, { difficulty: 'hard' }),
        problem(3, { difficulty: 'medium' }),
        problem(4, { difficulty: 'easy' }),
        problem(5, { difficulty: 'medium' }),
    ];
    const result = recommendProblems(items, { currentProblemId: 1, limit: 3 });
    assert.deepEqual(
        result.map((r) => r.problemId),
        [4, 3, 5],
    );
    assert.ok(result.every((r) => r.reasonKey === 'same-track'));
});

test('current problem is excluded from recommendations in the normal path', () => {
    const result = recommendProblems([problem(1), problem(2)], { currentProblemId: 1 });
    assert.deepEqual(
        result.map((r) => r.problemId),
        [2],
    );
    assert.equal(result[0].track, 'algorithm');
    assert.equal(result[0].reasonKey, 'same-track');
    assert.match(result[0].reason, /#1/);
});

test('same-track and related-tag priority with explicit fixtures', () => {
    const mixed = [
        problem(1, { tags: ['graphs'] }),
        problem(2, { mode: 'sql_query', tags: ['graphs'] }),
        problem(4, { tags: [] }),
    ];
    const result = recommendProblems(mixed, { currentProblemId: 1, limit: 2 });
    assert.deepEqual(
        result.map((r) => r.problemId),
        [4, 2],
    );
    const byId = new Map(result.map((r) => [r.problemId, r]));
    assert.equal(byId.get(4).reasonKey, 'same-track');
    assert.match(byId.get(4).reason, /Thuật toán/);
    assert.match(byId.get(4).reason, /#1/);
    assert.equal(byId.get(2).reasonKey, 'related-tag');
    assert.match(byId.get(2).reason, /Cùng chủ đề graphs với bài #1/);

    // Without a same-track candidate, the shared tag still resolves via current tags.
    const fixture = [
        problem(1, { tags: ['graphs'] }),
        problem(2, { mode: 'sql_query', tags: ['graphs'] }),
    ];
    const one = recommendProblems(fixture, { currentProblemId: 1, limit: 1 });
    assert.equal(one[0].problemId, 2);
    assert.equal(one[0].reasonKey, 'related-tag');
    assert.match(one[0].reason, /#1/);
});

test('related-tag outranks weakest-track, weakest-track outranks starter', () => {
    const items = [
        problem(1, { mode: 'sql_query', progress: 'solved', tags: ['graphs'] }),
        problem(2, { progress: 'solved' }),
        problem(3, { tags: ['graphs'] }),
        problem(4),
    ];
    // Algorithm is weakest: 1/3 solved (0.33) vs SQL 1/1 solved (excluded, fully solved).
    const result = recommendProblems(items, { currentProblemId: 1, limit: 2 });
    assert.deepEqual(
        result.map((r) => r.problemId),
        [3, 4],
    );
    assert.equal(result[0].reasonKey, 'related-tag');
    assert.equal(result[1].reasonKey, 'weakest-track');
    assert.equal(result[1].reason, 'Củng cố Thuật toán: mới giải 1/3');
});

test('weakest track is computed from real progress (SQL 0/2 vs algorithm 1/2)', () => {
    const items = [
        problem(1, { progress: 'solved' }),
        problem(2),
        problem(3, { mode: 'sql_query' }),
        problem(4, { mode: 'sql_query' }),
    ];
    const progress = trackProgress(items);
    assert.deepEqual(progress.algorithm, { total: 2, solved: 1, attempted: 0, ratio: 0.5 });
    assert.deepEqual(progress.sql, { total: 2, solved: 0, attempted: 0, ratio: 0 });

    const result = recommendProblems(items, { limit: 3 });
    assert.equal(result[0].problemId, 3);
    assert.equal(result[0].reasonKey, 'weakest-track');
    assert.equal(result[0].reason, 'Củng cố SQL Lab: mới giải 0/2');
    assert.equal(result[0].track, 'sql');
    const byId = new Map(result.map((r) => [r.problemId, r]));
    assert.equal(byId.get(4).reasonKey, 'weakest-track');
    assert.equal(byId.get(2).reasonKey, 'starter');
});

test('next-challenge fires after a solved easy problem in the same track', () => {
    const items = [
        problem(1, { progress: 'solved' }),
        problem(2, { difficulty: 'medium' }),
        problem(3, { mode: 'sql_query', progress: 'solved' }),
        problem(4, { mode: 'sql_query' }),
        problem(5, { mode: 'sql_query' }),
    ];
    // SQL is weakest 1/3 (0.33) vs algorithm 1/2 (0.5), so #2 is not weakest.
    const result = recommendProblems(items, { limit: 3 });
    const challenge = result.find((r) => r.problemId === 2);
    assert.ok(challenge, 'expected the algorithm medium problem to be recommended');
    assert.equal(challenge.reasonKey, 'next-challenge');
    assert.match(challenge.reason, /Thử thách tiếp theo trong Thuật toán/);
    assert.match(challenge.reason, /Cơ bản/);
});

test('guest/starter path picks easy problems deterministically across tracks', () => {
    const items = [
        problem(5, { difficulty: 'hard', mode: 'sql_query' }),
        problem(1),
        problem(3),
        problem(2, { mode: 'sql_query' }),
    ];
    const result = recommendProblems(items, { limit: 3 });
    assert.deepEqual(
        result.map((r) => r.problemId),
        [1, 2, 3],
    );
    assert.ok(result.every((r) => r.reasonKey === 'starter'));
    assert.ok(result.every((r) => r.reason === 'Bài khởi đầu phù hợp để làm quen'));
    assert.equal(nextRecommendation(result).problemId, 1);
    assert.equal(nextRecommendation([]), null);

    const next = recommendNextProblem(items);
    assert.equal(next.problemId, 1);
    assert.equal(next.reasonKey, 'starter');
    assert.equal(recommendNextProblem([]), null);
});

test('diversity picks one per track first, then fills remaining slots and clamps limit', () => {
    const items = [
        problem(1),
        problem(2),
        problem(3, { mode: 'sql_query' }),
        problem(4, { mode: 'system_design' }),
        problem(5, { mode: 'design_pattern' }),
        problem(6),
    ];

    const firstThree = recommendProblems(items, { limit: 3 });
    assert.deepEqual(
        firstThree.map((r) => r.problemId),
        [1, 3, 4],
    );
    assert.equal(new Set(firstThree.map((r) => r.track)).size, 3);

    const four = recommendProblems(items, { limit: 4 });
    assert.deepEqual(
        four.map((r) => r.problemId),
        [1, 3, 4, 5],
    );
    assert.equal(new Set(four.map((r) => r.track)).size, 4);

    const five = recommendProblems(items, { limit: 5 });
    assert.deepEqual(
        five.map((r) => r.problemId),
        [1, 3, 4, 5, 2],
    );
    assert.equal(new Set(five.map((r) => r.problemId)).size, 5);

    assert.deepEqual(recommendProblems(items, { limit: 0 }).map((r) => r.problemId), [1]);
    assert.deepEqual(recommendProblems(items, { limit: 1 }).map((r) => r.problemId), [1]);
    const clampedHigh = recommendProblems(items, { limit: 99 });
    assert.equal(clampedHigh.length, items.length);
    assert.equal(new Set(clampedHigh.map((r) => r.problemId)).size, items.length);
    assert.deepEqual(recommendProblems(items, { limit: -3 }).map((r) => r.problemId), [1]);
});

test('single attempted item is used as context when no currentProblemId is given', () => {
    const items = [
        problem(1, { difficulty: 'medium', progress: 'attempted', tags: ['dp'] }),
        problem(2),
        problem(3, { mode: 'sql_query', tags: ['dp'] }),
    ];
    const result = recommendProblems(items, { limit: 3 });
    assert.equal(result[0].problemId, 1);
    assert.equal(result[0].reasonKey, 'continue-attempt');
    const byId = new Map(result.map((r) => [r.problemId, r]));
    assert.equal(byId.get(2).reasonKey, 'same-track');
    assert.match(byId.get(2).reason, /#1/);
    assert.equal(byId.get(3).reasonKey, 'related-tag');
    assert.match(byId.get(3).reason, /#1/);
});

test('all-solved path recommends star polish for system_design items below 3 stars', () => {
    const items = [
        problem(1, { progress: 'solved' }),
        problem(10, { mode: 'system_design', progress: 'solved', bestStars: 2 }),
        problem(11, { mode: 'system_design', progress: 'solved', bestStars: 0 }),
        problem(12, { mode: 'system_design', progress: 'solved', bestStars: 1 }),
        problem(13, { mode: 'system_design', progress: 'solved', bestStars: 3 }),
        problem(14, { mode: 'system_design', progress: 'solved', bestStars: 'bad' }),
    ];
    const result = recommendProblems(items, { limit: 3 });
    assert.deepEqual(
        result.map((r) => r.problemId),
        [11, 14, 12],
    );
    assert.ok(result.every((r) => r.reasonKey === 'polish-stars'));
    assert.equal(result[0].reason, 'Tối ưu thêm sao cho bài đã giải (hiện 0/3 sao)');
    assert.equal(result[2].reason, 'Tối ưu thêm sao cho bài đã giải (hiện 1/3 sao)');
    assert.ok(result.every((r) => r.track === 'system_design' && r.progress === 'solved'));

    const first = recommendNextProblem(items);
    assert.equal(first.problemId, 11);
    assert.equal(first.reasonKey, 'polish-stars');
});

test('fully 3-star solved or no valid items returns empty recommendations', () => {
    const allDone = [
        problem(1, { progress: 'solved' }),
        problem(2, { mode: 'system_design', progress: 'solved', bestStars: 3 }),
        problem(3, { mode: 'sql_query', progress: 'solved' }),
    ];
    assert.deepEqual(recommendProblems(allDone), []);
    assert.deepEqual(recommendProblems([]), []);
    assert.deepEqual(recommendProblems([null, { problemId: 1 }]), []);
    assert.equal(recommendNextProblem(allDone), null);

    // Polish path does not invent filler items.
    const onePolish = [
        problem(1, { progress: 'solved' }),
        problem(2, { mode: 'system_design', progress: 'solved', bestStars: 1 }),
    ];
    const result = recommendProblems(onePolish, { limit: 10 });
    assert.deepEqual(
        result.map((r) => r.problemId),
        [2],
    );
});

test('input items are never mutated', () => {
    const items = [
        problem(4, { mode: 'sql_query', bookmarked: true }),
        problem(2, { tags: ['b', 'a'], progress: 'attempted' }),
        problem(1, { progress: 'solved' }),
        null,
    ];
    const snapshot = structuredClone(items);
    const first = recommendProblems(items, { currentProblemId: 1, limit: 3 });
    trackProgress(items);
    recommendNextProblem(items, 1);
    assert.deepEqual(items, snapshot);
    assert.equal(items[1].tags[0], 'b');
    first[0].tags.push('mutated-output-only');
    assert.deepEqual(items, snapshot);
});

test('reason and track labels localize to VI and EN without empty strings', () => {
    const items = [
        problem(1),
        problem(2, { mode: 'sql_query' }),
        problem(3, { mode: 'system_design' }),
        problem(4, { mode: 'design_pattern' }),
    ];
    try {
        setLocale('vi');
        const vi = recommendProblems(items, { limit: 4 });
        assert.equal(vi.length, 4);
        for (const rec of vi) {
            assert.ok(rec.reasonKey);
            assert.ok(typeof rec.reason === 'string' && rec.reason.length > 0);
        }
        assert.equal(vi[0].reason, 'Bài khởi đầu phù hợp để làm quen');

        setLocale('en');
        const en = recommendProblems(items, { limit: 4 });
        assert.equal(en.length, 4);
        for (const rec of en) {
            assert.ok(rec.reasonKey);
            assert.ok(typeof rec.reason === 'string' && rec.reason.length > 0);
        }
        assert.equal(en[0].reason, 'Good starter problem to get going');
        assert.deepEqual(
            en.map((r) => r.track),
            ['algorithm', 'sql', 'system_design', 'design_pattern'],
        );

        const sameTrackSpans = recommendProblems(
            [problem(1, { tags: ['graphs'] }), problem(2, { mode: 'sql_query', tags: ['graphs'] })],
            { currentProblemId: 1, limit: 1 },
        );
        assert.equal(sameTrackSpans[0].reasonKey, 'related-tag');
        assert.match(sameTrackSpans[0].reason, /#1/);

        const sameTrackEn = recommendProblems([problem(1), problem(2)], {
            currentProblemId: 1,
            limit: 1,
        });
        assert.equal(sameTrackEn[0].reasonKey, 'same-track');
        assert.match(sameTrackEn[0].reason, /Algorithms/);
        assert.match(sameTrackEn[0].reason, /#1/);
    } finally {
        setLocale('vi');
    }
});
