import type { CollectionLike, Store } from '../../../platform/store.ts';
import type { AuditRecordDto } from '../dto/audit-dto.ts';

/** Sole writer for the audit context's append-only collection. */
export class AuditRepository {
    public readonly audit: CollectionLike<any>;

    constructor(store: Store) {
        this.audit = store.collection('codenavi.audit');
    }

    async createIndexes() {
        await this.audit.createIndex({ domainId: 1, createdAt: -1 });
    }

    async insert(record: AuditRecordDto) {
        await this.audit.insertOne(record);
    }
}
