import { ref, okJson, queryParam } from './helpers.ts';

export const leaderboardPaths = {
    '/codenavi/api/v1/leaderboard': {
        get: {
            tags: ['Leaderboard'],
            summary: 'Practice leaderboard derived from finished submissions',
            parameters: [queryParam('limit', 'Maximum rows.', { type: 'integer', minimum: 1, maximum: 100 })],
            responses: { '200': okJson('Leaderboard rows.', ref('GenericObject')) },
        },
    },
    '/codenavi/api/v1/leaderboard/practice': {
        get: {
            tags: ['Leaderboard'],
            summary: 'Practice leaderboard derived from finished submissions (canonical alias of /leaderboard)',
            parameters: [queryParam('limit', 'Maximum rows.', { type: 'integer', minimum: 1, maximum: 100 })],
            responses: { '200': okJson('Leaderboard rows.', ref('GenericObject')) },
        },
    },
};
