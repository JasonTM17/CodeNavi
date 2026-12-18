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
