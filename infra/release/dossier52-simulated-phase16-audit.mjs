#!/usr/bin/env node
/**
 * Phase 16 final item audit: TC-52 certification parity on an independent
 * simulated orchestrator (model-only, never Spring).
 *
 * Reuses the existing in-memory `SimulatedOrchestrator` and `key-set-parity.mjs`
 * rather than creating a second orchestrator model. Produces canonical LF JSON
 * evidence (recursively sorted keys, 2-space indent, trailing LF) with counts,
 * labels, booleans and reason codes only: no host paths, secrets, ports, wall
 * milliseconds or timestamps.
 *
 * Scope boundary: records produced here are model routing receipts for the
 * simulated orchestrator, not real judge-engine execution records, and the
 * `model-only-profile` attestation is simulated rather than host-attested.
 * Spring live wiring is NOT_RUN_SPRING_LIVE; G6 is NOT_RUN; CI is NOT_RUN_CI.
 *
 * Import-safe: importing this module performs no writes and spawns nothing.
 * CLI: node infra/release/dossier52-simulated-phase16-audit.mjs [--out <path>]
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
    BASE_PILLAR_PAIRS,
    BASE_TOTAL_PAIRS,
    CERTIFYING_CATEGORIES,
    C17_PILOT_PROBLEM_IDS,
    buildContentKeyEntries,
    evaluateCertificationParity,
    sha256Lf,
    symmetricDifferenceKeys,
} from './key-set-parity.mjs';
import {
    SIMULATED_ORCHESTRATOR_MODEL,
    SimulatedOrchestrator,
    makeResultEnvelope,
    runDossier52OnSimulatedOrchestrator,
} from './worker-cancel-audit.mjs';

const require = createRequire(import.meta.url);
const contracts = require('../../packages/contracts/index.cjs');

const MODULE_DIR = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_REPO_ROOT = resolve(MODULE_DIR, '..', '..');
export const EVIDENCE_FILENAME = 'dossier52-simulated-phase16-evidence-v1.json';
export const EVIDENCE_REL = `infra/release/${EVIDENCE_FILENAME}`;
export const SCHEMA_VERSION = 'dossier52-simulated-phase16-evidence-v1';
export const SCOPE_LABEL = 'offline-tc52-parity-on-independent-simulated-orchestrator-model-only-no-spring';
export const MODEL_PROFILE_ID = 'model-only-profile';
export const FIXED_NOW_MS = 1_800_000_000_000;

export const BOUNDARIES = Object.freeze({
    springLive: 'NOT_RUN_SPRING_LIVE',
    springReal: false,
    externalSandboxLinux: 'NOT_RUN_EXTERNAL_SANDBOX',
    g6Certification: 'NOT_RUN',
    githubActionsCi: 'NOT_RUN_CI',
    humanStudy: 'NOT_RUN_HUMAN_STUDY',
    full272RealExecutionCertified: false,
    full272RealExecution: 'NOT_RUN',
    existingSpringQueueProbeIsNotDossier52Certification: true,
    forbiddenPort8888Used: false,
});

export const REQUIRED_NEGATIVE_CONTROLS = Object.freeze({
    skipped_flag_true: {
        reason: 'skipped-not-certified',
        certifiedKeyCount: 271,
        certifiedSlotCount: 815,
        unexpectedRecordCount: 0,
    },
    status_not_run: {
        reason: 'skipped-not-certified',
        certifiedKeyCount: 271,
        certifiedSlotCount: 815,
        unexpectedRecordCount: 0,
    },
    se_verdict_with_infra_error: {
        reason: 'infra-error-se',
        certifiedKeyCount: 271,
        certifiedSlotCount: 815,
        unexpectedRecordCount: 0,
    },
    profile_unattested_self_claim: {
        reason: 'unattested-profile',
        certifiedKeyCount: 271,
        certifiedSlotCount: 815,
        unexpectedRecordCount: 0,
    },
    expected_verdict_mismatch_positive_wa: {
        reason: 'expected-verdict-mismatch',
        certifiedKeyCount: 271,
        certifiedSlotCount: 815,
        unexpectedRecordCount: 0,
    },
    leak_detected_true: {
        reason: 'data-leak-or-unproven',
        certifiedKeyCount: 271,
        certifiedSlotCount: 815,
        unexpectedRecordCount: 0,
    },
    revision_mismatch: {
        reason: 'revision-mismatch',
        certifiedKeyCount: 271,
        certifiedSlotCount: 815,
        unexpectedRecordCount: 0,
    },
    performance_only_slot: {
        reason: 'performance-only-no-functional-record',
        certifiedKeyCount: 271,
        certifiedSlotCount: 815,
        unexpectedRecordCount: 0,
    },
    duplicate_certification_record: {
        reason: 'duplicate-certification-record',
        certifiedKeyCount: 271,
        certifiedSlotCount: 815,
        unexpectedRecordCount: 0,
    },
    unexpected_extra_record: {
        reason: null,
        certifiedKeyCount: 272,
        certifiedSlotCount: 816,
        unexpectedRecordCount: 1,
    },
});

export function canonicalize(value) {
    if (Array.isArray(value)) return value.map(canonicalize);
    if (value !== null && typeof value === 'object') {
        const out = {};
        for (const key of Object.keys(value).sort()) {
            if (value[key] !== undefined) out[key] = canonicalize(value[key]);
        }
        return out;
    }
    return value;
}

export function canonicalJson(value) {
    return `${JSON.stringify(canonicalize(value), null, 2)}\n`;
}

export function sortedUnique(values) {
    return [...new Set(values)].sort();
}

function parityReasonCodes(parity) {
    return sortedUnique((parity.missingSlots ?? []).flatMap((slot) => slot.reasons ?? []));
}

function makeExpectedCases(entries) {
    const expectedCases = [];
    for (const entry of entries) {
        for (const category of CERTIFYING_CATEGORIES) {
            expectedCases.push({
                key: entry.key,
                category,
                expectedVerdict: category === 'positive' ? 'AC' : 'WA',
                expectedRevisionId: `rev-tc52-${entry.revision}`,
            });
        }
    }
    return expectedCases;
}

function entryByKeyMap(entries) {
    return new Map(entries.map((entry) => [entry.key, entry]));
}

function simulateCertificationRecords({ entries, expectedCases, cancelFirstSlot = false }) {
    const entriesByKey = entryByKeyMap(entries);
    const orch = new SimulatedOrchestrator({ slotCount: 1 });
    const records = [];
    let lateResultsIgnored = 0;
    let lateResultCode = null;
    let cancelledJobs = 0;

    expectedCases.forEach((spec, index) => {
        const entry = entriesByKey.get(spec.key);
        if (!entry) throw new Error(`Missing key entry for ${spec.key}`);
        const label = `slot-${String(index).padStart(4, '0')}`;
        const revisionId = `rev-tc52-${entry.revision}`;
        orch.enqueue({
            label,
            mode: entry.mode,
            runtimeId: entry.runtime,
            revisionId,
            domainId: 'dossier52.tc52',
        });
        const claim = orch.claim(label, { nowMs: FIXED_NOW_MS });
        if (!claim.ok) throw new Error(`Simulated claim failed for ${label}: ${claim.code}`);
        const started = orch.start(label, claim.lease.leaseToken);
        if (!started.ok) throw new Error(`Simulated start failed for ${label}: ${started.code}`);
        if (cancelFirstSlot && index === 0) {
            const cancelled = orch.cancel(label, { cleanupConfirmed: false });
            if (!cancelled.ok) throw new Error(`Simulated cancel failed for ${label}: ${cancelled.code}`);
            const cleaned = orch.confirmSlotCleanup(claim.lease.slotId, { success: true });
            if (!cleaned.ok) throw new Error(`Simulated cleanup confirmation failed for ${label}: ${cleaned.code}`);
            cancelledJobs += 1;
        }
        const result = makeResultEnvelope(claim.lease, { verdict: spec.expectedVerdict });
        const submitted = orch.submitResult(result, { nowMs: FIXED_NOW_MS, cleanupConfirmed: true });
        if (submitted.accepted) {
            const record = {
                key: spec.key,
                category: spec.category,
                verdict: result.verdict,
                profileId: MODEL_PROFILE_ID,
                revisionId,
                infraErrorCode: null,
            };
            if (spec.category === 'leak-guard') record.leakDetected = false;
            records.push(record);
        } else {
            lateResultsIgnored += 1;
            lateResultCode = submitted.code;
        }
    });

    const stats = orch.stats();
    return {
        records,
        lateResultsIgnored,
        lateResultCode,
        cancelledJobs,
        stats,
    };
}

function controlResult({ name, parity, expected }) {
    const reasonCodes = parityReasonCodes(parity);
    const reasonOk = expected.reason === null ? reasonCodes.length === 0 : reasonCodes.includes(expected.reason);
    const rejectedAsExpected =
        parity.ok === false &&
        parity.certifiedKeyCount === expected.certifiedKeyCount &&
        parity.certifiedSlotCount === expected.certifiedSlotCount &&
        (parity.unexpectedRecords ?? []).length === expected.unexpectedRecordCount &&
        reasonOk;
    return {
        name,
        parityOk: parity.ok,
        certifiedKeyCount: parity.certifiedKeyCount,
        certifiedSlotCount: parity.certifiedSlotCount,
        missingSlotCount: parity.missingSlots.length,
        reasonCodesSorted: reasonCodes,
        unexpectedRecordCount: parity.unexpectedRecords.length,
        rejectedAsExpected,
    };
}

function runNegativeControls({ entries, expectedCases, cleanRecords, profileAttestations }) {
    const first = entries[0];
    const firstKey = first.key;
    const firstRevision = `rev-tc52-${first.revision}`;
    const fakeKey = `fake-tc52-key:9999:1:cpp:sha256:${'0'.repeat(64)}`;
    const replaceAt = (index, patch) => {
        const next = structuredClone(cleanRecords);
        next[index] = { ...next[index], ...patch };
        return next;
    };
    const withPerformanceOnly = (index) => {
        const next = structuredClone(cleanRecords);
        next[index] = {
            key: firstKey,
            category: 'performance',
            verdict: 'AC',
            p95Ms: 12,
            profileId: MODEL_PROFILE_ID,
            revisionId: firstRevision,
            infraErrorCode: null,
        };
        return next;
    };

    const variants = [
        ['skipped_flag_true', replaceAt(0, { skipped: true })],
        ['status_not_run', replaceAt(0, { status: 'NOT_RUN' })],
        ['se_verdict_with_infra_error', replaceAt(0, { verdict: 'SE', infraErrorCode: 'SANDBOX_TIMEOUT' })],
        ['profile_unattested_self_claim', replaceAt(0, { profileId: 'model-unattested-profile', profileAttested: true })],
        ['expected_verdict_mismatch_positive_wa', replaceAt(0, { verdict: 'WA' })],
        ['leak_detected_true', replaceAt(2, { leakDetected: true })],
        ['revision_mismatch', replaceAt(0, { revisionId: 'rev-tc52-mismatch' })],
        ['performance_only_slot', withPerformanceOnly(0)],
        ['duplicate_certification_record', [...structuredClone(cleanRecords), structuredClone(cleanRecords[0])]],
        ['unexpected_extra_record', [
            ...structuredClone(cleanRecords),
            {
                key: fakeKey,
                category: 'positive',
                verdict: 'AC',
                profileId: MODEL_PROFILE_ID,
                revisionId: firstRevision,
                infraErrorCode: null,
            },
        ]],
    ];

    // expectedCases is passed unchanged so expected outcomes always come from the
    // independent spec, never from the tampered record under test.
    return variants.map(([name, records]) => {
        const parity = evaluateCertificationParity({
            expectedCases,
            records,
            profileAttestations,
        });
        return controlResult({ name, parity, expected: REQUIRED_NEGATIVE_CONTROLS[name] });
    });
}

function uniqueReasonsFromSample(sampleReasons) {
    return sortedUnique((sampleReasons ?? []).flatMap((item) => item.reasons ?? []));
}

function keySetDigest(bytesKeys) {
    return sha256Lf(`${bytesKeys.join('\n')}\n`);
}

export function runAudit({ rootDir = DEFAULT_REPO_ROOT } = {}) {
    const built = buildContentKeyEntries(rootDir);
    const entries = built.entries;
    const baseKeys = built.keys;
    const expectedCases = makeExpectedCases(entries);
    const profileAttestations = { [MODEL_PROFILE_ID]: true };

    const cleanSelfDiff = symmetricDifferenceKeys(baseKeys, baseKeys);
    const swappedKeys = [...baseKeys];
    swappedKeys[0] = `fake-tc52-swap:${swappedKeys[0].split(':').slice(2).join(':')}`;
    const idSwapDiff = symmetricDifferenceKeys(baseKeys, swappedKeys);

    const c17Additions = Object.fromEntries(C17_PILOT_PROBLEM_IDS.map((id) => [id, ['c']]));
    const c17Built = buildContentKeyEntries(rootDir, { runtimeAdditionsByProblemId: c17Additions });
    const c17VsBase = symmetricDifferenceKeys(c17Built.keys, baseKeys);
    const baseVsC17 = symmetricDifferenceKeys(baseKeys, c17Built.keys);
    const contractsC17Unapproved = !Object.values(contracts.MODE_RUNTIMES ?? {})
        .some((runtimes) => Array.isArray(runtimes) && runtimes.includes('c'));

    const cleanSim = simulateCertificationRecords({ entries, expectedCases });
    const cleanParity = evaluateCertificationParity({
        expectedCases,
        records: cleanSim.records,
        profileAttestations,
    });

    const cancelledSim = simulateCertificationRecords({ entries, expectedCases, cancelFirstSlot: true });
    const cancelledParity = evaluateCertificationParity({
        expectedCases,
        records: cancelledSim.records,
        profileAttestations,
    });

    const negativeControls = runNegativeControls({
        entries,
        expectedCases,
        cleanRecords: cleanSim.records,
        profileAttestations,
    });

    const existingSample = runDossier52OnSimulatedOrchestrator(rootDir, { sampleKeys: 6 });
    const existingSampleCoverage = {
        sampleKeys: 6,
        expectedSlots: 18,
        cleanOk: existingSample.sampleParity.clean.ok,
        cleanCertifiedKeyCount: existingSample.sampleParity.clean.certifiedKeyCount,
        cleanCertifiedSlotCount: existingSample.sampleParity.clean.certifiedSlotCount,
        cancelledSlot0Ok: existingSample.sampleParity.withCancelledSlot0LateResult.ok,
        cancelledSlot0RecordCount: existingSample.sampleParity.withCancelledSlot0LateResult.recordsCount,
        cancelledSlot0LateIgnoredCount: existingSample.sampleParity.withCancelledSlot0LateResult.lateResultsIgnored.length,
        cancelledSlot0MissingReasonsSorted: uniqueReasonsFromSample(
            existingSample.sampleParity.withCancelledSlot0LateResult.missingSlotReasons,
        ),
        seInjectedOk: existingSample.sampleParity.seRecordInjected.ok,
        seInjectedReasonsSorted: sortedUnique(existingSample.sampleParity.seRecordInjected.nonCertifyingReasons),
        idSwapDetected: existingSample.idSwapSameCountDetected.ok === false &&
            existingSample.idSwapSameCountDetected.missingCount === 1 &&
            existingSample.idSwapSameCountDetected.unexpectedCount === 1,
        full272ExecutionCertified: existingSample.full272ExecutionCertified,
        full272Scope: existingSample.full272Scope,
    };

    const byCategory = {};
    for (const category of CERTIFYING_CATEGORIES) {
        byCategory[category] = {
            expected: cleanParity.byCategory[category].expected,
            certified: cleanParity.byCategory[category].certified,
        };
    }

    const controlsByName = new Map(negativeControls.map((control) => [control.name, control]));
    const invariants = {
        baseKeySet272Unique: baseKeys.length === BASE_TOTAL_PAIRS &&
            new Set(baseKeys).size === BASE_TOTAL_PAIRS &&
            Object.entries(BASE_PILLAR_PAIRS).every(([pillar, pairs]) =>
                entries.filter((entry) => entry.pillar === pillar).length === pairs),
        cleanSelfDifferenceOk: cleanSelfDiff.ok === true,
        equalCountIdSwapDetected: idSwapDiff.ok === false &&
            idSwapDiff.expectedCount === BASE_TOTAL_PAIRS &&
            idSwapDiff.actualCount === BASE_TOTAL_PAIRS &&
            idSwapDiff.missingCount === 1 &&
            idSwapDiff.unexpectedCount === 1,
        c17InMemory276NotCertified: c17Built.keys.length === 276 &&
            c17Built.simulatedAdditions === 4 &&
            c17VsBase.ok === false &&
            c17VsBase.missingCount === 4 &&
            c17VsBase.unexpectedCount === 0 &&
            baseVsC17.unexpectedCount === 4 &&
            contractsC17Unapproved === true,
        simulatedFull272ParityCertified: cleanParity.ok === true &&
            cleanParity.expectedKeyCount === BASE_TOTAL_PAIRS &&
            cleanParity.certifiedKeyCount === BASE_TOTAL_PAIRS &&
            cleanParity.expectedSlotCount === BASE_TOTAL_PAIRS * CERTIFYING_CATEGORIES.length &&
            cleanParity.certifiedSlotCount === BASE_TOTAL_PAIRS * CERTIFYING_CATEGORIES.length &&
            cleanSim.records.length === BASE_TOTAL_PAIRS * CERTIFYING_CATEGORIES.length &&
            cleanSim.stats.receiptCount === cleanSim.records.length,
        cancelledSlotLateResultNotCertified: cancelledParity.ok === false &&
            cancelledParity.certifiedKeyCount === BASE_TOTAL_PAIRS - 1 &&
            cancelledParity.certifiedSlotCount === BASE_TOTAL_PAIRS * CERTIFYING_CATEGORIES.length - 1 &&
            cancelledParity.missingSlots.length === 1 &&
            parityReasonCodes(cancelledParity).join(',') === 'no-record' &&
            cancelledSim.lateResultsIgnored === 1 &&
            cancelledSim.lateResultCode === 'LATE_RESULT_IGNORED',
        skippedRecordNotCertified: controlsByName.get('skipped_flag_true')?.rejectedAsExpected === true,
        notRunRecordNotCertified: controlsByName.get('status_not_run')?.rejectedAsExpected === true,
        seRecordNotCertified: controlsByName.get('se_verdict_with_infra_error')?.rejectedAsExpected === true,
        unattestedProfileSelfClaimNotCertified: controlsByName.get('profile_unattested_self_claim')?.rejectedAsExpected === true,
        allNegativeControlsRejected: negativeControls.every((control) => control.rejectedAsExpected === true),
        existingSampleCoverageConsistent: existingSampleCoverage.cleanOk === true &&
            existingSampleCoverage.cleanCertifiedKeyCount === 6 &&
            existingSampleCoverage.cleanCertifiedSlotCount === 18 &&
            existingSampleCoverage.cancelledSlot0Ok === false &&
            existingSampleCoverage.cancelledSlot0MissingReasonsSorted.join(',') === 'no-record' &&
            existingSampleCoverage.seInjectedOk === false &&
            existingSampleCoverage.seInjectedReasonsSorted.join(',') === 'infra-error-se' &&
            existingSampleCoverage.idSwapDetected === true &&
            existingSampleCoverage.full272ExecutionCertified === false &&
            existingSampleCoverage.full272Scope === 'NOT_RUN_EXTERNAL_SANDBOX',
        springLiveNotClaimed: BOUNDARIES.springLive === 'NOT_RUN_SPRING_LIVE' &&
            BOUNDARIES.springReal === false &&
            BOUNDARIES.full272RealExecutionCertified === false &&
            BOUNDARIES.full272RealExecution === 'NOT_RUN',
        modelOnlyProfileLabeled: cleanSim.records.every((record) => record.profileId === MODEL_PROFILE_ID) &&
            profileAttestations[MODEL_PROFILE_ID] === true,
    };
    const invariantsOK = Object.values(invariants).every(Boolean);

    return {
        schemaVersion: SCHEMA_VERSION,
        scopeLabel: SCOPE_LABEL,
        orchestrator: {
            model: SIMULATED_ORCHESTRATOR_MODEL,
            springReal: false,
            independentOfSpring: true,
            recordsAreModelRoutingReceiptsNotEngineRuns: true,
            profileIdUsed: MODEL_PROFILE_ID,
            profileAttestationSimulatedNotHostVerified: true,
        },
        tc52KeySet: {
            basePillarPairs: { ...BASE_PILLAR_PAIRS },
            baseTotalPairs: BASE_TOTAL_PAIRS,
            builtUniqueKeyCount: new Set(baseKeys).size,
            baseKeySetDigest: keySetDigest(baseKeys),
            cleanSelfDifferenceOk: cleanSelfDiff.ok,
            equalCountIdSwap: {
                expectedCount: idSwapDiff.expectedCount,
                actualCount: idSwapDiff.actualCount,
                missingCount: idSwapDiff.missingCount,
                unexpectedCount: idSwapDiff.unexpectedCount,
                ok: idSwapDiff.ok,
            },
            c17InMemorySimulation: {
                inMemoryOnly: true,
                filesModified: false,
                runtimeCertified: false,
                totalKeys: c17Built.keys.length,
                addedKeys: c17Built.simulatedAdditions,
                diffMissingCount: c17VsBase.missingCount,
                diffUnexpectedCount: c17VsBase.unexpectedCount,
                diffOk: c17VsBase.ok,
                contractsRuntimeCUnapproved: contractsC17Unapproved,
            },
        },
        simulatedFull272Parity: {
            ok: cleanParity.ok,
            expectedKeyCount: cleanParity.expectedKeyCount,
            certifiedKeyCount: cleanParity.certifiedKeyCount,
            expectedSlotCount: cleanParity.expectedSlotCount,
            certifiedSlotCount: cleanParity.certifiedSlotCount,
            byCategory,
            orchestratorJobsEnqueued: cleanSim.stats.totalJobs,
            orchestratorReceiptsAccepted: cleanSim.stats.receiptCount,
            orchestratorLateRejectedCount: cleanSim.stats.lateRejectedCount,
            orchestratorDuplicateReceiptJobs: cleanSim.stats.duplicateReceiptJobs,
        },
        simulatedCancelledSlotParity: {
            parityOk: cancelledParity.ok,
            expectedKeyCount: cancelledParity.expectedKeyCount,
            certifiedKeyCount: cancelledParity.certifiedKeyCount,
            expectedSlotCount: cancelledParity.expectedSlotCount,
            certifiedSlotCount: cancelledParity.certifiedSlotCount,
            missingSlotCount: cancelledParity.missingSlots.length,
            missingSlotReasonsSorted: parityReasonCodes(cancelledParity),
            orchestratorJobsEnqueued: cancelledSim.stats.totalJobs,
            orchestratorReceiptsAccepted: cancelledSim.stats.receiptCount,
            orchestratorCancelledJobs: cancelledSim.cancelledJobs,
            orchestratorLateRejectedCount: cancelledSim.stats.lateRejectedCount,
            lateResultsIgnored: cancelledSim.lateResultsIgnored,
            lateResultCode: cancelledSim.lateResultCode,
        },
        negativeControls,
        existingSampleCoverage,
        invariants,
        invariantsOK,
        boundaries: { ...BOUNDARIES },
        handoff: {
            targetPhase: '06',
            springWiringStatus: 'NOT_RUN_SPRING_LIVE',
            document: 'docs/dossier52-simulated-spring-handoff-phase16.md',
        },
    };
}

export function evaluateEvidenceInvariants(evidence) {
    const errors = [];
    const expect = (condition, message) => {
        if (!condition) errors.push(message);
    };
    const e = evidence && typeof evidence === 'object' ? evidence : {};

    expect(e.schemaVersion === SCHEMA_VERSION, 'schemaVersion must match');
    expect(e.scopeLabel === SCOPE_LABEL, 'scopeLabel must match');
    expect(e.orchestrator?.model === SIMULATED_ORCHESTRATOR_MODEL, 'orchestrator model must be simulated-orchestrator');
    expect(e.orchestrator?.springReal === false, 'orchestrator springReal must be false');
    expect(e.orchestrator?.independentOfSpring === true, 'orchestrator independentOfSpring must be true');
    expect(e.orchestrator?.recordsAreModelRoutingReceiptsNotEngineRuns === true, 'model records must not claim engine runs');
    expect(e.orchestrator?.profileIdUsed === MODEL_PROFILE_ID, 'model profileId must be model-only-profile');
    expect(e.orchestrator?.profileAttestationSimulatedNotHostVerified === true, 'model attestation must be labelled simulated');

    const keys = e.tc52KeySet ?? {};
    expect(keys.baseTotalPairs === BASE_TOTAL_PAIRS, 'baseTotalPairs must be 272');
    expect(keys.builtUniqueKeyCount === BASE_TOTAL_PAIRS, 'builtUniqueKeyCount must be 272');
    expect(JSON.stringify(canonicalize(keys.basePillarPairs)) === JSON.stringify(canonicalize(BASE_PILLAR_PAIRS)), 'basePillarPairs must match');
    expect(typeof keys.baseKeySetDigest === 'string' && /^sha256:[0-9a-f]{64}$/.test(keys.baseKeySetDigest), 'baseKeySetDigest must be sha256');
    expect(keys.cleanSelfDifferenceOk === true, 'clean self difference must be ok');
    expect(keys.equalCountIdSwap?.ok === false, 'equal-count ID swap must fail parity');
    expect(keys.equalCountIdSwap?.expectedCount === BASE_TOTAL_PAIRS && keys.equalCountIdSwap?.actualCount === BASE_TOTAL_PAIRS, 'ID swap must keep total count equal');
    expect(keys.equalCountIdSwap?.missingCount === 1 && keys.equalCountIdSwap?.unexpectedCount === 1, 'ID swap must report 1 missing and 1 unexpected');
    const c17 = keys.c17InMemorySimulation ?? {};
    expect(c17.inMemoryOnly === true && c17.filesModified === false && c17.runtimeCertified === false, 'C17 simulation must stay in-memory and uncertified');
    expect(c17.totalKeys === 276 && c17.addedKeys === 4, 'C17 simulation must add 4 keys in memory to 276');
    expect(c17.diffMissingCount === 4 && c17.diffUnexpectedCount === 0 && c17.diffOk === false, 'C17 in-memory diff must match 4 additions');
    expect(c17.contractsRuntimeCUnapproved === true, 'C17 runtime c must remain unapproved in contracts');

    const full = e.simulatedFull272Parity ?? {};
    expect(full.ok === true, 'full 272 simulated parity must be ok');
    expect(full.expectedKeyCount === BASE_TOTAL_PAIRS && full.certifiedKeyCount === BASE_TOTAL_PAIRS, 'full simulated parity must certify 272 keys');
    expect(full.expectedSlotCount === 816 && full.certifiedSlotCount === 816, 'full simulated parity must certify 816 slots');
    for (const category of CERTIFYING_CATEGORIES) {
        expect(full.byCategory?.[category]?.expected === BASE_TOTAL_PAIRS, `byCategory ${category} expected 272`);
        expect(full.byCategory?.[category]?.certified === BASE_TOTAL_PAIRS, `byCategory ${category} certified 272`);
    }
    expect(full.orchestratorJobsEnqueued === 816 && full.orchestratorReceiptsAccepted === 816, 'full simulated orchestrator must accept 816 receipts');
    expect(full.orchestratorLateRejectedCount === 0 && full.orchestratorDuplicateReceiptJobs === 0, 'clean simulated run must not reject late or duplicate receipts');

    const cancelled = e.simulatedCancelledSlotParity ?? {};
    expect(cancelled.parityOk === false, 'cancelled slot parity must not be ok');
    expect(cancelled.expectedKeyCount === BASE_TOTAL_PAIRS && cancelled.certifiedKeyCount === BASE_TOTAL_PAIRS - 1, 'cancelled slot must drop exactly 1 key');
    expect(cancelled.expectedSlotCount === 816 && cancelled.certifiedSlotCount === 815, 'cancelled slot must drop exactly 1 slot');
    expect(cancelled.missingSlotCount === 1, 'cancelled slot must report exactly 1 missing slot');
    expect(JSON.stringify(cancelled.missingSlotReasonsSorted) === JSON.stringify(['no-record']), 'cancelled slot must be missing with no-record');
    expect(cancelled.orchestratorJobsEnqueued === 816 && cancelled.orchestratorReceiptsAccepted === 815 && cancelled.orchestratorCancelledJobs === 1, 'cancelled simulated run counts');
    expect(cancelled.lateResultsIgnored === 1 && cancelled.lateResultCode === 'LATE_RESULT_IGNORED', 'late result must be ignored once');

    const controls = Array.isArray(e.negativeControls) ? e.negativeControls : [];
    expect(controls.length === Object.keys(REQUIRED_NEGATIVE_CONTROLS).length, 'negative control count must match');
    const byName = new Map(controls.map((control) => [control?.name, control]));
    for (const [name, expected] of Object.entries(REQUIRED_NEGATIVE_CONTROLS)) {
        const control = byName.get(name);
        expect(Boolean(control), `missing negative control ${name}`);
        if (!control) continue;
        expect(control.rejectedAsExpected === true, `negative control ${name} must be rejected`);
        expect(control.parityOk === false, `negative control ${name} must have parityOk=false`);
        expect(control.certifiedKeyCount === expected.certifiedKeyCount, `negative control ${name} certifiedKeyCount`);
        expect(control.certifiedSlotCount === expected.certifiedSlotCount, `negative control ${name} certifiedSlotCount`);
        expect(control.unexpectedRecordCount === expected.unexpectedRecordCount, `negative control ${name} unexpectedRecordCount`);
        if (expected.reason !== null) {
            expect(Array.isArray(control.reasonCodesSorted) && control.reasonCodesSorted.includes(expected.reason), `negative control ${name} must include reason ${expected.reason}`);
        } else {
            expect(Array.isArray(control.reasonCodesSorted) && control.reasonCodesSorted.length === 0, `negative control ${name} must have no missing-slot reasons`);
        }
    }

    const sample = e.existingSampleCoverage ?? {};
    expect(sample.sampleKeys === 6 && sample.expectedSlots === 18, 'existing sample coverage shape');
    expect(sample.cleanOk === true && sample.cleanCertifiedKeyCount === 6 && sample.cleanCertifiedSlotCount === 18, 'existing sample clean coverage');
    expect(sample.cancelledSlot0Ok === false && sample.cancelledSlot0RecordCount === 17 && sample.cancelledSlot0LateIgnoredCount === 1, 'existing sample cancelled coverage');
    expect(JSON.stringify(sample.cancelledSlot0MissingReasonsSorted) === JSON.stringify(['no-record']), 'existing sample cancelled reason');
    expect(sample.seInjectedOk === false && JSON.stringify(sample.seInjectedReasonsSorted) === JSON.stringify(['infra-error-se']), 'existing sample SE coverage');
    expect(sample.idSwapDetected === true && sample.full272ExecutionCertified === false && sample.full272Scope === 'NOT_RUN_EXTERNAL_SANDBOX', 'existing sample boundaries');

    const invariants = e.invariants ?? {};
    expect(Object.keys(invariants).length > 0, 'invariants must be recorded');
    for (const [key, value] of Object.entries(invariants)) {
        expect(value === true, `invariant ${key} must be true`);
    }
    expect(e.invariantsOK === true, 'invariantsOK must be true');

    const b = e.boundaries ?? {};
    expect(b.springLive === 'NOT_RUN_SPRING_LIVE' && b.springReal === false, 'boundaries must not claim Spring live');
    expect(b.externalSandboxLinux === 'NOT_RUN_EXTERNAL_SANDBOX', 'external sandbox boundary');
    expect(b.g6Certification === 'NOT_RUN', 'G6 boundary');
    expect(b.githubActionsCi === 'NOT_RUN_CI', 'CI boundary');
    expect(b.humanStudy === 'NOT_RUN_HUMAN_STUDY', 'human study boundary');
    expect(b.full272RealExecutionCertified === false && b.full272RealExecution === 'NOT_RUN', 'full 272 real execution boundary');
    expect(b.existingSpringQueueProbeIsNotDossier52Certification === true, 'existing Spring queue probe must not be confused with dossier 52');
    expect(b.forbiddenPort8888Used === false, 'forbidden port boundary');

    expect(e.handoff?.targetPhase === '06', 'handoff target phase must be 06');
    expect(e.handoff?.springWiringStatus === 'NOT_RUN_SPRING_LIVE', 'handoff Spring status must be NOT_RUN_SPRING_LIVE');
    expect(e.handoff?.document === 'docs/dossier52-simulated-spring-handoff-phase16.md', 'handoff document path');

    const raw = JSON.stringify(e);
    expect(!/[A-Za-z]:\\\\/.test(raw), 'evidence must not contain absolute Windows paths');
    expect(!/\/(?:Users|home)\//.test(raw), 'evidence must not contain absolute home paths');
    expect(!/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(raw), 'evidence must not contain timestamps');

    return { ok: errors.length === 0, errors };
}

export function readCommittedEvidence({ rootDir = DEFAULT_REPO_ROOT } = {}) {
    return readFileSync(resolve(rootDir, EVIDENCE_REL), 'utf8');
}

const invokedDirectly = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
    const args = process.argv.slice(2);
    let outPath = resolve(DEFAULT_REPO_ROOT, EVIDENCE_REL);
    for (let i = 0; i < args.length; i += 1) {
        if (args[i] === '--out' && args[i + 1]) {
            outPath = resolve(args[i + 1]);
            i += 1;
        }
    }
    const evidence = runAudit({ rootDir: DEFAULT_REPO_ROOT });
    const evaluation = evaluateEvidenceInvariants(evidence);
    if (!evaluation.ok) {
        console.error(`dossier52 audit invariants failed: ${evaluation.errors.join('; ')}`);
        process.exit(1);
    }
    writeFileSync(outPath, canonicalJson(evidence), 'utf8');
    console.log(`wrote ${EVIDENCE_REL}`);
}
