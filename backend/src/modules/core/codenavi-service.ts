import { createRequire } from 'node:module';
import type { AuthUser } from '../../domain/constants.ts';
import { type CollectionLike, type Store } from '../../repositories/store.ts';
import { LiveContestService } from '../contest/live-contest-service.ts';
import { ProfileService } from '../identity/profile-service.ts';
import { LeaderboardService } from '../leaderboard/leaderboard-service.ts';
import type { Executor } from '../judges/executor-types.ts';
import { ProblemService } from '../problems/problem-service.ts';
import { RevisionService } from '../revision/revision-service.ts';
import { AuditService } from '../audit/audit-service.ts';
import { AuthoringService } from '../authoring/authoring-service.ts';
import { JudgeOrchestrator } from '../judging/judge-orchestrator.ts';
import { SubmissionService } from '../submissions/submission-service.ts';
import { buildExecutionPayload } from '../submissions/execution-factory.ts';

const require = createRequire(import.meta.url);
const domain = require('../../domain/validation.cjs');

export type { Executor } from '../judges/executor-types.ts';

export interface CoreConfig {
    worker?: boolean;
    concurrency?: number;
    leaseMs?: number;
    maxPending?: number;
}

const date = () => new Date();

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

    private readonly contestService: LiveContestService;
    private readonly profileService: ProfileService;
    private readonly leaderboardService: LeaderboardService;
    private readonly problemService: ProblemService;
    private readonly revisionService: RevisionService;
    private readonly auditService: AuditService;
    private readonly authoringService: AuthoringService;
    private readonly judgeOrchestrator: JudgeOrchestrator;
    private readonly submissionService: SubmissionService;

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
        });
        this.revisionService = new RevisionService({
            revisions: this.revisions,
            publications: this.publications,
        });
        this.auditService = new AuditService(this.audit);
        this.authoringService = new AuthoringService(this);
        this.judgeOrchestrator = new JudgeOrchestrator({
            config,
            operations: this.operations,
            records: this.records,
            queue: this.queue,
            histories: this.histories,
            capabilities: this.capabilities,
            controllers: this.controllers,
            revision: (domainId, problemId, revisionId) => this.revision(domainId, problemId, revisionId),
            execution: (manifest, purpose, input) => this.execution(manifest, purpose, input),
        });
        this.submissionService = new SubmissionService({
            config,
            operations: this.operations,
            records: this.records,
            queue: this.queue,
            histories: this.histories,
            capabilities: this.capabilities,
            controllers: this.controllers,
            revision: (domainId, problemId, revisionId) => this.revision(domainId, problemId, revisionId),
            activeRevision: (domainId, problemId) => this.activeRevision(domainId, problemId),
            execution: (manifest, purpose, input) => this.execution(manifest, purpose, input),
            materializeOperation: (operation) => this.materializeOperation(operation),
            enqueue: (record) => this.enqueue(record),
            log: (domainId, uid, action, subject) => this.log(domainId, uid, action, subject),
        });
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
            this.histories.createIndex({ rid: 1, 'codenavi.generation': 1 }, { unique: true }),
            this.contests.createIndex({ domainId: 1, status: 1, startAt: -1 }),
            this.contestRegistrations.createIndex({ domainId: 1, contestId: 1, uid: 1 }, { unique: true }),
            this.contestRegistrations.createIndex({ domainId: 1, contestId: 1, joinedAt: 1 }),
            this.contestClarifications.createIndex({ domainId: 1, contestId: 1, createdAt: -1 }),
            this.userProfiles.createIndex({ domainId: 1, uid: 1 }, { unique: true }),
            this.audit.createIndex({ domainId: 1, createdAt: -1 }),
            this.audit.createIndex({ domainId: 1, action: 1, createdAt: -1 }),
        ]);

        await this.judgeOrchestrator.start();
    }

    async destroy() {
        await this.judgeOrchestrator.destroy();
    }

    async drainQueue() {
        return this.judgeOrchestrator.drainQueue();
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
        await this.auditService.log(domainId, uid, action, subject);
    }

    async auditLog(domainId: string, options: { action?: string; uid?: number; limit?: number } = {}) {
        return this.auditService.list(domainId, options);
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
        return this.revisionService.activeRevision(domainId, problemId);
    }

    async revision(domainId: string, problemId: number, revisionId: string) {
        return this.revisionService.revision(domainId, problemId, revisionId);
    }

    async listRevisions(domainId: string, problemId: number, options: any = {}) {
        return this.revisionService.listRevisions(domainId, problemId, options);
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
        return buildExecutionPayload(manifest, purpose, input);
    }

    async submit(domainId: string, uid: number, purpose: 'run' | 'submit', body: any) {
        return this.submissionService.submit(domainId, uid, purpose, body);
    }

    async materializeOperation(operation: any) {
        return this.judgeOrchestrator.materializeOperation(operation);
    }

    async enqueue(record: any) {
        return this.judgeOrchestrator.enqueue(record);
    }

    async executeTask(task: any) {
        return this.judgeOrchestrator.executeTask(task);
    }

    async finalize(identity: any, sequence: number, raw: any) {
        return this.judgeOrchestrator.finalize(identity, sequence, raw);
    }

    async getRecord(domainId: string, rid: string, uid: number, staff = false) {
        return this.submissionService.getRecord(domainId, rid, uid, staff);
    }

    async history(domainId: string, uid: number, problemId?: number, page = 1) {
        return this.submissionService.history(domainId, uid, problemId, page);
    }

    async cancel(domainId: string, rid: string, uid: number, staff = false) {
        return this.submissionService.cancel(domainId, rid, uid, staff);
    }

    async rejudge(domainId: string, rid: string, uid: number, revisionId?: string) {
        return this.submissionService.rejudge(domainId, rid, uid, revisionId);
    }

    async progress(domainId: string, uid: number, problemId: number) {
        return this.submissionService.progress(domainId, uid, problemId);
    }

    async bestStars(domainId: string, uid: number, problemId: number) {
        return this.submissionService.bestStars(domainId, uid, problemId);
    }

    async reconcile() {
        return this.judgeOrchestrator.reconcile();
    }

}
