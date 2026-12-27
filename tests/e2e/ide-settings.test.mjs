/**
 * Contract tests for `apps/web/src/domain/editor-settings.mjs` (plan F1, row
 * `Tùy chỉnh`). Clamp boundaries, storage isolation and layout round-trips are
 * asserted with exact values.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
    DEFAULTS,
    SETTINGS_CODES,
    SETTINGS_VERSION,
    FONT_SIZE_MIN,
    FONT_SIZE_MAX,
    TAB_SIZES,
    THEMES,
    PANEL_HEIGHT_MIN,
    PANEL_HEIGHT_MAX,
    FONT_FAMILIES,
    MAX_LAYOUT_TABS,
    normaliseSettings,
    resetSettings,
    saveSettings,
    loadSettings,
    clearSettings,
    settingsKey,
    layoutSnapshot,
    restoreLayout,
} from '../../apps/web/src/domain/editor-settings.mjs';

const OWNER_A = 'domain:public:user:42';
const OWNER_B = 'domain:public:user:43';

function makeAdapter(initial = {}) {
    const map = new Map(Object.entries(initial));
    return {
        map,
        getItem(key) {
            return map.has(key) ? map.get(key) : null;
        },
        setItem(key, value) {
            map.set(key, String(value));
        },
        removeItem(key) {
            map.delete(key);
        },
    };
}

function codesOf(result) {
    return result.issues.map((item) => item.code);
}

function codeOf(fn) {
    try {
        fn();
    } catch (error) {
        return { code: error.code, field: error.field };
    }
    return null;
}

test('defaults are frozen and reset returns the same baseline', () => {
    assert.deepEqual(DEFAULTS, {
        fontSize: 14,
        tabSize: 4,
        wordWrap: false,
        theme: 'light',
        panelHeight: 0.42,
        fontFamily: 'mono',
        restore: { tab: true, cursor: true, scroll: true },
    });
    assert.ok(Object.isFrozen(DEFAULTS) && Object.isFrozen(DEFAULTS.restore));
    const reset = resetSettings();
    assert.deepEqual(reset, DEFAULTS);
    assert.ok(Object.isFrozen(reset) && Object.isFrozen(reset.restore));
    assert.throws(() => {
        reset.fontSize = 20;
    }, TypeError);
});

test('font size clamps at 10 and 32 and rejects non-integers to the default', () => {
    assert.equal(FONT_SIZE_MIN, 10);
    assert.equal(FONT_SIZE_MAX, 32);
    const matrix = [
        [9, 10, 'CLAMPED_FONT_SIZE'],
        [33, 32, 'CLAMPED_FONT_SIZE'],
        [10, 10, null],
        [32, 32, null],
        [14, 14, null],
        [14.5, 14, 'INVALID_FONT_SIZE'],
        ['16', 16, null],
        ['33', 32, 'CLAMPED_FONT_SIZE'],
        ['abc', 14, 'INVALID_FONT_SIZE'],
        [null, 14, null],
    ];
    for (const [input, expected, code] of matrix) {
        const result = normaliseSettings({ fontSize: input });
        assert.equal(result.settings.fontSize, expected, `fontSize ${JSON.stringify(input)}`);
        if (code) assert.deepEqual(codesOf(result), [code], `issue for ${JSON.stringify(input)}`);
        else assert.deepEqual(codesOf(result), []);
    }
    assert.equal(normaliseSettings({ fontSize: 33 }).issues[0].fallback, 32);
});

test('tab size only accepts 2, 4 or 8; the other controls reject invalid values', () => {
    assert.deepEqual(TAB_SIZES, [2, 4, 8]);
    assert.deepEqual(THEMES, ['light', 'dark']);
    assert.deepEqual(FONT_FAMILIES, ['mono', 'plex-sans', 'system']);
    for (const size of [2, 4, 8, '8']) {
        const result = normaliseSettings({ tabSize: size });
        assert.equal(result.settings.tabSize, Number(size));
        assert.deepEqual(codesOf(result), []);
    }
    for (const size of [3, 16, 0, '4.5', null]) {
        if (size === null) continue;
        const result = normaliseSettings({ tabSize: size });
        assert.equal(result.settings.tabSize, 4);
        assert.deepEqual(codesOf(result), [SETTINGS_CODES.INVALID_TAB_SIZE]);
    }
    for (const [wordWrap, expected] of [
        [true, true],
        [false, false],
        ['true', true],
        ['1', true],
        ['0', false],
        ['yes', false],
    ]) {
        const result = normaliseSettings({ wordWrap });
        assert.equal(result.settings.wordWrap, expected);
        if (wordWrap === 'yes') assert.deepEqual(codesOf(result), [SETTINGS_CODES.INVALID_WORD_WRAP]);
    }
    assert.equal(normaliseSettings({ theme: 'dark' }).settings.theme, 'dark');
    assert.equal(normaliseSettings({ theme: 'sepia' }).settings.theme, 'light');
    assert.deepEqual(codesOf(normaliseSettings({ theme: 'sepia' })), [SETTINGS_CODES.INVALID_THEME]);
});

test('panel height clamps into 0.15–0.85 and a font family must be on the allowlist', () => {
    assert.equal(PANEL_HEIGHT_MIN, 0.15);
    assert.equal(PANEL_HEIGHT_MAX, 0.85);
    for (const [input, expected, code] of [
        [0, 0.15, 'CLAMPED_PANEL_HEIGHT'],
        [-1, 0.15, 'CLAMPED_PANEL_HEIGHT'],
        [1, 0.85, 'CLAMPED_PANEL_HEIGHT'],
        [0.86, 0.85, 'CLAMPED_PANEL_HEIGHT'],
        [0.5, 0.5, null],
        ['0.5', 0.5, null],
        [0.42, 0.42, null],
        ['abc', 0.42, 'INVALID_PANEL_HEIGHT'],
    ]) {
        const result = normaliseSettings({ panelHeight: input });
        assert.equal(result.settings.panelHeight, expected, `panelHeight ${JSON.stringify(input)}`);
        if (code) assert.deepEqual(codesOf(result), [code]);
    }
    for (const family of FONT_FAMILIES) {
        const result = normaliseSettings({ fontFamily: family });
        assert.equal(result.settings.fontFamily, family);
        assert.deepEqual(codesOf(result), []);
    }
    for (const family of ['Comic Sans', 'mono;background:url(x)', 1]) {
        const result = normaliseSettings({ fontFamily: family });
        assert.equal(result.settings.fontFamily, 'mono');
        assert.deepEqual(codesOf(result), [SETTINGS_CODES.INVALID_FONT_FAMILY]);
    }
});

test('restore flags accept legacy flat fields and reject a broken restore object', () => {
    const legacy = normaliseSettings({ restoreTab: false, restoreCursor: '0', restoreScroll: true });
    assert.deepEqual(legacy.settings.restore, { tab: false, cursor: false, scroll: true });
    assert.deepEqual(codesOf(legacy), []);

    const nested = normaliseSettings({ restore: { tab: false, cursor: '1', scroll: 0 } });
    assert.deepEqual(nested.settings.restore, { tab: false, cursor: true, scroll: false });
    assert.deepEqual(codesOf(nested), []);

    const broken = normaliseSettings({ restore: 'all' });
    assert.deepEqual(broken.settings.restore, { tab: true, cursor: true, scroll: true });
    assert.deepEqual(codesOf(broken), [SETTINGS_CODES.INVALID_RESTORE]);

    const nullInput = normaliseSettings(null);
    assert.deepEqual(nullInput.settings, DEFAULTS);
    assert.deepEqual(codesOf(nullInput), [SETTINGS_CODES.INVALID_SETTINGS]);
    assert.equal(nullInput.ok, false);
    assert.ok(Object.isFrozen(nullInput.settings) && Object.isFrozen(nullInput.issues));
});

test('settings are stored per account on the device and round-trip exactly', () => {
    assert.equal(SETTINGS_VERSION, 1);
    assert.equal(settingsKey(OWNER_A), 'codenavi:settings:1:domain%3Apublic%3Auser%3A42');
    const adapter = makeAdapter();
    const saved = saveSettings(adapter, OWNER_A, {
        fontSize: 18,
        tabSize: 2,
        wordWrap: true,
        theme: 'dark',
        panelHeight: 0.6,
        fontFamily: 'plex-sans',
        restore: { tab: true, cursor: true, scroll: false },
    });
    assert.equal(saved.ok, true);
    assert.equal(saved.key, settingsKey(OWNER_A));
    assert.deepEqual(saved.issues, []);

    const loaded = loadSettings(adapter, OWNER_A);
    assert.equal(loaded.source, 'stored');
    assert.deepEqual(loaded.settings, saved.settings);
    assert.deepEqual(loaded.settings.restore, { tab: true, cursor: true, scroll: false });

    // Another account on the same device reads its own (empty) record.
    const otherLoaded = loadSettings(adapter, OWNER_B);
    assert.equal(otherLoaded.source, 'defaults');
    assert.deepEqual(codesOf(otherLoaded), [SETTINGS_CODES.NOT_STORED]);
    assert.deepEqual(otherLoaded.settings, DEFAULTS);
    assert.equal(adapter.map.size, 1);

    saveSettings(adapter, OWNER_B, { fontSize: 11 });
    assert.equal(loadSettings(adapter, OWNER_B).settings.fontSize, 11);
    assert.equal(loadSettings(adapter, OWNER_A).settings.fontSize, 18);

    // Invalid fields are normalised on write and reported, not rejected silently.
    const clamped = saveSettings(adapter, OWNER_A, { fontSize: 99 });
    assert.equal(clamped.settings.fontSize, 32);
    assert.deepEqual(clamped.issues.map((item) => item.code), [SETTINGS_CODES.CLAMPED_FONT_SIZE]);
    assert.equal(loadSettings(adapter, OWNER_A).settings.fontSize, 32);
});

test('corrupted, legacy and unsupported-version records fall back with a reason and never throw', () => {
    const key = settingsKey(OWNER_A);
    const corrupted = makeAdapter({ [key]: '{"v":1,"settings":{bad' });
    const broken = loadSettings(corrupted, OWNER_A);
    assert.equal(broken.source, 'defaults');
    assert.deepEqual(broken.settings, DEFAULTS);
    assert.deepEqual(codesOf(broken), [SETTINGS_CODES.CORRUPTED_STORAGE]);

    const nullJson = makeAdapter({ [key]: 'null' });
    assert.deepEqual(codesOf(loadSettings(nullJson, OWNER_A)), [SETTINGS_CODES.CORRUPTED_STORAGE]);

    const missingSettings = makeAdapter({ [key]: '{"v":1,"settings":[]}' });
    assert.deepEqual(codesOf(loadSettings(missingSettings, OWNER_A)), [SETTINGS_CODES.CORRUPTED_STORAGE]);

    const empty = loadSettings(makeAdapter(), OWNER_A);
    assert.deepEqual(codesOf(empty), [SETTINGS_CODES.NOT_STORED]);

    const wrongVersion = makeAdapter({ [key]: '{"v":2,"settings":{"fontSize":20}}' });
    const versioned = loadSettings(wrongVersion, OWNER_A);
    assert.equal(versioned.source, 'defaults');
    assert.deepEqual(versioned.settings, DEFAULTS);
    assert.deepEqual(codesOf(versioned), [SETTINGS_CODES.SETTINGS_VERSION_UNSUPPORTED]);

    const stored = makeAdapter({ [key]: '{"v":1,"settings":{"fontSize":"16","theme":"dark"}}' });
    const read = loadSettings(stored, OWNER_A);
    assert.equal(read.source, 'stored');
    assert.equal(read.settings.fontSize, 16);
    assert.equal(read.settings.theme, 'dark');

    const legacy = makeAdapter({ [key]: '{"fontSize":"99","theme":"sepia","wordWrap":"true"}' });
    const legacyRead = loadSettings(legacy, OWNER_A);
    assert.equal(legacyRead.source, 'legacy');
    assert.equal(legacyRead.settings.fontSize, 32);
    assert.equal(legacyRead.settings.theme, 'light');
    assert.equal(legacyRead.settings.wordWrap, true);
    assert.deepEqual(codesOf(legacyRead), [
        SETTINGS_CODES.LEGACY_SETTINGS,
        SETTINGS_CODES.CLAMPED_FONT_SIZE,
        SETTINGS_CODES.INVALID_THEME,
    ]);

    // No adapter, or a throwing adapter, still returns usable defaults.
    const unavailable = loadSettings(null, OWNER_A);
    assert.deepEqual(codesOf(unavailable), [SETTINGS_CODES.STORAGE_UNAVAILABLE]);
    assert.deepEqual(unavailable.settings, DEFAULTS);
    const throwing = {
        getItem() {
            throw new Error('blocked');
        },
        setItem() {},
    };
    assert.deepEqual(codesOf(loadSettings(throwing, OWNER_A)), [SETTINGS_CODES.STORAGE_UNAVAILABLE]);
});

test('save refuses source, code, tokens and email before touching storage', () => {
    const adapter = makeAdapter();
    for (const [field, value] of [
        ['source', 'print(1)'],
        ['code', 'print(1)'],
        ['token', 'secret-token'],
        ['email', 'learner@example.com'],
        ['Email', 'LEARNER@example.com'],
    ]) {
        const failure = codeOf(() => saveSettings(adapter, OWNER_A, { fontSize: 14, [field]: value }));
        assert.equal(failure?.code, SETTINGS_CODES.FORBIDDEN_SETTING_FIELD);
        assert.equal(failure?.field, field);
        assert.equal(adapter.map.size, 0);
    }
    const nested = codeOf(() => saveSettings(adapter, OWNER_A, { restore: { token: 'x' } }));
    assert.equal(nested?.code, SETTINGS_CODES.FORBIDDEN_SETTING_FIELD);
    assert.equal(nested?.field, 'token');

    const quota = {
        getItem() {
            return null;
        },
        setItem() {
            throw new Error('quota exceeded');
        },
    };
    const failed = saveSettings(quota, OWNER_A, { fontSize: 16 });
    assert.equal(failed.ok, false);
    assert.equal(failed.code, SETTINGS_CODES.STORAGE_WRITE_FAILED);
    assert.equal(failed.settings.fontSize, 16);

    assert.equal(saveSettings(null, OWNER_A, { fontSize: 16 }).code, SETTINGS_CODES.STORAGE_UNAVAILABLE);
    assert.equal(codeOf(() => saveSettings(adapter, '', { fontSize: 16 }))?.code, SETTINGS_CODES.INVALID_OWNER);
});

test('clearSettings removes the record so the next load starts from defaults', () => {
    const adapter = makeAdapter();
    saveSettings(adapter, OWNER_A, { fontSize: 20, theme: 'dark' });
    const cleared = clearSettings(adapter, OWNER_A);
    assert.equal(cleared.ok, true);
    assert.equal(cleared.removed, true);
    assert.equal(adapter.map.size, 0);
    assert.deepEqual(codesOf(loadSettings(adapter, OWNER_A)), [SETTINGS_CODES.NOT_STORED]);
    assert.equal(clearSettings(null, OWNER_A).code, SETTINGS_CODES.STORAGE_UNAVAILABLE);
});

test('layout snapshot round-trips every tab cursor and scroll entry exactly', () => {
    const snapshot = layoutSnapshot({
        activeTab: 'statement',
        cursor: { line: 120, column: 7, offset: 4321 },
        cursorPerTab: {
            statement: { line: 120, column: 7, offset: 4321 },
            tests: { line: 9, column: 2, offset: 40 },
        },
        scrollPerTab: {
            statement: { top: 0, left: 0 },
            tests: { top: 42.5, left: 3 },
            result: { top: 999, left: 12 },
        },
    });
    assert.equal(snapshot.v, 1);
    assert.equal(snapshot.activeTab, 'statement');
    assert.deepEqual(snapshot.cursor, { line: 120, column: 7, offset: 4321 });
    const restored = restoreLayout(snapshot);
    assert.deepEqual(restored, snapshot);
    // Inactive tabs keep their exact positions, including floats.
    assert.equal(restored.scrollPerTab.tests.top, 42.5);
    assert.equal(restored.scrollPerTab.tests.left, 3);
    assert.equal(restored.scrollPerTab.result.top, 999);
    assert.equal(restored.cursorPerTab.tests.offset, 40);
    assert.ok(Object.isFrozen(restored.scrollPerTab) && Object.isFrozen(restored.scrollPerTab.tests));

    // A switch to another tab is itself a round-trippable snapshot.
    const switched = layoutSnapshot({
        activeTab: 'tests',
        cursor: restored.cursorPerTab.tests,
        cursorPerTab: restored.cursorPerTab,
        scrollPerTab: restored.scrollPerTab,
    });
    assert.deepEqual(switched.scrollPerTab, snapshot.scrollPerTab);
    assert.equal(switched.activeTab, 'tests');

    for (const bad of [
        { activeTab: '', cursor: { line: 1, column: 1, offset: 0 }, scrollPerTab: {} },
        { activeTab: 'x', cursor: { line: 1, column: 0, offset: 0 }, scrollPerTab: {} },
        { activeTab: 'x', cursor: { line: 0, column: 1, offset: 0 }, scrollPerTab: {} },
        { activeTab: 'x', cursor: { line: 1, column: 1, offset: -1 }, scrollPerTab: {} },
        { activeTab: 'x', cursor: { line: 1, column: 1, offset: 0 }, scrollPerTab: { x: { top: -1, left: 0 } } },
        { activeTab: 'x', cursor: { line: 1, column: 1, offset: 0 }, scrollPerTab: { x: { top: 1, left: Infinity } } },
    ]) {
        assert.equal(codeOf(() => layoutSnapshot(bad))?.code, SETTINGS_CODES.INVALID_LAYOUT);
    }
    const tooManyTabs = Object.fromEntries(
        Array.from({ length: MAX_LAYOUT_TABS + 1 }, (_, index) => [`tab-${index}`, { top: 0, left: 0 }]),
    );
    assert.equal(MAX_LAYOUT_TABS, 64);
    assert.equal(
        codeOf(() =>
            layoutSnapshot({ activeTab: 'tab-0', cursor: { line: 1, column: 1, offset: 0 }, scrollPerTab: tooManyTabs }),
        )?.code,
        SETTINGS_CODES.INVALID_LAYOUT,
    );
    assert.equal(codeOf(() => restoreLayout({ ...snapshot, v: 2 }))?.code, SETTINGS_CODES.INVALID_LAYOUT);
});
