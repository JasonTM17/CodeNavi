/**
 * SQL decimal/cell codec (split out of ./comparison-model.mjs, P3 domain split):
 * Python-compatible decimal arithmetic (precision 4096), Gregorian dates, strict key
 * validation and `decodeCell`. Pure: no DOM, no fetch, no storage, no clock.
 */

export const SEMANTIC_TYPES = Object.freeze([
    'integer', 'decimal', 'float', 'boolean', 'text', 'date', 'timestamp', 'instant',
]);

export const COMPARISON_MODES = Object.freeze(['bag', 'ordered', 'ordered_with_ties']);

/** Engine default taken from Comparison.mode and manifest.sql.dialects.*.comparison. */
export const ENGINE_DEFAULT_COMPARISON = Object.freeze({ mode: 'bag' });

export const DECIMAL_CONTEXT_PRECISION = 4096; // comparator.py cell_equal: ctx.prec = 4096

export const DEFAULT_LIMITS = Object.freeze({
    total_ms: 120_000,
    max_source_bytes: 65_536,
    max_ast_nodes: 20_000,
    max_ast_depth: 128,
    parse_ms: 1_000,
    query_ms: 2_000,
    lock_ms: 250,
    prepare_ms: 20_000,
    compare_ms: 2_000,
    max_rows: 10_000,
    max_bytes: 8 * 1024 * 1024,
    max_cell_bytes: 65_536,
    preview_bytes: 65_536,
    max_feedback_bytes: 262_144,
    preview_rows: 50,
    preview_cell_bytes: 512,
    max_tolerant_rows: 200,
    max_match_checks: 100_000,
});

const LIMIT_KEYS = Object.freeze(Object.keys(DEFAULT_LIMITS));
const COLUMN_KEYS = Object.freeze(['name', 'type', 'nullable']);
const COMPARISON_KEYS = Object.freeze([
    'mode', 'checkColumnNames', 'matchColumnsByName', 'absoluteTolerance', 'relativeTolerance', 'tieKeys',
]);
const TIE_KEY_KEYS = Object.freeze(['index', 'direction', 'nulls']);
export const TABLE_KEYS = Object.freeze(['columns', 'rows']);
const CELL_KEYS = Object.freeze(['type', 'value']);

const INTEGER_RE = /^-?(?:0|[1-9][0-9]*)$/;
const DECIMAL_RE = /^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?$/;
const DECIMAL_PARSE_RE = /^([+-]?)(?:(\d+)(?:\.(\d*))?|\.(\d+))(?:[eE]([+-]?\d+))?$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

// ---------------------------------------------------------------------------
// Python-style exception classes (verdict mapping identical to contracts/errors.py)
// ---------------------------------------------------------------------------

export class SqlPythonError extends Error {
    constructor(code, verdict = 'SE', pyClass = 'JudgeError') {
        super(code);
        this.name = pyClass;
        this.code = code;
        this.verdict = verdict;
        this.pyClass = pyClass;
    }
}

export function configError(code) {
    return new SqlPythonError(code, 'SE', 'ConfigurationError');
}

export function judgeError(code, verdict) {
    return new SqlPythonError(code, verdict, 'JudgeError');
}

export function outputLimit(code = 'OUTPUT_LIMIT_EXCEEDED') {
    return new SqlPythonError(code, 'OLE', 'OutputLimit');
}

export function isPythonJudgeError(err) {
    return err instanceof SqlPythonError;
}

// ---------------------------------------------------------------------------
// Pure string / JSON / UTF-8 helpers (no Buffer)
// ---------------------------------------------------------------------------

function utf8Encode(str) {
    return new TextEncoder().encode(str);
}

export function utf8ByteLength(str) {
    return utf8Encode(str).length;
}

export function utf8SliceDropPartial(str, maxBytes) {
    let used = 0;
    let out = '';
    for (const ch of str) {
        const size = utf8ByteLength(ch);
        if (used + size > maxBytes) break;
        out += ch;
        used += size;
    }
    return out;
}

function jsonStringEscape(str, asciiOnly) {
    let out = '"';
    for (const ch of str) {
        const code = ch.codePointAt(0);
        if (ch === '"') out += '\\"';
        else if (ch === '\\') out += '\\\\';
        else if (ch === '\b') out += '\\b';
        else if (ch === '\f') out += '\\f';
        else if (ch === '\n') out += '\\n';
        else if (ch === '\r') out += '\\r';
        else if (ch === '\t') out += '\\t';
        else if (code < 0x20) out += '\\u' + code.toString(16).padStart(4, '0');
        else if (code < 0x7f || (code >= 0x80 && !asciiOnly && code <= 0xffff)) out += ch;
        else if (code <= 0xffff) out += '\\u' + code.toString(16).padStart(4, '0');
        else {
            const hi = Math.floor((code - 0x10000) / 0x400) + 0xd800;
            const lo = ((code - 0x10000) % 0x400) + 0xdc00;
            if (asciiOnly) out += '\\u' + hi.toString(16).padStart(4, '0') + '\\u' + lo.toString(16).padStart(4, '0');
            else out += ch;
        }
    }
    return out + '"';
}

export function pyJsonDumps(value, { compact = false, asciiOnly = false } = {}) {
    const sep = compact ? ',' : ', ';
    const kv = compact ? ':' : ': ';
    if (value === null || value === undefined) return 'null';
    if (typeof value === 'boolean') return value ? 'true' : 'false';
    if (typeof value === 'number') return String(value);
    if (typeof value === 'string') return jsonStringEscape(value, asciiOnly);
    if (Array.isArray(value)) return '[' + value.map((v) => pyJsonDumps(v, { compact, asciiOnly })).join(sep) + ']';
    const entries = Object.entries(value).map(([k, v]) =>
        jsonStringEscape(k, asciiOnly) + kv + pyJsonDumps(v, { compact, asciiOnly }));
    return '{' + entries.join(sep) + '}';
}

export function strictKeys(value, allowed, required) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw configError('INVALID_CONTRACT');
    const keys = Object.keys(value);
    for (const k of keys) if (!allowed.includes(k)) throw configError('INVALID_CONTRACT');
    for (const r of required) if (!keys.includes(r)) throw configError('INVALID_CONTRACT');
    return value;
}

function boundedInt(value, minimum, maximum, code) {
    if (typeof value !== 'number' || !Number.isInteger(value) || !(minimum <= value && value <= maximum)) {
        throw configError(code);
    }
    return value;
}

function textField(value, maximum) {
    if (typeof value !== 'string' || !value || utf8ByteLength(value) > maximum) throw configError('INVALID_CONTRACT');
    return value;
}

// ---------------------------------------------------------------------------
// Exact Decimal arithmetic
// ---------------------------------------------------------------------------

export function parseDecimalNumber(raw, { kind = 'decimal', enforceCodecRegex = false } = {}) {
    if (typeof raw !== 'string' || raw.length > 1024) throw judgeError('INVALID_TYPED_VALUE', 'RE');
    let str = raw;
    if (enforceCodecRegex) {
        const re = kind === 'integer' ? INTEGER_RE : DECIMAL_RE;
        if (!re.test(raw)) throw judgeError('INVALID_TYPED_VALUE', 'RE');
    } else {
        str = raw.trim();
        // Python Decimal accepts underscores between digits; normalize only between digits.
        if (/_/.test(str) && !/^\s*[+-]?(?:\d+(?:_\d+)?(?:\.\d+(?:_\d+)?)?|\.\d+(?:_\d+)?)(?:[eE][+-]?\d+(?:_\d+)?)?\s*$/.test(str)) {
            throw configError('INVALID_TOLERANCE');
        }
        str = str.replaceAll('_', '');
    }
    const m = DECIMAL_PARSE_RE.exec(str);
    if (!m) throw kind && enforceCodecRegex ? judgeError('INVALID_TYPED_VALUE', 'RE') : configError('INVALID_TOLERANCE');
    const sign = m[1] === '-' ? -1n : 1n;
    const intPart = m[2] ?? '';
    const fracPart = m[2] !== undefined ? (m[3] ?? '') : (m[4] ?? '');
    const digits = (intPart + fracPart).replace(/^0+/, '') || '0';
    const exp = Number(m[5] ?? '0') - fracPart.length;
    if (!Number.isSafeInteger(exp) || Math.abs(exp) > 1_000_000) throw configError('INVALID_TOLERANCE');
    if (enforceCodecRegex && Math.abs(exp) > 1024) throw judgeError('INVALID_TYPED_VALUE', 'RE');
    return { coeff: sign * BigInt(digits), exp };
}

function normalizeDecimal(d) {
    let coeff = d.coeff;
    let exp = d.exp;
    if (coeff === 0n) return { coeff: 0n, exp: 0 };
    while (coeff % 10n === 0n) {
        coeff /= 10n;
        exp += 1;
    }
    return { coeff, exp };
}

export function decimalKey(d) {
    const n = normalizeDecimal(d);
    return `${n.coeff.toString()}E${n.exp}`;
}

export function decimalEquals(a, b) {
    if (a.coeff === 0n && b.coeff === 0n) return true;
    return decimalKey(a) === decimalKey(b);
}

function pow10(n) {
    return 10n ** BigInt(n);
}

function alignCoefficients(a, b) {
    const e = Math.min(a.exp, b.exp);
    return [a.coeff * pow10(a.exp - e), b.coeff * pow10(b.exp - e), e];
}

export function decimalCompare(a, b) {
    const [ca, cb] = alignCoefficients(a, b);
    return ca < cb ? -1 : ca > cb ? 1 : 0;
}

export function decimalAbs(a) {
    return { coeff: a.coeff < 0n ? -a.coeff : a.coeff, exp: a.exp };
}

export function decimalSub(a, b) {
    const [ca, cb, e] = alignCoefficients(a, b);
    return { coeff: ca - cb, exp: e };
}

export function decimalMul(a, b) {
    return { coeff: a.coeff * b.coeff, exp: a.exp + b.exp };
}

export function decimalMax(a, b) {
    return decimalCompare(a, b) >= 0 ? a : b;
}

// ---------------------------------------------------------------------------
// Calendar / datetime exact arithmetic (Howard Hinnant civil algorithms)
// ---------------------------------------------------------------------------

function daysFromCivil(y, m, d) {
    const yy = y - (m <= 2 ? 1 : 0);
    const era = Math.floor(yy / 400);
    const yoe = yy - era * 400;
    const doy = Math.floor((153 * (m + (m > 2 ? -3 : 9)) + 2) / 5) + d - 1;
    const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
    return era * 146097 + doe - 719468;
}

function isValidGregorianDate(y, m, d) {
    if (y < 1 || y > 9999 || m < 1 || m > 12 || d < 1) return false;
    const dim = [31, (y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0)) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    return d <= dim[m - 1];
}

function parseTimeZoneOffset(str) {
    if (!str) return null;
    const s = str === 'Z' || str === 'z' ? '+00:00' : str;
    const m = /^([+-])(\d{2})(?::?(\d{2}))?(?::?(\d{2}))?$/.exec(s);
    if (!m) return null;
    const hh = Number(m[2]);
    const mm = Number(m[3] ?? '0');
    const ss = Number(m[4] ?? '0');
    if (hh > 23 || mm > 59 || ss > 59) return null;
    const totalMin = hh * 60 + mm + ss / 60;
    return (m[1] === '-' ? -1 : 1) * totalMin;
}

function parseIsoDatetime(value, kind) {
    // Python datetime.fromisoformat accepts YYYY-MM-DD[T ]HH:MM[:SS[.ffffff]][offset]
    const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(\.\d{1,6})?(Z|z|[+-]\d{2}(?::?\d{2})?(?::?\d{2})?)?$/.exec(value);
    if (!m) throw judgeError('INVALID_TYPED_VALUE', 'RE');
    const y = Number(m[1]);
    const mo = Number(m[2]);
    const d = Number(m[3]);
    const hh = Number(m[4]);
    const mm = Number(m[5]);
    const ss = Number(m[6] ?? '0');
    if (!isValidGregorianDate(y, mo, d) || hh > 23 || mm > 59 || ss > 59) throw judgeError('INVALID_TYPED_VALUE', 'RE');
    const fracDigits = (m[7] ? m[7].slice(1) : '').padEnd(6, '0');
    const micros = Number(fracDigits || '0');
    const offsetMin = parseTimeZoneOffset(m[8]);
    if (kind === 'timestamp') {
        if (offsetMin !== null) throw judgeError('INVALID_TYPED_VALUE', 'RE');
        const days = daysFromCivil(y, mo, d);
        const epochMicros = (BigInt(days) * 86400n + BigInt(hh * 3600 + mm * 60 + ss)) * 1_000_000n + BigInt(micros);
        return epochMicros;
    }
    // instant
    if (offsetMin === null) throw judgeError('INVALID_TYPED_VALUE', 'RE');
    const offsetMicros = Math.round(offsetMin * 60) * 1_000_000;
    const days = daysFromCivil(y, mo, d);
    return (BigInt(days) * 86400n + BigInt(hh * 3600 + mm * 60 + ss)) * 1_000_000n + BigInt(micros) - BigInt(offsetMicros);
}

// ---------------------------------------------------------------------------
// Column / Limits / Comparison parsers — mirror contracts/payload.py
// ---------------------------------------------------------------------------

export function parseColumn(raw) {
    const data = strictKeys(raw, COLUMN_KEYS, ['name', 'type']);
    const name = textField(data.name, 256);
    const nullable = data.nullable === undefined ? true : data.nullable;
    if (typeof data.type !== 'string' || !SEMANTIC_TYPES.includes(data.type) || typeof nullable !== 'boolean') {
        throw configError('UNSUPPORTED_COLUMN_TYPE');
    }
    return { name, type: data.type, nullable };
}

export function columnWire(col) {
    return { name: col.name, type: col.type, nullable: col.nullable };
}

export function columnEquals(a, b) {
    return a.name === b.name && a.type === b.type && a.nullable === b.nullable;
}

export function parseLimits(raw = undefined) {
    const data = strictKeys(raw === undefined ? {} : raw, LIMIT_KEYS, []);
    const out = { ...DEFAULT_LIMITS };
    for (const key of LIMIT_KEYS) {
        if (Object.prototype.hasOwnProperty.call(data, key)) {
            out[key] = boundedInt(data[key], 1, DEFAULT_LIMITS[key], 'INVALID_LIMIT');
        }
    }
    if (out.max_cell_bytes > out.max_bytes || out.preview_rows > out.max_rows) throw configError('INVALID_LIMIT');
    return out;
}

export function parseComparison(raw = undefined, columns) {
    const data = strictKeys(raw === undefined ? {} : raw, COMPARISON_KEYS, []);
    const mode = data.mode === undefined ? 'bag' : data.mode;
    if (typeof mode !== 'string' || !COMPARISON_MODES.includes(mode)) throw configError('INVALID_COMPARISON');
    const f0 = data.checkColumnNames === undefined ? false : data.checkColumnNames;
    const f1 = data.matchColumnsByName === undefined ? false : data.matchColumnsByName;
    if (typeof f0 !== 'boolean' || typeof f1 !== 'boolean') throw configError('INVALID_COMPARISON');
    if (f1 && new Set(columns.map((c) => c.name)).size !== columns.length) throw configError('DUPLICATE_COLUMN_NAME');

    const tolerances = [];
    for (const key of ['absoluteTolerance', 'relativeTolerance']) {
        const val = data[key] === undefined ? '0' : data[key];
        if (typeof val !== 'string' || val.length > 64) throw configError('INVALID_TOLERANCE');
        let dec;
        try {
            dec = parseDecimalNumber(val, { kind: 'decimal', enforceCodecRegex: false });
        } catch (err) {
            if (err instanceof SqlPythonError) throw configError('INVALID_TOLERANCE');
            throw err;
        }
        const zero = { coeff: 0n, exp: 0 };
        const one = { coeff: 1n, exp: 0 };
        if (decimalCompare(zero, dec) > 0 || decimalCompare(dec, one) > 0) throw configError('INVALID_TOLERANCE');
        tolerances.push(dec);
    }

    const rawKeys = data.tieKeys === undefined ? [] : data.tieKeys;
    if (!Array.isArray(rawKeys) || rawKeys.length > columns.length) throw configError('INVALID_TIE_KEYS');
    const tieKeys = [];
    for (const rawItem of rawKeys) {
        const item = strictKeys(rawItem, TIE_KEY_KEYS, TIE_KEY_KEYS);
        const index = boundedInt(item.index, 0, columns.length - 1, 'INVALID_TIE_KEYS');
        if (typeof item.direction !== 'string' || !['asc', 'desc'].includes(item.direction)) throw configError('INVALID_TIE_KEYS');
        if (typeof item.nulls !== 'string' || !['first', 'last'].includes(item.nulls)) throw configError('INVALID_TIE_KEYS');
        if (columns[index].type === 'float') throw configError('FLOAT_TIE_KEY_UNSUPPORTED');
        tieKeys.push({ index, direction: item.direction, nulls: item.nulls });
    }
    if (new Set(tieKeys.map((k) => k.index)).size !== tieKeys.length || (tieKeys.length > 0) !== (mode === 'ordered_with_ties')) {
        throw configError('INVALID_TIE_KEYS');
    }
    return {
        mode,
        check_column_names: f0,
        match_columns_by_name: f1,
        absolute_tolerance: tolerances[0],
        relative_tolerance: tolerances[1],
        tie_keys: tieKeys,
    };
}

// ---------------------------------------------------------------------------
// Cell decoding — mirror contracts/codec.py
// ---------------------------------------------------------------------------

export function decodeCell(raw, column, limits) {
    const data = strictKeys(raw, CELL_KEYS, ['type']);
    const kind = data.type;
    if (kind === 'null') {
        if (Object.keys(data).length !== 1) throw judgeError('INVALID_TYPED_VALUE', 'RE');
        return ['null', null];
    }
    if (kind !== column.type || !SEMANTIC_TYPES.includes(kind) || !('value' in data)) {
        throw judgeError('COLUMN_TYPE_MISMATCH', 'WA');
    }
    const value = data.value;
    if (kind === 'integer' || kind === 'decimal' || kind === 'float') {
        const num = parseDecimalNumber(value, { kind, enforceCodecRegex: true });
        return [kind, num];
    }
    if (kind === 'boolean') {
        if (typeof value !== 'boolean') throw judgeError('INVALID_TYPED_VALUE', 'RE');
        return [kind, value];
    }
    if (typeof value !== 'string') throw judgeError('INVALID_TYPED_VALUE', 'RE');
    if (utf8ByteLength(value) > limits.max_cell_bytes) throw outputLimit('CELL_LIMIT_EXCEEDED');
    if (kind === 'text') return [kind, value];
    if (kind === 'date') {
        if (!DATE_RE.test(value)) throw judgeError('INVALID_TYPED_VALUE', 'RE');
        const y = Number(value.slice(0, 4));
        const m = Number(value.slice(5, 7));
        const d = Number(value.slice(8, 10));
        if (!isValidGregorianDate(y, m, d)) throw judgeError('INVALID_TYPED_VALUE', 'RE');
        return [kind, daysFromCivil(y, m, d)];
    }
    return [kind, parseIsoDatetime(value, kind)];
}
