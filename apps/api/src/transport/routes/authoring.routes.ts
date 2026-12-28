import type { ApiRouteGroup } from './types.ts';

export const authoringRoutes: ApiRouteGroup = {
    domain: 'authoring',
    prefix: '/codenavi/api/v1/authoring',
    description: 'Problem creation, draft revisions, validation, import/export, preview, publishing, and archiving.',
    endpoints: [
        { method: 'POST', path: '/codenavi/api/v1/authoring/problems', summary: 'Create a hidden problem and initial draft revision' },
        { method: 'GET', path: '/codenavi/api/v1/authoring/problems/:pid/revisions', summary: 'List revisions for an authored problem' },
        { method: 'POST', path: '/codenavi/api/v1/authoring/problems/:pid/revisions', summary: 'Create a new draft revision' },
        { method: 'POST', path: '/codenavi/api/v1/authoring/problems/:pid/import', summary: 'Import a problem bundle into a draft revision' },
        { method: 'GET', path: '/codenavi/api/v1/authoring/problems/:pid/revisions/:rid', summary: 'Read full private revision data (audited)' },
        { method: 'GET', path: '/codenavi/api/v1/authoring/problems/:pid/revisions/:rid/preview', summary: 'Preview public projection of a revision' },
        { method: 'POST', path: '/codenavi/api/v1/authoring/problems/:pid/revisions/:rid/validate', summary: 'Validate a draft revision against judge runtimes' },
        { method: 'POST', path: '/codenavi/api/v1/authoring/problems/:pid/revisions/:rid/publish', summary: 'Publish a validated revision' },
        { method: 'POST', path: '/codenavi/api/v1/authoring/problems/:pid/revisions/:rid/archive', summary: 'Archive a revision' },
        { method: 'POST', path: '/codenavi/api/v1/authoring/problems/:pid/revisions/:rid/restore', summary: 'Restore an archived revision back to validated' },
        { method: 'GET', path: '/codenavi/api/v1/authoring/problems/:pid/revisions/:rid/export', summary: 'Export public or full revision bundle' },
    ],
};
