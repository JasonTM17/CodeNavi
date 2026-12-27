import type { ApiRouteGroup } from './types.ts';

export const judgingRoutes: ApiRouteGroup = {
    domain: 'judging',
    prefix: '/codenavi/api/v1/judging',
    description: 'Live executor capabilities and staff queue/operations overview.',
    endpoints: [
        { method: 'GET', path: '/codenavi/api/v1/judging/capabilities', legacyAlias: '/codenavi/api/v1/capabilities', summary: 'List live verified capabilities in the shared registry' },
        { method: 'GET', path: '/codenavi/api/v1/admin/judging/operations', legacyAlias: '/codenavi/api/v1/admin/operations', summary: 'Operations overview for staff' },
    ],
};
