import type { ApiRouteGroup } from './types.ts';

export const systemRoutes: ApiRouteGroup = {
    domain: 'system',
    prefix: '/system',
    description: 'Edge health probes, Prometheus metrics, OpenAPI contract, and live route catalog.',
    endpoints: [
        { method: 'GET', path: '/system/health', legacyAlias: '/healthz', summary: 'Process liveness probe (edge root)' },
        { method: 'GET', path: '/system/ready', legacyAlias: '/readyz', summary: 'Dependency and draining readiness probe (edge root)' },
        { method: 'GET', path: '/system/metrics', legacyAlias: '/metrics', summary: 'Prometheus exposition v0.0.4 metrics (edge root)' },
        { method: 'GET', path: '/codenavi/api/v1/openapi.json', summary: 'OpenAPI 3.1.0 specification document' },
        { method: 'GET', path: '/codenavi/api/v1/system/routes', summary: 'Structured domain-grouped API route catalog' },
    ],
};
