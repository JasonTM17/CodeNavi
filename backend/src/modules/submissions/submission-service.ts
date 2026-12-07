import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { CONTRACT_VERSION, parseSubmissionRequest } from '@codenavi/contracts';
import { STATUS } from '../../domain/constants.ts';
import { ObjectId, type CollectionLike } from '../../repositories/store.ts';
import type { Executor } from '../judges/executor-types.ts';
import { controllerKey, queueId } from '../judging/fencing.ts';

const require = createRequire(import.meta.url);
const domain = require('../../domain/validation.cjs');

const date = () => new Date();

/** Narrow orchestration/problem ports used by submission admission. */
export interface SubmissionServiceDeps {
    config: { maxPending?: number };
    operations: CollectionLike<any>;
    records: CollectionLike<any>;
    queue: CollectionLike<any>;
    histories: CollectionLike<any>;
    capabilities: Map<string, Executor>;
    controllers: Map<string, AbortController>;
    revision(domainId: string, problemId: number, revisionId: string): Promise<any>;
    activeRevision(domainId: string, problemId: number): Promise<any>;
    execution(manifest: any, purpose: string, input?: any): any;
    materializeOperation(operation: any): Promise<void>;
    enqueue(record: any): Promise<void>;
    log(domainId: string, uid: number, action: string, subject: string): Promise<void>;
}

/**
 * Submission bounded context.
 *
 * Owns idempotent admission, record lookup/history, cancellation intent,
 * rejudge mutation, and learner progress projections. Physical queue draining
 * and worker recovery stay in JudgeOrchestrator behind narrow ports.
 */
export class SubmissionService {
    private readonly config: { maxPending?: number };
    private readonly operations: CollectionLike<any>;
    private readonly records: CollectionLike<any>;
    private readonly queue: CollectionLike<any>;
    private readonly histories: CollectionLike<any>;
    private readonly capabilities: Map<string, Executor>;
    private readonly controllers: Map<string, AbortController>;
    private readonly deps: SubmissionServiceDeps;

    constructor(deps: SubmissionServiceDeps) {
        this.deps = deps;
        this.config = deps.config;
        this.operations = deps.operations;
        this.records = deps.records;
        this.queue = deps.queue;
        this.histories = deps.histories;
        this.capabilities = deps.capabilities;
        this.controllers = deps.controllers;
    }

    private async revision(domainId: string, problemId: number, revisionId: string) {
        return this.deps.revision(domainId, problemId, revisionId);
    }

    private async activeRevision(domainId: string, problemId: number) {
        return this.deps.activeRevision(domainId, problemId);
    }

    private execution(manifest: any, purpose: string, input?: any) {
        return this.deps.execution(manifest, purpose, input);
    }

    private async materializeOperation(operation: any) {
        return this.deps.materializeOperation(operation);
    }

    private async enqueue(record: any) {
        return this.deps.enqueue(record);
    }

    private async log(domainId: string, uid: number, action: string, subject: string) {
        return this.deps.log(domainId, uid, action, subject);
    }

    async submit(domainId: string, uid: number, purpose: 'run' | 'submit', body: any) {
        const request = parseSubmissionRequest(body);
        if (purpose !== 'run' && Object.hasOwn(request, 'input')) domain.fail('INPUT_ONLY_FOR_RUN', 400);
        const fingerprint = domain.digest({ purpose, ...request });
        const keyHash = domain.digest([domainId, uid, purpose, request.idempotencyKey]);
        let operation = await this.operations.findOne({ domainId, uid, purpose, keyHash });
        if (operation) {
            if (operation.fingerprint !== fingerprint) domain.fail('IDEMPOTENCY_CONFLICT', 409);
            await this.materializeOperation(operation);
            const replay = await this.records.findOne({ _id: operation.recordId, domainId, uid });
            if (!replay) domain.fail('SUBMISSION_RECOVERY_PENDING', 503);
            return domain.publicRecord(replay, true);
        }
        const revision = await this.revision(domainId, request.problemId, request.revisionId);
        const active = await this.activeRevision(domainId, request.problemId);
        if (!revision || revision.status !== 'published' || active?._id !== revision._id) {
            domain.fail('REVISION_CHANGED', 409);
        }
        if (!revision.manifest.runtimes.includes(request.runtimeId)) domain.fail('RUNTIME_NOT_ALLOWED', 400);
        if (!domain.certificateValidForRuntime(revision, request.runtimeId, this.capabilities)) {
            domain.fail('CAPABILITY_UNAVAILABLE', 503);
        }
        if (domain.digest(revision.manifest) !== revision.digest) domain.fail('REVISION_DIGEST_MISMATCH', 503);
        if (Buffer.byteLength(request.source) > revision.manifest.limits.maxSourceBytes) {
            domain.fail('SOURCE_TOO_LARGE', 413);
        }
        const execution = this.execution(revision.manifest, purpose, request.input);
        const custom = execution.runKind === 'custom';
        if (
            custom &&
            this.capabilities.get(`${revision.manifest.mode}:${request.runtimeId}`)?.customRunVerified !== true
        ) {
            domain.fail('CUSTOM_INPUT_NOT_CERTIFIED', 503);
        }
        if (!operation) {
            const pending = await this.records.countDocuments({
                'codenavi.lifecycle': { $in: domain.ACTIVE },
            });
            if (pending >= (this.config.maxPending || 1000)) domain.fail('QUEUE_OVERLOADED', 429);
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
        }
        if (operation.fingerprint !== fingerprint) domain.fail('IDEMPOTENCY_CONFLICT', 409);
        await this.materializeOperation(operation);
        const record = await this.records.findOne({ _id: operation.recordId, domainId, uid });
        if (!record) domain.fail('SUBMISSION_RECOVERY_PENDING', 503);
        return domain.publicRecord(record, true);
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
            this.records.find(query).sort({ _id: -1 }).skip((page - 1) * 20).limit(20).toArray(),
            this.records.countDocuments(query),
        ]);
        return { items: records.map((r: any) => domain.publicRecord(r)), total, page, pageSize: 20 };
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
            this.controllers.get(controllerKey(rid, c.attemptId))?.abort();
            await this.queue.deleteMany({ type: 'codenavi', rid: before._id, generation: c.generation });
            await this.log(domainId, uid, 'submission.cancel', rid);
        }
        return domain.publicRecord(record || (await this.getRecord(domainId, rid, uid, staff)));
    }

    async rejudge(domainId: string, rid: string, uid: number, revisionId?: string) {
        const old = await this.getRecord(domainId, rid, uid, true);
        if (!domain.TERMINAL.includes(old.codenavi.lifecycle) || old.codenavi.cleanupPending) {
            domain.fail('ATTEMPT_STILL_ACTIVE', 409);
        }
        const revision = await this.revision(domainId, old.pid, revisionId || old.codenavi.revisionId);
        if (
            !revision ||
            !domain.certificateValidForRuntime(revision, old.codenavi.runtimeId, this.capabilities) ||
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
        const execution = this.execution(
            revision.manifest,
            old.codenavi.purpose,
            custom ? old.codenavi.customInput : undefined,
        );
        if (
            custom &&
            this.capabilities.get(`${revision.manifest.mode}:${old.codenavi.runtimeId}`)?.customRunVerified !== true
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
        await this.enqueue(updated);
        await this.log(domainId, uid, 'submission.rejudge', rid);
        return domain.publicRecord(updated);
    }

    async progress(domainId: string, uid: number, problemId: number) {
        const query = { domainId, uid, pid: problemId, 'codenavi.purpose': 'submit' };
        if (
            await this.records.findOne(
                { ...query, 'codenavi.lifecycle': 'finished', 'codenavi.verdict': 'AC' },
                { projection: { _id: 1 } },
            )
        ) {
            return 'solved';
        }
        return (await this.records.findOne(query, { projection: { _id: 1 } })) ? 'attempted' : 'unattempted';
    }

    async bestStars(domainId: string, uid: number, problemId: number) {
        if (!uid) return 0;
        const rows = await this.records
            .find({
                domainId,
                uid,
                pid: problemId,
                'codenavi.purpose': 'submit',
                'codenavi.lifecycle': 'finished',
                'codenavi.verdict': 'AC',
            })
            .project({ 'codenavi.stars': 1 })
            .sort({ 'codenavi.stars': -1 })
            .limit(100)
            .toArray();
        let best = 0;
        for (const row of rows) {
            const s = row?.codenavi?.stars;
            if (Number.isSafeInteger(s) && s > best && s <= 3) best = s;
        }
        return best;
    }

}
