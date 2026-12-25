/**
 * Pure helpers + DOM wiring for a synced line-number gutter, Tab/Shift+Tab
 * indentation and live Ln/Col cursor readout around the fallback <textarea>
 * editor. When Monaco mounts, callers simply hide the wrapper surface and
 * keep the original <textarea> untouched.
 *
 * Node-safe: pure helpers can be imported without a browser DOM.
 */

export const INDENT_UNIT = '    ';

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
 * Wrap an existing <textarea> with a synced line-number gutter and status bar.
 * Returns { surface, statusBar, sync, setFontSize, dispose }.
 */
export function attachCodeEditorGutter({ textarea, onInput, runtimeLabel = () => '' } = {}) {
    const gutter = document.createElement('div');
    gutter.className = 'cn-editor-gutter';
    gutter.setAttribute('aria-hidden', 'true');

    const surface = document.createElement('div');
    surface.className = 'cn-editor-surface';
    surface.append(gutter, textarea);

    const cursorLabel = document.createElement('span');
    cursorLabel.className = 'cn-editor-cursor';
    const metaLabel = document.createElement('span');
    metaLabel.className = 'cn-editor-langmeta';

    const statusBar = document.createElement('div');
    statusBar.className = 'cn-editor-statusbar';
    statusBar.append(cursorLabel, metaLabel);

    let lastLineCount = -1;
    let lastActiveLine = -1;

    function syncGutter() {
        const info = cursorPositionOf(textarea.value, textarea.selectionStart);
        cursorLabel.textContent = `Ln ${info.line}, Col ${info.column}`;
        const meta = runtimeLabel();
        metaLabel.textContent = meta ? `${meta} · ${info.totalLines}L · Tab = 4sp` : `${info.totalLines}L · Tab = 4sp`;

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
        gutter.scrollTop = textarea.scrollTop;
    }

    function onScroll() {
        gutter.scrollTop = textarea.scrollTop;
    }

    function onKeydown(event) {
        if (event.key !== 'Tab' || event.ctrlKey || event.metaKey || event.altKey) return;
        event.preventDefault();
        const next = applyTabIndent(
            textarea.value,
            textarea.selectionStart,
            textarea.selectionEnd,
            event.shiftKey,
        );
        textarea.value = next.value;
        textarea.setSelectionRange(next.selectionStart, next.selectionEnd);
        onInput?.();
        syncGutter();
    }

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
            gutter.style.fontSize = size;
            textarea.style.fontSize = size;
            gutter.scrollTop = textarea.scrollTop;
        },
        dispose() {
            textarea.removeEventListener('input', syncGutter);
            textarea.removeEventListener('click', syncGutter);
            textarea.removeEventListener('keyup', syncGutter);
            textarea.removeEventListener('select', syncGutter);
            textarea.removeEventListener('scroll', onScroll);
            textarea.removeEventListener('keydown', onKeydown);
        },
    };
}
