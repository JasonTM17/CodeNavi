import { createRequire } from 'node:module';
import type { ApiContext, ApiRouteHandler } from '../../../transport/api-context.ts';
import { gameHintRequestDto, gameRunRequestDto, gameRunResponseDto } from '../dto/game-dto.ts';

const require = createRequire(import.meta.url);
const domain = require('../../../domain/validation.cjs');

async function requireVerifiedEmail(ctx: ApiContext) {
    // Dev-local identity is synthetic and the production boot guard forbids this exemption there.
    if (ctx.devLocal) return;
    const status = await ctx.auth.getEmailStatus(ctx.domainId, ctx.user.id);
    if (!status?.verified) domain.fail('EMAIL_VERIFICATION_REQUIRED', 403);
}

/** Game HTTP adapter; reservation/compensation ordering is part of the public contract. */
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

    if (method === 'POST' && path === '/game/runs') {
        ctx.requireSignedIn();
        ctx.requirePerm(ctx.user.permissions.submit);
        const input = gameRunRequestDto(await ctx.readJsonBody(512 * 1024));
        // Malformed requests are rejected before the verified-email lookup and before any budget is touched.
        await requireVerifiedEmail(ctx);
        await ctx.rateLimiter.check(`game-run:${ctx.user.id}`, 60, 20);
        const levelId = String(input.levelId);
        // Authorization runs before the reservation so a 404/403 can never leave a
        // counted run row behind for the rest of the Vietnam day.
        await ctx.authorizeProblem(input.levelId);
        const reservation = await ctx.service.gameReserveRun(ctx.domainId, ctx.user.id, levelId, input.topology);
        try {
            const result = await ctx.service.submit(ctx.domainId, ctx.user.id, 'submit', {
                problemId: input.levelId,
                revisionId: input.revisionId,
                runtimeId: input.runtimeId,
                source: input.topology,
                ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
            });
            ctx.sendJson(202, gameRunResponseDto(result, reservation));
        } catch (error) {
            if (reservation.counted) await ctx.service.gameReleaseRun(ctx.domainId, ctx.user.id, levelId, input.topology);
            throw error;
        }
        return true;
    }

    if (method === 'POST' && path === '/game/hints') {
        ctx.requireSignedIn();
        const input = gameHintRequestDto(await ctx.readJsonBody(16 * 1024));
        await requireVerifiedEmail(ctx);
        await ctx.rateLimiter.check(`game-hint:${ctx.user.id}`, 60, 60);
        ctx.sendJson(200, await ctx.service.gameOpenHint(ctx.domainId, ctx.user.id, String(input.levelId), input.tier));
        return true;
    }

    return false;
};
