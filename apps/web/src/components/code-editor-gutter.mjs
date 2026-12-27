/**
 * Pure helpers + DOM wiring for a synced line-number gutter, Tab/Shift+Tab
 * indentation, smart Enter auto-indent, bracket/quote auto-pairing, Ctrl+/
 * comment toggling and live Ln/Col cursor readout around the fallback
 * <textarea> editor. When Monaco mounts, callers hide the wrapper surface and
 * keep the original <textarea> untouched.
 *
 * Node-safe: pure helpers can be imported without a browser DOM.
 */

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

    // Skip over an existing closing delimiter when caret is collapsed.
    if (start === end && CLOSERS.has(key) && src[start] === key) {
        // Avoid swallowing opening quote right after word char when typing a new quote.
        if (key !== '"' && key !== "'") {
            return { value: src, selectionStart: start + 1, selectionEnd: start + 1 };
        }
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

/** Map a CodeNavi runtime id to its single-line comment token. */
export function commentPrefixForRuntime(runtimeId) {
    if (runtimeId === 'python') return '#';
    if (runtimeId === 'postgresql' || runtimeId === 'mysql') return '--';
    return '//';
}

const SYNTAX_KEYWORDS = Object.freeze({
    python: new Set([
        'and', 'as', 'assert', 'async', 'await', 'break', 'class', 'continue',
        'def', 'del', 'elif', 'else', 'except', 'False', 'finally', 'for',
        'from', 'global', 'if', 'import', 'in', 'is', 'lambda', 'None',
        'nonlocal', 'not', 'or', 'pass', 'raise', 'return', 'True', 'try',
        'while', 'with', 'yield',
    ]),
    javascript: new Set([
        'async', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue',
        'default', 'delete', 'do', 'else', 'export', 'extends', 'false', 'finally',
        'for', 'function', 'if', 'import', 'in', 'instanceof', 'let', 'new', 'null',
        'of', 'return', 'static', 'super', 'switch', 'this', 'throw', 'true', 'try',
        'typeof', 'undefined', 'var', 'void', 'while', 'yield',
    ]),
    cpp: new Set([
        'auto', 'bool', 'break', 'case', 'catch', 'char', 'class', 'const',
        'constexpr', 'continue', 'default', 'delete', 'do', 'double', 'else',
        'enum', 'explicit', 'false', 'float', 'for', 'friend', 'if', 'inline',
        'int', 'long', 'namespace', 'new', 'noexcept', 'nullptr', 'operator',
        'private', 'protected', 'public', 'return', 'short', 'signed', 'sizeof',
        'static', 'struct', 'switch', 'template', 'this', 'throw', 'true', 'try',
        'typedef', 'typename', 'unsigned', 'using', 'virtual', 'void', 'while',
    ]),
    java: new Set([
        'abstract', 'boolean', 'break', 'byte', 'case', 'catch', 'char', 'class',
        'continue', 'default', 'do', 'double', 'else', 'enum', 'extends', 'false',
        'final', 'finally', 'float', 'for', 'if', 'implements', 'import',
        'instanceof', 'int', 'interface', 'long', 'new', 'null', 'package',
        'private', 'protected', 'public', 'return', 'short', 'static', 'super',
        'switch', 'this', 'throw', 'throws', 'true', 'try', 'void', 'while',
    ]),
    sql: new Set([
        'all', 'and', 'as', 'asc', 'between', 'by', 'case', 'cast', 'coalesce',
        'create', 'cross', 'date', 'delete', 'desc', 'distinct', 'else', 'end',
        'exists', 'extract', 'false', 'from', 'full', 'group', 'having', 'ilike',
        'in', 'inner', 'insert', 'interval', 'into', 'is', 'join', 'left', 'like',
        'limit', 'not', 'null', 'nullif', 'offset', 'on', 'or', 'order', 'outer',
        'over', 'partition', 'recursive', 'right', 'rows', 'select', 'set', 'then',
        'true', 'union', 'update', 'using', 'values', 'when', 'where', 'with',
    ]),
    json: new Set(['true', 'false', 'null']),
});

const SYNTAX_TYPES = Object.freeze({
    python: new Set([
        'bool', 'dict', 'float', 'frozenset', 'int', 'list', 'object', 'range',
        'set', 'str', 'tuple', 'bytes', 'deque', 'defaultdict', 'Counter',
    ]),
    javascript: new Set([
        'Array', 'BigInt', 'Boolean', 'Date', 'Error', 'JSON', 'Map', 'Math',
        'Number', 'Object', 'Promise', 'RegExp', 'Set', 'String', 'Symbol',
    ]),
    cpp: new Set([
        'array', 'deque', 'list', 'map', 'pair', 'priority_queue', 'queue', 'set',
        'stack', 'std', 'string', 'tuple', 'unordered_map', 'unordered_set',
        'vector', 'int64_t', 'uint64_t', 'size_t', 'ostream', 'istream',
    ]),
    java: new Set([
        'ArrayDeque', 'ArrayList', 'Arrays', 'Collections', 'Deque', 'HashMap',
        'HashSet', 'Integer', 'LinkedList', 'List', 'Long', 'Map', 'Math',
        'PriorityQueue', 'Queue', 'Set', 'Stack', 'String', 'StringBuilder', 'TreeMap',
    ]),
    sql: new Set([
        'avg', 'bigint', 'bool', 'boolean', 'char', 'count', 'decimal', 'dense_rank',
        'double', 'float', 'int', 'integer', 'json', 'jsonb', 'lag', 'lead', 'max',
        'min', 'numeric', 'rank', 'row_number', 'smallint', 'sum', 'text',
        'timestamp', 'timestamptz', 'varchar',
    ]),
    json: new Set(),
});

/** Map a CodeNavi runtime id to a lightweight syntax highlighter language key. */
export function syntaxLanguageForRuntime(runtimeId) {
    if (runtimeId === 'python') return 'python';
    if (runtimeId === 'javascript' || runtimeId === 'node') return 'javascript';
    if (runtimeId === 'cpp' || runtimeId === 'c') return 'cpp';
    if (runtimeId === 'java') return 'java';
    if (runtimeId === 'postgresql' || runtimeId === 'mysql' || runtimeId === 'sql') return 'sql';
    if (runtimeId === 'json' || runtimeId === 'sysdesign_sim') return 'json';
    return 'plain';
}

/**
 * Pure O(n) single-pass line tokenizer for the lightweight fallback editor.
 * Returns [{ kind: 'plain'|'kw'|'str'|'num'|'cmt'|'fn'|'type', text }].
 */
export function tokenizeCodeLine(line, lang = 'plain') {
    const src = String(line ?? '');
    if (!src || lang === 'plain' || !Object.hasOwn(SYNTAX_KEYWORDS, lang)) {
        return src ? [{ kind: 'plain', text: src }] : [];
    }
    const keywords = SYNTAX_KEYWORDS[lang];
    const types = SYNTAX_TYPES[lang];
    const caseInsensitive = lang === 'sql';
    const tokens = [];
    const push = (kind, text) => {
        if (!text) return;
        const prev = tokens[tokens.length - 1];
        if (prev && prev.kind === kind) prev.text += text;
        else tokens.push({ kind, text });
    };

    const isIdentStart = (ch) =>
        (ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z') || ch === '_' || (lang === 'javascript' && ch === '$');
    const isIdentPart = (ch) => isIdentStart(ch) || (ch >= '0' && ch <= '9');
    const isDigit = (ch) => ch >= '0' && ch <= '9';

    let i = 0;
    const n = src.length;
    while (i < n) {
        const ch = src[i];
        const next = src[i + 1] || '';

        // Single-line comments
        if (
            (lang === 'python' && ch === '#') ||
            (lang === 'sql' && ch === '-' && next === '-') ||
            ((lang === 'javascript' || lang === 'cpp' || lang === 'java') && ch === '/' && next === '/')
        ) {
            push('cmt', src.slice(i));
            break;
        }
        // C++ preprocessor directive line
        if (lang === 'cpp' && ch === '#' && src.slice(0, i).trim() === '') {
            push('kw', src.slice(i));
            break;
        }
        // Strings
        if (ch === '"' || ch === "'" || (lang === 'javascript' && ch === '`')) {
            const quote = ch;
            let j = i + 1;
            while (j < n) {
                if (src[j] === '\\' && j + 1 < n) {
                    j += 2;
                    continue;
                }
                if (src[j] === quote) {
                    j += 1;
                    break;
                }
                j += 1;
            }
            push('str', src.slice(i, j));
            i = j;
            continue;
        }
        // Numbers
        if (isDigit(ch)) {
            let j = i + 1;
            while (j < n && (isDigit(src[j]) || src[j] === '.' || src[j] === '_' || src[j] === 'x' || src[j] === 'X' || (src[j] >= 'a' && src[j] <= 'f') || (src[j] >= 'A' && src[j] <= 'F'))) {
                j += 1;
            }
            push('num', src.slice(i, j));
            i = j;
            continue;
        }
        // Identifiers / keywords / types / function calls
        if (isIdentStart(ch)) {
            let j = i + 1;
            while (j < n && isIdentPart(src[j])) j += 1;
            const word = src.slice(i, j);
            const lookup = caseInsensitive ? word.toLowerCase() : word;
            if (keywords.has(lookup)) {
                push('kw', word);
            } else if (types.has(lookup)) {
                push('type', word);
            } else {
                let k = j;
                while (k < n && (src[k] === ' ' || src[k] === '\t')) k += 1;
                push(src[k] === '(' ? 'fn' : 'plain', word);
            }
            i = j;
            continue;
        }
        push('plain', ch);
        i += 1;
    }
    return tokens;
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
        for (let i = 0; i < lines.length; i++) {
            const toks = tokenizeCodeLine(lines[i], lang);
            for (const tok of toks) {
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
        textarea.value = next.value;
        textarea.setSelectionRange(next.selectionStart, next.selectionEnd);
        onInput?.();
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
    const sizing = new ResizeObserver(() => {
        if (!textarea.clientHeight) return;
        gutter.style.height = textarea.clientHeight + 'px';
        if (useHighlight) {
            highlightEl.style.width = textarea.clientWidth + 'px';
            highlightEl.style.height = textarea.clientHeight + 'px';
        }
        onScroll();
    });
    sizing.observe(textarea);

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
            sizing.disconnect();
            textarea.removeEventListener('input', syncGutter);
            textarea.removeEventListener('click', syncGutter);
            textarea.removeEventListener('keyup', syncGutter);
            textarea.removeEventListener('select', syncGutter);
            textarea.removeEventListener('scroll', onScroll);
            textarea.removeEventListener('keydown', onKeydown);
        },
    };
}