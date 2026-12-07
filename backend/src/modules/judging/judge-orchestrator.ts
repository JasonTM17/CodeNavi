import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import {
    CONTRACT_VERSION,
    ContractError,
    sanitizeDesignPatternPreview,
    sanitizeSystemDesignPreview,
} from '@codenavi/contracts';
import { STATUS } from '../../domain/constants.ts';
import { ObjectId, type CollectionLike } from '../../repositories/store.ts';
import type { Executor } from '../judges/executor-types.ts';
import { controllerKey, nativeStatus, queueId } from './fencing.ts';

const require = createRequire(import.meta.url);
const domain = require('../../domain/validation.cjs');

const date = () => new Date();

export interface JudgeOrchestratorConfig {
    worker?: boolean;
    concurrency?: number;
    leaseMs?: number;
}

/** Narrow read/contract ports used by the judge orchestrator. */
export interface JudgeOrchestratorDeps {
    config: JudgeOrchestratorConfig;
    operations: CollectionLike<any>;
    records: CollectionLike<any>;
    queue: CollectionLike<any>;
    histories: CollectionLike<any>;
    capabilities: Map<string, Executor>;
    controllers: Map<string, AbortController>;
    revision(domainId: string, problemId: number, revisionId: string): Promise<any>;
    execution(manifest: any, purpose: string, input?: any): any;
}

/**
 * Distributed judge orchestration bounded context.
 *
 * Owns queue draining, attempt leasing/fencing, worker recovery, cancellation
 * control hooks, execution finalization, and retry reconciliation. It does not
 * own HTTP admission, problem authoring, contest scoring, or persistence
 * schema creation.
 */
export class JudgeOrchestrator {
    private readonly config: JudgeOrchestratorConfig;
    private readonly operations: CollectionLike<any>;
    private readonly records: CollectionLike<any>;
    private readonly queue: CollectionLike<any>;
    private readonly histories: CollectionLike<any>;
    private readonly capabilities: Map<string, Executor>;
    private readonly controllers: Map<string, AbortController>;
    private readonly deps: JudgeOrchestratorDeps;
    private readonly leaseMs: number;
    private reconcileRunning = false;
    private drainTimer: ReturnType<typeof setTimeout> | null = null;
    private reconcileInterval: ReturnType<typeof setInterval> | null = null;
    private activeWorkers = new Set<Promise<void>>();
    private destroyed = false;

    constructor(deps: JudgeOrchestratorDeps) {
        this.deps = deps;
        this.config = deps.config;
        this.operations = deps.operations;
        this.records = deps.records;
        this.queue = deps.queue;
        this.histories = deps.histories;
        this.capabilities = deps.capabilities;
        this.controllers = deps.controllers;
        this.leaseMs = Math.max(10000, Math.min(120000, deps.config.leaseMs || 30000));
    }

    async start() {
        if (!this.config.worker) return;
        this.reconcileInterval = setInterval(() => {
            this.reconcile().catch(() => {
                /* next tick retries */
            });
        }, 5000);
        this.reconcileInterval.unref?.();
        await this.reconcile();
        this.scheduleDrain();
    }

    async destroy() {
        this.destroyed = true;
        if (this.drainTimer) {
            clearTimeout(this.drainTimer);
            this.drainTimer = null;
        }
        if (this.reconcileInterval) {
            clearInterval(this.reconcileInterval);
            this.reconcileInterval = null;
        }
        for (const controller of this.controllers.values()) controller.abort();
        await Promise.allSettled([...this.activeWorkers]);
    }

    private scheduleDrain() {
        if (!this.config.worker || this.destroyed || this.drainTimer) return;
        this.drainTimer = setTimeout(() => {
            this.drainTimer = null;
            this.drainQueue().catch(() => {
                /* next reconcile retries */
            });
        }, 5);
        this.drainTimer.unref?.();
    }

    async drainQueue() {
        if (!this.config.worker || this.destroyed) return;
        const maxConcurrency = Math.max(1, Math.min(8, this.config.concurrency || 1));
        while (!this.destroyed && this.activeWorkers.size < maxConcurrency) {
            const task = await this.queue.findOneAndUpdate(
                { type: 'codenavi', status: 'pending' },
                { $set: { status: 'claimed', claimedAt: date() } },
                { returnDocument: 'after' },
            );
            if (!task) break;
            const work = (async () => {
                try {
                    await this.executeTask(task);
                } finally {
                    await this.queue.deleteOne({ _id: task._id, status: 'claimed' }).catch(() => {});
                }
            })();
            this.activeWorkers.add(work);
            work.finally(() => {
                this.activeWorkers.delete(work);
                if (!this.destroyed) this.scheduleDrain();
            });
        }
    }

    private async revision(domainId: string, problemId: number, revisionId: string) {
        return this.deps.revision(domainId, problemId, revisionId);
    }

    private execution(manifest: any, purpose: string, input?: any) {
        return this.deps.execution(manifest, purpose, input);
    }

    async materializeOperation(operation: any) {
        if (operation.pendingRecord) {
            await this.records.updateOne(
                { _id: operation.recordId },
                { $setOnInsert: operation.pendingRecord },
                { upsert: true },
            );
        }
        const record = await this.records.findOne({ _id: operation.recordId });
        if (record?.codenavi.lifecycle === 'queued') await this.enqueue(record);
        if (record && !operation.readyAt) {
            await this.operations.updateOne(
                { _id: operation._id },
                { $set: { readyAt: date() }, $unset: { pendingRecord: '' } },
            );
        }
    }

    async enqueue(record: any) {
        const c = record.codenavi;
        const id = queueId(record._id, c.generation);
        await this.queue.updateOne(
            { _id: id },
            {
                $setOnInsert: {
                    _id: id,
                    type: 'codenavi',
                    status: 'pending',
                    rid: record._id,
                    domainId: record.domainId,
                    generation: c.generation,
                    priority: c.purpose === 'run' ? -20 : 0,
                    createdAt: date(),
                },
            },
            { upsert: true },
        );
        this.scheduleDrain();
    }

    async executeTask(task: any) {
        const leaseToken = domain.newLease();
        const now = date();
        const record = await this.records.findOneAndUpdate(
            domain.claimFilter(task.rid, task.domainId, task.generation, now),
            {
                $set: {
                    'codenavi.lifecycle': 'preparing',
                    'codenavi.leaseHash': domain.tokenHash(leaseToken),
                    'codenavi.leaseUntil': new Date(+now + this.leaseMs),
                    'codenavi.updatedAt': now,
                    status: STATUS.STATUS_FETCHED,
                },
                $inc: { 'codenavi.sequence': 1, 'codenavi.retryCount': 1 },
            },
            { returnDocument: 'after' },
        );
        if (!record) return;
        const c = record.codenavi;
        const identity = {
            recordId: record._id,
            domainId: record.domainId,
            attemptId: c.attemptId,
            generation: c.generation,
            leaseToken,
        };
        const controller = new AbortController();
        this.controllers.set(controllerKey(record._id, c.attemptId), controller);
        let cleanupConfirmed = true;
        const heartbeat = setInterval(async () => {
            try {
                const result = await this.records.updateOne(
                    {
                        _id: record._id,
                        domainId: record.domainId,
                        'codenavi.generation': c.generation,
                        'codenavi.attemptId': c.attemptId,
                        'codenavi.leaseHash': domain.tokenHash(leaseToken),
                        'codenavi.leaseUntil': { $gt: date() },
                        'codenavi.lifecycle': { $in: domain.ACTIVE },
                    },
                    { $set: { 'codenavi.leaseUntil': new Date(Date.now() + this.leaseMs) } },
                );
                if (!result.matchedCount) controller.abort();
            } catch {
                controller.abort();
            }
        }, Math.min(2000, this.leaseMs / 3));
        heartbeat.unref?.();
        try {
            const revision = await this.revision(record.domainId, record.pid, c.revisionId);
            if (!revision || domain.digest(revision.manifest) !== c.revisionDigest) {
                domain.fail('REVISION_DIGEST_MISMATCH', 500);
            }
            if (revision.manifest.mode !== c.mode || !revision.manifest.runtimes.includes(c.runtimeId)) {
                domain.fail('REVISION_CONTEXT_MISMATCH', 500);
            }
            const executor = this.capabilities.get(`${c.mode}:${c.runtimeId}`);
            if (!executor?.verified || !executor.cancellationSafe) {
                domain.fail('CAPABILITY_UNAVAILABLE', 503);
            }
            const custom = c.runKind === 'custom';
            if (
                custom &&
                (!domain.isCustomRun(c) ||
                    !Object.hasOwn(c, 'customInput') ||
                    domain.digest(c.customInput) !== c.customInputDigest)
            ) {
                domain.fail('CUSTOM_INPUT_DIGEST_MISMATCH', 500);
            }
            if (custom && executor.customRunVerified !== true) {
                domain.fail('CUSTOM_INPUT_NOT_CERTIFIED', 503);
            }
            const execution = this.execution(revision.manifest, c.purpose, custom ? c.customInput : undefined);
            if (custom && domain.digest(execution.customInput) !== c.customInputDigest) {
                domain.fail('CUSTOM_INPUT_DIGEST_MISMATCH', 500);
            }
            const job = {
                contractVersion: CONTRACT_VERSION,
                ...identity,
                recordId: String(record._id),
                revisionId: c.revisionId,
                sequence: c.sequence,
                source: record.code,
                mode: c.mode,
                runtimeId: c.runtimeId,
                purpose: c.purpose,
                execution,
            };
            const running = await this.records.updateOne(
                domain.fenceFilter(identity, date(), c.sequence + 1),
                {
                    $set: {
                        'codenavi.lifecycle': 'running',
                        'codenavi.sequence': c.sequence + 1,
                        'codenavi.updatedAt': date(),
                        status: STATUS.STATUS_JUDGING,
                    },
                },
            );
            if (!running.modifiedCount) return;
            const result = await executor.execute(job, controller.signal);
            if (!controller.signal.aborted) await this.finalize(identity, c.sequence + 2, result);
        } catch (error: any) {
            if (error?.cleanupPending === true) {
                cleanupConfirmed = false;
                await this.records.updateOne(
                    {
                        _id: record._id,
                        domainId: record.domainId,
                        'codenavi.attemptId': c.attemptId,
                    },
                    { $set: { 'codenavi.cleanupPending': true, 'codenavi.cleanupAttemptId': c.attemptId } },
                );
            }
            if (!controller.signal.aborted) {
                await this.finalize(identity, c.sequence + 2, {
                    verdict: 'SE',
                    reasonCode: !cleanupConfirmed
                        ? 'WORKER_CLEANUP_UNCONFIRMED'
                        : error instanceof domain.CodeNaviError
                          ? error.code
                          : 'WORKER_FAILURE',
                    ...(domain.isCustomRun(c) ? { executionStatus: 'failed' } : {}),
                });
            }
        } finally {
            clearInterval(heartbeat);
            this.controllers.delete(controllerKey(record._id, c.attemptId));
            if (cleanupConfirmed) {
                await this.records.updateOne(
                    { _id: record._id, 'codenavi.cleanupAttemptId': c.attemptId },
                    {
                        $set: { 'codenavi.cleanupPending': false },
                        $unset: { 'codenavi.cleanupAttemptId': '' },
                    },
                );
            }
        }
    }

    async finalize(identity: any, sequence: number, raw: any) {
        const record = await this.records.findOne(domain.fenceFilter(identity, date(), sequence));
        if (!record) return false;
        const custom = domain.isCustomRun(record.codenavi);
        const result = custom ? domain.sanitizeCustomRunResult(raw, record.codenavi) : domain.sanitizeResult(raw);
        let preview: any = null;
        let systemDesignPreview: any = null;
        let designPatternPreview: any = null;
        let stars: number | undefined;
        let monthlyCostUsd: number | undefined;
        const purpose = record.codenavi.purpose;
        const mode = record.codenavi.mode;
        if (!custom && raw.publicFeedback) {
            if (purpose === 'run' && mode === 'sql_query') {
                const revision = await this.revision(record.domainId, record.pid, record.codenavi.revisionId);
                if (revision && domain.digest(revision.manifest) === record.codenavi.revisionDigest) {
                    preview = domain.publicSqlRunPreview(
                        raw.publicFeedback,
                        revision.manifest,
                        record.codenavi.runtimeId,
                        'run',
                    );
                }
            }
        }
        if (!custom && mode === 'system_design' && raw.systemDesignPreview !== undefined) {
            try {
                systemDesignPreview = sanitizeSystemDesignPreview(raw.systemDesignPreview, purpose);
            } catch (err) {
                if (err instanceof ContractError) domain.fail('INVALID_WORKER_RESULT', 500);
                throw err;
            }
        }
        if (!custom && mode === 'design_pattern' && raw.designPatternPreview !== undefined) {
            try {
                designPatternPreview = sanitizeDesignPatternPreview(raw.designPatternPreview, purpose);
            } catch (err) {
                if (err instanceof ContractError) domain.fail('INVALID_WORKER_RESULT', 500);
                throw err;
            }
        }
        if (!custom && purpose === 'submit' && mode === 'system_design' && result.verdict === 'AC') {
            const rawStars =
                Object.hasOwn(raw, 'stars') && raw.stars !== undefined
                    ? raw.stars
                    : systemDesignPreview?.stars;
            if (rawStars !== undefined) {
                if (!Number.isSafeInteger(rawStars) || rawStars < 1 || rawStars > 3) {
                    domain.fail('INVALID_WORKER_RESULT', 500);
                }
                stars = rawStars;
            }
            const rawCost =
                Object.hasOwn(raw, 'monthlyCostUsd') && raw.monthlyCostUsd !== undefined
                    ? raw.monthlyCostUsd
                    : systemDesignPreview?.monthlyCostUsd;
            if (rawCost !== undefined) {
                if (typeof rawCost !== 'number' || !Number.isFinite(rawCost) || rawCost < 0) {
                    domain.fail('INVALID_WORKER_RESULT', 500);
                }
                monthlyCostUsd = rawCost;
            }
        }
        const accepted = await this.records.findOneAndUpdate(
            domain.fenceFilter(identity, date(), sequence),
            {
                $set: {
                    status:
                        custom && result.verdict === null
                            ? STATUS.STATUS_IGNORED
                            : nativeStatus[result.verdict],
                    score: purpose === 'submit' && result.verdict === 'AC' ? 100 : 0,
                    time: result.timeMs,
                    memory: result.memoryKiB,
                    judgeAt: date(),
                    'codenavi.lifecycle': 'finished',
                    'codenavi.verdict': result.verdict,
                    'codenavi.reasonCode': result.reasonCode,
                    'codenavi.sequence': sequence,
                    'codenavi.updatedAt': date(),
                    ...(custom ? { 'codenavi.executionStatus': result.executionStatus } : {}),
                    ...(custom && result.runOutput ? { 'codenavi.runOutput': result.runOutput } : {}),
                    ...(preview ? { 'codenavi.preview': preview } : {}),
                    ...(systemDesignPreview ? { 'codenavi.systemDesignPreview': systemDesignPreview } : {}),
                    ...(designPatternPreview ? { 'codenavi.designPatternPreview': designPatternPreview } : {}),
                    ...(stars !== undefined ? { 'codenavi.stars': stars } : {}),
                    ...(monthlyCostUsd !== undefined ? { 'codenavi.monthlyCostUsd': monthlyCostUsd } : {}),
                },
                $unset: {
                    'codenavi.leaseHash': '',
                    'codenavi.leaseUntil': '',
                    ...(!preview ? { 'codenavi.preview': '' } : {}),
                    ...(!systemDesignPreview ? { 'codenavi.systemDesignPreview': '' } : {}),
                    ...(!designPatternPreview ? { 'codenavi.designPatternPreview': '' } : {}),
                    ...(stars === undefined ? { 'codenavi.stars': '' } : {}),
                    ...(monthlyCostUsd === undefined ? { 'codenavi.monthlyCostUsd': '' } : {}),
                    ...(!custom ? { 'codenavi.executionStatus': '' } : {}),
                    ...(!custom || !result.runOutput ? { 'codenavi.runOutput': '' } : {}),
                },
            },
            { returnDocument: 'after' },
        );
        return !!accepted;
    }


    async reconcile() {
        if (this.reconcileRunning) return;
        this.reconcileRunning = true;
        try {
            const reservations = await this.operations
                .find({ readyAt: { $exists: false } })
                .limit(100)
                .toArray();
            for (const operation of reservations) await this.materializeOperation(operation);
            const expired = await this.records
                .find({
                    'codenavi.lifecycle': { $in: domain.ACTIVE.filter((s: string) => s !== 'queued') },
                    'codenavi.leaseUntil': { $lte: date() },
                })
                .limit(100)
                .toArray();
            for (const old of expired) {
                const c = old.codenavi;
                const exhausted = c.retryCount >= 3;
                const record = await this.records.findOneAndUpdate(
                    {
                        _id: old._id,
                        'codenavi.generation': c.generation,
                        'codenavi.leaseUntil': { $lte: date() },
                        'codenavi.lifecycle': { $in: domain.ACTIVE },
                    },
                    {
                        $set: {
                            status: exhausted ? STATUS.STATUS_SYSTEM_ERROR : STATUS.STATUS_WAITING,
                            'codenavi.lifecycle': exhausted ? 'finished' : 'queued',
                            'codenavi.attemptId': randomUUID(),
                            'codenavi.updatedAt': date(),
                            ...(exhausted ? { 'codenavi.verdict': 'SE', 'codenavi.reasonCode': 'WORKER_LOST' } : {}),
                            ...(exhausted && domain.isCustomRun(c)
                                ? { 'codenavi.executionStatus': 'failed' }
                                : {}),
                        },
                        $inc: { 'codenavi.generation': 1, 'codenavi.sequence': 1 },
                        $unset: {
                            'codenavi.leaseHash': '',
                            'codenavi.leaseUntil': '',
                            'codenavi.runOutput': '',
                            ...(!exhausted || !domain.isCustomRun(c)
                                ? { 'codenavi.executionStatus': '' }
                                : {}),
                        },
                    },
                    { returnDocument: 'after' },
                );
                this.controllers.get(controllerKey(old._id, c.attemptId))?.abort();
                if (record && !exhausted) await this.enqueue(record);
            }
            const queued = await this.records.find({ 'codenavi.lifecycle': 'queued' }).limit(100).toArray();
            for (const record of queued) await this.enqueue(record);
        } finally {
            this.reconcileRunning = false;
        }
    }}
