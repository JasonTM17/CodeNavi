
import domain from '../../../domain/bridge.ts';
import { positiveInt } from '../../../platform/http/request.ts';

/** Request body limits, kept next to the request mapping they guard. */
export const CONTEST_CREATE_BODY_BYTES = 64 * 1024;
export const CONTEST_MUTATION_BODY_BYTES = 16 * 1024;
export const CONTEST_PAGE_LIMIT_MAX = 100;
const CONTEST_PAGE_LIMIT_DEFAULT = 100;

export interface ContestPaginationQueryDto {
    page: number;
    limit: number;
}

export interface ContestScoreboardQueryDto {
    includeFrozenOut: boolean;
    pagination: ContestPaginationQueryDto | null;
}

/**
 * Query mapping for GET /contests and GET /contests/:id/scoreboard: page and
 * limit are only honored as a pair when either is present. Omitted means the
 * backward-compatible legacy response shape; present values must be positive
 * integers with a bounded limit.
 */
export function contestPaginationQueryDto(searchParams: URLSearchParams): ContestPaginationQueryDto | null {
    const pageRaw = searchParams.get('page');
    const limitRaw = searchParams.get('limit');
    if (pageRaw === null && limitRaw === null) return null;
    const page = pageRaw === null ? 1 : positiveInt(pageRaw, 'PAGE');
    const limit = limitRaw === null ? CONTEST_PAGE_LIMIT_DEFAULT : positiveInt(limitRaw, 'LIMIT');
    if (limit > CONTEST_PAGE_LIMIT_MAX) domain.fail('INVALID_LIMIT', 400);
    return { page, limit };
}

export function contestListQueryDto(searchParams: URLSearchParams): ContestPaginationQueryDto | null {
    return contestPaginationQueryDto(searchParams);
}

/**
 * Query mapping for GET /contests/:id/scoreboard and its export twin:
 * `?full=true` asks for the staff view that reveals frozen-out records; anything
 * else is the public board.
 */
export function scoreboardQueryDto(searchParams: URLSearchParams): ContestScoreboardQueryDto {
    return {
        includeFrozenOut: searchParams.get('full') === 'true',
        pagination: contestPaginationQueryDto(searchParams),
    };
}

/** Slice a contest list while keeping its existing `items` and `total` fields. */
export function paginateContestList(result: any, pagination: ContestPaginationQueryDto) {
    const source = Array.isArray(result?.items) ? result.items : [];
    const total = Number.isSafeInteger(result?.total) ? result.total : source.length;
    const start = (pagination.page - 1) * pagination.limit;
    const items = source.slice(start, start + pagination.limit);
    return {
        ...result,
        items,
        total,
        page: pagination.page,
        limit: pagination.limit,
        hasMore: start + items.length < total,
    };
}

/** Slice scoreboard rows while keeping `participantCount` and every other field. */
export function paginateScoreboard(board: any, pagination: ContestPaginationQueryDto) {
    const source = Array.isArray(board?.rows) ? board.rows : [];
    const total = source.length;
    const start = (pagination.page - 1) * pagination.limit;
    const rows = source.slice(start, start + pagination.limit);
    return {
        ...board,
        rows,
        total,
        page: pagination.page,
        limit: pagination.limit,
        hasMore: start + rows.length < total,
    };
}

/**
 * Request mapping for the body-less mutations (register, archive): a single
 * unexpected field is rejected before the use case is touched. Responses are
 * the use-case results themselves, sent unchanged by the controller.
 */
export function emptyRequestDto(body: any): void {
    if (Object.keys(body).length) domain.fail('UNEXPECTED_FIELD', 400);
}
