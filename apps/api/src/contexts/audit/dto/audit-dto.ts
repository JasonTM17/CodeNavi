import { positiveInt } from '../../../platform/http/request.ts';

import domain from '../../../domain/bridge.ts';

export interface AuditLogDto {
    domainId: string;
    uid: number;
    action: string;
    subject: string;
    reason?: string;
    requestId?: string;
}

export interface AuditRecordDto extends AuditLogDto {
    createdAt: Date;
}

/** Bounded, single-line audit reason: control characters never reach storage. */
export const MAX_AUDIT_REASON_LENGTH = 200;
const AUDIT_REQUEST_ID_PATTERN = /^[A-Za-z0-9._-]{8,64}$/;

export function sanitizeAuditReason(value: unknown): string | undefined {
    if (typeof value !== 'string') return undefined;
    const cleaned = value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (!cleaned) return undefined;
    return cleaned.length > MAX_AUDIT_REASON_LENGTH ? cleaned.slice(0, MAX_AUDIT_REASON_LENGTH).trimEnd() : cleaned;
}

export function sanitizeAuditRequestId(value: unknown): string | undefined {
    if (typeof value !== 'string') return undefined;
    const cleaned = value.trim();
    return AUDIT_REQUEST_ID_PATTERN.test(cleaned) ? cleaned : undefined;
}

export function auditRecordDto(input: AuditLogDto, now = new Date()): AuditRecordDto {
    const reason = sanitizeAuditReason(input.reason);
    const requestId = sanitizeAuditRequestId(input.requestId);
    return {
        domainId: input.domainId,
        uid: input.uid,
        action: input.action,
        subject: input.subject,
        ...(reason !== undefined ? { reason } : {}),
        ...(requestId !== undefined ? { requestId } : {}),
        createdAt: now,
    };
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
        items: rows.map((row) => {
            const reason = sanitizeAuditReason(row.reason);
            const requestId = sanitizeAuditRequestId(row.requestId);
            return {
                uid: row.uid,
                action: row.action,
                subject: row.subject,
                ...(reason !== undefined ? { reason } : {}),
                ...(requestId !== undefined ? { requestId } : {}),
                createdAt: row.createdAt,
            };
        }),
        limit,
    };
}
