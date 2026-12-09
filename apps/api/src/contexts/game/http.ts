import type { ApiContext, ApiRouteHandler } from '../../transport/api-context.ts';

/**
 * Game projection surface. Read-only: like the leaderboard it never writes a record, it only
 * replays them into the campaign shape a player sees. Run, hint and save routes land here in
 * Phase 4, when the context gains its own collections.
 */
export const handleGameApi: ApiRouteHandler = async (ctx: ApiContext) => {
    const { method, path } = ctx;

    if (method === 'GET' && path === '/game/profile') {
        ctx.requireSignedIn();
        ctx.sendJson(200, await ctx.service.gameProfile(ctx.domainId, ctx.user));
        return true;
    }

    if (method === 'GET' && path === '/game/map') {
        ctx.sendJson(200, await ctx.service.gameMap(ctx.domainId, ctx.user));
        return true;
    }

    return false;
};
