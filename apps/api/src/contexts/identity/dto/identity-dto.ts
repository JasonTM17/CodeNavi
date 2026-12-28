import { buildUser, type AuthUser, type RoleName } from '../../../domain/constants.ts';
import type { OidcPort } from '../../../platform/contracts/ports.ts';
import { positiveInt } from '../../../platform/http/request.ts';

import domain from '../../../domain/bridge.ts';

const ROLE_NAMES: Record<RoleName, string> = {
    guest: 'Guest',
    learner: 'Học viên CodeNavi',
    author: 'Biên soạn viên',
    reviewer: 'Người duyệt',
    admin: 'Dev Engineer',
};

/** The session shape the payload mapping needs; structurally satisfied by ApiSession. */
export interface SessionPayloadSource {
    domainId: string;
    csrfToken: string;
    user: AuthUser;
}

/** Response mapping for `GET /session` and the dev-local role switch. */
export function sessionPayloadDto(session: SessionPayloadSource, withRole: boolean) {
    const user = session.user;
    const payload = {
        domainId: session.domainId,
        csrfToken: session.csrfToken,
        user: user.id ? { id: user.id, name: user.name } : null,
        permissions: {
            author: user.permissions.author,
            publish: user.permissions.publish,
            rejudge: user.permissions.rejudge,
        },
    };
    return withRole ? { ...payload, role: user.role, devLocal: true } : payload;
}

/** Response body for a rotated session (register/login re-issue). */
export function reissuedSessionDto(user: AuthUser, csrfToken: string) {
    return { ok: true, user: { id: user.id, name: user.name }, csrfToken };
}

export function registerRequestDto(body: any) {
    const registerKeys = Object.keys(body || {});
    if (
        !body ||
        !registerKeys.includes('username') ||
        !registerKeys.includes('password') ||
        registerKeys.some((key) => !['username', 'password', 'displayName', 'email'].includes(key))
    ) {
        domain.fail('INVALID_BODY', 400);
    }
    return body;
}

export function loginRequestDto(body: any) {
    if (!body || Object.keys(body).sort().join(',') !== 'password,username') domain.fail('INVALID_BODY', 400);
    return body;
}

export function passwordChangeRequestDto(body: any) {
    if (!body || Object.keys(body).sort().join(',') !== 'currentPassword,newPassword') {
        domain.fail('INVALID_BODY', 400);
    }
    return body;
}

export function passwordForgotRequestDto(body: any) {
    if (!body || Object.keys(body).sort().join(',') !== 'username') domain.fail('INVALID_BODY', 400);
    return body;
}

export function passwordResetRequestDto(body: any) {
    if (!body || Object.keys(body).sort().join(',') !== 'password,token') domain.fail('INVALID_BODY', 400);
    return body;
}

export function emailUpdateRequestDto(body: any) {
    if (!body || Object.keys(body).sort().join(',') !== 'email') domain.fail('INVALID_BODY', 400);
    return body;
}

export function emailVerificationRequestDto(body: any) {
    if (Object.keys(body || {}).length) domain.fail('INVALID_BODY', 400);
    return body;
}

export function emailVerifyTokenRequestDto(body: any) {
    if (!body || Object.keys(body).sort().join(',') !== 'token') domain.fail('INVALID_BODY', 400);
    return body;
}

export interface AdminUserStatusDto {
    /** Raw status value, passed through to the use case untouched. */
    status: unknown;
    /** Raw optional reason, embedded in the audit subject after validation. */
    reason: unknown;
    /** Control-character-stripped status for the audit log, so a crafted status cannot forge a log line. */
    requested: string;
}

export function adminUserStatusRequestDto(body: any): AdminUserStatusDto {
    if (!domain.plain(body)) domain.fail('INVALID_BODY', 400);
    if (Object.keys(body).some((key) => key !== 'status' && key !== 'reason')) domain.fail('UNEXPECTED_FIELD', 400);
    if (
        'reason' in body &&
        (typeof body.reason !== 'string' ||
            !body.reason.length ||
            body.reason.length > 200 ||
            Array.from(String(body.reason)).some((ch: string) => ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127))
    ) {
        domain.fail('INVALID_BODY', 400);
    }
    const requested = Array.from(String(body.status))
        .filter((ch: string) => ch.charCodeAt(0) >= 32 && ch.charCodeAt(0) !== 127)
        .join('')
        .slice(0, 50);
    return { status: body.status, reason: body.reason, requested };
}

export function adminUserListQueryDto(searchParams: URLSearchParams): { limit: number } {
    const raw = searchParams.get('limit');
    return { limit: raw ? positiveInt(raw, 'LIMIT') : 50 };
}

/** Operational user projection; credential hashes and reset state never cross this boundary. */
export function adminUserListDto(rows: any[], limit: number) {
    return {
        items: rows.map((row) => {
            const status = typeof row.status === 'string' ? row.status : 'active';
            return {
                id: row.uid,
                username: row.username,
                name: row.displayName || row.username,
                email: row.email ?? null,
                role: row.role || 'learner',
                status,
                suspended: status === 'suspended',
                createdAt: row.createdAt,
            };
        }),
        limit,
    };
}

/** Dev-local role switch: validates the role and maps the request to a user. */
export function devRoleRequestDto(body: any): AuthUser {
    if (!domain.plain(body)) domain.fail('INVALID_BODY', 400);
    const role = body.role as RoleName;
    if (!['guest', 'learner', 'author', 'reviewer', 'admin'].includes(role)) domain.fail('INVALID_ROLE', 400);
    const uid =
        role === 'guest'
            ? 0
            : Number.isSafeInteger(body.id) && body.id >= 1
              ? body.id
              : role === 'learner'
                ? 2
                : role === 'reviewer'
                  ? 3
                  : 1;
    const name =
        typeof body.name === 'string' && body.name.trim() ? body.name.trim().slice(0, 64) : ROLE_NAMES[role];
    return buildUser(uid, name, role);
}

/** OIDC callback query mapping. */
export function oidcCallbackDto(searchParams: URLSearchParams): { code: string | null; state: string | null } {
    return { code: searchParams.get('code'), state: searchParams.get('state') };
}

/** Response mapping for `GET /auth/oidc/providers`; never leaks client secrets. */
export function oidcProvidersDto(oidc: OidcPort) {
    return {
        providers: oidc.providerKeys().map((key) => ({
            key,
            displayName: oidc.provider(key).displayName || key,
        })),
    };
}

/** Error code carried on the OIDC callback failure redirect. */
export function oidcCallbackErrorCode(error: any): string {
    return typeof error?.code === 'string' && /^[A-Z0-9_]+$/.test(error.code) ? error.code : 'OIDC_FAILED';
}
