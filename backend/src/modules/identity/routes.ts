import { createRequire } from 'node:module';
import { ROLE_PERMISSIONS } from '../../domain/constants.ts';
import type { ApiRouteContext } from '../../http/api-context.ts';

const require = createRequire(import.meta.url);
const domain = require('../../domain/validation.cjs');

function exactKeys(body: any, keys: string[]) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) domain.fail('INVALID_JSON', 400);
    if (Object.keys(body).some((key) => !keys.includes(key))) domain.fail('UNEXPECTED_FIELD', 400);
}

/** Identity and account-security routes. */
export async function handleIdentityApi(ctx: ApiRouteContext): Promise<boolean> {
    const { method, path, url, session, clientAddress, auth, readJsonBody, sendJson, requirePerm, rateLimit, positiveInt } = ctx;
    let match: RegExpExecArray | null;

    if (method === 'GET' && path === '/admin/users') {
        requirePerm(session.user.permissions.manageUsers);
        const limit = positiveInt(url.searchParams.get('limit') || '50', 'LIMIT');
        const result = await auth.listUsers(limit);
        sendJson(result.status, result.body, result.headers);
        return true;
    }

    if (method !== 'POST') return false;

    if (path === '/auth/register') {
        rateLimit(`auth-register:${clientAddress}`, 300, 10);
        const body = await readJsonBody(16 * 1024);
        exactKeys(body, ['name', 'email', 'password']);
        const result = await auth.register(body);
        sendJson(result.status, result.body, result.headers);
        return true;
    }

    if (path === '/auth/login') {
        rateLimit(`auth-login:${clientAddress}`, 300, 10);
        const body = await readJsonBody(16 * 1024);
        exactKeys(body, ['email', 'password']);
        const result = await auth.login(body);
        sendJson(result.status, result.body, result.headers);
        return true;
    }

    if (path === '/auth/logout') {
        const body = await readJsonBody(1024);
        exactKeys(body, []);
        const result = await auth.logout();
        sendJson(result.status, result.body, result.headers);
        return true;
    }

    if (path === '/auth/password/change') {
        rateLimit(`auth-password:${session.user.id}`, 300, 5);
        const body = await readJsonBody(16 * 1024);
        exactKeys(body, ['currentPassword', 'newPassword']);
        const result = await auth.changePassword(body);
        sendJson(result.status, result.body, result.headers);
        return true;
    }

    if (path === '/auth/password/reset/request') {
        rateLimit(`auth-reset-request:${clientAddress}`, 300, 5);
        const body = await readJsonBody(16 * 1024);
        exactKeys(body, ['email']);
        const result = await auth.requestPasswordReset(body);
        sendJson(result.status, result.body, result.headers);
        return true;
    }

    if (path === '/auth/password/reset/confirm') {
        rateLimit(`auth-reset-confirm:${clientAddress}`, 300, 10);
        const body = await readJsonBody(16 * 1024);
        exactKeys(body, ['token', 'password']);
        const result = await auth.confirmPasswordReset(body);
        sendJson(result.status, result.body, result.headers);
        return true;
    }

    if ((match = /^\/admin\/users\/([^/]+)\/suspension$/.exec(path))) {
        requirePerm(session.user.permissions.manageUsers);
        rateLimit(`admin-suspend:${session.user.id}`, 60, 20);
        const body = await readJsonBody(1024);
        exactKeys(body, ['suspended']);
        if (typeof body.suspended !== 'boolean') domain.fail('INVALID_SUSPENSION', 400);
        const result = await auth.setSuspended(positiveInt(match[1], 'USER_ID'), body.suspended);
        sendJson(result.status, result.body, result.headers);
        return true;
    }

    if ((match = /^\/admin\/users\/([^/]+)\/role$/.exec(path))) {
        requirePerm(session.user.permissions.manageUsers);
        rateLimit(`admin-role:${session.user.id}`, 60, 20);
        const body = await readJsonBody(1024);
        exactKeys(body, ['role']);
        if (!Object.keys(ROLE_PERMISSIONS).includes(body.role)) domain.fail('INVALID_ROLE', 400);
        const result = await auth.setRole(positiveInt(match[1], 'USER_ID'), body.role);
        sendJson(result.status, result.body, result.headers);
        return true;
    }

    return false;
}
