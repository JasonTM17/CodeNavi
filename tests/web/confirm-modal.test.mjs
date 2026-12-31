/**
 * BUG-UI-12 regression: the shared confirm dialog replaces native
 * `window.confirm()` in the workspace. Pure copy resolution is asserted
 * directly; dialog behaviour runs against a tiny fake document, and a static
 * read proves no native `confirm()` call is left in features/workspace/.
 */
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';

const ROOT = resolve(import.meta.dirname, '../..');
const SRC = join(ROOT, 'apps/web/src');
const read = (rel) => readFileSync(join(SRC, rel), 'utf8');

const { describeConfirm, createConfirmModal, confirmAction } = await import(
    '../../apps/web/src/components/confirm-modal.mjs'
);
const { createConfirmGate } = await import('../../apps/web/src/features/workspace/confirm-gate.mjs');
const { getLocale, setLocale } = await import('../../apps/web/src/core/i18n/i18n.mjs');

setLocale('vi');

class FakeClassList {
    constructor() { this.set = new Set(); }
    add(...names) { for (const name of names) this.set.add(name); }
    remove(...names) { for (const name of names) this.set.delete(name); }
    contains(name) { return this.set.has(name); }
}

function createFakeDocument({ withOverlayRoot = true } = {}) {
    const registry = new Map();
    class FakeElement {
        constructor(tag) {
            this.tagName = String(tag).toUpperCase();
            this.attributes = new Map();
            this.children = [];
            this.listeners = new Map();
            this.classList = new FakeClassList();
            this.className = '';
            this.textContent = '';
            this.id = '';
            this.hidden = false;
            this.parentElement = null;
            this.ownerDocument = null;
        }
        setAttribute(key, value) {
            this.attributes.set(String(key), String(value));
            if (key === 'class') this.className = String(value);
            if (key === 'hidden') this.hidden = true;
        }
        getAttribute(key) { return this.attributes.has(key) ? this.attributes.get(key) : null; }
        removeAttribute(key) { this.attributes.delete(key); }
        hasAttribute(key) { return this.attributes.has(key); }
        addEventListener(type, fn) {
            const list = this.listeners.get(type) || [];
            list.push({ fn });
            this.listeners.set(type, list);
        }
        removeEventListener(type, fn) {
            const list = this.listeners.get(type) || [];
            this.listeners.set(type, list.filter((entry) => entry.fn !== fn));
        }
        append(...nodes) {
            for (const node of nodes) {
                if (node === null || node === undefined) continue;
                if (typeof node === 'object') {
                    node.parentElement = this;
                    node.ownerDocument = this.ownerDocument;
                }
                this.children.push(node);
            }
        }
        replaceChildren(...nodes) { this.children = []; this.append(...nodes); }
        remove() {
            if (!this.parentElement) return;
            this.parentElement.children = this.parentElement.children.filter((child) => child !== this);
            this.parentElement = null;
        }
        contains(node) {
            if (node === this) return true;
            return this.children.some((child) => child && typeof child.contains === 'function' && child.contains(node));
        }
        focus() { if (this.ownerDocument) this.ownerDocument.activeElement = this; }
        dispatch(type, init = {}) {
            const event = {
                type,
                target: this,
                currentTarget: this,
                defaultPrevented: false,
                preventDefault() { this.defaultPrevented = true; },
                stopPropagation() { this.propagationStopped = true; },
                ...init,
            };
            let stopped = false;
            for (let node = this; node; node = node.parentElement || null) {
                const target = node === this ? event : { ...event, currentTarget: node };
                for (const entry of [...(node.listeners.get(type) || [])]) entry.fn(target);
                if (target.propagationStopped || event.propagationStopped) { stopped = true; break; }
            }
            event.propagationStopped = stopped;
            return event;
        }
    }
    const doc = {
        activeElement: null,
        listeners: new Map(),
        createElement(tag) {
            const node = new FakeElement(tag);
            node.ownerDocument = doc;
            return node;
        },
        createElementNS(ns, tag) {
            const node = new FakeElement(tag);
            node.ownerDocument = doc;
            return node;
        },
        addEventListener(type, fn) {
            const list = this.listeners.get(type) || [];
            list.push({ fn });
            this.listeners.set(type, list);
        },
        removeEventListener(type, fn) {
            const list = this.listeners.get(type) || [];
            this.listeners.set(type, list.filter((entry) => entry.fn !== fn));
        },
        dispatch(type, init = {}) {
            const event = {
                type,
                target: doc,
                currentTarget: doc,
                defaultPrevented: false,
                preventDefault() { this.defaultPrevented = true; },
                stopPropagation() {},
                ...init,
            };
            for (const entry of [...(this.listeners.get(type) || [])]) entry.fn(event);
            return event;
        },
        querySelector(selector) { return registry.get(selector) || null; },
    };
    doc.documentElement = doc.createElement('html');
    doc.body = doc.createElement('body');
    if (withOverlayRoot) {
        const root = doc.createElement('div');
        root.id = 'cn-overlay-root';
        doc.body.append(root);
        registry.set('#cn-overlay-root', root);
    }
    return doc;
}

function withFakeDocument(options, run) {
    const doc = createFakeDocument(options);
    const previous = globalThis.document;
    globalThis.document = doc;
    return Promise.resolve()
        .then(() => run(doc))
        .finally(() => {
            if (previous === undefined) delete globalThis.document;
            else globalThis.document = previous;
        });
}

function findButton(node, label) {
    if (!node || typeof node !== 'object') return null;
    if (node.tagName === 'BUTTON' && node.textContent === label) return node;
    for (const child of node.children || []) {
        const found = findButton(child, label);
        if (found) return found;
    }
    return null;
}

test('describeConfirm resolves copy defaults, trims overrides and coerces danger', () => {
    assert.equal(getLocale(), 'vi');
    assert.deepEqual(describeConfirm({}), {
        title: 'Xác nhận',
        body: '',
        confirmLabel: 'Đồng ý',
        cancelLabel: 'Hủy',
        danger: false,
    });
    assert.deepEqual(describeConfirm({
        title: '  Đổi ngôn ngữ ',
        body: ' Bản nháp đã lưu riêng. ',
        confirmLabel: ' Đổi ',
        cancelLabel: ' Ở lại ',
        danger: 1,
    }), {
        title: 'Đổi ngôn ngữ',
        body: 'Bản nháp đã lưu riêng.',
        confirmLabel: 'Đổi',
        cancelLabel: 'Ở lại',
        danger: true,
    });
    assert.equal(describeConfirm({ body: '   ' }).body, '', 'whitespace-only body stays empty');
});

test('createConfirmModal mounts under #cn-overlay-root with dialog semantics and restores focus', async () => {
    await withFakeDocument({}, async (doc) => {
        const trigger = doc.createElement('button');
        doc.body.append(trigger);
        trigger.focus();
        const modal = createConfirmModal({
            title: 'Xoá nháp',
            body: 'Chắc chắn chưa?',
            confirmLabel: 'Xoá',
            cancelLabel: 'Giữ lại',
            danger: true,
            returnFocusTo: trigger,
            documentRef: doc,
        });
        const pending = modal.open();
        const root = doc.querySelector('#cn-overlay-root');
        assert.equal(modal.element.parentElement, root, 'dialog mounts in the token-scoped overlay root');
        assert.equal(modal.element.className, 'cn-overlay');
        assert.deepEqual(modal.element.children.map((child) => child.className), ['cn-backdrop', 'cn-modal']);
        assert.equal(modal.dialog.getAttribute('role'), 'dialog');
        assert.equal(modal.dialog.getAttribute('aria-modal'), 'true');
        assert.match(modal.dialog.getAttribute('aria-labelledby'), /^cn-confirm-title-/);
        assert.match(modal.dialog.getAttribute('aria-describedby'), /^cn-confirm-body-/);
        assert.equal(modal.dialog.getAttribute('tabindex'), '-1');
        assert.equal(modal.isOpen(), true);
        assert.equal(doc.body.classList.contains('cn-modal-open'), true, 'background scroll is locked');
        assert.equal(doc.activeElement, modal.cancelButton, 'destructive confirms focus the safe action');
        modal.close(true);
        assert.equal(await pending, true);
        assert.equal(modal.isOpen(), false);
        assert.equal(doc.body.classList.contains('cn-modal-open'), false, 'scroll lock released');
        assert.equal(doc.activeElement, trigger, 'focus returns to the trigger');
        assert.equal((doc.listeners.get('keydown') || []).length, 0, 'Escape listener removed');
        assert.equal(root.children.includes(modal.element), false, 'close() unmounts the overlay (no input swallowing)');
        modal.dispose();
        assert.equal(root.children.includes(modal.element), false, 'dispose after close stays idempotent');
    });
});

test('Escape cancels, backdrop cancels, inner clicks do not, and the promise settles once', async () => {
    await withFakeDocument({}, async (doc) => {
        const modal = createConfirmModal({
            title: 'Đổi ngôn ngữ',
            body: 'Bản nháp được lưu riêng.',
            confirmLabel: 'Đổi',
            cancelLabel: 'Ở lại',
            documentRef: doc,
        });
        let settled = 0;
        const pending = modal.open().then((value) => { settled += 1; return value; });
        assert.ok(modal.element.children[0].listeners.get('click'), 'backdrop owns a cancel handler');
        modal.dialog.dispatch('click', { target: modal.dialog });
        assert.equal(modal.isOpen(), true, 'clicking inside the dialog does not cancel');
        doc.dispatch('keydown', { key: 'Escape' });
        assert.equal(await pending, false);
        assert.equal(settled, 1);
        assert.equal(modal.isOpen(), false);
        modal.close(true);
        modal.close(false);
        assert.equal(await pending, false, 'later close() calls keep the first decision');
        assert.equal(settled, 1, 'never resolves twice');
        modal.dispose();

        const backdropModal = createConfirmModal({ body: 'Đóng?', documentRef: doc });
        const backdropPending = backdropModal.open();
        const backdrop = backdropModal.element.children[0];
        backdrop.dispatch('click', { target: backdrop });
        assert.equal(await backdropPending, false, 'backdrop click cancels');
        backdropModal.dispose();
    });
});

test('confirmAction resolves true on the confirm button and removes the dialog', async () => {
    await withFakeDocument({}, async (doc) => {
        const root = doc.querySelector('#cn-overlay-root');
        const pending = confirmAction({
            title: 'Đặt lại mã nguồn',
            body: 'Thay nội dung hiện tại bằng mã khởi đầu?',
            confirmLabel: 'Đặt lại',
            cancelLabel: 'Huỷ',
            danger: true,
            documentRef: doc,
        });
        assert.equal(root.children.length, 1, 'one-shot helper mounts the overlay');
        const confirmBtn = findButton(root.children[0], 'Đặt lại');
        assert.ok(confirmBtn, 'confirm button is rendered with the supplied label');
        confirmBtn.dispatch('click', { target: confirmBtn });
        assert.equal(await pending, true, 'confirm click resolves true');
        assert.equal(root.children.length, 0, 'overlay removed after resolve');
        assert.equal(doc.body.classList.contains('cn-modal-open'), false);

        const escaped = confirmAction({ body: 'Thoát?', documentRef: doc });
        assert.equal(root.children.length, 1);
        doc.dispatch('keydown', { key: 'Escape' });
        assert.equal(await escaped, false, 'Escape resolves false through the helper');
        assert.equal(root.children.length, 0);
    });
});

test('confirmAction never mounts without a document and dispose is safe twice', async () => {
    assert.equal(await confirmAction({ documentRef: null }), false, 'no DOM means no decision is invented');
    await withFakeDocument({}, async (doc) => {
        const modal = createConfirmModal({ body: 'X?', documentRef: doc });
        const pending = modal.open();
        modal.dispose();
        modal.close(true);
        modal.dispose();
        assert.equal(await pending, false, 'dispose before a decision resolves false instead of hanging');
        assert.equal(modal.isOpen(), false);
    });
});

test('workspace feature source has no native confirm() left', () => {
    const workspaceDir = join(SRC, 'features/workspace');
    const offenders = readdirSync(workspaceDir)
        .filter((name) => name.endsWith('.mjs'))
        .filter((name) => /\bconfirm\s*\(/.test(read(`features/workspace/${name}`)));
    assert.deepEqual(offenders, [], 'no bare confirm(...) call in features/workspace');
    const source = read('features/workspace/workspace-view.mjs');
    assert.equal(source.includes('window.confirm'), false, 'no window.confirm');
    assert.match(source, /await confirms\.ask\(\{/, 'both prompts go through the view-owned confirm gate');
    assert.match(source, /createConfirmGate/, 'the view owns the dialog lifecycle');
    assert.match(read('features/workspace/confirm-gate.mjs'), /createConfirmModal/);
    assert.match(read('components/confirm-modal.mjs'), /createConfirmModal|confirmAction/);
});

test('confirm gate closes the previous dialog and resolves false on teardown', async () => {
    await withFakeDocument({}, async (doc) => {
        const gate = createConfirmGate({ documentRef: doc });
        const first = gate.ask({ body: 'A?', documentRef: doc });
        assert.equal(gate.isOpen(), true);
        const second = gate.ask({ body: 'B?', documentRef: doc });
        assert.equal(await first, false, 'a superseded prompt resolves false, never hangs');
        const root = doc.querySelector('#cn-overlay-root');
        assert.equal(root.children.length, 1, 'only one dialog stays mounted');
        gate.dispose();
        assert.equal(await second, false, 'teardown resolves the pending prompt as a cancel');
        assert.equal(gate.isOpen(), false);
        assert.equal(root.children.length, 0, 'teardown unmounts the dialog');
    });
});
