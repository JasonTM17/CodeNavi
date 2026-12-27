import type { ApiContext, ApiRouteHandler } from '../../../transport/api-context.ts';
import {
    assertAllowedHintTier,
    gameHintRequestDto,
    gameRunRequestDto,
    gameRunResponseDto,
    gameSubmissionBody,
} from '../dto/game-dto.ts';

import domain from '../../../domain/bridge.ts';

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

    if (method === 'GET' && path === '/game/weekly') {
        ctx.sendJson(200, await ctx.service.gameWeekly(ctx.domainId, ctx.user));
        return true;
    }

    if (method === 'POST' && path === '/game/runs') {
        ctx.requireSignedIn();
        ctx.requirePerm(ctx.user.permissions.submit);
        const input = gameRunRequestDto(await ctx.readJsonBody(512 * 1024));
        // Field formats are rejected in DTO before verified-email lookup; required-field
        // presence is rejected after verified-email (preserving 403 precedence) and before budget.
        await requireVerifiedEmail(ctx);
        const submission = gameSubmissionBody(input);
        await ctx.rateLimiter.check(`game-run:${ctx.user.id}`, 60, 20);
        const levelId = String(input.levelId);
        // Authorization runs before the reservation so a 404/403 can never leave a
        // counted run row behind for the rest of the Vietnam day.
        await ctx.authorizeProblem(input.levelId);
        const reservation = await ctx.service.gameReserveRun(
            ctx.domainId,
            ctx.user.id,
            levelId,
            input.topology,
            submission.idempotencyKey,
        );
        try {
            const result = await ctx.service.submit(
                ctx.domainId,
                ctx.user.id,
                'submit',
                {
                    problemId: submission.problemId,
                    revisionId: submission.revisionId,
                    runtimeId: submission.runtimeId,
                    source: submission.source,
                    idempotencyKey: submission.idempotencyKey,
                },
                { quotaUnitRef: reservation.usageId, sessionSid: ctx.session.sid },
            );
            let quotaState = reservation;
            try {
                const committed = await ctx.service.gameCommitRun(ctx.domainId, ctx.user.id, reservation, result?.recordId);
                quotaState = {
                    ...reservation,
                    runsUsed: committed.runsUsed,
                    ...(typeof committed.counted === 'boolean' ? { counted: committed.counted } : {}),
                };
            } catch {
                // Admission already succeeded: never release the counted row or turn an enqueued run into a 500.
            }
            ctx.sendJson(202, gameRunResponseDto(result, quotaState));
        } catch (error) {
            try {
                await ctx.service.gameReleaseReservation(ctx.domainId, ctx.user.id, reservation);
            } catch {
                // Compensation failure must never mask the original admission error.
            }
            throw error;
        }
        return true;
    }

    if (method === 'POST' && path === '/game/hints') {
        ctx.requireSignedIn();
        const input = gameHintRequestDto(await ctx.readJsonBody(16 * 1024));
        await requireVerifiedEmail(ctx);
        await ctx.rateLimiter.check(`game-hint:${ctx.user.id}`, 60, 60);
        assertAllowedHintTier(input.tier);
        // Authorize before any hint side effect. Hidden problems map to the same 404
        // LEVEL_NOT_FOUND contract as unknown campaign levels; visible levels without an
        // active published revision follow the read contract as PROBLEM_NOT_PUBLISHED.
        try {
            await ctx.authorizeProblem(input.levelId);
        } catch (error: any) {
            if (error?.code === 'PROBLEM_NOT_FOUND') domain.fail('LEVEL_NOT_FOUND', 404);
            throw error;
        }
        const revision = await ctx.service.activeRevision(ctx.domainId, input.levelId);
        if (!revision) domain.fail('PROBLEM_NOT_PUBLISHED', 404);
        ctx.sendJson(200, await ctx.service.gameOpenHint(ctx.domainId, ctx.user.id, String(input.levelId), input.tier));
        return true;
    }

    return false;
};
