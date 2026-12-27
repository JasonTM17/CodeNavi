import { createRequire } from 'node:module';
import type { AuthUser } from '../../../domain/constants.ts';
import type { Store } from '../../../platform/store.ts';
import { LeaderboardRepository, type LeaderboardSources } from '../repository/leaderboard-repository.ts';

const require = createRequire(import.meta.url);
const leaderboardDomain = require('../../../domain/leaderboard.cjs');

const TOUCH_INTERVAL_MS = 5 * 60 * 1000;
const TOUCH_CACHE_LIMIT = 5000;

export type { LeaderboardSources } from '../repository/leaderboard-repository.ts';

/** Leaderboard use cases and replay projection; queries live in the repository. */
export class LeaderboardService {
    public readonly repository: LeaderboardRepository;
    private readonly profileTouchCache = new Map<string, number>();

    constructor(store: Store, sources: LeaderboardSources) {
        this.repository = new LeaderboardRepository(store, sources);
    }

    async createIndexes() {
        return this.repository.createIndexes();
    }

    async touchUser(domainId: string, user: AuthUser) {
        if (!user?.id) return;
        const cacheKey = `${domainId}:${user.id}`;
        const lastTouch = this.profileTouchCache.get(cacheKey) || 0;
        if (Date.now() - lastTouch < TOUCH_INTERVAL_MS) return;
        if (!this.profileTouchCache.has(cacheKey) && this.profileTouchCache.size >= TOUCH_CACHE_LIMIT) {
            // `next().value` is undefined on an empty map; skip instead of deleting a key
            // that cannot exist, which is the same behaviour without the undefined leak.
            const oldest = this.profileTouchCache.keys().next();
            if (!oldest.done) this.profileTouchCache.delete(oldest.value);
        }
        this.profileTouchCache.set(cacheKey, Date.now());
        const now = new Date();
        const displayName = String(user.name || `User ${user.id}`).slice(0, 120);
        try {
            await this.repository.upsertProfile(domainId, user.id, displayName, now);
        } catch {
            this.profileTouchCache.delete(cacheKey);
        }
    }

    async leaderboard(domainId: string, limit = 50, now = new Date()) {
        const publicProblems = await this.repository.publicProblems(domainId);
        const publicPids = new Set(publicProblems.map((pdoc: any) => pdoc.docId));
        const records = await this.repository.finishedSubmitRecords(domainId);
        const scoped = records.filter((record: any) => publicPids.has(record.pid));
        const uids = [...new Set(scoped.map((record: any) => record.uid))];
        const profiles = await this.repository.profiles(domainId, uids);
        const board = leaderboardDomain.computeLeaderboard(scoped, profiles, now);
        return {
            generatedAt: board.generatedAt,
            total: board.rows.length,
            items: board.rows.slice(0, limit),
            projection: {
                authoritativeRecords: scoped.length,
                replaySafe: true,
                source: 'finished-public-submit-records',
            },
        };
    }

    async progress(domainId: string, uid: number, problemId: number) {
        if (await this.repository.hasSolvedSubmission(domainId, uid, problemId)) return 'solved';
        return (await this.repository.hasSubmission(domainId, uid, problemId)) ? 'attempted' : 'unattempted';
    }

    async bestStars(domainId: string, uid: number, problemId: number) {
        if (!uid) return 0;
        const rows = await this.repository.acceptedStarRows(domainId, uid, problemId);
        let best = 0;
        for (const row of rows) {
            const stars = row?.codenavi?.stars;
            if (Number.isSafeInteger(stars) && stars > best && stars <= 3) best = stars;
        }
        return best;
    }
}
