/**
 * Phase 59 / TC-59 — Pure offline model for SELECT projection, WHERE filtering,
 * duplicate retention (multiset semantics) and DISTINCT.
 *
 * Browser-safe: no node:* imports, no process.env, no DOM, no network, no clock/random.
 * All values are plain JSON-compatible objects/arrays.
 */

export const SQL_WRITE_ORDER = Object.freeze(['SELECT', 'FROM', 'WHERE']);
export const SQL_LOGICAL_ORDER = Object.freeze(['FROM', 'WHERE', 'SELECT']);

export const DEFAULT_COLLATION_BY_DIALECT = Object.freeze({
    postgresql: 'case-sensitive',
    mysql: 'case-sensitive', // CodeNavi Slot server/collation default is utf8mb4_0900_bin (verified live).
});

/**
 * Small table: two rows named 'Bút' with different ids, one row named 'Vở'.
 * Extra `price` and `category` columns support transfer tasks (change displayed column).
 */
export const PRODUCTS_FIXTURE = Object.freeze([
    Object.freeze({ id: 101, name: 'Bút', price: 5000, status: 'paid', category: 'viết' }),
    Object.freeze({ id: 102, name: 'Bút', price: 6000, status: 'pending', category: 'viết' }),
    Object.freeze({ id: 103, name: 'Vở', price: 12000, status: 'paid', category: 'giấy' }),
]);

export const TRANSFER_PRODUCTS_FIXTURE = Object.freeze([
    Object.freeze({ id: 201, name: 'Bút', price: 5000, status: 'paid', category: 'viết' }),
    Object.freeze({ id: 202, name: 'Bút', price: 6000, status: 'paid', category: 'viết' }),
    Object.freeze({ id: 203, name: 'Vở', price: 12000, status: 'pending', category: 'giấy' }),
    Object.freeze({ id: 204, name: 'Thước', price: 8000, status: 'paid', category: 'đo' }),
]);

const VALID_PHASES = Object.freeze(['FROM', 'WHERE', 'SELECT', 'DISTINCT']);

/**
 * Returns the phase sequence actually used to run a query stage-by-stage.
 * kind = 'written' -> SELECT → FROM → WHERE (surface syntax order, not execution order)
 * kind = 'logical' -> FROM → WHERE → SELECT (logical SQL inference order)
 */
export function sqlPhaseOrder(kind = 'logical') {
    if (kind === 'logical') return [...SQL_LOGICAL_ORDER];
    if (kind === 'written') return [...SQL_WRITE_ORDER];
    throw new Error(`UNKNOWN_SQL_ORDER_KIND:${kind}`);
}

export function pipelinePhasesForMode(mode = 'logical-sql') {
    if (mode === 'logical-sql') return ['FROM', 'WHERE', 'SELECT'];
    if (mode === 'projection-first') return ['FROM', 'SELECT', 'WHERE'];
    throw new Error(`UNKNOWN_PIPELINE_MODE:${mode}`);
}

function cloneRows(rows) {
    return rows.map((row) => ({ ...row }));
}

function deepFreezePlain(value) {
    if (value && typeof value === 'object' && !Object.isFrozen(value)) {
        Object.freeze(value);
        for (const child of Object.values(value)) deepFreezePlain(child);
    }
    return value;
}

function compareValue(a, b, collation) {
    if (a === null || a === undefined || b === null || b === undefined) {
        return null; // SQL UNKNOWN for NULL comparisons in WHERE
    }
    if (collation === 'case-insensitive' && typeof a === 'string' && typeof b === 'string') {
        const la = a.toLowerCase();
        const lb = b.toLowerCase();
        return la === lb ? 0 : la < lb ? -1 : 1;
    }
    if (typeof a !== typeof b) return null;
    if (a === b) return 0;
    return a < b ? -1 : 1;
}

export function evaluateWherePredicate(row, where, collation = 'case-sensitive') {
    if (!where) return { kept: true, truth: 'TRUE' };
    const cmp = compareValue(row[where.column], where.value, collation);
    if (cmp === null) return { kept: false, truth: 'UNKNOWN' };
    let ok = false;
    switch (where.op ?? '=') {
        case '=':
            ok = cmp === 0;
            break;
        case '!=':
        case '<>':
            ok = cmp !== 0;
            break;
        case '>':
            ok = cmp > 0;
            break;
        case '<':
            ok = cmp < 0;
            break;
        case '>=':
            ok = cmp >= 0;
            break;
        case '<=':
            ok = cmp <= 0;
            break;
        default:
            throw new Error(`UNSUPPORTED_WHERE_OP:${where.op}`);
    }
    return { kept: ok, truth: ok ? 'TRUE' : 'FALSE' };
}

export function resolveCollation({ collation, dialect } = {}) {
    if (collation === 'case-sensitive' || collation === 'case-insensitive') return collation;
    if (dialect && DEFAULT_COLLATION_BY_DIALECT[dialect]) return DEFAULT_COLLATION_BY_DIALECT[dialect];
    return 'case-sensitive';
}

export function collationEquals(left, right, collation = 'case-sensitive') {
    if (left === null || right === null || left === undefined || right === undefined) return null;
    return compareValue(left, right, collation) === 0;
}

/**
 * Multiset counts of projected scalar/tuple values, insensitive to input order.
 * Returns { entries: [{ key, value, count }], total, byValue } where byValue is a plain map
 * for string labels (keys escaped safely).
 */
export function multisetCounts(values) {
    const map = new Map();
    for (const value of values) {
        const key = typeof value === 'string' ? `s:${value}` : `j:${JSON.stringify(value)}`;
        const entry = map.get(key) ?? { key, value: value, count: 0 };
        entry.count += 1;
        map.set(key, entry);
    }
    const entries = [...map.values()].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    return {
        total: values.length,
        distinctCount: entries.length,
        entries: entries.map((e) => ({ key: e.key, value: e.value, count: e.count })),
        countOf: (target) => {
            const key = typeof target === 'string' ? `s:${target}` : `j:${JSON.stringify(target)}`;
            return map.get(key)?.count ?? 0;
        },
    };
}

export function sameMultiplicities(valuesA, valuesB) {
    const a = multisetCounts(valuesA);
    const b = multisetCounts(valuesB);
    if (a.total !== b.total || a.distinctCount !== b.distinctCount) return false;
    return a.entries.every((entry) => b.countOf(entry.value) === entry.count);
}

function snapshotTable(phase, columns, rows, rowLabels, extra = {}) {
    return {
        phase,
        columns: [...columns],
        rows: cloneRows(rows),
        rowCount: rows.length,
        columnCount: columns.length,
        rowLabels: [...rowLabels],
        ...extra,
    };
}

/**
 * Executes a stage-by-stage SELECT pipeline on rows with explicit labels.
 *
 * mode = 'logical-sql'       -> FROM → WHERE → SELECT (→ DISTINCT if distinct=true)
 * mode = 'projection-first'  -> FROM → SELECT → WHERE (WHERE can still reference a base
 *                               column via row label lookup, showing why `id` can be hidden
 *                               while labels stay alive; if `status` is projected it filters directly).
 *
 * Hiding `id` NEVER merges rows and NEVER drops duplicates: `rowLabels` retains original ids.
 */
export function runSelectPipeline(baseRows, options = {}) {
    const {
        select = ['name'],
        where = null,
        distinct = false,
        mode = 'logical-sql',
        collation: collationOpt,
        dialect,
        labels,
    } = options;
    const collation = resolveCollation({ collation: collationOpt, dialect });
    const tableColumns = baseRows.length ? Object.keys(baseRows[0]) : [];
    for (const col of select) {
        if (!tableColumns.includes(col)) throw new Error(`UNKNOWN_SELECT_COLUMN:${col}`);
    }
    if (where && !tableColumns.includes(where.column)) {
        throw new Error(`UNKNOWN_WHERE_COLUMN:${where.column}`);
    }

    const sourceRows = baseRows.map((r) => ({ ...r }));
    const sourceByLabel = new Map();
    const labelOf = (index) => (labels && labels[index] !== undefined ? String(labels[index]) : `row#${sourceRows[index].id ?? index + 1}`);

    let workingRows = cloneRows(sourceRows);
    let workingLabels = sourceRows.map((_, i) => labelOf(i));
    let workingCols = tableColumns;
    const steps = [snapshotTable('FROM', workingCols, workingRows, workingLabels)];
    const phases = pipelinePhasesForMode(mode);

    const sourceSnapshotByLabel = new Map();
    sourceRows.forEach((r, i) => {
        const lbl = labelOf(i);
        sourceByLabel.set(lbl, r);
        sourceSnapshotByLabel.set(lbl, r);
    });

    const runWhere = () => {
        const beforeRows = workingRows;
        const beforeLabels = workingLabels;
        const keptRows = [];
        const keptLabels = [];
        const trace = [];
        workingRows.forEach((row, idx) => {
            const label = workingLabels[idx];
            const sourceRow = sourceSnapshotByLabel.get(label) ?? row;
            const verdict = evaluateWherePredicate(where ? sourceRow : row, where, collation);
            // Record row label and hidden source values for pedagogical explanation.
            trace.push({
                rowLabel: label,
                truth: verdict.truth,
                kept: verdict.kept,
                sourceLabelPreserved: Boolean(sourceRow),
                sourceStatus: sourceRow && where ? sourceRow[where.column] : undefined,
            });
            if (verdict.kept) {
                keptRows.push(row);
                keptLabels.push(label);
            }
        });
        workingRows = keptRows;
        workingLabels = keptLabels;
        steps.push(snapshotTable('WHERE', workingCols, workingRows, workingLabels, {
            where: where ? { ...where, collation } : null,
            rowLabelsKept: [...workingLabels],
            labelsBeforeFilter: trace.map((t) => t.rowLabel),
            decisions: trace,
            rowsRemoved: beforeRows.length - keptRows.length,
        }));
    };

    const runSelect = () => {
        workingRows = workingRows.map((row) => {
            const projected = {};
            for (const col of select) projected[col] = row[col];
            return projected;
        });
        workingCols = [...select];
        steps.push(snapshotTable('SELECT', workingCols, workingRows, workingLabels, {
            labelsPreservedAfterHidingId: !select.includes('id'),
        }));
    };

    for (const phase of phases) {
        if (phase === 'FROM') continue; // already recorded initial FROM snapshot
        if (!VALID_PHASES.includes(phase)) throw new Error(`INVALID_PIPELINE_PHASE:${phase}`);
        if (phase === 'WHERE') runWhere();
        if (phase === 'SELECT') runSelect();
    }

    const beforeDistinct = snapshotTable('BEFORE_DISTINCT', workingCols, workingRows, workingLabels);
    if (distinct) {
        const seen = new Set();
        const dedupRows = [];
        const dedupLabels = [];
        workingRows.forEach((row, idx) => {
            const key = JSON.stringify(select.map((c) => row[c]));
            if (!seen.has(key)) {
                seen.add(key);
                dedupRows.push(row);
                dedupLabels.push(workingLabels[idx]);
            }
        });
        workingRows = dedupRows;
        workingLabels = dedupLabels;
        steps.push(snapshotTable('DISTINCT', workingCols, workingRows, workingLabels, {
            removedDuplicateRows: beforeDistinct.rowCount - workingRows.length,
        }));
    }

    const projectedValues = workingRows.map((r) => (select.length === 1 ? r[select[0]] : select.map((c) => r[c])));
    return deepFreezePlain({
        mode,
        collation,
        distinctApplied: Boolean(distinct),
        writeOrder: [...SQL_WRITE_ORDER],
        logicalOrder: [...SQL_LOGICAL_ORDER],
        executedPhases: steps.map((s) => s.phase),
        steps,
        beforeDistinct,
        final: workingRows.length
            ? snapshotTable('FINAL', workingCols, workingRows, workingLabels, { values: projectedValues })
            : { phase: 'FINAL', columns: [...workingCols], rows: [], rowCount: 0, columnCount: workingCols.length, rowLabels: [], values: [] },
    });
}

/**
 * Models the classroom flow: learner first predicts the projection (bag with duplicates),
 * THEN explicitly adds DISTINCT. Never auto-applies DISTINCT on a wrong guess.
 */
export function selectWithPredictionFlow(baseRows, options = {}) {
    const { predict, select = ['name'], where = null, dialect, collation } = options;
    const withoutDistinct = runSelectPipeline(baseRows, { select, where, distinct: false, mode: 'logical-sql', dialect, collation });
    const actualBefore = withoutDistinct.final.values;
    const bagCounts = multisetCounts(actualBefore);
    const predictionChecked = predict
        ? {
            predictedRows: predict.rows ?? null,
            predictedColumns: predict.columns ?? null,
            actualRows: withoutDistinct.final.rowCount,
            actualColumns: withoutDistinct.final.columnCount,
            matches: (predict.rows === undefined || predict.rows === withoutDistinct.final.rowCount)
                && (predict.columns === undefined || predict.columns === withoutDistinct.final.columnCount),
        }
        : null;

    const withDistinct = runSelectPipeline(baseRows, { select, where, distinct: true, mode: 'logical-sql', dialect, collation });
    return deepFreezePlain({
        bagResult: {
            rows: actualBefore,
            rowCount: withoutDistinct.final.rowCount,
            multiplicities: bagCounts.entries.map((e) => ({ value: e.value, count: e.count })),
        },
        distinctResult: {
            rows: withDistinct.final.values,
            rowCount: withDistinct.final.rowCount,
        },
        predictionChecked,
        autoAddedDistinctOnFailure: false,
        recoveredBaseWhenWrong: !predictionChecked || !predictionChecked.matches
            ? labeledBaseTable(baseRows)
            : null,
    });
}

export function labeledBaseTable(baseRows, labelPrefix = 'row') {
    return baseRows.map((r, i) => ({
        label: `${labelPrefix}-${r.id ?? i + 1}`,
        row: { ...r },
    }));
}

export function reversedInputMultisetEquivalence(baseRows, select = ['name']) {
    const forward = runSelectPipeline(baseRows, { select, distinct: false });
    const reversed = runSelectPipeline([...baseRows].reverse(), { select, distinct: false });
    const forwardCounts = multisetCounts(forward.final.values);
    const reversedCounts = multisetCounts(reversed.final.values);
    return {
        forwardRows: forward.final.values,
        reversedRows: reversed.final.values,
        forwardTotal: forwardCounts.total,
        reversedTotal: reversedCounts.total,
        forwardMultiplicities: forwardCounts.entries.map((e) => ({ value: e.value, count: e.count })),
        reversedMultiplicities: reversedCounts.entries.map((e) => ({ value: e.value, count: e.count })),
        sameMultiplicities: sameMultiplicities(forward.final.values, reversed.final.values),
    };
}

export function buildTransferLesson() {
    const startSql = buildSelectSql({ select: ['name'], where: { column: 'status', op: '=', value: 'paid' } });
    const targetSql = buildSelectSql({ select: ['price'], where: { column: 'status', op: '=', value: 'paid' } });
    const labelCardSql = buildSelectSql({ select: ['id', 'name'], where: { column: 'status', op: '=', value: 'paid' }, distinct: true });

    const initialModel = runSelectPipeline(TRANSFER_PRODUCTS_FIXTURE, {
        select: ['name'],
        where: { column: 'status', op: '=', value: 'paid' },
        mode: 'logical-sql',
    });
    const targetModel = runTransferSql(TRANSFER_PRODUCTS_FIXTURE, targetSql);
    const cardModel = runTransferSql(TRANSFER_PRODUCTS_FIXTURE, labelCardSql);

    return {
        fromColumn: 'name',
        toColumn: 'price',
        startSql,
        targetSql,
        stepsModelingCardToSql: [
            { stage: 'visual-card', sql: null, selectedColumns: initialModel.final.columns, rowCount: initialModel.final.rowCount },
            { stage: 'learner-written-sql', sql: targetSql, selectedColumns: targetModel.final.columns, rowCount: targetModel.final.rowCount },
        ],
        targetResultValues: targetModel.final.values,
        labelCardResultLabels: cardModel.final.rowLabels,
        distractorOrder: sqlPhaseOrder('written'),
        logicalOrder: sqlPhaseOrder('logical'),
    };
}

export function buildSelectSql({ select, where = null, distinct = false, from = 'products' }) {
    const cols = select.join(', ');
    const distinctKw = distinct ? 'DISTINCT ' : '';
    const wherePart = where ? ` WHERE ${where.column} ${where.op ?? '='} ${formatSqlLiteral(where.value)}` : '';
    return `SELECT ${distinctKw}${cols} FROM ${from}${wherePart}`;
}

function formatSqlLiteral(value) {
    if (value === null) return 'NULL';
    if (typeof value === 'number') return String(value);
    return `'${String(value).replaceAll("'", "''")}'`;
}

/**
 * Minimal safe parser for learner-written SELECT projection/filter queries on one table:
 * SELECT [DISTINCT] col1, col2 FROM table [WHERE col = literal]
 * Rejects multi-statements, comments, subqueries and unknown columns. Never uses eval.
 */
export function parseSelectSql(sqlText) {
    if (typeof sqlText !== 'string' || !sqlText.trim()) throw new Error('EMPTY_SQL');
    const cleaned = sqlText.trim().replace(/;$/, '').trim();
    if (/[;]|--|\/\*|\(|\)/.test(cleaned)) throw new Error('UNSUPPORTED_SQL_CONSTRUCT');
    const m = /^SELECT\s+(DISTINCT\s+)?([a-zA-Z_][a-zA-Z0-9_,\s]*?)\s+FROM\s+([a-zA-Z_][a-zA-Z0-9_]*)(?:\s+WHERE\s+([a-zA-Z_][a-zA-Z0-9_]*)\s*(=|<>|!=)\s*(?:'((?:[^']|'')*)'|(-?\d+)))?$/i.exec(cleaned);
    if (!m) throw new Error('SQL_PARSE_FAILED');
    const select = m[2].split(',').map((s) => s.trim()).filter(Boolean);
    let where = null;
    if (m[4]) {
        where = {
            column: m[4],
            op: m[5],
            value: m[7] !== undefined ? Number(m[7]) : m[6].replaceAll("''", "'"),
        };
    }
    return { select, distinct: Boolean(m[1]), from: m[3], where };
}

export function runTransferSql(baseRows, sqlText, options = {}) {
    const parsed = parseSelectSql(sqlText);
    return runSelectPipeline(baseRows, {
        select: parsed.select,
        where: parsed.where,
        distinct: parsed.distinct,
        mode: 'logical-sql',
        collation: options.collation,
        dialect: options.dialect,
    });
}
