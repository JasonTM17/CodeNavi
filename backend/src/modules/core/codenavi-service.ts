import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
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

const require = createRequire(import.meta.url);
const domain = require('../../domain/validation.cjs');
const contestDomain = require('../../domain/contest.cjs');
const leaderboardDomain = require('../../domain/leaderboard.cjs');

export interface Executor {
    execute: (job: any, signal: AbortSignal) => Promise<any>;
    version: string;
    runtimeDigest: string;
    verified: boolean;
    cancellationSafe: boolean;
    customRunVerified?: boolean;
    evidenceRef: string;
}

export interface CoreConfig {
    worker?: boolean;
    concurrency?: number;
    leaseMs?: number;
    maxPending?: number;
    maxPendingPerUser?: number;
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
const ADMISSION_LOCK_ID = 'admission:global';
const ADMISSION_LOCK_LEASE_MS = 10000;
const ADMISSION_LOCK_WAIT_MS = 15000;
const IDLE_DRAIN_MS = 500;
const ADMISSION_LOCK_RENEW_MS = 2000;
const CAPABILITY_LEASE_MS = 10000;
const CAPABILITY_RENEW_MS = 2000;
const ignoringDuplicateKey = async (write: () => Promise<unknown>) => {
    try {
        await write();
    } catch (error: any) {
        if (error?.code !== 11000) throw error;
    }
};
const queueId = (rid: ObjectId, generation: number) =>
    new ObjectId(domain.digest(`${rid}:${generation}`).replace(/^sha256:/, '').slice(0, 24));
const controllerKey = (rid: ObjectId | string, attemptId: string) => `${rid}:${attemptId}`;

export class CodeNaviService {
    public capabilities = new Map<string, Executor>();
    public controllers = new Map<string, AbortController>();
    public revisions: CollectionLike<any>;
    public publications: CollectionLike<any>;
    public operations: CollectionLike<any>;
    public admissionLocks: CollectionLike<any>;
    public capabilityRegistrations: CollectionLike<any>;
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
    private profileTouchCache = new Map<string, number>();
    private destroyed = false;
    private readonly instanceId = randomUUID();
    private capabilityHeartbeats = new Map<string, ReturnType<typeof setInterval>>();

    public readonly store: Store;
    public config: CoreConfig;

    constructor(store: Store, config: CoreConfig = {}) {
        this.store = store;
        this.config = config;
        this.revisions = store.collection('codenavi.revisions');
        this.publications = store.collection('codenavi.publications');
        this.operations = store.collection('codenavi.operations');
        this.admissionLocks = store.collection('codenavi.admission.locks');
        this.capabilityRegistrations = store.collection('codenavi.executor.capabilities');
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
            this.admissionLocks.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
            this.capabilityRegistrations.createIndex({ key: 1, instanceId: 1 }, { unique: true }),
            this.capabilityRegistrations.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
            this.capabilityRegistrations.createIndex({ key: 1, expiresAt: 1 }),
            this.records.createIndex({ domainId: 1, uid: 1, 'codenavi.createdAt': -1 }),
            this.records.createIndex({ 'codenavi.lifecycle': 1, 'codenavi.leaseUntil': 1 }),
            this.records.createIndex({ domainId: 1, 'codenavi.purpose': 1, pid: 1, 'codenavi.createdAt': 1 }),
            this.records.createIndex({ domainId: 1, 'codenavi.purpose': 1, 'codenavi.lifecycle': 1, 'codenavi.createdAt': 1, _id: 1 }),
            this.queue.createIndex({ type: 1, status: 1, priority: 1, createdAt: 1 }),
            this.queue.createIndex({ type: 1, status: 1, capabilityKey: 1, priority: 1, createdAt: 1 }),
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

    private scheduleDrain(delayMs = 5) {
        if (!this.config.worker || this.destroyed || this.drainTimer) return;
        this.drainTimer = setTimeout(() => {
            this.drainTimer = null;
            this.drainQueue().catch(() => {
                /* next idle tick or reconcile retries */
            });
        }, delayMs);
        this.drainTimer.unref?.();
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

    async drainQueue() {
        if (!this.config.worker || this.destroyed) return;
        const routes = [...this.capabilities].map(([capabilityKey, executor]) => ({
            capabilityKey,
            executorVersion: executor.version,
            runtimeDigest: executor.runtimeDigest,
        }));
        if (!routes.length) return;
        const maxConcurrency = Math.max(1, Math.min(8, this.config.concurrency || 1));
        let claimed = 0;
        while (!this.destroyed && this.activeWorkers.size < maxConcurrency) {
            const task = await this.queue.findOneAndUpdate(
                { type: 'codenavi', status: 'pending', $or: routes },
                { $set: { status: 'claimed', claimedAt: date() } },
                { returnDocument: 'after', sort: { priority: 1, createdAt: 1 } },
            );
            if (!task) break;
            claimed += 1;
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
        this.scheduleDrain();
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

    private async sharedCapabilityMap(certificate?: any): Promise<Map<string, Executor>> {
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

    async log(domainId: string, uid: number, action: string, subject: string) {
        await this.audit.insertOne({ domainId, uid, action, subject, createdAt: date() });
    }

    async nextProblemId(domainId: string): Promise<number> {
        const latest = await this.problems.find({ domainId }).sort({ docId: -1 }).limit(1).toArray();
        return (latest[0]?.docId || 0) + 1;
    }

    async getProblemDoc(domainId: string, problemId: number) {
        return this.problems.findOne({ domainId, docId: problemId });
    }

    canViewProblem(pdoc: any, user: AuthUser | null): boolean {
        if (!pdoc) return false;
        if (!pdoc.hidden) return true;
        if (!user) return false;
        return user.permissions.viewHidden || pdoc.owner === user.id;
    }

    async createProblemDoc(
        domainId: string,
        uid: number,
        manifest: any,
        options: { problemId?: number; hidden?: boolean } = {},
    ): Promise<number> {
        const docId = options.problemId ?? (await this.nextProblemId(domainId));
        await this.problems.updateOne(
            { domainId, docId },
            {
                $setOnInsert: {
                    domainId,
                    docId,
                    title: manifest.title,
                    content: manifest.statement?.vi || '',
                    tag: manifest.tags || [],
                    hidden: options.hidden ?? true,
                    owner: uid,
                    codenavi: { managed: true },
                    createdAt: date(),
                },
            },
            { upsert: true },
        );
        return docId;
    }

    async getBookmark(domainId: string, pid: number, uid: number): Promise<boolean> {
        if (!uid) return false;
        const row = await this.bookmarks.findOne({ domainId, pid, uid });
        return !!row?.star;
    }

    async setBookmark(domainId: string, pid: number, uid: number, bookmarked: boolean): Promise<void> {
        await this.bookmarks.updateOne(
            { domainId, pid, uid },
            { $set: { star: bookmarked, updatedAt: date() } },
            { upsert: true },
        );
    }

    async createContest(domainId: string, uid: number, raw: any) {
        const input = contestDomain.validateContestPayload(raw);
        for (const problemId of input.problemIds) {
            const pdoc = await this.getProblemDoc(domainId, problemId);
            const revision = pdoc ? await this.activeRevision(domainId, problemId) : null;
            if (!pdoc || pdoc.hidden === true || !revision) {
                domain.fail('CONTEST_PROBLEM_UNAVAILABLE', 400);
            }
        }
        const now = date();
        const contest = {
            _id: randomUUID(),
            domainId,
            ...input,
            status: 'published',
            createdBy: uid,
            createdAt: now,
            updatedAt: now,
        };
        await this.contests.insertOne(contest);
        await this.log(domainId, uid, 'contest.create', contest._id);
        return contestDomain.publicContest(contest, { participantCount: 0, canManage: true, now });
    }

    async listContests(domainId: string, user: AuthUser | null) {
        const [rows, total] = await Promise.all([
            this.contests
                .find({ domainId, status: 'published' })
                .sort({ startAt: -1 })
                .limit(100)
                .toArray(),
            this.contests.countDocuments({ domainId, status: 'published' }),
        ]);
        const contestIds = rows.map((contest: any) => contest._id);
        const registrations = contestIds.length
            ? await this.contestRegistrations
                  .find({ domainId, contestId: { $in: contestIds } })
                  .project({ contestId: 1, uid: 1 })
                  .toArray()
            : [];
        const participantCounts = new Map<string, number>();
        const registeredContestIds = new Set<string>();
        for (const registration of registrations) {
            participantCounts.set(registration.contestId, (participantCounts.get(registration.contestId) || 0) + 1);
            if (user?.id && registration.uid === user.id) registeredContestIds.add(registration.contestId);
        }
        const items = rows.map((contest: any) => contestDomain.publicContest(contest, {
            participantCount: participantCounts.get(contest._id) || 0,
            registered: registeredContestIds.has(contest._id),
            canManage: !!user && (user.permissions.rejudge || contest.createdBy === user.id),
        }));
        return { items, total };
    }

    async contestById(domainId: string, contestId: string) {
        contestDomain.validateContestId(contestId);
        const contest = await this.contests.findOne({ _id: contestId, domainId });
        if (!contest || contest.status === 'archived') domain.fail('CONTEST_NOT_FOUND', 404);
        return contest;
    }

    async contestDetail(domainId: string, contestId: string, user: AuthUser | null) {
        const contest = await this.contestById(domainId, contestId);
        const [participantCount, registration] = await Promise.all([
            this.contestRegistrations.countDocuments({ domainId, contestId: contest._id }),
            user?.id
                ? this.contestRegistrations.findOne({ domainId, contestId: contest._id, uid: user.id })
                : Promise.resolve(null),
        ]);
        const problems = await Promise.all(
            contest.problemIds.map(async (problemId: number) => {
                const [pdoc, revision] = await Promise.all([
                    this.getProblemDoc(domainId, problemId),
                    this.activeRevision(domainId, problemId),
                ]);
                const available = !!pdoc && !!revision && this.canViewProblem(pdoc, user);
                return {
                    problemId,
                    available,
                    title: available ? revision.manifest.title : null,
                    mode: available ? revision.manifest.mode : null,
                    difficulty: available ? revision.manifest.difficulty : null,
                };
            }),
        );
        return {
            ...contestDomain.publicContest(contest, {
                participantCount,
                registered: !!registration,
                canManage: !!user && (user.permissions.rejudge || contest.createdBy === user.id),
            }),
            problems,
        };
    }

    async registerContest(domainId: string, contestId: string, user: AuthUser) {
        const contest = await this.contestById(domainId, contestId);
        if (!user.permissions.submit) domain.fail('PERMISSION_DENIED', 403);
        if (contestDomain.contestState(contest, date()) === 'ended') domain.fail('CONTEST_ENDED', 409);
        const now = date();
        await this.contestRegistrations.updateOne(
            { domainId, contestId: contest._id, uid: user.id },
            {
                $setOnInsert: {
                    domainId,
                    contestId: contest._id,
                    uid: user.id,
                    displayName: String(user.name || `User ${user.id}`).slice(0, 120),
                    joinedAt: now,
                },
            },
            { upsert: true },
        );
        const registration = await this.contestRegistrations.findOne({
            domainId,
            contestId: contest._id,
            uid: user.id,
        });
        if (!registration) domain.fail('CONTEST_REGISTRATION_UNAVAILABLE', 500);
        const participantCount = await this.contestRegistrations.countDocuments({
            domainId,
            contestId: contest._id,
        });
        return {
            contestId: contest._id,
            registered: true,
            joinedAt: registration.joinedAt,
            participantCount,
        };
    }

    async archiveContest(domainId: string, contestId: string, uid: number, staff = false) {
        const contest = await this.contestById(domainId, contestId);
        if (!staff && contest.createdBy !== uid) domain.fail('PERMISSION_DENIED', 403);
        const result = await this.contests.updateOne(
            { _id: contest._id, domainId, status: 'published' },
            { $set: { status: 'archived', archivedAt: date(), updatedAt: date() } },
        );
        if (!result.matchedCount) domain.fail('CONTEST_NOT_FOUND', 404);
        await this.log(domainId, uid, 'contest.archive', contest._id);
        return { contestId: contest._id, status: 'archived' };
    }

    async contestScoreboard(
        domainId: string,
        contestId: string,
        includeFrozenOut = false,
        now = date(),
    ) {
        const contest = await this.contestById(domainId, contestId);
        const registrations = await this.contestRegistrations
            .find({ domainId, contestId: contest._id })
            .sort({ joinedAt: 1, uid: 1 })
            .toArray();
        const records = await this.records
            .find({
                domainId,
                pid: { $in: contest.problemIds },
                'codenavi.purpose': 'submit',
                'codenavi.lifecycle': 'finished',
                'codenavi.createdAt': { $gte: contest.startAt, $lt: contest.endAt },
            })
            .project({ _id: 1, uid: 1, pid: 1, codenavi: 1 })
            .sort({ 'codenavi.createdAt': 1, _id: 1 })
            .toArray();
        const board = contestDomain.computeScoreboard(contest, registrations, records, now, includeFrozenOut);
        return {
            ...board,
            projection: {
                authoritativeRecords: records.length,
                replaySafe: true,
                source: 'finished-submit-records',
            },
        };
    }

    async touchUser(domainId: string, user: AuthUser) {
        if (!user?.id) return;
        const cacheKey = `${domainId}:${user.id}`;
        const lastTouch = this.profileTouchCache.get(cacheKey) || 0;
        if (Date.now() - lastTouch < 5 * 60 * 1000) return;
        if (!this.profileTouchCache.has(cacheKey) && this.profileTouchCache.size >= 5000) {
            this.profileTouchCache.delete(this.profileTouchCache.keys().next().value);
        }
        this.profileTouchCache.set(cacheKey, Date.now());
        const now = date();
        const displayName = String(user.name || `User ${user.id}`).slice(0, 120);
        try {
            await this.userProfiles.updateOne(
                { domainId, uid: user.id },
                {
                    $set: { displayName, lastSeenAt: now },
                    $setOnInsert: { domainId, uid: user.id, firstSeenAt: now },
                },
                { upsert: true },
            );
        } catch {
            this.profileTouchCache.delete(cacheKey);
        }
    }

    async leaderboard(domainId: string, limit = 50, now = date()) {
        const publicProblems = await this.problems
            .find({ domainId, hidden: { $ne: true } })
            .project({ docId: 1 })
            .toArray();
        const publicPids = new Set(publicProblems.map((pdoc: any) => pdoc.docId));
        const records = await this.records
            .find({
                domainId,
                'codenavi.purpose': 'submit',
                'codenavi.lifecycle': 'finished',
            })
            .project({ uid: 1, pid: 1, codenavi: 1 })
            .sort({ 'codenavi.createdAt': 1, _id: 1 })
            .toArray();
        const scoped = records.filter((record: any) => publicPids.has(record.pid));
        const uids = [...new Set(scoped.map((record: any) => record.uid))];
        const profiles = uids.length
            ? await this.userProfiles
                  .find({ domainId, uid: { $in: uids } })
                  .project({ uid: 1, displayName: 1 })
                  .toArray()
            : [];
        const board = leaderboardDomain.computeLeaderboard(scoped, profiles, now);
        return {
            generatedAt: board.generatedAt,
            total: board.rows.length,
            items: board.rows.slice(0, limit),
            projection: {
                authoritativeRecords: scoped.length,
                replaySafe: true,
                source: 'finished-public-submit-records',
            },
        };
    }

    async listClarifications(domainId: string, contestId: string, user: AuthUser | null) {
        const contest = await this.contestById(domainId, contestId);
        const registration = user?.id
            ? await this.contestRegistrations.findOne({ domainId, contestId: contest._id, uid: user.id })
            : null;
        const canManage = !!user && (user.permissions.rejudge || contest.createdBy === user.id);
        const items = await this.contestClarifications
            .find({ domainId, contestId: contest._id })
            .sort({ createdAt: -1, _id: -1 })
            .limit(100)
            .toArray();
        return {
            items,
            canManage,
            canAsk:
                !!user?.id &&
                contestDomain.contestState(contest, date()) === 'running' &&
                (!!registration || canManage),
        };
    }

    async createClarification(domainId: string, contestId: string, user: AuthUser, raw: any) {
        const input = contestDomain.validateClarificationPayload(raw);
        const contest = await this.contestById(domainId, contestId);
        const staff = user.permissions.rejudge || contest.createdBy === user.id;
        if (input.kind === 'announcement' && !staff) domain.fail('PERMISSION_DENIED', 403);
        const kind = staff ? input.kind : 'question';
        if (kind === 'question') {
            if (!user.permissions.submit) domain.fail('PERMISSION_DENIED', 403);
            if (contestDomain.contestState(contest, date()) !== 'running') domain.fail('CONTEST_NOT_RUNNING', 409);
            if (!staff) {
                const registration = await this.contestRegistrations.findOne({
                    domainId,
                    contestId: contest._id,
                    uid: user.id,
                });
                if (!registration) domain.fail('PERMISSION_DENIED', 403);
            }
        }
        const now = date();
        const clarification = {
            _id: randomUUID(),
            domainId,
            contestId: contest._id,
            uid: user.id,
            displayName: String(user.name || `User ${user.id}`).slice(0, 120),
            kind,
            body: input.body,
            answer: null,
            answeredBy: null,
            answeredAt: null,
            createdAt: now,
            updatedAt: now,
        };
        await this.contestClarifications.insertOne(clarification);
        await this.log(domainId, user.id, `contest.clarification.${kind}`, contest._id);
        return clarification;
    }

    async answerClarification(domainId: string, contestId: string, clarificationId: string, user: AuthUser, raw: any) {
        const input = contestDomain.validateClarificationPayload(raw, true);
        contestDomain.validateContestId(clarificationId);
        const contest = await this.contestById(domainId, contestId);
        if (!(user.permissions.rejudge || contest.createdBy === user.id)) domain.fail('PERMISSION_DENIED', 403);
        const clarification = await this.contestClarifications.findOne({
            _id: clarificationId,
            domainId,
            contestId: contest._id,
        });
        if (!clarification || clarification.kind !== 'question') domain.fail('CLARIFICATION_NOT_FOUND', 404);
        if (clarification.answer) {
            if (clarification.answer === input.answer) return clarification;
            domain.fail('CLARIFICATION_ALREADY_ANSWERED', 409);
        }
        const now = date();
        const answeredBy = String(user.name || `User ${user.id}`).slice(0, 120);
        const result = await this.contestClarifications.updateOne(
            { _id: clarification._id, domainId, contestId: contest._id, answer: null },
            {
                $set: {
                    answer: input.answer,
                    answeredBy,
                    answeredAt: now,
                    updatedAt: now,
                },
            },
        );
        if (!result.matchedCount) domain.fail('CLARIFICATION_ALREADY_ANSWERED', 409);
        await this.log(domainId, user.id, 'contest.clarification.answer', contest._id);
        return {
            ...clarification,
            answer: input.answer,
            answeredBy,
            answeredAt: now,
            updatedAt: now,
        };
    }

    async catalog(domainId: string, user: AuthUser, options: any = {}) {
        if (!user.permissions.viewProblem) domain.fail('PERMISSION_DENIED', 403);
        const page = Math.max(1, Math.min(100000, Math.floor(Number(options.page)) || 1));
        const pageSize = 20;
        const query = String(options.q || '').trim().slice(0, 100);
        const tag = options.tag ? String(options.tag).slice(0, 50) : undefined;
        const difficulty = ['easy', 'medium', 'hard'].includes(options.difficulty)
            ? options.difficulty
            : undefined;
        const mode = domain.MODES.includes(options.mode) ? options.mode : undefined;
        const progress = ['unattempted', 'attempted', 'solved'].includes(options.progress)
            ? options.progress
            : undefined;

        const { items: rawItems, total } = await this.store.catalogQuery({
            domainId,
            uid: user.id,
            includeHidden: user.permissions.viewHidden,
            q: query || undefined,
            tag,
            difficulty,
            mode,
            progress,
            page,
            pageSize,
        });

        const items = rawItems.map((entry) =>
            domain.publicProblem(entry.revision, entry.pdoc, {
                progress: entry.progress,
                bookmarked: entry.bookmarked,
                bestStars: entry.bestStars || 0,
            }),
        );
        return { items, total, page, pageSize };
    }

    async activeRevision(domainId: string, problemId: number) {
        const active = await this.publications.findOne({ domainId, problemId });
        if (!active || !active.revisionId) return null;
        return this.revisions.findOne({
            _id: active.revisionId,
            domainId,
            problemId,
            status: 'published',
        });
    }

    async revision(domainId: string, problemId: number, revisionId: string) {
        return this.revisions.findOne({ _id: revisionId, domainId, problemId });
    }

    async listRevisions(domainId: string, problemId: number, options: any = {}) {
        const { pageSize, before } = domain.parseRevisionPage(domainId, problemId, options);
        const query: any = { domainId, problemId };
        if (before) {
            query.$or = [
                { createdAt: { $lt: before.createdAt } },
                { createdAt: before.createdAt, _id: { $lt: before.revisionId } },
            ];
        }
        const rows = await this.revisions
            .find(query)
            .project({
                _id: 1,
                status: 1,
                digest: 1,
                createdAt: 1,
                createdBy: 1,
                publishedAt: 1,
                archivedAt: 1,
            })
            .collation({ locale: 'simple' })
            .sort({ createdAt: -1, _id: -1 })
            .limit(pageSize + 1)
            .toArray();
        const hasMore = rows.length > pageSize;
        const page = rows.slice(0, pageSize);
        const items = page.map(({ _id, status, digest, createdAt, createdBy, publishedAt, archivedAt }) => ({
            revisionId: _id,
            status,
            digest,
            createdAt,
            createdBy,
            ...(publishedAt !== undefined ? { publishedAt } : {}),
            ...(archivedAt !== undefined ? { archivedAt } : {}),
        }));
        return {
            items,
            pageSize,
            hasMore,
            nextCursor: hasMore ? domain.revisionPageCursor(domainId, problemId, page[page.length - 1]) : null,
        };
    }

    async createDraft(domainId: string, problemId: number, uid: number, rawManifest: any) {
        const manifest = domain.validateManifest(rawManifest);
        const revision = {
            _id: randomUUID(),
            domainId,
            problemId,
            manifest,
            digest: domain.digest(manifest),
            status: 'draft',
            createdBy: uid,
            createdAt: date(),
        };
        await this.revisions.insertOne(revision);
        await this.log(domainId, uid, 'revision.create', revision._id);
        return { revisionId: revision._id, digest: revision.digest, status: revision.status };
    }

    async validateDraft(domainId: string, problemId: number, revisionId: string, uid: number) {
        const revision = await this.revision(domainId, problemId, revisionId);
        if (!revision || revision.status !== 'draft') domain.fail('DRAFT_NOT_FOUND', 404);
        if (domain.digest(revision.manifest) !== revision.digest) domain.fail('REVISION_DIGEST_MISMATCH', 409);
        const manifest = domain.validateManifest(revision.manifest);
        const validationAttemptId = randomUUID();
        const claimed = await this.revisions.updateOne(
            {
                _id: revision._id,
                domainId,
                problemId,
                digest: revision.digest,
                status: 'draft',
                validationActive: { $ne: true },
                validationCleanupPending: { $ne: true },
            },
            {
                $set: {
                    validationActive: true,
                    validationAttemptId,
                    validationCleanupPending: false,
                    validationStartedAt: date(),
                    validationStartedBy: uid,
                },
                $unset: { validationFinishedAt: '' },
            },
        );
        if (!claimed.modifiedCount) domain.fail('VALIDATION_STILL_ACTIVE', 409);
        const fence = { _id: revision._id, domainId, problemId, validationActive: true, validationAttemptId };
        const key = `validation:${revision._id}:${validationAttemptId}`;
        let cleanupConfirmed = true;
        try {
            const runtimes: Record<string, any> = {};
            for (const runtimeId of manifest.runtimes) {
                const capability = this.capabilities.get(`${manifest.mode}:${runtimeId}`);
                if (!capability?.verified || !capability.cancellationSafe) {
                    domain.fail('CAPABILITY_UNAVAILABLE', 503);
                }
                const controller = new AbortController();
                this.controllers.set(key, controller);
                const budgetMs = Math.min(
                    120000,
                    manifest.limits.compileMs + manifest.limits.wallMs * manifest.testcases.length + 10000,
                );
                const timer = setTimeout(() => controller.abort(), budgetMs);
                try {
                    const makeJob = (source: string) => ({
                        contractVersion: CONTRACT_VERSION,
                        recordId: new ObjectId().toHexString(),
                        domainId,
                        attemptId: randomUUID(),
                        generation: 1,
                        leaseToken: domain.newLease(),
                        sequence: 1,
                        revisionId,
                        source,
                        runtimeId,
                        mode: manifest.mode,
                        purpose: 'validate',
                        execution: this.execution(manifest, 'validate'),
                    });
                    const reference = domain.sanitizeResult(
                        await capability.execute(makeJob(manifest.referenceSolutions[runtimeId]), controller.signal),
                    );
                    if (reference.verdict !== 'AC' || controller.signal.aborted) {
                        domain.fail('REFERENCE_VALIDATION_FAILED', 422);
                    }
                    const repeated = domain.sanitizeResult(
                        await capability.execute(makeJob(manifest.referenceSolutions[runtimeId]), controller.signal),
                    );
                    if (repeated.verdict !== 'AC' || controller.signal.aborted) {
                        domain.fail('REFERENCE_NOT_STABLE', 422);
                    }
                    for (const source of manifest.mutantSolutions[runtimeId]) {
                        const mutant = domain.sanitizeResult(
                            await capability.execute(makeJob(source), controller.signal),
                        );
                        if (mutant.verdict !== 'WA' || controller.signal.aborted) {
                            domain.fail('MUTANT_NOT_REJECTED', 422);
                        }
                    }
                    runtimes[runtimeId] = {
                        executorVersion: capability.version,
                        runtimeDigest: capability.runtimeDigest,
                        referencePassed: true,
                        mutantsRejected: true,
                        evidenceRef: capability.evidenceRef,
                    };
                } finally {
                    clearTimeout(timer);
                    controller.abort();
                    this.controllers.delete(key);
                }
            }
            const certificate = {
                contractVersion: CONTRACT_VERSION,
                manifestDigest: revision.digest,
                runtimes,
                validatedAt: date(),
                validatedBy: uid,
            };
            const result = await this.revisions.updateOne(
                { ...fence, digest: revision.digest, status: 'draft' },
                { $set: { status: 'validated', certificate } },
            );
            if (!result.modifiedCount) domain.fail('REVISION_CONFLICT', 409);
            await this.log(domainId, uid, 'revision.validate', revisionId);
            return { revisionId, status: 'validated', runtimes: Object.keys(runtimes) };
        } catch (error: any) {
            if (error?.cleanupPending === true) {
                cleanupConfirmed = false;
                await this.revisions.updateOne(fence, { $set: { validationCleanupPending: true } });
            }
            throw error;
        } finally {
            if (cleanupConfirmed) {
                await this.revisions.updateOne(fence, {
                    $set: {
                        validationActive: false,
                        validationCleanupPending: false,
                        validationFinishedAt: date(),
                    },
                });
            }
        }
    }

    async activeValidationCount(domainId: string) {
        return this.revisions.countDocuments({
            domainId,
            $or: [{ validationActive: true }, { validationCleanupPending: true }],
        });
    }

    private async problemVisibility(domainId: string, problemId: number, epoch: number, hidden: boolean) {
        await this.problems.updateOne(
            {
                domainId,
                docId: problemId,
                $or: [{ 'codenavi.epoch': { $exists: false } }, { 'codenavi.epoch': { $lte: epoch } }],
            },
            { $set: { hidden, 'codenavi.managed': true, 'codenavi.epoch': epoch } },
        );
    }

    private async publicationLock<T>(domainId: string, problemId: number, action: (lock: any) => Promise<T>) {
        try {
            await this.publications.updateOne(
                { domainId, problemId },
                { $setOnInsert: { domainId, problemId, epoch: 0 } },
                { upsert: true },
            );
        } catch (error: any) {
            if (error.code !== 11000) throw error;
        }
        const lockToken = domain.newLease();
        const lock = await this.publications.findOneAndUpdate(
            {
                domainId,
                problemId,
                $or: [{ lockUntil: { $exists: false } }, { lockUntil: { $lte: date() } }],
            },
            { $set: { lockToken, lockUntil: new Date(Date.now() + 30000) }, $inc: { epoch: 1 } },
            { returnDocument: 'after' },
        );
        if (!lock) domain.fail('PUBLICATION_BUSY', 409);
        try {
            return await action(lock);
        } finally {
            await this.publications.updateOne(
                { domainId, problemId, lockToken },
                { $unset: { lockToken: '', lockUntil: '' } },
            );
        }
    }

    async publish(domainId: string, problemId: number, revisionId: string, uid: number) {
        return this.publicationLock(domainId, problemId, async (lock) => {
            const revision = await this.revision(domainId, problemId, revisionId);
            if (!revision || !['validated', 'published'].includes(revision.status)) {
                domain.fail('VALIDATED_REVISION_REQUIRED', 409);
            }
            if (
                domain.digest(revision.manifest) !== revision.digest ||
                !domain.certificateValid(revision, await this.sharedCapabilityMap(revision.certificate))
            ) {
                domain.fail('CERTIFICATE_INVALID', 409);
            }
            const changed = await this.revisions.updateOne(
                {
                    _id: revision._id,
                    status: { $in: ['validated', 'published'] },
                    $or: [{ controlEpoch: { $exists: false } }, { controlEpoch: { $lte: lock.epoch } }],
                },
                {
                    $set: {
                        status: 'published',
                        controlEpoch: lock.epoch,
                        publishedAt: date(),
                        publishedBy: uid,
                    },
                },
            );
            if (!changed.matchedCount) domain.fail('REVISION_CONFLICT', 409);
            const active = await this.publications.updateOne(
                {
                    domainId,
                    problemId,
                    epoch: lock.epoch,
                    lockToken: lock.lockToken,
                    lockUntil: { $gt: date() },
                },
                { $set: { revisionId, digest: revision.digest, updatedAt: date(), updatedBy: uid } },
            );
            if (!active.matchedCount) domain.fail('PUBLICATION_LEASE_EXPIRED', 409);
            await this.problemVisibility(domainId, problemId, lock.epoch, false);
            await this.log(domainId, uid, 'revision.publish', revisionId);
            return { revisionId, status: 'published' };
        });
    }

    async archive(domainId: string, problemId: number, revisionId: string, uid: number) {
        return this.publicationLock(domainId, problemId, async (lock) => {
            const revision = await this.revision(domainId, problemId, revisionId);
            if (!revision) domain.fail('REVISION_NOT_FOUND', 404);
            const current = await this.publications.findOne({ domainId, problemId, revisionId });
            if (current) {
                const removed = await this.publications.updateOne(
                    {
                        domainId,
                        problemId,
                        revisionId,
                        epoch: lock.epoch,
                        lockToken: lock.lockToken,
                        lockUntil: { $gt: date() },
                    },
                    {
                        $unset: { revisionId: '', digest: '' },
                        $set: { updatedAt: date(), updatedBy: uid },
                    },
                );
                if (!removed.matchedCount) domain.fail('PUBLICATION_LEASE_EXPIRED', 409);
                await this.problemVisibility(domainId, problemId, lock.epoch, true);
            }
            const archived = await this.revisions.updateOne(
                {
                    _id: revision._id,
                    $or: [{ controlEpoch: { $exists: false } }, { controlEpoch: { $lte: lock.epoch } }],
                },
                {
                    $set: {
                        status: 'archived',
                        controlEpoch: lock.epoch,
                        archivedAt: date(),
                        archivedBy: uid,
                    },
                },
            );
            if (!archived.matchedCount) domain.fail('REVISION_CONFLICT', 409);
            await this.log(domainId, uid, 'revision.archive', revisionId);
            return { revisionId, status: 'archived' };
        });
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
        const admissionCapabilities = await this.sharedCapabilityMap(revision.certificate);
        if (!domain.certificateValidForRuntime(revision, request.runtimeId, admissionCapabilities)) {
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
                if (pending + pendingOperations >= (this.config.maxPending || 1000)) domain.fail('QUEUE_OVERLOADED', 429);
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
            if (operation) await this.materializeOperation(operation);
        }
        if (!operation) domain.fail('SUBMISSION_RECOVERY_PENDING', 503);
        if (operation.fingerprint !== fingerprint) domain.fail('IDEMPOTENCY_CONFLICT', 409);
        await this.materializeOperation(operation);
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
        const revision = await this.revision(record.domainId, record.pid, c.revisionId);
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
        const rejudgeCapabilities = revision ? await this.sharedCapabilityMap(revision.certificate) : new Map();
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
        const execution = this.execution(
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
            const claimedTasks = await this.queue.find({ type: 'codenavi', status: 'claimed' }).limit(100).toArray();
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
            const queued = await this.records.find({ 'codenavi.lifecycle': 'queued' }).limit(100).toArray();
            for (const record of queued) await this.enqueue(record);
        } finally {
            this.reconcileRunning = false;
        }
    }
}
