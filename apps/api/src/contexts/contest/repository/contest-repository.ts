import type { CollectionLike, Store } from '../../../platform/store.ts';

/**
 * Read-only sources owned by other contexts and wired by the composition root.
 * The scoreboard replay reads submission records through this port; the contest
 * context never opens that collection itself.
 */
export interface ContestSources {
    records: CollectionLike<any>;
}

/**
 * Persistence gateway for the collections owned by the contest context:
 * `codenavi.contests`, `codenavi.contest.registrations` and
 * `codenavi.contest.clarifications`, plus the injected record source the
 * scoreboard replay reads. Every collection construction and query in the
 * context lives here; the service layer holds use-case logic only.
 */
export class ContestRepository {
    public readonly contests: CollectionLike<any>;
    public readonly contestRegistrations: CollectionLike<any>;
    public readonly contestClarifications: CollectionLike<any>;
    private readonly sources: ContestSources;

    constructor(store: Store, sources: ContestSources) {
        this.sources = sources;
        this.contests = store.collection('codenavi.contests');
        this.contestRegistrations = store.collection('codenavi.contest.registrations');
        this.contestClarifications = store.collection('codenavi.contest.clarifications');
    }

    async createIndexes() {
        await Promise.all([
            this.contests.createIndex({ domainId: 1, status: 1, startAt: -1 }),
            this.contestRegistrations.createIndex({ domainId: 1, contestId: 1, uid: 1 }, { unique: true }),
            this.contestRegistrations.createIndex({ domainId: 1, contestId: 1, joinedAt: 1 }),
            this.contestClarifications.createIndex({ domainId: 1, contestId: 1, createdAt: -1 }),
        ]);
    }

    // --- contests ------------------------------------------------------------

    async insertContest(contest: any) {
        await this.contests.insertOne(contest);
    }

    async publishedContestsPage(domainId: string) {
        const [rows, total] = await Promise.all([
            this.contests
                .find({ domainId, status: 'published' })
                .sort({ startAt: -1 })
                .limit(100)
                .toArray(),
            this.contests.countDocuments({ domainId, status: 'published' }),
        ]);
        return { rows, total };
    }

    async findContestById(domainId: string, contestId: string) {
        return this.contests.findOne({ _id: contestId, domainId });
    }

    async archiveContest(domainId: string, contestId: string, archivedAt: Date, updatedAt: Date) {
        return this.contests.updateOne(
            { _id: contestId, domainId, status: 'published' },
            { $set: { status: 'archived', archivedAt, updatedAt } },
        );
    }

    // --- registrations -------------------------------------------------------

    async findRegistrationProjections(domainId: string, contestIds: string[]) {
        if (!contestIds.length) return [];
        return this.contestRegistrations
            .find({ domainId, contestId: { $in: contestIds } })
            .project({ contestId: 1, uid: 1 })
            .toArray();
    }

    async countRegistrations(domainId: string, contestId: string) {
        return this.contestRegistrations.countDocuments({ domainId, contestId });
    }

    async findRegistration(domainId: string, contestId: string, uid: number) {
        return this.contestRegistrations.findOne({ domainId, contestId, uid });
    }

    async upsertRegistration(domainId: string, contestId: string, uid: number, displayName: string, joinedAt: Date) {
        await this.contestRegistrations.updateOne(
            { domainId, contestId, uid },
            {
                $setOnInsert: {
                    domainId,
                    contestId,
                    uid,
                    displayName,
                    joinedAt,
                },
            },
            { upsert: true },
        );
    }

    async scoreboardRegistrations(domainId: string, contestId: string) {
        return this.contestRegistrations
            .find({ domainId, contestId })
            .sort({ joinedAt: 1, uid: 1 })
            .toArray();
    }

    // --- clarifications ------------------------------------------------------

    async findClarifications(domainId: string, contestId: string) {
        return this.contestClarifications
            .find({ domainId, contestId })
            .sort({ createdAt: -1, _id: -1 })
            .limit(100)
            .toArray();
    }

    async findClarification(domainId: string, contestId: string, clarificationId: string) {
        return this.contestClarifications.findOne({ _id: clarificationId, domainId, contestId });
    }

    async insertClarification(clarification: any) {
        await this.contestClarifications.insertOne(clarification);
    }

    async answerClarification(
        domainId: string,
        contestId: string,
        clarificationId: string,
        set: { answer: string; answeredBy: string; answeredAt: Date; updatedAt: Date },
    ) {
        return this.contestClarifications.updateOne(
            { _id: clarificationId, domainId, contestId, answer: null },
            { $set: set },
        );
    }

    // --- scoreboard replay source (injected submission records) --------------

    async scoreboardRecords(domainId: string, contest: any) {
        return this.sources.records
            .find({
                domainId,
                pid: { $in: contest.problemIds },
                'codenavi.purpose': 'submit',
                'codenavi.lifecycle': 'finished',
                'codenavi.createdAt': { $gte: contest.startAt, $lt: contest.endAt },
            })
            .project({ _id: 1, uid: 1, pid: 1, codenavi: 1 })
            .sort({ 'codenavi.createdAt': 1, _id: 1 })
            .toArray();
    }
}
