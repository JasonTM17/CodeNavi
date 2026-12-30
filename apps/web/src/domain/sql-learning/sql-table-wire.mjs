import { TABLE_KEYS, columnWire, configError, decodeCell, isPythonJudgeError, judgeError, outputLimit, parseColumn, pyJsonDumps, strictKeys, utf8ByteLength, utf8SliceDropPartial } from './sql-decimal-cell-codec.mjs';

/**
 * SQL table wire decoding (split out of ./comparison-model.mjs, P3 domain split):
 * canonical cell/table wire shapes, `collectTable`, `parseTable` and `previewTable`.
 * Pure: no DOM, no fetch, no storage, no clock.
 */

export function cellWire(cell) {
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

export class Budget {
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
