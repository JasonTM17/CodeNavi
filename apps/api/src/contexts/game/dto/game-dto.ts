import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const domain = require('../../../domain/validation.cjs');

const RUN_FIELDS = ['levelId', 'topology', 'revisionId', 'runtimeId', 'idempotencyKey'];
const HINT_FIELDS = ['levelId', 'tier'];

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

export function gameRunRequestDto(body: any): GameRunRequestDto {
    assertFields(body, RUN_FIELDS);
    if (typeof body.topology !== 'string' || !body.topology.length || body.topology.length > 256 * 1024) {
        domain.fail('INVALID_TOPOLOGY', 400);
    }
    assertLevelId(body);
    return {
        levelId: body.levelId,
        topology: body.topology,
        ...(body.revisionId !== undefined ? { revisionId: body.revisionId } : {}),
        ...(body.runtimeId !== undefined ? { runtimeId: body.runtimeId } : {}),
        ...(body.idempotencyKey !== undefined ? { idempotencyKey: body.idempotencyKey } : {}),
    };
}

export function gameHintRequestDto(body: any): GameHintRequestDto {
    assertFields(body, HINT_FIELDS);
    assertLevelId(body);
    return { levelId: body.levelId, tier: body.tier };
}

export function gameRunResponseDto(result: any, reservation: any) {
    return {
        ...result,
        quota: { counted: reservation.counted, runsUsed: reservation.runsUsed, limit: reservation.limit },
    };
}
