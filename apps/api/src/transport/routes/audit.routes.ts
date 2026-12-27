import type { ApiRouteGroup } from './types.ts';

export const auditRoutes: ApiRouteGroup = {
    domain: 'audit',
    prefix: '/codenavi/api/v1/admin/audit',
    description: 'Append-only operational audit trail queries for staff.',
    endpoints: [
        { method: 'GET', path: '/codenavi/api/v1/admin/audit/logs', legacyAlias: '/codenavi/api/v1/admin/audit', summary: 'Query append-only audit trail (staff only)' },
    ],
};
