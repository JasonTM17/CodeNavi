import type { ApiRouteGroup } from './types.ts';

export const contestRoutes: ApiRouteGroup = {
    domain: 'contest',
    prefix: '/codenavi/api/v1/contests',
    description: 'Contest listing, creation, registration, scoreboard projections, clarifications, and archiving.',
    endpoints: [
        { method: 'GET', path: '/codenavi/api/v1/contests', summary: 'List visible contests' },
        { method: 'POST', path: '/codenavi/api/v1/contests', summary: 'Create a contest (staff/publisher only)' },
        { method: 'GET', path: '/codenavi/api/v1/contests/:cid', summary: 'Get contest detail' },
        { method: 'POST', path: '/codenavi/api/v1/contests/:cid/register', summary: 'Register for a contest' },
        { method: 'GET', path: '/codenavi/api/v1/contests/:cid/scoreboard', summary: 'Read contest scoreboard projection' },
        { method: 'GET', path: '/codenavi/api/v1/contests/:cid/scoreboard/export', summary: 'Export contest scoreboard projection' },
        { method: 'GET', path: '/codenavi/api/v1/contests/:cid/clarifications', summary: 'List contest clarifications' },
        { method: 'POST', path: '/codenavi/api/v1/contests/:cid/clarifications', summary: 'Submit a contest clarification question' },
        { method: 'POST', path: '/codenavi/api/v1/contests/:cid/clarifications/:clarId/answer', summary: 'Answer a contest clarification' },
        { method: 'POST', path: '/codenavi/api/v1/contests/:cid/archive', summary: 'Archive a contest' },
    ],
};
