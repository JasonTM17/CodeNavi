/**
 * Phase 62 / TC-62 — Pure browser-safe mirror of the real SQL grading comparator:
 *   workers/sql/src/codenavi_sql/grading/comparator.py
 *   workers/sql/src/codenavi_sql/contracts/payload.py   (Column, Limits, Comparison, TieKey)
 *   workers/sql/src/codenavi_sql/contracts/codec.py     (decode_cell, collect, parse_table, Table.preview)
 *
 * Browser-safe: no node:* imports, no process.env, no DOM, no network.
 * Uses BigInt-scaled exact decimal arithmetic (provably identical to Python Decimal with prec=4096
 * for wire values <= 1024 chars: intermediate products/subtractions stay well under 4096 digits).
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
const TABLE_KEYS = Object.freeze(['columns', 'rows']);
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

function configError(code) {
    return new SqlPythonError(code, 'SE', 'ConfigurationError');
}

function judgeError(code, verdict) {
    return new SqlPythonError(code, verdict, 'JudgeError');
}

function outputLimit(code = 'OUTPUT_LIMIT_EXCEEDED') {
    return new SqlPythonError(code, 'OLE', 'OutputLimit');
}

function isPythonJudgeError(err) {
    return err instanceof SqlPythonError;
}

// ---------------------------------------------------------------------------
// Pure string / JSON / UTF-8 helpers (no Buffer)
// ---------------------------------------------------------------------------

function utf8Encode(str) {
    return new TextEncoder().encode(str);
}

function utf8ByteLength(str) {
    return utf8Encode(str).length;
}

function utf8SliceDropPartial(str, maxBytes) {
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

function pyJsonDumps(value, { compact = false, asciiOnly = false } = {}) {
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

function strictKeys(value, allowed, required) {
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

function decimalKey(d) {
    const n = normalizeDecimal(d);
    return `${n.coeff.toString()}E${n.exp}`;
}

function decimalEquals(a, b) {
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

function decimalCompare(a, b) {
    const [ca, cb] = alignCoefficients(a, b);
    return ca < cb ? -1 : ca > cb ? 1 : 0;
}

function decimalAbs(a) {
    return { coeff: a.coeff < 0n ? -a.coeff : a.coeff, exp: a.exp };
}

function decimalSub(a, b) {
    const [ca, cb, e] = alignCoefficients(a, b);
    return { coeff: ca - cb, exp: e };
}

function decimalMul(a, b) {
    return { coeff: a.coeff * b.coeff, exp: a.exp + b.exp };
}

function decimalMax(a, b) {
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

function columnWire(col) {
    return { name: col.name, type: col.type, nullable: col.nullable };
}

function columnEquals(a, b) {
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

function cellWire(cell) {
    const [kind, value] = cell;
    if (kind === 'null') return { type: 'null' };
    if (kind === 'integer') return { type: 'integer', value: value.coeff.toString() };
    if (kind === 'decimal' || kind === 'float') return { type: kind, value: wireDecimalString(value) };
    if (kind === 'boolean') return { type: kind, value: value };
    if (kind === 'text') return { type: kind, value: value };
    if (kind === 'date') {
        const days = value;
        const z = days + 719468;
        const era = Math.floor((z >= 0 ? z : z - 146096) / 146097);
        const doe = z - era * 146097;
        const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365);
        const y = yoe + era * 400;
        const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
        const mp = Math.floor((5 * doy + 2) / 153);
        const d = doy - Math.floor((153 * mp + 2) / 5) + 1;
        const m = mp + (mp < 10 ? 3 : -9);
        const yy = y + (m <= 2 ? 1 : 0);
        return { type: kind, value: `${String(yy).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}` };
    }
    // timestamp / instant: canonical ISO rendering from micros
    const micros = value;
    const dayMicros = 86_400_000_000n;
    const days = Number(micros >= 0n ? micros / dayMicros : (micros - dayMicros + 1n) / dayMicros);
    let rem = micros - BigInt(days) * dayMicros;
    if (rem < 0n) rem += dayMicros;
    const z = days + 719468;
    const era = Math.floor((z >= 0 ? z : z - 146096) / 146097);
    const doe = z - era * 146097;
    const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365);
    const y = yoe + era * 400;
    const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
    const mp = Math.floor((5 * doy + 2) / 153);
    const dd = doy - Math.floor((153 * mp + 2) / 5) + 1;
    const mo = mp + (mp < 10 ? 3 : -9);
    const yy = y + (mo <= 2 ? 1 : 0);
    const secTotal = Number(rem / 1_000_000n);
    const fracMicros = Number(rem % 1_000_000n);
    const hh = Math.floor(secTotal / 3600);
    const mm = Math.floor((secTotal % 3600) / 60);
    const ss = secTotal % 60;
    const frac = fracMicros ? '.' + String(fracMicros).padStart(6, '0') : '';
    const suffix = kind === 'instant' ? '+00:00' : '';
    return {
        type: kind,
        value: `${String(yy).padStart(4, '0')}-${String(mo).padStart(2, '0')}-${String(dd).padStart(2, '0')}T${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}${frac}${suffix}`,
    };
}

function wireDecimalString(d) {
    // Renders an equivalent Decimal string; only used in feedback previews on public data.
    const coeff = d.coeff;
    const sign = coeff < 0n ? '-' : '';
    const digits = (coeff < 0n ? -coeff : coeff).toString();
    if (d.exp >= 0) return sign + digits + '0'.repeat(d.exp);
    const pointPos = digits.length + d.exp;
    if (pointPos > 0) return `${sign}${digits.slice(0, pointPos)}.${digits.slice(pointPos)}`;
    return `${sign}0.${'0'.repeat(-pointPos)}${digits}`;
}

function collectTable(columns, rawRows, limits) {
    const rows = [];
    let total = utf8ByteLength(pyJsonDumps(columns.map(columnWire), { compact: false, asciiOnly: false }));
    for (const rawRow of rawRows) {
        if (rows.length >= limits.max_rows) throw outputLimit();
        if (!Array.isArray(rawRow) || rawRow.length !== columns.length) throw judgeError('COLUMN_COUNT_MISMATCH', 'WA');
        const byteCount = utf8ByteLength(pyJsonDumps(rawRow, { compact: true, asciiOnly: false }));
        total += byteCount;
        if (total > limits.max_bytes) throw outputLimit();
        const cells = rawRow.map((cell, i) => decodeCell(cell, columns[i], limits));
        if (cells.some((c, i) => c[0] === 'null' && !columns[i].nullable)) throw judgeError('NULLABILITY_MISMATCH', 'WA');
        rows.push(cells);
    }
    if (total > limits.max_bytes) throw outputLimit();
    return { columns, rows, byte_count: total };
}

export function parseTable(raw, limits, { oracle = false } = {}) {
    try {
        const data = strictKeys(raw, TABLE_KEYS, TABLE_KEYS);
        if (!Array.isArray(data.columns) || data.columns.length < 1 || data.columns.length > 64 || !Array.isArray(data.rows)) {
            throw configError('INVALID_RESULT');
        }
        const columns = data.columns.map(parseColumn);
        return collectTable(columns, data.rows, limits);
    } catch (err) {
        if (isPythonJudgeError(err) && oracle) throw configError('INVALID_ORACLE_RESULT');
        throw err;
    }
}

export function previewTable(table, limits) {
    const rows = [];
    let truncatedCells = false;
    let previewSize = utf8ByteLength(pyJsonDumps(table.columns.map(columnWire), { compact: false, asciiOnly: false }));
    for (const row of table.rows.slice(0, limits.preview_rows)) {
        const values = row.map((cell) => {
            const wire = cellWire(cell);
            if (cell[0] === 'text' && utf8ByteLength(cell[1]) > limits.preview_cell_bytes) {
                truncatedCells = true;
                return { type: 'text', value: utf8SliceDropPartial(cell[1], limits.preview_cell_bytes), truncated: true };
            }
            return wire;
        });
        const rowBytes = utf8ByteLength(pyJsonDumps(values, { compact: true, asciiOnly: false }));
        if (previewSize + rowBytes > limits.preview_bytes) {
            truncatedCells = true;
            break;
        }
        previewSize += rowBytes;
        rows.push(values);
    }
    return {
        columns: table.columns.map(columnWire),
        rows,
        totalRows: table.rows.length,
        truncated: truncatedCells || rows.length < table.rows.length,
    };
}

// ---------------------------------------------------------------------------
// Comparator — mirror grading/comparator.py
// ---------------------------------------------------------------------------

class Budget {
    constructor(limits) {
        this.deadline = performance.now() + limits.compare_ms;
        this.checks = 0;
        this.maxChecks = limits.max_match_checks;
    }

    check({ match = false } = {}) {
        if (match) this.checks += 1;
        if (this.checks > this.maxChecks || performance.now() > this.deadline) {
            throw configError('COMPARATOR_BUDGET_EXCEEDED');
        }
    }
}

function cellEqual(left, right, policy) {
    if (left[0] !== right[0]) return false;
    if (left[0] !== 'float') {
        if (left[0] === 'decimal' || left[0] === 'integer') return decimalEquals(left[1], right[1]);
        if (left[0] === 'null') return true;
        return left[1] === right[1];
    }
    const a = left[1];
    const b = right[1];
    const diff = decimalAbs(decimalSub(a, b));
    const maxAbs = decimalMax(decimalAbs(a), decimalAbs(b));
    const bound = decimalMax(policy.absolute_tolerance, decimalMul(policy.relative_tolerance, maxAbs));
    return decimalCompare(diff, bound) <= 0;
}

function rowEqual(left, right, policy) {
    const n = Math.min(left.length, right.length);
    for (let i = 0; i < n; i++) if (!cellEqual(left[i], right[i], policy)) return false;
    return true;
}

function cellCanonicalKey(cell) {
    const [kind, value] = cell;
    if (kind === 'null') return 'N';
    if (kind === 'integer') return `i:${value.coeff.toString()}`;
    if (kind === 'decimal' || kind === 'float') return `${kind === 'decimal' ? 'd' : 'f'}:${decimalKey(value)}`;
    if (kind === 'boolean') return value ? 'b:1' : 'b:0';
    if (kind === 'text') return `t:${JSON.stringify(value)}`;
    return `${kind}:${value.toString()}`;
}

function rowKey(row) {
    return JSON.stringify(row.map(cellCanonicalKey));
}

function compareCodePointStrings(a, b) {
    const ca = [...a];
    const cb = [...b];
    const n = Math.min(ca.length, cb.length);
    for (let i = 0; i < n; i++) {
        const pa = ca[i].codePointAt(0);
        const pb = cb[i].codePointAt(0);
        if (pa !== pb) return pa < pb ? -1 : 1;
    }
    return ca.length === cb.length ? 0 : ca.length < cb.length ? -1 : 1;
}

function cellLess(left, right) {
    const kind = left[0];
    if (kind === 'integer') return left[1].coeff < right[1].coeff;
    if (kind === 'timestamp' || kind === 'instant' || kind === 'date') {
        return left[1] < right[1];
    }
    if (kind === 'decimal') return decimalCompare(left[1], right[1]) < 0;
    if (kind === 'boolean') return left[1] === false && right[1] === true;
    return compareCodePointStrings(left[1], right[1]) < 0;
}

function bagEqual(expected, actual, policy, limits, budget) {
    budget.check();
    if (expected.length !== actual.length) return false;
    const tolZero = policy.absolute_tolerance.coeff === 0n && policy.relative_tolerance.coeff === 0n;
    if (tolZero) {
        const counts = new Map();
        for (const row of expected) {
            const k = rowKey(row);
            counts.set(k, (counts.get(k) ?? 0) + 1);
        }
        for (const row of actual) {
            const k = rowKey(row);
            const prev = counts.get(k);
            if (!prev) return false;
            if (prev === 1) counts.delete(k);
            else counts.set(k, prev - 1);
        }
        return counts.size === 0;
    }
    if (expected.length > limits.max_tolerant_rows) throw configError('TOLERANT_MATCHING_LIMIT');
    if (expected.length === 0) return true;
    let exactIndices = expected[0].map((cell, i) => (cell[0] !== 'float' ? i : -1)).filter((i) => i !== -1);
    const allRows = [...expected, ...actual];
    exactIndices = exactIndices.filter((i) => allRows.every((r) => r[i][0] !== 'float'));
    const rightBuckets = new Map();
    actual.forEach((row, j) => {
        const bk = JSON.stringify(exactIndices.map((i) => cellCanonicalKey(row[i])));
        if (!rightBuckets.has(bk)) rightBuckets.set(bk, []);
        rightBuckets.get(bk).push(j);
    });
    const edges = [];
    for (const left of expected) {
        const adjacent = [];
        const bk = JSON.stringify(exactIndices.map((i) => cellCanonicalKey(left[i])));
        const bucket = rightBuckets.get(bk) ?? [];
        for (const j of bucket) {
            budget.check({ match: true });
            if (rowEqual(left, actual[j], policy)) adjacent.push(j);
        }
        if (adjacent.length === 0) return false;
        edges.push(adjacent);
    }

    const owner = new Map(); // right index -> left index
    function augment(start) {
        const queue = [start];
        const visitedLeft = new Set([start]);
        const via = new Map(); // left -> [previousLeft, previousRight]
        for (let qi = 0; qi < queue.length; qi++) {
            budget.check();
            let left = queue[qi];
            for (const right of edges[left]) {
                if (!owner.has(right)) {
                    owner.set(right, left);
                    while (left !== start) {
                        const [previousLeft, previousRight] = via.get(left);
                        owner.set(previousRight, previousLeft);
                        left = previousLeft;
                    }
                    return true;
                }
                const previous = owner.get(right);
                if (!visitedLeft.has(previous)) {
                    visitedLeft.add(previous);
                    via.set(previous, [left, right]);
                    queue.push(previous);
                }
            }
        }
        return false;
    }
    for (let i = 0; i < expected.length; i++) if (!augment(i)) return false;
    return true;
}

function keyOf(row, policy) {
    return policy.tie_keys.map((key) => row[key.index]);
}

function keyTupleEqual(a, b) {
    return a.length === b.length && a.every((cell, i) => cellCanonicalKey(cell) === cellCanonicalKey(b[i]));
}

function keyCompare(left, right, policy) {
    for (let i = 0; i < policy.tie_keys.length; i++) {
        const a = left[i];
        const b = right[i];
        const rule = policy.tie_keys[i];
        if (cellCanonicalKey(a) === cellCanonicalKey(b)) continue;
        if (a[0] === 'null' || b[0] === 'null') {
            return (a[0] === 'null' ? -1 : 1) * (rule.nulls === 'first' ? 1 : -1);
        }
        if (a[0] !== b[0]) throw configError('INVALID_TIE_TYPES');
        const result = cellLess(a, b) ? -1 : 1;
        return rule.direction === 'asc' ? result : -result;
    }
    return 0;
}

function groupsOf(rows, policy, { oracle = false } = {}) {
    const result = [];
    for (const row of rows) {
        const key = keyOf(row, policy);
        if (result.length === 0 || !keyTupleEqual(result[result.length - 1][0], key)) {
            if (result.length > 0 && keyCompare(result[result.length - 1][0], key, policy) >= 0) {
                if (oracle) throw configError('INVALID_ORACLE_ORDER');
                return [];
            }
            result.push([key, [row]]);
        } else {
            result[result.length - 1][1].push(row);
        }
    }
    return result;
}

export function compareTables(expected, actual, policy, limits) {
    const budget = new Budget(limits);
    if (expected.columns.length !== actual.columns.length) {
        return { equal: false, reason_code: 'COLUMN_COUNT_MISMATCH' };
    }
    let act = actual;
    if (policy.match_columns_by_name) {
        const names = actual.columns.map((c) => c.name);
        const target = expected.columns.map((c) => c.name);
        const setNames = new Set(names);
        const setTarget = new Set(target);
        if (setNames.size !== names.length || setTarget.size !== target.length || setNames.size !== setTarget.size || ![...setNames].every((n) => setTarget.has(n))) {
            return { equal: false, reason_code: 'COLUMN_NAME_MISMATCH' };
        }
        const order = target.map((name) => names.indexOf(name));
        act = {
            columns: order.map((i) => actual.columns[i]),
            rows: actual.rows.map((r) => order.map((i) => r[i])),
            byte_count: actual.byte_count,
        };
    }
    if (expected.columns.some((c, i) => c.type !== act.columns[i].type)) {
        return { equal: false, reason_code: 'COLUMN_TYPE_MISMATCH' };
    }
    if (policy.check_column_names && expected.columns.some((c, i) => c.name !== act.columns[i].name)) {
        return { equal: false, reason_code: 'COLUMN_NAME_MISMATCH' };
    }
    if (expected.rows.length !== actual.rows.length) {
        return { equal: false, reason_code: 'ROW_COUNT_MISMATCH' };
    }
    let equal = true;
    if (policy.mode === 'ordered') {
        for (let i = 0; i < expected.rows.length; i++) {
            budget.check();
            if (!rowEqual(expected.rows[i], act.rows[i], policy)) {
                equal = false;
                break;
            }
        }
    } else if (policy.mode === 'ordered_with_ties') {
        const eg = groupsOf(expected.rows, policy, { oracle: true });
        const ag = groupsOf(act.rows, policy, { oracle: false });
        equal = eg.length === ag.length;
        if (equal) {
            for (let i = 0; i < eg.length; i++) {
                if (!keyTupleEqual(eg[i][0], ag[i][0]) || !bagEqual(eg[i][1], ag[i][1], policy, limits, budget)) {
                    equal = false;
                    break;
                }
            }
        }
    } else {
        equal = bagEqual(expected.rows, act.rows, policy, limits, budget);
    }
    budget.check();
    return { equal, reason_code: equal ? 'ACCEPTED' : 'RESULT_MISMATCH' };
}

// ---------------------------------------------------------------------------
// Full pipeline mirror + pedagogical feedback builder (no hidden value leakage)
// ---------------------------------------------------------------------------

const SPEC_KEYS = Object.freeze(['dialect', 'tables', 'columns', 'comparison', 'limits']);

/**
 * Mirrors SqlSpec.parse + execute_job's per-dataset pipeline for one dataset.
 * Always resolves to a fixed-shape result object (never throws for contract/SQL errors).
 *
 * Fixed keys:
 *  outcome ('compare' | 'error'), equal, comparisonReasonCode, errorCode, errorClass, errorVerdict, verdict, reasonCode
 */
export function runComparisonCase(caseDef) {
    try {
        const rawCols = caseDef.columns ?? (caseDef.expected && Array.isArray(caseDef.expected.columns) ? caseDef.expected.columns : []);
        const columns = rawCols.map(parseColumn);
        const comparison = parseComparison(caseDef.comparison, columns);
        const limits = parseLimits(caseDef.limits);

        if (caseDef.executionError) {
            const err = caseDef.executionError;
            return {
                outcome: 'error',
                equal: null,
                comparisonReasonCode: null,
                errorCode: err.code,
                errorClass: 'JudgeError',
                errorVerdict: err.verdict,
                verdict: err.verdict,
                reasonCode: err.code,
            };
        }

        const expected = parseTable(caseDef.expected, limits, { oracle: true });
        if (expected.columns.length !== columns.length || expected.columns.some((c, i) => !columnEquals(c, columns[i]))) {
            throw configError('ORACLE_COLUMN_CONTRACT_MISMATCH');
        }
        const actual = parseTable(caseDef.actual, limits, { oracle: false });
        const cmp = compareTables(expected, actual, comparison, limits);
        return {
            outcome: 'compare',
            equal: cmp.equal,
            comparisonReasonCode: cmp.reason_code,
            errorCode: null,
            errorClass: null,
            errorVerdict: null,
            verdict: cmp.equal ? 'AC' : 'WA',
            reasonCode: cmp.equal ? 'ACCEPTED' : 'RESULT_MISMATCH',
        };
    } catch (err) {
        if (isPythonJudgeError(err)) {
            return {
                outcome: 'error',
                equal: null,
                comparisonReasonCode: null,
                errorCode: err.code,
                errorClass: err.pyClass,
                errorVerdict: err.verdict,
                verdict: err.verdict,
                reasonCode: err.code,
            };
        }
        throw err;
    }
}

function exactRowMultiset(rows) {
    const counts = new Map();
    for (const r of rows) counts.set(rowKey(r), (counts.get(rowKey(r)) ?? 0) + 1);
    return counts;
}

function sameExactRowMultiset(a, b) {
    if (a.length !== b.length) return false;
    const ca = exactRowMultiset(a);
    for (const r of b) {
        const k = rowKey(r);
        const prev = ca.get(k);
        if (!prev) return false;
        if (prev === 1) ca.delete(k);
        else ca.set(k, prev - 1);
    }
    return ca.size === 0;
}

function hasNullConfusionPair(eRow, aRow) {
    const n = Math.min(eRow.length, aRow.length);
    for (let i = 0; i < n; i++) {
        const e = eRow[i];
        const a = aRow[i];
        if (e[0] === 'null' && a[0] === 'text' && a[1] === '') return true;
        if (a[0] === 'null' && e[0] === 'text' && e[1] === '') return true;
        if (e[0] === 'null' && (a[0] === 'integer' || a[0] === 'decimal') && a[1].coeff === 0n) return true;
        if (a[0] === 'null' && (e[0] === 'integer' || e[0] === 'decimal') && e[1].coeff === 0n) return true;
    }
    return false;
}

function collectPublicMismatchExamples(expected, actual, policy, maxExamples) {
    const examples = [];
    if (policy.mode === 'ordered') {
        for (let i = 0; i < Math.max(expected.rows.length, actual.rows.length) && examples.length < maxExamples; i++) {
            const e = expected.rows[i];
            const a = actual.rows[i];
            if (!e || !a || rowKey(e) !== rowKey(a)) {
                examples.push({
                    kind: e && a ? 'position-diff' : e ? 'expected-only' : 'actual-only',
                    rowIndex: i,
                    expected: e ? e.map(cellWire) : null,
                    actual: a ? a.map(cellWire) : null,
                });
            }
        }
        return examples;
    }
    // bag-style surplus counting on canonical exact keys
    const eMap = new Map();
    const aMap = new Map();
    expected.rows.forEach((r, idx) => {
        const k = rowKey(r);
        if (!eMap.has(k)) eMap.set(k, []);
        eMap.get(k).push({ row: r, rowIndex: idx });
    });
    actual.rows.forEach((r, idx) => {
        const k = rowKey(r);
        if (!aMap.has(k)) aMap.set(k, []);
        aMap.get(k).push({ row: r, rowIndex: idx });
    });
    const keys = new Set([...eMap.keys(), ...aMap.keys()]);
    for (const k of keys) {
        if (examples.length >= maxExamples) break;
        const ea = eMap.get(k) ?? [];
        const aa = aMap.get(k) ?? [];
        const surplus = Math.min(Math.abs(ea.length - aa.length), maxExamples - examples.length);
        for (let s = 0; s < surplus; s++) {
            if (ea.length > aa.length) {
                examples.push({ kind: 'expected-only', rowIndex: ea[s].rowIndex, expected: ea[s].row.map(cellWire), actual: null });
            } else {
                examples.push({ kind: 'actual-only', rowIndex: aa[s].rowIndex, expected: null, actual: aa[s].row.map(cellWire) });
            }
        }
    }
    return examples;
}

/**
 * Builds UI-safe grading feedback.
 *
 * - Grades on FULL tables first (worker decision), then slices ONLY the public display preview.
 * - `preview.truncated = true` never changes `verdict`, `reasonCode` or `comparisonReasonCode`.
 * - `hidden` datasets NEVER include row/cell values, previews or total row counts.
 */
export function buildComparisonFeedback({
    expected,
    actual,
    policy = ENGINE_DEFAULT_COMPARISON,
    limits: limitsRaw = undefined,
    visibility = 'public',
    executionError = null,
    maxDisplayRows = 5,
    maxMismatchExamples = 3,
    guideHref = 'sql-comparison-guide',
} = {}) {
    const isPublic = visibility === 'public' || visibility === 'samples';
    let parsedPolicy;
    let limits;
    try {
        const cols = (expected?.columns ?? []).map(parseColumn);
        parsedPolicy = parseComparison(policy, cols);
        limits = parseLimits(limitsRaw);
    } catch (err) {
        if (!isPythonJudgeError(err)) throw err;
        return {
            visibility: isPublic ? visibility : 'hidden',
            comparisonRan: false,
            hasResultTable: false,
            equal: null,
            verdict: err.verdict,
            reasonCode: err.code,
            comparisonReasonCode: null,
            mismatchCategory: 'CONFIG_ERROR',
            guideHref,
            preview: { truncated: true, rowsOmitted: true },
            ...(isPublic ? { mismatchExamples: [] } : {}),
        };
    }

    if (executionError) {
        return {
            visibility: isPublic ? visibility : 'hidden',
            comparisonRan: false,
            hasResultTable: false,
            equal: null,
            verdict: executionError.verdict,
            reasonCode: executionError.code,
            comparisonReasonCode: null,
            mismatchCategory: 'EXECUTION_ERROR',
            guideHref,
            preview: { truncated: false, rowsOmitted: true },
            ...(isPublic ? { mismatchExamples: [] } : {}),
        };
    }

    let expectedTable = null;
    let actualTable = null;
    try {
        expectedTable = parseTable(expected, limits, { oracle: true });
    } catch (err) {
        if (!isPythonJudgeError(err)) throw err;
        return {
            visibility: isPublic ? visibility : 'hidden',
            comparisonRan: false,
            hasResultTable: false,
            equal: null,
            verdict: err.verdict,
            reasonCode: err.code,
            comparisonReasonCode: null,
            mismatchCategory: 'ORACLE_ERROR',
            guideHref,
            preview: { truncated: false, rowsOmitted: true },
            ...(isPublic ? { mismatchExamples: [] } : {}),
        };
    }
    try {
        actualTable = parseTable(actual, limits, { oracle: false });
    } catch (err) {
        if (!isPythonJudgeError(err)) throw err;
        const isTypeOrShape = err.code === 'COLUMN_TYPE_MISMATCH' || err.code === 'COLUMN_COUNT_MISMATCH' || err.code === 'NULLABILITY_MISMATCH';
        return {
            visibility: isPublic ? visibility : 'hidden',
            comparisonRan: false,
            hasResultTable: false,
            equal: null,
            verdict: err.verdict,
            reasonCode: err.code,
            comparisonReasonCode: null,
            mismatchCategory: isTypeOrShape ? err.code : err.verdict === 'OLE' ? 'OUTPUT_LIMIT' : 'RESULT_TYPE_ERROR',
            guideHref,
            preview: { truncated: false, rowsOmitted: true },
            ...(isPublic ? { mismatchExamples: [] } : {}),
        };
    }

    // FULL result comparison — authoritative worker decision before any preview truncation.
    const cmp = compareTables(expectedTable, actualTable, parsedPolicy, limits);
    const verdict = cmp.equal ? 'AC' : 'WA';
    const reasonCode = cmp.equal ? 'ACCEPTED' : 'RESULT_MISMATCH';

    let mismatchCategory = cmp.reason_code;
    let nullConfusionHint = false;
    if (!cmp.equal && cmp.reason_code === 'RESULT_MISMATCH') {
        if (parsedPolicy.mode !== 'bag' && sameExactRowMultiset(expectedTable.rows, actualTable.rows)) {
            mismatchCategory = 'ORDER_MISMATCH';
        } else {
            mismatchCategory = 'MULTISET_DIFF';
        }
        nullConfusionHint = expectedTable.rows.some((er) => actualTable.rows.some((ar) => hasNullConfusionPair(er, ar)));
    }

    if (!isPublic) {
        // Hidden rows/cells are never emitted: reason category only.
        return {
            visibility: 'hidden',
            comparisonRan: true,
            hasResultTable: true,
            equal: cmp.equal,
            verdict,
            reasonCode,
            comparisonReasonCode: cmp.reason_code,
            mismatchCategory,
            guideHref,
            preview: { truncated: true, rowsOmitted: true, reasonCode: 'HIDDEN_ROWS_WITHHELD' },
        };
    }

    const expPrev = previewTable(expectedTable, limits);
    const actPrev = previewTable(actualTable, limits);
    const n = Math.max(0, Math.min(maxDisplayRows, limits.preview_rows));
    const expRows = expPrev.rows.slice(0, n);
    const actRows = actPrev.rows.slice(0, n);
    const truncated = expRows.length < expectedTable.rows.length || actRows.length < actualTable.rows.length || expPrev.truncated || actPrev.truncated;

    return {
        visibility,
        comparisonRan: true,
        hasResultTable: true,
        equal: cmp.equal,
        verdict,
        reasonCode,
        comparisonReasonCode: cmp.reason_code,
        mismatchCategory,
        nullConfusionHint,
        guideHref,
        preview: {
            columns: expPrev.columns.map(columnWire),
            actualColumns: actPrev.columns.map(columnWire),
            expectedRows: expRows,
            actualRows: actRows,
            totalExpectedRows: expectedTable.rows.length,
            totalActualRows: actualTable.rows.length,
            maxDisplayRows: n,
            truncated,
        },
        mismatchExamples: cmp.equal ? [] : collectPublicMismatchExamples(expectedTable, actualTable, parsedPolicy, Math.max(0, maxMismatchExamples)),
    };
}
