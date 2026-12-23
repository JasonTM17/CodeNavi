import assert from 'node:assert/strict';
import { test } from 'node:test';

const {
    SKINS,
    SKIN_STORAGE_KEY,
    normalizeSkin,
    readStoredSkin,
    applySkin,
    setSkin,
} = await import('../../apps/web/src/core/skin.mjs');
const { GAME_STRINGS, tg, gameRankLabel } = await import('../../apps/web/src/core/strings/game.mjs');
const { setLocale } = await import('../../apps/web/src/core/i18n.mjs');
const { HINT_TIERS, hintWarning } = await import('../../apps/web/src/features/game/hint-panel.mjs');

function fakeTarget() {
    const classes = new Set();
    return {
        dataset: {},
        classList: {
            toggle(name, force) {
                if (force) classes.add(name);
                else classes.delete(name);
            },
        },
        classes,
    };
}

test('skin values are validated and blocked storage fails soft', () => {
    assert.deepEqual(SKINS, ['soft', 'sketch']);
    assert.equal(normalizeSkin('sketch'), 'sketch');
    assert.equal(normalizeSkin('dark'), 'soft');
    assert.equal(normalizeSkin(null), 'soft');
    assert.equal(readStoredSkin({ getItem: () => 'sketch' }), 'sketch');
    assert.equal(readStoredSkin({ getItem: () => 'dark' }), 'soft');
    assert.equal(readStoredSkin({ getItem: () => { throw new Error('blocked'); } }), 'soft');
    assert.equal(SKIN_STORAGE_KEY, 'codenavi.skin');
});

test('skin application is an independent attribute axis and persists through its port', () => {
    const root = fakeTarget();
    const app = fakeTarget();
    const values = new Map();
    const events = [];
    const storageLike = {
        getItem: (key) => values.get(key) ?? null,
        setItem: (key, value) => values.set(key, value),
    };
    applySkin('sketch', { root, app });
    assert.equal(root.dataset.skin, 'sketch');
    assert.equal(app.dataset.skin, 'sketch');
    assert.ok(root.classes.has('cn-skin-sketch'));
    assert.ok(!root.classes.has('cn-skin-soft'));
    const selected = setSkin('soft', {
        storageLike,
        root,
        app,
        eventTarget: { dispatchEvent: (event) => events.push(event) },
    });
    assert.equal(selected, 'soft');
    assert.equal(values.get(SKIN_STORAGE_KEY), 'soft');
    assert.equal(root.dataset.skin, 'soft');
    assert.equal(app.dataset.skin, 'soft');
    assert.equal(events.length, 1);
    assert.equal(events[0].detail.skin, 'soft');
    setSkin('sketch', { storageLike, root, app, eventTarget: null });
    setSkin('soft', { storageLike, root, app, eventTarget: null });
});

test('game strings interpolate named values without evaluating markup', () => {
    assert.ok(Object.isFrozen(GAME_STRINGS));
    const previous = tg('game.quota', { used: 4, limit: 100 });
    assert.match(previous, /4\/100/);
    assert.match(tg('game.campaignProgressValue', { earned: 24, max: 201, percent: 12 }), /24\/201 .*12%/);
    assert.equal(tg('game.levelAria', { id: 41, title: '<b>unsafe</b>', stars: 2, suffix: '' }).includes('<b>unsafe</b>'), true);
    assert.equal(tg('game.quota', { used: 4 }), tg('game.quota', { used: 4 }));
    assert.match(tg('game.quota', { used: 4 }), /\{limit\}/);
    setLocale('en');
    try {
        assert.equal(gameRankLabel('grandmaster'), 'Grandmaster');
        assert.equal(tg('game.run'), 'Run');
        assert.match(tg('game.quota', { used: 4, limit: 100 }), /Runs today 4\/100/);
    } finally {
        setLocale('vi');
    }
});

test('hint warning exposes the solution star cost before confirmation', () => {
    assert.deepEqual(HINT_TIERS, ['nudge', 'diagram', 'solution']);
    assert.match(hintWarning('nudge', 3), /không trừ sao/);
    assert.match(hintWarning('solution', 3), /tối đa 1 sao/);
    assert.match(hintWarning('solution', 1), /không làm giảm thêm sao/);
    setLocale('en');
    try {
        assert.match(hintWarning('solution', 3), /at most 1 star/);
    } finally {
        setLocale('vi');
    }
});
