import type { IncomingMessage } from 'node:http';
import { buildUser, type AuthUser } from '../../domain/constants.ts';
import type { IdentityPort } from '../../platform/contracts/ports.ts';
import type { RateLimiter } from '../../platform/http/rate-limit.ts';
import { parseCookies } from '../../platform/http/request.ts';
import type { ApiSession } from '../types.ts';

export interface SessionResolverDeps {
    auth: IdentityPort;
    rateLimiter: RateLimiter;
    domainId: string;
    devLocal: boolean;
    sessionCookie(sid: string, maxAge?: number): string;
    touchUser(domainId: string, user: AuthUser): Promise<void>;
    authenticate?: (req: IncomingMessage) => Promise<AuthUser | null> | AuthUser | null;
}

export interface ResolvedSession {
    session: ApiSession;
    baseHeaders: Record<string, string>;
}

/**
 * Resolves an existing cookie session (`codenavi_sid`) or mints a rate-limited
 * guest/dev-local session, optionally overlays a custom authenticator, and
 * records user activity.
 */
export function createSessionResolver(deps: SessionResolverDeps) {
    async function getOrCreateSession(req: IncomingMessage): Promise<{ session: ApiSession; isNew: boolean }> {
        const cookies = parseCookies(req.headers.cookie);
        const sid = cookies.codenavi_sid;
        if (sid) {
            const existing = await deps.auth.resolveSession(deps.domainId, sid, deps.devLocal);
            if (existing) {
                const state: ApiSession = {
                    sid: existing.sid,
                    domainId: deps.domainId,
                    csrfToken: existing.csrfToken,
                    user: existing.user,
                };
                return { session: state, isNew: false };
            }
        }
        await deps.rateLimiter.check(`session-create:${req.socket.remoteAddress || 'unknown'}`, 60, 30);
        const user = deps.devLocal ? buildUser(1, 'Dev Engineer', 'admin') : buildUser(0, 'Guest', 'guest');
        const created = await deps.auth.createSession(deps.domainId, user, { devUser: deps.devLocal && user.id !== 0 });
        const state: ApiSession = {
            sid: created.sid,
            domainId: deps.domainId,
            csrfToken: created.csrfToken,
            user,
        };
        return { session: state, isNew: true };
    }

    return async function resolveSession(req: IncomingMessage): Promise<ResolvedSession> {
        const { session, isNew } = await getOrCreateSession(req);
        if (deps.authenticate) {
            const authenticated = await deps.authenticate(req);
            if (authenticated) session.user = authenticated;
        }
        if (session.user.id) await deps.touchUser(session.domainId, session.user);
        // Annotated, not inferred: the conditional would otherwise become a union whose
        // empty arm has `Set-Cookie?: undefined`, which is not a header map.
        const baseHeaders: Record<string, string> = isNew
            ? { 'Set-Cookie': deps.sessionCookie(session.sid) }
            : {};
        return { session, baseHeaders };
    };
}
