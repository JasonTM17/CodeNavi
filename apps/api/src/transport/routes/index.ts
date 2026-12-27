import { auditRoutes } from './audit.routes.ts';
import { authoringRoutes } from './authoring.routes.ts';
import { catalogRoutes } from './catalog.routes.ts';
import { contestRoutes } from './contest.routes.ts';
import { gameRoutes } from './game.routes.ts';
import { identityRoutes } from './identity.routes.ts';
import { judgingRoutes } from './judging.routes.ts';
import { leaderboardRoutes } from './leaderboard.routes.ts';
import { submissionRoutes } from './submission.routes.ts';
import { systemRoutes } from './system.routes.ts';
import type { ApiRouteGroup } from './types.ts';

export type { ApiRouteEndpoint, ApiRouteGroup } from './types.ts';

export {
    auditRoutes,
    authoringRoutes,
    catalogRoutes,
    contestRoutes,
    gameRoutes,
    identityRoutes,
    judgingRoutes,
    leaderboardRoutes,
    submissionRoutes,
    systemRoutes,
};

/**
 * Canonical domain-grouped catalog of CodeNavi's HTTP endpoints, served live
 * at `GET /codenavi/api/v1/system/routes`.
 */
export const API_ROUTE_CATALOG: readonly ApiRouteGroup[] = [
    systemRoutes,
    identityRoutes,
    catalogRoutes,
    authoringRoutes,
    submissionRoutes,
    judgingRoutes,
    contestRoutes,
    leaderboardRoutes,
    gameRoutes,
    auditRoutes,
];
