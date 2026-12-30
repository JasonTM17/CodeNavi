import {
    ENGINE_DEFAULT_COMPARISON, columnEquals, columnWire, configError, decimalAbs, decimalCompare,
    decimalEquals, decimalKey, decimalMax, decimalMul, decimalSub, isPythonJudgeError, parseColumn,
    parseComparison, parseLimits,
} from './sql-decimal-cell-codec.mjs';
import { Budget, cellWire, parseTable, previewTable } from './sql-table-wire.mjs';
// SQL table comparator + public feedback (P3 domain split from ./comparison-model.mjs): derived
// bag/ordered/ordered-with-ties equality, mismatch examples, runComparisonCase/buildComparisonFeedback.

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
