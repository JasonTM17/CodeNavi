import { randomUUID } from 'node:crypto';
import { CONTRACT_VERSION } from '@codenavi/contracts';
import { createRequire } from 'node:module';
import { ObjectId, type CollectionLike, type Store } from '../../repositories/store.ts';

const require = createRequire(import.meta.url);
const domain = require('../../domain/validation.cjs');

const date = () => new Date();

export interface AuthoringDeps {
    log: (domainId: string, uid: number, action: string, subject: string) => Promise<void>;
    revision: (domainId: string, problemId: number, revisionId: string) => Promise<any>;
    execution: (manifest: any, purpose: string, input?: any) => any;
    controllers: Map<string, AbortController>;
    capabilities: Map<string, any>;
    sharedCapabilityMap: (certificate?: any) => Promise<Map<string, any>>;
}

/**
 * Authoring pipeline extracted from CodeNaviService (TD-002 third increment):
 * draft creation, reference/mutant validation, publication locking, publish and
 * archive. Behavior is a verbatim move except mechanical dependency indirection
 * through AuthoringDeps (log/revision/execution/controllers/capabilities/
 * sharedCapabilityMap), applied as exact token substitutions; the core service
 * keeps thin delegates so the public contract is unchanged.
 */
export class AuthoringService {
    private revisions: CollectionLike<any>;
    private publications: CollectionLike<any>;
    private problems: CollectionLike<any>;
    private deps: AuthoringDeps;

    constructor(store: Store, deps: AuthoringDeps) {
        this.revisions = store.collection('codenavi.revisions');
        this.publications = store.collection('codenavi.publications');
        this.problems = store.collection('problems');
        this.deps = deps;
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
        await this.deps.log(domainId, uid, 'revision.create', revision._id);
        return { revisionId: revision._id, digest: revision.digest, status: revision.status };
    }

    async validateDraft(domainId: string, problemId: number, revisionId: string, uid: number) {
        const revision = await this.deps.revision(domainId, problemId, revisionId);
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
                const capability = this.deps.capabilities.get(`${manifest.mode}:${runtimeId}`);
                if (!capability?.verified || !capability.cancellationSafe) {
                    domain.fail('CAPABILITY_UNAVAILABLE', 503);
                }
                const controller = new AbortController();
                this.deps.controllers.set(key, controller);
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
                        execution: this.deps.execution(manifest, 'validate'),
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
                    this.deps.controllers.delete(key);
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
            await this.deps.log(domainId, uid, 'revision.validate', revisionId);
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
            const revision = await this.deps.revision(domainId, problemId, revisionId);
            if (!revision || !['validated', 'published'].includes(revision.status)) {
                domain.fail('VALIDATED_REVISION_REQUIRED', 409);
            }
            if (
                domain.digest(revision.manifest) !== revision.digest ||
                !domain.certificateValid(revision, await this.deps.sharedCapabilityMap(revision.certificate))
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
            await this.deps.log(domainId, uid, 'revision.publish', revisionId);
            return { revisionId, status: 'published' };
        });
    }

    async archive(domainId: string, problemId: number, revisionId: string, uid: number) {
        return this.publicationLock(domainId, problemId, async (lock) => {
            const revision = await this.deps.revision(domainId, problemId, revisionId);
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
            await this.deps.log(domainId, uid, 'revision.archive', revisionId);
            return { revisionId, status: 'archived' };
        });
    }
}
