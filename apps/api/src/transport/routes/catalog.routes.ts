import type { ApiRouteGroup } from './types.ts';

export const catalogRoutes: ApiRouteGroup = {
    domain: 'catalog',
    prefix: '/codenavi/api/v1/catalog',
    description: 'Published problem catalog browsing, problem detail retrieval, and learner bookmarks.',
    endpoints: [
        { method: 'GET', path: '/codenavi/api/v1/catalog/problems', legacyAlias: '/codenavi/api/v1/problems', summary: 'Browse published problems with filtering and pagination' },
        { method: 'GET', path: '/codenavi/api/v1/catalog/problems/:problemId', legacyAlias: '/codenavi/api/v1/problems/:pid', summary: 'Get public problem detail for the active revision' },
        { method: 'POST', path: '/codenavi/api/v1/catalog/problems/:problemId/bookmark', legacyAlias: '/codenavi/api/v1/problems/:pid/bookmark', summary: 'Set or clear problem bookmark for the current user' },
    ],
};
