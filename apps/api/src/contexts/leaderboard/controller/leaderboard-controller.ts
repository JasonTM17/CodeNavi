import type { ApiContext, ApiRouteHandler } from '../../../transport/api-context.ts';
import { leaderboardLimitDto } from '../dto/leaderboard-dto.ts';

/** Read-only leaderboard HTTP adapter. */
export const handleLeaderboardApi: ApiRouteHandler = async (ctx: ApiContext) => {
    if (ctx.method !== 'GET' || ctx.path !== '/leaderboard') return false;
    const limit = leaderboardLimitDto(ctx.url.searchParams.get('limit'));
    ctx.sendJson(200, await ctx.service.leaderboard(ctx.domainId, limit));
    return true;
};
