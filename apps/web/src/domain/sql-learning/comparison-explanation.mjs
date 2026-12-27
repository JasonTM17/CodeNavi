/**
 * Phase 62 / Phase 63 — Pure browser-safe SQL mismatch explanation view-model and draft dialect state.
 *
 * Consumes ONLY public expected/actual wire tables (or a public-only comparator diff summary) plus
 * comparator policy/config. Never receives hidden rows, never touches DOM, network or Node builtins.
 * Comparator verdict/reason codes come from comparison-model.mjs (the 194/194-verified browser mirror of
 * workers/sql/src/codenavi_sql/grading/comparator.py).
 */

import {
    SEMANTIC_TYPES,
    DECIMAL_CONTEXT_PRECISION,
    parseColumn,
    parseComparison,
    parseLimits,
    parseTable,
    compareTables,
    buildComparisonFeedback,
} from './comparison-model.mjs';

const CANONICAL_DIALECTS = Object.freeze(['postgresql', 'mysql']);

export const COMPARISON_MISMATCH_REASON_CODES = Object.freeze([
    'COLUMN_COUNT_MISMATCH',
    'COLUMN_NAME_MISMATCH',
    'COLUMN_TYPE_MISMATCH',
    'NULLABILITY_MISMATCH',
    'ROW_COUNT_MISMATCH',
    'ROW_MISSING',
    'ROW_EXTRA',
    'ORDER_MISMATCH',
    'WRONG_VALUE',
    'DECIMAL_ROUNDING_MISMATCH',
    'NULL_CONFUSION',
    'CASE_COLLATION_MISMATCH',
]);

const DIALECT_PROFILE_SEEDS = Object.freeze({
    postgres: Object.freeze({
        id: 'postgres',
        manifestDialect: 'postgresql',
        sqlglotReadDialect: 'postgres',
        displayName: 'PostgreSQL',
        slotDatabaseCollation: 'en_US.utf8',
        slotSessionTimeZone: 'UTC',
        integerSumSemanticType: 'integer',
        integerSumDriverNoteVi: 'SUM(cột integer) trên PostgreSQL trả bigint -> driver OID 20 map sang integer (postgresql.py TYPES).',
        integerSumDriverNoteEn: 'SUM over integer on PostgreSQL returns bigint -> driver OID 20 maps to integer.',
        divisionByZeroNoteVi: 'Chia cho 0 trong SELECT ném lỗi runtime SQLSTATE 22012 -> driver trả verdict RE (SQL_EXECUTION_ERROR).',
        collationNoteVi: 'Database slot mặc định en_US.utf8 (case-sensitive ở mức SQL); comparator so chuỗi Python nguyên bản sau khi driver đọc.',
    }),
    mysql: Object.freeze({
        id: 'mysql',
        manifestDialect: 'mysql',
        sqlglotReadDialect: 'mysql',
        displayName: 'MySQL',
        slotDatabaseCollation: 'utf8mb4_0900_bin',
        slotSessionTimeZone: '+00:00',
        integerSumSemanticType: 'decimal',
        integerSumDriverNoteVi: 'SUM(cột integer) trên MySQL 8.4 trả NEWDECIMAL -> driver map FIELD_TYPE.NEWDECIMAL sang decimal (mysql.py TYPES); đây là nguyên nhân bài 22/32 lệch COLUMN_TYPE_MISMATCH khi spec khai integer.',
        integerSumDriverNoteEn: 'SUM over integer on MySQL 8.4 returns NEWDECIMAL -> mapped to decimal by driver, unlike PG integer.',
        divisionByZeroNoteVi: 'Với sql_mode của slot (có ERROR_FOR_DIVISION_BY_ZERO nhưng SELECT không bị chặn như DML), chia cho 0 trong SELECT trả NULL kèm warning -> có thể lọt AC như mutant bài 25.',
        collationNoteVi: 'Slot MySQL dùng collation binary utf8mb4_0900_bin (mysql.py truyền collation=utf8mb4_0900_bin) nên literal so sánh phân biệt hoa/thường; comparator vẫn so chuỗi Python exact sau khi đọc.',
    }),
});

export function normalizeDialectProfileId(value) {
    if (value === 'postgres' || value === 'postgresql') return 'postgres';
    if (value === 'mysql') return 'mysql';
    throw new RangeError('UNSUPPORTED_DIALECT_PROFILE');
}

function normalizeManifestDialect(value) {
    if (value === 'postgres' || value === 'postgresql') return 'postgresql';
    if (value === 'mysql') return 'mysql';
    return null;
}

function toleranceString(value) {
    if (value === undefined || value === null) return '0';
    if (typeof value === 'string') return value;
    return String(value);
}

export function buildDialectProfile(dialectId, rawComparison = {}) {
    const id = normalizeDialectProfileId(dialectId);
    const seed = DIALECT_PROFILE_SEEDS[id];
    const mode = rawComparison.mode ?? 'bag';
    const checkColumnNames = rawComparison.checkColumnNames === true;
    const matchColumnsByName = rawComparison.matchColumnsByName === true;
    const absTol = rawComparison.absoluteTolerance ?? '0';
    const relTol = rawComparison.relativeTolerance ?? '0';
    const tieKeys = Array.isArray(rawComparison.tieKeys) ? rawComparison.tieKeys.map((k) => ({ ...k })) : [];
    const comparison = {
        mode,
        checkColumnNames,
        matchColumnsByName,
        absoluteTolerance: toleranceString(absTol),
        relativeTolerance: toleranceString(relTol),
        tieKeys,
    };
    return {
        id,
        manifestDialect: seed.manifestDialect,
        sqlglotReadDialect: seed.sqlglotReadDialect,
        displayName: seed.displayName,
        comparison,
        columnTypeRules: {
            semanticTypes: [...SEMANTIC_TYPES],
            cellTypeMustEqualColumnType: true,
            checkedBeforeRowValues: true,
            matchColumnsByName,
            checkColumnNames,
            driverPhysicalMappingNoteVi: id === 'postgres'
                ? 'Driver PG map OID qua postgresql.py TYPES (int8->integer, numeric->decimal, float8->float, text/varchar->text, date->date, timestamptz->instant).'
                : 'Driver MySQL map FIELD_TYPE qua mysql.py TYPES (LONGLONG->integer, NEWDECIMAL->decimal, DATETIME->timestamp, TIMESTAMP->instant); cột boolean chỉ bật khi spec khai boolean.',
            integerSumSemanticType: seed.integerSumSemanticType,
            integerSumDriverNoteVi: seed.integerSumDriverNoteVi,
            integerSumDriverNoteEn: seed.integerSumDriverNoteEn,
        },
        decimalRules: {
            contextPrecision: DECIMAL_CONTEXT_PRECISION,
            decimalEqualityIgnoresTrailingScale: true,
            floatToleranceRule: 'abs(a-b) <= max(absoluteTolerance, relativeTolerance * max(abs(a), abs(b))) chỉ áp dụng cho kind float; integer/decimal so bằng bằng Python Decimal/int (10.50 = 10.5).',
            scaleOnlyDifferencePasses: true,
            roundingBeyondExactDecimalFails: true,
            absoluteTolerance: comparison.absoluteTolerance,
            relativeTolerance: comparison.relativeTolerance,
            divisionByZeroNoteVi: seed.divisionByZeroNoteVi,
        },
        nullRules: {
            wireRepresentation: { type: 'null' },
            distinctFromEmptyString: true,
            distinctFromSpaceString: true,
            distinctFromNumericZero: true,
            nullableColumnCheckedInCollect: true,
            threeValuedLogicInQueryEngineNotComparator: true,
        },
        collationRules: {
            comparatorTextComparison: 'python-string-exact (cell_equal dùng left == right trên tuple (text, str): phân biệt hoa/thường và code point, không tự fold collation DB)',
            slotDatabaseCollation: seed.slotDatabaseCollation,
            slotSessionTimeZone: seed.slotSessionTimeZone,
            collationNoteVi: seed.collationNoteVi,
        },
        orderRules: {
            mode,
            orderedComparison: mode !== 'bag',
            bagMultisetSemantics: mode === 'bag',
            tieKeys: tieKeys.map((k) => ({ ...k })),
            vi: mode === 'bag'
                ? 'Chế độ bag so bộ đếm multiset các tuple có kiểu: đảo thứ tự dòng vẫn AC, thiếu/thừa dòng trùng làm WA.'
                : mode === 'ordered'
                    ? 'Chế độ ordered so tuần tự từng vị trí: hoán vị hai dòng khác nhau bị WA dù cùng bộ multiset.'
                    : 'Chế độ ordered_with_ties so thứ tự các nhóm tie-key và bag bên trong từng nhóm.',
            en: mode === 'bag'
                ? 'Bag mode compares typed row multisets; row permutation is accepted.'
                : mode === 'ordered'
                    ? 'Ordered mode compares row positions sequentially.'
                    : 'Ordered-with-ties mode compares tie-key groups in order and bags within each group.',
        },
    };
}

export function formatPublicCell(cell) {
    if (!cell || cell.type === 'null') return 'NULL';
    return String(cell.value);
}

function isNullConfusionPair(eCell, aCell) {
    if (!eCell || !aCell) return false;
    const numZero = (c) => (c.type === 'integer' || c.type === 'decimal') && /^-?0+(?:\.0+)?$/.test(String(c.value));
    if (eCell.type === 'null' && aCell.type === 'text' && aCell.value === '') return true;
    if (aCell.type === 'null' && eCell.type === 'text' && eCell.value === '') return true;
    if (eCell.type === 'null' && numZero(aCell)) return true;
    if (aCell.type === 'null' && numZero(eCell)) return true;
    return false;
}

function classifyCellDiff(eCell, aCell) {
    if (isNullConfusionPair(eCell, aCell)) return 'NULL_CONFUSION';
    if (eCell && aCell && eCell.type === 'decimal' && aCell.type === 'decimal') return 'DECIMAL_ROUNDING_MISMATCH';
    if (eCell && aCell && eCell.type === 'float' && aCell.type === 'float') return 'DECIMAL_ROUNDING_MISMATCH';
    if (
        eCell && aCell
        && eCell.type === 'text' && aCell.type === 'text'
        && eCell.value !== aCell.value
        && eCell.value.toLowerCase() === aCell.value.toLowerCase()
    ) {
        return 'CASE_COLLATION_MISMATCH';
    }
    return 'WRONG_VALUE';
}

function messageForReason(reasonCode, ctx = {}) {
    const colPartVi = ctx.columnName ? ` cột "${ctx.columnName}" (chỉ số ${ctx.columnIndex})` : '';
    const rowPartVi = ctx.rowIndex === null || ctx.rowIndex === undefined ? '' : ` tại dòng công khai #${ctx.rowIndex}`;
    const colPartEn = ctx.columnName ? ` column "${ctx.columnName}" (index ${ctx.columnIndex})` : '';
    const rowPartEn = ctx.rowIndex === null || ctx.rowIndex === undefined ? '' : ` at public row #${ctx.rowIndex}`;
    const eVal = ctx.expectedCell !== undefined && ctx.expectedCell !== null ? formatPublicCell(ctx.expectedCell) : undefined;
    const aVal = ctx.actualCell !== undefined && ctx.actualCell !== null ? formatPublicCell(ctx.actualCell) : undefined;
    switch (reasonCode) {
        case 'COLUMN_COUNT_MISMATCH':
            return {
                vi: `Số cột trả về (${ctx.actualCount}) khác số cột schema bài yêu cầu (${ctx.expectedCount}). Kiểm tra SELECT liệt kê đủ và đúng số cột.`,
                en: `Returned column count (${ctx.actualCount}) differs from required schema (${ctx.expectedCount}). Check the SELECT list.`,
            };
        case 'COLUMN_NAME_MISMATCH':
            return {
                vi: `Tên cột "${ctx.actualName}" khác tên kỳ vọng "${ctx.expectedName}" tại vị trí ${ctx.columnIndex}. Kiểm tra bí danh AS theo yêu cầu đề.`,
                en: `Column name "${ctx.actualName}" differs from expected "${ctx.expectedName}" at index ${ctx.columnIndex}. Check AS aliases.`,
            };
        case 'COLUMN_TYPE_MISMATCH':
            return {
                vi: ctx.expectedType && ctx.actualType
                    ? `Kiểu cột "${ctx.columnName ?? ctx.columnIndex}" là ${ctx.actualType}, kỳ vọng ${ctx.expectedType}. Lưu ý SUM(int) trả decimal trên MySQL còn bigint trên PG.`
                    : `Ô kết quả không khớp kiểu semantic của cột (${ctx.detailCode ?? 'COLUMN_TYPE_MISMATCH'}): NULL chỉ hợp lệ khi nullable=true, kiểu số nguyên và thập phân không hoán đổi ô.`,
                en: ctx.expectedType && ctx.actualType
                    ? `Column "${ctx.columnName ?? ctx.columnIndex}" has type ${ctx.actualType}, expected ${ctx.expectedType}.`
                    : `Result cell type does not match column semantic type (${ctx.detailCode ?? 'COLUMN_TYPE_MISMATCH'}).`,
            };
        case 'NULLABILITY_MISMATCH':
            return {
                vi: 'Cột không cho phép NULL (nullable=false) nhưng kết quả có ô NULL. Chỉ dùng COALESCE khi đề bài cho phép thay NULL.',
                en: 'Column is declared nullable=false but result contains NULL.',
            };
        case 'ROW_COUNT_MISMATCH':
            return {
                vi: `Số dòng trả về (${ctx.actualCount}) khác số dòng kỳ vọng (${ctx.expectedCount}): thiếu hoặc dư dòng (kể cả dòng trùng lặp hoặc lọc WHERE chưa đúng).`,
                en: `Returned row count (${ctx.actualCount}) differs from expected (${ctx.expectedCount}): missing or extra rows including duplicate multiplicity.`,
            };
        case 'ROW_MISSING':
            return {
                vi: `Thiếu dòng kỳ vọng${rowPartVi}${ctx.expectedValues ? ` (giá trị: ${ctx.expectedValues.join(', ')})` : ''}. Kiểm tra điều kiện WHERE quá chặt, JOIN mất dòng hoặc thiếu số lần lặp của dòng trùng trong túi multiset.`,
                en: `Missing expected row${rowPartEn}. Check over-restrictive WHERE, join loss or lost duplicate multiplicity.`,
            };
        case 'ROW_EXTRA':
            return {
                vi: `Thừa dòng không có trong kỳ vọng${rowPartVi}${ctx.actualValues ? ` (giá trị: ${ctx.actualValues.join(', ')})` : ''}. Kiểm tra thiếu điều kiện lọc, fan-out JOIN nhân dòng hoặc thiếu DISTINCT đúng chỗ.`,
                en: `Extra unexpected row${rowPartEn}. Check missing filters, join fan-out or unintended duplicates.`,
            };
        case 'ORDER_MISMATCH':
            return {
                vi: `Bộ dữ liệu (túi dòng) đúng nhưng thứ tự dòng${rowPartVi} sai so với yêu cầu ordered/tie-breaker của bài. Kiểm tra ORDER BY và khóa phụ tie-breaker.`,
                en: `Row multiset matches but row order${rowPartEn} violates the ordered/tie-breaker requirement. Check ORDER BY and tie-breakers.`,
            };
        case 'DECIMAL_ROUNDING_MISMATCH':
            return {
                vi: `Sai giá trị số thập phân${rowPartVi}${colPartVi}: kỳ vọng ${eVal}, thực tế ${aVal}. Comparator so Decimal chính xác cho cột decimal (bỏ qua scale thừa như 10.50=10.5 nhưng 10.50≠10.51) và dùng tolerance cho cột float. Kiểm tra ROUND/CAST và mẫu số chia.`,
                en: `Decimal/float value mismatch${rowPartEn}${colPartEn}: expected ${eVal}, actual ${aVal}. Decimal compares by numeric value (10.50=10.5, 10.50!=10.51); float uses tolerance.`,
            };
        case 'NULL_CONFUSION':
            return {
                vi: `Nhầm NULL với chuỗi rỗng/0${rowPartVi}${colPartVi}: kỳ vọng ${eVal}, thực tế ${aVal}. NULL là UNKNOWN/không có giá trị, khác hẳn '' hoặc 0 trong comparator; COUNT(cột) và LEFT JOIN/COALESCE là nguồn lỗi thường gặp.`,
                en: `NULL confused with empty string or zero${rowPartEn}${colPartEn}: expected ${eVal}, actual ${aVal}. NULL is distinct from '' and 0 in the comparator.`,
            };
        case 'CASE_COLLATION_MISMATCH':
            return {
                vi: `Khác chữ hoa/thường hoặc collation${rowPartVi}${colPartVi}: kỳ vọng "${eVal}", thực tế "${aVal}". Comparator so chuỗi exact sau khi đọc; nếu engine/collation làm khớp sai từ truy vấn, cần kiểm tra LOWER/UPPER hoặc COLLATE tường minh.`,
                en: `Case/collation text mismatch${rowPartEn}${colPartEn}: expected "${eVal}", actual "${aVal}". Comparator compares exact strings.`,
            };
        default:
            return {
                vi: `Giá trị ô sai${rowPartVi}${colPartVi}: kỳ vọng ${eVal ?? ctx.expectedValue ?? '?'}, thực tế ${aVal ?? ctx.actualValue ?? '?'}. Kiểm tra phép biến đổi SELECT, phép toán và điều kiện lọc.`,
                en: `Wrong cell value${rowPartEn}${colPartEn}: expected ${eVal ?? ctx.expectedValue ?? '?'}, actual ${aVal ?? ctx.actualValue ?? '?'}. Check SELECT expression and filter.`,
            };
    }
}

function attachMessages(items) {
    return items.map((item) => {
        const { vi, en } = messageForReason(item.reasonCode, {
            rowIndex: item.reasonCode === 'ROW_EXTRA' ? item.actualRowIndex : (item.expectedRowIndex ?? item.rowIndex),
            columnIndex: item.columnIndex,
            columnName: item.columnName,
            expectedCell: item.expectedCell ?? undefined,
            actualCell: item.actualCell ?? undefined,
            expectedCount: item.expectedCount,
            actualCount: item.actualCount,
            expectedName: item.expectedName,
            actualName: item.actualName,
            expectedType: item.expectedType,
            actualType: item.actualType,
            detailCode: item.detailCode,
            expectedValues: item.expectedValues,
            actualValues: item.actualValues,
        });
        return { ...item, message: { vi, en }, messageVi: vi, messageEn: en };
    });
}

function summarizeCounts(items) {
    const counts = {};
    for (const item of items) counts[item.reasonCode] = (counts[item.reasonCode] ?? 0) + 1;
    return counts;
}

const PAIRING_ROW_CAP = 120;

// compareTables expects parsed policy (snake_case from parseComparison).
function tablesRowEqual(eRow, aRow, expCol, parsedPolicy, limits) {
    return compareTables(
        { columns: [expCol], rows: [eRow], byte_count: 0 },
        { columns: [expCol], rows: [aRow], byte_count: 0 },
        { ...parsedPolicy, mode: 'bag', check_column_names: false, match_columns_by_name: false, tie_keys: [] },
        limits,
    ).equal;
}

function bagTableRowEqual(eRow, aRow, expCols, parsedPolicy, limits) {
    return compareTables(
        { columns: expCols, rows: [eRow], byte_count: 0 },
        { columns: expCols, rows: [aRow], byte_count: 0 },
        { ...parsedPolicy, mode: 'bag', tie_keys: [] },
        limits,
    ).equal;
}

function pushWireCellDiffs(items, eWireRow, aWireRow, eDecodedRow, aDecodedRow, expCols, eIndex, aIndex, parsedPolicy, limits) {
    for (let j = 0; j < Math.min(expCols.length, eWireRow.length, aWireRow.length); j++) {
        if (!tablesRowEqual([eDecodedRow[j]], [aDecodedRow[j]], expCols[j], parsedPolicy, limits)) {
            const eCell = eWireRow[j];
            const aCell = aWireRow[j];
            items.push({
                reasonCode: classifyCellDiff(eCell, aCell),
                rowIndex: eIndex,
                columnIndex: j,
                expectedRowIndex: eIndex,
                actualRowIndex: aIndex,
                columnName: expCols[j].name,
                expectedCell: eCell,
                actualCell: aCell,
            });
        }
    }
}

function buildDetailedPublicItems(expTable, actTable, rawExpectedRows, rawActualRows, alignedRawActualRows, parsedPolicy, limits, mismatchCategory) {
    const items = [];
    const expCols = expTable.columns;
    const expRows = expTable.rows;
    const actRows = actTable.rows;
    const mode = parsedPolicy.mode;

    if (expRows.length !== actRows.length) {
        items.push({
            reasonCode: 'ROW_COUNT_MISMATCH',
            rowIndex: null,
            columnIndex: null,
            expectedRowIndex: null,
            actualRowIndex: null,
            expectedCount: expRows.length,
            actualCount: actRows.length,
        });
    }

    if (mode !== 'bag') {
        if (mismatchCategory === 'ORDER_MISMATCH' && items.length === 0) {
            const n = Math.max(expRows.length, actRows.length);
            for (let i = 0; i < n; i++) {
                const eRow = expRows[i];
                const aRow = actRows[i];
                const same = eRow && aRow && bagTableRowEqual(eRow, aRow, expCols, parsedPolicy, limits);
                if (!same) {
                    items.push({
                        reasonCode: 'ORDER_MISMATCH',
                        rowIndex: i,
                        columnIndex: null,
                        expectedRowIndex: i < expRows.length ? i : null,
                        actualRowIndex: i < actRows.length ? i : null,
                        expectedCell: null,
                        actualCell: null,
                    });
                }
            }
            return items;
        }
        const n = Math.max(expRows.length, actRows.length);
        for (let i = 0; i < n; i++) {
            if (expRows[i] && actRows[i]) {
                pushWireCellDiffs(items, rawExpectedRows[i], alignedRawActualRows[i], expRows[i], actRows[i], expCols, i, i, parsedPolicy, limits);
            } else if (expRows[i] && !actRows[i]) {
                items.push({ reasonCode: 'ROW_MISSING', rowIndex: i, columnIndex: null, expectedRowIndex: i, actualRowIndex: null, expectedCell: null, actualCell: null });
            } else if (!expRows[i] && actRows[i]) {
                items.push({ reasonCode: 'ROW_EXTRA', rowIndex: i, columnIndex: null, expectedRowIndex: null, actualRowIndex: i, expectedCell: null, actualCell: null });
            }
        }
        return items;
    }

    // Bag pairing on public rows: pass 1 exact wire JSON, pass 2 real comparator row equality.
    const eScanCount = Math.min(expRows.length, PAIRING_ROW_CAP);
    const aScanCount = Math.min(actRows.length, PAIRING_ROW_CAP);
    const aUsed = new Array(aScanCount).fill(false);
    const eMatched = new Array(eScanCount).fill(false);
    for (let i = 0; i < eScanCount; i++) {
        const key = JSON.stringify(rawExpectedRows[i]);
        for (let j = 0; j < aScanCount; j++) {
            if (!aUsed[j] && JSON.stringify(alignedRawActualRows[j]) === key) {
                aUsed[j] = true;
                eMatched[i] = true;
                break;
            }
        }
    }
    for (let i = 0; i < eScanCount; i++) {
        if (eMatched[i]) continue;
        for (let j = 0; j < aScanCount; j++) {
            if (aUsed[j]) continue;
            if (bagTableRowEqual(expRows[i], actRows[j], expCols, parsedPolicy, limits)) {
                aUsed[j] = true;
                eMatched[i] = true;
                break;
            }
        }
    }
    const unmatchedE = [];
    const unmatchedA = [];
    for (let i = 0; i < eScanCount; i++) if (!eMatched[i]) unmatchedE.push(i);
    for (let j = 0; j < aScanCount; j++) if (!aUsed[j]) unmatchedA.push(j);

    const pairCount = Math.min(unmatchedE.length, unmatchedA.length);
    for (let k = 0; k < pairCount; k++) {
        const ei = unmatchedE[k];
        const ai = unmatchedA[k];
        pushWireCellDiffs(items, rawExpectedRows[ei], alignedRawActualRows[ai], expRows[ei], actRows[ai], expCols, ei, ai, parsedPolicy, limits);
    }
    for (let k = pairCount; k < unmatchedE.length; k++) {
        const ei = unmatchedE[k];
        items.push({ reasonCode: 'ROW_MISSING', rowIndex: ei, columnIndex: null, expectedRowIndex: ei, actualRowIndex: null, expectedCell: null, actualCell: null });
    }
    for (let k = pairCount; k < unmatchedA.length; k++) {
        const ai = unmatchedA[k];
        items.push({ reasonCode: 'ROW_EXTRA', rowIndex: ai, columnIndex: null, expectedRowIndex: null, actualRowIndex: ai, expectedCell: null, actualCell: null });
    }
    if (expRows.length > PAIRING_ROW_CAP || actRows.length > PAIRING_ROW_CAP) {
        // Unscanned tail rows (only possible when public input exceeds pairing cap): report honest summary item.
        const tailDiff = Math.max(0, (expRows.length - PAIRING_ROW_CAP) - (actRows.length - PAIRING_ROW_CAP));
        if (tailDiff > 0) {
            items.push({ reasonCode: 'ROW_MISSING', rowIndex: null, columnIndex: null, expectedRowIndex: null, actualRowIndex: null });
        } else if (tailDiff < 0) {
            items.push({ reasonCode: 'ROW_EXTRA', rowIndex: null, columnIndex: null, expectedRowIndex: null, actualRowIndex: null });
        }
    }
    return items;
}

function alignByExpectedNames(rawActualRows, rawActualCols, parsedActualTable, targetNames) {
    const names = rawActualCols.map((c) => c.name);
    const order = targetNames.map((name) => names.indexOf(name));
    if (order.some((idx) => idx < 0)) {
        return { columns: parsedActualTable.columns, rows: parsedActualTable.rows, rawRows: rawActualRows };
    }
    return {
        columns: order.map((idx) => parsedActualTable.columns[idx]),
        rows: parsedActualTable.rows.map((row) => order.map((idx) => row[idx])),
        rawRows: rawActualRows.map((row) => order.map((idx) => row[idx])),
    };
}

export function comparatorParityMatches(jsFeedbackOrVm, pyResult) {
    if (!pyResult) return false;
    if (pyResult.outcome === 'compare') {
        return jsFeedbackOrVm.comparisonRan === true
            && jsFeedbackOrVm.equal === pyResult.equal
            && jsFeedbackOrVm.comparisonReasonCode === pyResult.comparisonReasonCode
            && jsFeedbackOrVm.verdict === pyResult.verdict
            && jsFeedbackOrVm.reasonCode === pyResult.reasonCode;
    }
    return jsFeedbackOrVm.comparisonRan === false
        && jsFeedbackOrVm.verdict === pyResult.verdict
        && jsFeedbackOrVm.reasonCode === (pyResult.errorCode ?? pyResult.reasonCode);
}

/**
 * Build a structured, localized SQL mismatch explanation from PUBLIC data only.
 */
export function buildSqlComparisonExplanation(options = {}) {
    const rawComparison = options.comparison ?? { mode: 'bag' };
    const profile = buildDialectProfile(options.dialect ?? options.dialectProfile ?? 'postgresql', rawComparison);
    const dialectId = profile.id;
    const guideHref = options.guideHref ?? '#sql-comparison-guide';
    const locale = options.locale === 'en' ? 'en' : 'vi';
    const visibility = options.visibility === 'hidden' ? 'hidden' : 'public';
    const maxItems = Number.isInteger(options.maxItems) && options.maxItems > 0 ? options.maxItems : 40;

    const baseMeta = {
        dialect: dialectId,
        dialectProfile: profile,
        dialectProfileId: dialectId,
        guideHref,
        locale,
    };

    if (visibility === 'hidden') {
        const hiddenFeedback = buildComparisonFeedback({
            expected: options.expected ?? { columns: [{ name: 'v', type: 'integer' }], rows: [] },
            actual: options.actual ?? { columns: [{ name: 'v', type: 'integer' }], rows: [] },
            policy: rawComparison,
            limits: options.limits,
            visibility: 'hidden',
            executionError: options.executionError ?? null,
        });
        const hiddenText = {
            vi: `Bộ dữ liệu riêng đã được chấm (${hiddenFeedback.verdict}, lý do ${hiddenFeedback.reasonCode}). Dòng riêng và chỉ số dòng riêng không hiển thị; xem hướng dẫn đối chiếu bảng.`,
            en: `Private dataset graded (${hiddenFeedback.verdict}, reason ${hiddenFeedback.reasonCode}). Private rows and private row indices are withheld; see the comparison guide.`,
        };
        return {
            ...baseMeta,
            visibility: 'hidden',
            hasPublicComparison: false,
            comparisonRan: hiddenFeedback.comparisonRan,
            equal: hiddenFeedback.equal,
            verdict: hiddenFeedback.verdict,
            reasonCode: hiddenFeedback.reasonCode,
            comparisonReasonCode: hiddenFeedback.comparisonReasonCode,
            mismatchCategory: hiddenFeedback.mismatchCategory,
            primaryReasonCode: hiddenFeedback.comparisonRan ? (hiddenFeedback.comparisonReasonCode ?? hiddenFeedback.reasonCode) : hiddenFeedback.reasonCode,
            mismatchTypeCounts: {},
            mismatches: [],
            publicExpectedRows: [],
            publicActualRows: [],
            publicColumns: [],
            publicActualColumns: [],
            totalPublicExpectedRows: null,
            totalPublicActualRows: null,
            truncatedMismatches: false,
            previewTruncated: false,
            hiddenRowsWithheld: true,
            publicRowIndexRange: null,
            message: hiddenText,
            messageVi: hiddenText.vi,
            messageEn: hiddenText.en,
            agreesWithPythonComparator: options.comparatorResult ? comparatorParityMatches(hiddenFeedback, options.comparatorResult) : null,
        };
    }

    if ((!options.expected || !options.actual) && options.publicFeedback) {
        const pf = options.publicFeedback;
        if (pf.visibility !== 'public' && pf.visibility !== 'samples') {
            return buildSqlComparisonExplanation({ ...options, visibility: 'hidden' });
        }
        const expRows = Array.isArray(pf.preview?.expectedRows) ? pf.preview.expectedRows : [];
        const actRows = Array.isArray(pf.preview?.actualRows) ? pf.preview.actualRows : [];
        const cols = Array.isArray(pf.preview?.columns) ? pf.preview.columns : [];
        const rawItems = [];
        if (pf.comparisonReasonCode === 'ROW_COUNT_MISMATCH') {
            rawItems.push({ reasonCode: 'ROW_COUNT_MISMATCH', rowIndex: null, columnIndex: null, expectedRowIndex: null, actualRowIndex: null, expectedCount: pf.preview?.totalExpectedRows ?? null, actualCount: pf.preview?.totalActualRows ?? null });
        }
        for (const ex of Array.isArray(pf.mismatchExamples) ? pf.mismatchExamples : []) {
            if (ex.kind === 'expected-only') {
                rawItems.push({ reasonCode: 'ROW_MISSING', rowIndex: ex.rowIndex, columnIndex: null, expectedRowIndex: ex.rowIndex, actualRowIndex: null, expectedCell: null, actualCell: null });
            } else if (ex.kind === 'actual-only') {
                rawItems.push({ reasonCode: 'ROW_EXTRA', rowIndex: ex.rowIndex, columnIndex: null, expectedRowIndex: null, actualRowIndex: ex.rowIndex, expectedCell: null, actualCell: null });
            } else {
                const eCells = ex.expected ?? [];
                const aCells = ex.actual ?? [];
                for (let j = 0; j < Math.max(eCells.length, aCells.length); j++) {
                    rawItems.push({
                        reasonCode: classifyCellDiff(eCells[j], aCells[j]),
                        rowIndex: ex.rowIndex,
                        columnIndex: j,
                        expectedRowIndex: ex.rowIndex,
                        actualRowIndex: ex.rowIndex,
                        columnName: cols[j]?.name ?? null,
                        expectedCell: eCells[j] ?? null,
                        actualCell: aCells[j] ?? null,
                    });
                }
            }
        }
        const items = attachMessages(rawItems);
        const equal = pf.equal === true;
        const primaryReasonCode = items[0]?.reasonCode ?? (equal ? 'ACCEPTED' : (pf.comparisonReasonCode ?? pf.reasonCode));
        const primaryItem = items.find((it) => it.reasonCode === primaryReasonCode) ?? items[0];
        const msg = equal
            ? { vi: 'Kết quả công khai khớp với bảng kỳ vọng theo đúng policy comparator của bài.', en: 'Public result matches expected rows under the problem comparator policy.' }
            : primaryItem
                ? { vi: primaryItem.messageVi, en: primaryItem.messageEn }
                : { vi: `Kết quả chưa khớp (${pf.reasonCode}).`, en: `Result mismatch (${pf.reasonCode}).` };
        return {
            ...baseMeta,
            visibility: 'public',
            inputMode: 'public-diff-summary',
            hasPublicComparison: true,
            comparisonRan: pf.comparisonRan !== false,
            equal,
            verdict: pf.verdict,
            reasonCode: pf.reasonCode,
            comparisonReasonCode: pf.comparisonReasonCode ?? null,
            mismatchCategory: pf.mismatchCategory ?? (equal ? 'ACCEPTED' : pf.comparisonReasonCode),
            primaryReasonCode,
            nullConfusionHint: pf.nullConfusionHint === true,
            mismatchTypeCounts: summarizeCounts(items),
            mismatches: items.slice(0, maxItems),
            publicExpectedRows: expRows,
            publicActualRows: actRows,
            publicColumns: cols,
            publicActualColumns: Array.isArray(pf.preview?.actualColumns) ? pf.preview.actualColumns : cols,
            totalPublicExpectedRows: pf.preview?.totalExpectedRows ?? expRows.length,
            totalPublicActualRows: pf.preview?.totalActualRows ?? actRows.length,
            truncatedMismatches: items.length > maxItems || pf.preview?.truncated === true,
            previewTruncated: pf.preview?.truncated === true,
            hiddenRowsWithheld: false,
            publicRowIndexRange: { minExclusive: 0, maxExclusive: Math.max(expRows.length, actRows.length) },
            message: msg,
            messageVi: msg.vi,
            messageEn: msg.en,
            agreesWithPythonComparator: options.comparatorResult ? comparatorParityMatches(pf, options.comparatorResult) : null,
        };
    }

    const feedback = buildComparisonFeedback({
        expected: options.expected,
        actual: options.actual,
        policy: rawComparison,
        limits: options.limits,
        visibility: 'public',
        executionError: options.executionError ?? null,
        maxDisplayRows: Number.isInteger(options.maxDisplayRows) ? options.maxDisplayRows : 20,
        maxMismatchExamples: maxItems,
    });

    const rawItems = [];
    if (feedback.comparisonRan && feedback.equal !== true && options.expected && options.actual) {
        try {
            const limits = parseLimits(options.limits);
            const expCols = options.expected.columns.map(parseColumn);
            const policy = parseComparison(rawComparison, expCols);
            const expTable = parseTable(options.expected, limits, { oracle: true });
            const actTable = parseTable(options.actual, limits, { oracle: false });
            if (feedback.comparisonReasonCode === 'COLUMN_COUNT_MISMATCH') {
                rawItems.push({ reasonCode: 'COLUMN_COUNT_MISMATCH', rowIndex: null, columnIndex: null, expectedRowIndex: null, actualRowIndex: null, expectedCount: expCols.length, actualCount: actTable.columns.length });
            } else if (feedback.comparisonReasonCode === 'COLUMN_NAME_MISMATCH') {
                const alignedForNames = alignByExpectedNames(options.actual.rows, options.actual.columns, actTable, options.expected.columns.map((c) => c.name));
                const aNames = alignedForNames.columns.map((c) => c.name);
                options.expected.columns.forEach((c, i) => {
                    if (!aNames[i] || aNames[i] !== c.name) {
                        rawItems.push({ reasonCode: 'COLUMN_NAME_MISMATCH', rowIndex: null, columnIndex: i, expectedRowIndex: null, actualRowIndex: null, expectedName: c.name, actualName: aNames[i] ?? null });
                    }
                });
                if (rawItems.length === 0) {
                    rawItems.push({ reasonCode: 'COLUMN_NAME_MISMATCH', rowIndex: null, columnIndex: null, expectedRowIndex: null, actualRowIndex: null, expectedName: options.expected.columns.map((c) => c.name).join(','), actualName: options.actual.columns.map((c) => c.name).join(',') });
                }
            } else if (feedback.comparisonReasonCode === 'COLUMN_TYPE_MISMATCH') {
                expTable.columns.forEach((c, i) => {
                    const aCol = actTable.columns[i];
                    if (!aCol || aCol.type !== c.type) {
                        rawItems.push({ reasonCode: 'COLUMN_TYPE_MISMATCH', rowIndex: null, columnIndex: i, columnName: c.name, expectedRowIndex: null, actualRowIndex: null, expectedType: c.type, actualType: aCol ? aCol.type : null });
                    }
                });
            } else {
                const aligned = policy.match_columns_by_name
                    ? alignByExpectedNames(options.actual.rows, options.actual.columns, actTable, options.expected.columns.map((c) => c.name))
                    : { columns: actTable.columns, rows: actTable.rows, rawRows: options.actual.rows };
                rawItems.push(...buildDetailedPublicItems(expTable, aligned, options.expected.rows, options.actual.rows, aligned.rawRows, policy, limits, feedback.mismatchCategory));
            }
        } catch {
            // Fall back to summary reason item below if detailed pairing is unavailable.
        }
    }

    if (rawItems.length === 0 && !equalFeedback(feedback)) {
        const detailCode = feedback.reasonCode || 'RESULT_MISMATCH';
        const mapped = COMPARISON_MISMATCH_REASON_CODES.includes(detailCode)
            ? detailCode
            : (feedback.comparisonReasonCode === 'RESULT_MISMATCH' ? 'WRONG_VALUE' : detailCode);
        rawItems.push({ reasonCode: mapped, rowIndex: null, columnIndex: null, expectedRowIndex: null, actualRowIndex: null, detailCode });
    }

    const items = attachMessages(rawItems);
    const equal = feedback.equal === true;
    const primaryReasonCode = items[0]?.reasonCode ?? (equal ? 'ACCEPTED' : (feedback.comparisonReasonCode ?? feedback.reasonCode ?? 'UNKNOWN'));
    const primaryItem = items.find((it) => it.reasonCode === primaryReasonCode) ?? items[0];
    const msg = equal
        ? { vi: 'Kết quả công khai khớp với bảng kỳ vọng theo đúng policy comparator của bài.', en: 'Public result matches expected rows under the problem comparator policy.' }
        : primaryItem
            ? { vi: primaryItem.messageVi, en: primaryItem.messageEn }
            : { vi: `Kết quả chưa khớp (${feedback.reasonCode}). Xem bảng đối chiếu công khai và hướng dẫn.`, en: `Result mismatch (${feedback.reasonCode}). See public comparison and guide.` };

    return {
        ...baseMeta,
        visibility: 'public',
        inputMode: 'public-tables',
        hasPublicComparison: true,
        comparisonRan: feedback.comparisonRan,
        equal,
        verdict: feedback.verdict,
        reasonCode: feedback.reasonCode,
        comparisonReasonCode: feedback.comparisonReasonCode ?? null,
        mismatchCategory: feedback.mismatchCategory,
        primaryReasonCode,
        nullConfusionHint: feedback.nullConfusionHint === true,
        mismatchTypeCounts: summarizeCounts(items),
        mismatches: items.slice(0, maxItems),
        publicExpectedRows: feedback.preview?.expectedRows ?? [],
        publicActualRows: feedback.preview?.actualRows ?? [],
        publicColumns: feedback.preview?.columns ?? (options.expected?.columns ?? []),
        publicActualColumns: feedback.preview?.actualColumns ?? (options.actual?.columns ?? []),
        totalPublicExpectedRows: feedback.preview?.totalExpectedRows ?? (options.expected?.rows?.length ?? 0),
        totalPublicActualRows: feedback.preview?.totalActualRows ?? (options.actual?.rows?.length ?? 0),
        truncatedMismatches: items.length > maxItems || feedback.preview?.truncated === true,
        previewTruncated: feedback.preview?.truncated === true,
        hiddenRowsWithheld: false,
        publicRowIndexRange: { minExclusive: 0, maxExclusive: Math.max(options.expected?.rows?.length ?? 0, options.actual?.rows?.length ?? 0) },
        message: msg,
        messageVi: msg.vi,
        messageEn: msg.en,
        agreesWithPythonComparator: options.comparatorResult ? comparatorParityMatches(feedback, options.comparatorResult) : null,
    };
}

function equalFeedback(fb) {
    return fb.equal === true;
}

// ---------------------------------------------------------------------------
// Pure draft dialect state model (Phase 63 item 0) — no engine runs on switch
// ---------------------------------------------------------------------------

export function buildDialectAvailabilityFromManifest(manifest) {
    const declaredRuntimes = Array.isArray(manifest?.runtimes) ? manifest.runtimes.map(normalizeManifestDialect).filter(Boolean) : [];
    const dialectSpecs = manifest?.sql?.dialects && typeof manifest.sql.dialects === 'object' ? manifest.sql.dialects : {};
    const referenceSolutions = manifest?.referenceSolutions && typeof manifest.referenceSolutions === 'object' ? manifest.referenceSolutions : {};
    const supportedDialects = CANONICAL_DIALECTS.filter((d) => (
        declaredRuntimes.includes(d)
        && Boolean(dialectSpecs[d])
        && typeof referenceSolutions[d] === 'string'
        && referenceSolutions[d].trim().length > 0
    ));
    return {
        supportedDialects,
        declaredRuntimes: [...new Set(declaredRuntimes)].sort(),
        dialectSpecKeys: Object.keys(dialectSpecs).map(normalizeManifestDialect).filter(Boolean).sort(),
        hasBothDialects: supportedDialects.length === 2,
    };
}

export function createDialectDraftState({
    lessonId,
    supportedDialects,
    initialDialect = 'postgresql',
    initialDrafts = {},
} = {}) {
    const supported = CANONICAL_DIALECTS.filter((d) => Array.isArray(supportedDialects) && supportedDialects.includes(d));
    const startDialect = normalizeManifestDialect(initialDialect);
    if (supported.length === 0 || !startDialect || !supported.includes(startDialect)) {
        throw new RangeError('DIALECT_NOT_SUPPORTED_BY_LESSON');
    }
    const buffers = {};
    for (const d of supported) {
        const text = typeof initialDrafts[d] === 'string' ? initialDrafts[d] : '';
        buffers[d] = { text, selectionStart: text.length, selectionEnd: text.length, dirty: false };
    }
    return {
        lessonId: lessonId === undefined || lessonId === null ? null : String(lessonId),
        activeDialect: startDialect,
        supportedDialects: [...supported],
        buffers,
        switchCount: 0,
        implicitExecutions: 0,
        rejectedSwitchAttempts: 0,
        lastError: null,
    };
}

export function getActiveDraftBuffer(state) {
    return state.buffers[state.activeDialect] ?? { text: '', selectionStart: 0, selectionEnd: 0, dirty: false };
}

export function updateDraftBuffer(state, { text, selectionStart, selectionEnd, dialect } = {}) {
    const targetDialect = dialect ? normalizeManifestDialect(dialect) : state.activeDialect;
    if (!targetDialect || !state.supportedDialects.includes(targetDialect)) {
        return { ...state, lastError: 'DIALECT_NOT_SUPPORTED_BY_LESSON', rejectedSwitchAttempts: state.rejectedSwitchAttempts + 1 };
    }
    const prev = state.buffers[targetDialect];
    const nextText = String(text ?? '');
    const start = Number.isInteger(selectionStart) ? Math.max(0, Math.min(nextText.length, selectionStart)) : nextText.length;
    const end = Number.isInteger(selectionEnd) ? Math.max(start, Math.min(nextText.length, selectionEnd)) : start;
    return {
        ...state,
        buffers: {
            ...state.buffers,
            [targetDialect]: { text: nextText, selectionStart: start, selectionEnd: end, dirty: nextText !== '' || prev.dirty },
        },
        lastError: null,
    };
}

export function switchDraftDialect(state, nextDialect) {
    const normalized = normalizeManifestDialect(nextDialect);
    if (!normalized || !state.supportedDialects.includes(normalized)) {
        return {
            ...state,
            lastError: 'DIALECT_NOT_SUPPORTED_BY_LESSON',
            rejectedSwitchAttempts: state.rejectedSwitchAttempts + 1,
        };
    }
    return {
        ...state,
        activeDialect: normalized,
        buffers: Object.fromEntries(Object.entries(state.buffers).map(([k, v]) => [k, { ...v }])),
        switchCount: state.switchCount + 1,
        implicitExecutions: state.implicitExecutions,
        lastError: null,
    };
}
