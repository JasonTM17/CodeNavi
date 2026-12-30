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
import {
    CANONICAL_DIALECTS,
    COMPARISON_MISMATCH_REASON_CODES,
    buildDialectProfile,
    classifyCellDiff,
    attachMessages,
    summarizeCounts,
    buildDetailedPublicItems,
    alignByExpectedNames,
} from './sql-dialect-draft-profile.mjs';

export {
    COMPARISON_MISMATCH_REASON_CODES,
    normalizeDialectProfileId,
    buildDialectProfile,
    formatPublicCell,
    buildDialectAvailabilityFromManifest,
    createDialectDraftState,
    getActiveDraftBuffer,
    updateDraftBuffer,
    switchDraftDialect,
} from './sql-dialect-draft-profile.mjs';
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
