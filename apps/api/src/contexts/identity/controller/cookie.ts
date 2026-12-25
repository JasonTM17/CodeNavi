/**
 * Session cookie shape. Kept next to the identity context because the cookie
 * name, scope and lifetime are part of the auth contract, not of the generic
 * HTTP layer.
 */
export interface SessionCookieOptions {
    secure?: boolean;
    maxAge?: number;
}

export function sessionCookie(sid: string, options: SessionCookieOptions = {}) {
    const secure = options.secure ? '; Secure' : '';
    const expiry = options.maxAge === undefined ? '; Max-Age=604800' : `; Max-Age=${options.maxAge}`;
    return `codenavi_sid=${sid}; HttpOnly; SameSite=Lax; Path=/${secure}${expiry}`;
}

export function createSessionCookie(secureCookies: boolean) {
    return (sid: string, maxAge?: number) => sessionCookie(sid, { secure: secureCookies, maxAge });
}
