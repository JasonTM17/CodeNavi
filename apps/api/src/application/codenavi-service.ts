import type { AuthUser } from '../domain/constants.ts';
import type { CollectionLike, Store } from '../platform/store.ts';
import type { AdmissionLockTier, AdmissionOutcome, RejudgeActor, SubmitOptions } from '../contexts/submission/service/submission-context.ts';
import type {
    AuthoringPort,
    Executor,
    JudgePort,
    PipelinePort,
    ProblemReadPort,
    SubmissionAdmissionReadPort,
    SubmissionRecordReadPort,
} from '../platform/contracts/ports.ts';
import { AuditService } from '../contexts/audit/service/audit-service.ts';
import { CatalogService } from '../contexts/catalog/service/catalog-service.ts';
import { AuthoringContext, type PublicationChangedHook } from '../contexts/authoring/service/authoring-context.ts';
import { SubmissionContext } from '../contexts/submission/service/submission-context.ts';
import { JudgingContext } from '../contexts/judging/service/judging-context.ts';
import { LeaderboardService } from '../contexts/leaderboard/service/leaderboard-service.ts';
import { ContestContext } from '../contexts/contest/service/contest-context.ts';
import { GameContext } from '../contexts/game/service/game-context.ts';
import { campaignFromCatalogs } from '../bootstrap/content/campaign-catalog.ts';

export interface CoreTelemetry {
    onAdmission?: (event: { outcome: AdmissionOutcome; purpose: 'run' | 'submit' }) => void;
    onLockWait?: (event: { tier: AdmissionLockTier; waitSeconds: number }) => void;
    onVerdict?: (event: { mode: string; purpose: string; verdict: string }) => void;
    /**
     * A worker claimed a queued task. `createdAt` is the enqueue instant, so the
     * composition root can record the real wait instead of guessing it.
     */
    onClaim?: (event: { capabilityKey: string; createdAt: unknown }) => void;
    /** One judge phase finished; `total` brackets the whole attempt. */
    onPhase?: (event: { mode: string; runtimeId: string; phase: string; seconds: number }) => void;
    /** A lease renewal could not be confirmed; the attempt was aborted. */
    onLeaseLost?: (event: { mode: string; runtimeId: string }) => void;
    /** An attempt entered or cleared an unconfirmed-cleanup state. */
    onCleanupUnconfirmed?: (event: { mode: string; count: number }) => void;
}

export interface CoreConfig {
    worker?: boolean;
    concurrency?: number;
    leaseMs?: number;
    maxPending?: number;
    maxPendingPerUser?: number;
    /** Content catalog root, used to derive the campaign manifest for the game projections. */
    problemsDir?: string;
    /** Generated campaign manifest; preferred over the derived view when it exists. */
    campaignFile?: string;
    /**
     * Identity re-check owned by the composition root: confirms the HTTP session
     * still resolves to `uid` immediately before an admission write. Omitted by
     * processes and fixtures that do not own identity.
     */
    assertSessionActive?: (domainId: string, sid: string, uid: number) => Promise<boolean>;
    /**
     * Post-commit authoring publication listener (publish/archive/restore).
     * Failures never roll back or block a committed publication write.
     */
    onPublicationChanged?: PublicationChangedHook;
    telemetry?: CoreTelemetry;
}

const date = () => new Date();


export class CodeNaviService {
    public gameRuns: CollectionLike<any>;
    public gameHintUnlocks: CollectionLike<any>;
    public capabilities: Map<string, Executor>;
    public controllers: Map<string, AbortController>;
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

    public readonly store: Store;
    public config: CoreConfig;
    /**
     * Durable-replay seam. Held as an instance property, not a prototype
     * method, so an operator hook or a future remote client can replace the
     * materialization step after construction and have every caller observe it.
     */
    public materializeOperation: (operation: any) => Promise<any>;

    /**
     * Post-commit authoring publication hook forwarded from `AuthoringContext`.
     * Defaults to `config.onPublicationChanged` and can be replaced per instance
     * without reaching into the private authoring context.
     */
    public onPublicationChanged?: PublicationChangedHook;

    private readonly auditContext: AuditService;
    private readonly catalogContext: CatalogService;
    private readonly authoringContext: AuthoringContext;
    private readonly submissionContext: SubmissionContext;
    private readonly judgingContext: JudgingContext;
    private readonly leaderboardContext: LeaderboardService;
    private readonly gameContext: GameContext;
    private readonly contestContext: ContestContext;

    /**
     * Composition root. Contexts are constructed with their dependencies as
     * injected ports, never by importing each other, so any one of them can be
     * lifted into a service by replacing its port with a remote client.
     */
    constructor(store: Store, config: CoreConfig = {}) {
        this.store = store;
        this.config = config;
        this.auditContext = new AuditService(store);
        this.catalogContext = new CatalogService(store);
        const authoringPort: AuthoringPort = {
            revision: (domainId, problemId, revisionId) =>
                this.authoringContext.revision(domainId, problemId, revisionId),
            activeRevision: (domainId, problemId) => this.authoringContext.activeRevision(domainId, problemId),
        };
        const judgePort: JudgePort = {
            execution: (manifest, purpose, input) => this.judgingContext.execution(manifest, purpose, input),
            localCapability: (mode, runtimeId) => this.judgingContext.localCapability(mode, runtimeId),
            capabilityMap: (certificate) => this.judgingContext.sharedCapabilityMap(certificate),
            trackController: (key, controller) => {
                this.judgingContext.controllers.set(key, controller);
            },
            releaseController: (key) => {
                this.judgingContext.controllers.delete(key);
            },
        };
        this.onPublicationChanged = config.onPublicationChanged;
        this.authoringContext = new AuthoringContext(store, {
            judge: judgePort,
            catalog: this.catalogContext,
            audit: this.auditContext,
            onPublicationChanged: (event) => {
                this.onPublicationChanged?.(event);
            },
        });
        const pipelinePort: PipelinePort = {
            capabilityMap: (certificate) => this.judgingContext.sharedCapabilityMap(certificate),
            enqueue: (record) => this.judgingContext.enqueue(record),
            abortAttempt: (recordId, attemptId) => this.judgingContext.abortAttempt(recordId, attemptId),
            dequeueAttempts: (recordId, generation) => this.judgingContext.dequeueAttempts(recordId, generation),
        };
        this.submissionContext = new SubmissionContext(store, {
            authoring: authoringPort,
            pipeline: pipelinePort,
            audit: this.auditContext,
            config,
            onAdmission: config.telemetry?.onAdmission,
            onLockWait: config.telemetry?.onLockWait,
            assertSessionActive: config.assertSessionActive,
            replayReservation: (operation) => this.materializeOperation(operation),
        });
        this.judgingContext = new JudgingContext(store, {
            authoring: authoringPort,
            recordStore: this.submissionContext.recordStore,
            config,
            onVerdict: config.telemetry?.onVerdict,
            onClaim: config.telemetry?.onClaim,
            onPhase: config.telemetry?.onPhase,
            onLeaseLost: config.telemetry?.onLeaseLost,
            onCleanupUnconfirmed: config.telemetry?.onCleanupUnconfirmed,
        });
        this.materializeOperation = (operation) => this.submissionContext.materializeOperation(operation);
        const submissionRecordRead: SubmissionRecordReadPort = this.submissionContext.repository;
        const problemRead: ProblemReadPort = this.catalogContext.repository;
        this.leaderboardContext = new LeaderboardService(store, {
            problems: problemRead,
            records: submissionRecordRead,
        });
        this.contestContext = new ContestContext(store, {
            getProblemDoc: (domainId, problemId) => this.catalogContext.getProblemDoc(domainId, problemId),
            canViewProblem: (pdoc, user) => this.catalogContext.canViewProblem(pdoc, user),
            activeRevision: (domainId, problemId) => this.authoringContext.activeRevision(domainId, problemId),
            records: submissionRecordRead,
            log: (domainId, uid, action, subject) => this.auditContext.log(domainId, uid, action, subject),
        });
        const submissionAdmissionRead: SubmissionAdmissionReadPort = this.submissionContext.repository;
        this.gameContext = new GameContext(store, {
            records: submissionRecordRead,
            admission: submissionAdmissionRead,
            campaign: () => campaignFromCatalogs(config.problemsDir, config.campaignFile),
            profiles: (domainId, uids) => this.leaderboardContext.repository.profiles(domainId, uids),
            log: (domainId, uid, action, subject) => this.auditContext.log(domainId, uid, action, subject),
        });
        this.audit = this.auditContext.repository.audit;
        this.problems = this.catalogContext.repository.problems;
        this.bookmarks = this.catalogContext.repository.bookmarks;
        this.revisions = this.authoringContext.repository.revisions;
        this.publications = this.authoringContext.repository.publications;
        this.records = this.submissionContext.repository.records;
        this.histories = this.submissionContext.repository.histories;
        this.operations = this.submissionContext.repository.operations;
        this.admissionLocks = this.submissionContext.repository.admissionLocks;
        this.queue = this.judgingContext.repository.tasks;
        this.capabilityRegistrations = this.judgingContext.repository.capabilityRegistrations;
        this.capabilities = this.judgingContext.capabilities;
        this.controllers = this.judgingContext.controllers;
        this.userProfiles = this.leaderboardContext.repository.userProfiles;
        this.contests = this.contestContext.repository.contests;
        this.contestRegistrations = this.contestContext.repository.contestRegistrations;
        this.contestClarifications = this.contestContext.repository.contestClarifications;
        this.gameRuns = this.gameContext.repository.gameRuns;
        this.gameHintUnlocks = this.gameContext.repository.gameHintUnlocks;
    }

    async initialize() {
        await Promise.all([
            this.catalogContext.createIndexes(),
            this.auditContext.createIndexes(),
            this.authoringContext.createIndexes(),
            this.submissionContext.createIndexes(),
            this.judgingContext.createIndexes(),
            this.leaderboardContext.createIndexes(),
            this.contestContext.createIndexes(),
            this.gameContext.createIndexes(),
        ]);

        await this.judgingContext.start();
    }

    async destroy() {
        await this.judgingContext.destroy();
    }

    async drainQueue() {
        return this.judgingContext.drainQueue();
    }

    async registerExecutor(mode: string, runtimeId: string, executor: Executor) {
        return this.judgingContext.registerExecutor(mode, runtimeId, executor);
    }

    async listSharedCapabilities() {
        return this.judgingContext.listSharedCapabilities();
    }

    sharedCapabilityMap(certificate?: any) {
        return this.judgingContext.sharedCapabilityMap(certificate);
    }

    listCapabilities() {
        return this.judgingContext.listCapabilities();
    }

    async log(domainId: string, uid: number, action: string, subject: string) {
        return this.auditContext.log(domainId, uid, action, subject);
    }

    async listAudit(domainId: string, options: { action?: string; uid?: number; limit?: number } = {}) {
        return this.auditContext.list(domainId, options);
    }

    async nextProblemId(domainId: string): Promise<number> {
        return this.catalogContext.nextProblemId(domainId);
    }

    async getProblemDoc(domainId: string, problemId: number) {
        return this.catalogContext.getProblemDoc(domainId, problemId);
    }

    canViewProblem(pdoc: any, user: AuthUser | null): boolean {
        return this.catalogContext.canViewProblem(pdoc, user);
    }

    async createProblemDoc(
        domainId: string,
        uid: number,
        manifest: any,
        options: { problemId?: number; hidden?: boolean } = {},
    ): Promise<number> {
        return this.catalogContext.createProblemDoc(domainId, uid, manifest, options);
    }

    async getBookmark(domainId: string, pid: number, uid: number): Promise<boolean> {
        return this.catalogContext.getBookmark(domainId, pid, uid);
    }

    async setBookmark(domainId: string, pid: number, uid: number, bookmarked: boolean): Promise<void> {
        return this.catalogContext.setBookmark(domainId, pid, uid, bookmarked);
    }

    async createContest(domainId: string, uid: number, raw: any) {
        return this.contestContext.createContest(domainId, uid, raw);
    }

    async listContests(domainId: string, user: AuthUser | null) {
        return this.contestContext.listContests(domainId, user);
    }

    async contestById(domainId: string, contestId: string) {
        return this.contestContext.contestById(domainId, contestId);
    }

    async contestDetail(domainId: string, contestId: string, user: AuthUser | null) {
        return this.contestContext.contestDetail(domainId, contestId, user);
    }

    async registerContest(domainId: string, contestId: string, user: AuthUser) {
        return this.contestContext.registerContest(domainId, contestId, user);
    }

    async archiveContest(domainId: string, contestId: string, uid: number, staff = false) {
        return this.contestContext.archiveContest(domainId, contestId, uid, staff);
    }

    async contestScoreboard(
        domainId: string,
        contestId: string,
        includeFrozenOut = false,
        now = date(),
    ) {
        return this.contestContext.contestScoreboard(domainId, contestId, includeFrozenOut, now);
    }

    async touchUser(domainId: string, user: AuthUser) {
        return this.leaderboardContext.touchUser(domainId, user);
    }

    async leaderboard(domainId: string, limit = 50, now = date()) {
        return this.leaderboardContext.leaderboard(domainId, limit, now);
    }

    async listClarifications(domainId: string, contestId: string, user: AuthUser | null) {
        return this.contestContext.listClarifications(domainId, contestId, user);
    }

    async createClarification(domainId: string, contestId: string, user: AuthUser, raw: any) {
        return this.contestContext.createClarification(domainId, contestId, user, raw);
    }

    async answerClarification(domainId: string, contestId: string, clarificationId: string, user: AuthUser, raw: any) {
        return this.contestContext.answerClarification(domainId, contestId, clarificationId, user, raw);
    }

    async catalog(domainId: string, user: AuthUser, options: any = {}) {
        return this.catalogContext.catalog(domainId, user, options);
    }

    async activeRevision(domainId: string, problemId: number) {
        return this.authoringContext.activeRevision(domainId, problemId);
    }

    async revision(domainId: string, problemId: number, revisionId: string) {
        return this.authoringContext.revision(domainId, problemId, revisionId);
    }

    async listRevisions(domainId: string, problemId: number, options: any = {}) {
        return this.authoringContext.listRevisions(domainId, problemId, options);
    }

    async createDraft(domainId: string, problemId: number, uid: number, rawManifest: any) {
        return this.authoringContext.createDraft(domainId, problemId, uid, rawManifest);
    }

    async validateDraft(domainId: string, problemId: number, revisionId: string, uid: number) {
        return this.authoringContext.validateDraft(domainId, problemId, revisionId, uid);
    }

    async activeValidationCount(domainId: string) {
        return this.authoringContext.activeValidationCount(domainId);
    }

    async publish(domainId: string, problemId: number, revisionId: string, uid: number) {
        return this.authoringContext.publish(domainId, problemId, revisionId, uid);
    }

    async archive(domainId: string, problemId: number, revisionId: string, uid: number) {
        return this.authoringContext.archive(domainId, problemId, revisionId, uid);
    }

    async refreshRevisionCertificate(revisionId: string, digest: string, certificate: any) {
        return this.authoringContext.repository.refreshRevisionCertificate(revisionId, digest, certificate);
    }

    async findRevisionById(revisionId: string) {
        return this.authoringContext.repository.findRevisionById(revisionId);
    }

    async findPublication(domainId: string, problemId: number) {
        return this.authoringContext.repository.findPublication(domainId, problemId);
    }

    async ensurePublishedRevision(revision: any) {
        return this.authoringContext.repository.ensurePublishedRevision(revision);
    }

    async upsertPublication(
        domainId: string,
        problemId: number,
        pointer: { revisionId: string; digest: string; epoch: number; updatedAt: Date; updatedBy: number },
    ) {
        return this.authoringContext.repository.upsertPublication(domainId, problemId, pointer);
    }

    async setProblemVisibility(domainId: string, problemId: number, epoch: number, hidden: boolean) {
        return this.catalogContext.setVisibility(domainId, problemId, epoch, hidden);
    }

    async submit(
        domainId: string,
        uid: number,
        purpose: 'run' | 'submit',
        body: any,
        options?: SubmitOptions,
    ) {
        return this.submissionContext.submit(domainId, uid, purpose, body, options);
    }

    async getRecord(domainId: string, rid: string, uid: number, staff = false) {
        return this.submissionContext.getRecord(domainId, rid, uid, staff);
    }

    async history(domainId: string, uid: number, problemId?: number, page = 1) {
        return this.submissionContext.history(domainId, uid, problemId, page);
    }

    async cancel(domainId: string, rid: string, uid: number, staff = false) {
        return this.submissionContext.cancel(domainId, rid, uid, staff);
    }

    async rejudge(domainId: string, rid: string, actor: RejudgeActor, revisionId?: string) {
        return this.submissionContext.rejudge(domainId, rid, actor, revisionId);
    }

    async enqueue(record: any) {
        return this.judgingContext.enqueue(record);
    }

    async executeTask(task: any) {
        return this.judgingContext.executeTask(task);
    }

    async finalize(identity: any, sequence: number, raw: any) {
        return this.judgingContext.finalize(identity, sequence, raw);
    }

    async progress(domainId: string, uid: number, problemId: number) {
        return this.leaderboardContext.progress(domainId, uid, problemId);
    }

    /** Campaign projections. Read-only replay of finished records through the progression spine. */
    async gameProfile(domainId: string, user: AuthUser) {
        return this.gameContext.profile(domainId, user);
    }

    async gameMap(domainId: string, user: AuthUser) {
        return this.gameContext.map(domainId, user);
    }

    async gameWeekly(domainId: string, user: AuthUser | null) {
        return this.gameContext.weekly(domainId, user);
    }

    async gameReserveRun(domainId: string, uid: number, levelId: string, topology: string, idempotencyKey?: string) {
        return this.gameContext.reserveRun(domainId, uid, levelId, topology, new Date(), idempotencyKey);
    }

    async gameCommitRun(domainId: string, uid: number, reservation: any, recordId?: unknown) {
        return this.gameContext.commitRun(domainId, uid, reservation, recordId);
    }

    async gameReleaseReservation(domainId: string, uid: number, reservation: any) {
        return this.gameContext.releaseReservation(domainId, uid, reservation);
    }

    async gameOpenHint(domainId: string, uid: number, levelId: string, tier: string) {
        return this.gameContext.openHint(domainId, uid, levelId, tier);
    }

    async bestStars(domainId: string, uid: number, problemId: number) {
        return this.leaderboardContext.bestStars(domainId, uid, problemId);
    }

    async reconcile() {
        return this.judgingContext.reconcile();
    }

}
