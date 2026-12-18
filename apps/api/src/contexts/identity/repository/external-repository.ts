import type { CollectionLike, Store } from '../../../platform/store.ts';

export interface ExternalLinkDocument {
    linkId: string;
    domainId: string;
    uid: number;
    issuer: string;
    sub: string;
    createdAt: Date;
}

/**
 * Persistence gateway for `codenavi.auth.externals`: the link between an
 * external identity (issuer + sub) and a local account. Link ids are HMAC
 * digests computed by the service layer; duplicate-key errors on insert
 * propagate so the caller can retry the link resolution.
 */
export class ExternalIdentityRepository {
    private readonly externals: CollectionLike<any>;

    constructor(store: Store) {
        this.externals = store.collection('codenavi.auth.externals');
    }

    async findLink(linkId: string): Promise<any | null> {
        return this.externals.findOne({ _id: linkId });
    }

    async insertLink(link: ExternalLinkDocument) {
        return this.externals.insertOne({
            _id: link.linkId,
            domainId: link.domainId,
            uid: link.uid,
            issuer: link.issuer,
            sub: link.sub,
            createdAt: link.createdAt,
        });
    }
}
