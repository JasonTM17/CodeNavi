import { JSON_CONTENT, ref, respRef, okJson, pathParam, queryParam, mutationSecurity, sessionSecurity } from './helpers.ts';

export const submissionPaths = {
    '/codenavi/api/v1/submissions': {
        get: {
            tags: ['Submissions'],
            summary: 'List current user submission history',
            security: sessionSecurity,
            parameters: [
                queryParam('problemId', 'Optional problem filter.', { type: 'integer', minimum: 1 }),
                queryParam('page', '1-based page number.', { type: 'integer', minimum: 1 }),
            ],
            responses: {
                '200': okJson('Paged submission history.', ref('GenericObject')),
                '401': respRef('Unauthorized'),
            },
        },
        post: {
            tags: ['Submissions'],
            summary: 'Enqueue a graded submission with idempotency and two-tier admission control',
            security: mutationSecurity,
            requestBody: { required: true, content: JSON_CONTENT(ref('SubmissionRequest')) },
            responses: {
                '202': okJson('Accepted submission record.', ref('SubmissionRecord')),
                '400': respRef('BadRequest'),
                '409': respRef('Conflict'),
                '429': respRef('TooManyRequests'),
                '503': respRef('ServiceUnavailable'),
            },
        },
    },
    '/codenavi/api/v1/runs': {
        post: {
            tags: ['Submissions'],
            summary: 'Enqueue an ungraded run against samples or certified custom input',
            security: mutationSecurity,
            requestBody: { required: true, content: JSON_CONTENT(ref('SubmissionRequest')) },
            responses: {
                '202': okJson('Accepted run record.', ref('SubmissionRecord')),
                '400': respRef('BadRequest'),
                '409': respRef('Conflict'),
                '429': respRef('TooManyRequests'),
                '503': respRef('ServiceUnavailable'),
            },
        },
    },
    '/codenavi/api/v1/submissions/runs': {
        post: {
            tags: ['Submissions'],
            summary: 'Enqueue an ungraded run against samples or certified custom input (canonical alias of /runs)',
            security: mutationSecurity,
            requestBody: { required: true, content: JSON_CONTENT(ref('SubmissionRequest')) },
            responses: {
                '202': okJson('Accepted run record.', ref('SubmissionRecord')),
                '400': respRef('BadRequest'),
                '409': respRef('Conflict'),
                '429': respRef('TooManyRequests'),
                '503': respRef('ServiceUnavailable'),
            },
        },
    },
    '/codenavi/api/v1/submissions/{rid}': {
        get: {
            tags: ['Submissions'],
            summary: 'Read submission record detail (owner or staff)',
            security: sessionSecurity,
            parameters: [pathParam('rid', 'Submission record ObjectId.')],
            responses: {
                '200': okJson('Submission record detail.', ref('SubmissionRecord')),
                '401': respRef('Unauthorized'),
                '404': respRef('NotFound'),
            },
        },
    },
    '/codenavi/api/v1/submissions/{rid}/cancel': {
        post: {
            tags: ['Submissions'],
            summary: 'Cancel a queued or running submission',
            security: mutationSecurity,
            parameters: [pathParam('rid', 'Submission record ObjectId.')],
            responses: {
                '200': okJson('Updated submission record.', ref('SubmissionRecord')),
                '404': respRef('NotFound'),
                '429': respRef('TooManyRequests'),
            },
        },
    },
    '/codenavi/api/v1/admin/submissions/{rid}/rejudge': {
        post: {
            tags: ['Submissions'],
            summary: 'Rejudge a terminal submission (staff only)',
            security: mutationSecurity,
            parameters: [pathParam('rid', 'Submission record ObjectId.')],
            requestBody: { required: false, content: JSON_CONTENT(ref('RejudgeRequest')) },
            responses: {
                '200': okJson('Requeued submission record.', ref('SubmissionRecord')),
                '403': respRef('Forbidden'),
                '409': respRef('Conflict'),
            },
        },
    },
};
