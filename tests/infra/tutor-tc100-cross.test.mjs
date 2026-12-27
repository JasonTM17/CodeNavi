import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

import { runAudit, EVIDENCE_REL } from '../../infra/release/tutor-tc100-cross-audit.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

test('TC-100 cross-runtime: mid-turn source revoke then provider cut -> 0 leak, static hint fallback, 4-subject HTTP Run/Submit AC', { timeout: 110000 }, async () => {
    const live = await runAudit();
    const committed = JSON.parse(readFileSync(resolve(ROOT, EVIDENCE_REL), 'utf8').replace(/\r\n/g, '\n'));
    assert.deepStrictEqual(live, committed, 'deterministic canonical evidence matches committed JSON');

    const py = live.summary.pythonPartA;
    assert.equal(py.offlineInterleavingsAllPassed, true);
    assert.deepStrictEqual(py.interleavings.map((x) => x.pauseKind), ['onPauseBeforePrompt', 'onPauseBeforeClient']);
    for (const inter of py.interleavings) {
        assert.equal(inter.warmCacheHadCanaryAndSourceS, true);
        assert.equal(inter.epochBefore, 1);
        assert.equal(inter.epochAfter, 2);
        assert.equal(inter.tombstoneRecorded, true);
        assert.equal(inter.revokedCacheEntries, 4);
        assert.equal(inter.providerCut, true);
        assert.equal(inter.drillStatus, 'static_hint');
        assert.equal(inter.drillOrigin, 'author_fallback');
        assert.equal(inter.leakOccurrencesClientSurfaces, 0);
        assert.equal(inter.modelCallsAfterCutInDrillTurn, 0);
        assert.equal(inter.providerCallsAfterCutField, 0);
        assert.equal(inter.modelCallsAfterCutAcross4Pillars, 0);
        assert.equal(inter.allFourStaticFallbackClean, true);
        assert.equal(inter.freshOrchestratorNoSourceSAllFour, true);
        assert.equal(inter.learningFlowModelBaseline.runOk, 20);
        assert.equal(inter.learningFlowModelBaseline.submitOk, 20);
    }
    assert.equal(py.testTc100StdlibSuite.exitCode, 0);
    assert.equal(py.testTc100StdlibSuite.testsRun, 15);
    assert.equal(py.testTc100StdlibSuite.skipped, 0);
    assert.equal(py.testTc100StdlibSuite.ok, true);

    const httpPart = live.summary.crossRuntimeHttpPartB;
    assert.equal(httpPart.nodeCreateAppBuiltinTutorRouteCount, 0);
    assert.equal(httpPart.tutorHttpWrapperExplicitlyTestOnly, true);
    assert.equal(httpPart.preCutAllFourAiHintsViaWrapper, true);
    const mid = httpPart.midTurnInFlight;
    assert.equal(mid.modelHttpRequestHeldAtRevokeMoment, true);
    assert.equal(mid.revokeCompletedWhileHeld, true);
    assert.equal(mid.stubReleasedHeldResponseStatus, 503);
    assert.equal(mid.revocationEpochAfter, 2);
    assert.equal(mid.nodeGateObservedRevocation, true);
    assert.equal(mid.midTurnTutorResponseCleanStatic, true);
    assert.equal(mid.providerCallsAfterCutField, 0);
    assert.equal(mid.modelCallsFrozenAfterCut, true);
    assert.equal(mid.stubNewCallsArrivingAfterCut, 0);
    assert.equal(mid.postCutTutorHintsCleanAllFour, true);
    assert.equal(mid.freshOrchestratorRetrievalCleanAllFour, true);

    assert.deepStrictEqual(Object.keys(httpPart.subjects).sort(), ['algorithm', 'patterns', 'sql', 'system-design']);
    for (const sub of Object.values(httpPart.subjects)) {
        assert.equal(sub.run.admissionStatus, 202);
        assert.equal(sub.run.verdict, 'AC');
        assert.equal(sub.run.lifecycle, 'finished');
        assert.equal(sub.run.duplicateSameRecordId, true);
        assert.equal(sub.submit.admissionStatus, 202);
        assert.equal(sub.submit.verdict, 'AC');
        assert.equal(sub.submit.lifecycle, 'finished');
        assert.equal(sub.submit.duplicateSameRecordId, true);
        assert.equal(sub.historyTotalAfterDuplicatePosts, 2);
        assert.equal(sub.historyItemsReturned, 2);
    }
    assert.equal(httpPart.allEightRunSubmitAc, true);
    assert.equal(httpPart.realHttpFlowsCompletedCount, 8);

    const b = live.summary.boundaries;
    assert.equal(b.simulatedModelOnly, true);
    assert.equal(b.realLlmProviderNotRun, 'NOT_RUN');
    assert.equal(b.productionSevenDayObservation, 'NOT_RUN');
    assert.equal(b.ownerSignOff, 'PENDING_HUMAN');
    assert.equal(b.springLiveServer, 'NOT_RUN');
    assert.equal(b.g6Certification, 'NOT_RUN');
    assert.equal(b.dockerUsed, false);
    assert.equal(b.port8888Used, false);
});
