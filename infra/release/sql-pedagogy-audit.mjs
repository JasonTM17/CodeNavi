#!/usr/bin/env node
/**
 * Offline + opt-in live Docker evidence orchestration for SQL Phases 59-62 (TC-59..TC-62).
 *
 * Import-safe: importing this module performs NO subprocess calls, NO Docker calls and NO writes.
 * - Default comparator parity spawns Python ONCE per batch, passing cases over stdin JSON and
 *   importing codenavi_sql.grading.comparator directly (pure Python, no Docker).
 * - Opt-in Docker probes run real `Slot` containers (max 2 at a time) on PG17 and MySQL 8.4 via
 *   Python child with PYTHONDONTWRITEBYTECODE=1 and PYTHONPATH pinned to <root>/workers/sql/src.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { runComparisonCase } from '../../apps/web/src/domain/sql-learning/comparison-model.mjs';

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_ROOT = path.resolve(MODULE_DIR, '..', '..');

export const PINNED_SQL_IMAGES = Object.freeze({
    postgresql: 'postgres:17@sha256:00bac32e99d4924150fa2a55aa5ae7ef0cea493b04f9484af55219ca20152a57',
    mysql: 'mysql:8.4@sha256:40cbe63f35f4ebcf8261d4bf3eceabce8a7d0043fef38b36315206a0c91a60ea',
});

export function resolvePythonCommand({ root = DEFAULT_ROOT, pythonPath } = {}) {
    const candidates = [];
    if (pythonPath) candidates.push(pythonPath);
    if (process.env.CODENAVI_SQL_PYTHON) candidates.push(process.env.CODENAVI_SQL_PYTHON);
    candidates.push(path.join(root, 'workers', 'sql', '.venv', 'Scripts', 'python.exe'));
    candidates.push(path.join(root, 'workers', 'sql', '.venv', 'bin', 'python'));
    for (const candidate of candidates) {
        if (candidate && (candidate === 'python' || fs.existsSync(candidate))) return candidate;
    }
    return 'python';
}

export function pythonWorkerEnv(root = DEFAULT_ROOT, extra = {}) {
    return {
        ...process.env,
        PYTHONDONTWRITEBYTECODE: '1',
        PYTHONUTF8: '1',
        PYTHONPATH: path.join(root, 'workers', 'sql', 'src'),
        CODENAVI_CONTRACT_SCHEMA: path.join(root, 'packages', 'contracts', 'schema', 'protocol-v1.schema.json'),
        ...extra,
    };
}

// ---------------------------------------------------------------------------
// Python comparator batch bridge (single process per batch)
// ---------------------------------------------------------------------------

const COMPARATOR_BATCH_PY = `
import json
import sys

from codenavi_sql.contracts.codec import parse_table
from codenavi_sql.contracts.errors import JudgeError, ConfigurationError
from codenavi_sql.contracts.payload import Column, Comparison, Limits
from codenavi_sql.grading.comparator import compare


def run_case(case):
    try:
        raw_cols = case.get("columns")
        if raw_cols is None:
            exp = case.get("expected")
            raw_cols = exp.get("columns") if isinstance(exp, dict) and isinstance(exp.get("columns"), list) else []
        columns = tuple(Column.parse(c) for c in raw_cols)
        comparison = Comparison.parse(case["comparison"] if "comparison" in case else {}, columns)
        limits = Limits.parse(case["limits"] if "limits" in case else {})

        if case.get("executionError"):
            err = case["executionError"]
            return {
                "outcome": "error",
                "equal": None,
                "comparisonReasonCode": None,
                "errorCode": err["code"],
                "errorClass": "JudgeError",
                "errorVerdict": err["verdict"],
                "verdict": err["verdict"],
                "reasonCode": err["code"],
            }

        expected = parse_table(case["expected"], limits, oracle=True)
        if expected.columns != columns:
            raise ConfigurationError("ORACLE_COLUMN_CONTRACT_MISMATCH")
        actual = parse_table(case["actual"], limits, oracle=False)
        cmp = compare(expected, actual, comparison, limits)
        return {
            "outcome": "compare",
            "equal": cmp.equal,
            "comparisonReasonCode": cmp.reason_code,
            "errorCode": None,
            "errorClass": None,
            "errorVerdict": None,
            "verdict": "AC" if cmp.equal else "WA",
            "reasonCode": "ACCEPTED" if cmp.equal else "RESULT_MISMATCH",
        }
    except JudgeError as exc:
        return {
            "outcome": "error",
            "equal": None,
            "comparisonReasonCode": None,
            "errorCode": exc.code,
            "errorClass": type(exc).__name__,
            "errorVerdict": exc.verdict,
            "verdict": exc.verdict,
            "reasonCode": exc.code,
        }


payload = json.loads(sys.stdin.read())
results = [run_case(c) for c in payload["cases"]]
sys.stdout.write(json.dumps(results, ensure_ascii=False, separators=(",", ":")))
`;

export function runPythonComparatorBatch(cases, { root = DEFAULT_ROOT, pythonPath, timeoutMs = 60_000 } = {}) {
    const py = resolvePythonCommand({ root, pythonPath });
    const proc = spawnSync(py, ['-B', '-c', COMPARATOR_BATCH_PY], {
        cwd: root,
        input: JSON.stringify({ cases }),
        encoding: 'utf8',
        env: pythonWorkerEnv(root),
        timeout: timeoutMs,
        maxBuffer: 64 * 1024 * 1024,
        windowsHide: true,
    });
    if (proc.error) throw new Error(`Python comparator spawn failed: ${proc.error.message}`);
    if (proc.status !== 0) {
        throw new Error(`Python comparator batch exited ${proc.status}: ${String(proc.stderr || '').slice(-2000)}`);
    }
    return JSON.parse(proc.stdout);
}

// ---------------------------------------------------------------------------
// Diverse parity case builder (TC-62)
// ---------------------------------------------------------------------------

function wcell(type, value) {
    if (type === 'null') return { type: 'null' };
    if (type === 'boolean') return { type, value: Boolean(value) };
    return { type, value: typeof value === 'string' ? value : String(value) };
}

function cols(...defs) {
    return defs.map((d) => ({ name: d[0], type: d[1], nullable: d[2] === undefined ? true : d[2] }));
}

function table(columns, rows) {
    return { columns, rows };
}

function rowCells(colTypes, values) {
    return values.map((v, i) => wcell(v === null ? 'null' : colTypes[i], v));
}

export function buildParityCases(root = DEFAULT_ROOT) {
    const cases = [];
    const push = (id, payload, meta = {}) => cases.push({ id, payload: { id, ...payload }, meta });

    const intCol = cols(['v', 'integer']);
    const textCol = cols(['v', 'text']);
    const decCol = cols(['v', 'decimal']);
    const floatCol = cols(['v', 'float']);
    const intRows = (...vals) => vals.map((v) => rowCells(['integer'], [v]));
    const textRows = (...vals) => vals.map((v) => rowCells(['text'], [v]));

    // 1) Core TC-62 four decisions + bag/ordered variants
    push('bag-order-same', {
        columns: intCol, comparison: { mode: 'bag' },
        expected: table(intCol, intRows(1, 2)), actual: table(intCol, intRows(1, 2)),
    }, { expect: { equal: true } });
    push('bag-order-swapped-allowed', {
        columns: intCol, comparison: { mode: 'bag' },
        expected: table(intCol, intRows(1, 2)), actual: table(intCol, intRows(2, 1)),
    }, { expect: { equal: true } });
    push('ordered-order-swapped-rejected', {
        columns: intCol, comparison: { mode: 'ordered' },
        expected: table(intCol, intRows(1, 2)), actual: table(intCol, intRows(2, 1)),
    }, { expect: { equal: false, comparisonReasonCode: 'RESULT_MISMATCH' } });
    push('ordered-order-same-accepted', {
        columns: intCol, comparison: { mode: 'ordered' },
        expected: table(intCol, intRows(1, 2)), actual: table(intCol, intRows(1, 2)),
    }, { expect: { equal: true } });
    push('bag-remove-duplicate-row-fails', {
        columns: intCol, comparison: { mode: 'bag' },
        expected: table(intCol, intRows(1, 2, 2)), actual: table(intCol, intRows(1, 2)),
    }, { expect: { equal: false, comparisonReasonCode: 'ROW_COUNT_MISMATCH' } });
    push('bag-add-duplicate-row-fails', {
        columns: intCol, comparison: { mode: 'bag' },
        expected: table(intCol, intRows(1, 2)), actual: table(intCol, intRows(1, 2, 2)),
    }, { expect: { equal: false, comparisonReasonCode: 'ROW_COUNT_MISMATCH' } });
    push('bag-same-count-wrong-multiset-fails', {
        columns: intCol, comparison: { mode: 'bag' },
        expected: table(intCol, intRows(1, 2, 2)), actual: table(intCol, intRows(1, 1, 2)),
    }, { expect: { equal: false, comparisonReasonCode: 'RESULT_MISMATCH' } });

    // 2) NULL vs empty string / zero / space and type coercions
    push('null-vs-empty-string', {
        columns: textCol, comparison: { mode: 'bag' },
        expected: table(textCol, textRows('A')), actual: table(textCol, [[wcell('text', '')]]),
    }, { expect: { equal: false } });
    push('null-cell-vs-empty-string-both-nullable', {
        columns: textCol, comparison: { mode: 'bag' },
        expected: table(textCol, [[wcell('null')]]), actual: table(textCol, [[wcell('text', '')]]),
    }, { expect: { equal: false, comparisonReasonCode: 'RESULT_MISMATCH' } });
    push('empty-string-vs-null-order-flipped', {
        columns: textCol, comparison: { mode: 'bag' },
        expected: table(textCol, [[wcell('text', '')]]), actual: table(textCol, [[wcell('null')]]),
    }, { expect: { equal: false, comparisonReasonCode: 'RESULT_MISMATCH' } });
    push('null-vs-zero-integer', {
        columns: intCol, comparison: { mode: 'bag' },
        expected: table(intCol, [[wcell('null')]]), actual: table(intCol, intRows(0)),
    }, { expect: { equal: false } });
    push('zero-integer-vs-null', {
        columns: intCol, comparison: { mode: 'bag' },
        expected: table(intCol, intRows(0)), actual: table(intCol, [[wcell('null')]]),
    }, { expect: { equal: false } });
    push('null-vs-zero-decimal', {
        columns: decCol, comparison: { mode: 'bag' },
        expected: table(decCol, [[wcell('null')]]), actual: table(decCol, [[wcell('decimal', '0.0')]]),
    }, { expect: { equal: false } });
    push('null-vs-space-string', {
        columns: textCol, comparison: { mode: 'bag' },
        expected: table(textCol, [[wcell('null')]]), actual: table(textCol, [[wcell('text', ' ')]]),
    }, { expect: { equal: false } });
    push('both-null-cells-equal', {
        columns: textCol, comparison: { mode: 'bag' },
        expected: table(textCol, [[wcell('null')]]), actual: table(textCol, [[wcell('null')]]),
    }, { expect: { equal: true } });
    push('integer-cell-on-decimal-column-rejected', {
        columns: decCol, comparison: { mode: 'bag' },
        expected: table(decCol, [[wcell('decimal', '1.0')]]), actual: table(decCol, intRows(1)),
    }, { expect: { errorCode: 'COLUMN_TYPE_MISMATCH', verdict: 'WA' } });
    push('text-cell-1-on-integer-column-rejected', {
        columns: intCol, comparison: { mode: 'bag' },
        expected: table(intCol, intRows(1)), actual: table(intCol, [[wcell('text', '1')]]),
    }, { expect: { errorCode: 'COLUMN_TYPE_MISMATCH', verdict: 'WA' } });
    push('spec-column-unsupported-type', {
        columns: cols(['v', 'uuid']), comparison: { mode: 'bag' },
        expected: table(intCol, intRows(1)), actual: table(intCol, intRows(1)),
    }, { expect: { errorCode: 'UNSUPPORTED_COLUMN_TYPE', verdict: 'SE' } });

    // 3) Column count, names and matchColumnsByName
    push('collect-row-width-mismatch-wa', {
        columns: cols(['a', 'integer'], ['b', 'integer']), comparison: { mode: 'bag' },
        expected: table(cols(['a', 'integer'], ['b', 'integer']), [rowCells(['integer', 'integer'], [1, 2])]),
        actual: table(cols(['a', 'integer'], ['b', 'integer']), [rowCells(['integer'], [1])]),
    }, { expect: { errorCode: 'COLUMN_COUNT_MISMATCH', verdict: 'WA' } });
    push('compare-level-column-count-mismatch', {
        columns: intCol, comparison: { mode: 'bag' },
        expected: table(intCol, intRows(1)),
        actual: table(cols(['a', 'integer'], ['b', 'integer']), [rowCells(['integer', 'integer'], [1, 2])]),
    }, { expect: { equal: false, comparisonReasonCode: 'COLUMN_COUNT_MISMATCH' } });
    push('compare-level-column-type-mismatch', {
        columns: intCol, comparison: { mode: 'bag' },
        expected: table(intCol, intRows(1)),
        actual: table(decCol, [[wcell('decimal', '1.0')]]),
    }, { expect: { equal: false, comparisonReasonCode: 'COLUMN_TYPE_MISMATCH' } });
    push('column-name-diff-not-checked', {
        columns: cols(['a', 'integer']), comparison: { mode: 'bag', checkColumnNames: false },
        expected: table(cols(['a', 'integer']), intRows(1)), actual: table(cols(['renamed', 'integer']), intRows(1)),
    }, { expect: { equal: true } });
    push('column-name-diff-checked', {
        columns: cols(['a', 'integer']), comparison: { mode: 'bag', checkColumnNames: true },
        expected: table(cols(['a', 'integer']), intRows(1)), actual: table(cols(['renamed', 'integer']), intRows(1)),
    }, { expect: { equal: false, comparisonReasonCode: 'COLUMN_NAME_MISMATCH' } });
    push('match-columns-by-name-reorders', {
        columns: cols(['id', 'integer'], ['name', 'text']),
        comparison: { mode: 'bag', matchColumnsByName: true },
        expected: table(cols(['id', 'integer'], ['name', 'text']), [rowCells(['integer', 'text'], [1, 'A'])]),
        actual: table(cols(['name', 'text'], ['id', 'integer']), [rowCells(['text', 'integer'], ['A', 1])]),
    }, { expect: { equal: true } });
    push('match-columns-by-name-wrong-set', {
        columns: cols(['id', 'integer'], ['name', 'text']),
        comparison: { mode: 'bag', matchColumnsByName: true },
        expected: table(cols(['id', 'integer'], ['name', 'text']), [rowCells(['integer', 'text'], [1, 'A'])]),
        actual: table(cols(['other', 'integer'], ['name', 'text']), [rowCells(['integer', 'text'], [1, 'A'])]),
    }, { expect: { equal: false, comparisonReasonCode: 'COLUMN_NAME_MISMATCH' } });
    push('match-columns-by-name-duplicate-spec-name', {
        columns: cols(['id', 'integer'], ['id', 'integer']),
        comparison: { mode: 'bag', matchColumnsByName: true },
        expected: table(cols(['id', 'integer'], ['id', 'integer']), [rowCells(['integer', 'integer'], [1, 2])]),
        actual: table(cols(['id', 'integer'], ['id', 'integer']), [rowCells(['integer', 'integer'], [1, 2])]),
    }, { expect: { errorCode: 'DUPLICATE_COLUMN_NAME', verdict: 'SE' } });

    // 4) Decimal scale equality and float tolerance + bipartite matching
    for (const [a, b] of [['10.50', '10.5'], ['1.000', '1'], ['-0.00', '0'], ['0.10', '0.100000']]) {
        push(`decimal-scale-eq-${a}-${b}`, {
            columns: decCol, comparison: { mode: 'bag' },
            expected: table(decCol, [[wcell('decimal', a)]]), actual: table(decCol, [[wcell('decimal', b)]]),
        }, { expect: { equal: true } });
    }
    push('decimal-scale-neq', {
        columns: decCol, comparison: { mode: 'bag' },
        expected: table(decCol, [[wcell('decimal', '10.51')]]), actual: table(decCol, [[wcell('decimal', '10.5')]]),
    }, { expect: { equal: false } });
    push('float-abs-tolerance-pass', {
        columns: floatCol, comparison: { mode: 'bag', absoluteTolerance: '0.001' },
        expected: table(floatCol, [[wcell('float', '0.1000')]]), actual: table(floatCol, [[wcell('float', '0.1005')]]),
    }, { expect: { equal: true } });
    push('float-abs-tolerance-fail', {
        columns: floatCol, comparison: { mode: 'bag', absoluteTolerance: '0.001' },
        expected: table(floatCol, [[wcell('float', '0.1000')]]), actual: table(floatCol, [[wcell('float', '0.1020')]]),
    }, { expect: { equal: false, comparisonReasonCode: 'RESULT_MISMATCH' } });
    push('float-rel-tolerance-pass', {
        columns: floatCol, comparison: { mode: 'bag', relativeTolerance: '0.05' },
        expected: table(floatCol, [[wcell('float', '100.0')]]), actual: table(floatCol, [[wcell('float', '103.0')]]),
    }, { expect: { equal: true } });
    push('float-tolerance-zero-exact-decimal-eq', {
        columns: floatCol, comparison: { mode: 'bag', absoluteTolerance: '0' },
        expected: table(floatCol, [[wcell('float', '1.00')]]), actual: table(floatCol, [[wcell('float', '1')]]),
    }, { expect: { equal: true } });
    push('float-bipartite-augmenting-path', {
        columns: floatCol, comparison: { mode: 'bag', absoluteTolerance: '0.05' },
        expected: table(floatCol, [[wcell('float', '1.00')], [wcell('float', '1.04')]]),
        actual: table(floatCol, [[wcell('float', '1.04')], [wcell('float', '0.96')]]),
    }, { expect: { equal: true } });
    push('float-tolerance-null-cells-and-exact-bucket', {
        columns: cols(['grp', 'text'], ['val', 'float']),
        comparison: { mode: 'bag', absoluteTolerance: '0.2' },
        expected: table(cols(['grp', 'text'], ['val', 'float']), [
            rowCells(['text', 'float'], ['x', '1.00']),
            rowCells(['text', 'float'], ['y', '2.00']),
        ]),
        actual: table(cols(['grp', 'text'], ['val', 'float']), [
            rowCells(['text', 'float'], ['y', '2.1']),
            rowCells(['text', 'float'], ['x', '1.1']),
        ]),
    }, { expect: { equal: true } });
    push('float-tolerance-exact-bucket-mismatch-fails', {
        columns: cols(['grp', 'text'], ['val', 'float']),
        comparison: { mode: 'bag', absoluteTolerance: '0.5' },
        expected: table(cols(['grp', 'text'], ['val', 'float']), [rowCells(['text', 'float'], ['x', '1.0'])]),
        actual: table(cols(['grp', 'text'], ['val', 'float']), [rowCells(['text', 'float'], ['z', '1.1'])]),
    }, { expect: { equal: false } });
    push('float-tolerant-matching-limit-exceeded', {
        columns: floatCol,
        comparison: { mode: 'bag', absoluteTolerance: '0.01' },
        limits: { max_tolerant_rows: 3 },
        expected: table(floatCol, [[wcell('float', '1')], [wcell('float', '2')], [wcell('float', '3')], [wcell('float', '4')]]),
        actual: table(floatCol, [[wcell('float', '1')], [wcell('float', '2')], [wcell('float', '3')], [wcell('float', '4')]]),
    }, { expect: { errorCode: 'TOLERANT_MATCHING_LIMIT', verdict: 'SE' } });
    push('float-tolerant-matching-at-limit', {
        columns: floatCol,
        comparison: { mode: 'bag', absoluteTolerance: '0.01' },
        limits: { max_tolerant_rows: 4 },
        expected: table(floatCol, [[wcell('float', '1')], [wcell('float', '2')]]),
        actual: table(floatCol, [[wcell('float', '2')], [wcell('float', '1')]]),
    }, { expect: { equal: true } });
    push('budget-max-match-checks-exceeded', {
        columns: floatCol,
        comparison: { mode: 'bag', absoluteTolerance: '0.05' },
        limits: { max_match_checks: 2 },
        expected: table(floatCol, intToFloats(6)),
        actual: table(floatCol, intToFloats(6).map((r) => [{ type: 'float', value: String(Number(r[0].value) + 0.01) }])),
    }, { expect: { errorCode: 'COMPARATOR_BUDGET_EXCEEDED', verdict: 'SE' } });

    // 5) ordered_with_ties & tie key validation
    const tieCols = cols(['k', 'integer'], ['v', 'text']);
    push('ordered-with-ties-inner-permutation-passes', {
        columns: tieCols,
        comparison: { mode: 'ordered_with_ties', tieKeys: [{ index: 0, direction: 'asc', nulls: 'last' }] },
        expected: table(tieCols, [rowCells(['integer', 'text'], [1, 'a']), rowCells(['integer', 'text'], [1, 'b']), rowCells(['integer', 'text'], [2, 'c'])]),
        actual: table(tieCols, [rowCells(['integer', 'text'], [1, 'b']), rowCells(['integer', 'text'], [1, 'a']), rowCells(['integer', 'text'], [2, 'c'])]),
    }, { expect: { equal: true } });
    push('ordered-with-ties-actual-group-order-wrong', {
        columns: tieCols,
        comparison: { mode: 'ordered_with_ties', tieKeys: [{ index: 0, direction: 'asc', nulls: 'last' }] },
        expected: table(tieCols, [rowCells(['integer', 'text'], [1, 'a']), rowCells(['integer', 'text'], [2, 'c'])]),
        actual: table(tieCols, [rowCells(['integer', 'text'], [2, 'c']), rowCells(['integer', 'text'], [1, 'a'])]),
    }, { expect: { equal: false, comparisonReasonCode: 'RESULT_MISMATCH' } });
    push('ordered-with-ties-oracle-unsorted-raises', {
        columns: tieCols,
        comparison: { mode: 'ordered_with_ties', tieKeys: [{ index: 0, direction: 'asc', nulls: 'last' }] },
        expected: table(tieCols, [rowCells(['integer', 'text'], [2, 'c']), rowCells(['integer', 'text'], [1, 'a'])]),
        actual: table(tieCols, [rowCells(['integer', 'text'], [2, 'c']), rowCells(['integer', 'text'], [1, 'a'])]),
    }, { expect: { errorCode: 'INVALID_ORACLE_ORDER', verdict: 'SE' } });
    push('tie-key-float-unsupported', {
        columns: cols(['k', 'float'], ['v', 'text']),
        comparison: { mode: 'ordered_with_ties', tieKeys: [{ index: 0, direction: 'asc', nulls: 'last' }] },
        expected: table(intCol, intRows(1)), actual: table(intCol, intRows(1)),
    }, { expect: { errorCode: 'FLOAT_TIE_KEY_UNSUPPORTED', verdict: 'SE' } });
    push('tie-keys-with-bag-mode-invalid', {
        columns: tieCols,
        comparison: { mode: 'bag', tieKeys: [{ index: 0, direction: 'asc', nulls: 'last' }] },
        expected: table(tieCols, []), actual: table(tieCols, []),
    }, { expect: { errorCode: 'INVALID_TIE_KEYS', verdict: 'SE' } });
    push('ordered-with-ties-missing-tie-keys-invalid', {
        columns: tieCols, comparison: { mode: 'ordered_with_ties', tieKeys: [] },
        expected: table(tieCols, []), actual: table(tieCols, []),
    }, { expect: { errorCode: 'INVALID_TIE_KEYS', verdict: 'SE' } });
    push('comparison-mode-strict-rejected', {
        columns: intCol, comparison: { mode: 'strict' },
        expected: table(intCol, []), actual: table(intCol, []),
    }, { expect: { errorCode: 'INVALID_COMPARISON', verdict: 'SE' } });
    push('comparison-fake-orderMode-field-rejected', {
        columns: intCol, comparison: { mode: 'bag', orderMode: 'ordered' },
        expected: table(intCol, []), actual: table(intCol, []),
    }, { expect: { errorCode: 'INVALID_CONTRACT', verdict: 'SE' } });
    push('tolerance-above-one-rejected', {
        columns: floatCol, comparison: { mode: 'bag', absoluteTolerance: '1.01' },
        expected: table(floatCol, []), actual: table(floatCol, []),
    }, { expect: { errorCode: 'INVALID_TOLERANCE', verdict: 'SE' } });

    // 6) Limits: max_bytes, max_rows, max_cell_bytes
    push('max-bytes-exceeded-actual-ole', {
        columns: textCol, comparison: { mode: 'bag' }, limits: { max_bytes: 120, max_cell_bytes: 100 },
        expected: table(textCol, []), actual: table(textCol, textRows('x'.repeat(60), 'y'.repeat(60))),
    }, { expect: { errorCode: 'OUTPUT_LIMIT_EXCEEDED', verdict: 'OLE' } });
    push('max-bytes-exceeded-expected-oracle-se', {
        columns: textCol, comparison: { mode: 'bag' }, limits: { max_bytes: 120, max_cell_bytes: 100 },
        expected: table(textCol, textRows('x'.repeat(60), 'y'.repeat(60))), actual: table(textCol, []),
    }, { expect: { errorCode: 'INVALID_ORACLE_RESULT', verdict: 'SE' } });
    push('max-cell-bytes-exceeded-actual-ole', {
        columns: textCol, comparison: { mode: 'bag' }, limits: { max_cell_bytes: 10 },
        expected: table(textCol, []), actual: table(textCol, textRows('abcdefghijklmnop')),
    }, { expect: { errorCode: 'CELL_LIMIT_EXCEEDED', verdict: 'OLE' } });
    push('max-rows-exceeded-actual-ole', {
        columns: intCol, comparison: { mode: 'bag' }, limits: { max_rows: 2, preview_rows: 2 },
        expected: table(intCol, intRows(1, 2)), actual: table(intCol, intRows(1, 2, 3)),
    }, { expect: { errorCode: 'OUTPUT_LIMIT_EXCEEDED', verdict: 'OLE' } });
    push('max-rows-exceeded-expected-oracle-se', {
        columns: intCol, comparison: { mode: 'bag' }, limits: { max_rows: 2, preview_rows: 2 },
        expected: table(intCol, intRows(1, 2, 3)), actual: table(intCol, intRows(1, 2)),
    }, { expect: { errorCode: 'INVALID_ORACLE_RESULT', verdict: 'SE' } });
    push('limits-preview-rows-gt-max-rows-invalid', {
        columns: intCol, comparison: { mode: 'bag' }, limits: { max_rows: 2, preview_rows: 3 },
        expected: table(intCol, intRows(1)), actual: table(intCol, intRows(1)),
    }, { expect: { errorCode: 'INVALID_LIMIT', verdict: 'SE' } });
    push('limits-max-cell-bytes-gt-max-bytes-invalid', {
        columns: intCol, comparison: { mode: 'bag' }, limits: { max_bytes: 100, max_cell_bytes: 200 },
        expected: table(intCol, []), actual: table(intCol, []),
    }, { expect: { errorCode: 'INVALID_LIMIT', verdict: 'SE' } });
    push('limits-zero-max-bytes-invalid', {
        columns: intCol, comparison: { mode: 'bag' }, limits: { max_bytes: 0 },
        expected: table(intCol, []), actual: table(intCol, []),
    }, { expect: { errorCode: 'INVALID_LIMIT', verdict: 'SE' } });

    // 7) Date / timestamp / instant & nullability
    push('nullable-false-null-row-wa', {
        columns: cols(['v', 'integer', false]), comparison: { mode: 'bag' },
        expected: table(cols(['v', 'integer', false]), intRows(1)),
        actual: table(cols(['v', 'integer', false]), [[wcell('null')]]),
    }, { expect: { errorCode: 'NULLABILITY_MISMATCH', verdict: 'WA' } });
    push('date-equal-rows', {
        columns: cols(['d', 'date']), comparison: { mode: 'bag' },
        expected: table(cols(['d', 'date']), [[wcell('date', '2026-05-01')]]),
        actual: table(cols(['d', 'date']), [[wcell('date', '2026-05-01')]]),
    }, { expect: { equal: true } });
    push('date-invalid-calendar-re', {
        columns: cols(['d', 'date']), comparison: { mode: 'bag' },
        expected: table(cols(['d', 'date']), [[wcell('date', '2026-05-01')]]),
        actual: table(cols(['d', 'date']), [[wcell('date', '2026-02-30')]]),
    }, { expect: { errorCode: 'INVALID_TYPED_VALUE', verdict: 'RE' } });
    push('instant-same-utc-different-offsets-equal', {
        columns: cols(['t', 'instant']), comparison: { mode: 'ordered' },
        expected: table(cols(['t', 'instant']), [[wcell('instant', '2026-01-01T10:00:00+07:00')]]),
        actual: table(cols(['t', 'instant']), [[wcell('instant', '2026-01-01T03:00:00Z')]]),
    }, { expect: { equal: true } });
    push('timestamp-with-offset-rejected', {
        columns: cols(['t', 'timestamp']), comparison: { mode: 'bag' },
        expected: table(cols(['t', 'timestamp']), [[wcell('timestamp', '2026-01-01T10:00:00')]]),
        actual: table(cols(['t', 'timestamp']), [[wcell('timestamp', '2026-01-01T10:00:00+00:00')]]),
    }, { expect: { errorCode: 'INVALID_TYPED_VALUE', verdict: 'RE' } });
    push('instant-without-offset-rejected', {
        columns: cols(['t', 'instant']), comparison: { mode: 'bag' },
        expected: table(cols(['t', 'instant']), [[wcell('instant', '2026-01-01T10:00:00Z')]]),
        actual: table(cols(['t', 'instant']), [[wcell('instant', '2026-01-01T10:00:00')]]),
    }, { expect: { errorCode: 'INVALID_TYPED_VALUE', verdict: 'RE' } });
    push('boolean-compare-mismatch', {
        columns: cols(['b', 'boolean']), comparison: { mode: 'bag' },
        expected: table(cols(['b', 'boolean']), [[wcell('boolean', true)]]),
        actual: table(cols(['b', 'boolean']), [[wcell('boolean', false)]]),
    }, { expect: { equal: false } });

    // 8) Execution errors vs WA distinction
    for (const [code, verdict] of [['SQL_SYNTAX_ERROR', 'RE'], ['SQL_QUERY_TIMEOUT', 'TLE'], ['WORKER_INTERNAL_ERROR', 'SE']]) {
        push(`execution-error-${code}`, {
            columns: intCol, executionError: { code, verdict },
            expected: table(intCol, intRows(1)), actual: table(intCol, intRows(1)),
        }, { expect: { outcome: 'error', equal: null, verdict, comparisonRan: false } });
    }

    // 9) Extra permutations of multi-row bags with NULLs and duplicates (ordered vs bag parity)
    const bagPool = [1, 2, 2, 3];
    const permutations = [
        [2, 2, 3, 1], [1, 3, 2, 2], [3, 2, 1, 2], [1, 2, 3], [1, 2, 2, 2], [2, 2, 2, 1],
    ];
    permutations.forEach((perm, idx) => {
        push(`bag-multidup-perm-${idx}`, {
            columns: intCol, comparison: { mode: 'bag' },
            expected: table(intCol, intRows(...bagPool)), actual: table(intCol, intRows(...perm)),
        });
    });

    // 10) Real manifests from content/problems/sql (>= 8 problems x 2 dialects)
    const sqlRoot = path.join(root, 'content', 'problems', 'sql');
    const slugs = fs.readdirSync(sqlRoot).filter((name) => fs.existsSync(path.join(sqlRoot, name, 'manifest.json'))).sort().slice(0, 10);
    for (const slug of slugs) {
        const manifest = JSON.parse(fs.readFileSync(path.join(sqlRoot, slug, 'manifest.json'), 'utf8'));
        const pub = manifest.testcases.find((t) => !t.hidden);
        const hid = manifest.testcases.find((t) => t.hidden);
        for (const dialect of ['postgresql', 'mysql']) {
            const spec = manifest.sql.dialects[dialect];
            const tag = `${slug}-${dialect}`;
            push(`manifest-${tag}-identity-bag`, {
                columns: spec.columns, comparison: { ...spec.comparison }, limits: { ...spec.limits },
                expected: pub.expected[dialect], actual: pub.expected[dialect],
            }, { expect: { equal: true }, slug, dialect });
            push(`manifest-${tag}-reversed-bag`, {
                columns: spec.columns, comparison: { ...spec.comparison }, limits: { ...spec.limits },
                expected: pub.expected[dialect],
                actual: { ...pub.expected[dialect], rows: [...pub.expected[dialect].rows].reverse() },
            }, { expect: spec.comparison.mode === 'bag' ? { equal: true } : null, slug, dialect });
            const dropRows = pub.expected[dialect].rows.length > 1
                ? pub.expected[dialect].rows.slice(0, -1)
                : [...pub.expected[dialect].rows, pub.expected[dialect].rows[0]];
            push(`manifest-${tag}-rowcount-change`, {
                columns: spec.columns, comparison: { ...spec.comparison }, limits: { ...spec.limits },
                expected: pub.expected[dialect],
                actual: { ...pub.expected[dialect], rows: dropRows },
            }, { expect: { equal: false, comparisonReasonCode: 'ROW_COUNT_MISMATCH' }, slug, dialect });
            push(`manifest-${tag}-hidden-extra-row`, {
                columns: spec.columns, comparison: { ...spec.comparison }, limits: { ...spec.limits },
                expected: hid.expected[dialect],
                actual: { ...hid.expected[dialect], rows: [...hid.expected[dialect].rows, hid.expected[dialect].rows[0]] },
            }, { expect: { equal: false, comparisonReasonCode: 'ROW_COUNT_MISMATCH' }, slug, dialect });
            push(`manifest-${tag}-ordered-mode-same`, {
                columns: spec.columns, comparison: { ...spec.comparison, mode: 'ordered' }, limits: { ...spec.limits },
                expected: pub.expected[dialect], actual: pub.expected[dialect],
            }, { expect: { equal: true }, slug, dialect });
            push(`manifest-${tag}-bag-null-swapped-with-cell`, {
                columns: spec.columns, comparison: { ...spec.comparison }, limits: { ...spec.limits },
                expected: pub.expected[dialect],
                actual: { ...pub.expected[dialect], rows: pub.expected[dialect].rows.map((r, ri) => (ri === 0 ? r.map((c, ci) => (ci === 0 ? wcell('null') : c)) : r)) },
            }, { expect: null, slug, dialect });
        }
    }

    return cases;
}

function intToFloats(n) {
    const out = [];
    for (let i = 1; i <= n; i++) out.push([wcell('float', String(i))]);
    return out;
}

// ---------------------------------------------------------------------------
// Opt-in real Docker Slot probes on PostgreSQL 17 and MySQL 8.4 (max 2 concurrent)
// ---------------------------------------------------------------------------

const DOCKER_PROBES_PY = `
import json
import os
import subprocess
import sys
import tempfile
import threading
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime
from decimal import Decimal
from pathlib import Path

sql_src = os.environ["PYTHONPATH"]
if sql_src not in sys.path:
    sys.path.insert(0, sql_src)

from codenavi_sql.execution.slots import Slot, SlotConfig

cfg_in = json.loads(sys.stdin.read())
images = cfg_in["images"]
dialects = cfg_in.get("dialects", ["postgresql", "mysql"])

def docker_lines(args):
    proc = subprocess.run(["docker", *args], capture_output=True, text=True, timeout=20, check=False)
    if proc.returncode != 0:
        return []
    return [line for line in proc.stdout.splitlines() if line.strip()]

def list_managed_slots():
    out = docker_lines(["ps", "-a", "--no-trunc", "--filter", "label=io.codenavi.managed=sql-slot", "--format", "{{.ID}}\\t{{.Names}}"])
    pairs = []
    for line in out:
        parts = line.split("\\t", 1)
        if len(parts) == 2:
            pairs.append((parts[0], parts[1]))
    return pairs

baseline_pairs = list_managed_slots()
baseline_ids = {cid for cid, _ in baseline_pairs}
created_ids = []
created_lock = threading.Lock()
active_counter = {"now": 0, "max": 0}
active_lock = threading.Lock()

def to_json_value(v):
    if v is None or isinstance(v, (bool, int, float, str)):
        return v
    if isinstance(v, Decimal):
        return str(v)
    if isinstance(v, (date, datetime)):
        return v.isoformat()
    if isinstance(v, bytes):
        return v.hex()
    return str(v)

def connect_retry(drv, slot, user, password, timeout_s=90):
    deadline = time.monotonic() + timeout_s
    last_err = None
    while time.monotonic() < deadline:
        try:
            return drv._connect(slot, user, password)
        except Exception as exc:
            last_err = exc
            time.sleep(0.2)
    raise RuntimeError("DB_CONNECT_TIMEOUT:" + type(last_err).__name__)

def run_one(dialect):
    started = time.perf_counter()
    out = {"dialect": dialect, "ok": False, "probes": {}, "probeErrors": {}}
    import importlib
    drv = importlib.import_module("codenavi_sql.execution.drivers." + dialect)
    tmp = tempfile.TemporaryDirectory(prefix="codenavi-ped5962-" + dialect[:3] + "-")
    config = SlotConfig(root=(Path(tmp.name) / "slots").resolve(), images={dialect: images[dialect]})
    attempt_id = uuid.uuid4().hex
    slot = None
    try:
        with active_lock:
            active_counter["now"] += 1
            active_counter["max"] = max(active_counter["max"], active_counter["now"])
        try:
            with Slot(config, dialect, attempt_id) as slot_ctx:
                slot = slot_ctx
                with created_lock:
                    created_ids.append(slot.container_id)
                if slot.tcp_port == 8888:
                    raise RuntimeError("FORBIDDEN_PORT_8888")
                out["slotId"] = slot.id
                out["containerId"] = slot.container_id
                out["tcpPort"] = slot.tcp_port
                admin_user = "codenavi_bootstrap" if dialect == "postgresql" else "root"
                conn = connect_retry(drv, slot, admin_user, slot.password)
                try:
                    def exec_stmt(sql):
                        cur = conn.cursor()
                        try:
                            cur.execute(sql)
                        finally:
                            cur.close()

                    def run_probe(name, sql):
                        cur = conn.cursor()
                        try:
                            cur.execute(sql)
                            desc = cur.description or []
                            names = [(d.name if hasattr(d, "name") else d[0]) for d in desc]
                            fetched = cur.fetchall()
                            rows = [[to_json_value(v) for v in r] for r in fetched]
                            py_types = [[type(v).__name__ for v in r] for r in fetched]
                            out["probes"][name] = {"ok": True, "sql": sql, "columns": names, "rows": rows, "pyTypes": py_types, "rowCount": len(rows)}
                        except Exception as exc:
                            code = getattr(exc, "sqlstate", None)
                            if code is None and exc.args and isinstance(exc.args[0], int):
                                code = exc.args[0]
                            out["probeErrors"][name] = {"ok": False, "sql": sql, "errorType": type(exc).__name__, "sqlstateOrCode": code}
                            out["probes"][name] = {"ok": False, "sql": sql}
                        finally:
                            cur.close()

                    ddl = [
                        "CREATE TABLE items (id INT PRIMARY KEY, name VARCHAR(40), price INT, status VARCHAR(16), val INT)",
                        "INSERT INTO items (id, name, price, status, val) VALUES (1,'Bút',5000,'paid',10), (2,'Bút',6000,'pending',NULL), (3,'Vở',12000,'paid',10)",
                        "CREATE TABLE customers (customer_id INT PRIMARY KEY, code VARCHAR(4))",
                        "INSERT INTO customers (customer_id, code) VALUES (1,'A'), (2,'B'), (3,'C')",
                        "CREATE TABLE orders (order_id INT PRIMARY KEY, customer_id INT, status VARCHAR(16), amount INT)",
                        "INSERT INTO orders (order_id, customer_id, status, amount) VALUES (101,1,'paid',100),(102,1,'paid',150),(103,2,'pending',70)",
                        "CREATE TABLE blocklist (code VARCHAR(4))",
                        "INSERT INTO blocklist (code) VALUES ('B'), (NULL)",
                        "CREATE TABLE nums (v INT)",
                        "INSERT INTO nums (v) VALUES (10), (NULL), (10)",
                        "CREATE TABLE scores (id INT PRIMARY KEY, score INT)",
                        "INSERT INTO scores (id, score) VALUES (1, 90), (2, 90), (3, 75)",
                        "CREATE TABLE events (d DATE PRIMARY KEY, amount INT)",
                        "INSERT INTO events (d, amount) VALUES ('2026-01-01', 10), ('2026-01-02', 20), ('2026-01-05', 50)",
                    ]
                    for stmt in ddl:
                        exec_stmt(stmt)

                    if dialect == "postgresql":
                        run_probe("versionInfo", "SHOW server_version")
                        run_probe("collationDbMeta", "SELECT datcollate, datctype FROM pg_database WHERE datname = current_database()")
                        run_probe("collationExtraCi", "SELECT CASE WHEN lower('Paid') = lower('paid') THEN 1 ELSE 0 END AS eq_ci")
                    else:
                        run_probe("versionInfo", "SELECT VERSION() AS version")
                        run_probe("collationDbMeta", "SELECT @@collation_database AS db_coll, @@collation_server AS server_coll, @@collation_connection AS conn_coll, @@character_set_server AS charset_server")
                        run_probe("columnCollationMeta", "SELECT collation_name FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'items' AND column_name = 'status'")
                        run_probe("collationExplicitMysqlCi", "SELECT CASE WHEN 'Paid' COLLATE utf8mb4_0900_ai_ci = 'paid' THEN 1 ELSE 0 END AS eq_ci_collate")

                    run_probe("collationLiteralPaidEqLower", "SELECT CASE WHEN 'Paid' = 'paid' THEN 1 ELSE 0 END AS eq_literal")
                    run_probe("collationColumnStatusPaidVsLower", "SELECT COUNT(*) AS c FROM items WHERE status = 'Paid'")
                    run_probe("selectNameBag", "SELECT name FROM items ORDER BY id")
                    run_probe("selectNameDistinct", "SELECT DISTINCT name FROM items ORDER BY name")
                    run_probe("selectWherePaid", "SELECT name FROM items WHERE status = 'paid' ORDER BY id")

                    run_probe("leftJoinOnRows", "SELECT c.code, o.order_id FROM customers c LEFT JOIN orders o ON c.customer_id = o.customer_id AND o.status = 'paid' ORDER BY c.code, o.order_id")
                    run_probe("leftJoinOnCountOrderId", "SELECT c.code, COUNT(o.order_id) AS cnt FROM customers c LEFT JOIN orders o ON c.customer_id = o.customer_id AND o.status = 'paid' GROUP BY c.code ORDER BY c.code")
                    run_probe("leftJoinWhereRows", "SELECT c.code, o.order_id FROM customers c LEFT JOIN orders o ON c.customer_id = o.customer_id WHERE o.status = 'paid' ORDER BY c.code, o.order_id")
                    run_probe("notInNullSubquery", "SELECT code FROM customers WHERE code NOT IN (SELECT code FROM blocklist) ORDER BY code")
                    run_probe("notExistsSubquery", "SELECT code FROM customers WHERE NOT EXISTS (SELECT 1 FROM blocklist b WHERE b.code = customers.code) ORDER BY code")

                    run_probe("countStarVsCol", "SELECT COUNT(*) AS star_cnt, COUNT(v) AS col_cnt FROM nums")
                    run_probe("rankVsRowNumber", "SELECT id, RANK() OVER (ORDER BY score DESC) AS rnk, ROW_NUMBER() OVER (ORDER BY score DESC, id ASC) AS rn, RANK() OVER (ORDER BY score DESC, id ASC) AS rnk_with_tb FROM scores ORDER BY score DESC, id ASC")
                    run_probe("rowsFrame", "SELECT d, COUNT(*) OVER (ORDER BY d ROWS BETWEEN 2 PRECEDING AND CURRENT ROW) AS n FROM events ORDER BY d")
                    run_probe("rangeFrameQuotedInterval", "SELECT d, COUNT(*) OVER (ORDER BY d RANGE BETWEEN INTERVAL '2' DAY PRECEDING AND CURRENT ROW) AS n FROM events ORDER BY d")
                    run_probe("rangeFrameNumericInterval", "SELECT d, COUNT(*) OVER (ORDER BY d RANGE BETWEEN INTERVAL 2 DAY PRECEDING AND CURRENT ROW) AS n FROM events ORDER BY d")
                    run_probe("rangeFrameShortHand", "SELECT d, COUNT(*) OVER (ORDER BY d RANGE INTERVAL '2' DAY PRECEDING) AS n FROM events ORDER BY d")
                    run_probe("rangeFrameTimestampCast", "SELECT d, COUNT(*) OVER (ORDER BY CAST(d AS TIMESTAMP) RANGE BETWEEN INTERVAL '2' DAY PRECEDING AND CURRENT ROW) AS n FROM events ORDER BY d")
                    run_probe("intDivSlash", "SELECT 1 / 2 AS v")
                    run_probe("intDivKeyword", "SELECT 1 DIV 2 AS v")
                    run_probe("nullEqNullAndCoalesce", "SELECT (NULL = NULL) AS eq_null, COALESCE(NULL, 'N/A') AS co_val")
                    run_probe("whereNullEqNullCount", "SELECT COUNT(*) AS c FROM items WHERE NULL = NULL")

                    out["serverVersion"] = out["probes"]["versionInfo"]["rows"][0][0]
                    out["ok"] = True
                finally:
                    conn.close()
        finally:
            with active_lock:
                active_counter["now"] -= 1
    except Exception as exc:
        out["fatalErrorType"] = type(exc).__name__
    finally:
        try:
            tmp.cleanup()
        except Exception as exc:
            out["tmpCleanupError"] = type(exc).__name__
    out["wallMs"] = round((time.perf_counter() - started) * 1000, 2)
    return out

try:
    with ThreadPoolExecutor(max_workers=min(2, len(dialects))) as pool:
        results_list = list(pool.map(run_one, dialects))
    time.sleep(0.5)
    after_pairs = list_managed_slots()
    after_ids = {cid for cid, _ in after_pairs}
    result_map = {r["dialect"]: r for r in results_list}
    with created_lock:
        owned_ids = list(created_ids)
    remaining_owned = [cid for cid in owned_ids if cid in after_ids]
    baseline_missing = [cid for cid in baseline_ids if cid not in after_ids]
    ports = [result_map[d].get("tcpPort") for d in dialects if d in result_map and result_map[d].get("tcpPort") is not None]
    output = {
        "ok": True,
        "maxConcurrentObserved": active_counter["max"],
        "results": result_map,
        "hygiene": {
            "baselineSlotCount": len(baseline_ids),
            "ownedContainerIds": owned_ids,
            "ownedContainerCount": len(owned_ids),
            "remainingOwnedIds": remaining_owned,
            "baselineMissingIds": baseline_missing,
            "tcpPorts": ports,
            "port8888Used": 8888 in ports,
        },
    }
except Exception as exc:
    output = {"ok": False, "fatalErrorType": type(exc).__name__}

sys.stdout.write(json.dumps(output, ensure_ascii=False))
`;

export function runDockerSlotProbes({ root = DEFAULT_ROOT, pythonPath, timeoutMs = 165_000 } = {}) {
    const py = resolvePythonCommand({ root, pythonPath });
    const proc = spawnSync(py, ['-B', '-c', DOCKER_PROBES_PY], {
        cwd: root,
        input: JSON.stringify({ images: PINNED_SQL_IMAGES, dialects: ['postgresql', 'mysql'] }),
        encoding: 'utf8',
        env: pythonWorkerEnv(root),
        timeout: timeoutMs,
        maxBuffer: 64 * 1024 * 1024,
        windowsHide: true,
    });
    if (proc.error) throw new Error(`Docker probe Python spawn failed: ${proc.error.message}`);
    if (proc.status !== 0) {
        throw new Error(`Docker probe Python exited ${proc.status}: ${String(proc.stderr || '').slice(-3000)}`);
    }
    const parsed = JSON.parse(proc.stdout);
    parsed.pythonExecutable = py;
    parsed.sqlSourcePath = pythonWorkerEnv(root).PYTHONPATH;
    return parsed;
}
