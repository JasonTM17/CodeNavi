/**
 * Regressions for the fallback editor (BUG-UI-03 / BUG-UI-10):
 *  - document-level syntax tokenizer: /* ... *\/ block comments and Python
 *    """...""" / '''...''' strings across lines (tokenizeCodeLine stays
 *    byte-identical for plain lines).
 *  - applyAutoPair's collapsed skip-over branch.
 *  - planUndoableEdit content parity with the old direct `.value` assignment
 *    plus the execCommand / setRangeText / `.value` apply ladder.
 *  - ResizeObserver size writes coalesced into one animation frame and
 *    cancelled by dispose().
 */
import assert from 'node:assert/strict';
import test from 'node:test';

const {
    applyAutoPair,
    applySmartEnter,
    applyTabIndent,
    applyUndoableEdit,
    attachCodeEditorGutter,
    planUndoableEdit,
    tokenizeCodeDocument,
    tokenizeCodeLine,
} = await import('../../apps/web/src/components/code-editor-gutter.mjs');

/* ------------------------------------------------------------------ *
 * Tiny fake DOM (only the surface attachCodeEditorGutter touches).
 * ------------------------------------------------------------------ */

class FakeClassList {
    constructor(host) {
        this.host = host;
    }
    values() {
        return new Set(String(this.host.className || '').split(/\s+/).filter(Boolean));
    }
    add(...names) {
        const set = this.values();
        for (const name of names) set.add(name);
        this.host.className = [...set].join(' ');
    }
    remove(...names) {
        const set = this.values();
        for (const name of names) set.delete(name);
        this.host.className = [...set].join(' ');
    }
    contains(name) {
        return this.values().has(name);
    }
    toggle(name, force) {
        if (force === true) this.add(name);
        else if (force === false) this.remove(name);
        else if (this.contains(name)) this.remove(name);
        else this.add(name);
        return this.contains(name);
    }
}

class FakeStyle {
    constructor() {
        this.props = new Map();
        this.height = '';
        this.width = '';
        this.fontSize = '';
    }
    setProperty(key, value) {
        this.props.set(String(key), String(value));
    }
    getPropertyValue(key) {
        return this.props.get(String(key)) || '';
    }
}

function makeElement(tag) {
    const el = {
        tagName: String(tag).toUpperCase(),
        className: '',
        textContent: '',
        attributes: new Map(),
        children: [],
        listeners: new Map(),
        scrollTop: 0,
        scrollLeft: 0,
        clientWidth: 300,
        clientHeight: 120,
    };
    el.style = new FakeStyle();
    el.classList = new FakeClassList(el);
    el.setAttribute = (key, value) => el.attributes.set(String(key), String(value));
    el.getAttribute = (key) => (el.attributes.has(String(key)) ? el.attributes.get(String(key)) : null);
    el.hasAttribute = (key) => el.attributes.has(String(key));
    el.removeAttribute = (key) => el.attributes.delete(String(key));
    el.append = (...nodes) => {
        for (const node of nodes) {
            if (!node) continue;
            if (node.tagName === '#FRAGMENT') {
                el.children.push(...node.children);
                node.children = [];
            } else {
                el.children.push(node);
            }
        }
    };
    el.replaceChildren = (...nodes) => {
        el.children = [];
        el.append(...nodes);
    };
    el.addEventListener = (type, fn) => {
        const list = el.listeners.get(type) || [];
        list.push(fn);
        el.listeners.set(type, list);
    };
    el.removeEventListener = (type, fn) => {
        const list = el.listeners.get(type) || [];
        el.listeners.set(type, list.filter((entry) => entry !== fn));
    };
    return el;
}

function makeDocument() {
    return {
        createElement: (tag) => makeElement(tag),
        createDocumentFragment: () => makeElement('#fragment'),
        createTextNode: (text) => ({ nodeType: 3, tagName: '#TEXT', textContent: String(text) }),
    };
}

class FakeTextarea {
    constructor(value = '') {
        this.value_ = value;
        this.valueWrites = 0;
        this.selectionStart = value.length;
        this.selectionEnd = value.length;
        this.scrollTop = 12;
        this.scrollLeft = 3;
        this.clientWidth = 300;
        this.clientHeight = 120;
        this.attributes = new Map();
        this.listeners = new Map();
        this.style = new FakeStyle();
        this.className = '';
        this.classList = new FakeClassList(this);
    }
    get value() {
        return this.value_;
    }
    set value(next) {
        this.valueWrites += 1;
        this.value_ = String(next);
    }
    setSelectionRange(start, end) {
        this.selectionStart = start;
        this.selectionEnd = end;
    }
    setRangeText(insert, start, end) {
        this.rangeTextCalls = (this.rangeTextCalls || 0) + 1;
        this.value = this.value.slice(0, start) + insert + this.value.slice(end);
        this.selectionStart = start + insert.length;
        this.selectionEnd = this.selectionStart;
    }
    setAttribute(key, value) {
        this.attributes.set(String(key), String(value));
    }
    getAttribute(key) {
        return this.attributes.has(String(key)) ? this.attributes.get(String(key)) : null;
    }
    hasAttribute(key) {
        return this.attributes.has(String(key));
    }
    addEventListener(type, fn) {
        const list = this.listeners.get(type) || [];
        list.push(fn);
        this.listeners.set(type, list);
    }
    removeEventListener(type, fn) {
        const list = this.listeners.get(type) || [];
        this.listeners.set(type, list.filter((entry) => entry !== fn));
    }
    dispatchEvent(type, props = {}) {
        const event = {
            type,
            target: this,
            defaultPrevented: false,
            preventDefault() {
                this.defaultPrevented = true;
            },
            ...props,
        };
        for (const fn of this.listeners.get(type) || []) fn(event);
        return event;
    }
}

/** Run `fn` with temporary global replacements, always restoring them. */
function withGlobals(overrides, fn) {
    const saved = new Map();
    for (const [key, value] of Object.entries(overrides)) {
        saved.set(key, globalThis[key]);
        if (value === undefined) delete globalThis[key];
        else globalThis[key] = value;
    }
    try {
        return fn();
    } finally {
        for (const [key, value] of saved) {
            if (value === undefined) delete globalThis[key];
            else globalThis[key] = value;
        }
    }
}

/* ------------------------------------------------------------------ *
 * Syntax: document-level block comments + docstrings
 * ------------------------------------------------------------------ */

test('tokenizeCodeDocument marks single-line and multi-line block comments', () => {
    const cpp = tokenizeCodeDocument('int a; /* open\nstill comment\nend */ int b;', 'cpp');
    assert.equal(cpp.length, 3);
    assert.deepEqual(cpp[0].slice(-1), [{ kind: 'cmt', text: '/* open' }]);
    assert.deepEqual(cpp[1], [{ kind: 'cmt', text: 'still comment' }]);
    assert.deepEqual(cpp[2][0], { kind: 'cmt', text: 'end */' });
    assert.ok(cpp[2].some((tok) => tok.kind === 'kw' && tok.text === 'int'));

    const js = tokenizeCodeDocument('/* x */ const y = 1;', 'javascript');
    assert.deepEqual(js[0][0], { kind: 'cmt', text: '/* x */' });
    assert.ok(js[0].some((tok) => tok.kind === 'kw' && tok.text === 'const'));

    // SQL has no /* */ comments: the same text stays plain.
    const sql = tokenizeCodeDocument('/* x */', 'sql');
    assert.equal(sql[0].some((tok) => tok.kind === 'cmt'), false);
});

test('tokenizeCodeDocument marks Python triple-quoted strings across lines', () => {
    const doc = tokenizeCodeDocument(
        'def f():\n    """line one\n    line two\n    line three"""\n    return 1',
        'python',
    );
    assert.equal(doc.length, 5);
    assert.equal(doc[0][0].kind, 'kw');
    const docLines = doc.slice(1, 4);
    for (const line of docLines) {
        assert.ok(line.some((tok) => tok.kind === 'str'));
    }
    assert.equal(docLines[0].slice(-1)[0].text, '"""line one');
    assert.equal(docLines[1][0].text, '    line two');
    assert.equal(docLines[2].slice(-1)[0].text, '    line three"""');
    assert.ok(doc[4].some((tok) => tok.kind === 'kw' && tok.text === 'return'));

    const single = tokenizeCodeDocument("'''doc'''", 'python');
    assert.deepEqual(single[0], [{ kind: 'str', text: "'''doc'''" }]);

    const multilineSingle = tokenizeCodeDocument("'''a\nb\nc'''", 'python');
    assert.deepEqual(multilineSingle, [
        [{ kind: 'str', text: "'''a" }],
        [{ kind: 'str', text: 'b' }],
        [{ kind: 'str', text: "c'''" }],
    ]);
});

test('tokenizeCodeDocument carries JS template-literal state across lines', () => {
    const lines = ['const q = `select', '  id, name', 'from problems`; done'];
    const tokens = tokenizeCodeDocument(lines.join('\n'), 'javascript');
    assert.deepEqual(tokens[1], [{ kind: 'str', text: '  id, name' }]);
    assert.deepEqual(tokens[2], [
        { kind: 'str', text: 'from problems`' },
        { kind: 'plain', text: '; done' },
    ]);
});

test('tokenizeCodeLine stays byte-identical for plain lines and now marks single-line multiline syntax', () => {
    const line = 'const value = fn(42) + "hi"; // done';
    assert.deepEqual(tokenizeCodeLine(line, 'javascript'), [
        { kind: 'kw', text: 'const' },
        { kind: 'plain', text: ' value = ' },
        { kind: 'fn', text: 'fn' },
        { kind: 'plain', text: '(' },
        { kind: 'num', text: '42' },
        { kind: 'plain', text: ') + ' },
        { kind: 'str', text: '"hi"' },
        { kind: 'plain', text: '; ' },
        { kind: 'cmt', text: '// done' },
    ]);
    // Document tokenizer must not change single-line output either.
    assert.deepEqual(tokenizeCodeDocument(line, 'javascript'), [tokenizeCodeLine(line, 'javascript')]);
    assert.deepEqual(tokenizeCodeLine('', 'python'), []);

    // The intended (and now covered) change for line mode: a block comment or
    // Python docstring that opens AND closes on one line is a comment/string,
    // where the old stateless tokenizer emitted `plain`.
    assert.deepEqual(tokenizeCodeLine('/* x */ y', 'javascript'), [
        { kind: 'cmt', text: '/* x */' },
        { kind: 'plain', text: ' y' },
    ]);
    assert.deepEqual(tokenizeCodeLine('"""doc"""', 'python'), [{ kind: 'str', text: '"""doc"""' }]);
});

/* ------------------------------------------------------------------ *
 * applyAutoPair: four pairs + collapsed skip-over branch
 * ------------------------------------------------------------------ */

test('applyAutoPair inserts each closing delimiter and keeps the caret inside', () => {
    for (const [key, close] of [['(', ')'], ['{', '}'], ['[', ']'], ['"', '"']]) {
        const paired = applyAutoPair('', 0, 0, key);
        assert.deepEqual(paired, {
            value: `${key}${close}`,
            selectionStart: 1,
            selectionEnd: 1,
        });
    }

    // Wrapping a selection keeps it selected between the inserted delimiters.
    assert.deepEqual(applyAutoPair('ab', 0, 2, '['), {
        value: '[ab]',
        selectionStart: 1,
        selectionEnd: 3,
    });
    assert.equal(applyAutoPair('abc', 3, 3, '"'), null);
});

test('applyAutoPair types through an existing closing delimiter', () => {
    for (const [text, caret, key] of [['fn()', 3, ')'], ['{}', 1, '}'], ['[]', 1, ']'], ['""', 1, '"']]) {
        assert.deepEqual(applyAutoPair(text, caret, caret, key), {
            value: text,
            selectionStart: caret + 1,
            selectionEnd: caret + 1,
        });
    }
});

/* ------------------------------------------------------------------ *
 * planUndoableEdit content parity
 * ------------------------------------------------------------------ */

test('planUndoableEdit keeps the transformed content and caret for real edits', () => {
    const cases = [
        // Tab indent at a collapsed caret -> pure insert.
        ['x = 1', 2, 2, applyTabIndent('x = 1', 2, 2, false), 'insert'],
        // Shift+Tab outdent at column 4 -> pure delete.
        ['    x', 4, 4, applyTabIndent('    x', 4, 4, true), 'delete'],
        // Smart Enter before a block opener -> pure insert.
        ['if (x) {', 8, 8, applySmartEnter('if (x) {', 8, 8), 'insert'],
        // Auto-pair at a collapsed caret -> pure insert.
        ['fn', 2, 2, applyAutoPair('fn', 2, 2, '('), 'insert'],
        // Auto-pair wrapping a selection -> replace.
        ['hello world', 0, 5, applyAutoPair('hello world', 0, 5, '"'), 'replace'],
        // Typing through an existing closer -> no text change, caret only.
        ['fn()', 3, 3, applyAutoPair('fn()', 3, 3, ')'), 'insert'],
    ];
    for (const [text, start, end, next, kind] of cases) {
        const plan = planUndoableEdit(text, start, end, next);
        assert.equal(plan.value, next.value, `plan value equals transformed value for ${JSON.stringify(text)}`);
        assert.equal(plan.previous, text);
        assert.equal(plan.kind, kind);
        assert.deepEqual(plan.caret, { start: next.selectionStart, end: next.selectionEnd });
        // Reproducing the single-region edit from the plan yields the exact value.
        assert.equal(
            text.slice(0, plan.edit.start) + plan.edit.insert + text.slice(plan.edit.end),
            next.value,
        );
    }

    // No-op caret move carries an empty edit region.
    const skip = planUndoableEdit('fn()', 3, 3, applyAutoPair('fn()', 3, 3, ')'));
    assert.deepEqual(skip.edit, { start: 4, end: 4, insert: '' });
});

/* ------------------------------------------------------------------ *
 * applyUndoableEdit: execCommand -> setRangeText -> .value ladder
 * ------------------------------------------------------------------ */

test('applyUndoableEdit prefers execCommand insertText and trusts only the real value', () => {
    const ta = new FakeTextarea('x = 1');
    ta.setSelectionRange(2, 2);
    const plan = planUndoableEdit('x = 1', 2, 2, applyTabIndent('x = 1', 2, 2, false));
    const calls = [];
    const doc = {
        execCommand(command, showUi, value) {
            calls.push([command, value]);
            ta.value_ = ta.value.slice(0, ta.selectionStart) + value + ta.value.slice(ta.selectionEnd);
            return true;
        },
    };
    assert.equal(applyUndoableEdit(ta, plan, doc), true);
    assert.deepEqual(calls, [['insertText', '    ']]);
    assert.equal(ta.value, plan.value);
    assert.equal(ta.rangeTextCalls, undefined, 'setRangeText not needed when execCommand succeeds');
    assert.equal(ta.valueWrites, 0, 'no wholesale .value assignment on the native path');
    assert.equal(ta.selectionStart, plan.caret.start);
    assert.equal(ta.selectionEnd, plan.caret.end);
    assert.equal(ta.scrollTop, 12);
    assert.equal(ta.scrollLeft, 3);
});

test('applyUndoableEdit uses execCommand delete for removals', () => {
    const ta = new FakeTextarea('    x');
    ta.setSelectionRange(4, 4);
    const plan = planUndoableEdit('    x', 4, 4, applyTabIndent('    x', 4, 4, true));
    const calls = [];
    const doc = {
        execCommand(command, showUi, value) {
            calls.push([command, value]);
            ta.value_ = ta.value.slice(0, ta.selectionStart) + ta.value.slice(ta.selectionEnd);
            return true;
        },
    };
    applyUndoableEdit(ta, plan, doc);
    assert.deepEqual(calls, [['delete', '']]);
    assert.equal(ta.value, 'x');
    assert.equal(ta.selectionStart, 0);
});

test('applyUndoableEdit falls back to setRangeText then .value', () => {
    // execCommand refuses (returns false, no mutation) -> setRangeText.
    const ta = new FakeTextarea('x = 1');
    ta.setSelectionRange(2, 2);
    const plan = planUndoableEdit('x = 1', 2, 2, applyTabIndent('x = 1', 2, 2, false));
    applyUndoableEdit(ta, plan, { execCommand: () => false });
    assert.equal(ta.value, plan.value);
    assert.equal(ta.rangeTextCalls, 1);

    // No execCommand at all -> setRangeText.
    const ta2 = new FakeTextarea('x = 1');
    ta2.setSelectionRange(2, 2);
    const plan2 = planUndoableEdit('x = 1', 2, 2, applyTabIndent('x = 1', 2, 2, false));
    applyUndoableEdit(ta2, plan2, {});
    assert.equal(ta2.value, plan2.value);
    assert.equal(ta2.rangeTextCalls, 1);

    // Neither execCommand nor setRangeText (JSDOM / plain objects) -> .value.
    const plain = {
        value: 'x = 1',
        selectionStart: 2,
        selectionEnd: 2,
        setSelectionRange(start, end) {
            this.selectionStart = start;
            this.selectionEnd = end;
        },
    };
    const plan3 = planUndoableEdit('x = 1', 2, 2, applyTabIndent('x = 1', 2, 2, false));
    applyUndoableEdit(plain, plan3, {});
    assert.equal(plain.value, plan3.value);
    assert.equal(plain.selectionStart, plan3.caret.start);
});

/* ------------------------------------------------------------------ *
 * Wiring: gutter render + keydown path uses the undo-safe ladder
 * ------------------------------------------------------------------ */

test('attachCodeEditorGutter renders document-level tokens and edits undo-safely', () => {
    const doc = makeDocument();
    const textarea = new FakeTextarea('/* open\nstill */ int main() {\n    return 0;\n}');
    const inputs = [];
    let nativeCalls = 0;
    doc.execCommand = (command, showUi, value) => {
        nativeCalls += 1;
        assert.equal(command, 'insertText');
        textarea.value_ = textarea.value.slice(0, textarea.selectionStart) + value + textarea.value.slice(textarea.selectionEnd);
        return true;
    };

    withGlobals({ document: doc, ResizeObserver: undefined }, () => {
        const handle = attachCodeEditorGutter({
            textarea,
            runtimeId: () => 'cpp',
            onInput: () => inputs.push(textarea.value),
        });

        // Multi-line block comment tokens reach the highlight overlay.
        const spans = handle.surface.children[1].children[0].children.filter(
            (node) => typeof node.className === 'string' && node.className.startsWith('cn-hl-'),
        );
        const comments = spans.filter((node) => node.className === 'cn-hl-cmt').map((node) => node.textContent);
        assert.deepEqual(comments, ['/* open', 'still */']);

        // Tab at the caret goes through execCommand, not a wholesale `.value`.
        textarea.setSelectionRange(0, 0);
        const writesBefore = textarea.valueWrites;
        textarea.dispatchEvent('keydown', { key: 'Tab', shiftKey: false, ctrlKey: false, altKey: false });
        assert.equal(nativeCalls, 1, 'execCommand used for the Tab insert');
        assert.equal(textarea.valueWrites, writesBefore, 'no direct .value assignment on the native path');
        assert.equal(textarea.value.slice(0, 8), '    /* o');
        assert.equal(inputs.length, 1, 'onInput fires once per applied edit');
        handle.dispose();
    });
});

test('onInput stays once per edit when execCommand fires a native input event', () => {
    const doc = makeDocument();
    const textarea = new FakeTextarea('x = 1');
    const inputs = [];
    let callerInputEvents = 0;
    textarea.addEventListener('input', () => {
        callerInputEvents += 1;
    });
    doc.execCommand = (command, showUi, value) => {
        textarea.value_ = textarea.value.slice(0, textarea.selectionStart) + value + textarea.value.slice(textarea.selectionEnd);
        textarea.dispatchEvent('input');
        return true;
    };

    withGlobals({ document: doc, ResizeObserver: undefined }, () => {
        const handle = attachCodeEditorGutter({
            textarea,
            onInput: () => inputs.push(textarea.value),
        });
        // The caller-style input listener was registered before attach; Tab
        // must notify it exactly once through the native event, not twice.
        callerInputEvents = 0;
        textarea.setSelectionRange(2, 2);
        textarea.dispatchEvent('keydown', { key: 'Tab', shiftKey: false, ctrlKey: false, altKey: false });
        assert.equal(callerInputEvents, 1, 'native input reached the caller listener once');
        assert.equal(inputs.length, 0, 'onInput suppressed when the native input already notified');
        assert.equal(textarea.value, 'x     = 1');
        handle.dispose();
    });
});

/* ------------------------------------------------------------------ *
 * ResizeObserver coalescing + dispose cancellation
 * ------------------------------------------------------------------ */

test('ResizeObserver size writes coalesce into one frame and dispose cancels it', () => {
    const doc = makeDocument();
    const textarea = new FakeTextarea('x');
    const frames = new Map();
    const cancelled = [];
    let nextFrameId = 0;
    const observers = [];
    class FakeResizeObserver {
        constructor(callback) {
            this.callback = callback;
            observers.push(this);
        }
        observe(target) {
            this.target = target;
        }
        disconnect() {
            this.disconnected = true;
        }
        fire() {
            this.callback();
        }
    }

    withGlobals(
        {
            document: doc,
            ResizeObserver: FakeResizeObserver,
            requestAnimationFrame: (fn) => {
                nextFrameId += 1;
                frames.set(nextFrameId, fn);
                return nextFrameId;
            },
            cancelAnimationFrame: (id) => {
                cancelled.push(id);
                frames.delete(id);
            },
        },
        () => {
            const handle = attachCodeEditorGutter({ textarea });
            const observer = observers[0];
            observer.fire();
            observer.fire();
            assert.equal(frames.size, 1, 'two resize notifications queue one frame');
            assert.equal(observer.target, textarea);

            const [id, frame] = [...frames.entries()][0];
            frame();
            frames.delete(id);
            assert.equal(handle.surface.children[0].style.height, '120px');

            observer.fire();
            assert.equal(frames.size, 1, 'a new frame is queued after the previous one ran');
            const pendingId = [...frames.keys()][0];
            handle.dispose();
            assert.deepEqual(cancelled, [pendingId]);
            assert.equal(observer.disconnected, true);
            assert.equal(frames.size, 0, 'dispose cancels the queued frame');

            observer.fire();
            assert.equal(frames.size, 0, 'a disposed editor never queues another frame');
        },
    );
});
