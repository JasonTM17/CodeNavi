import type { CollectionLike, Store } from '../../../platform/store.ts';

/** Read-only sources owned by other contexts and wired by the composition root. */
export interface LeaderboardSources {
    problems: CollectionLike<any>;
    records: CollectionLike<any>;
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
        return this.sources.problems
            .find({ domainId, hidden: { $ne: true } })
            .project({ docId: 1 })
            .toArray();
    }

    async finishedSubmitRecords(domainId: string) {
        return this.sources.records
            .find({
                domainId,
                'codenavi.purpose': 'submit',
                'codenavi.lifecycle': 'finished',
            })
            .project({ uid: 1, pid: 1, codenavi: 1 })
            .sort({ 'codenavi.createdAt': 1, _id: 1 })
            .toArray();
    }

    async profiles(domainId: string, uids: number[]) {
        if (!uids.length) return [];
        return this.userProfiles
            .find({ domainId, uid: { $in: uids } })
            .project({ uid: 1, displayName: 1 })
            .toArray();
    }

    async hasSolvedSubmission(domainId: string, uid: number, problemId: number) {
        return this.sources.records.findOne(
            {
                domainId,
                uid,
                pid: problemId,
                'codenavi.purpose': 'submit',
                'codenavi.lifecycle': 'finished',
                'codenavi.verdict': 'AC',
            },
            { projection: { _id: 1 } },
        );
    }

    async hasSubmission(domainId: string, uid: number, problemId: number) {
        return this.sources.records.findOne(
            { domainId, uid, pid: problemId, 'codenavi.purpose': 'submit' },
            { projection: { _id: 1 } },
        );
    }

    async acceptedStarRows(domainId: string, uid: number, problemId: number) {
        return this.sources.records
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
    }
}
