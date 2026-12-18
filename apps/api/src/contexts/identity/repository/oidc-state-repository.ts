import type { CollectionLike, Store } from '../../../platform/store.ts';

export interface OidcStateDocument {
    id: string;
    domainId: string;
    provider: string;
    nonce: string;
    verifier: string;
    sid: string;
    createdAt: Date;
    expiresAt: Date;
}

export interface OidcStateClaim {
    id: string;
    domainId: string;
    provider: string;
    sid: string;
    now: Date;
}

/**
 * Persistence gateway for `codenavi.auth.oidcstates`: server-side, single-use
 * authorization state bound to the initiating session. State ids are HMAC
 * digests computed by the service layer; claiming is one atomic
 * findOneAndUpdate so a replayed callback can never consume the same state
 * twice.
 */
export class OidcStateRepository {
    private readonly states: CollectionLike<any>;

    constructor(store: Store) {
        this.states = store.collection('codenavi.auth.oidcstates');
    }

    async createIndexes() {
        await this.states.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
    }

    async insertState(state: OidcStateDocument) {
        return this.states.insertOne({
            _id: state.id,
            domainId: state.domainId,
            provider: state.provider,
            nonce: state.nonce,
            verifier: state.verifier,
            sid: state.sid,
            createdAt: state.createdAt,
            expiresAt: state.expiresAt,
            usedAt: null,
        });
    }

    /**
     * Atomically consumes a live state: only an unused, unexpired state that
     * matches the digest, domain, provider and initiating sid can be marked
     * used. The claimed document carries the nonce and PKCE verifier the
     * callback needs.
     */
    async claimState(claim: OidcStateClaim): Promise<any | null> {
        return this.states.findOneAndUpdate(
            {
                _id: claim.id,
                domainId: claim.domainId,
                provider: claim.provider,
                sid: claim.sid,
                usedAt: null,
                expiresAt: { $gt: claim.now },
            },
            { $set: { usedAt: claim.now } },
            { returnDocument: 'after' },
        );
    }
}
