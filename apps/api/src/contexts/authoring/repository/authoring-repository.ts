import type { CollectionLike, Store } from '../../../platform/store.ts';

const SUPERSEDED_REVISION_INDEXES: readonly string[] = Object.freeze(['domainId_1_problemId_1_createdAt_-1']);

/**
 * Persistence gateway for the collections owned by the authoring context
 * (`codenavi.revisions` / `codenavi.publications`). Every collection
 * construction and every query of the revision lifecycle lives here; the
 * service layer orchestrates use cases through these methods and never
 * touches a collection directly. Filters and updates are kept byte-for-byte
 * equivalent to the pre-refactor context, including the fences and lease
 * predicates, so draft/validation/publication/archive behavior is unchanged.
 */
export class AuthoringRepository {
    public readonly revisions: CollectionLike<any>;
    public readonly publications: CollectionLike<any>;

    constructor(store: Store) {
        this.revisions = store.collection('codenavi.revisions');
        this.publications = store.collection('codenavi.publications');
    }

    async createIndexes() {
        await this.dropSupersededIndexes();
        await Promise.all([
            this.revisions.createIndex(
                { domainId: 1, problemId: 1, createdAt: -1, _id: -1 },
                { name: 'codenavi_revision_cursor_v1', collation: { locale: 'simple' } },
            ),
            this.publications.createIndex({ domainId: 1, problemId: 1 }, { unique: true }),
        ]);
    }

    /** Drops the superseded prefix index replaced by `codenavi_revision_cursor_v1`. */
    private async dropSupersededIndexes() {
        const revisions: any = this.revisions;
        if (typeof revisions.dropIndex !== 'function') return;
        for (const name of SUPERSEDED_REVISION_INDEXES) {
            try {
                await revisions.dropIndex(name);
            } catch (error: any) {
                // Only absence is benign: a fresh database has no namespace (26),
                // an upgraded one may already lack the superseded index (27).
                const absent = error?.code === 26
                    || error?.codeName === 'NamespaceNotFound'
                    || error?.code === 27
                    || error?.codeName === 'IndexNotFound';
                if (!absent) throw error;
            }
        }
    }

    /** Publication lease row for a problem, whatever revision it names. */
    async findPublication(domainId: string, problemId: number) {
        return this.publications.findOne({ domainId, problemId });
    }

    /** Publication lease row restricted to the revision it currently names. */
    async findPublicationForRevision(domainId: string, problemId: number, revisionId: string) {
        return this.publications.findOne({ domainId, problemId, revisionId });
    }

    async findRevision(domainId: string, problemId: number, revisionId: string) {
        return this.revisions.findOne({ _id: revisionId, domainId, problemId });
    }

    async findPublishedRevision(domainId: string, problemId: number, revisionId: string) {
        return this.revisions.findOne({ _id: revisionId, domainId, problemId, status: 'published' });
    }

    /**
     * One cursor page of revision list rows. Fetches pageSize + 1 rows so the
     * service can detect continuation; the cursor predicate, projection,
     * collation and sort mirror the codenavi_revision_cursor_v1 index.
     */
    async findRevisionPage(
        domainId: string,
        problemId: number,
        pageSize: number,
        before: { createdAt: Date; revisionId: string } | null,
    ) {
        const query: any = { domainId, problemId };
        if (before) {
            query.$or = [
                { createdAt: { $lt: before.createdAt } },
                { createdAt: before.createdAt, _id: { $lt: before.revisionId } },
            ];
        }
        return this.revisions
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
    }

    async insertRevision(revision: any) {
        return this.revisions.insertOne(revision);
    }

    async countActiveValidations(domainId: string) {
        return this.revisions.countDocuments({
            domainId,
            $or: [{ validationActive: true }, { validationCleanupPending: true }],
        });
    }

    /**
     * Claim the validation lease on a draft. The filter is the claim fence:
     * same digest, still a draft, and no other active or cleanup-pending
     * validation. Resolves to the raw update result so the service maps
     * modifiedCount to its error code exactly as before.
     */
    async claimValidation(
        domainId: string,
        problemId: number,
        revisionId: string,
        digest: string,
        attemptId: string,
        uid: number,
        startedAt: Date,
    ) {
        return this.revisions.updateOne(
            {
                _id: revisionId,
                domainId,
                problemId,
                digest,
                status: 'draft',
                validationActive: { $ne: true },
                validationCleanupPending: { $ne: true },
            },
            {
                $set: {
                    validationActive: true,
                    validationAttemptId: attemptId,
                    validationCleanupPending: false,
                    validationStartedAt: startedAt,
                    validationStartedBy: uid,
                },
                $unset: { validationFinishedAt: '' },
            },
        );
    }

    /** Fence shared by every validation lifecycle write below. */
    private validationFence(domainId: string, problemId: number, revisionId: string, attemptId: string) {
        return { _id: revisionId, domainId, problemId, validationActive: true, validationAttemptId: attemptId };
    }

    /** Mark the claimed draft validated; the digest/status terms extend the fence. */
    async markValidated(
        domainId: string,
        problemId: number,
        revisionId: string,
        attemptId: string,
        digest: string,
        certificate: any,
    ) {
        return this.revisions.updateOne(
            { ...this.validationFence(domainId, problemId, revisionId, attemptId), digest, status: 'draft' },
            { $set: { status: 'validated', certificate } },
        );
    }

    /** Record that post-failure cleanup is still pending on the fenced attempt. */
    async markValidationCleanupPending(domainId: string, problemId: number, revisionId: string, attemptId: string) {
        return this.revisions.updateOne(this.validationFence(domainId, problemId, revisionId, attemptId), {
            $set: { validationCleanupPending: true },
        });
    }

    /** Release the validation lease on the fenced attempt. */
    async finishValidation(
        domainId: string,
        problemId: number,
        revisionId: string,
        attemptId: string,
        finishedAt: Date,
    ) {
        return this.revisions.updateOne(this.validationFence(domainId, problemId, revisionId, attemptId), {
            $set: {
                validationActive: false,
                validationCleanupPending: false,
                validationFinishedAt: finishedAt,
            },
        });
    }

    /**
     * Ensure the publication lease row exists. Concurrent first touches race on
     * the unique index; the duplicate-key loser is tolerated exactly as before.
     */
    async ensurePublication(domainId: string, problemId: number) {
        try {
            await this.publications.updateOne(
                { domainId, problemId },
                { $setOnInsert: { domainId, problemId, epoch: 0, publicationVersion: 0 } },
                { upsert: true },
            );
        } catch (error: any) {
            if (error.code !== 11000) throw error;
        }
    }

    /** Acquire the publication lease; resolves to null while it is still held. */
    async acquirePublicationLock(domainId: string, problemId: number, lockToken: string, lockUntil: Date) {
        return this.publications.findOneAndUpdate(
            {
                domainId,
                problemId,
                $or: [{ lockUntil: { $exists: false } }, { lockUntil: { $lte: new Date() } }],
            },
            { $set: { lockToken, lockUntil }, $inc: { epoch: 1 } },
            { returnDocument: 'after' },
        );
    }

    async releasePublicationLock(domainId: string, problemId: number, lockToken: string) {
        return this.publications.updateOne(
            { domainId, problemId, lockToken },
            { $unset: { lockToken: '', lockUntil: '' } },
        );
    }

    /**
     * Publish transition fenced on the publication epoch. Deliberately keyed on
     * the revision id alone, exactly like the pre-refactor query.
     */
    async markRevisionPublished(revisionId: string, epoch: number, uid: number) {
        return this.revisions.updateOne(
            {
                _id: revisionId,
                status: { $in: ['validated', 'published'] },
                $or: [{ controlEpoch: { $exists: false } }, { controlEpoch: { $lte: epoch } }],
            },
            {
                $set: {
                    status: 'published',
                    controlEpoch: epoch,
                    publishedAt: new Date(),
                    publishedBy: uid,
                },
            },
        );
    }

    /** Archive transition fenced on the publication epoch (revision id only). */
    async markRevisionArchived(revisionId: string, epoch: number, uid: number) {
        return this.revisions.updateOne(
            {
                _id: revisionId,
                $or: [{ controlEpoch: { $exists: false } }, { controlEpoch: { $lte: epoch } }],
            },
            {
                $set: {
                    status: 'archived',
                    controlEpoch: epoch,
                    archivedAt: new Date(),
                    archivedBy: uid,
                },
            },
        );
    }

    /** Restore an archived revision to validated without rewriting its immutable manifest/digest. */
    async markRevisionRestored(revisionId: string, epoch: number, uid: number) {
        return this.revisions.updateOne(
            {
                _id: revisionId,
                status: 'archived',
                $or: [{ controlEpoch: { $exists: false } }, { controlEpoch: { $lte: epoch } }],
            },
            {
                $set: {
                    status: 'validated',
                    controlEpoch: epoch,
                    restoredAt: new Date(),
                    restoredBy: uid,
                },
                $unset: { archivedAt: '', archivedBy: '' },
            },
        );
    }

    /** Point the publication lease at a revision while the lock is held; bumps publicationVersion atomically. */
    async setActiveRevision(
        domainId: string,
        problemId: number,
        epoch: number,
        lockToken: string,
        revisionId: string,
        digest: string,
        uid: number,
    ) {
        return this.publications.findOneAndUpdate(
            {
                domainId,
                problemId,
                epoch,
                lockToken,
                lockUntil: { $gt: new Date() },
            },
            {
                $set: { revisionId, digest, updatedAt: new Date(), updatedBy: uid },
                $inc: { publicationVersion: 1 },
            },
            { returnDocument: 'after' },
        );
    }

    /** Remove the active pointer while the lock is held (archive path); bumps publicationVersion atomically. */
    async clearActiveRevision(
        domainId: string,
        problemId: number,
        revisionId: string,
        epoch: number,
        lockToken: string,
        uid: number,
    ) {
        return this.publications.findOneAndUpdate(
            {
                domainId,
                problemId,
                revisionId,
                epoch,
                lockToken,
                lockUntil: { $gt: new Date() },
            },
            {
                $unset: { revisionId: '', digest: '' },
                $set: { updatedAt: new Date(), updatedBy: uid },
                $inc: { publicationVersion: 1 },
            },
            { returnDocument: 'after' },
        );
    }

    /** Bump publicationVersion for pointer-independent lifecycle changes (non-active archive, restore). */
    async incrementPublicationVersion(
        domainId: string,
        problemId: number,
        epoch: number,
        lockToken: string,
    ) {
        return this.publications.findOneAndUpdate(
            {
                domainId,
                problemId,
                epoch,
                lockToken,
                lockUntil: { $gt: new Date() },
            },
            { $inc: { publicationVersion: 1 } },
            { returnDocument: 'after' },
        );
    }

    /** Refresh a revision certificate, fenced on the revision digest. */
    async refreshRevisionCertificate(revisionId: string, digest: string, certificate: any) {
        return this.revisions.updateOne({ _id: revisionId, digest }, { $set: { certificate } });
    }

    /** Insert a deterministic seeded revision once; an existing row stays untouched. */
    async findRevisionById(revisionId: string) {
        return this.revisions.findOne({ _id: revisionId });
    }

    /** Insert a deterministic seeded revision once; an existing row stays untouched. */
    async ensurePublishedRevision(revision: any) {
        return this.revisions.updateOne(
            { _id: revision._id },
            { $setOnInsert: revision },
            { upsert: true },
        );
    }

    /** Upsert the active publication pointer for a problem. */
    async upsertPublication(
        domainId: string,
        problemId: number,
        pointer: { revisionId: string; digest: string; epoch: number; updatedAt: Date; updatedBy: number },
    ) {
        return this.publications.updateOne(
            { domainId, problemId },
            { $set: { domainId, problemId, ...pointer } },
            { upsert: true },
        );
    }
}
