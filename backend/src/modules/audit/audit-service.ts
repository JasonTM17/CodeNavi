import type { CollectionLike } from '../../repositories/store.ts';

const date = () => new Date();

/** Audit bounded context: append-only operational audit events. */
export class AuditService {
    private readonly audit: CollectionLike<any>;

    constructor(audit: CollectionLike<any>) {
        this.audit = audit;
    }

    async log(domainId: string, uid: number, action: string, subject: string) {
        await this.audit.insertOne({ domainId, uid, action, subject, createdAt: date() });
    }

    async list(domainId: string, options: { action?: string; uid?: number; limit?: number } = {}) {
        const query: Record<string, any> = { domainId };
        if (options.action) query.action = options.action;
        if (options.uid) query.uid = options.uid;
        const limit = Math.max(1, Math.min(100, Math.floor(options.limit || 50)));
        const rows = await this.audit.find(query).sort({ createdAt: -1, _id: -1 }).limit(limit).toArray();
        return {
            items: rows.map((row: any) => ({
                uid: row.uid,
                action: row.action,
                subject: row.subject,
                createdAt: row.createdAt,
            })),
            limit,
        };
    }
}
