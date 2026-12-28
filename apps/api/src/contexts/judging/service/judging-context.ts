import { randomUUID } from 'node:crypto';
import { CONTRACT_VERSION, ContractError, sanitizeDesignPatternPreview, sanitizeSystemDesignPreview } from '@codenavi/contracts';
import type { Store } from '../../../platform/store.ts';
import type { AuthoringPort, Executor } from '../../../platform/contracts/ports.ts';
import { buildExecutionSpec } from '../../../platform/execution/execution-spec.ts';
import { controllerKey } from '../../../platform/execution/grading-ids.ts';
import { JudgingRepository } from '../repository/judging-repository.ts';
import type { FinalizeOutcome, JudgingRecordStore } from '../repository/judging-record-store.ts';

const ALGORITHM_SQL_MODES = new Set(['stdin_stdout', 'function', 'class_sequence', 'sql_query']);
import domain from '../../../domain/bridge.ts';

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
const CAPABILITY_PAGE = 1000;

export interface JudgingConfig {
    worker?: boolean;
    concurrency?: number;
    leaseMs?: number;
}

export interface JudgingDeps {
    authoring: AuthoringPort;
    /** Narrow submission-owned port wired by the composition root. */
    recordStore: JudgingRecordStore;
    config: JudgingConfig;
    onVerdict?: (event: { mode: string; purpose: string; verdict: string }) => void;
    /** A claim succeeded: `createdAt` is the enqueue instant, for queue-age metrics. */
    onClaim?: (event: { capabilityKey: string; createdAt: unknown }) => void;
    /** One judge phase finished: `total` covers the attempt, phases arrive with seconds. */
    onPhase?: (event: { mode: string; runtimeId: string; phase: string; seconds: number }) => void;
    /** A lease renewal could not be confirmed; the attempt is aborted. Reports once. */
    onLeaseLost?: (event: { mode: string; runtimeId: string }) => void;
    /** Emitted only when an attempt enters or clears an unconfirmed-cleanup state. */
    onCleanupUnconfirmed?: (event: { mode: string; count: number }) => void;
}

export type { FinalizeOutcome, JudgingRecordStore } from '../repository/judging-record-store.ts';

/**
 * Judging context. Owns the durable queue (`tasks`), the executor capability
 * registry (`codenavi.executor.capabilities`), in-process abort controllers and
 * the worker/reconcile loops.
 *
 * It never decides a verdict itself: `finalize` only normalizes and fences a
 * worker result, and every write is guarded by
 * generation + attemptId + leaseHash + sequence so a stale worker cannot
 * overwrite a newer attempt.
 *
 * Use-case logic lives here; every collection construction and query is
 * delegated to `JudgingRepository` (queue, capability registry) or to the
 * `JudgingRecordStore` port (submission-owned records and operations).
 */
export class JudgingContext {
    public readonly repository: JudgingRepository;
    public readonly capabilities = new Map<string, Executor>();
    public readonly controllers = new Map<string, AbortController>();

    // A named instance lets a judging container health-check its own registrations instead of trusting
    // a sibling replica; the pid keeps leases distinct when one host runs two tiers.
    public readonly instanceId = process.env.CODENAVI_INSTANCE_ID
        ? `${process.env.CODENAVI_INSTANCE_ID}:${process.pid}`
        : randomUUID();
    public destroyed = false;

    private readonly authoring: AuthoringPort;
    private readonly recordStore: JudgingRecordStore;
    private readonly config: JudgingConfig;
    private readonly onVerdict?: JudgingDeps['onVerdict'];
    private readonly onClaim?: JudgingDeps['onClaim'];
    private readonly onPhase?: JudgingDeps['onPhase'];
    private readonly onLeaseLost?: JudgingDeps['onLeaseLost'];
    private readonly onCleanupUnconfirmed?: JudgingDeps['onCleanupUnconfirmed'];

    private readonly leaseMs: number;
    private reconcileRunning = false;
    private drainTimer: ReturnType<typeof setTimeout> | null = null;
    private reconcileInterval: ReturnType<typeof setInterval> | null = null;
    private readonly activeWorkers = new Set<Promise<void>>();
    private readonly capabilityHeartbeats = new Map<string, ReturnType<typeof setInterval>>();

    constructor(store: Store, deps: JudgingDeps) {
        this.authoring = deps.authoring;
        this.recordStore = deps.recordStore;
        this.config = deps.config;
        this.onVerdict = deps.onVerdict;
        this.onClaim = deps.onClaim;
        this.onPhase = deps.onPhase;
        this.onLeaseLost = deps.onLeaseLost;
        this.onCleanupUnconfirmed = deps.onCleanupUnconfirmed;
        this.repository = new JudgingRepository(store);
        this.leaseMs = Math.max(10000, Math.min(120000, deps.config.leaseMs || 30000));
    }

    async createIndexes() {
        return this.repository.createIndexes();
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
            const task = await this.repository.claimNextTask(routes);
            if (!task) break;
            claimed = true;
            // The claim instant is the only honest end of the wait: record it before
            // the route check, because a requeued claim still waited that long.
            try {
                this.onClaim?.({ capabilityKey: task.capabilityKey, createdAt: task.createdAt });
            } catch {
                /* telemetry must never stop the drain loop */
            }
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
                        await this.repository.deleteClaimedTask(task._id).catch(() => {});
                    } else {
                        await this.repository.requeueClaimedTask(task._id).catch(() => {});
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
            await this.repository.upsertCapabilityRegistration(registration, now);
        } catch (error) {
            this.capabilities.delete(key);
            throw error;
        }
        const heartbeat = setInterval(async () => {
            const beatAt = date();
            await this.repository
                .heartbeatCapabilityRegistration(
                    registration._id,
                    this.instanceId,
                    beatAt,
                    new Date(+beatAt + CAPABILITY_LEASE_MS),
                )
                .catch(() => {});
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
            await this.repository.removeCapabilityRegistration(registration._id, this.instanceId).catch(() => undefined);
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
        const rows = await this.repository.findLiveCapabilityRegistrations(CAPABILITY_PAGE);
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
        await this.repository.deleteAttempts(recordId, generation);
    }

    async enqueue(record: any) {
        const c = record.codenavi;
        const revision = await this.authoring.revision(record.domainId, record.pid, c.revisionId);
        const attestation = revision?.certificate?.runtimes?.[c.runtimeId];
        if (!attestation?.executorVersion || !attestation?.runtimeDigest) domain.fail('CERTIFICATE_INVALID', 409);
        await this.repository.enqueueTask(record, attestation);
        this.scheduleDrain();
    }

    async executeTask(task: any) {
        const attemptStartedAt = Date.now();
        const leaseToken = domain.newLease();
        const now = date();
        const record = await this.recordStore.claimQueuedRecord(task, leaseToken, this.leaseMs, now);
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
        // One lost renewal is one lost lease: the label set is (mode, runtime), so a
        // repeated tick must not inflate the counter for the same attempt.
        let leaseLostReported = false;
        const reportLeaseLost = () => {
            if (leaseLostReported) return;
            leaseLostReported = true;
            try {
                this.onLeaseLost?.({ mode: c.mode, runtimeId: c.runtimeId });
            } catch {
                /* telemetry must never escape an attempt */
            }
        };
        const heartbeat = setInterval(async () => {
            try {
                const result = await this.recordStore.renewRecordLease(record, leaseToken, this.leaseMs);
                if (!result.matchedCount) {
                    reportLeaseLost();
                    controller.abort();
                }
            } catch {
                reportLeaseLost();
                controller.abort();
            }
        }, Math.min(2000, this.leaseMs / 3));
        heartbeat.unref?.();
        // Hoisted out of the try so the failure path can name the engine it was running
        // against; without it a terminal SE record would silently keep older metadata.
        let engine: { executorVersion?: string; runtimeDigest?: string } | undefined;
        // A fenced-out claim never ran the executor, so it must not produce a phase
        // sample: the histogram is "time the judge actually worked".
        let attemptRan = false;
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
            const running = await this.recordStore.markRecordRunning(identity, c.sequence + 1);
            if (!running.modifiedCount) return;
            attemptRan = true;
            const result = await executor.execute(job, controller.signal);
            if (!controller.signal.aborted) await this.finalize(identity, c.sequence + 2, result, engine);
        } catch (error: any) {
            if (error?.cleanupPending === true) {
                cleanupConfirmed = false;
                await this.recordStore.markCleanupPending(record._id, record.domainId, c.attemptId);
                if (this.onCleanupUnconfirmed) {
                    try {
                        const count = await this.recordStore.countCleanupPending(c.mode);
                        this.onCleanupUnconfirmed({ mode: c.mode, count });
                    } catch {
                        /* telemetry must never mask the cleanup failure */
                    }
                }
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
            try {
                if (cleanupConfirmed) {
                    const confirmed = await this.recordStore.confirmCleanup(record._id, c.attemptId);
                    if ((confirmed?.modifiedCount ?? 0) > 0 && this.onCleanupUnconfirmed) {
                        try {
                            const count = await this.recordStore.countCleanupPending(c.mode);
                            this.onCleanupUnconfirmed({ mode: c.mode, count });
                        } catch {
                            /* telemetry must never escape cleanup */
                        }
                    }
                }
            } finally {
                // `total` is the one phase this layer can measure honestly: it brackets
                // the whole attempt (claim to cleanup). Compile/run/check need executor
                // timings. It is emitted in a nested `finally` so a rejected cleanup
                // write (which still propagates) cannot swallow the sample of the very
                // attempt that failed, and only when the executor actually ran.
                if (attemptRan) {
                    try {
                        this.onPhase?.({
                            mode: c.mode,
                            runtimeId: c.runtimeId,
                            phase: 'total',
                            seconds: Math.max(0, (Date.now() - attemptStartedAt) / 1000),
                        });
                    } catch {
                        /* telemetry must never escape a finished attempt */
                    }
                }
            }
        }
    }

    async finalize(identity: any, sequence: number, raw: any, engine?: { executorVersion?: string; runtimeDigest?: string }) {
        const record = await this.recordStore.findFencedRecord(identity, sequence);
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
        if (!custom && purpose === 'submit' && mode === 'design_pattern' && result.verdict === 'AC') {
            const rawStars =
                Object.hasOwn(raw, 'stars') && raw.stars !== undefined ? raw.stars : 3;
            if (!Number.isSafeInteger(rawStars) || rawStars < 1 || rawStars > 3) {
                domain.fail('INVALID_WORKER_RESULT', 500);
            }
            stars = rawStars;
        }
        // Algorithm and SQL campaign levels have a single accepted state: an AC submit
        // earns three stars, and every other outcome or run stays starless like the other
        // pillars. Hints are not offered for these levels, so no star cap applies.
        if (
            !custom &&
            purpose === 'submit' &&
            result.verdict === 'AC' &&
            ALGORITHM_SQL_MODES.has(mode)
        ) {
            stars = 3;
        }
        const outcome: FinalizeOutcome = {
            custom,
            result,
            purpose,
            preview,
            systemDesignPreview,
            designPatternPreview,
            stars,
            monthlyCostUsd,
            engine,
        };
        const accepted = await this.recordStore.finalizeFencedRecord(identity, sequence, outcome);
        if (accepted) {
            this.onVerdict?.({
                mode,
                purpose,
                verdict: custom ? String(result.executionStatus || 'unknown') : String(result.verdict || 'unknown'),
            });
        }
        return !!accepted;
    }

    async reconcile() {
        if (this.reconcileRunning) return;
        this.reconcileRunning = true;
        // Isolate per-item errors so one broken row cannot starve later items or phases,
        // while still propagating the first failure so direct callers and tests observe it.
        let hasError = false;
        let firstError: unknown = null;
        const capture = (error: unknown) => {
            if (!hasError) {
                hasError = true;
                firstError = error;
            }
        };
        try {
            const reservations = await this.recordStore.findPendingOperations(RECONCILE_PAGE);
            for (const operation of reservations) {
                try {
                    await this.recordStore.materializeOperation(operation);
                } catch (error) {
                    capture(error);
                }
            }
            const expired = await this.recordStore.findExpiredLeaseRecords(RECONCILE_PAGE);
            for (const old of expired) {
                try {
                    const c = old.codenavi;
                    const exhausted = c.retryCount >= MAX_RETRIES_BEFORE_SYSTEM_ERROR;
                    const record = await this.recordStore.requeueExpiredRecord(old, exhausted);
                    this.abortAttempt(old._id, c.attemptId);
                    if (record && !exhausted) await this.enqueue(record);
                } catch (error) {
                    capture(error);
                }
            }
            const claimedTasks = await this.repository.findClaimedTasks(RECONCILE_PAGE);
            for (const task of claimedTasks) {
                try {
                    const record = await this.recordStore.findRecordById(task.rid);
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
                        await this.repository.deleteClaimedTask(task._id);
                    }
                } catch (error) {
                    capture(error);
                }
            }
            const queued = await this.recordStore.findQueuedRecords(RECONCILE_PAGE);
            for (const record of queued) {
                try {
                    await this.enqueue(record);
                } catch (error) {
                    capture(error);
                }
            }
            if (hasError) throw firstError;
        } finally {
            this.reconcileRunning = false;
        }
    }
}
