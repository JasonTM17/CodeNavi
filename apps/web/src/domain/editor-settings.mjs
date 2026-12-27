/**
 * Pure contract for the IDE editor settings (plan F1, row `Tùy chỉnh`).
 *
 * The plan asks for font, font size, tab size, word wrap, theme, panel size,
 * and restoring the active tab, cursor and scroll position, saved per account
 * on this device, with a reset to defaults. This module owns that contract:
 *
 *  - `DEFAULTS` is a frozen baseline and `normaliseSettings` is total: it
 *    clamps numbers into the real bounds and rejects invalid values back to
 *    the default with a stable code, never throwing for caller data.
 *  - `fontSize` is bounded 10–32 (the current UI cap of 20 in
 *    `features/workspace/workspace-view.mjs:801-809` is narrower; see the
 *    phase report), `tabSize` only 2/4/8, `panelHeight` uses the same 0.15–0.85
 *    ratio bounds as `components/split-pane.mjs:23-24`, and `fontFamily` is
 *    an allowlist of the families the page actually ships
 *    (`styles/design-system/tokens/primitives.css:48` plus the IBM Plex /
 *    system stacks). An allowlist also blocks arbitrary CSS injection.
 *  - Storage is injected (`saveSettings` / `loadSettings` take a
 *    localStorage-like adapter, or the app's `storage` helper with
 *    `get`/`set`), scoped per account key on the device. A corrupted record,
 *    an unsupported version or a legacy flat shape falls back to defaults (or
 *    a normalised legacy read) with an explicit reason and never throws.
 *  - The contract check refuses to persist source, code, tokens or an email
 *    address: editor preferences are not a place to smuggle content out.
 *  - `layoutSnapshot` / `restoreLayout` preserve the active tab and every
 *    per-tab cursor/scroll entry exactly, including floats and tabs that are
 *    not active, so switching tabs cannot silently lose a position.
 *
 * No DOM, no clock, no global storage read: the caller passes both the adapter
 * and the owner key.
 */

/** Storage schema version written by `saveSettings`. */
export const SETTINGS_VERSION = 1;

/** Font size bounds (CSS pixels). */
export const FONT_SIZE_MIN = 10;
export const FONT_SIZE_MAX = 32;

/** Discrete tab widths the editor supports. */
export const TAB_SIZES = Object.freeze([2, 4, 8]);

/** Editor themes the design system has tokens for. */
export const THEMES = Object.freeze(['light', 'dark']);

/** Panel height fraction bounds, shared with `split-pane.mjs:23-24`. */
export const PANEL_HEIGHT_MIN = 0.15;
export const PANEL_HEIGHT_MAX = 0.85;

/**
 * Editor font stacks. `mono` is the shipped `--font-mono` stack
 * (primitives.css:48); `plex-sans` and `system` are the readable alternatives
 * the page already loads. Only ids are accepted, never raw CSS values.
 */
export const FONT_FAMILIES = Object.freeze(['mono', 'plex-sans', 'system']);

export const FONT_FAMILY_STACKS = Object.freeze({
    mono: '"JetBrains Mono", ui-monospace, Consolas, monospace',
    'plex-sans': '"IBM Plex Sans", system-ui, sans-serif',
    system: 'system-ui, sans-serif',
});

/** Maximum tabs one layout snapshot may remember. */
export const MAX_LAYOUT_TABS = 64;

/** Settings payload bound; the fields are scalars so 4 KiB is generous. */
const MAX_SETTINGS_BYTES = 4096;
const MAX_OWNER_BYTES = 200;
const MAX_TAB_ID_BYTES = 64;

export const SETTINGS_CODES = Object.freeze({
    INVALID_OWNER: 'INVALID_OWNER',
    INVALID_SETTINGS: 'INVALID_SETTINGS',
    INVALID_FONT_SIZE: 'INVALID_FONT_SIZE',
    CLAMPED_FONT_SIZE: 'CLAMPED_FONT_SIZE',
    INVALID_TAB_SIZE: 'INVALID_TAB_SIZE',
    INVALID_WORD_WRAP: 'INVALID_WORD_WRAP',
    INVALID_THEME: 'INVALID_THEME',
    INVALID_PANEL_HEIGHT: 'INVALID_PANEL_HEIGHT',
    CLAMPED_PANEL_HEIGHT: 'CLAMPED_PANEL_HEIGHT',
    INVALID_FONT_FAMILY: 'INVALID_FONT_FAMILY',
    INVALID_RESTORE: 'INVALID_RESTORE',
    FORBIDDEN_SETTING_FIELD: 'FORBIDDEN_SETTING_FIELD',
    SETTINGS_TOO_LARGE: 'SETTINGS_TOO_LARGE',
    NOT_STORED: 'NOT_STORED',
    CORRUPTED_STORAGE: 'CORRUPTED_STORAGE',
    SETTINGS_VERSION_UNSUPPORTED: 'SETTINGS_VERSION_UNSUPPORTED',
    LEGACY_SETTINGS: 'LEGACY_SETTINGS',
    STORAGE_UNAVAILABLE: 'STORAGE_UNAVAILABLE',
    STORAGE_WRITE_FAILED: 'STORAGE_WRITE_FAILED',
    INVALID_LAYOUT: 'INVALID_LAYOUT',
});

/**
 * A browser cannot smuggle these through editor preferences: the first four
 * are the explicit contract check, the rest are the same secret/content class.
 */
export const FORBIDDEN_SETTING_FIELDS = Object.freeze([
    'source',
    'code',
    'token',
    'email',
    'emailaddress',
    'custominput',
    'input',
    'expected',
    'password',
    'secret',
    'apikey',
    'access_token',
    'accesstoken',
    'refreshtoken',
    'sessiontoken',
    'csrf',
    'csrftoken',
]);

const utf8Encoder = new TextEncoder();

function fail(code, details = null) {
    const error = new Error(code);
    error.code = code;
    if (details) Object.assign(error, details);
    throw error;
}

function plain(value) {
    return (
        value !== null &&
        typeof value === 'object' &&
        !Array.isArray(value) &&
        [Object.prototype, null].includes(Object.getPrototypeOf(value))
    );
}

function utf8Bytes(text) {
    return utf8Encoder.encode(String(text)).length;
}

function deepFreeze(value) {
    if (Array.isArray(value)) {
        for (const item of value) deepFreeze(item);
        return Object.freeze(value);
    }
    if (plain(value)) {
        for (const child of Object.values(value)) deepFreeze(child);
        return Object.freeze(value);
    }
    return value;
}

function issue(code, field, value = null, fallback = null) {
    let echo = null;
    if (typeof value === 'string') echo = value.length <= 40 ? value : null;
    else if (typeof value === 'number' || typeof value === 'boolean') echo = value;
    return Object.freeze({ code, field, value: echo, fallback });
}

/** Frozen baseline. A caller can read it but never edit it. */
export const DEFAULTS = deepFreeze({
    fontSize: 14,
    tabSize: 4,
    wordWrap: false,
    theme: 'light',
    panelHeight: 0.42,
    fontFamily: 'mono',
    restore: { tab: true, cursor: true, scroll: true },
});

function freezeSettings(value) {
    return deepFreeze({
        fontSize: value.fontSize,
        tabSize: value.tabSize,
        wordWrap: value.wordWrap,
        theme: value.theme,
        panelHeight: value.panelHeight,
        fontFamily: value.fontFamily,
        restore: { tab: value.restore.tab, cursor: value.restore.cursor, scroll: value.restore.scroll },
    });
}

/** Legacy values were persisted via `String(value)`; accept their text form. */
function numberField(value) {
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (typeof value === 'string' && /^\d{1,6}(\.\d{1,6})?$/.test(value.trim())) return Number(value.trim());
    return null;
}

function booleanField(value) {
    if (typeof value === 'boolean') return value;
    if (value === 1 || value === '1' || value === 'true') return true;
    if (value === 0 || value === '0' || value === 'false') return false;
    return null;
}

function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
}

function normaliseRestore(input, issues) {
    const result = { tab: true, cursor: true, scroll: true };
    const legacy = {
        tab: input.restoreTab,
        cursor: input.restoreCursor,
        scroll: input.restoreScroll,
    };
    const source = plain(input.restore) ? input.restore : legacy;
    if (input.restore !== undefined && input.restore !== null && !plain(input.restore)) {
        issues.push(issue(SETTINGS_CODES.INVALID_RESTORE, 'restore', input.restore, true));
        return result;
    }
    if (!plain(input.restore) && !Object.values(legacy).some((value) => value !== undefined)) {
        return result;
    }
    for (const field of ['tab', 'cursor', 'scroll']) {
        const raw = source[field];
        if (raw === undefined) continue;
        const parsed = booleanField(raw);
        if (parsed === null) {
            issues.push(issue(SETTINGS_CODES.INVALID_RESTORE, `restore.${field}`, raw, true));
            continue;
        }
        result[field] = parsed;
    }
    return result;
}

/**
 * Clamp or reject every field back to a valid editor setting. Total function:
 * any shape produces a usable settings object plus stable issue codes.
 * Clamping is reported (`CLAMPED_*`) but keeps the nearest valid value;
 * rejection falls back to `DEFAULTS` and is reported with the field.
 */
export function normaliseSettings(input) {
    const issues = [];
    if (!plain(input)) {
        return {
            settings: freezeSettings(DEFAULTS),
            issues: Object.freeze([issue(SETTINGS_CODES.INVALID_SETTINGS, null, null, null)]),
            ok: false,
        };
    }
    let fontSize = DEFAULTS.fontSize;
    if (input.fontSize !== undefined && input.fontSize !== null) {
        const raw = numberField(input.fontSize);
        if (raw === null || !Number.isInteger(raw)) {
            issues.push(issue(SETTINGS_CODES.INVALID_FONT_SIZE, 'fontSize', input.fontSize, DEFAULTS.fontSize));
        } else {
            fontSize = clamp(raw, FONT_SIZE_MIN, FONT_SIZE_MAX);
            if (fontSize !== raw) {
                issues.push(issue(SETTINGS_CODES.CLAMPED_FONT_SIZE, 'fontSize', input.fontSize, fontSize));
            }
        }
    }
    let tabSize = DEFAULTS.tabSize;
    if (input.tabSize !== undefined && input.tabSize !== null) {
        const raw = numberField(input.tabSize);
        if (raw === null || !TAB_SIZES.includes(raw)) {
            issues.push(issue(SETTINGS_CODES.INVALID_TAB_SIZE, 'tabSize', input.tabSize, DEFAULTS.tabSize));
        } else {
            tabSize = raw;
        }
    }
    let wordWrap = DEFAULTS.wordWrap;
    if (input.wordWrap !== undefined && input.wordWrap !== null) {
        const raw = booleanField(input.wordWrap);
        if (raw === null) {
            issues.push(issue(SETTINGS_CODES.INVALID_WORD_WRAP, 'wordWrap', input.wordWrap, DEFAULTS.wordWrap));
        } else {
            wordWrap = raw;
        }
    }
    let theme = DEFAULTS.theme;
    if (input.theme !== undefined && input.theme !== null) {
        if (typeof input.theme !== 'string' || !THEMES.includes(input.theme.trim())) {
            issues.push(issue(SETTINGS_CODES.INVALID_THEME, 'theme', input.theme, DEFAULTS.theme));
        } else {
            theme = input.theme.trim();
        }
    }
    let panelHeight = DEFAULTS.panelHeight;
    if (input.panelHeight !== undefined && input.panelHeight !== null) {
        const raw = numberField(input.panelHeight);
        if (raw === null) {
            issues.push(
                issue(SETTINGS_CODES.INVALID_PANEL_HEIGHT, 'panelHeight', input.panelHeight, DEFAULTS.panelHeight),
            );
        } else {
            panelHeight = clamp(raw, PANEL_HEIGHT_MIN, PANEL_HEIGHT_MAX);
            if (panelHeight !== raw) {
                issues.push(
                    issue(SETTINGS_CODES.CLAMPED_PANEL_HEIGHT, 'panelHeight', input.panelHeight, panelHeight),
                );
            }
        }
    }
    let fontFamily = DEFAULTS.fontFamily;
    if (input.fontFamily !== undefined && input.fontFamily !== null) {
        if (typeof input.fontFamily !== 'string' || !FONT_FAMILIES.includes(input.fontFamily.trim())) {
            issues.push(
                issue(SETTINGS_CODES.INVALID_FONT_FAMILY, 'fontFamily', input.fontFamily, DEFAULTS.fontFamily),
            );
        } else {
            fontFamily = input.fontFamily.trim();
        }
    }
    const restore = normaliseRestore(input, issues);
    const settings = freezeSettings({ fontSize, tabSize, wordWrap, theme, panelHeight, fontFamily, restore });
    return {
        settings,
        issues: Object.freeze(issues),
        ok: issues.length === 0,
    };
}

/** A fresh frozen default settings object; callers reset the editor with this. */
export function resetSettings() {
    return freezeSettings(DEFAULTS);
}

function ownerOf(ownerKey) {
    if (typeof ownerKey !== 'string') return null;
    const value = ownerKey.trim();
    if (!value || utf8Bytes(value) > MAX_OWNER_BYTES) return null;
    return value;
}

/** Device-local storage key for one account. */
export function settingsKey(ownerKey) {
    const owner = ownerOf(ownerKey);
    if (!owner) fail(SETTINGS_CODES.INVALID_OWNER);
    return `codenavi:settings:${SETTINGS_VERSION}:${encodeURIComponent(owner)}`;
}

function readFn(adapter) {
    if (!adapter || typeof adapter !== 'object') return null;
    if (typeof adapter.getItem === 'function') return (key) => adapter.getItem(key);
    if (typeof adapter.get === 'function') return (key) => adapter.get(key);
    return null;
}

function writeFn(adapter) {
    if (!adapter || typeof adapter !== 'object') return null;
    if (typeof adapter.setItem === 'function') return (key, value) => adapter.setItem(key, value);
    if (typeof adapter.set === 'function') return (key, value) => adapter.set(key, value);
    return null;
}

function removeFn(adapter) {
    if (!adapter || typeof adapter !== 'object') return null;
    if (typeof adapter.removeItem === 'function') return (key) => adapter.removeItem(key);
    return null;
}

function assertNoForbiddenField(value, depth = 0) {
    if (depth > 4 || !plain(value)) return;
    for (const [key, child] of Object.entries(value)) {
        if (FORBIDDEN_SETTING_FIELDS.includes(key.toLowerCase())) {
            fail(SETTINGS_CODES.FORBIDDEN_SETTING_FIELD, { field: key });
        }
        assertNoForbiddenField(child, depth + 1);
    }
}

/**
 * Persist normalised settings under one account key on this device. The
 * contract check refuses source/code/token/email fields before any write;
 * storage failures (quota, blocked storage) return `ok: false` instead of
 * throwing, so the editor keeps working with the in-memory value.
 */
export function saveSettings(adapter, ownerKey, settings) {
    const key = settingsKey(ownerKey);
    if (!plain(settings)) fail(SETTINGS_CODES.INVALID_SETTINGS);
    assertNoForbiddenField(settings);
    const normalised = normaliseSettings(settings);
    const payload = JSON.stringify({ v: SETTINGS_VERSION, settings: normalised.settings });
    const bytes = utf8Bytes(payload);
    if (bytes > MAX_SETTINGS_BYTES) {
        fail(SETTINGS_CODES.SETTINGS_TOO_LARGE, { bytes, limit: MAX_SETTINGS_BYTES });
    }
    const write = writeFn(adapter);
    if (!write) {
        return { ok: false, code: SETTINGS_CODES.STORAGE_UNAVAILABLE, key, settings: normalised.settings, issues: normalised.issues };
    }
    try {
        write(key, payload);
    } catch {
        return { ok: false, code: SETTINGS_CODES.STORAGE_WRITE_FAILED, key, settings: normalised.settings, issues: normalised.issues };
    }
    return { ok: true, code: null, key, settings: normalised.settings, issues: normalised.issues };
}

function defaultsResult(key, code, extra = []) {
    return {
        settings: freezeSettings(DEFAULTS),
        source: 'defaults',
        issues: Object.freeze([issue(code, null, null, null), ...extra]),
        key,
    };
}

/**
 * Read settings for one account on this device. Total function: missing,
 * corrupted, versionless and unsupported-version records all return usable
 * settings and an explicit reason; nothing throws for stored data.
 */
export function loadSettings(adapter, ownerKey) {
    const owner = ownerOf(ownerKey);
    if (!owner) return defaultsResult(null, SETTINGS_CODES.INVALID_OWNER);
    const key = `codenavi:settings:${SETTINGS_VERSION}:${encodeURIComponent(owner)}`;
    const read = readFn(adapter);
    if (!read) return defaultsResult(key, SETTINGS_CODES.STORAGE_UNAVAILABLE);
    let raw;
    try {
        raw = read(key);
    } catch {
        return defaultsResult(key, SETTINGS_CODES.STORAGE_UNAVAILABLE);
    }
    if (raw === null || raw === undefined || raw === '') return defaultsResult(key, SETTINGS_CODES.NOT_STORED);
    let parsed;
    try {
        parsed = JSON.parse(String(raw));
    } catch {
        return defaultsResult(key, SETTINGS_CODES.CORRUPTED_STORAGE);
    }
    if (!plain(parsed)) return defaultsResult(key, SETTINGS_CODES.CORRUPTED_STORAGE);
    if (Object.hasOwn(parsed, 'v')) {
        if (parsed.v !== SETTINGS_VERSION) {
            return defaultsResult(key, SETTINGS_CODES.SETTINGS_VERSION_UNSUPPORTED);
        }
        if (!plain(parsed.settings)) return defaultsResult(key, SETTINGS_CODES.CORRUPTED_STORAGE);
        const normalised = normaliseSettings(parsed.settings);
        return { settings: normalised.settings, source: 'stored', issues: normalised.issues, key };
    }
    // Legacy read: an unwrapped flat object, or a versionless wrapper. It is
    // normalised with the same clamps and never written back over the record.
    const legacyInput = plain(parsed.settings) ? parsed.settings : parsed;
    const normalised = normaliseSettings(legacyInput);
    return {
        settings: normalised.settings,
        source: 'legacy',
        issues: Object.freeze([issue(SETTINGS_CODES.LEGACY_SETTINGS, null, null, null), ...normalised.issues]),
        key,
    };
}

/** Remove the stored record for one account. Missing removal support is explicit. */
export function clearSettings(adapter, ownerKey) {
    const owner = ownerOf(ownerKey);
    if (!owner) return { ok: false, code: SETTINGS_CODES.INVALID_OWNER, key: null, removed: false };
    const key = `codenavi:settings:${SETTINGS_VERSION}:${encodeURIComponent(owner)}`;
    const remove = removeFn(adapter);
    if (!remove) return { ok: false, code: SETTINGS_CODES.STORAGE_UNAVAILABLE, key, removed: false };
    try {
        remove(key);
        return { ok: true, code: null, key, removed: true };
    } catch {
        return { ok: false, code: SETTINGS_CODES.STORAGE_WRITE_FAILED, key, removed: false };
    }
}

function tabIdOf(value, field) {
    if (typeof value !== 'string') fail(SETTINGS_CODES.INVALID_LAYOUT, { field });
    const id = value.trim();
    if (!id || utf8Bytes(id) > MAX_TAB_ID_BYTES) fail(SETTINGS_CODES.INVALID_LAYOUT, { field });
    return id;
}

function cursorOf(value, field) {
    if (!plain(value)) fail(SETTINGS_CODES.INVALID_LAYOUT, { field });
    const { line, column, offset } = value;
    if (!Number.isSafeInteger(line) || line < 1) fail(SETTINGS_CODES.INVALID_LAYOUT, { field: `${field}.line` });
    if (!Number.isSafeInteger(column) || column < 1) {
        fail(SETTINGS_CODES.INVALID_LAYOUT, { field: `${field}.column` });
    }
    if (!Number.isSafeInteger(offset) || offset < 0) fail(SETTINGS_CODES.INVALID_LAYOUT, { field: `${field}.offset` });
    return Object.freeze({ line, column, offset });
}

function scrollOf(value, field) {
    if (!plain(value)) fail(SETTINGS_CODES.INVALID_LAYOUT, { field });
    const { top, left } = value;
    if (typeof top !== 'number' || !Number.isFinite(top) || top < 0) {
        fail(SETTINGS_CODES.INVALID_LAYOUT, { field: `${field}.top` });
    }
    if (typeof left !== 'number' || !Number.isFinite(left) || left < 0) {
        fail(SETTINGS_CODES.INVALID_LAYOUT, { field: `${field}.left` });
    }
    return Object.freeze({ top, left });
}

function tabMapOf(value, field, entryOf) {
    if (value === undefined || value === null) return Object.freeze({});
    if (!plain(value)) fail(SETTINGS_CODES.INVALID_LAYOUT, { field });
    const ids = Object.keys(value);
    if (ids.length > MAX_LAYOUT_TABS) {
        fail(SETTINGS_CODES.INVALID_LAYOUT, { field, limit: MAX_LAYOUT_TABS });
    }
    const result = {};
    for (const id of ids) {
        const key = tabIdOf(id, `${field}.key`);
        result[key] = entryOf(value[id], `${field}.${key}`);
    }
    return Object.freeze(result);
}

/**
 * Capture the editor layout: the active tab, the current cursor, and one
 * cursor/scroll pair per tab (including tabs that are not active now). Every
 * value is copied and frozen, floats are kept exactly, and no tab entry is
 * dropped, so switching tabs later restores the same positions.
 */
export function layoutSnapshot({ activeTab, cursor, scrollPerTab, cursorPerTab = null } = {}) {
    const tab = tabIdOf(activeTab, 'activeTab');
    return Object.freeze({
        v: 1,
        activeTab: tab,
        cursor: cursorOf(cursor, 'cursor'),
        cursorPerTab: tabMapOf(cursorPerTab, 'cursorPerTab', cursorOf),
        scrollPerTab: tabMapOf(scrollPerTab, 'scrollPerTab', scrollOf),
    });
}

/** Read a stored layout snapshot back without dropping any per-tab entry. */
export function restoreLayout(snapshot) {
    if (!plain(snapshot) || snapshot.v !== 1) fail(SETTINGS_CODES.INVALID_LAYOUT);
    return layoutSnapshot({
        activeTab: snapshot.activeTab,
        cursor: snapshot.cursor,
        cursorPerTab: snapshot.cursorPerTab,
        scrollPerTab: snapshot.scrollPerTab,
    });
}
