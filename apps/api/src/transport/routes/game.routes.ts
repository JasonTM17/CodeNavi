import type { ApiRouteGroup } from './types.ts';

export const gameRoutes: ApiRouteGroup = {
    domain: 'game',
    prefix: '/codenavi/api/v1/game',
    description: 'System Design Crash Lab campaign map, player profile, budgeted runs, and progressive hints.',
    endpoints: [
        { method: 'GET', path: '/codenavi/api/v1/game/profile', summary: 'Get current learner game profile and stars' },
        { method: 'GET', path: '/codenavi/api/v1/game/map', summary: 'Get System Design campaign worlds and level progress' },
        { method: 'POST', path: '/codenavi/api/v1/game/runs', summary: 'Reserve budget and enqueue a System Design level run' },
        { method: 'POST', path: '/codenavi/api/v1/game/hints', summary: 'Unlock a tiered hint for a game level' },
    ],
};
