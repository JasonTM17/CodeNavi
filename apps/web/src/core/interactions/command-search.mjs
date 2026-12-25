// Pure search, folding and chord helpers shared by the command palette and the
// shortcut map. Node-safe: no DOM access at module load, so unit tests can
// import this module directly.

const COMBINING_MARKS = /[\u0300-\u036f]/g;

function foldChar(piece) {
    return piece
        .normalize('NFD')
        .replace(COMBINING_MARKS, '')
        .replace(/Đ/g, 'D')
        .replace(/đ/g, 'd')
        .toLowerCase();
}

function foldWithMap(raw) {
    const text = String(raw ?? '');
    let folded = '';
    const map = [];
    for (let i = 0; i < text.length; ) {
        const piece = String.fromCodePoint(text.codePointAt(i));
        const out = foldChar(piece);
        for (let j = 0; j < out.length; j++) map.push(i);
        folded += out;
        i += piece.length;
    }
    return { text, folded, map };
}

/** Lowercase, diacritic-insensitive, đ→d text used for matching and filtering. */
export function foldText(value) {
    return foldWithMap(value).folded.trim();
}

/**
 * Fuzzy subsequence match with streaks and word-start bonuses.
 * Returns { score, indices } where indices are offsets in the ORIGINAL text
 * (diacritics preserved), or null when the query does not match.
 */
export function fuzzyMatch(query, text) {
    const needle = foldText(query);
    const source = foldWithMap(text);
    if (!needle) return { score: 0, indices: [] };
    if (!source.folded) return null;
    const haystack = source.folded;
    const queryChars = [...needle];
    let qi = 0;
    let streak = 0;
    let score = 0;
    const indices = [];
    for (let i = 0; i < haystack.length && qi < queryChars.length; i++) {
        if (haystack[i] === queryChars[qi]) {
            qi++;
            streak++;
            const wordStart = i === 0 || /[\s\-_#./]/.test(haystack[i - 1]);
            score += 1 + streak * 2 + (wordStart ? 4 : 0);
            indices.push(source.map[i]);
        } else {
            streak = 0;
        }
    }
    if (qi < queryChars.length) return null;
    if (haystack === needle) score += 40;
    else if (haystack.startsWith(needle)) score += 30;
    else if (haystack.includes(needle)) score += 18;
    score -= haystack.length * 0.01;
    return { score, indices: [...new Set(indices)].sort((a, b) => a - b) };
}

/** Split text into { text, match } runs for safe DOM highlighting (no HTML strings). */
export function highlightSegments(text, indices = []) {
    const value = String(text ?? '');
    if (!value) return [];
    const marked = new Set(Array.isArray(indices) ? indices : []);
    const segments = [];
    let current = null;
    for (let i = 0; i < value.length; ) {
        const piece = String.fromCodePoint(value.codePointAt(i));
        const matched = marked.has(i);
        if (!current || current.match !== matched) {
            current = { text: piece, match: matched };
            segments.push(current);
        } else {
            current.text += piece;
        }
        i += piece.length;
    }
    return segments;
}

/**
 * Palette query grammar: leading `>` restricts to commands, `#` to problems,
 * `@` to recent problems; everything else searches all sources.
 */
export function parsePaletteQuery(raw) {
    const text = String(raw ?? '').trimStart();
    const scope = { '>': 'commands', '#': 'problems', '@': 'recent' }[text[0]] || 'all';
    const term = scope === 'all' ? text.trim() : text.slice(1).trim();
    return { scope, term };
}

/** Score one palette command for a free-text term; returns null when unmatched. */
export function scoreCommandQuery(cmd, rawTerm) {
    const term = String(rawTerm ?? '').trim();
    if (!term) return { score: 0, labelIndices: [] };
    const labelMatch = fuzzyMatch(term, cmd.label || '');
    let best = labelMatch ? labelMatch.score : -Infinity;
    const keywordMatch = fuzzyMatch(term, cmd.keywords || '');
    if (keywordMatch) best = Math.max(best, keywordMatch.score * 0.9);
    if (cmd.problemId !== undefined && cmd.problemId !== null) {
        const hashMatch = fuzzyMatch(term, `#${cmd.problemId}`);
        if (hashMatch) best = Math.max(best, hashMatch.score);
        const bareMatch = fuzzyMatch(term, String(cmd.problemId));
        if (bareMatch) best = Math.max(best, bareMatch.score * 0.92);
    }
    if (best === -Infinity) return null;
    return { score: best, labelIndices: labelMatch ? labelMatch.indices : [] };
}

/** Platform-aware modifier label for keycap chips (⌘ on Apple platforms). */
export function chipLabel(label, isMac = false) {
    const value = String(label ?? '');
    if (!isMac) return value;
    if (value === 'Ctrl') return '⌘';
    if (value === 'Alt') return '⌥';
    return value;
}

/** Flat searchable text for a row of keycap alternatives. */
export function keyChordText(chips = [], isMac = false) {
    return chips
        .map((alt) => (Array.isArray(alt) ? alt : [alt]).map((chip) => chipLabel(chip, isMac)).join(' '))
        .join(' / ');
}

/**
 * Filter shortcut rows by group and query. The query is matched diacritic-
 * insensitively against both locales, the key chord text and the group title;
 * whitespace-separated tokens must all match.
 */
export function filterShortcutRows(rows = [], { query = '', group = 'all', groupTitles = {} } = {}) {
    const tokens = foldText(query).split(/\s+/).filter(Boolean);
    return rows.filter((row) => {
        if (group && group !== 'all' && row.group !== group) return false;
        if (!tokens.length) return true;
        const haystack = foldText(
            [
                row.vi,
                row.en,
                keyChordText(row.chips || []),
                groupTitles[row.group] || '',
                row.group,
            ].join(' '),
        );
        return tokens.every((token) => haystack.includes(token));
    });
}
