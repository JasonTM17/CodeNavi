import { JSON_CONTENT, ref, respRef, okJson, pathParam, queryParam, mutationSecurity } from './helpers.ts';

export const catalogPaths = {
    '/codenavi/api/v1/problems': {
        get: {
            tags: ['Catalog'],
            summary: 'Browse published problems with filter/search/pagination',
            parameters: [
                queryParam('q', 'Search text.', { type: 'string' }),
                queryParam('mode', 'Problem execution mode.', { type: 'string' }),
                queryParam('difficulty', 'Difficulty filter.', { type: 'string' }),
                queryParam('tag', 'Case-insensitive exact tag label.', { type: 'string' }),
                queryParam('progress', 'Progress state filter.', { type: 'string' }),
                queryParam('sort', 'Sort order.', { type: 'string' }),
                queryParam('page', '1-based page number.', { type: 'integer', minimum: 1 }),
                queryParam('pageSize', 'Page size.', { type: 'integer', minimum: 1, maximum: 100 }),
            ],
            responses: { '200': okJson('Paged catalog projection.', ref('GenericObject')) },
        },
    },
    '/codenavi/api/v1/problems/{pid}': {
        get: {
            tags: ['Catalog'],
            summary: 'Get public problem detail for the active published revision',
            parameters: [pathParam('pid', 'Numeric problem id.', { type: 'integer', minimum: 1 })],
            responses: {
                '200': okJson('Public problem detail.', ref('GenericObject')),
                '404': respRef('NotFound'),
            },
        },
    },
    '/codenavi/api/v1/problems/{pid}/bookmark': {
        post: {
            tags: ['Catalog'],
            summary: 'Set or clear problem bookmark for the current user',
            security: mutationSecurity,
            parameters: [pathParam('pid', 'Numeric problem id.', { type: 'integer', minimum: 1 })],
            requestBody: { required: true, content: JSON_CONTENT(ref('BookmarkRequest')) },
            responses: {
                '200': okJson('Updated bookmark state.', ref('GenericObject')),
                '401': respRef('Unauthorized'),
                '404': respRef('NotFound'),
            },
        },
    },
    '/codenavi/api/v1/catalog/problems': {
        get: {
            tags: ['Catalog'],
            summary: 'Browse published problems with filter/search/pagination (canonical alias of /problems)',
            parameters: [
                queryParam('q', 'Search text.', { type: 'string' }),
                queryParam('mode', 'Problem execution mode.', { type: 'string' }),
                queryParam('difficulty', 'Difficulty filter.', { type: 'string' }),
                queryParam('tag', 'Case-insensitive exact tag label.', { type: 'string' }),
                queryParam('progress', 'Progress state filter.', { type: 'string' }),
                queryParam('sort', 'Sort order.', { type: 'string' }),
                queryParam('page', '1-based page number.', { type: 'integer', minimum: 1 }),
                queryParam('pageSize', 'Page size.', { type: 'integer', minimum: 1, maximum: 100 }),
            ],
            responses: { '200': okJson('Paged catalog projection.', ref('GenericObject')) },
        },
    },
    '/codenavi/api/v1/catalog/problems/{problemId}': {
        get: {
            tags: ['Catalog'],
            summary: 'Get public problem detail for the active published revision (canonical alias of /problems/{pid})',
            parameters: [pathParam('problemId', 'Numeric problem id.', { type: 'integer', minimum: 1 })],
            responses: {
                '200': okJson('Public problem detail.', ref('GenericObject')),
                '404': respRef('NotFound'),
            },
        },
    },
    '/codenavi/api/v1/catalog/problems/{problemId}/bookmark': {
        post: {
            tags: ['Catalog'],
            summary: 'Set or clear problem bookmark for the current user (canonical alias of /problems/{pid}/bookmark)',
            security: mutationSecurity,
            parameters: [pathParam('problemId', 'Numeric problem id.', { type: 'integer', minimum: 1 })],
            requestBody: { required: true, content: JSON_CONTENT(ref('BookmarkRequest')) },
            responses: {
                '200': okJson('Updated bookmark state.', ref('GenericObject')),
                '401': respRef('Unauthorized'),
                '404': respRef('NotFound'),
            },
        },
    },
};
