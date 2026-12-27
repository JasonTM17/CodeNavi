import type { CollectionLike, Store } from '../../../platform/store.ts';
import type { AuditRecordDto } from '../dto/audit-dto.ts';

/** Sole writer for the audit context's append-only collection. */
export class AuditRepository {
    public readonly audit: CollectionLike<any>;

    constructor(store: Store) {
        this.audit = store.collection('codenavi.audit');
    }

    async createIndexes() {
        // The list page sorts {createdAt:-1,_id:-1} within one domain, so the cursor
        // field is part of the index; a createdAt-only index forces a blocking SORT
        // of the domain's whole audit history for a 50-row page (D3 measurement).
        await this.audit.createIndex({ domainId: 1, createdAt: -1, _id: -1 });
    }

    async insert(record: AuditRecordDto) {
        await this.audit.insertOne(record);
    }

    async list(domainId: string, options: { action?: string; uid?: number; limit: number }): Promise<any[]> {
        const query: Record<string, any> = { domainId };
        if (options.action) query.action = options.action;
        if (options.uid !== undefined) query.uid = options.uid;
        return this.audit.find(query).sort({ createdAt: -1, _id: -1 }).limit(options.limit).toArray();
    }
}
