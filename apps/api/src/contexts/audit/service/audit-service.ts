import type { Store } from '../../../platform/store.ts';
import { auditRecordDto } from '../dto/audit-dto.ts';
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

    async log(domainId: string, uid: number, action: string, subject: string) {
        await this.repository.insert(auditRecordDto({ domainId, uid, action, subject }));
    }
}
