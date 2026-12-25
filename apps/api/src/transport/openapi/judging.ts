import { ref, respRef, okJson, sessionSecurity } from './helpers.ts';

export const judgingPaths = {
    '/codenavi/api/v1/capabilities': {
        get: {
            tags: ['Judging'],
            summary: 'List live verified capabilities in the shared registry',
            responses: { '200': okJson('Capability list.', ref('GenericObject')) },
        },
    },
    '/codenavi/api/v1/admin/operations': {
        get: {
            tags: ['Judging'],
            summary: 'Operations overview for staff',
            security: sessionSecurity,
            responses: {
                '200': okJson('Operational inventory and capabilities.', ref('GenericObject')),
                '403': respRef('Forbidden'),
            },
        },
    },
};
