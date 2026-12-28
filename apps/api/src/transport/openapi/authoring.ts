import { JSON_CONTENT, ref, respRef, okJson, pathParam, queryParam, mutationSecurity, sessionSecurity } from './helpers.ts';

export const authoringPaths = {
    '/codenavi/api/v1/authoring/problems': {
        post: {
            tags: ['Authoring'],
            summary: 'Create a hidden problem and initial draft revision',
            security: mutationSecurity,
            requestBody: { required: true, content: JSON_CONTENT(ref('GenericObject')) },
            responses: {
                '201': okJson('Created problem and draft revision.', ref('GenericObject')),
                '403': respRef('Forbidden'),
            },
        },
    },
    '/codenavi/api/v1/authoring/problems/{pid}/revisions': {
        get: {
            tags: ['Authoring'],
            summary: 'List problem revisions with keyset pagination',
            security: sessionSecurity,
            parameters: [pathParam('pid', 'Numeric problem id.', { type: 'integer', minimum: 1 })],
            responses: {
                '200': okJson('Revision metadata page.', ref('GenericObject')),
                '403': respRef('Forbidden'),
            },
        },
        post: {
            tags: ['Authoring'],
            summary: 'Create an immutable draft revision',
            security: mutationSecurity,
            parameters: [pathParam('pid', 'Numeric problem id.', { type: 'integer', minimum: 1 })],
            requestBody: { required: true, content: JSON_CONTENT(ref('GenericObject')) },
            responses: {
                '201': okJson('Created revision.', ref('GenericObject')),
                '403': respRef('Forbidden'),
            },
        },
    },
    '/codenavi/api/v1/authoring/problems/{pid}/import': {
        post: {
            tags: ['Authoring'],
            summary: 'Import bounded single-file JSON manifest as draft',
            security: mutationSecurity,
            parameters: [pathParam('pid', 'Numeric problem id.', { type: 'integer', minimum: 1 })],
            requestBody: { required: true, content: JSON_CONTENT(ref('GenericObject')) },
            responses: {
                '201': okJson('Imported draft revision.', ref('GenericObject')),
                '403': respRef('Forbidden'),
            },
        },
    },
    '/codenavi/api/v1/authoring/problems/{pid}/revisions/{rid}': {
        get: {
            tags: ['Authoring'],
            summary: 'Read private full revision (audit logged)',
            security: sessionSecurity,
            parameters: [
                pathParam('pid', 'Numeric problem id.', { type: 'integer', minimum: 1 }),
                pathParam('rid', 'Revision id.'),
            ],
            responses: {
                '200': okJson('Full private revision.', ref('GenericObject')),
                '403': respRef('Forbidden'),
                '404': respRef('NotFound'),
            },
        },
    },
    '/codenavi/api/v1/authoring/problems/{pid}/revisions/{rid}/preview': {
        get: {
            tags: ['Authoring'],
            summary: 'Read public preview projection of a revision',
            security: sessionSecurity,
            parameters: [
                pathParam('pid', 'Numeric problem id.', { type: 'integer', minimum: 1 }),
                pathParam('rid', 'Revision id.'),
            ],
            responses: {
                '200': okJson('Public preview projection.', ref('GenericObject')),
                '404': respRef('NotFound'),
            },
        },
    },
    '/codenavi/api/v1/authoring/problems/{pid}/revisions/{rid}/validate': {
        post: {
            tags: ['Authoring'],
            summary: 'Validate draft revision using reference and mutant checks',
            security: mutationSecurity,
            parameters: [
                pathParam('pid', 'Numeric problem id.', { type: 'integer', minimum: 1 }),
                pathParam('rid', 'Revision id.'),
            ],
            requestBody: { required: false, content: JSON_CONTENT(ref('GenericObject')) },
            responses: {
                '200': okJson('Validation result.', ref('GenericObject')),
                '400': respRef('BadRequest'),
                '409': respRef('Conflict'),
            },
        },
    },
    '/codenavi/api/v1/authoring/problems/{pid}/revisions/{rid}/publish': {
        post: {
            tags: ['Authoring'],
            summary: 'Publish validated revision',
            security: mutationSecurity,
            parameters: [
                pathParam('pid', 'Numeric problem id.', { type: 'integer', minimum: 1 }),
                pathParam('rid', 'Revision id.'),
            ],
            requestBody: { required: false, content: JSON_CONTENT(ref('GenericObject')) },
            responses: {
                '200': okJson('Published revision.', ref('GenericObject')),
                '400': respRef('BadRequest'),
                '403': respRef('Forbidden'),
                '409': respRef('Conflict'),
            },
        },
    },
    '/codenavi/api/v1/authoring/problems/{pid}/revisions/{rid}/archive': {
        post: {
            tags: ['Authoring'],
            summary: 'Archive revision',
            security: mutationSecurity,
            parameters: [
                pathParam('pid', 'Numeric problem id.', { type: 'integer', minimum: 1 }),
                pathParam('rid', 'Revision id.'),
            ],
            requestBody: { required: false, content: JSON_CONTENT(ref('GenericObject')) },
            responses: {
                '200': okJson('Archived revision.', ref('GenericObject')),
                '400': respRef('BadRequest'),
                '403': respRef('Forbidden'),
                '409': respRef('Conflict'),
            },
        },
    },
    '/codenavi/api/v1/authoring/problems/{pid}/revisions/{rid}/restore': {
        post: {
            tags: ['Authoring'],
            summary: 'Restore an archived revision to validated state',
            security: mutationSecurity,
            parameters: [
                pathParam('pid', 'Numeric problem id.', { type: 'integer', minimum: 1 }),
                pathParam('rid', 'Revision id.'),
            ],
            requestBody: { required: false, content: JSON_CONTENT(ref('GenericObject')) },
            responses: {
                '200': okJson('Restored revision.', ref('GenericObject')),
                '400': respRef('BadRequest'),
                '403': respRef('Forbidden'),
                '404': respRef('NotFound'),
                '409': respRef('Conflict'),
            },
        },
    },
    '/codenavi/api/v1/authoring/problems/{pid}/revisions/{rid}/export': {
        get: {
            tags: ['Authoring'],
            summary: 'Export revision JSON (public or audited full export)',
            security: sessionSecurity,
            parameters: [
                pathParam('pid', 'Numeric problem id.', { type: 'integer', minimum: 1 }),
                pathParam('rid', 'Revision id.'),
                queryParam('full', 'Export private judge data when permitted (audit logged).', { type: 'boolean' }),
                queryParam('reason', 'Optional bounded audit reason for a full export.', { type: 'string', maxLength: 200 }),
            ],
            responses: {
                '200': okJson('Exported revision manifest.', ref('GenericObject')),
                '400': respRef('BadRequest'),
                '403': respRef('Forbidden'),
                '404': respRef('NotFound'),
            },
        },
    },
};
