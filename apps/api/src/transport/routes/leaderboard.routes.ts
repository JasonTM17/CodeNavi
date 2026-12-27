import type { ApiRouteGroup } from './types.ts';

export const leaderboardRoutes: ApiRouteGroup = {
    domain: 'leaderboard',
    prefix: '/codenavi/api/v1/leaderboard',
    description: 'Practice leaderboard derived from finished graded submissions.',
    endpoints: [
        { method: 'GET', path: '/codenavi/api/v1/leaderboard/practice', legacyAlias: '/codenavi/api/v1/leaderboard', summary: 'Get practice leaderboard rankings' },
    ],
};
