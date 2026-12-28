import type { CollectionLike, Store } from '../../../platform/store.ts';

/**
 * Persistence gateway for the identity account aggregate: the user documents
 * (`codenavi.auth.users`) and the per-domain uid counter
 * (`codenavi.auth.counters`). Every filter and update the auth use cases rely
 * on — unique-key inserts, optimistic status transitions, email-bound
 * verification marks, password version bumps — is expressed here as a named
 * method so no service layer ever holds a raw collection query.
 */
export class UserRepository {
    private readonly users: CollectionLike<any>;
    private readonly counters: CollectionLike<any>;

    constructor(store: Store) {
        this.users = store.collection('codenavi.auth.users');
        this.counters = store.collection('codenavi.auth.counters');
    }

    async createIndexes() {
        await Promise.all([
            this.users.createIndex({ domainId: 1, username: 1 }, { unique: true }),
            this.users.createIndex({ domainId: 1, uid: 1 }, { unique: true }),
        ]);
    }

    /** Atomically increments the per-domain user counter and returns the next uid. */
    async nextUid(domainId: string): Promise<number> {
        const key = `${domainId}:user`;
        const row = await this.counters.findOneAndUpdate(
            { _id: key },
            { $inc: { value: 1 }, $setOnInsert: { domainId, scope: 'user' } },
            { upsert: true, returnDocument: 'after' },
        );
        return 1000 + Number(row?.value || 1);
    }

    async findByUsername(domainId: string, username: string): Promise<any | null> {
        return this.users.findOne({ domainId, username });
    }

    async findByUid(domainId: string, uid: number): Promise<any | null> {
        return this.users.findOne({ domainId, uid });
    }

    async list(domainId: string, limit: number): Promise<any[]> {
        return this.users.find({ domainId }).sort({ createdAt: -1, _id: -1 }).limit(limit).toArray();
    }

    /**
     * Inserts a fully assembled user document. Duplicate-key (11000) errors
     * propagate to the caller, which maps them to the use-case conflict.
     */
    async insertUser(doc: Record<string, any>) {
        return this.users.insertOne(doc);
    }

    /** Deletes a newly inserted user when a concurrent external-link insert loses the race. */
    async deleteUserByUid(domainId: string, uid: number) {
        return this.users.deleteOne({ domainId, uid });
    }

    /**
     * Optimistic status transition: the update only matches while the stored
     * status still equals `expectedStatus`, so concurrent admin actions
     * conflict instead of interleaving.
     */
    async updateStatusIfCurrent(domainId: string, uid: number, expectedStatus: any, status: string) {
        return this.users.updateOne(
            { domainId, uid, status: expectedStatus },
            { $set: { status, updatedAt: new Date() } },
        );
    }

    /** Replaces the account email and clears its verification stamp. */
    async updateEmail(domainId: string, uid: number, email: string) {
        return this.users.updateOne(
            { domainId, uid },
            { $set: { email, emailVerifiedAt: null, updatedAt: new Date() } },
        );
    }

    /**
     * Stamps email verification only while the account still carries the
     * email the token was issued for, fencing tokens superseded by an email
     * change.
     */
    async markEmailVerified(domainId: string, uid: number, email: string, now: Date) {
        return this.users.updateOne(
            { domainId, uid, email },
            { $set: { emailVerifiedAt: now, updatedAt: now } },
        );
    }

    /** Stores a new password hash and bumps the password version. */
    async updatePassword(domainId: string, uid: number, passwordHash: string, now: Date) {
        return this.users.updateOne(
            { domainId, uid },
            {
                $set: { passwordHash, updatedAt: now },
                $inc: { passwordVersion: 1 },
            },
        );
    }
}
