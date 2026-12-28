import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
    TIE_BREAK_RULE,
    buildCloseBoundaryMatrix,
    compareStandingRows,
    computeStandingsFromRecords,
    contestStateAt,
    findLeakedSentinels,
    freezeCacheDescriptor,
    freezeVersionOf,
    normalizeInstant,
    parseCanonicalContestInstant,
    projectionCutoffAt,
    projectScoreboardForViewer,
    rankStandingRows,
    selectVisibleRecords,
} from '../../apps/web/src/domain/contest-ranking-policy.mjs';
import { EVIDENCE_REL, runAudit, serializeCanonical } from '../../infra/release/contest-ranking-phase40-audit.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

const START = new Date('2020-01-01T10:00:00.000Z');
const FREEZE = new Date('2020-01-01T11:00:00.000Z');
const END = new Date('2020-01-01T12:00:00.000Z');

function fixedContest(overrides = {}) {
    return {
        _id: '44444444-4444-4444-8444-444444444444',
        title: 'TC40 Policy Cup',
        problemIds: [1, 2],
        startAt: START,
        endAt: END,
        freezeAt: FREEZE,
        penaltyMinutes: 20,
        status: 'published',
        ...overrides,
    };
}

function atMinute(base, minute) {
    return new Date(+base + minute * 60000);
}

function fixtureRecord(uid, pid, minute, verdict, serial) {
    return {
        _id: String(serial).padStart(24, '0'),
        uid,
        pid,
        codenavi: { purpose: 'submit', lifecycle: 'finished', verdict, createdAt: atMinute(START, minute) },
    };
}

test('Phase 40 policy: instant normalization, boundaries, tie-break, viewer cutoff, freeze version and leak sentinel', () => {
    // Canonical UTC contest instants: Z without ms and with zero ms both normalize.
    assert.equal(parseCanonicalContestInstant('2030-01-01T10:00:00Z', 'START_AT').ok, true);
    assert.equal(parseCanonicalContestInstant('2030-01-01T10:00:00.000Z', 'START_AT').iso, '2030-01-01T10:00:00.000Z');
    const offsetParse = parseCanonicalContestInstant('2030-01-01T17:00:00+07:00', 'START_AT');
    assert.equal(offsetParse.ok, false);
    assert.equal(offsetParse.errorCode, 'INVALID_CONTEST_START_AT');
    assert.equal(normalizeInstant('2030-01-01T17:00:00+07:00').iso, '2030-01-01T10:00:00.000Z');
    assert.equal(normalizeInstant('not-an-instant').ok, false);

    // State boundaries at +-1 ms.
    const contest = fixedContest();
    assert.deepEqual(
        [-1, 0, 1].map((ms) => contestStateAt(contest, new Date(+START + ms))),
        ['upcoming', 'running', 'running'],
    );
    assert.deepEqual(
        [-1, 0, 1].map((ms) => contestStateAt(contest, new Date(+END + ms))),
        ['running', 'ended', 'ended'],
    );
    assert.equal(contestStateAt(fixedContest({ status: 'archived' }), atMinute(START, 30)), 'archived');

    // Freeze and close cutoff boundaries.
    assert.deepEqual(
        [-1, 0, 1].map((ms) => projectionCutoffAt(contest, new Date(+FREEZE + ms), false).cutoffSource),
        ['endAt', 'freezeAt', 'freezeAt'],
    );
    assert.deepEqual(
        [-1, 0, 1].map((ms) => projectionCutoffAt(contest, new Date(+END + ms), false).cutoffSource),
        ['freezeAt', 'endAt', 'endAt'],
    );
    const adminAtFreeze = projectionCutoffAt(contest, FREEZE, true);
    assert.equal(adminAtFreeze.frozen, false);
    assert.equal(adminAtFreeze.cutoffSource, 'endAt');

    // Tie-break comparator and competition ranks.
    assert.deepEqual([...TIE_BREAK_RULE], [
        'solved_desc',
        'penaltyMinutes_asc',
        'lastAcceptedAt_asc_nulls_last',
        'uid_asc',
    ]);
    const rows = [
        { uid: 216, solved: 1, penaltyMinutes: 30, lastAcceptedAt: new Date('2020-01-01T10:30:00.000Z') },
        { uid: 218, solved: 1, penaltyMinutes: 25, lastAcceptedAt: new Date('2020-01-01T10:05:00.000Z') },
        { uid: 214, solved: 1, penaltyMinutes: 25, lastAcceptedAt: new Date('2020-01-01T10:25:00.000Z') },
        { uid: 202, solved: 1, penaltyMinutes: 30, lastAcceptedAt: new Date('2020-01-01T10:30:00.000Z') },
        { uid: 201, solved: 0, penaltyMinutes: 0, lastAcceptedAt: null },
        { uid: 209, solved: 2, penaltyMinutes: 50, lastAcceptedAt: new Date('2020-01-01T10:40:00.000Z') },
    ];
    const ranked = rankStandingRows(rows);
    assert.deepEqual(ranked.map((row) => row.uid), [209, 218, 214, 202, 216, 201]);
    assert.deepEqual(ranked.map((row) => row.rank), [1, 2, 2, 4, 4, 6]);
    assert.ok(compareStandingRows(rows[1], rows[2]) < 0, 'earlier lastAcceptedAt wins over smaller uid');
    assert.ok(compareStandingRows(rows[3], rows[0]) < 0, 'uid ascending breaks identical key ties');
    const reversed = rankStandingRows([...rows].reverse());
    assert.deepEqual(reversed.map((row) => row.uid), ranked.map((row) => row.uid));
    const shuffled = rankStandingRows([rows[3], rows[2], rows[5], rows[0], rows[4], rows[1]]);
    assert.deepEqual(shuffled.map((row) => row.uid), ranked.map((row) => row.uid));

    // Viewer filter + viewer-independent scoring.
    const registrations = [
        { uid: 301, displayName: 'Pre', joinedAt: new Date('2020-01-01T09:30:00.000Z') },
        { uid: 302, displayName: 'Frozen', joinedAt: new Date('2020-01-01T09:30:00.000Z') },
    ];
    const records = [
        fixtureRecord(301, 1, 10, 'AC', 1),
        fixtureRecord(302, 1, 70, 'AC', 2),
    ];
    const frozenNow = new Date('2020-01-01T11:30:00.000Z');
    const publicVisible = selectVisibleRecords(records, contest, registrations, frozenNow, false);
    const adminVisible = selectVisibleRecords(records, contest, registrations, frozenNow, true);
    assert.equal(publicVisible.length, 1);
    assert.equal(adminVisible.length, 2);
    const publicRows = computeStandingsFromRecords(contest, registrations, publicVisible);
    const adminRows = computeStandingsFromRecords(contest, registrations, adminVisible);
    assert.deepEqual(publicRows, projectScoreboardForViewer(contest, registrations, records, frozenNow, false).rows);
    assert.deepEqual(adminRows, projectScoreboardForViewer(contest, registrations, records, frozenNow, true).rows);
    assert.equal(publicRows.find((row) => row.uid === 302).solved, 0);
    assert.equal(adminRows.find((row) => row.uid === 302).solved, 1);

    // Freeze version descriptor is stable and changes with freezeAt.
    const version = freezeVersionOf(contest);
    assert.equal(version, freezeVersionOf({ ...contest }));
    assert.notEqual(version, freezeVersionOf({ ...contest, freezeAt: null }));
    assert.notEqual(version, freezeVersionOf({ ...contest, freezeAt: new Date('2020-01-01T11:15:00.000Z') }));
    assert.equal(freezeCacheDescriptor(contest).dependsOnFreezeAt, true);

    // Leak sentinel checker handles clean and dirty bodies.
    assert.equal(findLeakedSentinels('{"rows":[]}', ['TC40_SECRET']).clean, true);
    const leaked = findLeakedSentinels('{"body":"x TC40_SECRET y"}', ['TC40_SECRET', 'OTHER']);
    assert.equal(leaked.clean, false);
    assert.equal(leaked.leakCount, 1);
    assert.deepEqual(leaked.matchedSentinels, ['TC40_SECRET']);

    // Close-boundary 3x3 matrix: board proven at 3 offsets, export/next-page absent.
    const matrix = buildCloseBoundaryMatrix(contest, records, registrations);
    assert.equal(matrix.cells.length, 9);
    assert.equal(matrix.supportedCellCount, 3);
    assert.equal(matrix.unsupportedCellCount, 6);
    assert.equal(matrix.complete, false);
    const boardCells = matrix.cells.filter((cell) => cell.surface === 'board');
    assert.deepEqual(boardCells.map((cell) => [cell.offsetMs, cell.state, cell.frozen]), [
        [-1, 'running', true],
        [0, 'ended', false],
        [1, 'ended', false],
    ]);
    assert.equal(boardCells[0].visibleRows.find((row) => row.uid === 302).solved, 0);
    assert.equal(boardCells[1].visibleRows.find((row) => row.uid === 302).solved, 1);
    assert.equal(boardCells[2].visibleRows.find((row) => row.uid === 302).solved, 1);
    assert.deepEqual(
        matrix.cells.filter((cell) => !cell.supported).map((cell) => cell.reason),
        Array(6).fill('SURFACE_NOT_PRESENT_AT_HEAD'),
    );
});

test('Phase 40 audit: rerun matches committed evidence and semantic measurements hold', async () => {
    const doc = await runAudit({ rootDir: ROOT });
    const committedRaw = readFileSync(join(ROOT, EVIDENCE_REL), 'utf8');
    const committed = JSON.parse(committedRaw);
    assert.deepStrictEqual(doc, committed, 'audit rerun must equal committed evidence JSON');
    assert.equal(committedRaw.replace(/\r\n/g, '\n'), serializeCanonical(doc), 'evidence JSON is canonical LF with trailing newline');

    const { purePolicy, liveHttp, tc40, deliverableEvidence, boundaries } = doc.summary;

    // serverNow list/detail delta, format and monotonicity.
    assert.equal(liveHttp.serverNow.listStatus, 200);
    assert.equal(liveHttp.serverNow.detailStatus, 200);
    assert.equal(liveHttp.serverNow.listHasServerNow, true);
    assert.equal(liveHttp.serverNow.detailHasServerNow, true);
    assert.equal(liveHttp.serverNow.listIsoUtcFormat, true);
    assert.equal(liveHttp.serverNow.detailIsoUtcFormat, true);
    assert.equal(liveHttp.serverNow.listDeltaWithin5s, true);
    assert.equal(liveHttp.serverNow.detailDeltaWithin5s, true);
    assert.equal(liveHttp.serverNow.detailNotEarlierThanList, true);
    assert.equal(liveHttp.serverNow.learnerDetailHasServerNow, true);

    // UTC normalization and rejection of offsets / freeze at end.
    assert.equal(liveHttp.timeNormalization.allNormalizedToUtcIso, true);
    assert.equal(liveHttp.timeNormalization.normalizedStartAt, '2030-01-01T10:00:00.000Z');
    assert.equal(liveHttp.timeNormalization.offsetStartRejectedStatus, 400);
    assert.equal(liveHttp.timeNormalization.offsetStartRejectedCode, 'INVALID_CONTEST_START_AT');
    assert.equal(liveHttp.timeNormalization.offsetEndRejectedStatus, 400);
    assert.equal(liveHttp.timeNormalization.offsetEndRejectedCode, 'INVALID_CONTEST_END_AT');
    assert.equal(liveHttp.timeNormalization.freezeAtEndRejectedStatus, 400);
    assert.equal(liveHttp.timeNormalization.freezeAtEndRejectedCode, 'INVALID_CONTEST_FREEZE');
    assert.equal(liveHttp.timeNormalization.learnerCreateForbiddenStatus, 403);
    assert.equal(liveHttp.timeNormalization.storedStartAtEqualsExpectedUtc, true);

    // Tie-break and boundary pure proofs.
    assert.deepEqual(purePolicy.tieBreak.orderUids, [9, 8, 4, 2, 6, 1]);
    assert.deepEqual(purePolicy.tieBreak.ranks, [1, 2, 2, 4, 4, 6]);
    assert.equal(purePolicy.tieBreak.allPermutationsEqual, true);
    assert.equal(purePolicy.tieBreak.permutationCount, 6);
    assert.deepEqual(purePolicy.tieBreak.identicalKeyOrder, [2, 6]);
    assert.deepEqual(purePolicy.stateBoundaries.atStartStates, ['upcoming', 'running', 'running']);
    assert.deepEqual(purePolicy.stateBoundaries.atEndStates, ['running', 'ended', 'ended']);
    assert.deepEqual(purePolicy.freezeBoundaries.atFreezeCutoffSource, ['end', 'freeze', 'freeze']);
    assert.deepEqual(purePolicy.freezeBoundaries.atCloseCutoffSource, ['freezeAt', 'endAt', 'endAt']);
    assert.equal(purePolicy.viewerSeparationModel.scoringFunctionHasNoViewerArg, true);
    assert.equal(purePolicy.viewerSeparationModel.publicVisibleRecordCount, 1);
    assert.equal(purePolicy.viewerSeparationModel.adminVisibleRecordCount, 2);
    assert.equal(purePolicy.freezeVersionModel.descriptorDependsOnFreezeAt, true);
    assert.equal(purePolicy.leakCheckerModel.cleanNegative, true);
    assert.equal(purePolicy.leakCheckerModel.dirtyPositiveClean, false);
    assert.equal(purePolicy.serverTimeAnchoringModel.countdownIgnoresDeviceClockShift, true);
    assert.equal(purePolicy.serverTimeAnchoringModel.serverClockOffsetRebasesOnBackgroundJump, true);

    // Registration and clarification permissions.
    assert.equal(liveHttp.registration.aliceRegisterStatus, 200);
    assert.equal(liveHttp.registration.aliceParticipantCount, 1);
    assert.equal(liveHttp.registration.duplicateRegisterStatus, 200);
    assert.equal(liveHttp.registration.duplicateParticipantCount, 1);
    assert.equal(liveHttp.registration.duplicateJoinStable, true);
    assert.equal(liveHttp.registration.bobParticipantCount, 2);
    assert.equal(liveHttp.registration.carolExcludedFromBoardRows, true);
    assert.equal(liveHttp.clarifications.participantQuestionStatus, 201);
    assert.equal(liveHttp.clarifications.nonParticipantQuestionStatus, 403);
    assert.equal(liveHttp.clarifications.participantAnnouncementStatus, 403);
    assert.equal(liveHttp.clarifications.adminAnnouncementStatus, 201);
    assert.equal(liveHttp.clarifications.participantAnswerStatus, 403);
    assert.equal(liveHttp.clarifications.adminAnswerStatus, 200);
    assert.equal(liveHttp.clarifications.adminAnswerReplayStatus, 200);
    assert.equal(liveHttp.clarifications.adminAnswerConflictStatus, 409);
    assert.equal(liveHttp.clarifications.adminAnswerConflictCode, 'CLARIFICATION_ALREADY_ANSWERED');
    assert.equal(liveHttp.clarifications.nonParticipantCanAsk, false);
    assert.equal(liveHttp.clarifications.participantCanAsk, true);

    // Contest board vs practice leaderboard.
    assert.equal(liveHttp.contestVsPractice.projectionsDistinct, true);
    assert.equal(liveHttp.contestVsPractice.practiceStatus, 200);
    assert.equal(liveHttp.contestVsPractice.practiceTotal, 2);
    assert.equal(liveHttp.contestVsPractice.practiceEqualsLegacyLeaderboardIgnoringGeneratedAt, true);
    assert.equal(liveHttp.contestVsPractice.contestBoardIncludesZeroSubmissionParticipant, true);
    assert.equal(liveHttp.contestVsPractice.practiceExcludesZeroSubmissionParticipant, true);
    assert.equal(liveHttp.contestVsPractice.practiceProjectionSource, 'finished-public-submit-records');

    // Freeze snapshot public vs admin/full.
    const snap = liveHttp.liveFreezeSnapshot;
    assert.equal(snap.publicStatus, 200);
    assert.equal(snap.adminFullStatus, 200);
    assert.equal(snap.participantFullStatus, 403);
    assert.equal(snap.guestFullStatus, 403);
    assert.equal(snap.publicFrozen, true);
    assert.equal(snap.adminFrozen, false);
    assert.equal(snap.publicCutoffEqualsFreezeAt, true);
    assert.equal(snap.adminCutoffEqualsEndAt, true);
    assert.equal(snap.publicParticipantCount, 3);
    assert.equal(snap.publicAuthoritativeRecords, 2);
    assert.equal(snap.publicAlive.solved, 0);
    assert.equal(snap.publicAlive.attempts, 0);
    assert.equal(snap.publicAlive.cellSolved, false);
    assert.equal(snap.adminAlive.solved, 1);
    assert.equal(snap.adminAlive.attempts, 1);
    assert.equal(snap.adminAlive.penaltyMinutes, 10);
    assert.equal(snap.adminAlive.cellSolved, true);
    assert.equal(snap.publicDave.solved, 1);
    assert.equal(snap.adminDave.solved, 1);
    assert.deepEqual(snap.publicRowOrderUids, [204, 201, 202]);
    assert.deepEqual(snap.adminRowOrderUids, [204, 201, 202]);
    assert.deepEqual(snap.publicRanks, [{ uid: 204, rank: 1 }, { uid: 201, rank: 2 }, { uid: 202, rank: 2 }]);
    assert.deepEqual(snap.adminRanks, [{ uid: 204, rank: 1 }, { uid: 201, rank: 2 }, { uid: 202, rank: 3 }]);

    // Leak scan + honest practice aggregate finding.
    const leak = liveHttp.leakScan;
    assert.equal(leak.allPublicResponsesClean, true);
    assert.equal(leak.sentinelsCheckedCount, 2);
    for (const surface of [
        'publicBoard',
        'publicExport',
        'contestList',
        'contestDetail',
        'clarifications',
        'practiceLeaderboard',
    ]) {
        assert.equal(leak[surface].clean, true, `${surface} leak scan clean`);
        assert.equal(leak[surface].leakCount, 0, `${surface} leak count`);
    }
    assert.equal(leak.notificationProbeStatus, 404);
    assert.equal(leak.notificationProbeCode, 'ROUTE_NOT_FOUND');
    assert.equal(leak.notificationEndpointPresent, false);
    assert.equal(leak.practiceAggregateIncludesFrozenResult, true);
    assert.equal(leak.practiceFrozenParticipantSolved, 1);

    // Rejudge during freeze.
    const rejudge = liveHttp.rejudgeDuringFreeze;
    assert.equal(rejudge.authorRejudgeStatus, 403);
    assert.equal(rejudge.adminRejudgeStatus, 200);
    assert.equal(rejudge.rejudgeQueuedLifecycle, 'queued');
    assert.equal(rejudge.rejudgeGeneration, 2);
    assert.equal(rejudge.recordAfterRejudgeVerdict, 'WA');
    assert.equal(rejudge.recordAfterRejudgeLifecycle, 'finished');
    assert.equal(rejudge.historySnapshotCount, 1);
    assert.equal(rejudge.publicFrozenAfter, true);
    assert.equal(rejudge.adminFrozenAfter, false);
    assert.equal(rejudge.publicHiddenAfterRejudge, true);
    assert.equal(rejudge.adminReflectsRejudgeVerdict, true);
    assert.equal(rejudge.publicFreezeVersionChangedAfterRejudge, true);
    assert.equal(rejudge.adminFreezeVersionChangedAfterRejudge, true);
    assert.equal(rejudge.publicEtagChangedAfterRejudge, true);
    assert.equal(rejudge.practiceAfterRejudge.participantSolved, 0);
    assert.equal(rejudge.practiceAfterRejudge.participantSubmissions, 1);

    // Boundary board + unfreeze rebuild parity.
    const boundary = liveHttp.closeBoundaryBoardService;
    assert.equal(boundary.comparisons, 6);
    assert.equal(boundary.mismatchCount, 0);
    assert.equal(boundary.endAtExclusiveRecordUid303SolvedAllOffsets, true);
    assert.deepEqual(boundary.cells.map((cell) => [cell.offsetMs, cell.state, cell.publicFrozen, cell.adminFrozen, cell.publicUid302Solved]), [
        [-1, 'running', true, false, 0],
        [0, 'ended', false, false, 1],
        [1, 'ended', false, false, 1],
    ]);
    assert.equal(liveHttp.unfreezeRebuild.mismatchCount, 0);
    assert.equal(liveHttp.unfreezeRebuild.postEndFrozen, false);
    assert.equal(liveHttp.unfreezeRebuild.aliveSolved, 0);
    assert.equal(liveHttp.unfreezeRebuild.aliveAttempts, 1);
    assert.equal(liveHttp.unfreezeRebuild.servicePublicEqualsDomain, true);
    assert.equal(liveHttp.unfreezeRebuild.servicePublicEqualsAdminFull, true);
    assert.equal(liveHttp.liveHttpUnfreeze.mismatchCount, 0);
    assert.equal(liveHttp.liveHttpUnfreeze.publicBoardFrozen, false);
    assert.equal(liveHttp.liveHttpUnfreeze.publicRowsEqualDomainComputed, true);
    assert.deepEqual(liveHttp.liveHttpUnfreeze.publicRowOrderUids, [301, 302, 303]);
    assert.equal(liveHttp.liveHttpUnfreeze.uid302Solved, 1);
    assert.equal(liveHttp.liveHttpUnfreeze.uid303Solved, 0);

    // Closed surfaces: public frozen export, staff-only full export, pagination and cache validators.
    const surfaces = liveHttp.surfaceAvailability;
    assert.equal(surfaces.exportEndpointPresent, true);
    assert.equal(surfaces.exportProbeGuestStatus, 200);
    assert.equal(surfaces.exportProbeGuestFrozen, true);
    assert.equal(surfaces.exportProbeGuestProjectionMode, 'public_frozen');
    assert.equal(surfaces.exportProbeGuestLeakClean, true);
    assert.equal(surfaces.exportProbeGuestHasFreezeVersion, true);
    assert.equal(surfaces.exportProbeGuestEtagPresent, true);
    assert.equal(surfaces.exportProbeGuestEtagMatchesScoreboard, true);
    assert.equal(surfaces.exportProbeGuestRow201Solved, 0);
    assert.equal(surfaces.exportProbeGuestRow201Attempts, 0);
    assert.equal(surfaces.exportProbeGuestFullStatus, 403);
    assert.equal(surfaces.exportProbeGuestFullCode, 'PERMISSION_DENIED');
    assert.equal(surfaces.exportProbeLearnerFullStatus, 403);
    assert.equal(surfaces.exportProbeLearnerFullCode, 'PERMISSION_DENIED');
    assert.equal(surfaces.exportProbeAdminFullStatus, 200);
    assert.equal(surfaces.exportProbeAdminFullFrozen, false);
    assert.equal(surfaces.exportProbeAdminFullProjectionMode, 'staff_live');
    assert.equal(surfaces.exportProbeAdminFullEtagMatchesAdminFull, true);
    assert.equal(surfaces.exportProbeAdminFullFreezeVersionMatchesAdminFull, true);

    assert.equal(surfaces.paginationPresent, true);
    assert.equal(surfaces.paginatedBoardStatus, 200);
    assert.equal(surfaces.paginatedBoardPage, 2);
    assert.equal(surfaces.paginatedBoardLimit, 1);
    assert.equal(surfaces.paginatedBoardTotal, 3);
    assert.equal(surfaces.paginatedBoardParticipantCount, 3);
    assert.equal(surfaces.paginatedBoardRowCount, 1);
    assert.equal(surfaces.paginatedBoardHasMore, true);
    assert.deepEqual(surfaces.paginatedBoardRowUids, [201]);
    assert.equal(surfaces.paginatedBoardPage1HasMore, true);
    assert.equal(surfaces.paginatedBoardPage3HasMore, false);
    assert.equal(surfaces.paginatedBoardRowsMatchUnpaginatedSlices, true);
    assert.equal(surfaces.paginatedBoardFreezeVersionEqualsUnpaginated, true);
    assert.equal(surfaces.paginatedBoardEtagDiffersFromFull, true);
    assert.equal(surfaces.paginatedBoardCacheControl, 'private, no-cache');
    assert.equal(surfaces.paginationQueryHonored, true);
    assert.equal(surfaces.invalidBoardPageStatus, 400);
    assert.equal(surfaces.invalidBoardPageCode, 'INVALID_PAGE');
    assert.equal(surfaces.invalidBoardLimitStatus, 400);
    assert.equal(surfaces.invalidBoardLimitCode, 'INVALID_LIMIT');
    assert.equal(surfaces.listPaginationPresent, true);
    assert.equal(surfaces.listPaginationStatus, 200);
    assert.equal(surfaces.listPaginationPage, 2);
    assert.equal(surfaces.listPaginationLimit, 1);
    assert.equal(surfaces.listPaginationItemCount, 1);
    assert.equal(surfaces.listPaginationTotal, 3);
    assert.equal(surfaces.listPaginationHasMore, true);
    assert.equal(surfaces.listPaginationFieldsValid, true);
    assert.equal(surfaces.listPaginationSliceMatchesDefault, true);
    assert.equal(surfaces.listDefaultOmitsPaginationFields, true);
    assert.equal(surfaces.invalidListPageStatus, 400);
    assert.equal(surfaces.invalidListPageCode, 'INVALID_PAGE');
    assert.equal(surfaces.invalidListLimitStatus, 400);
    assert.equal(surfaces.invalidListLimitCode, 'INVALID_LIMIT');
    assert.equal(surfaces.notificationEndpointPresent, false);

    const cache = liveHttp.cacheState;
    assert.equal(cache.publicScoreboardCacheControl, 'private, no-cache');
    assert.equal(cache.publicScoreboardVary, 'Cookie, Authorization');
    assert.equal(cache.publicScoreboardVaryIncludesCookie, true);
    assert.equal(cache.publicScoreboardVaryIncludesAuthorization, true);
    assert.equal(cache.publicScoreboardEtagPresent, true);
    assert.equal(cache.publicScoreboardEtagStrongQuoted, true);
    assert.equal(cache.publicScoreboardHasFreezeVersion, true);
    assert.equal(cache.publicFreezeVersionAudience, 'public_frozen');
    assert.equal(cache.publicFreezeVersionStableAcrossReads, true);
    assert.equal(cache.publicEtagStableAcrossReads, true);
    assert.equal(cache.publicScoreboardEtagMatchesExport, true);
    assert.equal(cache.publicConditionalIfNoneMatchStatus, 304);
    assert.equal(cache.publicConditionalIfNoneMatchBodyEmpty, true);
    assert.equal(cache.publicConditionalIfNoneMatchEtagHeaderMatches, true);
    assert.equal(cache.publicConditionalWeakIfNoneMatchStatus, 304);
    assert.equal(cache.exportConditionalIfNoneMatchStatus, 304);
    assert.equal(cache.staleIfNoneMatchStatus, 200);
    assert.equal(cache.adminScoreboardCacheControl, 'private, no-store');
    assert.equal(cache.adminScoreboardVary, 'Cookie, Authorization');
    assert.equal(cache.adminScoreboardVaryIncludesCookie, true);
    assert.equal(cache.adminScoreboardVaryIncludesAuthorization, true);
    assert.equal(cache.adminScoreboardEtagPresent, true);
    assert.equal(cache.adminScoreboardEtagDiffersFromPublic, true);
    assert.equal(cache.adminScoreboardHasFreezeVersion, true);
    assert.equal(cache.adminFreezeVersionAudience, 'staff_live');
    assert.equal(cache.adminFreezeVersionDiffersFromPublic, true);
    assert.equal(cache.adminConditionalIfNoneMatchStatus, 304);
    assert.equal(cache.adminConditionalIfNoneMatchBodyEmpty, true);
    assert.equal(cache.adminConditionalCacheControl, 'private, no-store');
    assert.equal(cache.listCacheControl, 'no-store');
    assert.equal(cache.listEtagAbsent, true);
    assert.equal(cache.detailCacheControl, 'no-store');
    assert.equal(cache.detailEtagAbsent, true);
    assert.equal(cache.serverCacheVersionBindingPresent, true);
    assert.equal(cache.scoreboardHasFreezeVersionField, true);
    assert.equal(cache.scoreboardHasCacheKeyField, false);
    assert.equal(cache.freezeVersionChangesAfterRejudge, true);
    assert.equal(cache.adminFreezeVersionChangesAfterRejudge, true);
    assert.equal(cache.policyFreezeVersionStable, true);
    assert.equal(cache.policyFreezeVersionChangesWithFreezeAt, true);

    // Live HTTP close-boundary 3x3 matrix proves all 9 combinations with zero leaked frozen verdicts.
    const closeHttp = liveHttp.closeBoundaryHttp;
    assert.equal(closeHttp.combinationCount, 9);
    assert.equal(closeHttp.allNineCombinationsVerified, true);
    assert.equal(closeHttp.leakedFrozenVerdictsTotal, 0);
    assert.equal(closeHttp.boardExportEtagEqualAllOffsets, true);
    assert.equal(closeHttp.boardPageEtagDifferAllOffsets, true);
    assert.equal(closeHttp.freezeVersionStableAcrossSurfacesAllOffsets, true);
    assert.deepEqual(closeHttp.cacheControlAllOffsets, ['private, no-cache']);
    assert.deepEqual(closeHttp.varyAllOffsets, ['Cookie, Authorization']);
    assert.deepEqual(
        closeHttp.cells.map((cell) => [
            cell.offsetMs,
            cell.state,
            cell.boardFrozen,
            cell.pageFrozen,
            cell.exportFrozen,
            cell.boardUid302Solved,
            cell.pageUid302Solved,
            cell.exportUid302Solved,
            cell.uid303Solved,
        ]),
        [
            [-1, 'running', true, true, true, 0, 0, 0, 0],
            [0, 'ended', false, false, false, 1, 1, 1, 0],
            [1, 'ended', false, false, false, 1, 1, 1, 0],
        ],
    );
    assert.equal(closeHttp.cells.every((cell) => cell.leakedFrozenVerdicts === 0), true);

    // TC-40 live matrix is complete; the unchanged pure policy matrix still reports its model gap.
    assert.equal(tc40.combinationsExercised, 9);
    assert.equal(tc40.combinationsRequired, 9);
    assert.equal(tc40.complete, true);
    assert.equal(tc40.exportSurfacePresent, true);
    assert.equal(tc40.scoreboardPaginationSurfacePresent, true);
    assert.equal(tc40.contestListPaginationSurfacePresent, true);
    assert.equal(tc40.freezeVersionCacheBindingPresent, true);
    assert.equal(tc40.conditional304Supported, true);
    assert.equal(liveHttp.tc40PolicyMatrix.cells.length, 9);
    assert.equal(liveHttp.tc40PolicyMatrix.supportedCellCount, 3);
    assert.equal(liveHttp.tc40PolicyMatrix.unsupportedCellCount, 6);

    // Deliverable + boundary labels.
    assert.equal(deliverableEvidence.normalizedTimeTablePresent, true);
    assert.equal(deliverableEvidence.publicAdminSnapshotPresent, true);
    assert.equal(deliverableEvidence.postUnfreezeRebuildMismatchCount, 0);
    assert.equal(deliverableEvidence.liveHttpUnfreezeMismatchCount, 0);
    assert.equal(deliverableEvidence.rejudgeDuringFreezeMeasured, true);
    assert.equal(boundaries.springLiveServer, 'NOT_RUN_SPRING_LIVE');
    assert.equal(boundaries.externalSandboxLinux, 'NOT_RUN_EXTERNAL_SANDBOX');
    assert.equal(boundaries.ciGithubActions, 'NOT_RUN_CI');
    assert.equal(boundaries.ownerSignOff, 'PENDING_HUMAN');
    assert.equal(boundaries.physicalDeviceAndroidBackground, 'NOT_RUN_DEVICE');
    assert.deepEqual(boundaries.missingSurfacesAtHead, ['contest-notifications']);
    assert.deepEqual(boundaries.closedSurfaceGapsAtHead, [
        'contest-export',
        'scoreboard-pagination',
        'contest-list-pagination',
        'server-cache-freeze-version-binding',
        'etag-conditional-304',
    ]);
    assert.equal(boundaries.port8888Used, false);
    assert.equal(boundaries.productionMongoUsed, false);
    assert.equal(boundaries.dockerUsed, false);
});
