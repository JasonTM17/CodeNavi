import type { Store } from '../../../platform/store.ts';
import { auditListDto, auditRecordDto } from '../dto/audit-dto.ts';
import { AuditRepository } from '../repository/audit-repository.ts';

/** Audit use case; the repository is the only collection writer. */
export class AuditService {
    public readonly repository: AuditRepository;

    constructor(store: Store) {
        this.repository = new AuditRepository(store);
    }

    async createIndexes() {
        return this.repository.createIndexes();
    }

    async log(
        domainId: string,
        uid: number,
        action: string,
        subject: string,
        meta: { reason?: string; requestId?: string } = {},
    ) {
        await this.repository.insert(
            auditRecordDto({ domainId, uid, action, subject, reason: meta.reason, requestId: meta.requestId }),
        );
    }

    async list(domainId: string, options: { action?: string; uid?: number; limit?: number } = {}) {
        const limit = Math.max(1, Math.min(100, Math.floor(options.limit || 50)));
        const rows = await this.repository.list(domainId, { action: options.action, uid: options.uid, limit });
        return auditListDto(rows, limit);
    }
}
