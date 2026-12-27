import { parseSubmissionRequest } from '@codenavi/contracts';

import domain from '../../../domain/bridge.ts';

const RUN_FIELDS = ['levelId', 'topology', 'revisionId', 'runtimeId', 'idempotencyKey'];
const HINT_FIELDS = ['levelId', 'tier'];
export const HINT_TIERS: readonly string[] = ['nudge', 'diagram', 'solution'];

export interface GameRunRequestDto {
    levelId: number;
    topology: string;
    revisionId?: string;
    runtimeId?: string;
    idempotencyKey?: string;
}

export interface GameHintRequestDto {
    levelId: number;
    tier: string;
}

function assertFields(body: any, allowed: string[]) {
    if (!body || Object.keys(body).some((key) => !allowed.includes(key))) domain.fail('UNEXPECTED_FIELD', 400);
}

function assertLevelId(body: any) {
    if (!Number.isSafeInteger(body.levelId) || body.levelId < 1) domain.fail('INVALID_PROBLEM_ID', 400);
}

function rethrowValidation(error: any): never {
    throw domain.fail(error?.code || 'INVALID_SUBMISSION', 400);
}

export function gameRunRequestDto(body: any): GameRunRequestDto {
    assertFields(body, RUN_FIELDS);
    if (typeof body.topology !== 'string' || !body.topology.length || body.topology.length > 256 * 1024) {
        domain.fail('INVALID_TOPOLOGY', 400);
    }
    assertLevelId(body);
    // Validate every supplied optional-to-DTO field with the canonical submission validator so
    // bad formats fail before verified-email lookup, rate limiting and run budget reservation.
    // Required-field presence is enforced in gameSubmissionBody after email verification (403 contract).
    try {
        parseSubmissionRequest({
            problemId: body.levelId,
            revisionId: body.revisionId !== undefined ? body.revisionId : 'omitted-revision',
            runtimeId: body.runtimeId !== undefined ? body.runtimeId : 'sysdesign_sim',
            source: body.topology,
            idempotencyKey: body.idempotencyKey !== undefined ? body.idempotencyKey : 'omitted-key',
        });
    } catch (error: any) {
        rethrowValidation(error);
    }
    return {
        levelId: body.levelId,
        topology: body.topology,
        ...(body.revisionId !== undefined ? { revisionId: body.revisionId } : {}),
        ...(body.runtimeId !== undefined ? { runtimeId: body.runtimeId } : {}),
        ...(body.idempotencyKey !== undefined ? { idempotencyKey: body.idempotencyKey } : {}),
    };
}

/** Full required-field check; run after requireVerifiedEmail and before problem/budget side effects. */
export function gameSubmissionBody(input: GameRunRequestDto) {
    try {
        return parseSubmissionRequest({
            problemId: input.levelId,
            revisionId: input.revisionId,
            runtimeId: input.runtimeId,
            source: input.topology,
            idempotencyKey: input.idempotencyKey,
        });
    } catch (error: any) {
        return rethrowValidation(error);
    }
}

export function gameHintRequestDto(body: any): GameHintRequestDto {
    assertFields(body, HINT_FIELDS);
    assertLevelId(body);
    if (typeof body.tier !== 'string') domain.fail('INVALID_HINT_TIER', 400);
    return { levelId: body.levelId, tier: body.tier };
}

/** Membership check kept callable after email/rate-limit so tier precedence predates authorization. */
export function assertAllowedHintTier(tier: string) {
    if (!HINT_TIERS.includes(tier)) domain.fail('INVALID_HINT_TIER', 400);
}

export function gameRunResponseDto(result: any, reservation: any) {
    return {
        ...result,
        quota: { counted: reservation.counted, runsUsed: reservation.runsUsed, limit: reservation.limit },
    };
}
