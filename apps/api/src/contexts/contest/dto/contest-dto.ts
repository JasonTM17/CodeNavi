import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const domain = require('../../../domain/validation.cjs');

/** Request body limits, kept next to the request mapping they guard. */
export const CONTEST_CREATE_BODY_BYTES = 64 * 1024;
export const CONTEST_MUTATION_BODY_BYTES = 16 * 1024;

export interface ContestScoreboardQueryDto {
    includeFrozenOut: boolean;
}

/**
 * Query mapping for GET /contests/:id/scoreboard: `?full=true` asks for the
 * staff view that reveals frozen-out records; anything else is the public board.
 */
export function scoreboardQueryDto(searchParams: URLSearchParams): ContestScoreboardQueryDto {
    return { includeFrozenOut: searchParams.get('full') === 'true' };
}

/**
 * Request mapping for the body-less mutations (register, archive): a single
 * unexpected field is rejected before the use case is touched. Responses are
 * the use-case results themselves, sent unchanged by the controller.
 */
export function emptyRequestDto(body: any): void {
    if (Object.keys(body).length) domain.fail('UNEXPECTED_FIELD', 400);
}
