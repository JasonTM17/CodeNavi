import { createHash, randomBytes, randomInt, scrypt as nodeScrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { createRequire } from 'node:module';
import { buildUser, type AuthUser, type RoleName } from '../../domain/constants.ts';
import type { CollectionLike } from '../../repositories/store.ts';

const require = createRequire(import.meta.url);
const domain = require('../../domain/validation.cjs');
const scrypt = promisify(nodeScrypt) as (password: string, salt: string, keylen: number, options: any) => Promise<Buffer>;

const date = () => new Date();
const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

export interface PasswordMailer {
    sendPasswordReset(email: string, token: string): Promise<void>;
}

export interface IdentityConfig {
    sessionTtlMs?: number;
    sessionRotateMs?: number;
    passwordResetTtlMs?: number;
    scryptCost?: number;
}

export interface IdentitySession {
    sid: string;
    csrfToken: string;
    user: AuthUser;
    expiresAt: Date;
    rotated: boolean;
}

const PASSWORD_SCHEME = 'scrypt';
const PASSWORD_R = 8;
const PASSWORD_P = 1;
const PASSWORD_KEYLEN = 64;

async function hashPassword(password: string, cost: number): Promise<string> {
    const salt = randomBytes(16).toString('base64');
    const maxmem = 128 * cost * PASSWORD_R * 2;
    const derived = await scrypt(password, salt, PASSWORD_KEYLEN, {
        cost,
        blockSize: PASSWORD_R,
        parallelization: PASSWORD_P,
        maxmem,
    });
    return [PASSWORD_SCHEME, cost, PASSWORD_R, PASSWORD_P, salt, derived.toString('base64')].join('$');
}

async function verifyPassword(password: string, encoded: string): Promise<boolean> {
    const [scheme, costRaw, rRaw, pRaw, salt, hash] = String(encoded || '').split('$');
    if (scheme !== PASSWORD_SCHEME || !salt || !hash) return false;
    const cost = Number(costRaw);
    const r = Number(rRaw);
    const p = Number(pRaw);
    if (!Number.isSafeInteger(cost) || !Number.isSafeInteger(r) || !Number.isSafeInteger(p)) return false;
    const expected = Buffer.from(hash, 'base64');
    if (!expected.length) return false;
    try {
        const derived = await scrypt(password, salt, expected.length, {
            cost,
            blockSize: r,
            parallelization: p,
            maxmem: 128 * cost * r * 2,
        });
        return derived.length === expected.length && timingSafeEqual(derived, expected);
    } catch {
        return false;
    }
}

export function normalizeEmail(value: unknown): string {
    const email = String(value || '').trim().toLowerCase();
    if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) domain.fail('INVALID_EMAIL', 400);
    return email;
}

export function validateDisplayName(value: unknown): string {
    const name = String(value || '').trim().replace(/\s+/g, ' ');
    if (name.length < 2 || name.length > 80) domain.fail('INVALID_DISPLAY_NAME', 400);
    return name;
}

export function validatePassword(value: unknown): string {
    const password = String(value || '');
    const classes = [/[a-z]/, /[A-Z]/, /[0-9]/, /[^a-zA-Z0-9]/].filter((re) => re.test(password)).length;
    if (password.length < 12 || password.length > 128 || classes < 3) domain.fail('WEAK_PASSWORD', 400);
    return password;
}

/**
 * Identity bounded context: account credentials, persistent sessions, reset
 * tokens, bootstrap administration and account suspension.
 *
 * Passwords use Node's reviewed memory-hard scrypt implementation with
 * per-user salts and constant-time verification. Session cookies are random;
 * MongoDB stores only their SHA-256 hashes.
 */
export class IdentityService {
    private readonly users: CollectionLike<any>;
    private readonly sessions: CollectionLike<any>;
    private readonly tokens: CollectionLike<any>;
    private readonly config: Required<IdentityConfig>;
    private readonly auditLog: (domainId: string, uid: number, action: string, subject: string) => Promise<void>;

    constructor(
        users: CollectionLike<any>,
        sessions: CollectionLike<any>,
        tokens: CollectionLike<any>,
        config: IdentityConfig = {},
        auditLog: (domainId: string, uid: number, action: string, subject: string) => Promise<void> = async () => {},
    ) {
        this.users = users;
        this.sessions = sessions;
        this.tokens = tokens;
        this.auditLog = auditLog;
        this.config = {
            sessionTtlMs: config.sessionTtlMs ?? 14 * 24 * 60 * 60 * 1000,
            sessionRotateMs: config.sessionRotateMs ?? 12 * 60 * 60 * 1000,
            passwordResetTtlMs: config.passwordResetTtlMs ?? 30 * 60 * 1000,
            scryptCost: config.scryptCost ?? 16384,
        };
    }

    get sessionTtlSeconds(): number {
        return Math.floor(this.config.sessionTtlMs / 1000);
    }

    async initialize() {
        await Promise.all([
            this.users.createIndex({ domainId: 1, email: 1 }, { unique: true }),
            this.users.createIndex({ domainId: 1, uid: 1 }, { unique: true }),
            this.sessions.createIndex({ sidHash: 1 }, { unique: true }),
            this.sessions.createIndex({ domainId: 1, uid: 1 }),
            this.sessions.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 } as any),
            this.tokens.createIndex({ tokenHash: 1 }, { unique: true }),
            this.tokens.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 } as any),
        ]);
    }

    private authUser(doc: any): AuthUser {
        return buildUser(doc.uid, doc.displayName, doc.role as RoleName);
    }

    private publicUser(doc: any) {
        return {
            id: doc.uid,
            name: doc.displayName,
            email: doc.email,
            role: doc.role,
            emailVerified: !!doc.emailVerifiedAt,
        };
    }

    async register(domainId: string, raw: any): Promise<AuthUser> {
        if (!raw || typeof raw !== 'object') domain.fail('INVALID_REGISTRATION', 400);
        const name = validateDisplayName(raw.name);
        const email = normalizeEmail(raw.email);
        const password = validatePassword(raw.password);
        const passwordHash = await hashPassword(password, this.config.scryptCost);
        const now = date();
        const doc = {
            domainId,
            uid: randomInt(100000, 281474976710655),
            email,
            displayName: name,
            role: 'learner',
            passwordHash,
            passwordVersion: 1,
            createdAt: now,
            updatedAt: now,
            suspendedAt: null,
        };
        try {
            await this.users.insertOne(doc);
        } catch (error: any) {
            if (error?.code === 11000) domain.fail('EMAIL_ALREADY_REGISTERED', 409);
            throw error;
        }
        await this.auditLog(domainId, doc.uid, 'identity.register', String(doc.uid));
        return this.authUser(doc);
    }

    async bootstrapAdmin(domainId: string, emailRaw: string, passwordRaw: string, nameRaw = 'Administrator') {
        const email = normalizeEmail(emailRaw);
        const existing = await this.users.findOne({ domainId, email });
        if (existing) return this.authUser(existing);
        const password = validatePassword(passwordRaw);
        const now = date();
        const doc = {
            domainId,
            uid: 1,
            email,
            displayName: validateDisplayName(nameRaw),
            role: 'admin',
            passwordHash: await hashPassword(password, this.config.scryptCost),
            passwordVersion: 1,
            createdAt: now,
            updatedAt: now,
            suspendedAt: null,
        };
        try {
            await this.users.insertOne(doc);
        } catch (error: any) {
            if (error?.code !== 11000) throw error;
            const raced = await this.users.findOne({ domainId, email });
            if (raced) return this.authUser(raced);
            throw error;
        }
        await this.auditLog(domainId, doc.uid, 'identity.bootstrap_admin', String(doc.uid));
        return this.authUser(doc);
    }

    async authenticate(domainId: string, emailRaw: unknown, passwordRaw: unknown): Promise<AuthUser> {
        const email = normalizeEmail(emailRaw);
        const password = String(passwordRaw || '');
        const doc = await this.users.findOne({ domainId, email });
        const valid = doc ? await verifyPassword(password, doc.passwordHash) : false;
        if (!doc || !valid || doc.suspendedAt) domain.fail('INVALID_CREDENTIALS', 401);
        await this.auditLog(domainId, doc.uid, 'identity.login', String(doc.uid));
        return this.authUser(doc);
    }

    async userById(domainId: string, uid: number): Promise<AuthUser | null> {
        const doc = await this.users.findOne({ domainId, uid });
        if (!doc || doc.suspendedAt) return null;
        return this.authUser(doc);
    }

    private sessionCookieValue() {
        return {
            sid: randomBytes(32).toString('base64url'),
            csrfToken: randomBytes(32).toString('base64url'),
        };
    }

    async createSession(domainId: string, user: AuthUser): Promise<IdentitySession> {
        const now = date();
        const values = this.sessionCookieValue();
        const expiresAt = new Date(now.getTime() + this.config.sessionTtlMs);
        await this.sessions.insertOne({
            domainId,
            uid: user.id,
            sidHash: sha256(values.sid),
            csrfToken: values.csrfToken,
            createdAt: now,
            expiresAt,
            lastSeenAt: now,
            revokedAt: null,
        });
        return { ...values, user, expiresAt, rotated: false };
    }

    async resolveSession(domainId: string, sid: string): Promise<IdentitySession | null> {
        if (!sid || sid.length > 128) return null;
        const sidHash = sha256(sid);
        const doc = await this.sessions.findOne({ domainId, sidHash });
        if (!doc) return null;
        const now = date();
        if (doc.revokedAt || doc.expiresAt.getTime() <= now.getTime()) {
            await this.sessions.deleteOne({ _id: doc._id });
            return null;
        }
        const user = await this.userById(domainId, doc.uid);
        if (!user) {
            await this.sessions.updateOne({ _id: doc._id }, { $set: { revokedAt: now, revokeReason: 'account-unavailable' } });
            return null;
        }
        const ageMs = now.getTime() - doc.createdAt.getTime();
        if (ageMs >= this.config.sessionRotateMs) {
            return this.rotateSession(domainId, doc, user, now);
        }
        if (now.getTime() - doc.lastSeenAt.getTime() > 60_000) {
            await this.sessions.updateOne({ _id: doc._id }, { $set: { lastSeenAt: now } });
        }
        return { sid, csrfToken: doc.csrfToken, user, expiresAt: doc.expiresAt, rotated: false };
    }

    private async rotateSession(domainId: string, oldDoc: any, user: AuthUser, now: Date): Promise<IdentitySession> {
        const values = this.sessionCookieValue();
        const expiresAt = new Date(now.getTime() + this.config.sessionTtlMs);
        await this.sessions.insertOne({
            domainId,
            uid: user.id,
            sidHash: sha256(values.sid),
            csrfToken: values.csrfToken,
            createdAt: now,
            expiresAt,
            lastSeenAt: now,
            revokedAt: null,
            rotatedFromHash: oldDoc.sidHash,
        });
        await this.sessions.updateOne(
            { _id: oldDoc._id },
            { $set: { revokedAt: now, revokeReason: 'rotated', replacedByHash: sha256(values.sid) } },
        );
        return { ...values, user, expiresAt, rotated: true };
    }

    async revokeSession(domainId: string, sid: string, reason = 'logout') {
        await this.sessions.updateOne(
            { domainId, sidHash: sha256(sid), revokedAt: null },
            { $set: { revokedAt: date(), revokeReason: reason } },
        );
    }

    async revokeUserSessions(domainId: string, uid: number, reason: string) {
        const rows = await this.sessions.find({ domainId, uid, revokedAt: null }).toArray();
        const now = date();
        for (const row of rows) {
            await this.sessions.updateOne({ _id: row._id }, { $set: { revokedAt: now, revokeReason: reason } });
        }
    }

    async requestPasswordReset(domainId: string, emailRaw: unknown, mailer?: PasswordMailer): Promise<void> {
        const email = normalizeEmail(emailRaw);
        const user = await this.users.findOne({ domainId, email });
        if (!user || user.suspendedAt || !mailer) return;
        const token = randomBytes(32).toString('base64url');
        const now = date();
        await this.tokens.insertOne({
            domainId,
            uid: user.uid,
            purpose: 'password-reset',
            tokenHash: sha256(token),
            createdAt: now,
            expiresAt: new Date(now.getTime() + this.config.passwordResetTtlMs),
            usedAt: null,
        });
        await mailer.sendPasswordReset(email, token);
        await this.auditLog(domainId, user.uid, 'identity.password_reset.request', String(user.uid));
    }

    async confirmPasswordReset(domainId: string, tokenRaw: unknown, passwordRaw: unknown): Promise<void> {
        const token = String(tokenRaw || '');
        if (!token || token.length > 128) domain.fail('INVALID_RESET_TOKEN', 400);
        const password = validatePassword(passwordRaw);
        const now = date();
        const tokenHash = sha256(token);
        const doc = await this.tokens.findOne({ domainId, purpose: 'password-reset', tokenHash, usedAt: null });
        if (!doc || doc.expiresAt.getTime() <= now.getTime()) domain.fail('INVALID_RESET_TOKEN', 400);
        const claimed = await this.tokens.findOneAndUpdate(
            { _id: doc._id, usedAt: null },
            { $set: { usedAt: now } },
            { returnDocument: 'after' },
        );
        if (!claimed || !claimed.usedAt) domain.fail('INVALID_RESET_TOKEN', 400);
        const passwordHash = await hashPassword(password, this.config.scryptCost);
        const user = await this.users.findOne({ domainId, uid: doc.uid });
        if (!user) domain.fail('INVALID_RESET_TOKEN', 400);
        await this.users.updateOne(
            { _id: user._id },
            {
                $set: { passwordHash, updatedAt: now },
                $inc: { passwordVersion: 1 },
            },
        );
        await this.revokeUserSessions(domainId, doc.uid, 'password-reset');
        await this.auditLog(domainId, doc.uid, 'identity.password_reset.confirm', String(doc.uid));
    }

    async changePassword(domainId: string, uid: number, currentPasswordRaw: unknown, newPasswordRaw: unknown): Promise<void> {
        const user = await this.users.findOne({ domainId, uid });
        if (!user || user.suspendedAt) domain.fail('INVALID_CREDENTIALS', 401);
        if (!(await verifyPassword(String(currentPasswordRaw || ''), user.passwordHash))) {
            domain.fail('INVALID_CREDENTIALS', 401);
        }
        const passwordHash = await hashPassword(validatePassword(newPasswordRaw), this.config.scryptCost);
        await this.users.updateOne(
            { _id: user._id },
            { $set: { passwordHash, updatedAt: date() }, $inc: { passwordVersion: 1 } },
        );
        await this.revokeUserSessions(domainId, uid, 'password-change');
        await this.auditLog(domainId, uid, 'identity.password.change', String(uid));
    }

    async setSuspended(domainId: string, uid: number, suspended: boolean) {
        const user = await this.users.findOne({ domainId, uid });
        if (!user) domain.fail('USER_NOT_FOUND', 404);
        await this.users.updateOne(
            { _id: user._id },
            { $set: { suspendedAt: suspended ? date() : null, updatedAt: date() } },
        );
        if (suspended) await this.revokeUserSessions(domainId, uid, 'account-suspended');
        await this.auditLog(domainId, uid, suspended ? 'identity.user.suspend' : 'identity.user.unsuspend', String(uid));
        return { id: uid, suspended };
    }

    async setRole(domainId: string, uid: number, role: RoleName) {
        const user = await this.users.findOne({ domainId, uid });
        if (!user) domain.fail('USER_NOT_FOUND', 404);
        await this.users.updateOne({ _id: user._id }, { $set: { role, updatedAt: date() } });
        await this.auditLog(domainId, uid, 'identity.user.role', `${uid}:${role}`);
        return { id: uid, role };
    }

    async listUsers(domainId: string, limit = 50) {
        const rows = await this.users
            .find({ domainId })
            .sort({ createdAt: -1, _id: -1 })
            .limit(Math.max(1, Math.min(100, Math.floor(limit))))
            .toArray();
        return {
            items: rows.map((row) => ({
                id: row.uid,
                name: row.displayName,
                email: row.email,
                role: row.role,
                suspended: !!row.suspendedAt,
                createdAt: row.createdAt,
            })),
        };
    }

    accountSnapshot(user: AuthUser) {
        return { id: user.id, name: user.name, role: user.role };
    }
}
