import { createRequire } from 'node:module';
import { positiveInt } from '../../../platform/http/request.ts';

const require = createRequire(import.meta.url);
const domain = require('../../../domain/validation.cjs');

export interface AuditLogDto {
    domainId: string;
    uid: number;
    action: string;
    subject: string;
}

export interface AuditRecordDto extends AuditLogDto {
    createdAt: Date;
}

export function auditRecordDto(input: AuditLogDto, now = new Date()): AuditRecordDto {
    return { ...input, createdAt: now };
}

export function auditListQueryDto(searchParams: URLSearchParams): { action?: string; uid?: number; limit: number } {
    const action = searchParams.get('action') || undefined;
    if (action && !/^[a-z][a-z0-9_.-]{1,80}$/.test(action)) domain.fail('INVALID_AUDIT_ACTION', 400);
    const uid = searchParams.get('uid');
    const limit = searchParams.get('limit');
    return {
        action,
        uid: uid ? positiveInt(uid, 'USER_ID') : undefined,
        limit: limit ? positiveInt(limit, 'LIMIT') : 50,
    };
}

export function auditListDto(rows: any[], limit: number) {
    return {
        items: rows.map((row) => ({
            uid: row.uid,
            action: row.action,
            subject: row.subject,
            createdAt: row.createdAt,
        })),
        limit,
    };
}
