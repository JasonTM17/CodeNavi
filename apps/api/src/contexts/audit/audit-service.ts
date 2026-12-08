import type { CollectionLike, Store } from '../../platform/store.ts';

/**
 * Audit context. Owns the `codenavi.audit` collection and nothing else; no other
 * context may write to it, and it reads no other context's data.
 */
export class AuditService {
    public readonly audit: CollectionLike<any>;

    constructor(store: Store) {
        this.audit = store.collection('codenavi.audit');
    }

    async createIndexes() {
        await this.audit.createIndex({ domainId: 1, createdAt: -1 });
    }

    async log(domainId: string, uid: number, action: string, subject: string) {
        await this.audit.insertOne({ domainId, uid, action, subject, createdAt: new Date() });
    }
}
