/**
 * Regression tests for the two IDE popovers (phase 2 workstream H, BUG-UI-02).
 *
 * Both modules are presentational + delegation only, so these tests render them
 * against a fake `document` (same idea as tests/e2e/ui-components.test.mjs:84)
 * and assert the exact delegated calls: the history ring label, checkpoint
 * gating, restore requests, diff rows, and the settings change payload. They
 * also pin the static contract: no storage writes and no cross-import.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const HISTORY_URL = new URL('../../apps/web/src/features/workspace/ide-history-popover.mjs', import.meta.url);
const SETTINGS_URL = new URL('../../apps/web/src/features/workspace/editor-settings-popover.mjs', import.meta.url);
const { createIdeHistoryPopover } = await import(HISTORY_URL.href);
const { createEditorSettingsPopover } = await import(SETTINGS_URL.href);

const RING = Object.freeze({
    saving: 'Đang lưu…',
    synced: 'Đã đồng bộ',
    local: 'Chỉ lưu trên máy',
    paused: 'Tạm dừng đồng bộ (429)',
});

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

function textOf(node) {
    let text = node.textContent;
    for (const child of node.children) text += textOf(child);
    return text;
}

function one(root, predicate, label = 'node') {
    const found = findAll(root, predicate);
    assert.equal(found.length, 1, `expected exactly one ${label}, found ${found.length}`);
    return found[0];
}

test('history ring label is rendered exactly as refresh reports it, never inferred', () =>
    withFakeDom(() => {
        const changes = [];
        const pop = createIdeHistoryPopover({ onOpenChange: (open) => changes.push(open) });
        const status = one(pop.panel, (node) => node.getAttribute('data-role') === 'ring-status', 'ring label');
        for (const [state, label] of Object.entries(RING)) {
            pop.refresh({ status: state, versions: [] });
            assert.equal(status.textContent, label);
            assert.equal(status.getAttribute('data-status'), state);
        }
        pop.refresh({ status: 'bogus', versions: [] });
        assert.equal(status.textContent, '—');
        assert.equal(status.getAttribute('data-status'), 'unknown');
        assert.deepEqual(changes, []);
    }));

test('history checkpoint creation is gated by the name and canCheckpoint()', () =>
    withFakeDom(() => {
        const checkpoints = [];
        let allowed = true;
        const pop = createIdeHistoryPopover({
            getCurrent: () => 'def solve():\n    pass',
            canCheckpoint: () => allowed,
            onCheckpoint: (request) => checkpoints.push(request),
        });
        const input = one(pop.panel, (node) => node.tagName === 'INPUT', 'checkpoint input');
        const create = one(pop.panel, (node) => node.getAttribute('data-action') === 'history-checkpoint', 'create button');

        assert.equal(create.disabled, true);
        input.value = '   ';
        input.dispatchEvent({ type: 'input' });
        assert.equal(create.disabled, true);
        input.value = 'bản nháp ổn định';
        input.dispatchEvent({ type: 'input' });
        assert.equal(create.disabled, false);

        allowed = false;
        pop.refresh({ status: 'synced', versions: [] });
        assert.equal(create.disabled, true);
        create.click();
        assert.deepEqual(checkpoints, []);

        allowed = true;
        pop.refresh({ status: 'synced', versions: [] });
        create.click();
        assert.deepEqual(checkpoints, [{ name: 'bản nháp ổn định', source: 'def solve():\n    pass' }]);
        assert.equal(input.value, '');
        assert.equal(create.disabled, true);
    }));

test('history rows show timestamp, runtime and bytes, and restore only requests onRestore(id)', () =>
    withFakeDom(() => {
        const restored = [];
        const versions = [
            { id: 'v1', layer: 'autosave', at: 5, runtime: 'python', bytes: 2048 },
            { id: 'v2', layer: 'manual', name: 'kiểm thử', at: 9, runtime: 'cpp', bytes: 900 },
        ];
        const snapshot = versions.map((version) => ({ ...version }));
        const pop = createIdeHistoryPopover({
            formatDateTime: (value) => `fmt:${value}`,
            onRestore: (id) => restored.push(id),
        });
        pop.refresh({ status: 'local', versions });
        const rows = byAttr(pop.panel, 'data-version-id', 'v1');
        assert.equal(textOf(rows[0]).includes('fmt:5 · autosave · python'), true);
        assert.equal(textOf(rows[0]).includes('2 KiB'), true);
        assert.equal(textOf(byAttr(pop.panel, 'data-version-id', 'v2')[0]).includes('kiểm thử'), true);

        const restoreButtons = byAttr(pop.panel, 'data-action', 'history-restore');
        assert.equal(restoreButtons.length, 2);
        for (const button of restoreButtons) {
            assert.equal(button.classList.contains('cn-ide-popover-danger'), true);
            assert.equal(button.classList.contains('cn-button'), true);
        }
        restoreButtons[1].click();
        assert.deepEqual(restored, ['v2']);
        assert.deepEqual(versions, snapshot, 'popover never mutates the version list it renders');
        assert.equal(pop.isOpen(), false);
    }));

test('history diff action renders add/del/ctx rows with distinct classes', () =>
    withFakeDom(() => {
        const requested = [];
        const pop = createIdeHistoryPopover({
            getDiff: (id) => {
                requested.push(id);
                return [
                    { kind: 'add', text: 'new line' },
                    { kind: 'del', text: 'old line' },
                    { kind: 'ctx', text: 'same line' },
                ];
            },
        });
        pop.refresh({ status: 'synced', versions: [{ id: 'v1' }] });
        const diffButton = byAttr(pop.panel, 'data-action', 'history-diff')[0];
        assert.equal(diffButton.getAttribute('aria-expanded'), 'false');
        diffButton.click();
        assert.equal(diffButton.getAttribute('aria-expanded'), 'true');
        assert.deepEqual(requested, ['v1']);
        const host = one(pop.panel, (node) => node.getAttribute('data-role') === 'diff', 'diff host');
        assert.equal(host.hidden, false);
        const lines = findAll(host, (node) => node.getAttribute('data-kind') !== null);
        assert.deepEqual(lines.map((line) => line.getAttribute('data-kind')), ['add', 'del', 'ctx']);
        assert.equal(lines[0].classList.contains('is-add'), true);
        assert.equal(lines[1].classList.contains('is-del'), true);
        assert.equal(lines[2].classList.contains('is-same'), true);
        assert.deepEqual(lines.map((line) => line.textContent), ['new line', 'old line', 'same line']);
        diffButton.click();
        assert.equal(host.hidden, true);
        assert.equal(diffButton.getAttribute('aria-expanded'), 'false');
    }));

test('history empty state and missing getDiff render honest empty labels', () =>
    withFakeDom(() => {
        const pop = createIdeHistoryPopover();
        pop.refresh({ status: 'paused', versions: [] });
        const empty = one(pop.panel, (node) => node.className.includes('cn-ide-popover-empty'), 'empty state');
        assert.equal(empty.textContent, 'Chưa có bản lưu nào.');
        pop.refresh({ status: 'paused', versions: [{ id: 'v1' }] });
        byAttr(pop.panel, 'data-action', 'history-diff')[0].click();
        assert.equal(textOf(pop.panel).includes('Không có thay đổi.'), true);
    }));

test('history Escape closes the popover and refocuses whatever opened it', () =>
    withFakeDom((document) => {
        const changes = [];
        const pop = createIdeHistoryPopover({ onOpenChange: (open) => changes.push(open) });
        const opener = document.createElement('button');
        opener.focus();
        pop.open();
        assert.equal(pop.isOpen(), true);
        assert.equal(pop.panel.hidden, false);
        assert.equal(pop.trigger.getAttribute('aria-expanded'), 'true');
        assert.equal(pop.panel.getAttribute('role'), 'group');
        assert.equal(pop.trigger.getAttribute('aria-controls'), pop.panel.id);
        const input = one(pop.panel, (node) => node.tagName === 'INPUT', 'checkpoint input');
        input.dispatchEvent({ type: 'keydown', key: 'Escape' });
        assert.equal(pop.isOpen(), false);
        assert.equal(pop.panel.hidden, true);
        assert.equal(pop.trigger.getAttribute('aria-expanded'), 'false');
        assert.equal(document.activeElement, opener);
        assert.deepEqual(changes, [true, false]);
        pop.open();
        pop.close();
        assert.equal(document.activeElement, opener);
        pop.dispose();
        assert.equal(pop.trigger.disabled, true);
    }));

test('history arrows rove focus inside the panel', () =>
    withFakeDom(() => {
        const pop = createIdeHistoryPopover();
        pop.refresh({ status: 'synced', versions: [{ id: 'v1' }] });
        pop.open();
        const diffButton = byAttr(pop.panel, 'data-action', 'history-diff')[0];
        diffButton.focus();
        diffButton.dispatchEvent({ type: 'keydown', key: 'ArrowDown' });
        const restoreButton = byAttr(pop.panel, 'data-action', 'history-restore')[0];
        assert.equal(globalThis.document.activeElement, restoreButton);
        restoreButton.dispatchEvent({ type: 'keydown', key: 'ArrowUp' });
        assert.equal(globalThis.document.activeElement, diffButton);
        diffButton.dispatchEvent({ type: 'keydown', key: 'End' });
        assert.equal(globalThis.document.activeElement, restoreButton);
    }));

test('settings controls start from the injected settings and complete allowlist', () =>
    withFakeDom(() => {
        const pop = createEditorSettingsPopover({
            settings: { fontSize: 16, tabSize: 8, fontFamily: 'plex-sans' },
            allowlistFonts: ['mono', 'plex-sans'],
        });
        const fontInput = one(pop.panel, (node) => node.tagName === 'INPUT', 'font size input');
        assert.equal(fontInput.value, '16');
        assert.equal(fontInput.getAttribute('min'), '11');
        assert.equal(fontInput.getAttribute('max'), '24');
        for (const size of [2, 4, 8]) {
            const segment = byAttr(pop.panel, 'data-tab-size', size)[0];
            assert.equal(segment.getAttribute('aria-pressed'), String(size === 8));
        }
        const select = one(pop.panel, (node) => node.tagName === 'SELECT', 'font select');
        const options = findAll(select, (node) => node.tagName === 'OPTION');
        assert.deepEqual(options.map((option) => option.value), ['mono', 'plex-sans']);
        assert.equal(select.value, 'plex-sans');
        assert.equal(pop.panel.getAttribute('role'), 'group');
        assert.equal(pop.trigger.getAttribute('aria-controls'), pop.panel.id);
    }));

test('settings font size clamps at 11 and 24 through the stepper and typed input', () =>
    withFakeDom(() => {
        const calls = [];
        const pop = createEditorSettingsPopover({
            settings: { fontSize: 16, tabSize: 4, fontFamily: 'mono' },
            allowlistFonts: ['mono'],
            onChange: (next) => calls.push(next),
        });
        const fontInput = one(pop.panel, (node) => node.tagName === 'INPUT', 'font size input');
        const dec = byAttr(pop.panel, 'data-action', 'editor-prefs-font-dec')[0];
        const inc = byAttr(pop.panel, 'data-action', 'editor-prefs-font-inc')[0];

        fontInput.value = '99';
        fontInput.dispatchEvent({ type: 'change' });
        assert.equal(fontInput.value, '24');
        assert.equal(calls.length, 1);
        assert.deepEqual(calls[0], { fontSize: 24, tabSize: 4, fontFamily: 'mono' });
        inc.click();
        assert.equal(fontInput.value, '24');
        assert.equal(inc.disabled, true);
        assert.equal(calls.length, 1, 'a clamped no-op never emits');

        fontInput.value = '-5';
        fontInput.dispatchEvent({ type: 'change' });
        assert.equal(fontInput.value, '11');
        assert.equal(calls.length, 2);
        assert.deepEqual(calls[1], { fontSize: 11, tabSize: 4, fontFamily: 'mono' });
        dec.click();
        assert.equal(fontInput.value, '11');
        assert.equal(dec.disabled, true);
        assert.equal(calls.length, 2);

        inc.click();
        assert.equal(fontInput.value, '12');
        assert.equal(calls.length, 3);
    }));

test('settings tab sizes emit 2, 4 and 8 and every change carries the complete payload', () =>
    withFakeDom(() => {
        const calls = [];
        const pop = createEditorSettingsPopover({
            settings: { fontSize: 14, tabSize: 4, fontFamily: 'mono' },
            allowlistFonts: ['mono'],
            onChange: (next) => calls.push(next),
        });
        for (const size of [2, 4, 8]) {
            byAttr(pop.panel, 'data-tab-size', size)[0].click();
        }
        assert.equal(calls.length, 3);
        assert.deepEqual(calls.map((call) => call.tabSize), [2, 4, 8]);
        for (const call of calls) {
            assert.deepEqual(Object.keys(call).sort(), ['fontFamily', 'fontSize', 'tabSize']);
            assert.equal(call.fontSize, 14);
            assert.equal(call.fontFamily, 'mono');
        }
        assert.equal(byAttr(pop.panel, 'data-tab-size', 8)[0].getAttribute('aria-pressed'), 'true');
        byAttr(pop.panel, 'data-tab-size', 8)[0].click();
        assert.equal(calls.length, 3, 're-selecting the current tab size does not emit');
    }));

test('settings font select only accepts allowlisted ids and ignores a hostile family', () =>
    withFakeDom(() => {
        const calls = [];
        const hostile = '"><img src=x onerror=alert(1)>';
        const pop = createEditorSettingsPopover({
            settings: { fontSize: 14, tabSize: 4, fontFamily: 'mono' },
            allowlistFonts: ['mono', 'plex-sans', hostile],
            onChange: (next) => calls.push(next),
        });
        const select = one(pop.panel, (node) => node.tagName === 'SELECT', 'font select');
        assert.deepEqual(findAll(select, (node) => node.tagName === 'OPTION').map((option) => option.value), [
            'mono',
            'plex-sans',
        ]);
        select.value = 'plex-sans';
        select.dispatchEvent({ type: 'change' });
        assert.deepEqual(calls, [{ fontSize: 14, tabSize: 4, fontFamily: 'plex-sans' }]);

        pop.refresh({ fontSize: 20, tabSize: 8, fontFamily: hostile });
        assert.equal(select.value, 'plex-sans', 'hostile family is ignored, not rendered');
        assert.equal(findAll(select, (node) => node.getAttribute('value') === hostile).length, 0);
        assert.equal(calls.length, 1, 'refresh never emits');
    }));

test('settings Escape closes and refocuses its opener; arrows rove focus', () =>
    withFakeDom((document) => {
        const pop = createEditorSettingsPopover({
            settings: { fontSize: 14, tabSize: 4, fontFamily: 'mono' },
            allowlistFonts: ['mono'],
        });
        const opener = document.createElement('button');
        opener.focus();
        pop.open();
        assert.equal(pop.panel.hidden, false);
        assert.equal(pop.trigger.getAttribute('aria-expanded'), 'true');
        const dec = byAttr(pop.panel, 'data-action', 'editor-prefs-font-dec')[0];
        const fontInput = one(pop.panel, (node) => node.tagName === 'INPUT', 'font size input');
        assert.equal(document.activeElement, dec, 'open focuses the first control');
        dec.dispatchEvent({ type: 'keydown', key: 'ArrowDown' });
        assert.equal(document.activeElement, fontInput);
        fontInput.dispatchEvent({ type: 'keydown', key: 'Escape' });
        assert.equal(pop.panel.hidden, true);
        assert.equal(pop.trigger.getAttribute('aria-expanded'), 'false');
        assert.equal(document.activeElement, opener);
        pop.dispose();
        assert.equal(pop.trigger.disabled, true);
    }));

test('both popovers stay storage-free, independent and inside their LOC ceilings', () => {
    const sources = {
        history: readFileSync(HISTORY_URL, 'utf8').replace(/\r\n/g, '\n'),
        settings: readFileSync(SETTINGS_URL, 'utf8').replace(/\r\n/g, '\n'),
    };
    for (const [name, source] of Object.entries(sources)) {
        assert.equal(/localStorage|sessionStorage/i.test(source), false, `${name} must not touch storage`);
        assert.equal(/saveSettings\s*\(/.test(source), false, `${name} never persists settings itself`);
        assert.equal(/innerHTML|outerHTML|insertAdjacentHTML/i.test(source), false, `${name} is DOM-builder only`);
    }
    assert.equal(/from\s+'[^']*editor-settings-popover\.mjs'/.test(sources.history), false);
    assert.equal(/from\s+'[^']*ide-history-popover\.mjs'/.test(sources.settings), false);
    assert.equal(/diffVersions\s*\(/.test(sources.history), false, 'diff stays in the domain/controller');
    assert.equal(/from\s+'[^']*domain\/ide-history\.mjs'/.test(sources.history), false);
    const lines = (source) => source.trimEnd().split('\n').length;
    assert.ok(lines(sources.history) <= 260, `history popover is ${lines(sources.history)} LOC`);
    assert.ok(lines(sources.settings) <= 220, `settings popover is ${lines(sources.settings)} LOC`);
});
