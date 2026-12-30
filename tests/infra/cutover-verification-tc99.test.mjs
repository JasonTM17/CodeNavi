/**
 * Phase 99 / TC-99 cutover Go/No-Go gate tests (node:test + assert/strict).
 * Synthetic dossiers are `synthetic-fixture` labelled. Current-repo observation dossier is built
 * from real tracked repo facts and proven NO_GO in production mode.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';

import {
    CUTOVER_CATALOG,
    CutoverGateRefusalError,
    countSeqScans,
    parsePgLsn,
    comparePgLsn,
    parseReleaseVersion,
    compareReleaseVersions,
    isExpectedRollbackTarget,
    evaluateCutoverRehearsal,
    runRehearsalPlan,
    buildSyntheticCutoverDossier,
    buildSyntheticManifestReference,
    buildCurrentRepoObservationDossier,
} from '../../infra/release/cutover-gate.mjs';

const root = resolve(import.meta.dirname, '../..');
const readRepo = (rel) => readFileSync(resolve(root, rel), 'utf8').replace(/\r\n/g, '\n');

function clone(value) {
    return structuredClone(value);
}

function flipHexChar(digest) {
    const prefix = 'sha256:';
    const hex = digest.slice(prefix.length);
    const first = hex[0];
    const replacement = first === 'a' ? 'b' : 'a';
    return `${prefix}${replacement}${hex.slice(1)}`;
}

function makeSpySteps(labels = ['phase17-step-0', 'phase17-step-1', 'phase17-step-2']) {
    const executedSteps = [];
    const steps = labels.map((label) => () => {
        executedSteps.push(label);
        return `done:${label}`;
    });
    return { executedSteps, steps };
}

function assertRefusedBeforeAnyStep({ dossier, manifestReference, mode = 'synthetic-rehearsal' }, expectedReasonCode) {
    const gate = evaluateCutoverRehearsal(dossier, { mode, manifestReference });
    assert.equal(gate.decision, 'NO_GO', `expected NO_GO for ${expectedReasonCode}`);
    assert.equal(gate.go, false);
    assert.ok(gate.checklist.length === 12, 'checklist must always contain all 12 checks');
    assert.ok(
        gate.failedChecks.some((c) => c.reasonCode === expectedReasonCode),
        `expected reasonCode ${expectedReasonCode} in ${JSON.stringify(gate.failedChecks.map((c) => c.reasonCode))}`,
    );

    const { executedSteps, steps } = makeSpySteps();
    assert.throws(
        () => runRehearsalPlan({ dossier, manifestReference, mode, steps }),
        (err) => {
            assert.ok(err instanceof CutoverGateRefusalError);
            assert.equal(err.code, 'CUTOVER_REHEARSAL_NO_GO');
            assert.equal(err.decision, 'NO_GO');
            assert.ok(Array.isArray(err.failedChecks) && err.failedChecks.length > 0);
            return true;
        },
    );
    assert.equal(executedSteps.length, 0, `steps[0] must NOT run on NO_GO (${expectedReasonCode})`);
    return gate;
}

function seqScanNode(relation = 'submission.records') {
    return { 'Node Type': 'Seq Scan', 'Relation Name': relation };
}

function indexScanNode(relation = 'submission.records') {
    return { 'Node Type': 'Index Scan', 'Relation Name': relation, 'Index Name': 'idx_submission_records_id' };
}

test('TC-99 countSeqScans returns 0 on 9 realistic Index/Bitmap/Hash/NestedLoop EXPLAIN plans', () => {
    const dossier = buildSyntheticCutoverDossier();
    const results = dossier.explainHotQueries.queryResults;
    assert.equal(results.length, 9);
    for (const item of results) {
        assert.equal(countSeqScans(item.plan), 0, `no Seq Scan expected in ${item.queryId}`);
    }
    // Explicit Bitmap Heap Scan -> Bitmap Index Scan (NOT Seq Scan) and Hash Join -> Hash -> Index Scan.
    const bitmapPlan = [{
        Plan: {
            'Node Type': 'Hash Join',
            Plans: [
                {
                    'Node Type': 'Hash',
                    Plans: [{
                        'Node Type': 'Bitmap Heap Scan',
                        'Relation Name': 'submission.records',
                        Plans: [{ 'Node Type': 'Bitmap Index Scan', 'Index Name': 'ix_records_created' }],
                    }],
                },
            ],
        },
    }, indexScanNode('catalog.problems')];
    // Direct node / [{ Plan }] / { Plan } shapes are all accepted:
    assert.equal(countSeqScans(bitmapPlan[0]), 0);
    assert.equal(countSeqScans(bitmapPlan[0].Plan), 0);
    assert.equal(countSeqScans(indexScanNode('submission.records')), 0);
});

test('TC-99 countSeqScans catches deeply nested Seq Scans (3 levels) and SubPlan entries, with table filter', () => {
    const deepTree = [{
        Plan: {
            'Node Type': 'Nested Loop',
            Plans: [{
                'Node Type': 'Hash Join',
                Plans: [
                    { 'Node Type': 'Index Scan', 'Relation Name': 'submission.records' },
                    {
                        'Node Type': 'Hash',
                        Plans: [{
                            'Node Type': 'Nested Loop',
                            Plans: [
                                seqScanNode('submission.records'),
                                {
                                    'Node Type': 'Append',
                                    Plans: [
                                        seqScanNode('audit.events'),
                                        { 'Node Type': 'Seq Scan', 'Subplan Name': 'SubPlan 1', 'Relation Name': 'submission.operations' },
                                    ],
                                },
                            ],
                        }],
                    },
                ],
            }],
        },
    }];
    assert.equal(countSeqScans(deepTree), 3);
    assert.equal(countSeqScans(deepTree, ['submission.records']), 1);
    assert.equal(countSeqScans(deepTree, ['submission.records', 'audit.events']), 2);
    assert.equal(countSeqScans(deepTree, new Set(['judging.tasks'])), 0);
});

test('TC-99 parsePgLsn and comparePgLsn handle hex LSNs and 32-bit high-word boundary, rejecting bad strings', () => {
    assert.equal(comparePgLsn('0/16B6A50', '0/16B6A51'), -1);
    assert.equal(comparePgLsn('0/16B6A51', '0/16B6A50'), 1);
    assert.equal(comparePgLsn('0/16B6A50', '0/16B6A50'), 0);
    assert.ok(comparePgLsn('1/0', '0/FFFFFFFF') > 0);
    assert.equal(parsePgLsn('1/0'), 4294967296n);
    assert.equal(parsePgLsn('0/FFFFFFFF'), 4294967295n);
    assert.equal(parsePgLsn('a/b'), (10n << 32n) + 11n);
    assert.equal(parsePgLsn('FFFFFFFF/FFFFFFFF'), (4294967295n << 32n) + 4294967295n);

    const invalid = ['', '0/', '/1', '0/0/0', 'GG/1', '0/GG', '123456789/0', '0/123456789', '0x1/0', ' 0/1', '0/1 ', 123, null, undefined];
    for (const bad of invalid) {
        assert.throws(() => parsePgLsn(bad), TypeError, `expected LSN parse failure for ${String(bad)}`);
    }
});

test('TC-99 baseline synthetic dossier passes 12/12 in synthetic-rehearsal and runs steps sequentially when GO', () => {
    const manifestReference = buildSyntheticManifestReference();
    const dossier = buildSyntheticCutoverDossier();
    assert.equal(dossier.evidenceLabel, 'synthetic-fixture');

    const result = evaluateCutoverRehearsal(dossier, { mode: 'synthetic-rehearsal', manifestReference });
    assert.equal(result.decision, 'GO_FOR_REHEARSAL');
    assert.equal(result.go, true);
    assert.equal(result.mode, 'synthetic-rehearsal');
    assert.deepEqual(result.failedChecks, []);
    assert.deepEqual(result.notRunChecks, []);
    assert.equal(result.checklist.length, 12);
    assert.deepEqual(result.checklist.map((c) => c.id), CUTOVER_CATALOG.checks.map((c) => c.id));
    assert.ok(result.checklist.every((c) => c.status === 'PASS' && c.passed === true));
    assert.equal(result.evaluatedAtLogical, dossier.context.evaluatedAtLogical);
    assert.equal(result.ownerSummary.commandRole, 'release-commander');
    assert.equal(result.ownerSummary.counterVerifyRole, 'independent-verifier');
    assert.equal(result.ownerSummary.reopenWriteRole, 'write-gate-owner');

    const executedOrder = [];
    const out = runRehearsalPlan({
        dossier,
        manifestReference,
        mode: 'synthetic-rehearsal',
        steps: [
            () => { executedOrder.push('s0'); return 1; },
            () => { executedOrder.push('s1'); return 2; },
            () => { executedOrder.push('s2'); return 3; },
        ],
    });
    assert.deepEqual(executedOrder, ['s0', 's1', 's2']);
    assert.equal(out.executedCount, 3);
    assert.deepEqual(out.results, [1, 2, 3]);

    // Same dossier with measured evidenceType labels also passes production structure checks.
    const measuredDossier = clone(dossier);
    for (const key of ['patroniFailover', 'amcheck', 'explainHotQueries', 'pgDumpRestore', 'springRollback', 'pgbackrestPitr', 'writeLock', 'lsnConsistency']) {
        measuredDossier[key].evidenceType = 'measured';
    }
    assert.equal(evaluateCutoverRehearsal(measuredDossier, { mode: 'production', manifestReference }).decision, 'GO_FOR_REHEARSAL');
});

test('TC-99 sabotage 1: removing source write lock stops before Phase 17 step 0', () => {
    const manifestReference = buildSyntheticManifestReference();
    const dossier = buildSyntheticCutoverDossier();
    dossier.writeLock.sourceWriteLocked = false;
    const gate = assertRefusedBeforeAnyStep({ dossier, manifestReference }, 'WRITE_LOCK_DISABLED');
    assert.equal(gate.checklist.find((c) => c.id === 'write_lock_and_fencing').status, 'FAIL');
});

test('TC-99 sabotage 2: changing any digest (or both dossier digest tables, or dossier.manifestReference decoy) fails vs external reference', () => {
    const manifestReference = buildSyntheticManifestReference();
    for (const key of ['springServer', 'databaseSchema']) {
        const dossier = buildSyntheticCutoverDossier();
        dossier.pinnedDigests[key] = flipHexChar(dossier.pinnedDigests[key]);
        assertRefusedBeforeAnyStep({ dossier, manifestReference }, 'DIGEST_MISMATCH');
    }

    // Attacker updates BOTH dossier digest tables AND smuggles dossier.manifestReference: external manifestReference still wins.
    const bothChanged = buildSyntheticCutoverDossier();
    bothChanged.pinnedDigests.springServer = flipHexChar(bothChanged.pinnedDigests.springServer);
    bothChanged.candidateManifestDigests.springServer = bothChanged.pinnedDigests.springServer;
    bothChanged.manifestReference = { ...bothChanged.pinnedDigests };
    assertRefusedBeforeAnyStep({ dossier: bothChanged, manifestReference }, 'DIGEST_MISMATCH');

    // Tampered manifestReference passed by caller via options also fails against pinned dossier digests.
    const badExternalRef = { ...manifestReference, webClient: flipHexChar(manifestReference.webClient) };
    assertRefusedBeforeAnyStep({ dossier: buildSyntheticCutoverDossier(), manifestReference: badExternalRef }, 'DIGEST_MISMATCH');
    assertRefusedBeforeAnyStep({ dossier: buildSyntheticCutoverDossier(), manifestReference: undefined }, 'MANIFEST_REFERENCE_MISSING');
});

test('TC-99 sabotage 3 & 4: dropping maintenance notice flag OR flag true but entry supportsMaintenanceMode=false stops step 0', () => {
    const manifestReference = buildSyntheticManifestReference();

    const noNotice = buildSyntheticCutoverDossier();
    noNotice.legacyClientMaintenanceNoticeReady = false;
    assertRefusedBeforeAnyStep({ dossier: noNotice, manifestReference }, 'MAINTENANCE_NOTICE_NOT_READY');

    const flagTrueButUnsupported = buildSyntheticCutoverDossier();
    const android = flagTrueButUnsupported.compatibilityMatrix.find((m) => m.group === 'android');
    android.supportsMaintenanceMode = false;
    assertRefusedBeforeAnyStep({ dossier: flagTrueButUnsupported, manifestReference }, 'LEGACY_CLIENT_MAINTENANCE_UNSUPPORTED');

    const floorTooHigh = buildSyntheticCutoverDossier();
    floorTooHigh.compatibilityMatrix.find((m) => m.group === 'web').minSupportedVersion = '1.5.0'; // above floor 1.4.0
    assertRefusedBeforeAnyStep({ dossier: floorTooHigh, manifestReference }, 'LEGACY_CLIENT_FLOOR_UNSUPPORTED');
});

const TWELVE_NEGATIVE_CASES = [
    { id: 'patroni_failover_rpo_zero', reason: 'RPO_LOSS_DETECTED', mutate: (d) => { d.patroniFailover.rpoLossBytes = 4096; } },
    { id: 'amcheck_zero_corruption', reason: 'AMCHECK_CORRUPTION_FOUND', mutate: (d) => { d.amcheck.corruptionErrors = 1; } },
    {
        id: 'explain_no_seq_scan_hot_queries',
        reason: 'SEQ_SCAN_DETECTED',
        mutate: (d) => {
            // Hide 1 Seq Scan 3 levels deep and lie with seqScanCount: 0 — gate recomputes from plan.
            d.explainHotQueries.queryResults[3].seqScanCount = 0;
            d.explainHotQueries.queryResults[3].plan = [{
                Plan: {
                    'Node Type': 'Hash Join',
                    Plans: [
                        { 'Node Type': 'Index Scan', 'Relation Name': 'submission.records' },
                        { 'Node Type': 'Hash', Plans: [{ 'Node Type': 'Nested Loop', Plans: [{ 'Node Type': 'Materialize', Plans: [seqScanNode('submission.records')] }] }] },
                    ],
                },
            }];
        },
    },
    { id: 'pg_dump_restore_immutable_unaccent', reason: 'IMMUTABLE_UNACCENT_UNSAFE', mutate: (d) => { d.pgDumpRestore.unaccentSearchPathSafe = false; } },
    { id: 'spring_rollback_compatibility', reason: 'ROLLBACK_VERSION_MISMATCH', mutate: (d) => { d.springRollback.rollbackToVersion = 'v12'; } },
    { id: 'pgbackrest_pitr_and_tombstone_replay', reason: 'DELETED_DATA_RESURRECTED', mutate: (d) => { d.pgbackrestPitr.revivedDeletedRows = 1; } },
    { id: 'zero_mongodb_in_target_product', reason: 'MONGODB_PRESENT_IN_TARGET', mutate: (d) => { d.targetConfig.springDataMongodbOnClasspath = true; } },
    { id: 'write_lock_and_fencing', reason: 'FENCING_EPOCH_INVALID', mutate: (d) => { d.writeLock.writeEpoch = 40; d.writeLock.previousWriteEpoch = 41; } },
    { id: 'lsn_consistency_and_client_digests', reason: 'TARGET_LSN_BEHIND_SOURCE', mutate: (d) => { d.lsnConsistency.targetReplayLsn = '0/16B6A4F'; } },
    { id: 'legacy_client_maintenance_notice', reason: 'MAINTENANCE_STATE_NOT_HANDLED', mutate: (d) => { d.maintenanceStateHandledByMinClients = false; } },
    { id: 'rollback_runbook_and_schedule', reason: 'LIVE_TRAFFIC_SWITCH_FORBIDDEN_IN_TC99', mutate: (d) => { d.trafficSwitchAuthorized = true; } },
    { id: 'separation_of_duties_and_stop_owners', reason: 'SEPARATION_OF_DUTIES_VIOLATION', mutate: (d) => { d.roles.reopenWriteRole = d.roles.commandRole; } },
];

for (const item of TWELVE_NEGATIVE_CASES) {
    test(`TC-99 negative check: ${item.id} broken alone -> NO_GO with ${item.reason} and 0 steps`, () => {
        const manifestReference = buildSyntheticManifestReference();
        const dossier = buildSyntheticCutoverDossier();
        item.mutate(dossier);
        const gate = assertRefusedBeforeAnyStep({ dossier, manifestReference }, item.reason);
        assert.deepEqual(gate.failedChecks.map((c) => c.id), [item.id], 'only the targeted check should fail in an isolated mutation');
        assert.equal(gate.checklist.find((c) => c.id === item.id).status, 'FAIL');
    });
}

test('TC-99 production mode rejects synthetic evidenceType with MISSING_LIVE_EVIDENCE and NOT_RUN status', () => {
    const manifestReference = buildSyntheticManifestReference();
    const dossier = buildSyntheticCutoverDossier();

    // Default options.mode is production (fail closed).
    const defaultModeGate = evaluateCutoverRehearsal(dossier, { manifestReference });
    assert.equal(defaultModeGate.mode, 'production');
    assert.equal(defaultModeGate.decision, 'NO_GO');

    const prod = evaluateCutoverRehearsal(dossier, { mode: 'production', manifestReference });
    assert.equal(prod.decision, 'NO_GO');
    const measuredRequiredIds = CUTOVER_CATALOG.checks.filter((c) => c.requiresMeasuredEvidence).map((c) => c.id);
    assert.equal(measuredRequiredIds.length, 8);
    assert.equal(prod.notRunChecks.length, 8);
    for (const id of measuredRequiredIds) {
        const entry = prod.checklist.find((c) => c.id === id);
        assert.equal(entry.status, 'NOT_RUN');
        assert.equal(entry.reasonCode, 'MISSING_LIVE_EVIDENCE');
        assert.ok(prod.notRunChecks.some((n) => n.id === id && n.reasonCode === 'MISSING_LIVE_EVIDENCE'));
        assert.ok(prod.failedChecks.some((f) => f.id === id && f.reasonCode === 'MISSING_LIVE_EVIDENCE'));
    }
    assertRefusedBeforeAnyStep({ dossier, manifestReference, mode: 'production' }, 'MISSING_LIVE_EVIDENCE');

    // Missing evidenceType entirely in synthetic mode is INVALID_EVIDENCE_TYPE, not accepted silently.
    const missingType = buildSyntheticCutoverDossier();
    delete missingType.amcheck.evidenceType;
    assertRefusedBeforeAnyStep({ dossier: missingType, manifestReference }, 'INVALID_EVIDENCE_TYPE');

    // Production additionally demands non-empty signoffEvidenceRef for check 12.
    const prodSignoffMissing = clone(dossier);
    for (const key of ['patroniFailover', 'amcheck', 'explainHotQueries', 'pgDumpRestore', 'springRollback', 'pgbackrestPitr', 'writeLock', 'lsnConsistency']) {
        prodSignoffMissing[key].evidenceType = 'measured';
    }
    prodSignoffMissing.signoffEvidenceRef = '';
    const sGate = evaluateCutoverRehearsal(prodSignoffMissing, { mode: 'production', manifestReference });
    assert.equal(sGate.decision, 'NO_GO');
    assert.ok(sGate.failedChecks.some((c) => c.id === 'separation_of_duties_and_stop_owners' && c.reasonCode === 'INDEPENDENT_SIGNOFF_MISSING'));
});

test('TC-99 release version parsing and vN -> v(N-1) / semver rollback rules (valid and invalid cases)', () => {
    assert.deepEqual(parseReleaseVersion('v14').parts, [14]);
    assert.deepEqual(parseReleaseVersion('14').parts, [14]);
    assert.deepEqual(parseReleaseVersion('v1.2.3').parts, [1, 2, 3]);
    assert.equal(parseReleaseVersion('v0'), null);
    assert.equal(parseReleaseVersion('1.2'), null);
    assert.equal(parseReleaseVersion('latest'), null);

    assert.equal(isExpectedRollbackTarget('v14', 'v13'), true);
    assert.equal(isExpectedRollbackTarget('14', 'v13'), true);
    assert.equal(isExpectedRollbackTarget('v14', '13'), true);
    assert.equal(isExpectedRollbackTarget('v14', 'v12'), false);
    assert.equal(isExpectedRollbackTarget('v14', 'v15'), false);
    assert.equal(isExpectedRollbackTarget('v14', '14'), false); // 14 is equal to current, not previous 13
    assert.equal(isExpectedRollbackTarget('14', 'v14'), false); // target === current (not N-1)
    assert.equal(isExpectedRollbackTarget('v1', 'v0'), false);
    assert.equal(isExpectedRollbackTarget('1.5.2', '1.5.1'), true);
    assert.equal(isExpectedRollbackTarget('1.5.0', '1.4.2'), true);
    assert.equal(isExpectedRollbackTarget('1.5.0', '1.5.1'), false);
    assert.equal(isExpectedRollbackTarget('1.5.0', '1.3.0'), false);
    assert.equal(isExpectedRollbackTarget('1.5.0', 'v14'), false);
    assert.equal(compareReleaseVersions('1.10.0', '1.9.9'), 1);
    assert.throws(() => compareReleaseVersions('v14', '1.2.3'), RangeError);

    const manifestReference = buildSyntheticManifestReference();
    const semverDossier = buildSyntheticCutoverDossier();
    semverDossier.springRollback = {
        evidenceType: 'synthetic',
        fromVersion: '1.4.0',
        toVersion: '1.5.0',
        rollbackToVersion: '1.4.2',
        backwardCompatibleSchema: true,
        contractTestsPassed: true,
    };
    assert.equal(evaluateCutoverRehearsal(semverDossier, { mode: 'synthetic-rehearsal', manifestReference }).decision, 'GO_FOR_REHEARSAL');

    for (const patch of [
        (d) => { d.springRollback.fromVersion = d.springRollback.toVersion; },
        (d) => { d.springRollback.backwardCompatibleSchema = false; },
        (d) => { d.springRollback.contractTestsPassed = false; },
    ]) {
        const d = buildSyntheticCutoverDossier();
        patch(d);
        assert.equal(evaluateCutoverRehearsal(d, { mode: 'synthetic-rehearsal', manifestReference }).failedChecks.length, 1);
    }
});

test('TC-99 PITR RPO/RTO thresholds follow selected contest vs practice profile (Phase 98 boundaries)', () => {
    const manifestReference = buildSyntheticManifestReference();
    const runCheck6 = (profile, rpoSeconds, rtoSeconds) => {
        const d = buildSyntheticCutoverDossier();
        d.profile = profile;
        d.pgbackrestPitr.rpoSeconds = rpoSeconds;
        d.pgbackrestPitr.rtoSeconds = rtoSeconds;
        return evaluateCutoverRehearsal(d, { mode: 'synthetic-rehearsal', manifestReference }).checklist.find((c) => c.id === 'pgbackrest_pitr_and_tombstone_replay');
    };

    assert.equal(runCheck6('contest', 0, 1800).status, 'PASS');
    assert.equal(runCheck6('contest', 1, 100).reasonCode, 'RPO_THRESHOLD_EXCEEDED');
    assert.equal(runCheck6('contest', 0, 1801).reasonCode, 'RTO_THRESHOLD_EXCEEDED');
    assert.equal(runCheck6('practice', 300, 7200).status, 'PASS');
    assert.equal(runCheck6('practice', 301, 100).reasonCode, 'RPO_THRESHOLD_EXCEEDED');
    assert.equal(runCheck6('practice', 100, 7201).reasonCode, 'RTO_THRESHOLD_EXCEEDED');
    assert.equal(runCheck6('unknown-profile', 0, 100).reasonCode, 'INVALID_PROFILE');
});

test('TC-99 target Mongo URI scan, digest format/keys, schedule and stop-owner validations have specific reason codes', () => {
    const manifestReference = buildSyntheticManifestReference();

    const uriInNested = buildSyntheticCutoverDossier();
    uriInNested.targetConfig.jdbc = { legacyMirror: { url: 'mongodb+srv://cluster0.example.invalid/db' } };
    assertRefusedBeforeAnyStep({ dossier: uriInNested, manifestReference }, 'MONGODB_URI_IN_TARGET_CONFIG');

    const externalStoresOnly = buildSyntheticCutoverDossier();
    delete externalStoresOnly.targetConfig.runtimeDependencyTablesPresent;
    externalStoresOnly.targetConfig.runtimeExternalStores = ['postgresql'];
    assert.equal(evaluateCutoverRehearsal(externalStoresOnly, { mode: 'synthetic-rehearsal', manifestReference }).decision, 'GO_FOR_REHEARSAL');

    const upperDigest = buildSyntheticCutoverDossier();
    upperDigest.pinnedDigests.goWorker = `sha256:${'A'.repeat(64)}`;
    assertRefusedBeforeAnyStep({ dossier: upperDigest, manifestReference }, 'INVALID_DIGEST_FORMAT');

    const missingKey = buildSyntheticCutoverDossier();
    delete missingKey.pinnedDigests.pythonSqlWorker;
    assertRefusedBeforeAnyStep({ dossier: missingKey, manifestReference }, 'DIGEST_KEYS_INCOMPLETE');

    const badSchedule = buildSyntheticCutoverDossier();
    badSchedule.schedule = badSchedule.schedule.filter((m) => m.milestone !== 'T+7d');
    assertRefusedBeforeAnyStep({ dossier: badSchedule, manifestReference }, 'SCHEDULE_MILESTONES_MISSING');

    const badLink = buildSyntheticCutoverDossier();
    badLink.rollbackDecisionTree = { milestone: 'M16', phase: '17' };
    assertRefusedBeforeAnyStep({ dossier: badLink, manifestReference }, 'ROLLBACK_LINK_INVALID');

    const cutoverScope = buildSyntheticCutoverDossier();
    cutoverScope.rehearsalScope = 'cutover';
    assertRefusedBeforeAnyStep({ dossier: cutoverScope, manifestReference }, 'REHEARSAL_SCOPE_INVALID');

    const badStopOwner = buildSyntheticCutoverDossier();
    badStopOwner.stopConditions[0].ownerRole = 'unregistered-role';
    assertRefusedBeforeAnyStep({ dossier: badStopOwner, manifestReference }, 'STOP_CONDITIONS_INVALID');
});

test('TC-99 current repo observation dossier from real tracked files is NO_GO fail-closed in production (and synthetic mode)', () => {
    const composeText = readRepo('infra/docker/compose.yaml');
    const packageJson = JSON.parse(readRepo('package.json'));
    const judgeMetricsText = readRepo('apps/api/src/platform/observability/judge-metrics.ts');
    const metricsText = readRepo('apps/api/src/platform/observability/metrics.ts');

    assert.ok(composeText.includes('postgres:'), 'tracked compose.yaml runs PostgreSQL 17 by default');
    assert.ok(composeText.includes('profiles: [polyglot]'), 'tracked compose.yaml gates polyglot read-side behind --profile polyglot');
    assert.ok(!/\bpatroni\b/i.test(composeText), 'tracked compose.yaml has no Patroni 3-node HA cluster');
    assert.ok(!/\bpgbackrest\b/i.test(composeText), 'tracked compose.yaml has no pgBackRest');
    assert.ok(typeof packageJson.name === 'string');
    assert.ok(judgeMetricsText.includes('codenavi_judge_queue_age_seconds'));

    // Compute real sha256 digests over tracked repo files to serve as trusted manifest digests reference.
    const sources = {
        springServer: packageJson,
        goWorker: composeText,
        pythonSqlWorker: composeText,
        webClient: metricsText,
        databaseSchema: judgeMetricsText,
    };
    const manifestDigests = Object.fromEntries(
        Object.entries(sources).map(([k, v]) => {
            const text = typeof v === 'string' ? v : JSON.stringify(v);
            return [k, `sha256:${createHash('sha256').update(`${k}:${text}`, 'utf8').digest('hex')}`];
        }),
    );
    for (const d of Object.values(manifestDigests)) assert.match(d, /^sha256:[0-9a-f]{64}$/);

    const dossier = buildCurrentRepoObservationDossier({
        composeText,
        packageJson,
        nodeVersion: process.version,
        manifestDigests,
    });

    const prod = evaluateCutoverRehearsal(dossier, { mode: 'production', manifestReference: manifestDigests });
    assert.equal(prod.decision, 'NO_GO');
    assert.equal(prod.go, false);
    assert.equal(prod.mode, 'production');
    assert.ok(prod.failedChecks.some((c) => c.reasonCode === 'MISSING_LIVE_EVIDENCE'));
    assert.equal(prod.checklist.find((c) => c.id === 'zero_mongodb_in_target_product').status, 'PASS');
    assert.ok(prod.failedChecks.some((c) => c.reasonCode === 'MAINTENANCE_NOTICE_NOT_READY'));
    assert.ok(prod.failedChecks.some((c) => c.reasonCode === 'INDEPENDENT_SIGNOFF_MISSING'));
    assert.equal(prod.notRunChecks.length, 8, '8 live-dependent checks must be NOT_RUN with MISSING_LIVE_EVIDENCE');
    assert.equal(prod.checklist.find((c) => c.id === 'rollback_runbook_and_schedule').status, 'PASS');
    assert.ok(prod.notRunChecks.every((n) => n.reasonCode === 'MISSING_LIVE_EVIDENCE'));

    // Non-live structural failures (Mongo in current runtime, unfrozen maintenance notice, no human signoff) fail even in synthetic mode.
    const syntheticObs = evaluateCutoverRehearsal(dossier, { mode: 'synthetic-rehearsal', manifestReference: manifestDigests });
    assert.equal(syntheticObs.decision, 'NO_GO');
    assert.ok(syntheticObs.failedChecks.every((c) => c.reasonCode !== 'MISSING_LIVE_EVIDENCE'));

    assertRefusedBeforeAnyStep({
        dossier,
        manifestReference: manifestDigests,
        mode: 'production',
    }, 'MISSING_LIVE_EVIDENCE');
});
