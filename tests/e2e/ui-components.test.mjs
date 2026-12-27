/**
 * Unit tests for the pure helpers of the wave-2/3 UI components:
 *  - components/diff-view.mjs: computeLineDiff / outputsMatch (diff viewer, phase 03)
 *  - domain/engagement.mjs: dayKeyOf / computeStreak / computeEngagement (phase 08)
 *
 * Both modules are Node-safe (DOM/api access is lazy or guarded), so they are
 * imported dynamically exactly like the app lazy-imports core/http/api.mjs.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

const {
    computeLineDiff,
    outputsMatch,
    DIFF_LINE_CAP,
    SAMPLE_CHIP_STATES,
    sampleChipState,
    sampleChipSpec,
    sampleChips,
} = await import('../../apps/web/src/components/diff-view.mjs');
const {
    BADGE_DEFS,
    STREAK_TIMEZONE,
    computeEngagement,
    computeStreak,
    dayKeyOf,
} = await import('../../apps/web/src/domain/engagement.mjs');

test('diff-view module is Node-safe and exports the pure helpers', () => {
    assert.equal(typeof computeLineDiff, 'function');
    assert.equal(typeof outputsMatch, 'function');
    assert.equal(DIFF_LINE_CAP, 400);
    assert.equal(STREAK_TIMEZONE, 'Asia/Ho_Chi_Minh');
    assert.deepEqual(BADGE_DEFS.map((b) => b.id), ['first-ac', 'ten-ac', 'easy-track', 'sysdesign-3star']);
});

test('computeLineDiff classifies same/add/del rows and normalizes CRLF', () => {
    const { rows, truncatedExpected, truncatedActual, expectedCount, actualCount } = computeLineDiff(
        'a\r\nb\nc',
        'a\nx\nc\nd',
    );
    assert.deepEqual(
        rows.map((r) => [r.type, r.text]),
        [
            ['same', 'a'],
            ['del', 'b'],
            ['add', 'x'],
            ['same', 'c'],
            ['add', 'd'],
        ],
    );
    assert.equal(truncatedExpected, false);
    assert.equal(truncatedActual, false);
    assert.equal(expectedCount, 3);
    assert.equal(actualCount, 4);
    assert.deepEqual(computeLineDiff(null, undefined).rows, [{ type: 'same', text: '' }]);
    assert.deepEqual(computeLineDiff('', 'x').rows, [
        { type: 'del', text: '' },
        { type: 'add', text: 'x' },
    ]);
});

test('computeLineDiff caps both sides at DIFF_LINE_CAP and flags truncation', () => {
    const big = Array.from({ length: DIFF_LINE_CAP + 10 }, (_, i) => `line ${i}`).join('\n');
    const out = computeLineDiff(big, 'only');
    assert.equal(out.truncatedExpected, true);
    assert.equal(out.truncatedActual, false);
    assert.equal(out.expectedCount, DIFF_LINE_CAP + 10);
    assert.equal(out.actualCount, 1);
    assert.ok(out.rows.length <= DIFF_LINE_CAP + 1);
    assert.equal(computeLineDiff('a', 'a').rows.length, 1);
});

test('outputsMatch trims, normalizes JSON and distinguishes real mismatches', () => {
    assert.equal(outputsMatch(' 1\n', '1'), true);
    assert.equal(outputsMatch('{"value":1}', '{ "value" : 1 }'), true);
    assert.equal(outputsMatch('{"value":1}', '{"value":2}'), false);
    assert.equal(outputsMatch(null, ''), true);
    assert.equal(outputsMatch('[1,2]', '[1,3]'), false);
    assert.equal(outputsMatch('abc', 'abd'), false);
});

function renderWithFakeDocument(factory) {
    const previous = globalThis.document;
    globalThis.document = {
        createElement(tag) {
            return {
                tagName: String(tag).toUpperCase(),
                className: '',
                textContent: '',
                title: '',
                attributes: {},
                children: [],
                setAttribute(name, value) {
                    this.attributes[name] = String(value);
                },
                append(...items) {
                    this.children.push(...items.filter(Boolean));
                },
            };
        },
    };
    try {
        return factory();
    } finally {
        if (previous === undefined) delete globalThis.document;
        else globalThis.document = previous;
    }
}

test('sampleChipState/sampleChipSpec keep boolean + legacy states and add neutral unknown', () => {
    assert.deepEqual(SAMPLE_CHIP_STATES, ['pass', 'fail', 'unknown']);
    assert.equal(sampleChipState(true), 'pass');
    assert.equal(sampleChipState(false), 'fail');
    assert.equal(sampleChipState('pass'), 'pass');
    assert.equal(sampleChipState('fail'), 'fail');
    assert.equal(sampleChipState('unknown'), 'unknown');
    assert.equal(sampleChipState('bogus'), 'unknown');
    assert.equal(sampleChipState(null), 'unknown');
    assert.equal(sampleChipState({ state: 'pass' }), 'pass');
    assert.equal(sampleChipState({ state: 'fail' }), 'fail');
    assert.equal(sampleChipState({ pass: true }), 'pass');
    assert.equal(sampleChipState({ pass: false }), 'fail');
    assert.equal(sampleChipState({ pass: null }), 'unknown');
    assert.equal(sampleChipState({ pass: undefined }), 'unknown');
    assert.equal(sampleChipState({}), 'unknown');
    assert.deepEqual(sampleChipSpec({ label: 'Sample 1', state: 'pass', title: 'AC' }), {
        state: 'pass',
        className: 'cn-sample-chip is-pass',
        text: 'Sample 1 ✓',
        title: 'AC',
    });
    assert.deepEqual(sampleChipSpec({ label: 'Sample 2', state: 'unknown' }), {
        state: 'unknown',
        className: 'cn-sample-chip is-unknown',
        text: 'Sample 2 ?',
        title: '',
    });
});

test('sampleChips renders neutral unknown chips and preserves boolean pass/fail compatibility', () => {
    const wrap = renderWithFakeDocument(() =>
        sampleChips([
            { label: 'Sample 1', state: 'unknown' },
            { label: 'Sample 2', state: 'pass', title: 'AC' },
            { label: 'Sample 3', state: 'fail' },
            { label: 'Sample 4', pass: null },
            { label: 'Sample 5', pass: true },
            { label: 'Sample 6', pass: false },
            true,
            false,
            'unknown',
        ]),
    );
    assert.equal(wrap.className, 'cn-sample-chips');
    assert.equal(wrap.children.length, 9);
    assert.deepEqual(
        wrap.children.map((chip) => [chip.className, chip.textContent, chip.attributes['data-state'], chip.title]),
        [
            ['cn-sample-chip is-unknown', 'Sample 1 ?', 'unknown', ''],
            ['cn-sample-chip is-pass', 'Sample 2 ✓', 'pass', 'AC'],
            ['cn-sample-chip is-fail', 'Sample 3 ✗', 'fail', ''],
            ['cn-sample-chip is-unknown', 'Sample 4 ?', 'unknown', ''],
            ['cn-sample-chip is-pass', 'Sample 5 ✓', 'pass', ''],
            ['cn-sample-chip is-fail', 'Sample 6 ✗', 'fail', ''],
            ['cn-sample-chip is-pass', '✓', 'pass', ''],
            ['cn-sample-chip is-fail', '✗', 'fail', ''],
            ['cn-sample-chip is-unknown', '?', 'unknown', ''],
        ],
    );
});

test('dayKeyOf buckets timestamps into Asia/Ho_Chi_Minh calendar days (UTC+7, no DST)', () => {
    assert.equal(dayKeyOf('2026-11-27T16:59:59.000Z'), '2026-11-27');
    assert.equal(dayKeyOf('2026-11-27T17:00:00.000Z'), '2026-11-28');
    assert.equal(dayKeyOf(new Date(Date.UTC(2026, 0, 1, 17, 0))), '2026-01-02');
    assert.equal(dayKeyOf('not a date'), null);
    assert.equal(dayKeyOf(null), null);
});

test('computeStreak counts consecutive local days ending today or yesterday', () => {
    const now = new Date(Date.UTC(2026, 10, 28, 10, 0)); // 2026-11-28 17:00 +07
    const at = (day, hourUtc = 10) => ({ createdAt: new Date(Date.UTC(2026, 10, day, hourUtc)).toISOString() });
    const subs = [at(26), at(27), at(28), at(28, 12), at(20)];
    const s = computeStreak(subs, now);
    assert.equal(s.current, 3); // 28, 27, 26
    assert.equal(s.longest, 3);
    assert.equal(s.activeDays, 4);
    assert.equal(s.lastActiveDay, '2026-11-28');
    // No activity today: streak survives on yesterday.
    const s2 = computeStreak([at(26), at(27)], now);
    assert.equal(s2.current, 2);
    // A full empty day breaks the streak.
    const s3 = computeStreak([at(25)], now);
    assert.equal(s3.current, 0);
    assert.equal(s3.longest, 1);
    assert.deepEqual(computeStreak([], now), { current: 0, longest: 0, activeDays: 0, lastActiveDay: null });
    assert.deepEqual(computeStreak(null, now).current, 0);
    // Invalid timestamps are ignored, not fatal.
    assert.equal(computeStreak([{ createdAt: 'nope' }, at(28)], now).activeDays, 1);
});

test('computeEngagement derives solved/XP/stars/badges from real records only', () => {
    const now = new Date(Date.UTC(2026, 10, 28, 10, 0));
    const ac = (pid, day, extra = {}) => ({
        problemId: pid,
        // Every history row from `publicRecord` carries its purpose; a graded
        // Submit is the only row that can earn solved/AC/stars.
        purpose: 'submit',
        verdict: 'AC',
        createdAt: new Date(Date.UTC(2026, 10, day, 10)).toISOString(),
        ...extra,
    });
    const stats = computeEngagement(
        {
            submissions: [ac(1, 28), ac(2, 27), ac(3, 20), ac(41, 28, { mode: 'system_design', stars: 3 }), ac(41, 28, { mode: 'system_design', stars: 1 })],
            leaderboardItems: [{ uid: 7, solved: 9 }],
            uid: 7,
            easyProblems: [
                { problemId: 1, mode: 'function', progress: 'unattempted' },
                { problemId: 2, mode: 'function', progress: 'unattempted' },
                { problemId: 4, mode: 'function', progress: 'unattempted' },
            ],
        },
        now,
    );
    assert.equal(stats.acceptedCount, 5);
    assert.equal(stats.solved, 9); // leaderboard projection wins over local distinct count
    assert.equal(stats.weeklySolves, 3); // pids 1,2,41 within the last 7 local days
    assert.equal(stats.totalStars, 3); // max per problem, capped at 3 (not 3+1)
    assert.equal(stats.sysdesign3Star, true);
    assert.equal(stats.easyTrackDone, false); // track 'algorithm' not fully solved
    assert.equal(stats.xp, 9 * 100 + 3 * 50);
    const byId = Object.fromEntries(stats.badges.map((b) => [b.id, b.earned]));
    assert.deepEqual(byId, { 'first-ac': true, 'ten-ac': false, 'easy-track': false, 'sysdesign-3star': true });

    // Without a leaderboard row, solved falls back to distinct AC problem ids.
    const local = computeEngagement({ submissions: [ac(1, 28), ac(1, 27), ac(2, 28)], uid: 7 }, now);
    assert.equal(local.solved, 2);
    assert.equal(local.weeklySolves, 2);

    // All easy problems of one track solved -> easy-track badge.
    const easyDone = computeEngagement(
        {
            submissions: [ac(3, 28)],
            uid: 7,
            easyProblems: [{ problemId: 3, mode: 'sql_query' }],
        },
        now,
    );
    assert.equal(easyDone.easyTrackDone, true);
    assert.equal(easyDone.easyTrack, 'sql');
    assert.equal(easyDone.badges.find((b) => b.id === 'easy-track').earned, true);

    // ten-ac badge needs 10 distinct solved problems.
    const ten = computeEngagement(
        { submissions: Array.from({ length: 10 }, (_, i) => ac(i + 1, 28)), uid: 7 },
        now,
    );
    assert.equal(ten.badges.find((b) => b.id === 'ten-ac').earned, true);

    // Empty input is safe.
    const empty = computeEngagement({}, now);
    assert.equal(empty.acceptedCount, 0);
    assert.equal(empty.xp, 0);
    assert.ok(empty.badges.every((b) => b.earned === false));
});
