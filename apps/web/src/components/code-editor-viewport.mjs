/**
 * Fallback-editor viewport helpers (Phase 2 / BUG-UI-02, BUG-UI-20).
 *
 * Compile-error navigation and editor preferences need to reach the plain
 * `<textarea>` editor, but `code-editor-gutter.mjs` is already at the universal
 * 600-LOC ceiling. The mapping stays pure here so the controller can expose
 * `revealLine()` / `setTabSize()` on the shared editor facade while Monaco keeps
 * its own implementations.
 */

/** Clamp a 1-based (line, column) pair into a zero-based text offset. */
export function offsetForLineColumn(text, line, column = 1) {
    const source = String(text ?? '');
    const targetLine = Number.isFinite(Number(line)) ? Math.max(1, Math.trunc(Number(line))) : 1;
    const targetColumn = Number.isFinite(Number(column)) ? Math.max(1, Math.trunc(Number(column))) : 1;
    let offset = 0;
    let currentLine = 1;
    while (currentLine < targetLine) {
        const nextBreak = source.indexOf('\n', offset);
        if (nextBreak === -1) break;
        offset = nextBreak + 1;
        currentLine += 1;
    }
    if (currentLine < targetLine) {
        // Past the last line: land at the end of the document instead of line 1.
        return source.length;
    }
    const lineEnd = source.indexOf('\n', offset);
    const lineLength = (lineEnd === -1 ? source.length : lineEnd) - offset;
    return offset + Math.min(targetColumn - 1, Math.max(0, lineLength));
}

/** Pixel height of one rendered editor line, with a safe fallback. */
function lineHeightOf(textarea, override) {
    if (Number.isFinite(override) && override > 0) return override;
    const style = typeof getComputedStyle === 'function' ? getComputedStyle(textarea) : null;
    const raw = style?.lineHeight;
    const parsed = Number.parseFloat(raw);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
    const fontSize = Number.parseFloat(style?.fontSize);
    return Number.isFinite(fontSize) ? fontSize * 1.4 : 20;
}

/**
 * Move the caret to a (line, column) and scroll that line into view.
 * Returns the resolved offset, or `null` when the textarea cannot be driven.
 */
export function revealLineInTextarea(textarea, line, column = 1, { lineHeight = null } = {}) {
    if (!textarea || typeof textarea.setSelectionRange !== 'function') return null;
    const offset = offsetForLineColumn(textarea.value, line, column);
    textarea.focus?.({ preventScroll: true });
    textarea.setSelectionRange(offset, offset);
    const targetLine = Math.max(1, Math.trunc(Number(line) || 1));
    const row = lineHeightOf(textarea, lineHeight);
    const viewportHeight = Number(textarea.clientHeight) || 0;
    if (viewportHeight > 0) {
        const caretTop = (targetLine - 1) * row;
        if (caretTop < textarea.scrollTop || caretTop + row > textarea.scrollTop + viewportHeight) {
            textarea.scrollTop = Math.max(0, caretTop - viewportHeight / 3);
        }
    }
    return offset;
}

/** Apply the persisted tab size (2 / 4 / 8; anything else falls back to 4). */
export function applyEditorTabSize(textarea, size) {
    if (!textarea?.style) return false;
    const value = [2, 4, 8].includes(Number(size)) ? Number(size) : 4;
    textarea.style.setProperty('tab-size', String(value));
    return true;
}
