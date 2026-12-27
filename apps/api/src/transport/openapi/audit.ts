import { ref, respRef, okJson, queryParam, sessionSecurity } from './helpers.ts';

export const auditPaths = {
    '/codenavi/api/v1/admin/audit': {
        get: {
            tags: ['Audit'],
            summary: 'Query append-only audit trail (staff only)',
            security: sessionSecurity,
            parameters: [
                queryParam('action', 'Filter by audit action key.', { type: 'string' }),
                queryParam('uid', 'Filter by actor uid.', { type: 'integer', minimum: 1 }),
                queryParam('limit', 'Maximum audit rows.', { type: 'integer', minimum: 1, maximum: 100 }),
            ],
            responses: {
                '200': okJson('Audit entries.', ref('GenericObject')),
                '403': respRef('Forbidden'),
                '429': respRef('TooManyRequests'),
            },
        },
    },
    '/codenavi/api/v1/admin/audit/logs': {
        get: {
            tags: ['Audit'],
            summary: 'Query append-only audit trail (staff only, canonical alias of /admin/audit)',
            security: sessionSecurity,
            parameters: [
                queryParam('action', 'Filter by audit action key.', { type: 'string' }),
                queryParam('uid', 'Filter by actor uid.', { type: 'integer', minimum: 1 }),
                queryParam('limit', 'Maximum audit rows.', { type: 'integer', minimum: 1, maximum: 100 }),
            ],
            responses: {
                '200': okJson('Audit entries.', ref('GenericObject')),
                '403': respRef('Forbidden'),
                '429': respRef('TooManyRequests'),
            },
        },
    },
};
