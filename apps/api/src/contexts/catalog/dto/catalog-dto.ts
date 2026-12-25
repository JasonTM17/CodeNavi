import { createRequire } from 'node:module';
import { positiveInt } from '../../../platform/http/request.ts';

const require = createRequire(import.meta.url);
const domain = require('../../../domain/validation.cjs');

export interface BookmarkRequestDto {
    bookmarked: boolean;
}

export function catalogQueryDto(searchParams: URLSearchParams): Record<string, string> {
    return Object.fromEntries(searchParams.entries());
}

export function problemIdDto(raw: string): number {
    return positiveInt(raw, 'PROBLEM_ID');
}

export function bookmarkRequestDto(body: any): BookmarkRequestDto {
    if (typeof body.bookmarked !== 'boolean' || Object.keys(body).length !== 1) {
        domain.fail('INVALID_BOOKMARK', 400);
    }
    return { bookmarked: body.bookmarked };
}

export function bookmarkResponseDto(problemId: number, bookmarked: boolean) {
    return { problemId, bookmarked };
}
