import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

import { runAudit, EVIDENCE_REL } from '../../infra/release/learning-race-phase06-audit.mjs';
import { createCurrentIntentModel, INTENT_REASONS } from '../../apps/web/src/domain/current-intent-navigation.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

test('Phase 06: current-intent model binds context/seq, stores each server result once and guards stale navigation', () => {
    const model = createCurrentIntentModel();
    const contextA = { problemId: 11, mode: 'stdin_stdout', revisionId: 'rev-a' };
    const contextB = { problemId: 22, mode: 'sql_query', revisionId: 'rev-b' };

    const bindA = model.bindIntent(contextA);
    assert.equal(bindA.intentSeq, 1);
    assert.equal(bindA.visibleScore, null);
    assert.equal(model.getCurrentIntent().intentSeq, 1);

    const bindB = model.bindIntent(contextB);
    assert.equal(bindB.intentSeq, 2);
    assert.equal(bindB.visibleScore, null, 'switching to B never hydrates A score');
    assert.equal(bindB.scoreHydratedFromStore, false);

    const bApplied = model.applyServerResult({
        source: 'server',
        ...contextB,
        recordId: 'rec-b',
        intentSeq: 2,
        stars: 2,
        score: 2,
    });
    assert.equal(bApplied.status, INTENT_REASONS.APPLIED_CURRENT);
    assert.equal(bApplied.appliedToStore, true);
    assert.equal(bApplied.visibleScoreUpdated, true);
    assert.equal(bApplied.visibleScore.problemId, 22);
    assert.equal(bApplied.visibleScore.stars, 2);

    const aLate = model.applyServerResult({
        source: 'server',
        ...contextA,
        recordId: 'rec-a',
        intentSeq: 1,
        stars: 3,
        score: 3,
    });
    assert.equal(aLate.status, INTENT_REASONS.STORED_ONLY);
    assert.equal(aLate.appliedToStore, true);
    assert.equal(aLate.matchedCurrentIntent, false);
    assert.equal(aLate.intentSeqMatchesCurrent, false);
    assert.equal(aLate.visibleScoreUpdated, false);
    assert.equal(aLate.visibleScore.problemId, 22);
    assert.equal(aLate.visibleScore.stars, 2);
    assert.equal(aLate.storeEntry.problemId, 11);
    assert.equal(aLate.storeEntry.stars, 3);
    assert.equal(aLate.storeEntry.appliedCount, 1);
    assert.equal(model.getCurrentIntent().problemId, 22);
    assert.equal(model.getVisibleScore().problemId, 22);

    const aDuplicate = model.applyServerResult({
        source: 'server',
        ...contextA,
        recordId: 'rec-a',
        intentSeq: 1,
        stars: 1,
        score: 1,
    });
    assert.equal(aDuplicate.status, INTENT_REASONS.DUPLICATE_RESULT);
    assert.equal(aDuplicate.appliedToStore, false);
    assert.equal(aDuplicate.duplicate, true);
    assert.equal(model.getScore(11, 'stdin_stdout', 'rev-a').appliedCount, 1);
    assert.equal(model.getScore(11, 'stdin_stdout', 'rev-a').stars, 3);
    assert.equal(model.getVisibleScore().problemId, 22);

    const staleNav = model.requestNavigate({ to: '/codenavi/problems/11', intentSeq: 1 });
    assert.equal(staleNav.allowed, false);
    assert.equal(staleNav.reason, INTENT_REASONS.STALE_INTENT);
    assert.equal(model.getCurrentIntent().intentSeq, 2);

    const currentNav = model.requestNavigate({ to: '/codenavi/problems/11', intentSeq: 2 });
    assert.equal(currentNav.allowed, true);
    assert.equal(currentNav.reason, INTENT_REASONS.NAVIGATED);
    assert.equal(currentNav.navigationCount, 1);

    const futureNav = model.requestNavigate({ to: '/codenavi/problems/11', intentSeq: 9 });
    assert.equal(futureNav.allowed, false);
    assert.equal(futureNav.reason, INTENT_REASONS.INTENT_NOT_CURRENT);

    const backToA = model.bindIntent(contextA);
    assert.equal(backToA.intentSeq, 3);
    assert.equal(backToA.scoreHydratedFromStore, true);
    assert.equal(backToA.visibleScore.problemId, 11);
    assert.equal(backToA.visibleScore.stars, 3);

    const snapshot = model.snapshot();
    assert.equal(snapshot.storedScores.length, 2);
    assert.deepEqual(
        snapshot.storedScores.map((entry) => [entry.problemId, entry.appliedCount]),
        [
            [11, 1],
            [22, 1],
        ],
    );
    assert.equal(snapshot.navigationLog.filter((entry) => entry.allowed === true).length, 1);
});

test('Phase 06: current-intent model rejects client-optimistic and malformed inputs; out-of-order store writes stay stale', () => {
    const model = createCurrentIntentModel();
    const context = { problemId: 33, mode: 'system_design', revisionId: 'rev-33' };

    assert.throws(
        () => model.applyServerResult({ ...context, recordId: 'r1', source: 'client', stars: 3 }),
        (error) => error?.code === INTENT_REASONS.NON_SERVER_RESULT,
    );
    assert.throws(
        () => model.bindIntent({ problemId: 0, mode: 'stdin_stdout', revisionId: 'rev' }),
        (error) => error?.code === INTENT_REASONS.INVALID_CONTEXT,
    );
    assert.throws(
        () => model.applyServerResult({ ...context, recordId: 'r1', stars: 4 }),
        (error) => error?.code === INTENT_REASONS.INVALID_RESULT,
    );
    assert.throws(
        () => model.requestNavigate({ to: '/codenavi/problems/1', intentSeq: 0 }),
        (error) => error?.code === INTENT_REASONS.INVALID_NAVIGATION,
    );
    const noIntentNav = model.requestNavigate({ to: '/codenavi/problems/1', intentSeq: 1 });
    assert.equal(noIntentNav.allowed, false);
    assert.equal(noIntentNav.reason, INTENT_REASONS.NO_CURRENT_INTENT);

    model.bindIntent(context);
    model.bindIntent({ problemId: 44, mode: 'sql_query', revisionId: 'rev-44' });
    model.bindIntent(context);
    const first = model.applyServerResult({ source: 'server', ...context, recordId: 'r-new', intentSeq: 3, stars: 3 });
    assert.equal(first.appliedToStore, true);
    const stale = model.applyServerResult({ source: 'server', ...context, recordId: 'r-old', intentSeq: 1, stars: 1 });
    assert.equal(stale.status, INTENT_REASONS.STALE_RESULT);
    assert.equal(stale.appliedToStore, false);
    assert.equal(stale.stale, true);
    assert.equal(model.getScore(33, 'system_design', 'rev-33').stars, 3);
    assert.equal(model.getScore(33, 'system_design', 'rev-33').appliedCount, 1);
});

test('Phase 06: TC-06 four-subject HTTP race, Chromium current-intent DOM harness and 06H authoring lifecycle reconcile', { timeout: 110000 }, async () => {
    const live = await runAudit();
    const committed = JSON.parse(readFileSync(resolve(ROOT, EVIDENCE_REL), 'utf8').replace(/\r\n/g, '\n'));
    assert.deepEqual(live.summary, committed.summary, 'deterministic canonical evidence matches committed JSON');

    const s = live.summary;
    const race = s.tc06ServerRace;
    assert.equal(race.subjectsRun, 4);
    assert.equal(race.allSubjectsPassed, true);
    assert.deepEqual(Object.keys(race.subjects).sort(), ['algorithm', 'patterns', 'sql', 'system-design']);
    assert.deepEqual(
        race.subjects.algorithm.logicalOrder,
        { aAdmitted: 1, bAdmitted: 2, bResultStored: 3, bDetailRead: 4, aResultStored: 5, aDetailRead: 6 },
    );
    for (const subject of Object.values(race.subjects)) {
        assert.equal(subject.bFinishedBeforeALateResult, true, `${subject.subject} B finished before A`);
        assert.ok(subject.logicalOrder.bResultStored < subject.logicalOrder.aResultStored);
        assert.equal(subject.admissionStatusA, 202);
        assert.equal(subject.admissionStatusB, 202);
        assert.equal(subject.recordIdsDistinct, true);
        assert.equal(subject.aBeforeFinish.lifecycle, 'queued');
        assert.equal(subject.aBeforeFinish.sequence, 0);
        assert.equal(subject.bDetailBeforeA.verdict, 'AC');
        assert.equal(subject.bDetailBeforeA.revisionMatchesB, true);
        assert.equal(subject.bDetailBeforeA.sourceMatchesB, true);
        assert.equal(subject.aAfterFinish.verdict, 'AC');
        assert.equal(subject.aAfterFinish.revisionMatchesA, true);
        assert.equal(subject.aAfterFinish.sequenceAfter, 3);
        assert.equal(subject.aAfterFinish.sequenceDelta, 3);
        assert.equal(subject.aAfterFinish.generation, 1);
        assert.equal(subject.bDetailAfterA.problemId, subject.problemB);
        assert.equal(subject.bDetailAfterA.revisionMatchesB, true);
        assert.equal(subject.bDetailAfterA.sourceMatchesB, true);
        assert.equal(subject.bRecordUnchangedAfterALate, true);
        assert.equal(subject.bHistoryUnchangedAfterALate, true);
        assert.equal(subject.aHistory.countBeforeFinish, 1);
        assert.equal(subject.aHistory.countAfterFinish, 1);
        assert.equal(subject.aHistory.countAfterRepeatedReads, 1);
        assert.equal(subject.aHistory.countAfterIdempotentReplay, 1);
        assert.equal(subject.aHistory.singleRecordIdAfterFinish, true);
        assert.equal(subject.aHistory.finalizedOnce, true);
        assert.equal(subject.bHistory.countBeforeA, 1);
        assert.equal(subject.bHistory.countAfterA, 1);
        assert.equal(subject.bHistory.singleRecordIdAfterA, true);
        assert.deepEqual(subject.recordRowCounts, { a: 1, b: 1 });
        assert.equal(subject.combinedHistory.distinctRecordIds, true);
        assert.equal(subject.combinedHistory.containsA, true);
        assert.equal(subject.combinedHistory.containsB, true);
        assert.equal(subject.repeatedReadsStable, true);
        assert.equal(subject.idempotentReplay.status, 202);
        assert.equal(subject.idempotentReplay.sameRecordId, true);
        assert.equal(subject.aUpdatedOwnHistoryOnce, true);
        assert.equal(subject.bNotOverwrittenByALateResult, true);
    }
    assert.deepEqual(
        Object.fromEntries(Object.entries(race.subjects).map(([key, value]) => [key, [value.problemA, value.problemB]])),
        { algorithm: [1, 2], patterns: [53, 54], sql: [22, 23], 'system-design': [41, 42] },
    );

    const model = s.currentIntentModel;
    assert.equal(model.aLateResult.status, 'STORED_ONLY');
    assert.equal(model.aLateResult.appliedToStore, true);
    assert.equal(model.aLateResult.matchedCurrentIntent, false);
    assert.equal(model.aLateResult.visibleScoreUpdated, false);
    assert.equal(model.aLateResult.storeAppliedCount, 1);
    assert.equal(model.aLateResult.visibleProblemId, 202);
    assert.equal(model.aLateResult.visibleStars, 2);
    assert.equal(model.aLateDuplicate.appliedToStore, false);
    assert.equal(model.aLateDuplicate.storeAppliedCountAfter, 1);
    assert.equal(model.staleNavigationRejected, true);
    assert.equal(model.currentIntentNavigation.allowed, true);
    assert.equal(model.aLateNeverOverwroteVisibleB, true);
    assert.equal(model.duplicateLateResultNotReapplied, true);

    const dom = s.currentIntentDomHarness;
    assert.equal(dom.listenedSocketCount, 0);
    assert.equal(dom.moduleServedFromVirtualOrigin, true);
    assert.equal(dom.pageErrorCount, 0);
    assert.equal(dom.blockedExternalRequestCount, 0);
    assert.equal(dom.aRequestHeldWhileBSwitched, true);
    assert.equal(dom.bFinishedBeforeALateResult, true);
    assert.deepEqual(dom.bScoreDom, {
        problemId: 202,
        mode: 'sql_query',
        revisionId: 'tc06-intent-rev-b',
        scoreText: '2★ / 2',
        scoreProblemId: '202',
        intentSeqText: '2',
        pathname: '/harness.html',
    });
    assert.equal(dom.aLateOutcome.status, 'STORED_ONLY');
    assert.equal(dom.aLateOutcome.visibleScoreUpdated, false);
    assert.equal(dom.aLateOutcome.storeEntryProblemId, 101);
    assert.equal(dom.aLateOutcome.storeEntryStars, 3);
    assert.equal(dom.aLateOutcome.storeEntryAppliedCount, 1);
    assert.equal(dom.aLateOutcome.currentIntentProblemId, 202);
    assert.equal(dom.domUnchangedAfterALate, true);
    assert.equal(dom.domAfterALate.problemId, 202);
    assert.equal(dom.domAfterALate.scoreText, '2★ / 2');
    assert.equal(dom.staleNavigation.allowed, false);
    assert.equal(dom.staleNavigation.reason, 'STALE_INTENT');
    assert.equal(dom.staleNavigation.domUnchanged, true);
    assert.equal(dom.explicitCurrentIntentNavigation.allowed, true);
    assert.equal(dom.explicitCurrentIntentNavigation.reason, 'NAVIGATED');
    assert.equal(dom.explicitCurrentIntentNavigation.navigationCount, 1);
    assert.equal(dom.explicitCurrentIntentNavigation.domNavLogCount, 1);
    assert.equal(dom.storedScoreCount, 2);
    assert.deepEqual(dom.storedScoreAppliedCounts, { a: 1, b: 1 });
    assert.equal(dom.aLateNeverOverwroteBDisplayedScore, true);
    assert.equal(dom.aLateNeverNavigatedAwayFromB, true);

    const h06 = s.authoringLifecycle06h;
    assert.equal(h06.lifecycleSupport.totalRouteCatalogEndpoints, 62);
    assert.equal(h06.lifecycleSupport.authoringRouteCount, 11);
    assert.equal(h06.lifecycleSupport.reviewOrApproveRoutePresent, false);
    assert.equal(h06.lifecycleSupport.reportOrIssueRoutePresent, false);
    assert.equal(h06.lifecycleSupport.expectedVersionBodySupported, false);
    assert.equal(h06.draft.createStatus, 201);
    assert.equal(h06.draft.initialStatus, 'draft');
    assert.equal(h06.draft.guestCatalogTotalBeforePublish, 0);
    assert.equal(h06.draft.guestCatalogContainsDraft, false);
    assert.equal(h06.draft.guestDetailBeforePublishStatus, 404);
    assert.equal(h06.draft.guestDetailBeforePublishCode, 'PROBLEM_NOT_FOUND');
    assert.equal(h06.reviewApprove.supported, false);
    assert.equal(h06.reviewApprove.probeStatus, 404);
    assert.equal(h06.reviewApprove.probeCode, 'ROUTE_NOT_FOUND');
    assert.equal(h06.validation.status, 200);
    assert.equal(h06.validation.resultingStatus, 'validated');
    assert.deepEqual(h06.validation.runtimes, ['python']);
    assert.equal(h06.publish.status, 200);
    assert.equal(h06.publish.resultingStatus, 'published');
    assert.equal(h06.publish.guestCatalogTotalAfterPublish, 1);
    assert.equal(h06.publish.guestCatalogRevisionMatchesRev1, true);
    assert.equal(h06.publish.guestCatalogTitleIsRev1Title, true);
    assert.equal(h06.errorReportReceipt.supported, false);
    assert.equal(h06.errorReportReceipt.reportRoutePresent, false);
    assert.equal(h06.errorReportReceipt.probeStatus, 404);
    assert.equal(h06.errorReportReceipt.probeCode, 'ROUTE_NOT_FOUND');
    assert.equal(h06.oldSubmission.admissionStatus, 202);
    assert.equal(h06.oldSubmission.verdict, 'AC');
    assert.equal(h06.oldSubmission.boundToRev1BeforeRev2, true);
    assert.equal(h06.oldSubmission.stillBoundToRev1AfterRepublish, true);
    assert.equal(h06.oldSubmission.boundToActiveRev2AfterRepublish, false);
    assert.equal(h06.oldSubmission.historyTotalAfterRepublish, 1);
    assert.equal(h06.revision2.draftCreateStatus, 201);
    assert.equal(h06.revision2.validateStatus, 200);
    assert.equal(h06.revision2.publishStatus, 200);
    assert.equal(h06.revision2.publishResultingStatus, 'published');
    assert.equal(h06.revision2.catalogActiveRevisionMatchesRev2, true);
    assert.equal(h06.revision2.catalogTitleIsRev2Title, true);
    assert.equal(h06.revision2.catalogOldTitleAbsent, true);
    assert.equal(h06.revision2.revision1StatusAfterSupersede, 'published');
    assert.equal(h06.stalePublishConflict.staleDraftCreateStatus, 201);
    assert.equal(h06.stalePublishConflict.publishWithoutValidationStatus, 409);
    assert.equal(h06.stalePublishConflict.publishWithoutValidationCode, 'VALIDATED_REVISION_REQUIRED');
    assert.equal(h06.stalePublishConflict.activeRevisionPointerUnchanged, true);
    assert.equal(h06.stalePublishConflict.catalogUnchanged, true);
    assert.equal(h06.reconcile.revisionRowsInStore, 3);
    assert.equal(h06.reconcile.revisionListTotal, 3);
    assert.deepEqual(h06.reconcile.revisionStatusesSorted, ['draft', 'published', 'published']);
    assert.equal(h06.reconcile.publicationRowsForProblem, 1);
    assert.equal(h06.reconcile.activeRevisionMatchesRev2, true);
    assert.equal(h06.reconcile.activeDigestMatchesRev2Digest, true);
    assert.equal(h06.reconcile.catalogProblemTotal, 1);
    assert.equal(h06.reconcile.catalogActiveRevisionMatchesRev2, true);
    assert.equal(h06.reconcile.oldSubmissionRowsForProblem, 1);
    assert.equal(h06.reconcile.oldSubmissionRevisionMatchesRev1, true);
    assert.equal(h06.reconcile.oldSubmissionRevisionMatchesActiveRev2, false);
    assert.equal(h06.reconcile.oldSubmissionDigestMatchesRev1Digest, true);
    assert.equal(h06.reconcile.auditRevisionCreateCount, 3);
    assert.equal(h06.reconcile.auditRevisionValidateCount, 2);
    assert.equal(h06.reconcile.auditRevisionPublishCount, 2);
    assert.equal(h06.reconcile.auditRevisionArchiveCount, 0);
    assert.equal(h06.reconcile.mismatchCount, 0);
    assert.equal(h06.fullLifecycleProvenAtHead, false);

    const b = s.boundaries;
    assert.equal(b.humanStudy, 'NOT_RUN_HUMAN_STUDY');
    assert.equal(b.ownerSignOff, 'PENDING_HUMAN');
    assert.equal(b.springLiveServer, 'NOT_RUN');
    assert.equal(b.g6Certification, 'NOT_RUN');
    assert.equal(b.ciGithubActions, 'NOT_RUN_CI');
    assert.equal(b.externalSandboxLinux, 'NOT_RUN_EXTERNAL_SANDBOX');
    assert.equal(b.screenReader, 'NOT_RUN_SCREEN_READER');
    assert.equal(b.productionWorkingTreeTouched, false);
    assert.equal(b.productionMongoUsed, false);
    assert.equal(b.dockerUsed, false);
    assert.equal(b.port8888Used, false);
    assert.equal(b.reviewApproveEndpointAtHead, false);
    assert.equal(b.errorReportEndpointAtHead, false);
});
