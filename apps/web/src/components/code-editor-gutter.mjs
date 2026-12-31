/**
 * Pure helpers + DOM wiring for a synced line-number gutter, Tab/Shift+Tab
 * indentation, smart Enter auto-indent, bracket/quote auto-pairing, Ctrl+/
 * comment toggling and live Ln/Col cursor readout around the fallback
 * <textarea> editor. When Monaco mounts, callers hide the wrapper surface and
 * keep the original <textarea> untouched.
 *
 * Node-safe: pure helpers can be imported without a browser DOM.
 */

import { syntaxLanguageForRuntime, tokenizeCodeDocument, tokenizeCodeLine } from './code-editor-syntax.mjs';

export { syntaxLanguageForRuntime, tokenizeCodeDocument, tokenizeCodeLine };

export const INDENT_UNIT = '    ';

const OPEN_TO_CLOSE = Object.freeze({
    '(': ')',
    '[': ']',
    '{': '}',
    '"': '"',
    "'": "'",
});
const CLOSERS = new Set([')', ']', '}', '"', "'"]);
const BLOCK_OPENERS = new Set(['{', ':', '(', '[']);

/** Compute 1-based line, 1-based column, and total line count for a textarea cursor. */
export function cursorPositionOf(text, selectionStart = 0) {
    const src = String(text ?? '');
    const pos = Math.max(0, Math.min(src.length, Number(selectionStart) || 0));
    let line = 1;
    let lastNewline = -1;
    for (let i = 0; i < pos; i++) {
        if (src.charCodeAt(i) === 10) {
            line += 1;
            lastNewline = i;
        }
    }
    let totalLines = line;
    for (let i = pos; i < src.length; i++) {
        if (src.charCodeAt(i) === 10) totalLines += 1;
    }
    return {
        line,
        column: pos - lastNewline,
        totalLines,
    };
}

/**
 * Pure Tab / Shift+Tab transform for plain-text code editing.
 * Returns { value, selectionStart, selectionEnd }.
 */
export function applyTabIndent(text, selectionStart, selectionEnd, dedent = false, unit = INDENT_UNIT) {
    const src = String(text ?? '');
    const start = Math.max(0, Math.min(src.length, Number(selectionStart) || 0));
    const end = Math.max(start, Math.min(src.length, Number(selectionEnd) || start));
    const multiLine = src.slice(start, end).includes('\n');

    if (!dedent && !multiLine && start === end) {
        return {
            value: src.slice(0, start) + unit + src.slice(end),
            selectionStart: start + unit.length,
            selectionEnd: start + unit.length,
        };
    }

    // A selection that ends exactly at column 0 of the next line (right after
    // its trailing newline) does not own that next line; leave it untouched.
    const effectiveEnd = end > start && src.charCodeAt(end - 1) === 10 ? end - 1 : end;
    const lineStart = src.lastIndexOf('\n', Math.max(0, start - 1)) + 1;
    const rawLineEnd = src.indexOf('\n', effectiveEnd);
    const lineEnd = rawLineEnd === -1 ? src.length : rawLineEnd;
    const block = src.slice(lineStart, lineEnd);
    const lines = block.split('\n');
    let startDelta = 0;
    let totalDelta = 0;

    const updated = lines.map((line, index) => {
        if (dedent) {
            let remove = 0;
            if (line.startsWith('\t')) remove = 1;
            else {
                while (remove < unit.length && line[remove] === ' ') remove += 1;
            }
            if (index === 0) startDelta = -Math.min(remove, Math.max(0, start - lineStart));
            totalDelta -= remove;
            return line.slice(remove);
        }
        if (index === 0) startDelta = unit.length;
        totalDelta += unit.length;
        return unit + line;
    });

    const nextBlock = updated.join('\n');
    return {
        value: src.slice(0, lineStart) + nextBlock + src.slice(lineEnd),
        selectionStart: Math.max(lineStart, start + startDelta),
        selectionEnd: Math.max(lineStart, end + totalDelta),
    };
}

/**
 * Pure smart-Enter transform: matches current line indentation, adds an extra
 * indent after `{`, `:`, `(`, or `[`, and splits `{|}` cleanly onto 3 lines.
 */
export function applySmartEnter(text, selectionStart, selectionEnd, unit = INDENT_UNIT) {
    const src = String(text ?? '');
    const start = Math.max(0, Math.min(src.length, Number(selectionStart) || 0));
    const end = Math.max(start, Math.min(src.length, Number(selectionEnd) || start));
    const lineStart = src.lastIndexOf('\n', Math.max(0, start - 1)) + 1;
    const lineBefore = src.slice(lineStart, start);
    const indentMatch = /^[ \t]*/.exec(lineBefore);
    const baseIndent = indentMatch ? indentMatch[0] : '';
    const trimmed = lineBefore.trimEnd();
    const lastChar = trimmed ? trimmed[trimmed.length - 1] : '';
    const nextChar = src[end] || '';
    const opensBlock = BLOCK_OPENERS.has(lastChar);
    const innerIndent = opensBlock ? baseIndent + unit : baseIndent;

    if (
        (lastChar === '{' && nextChar === '}') ||
        (lastChar === '[' && nextChar === ']') ||
        (lastChar === '(' && nextChar === ')')
    ) {
        const insert = `\n${innerIndent}\n${baseIndent}`;
        const caret = start + 1 + innerIndent.length;
        return { value: src.slice(0, start) + insert + src.slice(end), selectionStart: caret, selectionEnd: caret };
    }

    const insert = `\n${innerIndent}`;
    const caret = start + insert.length;
    return { value: src.slice(0, start) + insert + src.slice(end), selectionStart: caret, selectionEnd: caret };
}

/**
 * Pure bracket/quote auto-pairing and closing-delimiter skip-over.
 * Returns null when default browser handling should proceed.
 */
export function applyAutoPair(text, selectionStart, selectionEnd, key) {
    const src = String(text ?? '');
    const start = Math.max(0, Math.min(src.length, Number(selectionStart) || 0));
    const end = Math.max(start, Math.min(src.length, Number(selectionEnd) || start));

    // Skip over an existing closing delimiter when caret is collapsed:
    // typing `)`, `]`, `}`, `"` or `'` where that delimiter already sits.
    if (start === end && CLOSERS.has(key) && src[start] === key) {
        return { value: src, selectionStart: start + 1, selectionEnd: start + 1 };
    }

    if (!Object.hasOwn(OPEN_TO_CLOSE, key)) return null;
    const close = OPEN_TO_CLOSE[key];

    // Wrap non-empty selection in the pair.
    if (end > start) {
        const wrapped = `${key}${src.slice(start, end)}${close}`;
        return {
            value: src.slice(0, start) + wrapped + src.slice(end),
            selectionStart: start + 1,
            selectionEnd: end + 1,
        };
    }

    const prev = src[start - 1] || '';
    const next = src[start] || '';
    // Avoid auto-pairing quotes directly after an identifier character (e.g. apostrophe in text).
    if ((key === '"' || key === "'") && /[A-Za-z0-9_]/.test(prev)) return null;
    // Avoid auto-pairing before an identifier character.
    if (/[A-Za-z0-9_]/.test(next)) return null;

    return {
        value: src.slice(0, start) + key + close + src.slice(end),
        selectionStart: start + 1,
        selectionEnd: start + 1,
    };
}

/**
 * Pure Ctrl+/ line comment toggle across the selected line range.
 * Skips blank lines only when commenting mixed content; keeps caret/selection aligned.
 */
export function applyLineCommentToggle(text, selectionStart, selectionEnd, prefix = '//') {
    const src = String(text ?? '');
    const p = String(prefix || '//');
    const start = Math.max(0, Math.min(src.length, Number(selectionStart) || 0));
    const end = Math.max(start, Math.min(src.length, Number(selectionEnd) || start));
    const effectiveEnd = end > start && src.charCodeAt(end - 1) === 10 ? end - 1 : end;
    const lineStart = src.lastIndexOf('\n', Math.max(0, start - 1)) + 1;
    const rawLineEnd = src.indexOf('\n', effectiveEnd);
    const lineEnd = rawLineEnd === -1 ? src.length : rawLineEnd;
    const lines = src.slice(lineStart, lineEnd).split('\n');
    const nonEmpty = lines.filter((line) => line.trim().length > 0);
    const uncomment = nonEmpty.length > 0 && nonEmpty.every((line) => line.trimStart().startsWith(p));

    let firstDelta = 0;
    let totalDelta = 0;
    const updated = lines.map((line, index) => {
        if (!line.trim().length && nonEmpty.length > 0) return line;
        if (uncomment) {
            const lead = line.length - line.trimStart().length;
            const after = line.slice(lead + p.length);
            const stripSpace = after.startsWith(' ') ? 1 : 0;
            const remove = p.length + stripSpace;
            if (index === 0) firstDelta = -Math.min(remove, Math.max(0, start - lineStart - lead));
            totalDelta -= remove;
            return line.slice(0, lead) + after.slice(stripSpace);
        }
        const lead = line.length - line.trimStart().length;
        const insert = `${p} `;
        if (index === 0) firstDelta = start >= lineStart + lead ? insert.length : 0;
        totalDelta += insert.length;
        return line.slice(0, lead) + insert + line.slice(lead);
    });

    const nextBlock = updated.join('\n');
    return {
        value: src.slice(0, lineStart) + nextBlock + src.slice(lineEnd),
        selectionStart: Math.max(lineStart, start + firstDelta),
        selectionEnd: Math.max(lineStart, end + totalDelta),
    };
}

/**
 * Pure plan for an undo-preserving edit of `text` towards `next.value`.
 * Locates the single changed region so the browser can replay it through
 * `execCommand` / `setRangeText` and keep its native undo history.
 * Returns { value, previous, caret: { start, end }, kind, edit } where
 * `kind` is 'insert' | 'delete' | 'replace' and `edit` is the changed
 * region { start, end, insert } in the previous text.
 */
export function planUndoableEdit(text, selectionStart, selectionEnd, next) {
    const previous = String(text ?? '');
    const value = String(next?.value ?? '');
    const start = Number(next?.selectionStart ?? selectionStart) || 0;
    const end = Number(next?.selectionEnd ?? selectionEnd ?? start) || 0;
    const caretStart = Math.max(0, Math.min(value.length, start));
    const caretEnd = Math.max(caretStart, Math.min(value.length, end));

    const maxShared = Math.min(previous.length, value.length);
    let prefix = 0;
    while (prefix < maxShared && previous.charCodeAt(prefix) === value.charCodeAt(prefix)) prefix += 1;
    // Cap the shared suffix so the prefix and suffix never overlap.
    let suffix = 0;
    while (
        suffix < maxShared - prefix &&
        previous.charCodeAt(previous.length - 1 - suffix) === value.charCodeAt(value.length - 1 - suffix)
    ) {
        suffix += 1;
    }
    const edit = {
        start: prefix,
        end: previous.length - suffix,
        insert: value.slice(prefix, value.length - suffix),
    };
    const removed = edit.end > edit.start;
    const inserted = edit.insert.length > 0;
    const kind = removed && inserted ? 'replace' : removed ? 'delete' : 'insert';
    return { value, previous, caret: { start: caretStart, end: caretEnd }, kind, edit };
}

/**
 * Apply a planUndoableEdit() plan to a <textarea> without wiping its native
 * undo/redo stack. Uses `document.execCommand` when available (and verifies the
 * resulting value), then `setRangeText`, and only then direct `.value`
 * assignment for environments without either (older browsers, node tests).
 * Only the execCommand path keeps the browser undo stack; the fallbacks
 * guarantee exact content, not an undo entry. Selection and scroll are
 * restored like the previous `.value` implementation.
 */
export function applyUndoableEdit(textarea, plan, doc = globalThis.document) {
    if (!textarea || !plan) return false;
    const target = plan.value;
    const scrollTop = textarea.scrollTop;
    const scrollLeft = textarea.scrollLeft;

    if (textarea.value !== target) {
        const edit = plan.edit;
        let native = false;
        if (typeof doc?.execCommand === 'function' && typeof textarea.setSelectionRange === 'function') {
            textarea.setSelectionRange(edit.start, edit.end);
            try {
                native = plan.kind === 'delete'
                    ? Boolean(doc.execCommand('delete', false, ''))
                    : Boolean(doc.execCommand('insertText', false, edit.insert));
            } catch {
                native = false;
            }
            // Trust the boolean only when the buffer actually matches the plan.
            native = native && textarea.value === target;
        }        if (!native && textarea.value !== target) {
            // Content-correct fallback when execCommand is unavailable or refused.
            // Put the buffer back first, then splice via setRangeText (preferred
            // over wholesale `.value`; Chromium does not record an undo entry for
            // it, so execCommand stays the primary undo-preserving path).
            if (textarea.value !== plan.previous) textarea.value = plan.previous;
            if (typeof textarea.setRangeText === 'function') {
                textarea.setRangeText(edit.insert, edit.start, edit.end, 'end');
            }
        }
        if (textarea.value !== target) textarea.value = target;
    }

    textarea.setSelectionRange?.(plan.caret.start, plan.caret.end);
    textarea.scrollTop = scrollTop;
    textarea.scrollLeft = scrollLeft;
    return true;
}

/** Map a CodeNavi runtime id to its single-line comment token. */
export function commentPrefixForRuntime(runtimeId) {
    if (runtimeId === 'python') return '#';
    if (runtimeId === 'postgresql' || runtimeId === 'mysql') return '--';
    return '//';
}

/**
 * Wrap an existing <textarea> with a synced line-number gutter, optional
 * syntax-highlighting overlay, and VS Code-style status bar.
 * Returns { surface, statusBar, sync, setFontSize, dispose }.
 */
export function attachCodeEditorGutter({
    textarea,
    onInput,
    runtimeLabel = () => '',
    commentPrefix = () => '//',
    runtimeId = null,
} = {}) {
    const gutter = document.createElement('div');
    gutter.className = 'cn-editor-gutter';
    gutter.setAttribute('aria-hidden', 'true');

    const highlightEl = document.createElement('pre');
    highlightEl.className = 'cn-editor-highlight';
    highlightEl.setAttribute('aria-hidden', 'true');

    const stage = document.createElement('div');
    stage.className = 'cn-editor-stage';
    const useHighlight = typeof runtimeId === 'function';
    if (useHighlight) {
        textarea.classList.add('has-highlight');
        stage.append(highlightEl, textarea);
    } else {
        stage.append(textarea);
    }

    const surface = document.createElement('div');
    surface.className = 'cn-editor-surface';
    surface.append(gutter, stage);

    const cursorLabel = document.createElement('span');
    cursorLabel.className = 'cn-editor-cursor';
    const metaLabel = document.createElement('span');
    metaLabel.className = 'cn-editor-langmeta';

    const statusBar = document.createElement('div');
    statusBar.className = 'cn-editor-statusbar';
    statusBar.append(cursorLabel, metaLabel);

    let lastLineCount = -1;
    let lastActiveLine = -1;
    let lastHighlightText = null;
    let lastHighlightLang = null;

    function syncHighlight() {
        if (!useHighlight) return;
        const text = textarea.value;
        const lang = syntaxLanguageForRuntime(runtimeId());
        if (text === lastHighlightText && lang === lastHighlightLang) {
            highlightEl.scrollTop = textarea.scrollTop;
            highlightEl.scrollLeft = textarea.scrollLeft;
            return;
        }
        lastHighlightText = text;
        lastHighlightLang = lang;
        const frag = document.createDocumentFragment();
        const lines = text.split('\n');
        const lineTokens = tokenizeCodeDocument(text, lang);
        for (let i = 0; i < lines.length; i++) {
            for (const tok of lineTokens[i] || []) {
                if (tok.kind === 'plain') {
                    frag.append(document.createTextNode(tok.text));
                } else {
                    const span = document.createElement('span');
                    span.className = `cn-hl-${tok.kind}`;
                    span.textContent = tok.text;
                    frag.append(span);
                }
            }
            if (i < lines.length - 1) frag.append(document.createTextNode('\n'));
        }
        if (text.endsWith('\n')) frag.append(document.createTextNode(' '));
        highlightEl.replaceChildren(frag);
        highlightEl.scrollTop = textarea.scrollTop;
        highlightEl.scrollLeft = textarea.scrollLeft;
    }

    function syncGutter() {
        const info = cursorPositionOf(textarea.value, textarea.selectionStart);
        if (info.line !== lastActiveLine) stage.style.setProperty('--cursor-row', String(info.line - 1));
        cursorLabel.textContent = `Ln ${info.line}, Col ${info.column}`;
        const meta = runtimeLabel();
        metaLabel.textContent = meta
            ? `${meta} · ${info.totalLines}L · Spaces: 4 · Ctrl+/`
            : `${info.totalLines}L · Spaces: 4 · Ctrl+/`;

        if (info.totalLines !== lastLineCount) {
            const frag = document.createDocumentFragment();
            for (let i = 1; i <= info.totalLines; i++) {
                const div = document.createElement('div');
                div.className = `cn-editor-gutter-line${i === info.line ? ' is-active' : ''}`;
                div.textContent = String(i);
                frag.append(div);
            }
            gutter.replaceChildren(frag);
            lastLineCount = info.totalLines;
            lastActiveLine = info.line;
        } else if (info.line !== lastActiveLine) {
            if (lastActiveLine >= 1 && gutter.children[lastActiveLine - 1]) {
                gutter.children[lastActiveLine - 1].classList.remove('is-active');
            }
            if (gutter.children[info.line - 1]) {
                gutter.children[info.line - 1].classList.add('is-active');
            }
            lastActiveLine = info.line;
        }
        syncHighlight();
        gutter.scrollTop = textarea.scrollTop;
    }

    function applyEdit(next) {
        if (!next) return false;
        const plan = planUndoableEdit(
            textarea.value,
            textarea.selectionStart,
            textarea.selectionEnd,
            next,
        );
        // document.execCommand fires a native `input` event; the editor surface
        // already forwards it to draft persistence. Mark it so `onInput` stays
        // exactly once per applied edit, and always unbind even if the apply
        // throws (a leaked listener would fire on every later keystroke).
        let nativeInput = false;
        const markNativeInput = () => {
            nativeInput = true;
        };
        textarea.addEventListener('input', markNativeInput);
        try {
            applyUndoableEdit(textarea, plan);
        } finally {
            textarea.removeEventListener('input', markNativeInput);
        }
        if (!nativeInput) onInput?.();
        syncGutter();
        return true;
    }

    function onScroll() {
        stage.style.setProperty('--editor-scroll', textarea.scrollTop + 'px');
        gutter.scrollTop = textarea.scrollTop;
        if (useHighlight) {
            highlightEl.scrollTop = textarea.scrollTop;
            highlightEl.scrollLeft = textarea.scrollLeft;
        }
    }

    function onKeydown(event) {
        if (event.isComposing || event.altKey) return;
        const ctrl = event.ctrlKey || event.metaKey;
        if (event.key === 'Tab' && !ctrl) {
            event.preventDefault();
            applyEdit(
                applyTabIndent(
                    textarea.value,
                    textarea.selectionStart,
                    textarea.selectionEnd,
                    event.shiftKey,
                ),
            );
            return;
        }
        if (ctrl && event.key === '/') {
            event.preventDefault();
            applyEdit(
                applyLineCommentToggle(
                    textarea.value,
                    textarea.selectionStart,
                    textarea.selectionEnd,
                    commentPrefix(),
                ),
            );
            return;
        }
        if (!ctrl && event.key === 'Enter' && !event.shiftKey) {
            event.preventDefault();
            applyEdit(applySmartEnter(textarea.value, textarea.selectionStart, textarea.selectionEnd));
            return;
        }
        if (!ctrl && event.key.length === 1) {
            const paired = applyAutoPair(
                textarea.value,
                textarea.selectionStart,
                textarea.selectionEnd,
                event.key,
            );
            if (paired) {
                event.preventDefault();
                applyEdit(paired);
            }
        }
    }

    // Native scrollbars reduce the textarea viewport. Match the overlay and
    // gutter so the last row and column stay aligned at maximum scroll.
    // Size writes are coalesced into one animation frame: mutating gutter and
    // overlay sizes synchronously inside the observer callback makes Chromium
    // emit "ResizeObserver loop completed with undelivered notifications".
    let frameId = null;
    let disposed = false;
    const scheduleFrame =
        typeof globalThis.requestAnimationFrame === 'function'
            ? globalThis.requestAnimationFrame.bind(globalThis)
            : null;
    const cancelFrame =
        typeof globalThis.cancelAnimationFrame === 'function'
            ? globalThis.cancelAnimationFrame.bind(globalThis)
            : null;

    function applySize() {
        if (disposed || !textarea.clientHeight) return;
        gutter.style.height = textarea.clientHeight + 'px';
        if (useHighlight) {
            highlightEl.style.width = textarea.clientWidth + 'px';
            highlightEl.style.height = textarea.clientHeight + 'px';
        }
        onScroll();
    }

    const sizing = typeof globalThis.ResizeObserver === 'function'
        ? new globalThis.ResizeObserver(() => {
              if (disposed || frameId !== null) return;
              if (!scheduleFrame) {
                  applySize();
                  return;
              }
              frameId = scheduleFrame(() => {
                  frameId = null;
                  applySize();
              });
          })
        : null;
    sizing?.observe(textarea);

    if (!textarea.hasAttribute('wrap')) textarea.setAttribute('wrap', 'off');
    textarea.addEventListener('input', syncGutter);
    textarea.addEventListener('click', syncGutter);
    textarea.addEventListener('keyup', syncGutter);
    textarea.addEventListener('select', syncGutter);
    textarea.addEventListener('scroll', onScroll);
    textarea.addEventListener('keydown', onKeydown);

    syncGutter();

    return {
        surface,
        statusBar,
        sync: syncGutter,
        setFontSize(px) {
            const size = `${px}px`;
            stage.style.fontSize = size;
            gutter.style.fontSize = size;
            textarea.style.fontSize = size;
            if (useHighlight) highlightEl.style.fontSize = size;
            gutter.scrollTop = textarea.scrollTop;
            if (useHighlight) {
                highlightEl.scrollTop = textarea.scrollTop;
                highlightEl.scrollLeft = textarea.scrollLeft;
            }
        },
        dispose() {
            disposed = true;
            if (frameId !== null) cancelFrame?.(frameId);
            frameId = null;
            sizing?.disconnect();
            textarea.removeEventListener('input', syncGutter);
            textarea.removeEventListener('click', syncGutter);
            textarea.removeEventListener('keyup', syncGutter);
            textarea.removeEventListener('select', syncGutter);
            textarea.removeEventListener('scroll', onScroll);
            textarea.removeEventListener('keydown', onKeydown);
        },
    };
}