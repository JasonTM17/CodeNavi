import { JSON_CONTENT, ref, respRef, okJson, mutationSecurity, sessionSecurity } from './helpers.ts';

export const gamePaths = {
    '/codenavi/api/v1/game/profile': {
        get: {
            tags: ['Game'],
            summary: 'Read campaign profile, rank progress and daily run budget',
            security: sessionSecurity,
            responses: {
                '200': okJson('Game profile.', ref('GenericObject')),
                '401': respRef('Unauthorized'),
            },
        },
    },
    '/codenavi/api/v1/game/map': {
        get: {
            tags: ['Game'],
            summary: 'Read all-pillar campaign map and level progression',
            responses: { '200': okJson('Campaign map.', ref('GenericObject')) },
        },
    },
    '/codenavi/api/v1/game/weekly': {
        get: {
            tags: ['Game'],
            summary: 'Read Vietnam ISO-week campaign leaderboard and viewer standing',
            responses: { '200': okJson('Weekly campaign leaderboard.', ref('GenericObject')) },
        },
    },
    '/codenavi/api/v1/game/runs': {
        post: {
            tags: ['Game'],
            summary: 'Reserve daily budget and submit a campaign level solution',
            security: mutationSecurity,
            requestBody: { required: true, content: JSON_CONTENT(ref('GameRunRequest')) },
            responses: {
                '202': okJson('Accepted campaign run.', ref('GenericObject')),
                '400': respRef('BadRequest'),
                '401': respRef('Unauthorized'),
                '403': respRef('Forbidden'),
                '404': respRef('NotFound'),
                '409': respRef('Conflict'),
                '429': respRef('TooManyRequests'),
            },
        },
    },
    '/codenavi/api/v1/game/hints': {
        post: {
            tags: ['Game'],
            summary: 'Unlock a campaign level hint tier',
            security: mutationSecurity,
            requestBody: { required: true, content: JSON_CONTENT(ref('GameHintRequest')) },
            responses: {
                '200': okJson('Unlocked hint.', ref('GenericObject')),
                '400': respRef('BadRequest'),
                '401': respRef('Unauthorized'),
                '403': respRef('Forbidden'),
                '404': respRef('NotFound'),
                '429': respRef('TooManyRequests'),
            },
        },
    },
};
