import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { CONTRACT_VERSION, ContractError, sanitizeDesignPatternPreview, sanitizeSystemDesignPreview } from '@codenavi/contracts';
import { STATUS } from '../../domain/constants.ts';
import type { CollectionLike, Store } from '../../platform/store.ts';
import type { AuthoringPort, Executor } from '../../platform/ports.ts';
import { buildExecutionSpec } from '../../platform/execution-spec.ts';
import { controllerKey, ignoringDuplicateKey, queueId } from '../../platform/grading-ids.ts';

const require = createRequire(import.meta.url);
const domain = require('../../domain/validation.cjs');

const date = () => new Date();
const CAPABILITY_LEASE_MS = 10000;
const CAPABILITY_RENEW_MS = 2000;
const RECONCILE_INTERVAL_MS = 5000;
/**
 * An idle worker re-checks the queue on this cadence. Cross-process enqueue has no
 * in-process signal to wake on, so this bound — not the reconcile sweep — is what
 * decides how long accepted work waits for a free judging slot.
 */
const IDLE_DRAIN_MS = 500;
const DRAIN_TICK_MS = 5;
const MAX_DRAIN_CONCURRENCY = 8;
const RECONCILE_PAGE = 100;
const MAX_RETRIES_BEFORE_SYSTEM_ERROR = 3;

const nativeStatus: Record<string, number> = {
    AC: STATUS.STATUS_ACCEPTED,
    WA: STATUS.STATUS_WRONG_ANSWER,
    CE: STATUS.STATUS_COMPILE_ERROR,
    RE: STATUS.STATUS_RUNTIME_ERROR,
    TLE: STATUS.STATUS_TIME_LIMIT_EXCEEDED,
    MLE: STATUS.STATUS_MEMORY_LIMIT_EXCEEDED,
    OLE: STATUS.STATUS_OUTPUT_LIMIT_EXCEEDED,
    SE: STATUS.STATUS_SYSTEM_ERROR,
};

export interface JudgingConfig {
    worker?: boolean;
    concurrency?: number;
    leaseMs?: number;
}

/**
 * The record-write handle the grading pipeline needs. Owned by the submission
 * context; handed here as a narrow port so that a future judge-worker service
 * replaces it with a client implementing the same lease-fenced writes.
 */
export interface JudgingSubmissionPort {
    records: CollectionLike<any>;
    operations: CollectionLike<any>;
    /** Replays a reservation into a live record and queues it if needed. */
    materializeOperation(operation: any): Promise<void>;
}

export interface JudgingDeps {
    authoring: AuthoringPort;
    submission: JudgingSubmissionPort;
    config: JudgingConfig;
}

/**
 * Judging context. Owns the durable queue (`tasks`), the executor capability
 * registry (`codenavi.executor.capabilities`), in-process abort controllers and
 * the worker/reconcile loops.
 *
 * It never decides a verdict itself: `finalize` only normalizes and fences a
 * worker result, and every write is guarded by
 * generation + attemptId + leaseHash + sequence so a stale worker cannot
 * overwrite a newer attempt.
 */
export class JudgingContext {
    public readonly queue: CollectionLike<any>;
    public readonly capabilityRegistrations: CollectionLike<any>;
    public readonly capabilities = new Map<string, Executor>();
    public readonly controllers = new Map<string, AbortController>();

    // A named instance lets a judging container health-check its own registrations instead of trusting
    // a sibling replica; the pid keeps leases distinct when one host runs two tiers.
    public readonly instanceId = process.env.CODENAVI_INSTANCE_ID
        ? `${process.env.CODENAVI_INSTANCE_ID}:${process.pid}`
        : randomUUID();
    public destroyed = false;

    private readonly authoring: AuthoringPort;
    private readonly records: CollectionLike<any>;
    private readonly operations: CollectionLike<any>;
    private readonly submission: JudgingSubmissionPort;
    private readonly config: JudgingConfig;

    private readonly leaseMs: number;
    private reconcileRunning = false;
    private drainTimer: ReturnType<typeof setTimeout> | null = null;
    private reconcileInterval: ReturnType<typeof setInterval> | null = null;
    private readonly activeWorkers = new Set<Promise<void>>();
    private readonly capabilityHeartbeats = new Map<string, ReturnType<typeof setInterval>>();

    constructor(store: Store, deps: JudgingDeps) {
        this.authoring = deps.authoring;
        this.records = deps.submission.records;
        this.operations = deps.submission.operations;
        this.submission = deps.submission;
        this.config = deps.config;
        this.queue = store.collection('tasks');
        this.capabilityRegistrations = store.collection('codenavi.executor.capabilities');
        this.leaseMs = Math.max(10000, Math.min(120000, deps.config.leaseMs || 30000));
    }

    async createIndexes() {
        await Promise.all([
            this.queue.createIndex({ type: 1, status: 1, priority: 1, createdAt: 1 }),
            this.queue.createIndex({ type: 1, status: 1, capabilityKey: 1, priority: 1, createdAt: 1 }),
            this.capabilityRegistrations.createIndex({ key: 1, instanceId: 1 }, { unique: true }),
            this.capabilityRegistrations.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
            this.capabilityRegistrations.createIndex({ key: 1, expiresAt: 1 }),
        ]);
    }

    /** Starts the reconcile loop and the first drain pass for a worker process. */
    async start() {
        if (!this.config.worker) return;
        this.reconcileInterval = setInterval(() => {
            this.reconcile().catch(() => {
                /* next tick retries */
            });
        }, RECONCILE_INTERVAL_MS);
        this.reconcileInterval.unref?.();
        await this.reconcile();
        this.scheduleDrain();
    }

    async destroy() {
        this.destroyed = true;
        for (const timer of this.capabilityHeartbeats.values()) clearInterval(timer);
        this.capabilityHeartbeats.clear();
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

    private scheduleDrain(delayMs = DRAIN_TICK_MS) {
        if (!this.config.worker || this.destroyed || this.drainTimer) return;
        this.drainTimer = setTimeout(() => {
            this.drainTimer = null;
            this.drainQueue().catch(() => {
                /* next idle tick or reconcile retries */
            });
        }, delayMs);
        this.drainTimer.unref?.();
    }

    async drainQueue() {
        if (!this.config.worker || this.destroyed) return;
        const routes = [...this.capabilities].map(([capabilityKey, executor]) => ({
            capabilityKey,
            executorVersion: executor.version,
            runtimeDigest: executor.runtimeDigest,
        }));
        if (!routes.length) return;
        const maxConcurrency = Math.max(1, Math.min(MAX_DRAIN_CONCURRENCY, this.config.concurrency || 1));
        let claimed = false;
        while (!this.destroyed && this.activeWorkers.size < maxConcurrency) {
            const task = await this.queue.findOneAndUpdate(
                { type: 'codenavi', status: 'pending', $or: routes },
                { $set: { status: 'claimed', claimedAt: date() } },
                { returnDocument: 'after', sort: { priority: 1, createdAt: 1 } },
            );
            if (!task) break;
            claimed = true;
            const work = (async () => {
                const executor = this.capabilities.get(task.capabilityKey);
                const routeCurrent =
                    executor &&
                    executor.version === task.executorVersion &&
                    executor.runtimeDigest === task.runtimeDigest;
                try {
                    if (routeCurrent) await this.executeTask(task);
                } finally {
                    if (routeCurrent) {
                        await this.queue.deleteOne({ _id: task._id, status: 'claimed' }).catch(() => {});
                    } else {
                        await this.queue.updateOne(
                            { _id: task._id, status: 'claimed' },
                            { $set: { status: 'pending' }, $unset: { claimedAt: '' } },
                        ).catch(() => {});
                    }
                }
            })();
            this.activeWorkers.add(work);
            work.finally(() => {
                this.activeWorkers.delete(work);
                if (!this.destroyed) this.scheduleDrain();
            });
        }
        // Nothing claimable right now: re-arm on the idle cadence so work enqueued by
        // another process is picked up in bounded time instead of waiting for reconcile.
        if (!claimed && !this.destroyed) this.scheduleDrain(IDLE_DRAIN_MS);
    }

    async registerExecutor(mode: string, runtimeId: string, executor: Executor) {
        const key = `${mode}:${runtimeId}`;
        if (this.capabilities.has(key)) domain.fail('DUPLICATE_CAPABILITY', 409);
        if (
            typeof executor.execute !== 'function' ||
            !executor.version ||
            !executor.cancellationSafe ||
            !/^sha256:[0-9a-f]{64}$/.test(executor.runtimeDigest) ||
            !executor.evidenceRef
        ) {
            domain.fail('EXECUTOR_NOT_CERTIFIED', 503);
        }
        this.capabilities.set(key, executor);
        const now = date();
        const registration = {
            _id: `${this.instanceId}:${key}`,
            instanceId: this.instanceId,
            key,
            mode,
            runtimeId,
            version: executor.version,
            runtimeDigest: executor.runtimeDigest,
            verified: executor.verified === true,
            cancellationSafe: executor.cancellationSafe === true,
            customRunVerified: executor.customRunVerified === true,
            evidenceRef: executor.evidenceRef,
            lastHeartbeatAt: now,
            expiresAt: new Date(+now + CAPABILITY_LEASE_MS),
        };
        try {
            const { _id: registrationId, ...registrationFields } = registration;
            await this.capabilityRegistrations.updateOne(
                { _id: registrationId },
                { $set: registrationFields, $setOnInsert: { registeredAt: now } },
                { upsert: true },
            );
        } catch (error) {
            this.capabilities.delete(key);
            throw error;
        }
        const heartbeat = setInterval(async () => {
            const beatAt = date();
            await this.capabilityRegistrations.updateOne(
                { _id: registration._id, instanceId: this.instanceId },
                { $set: { lastHeartbeatAt: beatAt, expiresAt: new Date(+beatAt + CAPABILITY_LEASE_MS) } },
            ).catch(() => {});
        }, CAPABILITY_RENEW_MS);
        heartbeat.unref?.();
        const existingHeartbeat = this.capabilityHeartbeats.get(key);
        if (existingHeartbeat) clearInterval(existingHeartbeat);
        this.capabilityHeartbeats.set(key, heartbeat);
        return async () => {
            const timer = this.capabilityHeartbeats.get(key);
            if (timer) clearInterval(timer);
            this.capabilityHeartbeats.delete(key);
            this.capabilities.delete(key);
            await this.capabilityRegistrations.deleteOne({ _id: registration._id, instanceId: this.instanceId }).catch(() => undefined);
        };
    }

    private registrationDescriptor(row: any): Executor | null {
        if (
            !row ||
            row.verified !== true ||
            row.cancellationSafe !== true ||
            typeof row.version !== 'string' ||
            !row.version ||
            typeof row.runtimeDigest !== 'string' ||
            !/^sha256:[0-9a-f]{64}$/.test(row.runtimeDigest) ||
            typeof row.evidenceRef !== 'string' ||
            !row.evidenceRef
        ) {
            return null;
        }
        return {
            execute: async () => domain.fail('CAPABILITY_NOT_LOCAL', 503),
            version: row.version,
            runtimeDigest: row.runtimeDigest,
            verified: true,
            cancellationSafe: true,
            ...(row.customRunVerified === true ? { customRunVerified: true } : {}),
            evidenceRef: row.evidenceRef,
        };
    }

    async sharedCapabilityMap(certificate?: any): Promise<Map<string, Executor>> {
        const rows = await this.capabilityRegistrations
            .find({ expiresAt: { $gt: date() } })
            .limit(1000)
            .toArray();
        const grouped = new Map<string, any[]>();
        for (const row of rows) {
            if (!grouped.has(row.key)) grouped.set(row.key, []);
            grouped.get(row.key)!.push(row);
        }
        const keys = new Set([...this.capabilities.keys(), ...grouped.keys()]);
        const result = new Map<string, Executor>();
        for (const key of keys) {
            const local = this.capabilities.get(key);
            const runtimeId = key.split(':')[1];
            const attestation = certificate?.runtimes?.[runtimeId];
            const rowsForKey = (grouped.get(key) || [])
                .map((row) => this.registrationDescriptor(row))
                .filter(Boolean) as Executor[];
            const exact = (candidate?: Executor) =>
                candidate &&
                (!attestation ||
                    (candidate.version === attestation.executorVersion &&
                        candidate.runtimeDigest === attestation.runtimeDigest));
            const selected =
                (exact(local) ? local : undefined) ||
                rowsForKey.find((row) => exact(row)) ||
                local ||
                rowsForKey.sort((a, b) => a.version.localeCompare(b.version))[0];
            if (selected?.verified && selected.cancellationSafe) result.set(key, selected);
        }
        return result;
    }

    localCapability(mode: string, runtimeId: string): Executor | undefined {
        return this.capabilities.get(`${mode}:${runtimeId}`);
    }

    execution(manifest: any, purpose: string, input?: any) {
        return buildExecutionSpec(domain, manifest, purpose, input);
    }

    async listSharedCapabilities() {
        const capabilities = await this.sharedCapabilityMap();
        return [...capabilities].map(([key, value]) => {
            const [mode, runtimeId] = key.split(':');
            const available = value.verified && value.cancellationSafe;
            return {
                mode,
                runtimeId,
                available,
                version: value.version,
                customRunAvailable:
                    available &&
                    ['stdin_stdout', 'function', 'class_sequence'].includes(mode) &&
                    value.customRunVerified === true,
            };
        });
    }

    listCapabilities() {
        return [...this.capabilities].map(([key, value]) => {
            const [mode, runtimeId] = key.split(':');
            const available = value.verified && value.cancellationSafe;
            return {
                mode,
                runtimeId,
                available,
                version: value.version,
                customRunAvailable:
                    available &&
                    ['stdin_stdout', 'function', 'class_sequence'].includes(mode) &&
                    value.customRunVerified === true,
            };
        });
    }

    abortAttempt(recordId: any, attemptId: string) {
        this.controllers.get(controllerKey(recordId, attemptId))?.abort();
    }

    async dequeueAttempts(recordId: any, generation: number) {
        await this.queue.deleteMany({ type: 'codenavi', rid: recordId, generation });
    }

    async enqueue(record: any) {
        const c = record.codenavi;
        const revision = await this.authoring.revision(record.domainId, record.pid, c.revisionId);
        const attestation = revision?.certificate?.runtimes?.[c.runtimeId];
        if (!attestation?.executorVersion || !attestation?.runtimeDigest) domain.fail('CERTIFICATE_INVALID', 409);
        const id = queueId(record._id, c.generation);
        await ignoringDuplicateKey(() => this.queue.updateOne(
            { _id: id },
            {
                $set: {
                    capabilityKey: `${c.mode}:${c.runtimeId}`,
                    executorVersion: attestation.executorVersion,
                    runtimeDigest: attestation.runtimeDigest,
                },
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
        ));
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
        // Hoisted out of the try so the failure path can name the engine it was running
        // against; without it a terminal SE record would silently keep older metadata.
        let engine: { executorVersion?: string; runtimeDigest?: string } | undefined;
        try {
            const revision = await this.authoring.revision(record.domainId, record.pid, c.revisionId);
            if (!revision || domain.digest(revision.manifest) !== c.revisionDigest) {
                domain.fail('REVISION_DIGEST_MISMATCH', 500);
            }
            if (revision.manifest.mode !== c.mode || !revision.manifest.runtimes.includes(c.runtimeId)) {
                domain.fail('REVISION_CONTEXT_MISMATCH', 500);
            }
            const executor = this.capabilities.get(`${c.mode}:${c.runtimeId}`);
            engine = executor ? { executorVersion: executor.version, runtimeDigest: executor.runtimeDigest } : undefined;
            if (!executor?.verified || !executor.cancellationSafe) {
                domain.fail('CAPABILITY_UNAVAILABLE', 503);
            }
            if (
                !domain.certificateValidForRuntime(
                    revision,
                    c.runtimeId,
                    new Map([[`${c.mode}:${c.runtimeId}`, executor]]),
                )
            ) {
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
            if (!controller.signal.aborted) await this.finalize(identity, c.sequence + 2, result, engine);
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
                await this.finalize(
                    identity,
                    c.sequence + 2,
                    {
                        verdict: 'SE',
                        reasonCode: !cleanupConfirmed
                            ? 'WORKER_CLEANUP_UNCONFIRMED'
                            : error instanceof domain.CodeNaviError
                              ? error.code
                              : 'WORKER_FAILURE',
                        ...(domain.isCustomRun(c) ? { executionStatus: 'failed' } : {}),
                    },
                    engine,
                );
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

    async finalize(identity: any, sequence: number, raw: any, engine?: { executorVersion?: string; runtimeDigest?: string }) {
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
                const revision = await this.authoring.revision(
                    record.domainId,
                    record.pid,
                    record.codenavi.revisionId,
                );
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
                    // The record must name the engine that produced its verdict: queue routing
                    // already matched these exactly, but tasks are deleted on completion, so
                    // without this a finished record could never prove which engine graded it.
                    ...(engine?.executorVersion ? { 'codenavi.executorVersion': engine.executorVersion } : {}),
                    ...(engine?.runtimeDigest ? { 'codenavi.runtimeDigest': engine.runtimeDigest } : {}),
                },
                $unset: {
                    'codenavi.leaseHash': '',
                    'codenavi.leaseUntil': '',
                    ...(!preview ? { 'codenavi.preview': '' } : {}),
                    ...(!systemDesignPreview ? { 'codenavi.systemDesignPreview': '' } : {}),
                    ...(!designPatternPreview ? { 'codenavi.designPatternPreview': '' } : {}),
                    ...(stars === undefined ? { 'codenavi.stars': '' } : {}),
                    ...(monthlyCostUsd === undefined ? { 'codenavi.monthlyCostUsd': '' } : {}),
                    ...(!engine?.executorVersion ? { 'codenavi.executorVersion': '' } : {}),
                    ...(!engine?.runtimeDigest ? { 'codenavi.runtimeDigest': '' } : {}),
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
                .limit(RECONCILE_PAGE)
                .toArray();
            for (const operation of reservations) await this.submission.materializeOperation(operation);
            const expired = await this.records
                .find({
                    'codenavi.lifecycle': { $in: domain.ACTIVE.filter((s: string) => s !== 'queued') },
                    'codenavi.leaseUntil': { $lte: date() },
                })
                .limit(RECONCILE_PAGE)
                .toArray();
            for (const old of expired) {
                const c = old.codenavi;
                const exhausted = c.retryCount >= MAX_RETRIES_BEFORE_SYSTEM_ERROR;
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
                this.abortAttempt(old._id, c.attemptId);
                if (record && !exhausted) await this.enqueue(record);
            }
            const claimedTasks = await this.queue
                .find({ type: 'codenavi', status: 'claimed' })
                .limit(RECONCILE_PAGE)
                .toArray();
            for (const task of claimedTasks) {
                const record = await this.records.findOne({ _id: task.rid });
                const c = record?.codenavi;
                const activeSameGeneration =
                    !!c && c.generation === task.generation && domain.ACTIVE.includes(c.lifecycle) && c.lifecycle !== 'queued';
                const staleQueuedClaim =
                    !!c &&
                    c.generation === task.generation &&
                    c.lifecycle === 'queued' &&
                    task.claimedAt instanceof Date &&
                    +task.claimedAt + this.leaseMs < Date.now();
                const missingMismatchedOrTerminal = !c || c.generation !== task.generation || domain.TERMINAL.includes(c.lifecycle);
                if (missingMismatchedOrTerminal || (!activeSameGeneration && staleQueuedClaim)) {
                    await this.queue.deleteOne({ _id: task._id, status: 'claimed' });
                }
            }
            const queued = await this.records
                .find({ 'codenavi.lifecycle': 'queued' })
                .limit(RECONCILE_PAGE)
                .toArray();
            for (const record of queued) await this.enqueue(record);
        } finally {
            this.reconcileRunning = false;
        }
    }
}
