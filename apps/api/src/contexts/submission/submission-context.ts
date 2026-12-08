import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { createRequire } from 'node:module';
import { CONTRACT_VERSION, parseSubmissionRequest } from '@codenavi/contracts';
import { STATUS } from '../../domain/constants.ts';
import { ObjectId, type CollectionLike, type Store } from '../../platform/store.ts';
import type { AuditPort, AuthoringPort, PipelinePort } from '../../platform/ports.ts';
import { buildExecutionSpec } from '../../platform/execution-spec.ts';
import { ignoringDuplicateKey, queueId } from '../../platform/grading-ids.ts';

const require = createRequire(import.meta.url);
const domain = require('../../domain/validation.cjs');

const date = () => new Date();
const ADMISSION_LOCK_ID = 'admission:global';
const ADMISSION_LOCK_LEASE_MS = 10000;
const ADMISSION_LOCK_WAIT_MS = 15000;
const ADMISSION_LOCK_RENEW_MS = 2000;
const DEFAULT_MAX_PENDING = 1000;
const HISTORY_PAGE_SIZE = 20;

export interface SubmissionConfig {
    maxPending?: number;
    maxPendingPerUser?: number;
}

export interface SubmissionDeps {
    authoring: AuthoringPort;
    pipeline: PipelinePort;
    audit: AuditPort;
    config: SubmissionConfig;
    /**
     * Replay seam. Materializing a reservation is the step that becomes a
     * remote call once submission and judging are separate processes, so the
     * composition root owns it; the default keeps the context self-contained.
     */
    replayReservation?: (operation: any) => Promise<any>;
}

/**
 * Submission context. Owns the learner-visible grading state: `records`,
 * `record.histories` and the idempotency ledger `codenavi.operations`, plus the
 * global admission lock that makes reservation race-free across processes.
 *
 * Idempotency contract: a retry with the same `(domainId, uid, purpose,
 * idempotencyKey)` and the same request fingerprint replays the original record
 * instead of creating a second one; a different fingerprint is rejected.
 */
export class SubmissionContext {
    public readonly records: CollectionLike<any>;
    public readonly histories: CollectionLike<any>;
    public readonly operations: CollectionLike<any>;
    public readonly admissionLocks: CollectionLike<any>;

    private readonly authoring: AuthoringPort;
    private readonly pipeline: PipelinePort;
    private readonly audit: AuditPort;
    private readonly config: SubmissionConfig;
    public replayReservation: (operation: any) => Promise<any>;

    constructor(store: Store, deps: SubmissionDeps) {
        this.authoring = deps.authoring;
        this.pipeline = deps.pipeline;
        this.audit = deps.audit;
        this.config = deps.config;
        this.replayReservation = deps.replayReservation ?? ((operation) => this.materializeOperation(operation));
        this.records = store.collection('records');
        this.histories = store.collection('record.histories');
        this.operations = store.collection('codenavi.operations');
        this.admissionLocks = store.collection('codenavi.admission.locks');
    }

    async createIndexes() {
        await Promise.all([
            this.operations.createIndex({ domainId: 1, uid: 1, purpose: 1, keyHash: 1 }, { unique: true }),
            this.operations.createIndex({ readyAt: 1, createdAt: 1 }),
            this.admissionLocks.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
            this.records.createIndex({ domainId: 1, uid: 1, 'codenavi.createdAt': -1 }),
            this.records.createIndex({ 'codenavi.lifecycle': 1, 'codenavi.leaseUntil': 1 }),
            this.records.createIndex({ domainId: 1, 'codenavi.purpose': 1, pid: 1, 'codenavi.createdAt': 1 }),
            this.records.createIndex({
                domainId: 1,
                'codenavi.purpose': 1,
                'codenavi.lifecycle': 1,
                'codenavi.createdAt': 1,
                _id: 1,
            }),
        ]);
    }

    private async acquireAdmissionLock(owner: string): Promise<void> {
        const lockId = ADMISSION_LOCK_ID;
        const deadline = Date.now() + ADMISSION_LOCK_WAIT_MS;
        for (;;) {
            const expiresAt = new Date(Date.now() + ADMISSION_LOCK_LEASE_MS);
            try {
                await this.admissionLocks.insertOne({ _id: lockId, owner, expiresAt, createdAt: date() });
                return;
            } catch (error: any) {
                if (error?.code !== 11000) throw error;
            }
            const claimed = await this.admissionLocks.findOneAndUpdate(
                { _id: lockId, expiresAt: { $lte: date() } },
                { $set: { owner, expiresAt, updatedAt: date() } },
                { returnDocument: 'after' },
            );
            if (claimed?.owner === owner) return;
            if (Date.now() >= deadline) domain.fail('ADMISSION_LOCK_TIMEOUT', 503);
            await delay(5);
        }
    }

    private async assertAdmissionLockOwner(owner: string) {
        const owned = await this.admissionLocks.findOne({ _id: ADMISSION_LOCK_ID, owner, expiresAt: { $gt: date() } });
        if (!owned) domain.fail('ADMISSION_LOCK_LOST', 503);
    }

    private async renewAdmissionLock(owner: string) {
        await this.admissionLocks.updateOne(
            { _id: ADMISSION_LOCK_ID, owner },
            { $set: { expiresAt: new Date(Date.now() + ADMISSION_LOCK_LEASE_MS), updatedAt: date() } },
        );
    }

    private async withAdmissionLock<T>(action: (owner: string) => Promise<T>): Promise<T> {
        const owner = randomUUID();
        await this.acquireAdmissionLock(owner);
        let active = true;
        let renewing = false;
        const renewalTimer = setInterval(() => {
            if (!active || renewing) return;
            renewing = true;
            this.renewAdmissionLock(owner)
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
            await this.admissionLocks.deleteOne({ _id: ADMISSION_LOCK_ID, owner }).catch(() => undefined);
        }
    }

    async submit(domainId: string, uid: number, purpose: 'run' | 'submit', body: any) {
        const request = parseSubmissionRequest(body);
        if (purpose !== 'run' && Object.hasOwn(request, 'input')) domain.fail('INPUT_ONLY_FOR_RUN', 400);
        const fingerprint = domain.digest({ purpose, ...request });
        const keyHash = domain.digest([domainId, uid, purpose, request.idempotencyKey]);
        let operation = await this.operations.findOne({ domainId, uid, purpose, keyHash });
        if (operation) {
            if (operation.fingerprint !== fingerprint) domain.fail('IDEMPOTENCY_CONFLICT', 409);
            await this.replayReservation(operation);
            const replay = await this.records.findOne({ _id: operation.recordId, domainId, uid });
            if (!replay) domain.fail('SUBMISSION_RECOVERY_PENDING', 503);
            return domain.publicRecord(replay, true);
        }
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
        if (!operation) {
            await this.withAdmissionLock(async (admissionOwner) => {
                operation = await this.operations.findOne({ domainId, uid, purpose, keyHash });
                if (operation) return;
                const activeFilter = { 'codenavi.lifecycle': { $in: domain.ACTIVE } };
                const pendingOperationFilter = { pendingRecord: { $exists: true } };
                const [pending, userPending, pendingOperations, userPendingOperations] = await Promise.all([
                    this.records.countDocuments(activeFilter),
                    this.records.countDocuments({ domainId, uid, ...activeFilter }),
                    this.operations.countDocuments(pendingOperationFilter),
                    this.operations.countDocuments({ domainId, uid, ...pendingOperationFilter }),
                ]);
                if (pending + pendingOperations >= (this.config.maxPending || DEFAULT_MAX_PENDING)) {
                    domain.fail('QUEUE_OVERLOADED', 429);
                }
                if (userPending + userPendingOperations >= Math.max(1, this.config.maxPendingPerUser || 10)) {
                    domain.fail('USER_QUEUE_QUOTA_EXCEEDED', 429);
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
                await this.assertAdmissionLockOwner(admissionOwner);
                try {
                    await this.operations.insertOne({
                        domainId,
                        uid,
                        purpose,
                        keyHash,
                        fingerprint,
                        recordId,
                        pendingRecord: record,
                        createdAt: now,
                    });
                } catch (error: any) {
                    if (error.code !== 11000) throw error;
                }
                operation = await this.operations.findOne({ domainId, uid, purpose, keyHash });
            });
            if (operation) await this.replayReservation(operation);
        }
        if (!operation) domain.fail('SUBMISSION_RECOVERY_PENDING', 503);
        if (operation.fingerprint !== fingerprint) domain.fail('IDEMPOTENCY_CONFLICT', 409);
        await this.replayReservation(operation);
        const record = await this.records.findOne({ _id: operation.recordId, domainId, uid });
        if (!record) domain.fail('SUBMISSION_RECOVERY_PENDING', 503);
        return domain.publicRecord(record, true);
    }

    async materializeOperation(operation: any) {
        if (operation.pendingRecord) {
            await ignoringDuplicateKey(() => this.records.updateOne(
                { _id: operation.recordId },
                { $setOnInsert: operation.pendingRecord },
                { upsert: true },
            ));
        }
        const record = await this.records.findOne({ _id: operation.recordId });
        if (record?.codenavi.lifecycle === 'queued') await this.pipeline.enqueue(record);
        if (record && !operation.readyAt) {
            await this.operations.updateOne(
                { _id: operation._id },
                { $set: { readyAt: date() }, $unset: { pendingRecord: '' } },
            );
        }
    }

    async getRecord(domainId: string, rid: string, uid: number, staff = false) {
        if (!ObjectId.isValid(rid)) domain.fail('RECORD_NOT_FOUND', 404);
        const record = await this.records.findOne({
            _id: new ObjectId(rid),
            domainId,
            codenavi: { $exists: true },
        });
        if (!record || (record.uid !== uid && !staff)) domain.fail('RECORD_NOT_FOUND', 404);
        return record;
    }

    async history(domainId: string, uid: number, problemId?: number, page = 1) {
        const query = {
            domainId,
            uid,
            codenavi: { $exists: true },
            ...(problemId ? { pid: problemId } : {}),
        };
        const [records, total] = await Promise.all([
            this.records.find(query).sort({ _id: -1 }).skip((page - 1) * HISTORY_PAGE_SIZE).limit(HISTORY_PAGE_SIZE).toArray(),
            this.records.countDocuments(query),
        ]);
        return { items: records.map((r: any) => domain.publicRecord(r)), total, page, pageSize: HISTORY_PAGE_SIZE };
    }

    async cancel(domainId: string, rid: string, uid: number, staff = false) {
        const before = await this.getRecord(domainId, rid, uid, staff);
        const c = before.codenavi;
        if (domain.TERMINAL.includes(c.lifecycle)) return domain.publicRecord(before);
        const running = c.lifecycle !== 'queued';
        const record = await this.records.findOneAndUpdate(
            {
                _id: before._id,
                domainId,
                'codenavi.generation': c.generation,
                'codenavi.lifecycle': { $in: domain.ACTIVE },
            },
            {
                $set: {
                    status: STATUS.STATUS_CANCELED,
                    score: 0,
                    'codenavi.lifecycle': 'canceled',
                    'codenavi.updatedAt': date(),
                    'codenavi.cleanupPending': running,
                    'codenavi.cleanupAttemptId': c.attemptId,
                },
                $inc: { 'codenavi.generation': 1, 'codenavi.sequence': 1 },
                $unset: { 'codenavi.leaseHash': '', 'codenavi.leaseUntil': '' },
            },
            { returnDocument: 'after' },
        );
        if (record) {
            this.pipeline.abortAttempt(rid, c.attemptId);
            await this.pipeline.dequeueAttempts(before._id, c.generation);
            await this.audit.log(domainId, uid, 'submission.cancel', rid);
        }
        return domain.publicRecord(record || (await this.getRecord(domainId, rid, uid, staff)));
    }

    async rejudge(domainId: string, rid: string, uid: number, revisionId?: string) {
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
        await this.histories.updateOne(
            { rid: old._id, 'codenavi.generation': old.codenavi.generation },
            { $setOnInsert: { ...old, _id: queueId(old._id, old.codenavi.generation), rid: old._id } },
            { upsert: true },
        );
        const updated = await this.records.findOneAndUpdate(
            {
                _id: old._id,
                'codenavi.generation': old.codenavi.generation,
                'codenavi.lifecycle': old.codenavi.lifecycle,
            },
            {
                $set: {
                    status: STATUS.STATUS_WAITING,
                    score: 0,
                    time: 0,
                    memory: 0,
                    judgeAt: null,
                    rejudged: true,
                    'codenavi.lifecycle': 'queued',
                    'codenavi.attemptId': randomUUID(),
                    'codenavi.retryCount': 0,
                    'codenavi.revisionId': revision._id,
                    'codenavi.revisionDigest': revision.digest,
                    ...(old.codenavi.purpose === 'run'
                        ? { 'codenavi.runKind': custom ? 'custom' : 'samples' }
                        : {}),
                    ...(custom
                        ? {
                              'codenavi.customInput': execution.customInput,
                              'codenavi.customInputDigest': domain.digest(execution.customInput),
                          }
                        : {}),
                    'codenavi.mode': revision.manifest.mode,
                    'codenavi.updatedAt': date(),
                },
                $inc: { 'codenavi.generation': 1, 'codenavi.sequence': 1 },
                $unset: {
                    'codenavi.verdict': '',
                    'codenavi.reasonCode': '',
                    'codenavi.preview': '',
                    'codenavi.systemDesignPreview': '',
                    'codenavi.designPatternPreview': '',
                    'codenavi.stars': '',
                    'codenavi.monthlyCostUsd': '',
                    'codenavi.executionStatus': '',
                    'codenavi.runOutput': '',
                    ...(!custom ? { 'codenavi.customInput': '', 'codenavi.customInputDigest': '' } : {}),
                    ...(old.codenavi.purpose !== 'run' ? { 'codenavi.runKind': '' } : {}),
                },
            },
            { returnDocument: 'after' },
        );
        if (!updated) domain.fail('ATTEMPT_CONFLICT', 409);
        await this.pipeline.enqueue(updated);
        await this.audit.log(domainId, uid, 'submission.rejudge', rid);
        return domain.publicRecord(updated);
    }
}
