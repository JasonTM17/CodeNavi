/**
 * Node-safe tests for core frontend helpers:
 *  - core/ui/dom.mjs: uid() fallback when crypto.randomUUID is unavailable
 *  - core/ui/overlay.mjs: focus-trap helpers (pure index math + visibility filter)
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { uid } = await import('../../apps/web/src/core/ui/dom.mjs');
const { FOCUSABLE_SELECTOR, createFocusTrap, focusableWithin, nextFocusIndex } = await import(
    '../../apps/web/src/core/ui/overlay.mjs'
);

test('uid uses crypto.randomUUID when present and stays unique', () => {
    const first = uid('cn-field', { randomUUID: () => '11111111-2222-4333-8444-555555555555' });
    assert.equal(first, 'cn-field-11111111-2222-4333-8444-555555555555');
    const a = uid('cn-field');
    const b = uid('cn-field');
    assert.match(a, /^cn-field-/);
    assert.notEqual(a, b);
});

test('uid falls back to getRandomValues on non-secure contexts', () => {
    const source = {
        getRandomValues(arr) {
            for (let i = 0; i < arr.length; i++) arr[i] = 0x10 + i;
            return arr;
        },
    };
    const value = uid('cn-field', source);
    assert.match(value, /^cn-field-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
});

test('uid never throws when crypto is missing or randomUUID throws', () => {
    const missing = uid('cn-field', null);
    assert.match(missing, /^cn-field-/);
    const throwing = uid('cn-field', {
        randomUUID() {
            throw new Error('insecure context');
        },
    });
    assert.match(throwing, /^cn-field-/);
    assert.notEqual(missing, throwing);
    const noPrefix = uid('', null);
    assert.ok(noPrefix.length > 0);
});

test('nextFocusIndex wraps forward/backward and handles empty roots', () => {
    assert.equal(nextFocusIndex(0, 0, false), -1);
    assert.equal(nextFocusIndex(3, 2, false), 0);
    assert.equal(nextFocusIndex(3, 0, true), 2);
    assert.equal(nextFocusIndex(3, -1, false), 0);
    assert.equal(nextFocusIndex(3, -1, true), 2);
    assert.equal(nextFocusIndex(1, 0, false), 0);
});

test('focusableWithin filters disabled, hidden and aria-hidden nodes', () => {
    const makeNode = ({ disabled = false, hidden = false, ariaHidden = false, inHidden = false, tabindex = null } = {}) => ({
        disabled,
        hidden,
        getAttribute(name) {
            if (name === 'aria-hidden') return ariaHidden ? 'true' : null;
            if (name === 'tabindex') return tabindex;
            return null;
        },
        closest(selector) {
            return inHidden && selector === '[hidden]' ? {} : null;
        },
    });
    const visible = makeNode();
    const disabled = makeNode({ disabled: true });
    const hidden = makeNode({ hidden: true });
    const ariaHidden = makeNode({ ariaHidden: true });
    const nestedHidden = makeNode({ inHidden: true });
    const negativeTab = makeNode({ tabindex: '-1' });
    const root = {
        querySelectorAll(selector) {
            assert.equal(selector, FOCUSABLE_SELECTOR);
            return [visible, disabled, hidden, ariaHidden, nestedHidden, negativeTab];
        },
    };
    assert.deepEqual(focusableWithin(root), [visible]);
    assert.deepEqual(focusableWithin(null), []);
});

test('focusableWithin filters CSS-hidden, inert and ancestor aria-hidden nodes', () => {
    const makeNode = ({
        disabled = false,
        hidden = false,
        checkVisibility = true,
        style = {},
        ancestors = [],
        attrs = {},
        tabindex = null,
    } = {}) => ({
        disabled,
        hidden,
        getAttribute(name) {
            if (name === 'tabindex') return tabindex;
            if (Object.hasOwn(attrs, name)) return attrs[name];
            return null;
        },
        checkVisibility() {
            return checkVisibility;
        },
        closest(selector) {
            return ancestors.includes(selector) ? {} : null;
        },
        ownerDocument: {
            defaultView: {
                getComputedStyle() {
                    return { display: 'block', visibility: 'visible', ...style };
                },
            },
        },
    });
    const visible = makeNode();
    const checkHidden = makeNode({ checkVisibility: false });
    const displayNone = makeNode({ style: { display: 'none' } });
    const visibilityHidden = makeNode({ style: { visibility: 'hidden' } });
    const ancestorHidden = makeNode({ ancestors: ['[hidden]'] });
    const ancestorInert = makeNode({ ancestors: ['[inert]'] });
    const ancestorAriaHidden = makeNode({ ancestors: ['[aria-hidden="true"]'] });
    const ownAriaHidden = makeNode({ attrs: { 'aria-hidden': 'true' } });
    const ownInert = makeNode({ attrs: { inert: '' } });
    const disabled = makeNode({ disabled: true });
    const hidden = makeNode({ hidden: true });
    const negativeTab = makeNode({ tabindex: '-1' });
    const contentEditableFalse = makeNode({ attrs: { contenteditable: 'false' } });
    const root = {
        querySelectorAll(selector) {
            assert.equal(selector, FOCUSABLE_SELECTOR);
            return [
                visible,
                checkHidden,
                displayNone,
                visibilityHidden,
                ancestorHidden,
                ancestorInert,
                ancestorAriaHidden,
                ownAriaHidden,
                ownInert,
                disabled,
                hidden,
                negativeTab,
                contentEditableFalse,
            ];
        },
    };
    assert.deepEqual(focusableWithin(root), [visible]);
    for (const token of ['summary', 'audio[controls]', 'video[controls]', '[contenteditable]']) {
        assert.ok(FOCUSABLE_SELECTOR.includes(token), `FOCUSABLE_SELECTOR must include ${token}`);
    }
});

test('createFocusTrap exposes lifecycle without throwing outside a document', () => {
    const fakeRoot = {
        ownerDocument: {
            activeElement: null,
            addEventListener() {},
            removeEventListener() {},
        },
        querySelectorAll() {
            return [];
        },
    };
    const trap = createFocusTrap(fakeRoot, { scope: 'document' });
    assert.equal(trap.isActive(), false);
    trap.activate();
    assert.equal(trap.isActive(), true);
    trap.activate();
    assert.equal(trap.isActive(), true);
    trap.deactivate();
    assert.equal(trap.isActive(), false);
});
