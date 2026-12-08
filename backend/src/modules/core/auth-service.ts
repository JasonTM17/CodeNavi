import { createHmac, randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { buildUser, type AuthUser, type RoleName } from '../../domain/constants.ts';
import type { CollectionLike, Store } from '../../repositories/store.ts';

const scrypt = promisify(scryptCallback);
const USERNAME_PATTERN = /^[a-z0-9][a-z0-9._-]{2,31}$/;
const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const KEY_LEN = 32;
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
        throw Object.assign(new Error('INVALID_EMAIL'), { code: 'INVALID_EMAIL', status: 400 });
    }
    const email = value.trim().toLowerCase();
    if (!/^[^\s@(),:;<>\[\]\\"]+@[^\s@(),:;<>\[\]\\"]+\.[^\s@(),:;<>\[\]\\"]+$/.test(email) || email.length > 254) {
        throw Object.assign(new Error('INVALID_EMAIL'), { code: 'INVALID_EMAIL', status: 400 });
    }
    return email;
}

function validateUsername(username: unknown): string {
    if (typeof username !== 'string') throw Object.assign(new Error('INVALID_USERNAME'), { code: 'INVALID_USERNAME', status: 400 });
    const normalized = username.trim().toLowerCase();
    if (!USERNAME_PATTERN.test(normalized)) throw Object.assign(new Error('INVALID_USERNAME'), { code: 'INVALID_USERNAME', status: 400 });
    return normalized;
}

function validatePassword(password: unknown): string {
    if (typeof password !== 'string' || password.length < 12 || password.length > 256 || Buffer.byteLength(password) > 512) {
        throw Object.assign(new Error('INVALID_PASSWORD_POLICY'), { code: 'INVALID_PASSWORD_POLICY', status: 400 });
    }
    return password;
}

async function passwordHash(password: string): Promise<string> {
    const salt = randomBytes(16);
    const key = (await scrypt(password, salt, KEY_LEN)) as Buffer;
    return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString('base64')}$${key.toString('base64')}`;
}

async function verifyPassword(password: string, encoded: string): Promise<boolean> {
    const parts = encoded.split('$');
    if (parts.length !== 6 || parts[0] !== 'scrypt' || Number(parts[1]) !== SCRYPT_N || Number(parts[2]) !== SCRYPT_R || Number(parts[3]) !== SCRYPT_P) return false;
    const [, n, r, p, saltText, expectedText] = parts;
    const expected = Buffer.from(expectedText, 'base64');
    const actual = (await scrypt(password, Buffer.from(saltText, 'base64'), expected.length)) as Buffer;
    return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export class AuthService {
    private users: CollectionLike<any>;
    private sessions: CollectionLike<any>;
    private counters: CollectionLike<any>;
    private resets: CollectionLike<any>;
    private externals: CollectionLike<any>;

    private store: Store;
    private sessionSecret: string;
    private sessionCreations = 0;
    private resetDelivery: ((domainId: string, username: string, email: string | null, token: string) => Promise<void>) | null;

    constructor(
        store: Store,
        sessionSecret = randomBytes(32).toString('hex'),
        resetDelivery: ((domainId: string, username: string, email: string | null, token: string) => Promise<void>) | null = null,
    ) {
        this.store = store;
        this.sessionSecret = sessionSecret;
        this.users = store.collection('codenavi.auth.users');
        this.sessions = store.collection('codenavi.auth.sessions');
        this.counters = store.collection('codenavi.auth.counters');
        this.resets = store.collection('codenavi.auth.resets');
        this.externals = store.collection('codenavi.auth.externals');
        this.resetDelivery = resetDelivery;
        this.emailTokens = store.collection('codenavi.auth.emailtokens');
        this.emailDelivery = null;
    }

    private emailTokens: CollectionLike<any>;
    private emailDelivery: ((domainId: string, username: string, email: string, token: string) => Promise<void>) | null;

    setEmailDelivery(hook: ((domainId: string, username: string, email: string, token: string) => Promise<void>) | null) {
        this.emailDelivery = hook;
    }

    async initialize() {
        await Promise.all([
            this.users.createIndex({ domainId: 1, username: 1 }, { unique: true }),
            this.users.createIndex({ domainId: 1, uid: 1 }, { unique: true }),
            this.sessions.createIndex({ domainId: 1, uid: 1 }),
            this.sessions.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
            this.resets.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
            this.resets.createIndex({ domainId: 1, uid: 1, createdAt: -1 }),
            this.emailTokens.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
        ]);
    }

    private tokenHash(sid: string): string {
        return createHmac('sha256', this.sessionSecret).update(sid).digest('hex');
    }

    private async nextUid(domainId: string): Promise<number> {
        const key = `${domainId}:user`;
        const row = await this.counters.findOneAndUpdate(
            { _id: key },
            { $inc: { value: 1 }, $setOnInsert: { domainId, scope: 'user' } },
            { upsert: true, returnDocument: 'after' },
        );
        return 1000 + Number(row?.value || 1);
    }

    async register(domainId: string, input: any): Promise<AuthUser> {
        const username = validateUsername(input?.username);
        const password = validatePassword(input?.password);
        if (username === 'admin') throw Object.assign(new Error('USERNAME_UNAVAILABLE'), { code: 'USERNAME_UNAVAILABLE', status: 409 });
        const displayName = typeof input?.displayName === 'string' && input.displayName.trim()
            ? input.displayName.trim().slice(0, 64)
            : username;
        const email = validateOptionalEmail(input?.email);
        const now = new Date();
        const uid = await this.nextUid(domainId);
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
            await this.users.insertOne(doc);
        } catch (error: any) {
            if (error?.code === 11000) throw Object.assign(new Error('USERNAME_UNAVAILABLE'), { code: 'USERNAME_UNAVAILABLE', status: 409 });
            throw error;
        }
        return buildUser(uid, displayName, 'learner');
    }

    async ensureBootstrapAdmin(domainId: string, password: string, displayName = 'CodeNavi Administrator') {
        validatePassword(password);
        const existing = await this.users.findOne({ domainId, username: 'admin' });
        if (existing) return false;
        const now = new Date();
        const uid = await this.nextUid(domainId);
        await this.users.insertOne({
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
        if (typeof input?.password !== 'string') throw Object.assign(new Error('INVALID_CREDENTIALS'), { code: 'INVALID_CREDENTIALS', status: 401 });
        const user = await this.users.findOne({ domainId, username });
        const passwordOk = await verifyPassword(input.password, user ? String(user.passwordHash || '') : DUMMY_PASSWORD_HASH);
        if (!user || user.status !== 'active' || !passwordOk) throw Object.assign(new Error('INVALID_CREDENTIALS'), { code: 'INVALID_CREDENTIALS', status: 401 });
        return buildUser(user.uid, user.displayName || username, user.role || 'learner');
    }

    async createSession(domainId: string, user: AuthUser, options: { devUser?: boolean } = {}): Promise<AuthSessionRecord> {
        const sid = randomBytes(32).toString('hex');
        const csrfToken = randomBytes(32).toString('hex');
        const now = new Date();
        this.sessionCreations += 1;
        if (this.sessionCreations % 64 === 0) {
            await this.sessions.deleteMany({ domainId, expiresAt: { $lte: now } });
        }
        await this.sessions.insertOne({
            _id: this.tokenHash(sid),
            domainId,
            uid: user.id,
            userName: user.name,
            role: user.role,
            devUser: options.devUser === true,
            csrfToken,
            createdAt: now,
            lastSeenAt: now,
            expiresAt: new Date(now.getTime() + SESSION_TTL_MS),
            revokedAt: null,
        });
        return { sid, csrfToken, user };
    }

    async resolveSession(domainId: string, sid: string, devLocal = false): Promise<AuthSessionRecord | null> {
        if (!/^[a-f0-9]{64}$/.test(sid)) return null;
        const doc = await this.sessions.findOne({ _id: this.tokenHash(sid), domainId });
        if (!doc || doc.revokedAt || new Date(doc.expiresAt).getTime() <= Date.now()) return null;
        let user: AuthUser;
        if (doc.devUser) {
            if (!devLocal) return null;
            user = buildUser(doc.uid, doc.userName || 'Dev User', doc.role || 'guest');
        } else if (doc.uid === 0) {
            user = buildUser(0, 'Guest', 'guest');
        } else {
            const account = await this.users.findOne({ domainId, uid: doc.uid });
            if (!account || account.status !== 'active') return null;
            user = buildUser(account.uid, account.displayName || account.username, account.role || 'learner');
        }
        const now = Date.now();
        if (now - new Date(doc.lastSeenAt).getTime() >= LAST_SEEN_WRITE_INTERVAL_MS) {
            await this.sessions.updateOne(
                { _id: doc._id },
                { $set: { lastSeenAt: new Date(now) } },
            );
        }
        return { sid, csrfToken: String(doc.csrfToken), user };
    }

    async updateSessionUser(domainId: string, sid: string, user: AuthUser, devUser = false) {
        await this.sessions.updateOne(
            { _id: this.tokenHash(sid), domainId },
            { $set: { uid: user.id, userName: user.name, role: user.role, devUser } },
        );
    }

    async revokeSession(domainId: string, sid: string) {
        await this.sessions.deleteOne({ _id: this.tokenHash(sid), domainId });
    }

    async revokeUserSessions(domainId: string, uid: number) {
        await this.sessions.deleteMany({ domainId, uid });
    }

    async setUserStatus(domainId: string, targetUid: number, status: unknown, actorUid: number) {
        if (status !== 'active' && status !== 'suspended') {
            throw Object.assign(new Error('INVALID_USER_STATUS'), { code: 'INVALID_USER_STATUS', status: 400 });
        }
        if (!Number.isSafeInteger(targetUid) || targetUid < 1) {
            throw Object.assign(new Error('INVALID_USER_ID'), { code: 'INVALID_USER_ID', status: 400 });
        }
        if (targetUid === actorUid) {
            throw Object.assign(new Error('CANNOT_SUSPEND_SELF'), { code: 'CANNOT_SUSPEND_SELF', status: 409 });
        }
        const account = await this.users.findOne({ domainId, uid: targetUid });
        if (!account) throw Object.assign(new Error('USER_NOT_FOUND'), { code: 'USER_NOT_FOUND', status: 404 });
        if (account.role === 'admin') {
            throw Object.assign(new Error('ADMIN_STATUS_IMMUTABLE'), { code: 'ADMIN_STATUS_IMMUTABLE', status: 409 });
        }
        if (account.status === status) return { uid: targetUid, status, changed: false };
        const updated = await this.users.updateOne(
            { domainId, uid: targetUid, status: account.status },
            { $set: { status, updatedAt: new Date() } },
        );
        if (!updated.matchedCount) throw Object.assign(new Error('USER_STATUS_CONFLICT'), { code: 'USER_STATUS_CONFLICT', status: 409 });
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
            const link = await this.externals.findOne({ _id: linkId });
            if (link) {
                const account = await this.users.findOne({ domainId, uid: link.uid });
                if (!account || account.status !== 'active') {
                    throw Object.assign(new Error('INVALID_CREDENTIALS'), { code: 'INVALID_CREDENTIALS', status: 401 });
                }
                return buildUser(account.uid, account.displayName || account.username, account.role || 'learner');
            }
            {
                const now = new Date();
                const uid = await this.nextUid(domainId);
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
                try {
                    await this.users.insertOne(doc);
                    await this.externals.insertOne({
                        _id: linkId,
                        domainId,
                        uid,
                        issuer: identity.issuer,
                        sub: identity.sub,
                        createdAt: now,
                    });
                } catch (error: any) {
                    if (error?.code !== 11000) throw error;
                }
            }
        }
        throw Object.assign(new Error('OIDC_LINK_FAILED'), { code: 'OIDC_LINK_FAILED', status: 500 });
    }

    async getEmailStatus(domainId: string, uid: number): Promise<{ email: string | null, verified: boolean }> {
        const account = await this.users.findOne({ domainId, uid });
        if (!account) return { email: null, verified: false };
        return { email: account.email || null, verified: Boolean(account.email && account.emailVerifiedAt) };
    }

    async updateEmail(domainId: string, uid: number, input: any): Promise<{ updated: true }> {
        const email = validateOptionalEmail(input?.email);
        if (!email) throw Object.assign(new Error('INVALID_EMAIL'), { code: 'INVALID_EMAIL', status: 400 });
        const updated = await this.users.updateOne(
            { domainId, uid },
            { $set: { email, emailVerifiedAt: null, updatedAt: new Date() } },
        );
        if (!updated.matchedCount) throw Object.assign(new Error('USER_NOT_FOUND'), { code: 'USER_NOT_FOUND', status: 404 });
        return { updated: true };
    }

    async requestEmailVerification(domainId: string, uid: number): Promise<{ requested: true, deliverable: boolean }> {
        const account = await this.users.findOne({ domainId, uid });
        if (!account || !account.email || account.status !== 'active' || !this.emailDelivery) {
            return { requested: true, deliverable: false };
        }
        const token = randomBytes(32).toString('hex');
        const now = new Date();
        // Same single-document-per-account atomic re-issue discipline as password resets.
        await this.emailTokens.updateOne(
            { _id: `${domainId}|verify|${uid}` },
            {
                $set: {
                    tokenHash: this.tokenHash(token),
                    domainId,
                    uid,
                    email: account.email,
                    createdAt: now,
                    expiresAt: new Date(now.getTime() + 24 * 60 * 60 * 1000),
                    usedAt: null,
                },
            },
            { upsert: true },
        );
        await this.emailDelivery(domainId, account.username, account.email, token);
        return { requested: true, deliverable: true };
    }

    async verifyEmail(domainId: string, token: unknown): Promise<{ verified: true }> {
        if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) {
            throw Object.assign(new Error('INVALID_VERIFICATION_TOKEN'), { code: 'INVALID_VERIFICATION_TOKEN', status: 400 });
        }
        const now = new Date();
        const claimed = await this.emailTokens.findOneAndUpdate(
            { tokenHash: this.tokenHash(token), domainId, usedAt: null, expiresAt: { $gt: now } },
            { $set: { usedAt: now } },
            { returnDocument: 'after' },
        );
        if (!claimed) throw Object.assign(new Error('INVALID_VERIFICATION_TOKEN'), { code: 'INVALID_VERIFICATION_TOKEN', status: 400 });
        const marked = await this.users.updateOne(
            { domainId, uid: claimed.uid, email: claimed.email },
            { $set: { emailVerifiedAt: now, updatedAt: now } },
        );
        if (!marked.matchedCount) {
            throw Object.assign(new Error('INVALID_VERIFICATION_TOKEN'), { code: 'INVALID_VERIFICATION_TOKEN', status: 400 });
        }
        return { verified: true };
    }

    async requestPasswordReset(domainId: string, input: any): Promise<{ requested: true, deliverable: boolean }> {
        const username = validateUsername(input?.username);
        const account = await this.users.findOne({ domainId, username });
        if (!account || account.status !== 'active' || !this.resetDelivery) {
            return { requested: true, deliverable: false };
        }
        const token = randomBytes(32).toString('hex');
        const now = new Date();
        // One document per account keyed deterministically: re-issue is a single atomic
        // upsert, so concurrent requests can never leave two live tokens behind.
        await this.resets.updateOne(
            { _id: `${domainId}|reset|${account.uid}` },
            {
                $set: {
                    tokenHash: this.tokenHash(token),
                    domainId,
                    uid: account.uid,
                    createdAt: now,
                    expiresAt: new Date(now.getTime() + 30 * 60 * 1000),
                    usedAt: null,
                },
            },
            { upsert: true },
        );
        await this.resetDelivery(domainId, username, typeof account.email === "string" ? account.email : null, token);
        return { requested: true, deliverable: true };
    }

    async resetPassword(domainId: string, token: unknown, newPassword: unknown): Promise<{ reset: true }> {
        validatePassword(newPassword);
        if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) {
            throw Object.assign(new Error('INVALID_RESET_TOKEN'), { code: 'INVALID_RESET_TOKEN', status: 400 });
        }
        const now = new Date();
        const claimed = await this.resets.findOneAndUpdate(
            { tokenHash: this.tokenHash(token), domainId, usedAt: null, expiresAt: { $gt: now } },
            { $set: { usedAt: now } },
            { returnDocument: 'after' },
        );
        if (!claimed) throw Object.assign(new Error('INVALID_RESET_TOKEN'), { code: 'INVALID_RESET_TOKEN', status: 400 });
        await this.users.updateOne(
            { domainId, uid: claimed.uid },
            {
                $set: { passwordHash: await passwordHash(newPassword as string), updatedAt: now },
                $inc: { passwordVersion: 1 },
            },
        );
        await this.revokeUserSessions(domainId, claimed.uid);
        return { reset: true };
    }

    async changePassword(domainId: string, uid: number, currentPassword: string, newPassword: string) {
        validatePassword(newPassword);
        const account = await this.users.findOne({ domainId, uid });
        if (!account || !(await verifyPassword(currentPassword, String(account.passwordHash || '')))) {
            throw Object.assign(new Error('INVALID_CREDENTIALS'), { code: 'INVALID_CREDENTIALS', status: 401 });
        }
        await this.users.updateOne(
            { domainId, uid },
            {
                $set: { passwordHash: await passwordHash(newPassword), updatedAt: new Date() },
                $inc: { passwordVersion: 1 },
            },
        );
        await this.revokeUserSessions(domainId, uid);
    }
}
