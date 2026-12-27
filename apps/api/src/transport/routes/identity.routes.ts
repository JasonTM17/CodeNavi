import type { ApiRouteGroup } from './types.ts';

export const identityRoutes: ApiRouteGroup = {
    domain: 'identity',
    prefix: '/codenavi/api/v1/auth',
    description: 'Session inspection, local credentials, email verification, OIDC federation, and admin user management.',
    endpoints: [
        { method: 'GET', path: '/codenavi/api/v1/auth/session', legacyAlias: '/codenavi/api/v1/session', summary: 'Inspect current session and CSRF token' },
        { method: 'POST', path: '/codenavi/api/v1/auth/register', summary: 'Register a local account' },
        { method: 'POST', path: '/codenavi/api/v1/auth/login', summary: 'Authenticate with username and password' },
        { method: 'POST', path: '/codenavi/api/v1/auth/logout', summary: 'Revoke current session' },
        { method: 'POST', path: '/codenavi/api/v1/auth/password/change', summary: 'Change current user password' },
        { method: 'POST', path: '/codenavi/api/v1/auth/password/forgot', summary: 'Request password reset token' },
        { method: 'POST', path: '/codenavi/api/v1/auth/password/reset', summary: 'Consume single-use password reset token' },
        { method: 'GET', path: '/codenavi/api/v1/auth/email/status', summary: 'Get email verification status' },
        { method: 'POST', path: '/codenavi/api/v1/auth/email/update', summary: 'Update email address' },
        { method: 'POST', path: '/codenavi/api/v1/auth/email/verify/request', summary: 'Issue email verification token' },
        { method: 'POST', path: '/codenavi/api/v1/auth/email/verify', summary: 'Consume email verification token' },
        { method: 'GET', path: '/codenavi/api/v1/auth/oidc/providers', summary: 'List configured external OIDC providers' },
        { method: 'GET', path: '/codenavi/api/v1/auth/oidc/:provider/start', summary: 'Start OIDC Authorization Code + PKCE flow' },
        { method: 'GET', path: '/codenavi/api/v1/auth/oidc/:provider/callback', summary: 'Handle OIDC authorization callback' },
        { method: 'GET', path: '/codenavi/api/v1/admin/users', summary: 'List users (staff only)' },
        { method: 'POST', path: '/codenavi/api/v1/admin/users/:uid/status', summary: 'Activate or suspend a user account (staff only)' },
        { method: 'GET', path: '/codenavi/api/v1/dev/outbox', summary: 'Dev-local token outbox (404 outside devLocal)' },
        { method: 'POST', path: '/codenavi/api/v1/dev/role', summary: 'Dev-local role switcher (404 outside devLocal)' },
    ],
};
