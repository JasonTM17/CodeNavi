import { ref, respRef, okJson, queryParam } from './helpers.ts';

export const systemPaths = {
    '/healthz': {
        get: {
            tags: ['System'],
            summary: 'Process liveness probe',
            responses: { '200': okJson('Process is alive.', ref('HealthResponse')) },
        },
    },
    '/readyz': {
        get: {
            tags: ['System'],
            summary: 'Dependency and draining readiness probe',
            parameters: [
                queryParam('strict', 'When 1, fail readiness if zero live executor capabilities exist.', {
                    type: 'string',
                    enum: ['1'],
                }),
            ],
            responses: {
                '200': okJson('Process is ready to accept traffic.', ref('ReadyResponse')),
                '503': okJson('Draining, store unavailable, or capabilities empty in strict mode.', ref('ReadyResponse')),
            },
        },
    },
    '/metrics': {
        get: {
            tags: ['System'],
            summary: 'Prometheus exposition v0.0.4 metrics',
            security: [{ metricsBearer: [] }],
            responses: {
                '200': {
                    description: 'Prometheus text metrics.',
                    content: { 'text/plain; version=0.0.4; charset=utf-8': { schema: { type: 'string' } } },
                },
                '401': respRef('Unauthorized'),
                '404': respRef('NotFound'),
            },
        },
    },
    '/codenavi/api/v1/openapi.json': {
        get: {
            tags: ['System'],
            summary: 'OpenAPI 3.1.0 contract document',
            responses: { '200': okJson('OpenAPI specification JSON.', ref('GenericObject')) },
        },
    },
};
