/**
 * Regression tests for the two live workspace IDE adapters (phase 2, BUG-UI-02):
 *  - features/workspace/workspace-prefs-panel.mjs  (editor-settings <-> popover)
 *  - features/workspace/workspace-history-panel.mjs (ide-history <-> popover)
 *
 * The adapters are DOM-owning, so they run against a fake `document` (same
 * harness shape as tests/web/ide-popovers.test.mjs) plus a fake storage adapter,
 * fake Monaco/model/gutter/textarea and the real domain modules.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { HISTORY_CODES, recordAutosave } from '../../apps/web/src/domain/ide-history.mjs';

const PREFS_URL = new URL('../../apps/web/src/features/workspace/workspace-prefs-panel.mjs', import.meta.url);
const HISTORY_URL = new URL('../../apps/web/src/features/workspace/workspace-history-panel.mjs', import.meta.url);
const { createWorkspacePrefsPanel } = await import(PREFS_URL.href);
const { createWorkspaceHistoryPanel } = await import(HISTORY_URL.href);

const MONO_STACK = '"JetBrains Mono", ui-monospace, Consolas, monospace';
const SETTINGS_KEY = 'codenavi:settings:1:guest';

function createFakeDocument() {
    const viewport = { active: null };
    class FakeNode {
        constructor(tagName) {
            this.tagName = String(tagName).toUpperCase();
            this.children = [];
            this.parentNode = null;
            this.attributes = new Map();
            this.listeners = new Map();
            this._classes = new Set();
            this._text = '';
            this.value = '';
            this.disabled = false;
            this.hidden = false;
            this.title = '';
            this.id = '';
            this.type = '';
            this.tabIndex = 0;
        }
        get className() {
            return [...this._classes].join(' ');
        }
        set className(value) {
            this._classes = new Set(String(value ?? '').split(/\s+/).filter(Boolean));
        }
        get textContent() {
            return this._text;
        }
        set textContent(value) {
            this._text = String(value ?? '');
            this.children = [];
        }
        get classList() {
            const classes = this._classes;
            return {
                add: (...names) => names.forEach((name) => classes.add(name)),
                remove: (...names) => names.forEach((name) => classes.delete(name)),
                contains: (name) => classes.has(name),
                toggle: (name, force) => {
                    const on = force === undefined ? !classes.has(name) : Boolean(force);
                    if (on) classes.add(name);
                    else classes.delete(name);
                    return on;
                },
            };
        }
        setAttribute(name, value) {
            this.attributes.set(String(name), String(value));
            if (name === 'id') this.id = String(value);
        }
        getAttribute(name) {
            const key = String(name);
            return this.attributes.has(key) ? this.attributes.get(key) : null;
        }
        removeAttribute(name) {
            this.attributes.delete(String(name));
        }
        append(...nodes) {
            for (const node of nodes) {
                if (!node) continue;
                node.parentNode = this;
                this.children.push(node);
            }
        }
        replaceChildren(...nodes) {
            this.children = [];
            this._text = '';
            this.append(...nodes);
        }
        remove() {
            if (!this.parentNode) return;
            this.parentNode.children = this.parentNode.children.filter((child) => child !== this);
            this.parentNode = null;
        }
        contains(node) {
            let current = node;
            while (current) {
                if (current === this) return true;
                current = current.parentNode;
            }
            return false;
        }
        focus() {
            viewport.active = this;
        }
        addEventListener(type, handler) {
            if (!this.listeners.has(type)) this.listeners.set(type, []);
            this.listeners.get(type).push(handler);
        }
        removeEventListener(type, handler) {
            const list = this.listeners.get(type);
            if (list) this.listeners.set(type, list.filter((fn) => fn !== handler));
        }
        dispatchEvent(event) {
            const ev = Object.assign({ defaultPrevented: false }, event);
            if (!ev.target) ev.target = this;
            if (typeof ev.preventDefault !== 'function') {
                ev.preventDefault = () => {
                    ev.defaultPrevented = true;
                };
            }
            let node = this;
            while (node) {
                for (const fn of node.listeners.get(ev.type) || []) fn(ev);
                node = node.parentNode;
            }
            return !ev.defaultPrevented;
        }
        click() {
            this.dispatchEvent({ type: 'click' });
        }
    }
    const body = new FakeNode('body');
    viewport.active = body;
    const document = { body, createElement: (tag) => new FakeNode(tag) };
    Object.defineProperty(document, 'activeElement', { get: () => viewport.active, enumerable: true });
    return document;
}

function withFakeDom(run) {
    const previousDocument = globalThis.document;
    globalThis.document = createFakeDocument();
    try {
        return run(globalThis.document);
    } finally {
        if (previousDocument === undefined) delete globalThis.document;
        else globalThis.document = previousDocument;
    }
}

function createFakeStorage(seed = {}) {
    const map = new Map(Object.entries(seed));
    const writes = [];
    return {
        map,
        writes,
        get: (key) => (map.has(key) ? map.get(key) : null),
        set: (key, value) => {
            map.set(key, String(value));
            writes.push({ key, value: String(value) });
        },
        remove: (key) => map.delete(key),
    };
}

function createFakeTextarea(value = '') {
    const style = {
        values: {},
        fontSize: '',
        fontFamily: '',
        setProperty(name, next) {
            this.values[String(name)] = String(next);
        },
    };
    return { value, style };
}

function walk(node, visit) {
    visit(node);
    for (const child of node.children) walk(child, visit);
}

function findAll(root, predicate) {
    const out = [];
    walk(root, (node) => {
        if (predicate(node)) out.push(node);
    });
    return out;
}

function byAttr(root, name, value) {
    return findAll(root, (node) => node.getAttribute(name) === String(value));
}

function one(root, predicate, label = 'node') {
    const found = findAll(root, predicate);
    assert.equal(found.length, 1, `expected exactly one ${label}, found ${found.length}`);
    return found[0];
}

function textOf(node) {
    let text = node.textContent;
    for (const child of node.children) text += textOf(child);
    return text;
}

function lastState(states) {
    return states[states.length - 1];
}

function spyViews() {
    const calls = { updateOptions: [], modelTabSize: [], gutterFont: [] };
    const monaco = {
        monaco: { editor: {} },
        instance: {
            updateOptions(options) {
                calls.updateOptions.push(options);
            },
            getModel() {
                return {
                    updateOptions(options) {
                        calls.modelTabSize.push(options.tabSize);
                    },
                };
            },
        },
    };
    const gutter = {
        setFontSize(px) {
            calls.gutterFont.push(px);
        },
    };
    return { calls, monaco, gutter };
}

test('prefs load the injected settings, open from the trigger, and expose the full contract', () =>
    withFakeDom((document) => {
        const storage = createFakeStorage();
        const textarea = createFakeTextarea();
        const prefs = createWorkspacePrefsPanel({
            storage,
            ownerKey: 'guest',
            settings: {
                fontSize: 14,
                tabSize: 8,
                fontFamily: 'plex-sans',
                theme: 'light',
                panelHeight: 0.6,
                wordWrap: true,
                minimap: true,
                zen: false,
            },
            getTextarea: () => textarea,
        });
        const current = prefs.current();
        assert.equal(current.fontSize, 14);
        assert.equal(current.tabSize, 8);
        assert.equal(current.fontFamily, 'plex-sans');
        assert.equal(current.minimap, true, 'extra caller keys survive the domain merge');
        assert.equal(prefs.trigger.classList.contains('cn-button'), true);
        assert.equal(prefs.trigger.classList.contains('small'), true);
        assert.equal(prefs.trigger.getAttribute('aria-label'), 'Cài đặt trình soạn thảo');
        assert.equal(prefs.trigger.getAttribute('aria-controls'), prefs.popover.panel.id);
        prefs.trigger.click();
        assert.equal(prefs.popover.isOpen(), true);
        assert.equal(prefs.element.getAttribute('data-role'), 'editor-settings-popover');
        assert.equal(document.activeElement !== null, true);
        prefs.dispose();
    }));

test('prefs change persists the whole settings object and applies Monaco once per change', () =>
    withFakeDom(() => {
        const storage = createFakeStorage();
        const textarea = createFakeTextarea();
        const { calls, monaco, gutter } = spyViews();
        const prefs = createWorkspacePrefsPanel({
            storage,
            ownerKey: 'guest',
            settings: {
                fontSize: 14,
                tabSize: 8,
                fontFamily: 'mono',
                theme: 'light',
                panelHeight: 0.6,
                wordWrap: true,
                minimap: true,
                zen: false,
            },
            getMonacoRef: () => monaco,
            getEditorGutter: () => gutter,
            getTextarea: () => textarea,
        });
        assert.equal(calls.updateOptions.length, 1, 'initial applyAll runs once');
        prefs.trigger.click();
        const fontInput = one(prefs.element, (node) => node.tagName === 'INPUT', 'font size input');
        const before = calls.updateOptions.length;
        const beforeGutter = calls.gutterFont.length;

        fontInput.value = '18';
        fontInput.dispatchEvent({ type: 'change' });
        assert.equal(calls.updateOptions.length, before + 1, 'applyAll exactly once per change');
        assert.equal(calls.updateOptions.at(-1).fontSize, 18);
        assert.equal(calls.gutterFont.length, beforeGutter + 1);
        assert.equal(calls.gutterFont.at(-1), 18);
        assert.equal(calls.modelTabSize.at(-1), 8, 'model keeps the stored tab size');

        assert.equal(storage.writes.length, 1, 'one persistence write');
        const payload = JSON.parse(storage.writes[0].value);
        assert.equal(storage.writes[0].key, SETTINGS_KEY);
        assert.equal(payload.v, 1);
        assert.equal(payload.settings.fontSize, 18);
        assert.equal(payload.settings.tabSize, 8, 'a partial write would reset this to 4');
        assert.equal(payload.settings.fontFamily, 'mono');
        assert.equal(payload.settings.theme, 'light');
        assert.equal(payload.settings.wordWrap, true);
        assert.equal(payload.settings.panelHeight, 0.6);
        assert.equal(prefs.current().minimap, true, 'in-memory merge keeps UI extras');
        assert.equal(prefs.current().fontSize, 18);

        byAttr(prefs.element, 'data-tab-size', 2)[0].click();
        assert.equal(calls.modelTabSize.at(-1), 2);
        assert.equal(storage.writes.length, 2);
        assert.equal(JSON.parse(storage.writes[1].value).settings.tabSize, 2);
    }));

test('prefs reject a hostile stored font family and never offer it as an option', () =>
    withFakeDom(() => {
        const hostile = '"><img src=x onerror=alert(1)>';
        const storage = createFakeStorage();
        const prefs = createWorkspacePrefsPanel({
            storage,
            ownerKey: 'guest',
            settings: { fontSize: 14, tabSize: 4, fontFamily: hostile, secretExtra: 'kept' },
            getTextarea: () => createFakeTextarea(),
        });
        assert.equal(prefs.current().fontFamily, 'mono', 'domain default replaces the hostile id');
        prefs.trigger.click();
        const select = one(prefs.element, (node) => node.tagName === 'SELECT', 'font select');
        const options = findAll(select, (node) => node.tagName === 'OPTION').map((option) => option.value);
        assert.deepEqual(options, ['mono', 'plex-sans', 'system']);
        assert.equal(options.includes(hostile), false);
        assert.equal(select.value, 'mono');
        assert.equal(storage.writes.length, 0, 'loading never persists');
    }));

test('prefs apply tabSize and font to the fallback textarea when there is no Monaco', () =>
    withFakeDom(() => {
        const storage = createFakeStorage();
        const textarea = createFakeTextarea('code');
        const prefs = createWorkspacePrefsPanel({
            storage,
            ownerKey: 'guest',
            settings: { fontSize: 14, tabSize: 8, fontFamily: 'plex-sans' },
            getMonacoRef: () => null,
            getEditorGutter: () => null,
            getTextarea: () => textarea,
        });
        assert.equal(textarea.style.fontSize, '14px');
        assert.equal(textarea.style.values['tab-size'], '8');
        prefs.trigger.click();
        byAttr(prefs.element, 'data-tab-size', 4)[0].click();
        assert.equal(textarea.style.values['tab-size'], '4');
        const inc = byAttr(prefs.element, 'data-action', 'editor-prefs-font-inc')[0];
        inc.click();
        assert.equal(textarea.style.fontSize, '15px');
        assert.equal(storage.writes.length, 2);
        assert.equal(JSON.parse(storage.writes[1].value).settings.tabSize, 4);
    }));

test('prefs load settings from the injected storage adapter when settings is null', () =>
    withFakeDom(() => {
        const storage = createFakeStorage({
            [SETTINGS_KEY]: JSON.stringify({
                v: 1,
                settings: { fontSize: 19, tabSize: 2, fontFamily: 'system', theme: 'dark', panelHeight: 0.5 },
            }),
        });
        const prefs = createWorkspacePrefsPanel({
            storage,
            ownerKey: 'guest',
            settings: null,
            getTextarea: () => createFakeTextarea(),
        });
        assert.equal(prefs.current().fontSize, 19);
        assert.equal(prefs.current().tabSize, 2);
        assert.equal(prefs.current().fontFamily, 'system');
        prefs.trigger.click();
        const fontInput = one(prefs.element, (node) => node.tagName === 'INPUT', 'font size input');
        assert.equal(fontInput.value, '19');
        assert.equal(byAttr(prefs.element, 'data-tab-size', 2)[0].getAttribute('aria-pressed'), 'true');
    }));

test('history noteEdit records one autosave, no-ops identical source, and refresh exposes real bytes/clock', () =>
    withFakeDom(() => {
        const scope = { problemId: 7, revisionId: 'r1', runtimeId: 'python' };
        let clock = 1000;
        const source = 'print(1)';
        const panel = createWorkspaceHistoryPanel({
            owner: 'guest',
            scope,
            getSource: () => source,
            getStatus: () => 'local',
            now: () => (clock += 1000),
        });
        const states = [];
        const originalRefresh = panel.popover.refresh;
        panel.popover.refresh = (state) => {
            states.push(state);
            return originalRefresh.call(panel.popover, state);
        };

        panel.noteEdit({ source });
        panel.refresh();
        const historyBefore = panel.getHistory();
        const first = historyBefore.entries;
        assert.equal(first.length, 1);
        assert.equal(first[0].layer, 'autosave');
        assert.equal(first[0].createdAt, 2000);
        assert.equal(first[0].bytes, 8);
        assert.equal(lastState(states).status, 'local');
        assert.deepEqual(lastState(states).versions[0], {
            id: first[0].id,
            layer: 'autosave',
            at: first[0].createdAt,
            runtime: 'python',
            bytes: first[0].bytes,
        });

        panel.noteEdit({ source });
        assert.equal(panel.getHistory().entries.length, 1, 'identical source is a domain no-op');
        assert.equal(panel.getHistory(), historyBefore, 'history value is kept');

        panel.noteEdit({ source: `${source}\nprint(2)` });
        assert.equal(panel.getHistory().entries.length, 2);
        panel.refresh();
        assert.equal(lastState(states).versions.length, 2);
        assert.equal(lastState(states).versions[0].bytes, 17);
    }));

test('history noteSubmitted adds the immutable submitted layer with the real record binding', () =>
    withFakeDom(() => {
        const panel = createWorkspaceHistoryPanel({
            owner: 'guest',
            scope: { problemId: 7, revisionId: 'r1', runtimeId: 'python' },
            now: () => 5000,
        });
        panel.noteSubmitted({ source: 'print(9)', recordId: 'rec-1', generation: 3 });
        const entries = panel.getHistory().entries;
        assert.equal(entries.length, 1);
        assert.equal(entries[0].layer, 'submitted');
        assert.equal(entries[0].recordId, 'rec-1');
        assert.equal(entries[0].generation, 3);
        assert.equal(entries[0].createdAt, 5000);
        panel.refresh();
        const states = [];
        const originalRefresh = panel.popover.refresh;
        panel.popover.refresh = (state) => {
            states.push(state);
            return originalRefresh.call(panel.popover, state);
        };
        panel.refresh();
        assert.deepEqual(lastState(states).versions[0], {
            id: entries[0].id,
            layer: 'submitted',
            at: 5000,
            runtime: 'python',
            bytes: 8,
        });
        assert.equal(panel.getHistory().entries, entries, 'refresh never mutates history');
    }));

test('history checkpoint is created through the popover with the given name and real clock', () =>
    withFakeDom(() => {
        let clock = 0;
        const panel = createWorkspaceHistoryPanel({
            owner: 'guest',
            scope: { problemId: 7, revisionId: 'r1', runtimeId: 'python' },
            getSource: () => 'def solve():\n    pass',
            now: () => (clock += 100),
        });
        panel.refresh();
        const input = one(panel.element, (node) => node.tagName === 'INPUT', 'checkpoint input');
        input.value = 'stable draft';
        input.dispatchEvent({ type: 'input' });
        const create = byAttr(panel.element, 'data-action', 'history-checkpoint')[0];
        assert.equal(create.disabled, false);
        create.click();
        const entries = panel.getHistory().entries;
        assert.equal(entries.length, 1);
        assert.equal(entries[0].layer, 'manual');
        assert.equal(entries[0].name, 'stable draft');
        assert.equal(entries[0].createdAt, 100);
        assert.equal(entries[0].bytes, 21);
    }));

test('history diff maps real diffVersions output into add/del/ctx rows', () =>
    withFakeDom(() => {
        const current = 'a\nb\nc';
        const snapshot = 'a\nX\nc';
        const panel = createWorkspaceHistoryPanel({
            owner: 'guest',
            scope: { problemId: 7, revisionId: 'r1', runtimeId: 'python' },
            getSource: () => current,
            now: () => 2000,
        });
        panel.noteEdit({ source: snapshot });
        panel.refresh();
        byAttr(panel.element, 'data-action', 'history-diff')[0].click();
        const host = one(panel.element, (node) => node.getAttribute('data-role') === 'diff', 'diff host');
        const rows = findAll(host, (node) => node.getAttribute('data-kind') !== null);
        assert.deepEqual(
            rows.map((row) => [row.getAttribute('data-kind'), row.textContent]),
            [['ctx', 'a'], ['del', 'b'], ['add', 'X'], ['ctx', 'c']],
        );
    }));

test('history restore forwards the exact entry and source without mutating the snapshot list', () =>
    withFakeDom(() => {
        const restored = [];
        const panel = createWorkspaceHistoryPanel({
            owner: 'guest',
            scope: { problemId: 7, revisionId: 'r1', runtimeId: 'python' },
            getSource: () => 'newer code',
            onRestore: (source, entry) => restored.push({ source, entry }),
            now: () => 3000,
        });
        panel.noteEdit({ source: 'older code' });
        panel.refresh();
        const entriesBefore = panel.getHistory().entries;
        const rowCount = panel.element.children.length;
        const restore = byAttr(panel.element, 'data-action', 'history-restore')[0];
        restore.click();
        assert.equal(restored.length, 1);
        assert.equal(restored[0].source, 'older code');
        assert.equal(restored[0].entry, entriesBefore[0], 'the caller receives the frozen entry');
        assert.equal(panel.getHistory().entries, entriesBefore, 'restore never rewrites history');
        assert.equal(panel.element.children.length, rowCount, 'restore never re-renders or claims success');
    }));

test('history setScope re-filters entries without crossing problem or revision boundaries', () =>
    withFakeDom(() => {
        const scopeA = { problemId: 7, revisionId: 'r1', runtimeId: 'python' };
        const scopeB = { problemId: 7, revisionId: 'r2', runtimeId: 'python' };
        const states = [];
        const panel = createWorkspaceHistoryPanel({
            owner: 'guest',
            scope: scopeA,
            now: () => 4000,
        });
        const originalRefresh = panel.popover.refresh;
        panel.popover.refresh = (state) => {
            states.push(state);
            return originalRefresh.call(panel.popover, state);
        };
        panel.noteEdit({ source: 'rev one' });
        panel.refresh();
        assert.equal(lastState(states).versions.length, 1);
        const idA = lastState(states).versions[0].id;
        panel.setScope(scopeB);
        assert.equal(lastState(states).versions.length, 0, 'other revision is invisible');
        panel.refresh();
        assert.equal(lastState(states).versions.length, 0);
        panel.noteEdit({ source: 'rev two' });
        assert.equal(panel.getHistory().entries.length, 2, 'a valid B write lands in B only');
        panel.setScope(scopeA);
        assert.equal(lastState(states).versions.length, 1, 'A view never sees the B entry');
        assert.equal(lastState(states).versions[0].id, idA, 'the A entry is the only visible one');
        assert.equal(panel.getHistory().entries.length, 2, 'switching scope keeps the stored history');
    }));

test('history owner isolation is enforced by the domain and never bypassed', () =>
    withFakeDom(() => {
        const panel = createWorkspaceHistoryPanel({ owner: 'guest', scope: { problemId: 7, revisionId: 'r1', runtimeId: 'python' } });
        const history = panel.getHistory();
        assert.equal(history.owner, 'guest');
        let caught = null;
        try {
            recordAutosave(history, {
                owner: 'domain:x:user:9',
                scope: { problemId: 7, revisionId: 'r1', runtimeId: 'python' },
                source: 'stolen',
                now: 1,
            });
        } catch (error) {
            caught = error;
        }
        assert.equal(caught?.code, HISTORY_CODES.FORBIDDEN_OWNER);
        assert.equal(panel.getHistory().entries.length, 0);
        panel.noteEdit({ source: 'mine' });
        assert.equal(panel.getHistory().owner, 'guest');
        assert.equal(panel.getHistory().entries[0].owner, 'guest');
    }));

test('history trigger carries the non-modal contract and status is passed through verbatim', () =>
    withFakeDom(() => {
        let status = 'saving';
        const panel = createWorkspaceHistoryPanel({
            owner: 'guest',
            scope: { problemId: 7, revisionId: 'r1', runtimeId: 'python' },
            getStatus: () => status,
            now: () => 1000,
        });
        assert.equal(panel.trigger.classList.contains('cn-button'), true);
        assert.equal(panel.trigger.classList.contains('small'), true);
        assert.equal(panel.trigger.getAttribute('aria-label'), 'Lịch sử nháp');
        assert.equal(panel.trigger.getAttribute('aria-controls'), panel.popover.panel.id);
        panel.trigger.click();
        assert.equal(panel.popover.isOpen(), true);
        const ring = one(panel.element, (node) => node.getAttribute('data-role') === 'ring-status', 'ring label');
        assert.equal(ring.getAttribute('data-status'), 'saving');
        status = 'weird';
        panel.refresh();
        assert.equal(ring.getAttribute('data-status'), 'unknown');
        assert.equal(ring.textContent, '—');
        panel.dispose();
        assert.equal(panel.trigger.disabled, true);
    }));

test('workspace IDE panels stay storage-free, DOM-builder only and inside their LOC ceilings', () => {
    const sources = {
        prefs: readFileSync(PREFS_URL, 'utf8').replace(/\r\n/g, '\n'),
        history: readFileSync(HISTORY_URL, 'utf8').replace(/\r\n/g, '\n'),
    };
    for (const [name, source] of Object.entries(sources)) {
        assert.equal(/localStorage|sessionStorage/i.test(source), false, `${name} must not touch storage`);
        assert.equal(/innerHTML|outerHTML|insertAdjacentHTML/i.test(source), false, `${name} stays DOM-builder only`);
        assert.equal(/from\s+'[^']*workspace-view\.mjs'/.test(source), false);
        assert.equal(/from\s+'[^']*workspace-editor-pane\.mjs'/.test(source), false);
    }
    assert.equal(/saveSettings\s*\(/.test(sources.prefs), true, 'prefs persist through the domain');
    assert.equal(/recordAutosave\s*\(/.test(sources.history), true, 'history writes through the domain');
    const lines = (source) => source.trimEnd().split('\n').length;
    assert.ok(lines(sources.prefs) <= 320, `prefs adapter is ${lines(sources.prefs)} LOC`);
    assert.ok(lines(sources.history) <= 360, `history adapter is ${lines(sources.history)} LOC`);
});
