import { createRequire } from 'node:module';
import { positiveInt } from '../../../platform/http/request.ts';

const require = createRequire(import.meta.url);
const domain = require('../../../domain/validation.cjs');

/** Request body limits, kept next to the request mapping they guard. */
export const SUBMIT_BODY_BYTES = 512 * 1024;
export const REJUDGE_BODY_BYTES = 16 * 1024;

export interface SubmissionHistoryQueryDto {
    problemId?: number;
    page: number;
}

/**
 * Query mapping for GET /submissions: `?problemId=` and `?page=` are positive
 * integers when present; anything else is rejected before the use case runs.
 */
export function historyQueryDto(searchParams: URLSearchParams): SubmissionHistoryQueryDto {
    const pidParam = searchParams.get('problemId');
    const pageParam = searchParams.get('page');
    return {
        problemId: pidParam ? positiveInt(pidParam, 'PROBLEM_ID') : undefined,
        page: pageParam ? positiveInt(pageParam, 'PAGE') : 1,
    };
}

export interface RejudgeRequestDto {
    revisionId?: string;
}

/**
 * Request mapping for POST /admin/submissions/:id/rejudge: the only accepted
 * field is `revisionId`; a single unexpected field is rejected up front.
 */
export function rejudgeRequestDto(body: any): RejudgeRequestDto {
    if (Object.keys(body).some((k) => k !== 'revisionId')) domain.fail('UNEXPECTED_FIELD', 400);
    return { revisionId: body.revisionId };
}

/** Response mapping for the record detail read: the full public projection. */
export function recordDetailDto(record: any) {
    return domain.publicRecord(record, true);
}
