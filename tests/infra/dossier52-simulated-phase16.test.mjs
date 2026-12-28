/**
 * Phase 16 final item: TC-52 certification parity on an independent simulated
 * orchestrator (model-only, not Spring).
 *
 * Runs the audit against the working tree, requires canonical LF JSON to match
 * the committed evidence byte-for-byte, asserts all positive/negative controls
 * and boundaries, and verifies the invariant evaluator rejects tampered
 * evidence. Never reads plans/ or .git; spawns nothing and uses no port.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
    BOUNDARIES,
    DEFAULT_REPO_ROOT,
    EVIDENCE_REL,
    MODEL_PROFILE_ID,
    REQUIRED_NEGATIVE_CONTROLS,
    SCHEMA_VERSION,
    canonicalJson,
    evaluateEvidenceInvariants,
    readCommittedEvidence,
    runAudit,
} from '../../infra/release/dossier52-simulated-phase16-audit.mjs';
import { runDossier52OnSimulatedOrchestrator } from '../../infra/release/worker-cancel-audit.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const evidencePath = path.join(repoRoot, EVIDENCE_REL);

function readCommittedParsed() {
    const raw = readCommittedEvidence({ rootDir: repoRoot });
    assert.equal(raw.includes('\r'), false, 'committed evidence must use LF line endings');
    assert.equal(raw.endsWith('\n'), true, 'committed evidence must end with LF');
    const parsed = JSON.parse(raw);
    assert.equal(raw, canonicalJson(parsed), 'committed evidence must be canonical JSON (sorted keys, 2-space indent, LF)');
    return { raw, parsed };
}

test('Phase 16 Dossier 52 simulated evidence is canonical and matches fresh independent-orchestrator audit', () => {
    const { raw, parsed } = readCommittedParsed();
    const fresh = runAudit({ rootDir: repoRoot });
    assert.equal(canonicalJson(fresh), canonicalJson(parsed), 'fresh audit must equal committed evidence');
    assert.equal(canonicalJson(fresh), raw, 'fresh audit serialization must match committed bytes');
    assert.equal(fresh.schemaVersion, SCHEMA_VERSION);
    assert.equal(fresh.invariantsOK, true, JSON.stringify(fresh.invariants));
    assert.ok(Object.keys(fresh.invariants).length >= 12);
    assert.ok(Object.values(fresh.invariants).every((value) => value === true));

    // No host paths, secrets, ports or timestamps in canonical evidence.
    assert.equal(/[A-Za-z]:\\/.test(raw), false, 'no absolute Windows paths');
    assert.equal(/\/(?:Users|home)\//.test(raw), false, 'no absolute home paths');
    assert.equal(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(raw), false, 'no timestamps');
    assert.equal(raw.includes('lease_token_'), false, 'no raw lease tokens');
    assert.equal(raw.includes('leaseToken'), false, 'no leaseToken fields');
    assert.equal(raw.includes('":8888'), false, 'no forbidden port endpoint');

    assert.equal(fresh.orchestrator.model, 'simulated-orchestrator');
    assert.equal(fresh.orchestrator.springReal, false);
    assert.equal(fresh.orchestrator.independentOfSpring, true);
    assert.equal(fresh.orchestrator.recordsAreModelRoutingReceiptsNotEngineRuns, true);
    assert.equal(fresh.orchestrator.profileIdUsed, MODEL_PROFILE_ID);
    assert.equal(fresh.orchestrator.profileAttestationSimulatedNotHostVerified, true);
    assert.deepEqual(fresh.boundaries, BOUNDARIES);
    assert.equal(fresh.boundaries.springLive, 'NOT_RUN_SPRING_LIVE');
    assert.equal(fresh.boundaries.springReal, false);
    assert.equal(fresh.boundaries.g6Certification, 'NOT_RUN');
    assert.equal(fresh.boundaries.githubActionsCi, 'NOT_RUN_CI');
    assert.equal(fresh.boundaries.externalSandboxLinux, 'NOT_RUN_EXTERNAL_SANDBOX');
    assert.equal(fresh.boundaries.full272RealExecutionCertified, false);
    assert.equal(fresh.boundaries.full272RealExecution, 'NOT_RUN');
    assert.equal(fresh.handoff.targetPhase, '06');
    assert.equal(fresh.handoff.springWiringStatus, 'NOT_RUN_SPRING_LIVE');
    assert.equal(fs.existsSync(path.join(repoRoot, fresh.handoff.document)), true, 'handoff doc linked by evidence must exist');
});

test('TC-52 key set has 272 unique manifest keys, catches equal-count ID swap and keeps C17 in-memory only', () => {
    const { parsed } = readCommittedParsed();
    const keys = parsed.tc52KeySet;
    assert.equal(keys.baseTotalPairs, 272);
    assert.equal(keys.builtUniqueKeyCount, 272);
    assert.deepEqual(keys.basePillarPairs, { algorithms: 128, sql: 64, systemDesign: 20, designPatterns: 60 });
    assert.match(keys.baseKeySetDigest, /^sha256:[0-9a-f]{64}$/);
    assert.equal(keys.cleanSelfDifferenceOk, true);
    assert.deepEqual(keys.equalCountIdSwap, {
        actualCount: 272,
        expectedCount: 272,
        missingCount: 1,
        ok: false,
        unexpectedCount: 1,
    });
    assert.deepEqual(keys.c17InMemorySimulation, {
        addedKeys: 4,
        contractsRuntimeCUnapproved: true,
        diffMissingCount: 4,
        diffOk: false,
        diffUnexpectedCount: 0,
        filesModified: false,
        inMemoryOnly: true,
        runtimeCertified: false,
        totalKeys: 276,
    });
});

test('full 272x3 = 816 simulated certification slots certify in model and negative controls never count as pass', () => {
    const { parsed } = readCommittedParsed();
    const full = parsed.simulatedFull272Parity;
    assert.equal(full.ok, true);
    assert.equal(full.expectedKeyCount, 272);
    assert.equal(full.certifiedKeyCount, 272);
    assert.equal(full.expectedSlotCount, 816);
    assert.equal(full.certifiedSlotCount, 816);
    assert.deepEqual(full.byCategory, {
        'leak-guard': { certified: 272, expected: 272 },
        negative: { certified: 272, expected: 272 },
        positive: { certified: 272, expected: 272 },
    });
    assert.equal(full.orchestratorJobsEnqueued, 816);
    assert.equal(full.orchestratorReceiptsAccepted, 816);
    assert.equal(full.orchestratorLateRejectedCount, 0);
    assert.equal(full.orchestratorDuplicateReceiptJobs, 0);

    const cancelled = parsed.simulatedCancelledSlotParity;
    assert.equal(cancelled.parityOk, false);
    assert.equal(cancelled.certifiedKeyCount, 271);
    assert.equal(cancelled.certifiedSlotCount, 815);
    assert.equal(cancelled.missingSlotCount, 1);
    assert.deepEqual(cancelled.missingSlotReasonsSorted, ['no-record']);
    assert.equal(cancelled.orchestratorJobsEnqueued, 816);
    assert.equal(cancelled.orchestratorReceiptsAccepted, 815);
    assert.equal(cancelled.orchestratorCancelledJobs, 1);
    assert.equal(cancelled.lateResultsIgnored, 1);
    assert.equal(cancelled.lateResultCode, 'LATE_RESULT_IGNORED');

    assert.equal(parsed.negativeControls.length, Object.keys(REQUIRED_NEGATIVE_CONTROLS).length);
    const byName = new Map(parsed.negativeControls.map((control) => [control.name, control]));
    for (const [name, expected] of Object.entries(REQUIRED_NEGATIVE_CONTROLS)) {
        const control = byName.get(name);
        assert.ok(control, `missing negative control ${name}`);
        assert.equal(control.rejectedAsExpected, true, name);
        assert.equal(control.parityOk, false, name);
        assert.equal(control.certifiedKeyCount, expected.certifiedKeyCount, name);
        assert.equal(control.certifiedSlotCount, expected.certifiedSlotCount, name);
        assert.equal(control.unexpectedRecordCount, expected.unexpectedRecordCount, name);
        if (expected.reason !== null) {
            assert.ok(control.reasonCodesSorted.includes(expected.reason), `${name} reason ${expected.reason}`);
        } else {
            assert.deepEqual(control.reasonCodesSorted, [], `${name} unexpected record has no missing-slot reason`);
        }
    }
    for (const required of ['skipped_flag_true', 'status_not_run', 'se_verdict_with_infra_error', 'profile_unattested_self_claim']) {
        const control = byName.get(required);
        assert.equal(control.certifiedKeyCount, 271, `${required} must not certify key`);
        assert.equal(control.certifiedSlotCount, 815, `${required} must not certify slot`);
        assert.equal(control.rejectedAsExpected, true, required);
    }
});

test('existing worker-cancel TC-52 sample coverage is unchanged and documented honestly beside full simulated evidence', () => {
    const { parsed } = readCommittedParsed();
    assert.deepEqual(parsed.existingSampleCoverage, {
        cancelledSlot0LateIgnoredCount: 1,
        cancelledSlot0MissingReasonsSorted: ['no-record'],
        cancelledSlot0Ok: false,
        cancelledSlot0RecordCount: 17,
        cleanCertifiedKeyCount: 6,
        cleanCertifiedSlotCount: 18,
        cleanOk: true,
        expectedSlots: 18,
        full272ExecutionCertified: false,
        full272Scope: 'NOT_RUN_EXTERNAL_SANDBOX',
        idSwapDetected: true,
        sampleKeys: 6,
        seInjectedOk: false,
        seInjectedReasonsSorted: ['infra-error-se'],
    });
    const liveSample = runDossier52OnSimulatedOrchestrator(repoRoot, { sampleKeys: 6 });
    assert.equal(liveSample.model, 'simulated-orchestrator');
    assert.equal(liveSample.springReal, false);
    assert.equal(liveSample.sampleParity.clean.ok, true);
    assert.equal(liveSample.full272ExecutionCertified, false);
    assert.equal(liveSample.full272Scope, 'NOT_RUN_EXTERNAL_SANDBOX');
});

test('audit module is import-safe and does not reference plans/, .git, child_process or host paths', () => {
    const source = fs.readFileSync(path.join(repoRoot, 'infra', 'release', 'dossier52-simulated-phase16-audit.mjs'), 'utf8');
    assert.equal(source.includes('plans/'), false, 'audit source must not reference plans/');
    assert.equal(/\.git(?:[\\/]|[^a-zA-Z])/.test(source), false, 'audit source must not reference .git');
    assert.equal(source.includes('child_process'), false, 'audit is pure in-memory and spawns nothing');
    assert.equal(/[A-Za-z]:\\/.test(source), false, 'audit source must not embed host drive paths');
});

test('invariant evaluator rejects tampered evidence across parity, controls, boundaries, labels and invariants', () => {
    const { parsed } = readCommittedParsed();
    assert.equal(evaluateEvidenceInvariants(parsed).ok, true);

    const mutations = [
        ['spring live overclaimed', (e) => { e.boundaries.springLive = 'PASS'; }],
        ['springReal true', (e) => { e.boundaries.springReal = true; }],
        ['G6 overclaimed', (e) => { e.boundaries.g6Certification = 'PASS'; }],
        ['CI overclaimed', (e) => { e.boundaries.githubActionsCi = 'PASS'; }],
        ['full 272 real execution overclaimed', (e) => { e.boundaries.full272RealExecutionCertified = true; }],
        ['orchestrator claimed Spring', (e) => { e.orchestrator.model = 'spring-real'; }],
        ['orchestrator springReal true', (e) => { e.orchestrator.springReal = true; }],
        ['model profile relabelled', (e) => { e.orchestrator.profileIdUsed = 'profile-linux-judge-v1'; }],
        ['full parity ok false', (e) => { e.simulatedFull272Parity.ok = false; }],
        ['full parity key count inflated', (e) => { e.simulatedFull272Parity.certifiedKeyCount = 273; }],
        ['full parity slot count reduced', (e) => { e.simulatedFull272Parity.certifiedSlotCount = 815; }],
        ['category certified reduced', (e) => { e.simulatedFull272Parity.byCategory.positive.certified = 271; }],
        ['receipt count mismatch', (e) => { e.simulatedFull272Parity.orchestratorReceiptsAccepted = 815; }],
        ['cancelled parity overclaimed', (e) => { e.simulatedCancelledSlotParity.parityOk = true; }],
        ['cancelled missing reason hidden', (e) => { e.simulatedCancelledSlotParity.missingSlotReasonsSorted = []; }],
        ['cancelled late result counted', (e) => { e.simulatedCancelledSlotParity.lateResultsIgnored = 0; }],
        ['skipped control accepted', (e) => {
            const c = e.negativeControls.find((x) => x.name === 'skipped_flag_true');
            c.rejectedAsExpected = false;
            c.parityOk = true;
        }],
        ['not-run control reason changed', (e) => {
            const c = e.negativeControls.find((x) => x.name === 'status_not_run');
            c.reasonCodesSorted = ['expected-verdict-mismatch'];
        }],
        ['SE control counted as certified', (e) => {
            const c = e.negativeControls.find((x) => x.name === 'se_verdict_with_infra_error');
            c.certifiedKeyCount = 272;
            c.certifiedSlotCount = 816;
        }],
        ['unattested profile control accepted', (e) => {
            const c = e.negativeControls.find((x) => x.name === 'profile_unattested_self_claim');
            c.parityOk = true;
        }],
        ['extra control removed', (e) => { e.negativeControls = e.negativeControls.slice(0, -1); }],
        ['key set count tampered', (e) => { e.tc52KeySet.baseTotalPairs = 271; }],
        ['ID swap missing hidden', (e) => { e.tc52KeySet.equalCountIdSwap.missingCount = 0; }],
        ['C17 certified', (e) => { e.tc52KeySet.c17InMemorySimulation.runtimeCertified = true; }],
        ['C17 files touched', (e) => { e.tc52KeySet.c17InMemorySimulation.filesModified = true; }],
        ['existing sample overclaimed', (e) => { e.existingSampleCoverage.cleanOk = false; }],
        ['existing sample scope overclaimed', (e) => { e.existingSampleCoverage.full272ExecutionCertified = true; }],
        ['invariant tampered false', (e) => { e.invariants.skippedRecordNotCertified = false; }],
        ['invariantsOK false', (e) => { e.invariantsOK = false; }],
        ['handoff spring status overclaimed', (e) => { e.handoff.springWiringStatus = 'PASS'; }],
        ['handoff target phase changed', (e) => { e.handoff.targetPhase = '15'; }],
        ['forbidden port used', (e) => { e.boundaries.forbiddenPort8888Used = true; }],
        ['schema version changed', (e) => { e.schemaVersion = 'other-v1'; }],
    ];
    for (const [name, mutate] of mutations) {
        const clone = structuredClone(parsed);
        mutate(clone);
        const result = evaluateEvidenceInvariants(clone);
        assert.equal(result.ok, false, `tampered evidence must be rejected: ${name}`);
    }
});

test('audit default root matches the module repository tree and does not touch .env files', () => {
    assert.equal(DEFAULT_REPO_ROOT, repoRoot);
    const source = fs.readFileSync(path.join(repoRoot, 'infra', 'release', 'dossier52-simulated-phase16-audit.mjs'), 'utf8');
    assert.equal(/\.env/i.test(source), false, 'audit must not reference .env files');
});
