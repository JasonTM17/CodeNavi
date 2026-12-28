import type { LeaderboardRecordReadPort, ProblemReadPort } from '../../../platform/contracts/ports.ts';
import type { CollectionLike, Store } from '../../../platform/store.ts';

/** Read-only sources owned by other contexts and wired by the composition root. */
export interface LeaderboardSources {
    problems: ProblemReadPort;
    records: LeaderboardRecordReadPort;
}

/** All leaderboard queries, including its owned profile collection, live here. */
export class LeaderboardRepository {
    public readonly userProfiles: CollectionLike<any>;
    private readonly sources: LeaderboardSources;

    constructor(store: Store, sources: LeaderboardSources) {
        this.sources = sources;
        this.userProfiles = store.collection('codenavi.user.profiles');
    }

    async createIndexes() {
        await this.userProfiles.createIndex({ domainId: 1, uid: 1 }, { unique: true });
    }

    async upsertProfile(domainId: string, uid: number, displayName: string, now: Date) {
        await this.userProfiles.updateOne(
            { domainId, uid },
            {
                $set: { displayName, lastSeenAt: now },
                $setOnInsert: { domainId, uid, firstSeenAt: now },
            },
            { upsert: true },
        );
    }

    async publicProblems(domainId: string) {
        return this.sources.problems.publicProblemIds(domainId);
    }

    async finishedSubmitRecords(domainId: string) {
        return this.sources.records.finishedSubmitRecords(domainId);
    }

    async profiles(domainId: string, uids: number[]) {
        if (!uids.length) return [];
        return this.userProfiles
            .find({ domainId, uid: { $in: uids } })
            .project({ uid: 1, displayName: 1 })
            .toArray();
    }

    async hasSolvedSubmission(domainId: string, uid: number, problemId: number) {
        return this.sources.records.hasSolvedSubmission(domainId, uid, problemId);
    }

    async hasSubmission(domainId: string, uid: number, problemId: number) {
        return this.sources.records.hasSubmission(domainId, uid, problemId);
    }

    async acceptedStarRows(domainId: string, uid: number, problemId: number) {
        return this.sources.records.acceptedStarRows(domainId, uid, problemId);
    }
}
