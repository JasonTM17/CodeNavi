import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import {
    CONTRACT_VERSION,
    ContractError,
    parseSubmissionRequest,
    sanitizeDesignPatternPreview,
    sanitizeSystemDesignPreview,
} from '@codenavi/contracts';
import { STATUS, type AuthUser } from '../../domain/constants.ts';
import { ObjectId, type CollectionLike, type Store } from '../../repositories/store.ts';
import { LiveContestService } from '../contest/live-contest-service.ts';
import { ProfileService } from '../identity/profile-service.ts';
import { LeaderboardService } from '../leaderboard/leaderboard-service.ts';
import type { Executor } from '../judges/executor-types.ts';
import { ProblemService } from '../problems/problem-service.ts';
import { AuthoringService } from '../authoring/authoring-service.ts';

const require = createRequire(import.meta.url);
const domain = require('../../domain/validation.cjs');

export type { Executor } from '../judges/executor-types.ts';

export interface CoreConfig {
    worker?: boolean;
    concurrency?: number;
    leaseMs?: number;
    maxPending?: number;
}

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

const date = () => new Date();
const queueId = (rid: ObjectId, generation: number) =>
    new ObjectId(domain.digest(`${rid}:${generation}`).replace(/^sha256:/, '').slice(0, 24));
const controllerKey = (rid: ObjectId | string, attemptId: string) => `${rid}:${attemptId}`;

export class CodeNaviService {
    public capabilities = new Map<string, Executor>();
    public controllers = new Map<string, AbortController>();
    public revisions: CollectionLike<any>;
    public publications: CollectionLike<any>;
    public operations: CollectionLike<any>;
    public audit: CollectionLike<any>;
    public problems: CollectionLike<any>;
    public bookmarks: CollectionLike<any>;
    public records: CollectionLike<any>;
    public queue: CollectionLike<any>;
    public histories: CollectionLike<any>;
    public contests: CollectionLike<any>;
    public contestRegistrations: CollectionLike<any>;
    public contestClarifications: CollectionLike<any>;
    public userProfiles: CollectionLike<any>;

    private leaseMs: number;
    private reconcileRunning = false;
    private drainTimer: ReturnType<typeof setTimeout> | null = null;
    private reconcileInterval: ReturnType<typeof setInterval> | null = null;
    private activeWorkers = new Set<Promise<void>>();
    private destroyed = false;
    private readonly contestService: LiveContestService;
    private readonly profileService: ProfileService;
    private readonly leaderboardService: LeaderboardService;
    private readonly problemService: ProblemService;
    private readonly authoringService: AuthoringService;

    public readonly store: Store;
    public config: CoreConfig;

    constructor(store: Store, config: CoreConfig = {}) {
        this.store = store;
        this.config = config;
        this.revisions = store.collection('codenavi.revisions');
        this.publications = store.collection('codenavi.publications');
        this.operations = store.collection('codenavi.operations');
        this.audit = store.collection('codenavi.audit');
        this.problems = store.collection('problems');
        this.bookmarks = store.collection('bookmarks');
        this.records = store.collection('records');
        this.queue = store.collection('tasks');
        this.histories = store.collection('record.histories');
        this.contests = store.collection('codenavi.contests');
        this.contestRegistrations = store.collection('codenavi.contest.registrations');
        this.contestClarifications = store.collection('codenavi.contest.clarifications');
        this.userProfiles = store.collection('codenavi.user.profiles');
        this.contestService = new LiveContestService(this);
        this.profileService = new ProfileService(this.userProfiles);
        this.leaderboardService = new LeaderboardService(this.problems, this.records, this.userProfiles);
        this.problemService = new ProblemService({
            store,
            problems: this.problems,
            bookmarks: this.bookmarks,
            revisions: this.revisions,
            publications: this.publications,
        });
        this.authoringService = new AuthoringService(this);
        this.leaseMs = Math.max(10000, Math.min(120000, config.leaseMs || 30000));
    }

    async initialize() {
        await Promise.all([
            this.problems.createIndex({ domainId: 1, docId: 1 }, { unique: true }),
            this.bookmarks.createIndex({ domainId: 1, pid: 1, uid: 1 }, { unique: true }),
            this.revisions.createIndex({ domainId: 1, problemId: 1, createdAt: -1 }),
            this.revisions.createIndex(
                { domainId: 1, problemId: 1, createdAt: -1, _id: -1 },
                { name: 'codenavi_revision_cursor_v1', collation: { locale: 'simple' } },
            ),
            this.publications.createIndex({ domainId: 1, problemId: 1 }, { unique: true }),
            this.operations.createIndex({ domainId: 1, uid: 1, purpose: 1, keyHash: 1 }, { unique: true }),
            this.operations.createIndex({ readyAt: 1, createdAt: 1 }),
            this.records.createIndex({ domainId: 1, uid: 1, 'codenavi.createdAt': -1 }),
            this.records.createIndex({ 'codenavi.lifecycle': 1, 'codenavi.leaseUntil': 1 }),
            this.records.createIndex({ domainId: 1, 'codenavi.purpose': 1, pid: 1, 'codenavi.createdAt': 1 }),
            this.records.createIndex({ domainId: 1, 'codenavi.purpose': 1, 'codenavi.lifecycle': 1, 'codenavi.createdAt': 1, _id: 1 }),
            this.queue.createIndex({ type: 1, status: 1, priority: 1, createdAt: 1 }),
            this.contests.createIndex({ domainId: 1, status: 1, startAt: -1 }),
            this.contestRegistrations.createIndex({ domainId: 1, contestId: 1, uid: 1 }, { unique: true }),
            this.contestRegistrations.createIndex({ domainId: 1, contestId: 1, joinedAt: 1 }),
            this.contestClarifications.createIndex({ domainId: 1, contestId: 1, createdAt: -1 }),
            this.userProfiles.createIndex({ domainId: 1, uid: 1 }, { unique: true }),
            this.audit.createIndex({ domainId: 1, createdAt: -1 }),
        ]);

        if (this.config.worker) {
            this.reconcileInterval = setInterval(() => {
                this.reconcile().catch(() => {
                    /* next tick retries */
                });
            }, 5000);
            this.reconcileInterval.unref?.();
            await this.reconcile();
            this.scheduleDrain();
        }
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

    registerExecutor(mode: string, runtimeId: string, executor: Executor) {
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
        return () => this.capabilities.delete(key);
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

    async log(domainId: string, uid: number, action: string, subject: string) {
        await this.audit.insertOne({ domainId, uid, action, subject, createdAt: date() });
    }

    async nextProblemId(domainId: string): Promise<number> {
        return this.problemService.nextProblemId(domainId);
    }

    async getProblemDoc(domainId: string, problemId: number) {
        return this.problemService.getProblemDoc(domainId, problemId);
    }

    canViewProblem(pdoc: any, user: AuthUser | null): boolean {
        return this.problemService.canViewProblem(pdoc, user);
    }

    async createProblemDoc(
        domainId: string,
        uid: number,
        manifest: any,
        options: { problemId?: number; hidden?: boolean } = {},
    ): Promise<number> {
        return this.problemService.createProblemDoc(domainId, uid, manifest, options);
    }

    async getBookmark(domainId: string, pid: number, uid: number): Promise<boolean> {
        return this.problemService.getBookmark(domainId, pid, uid);
    }

    async setBookmark(domainId: string, pid: number, uid: number, bookmarked: boolean): Promise<void> {
        return this.problemService.setBookmark(domainId, pid, uid, bookmarked);
    }

    async createContest(domainId: string, uid: number, raw: any) {
        return this.contestService.createContest(domainId, uid, raw);
    }

    async listContests(domainId: string, user: AuthUser | null) {
        return this.contestService.listContests(domainId, user);
    }

    async contestById(domainId: string, contestId: string) {
        return this.contestService.contestById(domainId, contestId);
    }

    async contestDetail(domainId: string, contestId: string, user: AuthUser | null) {
        return this.contestService.contestDetail(domainId, contestId, user);
    }

    async registerContest(domainId: string, contestId: string, user: AuthUser) {
        return this.contestService.registerContest(domainId, contestId, user);
    }

    async archiveContest(domainId: string, contestId: string, uid: number, staff = false) {
        return this.contestService.archiveContest(domainId, contestId, uid, staff);
    }

    async contestScoreboard(
        domainId: string,
        contestId: string,
        includeFrozenOut = false,
        now = date(),
    ) {
        return this.contestService.contestScoreboard(domainId, contestId, includeFrozenOut, now);
    }

    async touchUser(domainId: string, user: AuthUser) {
        return this.profileService.touchUser(domainId, user);
    }

    async leaderboard(domainId: string, limit = 50, now = date()) {
        return this.leaderboardService.leaderboard(domainId, limit, now);
    }

    async listClarifications(domainId: string, contestId: string, user: AuthUser | null) {
        return this.contestService.listClarifications(domainId, contestId, user);
    }

    async createClarification(domainId: string, contestId: string, user: AuthUser, raw: any) {
        return this.contestService.createClarification(domainId, contestId, user, raw);
    }

    async answerClarification(domainId: string, contestId: string, clarificationId: string, user: AuthUser, raw: any) {
        return this.contestService.answerClarification(domainId, contestId, clarificationId, user, raw);
    }

    async catalog(domainId: string, user: AuthUser, options: any = {}) {
        return this.problemService.catalog(domainId, user, options);
    }

    async activeRevision(domainId: string, problemId: number) {
        return this.problemService.activeRevision(domainId, problemId);
    }

    async revision(domainId: string, problemId: number, revisionId: string) {
        return this.problemService.revision(domainId, problemId, revisionId);
    }

    async listRevisions(domainId: string, problemId: number, options: any = {}) {
        return this.problemService.listRevisions(domainId, problemId, options);
    }

    async createDraft(domainId: string, problemId: number, uid: number, rawManifest: any) {
        return this.authoringService.createDraft(domainId, problemId, uid, rawManifest);
    }

    async validateDraft(domainId: string, problemId: number, revisionId: string, uid: number) {
        return this.authoringService.validateDraft(domainId, problemId, revisionId, uid);
    }

    async activeValidationCount(domainId: string) {
        return this.authoringService.activeValidationCount(domainId);
    }

    async publish(domainId: string, problemId: number, revisionId: string, uid: number) {
        return this.authoringService.publish(domainId, problemId, revisionId, uid);
    }

    async archive(domainId: string, problemId: number, revisionId: string, uid: number) {
        return this.authoringService.archive(domainId, problemId, revisionId, uid);
    }

    execution(manifest: any, purpose: string, input?: any) {
        if (input !== undefined) {
            if (purpose !== 'run') domain.fail('INPUT_ONLY_FOR_RUN', 400);
            if (manifest.mode === 'sql_query') domain.fail('SQL_CUSTOM_INPUT_UNSUPPORTED', 400);
            if (!domain.ALGORITHM_MODES.includes(manifest.mode)) domain.fail('CUSTOM_INPUT_UNSUPPORTED', 400);
            return {
                algorithm: manifest.algorithm,
                limits: manifest.limits,
                runKind: 'custom',
                customInput: domain.normalizeCustomInput(manifest.algorithm, input),
            };
        }
        const testcases =
            purpose === 'run'
                ? manifest.samples.map((s: any, i: number) => ({ id: `sample-${i + 1}`, ...s, hidden: false }))
                : manifest.testcases;
        return {
            algorithm: manifest.algorithm,
            sql: manifest.sql,
            ...(manifest.mode === 'system_design'
                ? {
                      systemDesign:
                          purpose === 'run'
                              ? domain.publicSystemDesignSpec(manifest.systemDesign)
                              : manifest.systemDesign,
                  }
                : {}),
            ...(manifest.mode === 'design_pattern'
                ? {
                      designPattern:
                          purpose === 'run'
                              ? domain.publicDesignPatternSpec(manifest.designPattern)
                              : manifest.designPattern,
                  }
                : {}),
            limits: manifest.limits,
            testcases,
        };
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
    }
}
