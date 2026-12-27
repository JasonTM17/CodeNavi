import { positiveInt } from '../../../platform/http/request.ts';

import domain from '../../../domain/bridge.ts';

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
 *
 * `revisionId` is optional (omitted means "judge with the record's own revision"),
 * but when present it must be the canonical revision id the authoring API handed
 * out. Before this check any JSON value travelled to the authoring lookup, so
 * `{}`, a number or a name-shaped string reached the use case instead of a 400.
 */
export function rejudgeRequestDto(body: any): RejudgeRequestDto {
    if (!domain.plain(body)) domain.fail('INVALID_BODY', 400);
    if (Object.keys(body).some((k) => k !== 'revisionId')) domain.fail('UNEXPECTED_FIELD', 400);
    if (body.revisionId === undefined) return {};
    const revisionId = domain.string(body.revisionId, 'REVISION_ID', 64);
    if (!domain.REVISION_ID_PATTERN.test(revisionId)) domain.fail('INVALID_REVISION_ID', 400);
    return { revisionId };
}

/** Response mapping for the record detail read: the full public projection. */
export function recordDetailDto(record: any) {
    return domain.publicRecord(record, true);
}
