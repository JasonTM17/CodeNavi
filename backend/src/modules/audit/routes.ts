import { createRequire } from 'node:module';
import type { ApiRouteContext } from '../../http/api-context.ts';

const require = createRequire(import.meta.url);
const domain = require('../../domain/validation.cjs');

/** Audit read API for operational staff. */
export async function handleAuditApi(ctx: ApiRouteContext): Promise<boolean> {
    const { method, path, url, session, service, sendJson, requirePerm, positiveInt } = ctx;
    if (method !== 'GET' || path !== '/admin/audit') return false;
    requirePerm(session.user.permissions.moderate || session.user.permissions.manageUsers);
    const action = url.searchParams.get('action') || undefined;
    if (action && !/^[a-z][a-z0-9_.-]{1,80}$/.test(action)) domain.fail('INVALID_AUDIT_ACTION', 400);
    const uid = url.searchParams.get('uid') ? positiveInt(url.searchParams.get('uid'), 'USER_ID') : undefined;
    const limit = url.searchParams.get('limit') ? positiveInt(url.searchParams.get('limit'), 'LIMIT') : undefined;
    sendJson(200, await service.auditLog(session.domainId, { action, uid, limit }));
    return true;
}
