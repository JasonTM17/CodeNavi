import type { CollectionLike, Store } from '../../../platform/store.ts';

export interface SessionDocument {
    id: string;
    domainId: string;
    uid: number;
    userName: string;
    role: string;
    devUser: boolean;
    csrfToken: string;
    createdAt: Date;
    lastSeenAt: Date;
    expiresAt: Date;
}

/**
 * Persistence gateway for `codenavi.auth.sessions`. Session documents are
 * keyed by the HMAC of the sid, never by the raw sid; the hashing stays in the
 * service layer and this gateway only ever sees the digest.
 */
export class SessionRepository {
    private readonly sessions: CollectionLike<any>;

    constructor(store: Store) {
        this.sessions = store.collection('codenavi.auth.sessions');
    }

    async createIndexes() {
        await Promise.all([
            this.sessions.createIndex({ domainId: 1, uid: 1 }),
            this.sessions.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
        ]);
    }

    async insertSession(session: SessionDocument) {
        return this.sessions.insertOne({
            _id: session.id,
            domainId: session.domainId,
            uid: session.uid,
            userName: session.userName,
            role: session.role,
            devUser: session.devUser,
            csrfToken: session.csrfToken,
            createdAt: session.createdAt,
            lastSeenAt: session.lastSeenAt,
            expiresAt: session.expiresAt,
            revokedAt: null,
        });
    }

    /** Removes the domain's expired sessions; runs on a creation cadence, not per request. */
    async purgeExpired(domainId: string, now: Date) {
        return this.sessions.deleteMany({ domainId, expiresAt: { $lte: now } });
    }

    async findSession(id: string, domainId: string): Promise<any | null> {
        return this.sessions.findOne({ _id: id, domainId });
    }

    /** Refreshes lastSeenAt; called at most once per write interval by the service. */
    async touchSession(id: string, lastSeenAt: Date) {
        return this.sessions.updateOne(
            { _id: id },
            { $set: { lastSeenAt } },
        );
    }

    async updateSessionUser(
        id: string,
        domainId: string,
        user: { uid: number; userName: string; role: string; devUser: boolean },
    ) {
        return this.sessions.updateOne(
            { _id: id, domainId },
            { $set: { uid: user.uid, userName: user.userName, role: user.role, devUser: user.devUser } },
        );
    }

    async deleteSession(id: string, domainId: string) {
        return this.sessions.deleteOne({ _id: id, domainId });
    }

    async deleteUserSessions(domainId: string, uid: number) {
        return this.sessions.deleteMany({ domainId, uid });
    }
}
