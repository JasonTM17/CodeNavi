/**
 * Phase 03 retry/isolation/restore audit regression: reruns the clean-tree audit
 * and requires exact canonical parity with the committed evidence JSON, plus
 * semantic assertions for exact-turn retries, no duplicate score, shared-store
 * domain isolation and authoring previous-version restore.
 * Never reads plans/ or .git.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
    runAudit,
    serializeCanonical,
    EVIDENCE_REL,
} from '../../infra/release/language-pilot-retry-phase03-audit.mjs';

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const EVIDENCE_PATH = resolve(ROOT, EVIDENCE_REL);
let auditPromise;

function rerunAudit() {
    if (!auditPromise) auditPromise = runAudit({ rootDir: ROOT });
    return auditPromise;
}

test('language-pilot retry phase03 audit reproduces canonical evidence exactly', { timeout: 110000 }, async () => {
    const raw = readFileSync(EVIDENCE_PATH, 'utf8');
    assert.ok(!raw.includes('\r\n'), 'committed evidence must be LF only');
    assert.ok(raw.endsWith('\n'), 'committed evidence must end with newline');
    assert.ok(!/\u1eddI|\u1edfI/.test(raw), 'committed evidence must not contain forbidden sequence');
    assert.ok(!/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.test(raw), 'evidence must not hold random UUIDs');
    assert.ok(!/\d{4}-\d{2}-\d{2}T\d{2}:/.test(raw), 'evidence must not hold timestamps');
    assert.ok(!/\b[A-Za-z]:[\\/]/.test(raw), 'evidence must not hold absolute drive paths');
    assert.ok(!/\/(?:Users|home)\//.test(raw), 'evidence must not hold home directory paths');
    const committed = JSON.parse(raw);
    assert.equal(raw, serializeCanonical(committed), 'committed evidence must be canonical sorted JSON');
    const rerun = await rerunAudit();
    assert.deepStrictEqual(rerun, committed, 'audit rerun must equal committed evidence exactly');
    assert.ok(!/\u1eddI|\u1edfI/.test(JSON.stringify(rerun)), 'rerun evidence must not contain forbidden sequence');
    assert.equal(committed.schemaVersion, 1);
});

test('retry exact turn returns one record and no duplicate rows or stars', async () => {
    const doc = await rerunAudit();
    const retry = doc.summary.retryExactTurn;
    assert.equal(retry.controlSingleSubmit.status, 202);
    assert.equal(retry.controlSingleSubmit.counted, true);
    assert.equal(retry.controlSingleSubmit.runsUsed, 1);
    assert.equal(retry.controlSingleSubmit.limit, 50);
    assert.deepEqual(retry.controlSingleSubmit.admissionCounts, {
        gameRuns: 1,
        records: 1,
        operations: 1,
        tasksForRecord: 1,
        tasksTotal: 1,
    });
    assert.equal(retry.controlSingleSubmit.snapshot.detail.verdict, 'AC');
    assert.equal(retry.controlSingleSubmit.snapshot.detail.stars, 3);
    assert.equal(retry.controlSingleSubmit.snapshot.profile.totalStars, 3);
    assert.equal(retry.controlSingleSubmit.snapshot.map.levels[0].stars, 3);

    assert.equal(retry.retryFirstRun.status, 202);
    assert.equal(retry.retryFirstRun.counted, true);
    assert.equal(retry.retryFirstRun.runsUsed, 1);
    assert.equal(retry.retryFirstRun.limit, 50);
    assert.equal(retry.retryFirstRun.recordIdDiffersFromControl, true);
    assert.deepEqual(retry.retryFirstRun.admissionCounts, {
        gameRuns: 1,
        records: 1,
        operations: 1,
        tasksForRecord: 1,
        tasksTotal: 2,
    });
    assert.equal(retry.retryFirstRun.snapshot.detail.verdict, 'AC');
    assert.equal(retry.retryFirstRun.snapshot.detail.stars, 3);
    assert.equal(retry.retryFirstRun.snapshot.detail.lifecycle, 'finished');
    assert.equal(retry.retryFirstRun.snapshot.profile.totalStars, 3);
    assert.equal(retry.retryFirstRun.snapshot.profile.runsUsed, 1);

    assert.equal(retry.retries.length, 3);
    for (const [index, entry] of retry.retries.entries()) {
        assert.equal(entry.attempt, index + 1);
        assert.equal(entry.status, 202);
        assert.equal(entry.sameRecordId, true);
        assert.equal(entry.counted, false);
        assert.equal(entry.runsUsed, 1);
        assert.equal(entry.limit, 50);
        assert.deepEqual(entry.counts, {
            gameRuns: 1,
            records: 1,
            operations: 1,
            tasksForRecord: 1,
            tasksTotal: 2,
        });
        assert.equal(entry.snapshot.profile.totalStars, 3);
        assert.equal(entry.snapshot.profile.runsUsed, 1);
        assert.equal(entry.snapshot.map.totalStars, 3);
        assert.equal(entry.snapshot.map.levels[0].stars, 3);
        assert.equal(entry.snapshot.map.levels[1].stars, 0);
        assert.equal(entry.snapshot.weekly.viewer.points, 3);
        assert.equal(entry.snapshot.leaderboard.total, 2);
        assert.equal(entry.snapshot.leaderboard.itemsCount, 2);
        assert.deepEqual(entry.snapshot.leaderboard.viewerRow, {
            rank: 1,
            solved: 1,
            submissions: 1,
            accepted: 1,
            acceptanceRate: 100,
        });
        assert.equal(entry.snapshot.detail.verdict, 'AC');
        assert.equal(entry.snapshot.detail.stars, 3);
        assert.equal(entry.snapshot.detail.lifecycle, 'finished');
    }

    assert.equal(retry.conflictDifferentTopology.status, 409);
    assert.equal(retry.conflictDifferentTopology.code, 'IDEMPOTENCY_CONFLICT');
    assert.deepEqual(retry.conflictDifferentTopology.countsAfter, {
        gameRuns: 1,
        records: 1,
        operations: 1,
        tasksForRecord: 1,
        tasksTotal: 2,
    });
    assert.equal(retry.conflictDifferentTopology.originalDetailStillAc, true);
    assert.equal(retry.conflictDifferentTopology.starsAfter, 3);
    assert.equal(retry.conflictDifferentTopology.runsUsedAfter, 1);
});

test('retry path cannot duplicate score while a second distinct submission scores once', async () => {
    const doc = await rerunAudit();
    const retry = doc.summary.retryExactTurn;
    const comparison = retry.controlVsRetryAfterRetries;
    assert.equal(comparison.profileTotalStarsEqual, true);
    assert.equal(comparison.profileRunsUsedEqual, true);
    assert.equal(comparison.mapTotalStarsEqual, true);
    assert.equal(comparison.mapLevelsEqual, true);
    assert.equal(comparison.weeklyViewerPointsEqual, true);
    assert.equal(comparison.leaderboardViewerSolvedEqual, true);
    assert.equal(comparison.leaderboardViewerSubmissionsEqual, true);
    assert.equal(comparison.leaderboardViewerAcceptedEqual, true);
    assert.equal(comparison.leaderboardViewerRowEqual, true);
    assert.equal(comparison.controlProfileTotalStars, 3);
    assert.equal(comparison.retryProfileTotalStars, 3);
    assert.equal(comparison.controlMapTotalStars, 3);
    assert.equal(comparison.retryMapTotalStars, 3);
    assert.equal(comparison.controlWeeklyViewerPoints, 3);
    assert.equal(comparison.retryWeeklyViewerPoints, 3);

    const second = retry.secondDistinctSubmission;
    assert.equal(second.status, 202);
    assert.equal(second.counted, true);
    assert.equal(second.runsUsed, 2);
    assert.equal(second.limit, 50);
    assert.equal(second.recordIdDiffersFromFirst, true);
    assert.equal(second.recordIdDiffersFromControl, true);
    assert.deepEqual(second.admissionCounts, {
        gameRuns: 2,
        records: 2,
        operations: 2,
        tasksForRecord: 1,
        tasksTotal: 3,
    });
    assert.equal(second.detail.verdict, 'AC');
    assert.equal(second.detail.stars, 3);
    assert.equal(second.starsBefore, 3);
    assert.equal(second.starsAfter, 6);
    assert.equal(second.starsDelta, 3);
    assert.equal(second.starsIncreasedExactlyOnce, true);
    assert.equal(second.levelOneStarsAfter, 3);
    assert.equal(second.levelTwoStarsAfter, 3);
    assert.equal(second.leaderboardTotalUnchanged, true);
    assert.equal(second.leaderboardItemsUnchanged, true);
    assert.equal(second.leaderboardViewerSolvedBefore, 1);
    assert.equal(second.leaderboardViewerSolvedAfter, 2);
    assert.equal(second.snapshot.weekly.viewer.points, 6);
    assert.equal(second.snapshot.weekly.viewer.clearedLevels, 2);

    const submitReplay = retry.submissionEndpointReplay;
    assert.equal(submitReplay.firstSubmit.status, 202);
    assert.equal(submitReplay.firstSubmit.lifecycle, 'queued');
    assert.equal(submitReplay.firstSubmit.recordIdDiffersFromGameRun, true);
    assert.deepEqual(submitReplay.firstSubmit.admissionCounts, {
        gameRuns: 1,
        records: 2,
        operations: 2,
        tasksForRecord: 1,
        tasksTotal: 4,
    });
    assert.equal(submitReplay.firstSubmit.detailAfterExecute.verdict, 'AC');
    assert.equal(submitReplay.firstSubmit.detailAfterExecute.stars, 3);
    assert.equal(submitReplay.retries.length, 3);
    for (const [index, entry] of submitReplay.retries.entries()) {
        assert.equal(entry.attempt, index + 1);
        assert.equal(entry.status, 202);
        assert.equal(entry.sameRecordId, true);
        assert.equal(entry.lifecycle, 'finished');
        assert.equal(entry.verdict, 'AC');
        assert.equal(entry.stars, 3);
        assert.deepEqual(entry.counts, {
            gameRuns: 1,
            records: 2,
            operations: 2,
            tasksForRecord: 1,
            tasksTotal: 4,
        });
        assert.equal(entry.snapshot.profile.totalStars, 6);
        assert.equal(entry.snapshot.profile.runsUsed, 1);
        assert.equal(entry.snapshot.leaderboard.viewerRow.solved, 2);
        assert.equal(entry.snapshot.leaderboard.viewerRow.submissions, 2);
        assert.equal(entry.snapshot.leaderboard.viewerRow.accepted, 2);
    }
    assert.equal(submitReplay.profileRunsUsedAfterSubmit, 1);
    assert.equal(submitReplay.profileRunsUsedUnchangedBySubmitEndpoint, true);
    assert.equal(submitReplay.profileTotalStarsAfterReplays, 6);
    assert.equal(submitReplay.conflictDifferentSource.status, 409);
    assert.equal(submitReplay.conflictDifferentSource.code, 'IDEMPOTENCY_CONFLICT');
    assert.equal(submitReplay.conflictDifferentSource.detailStillAc, true);
    assert.equal(submitReplay.conflictDifferentSource.starsAfter, 6);

    assert.deepEqual(retry.finalTotals, {
        retryGameRuns: 2,
        retryRecords: 2,
        retryOperations: 2,
        controlGameRuns: 1,
        controlRecords: 2,
        controlOperations: 2,
        tasksTotal: 4,
        retryTotalStars: 6,
        controlTotalStars: 6,
    });
});

test('domain isolation keeps reads and writes scoped inside one shared store', async () => {
    const doc = await rerunAudit();
    const iso = doc.summary.domainIsolation;
    assert.equal(iso.apps, 2);
    assert.equal(iso.sharedStoreKind, 'memory');
    assert.deepEqual(iso.preCreateDomainB.catalogList, { status: 200, total: 0, itemsCount: 0 });
    assert.deepEqual(iso.preCreateDomainB.catalogProblem, { status: 404, code: 'PROBLEM_NOT_FOUND' });
    assert.deepEqual(iso.preCreateDomainB.authoringRevisionList, { status: 404, code: 'PROBLEM_NOT_FOUND' });
    assert.deepEqual(iso.preCreateDomainB.rows.problems, { a: 1, b: 0, total: 1 });
    assert.deepEqual(iso.preCreateDomainB.rows.publications, { a: 1, b: 0, total: 1 });
    assert.deepEqual(iso.preCreateDomainB.rows.revisions, { a: 1, b: 0, total: 1 });

    assert.equal(iso.problemCreation.domainAProblemIdIsOne, true);
    assert.equal(iso.problemCreation.domainBProblemIdSameNumberAsDomainA, true);
    assert.equal(iso.problemCreation.revisionsDistinctAcrossDomains, true);
    assert.deepEqual(iso.problemCreation.rows.problems, { a: 1, b: 1, total: 2 });
    assert.deepEqual(iso.problemCreation.rows.publications, { a: 1, b: 1, total: 2 });
    assert.deepEqual(iso.problemCreation.rows.revisions, { a: 1, b: 1, total: 2 });

    assert.equal(iso.catalogIsolation.readA.status, 200);
    assert.equal(iso.catalogIsolation.readA.titleMatchesA, true);
    assert.equal(iso.catalogIsolation.readA.titleMatchesB, false);
    assert.equal(iso.catalogIsolation.readA.statementMatchesA, true);
    assert.equal(iso.catalogIsolation.readA.revisionIdEqualsRevA, true);
    assert.equal(iso.catalogIsolation.readA.revisionIdEqualsRevB, false);
    assert.equal(iso.catalogIsolation.readB.status, 200);
    assert.equal(iso.catalogIsolation.readB.titleMatchesB, true);
    assert.equal(iso.catalogIsolation.readB.titleMatchesA, false);
    assert.equal(iso.catalogIsolation.readB.statementMatchesB, true);
    assert.equal(iso.catalogIsolation.readB.revisionIdEqualsRevB, true);
    assert.equal(iso.catalogIsolation.readB.revisionIdEqualsRevA, false);
    assert.deepEqual(iso.catalogIsolation.listA, {
        status: 200,
        total: 1,
        itemsCount: 1,
        itemRevisionEqualsRevA: true,
        itemTitleMatchesA: true,
    });
    assert.deepEqual(iso.catalogIsolation.listB, {
        status: 200,
        total: 1,
        itemsCount: 1,
        itemRevisionEqualsRevB: true,
        itemTitleMatchesB: true,
    });

    assert.equal(iso.authoringIsolation.listA.containsRevA, true);
    assert.equal(iso.authoringIsolation.listA.containsRevB, false);
    assert.equal(iso.authoringIsolation.listB.containsRevB, true);
    assert.equal(iso.authoringIsolation.listB.containsRevA, false);
    assert.deepEqual(iso.authoringIsolation.previewForeignRevision, {
        status: 404,
        code: 'REVISION_NOT_FOUND',
    });
    assert.deepEqual(iso.authoringIsolation.privateReadForeignRevision, {
        status: 404,
        code: 'REVISION_NOT_FOUND',
    });

    assert.deepEqual(iso.identityIsolation.registerStatuses, [201, 201]);
    assert.deepEqual(iso.identityIsolation.verifyStatuses, [200, 200]);
    assert.equal(iso.identityIsolation.sameUsernameAllowedBothDomains, true);
    assert.equal(iso.identityIsolation.sameNumericUidBothDomains, true);
    assert.deepEqual(iso.identityIsolation.userRows, { a: 1, b: 1, total: 2 });
    assert.deepEqual(iso.identityIsolation.foreignCookieSessionOnB, { status: 200, authenticated: false });
    assert.deepEqual(iso.identityIsolation.foreignCookieProfileOnB, {
        status: 401,
        code: 'AUTHENTICATION_REQUIRED',
    });

    const runs = iso.gameRunIsolation;
    assert.deepEqual(runs.runA1, {
        status: 202,
        counted: true,
        runsUsed: 1,
        detail: {
            status: 200,
            verdict: 'AC',
            lifecycle: 'finished',
            stars: 3,
            hasStarsField: true,
            revisionIdEqualsExpected: true,
        },
    });
    assert.deepEqual(runs.runA2, {
        status: 202,
        counted: true,
        runsUsed: 2,
        detail: {
            status: 200,
            verdict: 'AC',
            lifecycle: 'finished',
            stars: 3,
            hasStarsField: true,
            revisionIdEqualsExpected: true,
        },
    });
    assert.deepEqual(runs.profileABeforeBWrite, { status: 200, totalStars: 3, runsUsed: 2 });
    assert.deepEqual(runs.mapABeforeBWrite, { status: 200, totalStars: 3, levelOneStars: 3 });
    assert.equal(runs.leaderboardABeforeBWrite.total, 1);
    assert.equal(runs.leaderboardABeforeBWrite.itemsCount, 1);
    assert.deepEqual(runs.leaderboardABeforeBWrite.viewerRow, {
        rank: 1,
        solved: 1,
        submissions: 2,
        accepted: 2,
        acceptanceRate: 100,
    });
    assert.deepEqual(runs.profileBBeforeBWrite, { status: 200, totalStars: 0, runsUsed: 0 });
    assert.deepEqual(runs.mapBBeforeBWrite, { status: 200, totalStars: 0, levelOneStars: 0 });
    assert.equal(runs.leaderboardBBeforeBWrite.total, 0);
    assert.equal(runs.leaderboardBBeforeBWrite.itemsCount, 0);
    assert.equal(runs.leaderboardBBeforeBWrite.viewerRow, null);
    assert.deepEqual(runs.crossDomainRecordReads, {
        learnerBReadsA: { status: 404, code: 'RECORD_NOT_FOUND' },
        adminBReadsA: { status: 404, code: 'RECORD_NOT_FOUND' },
        learnerBHistory: { status: 200, total: 0, itemsCount: 0 },
        learnerBReadsAAfterBWrite: { status: 404, code: 'RECORD_NOT_FOUND' },
    });
    assert.equal(runs.runB.status, 202);
    assert.equal(runs.runB.counted, true);
    assert.equal(runs.runB.runsUsed, 1);
    assert.equal(runs.runB.limit, 50);
    assert.equal(runs.runB.recordIdDiffersFromA, true);
    assert.equal(runs.runB.detail.verdict, 'AC');
    assert.equal(runs.runB.detail.stars, 3);
    assert.deepEqual(runs.profileBAfterWrite, { status: 200, totalStars: 3, runsUsed: 1 });
    assert.deepEqual(runs.mapBAfterWrite, { status: 200, totalStars: 3, levelOneStars: 3 });
    assert.equal(runs.leaderboardBAfterWrite.total, 1);
    assert.equal(runs.leaderboardBAfterWrite.itemsCount, 1);
    assert.deepEqual(runs.leaderboardBAfterWrite.viewerRow, {
        rank: 1,
        solved: 1,
        submissions: 1,
        accepted: 1,
        acceptanceRate: 100,
    });
    assert.equal(runs.domainAUnchangedAfterBWrite.profileUnchanged, true);
    assert.equal(runs.domainAUnchangedAfterBWrite.mapUnchanged, true);
    assert.equal(runs.domainAUnchangedAfterBWrite.leaderboardUnchanged, true);
    assert.equal(runs.domainAUnchangedAfterBWrite.detailA1.verdict, 'AC');
    assert.equal(runs.domainAUnchangedAfterBWrite.detailA1.stars, 3);
    assert.deepEqual(runs.domainAUnchangedAfterBWrite.profile, { status: 200, totalStars: 3, runsUsed: 2 });

    const bookmarks = iso.bookmarkIsolation;
    assert.equal(bookmarks.aSetTrue.bookmarked, true);
    assert.equal(bookmarks.aReadAfterSet.bookmarked, true);
    assert.equal(bookmarks.bReadBeforeOwnBookmark.bookmarked, false);
    assert.equal(bookmarks.bSetTrue.bookmarked, true);
    assert.equal(bookmarks.aReadAfterBSet.bookmarked, true);
    assert.equal(bookmarks.aSetFalse.bookmarked, false);
    assert.equal(bookmarks.aReadAfterFalse.bookmarked, false);
    assert.equal(bookmarks.bReadAfterAFalse.bookmarked, true);
    assert.deepEqual(bookmarks.bookmarkRows, { a: 1, b: 1, total: 2 });

    assert.deepEqual(iso.sharedStoreDomainScopedCounts, {
        users: { a: 1, b: 1, total: 2 },
        problems: { a: 1, b: 1, total: 2 },
        publications: { a: 1, b: 1, total: 2 },
        revisions: { a: 1, b: 1, total: 2 },
        records: { a: 2, b: 1, total: 3 },
        operations: { a: 2, b: 1, total: 3 },
        gameRuns: { a: 2, b: 1, total: 3 },
        bookmarks: { a: 1, b: 1, total: 2 },
        tasksTotal: 3,
    });
});

test('previous version can be restored by republishing while history and old submission stay consistent', async () => {
    const doc = await rerunAudit();
    const version = doc.summary.previousVersionRestore;
    assert.deepEqual(version.invariants, {
        catalogFollowedActivePointer: true,
        publicationPointerSingleRowThroughout: true,
        revisionHistoryPreservedBothRevisions: true,
        oldSubmissionRemainedConsistent: true,
        restoredRevisionAcceptedNewSubmission: true,
        staleRev1SubmitRejectedWhileRev2Active: true,
        allClausesProven: true,
    });
    assert.equal(version.problemIdIsOne, true);

    const rev1 = version.publishRev1;
    assert.equal(rev1.createStatus, 201);
    assert.equal(rev1.createStatusField, 'draft');
    assert.equal(rev1.validateStatus, 200);
    assert.equal(rev1.validateStatusField, 'validated');
    assert.equal(rev1.publishStatus, 200);
    assert.equal(rev1.publishRevisionIdEqualsRev1, true);
    assert.equal(rev1.publishStatusField, 'published');
    assert.equal(rev1.catalogProblem.status, 200);
    assert.equal(rev1.catalogProblem.revisionIdEqualsRev1, true);
    assert.equal(rev1.catalogProblem.titleEqualsRev1, true);
    assert.equal(rev1.catalogProblem.statementMatchesRev1, true);
    assert.equal(rev1.catalogProblem.starterCodeEqualsStarter, true);
    assert.equal(rev1.catalogProblem.mode, 'system_design');
    assert.equal(rev1.catalogList.total, 1);
    assert.equal(rev1.catalogList.itemRevisionEqualsRev1, true);
    assert.equal(rev1.revisionList.itemCount, 1);
    assert.deepEqual(rev1.revisionList.statusesSorted, ['published']);
    assert.deepEqual(rev1.publicationRows, { count: 1, activePointerEqualsRev1: true });

    const onRev1 = version.submissionOnRev1;
    assert.equal(onRev1.submitStatus, 202);
    assert.equal(onRev1.submitRevisionIdEqualsRev1, true);
    assert.equal(onRev1.detail.verdict, 'AC');
    assert.equal(onRev1.detail.lifecycle, 'finished');
    assert.equal(onRev1.detail.stars, 3);
    assert.equal(onRev1.detail.revisionIdEqualsExpected, true);
    assert.equal(onRev1.storedRecord.revisionIdEqualsRev1, true);
    assert.equal(onRev1.storedRecord.revisionDigestIsHexSha256, true);
    assert.equal(onRev1.storedRecord.codeMatchesSource, true);
    assert.equal(onRev1.storedRecord.lifecycle, 'finished');
    assert.equal(onRev1.storedRecord.verdict, 'AC');
    assert.equal(onRev1.storedRecord.generation, 1);
    assert.equal(onRev1.history.total, 1);
    assert.equal(onRev1.history.itemRevisionIdEqualsRev1, true);
    assert.equal(onRev1.profile.totalStars, 3);
    assert.equal(onRev1.profile.runsUsed, 0);
    assert.equal(onRev1.recordCountForDomain, 1);

    const rev2 = version.publishRev2;
    assert.equal(rev2.createStatus, 201);
    assert.equal(rev2.createStatusField, 'draft');
    assert.equal(rev2.createRevisionIdDiffersFromRev1, true);
    assert.equal(rev2.validateStatus, 200);
    assert.equal(rev2.validateStatusField, 'validated');
    assert.equal(rev2.publishStatus, 200);
    assert.equal(rev2.publishRevisionIdEqualsRev2, true);
    assert.equal(rev2.publishStatusField, 'published');
    assert.equal(rev2.catalogProblem.revisionIdEqualsRev2, true);
    assert.equal(rev2.catalogProblem.revisionIdEqualsRev1, false);
    assert.equal(rev2.catalogProblem.titleEqualsRev2, true);
    assert.equal(rev2.catalogProblem.titleEqualsRev1, false);
    assert.equal(rev2.catalogProblem.statementMatchesRev2, true);
    assert.equal(rev2.catalogProblem.starterCodeEqualsAlt, true);
    assert.equal(rev2.catalogList.itemRevisionEqualsRev2, true);
    assert.equal(rev2.catalogList.itemTitleEqualsRev2, true);
    assert.deepEqual(rev2.publicationRows, { count: 1, activePointerEqualsRev2: true });
    assert.equal(rev2.revisionRows.count, 2);
    assert.deepEqual(rev2.revisionRows.statusCounts, { published: 2 });
    assert.equal(rev2.revisionList.itemCount, 2);
    assert.equal(rev2.revisionList.containsRev1, true);
    assert.equal(rev2.revisionList.containsRev2, true);

    const oldAfterRev2 = version.oldRecordAfterRev2;
    assert.equal(oldAfterRev2.detail.status, 200);
    assert.equal(oldAfterRev2.detail.revisionIdEqualsExpected, true);
    assert.equal(oldAfterRev2.detail.verdict, 'AC');
    assert.equal(oldAfterRev2.detail.lifecycle, 'finished');
    assert.equal(oldAfterRev2.detail.stars, 3);
    assert.equal(oldAfterRev2.storedRecord.revisionIdEqualsRev1, true);
    assert.equal(oldAfterRev2.storedRecord.revisionDigestUnchanged, true);
    assert.equal(oldAfterRev2.storedRecord.codeUnchanged, true);
    assert.equal(oldAfterRev2.storedRecord.lifecycleUnchanged, true);
    assert.equal(oldAfterRev2.storedRecord.verdictUnchanged, true);
    assert.equal(oldAfterRev2.storedRecord.generationUnchanged, true);
    assert.equal(oldAfterRev2.history.total, 1);
    assert.equal(oldAfterRev2.history.itemRevisionIdEqualsRev1, true);
    assert.deepEqual(oldAfterRev2.priorRevisionReadable, {
        previewStatus: 200,
        previewRevisionIdEqualsRev1: true,
        previewTitleEqualsRev1: true,
        exportStatus: 200,
        exportRevisionIdEqualsRev1: true,
        exportTitleEqualsRev1: true,
    });
    assert.equal(oldAfterRev2.profile.totalStars, 3);
    assert.deepEqual(oldAfterRev2.staleRev1Submit, {
        status: 409,
        code: 'REVISION_CHANGED',
        recordCountAfter: 1,
    });

    const restore = version.restoreRev1;
    assert.equal(restore.publishStatus, 200);
    assert.equal(restore.publishRevisionIdEqualsRev1, true);
    assert.equal(restore.publishStatusField, 'published');
    assert.deepEqual(restore.catalogProblem, {
        status: 200,
        revisionIdEqualsRev1: true,
        revisionIdEqualsRev2: false,
        titleEqualsRev1: true,
        statementMatchesRev1: true,
        starterCodeEqualsStarter: true,
    });
    assert.equal(restore.catalogList.itemRevisionEqualsRev1, true);
    assert.equal(restore.catalogList.itemTitleEqualsRev1, true);
    assert.deepEqual(restore.publicationRows, { count: 1, activePointerEqualsRev1: true });
    assert.equal(restore.revisionRows.count, 2);
    assert.deepEqual(restore.revisionRows.statusCounts, { published: 2 });
    assert.equal(restore.revisionList.itemCount, 2);
    assert.equal(restore.revisionList.containsRev1, true);
    assert.equal(restore.revisionList.containsRev2, true);
    assert.equal(restore.oldRecord.detail.status, 200);
    assert.equal(restore.oldRecord.detail.revisionIdEqualsExpected, true);
    assert.equal(restore.oldRecord.detail.verdict, 'AC');
    assert.equal(restore.oldRecord.detail.stars, 3);
    assert.equal(restore.oldRecord.storedRevisionIdEqualsRev1, true);
    assert.equal(restore.oldRecord.storedDigestUnchanged, true);
    assert.equal(restore.oldRecord.history.total, 1);
    assert.equal(restore.oldRecord.history.itemRevisionIdEqualsRev1, true);
    assert.deepEqual(restore.revisionsStillReadable, {
        rev1PreviewStatus: 200,
        rev1PreviewTitleEqualsRev1: true,
        rev2PreviewStatus: 200,
        rev2PreviewTitleEqualsRev2: true,
    });
    assert.equal(restore.profile.totalStars, 3);
    assert.equal(restore.profile.runsUsed, 0);

    const restoredSubmit = version.newSubmissionAfterRestore;
    assert.equal(restoredSubmit.submitStatus, 202);
    assert.equal(restoredSubmit.submitRevisionIdEqualsRev1, true);
    assert.equal(restoredSubmit.recordIdDiffersFromOld, true);
    assert.equal(restoredSubmit.detail.status, 200);
    assert.equal(restoredSubmit.detail.verdict, 'AC');
    assert.equal(restoredSubmit.detail.lifecycle, 'finished');
    assert.equal(restoredSubmit.detail.stars, 3);
    assert.equal(restoredSubmit.detail.revisionIdEqualsExpected, true);
    assert.equal(restoredSubmit.recordCountForDomain, 2);
    assert.equal(restoredSubmit.history.status, 200);
    assert.equal(restoredSubmit.history.total, 2);
    assert.equal(restoredSubmit.history.itemsCount, 2);
    assert.equal(restoredSubmit.history.containsOldRecord, true);
    assert.equal(restoredSubmit.history.containsNewRecord, true);
    assert.equal(restoredSubmit.history.allItemsRevisionIdEqualsRev1, true);
    assert.equal(restoredSubmit.profile.totalStars, 3);
    assert.equal(restoredSubmit.profile.runsUsed, 0);
});

test('boundary flags declare offline MemoryStore scope honestly', async () => {
    const doc = await rerunAudit();
    const boundaries = doc.summary.boundaries;
    assert.equal(boundaries.humanStudy, 'NOT_RUN_HUMAN_STUDY');
    assert.equal(boundaries.ownerSignOff, 'PENDING_HUMAN');
    assert.equal(boundaries.springLiveServer, 'NOT_RUN_SPRING_LIVE');
    assert.equal(boundaries.externalSandboxLinux, 'NOT_RUN_EXTERNAL_SANDBOX');
    assert.equal(boundaries.ciGithubActions, 'NOT_RUN_CI');
    assert.equal(boundaries.g6Certification, 'NOT_RUN_G6_CERTIFICATION');
    assert.equal(boundaries.screenReader, 'NOT_RUN_SCREEN_READER');
    assert.equal(boundaries.productionMongoUsed, false);
    assert.equal(boundaries.embeddedTestMongodUsed, false);
    assert.equal(boundaries.dockerUsed, false);
    assert.equal(boundaries.port8888Used, false);
    assert.equal(boundaries.productionWorkingTreeTouched, false);
    assert.equal(boundaries.mainEntryExecuted, false);
    assert.equal(boundaries.workerEntryExecuted, false);
    assert.equal(boundaries.externalNetworkUsed, false);
    assert.equal(boundaries.realSandboxExecutorUsed, false);
    assert.equal(boundaries.transportFailureRealNetwork, 'NOT_RUN');
    assert.equal(boundaries.memoryStoreOnly, true);
    assert.equal(boundaries.sharedStoreDomainIsolationMeasured, true);
});
