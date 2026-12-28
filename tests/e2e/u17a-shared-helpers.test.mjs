import assert from 'node:assert/strict';
import test from 'node:test';

import { plain, deepFreeze, fail } from '../../apps/web/src/domain/primitives.mjs';
import {
    TRACK_IDS,
    ALGORITHM_MODES,
    MODE_TO_TRACK,
    strictTrackForMode,
    trackForMode,
} from '../../apps/web/src/domain/tracks.mjs';
import { modeTrack } from '../../apps/web/src/domain/dashboard.mjs';
import { problemTrack } from '../../apps/web/src/core/state/state.mjs';
import { createLocaleBinder, getLocale, setLocale } from '../../apps/web/src/core/i18n/i18n.mjs';
import { formatRecommendationReason } from '../../apps/web/src/domain/recommendations.mjs';

test('U17.A primitives: plain, deepFreeze and fail preserve exact contracts', () => {
    assert.equal(plain({}), true);
    assert.equal(plain(Object.create(null)), true);
    assert.equal(plain({ nested: [1, 2] }), true);
    assert.equal(plain(null), false);
    assert.equal(plain(undefined), false);
    assert.equal(plain([1, 2]), false);
    assert.equal(plain('text'), false);
    assert.equal(plain(42), false);
    assert.equal(plain(new Date()), false);
    assert.equal(plain(new Map()), false);

    const nullProto = Object.create(null);
    nullProto.items = [{ label: 'a' }];
    const frozen = deepFreeze({ arr: [1, { b: 2 }], nullProto });
    assert.equal(Object.isFrozen(frozen), true);
    assert.equal(Object.isFrozen(frozen.arr), true);
    assert.equal(Object.isFrozen(frozen.arr[1]), true);
    assert.equal(Object.isFrozen(frozen.nullProto), true);
    assert.equal(Object.isFrozen(frozen.nullProto.items), true);
    assert.equal(Object.isFrozen(frozen.nullProto.items[0]), true);
    assert.throws(() => {
        frozen.arr[1].b = 3;
    }, TypeError);

    const date = new Date(0);
    assert.equal(deepFreeze(date), date);
    assert.equal(Object.isFrozen(date), false);

    assert.throws(
        () => fail('TEST_CODE', { field: 'limit', actual: 9 }),
        (err) => err instanceof Error && err.message === 'TEST_CODE' && err.code === 'TEST_CODE' && err.field === 'limit' && err.actual === 9,
    );
    assert.throws(
        () => fail('BARE_CODE'),
        (err) => err instanceof Error && err.code === 'BARE_CODE',
    );
});

test('U17.A tracks: single mapping table serves domain and core state without coercing unknown modes', () => {
    assert.deepEqual(TRACK_IDS, ['algorithm', 'sql', 'system_design', 'design_pattern']);
    assert.deepEqual(ALGORITHM_MODES, ['stdin_stdout', 'function', 'class_sequence']);
    assert.equal(Object.isFrozen(MODE_TO_TRACK), true);

    for (const mode of ALGORITHM_MODES) {
        assert.equal(strictTrackForMode(mode), 'algorithm');
        assert.equal(trackForMode(mode), 'algorithm');
        assert.equal(modeTrack(mode), 'algorithm');
        assert.equal(problemTrack(mode), 'algorithm');
    }

    const mapped = [
        ['sql_query', 'sql'],
        ['system_design', 'system_design'],
        ['design_pattern', 'design_pattern'],
    ];
    for (const [mode, expected] of mapped) {
        assert.equal(strictTrackForMode(mode), expected);
        assert.equal(trackForMode(mode), expected);
        assert.equal(modeTrack(mode), expected);
        assert.equal(problemTrack(mode), expected);
    }

    for (const unknown of ['unknown_mode', 'legacy_quiz', '', null, undefined, '__proto__']) {
        assert.equal(strictTrackForMode(unknown), null);
        assert.equal(trackForMode(unknown), 'algorithm');
        assert.equal(modeTrack(unknown), 'algorithm');
        assert.equal(problemTrack(unknown), 'algorithm');
    }
});

test('U17.A createLocaleBinder: scopes relabels per view registry with zero global list', () => {
    const prev = getLocale();
    try {
        setLocale('vi');
        const makeNode = () => {
            const attrs = new Map();
            return {
                textContent: '',
                setAttribute(name, value) {
                    attrs.set(name, value);
                },
                getAttribute(name) {
                    return attrs.get(name);
                },
            };
        };

        const viewARegistry = [];
        const viewBRegistry = [];
        const binderA = createLocaleBinder(viewARegistry);
        const binderB = createLocaleBinder(viewBRegistry);

        const nodeA = makeNode();
        const nodeB = makeNode();
        binderA.tx(nodeA, 'Luyện tập', 'Practice');
        binderA.attrTx(nodeA, 'aria-label', 'Mở đề', 'Open problem');
        binderB.tx(nodeB, 'Xuất bản', 'Publish');
        binderB.attrTx(nodeB, 'title', 'Xem trước', 'Preview');

        assert.equal(nodeA.textContent, 'Luyện tập');
        assert.equal(nodeA.getAttribute('aria-label'), 'Mở đề');
        assert.equal(nodeB.textContent, 'Xuất bản');
        assert.equal(nodeB.getAttribute('title'), 'Xem trước');

        // Switch to EN and replay both registries.
        setLocale('en');
        for (const fn of viewARegistry) fn();
        for (const fn of viewBRegistry) fn();
        assert.equal(nodeA.textContent, 'Practice');
        assert.equal(nodeA.getAttribute('aria-label'), 'Open problem');
        assert.equal(nodeB.textContent, 'Publish');
        assert.equal(nodeB.getAttribute('title'), 'Preview');

        // Dispose view A by clearing its registry; toggling back to VI updates only view B.
        viewARegistry.length = 0;
        setLocale('vi');
        for (const fn of viewARegistry) fn();
        for (const fn of viewBRegistry) fn();
        assert.equal(nodeA.textContent, 'Practice');
        assert.equal(nodeA.getAttribute('aria-label'), 'Open problem');
        assert.equal(nodeB.textContent, 'Xuất bản');
        assert.equal(nodeB.getAttribute('title'), 'Xem trước');
    } finally {
        setLocale(prev);
    }
});

test('U17.A formatRecommendationReason: resolves bilingual objects, strings and fallbacks', () => {
    const rec = {
        reason: { vi: 'Cùng chủ đề', en: 'Same topic' },
        reasonKey: 'related-tag',
    };
    assert.equal(formatRecommendationReason(rec, 'vi'), 'Cùng chủ đề');
    assert.equal(formatRecommendationReason(rec, 'en'), 'Same topic');
    assert.equal(formatRecommendationReason({ reason: { en: 'Only EN' }, reasonKey: 'k' }, 'fr'), 'Only EN');
    assert.equal(formatRecommendationReason({ reason: {}, reasonKey: 'fallback-key' }, 'vi'), 'fallback-key');
    assert.equal(formatRecommendationReason({ reason: 'Direct string', reasonKey: 'k' }, 'en'), 'Direct string');
    assert.equal(formatRecommendationReason({ reasonKey: 'only-key' }, 'vi'), 'only-key');
    assert.equal(formatRecommendationReason(null, 'vi'), '');
    assert.equal(formatRecommendationReason({}, 'en'), '');
});
