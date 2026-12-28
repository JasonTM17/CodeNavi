import type { AuthUser } from '../../domain/constants.ts';

/**
 * Shared kernel ports: the contracts every bounded context may depend on
 * without importing another context's implementation.
 */
export interface Executor {
    execute: (job: any, signal: AbortSignal) => Promise<any>;
    version: string;
    runtimeDigest: string;
    verified: boolean;
    cancellationSafe: boolean;
    customRunVerified?: boolean;
    evidenceRef: string;
}

/**
 * The judging capability surface other contexts are allowed to see. When
 * `contexts/judging` becomes a service this is replaced by an HTTP/gRPC client
 * implementing the same shape; no caller changes.
 */
export interface JudgePort {
    execution(manifest: any, purpose: string, input?: any): any;
    localCapability(mode: string, runtimeId: string): Executor | undefined;
    capabilityMap(certificate?: any): Promise<Map<string, Executor>>;
    trackController(key: string, controller: AbortController): void;
    releaseController(key: string): void;
}

/** Read access the contest/authoring contexts need from the catalog. */
export interface CatalogPort {
    getProblemDoc(domainId: string, problemId: number): Promise<any>;
    canViewProblem(pdoc: any, user: AuthUser | null): boolean;
    setVisibility(domainId: string, problemId: number, epoch: number, hidden: boolean): Promise<void>;
}

/**
 * Purpose-specific submission record reads exposed to other contexts' replay
 * and progression projections. SubmissionRepository owns every schema filter
 * and implements this port; no caller receives the raw `records` collection or
 * composes submission record queries itself.
 */
export interface SubmissionRecordReadPort {
    /**
     * Every finished submit record, projected to the replay reducer's fields only
     * (`uid`, `pid`, `codenavi.createdAt`, `codenavi.verdict`). A consumer that
     * needs another field must widen the projection in the repository, not read
     * the raw collection.
     */
    finishedSubmitRecords(domainId: string): Promise<any[]>;
    hasSolvedSubmission(domainId: string, uid: number, problemId: number): Promise<any | null>;
    hasSubmission(domainId: string, uid: number, problemId: number): Promise<any | null>;
    acceptedStarRows(domainId: string, uid: number, problemId: number): Promise<any[]>;
    scoreboardRecords(domainId: string, contest: any): Promise<any[]>;
    finishedCampaignRecords(domainId: string, uid: number, pillars: string[]): Promise<any[]>;
    weeklyCampaignRecords(domainId: string, modes: string[], problemIds: number[], start: Date, end: Date): Promise<any[]>;
}

/** Narrow contest scoreboard read over the submission record port. */
export type ContestRecordReadPort = Pick<SubmissionRecordReadPort, 'scoreboardRecords'>;

/** Narrow game campaign read over the submission record port. */
export type GameRecordReadPort = Pick<
    SubmissionRecordReadPort,
    'finishedCampaignRecords' | 'weeklyCampaignRecords'
>;

/** Narrow leaderboard replay read over the submission record port. */
export type LeaderboardRecordReadPort = Pick<
    SubmissionRecordReadPort,
    'finishedSubmitRecords' | 'hasSolvedSubmission' | 'hasSubmission' | 'acceptedStarRows'
>;

/**
 * Narrow admission evidence read used by game budget reconciliation. A game
 * reservation stores only the submit idempotency key hash; this port resolves
 * that key to the admitted operation's record and charged budget unit without
 * exposing the operations collection or widening SubmissionRecordReadPort.
 */
export interface SubmissionAdmissionReadPort {
    submitAdmissionByKeyHash(
        domainId: string,
        uid: number,
        keyHash: string,
    ): Promise<{ recordId: string; quotaUnitRef?: string } | null>;
}

/**
 * Read-only catalog problem read the leaderboard needs to scope its replay to
 * public problems. CatalogRepository owns the projection and visibility filter
 * and implements this port.
 */
export interface ProblemReadPort {
    publicProblemIds(domainId: string): Promise<Array<{ docId: number }>>;
}

/** Query input passed to the shared CatalogQueryPort. */
export interface CatalogQueryParams {
    domainId: string;
    uid: number;
    includeHidden: boolean;
    q?: string;
    tag?: string;
    difficulty?: string;
    mode?: string;
    progress?: string;
    page: number;
    pageSize: number;
}

/**
 * Read-only catalog query surface other contexts and callers depend on.
 * CatalogRepository owns the store query pass-through and implements this port.
 */
export interface CatalogQueryPort {
    catalogQuery(params: CatalogQueryParams): Promise<{ items: any[]; total: number }>;
}

/** Append-only audit trail port. */
export interface AuditPort {
    log(domainId: string, uid: number, action: string, subject: string): Promise<unknown>;
}

/** Published-manifest reads the submission and judging contexts depend on. */
export interface AuthoringPort {
    revision(domainId: string, problemId: number, revisionId: string): Promise<any>;
    activeRevision(domainId: string, problemId: number): Promise<any>;
}

/**
 * The queue-side surface the submission context needs. Extracting judging into
 * its own service replaces this with a client that enqueues over the wire and
 * signals cancellation, without touching `submit` / `cancel` / `rejudge`.
 */
export interface PipelinePort {
    capabilityMap(certificate?: any): Promise<Map<string, Executor>>;
    enqueue(record: any): Promise<void>;
    abortAttempt(recordId: any, attemptId: string): void;
    dequeueAttempts(recordId: any, generation: number): Promise<void>;
}

/** A session as every layer outside identity is allowed to see it. */
export interface IdentitySessionRecord {
    sid: string;
    csrfToken: string;
    user: AuthUser;
}

/**
 * The identity surface transport and the composition root depend on. Keeping
 * it a port means the HTTP layer never imports a concrete context class, and
 * `contexts/identity` can be lifted into an auth service whose client
 * implements this same shape.
 */
export interface IdentityPort {
    register(domainId: string, input: any): Promise<AuthUser>;
    authenticate(domainId: string, input: any): Promise<AuthUser>;
    createSession(domainId: string, user: AuthUser, options?: { devUser?: boolean }): Promise<IdentitySessionRecord>;
    resolveSession(domainId: string, sid: string, devLocal?: boolean): Promise<IdentitySessionRecord | null>;
    updateSessionUser(domainId: string, sid: string, user: AuthUser, devUser?: boolean): Promise<unknown>;
    revokeSession(domainId: string, sid: string): Promise<unknown>;
    changePassword(domainId: string, uid: number, currentPassword: string, newPassword: string): Promise<unknown>;
    requestPasswordReset(domainId: string, input: any): Promise<unknown>;
    resetPassword(domainId: string, token: string, password: string): Promise<unknown>;
    getEmailStatus(domainId: string, uid: number): Promise<{ email: string | null; verified: boolean }>;
    updateEmail(domainId: string, uid: number, input: any): Promise<unknown>;
    requestEmailVerification(domainId: string, uid: number): Promise<{ deliverable: boolean }>;
    verifyEmail(domainId: string, token: string): Promise<unknown>;
    resolveExternalIdentity(domainId: string, identity: any, profile: any): Promise<AuthUser>;
    listUsers(domainId: string, limit?: number): Promise<unknown>;
    setUserStatus(domainId: string, targetUid: number, status: unknown, actorUid: number): Promise<unknown>;
}

/**
 * External identity provider surface. Kept as a port so the HTTP edge depends on
 * the authorization-code contract, not on the JWKS/nonce implementation.
 */
export interface OidcPort {
    providerKeys(): string[];
    provider(key: string): { displayName?: string };
    startAuth(domainId: string, providerKey: string, redirectUri: string, sid: string): Promise<string>;
    validateCallback(
        domainId: string,
        providerKey: string,
        callback: { code: string | null; state: string | null },
        redirectUri: string,
        sid: string,
    ): Promise<{ identity: any; profile: any }>;
}

/**
 * Campaign manifest shapes. Declared in the shared kernel because the loader lives in
 * `bootstrap/` while the consumer is a context, and ADR 0009 forbids a context from
 * importing the wiring layer.
 */
export interface CampaignLevel {
    levelId: string;
    worldId: string;
    chapterId: string;
    isBoss: boolean;
    pillar: string;
    /** Public catalog metadata used by the campaign map; never hidden judge data. */
    title?: string;
    difficulty?: string;
    topics?: string[];
}

export interface CampaignWorld {
    id: string;
    maxStars: number;
    title?: string;
    pillar?: string;
}

export interface CampaignRules {
    worldUnlockStarRatio?: number;
    dailyRunQuota?: number;
    timezone?: string;
    solutionHintStarCap?: number;
}

export interface CampaignManifest {
    worlds: CampaignWorld[];
    levels: CampaignLevel[];
    rules?: CampaignRules;
}

/**
 * What a runtime adapter needs from the process it runs inside: a place to
 * publish its capabilities. Adapters depend on this instead of the composition
 * root, so an executor can be started in its own container and register with a
 * remote judging service instead.
 */
export interface ExecutorRegistryPort {
    registerExecutor(mode: string, runtimeId: string, executor: Executor): Promise<() => Promise<void>>;
}
