import type { CollectionLike, Store } from '../../../platform/store.ts';

/**
 * Persistence gateway for single-use password-reset tokens
 * (`codenavi.auth.resets`). One document per account keyed deterministically:
 * re-issue is a single atomic upsert, so concurrent requests can never leave
 * two live tokens behind, and claiming is one atomic findOneAndUpdate.
 */
export class PasswordResetTokenRepository {
    private readonly resets: CollectionLike<any>;

    constructor(store: Store) {
        this.resets = store.collection('codenavi.auth.resets');
    }

    async createIndexes() {
        await Promise.all([
            this.resets.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
            this.resets.createIndex({ domainId: 1, uid: 1, createdAt: -1 }),
            this.resets.createIndex({ tokenHash: 1, domainId: 1 }),
        ]);
    }

    async upsertToken(domainId: string, uid: number, tokenHash: string, now: Date, expiresAt: Date) {
        return this.resets.updateOne(
            { _id: `${domainId}|reset|${uid}` },
            {
                $set: {
                    tokenHash,
                    domainId,
                    uid,
                    createdAt: now,
                    expiresAt,
                    usedAt: null,
                },
            },
            { upsert: true },
        );
    }

    /**
     * Atomically claims a live token: only an unused, unexpired token matching
     * the hash and domain can be marked used, and the claimed document is
     * returned so the caller knows which account it belonged to.
     */
    async claimToken(tokenHash: string, domainId: string, now: Date): Promise<any | null> {
        return this.resets.findOneAndUpdate(
            { tokenHash, domainId, usedAt: null, expiresAt: { $gt: now } },
            { $set: { usedAt: now } },
            { returnDocument: 'after' },
        );
    }
}

/**
 * Persistence gateway for single-use email-verification tokens
 * (`codenavi.auth.emailtokens`). Same single-document-per-account atomic
 * re-issue discipline as password resets, with the target email stored on the
 * token so verification stays bound to the address it was issued for.
 */
export class EmailVerificationTokenRepository {
    private readonly emailTokens: CollectionLike<any>;

    constructor(store: Store) {
        this.emailTokens = store.collection('codenavi.auth.emailtokens');
    }

    async createIndexes() {
        await Promise.all([
            this.emailTokens.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
            this.emailTokens.createIndex({ tokenHash: 1, domainId: 1 }),
        ]);
    }

    async upsertToken(domainId: string, uid: number, email: string, tokenHash: string, now: Date, expiresAt: Date) {
        return this.emailTokens.updateOne(
            { _id: `${domainId}|verify|${uid}` },
            {
                $set: {
                    tokenHash,
                    domainId,
                    uid,
                    email,
                    createdAt: now,
                    expiresAt,
                    usedAt: null,
                },
            },
            { upsert: true },
        );
    }

    async claimToken(tokenHash: string, domainId: string, now: Date): Promise<any | null> {
        return this.emailTokens.findOneAndUpdate(
            { tokenHash, domainId, usedAt: null, expiresAt: { $gt: now } },
            { $set: { usedAt: now } },
            { returnDocument: 'after' },
        );
    }

    async deleteToken(domainId: string, uid: number) {
        return this.emailTokens.deleteOne({ _id: `${domainId}|verify|${uid}` });
    }
}
