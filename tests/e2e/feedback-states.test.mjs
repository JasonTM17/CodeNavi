/**
 * U5 feedback-state contract: every judge state the app can render, the real
 * campaign unlock rule, best-star retention, Pattern Studio violation spans and
 * the System Design bottleneck/delta explanation. Fixtures mirror the sanitized
 * payloads the API actually emits, so a green run proves display behaviour rather
 * than a re-declared shape.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
    VERDICT_CODES,
    verdictState,
    rowText,
    provenLine,
    provenSupportCode,
    retainBestStars,
    starsSummary,
    unlockCriteria,
    patternViolations,
    systemDesignExplanation,
} from '../../apps/web/src/domain/feedback-states.mjs';

const campaign = JSON.parse(readFileSync(new URL('../../content/game/campaign.json', import.meta.url), 'utf8'));

const REQUIRED_ROW_KEYS = ['code', 'titleVi', 'titleEn', 'severity', 'nextAction', 'guidance'];

function assertRowShape(state) {
    for (const key of REQUIRED_ROW_KEYS) assert.ok(Object.hasOwn(state, key), `row missing ${key}: ${JSON.stringify(state)}`);
    assert.ok(Object.keys(state).length >= REQUIRED_ROW_KEYS.length, 'row keeps the contract keys');
    assert.equal(typeof state.titleVi, 'string');
    assert.equal(typeof state.titleEn, 'string');
    assert.ok(state.titleVi.trim().length > 0 && state.titleEn.trim().length > 0, 'titles are never empty');
    assert.equal(typeof state.nextAction.vi, 'string');
    assert.equal(typeof state.nextAction.en, 'string');
    assert.equal(typeof state.guidance.vi, 'string');
    assert.equal(typeof state.guidance.en, 'string');
}

test('verdict matrix covers every judge code, lifecycle and connection state', () => {
    const expected = {
        AC: 'success',
        WA: 'error',
        CE: 'error',
        RE: 'error',
        TLE: 'warning',
        MLE: 'warning',
        OLE: 'warning',
        SE: 'error',
    };
    assert.deepEqual([...VERDICT_CODES].sort(), Object.keys(expected).sort(), 'the matrix must track the real verdict vocabulary');

    for (const code of VERDICT_CODES) {
        const state = verdictState({ lifecycle: 'finished', verdict: code, purpose: 'submit' });
        assertRowShape(state);
        assert.equal(state.code, code);
        assert.equal(state.kind, code === 'SE' ? 'system' : 'verdict');
        assert.equal(state.severity, expected[code], `${code} severity`);
        assert.ok(state.titleEn.includes(code), `${code} is echoed in the English title`);
        assert.ok(state.titleVi.includes(code), `${code} is echoed in the Vietnamese title`);
    }

    const lifecycleCases = {
        queued: ['Đang chờ máy chấm', 'Waiting for the judge', 'pending'],
        preparing: ['Máy chấm đang chuẩn bị', 'The judge is preparing', 'pending'],
        compiling: ['Đang biên dịch', 'Compiling', 'pending'],
        checking: ['Đang kiểm tra', 'Checking', 'pending'],
        running: ['Máy chấm đang chạy', 'The judge is running', 'pending'],
        canceled: ['Đã hủy lượt chấm', 'Attempt canceled', 'info'],
    };
    for (const [lifecycle, [vi, en, severity]] of Object.entries(lifecycleCases)) {
        const state = verdictState({ lifecycle });
        assertRowShape(state);
        assert.equal(state.code, lifecycle);
        assert.equal(state.titleVi, vi);
        assert.equal(state.titleEn, en);
        assert.equal(state.severity, severity);
        assert.equal(state.stars, null, 'no star is invented before the server confirms');
    }

    const cancelling = verdictState({ lifecycle: 'running', cleanupPending: true });
    assert.equal(cancelling.code, 'cancelling');
    assert.equal(cancelling.severity, 'warning');
    assert.equal(cancelling.titleEn, 'Cancelling and reclaiming resources');
    assert.match(cancelling.guidance.vi, /chưa bị đánh sai/i);

    const disconnected = verdictState({ lifecycle: 'running', verdict: 'WA' }, { disconnected: true });
    assert.equal(disconnected.code, 'disconnected');
    assert.equal(disconnected.severity, 'warning');
    assert.equal(disconnected.titleVi, 'Mất kết nối');
    assert.equal(disconnected.nextAction.vi, 'Thử kết nối lại.');

    const disconnectedWithRecord = verdictState({ connection: 'disconnected', recordId: 'rec-42' });
    assert.match(disconnectedWithRecord.guidance.vi, /rec-42/);
    assert.match(disconnectedWithRecord.guidance.en, /rec-42/);
    assert.equal(disconnectedWithRecord.recordId, 'rec-42');

    const unknown = verdictState({ lifecycle: 'finished', verdict: 'WHAT' });
    assert.equal(unknown.code, 'unknown');
    assert.equal(unknown.kind, 'unknown');
    assert.equal(unknown.severity, 'info');
    assert.equal(unknown.stars, null);
    assert.equal(verdictState(null).code, 'disconnected');
});

test('pending rows never invent an attempt percentage', () => {
    for (const lifecycle of ['queued', 'running', 'compiling', 'checking']) {
        const state = verdictState({ lifecycle, recordId: 'rec-7' });
        for (const locale of ['vi', 'en']) {
            const text = rowText(state, locale);
            assert.doesNotMatch(text.guidance, /%|phần trăm|percent/i, `${lifecycle}/${locale} must not show a percentage`);
        }
        assert.equal(state.line, null, 'pending rows carry no line number');
    }
});

test('compile errors echo only a line the payload proves', () => {
    const withoutLine = verdictState({ lifecycle: 'finished', verdict: 'CE', stderr: 'main.cpp: In function: error' });
    assert.equal(withoutLine.line, null);
    assert.equal(withoutLine.guidance.vi, 'Máy chấm chưa chỉ ra dòng lỗi; đọc thông báo biên dịch trước khi chạy lại.');
    assert.equal(withoutLine.guidance.en, 'The judge did not report a line number; read the compiler message before running again.');
    assert.doesNotMatch(withoutLine.guidance.vi, /dòng \d/i, 'a stray stderr string must not become a line number');
    assert.doesNotMatch(withoutLine.nextAction.vi, /\d+/i);

    for (const payload of [
        { line: 12 },
        { compileLine: '12' },
        { diagnostics: [{ line: 12, column: 5 }] },
        { compileError: { line: 12 } },
    ]) {
        const state = verdictState({ lifecycle: 'finished', verdict: 'CE', ...payload });
        assert.equal(state.line, 12, `proven line from ${JSON.stringify(payload)}`);
        assert.equal(state.nextAction.vi, 'Sửa lỗi ở dòng 12 rồi chạy lại.');
        assert.equal(state.guidance.en, 'Line 12 reports the compile error; fix that line before running again.');
    }

    assert.equal(provenLine({ line: 0 }), null, 'line numbers are 1-based');
    assert.equal(provenLine({ line: 7.5 }), null, 'fractional line numbers are not trusted');
    assert.equal(verdictState({ lifecycle: 'finished', verdict: 'WA', line: 4 }).nextAction.vi, 'So sánh với ví dụ công khai rồi sửa thuật toán.');
});

test('system errors keep the support code and never mark the learner wrong', () => {
    const state = verdictState({ lifecycle: 'finished', verdict: 'SE', reasonCode: 'WORKER_LOST' });
    assert.equal(state.code, 'SE');
    assert.equal(state.supportCode, 'WORKER_LOST');
    assert.equal(state.line, null);
    assert.equal(state.stars, null, 'a system error credits no stars');
    assert.equal(state.guidance.vi, 'Chưa thể chấm; bài chưa bị đánh sai. Mã hỗ trợ: WORKER_LOST.');
    assert.equal(state.guidance.en, 'The judge could not grade this; the submission is not marked wrong. Support code: WORKER_LOST.');

    const http = verdictState({ lifecycle: 'finished', verdict: 'SE', code: 'HTTP_503' });
    assert.equal(http.supportCode, 'HTTP_503');

    const anonymous = verdictState({ lifecycle: 'finished', verdict: 'SE' });
    assert.equal(anonymous.supportCode, null);
    assert.match(anonymous.guidance.vi, /chưa bị đánh sai/i);
    assert.ok(!anonymous.guidance.vi.includes('Mã hỗ trợ'), 'no support code is invented when the server emitted none');

    assert.equal(provenSupportCode({ reasonCode: 'worker_lost' }), null, 'lowercase is not a server support code');
    assert.equal(provenSupportCode({ reasonCode: 'WORKER_LOST' }), 'WORKER_LOST');
});

test('AC guidance separates a run from a submit and echoes only proven stars', () => {
    const submit = verdictState({ lifecycle: 'finished', verdict: 'AC', purpose: 'submit', stars: 3 });
    assert.equal(submit.stars, 3);
    assert.equal(submit.titleVi, 'Đạt (AC) · 3 ★');
    assert.equal(submit.nextAction.vi, 'Mở bài tiếp theo.');
    assert.match(submit.guidance.en, /server confirms/);

    const run = verdictState({ lifecycle: 'finished', verdict: 'AC', purpose: 'run', stars: 3 });
    assert.equal(run.stars, null, 'a run never earns stars even if the payload carries them');
    assert.ok(!run.titleVi.includes('★'), 'a run title must not render a star award');
    assert.equal(run.nextAction.vi, 'Nộp bài để nhận sao.');
    assert.equal(run.nextAction.en, 'Submit to earn stars.');
    assert.match(run.guidance.vi, /Lượt chạy không tính sao/);

    const noStars = verdictState({ lifecycle: 'finished', verdict: 'AC', purpose: 'submit' });
    assert.equal(noStars.stars, null);
    assert.equal(noStars.titleEn, 'Accepted (AC)');

    const stale = verdictState({ lifecycle: 'running', verdict: 'WA' });
    assert.equal(stale.code, 'running', 'a verdict without a finished lifecycle stays in flight');
    assert.equal(stale.stars, null);
});

test('best stars never lower, hints stay capped, and totals are exact', () => {
    const previous = { 41: 3, 42: 1, '43:hints': ['solution'], 44: 2 };
    const incoming = { 41: 1, 42: 2, 43: 3, 44: null, 45: 3 };
    const retained = retainBestStars(previous, incoming);

    assert.deepEqual(retained.levels, { 41: 3, 42: 2, 43: 3, 44: 2, 45: 3 });
    assert.deepEqual(retained.hints, { 43: ['solution'] });
    assert.deepEqual(retained.changed, ['42', '43', '45']);
    assert.deepEqual(retained.ignored, ['41']);

    const summary = starsSummary(retained);
    assert.deepEqual(summary, { levels: 5, total: 13, effectiveTotal: 11, hinted: 1, cleared: 5, threeStar: true, maxPossible: 15 });

    const arrayShape = retainBestStars([{ levelId: '41', stars: 2 }], [{ levelId: '41', stars: 3, hintTier: 'solution' }]);
    assert.deepEqual(arrayShape.levels, { 41: 3 });
    assert.deepEqual(arrayShape.hints, { 41: ['solution'] });
    assert.equal(starsSummary(arrayShape).effectiveTotal, 1);

    assert.deepEqual(retainBestStars(null, {}), { levels: {}, hints: {}, changed: [], ignored: [] });
    assert.equal(retainBestStars({ 41: 99 }, {}).levels['41'], 3, 'stars clamp to the three-star ceiling');
    assert.equal(retainBestStars({ 41: -4 }, {}).levels['41'], 0, 'negative stars clamp to zero');
});

test('unlock text appears only for a locked world, using the real campaign rule', () => {
    const worldOneLevel = campaign.levels.find((level) => level.worldId === 'world-1-surge');
    const worldTwoLevel = campaign.levels.find((level) => level.worldId === 'world-2-bottleneck');

    assert.equal(unlockCriteria(worldOneLevel, { campaign }), null, 'the first world is always open');
    assert.equal(unlockCriteria(worldTwoLevel, { campaign, previouslyUnlocked: ['world-2-bottleneck'] }), null, 'an opened world never re-locks');

    const locked = unlockCriteria(worldTwoLevel, { campaign });
    assert.equal(locked.locked, true);
    assert.equal(locked.requiredStars, 11);
    assert.equal(locked.possibleStars, 15);
    assert.equal(locked.earnedStars, 0);
    assert.equal(locked.missingStars, 11);
    assert.equal(locked.textVi, 'Cần 11/15 ★ ở Nền tảng (hiện có 0 ★, thiếu 11 ★) để mở Hệ thống tải cao.');
    assert.equal(locked.textEn, 'Earn 11/15 stars in Foundations (0 now, 11 short) to unlock High-Traffic Systems.');

    const met = unlockCriteria(worldTwoLevel, { campaign, bestStarsByLevel: { 41: 3, 42: 3, 43: 3, 92: 3 } });
    assert.equal(met, null, '12 of 15 stars already clears the 70% threshold');

    const short = unlockCriteria(worldTwoLevel, { campaign, bestStarsByLevel: { 41: 3, 42: 3, 43: 3 } });
    assert.equal(short.earnedStars, 9);
    assert.equal(short.missingStars, 2);
    assert.equal(short.textVi, 'Cần 11/15 ★ ở Nền tảng (hiện có 9 ★, thiếu 2 ★) để mở Hệ thống tải cao.');

    const pillarIsolated = unlockCriteria(worldTwoLevel, {
        campaign,
        bestStarsByLevel: { 62: 3, 63: 3, 64: 3, 65: 3, 66: 3 },
    });
    assert.equal(pillarIsolated.locked, true, 'Design Pattern stars must not unlock a System Design world');
    assert.equal(pillarIsolated.earnedStars, 0);

    const patternsFirst = unlockCriteria(campaign.levels.find((level) => level.worldId === 'patterns-behavioral'), { campaign });
    assert.equal(patternsFirst, null, 'no same-pillar world precedes patterns-behavioral');

    const hinted = unlockCriteria(worldTwoLevel, { campaign, bestStarsByLevel: { 41: 3, 42: 3, 43: 3, 92: 3, '92:hints': ['solution'] } });
    assert.equal(hinted.earnedStars, 10, 'an opened solution tier caps one level at one star');
    assert.equal(hinted.requiredStars, 11);
});

test('pattern violations carry a real span only when the payload proves one', () => {
    const source = ['class Shape {', '  draw() {', '    if (kind === 1) return 1;', '  }', '}'].join('\n');
    const result = {
        verdict: 'WA',
        designPatternPreview: {
            patternId: 'strategy',
            structuralChecks: [
                { ruleId: 'no-type-switch', kind: 'forbid_type_dispatch', passed: false, message: 'Shape.draw: if on kind' },
                { ruleId: 'require-declarations', kind: 'require_declarations', passed: true, message: 'ok' },
                { ruleId: 'encapsulate', kind: 'require_encapsulation', passed: false, message: 'Shape exposes public state', startLine: 4, startColumn: 1, endLine: 4, endColumn: 4 },
            ],
        },
    };

    const ordered = patternViolations(result, { source });
    assert.equal(ordered.length, 2, 'passed checks are not violations');
    assert.deepEqual(ordered.map((violation) => violation.ruleId), ['encapsulate', 'no-type-switch'], 'proven spans sort before unproven ones');

    const proven = ordered[0];
    assert.equal(proven.span.startLine, 4);
    assert.equal(proven.span.startOffset, source.indexOf('  }'), 'startOffset matches the fixture line start');
    assert.equal(proven.span.lineText, '  }');
    assert.equal(proven.span.endOffset, source.indexOf('  }') + 3);
    assert.equal(proven.message, 'Shape exposes public state', 'message is echoed verbatim');

    const unproven = ordered[1];
    assert.equal(unproven.span, null, 'the contract carries no location, so no span is fabricated');
    assert.equal(unproven.index, 0);

    const noSource = patternViolations(result);
    assert.deepEqual(noSource.map((violation) => violation.ruleId), ['encapsulate', 'no-type-switch']);
    assert.equal(noSource[0].span.startLine, 4, 'a proven line survives without source');
    assert.equal(noSource[0].span.startOffset, null, 'offsets are not invented without source text');
    assert.equal(noSource[0].span.lineText, null);

    assert.deepEqual(patternViolations({ designPatternPreview: {} }), []);
    assert.deepEqual(patternViolations(null), []);

    const absurd = patternViolations(
        { designPatternPreview: { structuralChecks: [{ ruleId: 'x', passed: false, message: 'm', startLine: 400 }] } },
        { source },
    );
    assert.equal(absurd[0].span.startOffset, null, 'a line outside the source is not turned into an offset');
    assert.equal(absurd[0].span.lineText, null);
});

test('system design explanation names the bottleneck and deltas against the previous run', () => {
    const current = {
        verdict: 'WA',
        reasonCode: 'SLA_LATENCY_EXCEEDED',
        stars: 1,
        systemDesignPreview: {
            stars: 1,
            monthlyCostUsd: 420,
            sloMet: false,
            bottleneckNodeId: 'cache-1',
            summary: { p95LatencyMs: 820, p99LatencyMs: 1200, availability: 0.982, throughputRps: 900 },
            nodeLoad: [
                { nodeId: 'db-1', type: 'postgres', peakRps: 200, capacityRps: 800, peakUtilization: 0.25, droppedRpsTotal: 0, overloaded: false },
                { nodeId: 'cache-1', type: 'redis_cache', peakRps: 600, capacityRps: 450, peakUtilization: 1.33, droppedRpsTotal: 150, overloaded: true },
            ],
        },
    };
    const previous = {
        verdict: 'AC',
        systemDesignPreview: {
            stars: 2,
            monthlyCostUsd: 330,
            summary: { p95LatencyMs: 700, p99LatencyMs: 900, availability: 0.995, throughputRps: 1200 },
        },
    };

    const explanation = systemDesignExplanation(current, previous);
    assert.equal(explanation.passed, false);
    assert.equal(explanation.reasonCode, 'SLA_LATENCY_EXCEEDED');
    assert.deepEqual(explanation.bottleneck, {
        nodeId: 'cache-1',
        type: 'redis_cache',
        peakRps: 600,
        capacityRps: 450,
        peakUtilization: 1.33,
        droppedRpsTotal: 150,
        overloaded: true,
    });

    assert.equal(explanation.delta.stars.diff, -1);
    assert.equal(explanation.delta.stars.direction, 'worse');
    assert.equal(explanation.delta.p95LatencyMs.diff, 120);
    assert.equal(explanation.delta.p95LatencyMs.direction, 'worse');
    assert.equal(explanation.delta.costUsd.diff, 90);
    assert.equal(explanation.delta.costUsd.direction, 'worse');
    assert.equal(explanation.delta.throughputRps.direction, 'worse');
    assert.equal(explanation.netBetter, false);
    assert.equal(
        explanation.summary.vi,
        'Nút nghẽn: cache-1 (nhận 600/450 req/s · rơi 150 req/s). So với lần chạy trước: +120 ms p95 (xấu hơn) · +90 $/tháng (xấu hơn) · −1 ★ (xấu hơn) · −1.30 điểm % khả dụng · −300 RPS.',
    );
    assert.equal(
        explanation.summary.en,
        'Bottleneck: cache-1 (received 600/450 req/s · dropped 150 req/s). Versus the previous run: +120 ms p95 (worse) · +90 $/mo (worse) · −1 ★ (worse) · −1.30 points of availability · −300 RPS.',
    );

    const improved = systemDesignExplanation(
        {
            ...current,
            verdict: 'AC',
            systemDesignPreview: {
                ...current.systemDesignPreview,
                stars: 3,
                monthlyCostUsd: 300,
                summary: { ...current.systemDesignPreview.summary, p95LatencyMs: 600, p99LatencyMs: 850, availability: 0.999, throughputRps: 1500 },
            },
        },
        previous,
    );
    assert.equal(improved.delta.stars.direction, 'better');
    assert.equal(improved.delta.p95LatencyMs.direction, 'better');
    assert.equal(improved.delta.costUsd.direction, 'better');
    assert.equal(improved.netBetter, true);

    const firstRun = systemDesignExplanation(current, null);
    assert.equal(firstRun.previous, null);
    assert.equal(firstRun.delta.stars, null, 'no baseline is invented on a first run');
    assert.equal(firstRun.summary.vi, 'Nút nghẽn: cache-1 (nhận 600/450 req/s · rơi 150 req/s). Chưa có lần chạy trước để so sánh.');

    const survived = systemDesignExplanation({
        verdict: 'AC',
        stars: 3,
        systemDesignPreview: { stars: 3, monthlyCostUsd: 250, sloMet: true, bottleneckNodeId: null, nodeLoad: [], summary: { p95LatencyMs: 300 } },
    });
    assert.equal(survived.passed, true);
    assert.equal(survived.bottleneck, null);
    assert.equal(survived.summary.en, 'No bottleneck node in the public waves. No previous run to compare against.');
});
