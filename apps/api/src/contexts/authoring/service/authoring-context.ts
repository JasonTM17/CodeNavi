import { randomUUID } from 'node:crypto';
import { CONTRACT_VERSION } from '@codenavi/contracts';
import { ObjectId, type Store } from '../../../platform/store.ts';
import type { CatalogPort, JudgePort } from '../../../platform/contracts/ports.ts';
import { AuthoringRepository } from '../repository/authoring-repository.ts';

import domain from '../../../domain/bridge.ts';

const date = () => new Date();
const VALIDATION_BUDGET_CAP_MS = 120000;
const VALIDATION_BUDGET_SLACK_MS = 10000;
const PUBLICATION_LOCK_MS = 30000;
const MAX_REASON_LENGTH = 200;
const REQUEST_ID_PATTERN = /^[A-Za-z0-9._-]{8,64}$/;

export interface AuthoringAuditMeta {
    reason?: string;
    requestId?: string;
}

export interface AuthoringAuditLogger {
    log(
        domainId: string,
        uid: number,
        action: string,
        subject: string,
        meta?: AuthoringAuditMeta,
    ): Promise<unknown>;
}

export interface AuthoringActionOptions extends AuthoringAuditMeta {
    expectedVersion?: number;
}

export interface PublicationChangedEvent {
    problemId: number;
    revisionId: string;
    publicationVersion: number;
    status: string;
    requestId: string | undefined;
}

export type PublicationChangedHook = (event: PublicationChangedEvent) => void | Promise<void>;

export interface AuthoringDeps {
    judge: JudgePort;
    catalog: CatalogPort;
    audit: AuthoringAuditLogger;
    /** Post-commit index/notification seam; failures never roll back or block a committed publish. */
    onPublicationChanged?: PublicationChangedHook;
}

function normalizePublicationVersion(value: unknown): number {
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

function normalizeExpectedVersion(value: unknown): number | undefined {
    if (value === undefined) return undefined;
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
        domain.fail('INVALID_EXPECTED_VERSION', 400);
    }
    return value;
}

function sanitizeReasonOption(value: unknown): string | undefined {
    if (value === undefined) return undefined;
    if (typeof value !== 'string') domain.fail('INVALID_REASON', 400);
    const cleaned = value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (!cleaned) return undefined;
    if (cleaned.length > MAX_REASON_LENGTH) domain.fail('INVALID_REASON', 400);
    return cleaned;
}

function sanitizeRequestId(value: unknown): string | undefined {
    if (typeof value !== 'string') return undefined;
    const trimmed = value.trim();
    return REQUEST_ID_PATTERN.test(trimmed) ? trimmed : undefined;
}

function actionMeta(options: AuthoringAuditMeta = {}): AuthoringAuditMeta {
    const reason = sanitizeReasonOption(options.reason);
    const requestId = sanitizeRequestId(options.requestId);
    return {
        ...(reason !== undefined ? { reason } : {}),
        ...(requestId !== undefined ? { requestId } : {}),
    };
}

/**
 * Authoring context. Owns the revision lifecycle (`draft` -> `validated` ->
 * `published` -> `archived`) plus the publication lease in
 * `codenavi.revisions` / `codenavi.publications`.
 *
 * Cross-context needs arrive as injected ports only: the judging capability
 * registry (`JudgePort`), catalog visibility fencing (`CatalogPort`) and the
 * audit trail (`AuditPort`). That is the seam this context will be split along.
 * All persistence goes through `AuthoringRepository`; this class orchestrates
 * the use cases (ordering, digest checks, locks, fences, cleanup, error codes)
 * and issues no collection query of its own.
 */
export class AuthoringContext {
    public readonly repository: AuthoringRepository;
    public onPublicationChanged?: PublicationChangedHook;
    private readonly judge: JudgePort;
    private readonly catalog: CatalogPort;
    private readonly audit: AuthoringAuditLogger;

    constructor(store: Store, deps: AuthoringDeps) {
        this.judge = deps.judge;
        this.catalog = deps.catalog;
        this.audit = deps.audit;
        this.onPublicationChanged = deps.onPublicationChanged;
        this.repository = new AuthoringRepository(store);
    }

    async createIndexes() {
        return this.repository.createIndexes();
    }

    async activeRevision(domainId: string, problemId: number) {
        const active = await this.repository.findPublication(domainId, problemId);
        if (!active || !active.revisionId) return null;
        return this.repository.findPublishedRevision(domainId, problemId, active.revisionId);
    }

    async revision(domainId: string, problemId: number, revisionId: string) {
        return this.repository.findRevision(domainId, problemId, revisionId);
    }

    async publicationVersion(domainId: string, problemId: number) {
        const publication = await this.repository.findPublication(domainId, problemId);
        return normalizePublicationVersion(publication?.publicationVersion);
    }

    async log(domainId: string, uid: number, action: string, subject: string, meta: AuthoringAuditMeta = {}) {
        await this.audit.log(domainId, uid, action, subject, actionMeta(meta));
    }

    async listRevisions(domainId: string, problemId: number, options: any = {}) {
        const { pageSize, before } = domain.parseRevisionPage(domainId, problemId, options);
        const rows = await this.repository.findRevisionPage(domainId, problemId, pageSize, before);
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

    async createDraft(
        domainId: string,
        problemId: number,
        uid: number,
        rawManifest: any,
        meta: AuthoringAuditMeta = {},
    ) {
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
        await this.repository.insertRevision(revision);
        await this.audit.log(domainId, uid, 'revision.create', revision._id, actionMeta(meta));
        return { revisionId: revision._id, digest: revision.digest, status: revision.status };
    }

    async validateDraft(
        domainId: string,
        problemId: number,
        revisionId: string,
        uid: number,
        meta: AuthoringAuditMeta = {},
    ) {
        const revision = await this.revision(domainId, problemId, revisionId);
        if (!revision || revision.status !== 'draft') domain.fail('DRAFT_NOT_FOUND', 404);
        if (domain.digest(revision.manifest) !== revision.digest) domain.fail('REVISION_DIGEST_MISMATCH', 409);
        const manifest = domain.validateManifest(revision.manifest);
        const validationAttemptId = randomUUID();
        const claimed = await this.repository.claimValidation(
            domainId,
            problemId,
            revision._id,
            revision.digest,
            validationAttemptId,
            uid,
            date(),
        );
        if (!claimed.modifiedCount) domain.fail('VALIDATION_STILL_ACTIVE', 409);
        const key = `validation:${revision._id}:${validationAttemptId}`;
        let cleanupConfirmed = true;
        try {
            const runtimes: Record<string, any> = {};
            for (const runtimeId of manifest.runtimes) {
                const capability = this.judge.localCapability(manifest.mode, runtimeId);
                if (!capability?.verified || !capability.cancellationSafe) {
                    domain.fail('CAPABILITY_UNAVAILABLE', 503);
                }
                const controller = new AbortController();
                this.judge.trackController(key, controller);
                const budgetMs = Math.min(
                    VALIDATION_BUDGET_CAP_MS,
                    manifest.limits.compileMs + manifest.limits.wallMs * manifest.testcases.length + VALIDATION_BUDGET_SLACK_MS,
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
                        execution: this.judge.execution(manifest, 'validate'),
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
                    this.judge.releaseController(key);
                }
            }
            const certificate = {
                contractVersion: CONTRACT_VERSION,
                manifestDigest: revision.digest,
                runtimes,
                validatedAt: date(),
                validatedBy: uid,
            };
            const result = await this.repository.markValidated(
                domainId,
                problemId,
                revision._id,
                validationAttemptId,
                revision.digest,
                certificate,
            );
            if (!result.modifiedCount) domain.fail('REVISION_CONFLICT', 409);
            await this.audit.log(domainId, uid, 'revision.validate', revisionId, actionMeta(meta));
            return { revisionId, status: 'validated', runtimes: Object.keys(runtimes) };
        } catch (error: any) {
            if (error?.cleanupPending === true) {
                cleanupConfirmed = false;
                await this.repository.markValidationCleanupPending(
                    domainId,
                    problemId,
                    revision._id,
                    validationAttemptId,
                );
            }
            throw error;
        } finally {
            if (cleanupConfirmed) {
                await this.repository.finishValidation(
                    domainId,
                    problemId,
                    revision._id,
                    validationAttemptId,
                    date(),
                );
            }
        }
    }

    async activeValidationCount(domainId: string) {
        return this.repository.countActiveValidations(domainId);
    }

    private async publicationLock<T>(domainId: string, problemId: number, action: (lock: any) => Promise<T>) {
        await this.repository.ensurePublication(domainId, problemId);
        const lockToken = domain.newLease();
        const lock = await this.repository.acquirePublicationLock(
            domainId,
            problemId,
            lockToken,
            new Date(Date.now() + PUBLICATION_LOCK_MS),
        );
        if (!lock) domain.fail('PUBLICATION_BUSY', 409);
        try {
            return await action(lock);
        } finally {
            await this.repository.releasePublicationLock(domainId, problemId, lockToken);
        }
    }

    private assertExpectedVersion(expectedVersion: number | undefined, lock: any) {
        if (expectedVersion === undefined) return;
        const currentVersion = normalizePublicationVersion(lock.publicationVersion);
        if (expectedVersion !== currentVersion) domain.fail('VERSION_CONFLICT', 409);
    }

    /** Fail stale writes before even taking the publication lease, so no pointer/lease state is touched. */
    private async assertExpectedVersionPrecondition(
        domainId: string,
        problemId: number,
        expectedVersion: number | undefined,
    ) {
        if (expectedVersion === undefined) return;
        const publication = await this.repository.findPublication(domainId, problemId);
        if (expectedVersion !== normalizePublicationVersion(publication?.publicationVersion)) {
            domain.fail('VERSION_CONFLICT', 409);
        }
    }

    private notifyPublicationChanged(event: PublicationChangedEvent) {
        const hook = this.onPublicationChanged;
        if (!hook) return;
        try {
            const result = hook(event);
            if (result && typeof (result as Promise<void>).catch === 'function') {
                // Index/catalog refresh is post-commit and must never reject the caller or roll back.
                (result as Promise<void>).catch(() => {});
            }
        } catch {
            // Same fail-open contract for synchronous hooks.
        }
    }

    async publish(
        domainId: string,
        problemId: number,
        revisionId: string,
        uid: number,
        options: AuthoringActionOptions = {},
    ) {
        const expectedVersion = normalizeExpectedVersion(options.expectedVersion);
        const meta = actionMeta(options);
        await this.assertExpectedVersionPrecondition(domainId, problemId, expectedVersion);
        const committed = await this.publicationLock(domainId, problemId, async (lock) => {
            this.assertExpectedVersion(expectedVersion, lock);
            const revision = await this.revision(domainId, problemId, revisionId);
            if (!revision || !['validated', 'published'].includes(revision.status)) {
                domain.fail('VALIDATED_REVISION_REQUIRED', 409);
            }
            if (
                domain.digest(revision.manifest) !== revision.digest ||
                !domain.certificateValid(revision, await this.judge.capabilityMap(revision.certificate))
            ) {
                domain.fail('CERTIFICATE_INVALID', 409);
            }
            const changed = await this.repository.markRevisionPublished(revision._id, lock.epoch, uid);
            if (!changed.matchedCount) domain.fail('REVISION_CONFLICT', 409);
            const active = await this.repository.setActiveRevision(
                domainId,
                problemId,
                lock.epoch,
                lock.lockToken,
                revisionId,
                revision.digest,
                uid,
            );
            if (!active) domain.fail('PUBLICATION_LEASE_EXPIRED', 409);
            const publicationVersion = normalizePublicationVersion(active.publicationVersion);
            await this.catalog.setVisibility(domainId, problemId, lock.epoch, false);
            await this.audit.log(domainId, uid, 'revision.publish', revisionId, meta);
            return {
                result: { revisionId, status: 'published', publicationVersion },
                event: {
                    problemId,
                    revisionId,
                    publicationVersion,
                    status: 'published',
                    requestId: meta.requestId,
                } satisfies PublicationChangedEvent,
            };
        });
        this.notifyPublicationChanged(committed.event);
        return committed.result;
    }

    async archive(
        domainId: string,
        problemId: number,
        revisionId: string,
        uid: number,
        options: AuthoringActionOptions = {},
    ) {
        const expectedVersion = normalizeExpectedVersion(options.expectedVersion);
        const meta = actionMeta(options);
        await this.assertExpectedVersionPrecondition(domainId, problemId, expectedVersion);
        const committed = await this.publicationLock(domainId, problemId, async (lock) => {
            this.assertExpectedVersion(expectedVersion, lock);
            const revision = await this.revision(domainId, problemId, revisionId);
            if (!revision) domain.fail('REVISION_NOT_FOUND', 404);
            const current = await this.repository.findPublicationForRevision(domainId, problemId, revisionId);
            let publicationVersion: number;
            if (current) {
                const removed = await this.repository.clearActiveRevision(
                    domainId,
                    problemId,
                    revisionId,
                    lock.epoch,
                    lock.lockToken,
                    uid,
                );
                if (!removed) domain.fail('PUBLICATION_LEASE_EXPIRED', 409);
                publicationVersion = normalizePublicationVersion(removed.publicationVersion);
                await this.catalog.setVisibility(domainId, problemId, lock.epoch, true);
                const archived = await this.repository.markRevisionArchived(revision._id, lock.epoch, uid);
                if (!archived.matchedCount) domain.fail('REVISION_CONFLICT', 409);
            } else {
                const archived = await this.repository.markRevisionArchived(revision._id, lock.epoch, uid);
                if (!archived.matchedCount) domain.fail('REVISION_CONFLICT', 409);
                const bumped = await this.repository.incrementPublicationVersion(
                    domainId,
                    problemId,
                    lock.epoch,
                    lock.lockToken,
                );
                if (!bumped) domain.fail('PUBLICATION_LEASE_EXPIRED', 409);
                publicationVersion = normalizePublicationVersion(bumped.publicationVersion);
            }
            await this.audit.log(domainId, uid, 'revision.archive', revisionId, meta);
            return {
                result: { revisionId, status: 'archived', publicationVersion },
                event: {
                    problemId,
                    revisionId,
                    publicationVersion,
                    status: 'archived',
                    requestId: meta.requestId,
                } satisfies PublicationChangedEvent,
            };
        });
        this.notifyPublicationChanged(committed.event);
        return committed.result;
    }

    async restore(
        domainId: string,
        problemId: number,
        revisionId: string,
        uid: number,
        options: AuthoringActionOptions = {},
    ) {
        const expectedVersion = normalizeExpectedVersion(options.expectedVersion);
        const meta = actionMeta(options);
        await this.assertExpectedVersionPrecondition(domainId, problemId, expectedVersion);
        const committed = await this.publicationLock(domainId, problemId, async (lock) => {
            this.assertExpectedVersion(expectedVersion, lock);
            const revision = await this.revision(domainId, problemId, revisionId);
            if (!revision) domain.fail('REVISION_NOT_FOUND', 404);
            if (revision.status !== 'archived') domain.fail('INVALID_REVISION_STATE', 409);
            const restored = await this.repository.markRevisionRestored(revision._id, lock.epoch, uid);
            if (!restored.matchedCount) domain.fail('INVALID_REVISION_STATE', 409);
            const bumped = await this.repository.incrementPublicationVersion(
                domainId,
                problemId,
                lock.epoch,
                lock.lockToken,
            );
            if (!bumped) domain.fail('PUBLICATION_LEASE_EXPIRED', 409);
            const publicationVersion = normalizePublicationVersion(bumped.publicationVersion);
            await this.audit.log(domainId, uid, 'revision.restore', revisionId, meta);
            return {
                result: { revisionId, status: 'validated', publicationVersion },
                event: {
                    problemId,
                    revisionId,
                    publicationVersion,
                    status: 'validated',
                    requestId: meta.requestId,
                } satisfies PublicationChangedEvent,
            };
        });
        this.notifyPublicationChanged(committed.event);
        return committed.result;
    }
}
