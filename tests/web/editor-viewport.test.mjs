/**
 * Phase 2 / BUG-UI-02 — fallback-editor reveal + tab-size helpers.
 * These live outside code-editor-gutter.mjs because that file is at the
 * universal 600-LOC ceiling; the controller exposes them on the editor facade.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
    applyEditorTabSize,
    offsetForLineColumn,
    revealLineInTextarea,
} from '../../apps/web/src/components/code-editor-viewport.mjs';

function fakeTextarea(value, { clientHeight = 200, lineHeight = '20px', fontSize = '14px' } = {}) {
    const calls = [];
    return {
        value,
        clientHeight,
        scrollTop: 0,
        style: {
            props: {},
            setProperty(key, next) {
                this.props[key] = next;
            },
        },
        selection: null,
        calls,
        focus() {
            calls.push('focus');
        },
        setSelectionRange(start, end) {
            this.selection = [start, end];
        },
        _metrics: { lineHeight, fontSize },
    };
}

globalThis.getComputedStyle = (node) => ({
    lineHeight: node?._metrics?.lineHeight ?? 'normal',
    fontSize: node?._metrics?.fontSize ?? '16px',
});

test('offsetForLineColumn maps 1-based line/column to a text offset', () => {
    const text = 'abc\ndef\nghi';
    assert.equal(offsetForLineColumn(text, 1, 1), 0);
    assert.equal(offsetForLineColumn(text, 1, 3), 2);
    assert.equal(offsetForLineColumn(text, 2, 1), 4);
    assert.equal(offsetForLineColumn(text, 3, 2), 9);
});

test('offsetForLineColumn clamps columns and past-the-end lines instead of throwing', () => {
    const text = 'abc\ndef';
    assert.equal(offsetForLineColumn(text, 1, 99), 3, 'column past end of line clamps to line end');
    assert.equal(offsetForLineColumn(text, 99, 1), text.length, 'line past EOF lands at document end');
    assert.equal(offsetForLineColumn(text, 0, 0), 0, 'non-positive line/column clamps to the first character');
    assert.equal(offsetForLineColumn('', 5, 5), 0, 'empty document stays at offset 0');
    assert.equal(offsetForLineColumn(text, Number.NaN, Number.NaN), 0, 'NaN clamps to the start');
});

test('revealLineInTextarea focuses, selects the line/column and scrolls it into view', () => {
    const lines = Array.from({ length: 60 }, (_, index) => `line ${index + 1}`).join('\n');
    const area = fakeTextarea(lines, { clientHeight: 100, lineHeight: '20px' });
    const offset = revealLineInTextarea(area, 40, 3);
    assert.equal(typeof offset, 'number');
    assert.deepEqual(area.selection, [offset, offset], 'caret collapses onto the revealed offset');
    assert.equal(area.calls.includes('focus'), true, 'the editor takes focus so typing continues there');
    assert.equal(offset, offsetForLineColumn(lines, 40, 3));
    assert.ok(area.scrollTop > 0, `line 40 must be scrolled into view, got ${area.scrollTop}`);
    assert.ok(area.scrollTop <= (40 - 1) * 20, 'scroll lands above the target line, never past it');
});

test('revealLineInTextarea keeps the scroll position when the line is already visible', () => {
    const area = fakeTextarea('a\nb\nc', { clientHeight: 500, lineHeight: '20px' });
    area.scrollTop = 0;
    revealLineInTextarea(area, 2, 1);
    assert.equal(area.scrollTop, 0);
});

test('revealLineInTextarea refuses a host it cannot drive', () => {
    assert.equal(revealLineInTextarea(null, 3, 1), null);
    assert.equal(revealLineInTextarea({ value: 'x' }, 3, 1), null);
});

test('applyEditorTabSize accepts 2/4/8 and falls back to 4 for anything else', () => {
    const area = fakeTextarea('');
    assert.equal(applyEditorTabSize(area, 2), true);
    assert.equal(area.style.props['tab-size'], '2');
    applyEditorTabSize(area, 8);
    assert.equal(area.style.props['tab-size'], '8');
    applyEditorTabSize(area, '4');
    assert.equal(area.style.props['tab-size'], '4');
    for (const bad of [0, 3, 16, null, undefined, 'x']) {
        applyEditorTabSize(area, bad);
        assert.equal(area.style.props['tab-size'], '4', `invalid tab size ${String(bad)} falls back to 4`);
    }
    assert.equal(applyEditorTabSize({}, 4), false, 'no style surface means no write');
});
