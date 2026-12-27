/**
 * Thin compatibility facade for the HTTP transport contract.
 * Implementations live in `transport/types.ts`, `transport/middleware/`,
 * `transport/controllers/`, and `transport/router/`.
 */
export { API_BASE_PATH, type ApiContext, type ApiRouteHandler, type ApiRouterDeps, type ApiSession } from './types.ts';
export { requirePerm, requireSignedIn } from './middleware/auth-guard.ts';
export { createApiRouter } from './router/api-router.ts';
