import { randomInt, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { CONTRACT_VERSION, parseSubmissionRequest } from '@codenavi/contracts';
import { STATUS } from '../../../domain/constants.ts';
import { ObjectId, type Store } from '../../../platform/store.ts';
import type { AuditPort, AuthoringPort, PipelinePort } from '../../../platform/contracts/ports.ts';
import { buildExecutionSpec } from '../../../platform/execution/execution-spec.ts';
import { fail } from '../../../platform/contracts/errors.ts';
import { SubmissionRepository } from '../repository/submission-repository.ts';
import { SubmissionRecordStore } from '../repository/submission-record-store.ts';

import domain from '../../../domain/bridge.ts';

const date = () => new Date();
const ADMISSION_LOCK_ID = 'admission:global';
const ADMISSION_LOCK_LEASE_MS = 10000;
const ADMISSION_LOCK_WAIT_MS = 15000;
const ADMISSION_LOCK_RENEW_MS = 2000;
const ADMISSION_BACKOFF_BASE_MS = 5;
const ADMISSION_BACKOFF_MAX_MS = 40;
const ADMISSION_BACKOFF_JITTER_MS = 4;
const DEFAULT_MAX_PENDING = 1000;
const HISTORY_PAGE_SIZE = 20;

export type AdmissionLockTier = 'user' | 'global';
export type AdmissionOutcome =
    | 'admitted'
    | 'replayed'
    | 'user_quota_exceeded'
    | 'queue_overloaded'
    | 'lock_timeout'
    | 'lock_lost'
    | 'conflict'
    | 'session_revoked';

export interface SubmissionConfig {
    maxPending?: number;
    maxPendingPerUser?: number;
}

/** Server-only admission metadata; never parsed from or validated with the request body. */
export interface SubmitOptions {
    quotaUnitRef?: string;
    /**
     * The caller's HTTP session id, read from the resolved session state (never
     * from the request body). Present only on HTTP admissions; absent for
     * internal/service callers and for non-cookie identities.
     */
    sessionSid?: string;
}

export interface SubmissionDeps {
    authoring: AuthoringPort;
    pipeline: PipelinePort;
    audit: AuditPort;
    config: SubmissionConfig;
    onAdmission?: (event: { outcome: AdmissionOutcome; purpose: 'run' | 'submit' }) => void;
    onLockWait?: (event: { tier: AdmissionLockTier; waitSeconds: number }) => void;
    /**
     * Replay seam. Materializing a reservation is the step that becomes a
     * remote call once submission and judging are separate processes, so the
     * composition root owns it; the default keeps the context self-contained.
     */
    replayReservation?: (operation: any) => Promise<any>;
    /**
     * Operation-time identity re-check supplied by the composition root (the
     * identity owner). It must confirm the session still resolves to `uid`;
     * returning false refuses the admission with zero records, jobs and
     * operations. Omitted by unit fixtures that never go through the HTTP edge.
     */
    assertSessionActive?: (domainId: string, sid: string, uid: number) => Promise<boolean>;
}

function userAdmissionLockId(domainId: string, uid: number): string {
    return `admission:user:${domainId}:${uid}`;
}

function admissionBackoffMs(attempt: number, remainingMs: number): number {
    const exp = Math.min(ADMISSION_BACKOFF_MAX_MS, ADMISSION_BACKOFF_BASE_MS * 2 ** Math.min(attempt, 3));
    const jitter = randomInt(0, ADMISSION_BACKOFF_JITTER_MS + 1);
    return Math.max(1, Math.min(exp + jitter, remainingMs));
}

/**
 * Explicit capability required by the staff rejudge use case. Passing the
 * actor (rather than trusting the HTTP edge) keeps direct service calls on the
 * same authorization boundary as the controller.
 */
export interface RejudgeActor {
    readonly id: number;
    readonly permissions: { readonly rejudge: boolean };
}

function resolveRejudgeActor(actor: RejudgeActor): number {
    if (!actor || typeof actor !== 'object') fail('PERMISSION_DENIED', 403);
    if (!actor.permissions?.rejudge || !Number.isSafeInteger(actor.id) || actor.id < 0) {
        fail('PERMISSION_DENIED', 403);
    }
    return actor.id;
}

/**
 * Submission context. Owns the learner-visible grading state: `records`,
 * `record.histories` and the idempotency ledger `codenavi.operations`, plus the
 * global admission lock that makes reservation race-free across processes.
 *
 * Idempotency contract: a retry with the same `(domainId, uid, purpose,
 * idempotencyKey)` and the same request fingerprint replays the original record
 * instead of creating a second one; a different fingerprint is rejected.
 *
 * Use-case logic lives here; every collection construction and query is
 * delegated to `SubmissionRepository` or the narrow `SubmissionRecordStore`
 * port wired into judging by the composition root.
 */
export class SubmissionContext {
    public readonly repository: SubmissionRepository;
    public readonly recordStore: SubmissionRecordStore;

    private readonly authoring: AuthoringPort;
    private readonly pipeline: PipelinePort;
    private readonly audit: AuditPort;
    private readonly config: SubmissionConfig;
    private readonly onAdmission?: SubmissionDeps['onAdmission'];
    private readonly onLockWait?: SubmissionDeps['onLockWait'];
    private readonly assertSessionActive?: SubmissionDeps['assertSessionActive'];
    public replayReservation: (operation: any) => Promise<any>;

    constructor(store: Store, deps: SubmissionDeps) {
        this.authoring = deps.authoring;
        this.pipeline = deps.pipeline;
        this.audit = deps.audit;
        this.config = deps.config;
        this.onAdmission = deps.onAdmission;
        this.onLockWait = deps.onLockWait;
        this.assertSessionActive = deps.assertSessionActive;
        this.replayReservation = deps.replayReservation ?? ((operation) => this.materializeOperation(operation));
        this.repository = new SubmissionRepository(store);
        this.recordStore = new SubmissionRecordStore(this.repository, (operation) => this.replayReservation(operation));
    }

    async createIndexes() {
        return this.repository.createIndexes();
    }

    private async acquireAdmissionLock(
        lockId: string,
        owner: string,
        tier: AdmissionLockTier,
        purpose: 'run' | 'submit',
    ): Promise<void> {
        const startedNs = process.hrtime.bigint();
        const deadline = Date.now() + ADMISSION_LOCK_WAIT_MS;
        let attempt = 0;
        for (;;) {
            const expiresAt = new Date(Date.now() + ADMISSION_LOCK_LEASE_MS);
            if (await this.repository.tryInsertAdmissionLock(lockId, owner, expiresAt)) {
                this.onLockWait?.({ tier, waitSeconds: Math.max(0, Number(process.hrtime.bigint() - startedNs) / 1e9) });
                return;
            }
            const claimed = await this.repository.takeOverExpiredAdmissionLock(lockId, owner, expiresAt);
            if (claimed?.owner === owner) {
                this.onLockWait?.({ tier, waitSeconds: Math.max(0, Number(process.hrtime.bigint() - startedNs) / 1e9) });
                return;
            }
            const remaining = deadline - Date.now();
            if (remaining <= 0) {
                this.onLockWait?.({ tier, waitSeconds: Math.max(0, Number(process.hrtime.bigint() - startedNs) / 1e9) });
                this.onAdmission?.({ outcome: 'lock_timeout', purpose });
                domain.fail('ADMISSION_LOCK_TIMEOUT', 503);
            }
            await delay(admissionBackoffMs(attempt, remaining));
            attempt += 1;
        }
    }

    private async assertAdmissionLockOwner(lockId: string, owner: string, purpose: 'run' | 'submit') {
        const owned = await this.repository.findLiveAdmissionLock(lockId, owner);
        if (!owned) {
            this.onAdmission?.({ outcome: 'lock_lost', purpose });
            domain.fail('ADMISSION_LOCK_LOST', 503);
        }
    }

    private async renewAdmissionLock(lockId: string, owner: string) {
        await this.repository.renewAdmissionLock(
            lockId,
            owner,
            new Date(Date.now() + ADMISSION_LOCK_LEASE_MS),
        );
    }

    /**
     * Operation-time identity re-check. The HTTP edge resolves the session before
     * the request reaches this context, so a revocation committed in between must
     * be observed immediately before the write it would authorize: a revoked
     * session may never insert an admission row, materialize a record or enqueue a
     * job. Server-only (`sessionSid` comes from the resolved session state, never
     * the request body) and inert unless the composition root supplies the
     * identity check.
     */
    private async recheckSession(
        domainId: string,
        uid: number,
        purpose: 'run' | 'submit',
        options?: SubmitOptions,
    ): Promise<void> {
        const sid = options?.sessionSid;
        if (!sid || !this.assertSessionActive) return;
        if (await this.assertSessionActive(domainId, sid, uid)) return;
        this.onAdmission?.({ outcome: 'session_revoked', purpose });
        domain.fail('AUTHENTICATION_REQUIRED', 401);
    }

    private async withNamedAdmissionLock<T>(
        lockId: string,
        tier: AdmissionLockTier,
        purpose: 'run' | 'submit',
        action: (owner: string) => Promise<T>,
    ): Promise<T> {
        const owner = randomUUID();
        await this.acquireAdmissionLock(lockId, owner, tier, purpose);
        let active = true;
        let renewing = false;
        const renewalTimer = setInterval(() => {
            if (!active || renewing) return;
            renewing = true;
            this.renewAdmissionLock(lockId, owner)
                .catch(() => undefined)
                .finally(() => {
                    renewing = false;
                });
        }, ADMISSION_LOCK_RENEW_MS);
        renewalTimer.unref?.();
        try {
            return await action(owner);
        } finally {
            active = false;
            clearInterval(renewalTimer);
            await this.repository.releaseAdmissionLock(lockId, owner).catch(() => undefined);
        }
    }

    async submit(domainId: string, uid: number, purpose: 'run' | 'submit', body: any, options?: SubmitOptions) {
        const request = parseSubmissionRequest(body);
        if (purpose !== 'run' && Object.hasOwn(request, 'input')) domain.fail('INPUT_ONLY_FOR_RUN', 400);
        const fingerprint = domain.digest({ purpose, ...request });
        const keyHash = domain.digest([domainId, uid, purpose, request.idempotencyKey]);
        const quotaUnitRef =
            typeof options?.quotaUnitRef === 'string' && options.quotaUnitRef ? options.quotaUnitRef : undefined;
        let operation = await this.repository.findOperationByKey(domainId, uid, purpose, keyHash);
        if (operation) {
            // Replaying a reservation that is not materialized yet still writes a
            // record and a job, so a revoked session must not reach it either.
            await this.recheckPendingReplay(operation, domainId, uid, purpose, options);
            return this.replaySubmitOperation(operation, domainId, uid, purpose, fingerprint, true);
        }
        // Cheap early refusal: a revoked session must not spend lock or revision
        // reads on a write it cannot authorize. The same check runs again, inside
        // the admission locks, immediately before the admission row is inserted.
        await this.recheckSession(domainId, uid, purpose, options);
        const revision = await this.authoring.revision(domainId, request.problemId, request.revisionId);
        const active = await this.authoring.activeRevision(domainId, request.problemId);
        if (!revision || revision.status !== 'published' || active?._id !== revision._id) {
            domain.fail('REVISION_CHANGED', 409);
        }
        if (!revision.manifest.runtimes.includes(request.runtimeId)) domain.fail('RUNTIME_NOT_ALLOWED', 400);
        const admissionCapabilities = await this.pipeline.capabilityMap(revision.certificate);
        if (!domain.certificateValidForRuntime(revision, request.runtimeId, admissionCapabilities)) {
            domain.fail('CAPABILITY_UNAVAILABLE', 503);
        }
        if (domain.digest(revision.manifest) !== revision.digest) domain.fail('REVISION_DIGEST_MISMATCH', 503);
        if (Buffer.byteLength(request.source) > revision.manifest.limits.maxSourceBytes) {
            domain.fail('SOURCE_TOO_LARGE', 413);
        }
        const execution = buildExecutionSpec(domain, revision.manifest, purpose, request.input);
        const custom = execution.runKind === 'custom';
        if (
            custom &&
            admissionCapabilities.get(`${revision.manifest.mode}:${request.runtimeId}`)?.customRunVerified !== true
        ) {
            domain.fail('CUSTOM_INPUT_NOT_CERTIFIED', 503);
        }
        let replayedInsideLock = false;
        if (!operation) {
            // Strict lock hierarchy: Tier-1 per-user lock -> Tier-2 global lock.
            // Same-user replays and USER_QUEUE_QUOTA_EXCEEDED never contend on admission:global.
            const userLockId = userAdmissionLockId(domainId, uid);
            await this.withNamedAdmissionLock(userLockId, 'user', purpose, async (userOwner) => {
                operation = await this.repository.findOperationByKey(domainId, uid, purpose, keyHash);
                if (operation) {
                    replayedInsideLock = true;
                    return;
                }
                const [userPending, userPendingOperations] =
                    await this.repository.userAdmissionQuotaSnapshot(domainId, uid);
                if (userPending + userPendingOperations >= Math.max(1, this.config.maxPendingPerUser || 10)) {
                    this.onAdmission?.({ outcome: 'user_quota_exceeded', purpose });
                    domain.fail('USER_QUEUE_QUOTA_EXCEEDED', 429);
                }
                await this.withNamedAdmissionLock(ADMISSION_LOCK_ID, 'global', purpose, async (globalOwner) => {
                    const [pending, pendingOperations] = await this.repository.globalAdmissionQuotaSnapshot();
                    if (pending + pendingOperations >= (this.config.maxPending || DEFAULT_MAX_PENDING)) {
                        this.onAdmission?.({ outcome: 'queue_overloaded', purpose });
                        domain.fail('QUEUE_OVERLOADED', 429);
                    }
                    const now = date();
                    const recordId = new ObjectId();
                    const record = {
                        _id: recordId,
                        domainId,
                        pid: request.problemId,
                        uid,
                        lang: request.runtimeId,
                        code: request.source,
                        status: STATUS.STATUS_WAITING,
                        score: 0,
                        time: 0,
                        memory: 0,
                        judgeTexts: [],
                        compilerTexts: [],
                        testCases: [],
                        judger: null,
                        judgeAt: null,
                        rejudged: false,
                        codenavi: {
                            contractVersion: CONTRACT_VERSION,
                            purpose,
                            mode: revision.manifest.mode,
                            runtimeId: request.runtimeId,
                            revisionId: revision._id,
                            revisionDigest: revision.digest,
                            ...(purpose === 'run' ? { runKind: custom ? 'custom' : 'samples' } : {}),
                            ...(custom
                                ? {
                                      customInput: execution.customInput,
                                      customInputDigest: domain.digest(execution.customInput),
                                  }
                                : {}),
                            lifecycle: 'queued',
                            generation: 1,
                            attemptId: randomUUID(),
                            sequence: 0,
                            retryCount: 0,
                            createdAt: now,
                            updatedAt: now,
                            requestFingerprint: fingerprint,
                        },
                    };
                    await this.assertAdmissionLockOwner(ADMISSION_LOCK_ID, globalOwner, purpose);
                    await this.assertAdmissionLockOwner(userLockId, userOwner, purpose);
                    // Authorization sits next to the write it authorizes: the session
                    // resolved at the HTTP edge may have been revoked while this
                    // request waited for the locks.
                    await this.recheckSession(domainId, uid, purpose, options);
                    const inserted = await this.repository.insertPendingOperation({
                        domainId,
                        uid,
                        purpose,
                        keyHash,
                        fingerprint,
                        recordId,
                        pendingRecord: record,
                        createdAt: now,
                        ...(quotaUnitRef ? { quotaUnitRef } : {}),
                    });
                    if (!inserted) {
                        // Another process raced the unique key between our lock read
                        // and insert. Adopt its reservation instead of replaying ours.
                        operation = await this.repository.findOperationByKey(domainId, uid, purpose, keyHash);
                        if (!operation) fail('SUBMISSION_RECOVERY_PENDING', 503);
                        replayedInsideLock = true;
                        return;
                    }
                    operation = await this.repository.findOperationByKey(domainId, uid, purpose, keyHash);
                    if (!operation) fail('SUBMISSION_RECOVERY_PENDING', 503);
                    this.onAdmission?.({ outcome: 'admitted', purpose });
                });
            });
        }
        if (!operation) fail('SUBMISSION_RECOVERY_PENDING', 503);
        // Adopted from a racing process outside our lock: if its reservation is
        // still unmaterialized, materializing it writes records and jobs, so the
        // revoked-session guard applies there too.
        if (replayedInsideLock) await this.recheckPendingReplay(operation, domainId, uid, purpose, options);
        return this.replaySubmitOperation(operation, domainId, uid, purpose, fingerprint, replayedInsideLock);
    }

    private async recheckPendingReplay(
        operation: any,
        domainId: string,
        uid: number,
        purpose: 'run' | 'submit',
        options?: SubmitOptions,
    ): Promise<void> {
        if (!operation?.readyAt) await this.recheckSession(domainId, uid, purpose, options);
    }

    private async replaySubmitOperation(
        operation: any,
        domainId: string,
        uid: number,
        purpose: 'run' | 'submit',
        fingerprint: string,
        isReplay: boolean,
    ) {
        if (operation.fingerprint !== fingerprint) {
            this.onAdmission?.({ outcome: 'conflict', purpose });
            fail('IDEMPOTENCY_CONFLICT', 409);
        }
        if (isReplay) this.onAdmission?.({ outcome: 'replayed', purpose });
        await this.replayReservation(operation);
        const record = await this.repository.findRecordForOperation(operation.recordId, domainId, uid);
        if (!record) fail('SUBMISSION_RECOVERY_PENDING', 503);
        return domain.publicRecord(record, true);
    }

    async materializeOperation(operation: any) {
        if (operation.pendingRecord) {
            await this.repository.insertPendingRecord(operation.recordId, operation.pendingRecord);
        }
        const record = await this.repository.findRecordById(operation.recordId);
        if (record?.codenavi.lifecycle === 'queued') await this.pipeline.enqueue(record);
        if (record && !operation.readyAt) {
            await this.repository.markOperationReady(operation._id);
        }
    }

    async getRecord(domainId: string, rid: string, uid: number, staff = false) {
        if (!ObjectId.isValid(rid)) domain.fail('RECORD_NOT_FOUND', 404);
        const record = await this.repository.findOwnedRecord(new ObjectId(rid), domainId);
        if (!record || (record.uid !== uid && !staff)) domain.fail('RECORD_NOT_FOUND', 404);
        return record;
    }

    async history(domainId: string, uid: number, problemId?: number, page = 1) {
        const { records, total } = await this.repository.findHistoryPage(
            domainId,
            uid,
            problemId,
            page,
            HISTORY_PAGE_SIZE,
        );
        return { items: records.map((r: any) => domain.publicRecord(r)), total, page, pageSize: HISTORY_PAGE_SIZE };
    }

    async cancel(domainId: string, rid: string, uid: number, staff = false) {
        const before = await this.getRecord(domainId, rid, uid, staff);
        const c = before.codenavi;
        if (domain.TERMINAL.includes(c.lifecycle)) return domain.publicRecord(before);
        const running = c.lifecycle !== 'queued';
        const record = await this.repository.cancelActiveRecord(domainId, before, running);
        if (record) {
            this.pipeline.abortAttempt(rid, c.attemptId);
            await this.pipeline.dequeueAttempts(before._id, c.generation);
            await this.audit.log(domainId, uid, 'submission.cancel', rid);
        }
        return domain.publicRecord(record || (await this.getRecord(domainId, rid, uid, staff)));
    }

    async rejudge(domainId: string, rid: string, actor: RejudgeActor, revisionId?: string) {
        const uid = resolveRejudgeActor(actor);
        const old = await this.getRecord(domainId, rid, uid, true);
        if (!domain.TERMINAL.includes(old.codenavi.lifecycle) || old.codenavi.cleanupPending) {
            domain.fail('ATTEMPT_STILL_ACTIVE', 409);
        }
        const revision = await this.authoring.revision(domainId, old.pid, revisionId || old.codenavi.revisionId);
        const rejudgeCapabilities = revision ? await this.pipeline.capabilityMap(revision.certificate) : new Map();
        if (
            !revision ||
            !domain.certificateValidForRuntime(revision, old.codenavi.runtimeId, rejudgeCapabilities) ||
            !revision.manifest.runtimes.includes(old.codenavi.runtimeId)
        ) {
            domain.fail('REVISION_UNAVAILABLE', 409);
        }
        if (domain.digest(revision.manifest) !== revision.digest) {
            domain.fail('REVISION_DIGEST_MISMATCH', 409);
        }
        const custom = old.codenavi.runKind === 'custom';
        if (
            custom &&
            (!domain.isCustomRun(old.codenavi) ||
                !Object.hasOwn(old.codenavi, 'customInput') ||
                domain.digest(old.codenavi.customInput) !== old.codenavi.customInputDigest)
        ) {
            domain.fail('CUSTOM_INPUT_DIGEST_MISMATCH', 409);
        }
        if (Buffer.byteLength(old.code) > revision.manifest.limits.maxSourceBytes) {
            domain.fail('SOURCE_TOO_LARGE', 413);
        }
        const execution = buildExecutionSpec(
            domain,
            revision.manifest,
            old.codenavi.purpose,
            custom ? old.codenavi.customInput : undefined,
        );
        if (
            custom &&
            rejudgeCapabilities.get(`${revision.manifest.mode}:${old.codenavi.runtimeId}`)?.customRunVerified !== true
        ) {
            domain.fail('CUSTOM_INPUT_NOT_CERTIFIED', 503);
        }
        await this.repository.archiveRecordSnapshot(old);
        const updated = await this.repository.resetRecordForRejudge(old, revision, execution, custom);
        if (!updated) domain.fail('ATTEMPT_CONFLICT', 409);
        await this.pipeline.enqueue(updated);
        await this.audit.log(domainId, uid, 'submission.rejudge', rid);
        return domain.publicRecord(updated);
    }
}
