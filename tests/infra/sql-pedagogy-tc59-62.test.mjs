/**
 * Default offline tests for Game SQL Phases 59-62 (TC-59..TC-62).
 * Runs without Docker and with 0 skipped tests. Includes strict batch parity with
 * the real Python comparator (workers/sql/src/codenavi_sql/grading/comparator.py).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import * as domain from '../spec-models/domain/sql-learning/index.mjs';
import {
    PRODUCTS_FIXTURE,
    TRANSFER_PRODUCTS_FIXTURE,
    DEFAULT_COLLATION_BY_DIALECT,
    SQL_WRITE_ORDER,
    SQL_LOGICAL_ORDER,
    sqlPhaseOrder,
    multisetCounts,
    sameMultiplicities,
    runSelectPipeline,
    selectWithPredictionFlow,
    labeledBaseTable,
    reversedInputMultisetEquivalence,
    buildTransferLesson,
    buildSelectSql,
    parseSelectSql,
    runTransferSql,
    collationEquals,
} from '../spec-models/domain/sql-learning/select-projection.mjs';
import {
    runCustomerOrderJoin,
    countOrdersByCustomer,
    tc60Scenario,
    buildJoinDiagram,
    analyzeCardinalityExplosion,
    analyzeNotInNullTrap,
    PUBLIC_LINEAGE_CATALOG,
    resolveLineage,
} from '../spec-models/domain/sql-learning/join-lineage.mjs';
import {
    COUNT_FIXTURE,
    TIE_FIXTURE,
    MISSING_DATE_FIXTURE,
    countAggregates,
    rankAndRowNumber,
    windowFrameScenario,
    median,
    medianScenario,
    integerDivisionModel,
    dialectWindowRangeSql,
    threeValuedLogicScenario,
    inspectTimestampTimezone,
    sqlEquals,
} from '../spec-models/domain/sql-learning/null-window.mjs';
import {
    ENGINE_DEFAULT_COMPARISON,
    COMPARISON_MODES,
    DECIMAL_CONTEXT_PRECISION,
    DEFAULT_LIMITS,
    runComparisonCase,
    buildComparisonFeedback,
} from '../../apps/web/src/domain/sql-learning/comparison-model.mjs';
import {
    DEFAULT_ROOT,
    buildParityCases,
    runPythonComparatorBatch,
    runDockerSlotProbes,
} from '../../infra/release/sql-pedagogy-audit.mjs';

const root = DEFAULT_ROOT;

function wInt(v) {
    return v === null ? { type: 'null' } : { type: 'integer', value: String(v) };
}

function wText(v) {
    return v === null ? { type: 'null' } : { type: 'text', value: v };
}

test('domain modules are pure, browser-safe and exported through barrel', () => {
    assert.ok(domain.selectProjection && domain.joinLineage && domain.nullWindow && domain.comparisonModel);
    const dirs = [
        path.join(root, 'tests', 'spec-models', 'domain', 'sql-learning'),
        path.join(root, 'apps', 'web', 'src', 'domain', 'sql-learning'),
    ];
    const files = dirs.flatMap((dir) => fs.readdirSync(dir).filter((f) => f.endsWith('.mjs')).map((f) => ({ dir, file: f })));
    assert.ok(files.length >= 5, 'expected four concern modules plus barrel');
    for (const { dir, file } of files) {
        const rawSrc = fs.readFileSync(path.join(dir, file), 'utf8');
        const src = rawSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
        assert.doesNotMatch(src, /(?:from\s+|import\s*\(\s*|import\s+)['"]node:/, `${file} must not import node:*`);
        assert.doesNotMatch(src, /(?:from\s+|import\s*\(\s*)['"](?:fs|path|child_process|crypto|os)['"]/, `${file} must not import Node builtins`);
        assert.doesNotMatch(src, /\bprocess\.env\b/, `${file} must not read process.env`);
        assert.doesNotMatch(src, /\bchild_process\b|\bexecSync\b|\bspawnSync\b/, `${file} must not run subprocesses`);
        assert.doesNotMatch(src, /\bfetch\s*\(|(?<![\w-])document\s*[.[]|(?<![\w-])window\s*[.[]/, `${file} must not touch DOM/network`);
        assert.doesNotMatch(src, /\beval\s*\(|\bnew Function\b/, `${file} must not use eval`);
        assert.ok(!rawSrc.includes('\r'), `${file} must use LF line endings`);
    }
});

// ---------------------------------------------------------------------------
// TC-59
// ---------------------------------------------------------------------------

test('TC-59: write order SELECT→FROM→WHERE differs from logical FROM→WHERE→SELECT', () => {
    assert.deepEqual(sqlPhaseOrder('written'), ['SELECT', 'FROM', 'WHERE']);
    assert.deepEqual(sqlPhaseOrder('logical'), ['FROM', 'WHERE', 'SELECT']);
    assert.deepEqual([...SQL_WRITE_ORDER], ['SELECT', 'FROM', 'WHERE']);
    assert.deepEqual([...SQL_LOGICAL_ORDER], ['FROM', 'WHERE', 'SELECT']);
    assert.notDeepEqual(sqlPhaseOrder('written'), sqlPhaseOrder('logical'));
});

test('TC-59: two Bút ids + one Vở -> 3 bag rows, 2 DISTINCT rows; hidden id keeps duplicates', () => {
    const butRows = PRODUCTS_FIXTURE.filter((r) => r.name === 'Bút');
    assert.equal(butRows.length, 2);
    assert.notEqual(butRows[0].id, butRows[1].id);

    const flow = selectWithPredictionFlow(PRODUCTS_FIXTURE, {
        select: ['name'],
        predict: { rows: 3, columns: 1 },
    });
    assert.equal(flow.bagResult.rowCount, 3);
    assert.deepEqual(multisetCounts(flow.bagResult.rows).entries.map((e) => ({ value: e.value, count: e.count })), [
        { value: 'Bút', count: 2 },
        { value: 'Vở', count: 1 },
    ]);
    assert.equal(flow.distinctResult.rowCount, 2);
    assert.deepEqual(flow.distinctResult.rows.map((v) => v).sort((a, b) => (a < b ? -1 : 1)), ['Bút', 'Vở']);
    assert.equal(flow.predictionChecked.matches, true);
    assert.equal(flow.autoAddedDistinctOnFailure, false);

    const projectedOnly = runSelectPipeline(PRODUCTS_FIXTURE, { select: ['name'], distinct: false });
    assert.equal(projectedOnly.final.columnCount, 1);
    assert.equal(projectedOnly.final.rowCount, 3);
    assert.ok(projectedOnly.final.columns.length === 1 && !projectedOnly.final.columns.includes('id'));
    assert.deepEqual(projectedOnly.final.rowLabels, ['row#101', 'row#102', 'row#103']);
    assert.equal(projectedOnly.final.rowLabels.length, 3, 'labels preserved even after id hidden');
});

test('TC-59: reversing/shuffling input order never changes multiset multiplicities', () => {
    const orders = [
        PRODUCTS_FIXTURE,
        [...PRODUCTS_FIXTURE].reverse(),
        [PRODUCTS_FIXTURE[1], PRODUCTS_FIXTURE[2], PRODUCTS_FIXTURE[0]],
        [PRODUCTS_FIXTURE[2], PRODUCTS_FIXTURE[0], PRODUCTS_FIXTURE[1]],
    ];
    for (const input of orders) {
        const p = runSelectPipeline(input, { select: ['name'] });
        assert.equal(p.final.rowCount, 3);
        assert.equal(multisetCounts(p.final.values).countOf('Bút'), 2);
        assert.equal(multisetCounts(p.final.values).countOf('Vở'), 1);
    }
    const equiv = reversedInputMultisetEquivalence(PRODUCTS_FIXTURE);
    assert.equal(equiv.sameMultiplicities, true);
    assert.equal(equiv.forwardTotal, 3);
    assert.equal(equiv.reversedTotal, 3);
});

test('TC-59: select column before/after filtering paid shows intermediate tables, labels and counts', () => {
    const projFirst = runSelectPipeline(PRODUCTS_FIXTURE, {
        select: ['name'],
        where: { column: 'status', op: '=', value: 'paid' },
        mode: 'projection-first',
    });
    assert.deepEqual(projFirst.executedPhases, ['FROM', 'SELECT', 'WHERE']);
    const [fromStep, selectStep, whereStep] = projFirst.steps;
    assert.equal(fromStep.rowCount, 3);
    assert.equal(fromStep.columnCount, 5);
    assert.equal(selectStep.rowCount, 3);
    assert.equal(selectStep.columnCount, 1);
    assert.equal(whereStep.rowCount, 2);
    assert.equal(whereStep.columnCount, 1);
    assert.equal(whereStep.rowsRemoved, 1);
    assert.deepEqual(whereStep.rowLabelsKept, ['row#101', 'row#103']);
    const dropped = whereStep.decisions.filter((d) => !d.kept);
    assert.equal(dropped.length, 1);
    assert.equal(dropped[0].rowLabel, 'row#102');
    assert.equal(dropped[0].truth, 'FALSE');

    const logical = runSelectPipeline(PRODUCTS_FIXTURE, {
        select: ['name'],
        where: { column: 'status', op: '=', value: 'paid' },
        mode: 'logical-sql',
    });
    assert.deepEqual(logical.executedPhases, ['FROM', 'WHERE', 'SELECT']);
    assert.equal(logical.steps[1].rowCount, 2, 'WHERE reduces 3 rows to 2 before SELECT');
    assert.equal(logical.steps[1].columnCount, 5, 'WHERE keeps all base columns at that stage');
    assert.equal(logical.final.rowCount, 2);
    assert.deepEqual(logical.final.values, projFirst.final.values);

    // Wrong prediction -> falls back to labeled base table, never adds DISTINCT.
    const wrongGuess = selectWithPredictionFlow(PRODUCTS_FIXTURE, {
        select: ['name'],
        predict: { rows: 2, columns: 1 },
    });
    assert.equal(wrongGuess.predictionChecked.matches, false);
    assert.equal(wrongGuess.autoAddedDistinctOnFailure, false);
    assert.deepEqual(wrongGuess.recoveredBaseWhenWrong, labeledBaseTable(PRODUCTS_FIXTURE));
});

test('TC-59: transfer task changes displayed column and transitions from cards to written SQL', () => {
    const lesson = buildTransferLesson();
    assert.equal(lesson.fromColumn, 'name');
    assert.equal(lesson.toColumn, 'price');
    assert.equal(lesson.targetResultValues.length, 3);
    assert.ok(lesson.targetResultValues.every((v) => typeof v === 'number'));
    assert.deepEqual(lesson.distractorOrder, ['SELECT', 'FROM', 'WHERE']);
    assert.deepEqual(lesson.logicalOrder, ['FROM', 'WHERE', 'SELECT']);
    assert.equal(lesson.stepsModelingCardToSql[0].sql, null);
    assert.equal(lesson.stepsModelingCardToSql[1].sql, lesson.targetSql);

    const parsed = parseSelectSql(lesson.targetSql);
    assert.deepEqual(parsed.select, ['price']);
    assert.equal(parsed.where.value, 'paid');
    const viaSqlPg = runTransferSql(TRANSFER_PRODUCTS_FIXTURE, lesson.targetSql, { dialect: 'postgresql' });
    const viaSqlMy = runTransferSql(TRANSFER_PRODUCTS_FIXTURE, lesson.targetSql, { dialect: 'mysql' });
    assert.deepEqual(viaSqlPg.final.values, lesson.targetResultValues);
    assert.deepEqual(viaSqlMy.final.values, lesson.targetResultValues);

    const sql = buildSelectSql({ select: ['name'], where: { column: 'status', value: 'paid' } });
    assert.equal(sql, "SELECT name FROM products WHERE status = 'paid'");
    assert.throws(() => parseSelectSql('SELECT name FROM products; DROP TABLE products'), /UNSUPPORTED_SQL_CONSTRUCT/);
});

test('TC-59: collation model distinguishes case-sensitive vs case-insensitive without guessing MySQL default', () => {
    assert.equal(collationEquals('Paid', 'paid', 'case-sensitive'), false);
    assert.equal(collationEquals('Paid', 'paid', 'case-insensitive'), true);
    assert.equal(collationEquals(null, 'paid', 'case-insensitive'), null);

    const rows = [
        { id: 1, status: 'Paid', name: 'A' },
        { id: 2, status: 'paid', name: 'B' },
    ];
    const cs = runSelectPipeline(rows, { select: ['name'], where: { column: 'status', value: 'paid' }, collation: 'case-sensitive' });
    const ci = runSelectPipeline(rows, { select: ['name'], where: { column: 'status', value: 'paid' }, collation: 'case-insensitive' });
    assert.equal(cs.final.rowCount, 1);
    assert.equal(ci.final.rowCount, 2);

    // CodeNavi slot default MySQL collation is utf8mb4_0900_bin (case-sensitive); never assume *_ci.
    assert.equal(DEFAULT_COLLATION_BY_DIALECT.postgresql, 'case-sensitive');
    assert.equal(DEFAULT_COLLATION_BY_DIALECT.mysql, 'case-sensitive');
});

// ---------------------------------------------------------------------------
// TC-60
// ---------------------------------------------------------------------------

test('TC-60: LEFT JOIN ON paid -> 4 rows, WHERE paid -> 2 rows, COUNT(order_id) A/B/C = 2/0/0', () => {
    const s = tc60Scenario();
    assert.equal(s.onRowCount, 4);
    assert.equal(s.whereRowCount, 2);
    assert.deepEqual(s.onCountOrderIdByCode, { A: 2, B: 0, C: 0 });
    assert.deepEqual(s.whereCountOrderIdByCode, { A: 2, B: 0, C: 0 });

    // Independently reduce counts from produced rows rather than hardcoded summary.
    const reduced = countOrdersByCustomer(s.on.rows);
    assert.deepEqual(
        Object.fromEntries(Object.entries(reduced).map(([k, v]) => [k, v.countOrderId])),
        { A: 2, B: 0, C: 0 },
    );
    assert.deepEqual(s.onCountStarByCode, { A: 2, B: 1, C: 1 });

    // NULL-extended flags on intermediate rows.
    const nullExtendedRows = s.on.rows.filter((r) => r.nullExtended);
    assert.equal(nullExtendedRows.length, 2);
    assert.deepEqual(nullExtendedRows.map((r) => r.code).sort(), ['B', 'C']);
    assert.ok(nullExtendedRows.every((r) => r.order_id === null && r.pairLabel.includes('NULL')));
    assert.equal(s.on.rows.filter((r) => r.code === 'A' && !r.nullExtended).length, 2);

    // WHERE decisions trace TRUE/FALSE/UNKNOWN explicitly.
    const truths = s.where.whereDecisions.map((d) => d.truth).sort();
    assert.deepEqual(truths, ['FALSE', 'TRUE', 'TRUE', 'UNKNOWN']);

    // Per-customer intermediate table before GROUP BY matches prediction counts.
    assert.deepEqual(s.perCustomerOn.map((c) => c.rowsBeforeGroupBy), [2, 1, 1]);
    assert.deepEqual(s.perCustomerOn.map((c) => c.countOrderId), [2, 0, 0]);
    assert.ok(s.explanations.whyBDisappearsInWhere.includes('UNKNOWN'));

    const plainJoin = runCustomerOrderJoin({ paidConditionAt: 'none' });
    assert.equal(plainJoin.rowCount, 4);
});

test('TC-60: join diagram carries text labels and symbols alongside colors', () => {
    for (const mode of ['on', 'where']) {
        const d = buildJoinDiagram({ onVsWhere: mode });
        assert.equal(d.usesColorAlone, false);
        assert.equal(d.nodes.length, 3);
        for (const n of d.nodes) {
            assert.ok(n.textLabel.length > 4);
            assert.ok(n.symbol.length >= 1);
            assert.ok(n.textLabel.includes(n.symbol));
            assert.ok(n.color.startsWith('#'));
        }
        assert.ok(d.textLines.length >= 4 && d.textLines.every((l) => typeof l === 'string' && l.length > 0));
    }
});

test('TC-60: cardinality explosion 1:N and M:N double revenue computed from joined pairs', () => {
    const c = analyzeCardinalityExplosion();
    assert.equal(c.oneToMany.trueRevenue, 250);
    const sumFromJoined = c.oneToMany.joinedPairs.reduce((acc, p) => acc + p.total_amount, 0);
    assert.equal(sumFromJoined, c.oneToMany.naiveSumOrderTotal);
    assert.equal(c.oneToMany.naiveSumOrderTotal, 650);
    assert.equal(c.oneToMany.inflatedBy, 400);
    assert.equal(c.oneToMany.isInflated, true);
    assert.equal(c.oneToMany.correctSumLineAmount, 250);

    const d101 = c.oneToMany.duplicatedOrderTotals.find((d) => d.order_id === 101);
    const d102 = c.oneToMany.duplicatedOrderTotals.find((d) => d.order_id === 102);
    assert.equal(d101.timesRepeated, 2);
    assert.equal(d102.timesRepeated, 3);
    assert.equal(d101.repeatedInPairs.length, 2);
    assert.equal(d102.repeatedInPairs.length, 3);

    assert.equal(c.manyToMany.fanOutPairs, 4);
    assert.equal(c.manyToMany.naiveBudgetSum, 2 * c.manyToMany.trueCampaignBudget);
    assert.equal(c.manyToMany.isCartesianPerKey, true);
    assert.ok(c.publicPairDisplayWhenWrong.every((label) => label.includes('#')));
});

test('TC-60: NOT IN with NULL yields empty set (UNKNOWN truth), NOT EXISTS keeps A and C', () => {
    const r = analyzeNotInNullTrap();
    assert.equal(r.subqueryHasNull, true);
    assert.deepEqual(r.notInKept, []);
    assert.equal(r.notInRowCount, 0);
    assert.deepEqual(r.notExistsKept, ['A', 'C']);
    assert.equal(r.notExistsRowCount, 2);

    const byVal = Object.fromEntries(r.notInTrace.map((t) => [t.value, t]));
    assert.equal(byVal.A.notInTruth, 'UNKNOWN');
    assert.equal(byVal.B.notInTruth, 'FALSE');
    assert.equal(byVal.C.notInTruth, 'UNKNOWN');
    assert.ok(r.notExistsTrace.every((t) => t.notExistsTruth === 'TRUE' || t.notExistsTruth === 'FALSE'));
});

test('TC-60: lineage only served from curated public catalog, never guessed for arbitrary SQL', () => {
    assert.ok(Object.keys(PUBLIC_LINEAGE_CATALOG).length >= 2);
    const ok = resolveLineage('tc60-public-customer-order-columns');
    assert.equal(ok.lineageUnavailable, false);
    assert.equal(ok.lineage.visibility, 'public');
    assert.equal(ok.lineage.columns.order_id[0].table, 'orders');

    for (const input of [
        'SELECT c.code, o.order_id FROM customers c LEFT JOIN orders o ON c.id = o.id',
        'unknown-fixture',
        'customers.orders.code',
        '',
        null,
        123,
    ]) {
        const res = resolveLineage(input);
        assert.equal(res.lineageUnavailable, true);
        assert.equal(res.lineage, null);
        assert.equal(res.reasonCode, 'LINEAGE_ONLY_ON_CURATED_PUBLIC_FIXTURES');
    }
});

// ---------------------------------------------------------------------------
// TC-61
// ---------------------------------------------------------------------------

test('TC-61: COUNT(*) = 3 vs COUNT(v) = 2 on [10, NULL, 10]', () => {
    assert.equal(COUNT_FIXTURE.length, 3);
    const c = countAggregates();
    assert.equal(c.countStar, 3);
    assert.equal(c.countColumn, 2);
    assert.equal(c.countDistinctNonNull, 1);
    assert.equal(countAggregates([{ v: null }, { v: null }]).countColumn, 0);
});

test('TC-61: RANK keeps ties (1,1,3), ROW_NUMBER with tie-breaker separates (1,2,3) deterministically', () => {
    const r = rankAndRowNumber(TIE_FIXTURE);
    assert.deepEqual(r.rankValues, [1, 1, 3]);
    assert.deepEqual(r.rowNumbers, [1, 2, 3]);
    assert.equal(r.hasPeerTies, true);
    assert.deepEqual(r.rows.map((row) => row.id), [1, 2, 3]);

    // Input permutation does not change RANK groups and tie-breaker stabilizes display.
    const shuffled = rankAndRowNumber([TIE_FIXTURE[2], TIE_FIXTURE[0], TIE_FIXTURE[1]]);
    assert.deepEqual(shuffled.rankValues, [1, 1, 3]);
    assert.deepEqual(shuffled.rowNumbers, [1, 2, 3]);
    assert.deepEqual(shuffled.rows.map((row) => row.id), [1, 2, 3]);

    // Honest SQL fact: tie-breaker inside RANK OVER(ORDER BY) would also break RANK ties.
    assert.deepEqual(r.rankIfTieBreakerInsideOver, [1, 2, 3]);
    assert.ok(r.explanation.includes('RANK'));
});

test('TC-61: dates 1,2,5 -> 3 rows for ROWS 2 PRECEDING but 1 row for RANGE day 3-5', () => {
    assert.deepEqual(MISSING_DATE_FIXTURE.map((r) => r.day), [1, 2, 5]);
    const w = windowFrameScenario();
    assert.equal(w.rowsAtTarget.rowCount, 3);
    assert.deepEqual(w.rowsAtTarget.daysInFrame, [1, 2, 5]);
    assert.equal(w.rangeAtTarget.rowCount, 1);
    assert.deepEqual(w.rangeAtTarget.daysInFrame, [5]);
    assert.equal(w.rangeAtTarget.rangeStartInclusive, 3);
    assert.equal(w.rangeAtTarget.rangeEndInclusive, 5);

    assert.deepEqual(w.rowsFramesPerRow.map((f) => f.rowCount), [1, 2, 3]);
    assert.equal(w.rowsFramesPerRow[0].boundaryState, 'clipped-at-start');
    assert.deepEqual(w.rangeFramesPerRow.map((f) => f.rowCount), [1, 2, 1]);

    assert.deepEqual(w.boundaryInclusiveProbeWithDay3.rangeFrame.daysInFrame, [3, 5]);
    assert.equal(w.boundaryInclusiveProbeWithDay3.includesLowerBoundaryDay3, true);

    const custom = windowFrameScenario({ targetDay: 2, precedingDays: 1, precedingRows: 1 });
    assert.equal(custom.rowsAtTarget.rowCount, 2);
    assert.equal(custom.rangeAtTarget.rowCount, 2);
});

test('TC-61: median odd/even sets and frame edges; NULL ignored, never turned into 0', () => {
    const m = medianScenario();
    assert.equal(m.odd.median, 5);
    assert.equal(m.odd.parity, 'odd-middle');
    assert.equal(m.even.median, 5);
    assert.equal(m.even.parity, 'even-mean');
    assert.equal(m.even.lowerMiddle, 2);
    assert.equal(m.even.upperMiddle, 8);
    assert.equal(m.withNullNeverZero.median, 20, 'median(10,NULL,20,30) = 20, whereas coercing NULL->0 would give 15');
    assert.equal(m.withNullNeverZero.nullsIgnored, 1);
    assert.equal(m.allNull.median, null);
    assert.equal(m.allNull.countUsed, 0);
    assert.equal(m.frameEvenBoundaryDay2.median, 15);
    assert.equal(m.frameOddAtDay5.median, 20);
    assert.equal(median([4, 1, 10, 20]).median, 7);
});

test('TC-61: three dialect traps PG17 vs MySQL 8.4 modeled explicitly', () => {
    // (a) integer division
    const pgDiv = integerDivisionModel(1, 2, 'postgresql', '/');
    const myDiv = integerDivisionModel(1, 2, 'mysql', '/');
    assert.equal(pgDiv.value, 0);
    assert.equal(pgDiv.valueString, '0');
    assert.equal(pgDiv.type, 'integer');
    assert.equal(myDiv.value, 0.5);
    assert.equal(myDiv.valueString, '0.5000');
    assert.equal(myDiv.type, 'decimal');
    assert.equal(integerDivisionModel(1, 2, 'mysql', 'DIV').value, 0);
    assert.equal(integerDivisionModel(1, 2, 'postgresql', 'DIV').supported, false);

    // (b) RANGE interval syntax per dialect
    const sqlByDialect = dialectWindowRangeSql();
    assert.ok(sqlByDialect.postgresql.frameClause.includes("INTERVAL '2' DAY PRECEDING"));
    assert.ok(sqlByDialect.mysql.frameClause.includes('INTERVAL 2 DAY PRECEDING'));
    assert.ok(!sqlByDialect.mysql.frameClause.includes("'2'"));
    assert.ok(sqlByDialect.mysql.shortHandFrameClause.includes('RANGE INTERVAL 2 DAY PRECEDING'));

    // (c) 3-valued logic & COALESCE
    const tv = threeValuedLogicScenario();
    assert.equal(tv.nullEqualsNull, 'UNKNOWN');
    assert.equal(tv.nullEqualsZero, 'UNKNOWN');
    assert.deepEqual(tv.whereABEquals.keptIds, [2]);
    assert.equal(tv.whereABEquals.keptCount, 1);
    assert.equal(tv.whereConstantUnknownKeepsZeroRows, true);
    assert.equal(tv.coalesce.nullAndLiteral, 'N/A');
    assert.equal(tv.coalesce.twoNullsStaysNull, null);
    assert.equal(sqlEquals(null, null), 'UNKNOWN');
});

test('TC-61: timezone-less timestamps are not normalized blindly and NULL is never 0', () => {
    const naive = inspectTimestampTimezone({ value: '2026-01-05 10:00:00' });
    assert.equal(naive.timezoneRequired, true);
    assert.equal(naive.unverifiedTimezone, true);
    assert.equal(naive.normalizedIso, null);

    const namedUnverified = inspectTimestampTimezone({ value: '2026-01-05 10:00:00', timezone: 'Asia/Bangkok' });
    assert.equal(namedUnverified.unverifiedTimezone, true);
    assert.equal(namedUnverified.normalizedIso, null);

    const withOffsetTz = inspectTimestampTimezone({ value: '2026-01-05 10:00:00', timezone: '+07:00' });
    assert.equal(withOffsetTz.unverifiedTimezone, false);
    assert.equal(withOffsetTz.normalizedIso, '2026-01-05T03:00:00Z');

    const inline = inspectTimestampTimezone({ value: '2026-01-05T10:00:00+07:00' });
    assert.equal(inline.normalizedIso, '2026-01-05T03:00:00Z');

    const nullTs = inspectTimestampTimezone({ value: null });
    assert.equal(nullTs.isNull, true);
    assert.equal(nullTs.normalizedIso, null);
    assert.equal(nullTs.coercedNullToZero, false);
});

// ---------------------------------------------------------------------------
// TC-62
// ---------------------------------------------------------------------------

test('TC-62: manifest comparison.mode is really bag; engine constants match comparator.py', () => {
    assert.equal(ENGINE_DEFAULT_COMPARISON.mode, 'bag');
    assert.deepEqual([...COMPARISON_MODES], ['bag', 'ordered', 'ordered_with_ties']);
    assert.equal(DECIMAL_CONTEXT_PRECISION, 4096);
    assert.equal(DEFAULT_LIMITS.max_tolerant_rows, 200);

    const sqlDir = path.join(root, 'content', 'problems', 'sql');
    const manifests = fs.readdirSync(sqlDir)
        .map((d) => path.join(sqlDir, d, 'manifest.json'))
        .filter((p) => fs.existsSync(p))
        .slice(0, 8);
    assert.ok(manifests.length >= 8);
    for (const p of manifests) {
        const m = JSON.parse(fs.readFileSync(p, 'utf8'));
        for (const d of ['postgresql', 'mysql']) {
            const cmp = m.sql.dialects[d].comparison;
            assert.equal(cmp.mode, 'bag', `${p} ${d} comparison.mode`);
            assert.equal('orderMode' in cmp, false, 'manifest must not use fake orderMode');
        }
    }
});

test('TC-62: four contract decisions (bag swap pass, ordered swap fail, drop dup fail, NULL vs empty fail) match Python', () => {
    const int2 = [{ name: 'v', type: 'integer', nullable: true }];
    const text1 = [{ name: 'name', type: 'text', nullable: true }];
    const specs = [
        {
            label: 'bag swap allowed',
            args: { expected: { columns: int2, rows: [[wInt(1)], [wInt(2)]] }, actual: { columns: int2, rows: [[wInt(2)], [wInt(1)]] }, policy: { mode: 'bag' } },
            want: { verdict: 'AC', comparisonReasonCode: 'ACCEPTED', equal: true },
        },
        {
            label: 'ordered swap rejected',
            args: { expected: { columns: int2, rows: [[wInt(1)], [wInt(2)]] }, actual: { columns: int2, rows: [[wInt(2)], [wInt(1)]] }, policy: { mode: 'ordered' } },
            want: { verdict: 'WA', comparisonReasonCode: 'RESULT_MISMATCH', mismatchCategory: 'ORDER_MISMATCH', equal: false },
        },
        {
            label: 'remove duplicate fails',
            args: { expected: { columns: int2, rows: [[wInt(1)], [wInt(2)], [wInt(2)]] }, actual: { columns: int2, rows: [[wInt(1)], [wInt(2)]] }, policy: { mode: 'bag' } },
            want: { verdict: 'WA', comparisonReasonCode: 'ROW_COUNT_MISMATCH', mismatchCategory: 'ROW_COUNT_MISMATCH', equal: false },
        },
        {
            label: 'NULL vs empty string fails',
            args: { expected: { columns: text1, rows: [[wText('Bút')], [wText(null)]] }, actual: { columns: text1, rows: [[wText('Bút')], [wText('')]] }, policy: { mode: 'bag' } },
            want: { verdict: 'WA', comparisonReasonCode: 'RESULT_MISMATCH', mismatchCategory: 'MULTISET_DIFF', equal: false },
        },
    ];

    const py = runPythonComparatorBatch(specs.map((s) => ({
        columns: s.args.expected.columns,
        comparison: s.args.policy,
        expected: s.args.expected,
        actual: s.args.actual,
    })));

    specs.forEach((s, i) => {
        const fb = buildComparisonFeedback(s.args);
        for (const [k, v] of Object.entries(s.want)) assert.equal(fb[k], v, `${s.label}: ${k}`);
        assert.equal(fb.comparisonRan, true);
        if (s.label === 'NULL vs empty string fails') assert.equal(fb.nullConfusionHint, true);
        // Cross-check full comparison decision against real Python comparator.
        assert.equal(py[i].equal, s.want.equal, `${s.label} Python equal`);
        assert.equal(py[i].comparisonReasonCode, s.want.comparisonReasonCode);
    });
});

test('TC-62: execution errors (SE/RE/TLE) are distinct from wrong table (WA)', () => {
    const int1 = [{ name: 'v', type: 'integer', nullable: true }];
    const base = { expected: { columns: int1, rows: [[wInt(1)]] }, actual: { columns: int1, rows: [[wInt(1)]] }, policy: { mode: 'bag' } };

    const se = buildComparisonFeedback({ ...base, executionError: { code: 'WORKER_INTERNAL_ERROR', verdict: 'SE' } });
    assert.equal(se.verdict, 'SE');
    assert.equal(se.comparisonRan, false);
    assert.equal(se.hasResultTable, false);
    assert.equal(se.mismatchCategory, 'EXECUTION_ERROR');

    const re = buildComparisonFeedback({ ...base, executionError: { code: 'SQL_SYNTAX_ERROR', verdict: 'RE' } });
    assert.equal(re.verdict, 'RE');
    assert.equal(re.reasonCode, 'SQL_SYNTAX_ERROR');

    const wa = buildComparisonFeedback({ ...base, actual: { columns: int1, rows: [[wInt(2)]] } });
    assert.equal(wa.verdict, 'WA');
    assert.equal(wa.comparisonRan, true);
    assert.equal(wa.hasResultTable, true);

    const ole = buildComparisonFeedback({
        ...base,
        actual: { columns: int1, rows: Array.from({ length: 5 }, (_, i) => [wInt(i)]) },
        limits: { max_rows: 3, preview_rows: 3 },
    });
    assert.equal(ole.verdict, 'OLE');
    assert.equal(ole.reasonCode, 'OUTPUT_LIMIT_EXCEEDED');
});

test('TC-62: preview.truncated only slices UI rows; full worker table still decides WA vs AC', () => {
    const cols = [{ name: 'id', type: 'integer', nullable: true }, { name: 'label', type: 'text', nullable: true }];
    const expRows = Array.from({ length: 120 }, (_, i) => [wInt(i + 1), wText(`row-${i + 1}`)]);
    // First 5 rows match preview; row 80 differs.
    const actRows = expRows.map((r, idx) => (idx === 79 ? [wInt(99999), wText('changed-beyond-preview')] : [wInt(r[0].value), wText(r[1].value)]));
    const expected = { columns: cols, rows: expRows };
    const actual = { columns: cols, rows: actRows };

    const fb = buildComparisonFeedback({ expected, actual, policy: { mode: 'bag' }, maxDisplayRows: 5, maxMismatchExamples: 2 });
    assert.equal(fb.preview.truncated, true);
    assert.equal(fb.preview.expectedRows.length, 5);
    assert.equal(fb.preview.actualRows.length, 5);
    assert.ok(fb.mismatchExamples.length <= 2);
    assert.equal(fb.verdict, 'WA');
    assert.equal(fb.comparisonReasonCode, 'RESULT_MISMATCH');

    // Full worker decision equals Python compare on full 120 rows.
    const py = runPythonComparatorBatch([{ columns: cols, comparison: { mode: 'bag' }, expected, actual }])[0];
    assert.equal(py.equal, false);
    assert.equal(py.verdict, fb.verdict);
    assert.equal(py.comparisonReasonCode, fb.comparisonReasonCode);

    // Grading only the 5-row preview would wrongly say AC -> proves worker full-table grade is preserved.
    const previewOnlyRows = { columns: cols, rows: expRows.slice(0, 5) };
    const previewOnlyActual = { columns: cols, rows: actRows.slice(0, 5) };
    const previewOnlyCmp = buildComparisonFeedback({ expected: previewOnlyRows, actual: previewOnlyActual });
    assert.equal(previewOnlyCmp.verdict, 'AC');
    assert.equal(fb.verdict, 'WA', 'truncation must not flip worker WA to AC');

    // Row-count difference beyond preview boundary still yields ROW_COUNT_MISMATCH on full table.
    const fbCount = buildComparisonFeedback({
        expected,
        actual: { columns: cols, rows: expRows.slice(0, 110) },
        maxDisplayRows: 3,
    });
    assert.equal(fbCount.preview.truncated, true);
    assert.equal(fbCount.verdict, 'WA');
    assert.equal(fbCount.comparisonReasonCode, 'ROW_COUNT_MISMATCH');
});

test('TC-62: hidden dataset feedback leaks zero secret markers across mismatch categories', () => {
    const secretMarkers = [
        'SECRET_ALPHA_9f3c71b2d4',
        'SECRET_BETA_71a0e5c892',
        '778899001122334455',
        'SECRET_LONG_CELL_ZZ9911',
    ];
    const cols = [{ name: 'code', type: 'text', nullable: true }, { name: 'val', type: 'integer', nullable: true }];
    const baseRows = [
        [wText(secretMarkers[0]), wInt(1)],
        [wText(secretMarkers[1]), wInt(2)],
        [wText('778899001122334455'), wInt(3)],
    ];
    const longSecretRows = Array.from({ length: 20 }, (_, i) => [wText(`${secretMarkers[3]}_${i}_${'q'.repeat(600)}`), wInt(i)]);
    const intCols = [{ name: 'v', type: 'integer', nullable: true }];

    const cases = [
        { label: 'hidden row count', args: { expected: { columns: cols, rows: baseRows }, actual: { columns: cols, rows: baseRows.slice(0, 2) }, policy: { mode: 'bag' }, visibility: 'hidden' } },
        { label: 'hidden multiset order', args: { expected: { columns: cols, rows: baseRows }, actual: { columns: cols, rows: [baseRows[1], baseRows[0], baseRows[2]] }, policy: { mode: 'bag' }, visibility: 'hidden' } },
        { label: 'hidden ordered mismatch', args: { expected: { columns: cols, rows: baseRows }, actual: { columns: cols, rows: [baseRows[1], baseRows[0], baseRows[2]] }, policy: { mode: 'ordered' }, visibility: 'hidden' } },
        { label: 'hidden column type compare mismatch', args: { expected: { columns: cols, rows: baseRows }, actual: { columns: cols.map((c, i) => (i === 1 ? { ...c, type: 'text' } : c)), rows: baseRows.map((r) => [r[0], wText('SECRET_HIDDEN_TYPE_CELL')]) }, policy: { mode: 'bag' }, visibility: 'hidden' } },
        { label: 'hidden long cell preview overflow', args: { expected: { columns: cols, rows: longSecretRows }, actual: { columns: cols, rows: longSecretRows.slice(1) }, policy: { mode: 'bag' }, visibility: 'hidden', limits: { max_cell_bytes: 65536, preview_cell_bytes: 32, preview_bytes: 200 } } },
        { label: 'hidden execution error', args: { expected: { columns: cols, rows: baseRows }, actual: { columns: cols, rows: baseRows }, executionError: { code: 'SQL_SYNTAX_ERROR', verdict: 'RE' }, visibility: 'hidden' } },
        { label: 'hidden int secret numeric', args: { expected: { columns: intCols, rows: [[wInt(77889900112233 % 2147483647)]] }, actual: { columns: intCols, rows: [[wInt(12345)]] }, policy: { mode: 'bag' }, visibility: 'hidden' } },
    ];
    const extraMarkers = [...secretMarkers, 'SECRET_HIDDEN_TYPE_CELL', 'SECRET_LONG_CELL_ZZ9911', String(77889900112233 % 2147483647)];

    for (const c of cases) {
        const fb = buildComparisonFeedback(c.args);
        const json = JSON.stringify(fb);
        for (const marker of extraMarkers) {
            assert.ok(!json.includes(marker), `${c.label} leaked marker ${marker}: ${json}`);
        }
        assert.equal(fb.visibility, 'hidden');
        assert.equal(fb.preview.rowsOmitted, true);
        assert.equal(fb.preview.rows, undefined);
        assert.equal('mismatchExamples' in fb, false);
        assert.ok(typeof fb.mismatchCategory === 'string' && fb.mismatchCategory.length > 0);
    }

    // Public feedback by contrast shows bounded public rows and mismatch examples.
    const pub = buildComparisonFeedback({
        expected: { columns: intCols, rows: [[wInt(1)], [wInt(2)], [wInt(3)]] },
        actual: { columns: intCols, rows: [[wInt(9)], [wInt(8)], [wInt(7)]] },
        maxDisplayRows: 2,
        maxMismatchExamples: 1,
    });
    assert.equal(pub.preview.expectedRows.length, 2);
    assert.equal(pub.mismatchExamples.length, 1);
    assert.ok(JSON.stringify(pub).includes('wInt') || JSON.stringify(pub).includes('"1"'));
});

test('TC-62: batch parity with real Python comparator (comparator.py) is 100% on 120-200 diverse cases', () => {
    const built = buildParityCases(root);
    assert.ok(built.length >= 120 && built.length <= 200, `expected 120..200 cases, got ${built.length}`);

    const slugs = new Set(built.map((b) => b.meta.slug).filter(Boolean));
    const dialects = new Set(built.map((b) => b.meta.dialect).filter(Boolean));
    assert.ok(slugs.size >= 8, `expected >= 8 real manifest slugs, got ${slugs.size}`);
    assert.deepEqual([...dialects].sort(), ['mysql', 'postgresql']);

    const payloads = built.map((b) => b.payload);
    const pyResults = runPythonComparatorBatch(payloads, { root });
    assert.equal(pyResults.length, built.length);

    const mismatches = [];
    for (let i = 0; i < built.length; i++) {
        const js = runComparisonCase(payloads[i]);
        try {
            assert.deepStrictEqual(js, pyResults[i]);
        } catch (err) {
            mismatches.push({ id: built[i].id, js, py: pyResults[i] });
        }
        if (built[i].meta.expect) {
            for (const [k, v] of Object.entries(built[i].meta.expect)) {
                const actualVal = k === 'comparisonRan' ? js.outcome === 'compare' : js[k];
                assert.deepEqual(actualVal, v, `meta expectation failed on ${built[i].id} field ${k}`);
            }
        }
    }
    assert.deepEqual(mismatches, [], `parity mismatches: ${JSON.stringify(mismatches.slice(0, 3))}`);

    // Specific edge behaviors are genuinely exercised and verified (not vacuous all-AC batch).
    const outcomes = pyResults.map((r) => r.outcome === 'compare' ? (r.equal ? 'AC' : `WA:${r.comparisonReasonCode}`) : `ERR:${r.verdict}:${r.errorCode}`);
    const uniqueOutcomes = new Set(outcomes);
    assert.ok(uniqueOutcomes.size >= 15, `expected diverse outcomes, saw ${uniqueOutcomes.size}`);
    assert.ok(outcomes.some((o) => o === 'AC'));
    assert.ok(outcomes.some((o) => o.startsWith('WA:ROW_COUNT_MISMATCH')));
    assert.ok(outcomes.some((o) => o.includes('TOLERANT_MATCHING_LIMIT')));
    assert.ok(outcomes.some((o) => o.includes('OUTPUT_LIMIT_EXCEEDED') || o.includes('OUTPUT_LIMIT')));
});

test('opt-in Docker orchestration module is import-safe and exposes callable audit function', () => {
    assert.equal(typeof runDockerSlotProbes, 'function');
});
