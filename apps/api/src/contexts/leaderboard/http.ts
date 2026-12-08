import type { ApiContext, ApiRouteHandler } from '../../transport/api-context.ts';

/** Leaderboard projection surface. Read-only: it never writes a record. */
export const handleLeaderboardApi: ApiRouteHandler = async (ctx: ApiContext) => {
    if (ctx.method !== 'GET' || ctx.path !== '/leaderboard') return false;
    const limit = Math.max(1, Math.min(100, Math.floor(Number(ctx.url.searchParams.get('limit'))) || 50));
    ctx.sendJson(200, await ctx.service.leaderboard(ctx.domainId, limit));
    return true;
};
