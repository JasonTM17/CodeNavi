import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const {
    SKINS,
    SKIN_STORAGE_KEY,
    normalizeSkin,
    readStoredSkin,
    applySkin,
    setSkin,
} = await import('../../apps/web/src/core/ui/skin.mjs');
const {
    THEME_STORAGE_KEY,
    THEMES,
    normalizeTheme,
    resolveTheme,
    applyTheme,
} = await import('../../apps/web/src/core/ui/theme.mjs');
const { GAME_STRINGS, tg, gameRankLabel } = await import('../../apps/web/src/core/i18n/strings/game.mjs');
const { setLocale } = await import('../../apps/web/src/core/i18n/i18n.mjs');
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

const themeBootSource = readFileSync(resolve(import.meta.dirname, '../../apps/web/src/theme-boot.js'), 'utf8');

function runThemeBoot({ stored = {}, getItem, prefersDark = false, matchMediaThrows = false } = {}) {
    const classes = new Set();
    const root = {
        dataset: {},
        style: {},
        classList: {
            add(...names) {
                for (const name of names) classes.add(name);
            },
        },
    };
    const context = {
        localStorage: {
            getItem: getItem ?? ((key) => stored[key] ?? null),
        },
        window: {
            matchMedia(query) {
                if (matchMediaThrows) throw new Error('matchMedia blocked');
                return { matches: query === '(prefers-color-scheme: dark)' && prefersDark };
            },
        },
        document: { documentElement: root },
    };
    runInNewContext(themeBootSource, context, { filename: 'theme-boot.js' });
    return { root, classes };
}

test('theme-boot applies only validated theme and skin values before paint', () => {
    const darkSketch = runThemeBoot({ stored: { 'codenavi.theme': 'dark', 'codenavi.skin': 'sketch' } });
    assert.equal(darkSketch.root.dataset.theme, 'dark');
    assert.equal(darkSketch.root.dataset.skin, 'sketch');
    assert.equal(darkSketch.root.style.colorScheme, 'dark');
    assert.ok(darkSketch.classes.has('cn-theme-dark'));
    assert.ok(darkSketch.classes.has('cn-skin-sketch'));
    assert.ok(!darkSketch.classes.has('cn-theme-light'));
    assert.ok(!darkSketch.classes.has('cn-skin-soft'));

    const systemDark = runThemeBoot({ prefersDark: true });
    assert.equal(systemDark.root.dataset.theme, 'dark');
    assert.equal(systemDark.root.dataset.skin, 'soft');
    assert.ok(systemDark.classes.has('cn-theme-dark'));
    assert.ok(systemDark.classes.has('cn-skin-soft'));

    const invalid = runThemeBoot({ stored: { 'codenavi.theme': 'sepia', 'codenavi.skin': 'dark' } });
    assert.equal(invalid.root.dataset.theme, 'light');
    assert.equal(invalid.root.dataset.skin, 'soft');
    assert.equal(invalid.root.style.colorScheme, 'light');
    assert.ok(invalid.classes.has('cn-theme-light'));
    assert.ok(invalid.classes.has('cn-skin-soft'));
});

test('theme-boot fails soft when localStorage or matchMedia is blocked', () => {
    const blockedStorage = runThemeBoot({
        getItem() {
            throw new Error('storage blocked');
        },
        prefersDark: true,
    });
    assert.equal(blockedStorage.root.dataset.theme, 'dark');
    assert.equal(blockedStorage.root.dataset.skin, 'soft');

    const blockedMatchMedia = runThemeBoot({ matchMediaThrows: true });
    assert.equal(blockedMatchMedia.root.dataset.theme, 'light');
    assert.equal(blockedMatchMedia.root.dataset.skin, 'soft');
    assert.equal(blockedMatchMedia.root.style.colorScheme, 'light');
    assert.ok(blockedMatchMedia.classes.has('cn-theme-light'));
    assert.ok(blockedMatchMedia.classes.has('cn-skin-soft'));
});

test('theme core exports validated constants and normalizes values', () => {
    assert.equal(THEME_STORAGE_KEY, 'codenavi.theme');
    assert.deepEqual(THEMES, ['light', 'dark']);
    assert.equal(normalizeTheme('dark'), 'dark');
    assert.equal(normalizeTheme('light'), 'light');
    assert.equal(normalizeTheme('sepia'), null);
    assert.equal(normalizeTheme(null), null);
    assert.equal(normalizeTheme(undefined), null);
});

test('resolveTheme prefers valid stored theme, then prefers-color-scheme, and fails soft', () => {
    const storeOf = (value) => ({ getItem: (key) => (key === THEME_STORAGE_KEY ? value : null) });
    const media = (matches) => () => ({ matches });
    const blockedStorage = { getItem: () => { throw new Error('storage blocked'); } };
    const blockedMedia = () => { throw new Error('matchMedia blocked'); };

    assert.equal(resolveTheme({ storageLike: storeOf('dark'), matchMediaLike: media(false) }), 'dark');
    assert.equal(resolveTheme({ storageLike: storeOf('light'), matchMediaLike: media(true) }), 'light');
    assert.equal(resolveTheme({ storageLike: storeOf(null), matchMediaLike: media(true) }), 'dark');
    assert.equal(resolveTheme({ storageLike: storeOf(null), matchMediaLike: media(false) }), 'light');
    assert.equal(resolveTheme({ storageLike: storeOf('sepia'), matchMediaLike: media(true) }), 'dark');
    assert.equal(resolveTheme({ storageLike: storeOf('sepia'), matchMediaLike: media(false) }), 'light');
    assert.equal(resolveTheme({ storageLike: blockedStorage, matchMediaLike: media(true) }), 'dark');
    assert.equal(resolveTheme({ storageLike: blockedStorage, matchMediaLike: media(false) }), 'light');
    assert.equal(resolveTheme({ storageLike: storeOf(null), matchMediaLike: blockedMedia }), 'light');
    assert.equal(resolveTheme({ storageLike: storeOf('dark'), matchMediaLike: blockedMedia }), 'dark');
});

test('applyTheme updates app/root attributes, classes, color scheme, aria and monaco', () => {
    const makeTarget = () => {
        const classes = new Set();
        return {
            dataset: {},
            style: {},
            attrs: {},
            classes,
            classList: {
                toggle(name, force) {
                    if (force) classes.add(name);
                    else classes.delete(name);
                },
            },
            setAttribute(name, value) {
                this.attrs[name] = value;
            },
        };
    };
    const root = makeTarget();
    const app = makeTarget();
    const toggle = makeTarget();
    const doc = {
        documentElement: root,
        querySelector: (selector) => (selector === '#cn-theme' ? toggle : null),
    };
    const monacoCalls = [];
    const monaco = { editor: { setTheme: (name) => monacoCalls.push(name) } };

    assert.equal(applyTheme('dark', { app, root, monaco, document: doc }), 'dark');
    assert.equal(app.dataset.theme, 'dark');
    assert.equal(root.dataset.theme, 'dark');
    assert.ok(root.classes.has('cn-theme-dark'));
    assert.ok(!root.classes.has('cn-theme-light'));
    assert.equal(root.style.colorScheme, 'dark');
    assert.equal(toggle.attrs['aria-pressed'], 'true');
    assert.deepEqual(monacoCalls, ['vs-dark']);

    assert.equal(applyTheme('light', { app, root, monaco, document: doc }), 'light');
    assert.equal(app.dataset.theme, 'light');
    assert.equal(root.dataset.theme, 'light');
    assert.ok(root.classes.has('cn-theme-light'));
    assert.ok(!root.classes.has('cn-theme-dark'));
    assert.equal(root.style.colorScheme, 'light');
    assert.equal(toggle.attrs['aria-pressed'], 'false');
    assert.deepEqual(monacoCalls, ['vs-dark', 'vs']);

    // Invalid input and missing document/monaco fail soft to light.
    const bareRoot = makeTarget();
    assert.equal(applyTheme('sepia', { app: makeTarget(), root: bareRoot }), 'light');
    assert.equal(bareRoot.dataset.theme, 'light');
    assert.ok(bareRoot.classes.has('cn-theme-light'));
});

test('theme-boot and core theme resolution agree across cases', () => {
    const cases = [
        { stored: { 'codenavi.theme': 'dark' }, prefersDark: false },
        { stored: { 'codenavi.theme': 'light' }, prefersDark: true },
        { stored: { 'codenavi.theme': 'sepia' }, prefersDark: false },
        { stored: { 'codenavi.theme': 'sepia' }, prefersDark: true },
        { stored: {}, prefersDark: false },
        { stored: {}, prefersDark: true },
        { getItem: () => { throw new Error('storage blocked'); }, prefersDark: false },
        { getItem: () => { throw new Error('storage blocked'); }, prefersDark: true },
        { matchMediaThrows: true, prefersDark: true },
        { stored: { 'codenavi.theme': 'dark' }, matchMediaThrows: true },
    ];

    for (const testCase of cases) {
        const boot = runThemeBoot(testCase);
        const stored = testCase.stored ?? {};
        const storageLike = {
            getItem: testCase.getItem ?? ((key) => stored[key] ?? null),
        };
        const matchMediaLike = (query) => {
            if (testCase.matchMediaThrows) throw new Error('matchMedia blocked');
            return { matches: query === '(prefers-color-scheme: dark)' && Boolean(testCase.prefersDark) };
        };
        const core = resolveTheme({ storageLike, matchMediaLike });
        assert.equal(boot.root.dataset.theme, core, JSON.stringify(testCase));
        assert.equal(boot.root.style.colorScheme, core);
        assert.ok(boot.classes.has(core === 'dark' ? 'cn-theme-dark' : 'cn-theme-light'));
        assert.ok(!boot.classes.has(core === 'dark' ? 'cn-theme-light' : 'cn-theme-dark'));
    }
});
