import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

import {
    RECEIPT_STATES,
    canonicalJson,
    checkQuotaConservation,
    classifyReceipt,
    evaluateIdempotencyAttempt,
    evaluateSerializedAttempt,
    fingerprintPayload,
    fingerprintSerializedPayload,
    fnv1a64Hex,
    normalizePayload,
    normalizeSerializedPayload,
} from '../../apps/web/src/domain/idempotency-receipt-model.mjs';
import { EVIDENCE_REL, runAudit } from '../../infra/release/admission-idempotency-phase03-audit.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const sha256Hex = (text) => createHash('sha256').update(text, 'utf8').digest('hex');

test('Phase 3 pure model: canonical JSON sorts keys, keeps array order and -0, rejects invalid values', () => {
    const value = {
        z: [3, 1, 2],
        a: { b: 2, a: 1 },
        m: 'xin chào',
        n: -0,
    };
    assert.equal(
        canonicalJson(value),
        '{"a":{"a":1,"b":2},"m":"xin chào","n":-0.0,"z":[3,1,2]}',
    );
    assert.deepEqual(normalizePayload(value), {
        a: { a: 1, b: 2 },
        m: 'xin chào',
        n: -0,
        z: [3, 1, 2],
    });
    assert.ok(Object.is(normalizePayload(value).n, -0));

    assert.throws(() => canonicalJson(undefined), { code: 'INVALID_IDEMPOTENCY_PAYLOAD' });
    assert.throws(() => canonicalJson(Number.NaN), { code: 'INVALID_IDEMPOTENCY_PAYLOAD' });
    assert.throws(() => canonicalJson(Number.POSITIVE_INFINITY), { code: 'INVALID_IDEMPOTENCY_PAYLOAD' });
    const cyclic = {};
    cyclic.self = cyclic;
    assert.throws(() => canonicalJson(cyclic), { code: 'INVALID_IDEMPOTENCY_PAYLOAD' });
    assert.throws(() => canonicalJson(new Date(0)), { code: 'INVALID_IDEMPOTENCY_PAYLOAD' });
});

test('Phase 3 pure model: raw JSON key order and whitespace normalize before fingerprint comparison', () => {
    const compact = '{"source":"print(1)","problemId":7,"idempotencyKey":"key-0001","runtimeId":"python","revisionId":"rev-1"}';
    const pretty = '{\n  "idempotencyKey": "key-0001",\n  "runtimeId": "python",\n  "revisionId": "rev-1",\n  "source": "print(1)",\n  "problemId": 7\n}';
    assert.notEqual(compact, pretty);
    assert.deepEqual(JSON.parse(compact), JSON.parse(pretty));
    assert.equal(normalizeSerializedPayload(compact), normalizeSerializedPayload(pretty));
    assert.equal(
        canonicalJson(JSON.parse(compact)),
        '{"idempotencyKey":"key-0001","problemId":7,"revisionId":"rev-1","runtimeId":"python","source":"print(1)"}',
    );

    const shaCompact = fingerprintSerializedPayload(compact, sha256Hex);
    const shaPretty = fingerprintSerializedPayload(pretty, sha256Hex);
    assert.equal(shaCompact, shaPretty);
    assert.equal(shaCompact, sha256Hex(normalizeSerializedPayload(compact)));
    assert.equal(shaCompact.length, 64);

    const fnvCompact = fingerprintSerializedPayload(compact);
    const fnvPretty = fingerprintSerializedPayload(pretty);
    assert.equal(fnvCompact, fnvPretty);
    assert.equal(fnvCompact, fnv1a64Hex(normalizeSerializedPayload(compact)));
    assert.match(fnvCompact, /^[a-f0-9]{16}$/);

    assert.equal(fingerprintPayload({ b: 1, a: 2 }), fingerprintPayload({ a: 2, b: 1 }));
    assert.notEqual(
        fingerprintPayload({ source: 'print(1)' }),
        fingerprintPayload({ source: 'print(2)' }),
    );
});

test('Phase 3 pure model: receipt state machine normalizes first then decides new/replay/conflict', () => {
    assert.equal(RECEIPT_STATES.NEW, 'new');
    assert.equal(RECEIPT_STATES.REPLAY_SAME, 'replay_same');
    assert.equal(RECEIPT_STATES.CONFLICT_CHANGED_PAYLOAD, 'conflict_changed_payload');
    assert.equal(classifyReceipt(null, 'fp-a'), RECEIPT_STATES.NEW);
    assert.equal(classifyReceipt(undefined, 'fp-a'), RECEIPT_STATES.NEW);
    assert.equal(classifyReceipt({ fingerprint: 'fp-a' }, 'fp-a'), RECEIPT_STATES.REPLAY_SAME);
    assert.equal(classifyReceipt('fp-a', 'fp-a'), RECEIPT_STATES.REPLAY_SAME);
    assert.equal(classifyReceipt({ fingerprint: 'fp-a' }, 'fp-b'), RECEIPT_STATES.CONFLICT_CHANGED_PAYLOAD);
    assert.throws(() => classifyReceipt(null, ''), TypeError);
    assert.throws(() => classifyReceipt({}, 'fp-a'), TypeError);

    const payloadA = { idempotencyKey: 'key-0001', source: 'print(1)', problemId: 7, revisionId: 'rev-1', runtimeId: 'python' };
    const payloadB = { runtimeId: 'python', revisionId: 'rev-1', problemId: 7, source: 'print(1)', idempotencyKey: 'key-0001' };
    const first = evaluateIdempotencyAttempt({ existingOperation: null, incomingPayload: payloadA, digestFn: sha256Hex });
    assert.equal(first.state, RECEIPT_STATES.NEW);
    assert.equal(first.shouldCreateRecord, true);
    assert.equal(first.shouldReplayReceipt, false);
    assert.equal(first.shouldRejectConflict, false);

    const rawReorder = '{\n  "runtimeId": "python",\n  "revisionId": "rev-1",\n  "problemId": 7,\n  "source": "print(1)",\n  "idempotencyKey": "key-0001"\n}';
    const replay = evaluateSerializedAttempt({
        existingOperation: { fingerprint: first.fingerprint },
        serializedPayload: rawReorder,
        digestFn: sha256Hex,
    });
    assert.equal(replay.state, RECEIPT_STATES.REPLAY_SAME);
    assert.equal(replay.fingerprint, first.fingerprint);
    assert.equal(replay.shouldCreateRecord, false);
    assert.equal(replay.shouldReplayReceipt, true);
    assert.equal(replay.shouldRejectConflict, false);

    const sameObjectReordered = evaluateIdempotencyAttempt({
        existingOperation: { fingerprint: first.fingerprint },
        incomingPayload: payloadB,
        digestFn: sha256Hex,
    });
    assert.equal(sameObjectReordered.state, RECEIPT_STATES.REPLAY_SAME);
    assert.equal(sameObjectReordered.fingerprint, first.fingerprint);

    const conflict = evaluateIdempotencyAttempt({
        existingOperation: { fingerprint: first.fingerprint },
        incomingPayload: { ...payloadA, source: 'print(2)' },
        digestFn: sha256Hex,
    });
    assert.equal(conflict.state, RECEIPT_STATES.CONFLICT_CHANGED_PAYLOAD);
    assert.equal(conflict.shouldCreateRecord, false);
    assert.equal(conflict.shouldReplayReceipt, false);
    assert.equal(conflict.shouldRejectConflict, true);
});

test('Phase 3 pure model: quota conservation helper only allows new admissions to move counters', () => {
    const newAdmission = checkQuotaConservation({
        recordsBefore: 0,
        recordsAfter: 1,
        jobsBefore: 0,
        jobsAfter: 1,
        operationsBefore: 0,
        operationsAfter: 1,
        quotaUsedBefore: 0,
        quotaUsedAfter: 1,
        expectedNewAdmissions: 1,
    });
    assert.equal(newAdmission.ok, true);
    assert.deepEqual(newAdmission.deltas, { records: 1, jobs: 1, operations: 1, quotaUsed: 1 });
    assert.deepEqual(newAdmission.violations, []);

    const replay = checkQuotaConservation({
        recordsBefore: 1,
        recordsAfter: 1,
        jobsBefore: 1,
        jobsAfter: 1,
        operationsBefore: 1,
        operationsAfter: 1,
        quotaUsedBefore: 1,
        quotaUsedAfter: 1,
        expectedNewAdmissions: 0,
    });
    assert.equal(replay.ok, true);

    const doubleQuota = checkQuotaConservation({
        recordsBefore: 0,
        recordsAfter: 1,
        jobsBefore: 0,
        jobsAfter: 1,
        operationsBefore: 0,
        operationsAfter: 1,
        quotaUsedBefore: 0,
        quotaUsedAfter: 2,
        expectedNewAdmissions: 1,
    });
    assert.equal(doubleQuota.ok, false);
    assert.equal(doubleQuota.violations.length, 1);
    assert.match(doubleQuota.violations[0], /quotaUsed delta 2 != expectedNewAdmissions 1/);

    const duplicateRecord = checkQuotaConservation({
        recordsBefore: 0,
        recordsAfter: 2,
        jobsBefore: 0,
        jobsAfter: 1,
        operationsBefore: 0,
        operationsAfter: 1,
        quotaUsedBefore: 0,
        quotaUsedAfter: 1,
        expectedNewAdmissions: 1,
    });
    assert.equal(duplicateRecord.ok, false);
    assert.match(duplicateRecord.violations.join('; '), /records delta 2/);
    assert.throws(
        () =>
            checkQuotaConservation({
                recordsBefore: -1,
                recordsAfter: 0,
                jobsBefore: 0,
                jobsAfter: 0,
                operationsBefore: 0,
                operationsAfter: 0,
                quotaUsedBefore: 0,
                quotaUsedAfter: 0,
                expectedNewAdmissions: 0,
            }),
        TypeError,
    );
});

test('Phase 3 clean-HEAD HTTP audit: normalization, shared-store reload replay and concurrent TC-03 are deterministic', { timeout: 90000 }, async () => {
    const live = await runAudit({ rootDir: ROOT });
    const committed = JSON.parse(readFileSync(resolve(ROOT, EVIDENCE_REL), 'utf8'));
    assert.deepEqual(live, committed, 're-run on clean HEAD must equal committed evidence JSON');

    assert.equal(live.schemaVersion, 1);
    assert.equal(live.evidenceClass, 'clean-head-real-http-createapp-memory-store-idempotency');
    assert.equal(live.scope.storeKind, 'MemoryStore');
    assert.equal(live.scope.reloadMode, 'shared-in-memory-store-simulated-reload-not-disk-restart');
    assert.equal(live.scope.httpPort, 'ephemeral-port-0-asserted-not-8888');

    const n = live.normalization;
    for (const kind of ['submit', 'run']) {
        const entry = n[kind];
        assert.equal(entry.rawBodiesDifferByKeyOrderAndWhitespace, true);
        assert.equal(entry.parsedBodiesDeepEqual, true);
        assert.equal(entry.firstStatus, 202);
        assert.equal(entry.secondStatus, 202);
        assert.equal(entry.sameRecordId, true);
        assert.equal(entry.recordIdShapeValid, true);
        assert.equal(entry.lifecycleAfterAdmission, 'queued');
        assert.equal(entry.verdictAfterAdmission, null);
        assert.equal(entry.recordsAddedByPair, 1);
        assert.equal(entry.tasksAddedByPair, 1);
        assert.equal(entry.operationsAddedByPair, 1);
        assert.equal(entry.countsAfterFirst.records, entry.countsAfterEquivalentReplay.records);
        assert.equal(entry.countsAfterFirst.tasks, entry.countsAfterEquivalentReplay.tasks);
        assert.equal(entry.countsAfterFirst.operations, entry.countsAfterEquivalentReplay.operations);
        assert.equal(entry.canonicalModelMatchesContract, true);
        assert.equal(entry.modelSha256MatchesServerDigest, true);
        assert.equal(entry.storedOperationFingerprintMatchesCanonical, true);
        assert.equal(entry.storedRecordRequestFingerprintMatches, true);
        assert.equal(entry.storedOperationKeyHashMatches, true);
        assert.equal(entry.storedOperationRecordIdMatches, true);
        assert.equal(entry.storedOperationReadyAtPresent, true);
        assert.equal(entry.storedOperationPendingRecordCleared, true);
        assert.match(entry.canonicalFingerprintSha256, /^[a-f0-9]{64}$/);
    }
    assert.equal(n.submit.purpose, 'submit');
    assert.equal(n.run.purpose, 'run');
    assert.equal(n.submit.route, 'submissions');
    assert.equal(n.run.route, 'submissions/runs');
    assert.notEqual(n.submit.canonicalFingerprintSha256, n.run.canonicalFingerprintSha256);
    assert.deepEqual(n.totalCountsAfterBothScenarios, {
        records: 2,
        tasks: 2,
        operations: 2,
        histories: 0,
        admissionLocks: 0,
    });

    const r = live.reloadReceipt;
    assert.equal(r.admissionStatusBeforeRestart, 202);
    assert.deepEqual(r.countsBeforeRestart, { records: 1, tasks: 1, operations: 1, histories: 0, admissionLocks: 0 });
    assert.deepEqual(r.countsAfterRestartBeforeRequests, r.countsBeforeRestart);
    assert.equal(r.sessionResolvedAfterRestart, true);
    assert.equal(r.sessionUserSameAfterRestart, true);
    assert.equal(r.csrfTokenPresentAfterRestart, true);
    assert.equal(r.operationMarkerSurvivedRestart, true);
    assert.equal(r.operationReadyAtSurvivedRestart, true);
    assert.equal(r.receiptReadAfterRestartStatus, 200);
    assert.equal(r.receiptReadAfterRestartSameRecordId, true);
    assert.equal(r.receiptReadAfterRestartLifecycle, 'queued');
    assert.equal(r.receiptReadAfterRestartSourceMatches, true);
    assert.equal(r.historyTotalAfterRestart, 1);
    assert.deepEqual(r.countsAfterReceiptLookup, r.countsAfterRestartBeforeRequests);
    assert.equal(r.replayAfterRestartStatus, 202);
    assert.equal(r.replayAfterRestartSameRecordId, true);
    assert.deepEqual(r.countsAfterReplayAfterRestart, r.countsAfterRestartBeforeRequests);
    assert.equal(r.additionalRecordsAfterReplay, 0);
    assert.equal(r.additionalTasksAfterReplay, 0);
    assert.equal(r.additionalOperationsAfterReplay, 0);

    const c = live.tc03Concurrent;
    assert.deepEqual(c.storeBarrier, {
        injectedThroughCreateAppStoreOption: true,
        targetCollection: 'codenavi.operations',
        targetCall: 'findOne before per-user/global admission locks',
        participantsRequired: 2,
        participantsArrived: 2,
        maxConcurrentPreLockReads: 2,
        releasedWhenBothArrived: true,
    });
    assert.deepEqual(c.concurrentResponses.statuses, [202, 202]);
    assert.equal(c.concurrentResponses.bothQueued202, true);
    assert.deepEqual(c.concurrentResponses.verdictsAfterAdmission, [null, null]);
    assert.deepEqual(c.concurrentResponses.purposes, ['submit', 'submit']);
    assert.deepEqual(c.concurrentResponses.modes, ['system_design', 'system_design']);
    assert.deepEqual(c.concurrentResponses.runtimes, ['sysdesign_sim', 'sysdesign_sim']);
    assert.equal(c.concurrentResponses.recordIdShapeValid, true);
    assert.equal(c.concurrentResponses.sameRecordIdAcrossBothResponses, true);
    assert.deepEqual(c.countsBefore, { records: 0, tasks: 0, operations: 0, histories: 0, admissionLocks: 0 });
    assert.deepEqual(c.countsAfterConcurrentPair, {
        records: 1,
        tasks: 1,
        operations: 1,
        histories: 0,
        admissionLocks: 0,
    });
    assert.equal(c.quotaLimitPerUser, 1);
    assert.deepEqual(c.quotaBefore, { activeRecords: 0, pendingOperations: 0, occupied: 0 });
    assert.deepEqual(c.quotaAfterConcurrentPair, { activeRecords: 1, pendingOperations: 0, occupied: 1 });
    assert.deepEqual(c.conservationConcurrentPair, {
        ok: true,
        expectedNewAdmissions: 1,
        deltas: { records: 1, jobs: 1, operations: 1, quotaUsed: 1 },
        violations: [],
    });
    assert.equal(c.storedOperationAfterPair.fingerprintMatchesCanonical, true);
    assert.equal(c.storedOperationAfterPair.recordIdMatchesWinningResponse, true);
    assert.equal(c.storedOperationAfterPair.readyAtPresent, true);
    assert.equal(c.storedOperationAfterPair.pendingRecordCleared, true);
    assert.equal(c.storedRecordAfterPair.requestFingerprintMatchesCanonical, true);
    assert.equal(c.storedRecordAfterPair.sourceMatchesOriginal, true);
    assert.equal(c.storedRecordAfterPair.logicalJobCount, 1);
    assert.equal(c.storedRecordAfterPair.queuedTaskExists, true);

    assert.equal(c.replayBeforeSettle.status, 202);
    assert.equal(c.replayBeforeSettle.sameRecordId, true);
    assert.deepEqual(c.replayBeforeSettle.countsAfter, c.countsAfterConcurrentPair);
    assert.deepEqual(c.replayBeforeSettle.quotaAfter, c.quotaAfterConcurrentPair);
    assert.equal(c.replayBeforeSettle.conservation.ok, true);
    assert.deepEqual(c.replayBeforeSettle.conservation.deltas, { records: 0, jobs: 0, operations: 0, quotaUsed: 0 });

    assert.equal(c.distinctKeyWhileQuotaOccupied.status, 429);
    assert.equal(c.distinctKeyWhileQuotaOccupied.errorCode, 'USER_QUEUE_QUOTA_EXCEEDED');
    assert.deepEqual(c.distinctKeyWhileQuotaOccupied.countsAfter, c.countsAfterConcurrentPair);
    assert.deepEqual(c.distinctKeyWhileQuotaOccupied.quotaAfter, c.quotaAfterConcurrentPair);

    const conflict = c.changedPayloadConflict;
    assert.equal(conflict.changedSourceIsValidJson, true);
    assert.equal(conflict.changedSourceDiffersFromOriginal, true);
    assert.equal(conflict.status, 409);
    assert.equal(conflict.errorCode, 'IDEMPOTENCY_CONFLICT');
    assert.deepEqual(conflict.countsAfter, c.countsAfterConcurrentPair);
    assert.deepEqual(conflict.quotaAfter, c.quotaAfterConcurrentPair);
    assert.equal(conflict.originalOperationFingerprintUnchanged, true);
    assert.equal(conflict.originalOperationRecordIdUnchanged, true);
    assert.equal(conflict.originalRecordSourceUnchanged, true);
    assert.equal(conflict.originalRecordFingerprintUnchanged, true);
    assert.equal(conflict.originalRecordStillQueued, true);
    assert.equal(conflict.originalReadStatus, 200);
    assert.equal(conflict.originalReadSameRecordId, true);
    assert.equal(conflict.originalReadSourceMatchesOriginal, true);

    assert.equal(c.settledRecord.lifecycle, 'finished');
    assert.equal(c.settledRecord.verdict, 'AC');
    assert.equal(c.settledRecord.stars, 3);
    assert.equal(c.settledRecord.sourceMatchesOriginal, true);
    assert.equal(c.settledRecord.recordFingerprintUnchanged, true);
    assert.deepEqual(c.settledRecord.countsAfterExecuteTask, c.countsAfterConcurrentPair);
    assert.deepEqual(c.settledRecord.quotaAfterExecuteTask, { activeRecords: 0, pendingOperations: 0, occupied: 0 });
    assert.equal(c.settledRecord.logicalTaskRowsRemainOneManualExecution, true);

    const settledReplay = c.replayAfterSettle;
    assert.equal(settledReplay.status, 202);
    assert.equal(settledReplay.sameRecordId, true);
    assert.equal(settledReplay.lifecycle, 'finished');
    assert.equal(settledReplay.verdict, 'AC');
    assert.equal(settledReplay.stars, 3);
    assert.equal(settledReplay.sourceMatchesOriginal, true);
    assert.deepEqual(settledReplay.countsAfter, c.countsAfterConcurrentPair);
    assert.deepEqual(settledReplay.quotaAfter, { activeRecords: 0, pendingOperations: 0, occupied: 0 });
    assert.equal(settledReplay.additionalRecords, 0);
    assert.equal(settledReplay.additionalTasks, 0);
    assert.equal(settledReplay.additionalOperations, 0);
    assert.equal(settledReplay.conservation.ok, true);
    assert.deepEqual(settledReplay.conservation.deltas, { records: 0, jobs: 0, operations: 0, quotaUsed: 0 });

    assert.equal(live.boundaries.diskRestartPersistence, 'NOT_RUN_SHARED_MEMORY_STORE_ONLY');
    assert.equal(live.boundaries.mongoExternal, 'NOT_RUN');
    assert.equal(live.boundaries.multiProcessMongoConcurrency, 'NOT_RUN');
    assert.equal(live.boundaries.springLive, 'NOT_RUN_SPRING_LIVE');
    assert.equal(live.boundaries.externalSandbox, 'NOT_RUN_EXTERNAL_SANDBOX');
    assert.equal(live.boundaries.ci, 'NOT_RUN_CI');
    assert.equal(live.boundaries.dockerUsed, false);
    assert.equal(live.boundaries.port8888Used, false);
    assert.equal(live.boundaries.realLlmCalled, false);
    assert.equal(live.boundaries.physicalDeviceTalkBack, 'NOT_RUN');
    assert.equal(live.boundaries.screenReader, 'NOT_RUN');
    assert.equal(live.boundaries.productionDurabilitySignOff, 'PENDING_HUMAN');
    assert.equal(textIncludesForbiddenSequence(JSON.stringify(live)), false);
    assert.equal(textIncludesForbiddenSequence(readFileSync(resolve(ROOT, EVIDENCE_REL), 'utf8')), false);
});

function textIncludesForbiddenSequence(text) {
    return /\u1eddI|\u1edfI/.test(text);
}
