import { JSON_CONTENT, ref, respRef, okJson, pathParam, queryParam, mutationSecurity, sessionSecurity } from './helpers.ts';

export const identityPaths = {
    '/codenavi/api/v1/session': {
        get: {
            tags: ['Identity'],
            summary: 'Inspect current session and CSRF token',
            responses: { '200': okJson('Current session projection.', ref('GenericObject')) },
        },
    },
    '/codenavi/api/v1/auth/session': {
        get: {
            tags: ['Identity'],
            summary: 'Inspect current session and CSRF token (canonical alias of /session)',
            responses: { '200': okJson('Current session projection.', ref('GenericObject')) },
        },
    },
    '/codenavi/api/v1/admin/users': {
        get: {
            tags: ['Identity'],
            summary: 'List users (staff only)',
            security: sessionSecurity,
            parameters: [queryParam('limit', 'Maximum rows to return.', { type: 'integer', minimum: 1, maximum: 200 })],
            responses: {
                '200': okJson('User list.', ref('GenericObject')),
                '403': respRef('Forbidden'),
                '429': respRef('TooManyRequests'),
            },
        },
    },
    '/codenavi/api/v1/admin/users/{uid}/status': {
        post: {
            tags: ['Identity'],
            summary: 'Activate or suspend a user account (staff only)',
            security: mutationSecurity,
            parameters: [pathParam('uid', 'Numeric user id.', { type: 'integer', minimum: 1 })],
            requestBody: { required: true, content: JSON_CONTENT(ref('AdminUserStatusRequest')) },
            responses: {
                '200': okJson('Updated user status.', ref('GenericObject')),
                '403': respRef('Forbidden'),
                '409': respRef('Conflict'),
                '429': respRef('TooManyRequests'),
            },
        },
    },
    '/codenavi/api/v1/auth/register': {
        post: {
            tags: ['Identity'],
            summary: 'Register a local account',
            security: mutationSecurity,
            requestBody: { required: true, content: JSON_CONTENT(ref('AuthRegisterRequest')) },
            responses: {
                '201': okJson('Registered session payload.', ref('GenericObject')),
                '400': respRef('BadRequest'),
                '409': respRef('Conflict'),
                '429': respRef('TooManyRequests'),
            },
        },
    },
    '/codenavi/api/v1/auth/login': {
        post: {
            tags: ['Identity'],
            summary: 'Authenticate with username and password',
            security: mutationSecurity,
            requestBody: { required: true, content: JSON_CONTENT(ref('AuthLoginRequest')) },
            responses: {
                '200': okJson('Authenticated session payload.', ref('GenericObject')),
                '401': respRef('Unauthorized'),
                '429': respRef('TooManyRequests'),
            },
        },
    },
    '/codenavi/api/v1/auth/logout': {
        post: {
            tags: ['Identity'],
            summary: 'Revoke current session',
            security: mutationSecurity,
            responses: { '200': okJson('Logged out.', ref('OkResponse')) },
        },
    },
    '/codenavi/api/v1/auth/password/change': {
        post: {
            tags: ['Identity'],
            summary: 'Change current user password',
            security: mutationSecurity,
            requestBody: { required: true, content: JSON_CONTENT(ref('GenericObject')) },
            responses: {
                '200': okJson('Password changed and session cleared.', ref('OkResponse')),
                '401': respRef('Unauthorized'),
                '429': respRef('TooManyRequests'),
            },
        },
    },
    '/codenavi/api/v1/auth/password/forgot': {
        post: {
            tags: ['Identity'],
            summary: 'Request password reset token (uniform anti-enumeration response)',
            security: mutationSecurity,
            requestBody: { required: true, content: JSON_CONTENT(ref('GenericObject')) },
            responses: {
                '200': okJson('Uniform acceptance.', ref('OkResponse')),
                '429': respRef('TooManyRequests'),
            },
        },
    },
    '/codenavi/api/v1/auth/password/reset': {
        post: {
            tags: ['Identity'],
            summary: 'Consume single-use password reset token',
            security: mutationSecurity,
            requestBody: { required: true, content: JSON_CONTENT(ref('GenericObject')) },
            responses: {
                '200': okJson('Password reset completed.', ref('OkResponse')),
                '400': respRef('BadRequest'),
                '429': respRef('TooManyRequests'),
            },
        },
    },
    '/codenavi/api/v1/auth/email/status': {
        get: {
            tags: ['Identity'],
            summary: 'Get current user email verification status',
            security: sessionSecurity,
            responses: {
                '200': okJson('Email status.', ref('GenericObject')),
                '401': respRef('Unauthorized'),
            },
        },
    },
    '/codenavi/api/v1/auth/email/update': {
        post: {
            tags: ['Identity'],
            summary: 'Update email address and clear verification state',
            security: mutationSecurity,
            requestBody: { required: true, content: JSON_CONTENT(ref('GenericObject')) },
            responses: {
                '200': okJson('Email updated.', ref('OkResponse')),
                '400': respRef('BadRequest'),
                '401': respRef('Unauthorized'),
            },
        },
    },
    '/codenavi/api/v1/auth/email/verify/request': {
        post: {
            tags: ['Identity'],
            summary: 'Issue single-use email verification token',
            security: mutationSecurity,
            responses: {
                '200': okJson('Verification issuance result.', ref('GenericObject')),
                '401': respRef('Unauthorized'),
                '429': respRef('TooManyRequests'),
            },
        },
    },
    '/codenavi/api/v1/auth/email/verify': {
        post: {
            tags: ['Identity'],
            summary: 'Consume email verification token',
            security: mutationSecurity,
            requestBody: { required: true, content: JSON_CONTENT(ref('GenericObject')) },
            responses: {
                '200': okJson('Email verified.', ref('OkResponse')),
                '400': respRef('BadRequest'),
            },
        },
    },
    '/codenavi/api/v1/auth/oidc/providers': {
        get: {
            tags: ['Identity'],
            summary: 'List configured external OIDC providers',
            responses: { '200': okJson('OIDC provider list.', ref('GenericObject')) },
        },
    },
    '/codenavi/api/v1/auth/oidc/{provider}/start': {
        get: {
            tags: ['Identity'],
            summary: 'Start OIDC Authorization Code + PKCE flow',
            parameters: [pathParam('provider', 'Configured OIDC provider key.')],
            responses: {
                '302': { description: 'Redirect to provider authorization endpoint.' },
                '404': respRef('NotFound'),
                '429': respRef('TooManyRequests'),
            },
        },
    },
    '/codenavi/api/v1/auth/oidc/{provider}/callback': {
        get: {
            tags: ['Identity'],
            summary: 'Handle OIDC authorization callback',
            parameters: [pathParam('provider', 'Configured OIDC provider key.')],
            responses: { '302': { description: 'Redirect back to /codenavi/account.' } },
        },
    },
    '/codenavi/api/v1/dev/outbox': {
        get: {
            tags: ['Identity'],
            summary: 'Dev-local token outbox (404 outside devLocal)',
            responses: {
                '200': okJson('In-memory dev outbox.', ref('GenericObject')),
                '404': respRef('NotFound'),
            },
        },
    },
    '/codenavi/api/v1/dev/role': {
        post: {
            tags: ['Identity'],
            summary: 'Dev-local role switcher (404 outside devLocal)',
            security: mutationSecurity,
            requestBody: { required: true, content: JSON_CONTENT(ref('GenericObject')) },
            responses: {
                '200': okJson('Updated dev session.', ref('GenericObject')),
                '404': respRef('NotFound'),
            },
        },
    },
};
