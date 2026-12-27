/**
 * Phase 62 SQL comparison UI + Phase 63 SQL curriculum cross-check tests.
 * Runs live checks once via runAudit() and verifies the committed canonical evidence matches.
 * Never reads checklist directories or VCS metadata; 0 skipped tests; wall budget < 120s.
 */

import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

import {
    DEFAULT_ROOT,
    EVIDENCE_FILENAME,
    runAudit,
    serializeCanonicalJson,
    canonicalize,
} from '../../infra/release/sql-comparison-62-63-audit.mjs';
import {
    buildSqlComparisonExplanation,
    buildDialectProfile,
    createDialectDraftState,
    updateDraftBuffer,
    switchDraftDialect,
} from '../../apps/web/src/domain/sql-learning/comparison-explanation.mjs';

const root = DEFAULT_ROOT;
const evidencePath = path.join(root, 'infra', 'release', EVIDENCE_FILENAME);
const startedWallMs = Date.now();
let liveEvidence = null;

before(async () => {
    try {
        liveEvidence = await runAudit({ root });
    } finally {
        const check = spawnSync('docker', ['ps', '-aq', '--filter', 'name=codenavi-sql63-'], { encoding: 'utf8', timeout: 15_000, windowsHide: true });
        if (check.status === 0) {
            assert.equal(String(check.stdout || '').trim(), '', 'no disposable sql63 container may remain after audit');
        }
    }
}, { timeout: 100_000 });

test('pure domain and component modules obey browser-safety and layout boundaries', () => {
    const domainFile = path.join(root, 'apps', 'web', 'src', 'domain', 'sql-learning', 'comparison-explanation.mjs');
    const compFile = path.join(root, 'apps', 'web', 'src', 'components', 'sql-comparison.mjs');
    const domainSrc = fs.readFileSync(domainFile, 'utf8');
    const compSrc = fs.readFileSync(compFile, 'utf8');
    assert.equal(domainSrc.includes('\r'), false, 'domain file must be LF only');
    assert.equal(compSrc.includes('\r'), false, 'component file must be LF only');
    for (const src of [domainSrc, compSrc]) {
        assert.doesNotMatch(src, /from\s+['"]node:/);
        assert.doesNotMatch(src, /\bprocess\.env\b/);
        assert.doesNotMatch(src, /\beval\s*\(|\bnew Function\b/);
        assert.doesNotMatch(src, /features[\\/]/);
    }
    assert.doesNotMatch(domainSrc, /(?<![\w-])document\s*[.[]|(?<![\w-])window\s*[.[]/);
    assert.doesNotMatch(domainSrc, /\bfetch\s*\(/);
    assert.match(compSrc, /textContent/);
    assert.equal(/innerHTML\s*=/.test(compSrc), false, 'component must not inject HTML via innerHTML');
});

test('domain mismatch explanation and draft model invariants on targeted unit fixtures', () => {
    const profilePg = buildDialectProfile('postgres', { mode: 'ordered' });
    const profileMy = buildDialectProfile('mysql', { mode: 'bag' });
    assert.equal(profilePg.id, 'postgres');
    assert.equal(profilePg.manifestDialect, 'postgresql');
    assert.equal(profilePg.collationRules.slotDatabaseCollation, 'en_US.utf8');
    assert.equal(profileMy.id, 'mysql');
    assert.equal(profileMy.collationRules.slotDatabaseCollation, 'utf8mb4_0900_bin');
    assert.equal(profilePg.decimalRules.contextPrecision, 4096);
    assert.equal(profilePg.orderRules.mode, 'ordered');

    let st = createDialectDraftState({ lessonId: '23', supportedDialects: ['postgresql', 'mysql'], initialDrafts: { postgresql: 'SELECT 1' } });
    st = updateDraftBuffer(st, { text: 'SELECT 12345', selectionStart: 7, selectionEnd: 10 });
    st = switchDraftDialect(st, 'mysql');
    st = updateDraftBuffer(st, { text: 'SELECT 9', selectionStart: 8, selectionEnd: 8 });
    st = switchDraftDialect(st, 'postgresql');
    assert.equal(st.buffers.postgresql.text, 'SELECT 12345');
    assert.equal(st.buffers.postgresql.selectionStart, 7);
    assert.equal(st.buffers.postgresql.selectionEnd, 10);
    assert.equal(st.buffers.mysql.text, 'SELECT 9');
    assert.equal(st.implicitExecutions, 0);

    const rejected = switchDraftDialect(st, 'mysql_extra');
    assert.equal(rejected.activeDialect, 'postgresql');
    assert.equal(rejected.lastError, 'DIALECT_NOT_SUPPORTED_BY_LESSON');

    const singleSupported = createDialectDraftState({ lessonId: 'pg-only', supportedDialects: ['postgresql'] });
    const badSwitch = switchDraftDialect(singleSupported, 'mysql');
    assert.equal(badSwitch.activeDialect, 'postgresql');
    assert.deepEqual(badSwitch.supportedDialects, ['postgresql']);
});

test('live audit matches committed canonical evidence summary and bytes (LF-normalized)', () => {
    assert.ok(liveEvidence, 'live audit completed');
    const committedText = fs.readFileSync(evidencePath, 'utf8').replaceAll('\r\n', '\n');
    const committed = JSON.parse(committedText);
    assert.deepEqual(liveEvidence.summary, committed.summary, 'live summary must match committed summary');
    assert.deepEqual(canonicalize(liveEvidence), canonicalize(committed), 'full canonical evidence must match committed evidence');
    assert.equal(serializeCanonicalJson(committed), serializeCanonicalJson(liveEvidence));
    assert.equal(/[A-Za-z]:[\\/]Users[\\/]/.test(committedText), false, 'no absolute host home paths in evidence');
    assert.equal(/codenavi-sql63-[0-9a-f]{16}/.test(committedText), false, 'no random container names in evidence');
});

test('P62 comparator parity, dual-profile DOM reason agreement, privacy and keyboard pass', () => {
    const s = liveEvidence.summary;
    assert.equal(s.p62ComparatorParityMatched, s.p62ComparatorParityTotal);
    assert.equal(s.p62ComparatorParityTotal, 40);
    assert.equal(s.p62PublicSummaryInputVerified, true);
    assert.equal(s.p62DomReasonChecksMatched, s.p62DomReasonChecksTotal);
    assert.equal(s.p62DomReasonChecksTotal, 20);
    assert.deepEqual(liveEvidence.phase62.browser.domReasonChecks.profilesTested, ['postgres', 'mysql']);
    assert.equal(s.p62HiddenCanaryLeaksFound, 0);
    assert.equal(s.p62HiddenComparatorRejectedBothProfiles, true);
    assert.equal(s.p62KeyboardChecksPassed, s.p62KeyboardChecksTotal);
    assert.equal(liveEvidence.phase62.browser.listeningSocketsOpened, 0);
    assert.equal(liveEvidence.phase62.browser.port8888Used, false);
    assert.equal(liveEvidence.phase62.browser.externalRequests, 0);
    assert.equal(liveEvidence.phase62.browser.unexpectedRequests, 0);
    assert.equal(liveEvidence.phase62.browser.pageErrors, 0);
    assert.equal(liveEvidence.phase62.browser.privacy.privateRowIndexAttributes, 0);

    const byKey = new Map();
    for (const r of liveEvidence.phase62.comparatorParity.scenarioResults) {
        if (!byKey.has(r.scenarioKey)) byKey.set(r.scenarioKey, []);
        byKey.get(r.scenarioKey).push(r);
    }
    const expectBoth = (key, compCode, primaryReason) => {
        const pair = byKey.get(key);
        assert.equal(pair.length, 2, `${key} must run on both profiles`);
        for (const r of pair) {
            assert.equal(r.agreesWithPythonComparator, true, `${r.id} agrees with Python`);
            if (compCode !== null) assert.equal(r.comparisonReasonCode, compCode, `${r.id} comparisonReasonCode`);
            if (primaryReason) assert.equal(r.primaryReasonCode, primaryReason, `${r.id} primaryReasonCode`);
        }
    };
    expectBoth('row-missing-duplicate', 'ROW_COUNT_MISMATCH', 'ROW_COUNT_MISMATCH');
    expectBoth('row-extra-duplicate', 'ROW_COUNT_MISMATCH', 'ROW_COUNT_MISMATCH');
    expectBoth('wrong-cell-value-bag', 'RESULT_MISMATCH', 'WRONG_VALUE');
    expectBoth('decimal-scale-equivalent', 'ACCEPTED', 'ACCEPTED');
    expectBoth('decimal-rounding-difference', 'RESULT_MISMATCH', 'DECIMAL_ROUNDING_MISMATCH');
    expectBoth('float-tolerance-within', 'ACCEPTED', 'ACCEPTED');
    expectBoth('float-beyond-tolerance', 'RESULT_MISMATCH', 'DECIMAL_ROUNDING_MISMATCH');
    expectBoth('null-vs-empty-string', 'RESULT_MISMATCH', 'NULL_CONFUSION');
    expectBoth('null-vs-zero', 'RESULT_MISMATCH', 'NULL_CONFUSION');
    expectBoth('case-collation-difference', 'RESULT_MISMATCH', 'CASE_COLLATION_MISMATCH');
    expectBoth('bag-order-swapped', 'ACCEPTED', 'ACCEPTED');
    expectBoth('ordered-order-swapped', 'RESULT_MISMATCH', 'ORDER_MISMATCH');
    expectBoth('ordered-ties-inner-swap-ok', 'ACCEPTED', 'ACCEPTED');
    expectBoth('column-count-mismatch', 'COLUMN_COUNT_MISMATCH', 'COLUMN_COUNT_MISMATCH');
    expectBoth('column-type-mismatch-table', 'COLUMN_TYPE_MISMATCH', 'COLUMN_TYPE_MISMATCH');
    expectBoth('column-name-mismatch', 'COLUMN_NAME_MISMATCH', 'COLUMN_NAME_MISMATCH');
    expectBoth('match-columns-by-name-ok', 'ACCEPTED', 'ACCEPTED');
    expectBoth('hidden-rows-withheld', 'RESULT_MISMATCH', 'RESULT_MISMATCH');

    for (const p of ['postgres', 'mysql']) {
        const errRow = byKey.get('execution-error-re').find((r) => r.dialectProfile === p);
        assert.equal(errRow.mismatchCategory, 'EXECUTION_ERROR');
        assert.equal(errRow.verdict, 'RE');
    }
});

test('P63 five topic classes executed on real PG 17 with non-trivial invariants verified', () => {
    const topics = liveEvidence.phase63.fiveTopicClasses;
    assert.equal(topics.total, 5);
    assert.equal(topics.passed, 5);
    assert.equal(liveEvidence.engines.postgresqlServerExecution, 'RUN_PASS');
    assert.match(liveEvidence.engines.postgresqlServerVersionShort, /^17\./);

    const agg = topics.topics.aggregate;
    assert.equal(agg.trueRevenueTotal, '330.00');
    assert.equal(agg.correctRevenueStore1, '250.00');
    assert.equal(agg.fanOutRevenueStore1, '650.00');
    assert.equal(agg.inflatedByStore1, '400.00');
    assert.equal(agg.fanOutDoubleCountCaught, true);
    assert.equal(agg.comparatorWrongRejected, true);

    const cte = topics.topics.recursiveCte;
    assert.equal(cte.boundedNodeCount, 6);
    assert.equal(cte.boundedDepthSum, 8);
    assert.equal(cte.unboundedByOneLevelNodeCount, 8);
    assert.equal(cte.exactPathCountMatch, true);

    const ds = topics.topics.dateSeries;
    assert.equal(ds.seriesRowCount, 7);
    assert.equal(ds.distinctSeriesDates, 7);
    assert.equal(ds.missingCalendarDatesFilled.length, 4);
    assert.equal(ds.nullRevenueRowsOnMissingDates, 4);
    assert.equal(ds.allExpectedDatesPresent, true);
    assert.equal(ds.plainQueryRowCount, 3);

    const sp = topics.topics.sparseData;
    assert.equal(sp.sparseNullCellsPreserved, 2);
    assert.equal(sp.sparseNullCellsAfterZeroFill, 0);
    assert.equal(sp.zeroCellsIntroducedByCoalesce, 2);
    assert.equal(sp.nullVsZeroDistinguished, true);

    const tx = topics.topics.transactionReconciliation;
    assert.equal(tx.rollbackSumConserved, true);
    assert.equal(tx.idempotentReplayConserved, true);
    assert.equal(tx.afterRollbackTotalBalance, '1500.00');
    assert.equal(tx.afterFirstIdempotentApplyTotal, '1350.00');
    assert.equal(tx.afterSecondIdempotentApplyTotal, '1350.00');
    assert.equal(tx.finalReconRows, 1);
});

test('P63 draft switch (pure model + Chromium keyboard select) and 32-lesson availability cross-check', () => {
    const dm = liveEvidence.phase63.draftModelPureChecks;
    assert.equal(dm.lessonsChecked, 32);
    assert.equal(dm.roundTripTextPreserved, 32);
    assert.equal(dm.selectionPreservedCount, 32);
    assert.equal(dm.unsupportedRejectedCount, 32);
    assert.equal(dm.implicitExecutionsSum, 0);
    assert.equal(liveEvidence.summary.draftSwitchDomPass, true);
    assert.equal(liveEvidence.phase63.draftDialectSwitchDom.implicitExecutionsAfterSwitchBack, 0);
    assert.equal(liveEvidence.phase63.dialectAvailabilityCrossCheck.lessonsChecked, 32);
});

test('P63 item 2 full curriculum mapping: 32/32 correct passed, 32/32 wrong rejected by comparator, MySQL server & G6 NOT_RUN honest', () => {
    const cc = liveEvidence.phase63.curriculumCrossCheck;
    assert.equal(cc.lessonsTotal, 32);
    assert.equal(cc.correctPassed, 32);
    assert.equal(cc.wrongRejectedByComparator, 32);
    assert.equal(cc.correctDatasetACAcrossCurriculum, cc.datasetsTotalAcrossCurriculum);
    assert.equal(cc.readmesStillDraft, 32);
    assert.equal(liveEvidence.engines.mysqlServerExecution, 'NOT_RUN');
    assert.equal(liveEvidence.engines.mysqlServerContainerStarted, false);
    assert.equal(liveEvidence.engines.g6Certification, 'NOT_RUN');
    assert.equal(liveEvidence.summary.leftoverDisposableContainers, 0);

    const levels = new Set();
    for (const lesson of cc.lessons) {
        assert.ok(lesson.levelId, `levelId present for ${lesson.slug}`);
        levels.add(lesson.levelId);
        assert.equal(lesson.dialectExecuted, 'postgresql');
        assert.equal(lesson.correctPassed, true);
        assert.equal(lesson.wrongRejectedByComparator, true);
        assert.ok(lesson.misconceptionCode && lesson.misconceptionExplanationVi.length > 20);
        assert.equal(typeof lesson.engineDifferenceReason, 'string');
        assert.ok(lesson.engineDifferenceReason.length > 10);
        if (lesson.engineDifference !== null) assert.equal(typeof lesson.engineDifference.summaryVi, 'string');
        assert.ok(Array.isArray(lesson.supportedDialectsPerManifest));
    }
    assert.equal(levels.size, 32);
    // Manifest mutant outcome cross-check documented honestly (TC-63 PG distribution).
    assert.equal(cc.manifestMutantPgJobVerdictCounts.WA, 30);
});

test('test file wall time stays below 120s budget', () => {
    assert.ok(Date.now() - startedWallMs < 120_000, `wall time ${Date.now() - startedWallMs}ms must be < 120000ms`);
});
