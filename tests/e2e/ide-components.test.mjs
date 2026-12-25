/**
 * Unit tests for the pure helpers powering the LeetCode-inspired IDE UX:
 *  - components/code-editor-gutter.mjs: cursorPositionOf, applyTabIndent
 *  - components/problem-drawer.mjs: pickAdjacentProblem, pickRandomProblem
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { cursorPositionOf, applyTabIndent, INDENT_UNIT } = await import(
    '../../apps/web/src/components/code-editor-gutter.mjs'
);

test('cursorPositionOf tracks 1-based line, column and total lines', () => {
    assert.deepEqual(cursorPositionOf('', 0), { line: 1, column: 1, totalLines: 1 });
    assert.deepEqual(cursorPositionOf('abc\ndef\nghi', 0), { line: 1, column: 1, totalLines: 3 });
    assert.deepEqual(cursorPositionOf('abc\ndef\nghi', 4), { line: 2, column: 1, totalLines: 3 });
    assert.deepEqual(cursorPositionOf('abc\ndef\nghi', 6), { line: 2, column: 3, totalLines: 3 });
    assert.deepEqual(cursorPositionOf('abc\ndef\nghi', 99), { line: 3, column: 4, totalLines: 3 });
    assert.deepEqual(cursorPositionOf('a\nb\n', 4), { line: 3, column: 1, totalLines: 3 });
});

test('applyTabIndent inserts spaces for collapsed caret and indents/dedents multiline selections', () => {
    const single = applyTabIndent('x = 1', 2, 2, false);
    assert.equal(single.value, `x ${INDENT_UNIT}= 1`);
    assert.equal(single.selectionStart, 2 + INDENT_UNIT.length);
    assert.equal(single.selectionEnd, 2 + INDENT_UNIT.length);

    const multi = applyTabIndent('a\nb\nc', 0, 3, false);
    assert.equal(multi.value, '    a\n    b\nc');
    assert.equal(multi.selectionStart, 4);
    assert.equal(multi.selectionEnd, 11);

    const dedented = applyTabIndent('    a\n  b\n\tc', 4, 12, true);
    assert.equal(dedented.value, 'a\nb\nc');
    assert.equal(dedented.selectionStart, 0);
    assert.equal(dedented.selectionEnd, 5);
});

test('applyTabIndent does not indent a line when the selection ends at its column 0', () => {
    const indented = applyTabIndent('a\nb', 0, 2, false);
    assert.equal(indented.value, `    a\nb`);
    assert.equal(indented.selectionStart, 4);
    assert.equal(indented.selectionEnd, 6);

    const dedented = applyTabIndent('    a\nb', 0, 6, true);
    assert.equal(dedented.value, 'a\nb');
    assert.equal(dedented.selectionStart, 0);
    assert.equal(dedented.selectionEnd, 2);

    const wholeLines = applyTabIndent('a\nb', 0, 3, false);
    assert.equal(wholeLines.value, '    a\n    b');
    assert.equal(wholeLines.selectionStart, 4);
    assert.equal(wholeLines.selectionEnd, 11);
});

test('icon helper exposes a unique, uniform icon set', async () => {
    const { iconNames } = await import('../../apps/web/src/core/ui/icons.mjs');
    const names = iconNames();
    assert.ok(names.length >= 15);
    assert.equal(new Set(names).size, names.length, 'icon names stay unique');
    for (const name of ['search', 'checkCircle', 'clock', 'copy', 'play', 'sun', 'moon', 'code', 'layers']) {
        assert.ok(names.includes(name), `missing icon: ${name}`);
    }
});

test('problem-drawer navigation helpers stay deterministic when given explicit items', async () => {
    globalThis.location = {
        pathname: '/codenavi/problems/2',
        href: 'http://localhost/codenavi/problems/2',
        origin: 'http://localhost',
    };
    const { pickAdjacentProblem, pickRandomProblem } = await import(
        '../../apps/web/src/components/problem-drawer.mjs'
    );
    const items = [
        { problemId: 1, progress: 'solved' },
        { problemId: 2, progress: 'attempted' },
        { problemId: 3, progress: 'unattempted' },
    ];
    assert.equal(pickAdjacentProblem(items, 2, 'prev').problemId, 1);
    assert.equal(pickAdjacentProblem(items, 1, 'prev').problemId, 3);
    assert.equal(pickAdjacentProblem(items, 3, 'next').problemId, 1);
    assert.equal(pickAdjacentProblem([], 1, 'next'), null);
    // Prefers unsolved problems and excludes current ID.
    assert.equal(pickRandomProblem(items, 2, () => 0).problemId, 3);
    // Falls back to any other problem when all others are solved.
    const solved = items.map((x) => ({ ...x, progress: 'solved' }));
    assert.equal(pickRandomProblem(solved, 2, () => 0).problemId, 1);
});
