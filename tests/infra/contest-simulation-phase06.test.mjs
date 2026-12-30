import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

import { runAudit, EVIDENCE_REL } from '../../infra/release/contest-simulation-phase06-audit.mjs';
import {
    CLOCK_GUARD_REASONS,
    CONTEST_PHASES,
    clockGuard,
    deadlineDecision,
    filterVisibleRecords,
    findForbiddenMarkers,
    isRecordVisible,
    leakCheck,
    phaseAt,
    projectionView,
    recordBinding,
    verifyEditMapping,
} from '../spec-models/domain/contest-simulation-model.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const MODEL_PATH = resolve(ROOT, 'tests/spec-models/domain/contest-simulation-model.mjs');

const START = new Date('2026-01-01T10:00:00.000Z');
const FREEZE = new Date('2026-01-01T11:00:00.000Z');
const END = new Date('2026-01-01T12:00:00.000Z');
const CONTEST = Object.freeze({ status: 'published', startAt: START, endAt: END, freezeAt: FREEZE });
const at = (base, delta) => new Date(+base + delta);

test('06I pure phase model: start/freeze/end boundaries at +/-1ms, archived and no-freeze contests', () => {
    assert.equal(phaseAt(CONTEST, at(START, -1)), CONTEST_PHASES.UPCOMING);
    assert.equal(phaseAt(CONTEST, at(START, 0)), CONTEST_PHASES.RUNNING);
    assert.equal(phaseAt(CONTEST, at(FREEZE, -1)), CONTEST_PHASES.RUNNING);
    assert.equal(phaseAt(CONTEST, at(FREEZE, 0)), CONTEST_PHASES.FROZEN);
    assert.equal(phaseAt(CONTEST, at(END, -1)), CONTEST_PHASES.FROZEN);
    assert.equal(phaseAt(CONTEST, at(END, 0)), CONTEST_PHASES.ENDED);
    assert.equal(phaseAt(CONTEST, at(END, 1)), CONTEST_PHASES.ENDED);
    assert.equal(phaseAt({ ...CONTEST, status: 'archived' }, at(FREEZE, 0)), CONTEST_PHASES.ARCHIVED);
    const noFreeze = { status: 'published', startAt: START, endAt: END, freezeAt: null };
    assert.equal(phaseAt(noFreeze, at(FREEZE, 0)), CONTEST_PHASES.RUNNING);
    assert.throws(() => phaseAt(CONTEST, 'not-a-date'), /INVALID_INSTANT/);

    const duringFreeze = at(FREEZE, 1000);
    assert.deepEqual(projectionView(CONTEST, duringFreeze, false), {
        frozen: true,
        cutoffAtMs: +FREEZE,
        endAtMs: +END,
        freezeAtMs: +FREEZE,
    });
    assert.equal(projectionView(CONTEST, duringFreeze, true).frozen, false);
    assert.equal(projectionView(CONTEST, duringFreeze, true).cutoffAtMs, +END);
    assert.equal(projectionView(CONTEST, at(END, 0), false).frozen, false);
    assert.equal(projectionView(CONTEST, at(FREEZE, -1), false).frozen, false);
});

test('06I pure freeze visibility filter hides post-freeze records publicly, reveals for staff, and reveals after end', () => {
    const times = [
        at(START, -1),
        at(START, 0),
        at(FREEZE, -1),
        at(FREEZE, 0),
        at(END, -1),
        at(END, 0),
        at(END, 1),
    ];
    const duringFreeze = at(FREEZE, 1000);
    assert.deepEqual(
        times.map((t) => isRecordVisible(CONTEST, t, duringFreeze, false)),
        [false, true, true, false, false, false, false],
    );
    assert.deepEqual(
        times.map((t) => isRecordVisible(CONTEST, t, duringFreeze, true)),
        [false, true, true, true, true, false, false],
    );
    assert.deepEqual(
        times.map((t) => isRecordVisible(CONTEST, t, at(END, 1), false)),
        [false, true, true, true, true, false, false],
    );
    assert.deepEqual(
        times.map((t) => isRecordVisible(CONTEST, t, at(FREEZE, -1), false)),
        [false, true, true, true, true, false, false],
    );
    const records = times.map((t, index) => ({ createdAt: t, id: index }));
    const snapshot = records.map((r) => r.id);
    const visible = filterVisibleRecords(CONTEST, records, duringFreeze, false);
    assert.deepEqual(visible.map((r) => r.id), [1, 2]);
    assert.deepEqual(records.map((r) => r.id), snapshot);
    assert.equal(isRecordVisible(CONTEST, undefined, duringFreeze, true), false);
    assert.deepEqual(filterVisibleRecords(CONTEST, null, duringFreeze, false), []);
});

test('06I pure server-clock guard derives midpoint delta and rejects invalid or skewed anchors', () => {
    const base = 1767261600000;
    const trusted = clockGuard({
        serverNow: new Date(base + 100 - 750),
        clientSentAt: new Date(base),
        clientReceivedAt: new Date(base + 200),
        maxSkewMs: 5000,
    });
    assert.deepEqual(trusted, {
        trusted: true,
        reason: CLOCK_GUARD_REASONS.OK,
        deltaMs: -750,
        roundTripMs: 200,
    });
    const edge = clockGuard({
        serverNow: new Date(base + 100 + 5000),
        clientSentAt: new Date(base),
        clientReceivedAt: new Date(base + 200),
        maxSkewMs: 5000,
    });
    assert.equal(edge.trusted, true);
    assert.equal(edge.deltaMs, 5000);
    const over = clockGuard({
        serverNow: new Date(base + 100 + 5001),
        clientSentAt: new Date(base),
        clientReceivedAt: new Date(base + 200),
        maxSkewMs: 5000,
    });
    assert.equal(over.trusted, false);
    assert.equal(over.reason, CLOCK_GUARD_REASONS.SKEW_EXCEEDED);
    const slow = clockGuard({
        serverNow: new Date(base + 100),
        clientSentAt: new Date(base),
        clientReceivedAt: new Date(base + 5001),
        maxSkewMs: 5000,
        maxRoundTripMs: 5000,
    });
    assert.equal(slow.trusted, false);
    assert.equal(slow.reason, CLOCK_GUARD_REASONS.ROUND_TRIP_TOO_LARGE);
    const badServer = clockGuard({
        serverNow: 'not-a-date',
        clientSentAt: new Date(base),
        clientReceivedAt: new Date(base + 100),
    });
    assert.equal(badServer.trusted, false);
    assert.equal(badServer.reason, CLOCK_GUARD_REASONS.INVALID_SERVER_TIME);
    const badClient = clockGuard({
        serverNow: new Date(base),
        clientSentAt: new Date(base + 100),
        clientReceivedAt: new Date(base),
    });
    assert.equal(badClient.trusted, false);
    assert.equal(badClient.reason, CLOCK_GUARD_REASONS.INVALID_CLIENT_CLOCK);
});

test('06I pure near-deadline rule closes registration and scoring exactly at endAt and scores [startAt, endAt)', () => {
    const beforeEnd = deadlineDecision(CONTEST, at(END, -1));
    assert.equal(beforeEnd.registrationAllowed, true);
    assert.equal(beforeEnd.recordScoringEligible, true);
    assert.equal(beforeEnd.inContestWindow, true);
    assert.equal(beforeEnd.marginToEndMs, 1);
    assert.equal(beforeEnd.phase, CONTEST_PHASES.FROZEN);
    const atEnd = deadlineDecision(CONTEST, at(END, 0));
    assert.equal(atEnd.phase, CONTEST_PHASES.ENDED);
    assert.equal(atEnd.registrationAllowed, false);
    assert.equal(atEnd.recordScoringEligible, false);
    assert.equal(atEnd.inContestWindow, false);
    const afterEnd = deadlineDecision(CONTEST, at(END, 1));
    assert.equal(afterEnd.registrationAllowed, false);
    assert.equal(afterEnd.recordScoringEligible, false);
    const noFreeze = { status: 'published', startAt: START, endAt: END, freezeAt: null };
    const beforeStart = deadlineDecision(noFreeze, at(START, -1));
    assert.equal(beforeStart.phase, CONTEST_PHASES.UPCOMING);
    assert.equal(beforeStart.registrationAllowed, true);
    assert.equal(beforeStart.recordScoringEligible, false);
    const atStart = deadlineDecision(noFreeze, at(START, 0));
    assert.equal(atStart.phase, CONTEST_PHASES.RUNNING);
    assert.equal(atStart.recordScoringEligible, true);
    const archived = deadlineDecision({ ...CONTEST, status: 'archived' }, at(START, 1));
    assert.equal(archived.registrationAllowed, false);
});

test('06I pure edit mapping keeps old records on rev1, moves active pointer to rev2 and binds new records to rev2', () => {
    const oldRow = {
        codenavi: { revisionId: 'rev-one', revisionDigest: 'sha-one', lifecycle: 'finished', verdict: 'AC' },
        code: 'old-source',
    };
    const newRow = {
        codenavi: { revisionId: 'rev-two', revisionDigest: 'sha-two', lifecycle: 'finished', verdict: 'AC' },
        code: 'new-source',
    };
    assert.deepEqual(recordBinding(oldRow), {
        revisionId: 'rev-one',
        revisionDigest: 'sha-one',
        source: 'old-source',
        verdict: 'AC',
        lifecycle: 'finished',
    });
    const valid = verifyEditMapping({
        oldBefore: oldRow,
        oldAfter: oldRow,
        newRecord: newRow,
        oldRevisionId: 'rev-one',
        newRevisionId: 'rev-two',
        activeRevisionId: 'rev-two',
        oldSource: 'old-source',
        newSource: 'new-source',
    });
    assert.equal(valid.ok, true);
    assert.deepEqual(valid.violations, []);
    const drifted = verifyEditMapping({
        oldBefore: oldRow,
        oldAfter: newRow,
        newRecord: newRow,
        oldRevisionId: 'rev-one',
        newRevisionId: 'rev-two',
        activeRevisionId: 'rev-two',
    });
    assert.equal(drifted.ok, false);
    assert.ok(drifted.violations.includes('oldKeptOriginalRevision'));
    const wrongNew = verifyEditMapping({
        oldBefore: oldRow,
        oldAfter: oldRow,
        newRecord: oldRow,
        oldRevisionId: 'rev-one',
        newRevisionId: 'rev-two',
        activeRevisionId: 'rev-one',
    });
    assert.equal(wrongNew.ok, false);
    assert.ok(wrongNew.violations.includes('newBoundToNewRevision'));
    assert.ok(wrongNew.violations.includes('activeRevisionIsNew'));
    const sameRevision = verifyEditMapping({
        oldBefore: oldRow,
        oldAfter: oldRow,
        newRecord: oldRow,
        oldRevisionId: 'rev-one',
        newRevisionId: 'rev-one',
        activeRevisionId: 'rev-one',
    });
    assert.equal(sameRevision.checks.revisionsDistinct, false);
});

test('06I pure leak checker detects nested private markers and stays quiet on clean payloads', () => {
    const markers = ['MODEL_HIDDEN_INPUT', 'MODEL_REFERENCE'];
    assert.equal(leakCheck({ board: [{ solved: true }], title: 'Contest' }, markers).clean, true);
    const leaky = { board: [{ source: 'prefix MODEL_REFERENCE suffix' }], nested: [['ok', { deep: 'MODEL_HIDDEN_INPUT' }]] };
    const report = leakCheck(leaky, markers);
    assert.equal(report.clean, false);
    assert.equal(report.leakCount, 2);
    assert.deepEqual(findForbiddenMarkers(leaky, []), []);
    assert.deepEqual(findForbiddenMarkers(leaky, ['']), []);
    assert.deepEqual(findForbiddenMarkers(leaky, ['MODEL_REFERENCE']), ['MODEL_REFERENCE']);
    const self = { alpha: 1 };
    self.loop = self;
    assert.deepEqual(findForbiddenMarkers(self, ['nothing']), []);
});

test('06I model module is pure: zero imports and zero DOM globals', () => {
    const source = readFileSync(MODEL_PATH, 'utf8').replace(/\r\n/g, '\n');
    const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    assert.equal(/^\s*import\s/m.test(code), false, 'model must have no import statements');
    assert.equal(/^\s*export\s+.*\s+from\s+/m.test(code), false, 'model must have no re-exports');
    assert.equal(/\brequire\s*\(/.test(code), false, 'model must have no require calls');
    for (const globalName of ['window', 'document', 'localStorage', 'sessionStorage', 'navigator', 'fetch']) {
        assert.equal(new RegExp(`\\b${globalName}\\b`).test(code), false, `model must not reference ${globalName}`);
    }
    assert.match(source, /export function phaseAt/);
    assert.match(source, /export function projectionView/);
    assert.match(source, /export function clockGuard/);
    assert.match(source, /export function deadlineDecision/);
    assert.match(source, /export function verifyEditMapping/);
    assert.match(source, /export function leakCheck/);
});

test('06I clean-HEAD contest simulation: frozen scoreboard, near-deadline submit and problem edit match committed evidence', { timeout: 110000 }, async () => {
    const live = await runAudit();
    const committed = JSON.parse(readFileSync(resolve(ROOT, EVIDENCE_REL), 'utf8').replace(/\r\n/g, '\n'));
    assert.deepEqual(live.summary, committed.summary, 'deterministic canonical evidence matches committed JSON');

    const sim = live.summary.contestSimulation;
    assert.equal(live.schemaVersion, 1);
    assert.deepEqual(sim.liveSubPartsProven, {
        frozenScoreboard: true,
        nearDeadlineSubmit: true,
        problemEdit: true,
    });
    assert.equal(sim.httpSurface.serverErrorCount, 0);
    assert.equal(sim.httpSurface.learnerCreateContestStatus, 403);
    assert.equal(sim.httpSurface.learnerCreateContestCode, 'PERMISSION_DENIED');
    assert.deepEqual(sim.authoringSetup.statuses, {
        create: [201, 201, 201],
        validate: [200, 200, 200],
        publish: [200, 200, 200],
    });

    const frozen = sim.frozenScoreboard;
    assert.equal(frozen.contestCreateStatus, 201);
    assert.equal(frozen.creationState, 'running');
    assert.equal(frozen.windowValid, true);
    assert.deepEqual(frozen.registrationStatuses, { learnerA: 200, learnerB: 200 });
    assert.equal(frozen.preFreezeSubmissionStatus, 202);
    assert.equal(frozen.preFreezeVerdict, 'AC');
    assert.equal(frozen.preFreezeCreatedBeforeFreeze, true);
    assert.equal(frozen.frozenPhaseObservedBeforeEnd, true);
    assert.equal(frozen.frozenSubmissionStatus, 202);
    assert.equal(frozen.frozenSubmissionVerdict, 'AC');
    assert.equal(frozen.frozenSubmissionCreatedAtOrAfterFreeze, true);
    assert.equal(frozen.frozenSubmissionBeforeEnd, true);
    const frozenPublic = frozen.publicBoardDuringFreeze;
    assert.equal(frozenPublic.status, 200);
    assert.equal(frozenPublic.frozen, true);
    assert.equal(frozenPublic.cutoffMatchesFreeze, true);
    assert.equal(frozenPublic.participantCount, 2);
    assert.equal(frozenPublic.authoritativeRecords, 2);
    assert.equal(frozenPublic.learnerASolved, 1);
    assert.equal(frozenPublic.learnerBSolved, 0);
    assert.equal(frozenPublic.learnerBAttempts, 0);
    assert.equal(frozenPublic.learnerBProblemSolved, false);
    assert.equal(frozenPublic.learnerBProblemAttempts, 0);
    assert.equal(frozenPublic.frozenAchievementAbsent, true);
    const frozenFull = frozen.adminFullBoardDuringFreeze;
    assert.equal(frozenFull.status, 200);
    assert.equal(frozenFull.frozen, false);
    assert.equal(frozenFull.cutoffMatchesEnd, true);
    assert.equal(frozenFull.learnerASolved, 1);
    assert.equal(frozenFull.learnerBSolved, 1);
    assert.equal(frozenFull.learnerBAttempts, 1);
    assert.equal(frozenFull.learnerBProblemSolved, true);
    assert.equal(frozenFull.frozenAchievementRevealed, true);
    assert.equal(frozen.learnerFullBoardStatus, 403);
    assert.equal(frozen.learnerFullBoardCode, 'PERMISSION_DENIED');
    const frozenAfter = frozen.publicBoardAfterEnd;
    assert.equal(frozenAfter.status, 200);
    assert.equal(frozenAfter.frozen, false);
    assert.equal(frozenAfter.cutoffMatchesEnd, true);
    assert.equal(frozenAfter.learnerBSolved, 1);
    assert.equal(frozenAfter.projectionAuthoritativeRecords, 2);
    assert.equal(frozenAfter.sourceFinishedSubmitRecords, 2);
    assert.equal(frozenAfter.sourceInWindowRecords, 2);
    assert.equal(frozenAfter.matchesSourceRecords, true);
    assert.equal(frozenAfter.adminFullMatchesPublicAfterEnd, true);
    assert.equal(frozen.allSubChecksPass, true);

    const deadline = sim.nearDeadline;
    assert.equal(deadline.contestCreateStatus, 201);
    assert.equal(deadline.creationState, 'running');
    assert.equal(deadline.durationExactlyMinimum, true);
    assert.equal(deadline.registrationStatusBeforeEnd, 200);
    assert.equal(deadline.preDeadlineSubmit.status, 202);
    assert.equal(deadline.preDeadlineSubmit.verdict, 'AC');
    assert.equal(deadline.preDeadlineSubmit.createdBeforeEnd, true);
    assert.equal(deadline.preDeadlineSubmit.withinWindow, true);
    assert.equal(deadline.afterEndDetailState, 'ended');
    assert.equal(deadline.postDeadlineSubmit.admissionStatus, 202);
    assert.equal(deadline.postDeadlineSubmit.verdict, 'AC');
    assert.equal(deadline.postDeadlineSubmit.createdAtOrAfterEnd, true);
    assert.equal(deadline.postDeadlineSubmit.contestScopedRejectionImplementedAtHead, false);
    assert.equal(deadline.postDeadlineSubmit.excludedFromScoreboardProjection, true);
    const deadlineBoard = deadline.publicBoardAfterEnd;
    assert.equal(deadlineBoard.status, 200);
    assert.equal(deadlineBoard.frozen, false);
    assert.equal(deadlineBoard.participantCount, 1);
    assert.equal(deadlineBoard.learnerSolved, 1);
    assert.equal(deadlineBoard.learnerAttempts, 1);
    assert.equal(deadlineBoard.projectionAuthoritativeRecords, 1);
    assert.equal(deadlineBoard.storeFinishedSubmitRecords, 2);
    assert.equal(deadlineBoard.storeInWindowRecords, 1);
    assert.equal(deadlineBoard.postDeadlineRecordExcluded, true);
    assert.equal(deadlineBoard.standingsUnchangedByLateRecord, true);
    assert.equal(deadline.registerAfterEndStatus, 409);
    assert.equal(deadline.registerAfterEndCode, 'CONTEST_ENDED');
    assert.equal(deadline.lateRegistrationRejected, true);
    assert.equal(deadline.allSubChecksPass, true);

    const edit = sim.problemEdit;
    assert.equal(edit.contestCreateStatus, 201);
    assert.equal(edit.contestStateWhileEditing, 'running');
    assert.equal(edit.learnerRegistrationStatus, 200);
    assert.equal(edit.oldSubmission.admissionStatus, 202);
    assert.equal(edit.oldSubmission.verdict, 'AC');
    assert.equal(edit.oldSubmission.revisionMatchesRev1, true);
    assert.equal(edit.oldSubmission.sourceMatchesRev1, true);
    assert.equal(edit.oldSubmission.digestMatchesRev1, true);
    assert.equal(edit.beforeEdit.scoreboardStatus, 200);
    assert.equal(edit.beforeEdit.contestProblemTitleIsRev1, true);
    assert.equal(edit.beforeEdit.solved, 1);
    assert.equal(edit.beforeEdit.attempts, 1);
    assert.equal(edit.editFlow.draftCreateStatus, 201);
    assert.equal(edit.editFlow.draftInitialStatus, 'draft');
    assert.equal(edit.editFlow.rev2DistinctFromRev1, true);
    assert.equal(edit.editFlow.draftDidNotReplaceActiveBeforePublish, true);
    assert.equal(edit.editFlow.validateStatus, 200);
    assert.equal(edit.editFlow.validateResultStatus, 'validated');
    assert.equal(edit.editFlow.publishStatus, 200);
    assert.equal(edit.editFlow.publishResultStatus, 'published');
    assert.equal(edit.afterEdit.contestDetailStatus, 200);
    assert.equal(edit.afterEdit.contestProblemAvailable, true);
    assert.equal(edit.afterEdit.contestProblemTitleIsRev2, true);
    assert.equal(edit.afterEdit.catalogActiveRevisionIsRev2, true);
    assert.equal(edit.afterEdit.catalogTitleIsRev2, true);
    assert.equal(edit.afterEdit.oldRecordDetailStatus, 200);
    assert.equal(edit.afterEdit.oldRecordStillRev1, true);
    assert.equal(edit.afterEdit.oldRecordSourceStillRev1, true);
    assert.equal(edit.afterEdit.oldRecordVerdict, 'AC');
    assert.equal(edit.afterEdit.oldRecordDigestMatchesRev1, true);
    assert.equal(edit.newSubmission.admissionStatus, 202);
    assert.equal(edit.newSubmission.distinctRecordId, true);
    assert.equal(edit.newSubmission.verdict, 'AC');
    assert.equal(edit.newSubmission.revisionMatchesRev2, true);
    assert.equal(edit.newSubmission.sourceMatchesRev2, true);
    assert.equal(edit.newSubmission.digestMatchesRev2, true);
    assert.equal(edit.scoreboardAfterEdit.status, 200);
    assert.equal(edit.scoreboardAfterEdit.solved, 1);
    assert.equal(edit.scoreboardAfterEdit.attempts, 1);
    assert.equal(edit.scoreboardAfterEdit.penaltyUnchanged, true);
    assert.equal(edit.scoreboardAfterEdit.secondSolveAfterFirstIgnoredByReplay, true);
    assert.equal(edit.scoreboardAfterEdit.projectionAuthoritativeRecords, 2);
    assert.equal(edit.scoreboardAfterEdit.storeFinishedSubmitRecords, 2);
    assert.equal(edit.scoreboardAfterEdit.recordsNotLost, true);
    assert.equal(edit.oldRecordStillRev1AfterNewSubmission, true);
    assert.equal(edit.editMapping.ok, true);
    assert.equal(edit.editMapping.violationCount, 0);
    assert.deepEqual(Object.values(edit.leakChecks), [0, 0, 0, 0, 0, 0]);
    assert.equal(edit.allSubChecksPass, true);

    assert.equal(live.summary.pureModel.modelOk, true);
    assert.equal(live.summary.boundaries.humanStudy, 'NOT_RUN_HUMAN_STUDY');
    assert.equal(live.summary.boundaries.ownerSignOff, 'PENDING_HUMAN');
    assert.equal(live.summary.boundaries.springLiveServer, 'NOT_RUN_SPRING_LIVE');
    assert.equal(live.summary.boundaries.externalSandboxLinux, 'NOT_RUN_EXTERNAL_SANDBOX');
    assert.equal(live.summary.boundaries.ciGithubActions, 'NOT_RUN_CI');
    assert.equal(live.summary.boundaries.fixtureExecutorUsed, true);
    assert.equal(live.summary.boundaries.productionMongoUsed, false);
    assert.equal(live.summary.boundaries.dockerUsed, false);
    assert.equal(live.summary.boundaries.port8888Used, false);
});
