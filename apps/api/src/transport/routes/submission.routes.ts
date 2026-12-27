import type { ApiRouteGroup } from './types.ts';

export const submissionRoutes: ApiRouteGroup = {
    domain: 'submission',
    prefix: '/codenavi/api/v1/submissions',
    description: 'Graded submissions, ungraded sample/custom runs, history, cancellation, and staff rejudge.',
    endpoints: [
        { method: 'GET', path: '/codenavi/api/v1/submissions', summary: 'List current user submission history' },
        { method: 'POST', path: '/codenavi/api/v1/submissions', summary: 'Enqueue a graded submission' },
        { method: 'POST', path: '/codenavi/api/v1/submissions/runs', legacyAlias: '/codenavi/api/v1/runs', summary: 'Enqueue an ungraded run against samples or custom input' },
        { method: 'GET', path: '/codenavi/api/v1/submissions/:rid', summary: 'Read submission record detail' },
        { method: 'POST', path: '/codenavi/api/v1/submissions/:rid/cancel', summary: 'Cancel a queued or running submission' },
        { method: 'POST', path: '/codenavi/api/v1/admin/submissions/:rid/rejudge', summary: 'Rejudge a terminal submission (staff only)' },
    ],
};
