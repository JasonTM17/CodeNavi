import { JSON_CONTENT, ref, respRef, okJson, pathParam, queryParam, mutationSecurity } from './helpers.ts';

export const contestPaths = {
    '/codenavi/api/v1/contests': {
        get: {
            tags: ['Contests'],
            summary: 'List visible contests',
            parameters: [
                queryParam('page', '1-based page number when paginating.', { type: 'integer', minimum: 1 }),
                queryParam('limit', 'Page size (1..100) when paginating.', {
                    type: 'integer',
                    minimum: 1,
                    maximum: 100,
                }),
            ],
            responses: { '200': okJson('Contest list.', ref('GenericObject')) },
        },
        post: {
            tags: ['Contests'],
            summary: 'Create a contest (staff only)',
            security: mutationSecurity,
            requestBody: { required: true, content: JSON_CONTENT(ref('ContestCreateRequest')) },
            responses: {
                '201': okJson('Created contest.', ref('GenericObject')),
                '403': respRef('Forbidden'),
            },
        },
    },
    '/codenavi/api/v1/contests/{cid}': {
        get: {
            tags: ['Contests'],
            summary: 'Get contest detail',
            parameters: [pathParam('cid', 'Contest UUID.')],
            responses: {
                '200': okJson('Contest detail.', ref('GenericObject')),
                '404': respRef('NotFound'),
            },
        },
    },
    '/codenavi/api/v1/contests/{cid}/register': {
        post: {
            tags: ['Contests'],
            summary: 'Idempotently register current user for a contest',
            security: mutationSecurity,
            parameters: [pathParam('cid', 'Contest UUID.')],
            responses: {
                '200': okJson('Registration state.', ref('GenericObject')),
                '401': respRef('Unauthorized'),
                '404': respRef('NotFound'),
            },
        },
    },
    '/codenavi/api/v1/contests/{cid}/scoreboard': {
        get: {
            tags: ['Contests'],
            summary: 'Replay-derived contest scoreboard',
            parameters: [
                pathParam('cid', 'Contest UUID.'),
                queryParam('includeFrozenOut', 'Include post-freeze rows (staff or creator only).', {
                    type: 'boolean',
                }),
                queryParam('page', '1-based page number when paginating.', { type: 'integer', minimum: 1 }),
                queryParam('limit', 'Page size (1..100) when paginating.', {
                    type: 'integer',
                    minimum: 1,
                    maximum: 100,
                }),
            ],
            responses: {
                '200': okJson('Scoreboard projection.', ref('GenericObject')),
                '304': { description: 'Not modified (If-None-Match matched the current ETag).' },
                '403': respRef('Forbidden'),
                '404': respRef('NotFound'),
            },
        },
    },
    '/codenavi/api/v1/contests/{cid}/scoreboard/export': {
        get: {
            tags: ['Contests'],
            summary: 'Export the contest scoreboard projection',
            parameters: [
                pathParam('cid', 'Contest UUID.'),
                queryParam('full', 'Full staff projection (staff or creator only).', { type: 'boolean' }),
                queryParam('page', '1-based page number when paginating.', { type: 'integer', minimum: 1 }),
                queryParam('limit', 'Page size (1..100) when paginating.', {
                    type: 'integer',
                    minimum: 1,
                    maximum: 100,
                }),
            ],
            responses: {
                '200': okJson('Exported scoreboard projection.', ref('GenericObject')),
                '304': { description: 'Not modified (If-None-Match matched the current ETag).' },
                '403': respRef('Forbidden'),
                '404': respRef('NotFound'),
            },
        },
    },
    '/codenavi/api/v1/contests/{cid}/clarifications': {
        get: {
            tags: ['Contests'],
            summary: 'List contest clarifications',
            parameters: [pathParam('cid', 'Contest UUID.')],
            responses: { '200': okJson('Clarifications list.', ref('GenericObject')) },
        },
        post: {
            tags: ['Contests'],
            summary: 'Post a contest clarification question',
            security: mutationSecurity,
            parameters: [pathParam('cid', 'Contest UUID.')],
            requestBody: { required: true, content: JSON_CONTENT(ref('GenericObject')) },
            responses: {
                '201': okJson('Created clarification.', ref('GenericObject')),
                '401': respRef('Unauthorized'),
            },
        },
    },
    '/codenavi/api/v1/contests/{cid}/clarifications/{clarId}/answer': {
        post: {
            tags: ['Contests'],
            summary: 'Answer a contest clarification (staff only)',
            security: mutationSecurity,
            parameters: [
                pathParam('cid', 'Contest UUID.'),
                pathParam('clarId', 'Clarification id.'),
            ],
            requestBody: { required: true, content: JSON_CONTENT(ref('GenericObject')) },
            responses: {
                '200': okJson('Answered clarification.', ref('GenericObject')),
                '403': respRef('Forbidden'),
            },
        },
    },
    '/codenavi/api/v1/contests/{cid}/archive': {
        post: {
            tags: ['Contests'],
            summary: 'Archive a contest (staff only)',
            security: mutationSecurity,
            parameters: [pathParam('cid', 'Contest UUID.')],
            responses: {
                '200': okJson('Archived contest.', ref('GenericObject')),
                '403': respRef('Forbidden'),
            },
        },
    },
};
