import { createRequire } from 'node:module';
import type { AuthUser } from '../../domain/constants.ts';
import type { CollectionLike, Store } from '../../platform/store.ts';

const require = createRequire(import.meta.url);
const leaderboardDomain = require('../../domain/leaderboard.cjs');

/**
 * Read-only views of collections owned by other contexts. The leaderboard context
 * never writes through them, so it can be extracted once those contexts expose
 * the same projections over a network boundary.
 */
export interface LeaderboardSources {
    problems: CollectionLike<any>;
    records: CollectionLike<any>;
}

const TOUCH_INTERVAL_MS = 5 * 60 * 1000;
const TOUCH_CACHE_LIMIT = 5000;

/**
 * Leaderboard context. Owns `codenavi.user.profiles`. Every board is a pure replay
 * of authoritative finished submit records — no counters are stored here.
 */
export class LeaderboardService {
    public readonly userProfiles: CollectionLike<any>;
    private readonly profileTouchCache = new Map<string, number>();
    private readonly sources: LeaderboardSources;

    constructor(store: Store, sources: LeaderboardSources) {
        this.sources = sources;
        this.userProfiles = store.collection('codenavi.user.profiles');
    }

    async createIndexes() {
        await this.userProfiles.createIndex({ domainId: 1, uid: 1 }, { unique: true });
    }

    async touchUser(domainId: string, user: AuthUser) {
        if (!user?.id) return;
        const cacheKey = `${domainId}:${user.id}`;
        const lastTouch = this.profileTouchCache.get(cacheKey) || 0;
        if (Date.now() - lastTouch < TOUCH_INTERVAL_MS) return;
        if (!this.profileTouchCache.has(cacheKey) && this.profileTouchCache.size >= TOUCH_CACHE_LIMIT) {
            this.profileTouchCache.delete(this.profileTouchCache.keys().next().value);
        }
        this.profileTouchCache.set(cacheKey, Date.now());
        const now = new Date();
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

    async leaderboard(domainId: string, limit = 50, now = new Date()) {
        const publicProblems = await this.sources.problems
            .find({ domainId, hidden: { $ne: true } })
            .project({ docId: 1 })
            .toArray();
        const publicPids = new Set(publicProblems.map((pdoc: any) => pdoc.docId));
        const records = await this.sources.records
            .find({
                domainId,
                'codenavi.purpose': 'submit',
                'codenavi.lifecycle': 'finished',
            })
            .project({ uid: 1, pid: 1, codenavi: 1 })
            .sort({ 'codenavi.createdAt': 1, _id: 1 })
            .toArray();
        const scoped = records.filter((record: any) => publicPids.has(record.pid));
        const uids = [...new Set(scoped.map((record: any) => record.uid))];
        const profiles = uids.length
            ? await this.userProfiles
                  .find({ domainId, uid: { $in: uids } })
                  .project({ uid: 1, displayName: 1 })
                  .toArray()
            : [];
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
        const query = { domainId, uid, pid: problemId, 'codenavi.purpose': 'submit' };
        if (
            await this.sources.records.findOne(
                { ...query, 'codenavi.lifecycle': 'finished', 'codenavi.verdict': 'AC' },
                { projection: { _id: 1 } },
            )
        ) {
            return 'solved';
        }
        return (await this.sources.records.findOne(query, { projection: { _id: 1 } }))
            ? 'attempted'
            : 'unattempted';
    }

    async bestStars(domainId: string, uid: number, problemId: number) {
        if (!uid) return 0;
        const rows = await this.sources.records
            .find({
                domainId,
                uid,
                pid: problemId,
                'codenavi.purpose': 'submit',
                'codenavi.lifecycle': 'finished',
                'codenavi.verdict': 'AC',
            })
            .project({ 'codenavi.stars': 1 })
            .sort({ 'codenavi.stars': -1 })
            .limit(100)
            .toArray();
        let best = 0;
        for (const row of rows) {
            const s = row?.codenavi?.stars;
            if (Number.isSafeInteger(s) && s > best && s <= 3) best = s;
        }
        return best;
    }
}
