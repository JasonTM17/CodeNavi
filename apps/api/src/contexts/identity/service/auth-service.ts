import { createHmac, randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { buildUser, type AuthUser, type RoleName } from '../../../domain/constants.ts';
import type { Store } from '../../../platform/store.ts';
import { ExternalIdentityRepository } from '../repository/external-repository.ts';
import { SessionRepository } from '../repository/session-repository.ts';
import { EmailVerificationTokenRepository, PasswordResetTokenRepository } from '../repository/token-repository.ts';
import { UserRepository } from '../repository/user-repository.ts';
import { adminUserListDto } from '../dto/identity-dto.ts';
import { fail } from '../../../platform/contracts/errors.ts';

const scrypt = promisify(scryptCallback);
const USERNAME_PATTERN = /^[a-z0-9][a-z0-9._-]{2,31}$/;
const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const KEY_LEN = 32;
const MAX_PASSWORD_CHARS = 256;
const MAX_PASSWORD_BYTES = 512;
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const LAST_SEEN_WRITE_INTERVAL_MS = 60 * 1000;
const DUMMY_PASSWORD_HASH = 'scrypt$16384$8$1$94HeFW/E4u46RwiGo5uAwQ==$Mn58sWHwV/PZRXB3dw+G77AiAKpbW8Zx9I3mLjp22Mw=';

export interface AuthSessionRecord {
    sid: string;
    csrfToken: string;
    user: AuthUser;
}

function validateOptionalEmail(value: unknown): string | null {
    if (value === undefined || value === null || value === '') return null;
    if (typeof value !== 'string' || value.length > 254) {
        fail('INVALID_EMAIL', 400);
    }
    const email = value.trim().toLowerCase();
    if (!/^[^\s@(),:;<>\[\]\\"]+@[^\s@(),:;<>\[\]\\"]+\.[^\s@(),:;<>\[\]\\"]+$/.test(email) || email.length > 254) {
        fail('INVALID_EMAIL', 400);
    }
    return email;
}

function validateUsername(username: unknown): string {
    if (typeof username !== 'string') fail('INVALID_USERNAME', 400);
    const normalized = username.trim().toLowerCase();
    if (!USERNAME_PATTERN.test(normalized)) fail('INVALID_USERNAME', 400);
    return normalized;
}

function isWithinPasswordBound(password: unknown): password is string {
    return typeof password === 'string' && password.length <= MAX_PASSWORD_CHARS && Buffer.byteLength(password, 'utf8') <= MAX_PASSWORD_BYTES;
}

function validatePassword(password: unknown): string {
    if (!isWithinPasswordBound(password) || password.length < 12) {
        fail('INVALID_PASSWORD_POLICY', 400);
    }
    return password;
}

async function passwordHash(password: string): Promise<string> {
    const salt = randomBytes(16);
    const key = (await scrypt(password, salt, KEY_LEN)) as Buffer;
    return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString('base64')}$${key.toString('base64')}`;
}

async function verifyPassword(password: string, encoded: string): Promise<boolean> {
    if (!isWithinPasswordBound(password)) return false;
    const parts = encoded.split('$');
    if (parts.length !== 6 || parts[0] !== 'scrypt' || Number(parts[1]) !== SCRYPT_N || Number(parts[2]) !== SCRYPT_R || Number(parts[3]) !== SCRYPT_P) return false;
    const [, n, r, p, saltText, expectedText] = parts;
    const expected = Buffer.from(expectedText, 'base64');
    if (expected.length !== KEY_LEN) return false;
    const actual = (await scrypt(password, Buffer.from(saltText, 'base64'), expected.length)) as Buffer;
    return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/**
 * Identity use cases: registration, credential lifecycle, sessions and
 * external-account linking. All persistence goes through the context
 * repositories; this layer owns validation, hashing and operation ordering.
 */
export class AuthService {
    private users: UserRepository;
    private sessions: SessionRepository;
    private resets: PasswordResetTokenRepository;
    private emailTokens: EmailVerificationTokenRepository;
    private externals: ExternalIdentityRepository;

    private sessionSecret: string;
    private sessionCreations = 0;
    private resetDelivery: ((domainId: string, username: string, email: string | null, token: string) => Promise<void>) | null;
    private emailDelivery: ((domainId: string, username: string, email: string, token: string) => Promise<void>) | null;

    constructor(
        store: Store,
        sessionSecret = randomBytes(32).toString('hex'),
        resetDelivery: ((domainId: string, username: string, email: string | null, token: string) => Promise<void>) | null = null,
    ) {
        this.sessionSecret = sessionSecret;
        this.users = new UserRepository(store);
        this.sessions = new SessionRepository(store);
        this.resets = new PasswordResetTokenRepository(store);
        this.emailTokens = new EmailVerificationTokenRepository(store);
        this.externals = new ExternalIdentityRepository(store);
        this.resetDelivery = resetDelivery;
        this.emailDelivery = null;
    }

    setEmailDelivery(hook: ((domainId: string, username: string, email: string, token: string) => Promise<void>) | null) {
        this.emailDelivery = hook;
    }

    async initialize() {
        await Promise.all([
            this.users.createIndexes(),
            this.sessions.createIndexes(),
            this.resets.createIndexes(),
            this.emailTokens.createIndexes(),
        ]);
    }

    private tokenHash(sid: string): string {
        return createHmac('sha256', this.sessionSecret).update(sid).digest('hex');
    }

    async register(domainId: string, input: any): Promise<AuthUser> {
        const username = validateUsername(input?.username);
        const password = validatePassword(input?.password);
        if (username === 'admin') fail('USERNAME_UNAVAILABLE', 409);
        const displayName = typeof input?.displayName === 'string' && input.displayName.trim()
            ? input.displayName.trim().slice(0, 64)
            : username;
        const email = validateOptionalEmail(input?.email);
        const now = new Date();
        const uid = await this.users.nextUid(domainId);
        const doc: any = {
            domainId,
            uid,
            username,
            displayName,
            role: 'learner' as RoleName,
            status: 'active',
            passwordHash: await passwordHash(password),
            passwordVersion: 1,
            createdAt: now,
            updatedAt: now,
        };
        if (email) {
            doc.email = email;
            doc.emailVerifiedAt = null;
        }
        try {
            await this.users.insertUser(doc);
        } catch (error: any) {
            if (error?.code === 11000) fail('USERNAME_UNAVAILABLE', 409);
            throw error;
        }
        return buildUser(uid, displayName, 'learner');
    }

    async ensureBootstrapAdmin(domainId: string, password: string, displayName = 'CodeNavi Administrator') {
        validatePassword(password);
        const existing = await this.users.findByUsername(domainId, 'admin');
        if (existing) return false;
        const now = new Date();
        const uid = await this.users.nextUid(domainId);
        await this.users.insertUser({
            domainId,
            uid,
            username: 'admin',
            displayName,
            role: 'admin' as RoleName,
            status: 'active',
            passwordHash: await passwordHash(password),
            passwordVersion: 1,
            createdAt: now,
            updatedAt: now,
            bootstrap: true,
        });
        return true;
    }

    async authenticate(domainId: string, input: any): Promise<AuthUser> {
        const username = validateUsername(input?.username);
        if (!isWithinPasswordBound(input?.password)) fail('INVALID_CREDENTIALS', 401);
        const user = await this.users.findByUsername(domainId, username);
        const passwordOk = await verifyPassword(input.password, user ? String(user.passwordHash || '') : DUMMY_PASSWORD_HASH);
        if (!user || user.status !== 'active' || !passwordOk) fail('INVALID_CREDENTIALS', 401);
        return buildUser(user.uid, user.displayName || username, user.role || 'learner');
    }

    async createSession(domainId: string, user: AuthUser, options: { devUser?: boolean } = {}): Promise<AuthSessionRecord> {
        const sid = randomBytes(32).toString('hex');
        const csrfToken = randomBytes(32).toString('hex');
        const now = new Date();
        this.sessionCreations += 1;
        if (this.sessionCreations % 64 === 0) {
            await this.sessions.purgeExpired(domainId, now);
        }
        await this.sessions.insertSession({
            id: this.tokenHash(sid),
            domainId,
            uid: user.id,
            userName: user.name,
            role: user.role,
            devUser: options.devUser === true,
            csrfToken,
            createdAt: now,
            lastSeenAt: now,
            expiresAt: new Date(now.getTime() + SESSION_TTL_MS),
        });
        return { sid, csrfToken, user };
    }

    async resolveSession(domainId: string, sid: string, devLocal = false): Promise<AuthSessionRecord | null> {
        if (!/^[a-f0-9]{64}$/.test(sid)) return null;
        const doc = await this.sessions.findSession(this.tokenHash(sid), domainId);
        if (!doc || doc.revokedAt || new Date(doc.expiresAt).getTime() <= Date.now()) return null;
        let user: AuthUser;
        if (doc.devUser) {
            if (!devLocal) return null;
            user = buildUser(doc.uid, doc.userName || 'Dev User', doc.role || 'guest');
        } else if (doc.uid === 0) {
            user = buildUser(0, 'Guest', 'guest');
        } else {
            const account = await this.users.findByUid(domainId, doc.uid);
            if (!account || account.status !== 'active') return null;
            user = buildUser(account.uid, account.displayName || account.username, account.role || 'learner');
        }
        const now = Date.now();
        if (now - new Date(doc.lastSeenAt).getTime() >= LAST_SEEN_WRITE_INTERVAL_MS) {
            await this.sessions.touchSession(doc._id, new Date(now));
        }
        return { sid, csrfToken: String(doc.csrfToken), user };
    }

    async updateSessionUser(domainId: string, sid: string, user: AuthUser, devUser = false) {
        await this.sessions.updateSessionUser(this.tokenHash(sid), domainId, {
            uid: user.id,
            userName: user.name,
            role: user.role,
            devUser,
        });
    }

    async revokeSession(domainId: string, sid: string) {
        await this.sessions.deleteSession(this.tokenHash(sid), domainId);
    }

    async revokeUserSessions(domainId: string, uid: number) {
        await this.sessions.deleteUserSessions(domainId, uid);
    }

    async listUsers(domainId: string, limit = 50) {
        const bounded = Math.max(1, Math.min(100, Math.floor(limit) || 50));
        const rows = await this.users.list(domainId, bounded);
        return adminUserListDto(rows, bounded);
    }

    async setUserStatus(domainId: string, targetUid: number, status: unknown, actorUid: number) {
        if (status !== 'active' && status !== 'suspended') {
            fail('INVALID_USER_STATUS', 400);
        }
        if (!Number.isSafeInteger(targetUid) || targetUid < 1) {
            fail('INVALID_USER_ID', 400);
        }
        if (targetUid === actorUid) {
            fail('CANNOT_SUSPEND_SELF', 409);
        }
        const account = await this.users.findByUid(domainId, targetUid);
        if (!account) fail('USER_NOT_FOUND', 404);
        if (account.role === 'admin') {
            fail('ADMIN_STATUS_IMMUTABLE', 409);
        }
        if (account.status === status) return { uid: targetUid, status, changed: false };
        const updated = await this.users.updateStatusIfCurrent(domainId, targetUid, account.status, status);
        if (!updated.matchedCount) fail('USER_STATUS_CONFLICT', 409);
        if (status === 'suspended') await this.revokeUserSessions(domainId, targetUid);
        return { uid: targetUid, status, changed: true };
    }

    async resolveExternalIdentity(
        domainId: string,
        identity: { issuer: string, sub: string },
        profile: { displayName: string, email: string | null },
    ): Promise<AuthUser> {
        const linkId = this.tokenHash(`${domainId}|${identity.issuer}|${identity.sub}`);
        for (let attempt = 0; attempt < 2; attempt++) {
            const link = await this.externals.findLink(linkId);
            if (link) {
                const account = await this.users.findByUid(domainId, link.uid);
                if (!account || account.status !== 'active') {
                    fail('INVALID_CREDENTIALS', 401);
                }
                return buildUser(account.uid, account.displayName || account.username, account.role || 'learner');
            }
            {
                const now = new Date();
                const uid = await this.users.nextUid(domainId);
                const username = `u${uid}`;
                const doc: any = {
                    domainId,
                    uid,
                    username,
                    displayName: profile.displayName.slice(0, 64) || username,
                    role: 'learner' as RoleName,
                    status: 'active',
                    passwordHash: null,
                    passwordVersion: 0,
                    externalOnly: true,
                    createdAt: now,
                    updatedAt: now,
                };
                if (profile.email) {
                    doc.email = profile.email;
                    doc.emailVerifiedAt = null;
                }
                let insertedUser = false;
                try {
                    await this.users.insertUser(doc);
                    insertedUser = true;
                    await this.externals.insertLink({
                        linkId,
                        domainId,
                        uid,
                        issuer: identity.issuer,
                        sub: identity.sub,
                        createdAt: now,
                    });
                } catch (error: any) {
                    if (insertedUser) {
                        await this.users.deleteUserByUid(domainId, uid).catch(() => {});
                    }
                    if (error?.code !== 11000) throw error;
                }
            }
        }
        fail('OIDC_LINK_FAILED', 500);
    }

    async getEmailStatus(domainId: string, uid: number): Promise<{ email: string | null, verified: boolean }> {
        const account = await this.users.findByUid(domainId, uid);
        if (!account) return { email: null, verified: false };
        return { email: account.email || null, verified: Boolean(account.email && account.emailVerifiedAt) };
    }

    async updateEmail(domainId: string, uid: number, input: any): Promise<{ updated: true }> {
        const email = validateOptionalEmail(input?.email);
        if (!email) fail('INVALID_EMAIL', 400);
        const updated = await this.users.updateEmail(domainId, uid, email);
        if (!updated.matchedCount) fail('USER_NOT_FOUND', 404);
        await this.emailTokens.deleteToken(domainId, uid);
        return { updated: true };
    }

    async requestEmailVerification(domainId: string, uid: number): Promise<{ requested: true, deliverable: boolean }> {
        const account = await this.users.findByUid(domainId, uid);
        if (!account || !account.email || account.status !== 'active' || !this.emailDelivery) {
            return { requested: true, deliverable: false };
        }
        const token = randomBytes(32).toString('hex');
        const now = new Date();
        // Same single-document-per-account atomic re-issue discipline as password resets.
        await this.emailTokens.upsertToken(
            domainId,
            uid,
            account.email,
            this.tokenHash(token),
            now,
            new Date(now.getTime() + 24 * 60 * 60 * 1000),
        );
        await this.emailDelivery(domainId, account.username, account.email, token);
        return { requested: true, deliverable: true };
    }

    async verifyEmail(domainId: string, token: unknown): Promise<{ verified: true }> {
        if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) {
            fail('INVALID_VERIFICATION_TOKEN', 400);
        }
        const now = new Date();
        const claimed = await this.emailTokens.claimToken(this.tokenHash(token), domainId, now);
        if (!claimed) fail('INVALID_VERIFICATION_TOKEN', 400);
        const marked = await this.users.markEmailVerified(domainId, claimed.uid, claimed.email, now);
        if (!marked.matchedCount) {
            fail('INVALID_VERIFICATION_TOKEN', 400);
        }
        return { verified: true };
    }

    async requestPasswordReset(domainId: string, input: any): Promise<{ requested: true, deliverable: boolean }> {
        const username = validateUsername(input?.username);
        const account = await this.users.findByUsername(domainId, username);
        if (!account || account.status !== 'active' || !this.resetDelivery) {
            return { requested: true, deliverable: false };
        }
        const token = randomBytes(32).toString('hex');
        const now = new Date();
        // One document per account keyed deterministically: re-issue is a single atomic
        // upsert, so concurrent requests can never leave two live tokens behind.
        await this.resets.upsertToken(
            domainId,
            account.uid,
            this.tokenHash(token),
            now,
            new Date(now.getTime() + 30 * 60 * 1000),
        );
        await this.resetDelivery(domainId, username, typeof account.email === "string" ? account.email : null, token);
        return { requested: true, deliverable: true };
    }

    async resetPassword(domainId: string, token: unknown, newPassword: unknown): Promise<{ reset: true }> {
        validatePassword(newPassword);
        if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) {
            fail('INVALID_RESET_TOKEN', 400);
        }
        const now = new Date();
        const claimed = await this.resets.claimToken(this.tokenHash(token), domainId, now);
        if (!claimed) fail('INVALID_RESET_TOKEN', 400);
        await this.users.updatePassword(domainId, claimed.uid, await passwordHash(newPassword as string), now);
        await this.revokeUserSessions(domainId, claimed.uid);
        return { reset: true };
    }

    async changePassword(domainId: string, uid: number, currentPassword: string, newPassword: string) {
        validatePassword(newPassword);
        if (!isWithinPasswordBound(currentPassword)) fail('INVALID_CREDENTIALS', 401);
        const account = await this.users.findByUid(domainId, uid);
        if (!account || !(await verifyPassword(currentPassword, String(account.passwordHash || '')))) {
            fail('INVALID_CREDENTIALS', 401);
        }
        await this.users.updatePassword(domainId, uid, await passwordHash(newPassword), new Date());
        await this.revokeUserSessions(domainId, uid);
    }
}
