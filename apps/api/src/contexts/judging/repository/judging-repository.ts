import type { CollectionLike, Store } from '../../../platform/store.ts';
import { ignoringDuplicateKey, queueId } from '../../../platform/execution/grading-ids.ts';

const date = () => new Date();

/**
 * Persistence gateway for the collections owned by the judging context: the
 * durable queue `tasks` and the executor capability registry
 * `codenavi.executor.capabilities`. Every collection construction and query
 * against them lives here, named after the use case it serves; the service
 * layer orchestrates and issues no query of its own. Record/operation access
 * owned by the submission context goes through the `JudgingRecordStore` port,
 * not through this repository. All claim ordering, heartbeat and cleanup
 * predicates are kept byte-equivalent to the pre-layered context.
 */
export class JudgingRepository {
    public readonly tasks: CollectionLike<any>;
    public readonly capabilityRegistrations: CollectionLike<any>;

    constructor(store: Store) {
        this.tasks = store.collection('tasks');
        this.capabilityRegistrations = store.collection('codenavi.executor.capabilities');
    }

    async createIndexes() {
        await Promise.all([
            this.tasks.createIndex({ type: 1, status: 1, priority: 1, createdAt: 1 }),
            this.tasks.createIndex({ type: 1, status: 1, capabilityKey: 1, priority: 1, createdAt: 1 }),
            this.capabilityRegistrations.createIndex({ key: 1, instanceId: 1 }, { unique: true }),
            this.capabilityRegistrations.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
            this.capabilityRegistrations.createIndex({ key: 1, expiresAt: 1 }),
        ]);
    }

    // --- queue (tasks) ---------------------------------------------------------

    /**
     * Claims the highest-priority, oldest pending task whose capability route
     * matches one of the worker's exact (capabilityKey, executorVersion,
     * runtimeDigest) routes.
     */
    async claimNextTask(routes: any[]) {
        return this.tasks.findOneAndUpdate(
            { type: 'codenavi', status: 'pending', $or: routes },
            { $set: { status: 'claimed', claimedAt: date() } },
            { returnDocument: 'after', sort: { priority: 1, createdAt: 1 } },
        );
    }

    /** Deletes a claimed task after its attempt completed under a current route. */
    async deleteClaimedTask(taskId: any) {
        return this.tasks.deleteOne({ _id: taskId, status: 'claimed' });
    }

    /** Returns a claimed task to pending when its route is no longer current. */
    async requeueClaimedTask(taskId: any) {
        return this.tasks.updateOne(
            { _id: taskId, status: 'claimed' },
            { $set: { status: 'pending' }, $unset: { claimedAt: '' } },
        );
    }

    /** Drops every queued task of one record generation (cancellation). */
    async deleteAttempts(recordId: any, generation: number) {
        return this.tasks.deleteMany({ type: 'codenavi', rid: recordId, generation });
    }

    /**
     * Idempotent enqueue: the task id derives from (record, generation), so a
     * re-enqueue refreshes the routing fields and a duplicate insert is ignored.
     */
    async enqueueTask(record: any, attestation: any) {
        const c = record.codenavi;
        const id = queueId(record._id, c.generation);
        await ignoringDuplicateKey(() => this.tasks.updateOne(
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
    }

    /** Claimed tasks swept by reconcile for orphaned or stale claims. */
    async findClaimedTasks(limit: number) {
        return this.tasks
            .find({ type: 'codenavi', status: 'claimed' })
            .limit(limit)
            .toArray();
    }

    // --- capability registry (codenavi.executor.capabilities) -------------------

    /** Upserts one instance's registration; the unique (key, instanceId) index fences duplicates. */
    async upsertCapabilityRegistration(registration: any, registeredAt: Date) {
        const { _id: registrationId, ...registrationFields } = registration;
        await this.capabilityRegistrations.updateOne(
            { _id: registrationId },
            { $set: registrationFields, $setOnInsert: { registeredAt } },
            { upsert: true },
        );
    }

    /** Heartbeat: refreshes lastHeartbeatAt and the lease expiry for one instance's registration. */
    async heartbeatCapabilityRegistration(registrationId: string, instanceId: string, beatAt: Date, expiresAt: Date) {
        await this.capabilityRegistrations.updateOne(
            { _id: registrationId, instanceId },
            { $set: { lastHeartbeatAt: beatAt, expiresAt } },
        );
    }

    async removeCapabilityRegistration(registrationId: string, instanceId: string) {
        return this.capabilityRegistrations.deleteOne({ _id: registrationId, instanceId });
    }

    /** Live (unexpired) registrations the shared capability map is built from. */
    async findLiveCapabilityRegistrations(limit: number) {
        return this.capabilityRegistrations
            .find({ expiresAt: { $gt: date() } })
            .limit(limit)
            .toArray();
    }
}
