import type { ApiRouteGroup } from './types.ts';

export const gameRoutes: ApiRouteGroup = {
    domain: 'game',
    prefix: '/codenavi/api/v1/game',
    description: 'All-pillar campaign map, weekly leaderboard, learner profile, budgeted submits, and progressive hints.',
    endpoints: [
        { method: 'GET', path: '/codenavi/api/v1/game/profile', summary: 'Get current learner game profile and stars' },
        { method: 'GET', path: '/codenavi/api/v1/game/map', summary: 'Get campaign worlds and level progress' },
        { method: 'GET', path: '/codenavi/api/v1/game/weekly', summary: 'Get Vietnam ISO-week campaign leaderboard' },
        { method: 'POST', path: '/codenavi/api/v1/game/runs', summary: 'Reserve budget and enqueue a campaign level submit' },
        { method: 'POST', path: '/codenavi/api/v1/game/hints', summary: 'Unlock a tiered hint for a game level' },
    ],
};
