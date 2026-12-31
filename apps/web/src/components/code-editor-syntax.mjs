/**
 * Pure O(n) single-pass syntax line tokenizer for the fallback code editor
 * (split from ./code-editor-gutter.mjs, re-exported there).
 */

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

const C_LIKE_LANGS = new Set(['javascript', 'cpp', 'java']);
const TRIPLE_QUOTES = ['"""', "'''"];
const TEMPLATE_LANGS = new Set(['javascript']);

/**
 * Pure O(n) single-pass line tokenizer for the lightweight fallback editor.
 * Returns [{ kind: 'plain'|'kw'|'str'|'num'|'cmt'|'fn'|'type', text }].
 * A single line can open/close its own `/* *\/` comment or Python `"""` /
 * `'''` string; state that spans lines is carried by tokenizeCodeDocument().
 */
export function tokenizeCodeLine(line, lang = 'plain') {
    const src = String(line ?? '');
    if (!src || lang === 'plain' || !Object.hasOwn(SYNTAX_KEYWORDS, lang)) {
        return src ? [{ kind: 'plain', text: src }] : [];
    }
    return tokenizeStatefulLine(src, lang, { blockComment: false, tripleQuote: null, templateQuote: null });
}

/**
 * Document tokenizer: tracks `/* ... *\/` block comments (C-like languages),
 * Python `"""..."""` / `'''...'''` strings and JS template literals across
 * lines. Returns one token array per line of `text.split('\n')` using the same
 * kinds as tokenizeCodeLine().
 */
export function tokenizeCodeDocument(text, lang = 'plain') {
    const src = String(text ?? '');
    const lines = src.split('\n');
    if (!Object.hasOwn(SYNTAX_KEYWORDS, lang)) {
        return lines.map((line) => (line ? [{ kind: 'plain', text: line }] : []));
    }
    const state = { blockComment: false, tripleQuote: null, templateQuote: null };
    return lines.map((line) => tokenizeStatefulLine(line, lang, state));
}

/** Tokenize one line, honoring and updating `state` for multi-line constructs. */
function tokenizeStatefulLine(src, lang, state) {
    const keywords = SYNTAX_KEYWORDS[lang];
    const types = SYNTAX_TYPES[lang];
    const caseInsensitive = lang === 'sql';
    const blockComments = C_LIKE_LANGS.has(lang);
    const tripleQuotes = lang === 'python';
    const templates = TEMPLATE_LANGS.has(lang);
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
        // Continue a block comment opened on an earlier line.
        if (state.blockComment) {
            const close = src.indexOf('*/', i);
            if (close === -1) {
                push('cmt', src.slice(i));
                break;
            }
            push('cmt', src.slice(i, close + 2));
            state.blockComment = false;
            i = close + 2;
            continue;
        }
        // Continue a Python triple-quoted string opened on an earlier line.
        if (state.tripleQuote) {
            const close = src.indexOf(state.tripleQuote, i);
            if (close === -1) {
                push('str', src.slice(i));
                break;
            }
            push('str', src.slice(i, close + 3));
            state.tripleQuote = null;
            i = close + 3;
            continue;
        }
        // Continue a JS template literal opened on an earlier line.
        if (state.templateQuote) {
            const close = src.indexOf('`', i);
            if (close === -1) {
                push('str', src.slice(i));
                break;
            }
            push('str', src.slice(i, close + 1));
            state.templateQuote = null;
            i = close + 1;
            continue;
        }

        const ch = src[i];
        const next = src[i + 1] || '';

        if (blockComments && ch === '/' && next === '*') {
            const close = src.indexOf('*/', i + 2);
            if (close === -1) {
                push('cmt', src.slice(i));
                state.blockComment = true;
                break;
            }
            push('cmt', src.slice(i, close + 2));
            i = close + 2;
            continue;
        }
        if (tripleQuotes) {
            const triple = TRIPLE_QUOTES.find((quote) => src.startsWith(quote, i));
            if (triple) {
                const close = src.indexOf(triple, i + 3);
                if (close === -1) {
                    push('str', src.slice(i));
                    state.tripleQuote = triple;
                    break;
                }
                push('str', src.slice(i, close + 3));
                i = close + 3;
                continue;
            }
        }
        if (templates && ch === '`') {
            const close = src.indexOf('`', i + 1);
            if (close === -1) {
                push('str', src.slice(i));
                state.templateQuote = '`';
                break;
            }
            push('str', src.slice(i, close + 1));
            i = close + 1;
            continue;
        }
        if (
            (lang === 'python' && ch === '#') ||
            (lang === 'sql' && ch === '-' && next === '-') ||
            (blockComments && ch === '/' && next === '/')
        ) {
            push('cmt', src.slice(i));
            break;
        }
        if (lang === 'cpp' && ch === '#' && src.slice(0, i).trim() === '') {
            push('kw', src.slice(i));
            break;
        }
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
        if (isDigit(ch)) {
            let j = i + 1;
            while (j < n && (isDigit(src[j]) || src[j] === '.' || src[j] === '_' || src[j] === 'x' || src[j] === 'X' || (src[j] >= 'a' && src[j] <= 'f') || (src[j] >= 'A' && src[j] <= 'F'))) {
                j += 1;
            }
            push('num', src.slice(i, j));
            i = j;
            continue;
        }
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
