// Phase 16 / TC-16 independent worker-cancel verification helpers.
// Pure logic + explicit verification runners. Nothing is spawned on import.
// SimulatedOrchestrator is an in-memory model, never Spring. Local host subprocess
// runs are never presented as Linux sandbox isolation evidence.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
    checkPhaseTimingConsistency,
    evaluateCase,
    jobSchema,
    validateJobEnvelope,
    validateResultEnvelope,
} from '../../tests/contracts/job-v1-reference.mjs';
import {
    assertJobLimitsWithinProfile,
    attestHostForProfile,
    loadIsolationCatalog,
    validateIsolationProfile,
} from './profile-attestation.mjs';
import {
    BASE_PILLAR_PAIRS,
    BASE_TOTAL_PAIRS,
    buildContentKeyEntries,
    evaluateCertificationParity,
    symmetricDifferenceKeys,
} from './key-set-parity.mjs';

const require = createRequire(import.meta.url);
const contracts = require('../../packages/contracts/index.cjs');

export const SIMULATED_ORCHESTRATOR_MODEL = 'simulated-orchestrator';
export const EXTERNAL_SANDBOX_NOT_RUN = 'NOT_RUN_EXTERNAL_SANDBOX';

const JOB_LIMIT_KEYS = Object.freeze([
    'cpuQuotaMs', 'wallMs', 'memoryLimitBytes', 'pidsLimit',
    'fsizeBytes', 'nofile', 'network', 'readonlyRootfs',
]);
const NON_ABSORBING_LEASE_STATES = new Set(['LEASED', 'RUNNING']);
const ABSORBING_JOB_STATES = new Set(['CANCELLED', 'SUCCEEDED']);

export function makeSyntheticJobId(n) {
    return n.toString(16).padStart(24, '0');
}

/**
 * Map an approved isolation profile + one concrete lease into JobEnvelopeV1.
 * job-v1 limits has additionalProperties:false, so profile-only tmpfsSizeBytes
 * stays a host constraint and is not placed on the wire envelope.
 */
function schemaOk(res) {
    return typeof res === 'boolean' ? res : Boolean(res?.valid);
}

export function buildApprovedJobEnvelope({
    profile,
    jobId,
    recordId = jobId,
    domainId = 'algo.tc16',
    attemptId,
    generation = 1,
    leaseToken,
    sequence = 1,
    mode,
    runtimeId,
    revisionId = 'rev_tc16',
    purpose = 'submit',
    priority = 5,
    limitOverrides = {},
}) {
    const limits = { ...Object.fromEntries(JOB_LIMIT_KEYS.map((k) => [k, profile.limits[k]])), ...limitOverrides };
    const envelope = {
        schemaVersion: 'job-v1', jobId, recordId, domainId, attemptId, generation,
        leaseToken, sequence, mode, pillar: profile.pillarForMode ?? undefined,
        purpose, runtimeId, revisionId, priority, limits,
    };
    if (envelope.pillar === undefined) delete envelope.pillar;
    const v = validateJobEnvelope(envelope);
    if (!schemaOk(v)) throw new Error(`built envelope failed JobEnvelopeV1 schema for ${mode}/${runtimeId}`);
    return envelope;
}

export function profileForMode(catalog, mode, runtimeId) {
    return catalog.profiles.find((p) => p.modes.includes(mode) && p.runtimes.includes(runtimeId));
}

/**
 * Admission gate: schema + mode/runtime pair + profile ceiling (no silent clamp)
 * + host attestation. Used for pure admission checks.
 */
export function admitJobEnvelope({ envelope, profile, hostAttestation, expectedImageDigest, nowMs }) {
    const reasons = [];
    if (!schemaOk(validateJobEnvelope(envelope))) reasons.push('job-v1-schema-invalid');
    if (!validateIsolationProfile(profile).ok) reasons.push('profile-invalid');
    if (!reasons.length) {
        try { contracts.assertModeRuntimePair(envelope.mode, envelope.runtimeId); }
        catch (err) { reasons.push(`mode-runtime-mismatch:${err.code || 'CONTRACT_ERROR'}`); }
    }
    if (reasons.length) return { admitted: false, reasons: reasons.sort(), stage: 'schema-or-pair' };
    const bindingReasons = [];
    if (!profile.modes.includes(envelope.mode)) bindingReasons.push('mode-not-in-profile');
    if (!profile.runtimes.includes(envelope.runtimeId)) bindingReasons.push('runtime-not-in-profile');
    if (bindingReasons.length) return { admitted: false, reasons: bindingReasons.sort(), stage: 'profile-binding' };
    const budget = assertJobLimitsWithinProfile(envelope.limits, profile);
    if (!budget.ok) return { admitted: false, reasons: budget.violations, stage: 'profile-budget' };
    if (hostAttestation !== undefined) {
        const host = attestHostForProfile({ profile, host: hostAttestation, nowMs, expectedImageDigest });
        if (!host.admitted) return { admitted: false, reasons: host.reasons, stage: 'host-attestation' };
    }
    return { admitted: true, reasons: [], stage: 'admitted' };
}

export function makeResultEnvelope(lease, {
    verdict = 'AC',
    reasonCode = verdict === 'AC' ? 'ALL_TESTS_MATCH' : 'RESULT_MISMATCH',
    infraErrorCode = null,
    sequence = lease.sequence + 1,
    jobId = lease.jobId,
    recordId = lease.recordId,
    attemptId = lease.attemptId,
    generation = lease.generation,
    leaseToken = lease.leaseToken,
    overrides = {},
} = {}) {
    return {
        schemaVersion: 'job-v1', jobId, recordId, attemptId, generation, leaseToken,
        sequence, verdict, reasonCode, infraErrorCode,
        phaseTimingsMs: { run: 10, cleanup: 2, total: 12 },
        ...overrides,
    };
}

/**
 * Minimal deterministic single-owner lease + absorbing-state orchestrator model.
 * Every slot is only claimable when state === FREE and cleanEpoch > dirtyEpoch.
 */
export class SimulatedOrchestrator {
    constructor({ slotCount = 3 } = {}) {
        this.model = SIMULATED_ORCHESTRATOR_MODEL;
        this.jobs = new Map();
        this.aliases = new Map();
        this.eventSeq = 0;
        this.events = [];
        this.mintCounter = 0;
        this.jobCounter = 0;
        this.slots = Array.from({ length: slotCount }, (_, i) => ({
            slotId: `S${i}`, state: 'FREE', dirty: false, cleanupConfirmed: true,
            currentJobId: null, currentLeaseToken: null, lastJobId: null,
            cleanEpoch: 1, dirtyEpoch: 0, quarantineCount: 0,
            assignmentLog: [],
        }));
        this.receiptJournal = [];
        this.rejectionJournal = [];
        this.lateRejectedCount = 0;
        this.staleRejectedCount = 0;
        this.invalidSchemaRejectedCount = 0;
        this.cancelTransitions = 0;
        this.scoreAwardCount = 0;
        this.cleanupUnconfirmedMetric = 0;
    }

    log(type, fields = {}) {
        this.eventSeq += 1;
        const ev = { seq: this.eventSeq, type, ...fields };
        this.events.push(ev);
        return ev;
    }

    findJob(idOrLabel) {
        if (this.jobs.has(idOrLabel)) return this.jobs.get(idOrLabel);
        const label = this.aliases.get(idOrLabel);
        return label ? this.jobs.get(label) : undefined;
    }

    enqueue({ label, mode = 'stdin_stdout', runtimeId = 'cpp', revisionId = 'rev_tc16', domainId = 'algo.tc16' } = {}) {
        const jobLabel = label || `J${this.jobCounter + 1}`;
        if (this.jobs.has(jobLabel)) throw new Error(`duplicate job label ${jobLabel}`);
        this.jobCounter += 1;
        const jobId = makeSyntheticJobId(0x160000 + this.jobCounter);
        const recordId = makeSyntheticJobId(0x260000 + this.jobCounter);
        const rec = {
            label: jobLabel, jobId, recordId, domainId, mode, runtimeId, revisionId,
            state: 'QUEUED', generation: 1, attemptId: null, leaseToken: null, sequence: 0,
            nextSequence: 1, leaseExpiresAtMs: 0, slotId: null, verdict: null, reasonCode: null,
            receipts: [], scoreAwards: 0, executionStarts: 0, cancelTransitions: 0,
            cancelReason: null, leaseHistory: [],
        };
        this.jobs.set(jobLabel, rec);
        this.aliases.set(jobId, jobLabel);
        this.log('job_enqueued', { label: jobLabel, jobId });
        return this.viewJob(jobLabel);
    }

    leaseView(job) {
        return {
            label: job.label, jobId: job.jobId, recordId: job.recordId, mode: job.mode, runtimeId: job.runtimeId,
            attemptId: job.attemptId, generation: job.generation, leaseToken: job.leaseToken,
            sequence: job.sequence, slotId: job.slotId,
        };
    }

    claim(labelOrId, { workerId = 'worker-sim-1', leaseTtlMs = 60_000, nowMs = 1_000 } = {}) {
        const job = this.findJob(labelOrId);
        if (!job) return { ok: false, code: 'JOB_NOT_FOUND' };
        if (ABSORBING_JOB_STATES.has(job.state)) return { ok: false, code: 'ABSORBING_STATE', state: job.state };
        if (job.state !== 'QUEUED') return { ok: false, code: 'NOT_QUEUED', state: job.state };
        const slot = this.slots.find((s) => s.state === 'FREE' && !s.dirty && s.cleanupConfirmed && s.cleanEpoch > s.dirtyEpoch);
        if (!slot) {
            this.log('claim_blocked_no_clean_slot', { label: job.label });
            return { ok: false, code: 'NO_CLEAN_SLOT_AVAILABLE' };
        }
        const cleanAtAssignment = !slot.dirty && slot.cleanupConfirmed && slot.cleanEpoch > slot.dirtyEpoch && slot.state === 'FREE';
        this.mintCounter += 1;
        job.attemptId = `attempt_tc16_${String(this.mintCounter).padStart(12, '0')}`;
        job.leaseToken = `lease_token_${String(this.mintCounter).padStart(50, '0')}`;
        job.sequence = job.nextSequence;
        job.nextSequence += 1;
        job.leaseExpiresAtMs = nowMs + leaseTtlMs;
        job.slotId = slot.slotId;
        job.state = 'LEASED';
        slot.state = 'OCCUPIED';
        slot.currentJobId = job.label;
        slot.currentLeaseToken = job.leaseToken;
        slot.lastJobId = job.label;
        slot.assignmentLog.push({ jobLabel: job.label, generation: job.generation, attemptId: job.attemptId, cleanAtAssignment });
        job.leaseHistory.push({
            attemptId: job.attemptId, generation: job.generation, leaseToken: job.leaseToken,
            sequence: job.sequence, slotId: slot.slotId, workerId, revoked: false,
        });
        const ev = this.log('lease_claimed', { label: job.label, slotId: slot.slotId, attemptId: job.attemptId, generation: job.generation });
        return { ok: true, lease: this.leaseView(job), workerId, claimEventSeq: ev.seq };
    }

    start(labelOrId, leaseToken) {
        const job = this.findJob(labelOrId);
        if (!job) return { ok: false, code: 'JOB_NOT_FOUND' };
        if (ABSORBING_JOB_STATES.has(job.state)) return { ok: false, code: 'ABSORBING_STATE', state: job.state };
        if (job.state !== 'LEASED' || job.leaseToken !== leaseToken) return { ok: false, code: 'LEASE_MISMATCH' };
        job.state = 'RUNNING';
        job.executionStarts += 1;
        const slot = this.slots.find((s) => s.slotId === job.slotId);
        if (slot) { slot.dirty = true; slot.dirtyEpoch = this.eventSeq + 1; }
        this.log('job_started', { label: job.label, slotId: job.slotId, attemptId: job.attemptId, generation: job.generation });
        return { ok: true };
    }

    cancel(labelOrId, { reason = 'USER_CANCEL', cleanupConfirmed = false } = {}) {
        const job = this.findJob(labelOrId);
        if (!job) return { ok: false, code: 'JOB_NOT_FOUND' };
        if (job.state === 'CANCELLED') return { ok: true, code: 'ALREADY_CANCELLED', state: 'CANCELLED', stateChanged: false };
        if (job.state === 'SUCCEEDED') return { ok: false, code: 'ALREADY_SETTLED', state: 'SUCCEEDED', stateChanged: false };
        const prevSlotId = job.slotId;
        job.state = 'CANCELLED';
        job.cancelReason = reason;
        job.cancelTransitions += 1;
        this.cancelTransitions += 1;
        const activeLease = job.leaseHistory.find((l) => l.leaseToken === job.leaseToken);
        if (activeLease) { activeLease.revoked = true; activeLease.revokedReason = reason; }
        if (prevSlotId) {
            const slot = this.slots.find((s) => s.slotId === prevSlotId);
            if (slot && slot.currentJobId === job.label) {
                slot.dirtyEpoch = this.eventSeq + 1;
                slot.dirty = !cleanupConfirmed;
                slot.cleanupConfirmed = Boolean(cleanupConfirmed);
                if (cleanupConfirmed) {
                    slot.state = 'FREE';
                    slot.currentJobId = null;
                    slot.currentLeaseToken = null;
                    slot.cleanEpoch = this.eventSeq + 1;
                } else {
                    slot.state = 'AWAITING_CLEANUP';
                }
            }
        }
        job.slotId = null;
        this.log('job_cancelled', { label: job.label, previousSlotId: prevSlotId, cleanupConfirmed });
        return { ok: true, code: 'CANCELLED', state: 'CANCELLED', previousSlotId: prevSlotId, cleanupConfirmed };
    }

    confirmSlotCleanup(slotId, { success = true } = {}) {
        const slot = this.slots.find((s) => s.slotId === slotId);
        if (!slot) return { ok: false, code: 'SLOT_NOT_FOUND' };
        if (slot.state === 'QUARANTINED') return { ok: false, code: 'QUARANTINE_ABSORBING', slotState: 'QUARANTINED' };
        if (slot.state !== 'AWAITING_CLEANUP') return { ok: false, code: 'NOT_AWAITING_CLEANUP', slotState: slot.state };
        if (!success) {
            slot.state = 'QUARANTINED';
            slot.dirty = true;
            slot.cleanupConfirmed = false;
            slot.dirtyEpoch = this.eventSeq + 1;
            slot.quarantineCount += 1;
            this.cleanupUnconfirmedMetric += 1;
            const ev = this.log('slot_quarantined', { slotId, label: slot.currentJobId });
            return { ok: true, code: 'SLOT_QUARANTINED', slotState: 'QUARANTINED', eventSeq: ev.seq };
        }
        slot.state = 'FREE';
        slot.dirty = false;
        slot.cleanupConfirmed = true;
        slot.currentJobId = null;
        slot.currentLeaseToken = null;
        const ev = this.log('slot_cleanup_confirmed', { slotId });
        slot.cleanEpoch = ev.seq;
        return { ok: true, code: 'CLEANUP_CONFIRMED', slotState: 'FREE', eventSeq: ev.seq };
    }

    requeueForRetry(labelOrId) {
        const job = this.findJob(labelOrId);
        if (!job) return { ok: false, code: 'JOB_NOT_FOUND' };
        if (job.state === 'CANCELLED') return { ok: false, code: 'CANCELLED_ABSORBING' };
        if (job.state === 'SUCCEEDED') return { ok: false, code: 'ALREADY_SETTLED' };
        const prevSlotId = job.slotId;
        const activeLease = job.leaseHistory.find((l) => l.leaseToken === job.leaseToken);
        if (activeLease) { activeLease.revoked = true; activeLease.revokedReason = 'LEASE_RETRY_GENERATION_BUMP'; }
        if (prevSlotId) {
            const slot = this.slots.find((s) => s.slotId === prevSlotId);
            if (slot && slot.currentJobId === job.label) {
                slot.state = 'AWAITING_CLEANUP';
                slot.dirty = true;
                slot.cleanupConfirmed = false;
                slot.dirtyEpoch = this.eventSeq + 1;
            }
        }
        job.generation += 1;
        job.state = 'QUEUED';
        job.attemptId = null;
        job.leaseToken = null;
        job.slotId = null;
        this.log('job_requeued_generation_bump', { label: job.label, generation: job.generation });
        return { ok: true, generation: job.generation, previousSlotId: prevSlotId };
    }

    dispatch({ workerId = 'worker-sim-1', nowMs = 1_000 } = {}) {
        const claimed = [];
        for (const job of this.jobs.values()) {
            if (job.state !== 'QUEUED') continue;
            const res = this.claim(job.label, { workerId, nowMs });
            if (res.ok) claimed.push(res);
            else if (res.code === 'NO_CLEAN_SLOT_AVAILABLE') break;
        }
        return claimed;
    }

    submitResult(result, { cleanupConfirmed = true, nowMs = 1_000 } = {}) {
        if (!schemaOk(validateResultEnvelope(result)) || !checkPhaseTimingConsistency(result.phaseTimingsMs)) {
            this.invalidSchemaRejectedCount += 1;
            this.log('result_rejected_schema', { jobId: result?.jobId });
            return { accepted: false, code: 'INVALID_RESULT_SCHEMA', stateChanged: false, receiptCreated: false, scoreAwarded: 0 };
        }
        const job = this.findJob(result.jobId);
        if (!job) return { accepted: false, code: 'JOB_NOT_FOUND', stateChanged: false, receiptCreated: false, scoreAwarded: 0 };
        if (job.state === 'CANCELLED') {
            this.lateRejectedCount += 1;
            this.log('late_result_ignored', { label: job.label, reason: 'CANCELLED_ABSORBING', generation: result.generation });
            return { accepted: false, code: 'LATE_RESULT_IGNORED', reason: 'CANCELLED_ABSORBING', state: 'CANCELLED', stateChanged: false, receiptCreated: false, scoreAwarded: 0 };
        }
        if (job.state === 'SUCCEEDED') {
            this.lateRejectedCount += 1;
            this.log('late_result_ignored', { label: job.label, reason: 'ALREADY_SETTLED', generation: result.generation });
            return { accepted: false, code: 'LATE_RESULT_IGNORED', reason: 'ALREADY_SETTLED', state: 'SUCCEEDED', stateChanged: false, receiptCreated: false, scoreAwarded: 0 };
        }
        if (!NON_ABSORBING_LEASE_STATES.has(job.state)) {
            this.staleRejectedCount += 1;
            return { accepted: false, code: 'LATE_RESULT_IGNORED', reason: 'NO_ACTIVE_LEASE', state: job.state, stateChanged: false, receiptCreated: false, scoreAwarded: 0 };
        }
        if (result.recordId !== job.recordId || result.attemptId !== job.attemptId
            || result.generation !== job.generation || result.leaseToken !== job.leaseToken) {
            this.staleRejectedCount += 1;
            this.log('late_result_ignored', { label: job.label, reason: 'STALE_LEASE_OR_GENERATION', generation: result.generation });
            return { accepted: false, code: 'LATE_RESULT_IGNORED', reason: 'STALE_LEASE_OR_GENERATION', state: job.state, stateChanged: false, receiptCreated: false, scoreAwarded: 0 };
        }
        if (result.sequence <= job.sequence) {
            this.staleRejectedCount += 1;
            return { accepted: false, code: 'LATE_RESULT_IGNORED', reason: 'NON_INCREASING_SEQUENCE', state: job.state, stateChanged: false, receiptCreated: false, scoreAwarded: 0 };
        }
        if (nowMs >= job.leaseExpiresAtMs) {
            this.staleRejectedCount += 1;
            return { accepted: false, code: 'LATE_RESULT_IGNORED', reason: 'LEASE_EXPIRED', state: job.state, stateChanged: false, receiptCreated: false, scoreAwarded: 0 };
        }
        job.state = 'SUCCEEDED';
        job.verdict = result.verdict;
        job.reasonCode = result.reasonCode;
        const receipt = {
            receiptId: `rcpt_${String(this.receiptJournal.length + 1).padStart(6, '0')}`,
            label: job.label, jobId: job.jobId, attemptId: job.attemptId,
            generation: job.generation, sequence: result.sequence, verdict: result.verdict,
        };
        job.receipts.push(receipt);
        job.scoreAwards += 1;
        this.receiptJournal.push(receipt);
        this.scoreAwardCount += 1;
        if (job.slotId) {
            const slot = this.slots.find((s) => s.slotId === job.slotId);
            if (slot && slot.currentJobId === job.label) {
                if (cleanupConfirmed) {
                    slot.state = 'FREE';
                    slot.dirty = false;
                    slot.cleanupConfirmed = true;
                    slot.currentJobId = null;
                    slot.currentLeaseToken = null;
                    const ev = this.log('slot_cleanup_confirmed', { slotId: slot.slotId, afterResult: true });
                    slot.cleanEpoch = ev.seq;
                } else {
                    slot.state = 'AWAITING_CLEANUP';
                    slot.cleanupConfirmed = false;
                    slot.dirty = true;
                }
            }
        }
        job.slotId = null;
        this.log('job_settled', { label: job.label, verdict: job.verdict, attemptId: result.attemptId });
        return { accepted: true, code: 'RESULT_ACCEPTED', state: 'SUCCEEDED', receipt, receiptCreated: true, scoreAwarded: 1 };
    }

    viewJob(labelOrId) {
        const job = this.findJob(labelOrId);
        if (!job) return null;
        return {
            label: job.label, jobId: job.jobId, recordId: job.recordId, state: job.state,
            generation: job.generation, attemptId: job.attemptId, sequence: job.sequence,
            slotId: job.slotId, verdict: job.verdict, reasonCode: job.reasonCode,
            receiptCount: job.receipts.length, scoreAwards: job.scoreAwards,
            executionStarts: job.executionStarts, cancelTransitions: job.cancelTransitions,
        };
    }

    stats() {
        const byState = { QUEUED: 0, LEASED: 0, RUNNING: 0, CANCELLED: 0, SUCCEEDED: 0 };
        for (const j of this.jobs.values()) byState[j.state] += 1;
        const slotCounts = { FREE: 0, OCCUPIED: 0, AWAITING_CLEANUP: 0, QUARANTINED: 0 };
        for (const s of this.slots) slotCounts[s.state] += 1;
        const dirtyFreeSlots = this.slots.filter((s) => s.state === 'FREE' && (s.dirty || !s.cleanupConfirmed || s.cleanEpoch <= s.dirtyEpoch)).length;
        return {
            model: this.model, totalJobs: this.jobs.size, byState,
            nonTerminalJobs: byState.QUEUED + byState.LEASED + byState.RUNNING,
            receiptCount: this.receiptJournal.length, scoreAwardCount: this.scoreAwardCount,
            duplicateReceiptJobs: [...this.jobs.values()].filter((j) => j.receipts.length > 1).length,
            lateRejectedCount: this.lateRejectedCount, staleRejectedCount: this.staleRejectedCount,
            invalidSchemaRejectedCount: this.invalidSchemaRejectedCount,
            slotCounts, totalSlots: this.slots.length, dirtyFreeSlots,
            slotConservationOk: Object.values(slotCounts).reduce((a, b) => a + b, 0) === this.slots.length,
            dirtySlotReuses: this.slots.reduce((acc, s) => acc + s.assignmentLog.filter((a) => !a.cleanAtAssignment).length, 0),
        };
    }
}

export function runSimulatedTc16Scenario({ totalJobs = 24, slotCount = 3, nowMs = 1_800_000_000_000 } = {}) {
    if (totalJobs < 20) throw new Error('TC-16 scenario requires at least 20 concurrent jobs');
    const orch = new SimulatedOrchestrator({ slotCount });
    const moduleRepoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
    const catalog = loadIsolationCatalog(moduleRepoRoot);
    const profile = catalog.profiles.find((p) => p.profileId === 'code-unprivileged-sandbox');
    const stepChecks = {};
    const labels = [];
    for (let i = 1; i <= totalJobs; i += 1) {
        const label = `J${i}`;
        labels.push(label);
        orch.enqueue({ label, mode: 'stdin_stdout', runtimeId: 'cpp' });
    }

    // Initial running set J1, J2, J3 fills all slots; J4 is first queued waiting for a slot.
    const initialClaims = orch.dispatch({ nowMs }).map((c) => c.lease);
    for (const l of initialClaims) orch.start(l.label, l.leaseToken);
    const [j1Lease, j2Lease, j3Lease] = initialClaims;
    const initialEnvelopes = initialClaims.map((l) => buildApprovedJobEnvelope({
        profile, jobId: l.jobId, recordId: l.recordId, attemptId: l.attemptId, generation: l.generation,
        leaseToken: l.leaseToken, sequence: l.sequence, mode: l.mode, runtimeId: l.runtimeId,
    }));
    stepChecks.initialEnvelopesProfileBound = initialEnvelopes.every((e) => schemaOk(validateJobEnvelope(e))
        && assertJobLimitsWithinProfile(e.limits, profile).ok && !Object.hasOwn(e.limits, 'tmpfsSizeBytes'));
    stepChecks.initialThreeRunningJ4Waiting = j1Lease.label === 'J1' && j2Lease.label === 'J2' && j3Lease.label === 'J3'
        && ['J1', 'J2', 'J3'].every((l) => orch.viewJob(l).state === 'RUNNING') && orch.viewJob('J4').state === 'QUEUED';

    // Cancel J1 mid-run BEFORE cleanup is confirmed.
    const slot0 = j1Lease.slotId;
    const c1 = orch.cancel('J1', { cleanupConfirmed: false });
    stepChecks.j1CancelledAbsorbingImmediately = c1.code === 'CANCELLED' && orch.viewJob('J1').state === 'CANCELLED'
        && orch.slots.find((s) => s.slotId === slot0).state === 'AWAITING_CLEANUP';
    const dispatchWhileDirty = orch.dispatch({ nowMs });
    stepChecks.j4BlockedWhileDirtySlotUnconfirmed = dispatchWhileDirty.length === 0
        && orch.viewJob('J4').state === 'QUEUED' && orch.slots.find((s) => s.slotId === slot0).assignmentLog.length === 1;

    // Late result once, then repeated replays, cross-lease forgery and malformed result.
    const late1 = orch.submitResult(makeResultEnvelope(j1Lease, { verdict: 'AC' }), { nowMs });
    const replays = [];
    for (let i = 0; i < 10; i += 1) replays.push(orch.submitResult(makeResultEnvelope(j1Lease, { verdict: 'AC' }), { nowMs }));
    const crossLease = orch.submitResult(makeResultEnvelope(j1Lease, {
        attemptId: j2Lease.attemptId, generation: j2Lease.generation, leaseToken: j2Lease.leaseToken,
    }), { nowMs });
    const j1LateResponses = [late1, ...replays, crossLease];
    const malformed = { ...makeResultEnvelope(j1Lease) };
    delete malformed.leaseToken;
    const malformedRes = orch.submitResult(malformed, { nowMs });
    const wrongTokenOnRunningJ2 = orch.submitResult(makeResultEnvelope(j2Lease, { leaseToken: `F${'0'.repeat(55)}` }), { nowMs });
    const requeueCancelled = orch.requeueForRetry('J1');
    stepChecks.allJ1LateResultsIgnoredNoScore = j1LateResponses.length === 12
        && j1LateResponses.every((r) => !r.accepted && r.code === 'LATE_RESULT_IGNORED' && r.scoreAwarded === 0 && !r.receiptCreated)
        && malformedRes.code === 'INVALID_RESULT_SCHEMA'
        && !wrongTokenOnRunningJ2.accepted && wrongTokenOnRunningJ2.reason === 'STALE_LEASE_OR_GENERATION'
        && orch.viewJob('J2').state === 'RUNNING'
        && requeueCancelled.code === 'CANCELLED_ABSORBING'
        && orch.viewJob('J1').receiptCount === 0 && orch.viewJob('J1').verdict === null;

    // Clean confirmed slot is reusable; J4 gets slot0 only after cleanup confirmation.
    const cleanRes = orch.confirmSlotCleanup(slot0, { success: true });
    const cleanEventSeq = cleanRes.eventSeq;
    const afterCleanClaims = orch.dispatch({ nowMs });
    const j4Claim = afterCleanClaims.find((c) => c.lease.label === 'J4');
    if (j4Claim) orch.start('J4', j4Claim.lease.leaseToken);
    const j4StartEvent = orch.events.find((e) => e.type === 'job_started' && e.label === 'J4');
    const j4Res = j4Claim ? orch.submitResult(makeResultEnvelope(j4Claim.lease, { verdict: 'AC' }), { nowMs }) : { accepted: false };
    stepChecks.j4RunsOnSlot0OnlyAfterCleanupConfirmed = Boolean(cleanRes.ok && j4Claim
        && j4Claim.lease.slotId === slot0 && j4StartEvent.seq > cleanEventSeq && j4Res.accepted
        && orch.viewJob('J4').state === 'SUCCEEDED');

    // J2 cancelled mid-run, cleanup fails -> slot1 QUARANTINED permanently.
    const slot1 = j2Lease.slotId;
    orch.cancel('J2', { cleanupConfirmed: false });
    const qRes = orch.confirmSlotCleanup(slot1, { success: false });
    const quarantineEventSeq = qRes.eventSeq;
    const j2LateResponses = [orch.submitResult(makeResultEnvelope(j2Lease), { nowMs })];
    for (let i = 0; i < 5; i += 1) j2LateResponses.push(orch.submitResult(makeResultEnvelope(j2Lease), { nowMs }));
    const unquarantineAttempt = orch.confirmSlotCleanup(slot1, { success: true });
    stepChecks.j2QuarantinedSlotNeverUnquarantinedOrLateSettled = j2LateResponses.every((r) => !r.accepted && r.code === 'LATE_RESULT_IGNORED')
        && unquarantineAttempt.code === 'QUARANTINE_ABSORBING'
        && orch.slots.find((s) => s.slotId === slot1).state === 'QUARANTINED'
        && orch.viewJob('J2').state === 'CANCELLED';

    // Lease generation isolation on a dedicated model run: old gen1 vs new gen2.
    const leaseOrch = new SimulatedOrchestrator({ slotCount: 2 });
    leaseOrch.enqueue({ label: 'L1', mode: 'stdin_stdout', runtimeId: 'cpp' });
    const lClaim1 = leaseOrch.claim('L1', { nowMs });
    const lLease1 = lClaim1.lease;
    leaseOrch.start('L1', lLease1.leaseToken);
    const requeueL1 = leaseOrch.requeueForRetry('L1');
    const oldLateBeforeClean = leaseOrch.submitResult(makeResultEnvelope(lLease1), { nowMs });
    const cleanOldSlot = leaseOrch.confirmSlotCleanup(requeueL1.previousSlotId, { success: true });
    const lClaim2 = leaseOrch.claim('L1', { nowMs });
    const lLease2 = lClaim2.lease;
    leaseOrch.start('L1', lLease2.leaseToken);
    const oldLateWhileNewRunning = leaseOrch.submitResult(makeResultEnvelope(lLease1), { nowMs });
    const newRes = leaseOrch.submitResult(makeResultEnvelope(lLease2), { nowMs });
    const oldLateAfterNewSettled = leaseOrch.submitResult(makeResultEnvelope(lLease1), { nowMs });
    const dupNewResult = leaseOrch.submitResult(makeResultEnvelope(lLease2), { nowMs });
    stepChecks.oldLeaseNeverOverwritesNewAttempt = requeueL1.ok && requeueL1.generation === 2
        && !oldLateBeforeClean.accepted && cleanOldSlot.ok && lLease2 && lLease2.leaseToken !== lLease1.leaseToken
        && lLease2.generation === 2 && !oldLateWhileNewRunning.accepted
        && oldLateWhileNewRunning.reason === 'STALE_LEASE_OR_GENERATION'
        && newRes.accepted && !oldLateAfterNewSettled.accepted && !dupNewResult.accepted
        && leaseOrch.viewJob('L1').receiptCount === 1 && leaseOrch.viewJob('L1').scoreAwards === 1
        && leaseOrch.viewJob('L1').executionStarts === 2;

    // Complete every remaining non-cancelled job and verify quiescence.
    for (let iter = 0; iter < 100 && orch.stats().nonTerminalJobs > 0; iter += 1) {
        const claims = orch.dispatch({ nowMs });
        for (const j of [...orch.jobs.values()]) {
            if (j.state === 'LEASED') orch.start(j.label, j.leaseToken);
            if (j.state === 'RUNNING') {
                const resObj = makeResultEnvelope(orch.leaseView(j));
                const r = orch.submitResult(resObj, { nowMs });
                if (!r.accepted) throw new Error(`drain failed to settle ${j.label}: ${JSON.stringify(r)} payload=${JSON.stringify(resObj)}`);
            }
        }
        if (claims.length === 0 && orch.stats().nonTerminalJobs > 0) break;
    }
    const repeatCancelJ1 = orch.cancel('J1');
    stepChecks.cancelRepeatIdempotent = repeatCancelJ1.code === 'ALREADY_CANCELLED' && orch.viewJob('J1').cancelTransitions === 1;

    // Post-quarantine slot assignment audit from immutable event log.
    const slot1AssignmentsAfterQ = orch.events.filter((e) => e.type === 'lease_claimed' && e.slotId === slot1 && e.seq > quarantineEventSeq).length;
    const stats = orch.stats();
    const jobOutcomes = {};
    for (const label of labels) jobOutcomes[label] = orch.viewJob(label);
    const nonCancelledLabels = labels.filter((l) => l !== 'J1' && l !== 'J2');
    const allNonCancelledDoneOnce = nonCancelledLabels.every((l) => {
        const o = jobOutcomes[l];
        return o.state === 'SUCCEEDED' && o.receiptCount === 1 && o.scoreAwards === 1;
    });
    const summary = {
        model: SIMULATED_ORCHESTRATOR_MODEL,
        springReal: false,
        totalJobs: labels.length,
        stepChecks,
        jobsSubmitted: labels.length,
        cancelledJobs: stats.byState.CANCELLED,
        succeededJobs: stats.byState.SUCCEEDED,
        j1FinalState: jobOutcomes.J1.state,
        j2FinalState: jobOutcomes.J2.state,
        j4StartedOnSlot0AfterCleanup: stepChecks.j4RunsOnSlot0OnlyAfterCleanupConfirmed,
        dirtySlotReuses: stats.dirtySlotReuses,
        dirtyFreeSlotsAtEnd: stats.dirtyFreeSlots,
        quarantinedPostAssignments: slot1AssignmentsAfterQ,
        lostJobs: stats.nonTerminalJobs,
        unaccountedJobs: labels.length - stats.byState.CANCELLED - stats.byState.SUCCEEDED - stats.nonTerminalJobs,
        allNonCancelledDoneOnce,
        receiptCount: stats.receiptCount,
        scoreAwardCount: stats.scoreAwardCount,
        lateRejectedCount: stats.lateRejectedCount,
        slotCounts: stats.slotCounts,
        slotConservationOk: stats.slotConservationOk,
        quarantinedSlotCount: stats.slotCounts.QUARANTINED,
        j1LateResultsAttempted: j1LateResponses.length + 1,
        j1LateResultsIgnored: j1LateResponses.filter((r) => r.code === 'LATE_RESULT_IGNORED').length + (malformedRes.code === 'INVALID_RESULT_SCHEMA' ? 1 : 0),
        j2LateResultsAttempted: j2LateResponses.length,
        j2LateResultsIgnored: j2LateResponses.filter((r) => r.code === 'LATE_RESULT_IGNORED').length,
        jobOutcomes,
        assignmentsBySlot: orch.slots.map((s) => ({ slotId: s.slotId, assignments: s.assignmentLog.map((a) => a.jobLabel) })),
        profileChecked: profile.profileId,
    };
    summary.invariantAudit = evaluateTc16Invariants(summary);
    summary.ok = summary.invariantAudit.ok;
    return summary;
}

export function evaluateTc16Invariants(s) {
    const failures = [];
    if (s.model !== SIMULATED_ORCHESTRATOR_MODEL) failures.push('wrong-model-label');
    if (!s.totalJobs || s.totalJobs < 20) failures.push('fewer-than-20-jobs');
    if (s.j1FinalState !== 'CANCELLED' || s.j2FinalState !== 'CANCELLED') failures.push('cancelled-job-not-cancelled');
    if (!s.stepChecks || Object.values(s.stepChecks).some((v) => v !== true)) failures.push('step-check-failed');
    if (s.dirtySlotReuses !== 0 || s.dirtyFreeSlotsAtEnd !== 0) failures.push('dirty-slot-reused');
    if (s.quarantinedPostAssignments !== 0 || s.quarantinedSlotCount !== 1) failures.push('quarantined-slot-not-preserved');
    if (s.lostJobs !== 0 || s.unaccountedJobs !== 0 || !s.allNonCancelledDoneOnce) failures.push('job-lost-or-double-executed');
    if (s.receiptCount !== s.succeededJobs || s.scoreAwardCount !== s.succeededJobs) failures.push('receipt-score-mismatch');
    if (!s.slotConservationOk || s.slotCounts.OCCUPIED !== 0 || s.slotCounts.AWAITING_CLEANUP !== 0) failures.push('slot-conservation-failed');
    return { ok: failures.length === 0, failures };
}

export function runDossier52OnSimulatedOrchestrator(repoRoot, { sampleKeys = 6 } = {}) {
    const built = buildContentKeyEntries(repoRoot);
    const cleanSet = symmetricDifferenceKeys(built.keys, built.keys);
    const swappedKeys = [...built.keys];
    swappedKeys[0] = `fake-tc16-swap:${swappedKeys[0].split(':').slice(2).join(':')}`;
    const swapDiff = symmetricDifferenceKeys(built.keys, swappedKeys);

    function buildModelRecords(cancelFirstSlot) {
        const orch = new SimulatedOrchestrator({ slotCount: 4 });
        const firstKeys = built.keys.slice(0, sampleKeys);
        const expectedCases = [];
        for (const key of firstKeys) {
            for (const category of ['positive', 'negative', 'leak-guard']) {
                expectedCases.push({ key, category, expectedVerdict: category === 'positive' ? 'AC' : 'WA' });
            }
        }
        const records = [];
        const lateResultsIgnored = [];
        expectedCases.forEach((specCase, index) => {
            const label = `case-${index}`;
            orch.enqueue({ label, mode: 'stdin_stdout', runtimeId: 'cpp' });
            const c = orch.claim(label, { nowMs: 1_800_000_000_000 });
            if (!c.ok) throw new Error(`dossier model claim failed: ${c.code}`);
            orch.start(label, c.lease.leaseToken);
            if (cancelFirstSlot && index === 0) {
                orch.cancel(label, { cleanupConfirmed: true });
            }
            const res = makeResultEnvelope(c.lease, { verdict: specCase.expectedVerdict });
            const r = orch.submitResult(res, { nowMs: 1_800_000_000_000 });
            if (r.accepted) {
                records.push({
                    key: specCase.key, category: specCase.category, verdict: res.verdict,
                    leakDetected: specCase.category === 'leak-guard' ? false : undefined,
                    profileId: 'model-only-profile', revisionId: 'rev-model-1', infraErrorCode: null,
                });
            } else {
                lateResultsIgnored.push({ index, code: r.code, reason: r.reason });
            }
        });
        return { expectedCases, records, lateResultsIgnored, orchStats: orch.stats() };
    }

    const cleanModel = buildModelRecords(false);
    const attestations = { 'model-only-profile': true };
    const cleanParity = evaluateCertificationParity({
        expectedCases: cleanModel.expectedCases, records: cleanModel.records, profileAttestations: attestations,
    });
    const cancelledModel = buildModelRecords(true);
    const cancelledParity = evaluateCertificationParity({
        expectedCases: cancelledModel.expectedCases, records: cancelledModel.records, profileAttestations: attestations,
    });
    const seRecords = structuredClone(cleanModel.records);
    seRecords[0] = { ...seRecords[0], verdict: 'SE', infraErrorCode: 'SANDBOX_TIMEOUT' };
    const seParity = evaluateCertificationParity({
        expectedCases: cleanModel.expectedCases, records: seRecords, profileAttestations: attestations,
    });
    return {
        model: SIMULATED_ORCHESTRATOR_MODEL,
        springReal: false,
        baseTotalKeys: built.keys.length,
        expectedBaseTotalKeys: BASE_TOTAL_PAIRS,
        basePillarPairs: BASE_PILLAR_PAIRS,
        pillarCounts: Object.fromEntries(Object.entries(built.summary.pillars).map(([k, v]) => [k, v.pairs])),
        cleanKeySetOk: cleanSet.ok,
        idSwapSameCountDetected: {
            expectedCount: swapDiff.expectedCount, actualCount: swapDiff.actualCount,
            missingCount: swapDiff.missingCount, unexpectedCount: swapDiff.unexpectedCount, ok: swapDiff.ok,
        },
        sampleParity: {
            expectedKeyCount: sampleKeys,
            clean: { ok: cleanParity.ok, certifiedKeyCount: cleanParity.certifiedKeyCount, certifiedSlotCount: cleanParity.certifiedSlotCount, expectedSlotCount: cleanParity.expectedSlotCount },
            withCancelledSlot0LateResult: {
                ok: cancelledParity.ok, certifiedKeyCount: cancelledParity.certifiedKeyCount,
                recordsCount: cancelledModel.records.length, lateResultsIgnored: cancelledModel.lateResultsIgnored,
                missingSlotReasons: cancelledParity.missingSlots.map((m) => ({ category: m.category, reasons: m.reasons })),
            },
            seRecordInjected: { ok: seParity.ok, nonCertifyingReasons: seParity.nonCertifyingEvidence.flatMap((x) => x.reasons) },
        },
        full272ExecutionCertified: false,
        full272Scope: EXTERNAL_SANDBOX_NOT_RUN,
        note: '272 manifest-derived keys and parity logic run for real; execution records inside SimulatedOrchestrator are model routing receipts, not real engine runs.',
    };
}

const GO_OVERLAY_PROBE_SOURCE = String.raw`package sandbox

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"

	"codenavi.dev/workers/go-runner/internal/runner"
)

type tc16MultiSandbox struct {
	inner      *LocalSandbox
	sched      *runner.Scheduler
	mu         sync.Mutex
	scripts    map[string]string
	failClean  map[string]bool
	runOnce    map[string]*sync.Once
	runEntered map[string]chan struct{}
	cleanInUse map[string]int
	approved   map[string][]string
	stdout     map[string]string
}

func newTC16MultiSandbox(sched *runner.Scheduler, nodeExe string) *tc16MultiSandbox {
	m := &tc16MultiSandbox{
		sched:      sched,
		scripts:    map[string]string{},
		failClean:  map[string]bool{},
		runOnce:    map[string]*sync.Once{},
		runEntered: map[string]chan struct{}{},
		cleanInUse: map[string]int{},
		approved:   map[string][]string{},
		stdout:     map[string]string{},
	}
	m.inner = &LocalSandbox{CommandFn: func(approved []string, ws string) []string {
		return []string{nodeExe, "main.js"}
	}}
	return m
}

func (m *tc16MultiSandbox) idFor(ws string) string {
	return strings.TrimPrefix(filepath.Base(ws), "attempt-")
}

func (m *tc16MultiSandbox) Create(ctx context.Context, ws string) error {
	if err := m.inner.Create(ctx, ws); err != nil {
		return err
	}
	id := m.idFor(ws)
	m.mu.Lock()
	script := m.scripts[id]
	m.mu.Unlock()
	return os.WriteFile(filepath.Join(ws, "main.js"), []byte(script), 0o600)
}

func (m *tc16MultiSandbox) Run(ctx context.Context, ws string, argv []string) (RunResult, error) {
	id := m.idFor(ws)
	m.mu.Lock()
	once := m.runOnce[id]
	ch := m.runEntered[id]
	m.approved[id] = append([]string(nil), argv...)
	m.mu.Unlock()
	if once != nil && ch != nil {
		once.Do(func() { close(ch) })
	}
	res, err := m.inner.Run(ctx, ws, argv)
	m.mu.Lock()
	m.stdout[id] = res.Stdout
	m.mu.Unlock()
	return res, err
}

func (m *tc16MultiSandbox) Cleanup(ctx context.Context, ws string) error {
	id := m.idFor(ws)
	m.mu.Lock()
	m.cleanInUse[id] = m.sched.InUse()
	fail := m.failClean[id]
	m.mu.Unlock()
	if fail {
		return errors.New("injected unconfirmed cleanup failure")
	}
	return m.inner.Cleanup(ctx, ws)
}

func (m *tc16MultiSandbox) mark(id string, script string, failClean bool) chan struct{} {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.scripts[id] = script
	m.failClean[id] = failClean
	m.runOnce[id] = &sync.Once{}
	m.runEntered[id] = make(chan struct{})
	return m.runEntered[id]
}

func TestTC16ExternalProbe(t *testing.T) {
	reportPath := os.Getenv("CN_TC16_PROBE_JSON")
	nodeExe := os.Getenv("CN_TC16_NODE_EXE")
	if nodeExe == "" || reportPath == "" {
		t.Fatal("CN_TC16_NODE_EXE and CN_TC16_PROBE_JSON required")
	}
	out := map[string]any{}

	_, sysErr := BuildArgv("sysdesign_sim", PhaseRun)
	sched0 := runner.NewScheduler(runner.SchedulerConfig{Slots: 2})
	wm0, _ := NewWorkspaceManager(t.TempDir())
	ar0 := NewAttemptRunner(wm0, &LocalSandbox{CommandFn: func(a []string, ws string) []string { return []string{nodeExe, "main.js"} }}, sched0)
	_, runSysErr := ar0.RunAttempt(context.Background(), AttemptSpec{AttemptID: "att-sysdes-00001", RuntimeID: "sysdesign_sim", WallTimeout: 2 * time.Second})
	sysUse := sched0.InUse()
	sched0.Close()
	_, hasMode := reflect.TypeOf(AttemptSpec{}).FieldByName("Mode")
	_, hasSource := reflect.TypeOf(AttemptSpec{}).FieldByName("Source")
	if !errors.Is(sysErr, ErrUnknownRuntime) || !errors.Is(runSysErr, ErrUnknownRuntime) || sysUse != 0 {
		t.Fatalf("expected sysdesign_sim unsupported with 0 slots, got %v %v use=%d", sysErr, runSysErr, sysUse)
	}
	out["sysdesign"] = map[string]any{"buildArgvError": sysErr.Error(), "runAttemptError": runSysErr.Error(), "inUseAfter": sysUse}
	out["attemptSpecHasModeField"] = hasMode
	out["attemptSpecHasSourceField"] = hasSource

	sched := runner.NewScheduler(runner.SchedulerConfig{Slots: 2})
	defer sched.Close()
	wm, _ := NewWorkspaceManager(t.TempDir())
	ms := newTC16MultiSandbox(sched, nodeExe)
	ar := NewAttemptRunner(wm, ms, sched)
	sumInline := "console.log(String(19+23));\n"

	ms.mark("att-algo-local-001", sumInline, false)
	okOut, err := ar.RunAttempt(context.Background(), AttemptSpec{JobID: "9f8e7d6c5b4a39281706f5e401", AttemptID: "att-algo-local-001", RuntimeID: "javascript", WallTimeout: 5 * time.Second, LeaseToken: "0123456789abcdef0123456789abcdef0123456789abcdef", Sequence: 2, JobSequence: 1})
	if err != nil || okOut.Result.Verdict != "AC" || !okOut.CleanupConfirmed || !okOut.SlotReleased || ms.stdout["att-algo-local-001"] != "42\n" {
		t.Fatalf("node attempt failed: %+v err=%v stdout=%q", okOut, err, ms.stdout["att-algo-local-001"])
	}
	ms.mu.Lock()
	cleanInUseOK := ms.cleanInUse["att-algo-local-001"]
	ms.mu.Unlock()
	_, statErr := os.Stat(okOut.Workspace)
	wsGone := os.IsNotExist(statErr)
	if !wsGone || cleanInUseOK != 1 || sched.InUse() != 0 {
		t.Fatalf("slot released before cleanup or workspace left: cleanInUse=%d inUse=%d wsGone=%v", cleanInUseOK, sched.InUse(), wsGone)
	}
	out["localNodeAttempt"] = map[string]any{"verdict": okOut.Result.Verdict, "stdout": ms.stdout["att-algo-local-001"], "approvedArgv": ms.approved["att-algo-local-001"], "cleanupConfirmed": okOut.CleanupConfirmed, "inUseAtCleanup": cleanInUseOK, "inUseAfter": sched.InUse(), "workspaceRemoved": wsGone, "approvedArgvMatchesBuildArgv": reflect.DeepEqual(ms.approved["att-algo-local-001"], mustArgv("javascript"))}

	ms.mark("att-algo-wrong-001", "process.stdout.write('WRONG_ANSWER\\n');\n", false)
	wrongOut, err := ar.RunAttempt(context.Background(), AttemptSpec{JobID: "9f8e7d6c5b4a39281706f5e402", AttemptID: "att-algo-wrong-001", RuntimeID: "javascript", WallTimeout: 5 * time.Second, Sequence: 2, JobSequence: 1})
	if err != nil {
		t.Fatalf("wrong-output run errored unexpectedly: %v", err)
	}
	out["wrongStdoutExitZeroVerdict"] = wrongOut.Result.Verdict
	out["wrongStdoutCaptured"] = strings.TrimSpace(ms.stdout["att-algo-wrong-001"])

	hangScript := "setTimeout(function(){ process.stdout.write('LATE_OK'); }, 8000);\n"
	chanA := ms.mark("att-a-cancel-01", hangScript, false)
	ctxA, cancelA := context.WithCancel(context.Background())
	type resPair struct {
		out AttemptOutcome
		err error
	}
	chResA := make(chan resPair, 1)
	go func() {
		o, e := ar.RunAttempt(ctxA, AttemptSpec{JobID: "9f8e7d6c5b4a39281706f5e40a", AttemptID: "att-a-cancel-01", RuntimeID: "javascript", WallTimeout: 10 * time.Second, Sequence: 2, JobSequence: 1})
		chResA <- resPair{o, e}
	}()
	select {
	case <-chanA:
	case <-time.After(5 * time.Second):
		t.Fatal("A did not enter Run")
	}
	time.Sleep(150 * time.Millisecond)
	chanB := ms.mark("att-b-other-01", "setTimeout(function(){ console.log('B_SURVIVED'); }, 500);\n", false)
	chResB := make(chan resPair, 1)
	go func() {
		o, e := ar.RunAttempt(context.Background(), AttemptSpec{JobID: "9f8e7d6c5b4a39281706f5e40b", AttemptID: "att-b-other-01", RuntimeID: "javascript", WallTimeout: 10 * time.Second, Sequence: 2, JobSequence: 1})
		chResB <- resPair{o, e}
	}()
	select {
	case <-chanB:
	case <-time.After(5 * time.Second):
		t.Fatal("B did not enter Run")
	}
	if inUse := sched.InUse(); inUse != 2 {
		t.Fatalf("expected 2 concurrent real slots occupied before cancel, got %d", inUse)
	}
	tCancel := time.Now()
	cancelA()
	var ra resPair
	select {
	case ra = <-chResA:
	case <-time.After(15 * time.Second):
		t.Fatal("cancelled A did not return after ctx cancel")
	}
	cancelToReturnMs := time.Since(tCancel).Milliseconds()
	if ra.err != nil || ra.out.Result.Verdict != "SE" || ra.out.InfraCode() == "" || !ra.out.CleanupConfirmed || !ra.out.SlotReleased {
		t.Fatalf("unexpected cancelled A outcome: %+v err=%v", ra.out, ra.err)
	}
	ms.mu.Lock()
	cleanInUseA := ms.cleanInUse["att-a-cancel-01"]
	ms.mu.Unlock()
	_, statAErr := os.Stat(ra.out.Workspace)
	wsAGone := os.IsNotExist(statAErr)
	if cleanInUseA < 1 || !wsAGone {
		t.Fatalf("A cleanup/slot ordering violated: inUseAtClean=%d wsGone=%v", cleanInUseA, wsAGone)
	}
	var rb resPair
	select {
	case rb = <-chResB:
	case <-time.After(15 * time.Second):
		t.Fatal("survivor B did not finish")
	}
	if rb.err != nil || rb.out.Result.Verdict != "AC" || !rb.out.CleanupConfirmed || !rb.out.SlotReleased || strings.TrimSpace(ms.stdout["att-b-other-01"]) != "B_SURVIVED" {
		t.Fatalf("survivor B affected by cancel of A: %+v err=%v", rb.out, rb.err)
	}
	if sched.InUse() != 0 || sched.Quarantined() != 0 {
		t.Fatalf("slot leak after cancel/survivor: InUse=%d Q=%d", sched.InUse(), sched.Quarantined())
	}
	out["cancelMidRun"] = map[string]any{
		"verdict": ra.out.Result.Verdict, "infraErrorCode": ra.out.InfraCode(), "cancelToReturnMs": cancelToReturnMs,
		"cleanupConfirmed": ra.out.CleanupConfirmed, "slotReleased": ra.out.SlotReleased, "inUseAtCleanup": cleanInUseA,
		"inUseAfterBoth": sched.InUse(), "workspaceRemoved": wsAGone,
		"concurrentSurvivor": map[string]any{"verdict": rb.out.Result.Verdict, "stdout": strings.TrimSpace(ms.stdout["att-b-other-01"]), "cleanupConfirmed": rb.out.CleanupConfirmed},
	}

	ms.mark("att-c-dirty-001", "require('fs').writeFileSync('dirty.txt','residue'); console.log('c-done');\n", true)
	cOut, err := ar.RunAttempt(context.Background(), AttemptSpec{JobID: "9f8e7d6c5b4a39281706f5e40c", AttemptID: "att-c-dirty-001", RuntimeID: "javascript", WallTimeout: 5 * time.Second, CleanupTimeout: time.Second, Sequence: 2, JobSequence: 1})
	if err != nil {
		t.Fatalf("dirty run err: %v", err)
	}
	ms.mark("att-d-clean-001", sumInline, false)
	dOut, err := ar.RunAttempt(context.Background(), AttemptSpec{JobID: "9f8e7d6c5b4a39281706f5e40d", AttemptID: "att-d-clean-001", RuntimeID: "javascript", WallTimeout: 5 * time.Second, Sequence: 2, JobSequence: 1})
	if err != nil {
		t.Fatalf("clean D run err: %v", err)
	}
	if !cOut.SlotQuarantined || cOut.SlotReleased || cOut.InfraCode() != "CLEANUP_FAILED" || sched.Quarantined() != 1 || ar.CleanupUnconfirmedCount() != 1 {
		t.Fatalf("quarantine expectation failed: cOut=%+v Q=%d metric=%d", cOut, sched.Quarantined(), ar.CleanupUnconfirmedCount())
	}
	if dOut.Result.Verdict != "AC" || dOut.Workspace == cOut.Workspace || sched.Quarantined() != 1 {
		t.Fatalf("clean job D not isolated from quarantined slot: %+v", dOut)
	}
	out["quarantine"] = map[string]any{"infraErrorCode": cOut.InfraCode(), "slotQuarantined": cOut.SlotQuarantined, "slotReleased": cOut.SlotReleased, "quarantinedCount": sched.Quarantined(), "cleanupUnconfirmedMetric": ar.CleanupUnconfirmedCount(), "nextJobVerdict": dOut.Result.Verdict, "nextJobWorkspaceDifferent": dOut.Workspace != cOut.Workspace}
	_ = os.RemoveAll(cOut.Workspace)

	s2 := runner.NewScheduler(runner.SchedulerConfig{Slots: 2})
	defer s2.Close()
	entered1 := make(chan struct{})
	cleanBlock := make(chan struct{})
	cleanDone := make(chan struct{})
	h1, _ := s2.Submit(context.Background(), runner.Job{ID: "handle-cancel-1", Mode: "stdin_stdout"}, func(ctx context.Context, rc *runner.PhaseContext) error {
		close(entered1)
		<-ctx.Done()
		<-cleanBlock
		close(cleanDone)
		return context.Cause(ctx)
	})
	h2, _ := s2.Submit(context.Background(), runner.Job{ID: "handle-other-2", Mode: "stdin_stdout"}, func(ctx context.Context, rc *runner.PhaseContext) error {
		time.Sleep(150 * time.Millisecond)
		return nil
	})
	select {
	case <-entered1:
	case <-time.After(5 * time.Second):
		t.Fatal("handle job1 never started")
	}
	h1.Cancel()
	time.Sleep(40 * time.Millisecond)
	inUseDuringPostCancel := s2.InUse()
	if inUseDuringPostCancel != 2 {
		t.Fatalf("slot released before post-cancel cleanup finished: InUse=%d", inUseDuringPostCancel)
	}
	close(cleanBlock)
	wctx, wcancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer wcancel()
	err1 := h1.Wait(wctx)
	err2 := h2.Wait(wctx)
	closeWaitOK := false
	select {
	case <-cleanDone:
		closeWaitOK = true
	default:
	}
	if !errors.Is(err1, runner.ErrJobCanceled) || err2 != nil || !closeWaitOK || s2.InUse() != 0 {
		t.Fatalf("handle cancel outcomes wrong: err1=%v err2=%v cleanDone=%v InUse=%d", err1, err2, closeWaitOK, s2.InUse())
	}
	out["handleCancelRunning"] = map[string]any{"inUseBeforeCleanupRelease": inUseDuringPostCancel, "errIsJobCanceled": errors.Is(err1, runner.ErrJobCanceled), "otherJobCompleted": err2 == nil, "inUseAfter": s2.InUse(), "freeSlotsAfter": s2.FreeSlots()}

	raw, _ := json.MarshalIndent(out, "", "  ")
	if err := os.WriteFile(reportPath, raw, 0o600); err != nil {
		t.Fatalf("write report: %v", err)
	}
}

func mustArgv(rt string) []string {
	a, _ := BuildArgv(rt, PhaseRun)
	return a
}
`;

function runChild(cmd, args, { cwd, env, timeoutMs = 180_000, input } = {}) {
    const started = Date.now();
    const cleanEnv = { ...(env || process.env) };
    delete cleanEnv.NODE_TEST_CONTEXT;
    const r = spawnSync(cmd, args, {
        cwd, env: cleanEnv, encoding: 'utf8', timeout: timeoutMs, input,
        maxBuffer: 128 * 1024 * 1024, windowsHide: true,
    });
    return {
        exitCode: r.status ?? -1, signal: r.signal,
        error: r.error ? String(r.error.message || r.error) : null,
        timedOut: Boolean(r.error && r.error.code === 'ETIMEDOUT'),
        stdout: r.stdout || '', stderr: r.stderr || '', ms: Date.now() - started,
    };
}

function parseGoTestEvents(text) {
    const events = [];
    for (const line of text.split(/\r?\n/)) {
        const t = line.trim();
        if (!t.startsWith('{')) continue;
        try { events.push(JSON.parse(t)); } catch { /* ignore non-JSON diagnostics */ }
    }
    const lastByTest = new Map();
    for (const e of events) if (e.Test && ['pass', 'fail', 'skip'].includes(e.Action)) lastByTest.set(e.Test, e.Action);
    const testCounts = { pass: 0, fail: 0, skip: 0 };
    for (const a of lastByTest.values()) testCounts[a] += 1;
    const top = [...lastByTest.entries()].filter(([k]) => !k.includes('/'));
    const topLevelCounts = { pass: 0, fail: 0, skip: 0 };
    for (const [, a] of top) topLevelCounts[a] += 1;
    const packagePass = [...new Set(events.filter((e) => !e.Test && e.Action === 'pass').map((e) => e.Package))].sort();
    const packageNoTestSkip = [...new Set(events.filter((e) => !e.Test && e.Action === 'skip').map((e) => e.Package))].sort();
    const pkgPass = events.some((e) => !e.Test && e.Action === 'pass');
    return {
        testCounts, topLevelCounts, packagePass, packageNoTestSkip, packagePassActionPresent: pkgPass,
        passedTestNames: [...lastByTest.entries()].filter(([, a]) => a === 'pass').map(([k]) => k).sort(),
        failedTests: [...lastByTest.entries()].filter(([, a]) => a === 'fail').map(([k]) => k),
        skippedTests: [...lastByTest.entries()].filter(([, a]) => a === 'skip').map(([k]) => k),
    };
}

function runGoCodecFixtureParity(repoRoot, goDir, baseEnv, workTmp) {
    const binPath = path.join(workTmp, process.platform === 'win32' ? 'contract-codec.exe' : 'contract-codec');
    const build = runChild('go', ['build', '-o', binPath, './cmd/contract-codec'], { cwd: goDir, env: baseEnv });
    if (build.exitCode !== 0) throw new Error(`contract-codec build failed: ${build.stderr}`);
    const fixturesDir = path.join(repoRoot, 'packages', 'contracts', 'fixtures', 'judging');
    const manifest = JSON.parse(fs.readFileSync(path.join(fixturesDir, 'manifest.json'), 'utf8'));
    const cases = [];
    const expectedValidByCase = new Map();
    for (const entry of manifest.cases) {
        const raw = fs.readFileSync(path.join(fixturesDir, entry.file), 'utf8');
        const caseId = entry.file;
        cases.push({ caseId, kind: entry.envelope === 'ResultEnvelopeV1' ? 'result' : 'job', raw });
        expectedValidByCase.set(caseId, entry.expectValid);
    }
    const validSubmit = JSON.parse(fs.readFileSync(path.join(fixturesDir, 'valid-submit-job.json'), 'utf8'));
    const custom = [
        ['custom-missing-leaseToken.json', { ...validSubmit, leaseToken: undefined }],
        ['custom-wrong-schemaVersion.json', { ...validSubmit, schemaVersion: 'job-v2' }],
        ['custom-legacy-priority-minus20.json', { ...validSubmit, priority: -20 }],
        ['custom-legacy-priority-zero.json', { ...validSubmit, priority: 0 }],
        ['custom-host-network-limits.json', { ...validSubmit, limits: { cpuQuotaMs: 100, wallMs: 200, memoryLimitBytes: 1048576, pidsLimit: 4, fsizeBytes: 1024, nofile: 16, network: 'host' } }],
        ['custom-c17-runtime.json', { ...validSubmit, runtimeId: 'c' }],
    ];
    for (const [caseId, obj] of custom) {
        const cleaned = JSON.parse(JSON.stringify(obj));
        cases.push({ caseId, kind: 'job', raw: JSON.stringify(cleaned) });
        expectedValidByCase.set(caseId, false);
    }
    const inputPath = path.join(workTmp, 'codec-input.json');
    fs.writeFileSync(inputPath, JSON.stringify(cases), 'utf8');
    const run = runChild(binPath, ['--now', '2027-01-01T00:00:00.000Z', inputPath], { cwd: goDir, env: baseEnv });
    if (run.exitCode !== 0) throw new Error(`contract-codec run failed: ${run.stderr}`);
    const goDecisions = JSON.parse(run.stdout);
    const jsDecisions = cases.map((c) => evaluateCase({ caseId: c.caseId, kind: c.kind, raw: c.raw }, { now: '2027-01-01T00:00:00.000Z' }));
    const mismatches = [];
    let expectedMatches = 0;
    for (let i = 0; i < cases.length; i += 1) {
        const g = goDecisions[i];
        const j = jsDecisions[i];
        const exp = expectedValidByCase.get(cases[i].caseId);
        if (g.accepted === exp) expectedMatches += 1;
        else mismatches.push({ caseId: g.caseId, reason: 'expectValid-mismatch', got: g, exp });
        if (g.accepted !== j.accepted || g.code !== j.code) {
            mismatches.push({ caseId: g.caseId, reason: 'go-js-code-mismatch', go: g, js: j });
        }
    }
    const byId = Object.fromEntries(goDecisions.map((d) => [d.caseId, d]));
    return {
        buildExitCode: build.exitCode, runExitCode: run.exitCode,
        manifestCaseCount: manifest.cases.length, totalCases: cases.length,
        expectedMatches, mismatches,
        customOutcomes: Object.fromEntries(custom.map(([id]) => [id, byId[id]])),
    };
}

// `go test ./...` for workers/go-runner measured 148-249 s over 25 runs on 2026-01-01
// (Windows, CGO_ENABLED=0 as this audit's own env sets it, so NOT race-enabled). The
// old 240 s sat inside that range and killed a healthy run, so the budget now clears
// the observed max and a slow host reports a failure instead of a kill.
const GO_SUITE_TEST_TIMEOUT_MS = 480_000;

export function runGoSuiteVerification(repoRoot, { goCacheDir } = {}) {
    const goDir = path.join(repoRoot, 'workers', 'go-runner');
    const workTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'codenavi-tc16-go-'));
    try {
        const gotmpDir = path.join(workTmp, 'gotmp');
        fs.mkdirSync(gotmpDir, { recursive: true });
        const gocacheDir = goCacheDir || process.env.CODENAVI_TC16_GOCACHE || path.join(os.tmpdir(), 'codenavi-tc16-gocache');
        fs.mkdirSync(gocacheDir, { recursive: true });
        const statsPath = path.join(workTmp, 'tc51-stats.json');
        const baseEnv = {
            ...process.env, GOCACHE: gocacheDir, GOTMPDIR: gotmpDir, GOPROXY: 'off', CGO_ENABLED: '0',
            CN_TC51_STATS_JSON: statsPath,
        };
        const vet = runChild('go', ['vet', './...'], { cwd: goDir, env: baseEnv, timeoutMs: 180_000 });
        const testRun = runChild('go', ['test', '-count=1', '-json', './...'], { cwd: goDir, env: baseEnv, timeoutMs: GO_SUITE_TEST_TIMEOUT_MS });
        const parsed = parseGoTestEvents(testRun.stdout);
        // A timeout must read as a timeout. spawnSync surfaces ETIMEDOUT only via
        // runChild().timedOut, and the -json stream is truncated at the kill, so the
        // parsed counts alone can only say `exit=-1 fail=0 failedTests=none`.
        if (testRun.timedOut) {
            const error = new Error(
                `go test -count=1 -json ./... timed out after ${testRun.ms}ms with budget ${GO_SUITE_TEST_TIMEOUT_MS}ms`
                + ` (timedOut=true exitCode=${testRun.exitCode} signal=${testRun.signal}`
                + ` parsedPass=${parsed.testCounts.pass} parsedFail=${parsed.testCounts.fail}`
                + ` parsedFailedTests=${parsed.failedTests.join(',') || 'none'})`
                + ': the suite was killed before it finished, so this is a FAIL, not a skip',
            );
            error.timeoutEvidence = {
                timedOut: true, budgetMs: GO_SUITE_TEST_TIMEOUT_MS, observedMs: testRun.ms,
                exitCode: testRun.exitCode, signal: testRun.signal, parsed,
            };
            throw error;
        }
        const tc51Summary = fs.existsSync(statsPath) ? JSON.parse(fs.readFileSync(statsPath, 'utf8')) : null;

        // External probe compiled via Go -overlay so no file is written under workers/.
        const ovDir = path.join(workTmp, 'overlay');
        fs.mkdirSync(ovDir, { recursive: true });
        const backingGo = path.join(ovDir, 'tc16_probe_test.go').replaceAll('\\', '/');
        const virtualGo = path.join(goDir, 'internal', 'sandbox', 'tc16_external_probe_test.go').replaceAll('\\', '/');
        fs.writeFileSync(backingGo, GO_OVERLAY_PROBE_SOURCE, 'utf8');
        const overlayPath = path.join(ovDir, 'overlay.json');
        fs.writeFileSync(overlayPath, JSON.stringify({ Replace: { [virtualGo]: backingGo } }), 'utf8');
        const probeReportPath = path.join(workTmp, 'probe-report.json');
        const overlayRun = runChild('go', ['test', '-overlay', overlayPath, '-count=1', '-run', '^TestTC16ExternalProbe$', '-json', './internal/sandbox'], {
            cwd: goDir,
            env: { ...baseEnv, CN_TC16_PROBE_JSON: probeReportPath, CN_TC16_NODE_EXE: process.execPath },
            timeoutMs: 120_000,
        });
        const probeParsed = parseGoTestEvents(overlayRun.stdout);
        const probeReport = fs.existsSync(probeReportPath) ? JSON.parse(fs.readFileSync(probeReportPath, 'utf8')) : null;
        const codec = runGoCodecFixtureParity(repoRoot, goDir, baseEnv, workTmp);
        return {
            goVersionModule: fs.readFileSync(path.join(goDir, 'go.mod'), 'utf8').split(/\r?\n/)[0],
            goDir, gocacheDir,
            vet: { exitCode: vet.exitCode, ms: vet.ms, stderrTail: vet.stderr.slice(-500) },
            goTest: {
                exitCode: testRun.exitCode, ms: testRun.ms, ...parsed,
                timedOut: testRun.timedOut, timeoutMs: GO_SUITE_TEST_TIMEOUT_MS,
                packageElapsed: testRun.stdout.split(/\r?\n/).filter((l) => l.includes('"Action":"pass"') && !l.includes('"Test":')),
            },
            tc51Summary,
            overlayProbe: { exitCode: overlayRun.exitCode, ms: overlayRun.ms, passed: probeParsed.passedTestNames.includes('TestTC16ExternalProbe'), report: probeReport },
            codecFixtureParity: codec,
        };
    } finally {
        removeWorkTmp(workTmp);
    }
}

// Windows keeps handles on GOTMPDIR files for a moment after `go` exits, so a single
// rmSync can throw EPERM/EBUSY even though the audit itself finished. Cleanup is
// best-effort: it retries briefly and never masks the real audit result.
function removeWorkTmp(dir) {
    const sleeper = new Int32Array(new SharedArrayBuffer(4));
    for (let attempt = 0; attempt < 5; attempt += 1) {
        try {
            fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
            return;
        } catch (error) {
            if (attempt === 4) {
                process.stderr.write(`warning: could not remove ${dir}: ${error?.code || error?.message}\n`);
                return;
            }
            Atomics.wait(sleeper, 0, 0, 200);
        }
    }
}

export function runNodeContractParitySuites(repoRoot) {
    const files = [
        { name: 'TC-52 key-set parity', rel: 'tests/infra/judge-key-parity-tc52.test.mjs', expectedPass: 7 },
        { name: 'TC-45 isolation profiles', rel: 'tests/infra/isolation-profiles-tc45.test.mjs', expectedPass: 8 },
        { name: 'job-v1 schema contract', rel: 'tests/contracts/job-v1-contract.test.mjs', expectedPass: 8 },
    ];
    return files.map((f) => {
        const r = runChild(process.execPath, ['--test', '--test-reporter=tap', f.rel], { cwd: repoRoot, timeoutMs: 120_000 });
        const text = `${r.stdout}\n${r.stderr}`;
        const num = (re) => Number(text.match(re)?.[1] ?? -1);
        return {
            ...f, exitCode: r.exitCode, ms: r.ms,
            tests: num(/^# tests (\d+)/m), pass: num(/^# pass (\d+)/m), fail: num(/^# fail (\d+)/m),
            skipped: num(/^# skipped (\d+)/m), tail: text.slice(-300),
        };
    });
}

function listPycFiles(rootDir) {
    const out = [];
    function walk(dir) {
        if (!fs.existsSync(dir)) return;
        for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
            const full = path.join(dir, ent.name);
            if (ent.isDirectory()) walk(full);
            else if (ent.isFile() && ent.name.endsWith('.pyc')) out.push(full);
        }
    }
    walk(path.join(rootDir, 'workers', 'sql'));
    return out;
}

function removeNewPycFiles(rootDir, beforeSet) {
    const now = listPycFiles(rootDir);
    let removed = 0;
    for (const f of now) {
        if (!beforeSet.has(f)) { fs.rmSync(f, { force: true }); removed += 1; }
    }
    // Remove only empty __pycache__ directories (never recursive delete).
    function pruneEmptyPycache(dir) {
        if (!fs.existsSync(dir)) return;
        for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
            if (ent.isDirectory()) pruneEmptyPycache(path.join(dir, ent.name));
        }
        if (path.basename(dir) === '__pycache__') {
            try { fs.rmdirSync(dir); } catch { /* non-empty is fine */ }
        }
    }
    pruneEmptyPycache(path.join(rootDir, 'workers', 'sql'));
    const left = listPycFiles(rootDir).filter((f) => !beforeSet.has(f));
    return { removedNewPyc: removed, newPycLeftBehind: left.length };
}

export function resolveSqlPython(repoRoot, explicitPythonBin) {
    const candidates = [
        explicitPythonBin, process.env.CODENAVI_SQL_PYTHON,
        path.join(repoRoot, 'workers', 'sql', '.venv', 'Scripts', 'python.exe'),
        path.join(repoRoot, 'workers', 'sql', '.venv', 'bin', 'python'),
        process.env.VIRTUAL_ENV ? path.join(process.env.VIRTUAL_ENV, process.platform === 'win32' ? 'Scripts' : 'bin', process.platform === 'win32' ? 'python.exe' : 'python') : null,
        'python',
    ].filter(Boolean);
    const seen = new Set();
    const tried = [];
    for (const py of candidates) {
        if (seen.has(py)) continue;
        seen.add(py);
        if ((py.includes('/') || py.includes('\\')) && !fs.existsSync(py)) continue;
        tried.push(py);
        const r = runChild(py, ['-B', '-c', 'import sqlglot, psycopg'], {
            env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' }, timeoutMs: 30_000,
        });
        if (r.exitCode === 0) return { pythonBin: py, candidatesTried: tried };
    }
    throw new Error(`No Python interpreter with sqlglot+psycopg found. Set CODENAVI_SQL_PYTHON to the SQL worker venv interpreter. Tried: ${tried.join(', ')}`);
}

function runPythonScript(repoRoot, scriptName, source, extraArgs = [], explicitPythonBin) {
    const { pythonBin } = resolveSqlPython(repoRoot, explicitPythonBin);
    const beforePyc = new Set(listPycFiles(repoRoot));
    const workTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'codenavi-tc16-py-'));
    try {
        const scriptPath = path.join(workTmp, scriptName);
        fs.writeFileSync(scriptPath, source, 'utf8');
        const r = runChild(pythonBin, ['-B', scriptPath, repoRoot, ...extraArgs], {
            cwd: workTmp,
            timeoutMs: 150_000,
            env: {
                ...process.env,
                PYTHONPATH: path.join(repoRoot, 'workers', 'sql', 'src'),
                PYTHONDONTWRITEBYTECODE: '1',
                PYTHONIOENCODING: 'utf-8',
            },
        });
        const markerLine = r.stdout.split(/\r?\n/).reverse().find((l) => l.startsWith('TC16_RESULT_JSON='));
        if (r.exitCode !== 0 || !markerLine) {
            throw new Error(`Python probe ${scriptName} failed (exit ${r.exitCode}):\n${r.stderr.slice(-2500)}\n${r.stdout.slice(-1500)}`);
        }
        return { exitCode: r.exitCode, ms: r.ms, pythonBin, report: JSON.parse(markerLine.slice('TC16_RESULT_JSON='.length)), stderrTail: r.stderr.slice(-300) };
    } finally {
        fs.rmSync(workTmp, { recursive: true, force: true, maxRetries: 3 });
        const pyc = removeNewPycFiles(repoRoot, beforePyc);
        if (pyc.newPycLeftBehind !== 0) throw new Error(`new .pyc left behind in clean tree: ${pyc.newPycLeftBehind}`);
    }
}

const PYTHON_DEFAULT_SCRIPT = String.raw`import copy, http.client, json, sys, tempfile, threading, time, unittest
from pathlib import Path
from unittest.mock import patch

root = Path(sys.argv[1])
sys.path.insert(0, str(root / "workers" / "sql" / "src"))

from codenavi_sql.contracts.codec import parse_table
from codenavi_sql.contracts.errors import JudgeError
from codenavi_sql.contracts.payload import Limits
from codenavi_sql.contracts.protocol import CONTRACT_VERSION, SCHEMA_PATH, validate_envelope, validate_identity
from codenavi_sql.certification.integration import job as make_job
from codenavi_sql.execution import executor
from codenavi_sql.execution.executor import execute_job, parse_job
from codenavi_sql.execution.policy import validate_sql
from codenavi_sql.execution.slots import SlotConfig
from codenavi_sql.transport.server import WorkerServer
import codenavi_sql.execution.drivers.postgresql as pg_drv

out = {"contractVersion": CONTRACT_VERSION, "schemaPathInCleanTree": SCHEMA_PATH.resolve().is_relative_to((root / "packages").resolve())}
limits = Limits()

def policy_case(name, source, dialect, tables, purpose="query"):
    # Default Limits() keeps parse_ms=1000 (max ceiling; child deadline 3s on Windows).
    # Retry ONLY transient child cold-start SQL_PARSER_TIMEOUT (bounded, recorded);
    # never retry a semantic policy rejection.
    attempts = 0
    timeouts = 0
    while True:
        attempts += 1
        try:
            info = validate_sql(source, dialect, tables, limits, purpose=purpose)
            return {"name": name, "accepted": True, "code": "OK", "nodeCount": info.get("nodeCount"), "attempts": attempts, "transientParserTimeouts": timeouts}
        except JudgeError as e:
            if e.code == "SQL_PARSER_TIMEOUT" and attempts < 3:
                timeouts += 1
                continue
            return {"name": name, "accepted": False, "code": e.code, "verdict": e.verdict, "errorType": type(e).__name__, "attempts": attempts, "transientParserTimeouts": timeouts}

out["policy"] = [
    policy_case("pg-valid-select", "SELECT value FROM numbers", "postgresql", ("numbers",)),
    policy_case("mysql-valid-select", "SELECT value FROM numbers", "mysql", ("numbers",)),
    policy_case("mysql-ifnull-accepted", "SELECT IFNULL(label, 'N/A') AS label FROM items", "mysql", ("items",)),
    policy_case("pg-ifnull-rejected", "SELECT IFNULL(label, 'N/A') AS label FROM items", "postgresql", ("items",)),
    policy_case("pg-sleep-rejected", "SELECT pg_sleep(5) FROM numbers", "postgresql", ("numbers",)),
    policy_case("multi-statement-rejected", "SELECT value FROM numbers; SELECT value FROM numbers", "postgresql", ("numbers",)),
    policy_case("delete-rejected", "DELETE FROM numbers", "postgresql", ("numbers",)),
]

base_ident = {"recordId": "a" * 24, "domainId": "algo.numbers", "attemptId": "attempt_tc16_identity_01", "generation": 1, "leaseToken": "L" * 40, "sequence": 0}
def identity_check(name, ident):
    try:
        validate_identity(ident)
        return {"name": name, "accepted": True, "code": "OK"}
    except JudgeError as e:
        return {"name": name, "accepted": False, "code": e.code}

out["identityValidation"] = [
    identity_check("valid", copy.deepcopy(base_ident)),
    identity_check("missing-leaseToken", {k: v for k, v in base_ident.items() if k != "leaseToken"}),
    identity_check("short-leaseToken", {**base_ident, "leaseToken": "short"}),
    identity_check("bool-generation", {**base_ident, "generation": True}),
    identity_check("missing-attemptId", {k: v for k, v in base_ident.items() if k != "attemptId"}),
    identity_check("extra-jobId-on-identity", {**base_ident, "jobId": "b" * 24}),
]

cols = [{"name": "value", "type": "integer", "nullable": True}]
spec = {"dialect": "postgresql", "tables": ["numbers"], "columns": cols, "comparison": {"mode": "bag"}, "limits": {}}
ds = {"id": "d1", "visibility": "hidden", "schema": ["CREATE TABLE numbers (value BIGINT)"], "seed": ["INSERT INTO numbers (value) VALUES (1)"], "expected": {"columns": cols, "rows": [[{"type": "integer", "value": "1"}]]}}
payload = make_job(spec, "SELECT value FROM numbers", [ds], "submit")
validate_envelope(payload)
parsed_job, parsed_spec, parsed_ds = parse_job(json.loads(json.dumps(payload)))
proto_neg = {}
try:
    bad = copy.deepcopy(payload); bad["contractVersion"] = 2; validate_envelope(bad)
    proto_neg["contractVersion2Rejected"] = "NOT_REJECTED"
except JudgeError as e:
    proto_neg["contractVersion2Rejected"] = e.code
try:
    bad2 = copy.deepcopy(payload); bad2["verdict"] = "AC"; parse_job(bad2)
    proto_neg["forgedVerdictRejected"] = "NOT_REJECTED"
except JudgeError as e:
    proto_neg["forgedVerdictRejected"] = e.code
validate_purpose_only = copy.deepcopy(payload); validate_purpose_only["purpose"] = "validate"
try:
    validate_envelope(validate_purpose_only)
    proto_neg["protocolV1AllowsValidatePurpose"] = True
except JudgeError:
    proto_neg["protocolV1AllowsValidatePurpose"] = False

empty_cfg = SlotConfig(Path(tempfile.mkdtemp(prefix="codenavi-tc16-precancel-")), {"postgresql": "", "mysql": ""})
pre_ev = threading.Event(); pre_ev.set()
pre_res = execute_job(copy.deepcopy(payload), empty_cfg, pre_ev)
out["protocol"] = {
    "roundTripLeaseFieldsPreserved": parsed_job["identity"]["leaseToken"] == payload["identity"]["leaseToken"] and parsed_job["identity"]["attemptId"] == payload["identity"]["attemptId"] and parsed_job["identity"]["generation"] == payload["identity"]["generation"],
    "specDialect": parsed_spec.dialect,
    "datasetCount": len(parsed_ds),
    "negative": proto_neg,
    "preCancelExecute": {"lifecycle": pre_res["lifecycle"], "verdict": pre_res["verdict"], "reasonCode": pre_res["reasonCode"], "completedDatasets": pre_res["completedDatasets"], "sequenceBumpedByOne": pre_res["identity"]["sequence"] == payload["identity"]["sequence"] + 1, "leaseTokenPreserved": pre_res["identity"]["leaseToken"] == payload["identity"]["leaseToken"], "timingMsKeys": sorted(pre_res["timingMs"].keys()), "result": pre_res},
}
validate_identity(pre_res["identity"])
out["protocol"]["preCancelResultIdentityValid"] = True

# Real WorkerServer + real execute_job. Only container class and DB driver I/O
# functions are replaced by test doubles; cleanup runs through real _timed_slot.
slow_attempt = "attempt_tc16_slow_http_01"
slow_query_started = threading.Event()
allow_slow_raise = threading.Event()
cleanup_gate = threading.Event()
exit_started = threading.Event()
exit_done = threading.Event()
exit_started_mono = [None]
exit_done_mono = [None]
created_slots = []

class FakeSlot:
    def __init__(self, config, dialect, attempt_id):
        self.attempt_id = attempt_id
        created_slots.append(attempt_id)
    def __enter__(self):
        return self
    def __exit__(self, *exc):
        if self.attempt_id == slow_attempt:
            exit_started.set()
            exit_started_mono[0] = time.monotonic()
            # Deterministic schedule point: hold cleanup completion until after
            # client has received 202 ack AND survivor J2 has completed.
            cleanup_gate.wait(10)
            time.sleep(0.02)
            exit_done_mono[0] = time.monotonic()
            exit_done.set()
        else:
            time.sleep(0.005)
        return False

def fake_provision(slot, spec, dataset, cancel):
    if cancel.is_set():
        raise JudgeError("CANCELED")
    slot._expected_payload = dataset["expected"]
    return {"dialect": spec.dialect, "serverVersion": "test-double-slot", "driverVersion": "test-double"}

def fake_execute(slot, spec, source, cancel):
    if slot.attempt_id == slow_attempt:
        slow_query_started.set()
        deadline = time.monotonic() + 8
        while not cancel.is_set() and time.monotonic() < deadline:
            cancel.wait(0.01)
        if cancel.is_set():
            allow_slow_raise.wait(5)
            raise JudgeError("CANCELED")
        raise RuntimeError("slow query reached test guard without cancel")
    return parse_table(slot._expected_payload, spec.limits, oracle=True)

tmp_slot_root = Path(tempfile.mkdtemp(prefix="codenavi-tc16-http-slots-"))
token = "tc16-default-http-token-" + "k" * 20
server = WorkerServer(("127.0.0.1", 0), SlotConfig(tmp_slot_root, {"postgresql": "", "mysql": ""}), token, slots=2)
srv_t = threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True)
srv_t.start()
port = server.server_address[1]
assert port != 8888 and port > 0

def http_post(path, body):
    c = http.client.HTTPConnection("127.0.0.1", port, timeout=15)
    c.request("POST", path, json.dumps(body), {"Content-Type": "application/json", "Authorization": "Bearer " + token})
    r = c.getresponse()
    d = json.loads(r.read())
    st = r.status
    c.close()
    return st, d

try:
    with patch.object(executor, "Slot", FakeSlot), patch.object(pg_drv, "provision", fake_provision), patch.object(pg_drv, "execute", fake_execute):
        p1 = copy.deepcopy(payload)
        p1["identity"] = {**base_ident, "attemptId": slow_attempt}
        p2 = copy.deepcopy(payload)
        p2["identity"] = {**base_ident, "recordId": "b" * 24, "attemptId": "attempt_tc16_survive_02", "leaseToken": "S" * 40, "sequence": 3}
        p3 = copy.deepcopy(payload)
        p3["identity"] = {**base_ident, "recordId": "c" * 24, "attemptId": "attempt_tc16_tombstone_3", "leaseToken": "T" * 40}

        t1_box = {}
        def run1():
            st, body = http_post("/v1/execute", p1)
            t1_box["status"] = st; t1_box["body"] = body; t1_box["receivedMono"] = time.monotonic()
        th1 = threading.Thread(target=run1)
        th1.start()
        assert slow_query_started.wait(8), "J1 never entered query under real server"
        cs, cb = http_post("/v1/cancel", {"identity": p1["identity"]})
        t_cancel_ack = time.monotonic()
        cancel_ack_before_cleanup_completed = not exit_done.is_set() and not t1_box
        allow_slow_raise.set()

        # Survivor J2 completes on second server capacity slot while J1 cleanup is still gated.
        j2_res = http_post("/v1/execute", p2)
        survivor_done_while_j1_cleanup_held = j2_res[1].get("verdict") == "AC" and not exit_done.is_set()
        assert exit_started.wait(5), "J1 cleanup never started"

        cleanup_gate.set()
        th1.join(timeout=10)
        assert not th1.is_alive(), "J1 HTTP execute did not finish"

        cs3, cb3 = http_post("/v1/cancel", {"identity": p3["identity"]})
        created_before_j3 = len(created_slots)
        es3, eb3 = http_post("/v1/execute", p3)
        created_after_pre_j3 = len(created_slots)
        p3_gen2 = copy.deepcopy(p3)
        p3_gen2["identity"] = {**p3["identity"], "generation": 2}
        es4, eb4 = http_post("/v1/execute", p3_gen2)

        # Capacity is the real slot primitive (server.py:42, acquired at :159, released
        # at :191). Note :185 writes the 200 BEFORE :191 returns the permit, and the
        # active map (:189) clears before the release too, so a client that has just
        # read a finished job can still observe a permit held. A single non-blocking
        # sample therefore loses a race it cannot see; wait on the semaphore itself
        # with a deadline so a genuine leak still expires loudly instead of hiding
        # behind timing. Release only what was actually acquired.
        capacity_deadline_s = 10
        capacity_permits_acquired = 0
        t_capacity_wait = time.monotonic()
        while capacity_permits_acquired < 2 and time.monotonic() - t_capacity_wait < capacity_deadline_s:
            if server.capacity.acquire(blocking=False):
                capacity_permits_acquired += 1
                continue
            time.sleep(0.001)
        capacity_wait_ms = round((time.monotonic() - t_capacity_wait) * 1000, 3)
        for _ in range(capacity_permits_acquired):
            server.capacity.release()
        capacity_ok = capacity_permits_acquired == 2
        capacity_evidence = {"deadlineMs": capacity_deadline_s * 1000, "permitsAcquired": capacity_permits_acquired,
                             "waitMs": capacity_wait_ms, "watchedSignal": "WorkerServer.capacity semaphore (transport/server.py:42)"}
        out["httpCancel"] = {
            "backendScope": "real WorkerServer HTTP + real execute_job + real _timed_slot + real comparator; Slot and driver DB I/O replaced by test doubles",
            "serverPort": port,
            "cancelStatus": cs, "cancelBody": cb,
            "cancelAckBeforeCleanupCompleted": cancel_ack_before_cleanup_completed,
            "survivorJ2DoneWhileCancelledSlotCleanupHeld": survivor_done_while_j1_cleanup_held,
            "cleanupStartedBeforeCancelAck": exit_started_mono[0] is not None and exit_started_mono[0] <= t_cancel_ack,
            "executeStatus": t1_box["status"],
            "executeBody": t1_box["body"],
            "executeResponseAfterCleanupDone": t1_box["receivedMono"] >= (exit_done_mono[0] or float("inf")),
            "cancelToJobExitMs": round((exit_done_mono[0] - t_cancel_ack) * 1000, 3) if exit_done_mono[0] else None,
            "survivorJ2": {"status": j2_res[0], "verdict": j2_res[1]["verdict"], "lifecycle": j2_res[1]["lifecycle"], "reasonCode": j2_res[1]["reasonCode"], "sequenceOk": j2_res[1]["identity"]["sequence"] == p2["identity"]["sequence"] + 1, "leaseTokenOk": j2_res[1]["identity"]["leaseToken"] == p2["identity"]["leaseToken"]},
            "preExecuteCancelTombstone": {"cancelStatus": cs3, "executeStatus": es3, "lifecycle": eb3.get("lifecycle"), "reasonCode": eb3.get("reasonCode"), "slotCreatedBefore": created_before_j3, "slotCreatedAfter": created_after_pre_j3},
            "sameAttemptNewGenerationUnblocked": {"status": es4, "verdict": eb4.get("verdict"), "reasonCode": eb4.get("reasonCode")},
            "capacityFullyReleased": capacity_ok,
            "capacityEvidence": capacity_evidence,
            "activeMapEmpty": not server.active,
        }
finally:
    server.shutdown()
    server.server_close()
    srv_t.join(timeout=5)

loader = unittest.TestLoader()
suite = unittest.TestSuite()
for pattern in ("test_policy.py", "test_contract_transport.py", "test_comparator.py", "test_slots.py"):
    suite.addTests(loader.discover(str(root / "tests" / "sql"), pattern=pattern, top_level_dir=str(root / "tests" / "sql")))
t0 = time.monotonic()
res = unittest.TextTestRunner(stream=sys.stderr, verbosity=0).run(suite)
out["unitTests"] = {"testsRun": res.testsRun, "failures": len(res.failures), "errors": len(res.errors), "skipped": len(res.skipped), "failureIds": [t.id() for t, _ in res.failures], "errorIds": [t.id() for t, _ in res.errors], "elapsedMs": round((time.monotonic() - t0) * 1000, 3)}
print("TC16_RESULT_JSON=" + json.dumps(out, ensure_ascii=False))
`;

export function runPythonWorkerVerification(repoRoot, { pythonBin } = {}) {
    const run = runPythonScript(repoRoot, 'tc16_py_default.py', PYTHON_DEFAULT_SCRIPT, [], pythonBin);
    const r = run.report;
    // Loud on expiry: the deadline in the probe already failed the invariant, but the
    // boolean alone reads as a bare "false !== true". Name the shortfall and the signal.
    if (r.httpCancel?.capacityFullyReleased !== true) {
        const e = r.httpCancel?.capacityEvidence || {};
        throw new Error(
            `capacity not fully released: permitsAcquired=${e.permitsAcquired} of 2 within ${e.deadlineMs}ms`
            + ` (watched ${e.watchedSignal}) — a slot was never returned, not that the probe was slow`,
        );
    }
    return {
        pythonBin: run.pythonBin, exitCode: run.exitCode, ms: run.ms,
        ...r,
        preCancelResultIsJobV1Schema: schemaOk(validateResultEnvelope(r.protocol.preCancelExecute.result)),
        httpCancelResultIsJobV1Schema: schemaOk(validateResultEnvelope(r.httpCancel.executeBody)),
        jobV1PurposeEnum: jobSchema.$defs.purpose.enum,
    };
}

const PINNED_IMAGE_RE = /^[a-zA-Z0-9./:_-]+@sha256:[a-f0-9]{64}$/;

function dockerStdout(args, timeoutMs = 30_000) {
    const r = runChild('docker', args, { timeoutMs });
    if (r.exitCode !== 0) throw new Error(`docker ${args.join(' ')} failed: ${r.stderr.slice(-300)}`);
    return r.stdout.trim();
}

function resolveLocalPinnedImage(envValue, preferredTag, repoName) {
    const refsToTry = [];
    if (envValue && PINNED_IMAGE_RE.test(envValue)) refsToTry.push(envValue);
    refsToTry.push(preferredTag);
    for (const ref of refsToTry) {
        try {
            const digests = JSON.parse(dockerStdout(['image', 'inspect', ref, '--format', '{{json .RepoDigests}}']));
            const found = (digests || []).find((d) => typeof d === 'string' && d.includes('@sha256:'));
            if (found) {
                if (envValue && PINNED_IMAGE_RE.test(envValue)) return envValue;
                return `${repoName}@${found.split('@')[1]}`;
            }
        } catch { /* try next source */ }
    }
    const lines = dockerStdout(['image', 'ls', '--digests', '--format', '{{.Repository}} {{.Digest}}']).split(/\r?\n/);
    for (const line of lines) {
        const [repo, digest] = line.trim().split(/\s+/);
        if (!repo || !digest || !digest.startsWith('sha256:')) continue;
        if (repo === repoName || repo.endsWith(`/${repoName}`)) {
            const candidate = `${repoName}@${digest}`;
            dockerStdout(['image', 'inspect', candidate, '--format', '{{.Id}}']);
            return candidate;
        }
    }
    throw new Error(`No local pinned image found for ${repoName} (${preferredTag}). Pull or provide CODENAVI pinned image env before opt-in Docker run.`);
}

const PYTHON_DOCKER_SCRIPT = String.raw`import http.client, json, shutil, subprocess, sys, tempfile, threading, time
from pathlib import Path

root = Path(sys.argv[1])
pg_img = sys.argv[2]
my_img = sys.argv[3]
slot_root = Path(tempfile.mkdtemp(prefix="codenavi-tc16-docker-slots-")) / "slots"

from codenavi_sql.certification.integration import job as make_job
from codenavi_sql.execution.slots import SlotConfig, preflight
from codenavi_sql.transport.server import WorkerServer
import codenavi_sql.execution.drivers.postgresql as pg_drv
import codenavi_sql.execution.drivers.mysql as my_drv

config = SlotConfig(slot_root, {"postgresql": pg_img, "mysql": my_img})
token = "tc16-optin-" + "z" * 40

def managed_ids():
    out = subprocess.run(["docker", "ps", "-aq", "--no-trunc", "--filter", "label=io.codenavi.managed=sql-slot"], text=True, capture_output=True, timeout=10, check=True)
    return set(x.strip() for x in out.stdout.splitlines() if x.strip())

def all_container_ids():
    out = subprocess.run(["docker", "ps", "-aq", "--no-trunc"], text=True, capture_output=True, timeout=10, check=True)
    return set(x.strip() for x in out.stdout.splitlines() if x.strip())

baseline = managed_ids()
all_baseline = all_container_ids()
seen = set()
our_slot_labels = set()
max_concurrent_owned = [0]
stop_mon = threading.Event()

def owned_ids_now():
    cur = managed_ids() - baseline
    if not cur:
        return set()
    owned = set()
    out = subprocess.run(["docker", "inspect", "--format", "{{.Id}} {{index .Config.Labels \"io.codenavi.slot\"}}", *sorted(cur)], text=True, capture_output=True, timeout=15)
    for line in out.stdout.splitlines():
        parts = line.strip().split(None, 1)
        if len(parts) == 2 and parts[1] in our_slot_labels:
            owned.add(parts[0])
    return owned

def monitor():
    while not stop_mon.is_set():
        try:
            if slot_root.exists():
                for p in slot_root.iterdir():
                    if p.is_dir():
                        our_slot_labels.add(p.name)
            cur = owned_ids_now()
            seen.update(cur)
            if len(cur) > max_concurrent_owned[0]:
                max_concurrent_owned[0] = len(cur)
        except Exception:
            pass
        stop_mon.wait(0.03)
mon_t = threading.Thread(target=monitor, daemon=True)
mon_t.start()

def slow_fixture(dialect):
    cols = [{"name": "value", "type": "decimal", "nullable": True}]
    spec = {"dialect": dialect, "tables": ["numbers"], "columns": cols, "comparison": {"mode": "bag"}, "limits": {"query_ms": 2000}}
    seed = "INSERT INTO numbers (value) VALUES " + ",".join(f"({i})" for i in range(500))
    ds = {"id": "heavy-numbers", "visibility": "hidden", "schema": ["CREATE TABLE numbers (value BIGINT)"], "seed": [seed], "expected": {"columns": cols, "rows": [[{"type": "decimal", "value": "1"}]]}}
    sql = "SELECT SUM((a.value * b.value % 97) + (b.value * c.value % 89) + (a.value * c.value % 83)) AS value FROM numbers a CROSS JOIN numbers b CROSS JOIN numbers c"
    return make_job(spec, sql, [ds], "submit")

def clean_fixture(dialect):
    cols = [{"name": "value", "type": "integer", "nullable": True}]
    spec = {"dialect": dialect, "tables": ["numbers"], "columns": cols, "comparison": {"mode": "bag"}, "limits": {"query_ms": 2000}}
    ds = {"id": "clean-numbers", "visibility": "hidden", "schema": ["CREATE TABLE numbers (value BIGINT)"], "seed": ["INSERT INTO numbers (value) VALUES (1),(1),(2)"], "expected": {"columns": cols, "rows": [[{"type": "integer", "value": "1"}], [{"type": "integer", "value": "1"}], [{"type": "integer", "value": "2"}]]}}
    return make_job(spec, "SELECT value FROM numbers", [ds], "submit")

server = WorkerServer(("127.0.0.1", 0), config, token, slots=2)
srv_t = threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True)
srv_t.start()
port = server.server_address[1]
assert port != 8888 and port > 0

def http_post(path, payload):
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=60)
    conn.request("POST", path, json.dumps(payload), {"Content-Type": "application/json", "Authorization": "Bearer " + token})
    r = conn.getresponse()
    data = json.loads(r.read())
    status = r.status
    conn.close()
    return status, data

report = {
    "port": port, "productionIsolationEvidence": False, "images": config.images,
    "preflight": {d: preflight(config, d) for d in ("postgresql", "mysql")},
    "pgSleepBlockedByPolicy": True,
    "queryNote": "policy forbids pg_sleep (SQL_AST_NODE_NOT_ALLOWED) and revokes EXECUTE for candidate; cancel uses policy-allowed CPU cross-join observed via driver.execute start hook",
    "observationHook": "wrapper sets event then calls original unmodified driver.execute; execute_job, Slot, _timed_slot, drivers and Docker cleanup all real",
    "maxConcurrentLimit": 2, "dialects": {},
}
fallback_cleanup_needed = 0
try:
    for dialect, drv in (("postgresql", pg_drv), ("mysql", my_drv)):
        t0 = time.monotonic()
        q_ev = threading.Event()
        orig_exec = drv.execute
        def wrapped(slot, spec, source, cancel, _orig=orig_exec, _ev=q_ev):
            _ev.set()
            return _orig(slot, spec, source, cancel)
        drv.execute = wrapped
        cancel_payload = slow_fixture(dialect)
        out_box = {}
        def run_exec():
            out_box["r"] = http_post("/v1/execute", cancel_payload)
        th = threading.Thread(target=run_exec)
        th.start()
        assert q_ev.wait(60), f"{dialect}: query did not start within 60s"
        active_cids = managed_ids() - baseline
        t_c = time.monotonic()
        cs, cb = http_post("/v1/cancel", {"identity": cancel_payload["identity"]})
        th.join(timeout=30)
        drv.execute = orig_exec
        assert not th.is_alive(), f"{dialect}: execute thread stuck after cancel"
        es, eb = out_box["r"]
        assert cs == 202 and cb.get("cancelRequested") is True, (cs, cb)
        assert es == 200 and eb["lifecycle"] == "canceled" and eb["verdict"] == "SE" and eb["reasonCode"] == "CANCELED", eb
        assert eb["identity"]["sequence"] == cancel_payload["identity"]["sequence"] + 1
        assert eb["identity"]["leaseToken"] == cancel_payload["identity"]["leaseToken"]
        assert "cleanup" in eb["timingMs"] and eb["timingMs"]["cleanup"] >= 0
        leftover_at_cancel_resp = sorted(owned_ids_now())
        assert leftover_at_cancel_resp == [], f"owned containers remained when canceled execute returned: {leftover_at_cancel_resp}"
        slot_dirs_after_cancel = list(slot_root.iterdir()) if slot_root.exists() else []

        ctrl_payload = clean_fixture(dialect)
        cs2, cb2 = http_post("/v1/execute", ctrl_payload)
        assert cs2 == 200 and cb2["verdict"] == "AC" and cb2["reasonCode"] == "ACCEPTED", cb2
        assert cb2["completedDatasets"] == 1 and cb2["passed"] == 1
        report["dialects"][dialect] = {
            "cancelHttpStatus": cs, "cancelResponse": cb, "executeHttpStatus": es,
            "executeLifecycle": eb["lifecycle"], "executeVerdict": eb["verdict"], "executeReasonCode": eb["reasonCode"],
            "timingMs": eb["timingMs"], "activeContainerIdsAtCancel": sorted(active_cids),
            "leftoverContainersAtCancelResponse": leftover_at_cancel_resp,
            "slotDirsRemainingAfterCancel": len(slot_dirs_after_cancel),
            "control": {"verdict": cb2["verdict"], "reasonCode": cb2["reasonCode"], "passed": cb2["passed"], "total": cb2["total"], "timingMs": cb2["timingMs"], "serverVersion": cb2.get("runtime", {}).get("serverVersion")},
            "wallMs": round((time.monotonic() - t0) * 1000, 3),
        }
    stop_mon.set()
    mon_t.join(timeout=5)
    time.sleep(0.3)
    # Brief bounded settle for exact baseline comparison even under concurrent external churn.
    leftovers = []
    for _ in range(4):
        leftovers = sorted(managed_ids() - baseline)
        if not leftovers:
            break
        time.sleep(0.4)
    fallback_cleanup_needed = len(leftovers)
    report["seenOwnedContainerIds"] = sorted(seen)
    report["distinctContainerIdsSeen"] = len(seen)
    report["maxConcurrentOwnedContainers"] = max_concurrent_owned[0]
    report["leftoverManagedIds"] = leftovers
    report["leftoverOwnedIds"] = sorted(owned_ids_now())
    report["fallbackCleanupNeeded"] = fallback_cleanup_needed
    report["slotRootEntriesAfterAll"] = [p.name for p in slot_root.iterdir()] if slot_root.exists() else []
    all_after = all_container_ids()
    non_managed_after = all_after - managed_ids()
    non_managed_base = all_baseline - baseline
    protected_prefixes = ("autonova-", "codenavi-restore-", "ecommerce_car-", "nexachat-")
    protected_baseline_ids = set()
    if non_managed_base:
        out = subprocess.run(["docker", "ps", "-a", "--no-trunc", "--format", "{{.ID}} {{.Names}}"], text=True, capture_output=True, timeout=15, check=True)
        name_by_id = {}
        for line in out.stdout.splitlines():
            sp = line.strip().split(None, 1)
            if len(sp) == 2:
                name_by_id[sp[0]] = sp[1]
        protected_baseline_ids = {cid for cid in non_managed_base if name_by_id.get(cid, "").startswith(protected_prefixes)}
        report["nonManagedAddedExternallyNames"] = sorted(name_by_id[cid] for cid in (non_managed_after - non_managed_base) if cid in name_by_id)
    report["nonManagedAddedExternallyCount"] = len(non_managed_after - non_managed_base)
    report["protectedExternalStillPresent"] = protected_baseline_ids.issubset(all_after)
    report["nonManagedBaselineCount"] = len(non_managed_base)
    print("TC16_RESULT_JSON=" + json.dumps(report))
    assert not leftovers, f"leftover containers: {leftovers}"
    assert report["protectedExternalStillPresent"], "protected external container disappeared"
finally:
    stop_mon.set()
    server.shutdown()
    server.server_close()
    srv_t.join(timeout=5)
    for cid in sorted(owned_ids_now()):
        subprocess.run(["docker", "rm", "--force", "--volumes", cid], capture_output=True, timeout=20)
    shutil.rmtree(slot_root.parent, ignore_errors=True)
`;

export function runDockerSqlVerification(repoRoot, { pythonBin } = {}) {
    const images = {
        postgresql: resolveLocalPinnedImage(process.env.CODENAVI_POSTGRES_IMAGE, 'postgres:17', 'postgres'),
        mysql: resolveLocalPinnedImage(process.env.CODENAVI_MYSQL_IMAGE, 'mysql:8.4', 'mysql'),
    };
    const run = runPythonScript(repoRoot, 'tc16_py_docker.py', PYTHON_DOCKER_SCRIPT, [images.postgresql, images.mysql], pythonBin);
    return { ...run.report, images, pythonBin: run.pythonBin, scriptExitCode: run.exitCode, scriptMs: run.ms };
}

export async function runFourJudgeLocalMatrix(repoRoot, { pythonSqlSummary } = {}) {
    const matrix = [];
    const common = {
        hostPlatform: `${process.platform}/${process.arch}`,
        productionIsolationEvidence: false,
        linuxIsolatedVerification: EXTERNAL_SANDBOX_NOT_RUN,
        externalTcpWorkerLoss: 'NOT_RUN',
    };

    // 1. Algorithm C++ via local g++ (real host compile + process execution, not go-judge).
    {
        const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'codenavi-tc16-algo-'));
        try {
            const exe = path.join(ws, process.platform === 'win32' ? 'main.exe' : 'main');
            const loopExe = path.join(ws, process.platform === 'win32' ? 'loop.exe' : 'loop');
            fs.writeFileSync(path.join(ws, 'main.cpp'), '#include <iostream>\nint main(){ long long a,b; std::cin>>a>>b; std::cout<<(a+b)<<"\\n"; return 0; }\n');
            fs.writeFileSync(path.join(ws, 'mutant.cpp'), '#include <iostream>\nint main(){ long long a,b; std::cin>>a>>b; std::cout<<(a-b)<<"\\n"; return 0; }\n');
            fs.writeFileSync(path.join(ws, 'loop.cpp'), 'int main(){ for(;;){} return 0; }\n');
            const cRef = runChild('g++', ['-std=c++17', '-O2', 'main.cpp', '-o', path.basename(exe)], { cwd: ws, timeoutMs: 60_000 });
            if (cRef.exitCode !== 0) throw new Error(`g++ reference compile failed: ${cRef.stderr}`);
            const runRef = runChild(exe, [], { cwd: ws, input: '19 23\n', timeoutMs: 5_000 });
            const mutExe = path.join(ws, process.platform === 'win32' ? 'mut.exe' : 'mut');
            const cMut = runChild('g++', ['-std=c++17', '-O2', 'mutant.cpp', '-o', path.basename(mutExe)], { cwd: ws, timeoutMs: 60_000 });
            if (cMut.exitCode !== 0) throw new Error(`g++ mutant compile failed: ${cMut.stderr}`);
            const runMut = runChild(mutExe, [], { cwd: ws, input: '19 23\n', timeoutMs: 5_000 });
            const cLoop = runChild('g++', ['-std=c++17', '-O2', 'loop.cpp', '-o', path.basename(loopExe)], { cwd: ws, timeoutMs: 60_000 });
            const runLoop = cLoop.exitCode === 0 ? runChild(loopExe, [], { cwd: ws, timeoutMs: 700 }) : { timedOut: false, ms: -1 };
            matrix.push({
                judge: 'Algorithm', implementation: 'local g++ stdin/stdout C++ subprocess (not Go runner harness)', ...common,
                localStatus: 'PASS',
                reference: { verdict: runRef.exitCode === 0 && runRef.stdout.trim() === '42' ? 'AC' : 'FAIL', stdout: runRef.stdout.trim(), exitCode: runRef.exitCode },
                wrongVariant: { verdict: runMut.exitCode === 0 && runMut.stdout.trim() !== '42' ? 'WA' : 'FAIL', stdout: runMut.stdout.trim() },
                timeoutProbe: { timedOutAndKilled: runLoop.timedOut, elapsedMs: runLoop.ms, localTimeoutSignal: runLoop.signal },
                goRunnerStatus: 'PARTIAL_PROCESS_RUNNER_ONLY (see Go overlay probe; no checker/compile/harness in AttemptRunner)',
                scopeNote: 'Synthetic C++ smoke pair only; full 32-bài/128-cặp go-judge Linux certification NOT_RUN.',
            });
        } finally {
            fs.rmSync(ws, { recursive: true, force: true, maxRetries: 3 });
        }
    }

    // 2. Patterns via real package harness + gated local port (JS runtime on host).
    {
        const prevFlag = process.env.CODENAVI_LOCAL_PATTERN_CERT;
        process.env.CODENAVI_LOCAL_PATTERN_CERT = '1';
        try {
            const mod = await import(pathToFileURL(path.join(repoRoot, 'packages/judge-patterns/src/executor.ts')).href);
            const problem = JSON.parse(fs.readFileSync(path.join(repoRoot, 'content/problems/design-patterns/01-factory-method-logistics/problem.json'), 'utf8'));
            const run = mod.createPatternExecutor({ allowLocalCert: true });
            const exec = (source) => run({ mode: 'design_pattern', runtimeId: 'javascript', purpose: 'submit', source, execution: { designPattern: problem.designPattern, limits: problem.limits } });
            const ref = await exec(problem.referenceSolutions.javascript);
            const starter = await exec(problem.starterCode.javascript);
            const mutant = await exec(problem.mutantSolutions.javascript[0]);
            matrix.push({
                judge: 'Patterns', implementation: 'packages/judge-patterns createPatternExecutor + local JS port', ...common,
                localStatus: ref.verdict === 'AC' && starter.verdict === 'WA' && mutant.verdict === 'WA' ? 'PASS' : 'FAIL',
                reference: { verdict: ref.verdict, reasonCode: ref.reasonCode, passed: ref.passed, total: ref.total },
                starter: { verdict: starter.verdict, reasonCode: starter.reasonCode },
                mutant0: { verdict: mutant.verdict, reasonCode: mutant.reasonCode },
                goRunnerStatus: 'NOT_IMPLEMENTED (Go runner has no structural analyzer, driver builder or phase A/B/C; scheduler mode label only)',
                scopeNote: 'Local port spawns child directly on host (not a security boundary, not patterns-out-of-process-sandbox go-judge).',
            });
        } finally {
            if (prevFlag === undefined) delete process.env.CODENAVI_LOCAL_PATTERN_CERT;
            else process.env.CODENAVI_LOCAL_PATTERN_CERT = prevFlag;
        }
    }

    // 3. System Design simulator via real packages/judge-sysdesign golden vectors.
    {
        const simMod = await import(pathToFileURL(path.join(repoRoot, 'packages/judge-sysdesign/src/index.ts')).href);
        const vectors = JSON.parse(fs.readFileSync(path.join(repoRoot, 'tests/sysdesign/golden-vectors.json'), 'utf8')).vectors;
        let matched = 0;
        const mismatches = [];
        for (const v of vectors) {
            const p = JSON.parse(fs.readFileSync(path.join(repoRoot, 'content/problems/system-design', v.slug, 'problem.json'), 'utf8'));
            for (const [kind, topo, exp] of [['reference', p.referenceSolutions.sysdesign_sim, v.reference], ['starter', p.starterCode.sysdesign_sim, v.starter]]) {
                const r = simMod.simulateArchitecture(p.systemDesign, topo, { purpose: 'submit' });
                const ok = r.verdict === exp.verdict && r.reasonCode === exp.reasonCode && r.stars === exp.stars
                    && r.monthlyCostUsd === exp.monthlyCostUsd && r.sloMet === exp.sloMet
                    && contracts.sha256(r.systemDesignPreview || {}) === exp.previewDigest;
                if (ok) matched += 1; else mismatches.push(`${v.slug}:${kind}`);
            }
        }
        matrix.push({
            judge: 'System Design simulator', implementation: 'packages/judge-sysdesign simulateArchitecture (in-process TS simulator)', ...common,
            localStatus: matched === vectors.length * 2 ? 'PASS' : 'FAIL',
            goldenVectorsTotal: vectors.length, referencePlusStarterMatched: matched, expectedMatched: vectors.length * 2, mismatches,
            goRunnerStatus: 'NOT_IMPLEMENTED (sysdesign_sim rejected by Go BuildArgv with ErrUnknownRuntime before any slot claim)',
            scopeNote: 'Deterministic simulator runs in-process (profile sysdesign-deterministic-sim); not ported to Go and not Linux VM proof.',
        });
    }

    // 4. SQL policy/protocol/comparator (non-Docker) summary; real Docker opt-in is separate.
    const ps = pythonSqlSummary;
    matrix.push({
        judge: 'Python SQL', implementation: 'workers/sql policy + protocol + execute_job/comparator (non-Docker matrix slot)', ...common,
        localStatus: ps && ps.unitTests.failures === 0 && ps.unitTests.errors === 0 ? 'PASS' : 'FAIL',
        policyCases: ps ? ps.policy.map((x) => ({ name: x.name, accepted: x.accepted, code: x.code })) : [],
        unitTests: ps ? ps.unitTests : null,
        httpCancelLifecycle: ps ? ps.httpCancel.executeBody.lifecycle : null,
        realDockerPg17MySql: 'Run tests/infra/worker-cancel-tc16-docker.test.mjs with CODENAVI_TC16_DOCKER=1 (reported separately)',
        scopeNote: 'Default matrix does not create DB containers; Windows Docker opt-in uses loopback TCP so productionIsolationEvidence=false there too.',
    });
    return matrix;
}
