import type { CollectionLike, Store } from '../../../platform/store.ts';
import type { CampaignManifest, SubmissionRecordReadPort } from '../../../platform/contracts/ports.ts';

// Campaign progression spans all four pillars. The port names the filter `pillars`,
// while submission records store the problem manifest `mode`; these are the six modes
// that make a problem addressable as a campaign level.
const CAMPAIGN_MODES = ['system_design', 'design_pattern', 'stdin_stdout', 'function', 'class_sequence', 'sql_query'];

export interface GameSources {
    records: SubmissionRecordReadPort;
    campaign: () => CampaignManifest;
    profiles?: (domainId: string, uids: number[]) => Promise<Array<{ uid: number; displayName?: string | null }>>;
    log?: (domainId: string, uid: number, action: string, subject: string) => Promise<unknown>;
}

/** Persistence gateway for game facts and its wired read-only record source. */
export class GameRepository {
    public readonly gameRuns: CollectionLike<any>;
    public readonly gameHintUnlocks: CollectionLike<any>;
    private readonly sources: GameSources;

    constructor(store: Store, sources: GameSources) {
        this.sources = sources;
        this.gameRuns = store.collection('codenavi.game.runs');
        this.gameHintUnlocks = store.collection('codenavi.game.hintunlocks');
    }

    get campaign() {
        return this.sources.campaign;
    }

    async createIndexes() {
        await Promise.all([
            this.gameRuns.createIndex({ domainId: 1, uid: 1, dayKey: 1 }),
            this.gameHintUnlocks.createIndex({ domainId: 1, uid: 1, levelId: 1, tier: 1 }, { unique: true }),
        ]);
    }

    async finishedCampaignRecords(domainId: string, uid: number) {
        return this.sources.records.finishedCampaignRecords(domainId, uid, CAMPAIGN_MODES);
    }

    async weeklyCampaignRecords(domainId: string, problemIds: number[], start: Date, end: Date) {
        return this.sources.records.weeklyCampaignRecords(domainId, CAMPAIGN_MODES, problemIds, start, end);
    }

    async hintUnlockProjection(domainId: string, uid: number) {
        return this.gameHintUnlocks
            .find({ domainId, uid })
            .project({ levelId: 1, tier: 1, openedAt: 1 })
            .toArray();
    }

    async countRuns(domainId: string, uid: number, dayKey: string) {
        return this.gameRuns.countDocuments({ domainId, uid, dayKey });
    }

    async insertRun(record: any) {
        await this.gameRuns.insertOne(record);
    }

    async findRun(id: string) {
        return this.gameRuns.findOne({ _id: id });
    }

    async deleteRun(filter: any) {
        return this.gameRuns.deleteOne(filter);
    }

    /**
     * Joins an in-flight hold on an existing unsettled row. Filtering on `refs >= 1`
     * never attaches to a row whose last holder already decremented it and is about to delete it.
     */
    async joinRunHold(id: string, now: Date) {
        return this.gameRuns.updateOne(
            { _id: id, settled: false, refs: { $gte: 1 } },
            { $inc: { refs: 1 }, $set: { updatedAt: now } },
        );
    }

    /**
     * Decrements only this holder's ref and deletes the row only if nobody else still holds it
     * and no commit has marked the budget unit settled.
     */
    async releaseRunHold(id: string, now: Date) {
        const decremented = await this.gameRuns.updateOne(
            { _id: id, refs: { $gte: 1 } },
            { $inc: { refs: -1 }, $set: { updatedAt: now } },
        );
        const removed = await this.gameRuns.deleteOne(
            { _id: id, settled: { $ne: true }, refs: { $lte: 0 } },
        );
        return { released: decremented.matchedCount > 0 || (removed.deletedCount ?? 0) > 0 };
    }

    async commitRunHold(id: string, recordId: unknown, now: Date) {
        return this.gameRuns.updateOne(
            { _id: id, refs: { $gte: 1 } },
            {
                $set: {
                    settled: true,
                    settledAt: now,
                    updatedAt: now,
                    ...(recordId !== undefined && recordId !== null ? { recordId: String(recordId) } : {}),
                },
                $inc: { refs: -1 },
            },
        );
    }

    /**
     * Sweeps un-settled rows that carry no live holder (refs <= 0) or were abandoned by a
     * crashed process before `staleBefore`. Legacy rows without `refs` never match either branch.
     */
    async purgeAbandonedRuns(domainId: string, uid: number, dayKey: string, staleBefore: Date) {
        return this.gameRuns.deleteMany({
            domainId,
            uid,
            dayKey,
            settled: { $ne: true },
            $or: [
                { refs: { $lte: 0 } },
                { refs: { $gte: 1 }, updatedAt: { $lt: staleBefore } },
            ],
        });
    }

    async findHint(domainId: string, uid: number, levelId: string, tier: string) {
        return this.gameHintUnlocks.findOne({ domainId, uid, levelId, tier });
    }

    async insertHint(record: any) {
        await this.gameHintUnlocks.insertOne(record);
    }

    /** Atomic idempotent insert: the unique compound index serializes racers on every backend. */
    async upsertHint(record: { domainId: string; uid: number; levelId: string; tier: string; openedAt: Date }) {
        try {
            const result = await this.gameHintUnlocks.updateOne(
                { domainId: record.domainId, uid: record.uid, levelId: record.levelId, tier: record.tier },
                { $setOnInsert: record },
                { upsert: true },
            );
            return { inserted: result?.upsertedId !== undefined && result?.upsertedId !== null };
        } catch (error: any) {
            if (error?.code === 11000) return { inserted: false };
            throw error;
        }
    }

    async profilesById(domainId: string, uids: number[]) {
        if (!this.sources.profiles || !uids.length) return [];
        return this.sources.profiles(domainId, uids);
    }

    async logHintOpen(domainId: string, uid: number, levelId: string, tier: string) {
        if (!this.sources.log) return;
        try {
            await this.sources.log(domainId, uid, 'game.hint.open', `${levelId}:${tier}`);
        } catch {
            // Audit delivery must never roll back or fail an already-committed hint unlock.
        }
    }

    async hintRows(domainId: string, uid: number, levelId: string) {
        return this.gameHintUnlocks.find({ domainId, uid, levelId }).toArray();
    }
}
