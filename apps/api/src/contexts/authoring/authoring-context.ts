import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { CONTRACT_VERSION } from '@codenavi/contracts';
import { ObjectId, type CollectionLike, type Store } from '../../platform/store.ts';
import type { AuditPort, CatalogPort, JudgePort } from '../../platform/ports.ts';

const require = createRequire(import.meta.url);
const domain = require('../../domain/validation.cjs');

const date = () => new Date();
const VALIDATION_BUDGET_CAP_MS = 120000;
const VALIDATION_BUDGET_SLACK_MS = 10000;
const PUBLICATION_LOCK_MS = 30000;

export interface AuthoringDeps {
    judge: JudgePort;
    catalog: CatalogPort;
    audit: AuditPort;
}

/**
 * Authoring context. Owns the revision lifecycle (`draft` -> `validated` ->
 * `published` -> `archived`) plus the publication lease in
 * `codenavi.revisions` / `codenavi.publications`.
 *
 * Cross-context needs arrive as injected ports only: the judging capability
 * registry (`JudgePort`), catalog visibility fencing (`CatalogPort`) and the
 * audit trail (`AuditPort`). That is the seam this context will be split along.
 */
export class AuthoringContext {
    public readonly revisions: CollectionLike<any>;
    public readonly publications: CollectionLike<any>;
    private readonly judge: JudgePort;
    private readonly catalog: CatalogPort;
    private readonly audit: AuditPort;

    constructor(store: Store, deps: AuthoringDeps) {
        this.judge = deps.judge;
        this.catalog = deps.catalog;
        this.audit = deps.audit;
        this.revisions = store.collection('codenavi.revisions');
        this.publications = store.collection('codenavi.publications');
    }

    async createIndexes() {
        await Promise.all([
            this.revisions.createIndex({ domainId: 1, problemId: 1, createdAt: -1 }),
            this.revisions.createIndex(
                { domainId: 1, problemId: 1, createdAt: -1, _id: -1 },
                { name: 'codenavi_revision_cursor_v1', collation: { locale: 'simple' } },
            ),
            this.publications.createIndex({ domainId: 1, problemId: 1 }, { unique: true }),
        ]);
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
        await this.audit.log(domainId, uid, 'revision.create', revision._id);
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
            const result = await this.revisions.updateOne(
                { ...fence, digest: revision.digest, status: 'draft' },
                { $set: { status: 'validated', certificate } },
            );
            if (!result.modifiedCount) domain.fail('REVISION_CONFLICT', 409);
            await this.audit.log(domainId, uid, 'revision.validate', revisionId);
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
            { $set: { lockToken, lockUntil: new Date(Date.now() + PUBLICATION_LOCK_MS) }, $inc: { epoch: 1 } },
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
                !domain.certificateValid(revision, await this.judge.capabilityMap(revision.certificate))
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
            await this.catalog.setVisibility(domainId, problemId, lock.epoch, false);
            await this.audit.log(domainId, uid, 'revision.publish', revisionId);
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
                await this.catalog.setVisibility(domainId, problemId, lock.epoch, true);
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
            await this.audit.log(domainId, uid, 'revision.archive', revisionId);
            return { revisionId, status: 'archived' };
        });
    }
}
