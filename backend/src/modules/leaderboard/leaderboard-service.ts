import { createRequire } from 'node:module';
import type { CollectionLike } from '../../repositories/store.ts';

const require = createRequire(import.meta.url);
const leaderboardDomain = require('../../domain/leaderboard.cjs');

const date = () => new Date();

/** Replay-safe practice leaderboard projection. */
export class LeaderboardService {
    private readonly problems: CollectionLike<any>;
    private readonly records: CollectionLike<any>;
    private readonly userProfiles: CollectionLike<any>;

    constructor(
        problems: CollectionLike<any>,
        records: CollectionLike<any>,
        userProfiles: CollectionLike<any>,
    ) {
        this.problems = problems;
        this.records = records;
        this.userProfiles = userProfiles;
    }

    async leaderboard(domainId: string, limit = 50, now = date()) {
        const publicProblems = await this.problems
            .find({ domainId, hidden: { $ne: true } })
            .project({ docId: 1 })
            .toArray();
        const publicPids = new Set(publicProblems.map((pdoc: any) => pdoc.docId));
        const records = await this.records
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

}
