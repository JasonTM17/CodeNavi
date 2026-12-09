import { createRequire } from 'node:module';
import type { ApiContext, ApiRouteHandler } from '../../transport/api-context.ts';

const require = createRequire(import.meta.url);
const domain = require('../../domain/validation.cjs');

const RUN_FIELDS = ['levelId', 'topology', 'revisionId', 'runtimeId', 'idempotencyKey'];
const HINT_FIELDS = ['levelId', 'tier'];

/**
 * Game surface. Reads are pure projections. Writes reserve a run of the daily budget and then
 * hand the attempt to the ordinary submission path, so the game never becomes a second way to
 * grade code: same fences, same quota lock, same trust boundary. Run and hint writes additionally
 * require a verified email, while the map and level statements stay readable to everyone.
 */
async function requireVerifiedEmail(ctx: ApiContext) {
    // devLocal synthesises an identity that owns no account row, so it can never hold a verified
    // email; the boot guard already refuses CODENAVI_DEV_LOCAL in production, which is what makes
    // this exemption dev-only rather than a hole. Everything else must verify.
    if (ctx.devLocal) return;
    const status = await ctx.auth.getEmailStatus(ctx.domainId, ctx.user.id);
    if (!status?.verified) domain.fail('EMAIL_VERIFICATION_REQUIRED', 403);
}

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
        const body = await ctx.readJsonBody(512 * 1024);
        if (!body || Object.keys(body).some((key) => !RUN_FIELDS.includes(key))) domain.fail('UNEXPECTED_FIELD', 400);
        if (typeof body.topology !== 'string' || !body.topology.length || body.topology.length > 256 * 1024) {
            domain.fail('INVALID_TOPOLOGY', 400);
        }
        if (!Number.isSafeInteger(body.levelId) || body.levelId < 1) domain.fail('INVALID_PROBLEM_ID', 400);
        // Malformed requests are rejected before the verified-email lookup and before any
        // budget is touched, so a typo cannot spend a day's runs.
        await requireVerifiedEmail(ctx);
        await ctx.rateLimiter.check(`game-run:${ctx.user.id}`, 60, 20);
        const reservation = await ctx.service.gameReserveRun(ctx.domainId, ctx.user.id, String(body.levelId), body.topology);
        await ctx.authorizeProblem(body.levelId);
        try {
            const result = await ctx.service.submit(ctx.domainId, ctx.user.id, 'submit', {
                problemId: body.levelId,
                revisionId: body.revisionId,
                runtimeId: body.runtimeId,
                source: body.topology,
                ...(body.idempotencyKey ? { idempotencyKey: body.idempotencyKey } : {}),
            });
            ctx.sendJson(202, { ...result, quota: { counted: reservation.counted, runsUsed: reservation.runsUsed, limit: reservation.limit } });
        } catch (error) {
            // A rejected attempt must not silently consume a day's budget.
            if (reservation.counted) await ctx.service.gameReleaseRun(ctx.domainId, ctx.user.id, String(body.levelId), body.topology);
            throw error;
        }
        return true;
    }

    if (method === 'POST' && path === '/game/hints') {
        ctx.requireSignedIn();
        const body = await ctx.readJsonBody(16 * 1024);
        if (!body || Object.keys(body).some((key) => !HINT_FIELDS.includes(key))) domain.fail('UNEXPECTED_FIELD', 400);
        if (!Number.isSafeInteger(body.levelId) || body.levelId < 1) domain.fail('INVALID_PROBLEM_ID', 400);
        await requireVerifiedEmail(ctx);
        await ctx.rateLimiter.check(`game-hint:${ctx.user.id}`, 60, 60);
        ctx.sendJson(200, await ctx.service.gameOpenHint(ctx.domainId, ctx.user.id, String(body.levelId), body.tier));
        return true;
    }

    return false;
};
