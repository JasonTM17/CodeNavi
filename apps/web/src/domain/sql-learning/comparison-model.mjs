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

// P3 domain split: public barrel only. Codec → ./sql-decimal-cell-codec.mjs, wire shapes
// → ./sql-table-wire.mjs, comparison → ./sql-table-comparator.mjs. Every original export
// is re-exported here so all existing importers keep working unchanged.
export {
    SEMANTIC_TYPES,
    COMPARISON_MODES,
    ENGINE_DEFAULT_COMPARISON,
    DECIMAL_CONTEXT_PRECISION,
    DEFAULT_LIMITS,
    SqlPythonError,
    parseDecimalNumber,
    parseColumn,
    parseLimits,
    parseComparison,
    decodeCell,
} from './sql-decimal-cell-codec.mjs';
export { parseTable, previewTable } from './sql-table-wire.mjs';
export { compareTables, runComparisonCase, buildComparisonFeedback } from './sql-table-comparator.mjs';
