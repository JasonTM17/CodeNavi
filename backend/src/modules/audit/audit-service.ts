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
}
