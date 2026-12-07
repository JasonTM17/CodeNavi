import type { CollectionLike } from '../../repositories/store.ts';
import type { AuthUser } from '../../domain/constants.ts';

const date = () => new Date();

/** User profile projection owned by the future identity bounded context. */
export class ProfileService {
    private profileTouchCache = new Map<string, number>();
    private readonly userProfiles: CollectionLike<any>;

    constructor(userProfiles: CollectionLike<any>) {
        this.userProfiles = userProfiles;
    }

    async touchUser(domainId: string, user: AuthUser) {
        if (!user?.id) return;
        const cacheKey = `${domainId}:${user.id}`;
        const lastTouch = this.profileTouchCache.get(cacheKey) || 0;
        if (Date.now() - lastTouch < 5 * 60 * 1000) return;
        if (!this.profileTouchCache.has(cacheKey) && this.profileTouchCache.size >= 5000) {
            this.profileTouchCache.delete(this.profileTouchCache.keys().next().value);
        }
        this.profileTouchCache.set(cacheKey, Date.now());
        const now = date();
        const displayName = String(user.name || `User ${user.id}`).slice(0, 120);
        try {
            await this.userProfiles.updateOne(
                { domainId, uid: user.id },
                {
                    $set: { displayName, lastSeenAt: now },
                    $setOnInsert: { domainId, uid: user.id, firstSeenAt: now },
                },
                { upsert: true },
            );
        } catch {
            this.profileTouchCache.delete(cacheKey);
        }
    }

}
