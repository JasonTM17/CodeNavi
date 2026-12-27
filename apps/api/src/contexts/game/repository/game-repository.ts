import type { CollectionLike, Store } from '../../../platform/store.ts';
import type {
    CampaignManifest,
    SubmissionAdmissionReadPort,
    SubmissionRecordReadPort,
} from '../../../platform/contracts/ports.ts';

// Campaign progression spans all four pillars. The port names the filter `pillars`,
// while submission records store the problem manifest `mode`; these are the six modes
// that make a problem addressable as a campaign level.
const CAMPAIGN_MODES = ['system_design', 'design_pattern', 'stdin_stdout', 'function', 'class_sequence', 'sql_query'];

export interface GameSources {
    records: SubmissionRecordReadPort;
    /**
     * Optional admission evidence source. When wired, stale holds are reconciled
     * against admitted operations before sweeping and known operations replay
     * without charging the new Vietnam day. Direct tests may omit it and keep the
     * keyless hold behavior.
     */
    admission?: SubmissionAdmissionReadPort;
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

    get admission() {
        return this.sources.admission;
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

    /**
     * Joins an in-flight hold on an existing unsettled row. Filtering on `refs >= 1`
     * never attaches to a row whose last holder already decremented it and is about to delete it.
     * The holder's key hash is recorded under its own token so stale reconciliation can
     * look up admission evidence even after other holders release.
     */
    async joinRunHold(id: string, now: Date, holdToken?: string, keyHash?: string) {
        const set: Record<string, any> = { updatedAt: now };
        if (holdToken && keyHash) set[`holdKeys.${holdToken}`] = keyHash;
        return this.gameRuns.updateOne(
            { _id: id, settled: false, refs: { $gte: 1 } },
            { $inc: { refs: 1 }, $set: set },
        );
    }

    /**
     * Decrements only this holder's ref and deletes the row only if nobody else still holds it
     * and no commit has marked the budget unit settled.
     */
    async releaseRunHold(id: string, now: Date, holdToken?: string) {
        const update: Record<string, any> = {
            $inc: { refs: -1 },
            $set: { updatedAt: now },
            ...(holdToken ? { $unset: { [`holdKeys.${holdToken}`]: '' } } : {}),
        };
        const decremented = await this.gameRuns.updateOne(
            { _id: id, refs: { $gte: 1 } },
            update,
        );
        const removed = await this.gameRuns.deleteOne(
            { _id: id, settled: { $ne: true }, refs: { $lte: 0 } },
        );
        return { released: decremented.matchedCount > 0 || (removed.deletedCount ?? 0) > 0 };
    }

    async commitRunHold(id: string, recordId: unknown, now: Date, holdToken?: string) {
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
                ...(holdToken ? { $unset: { [`holdKeys.${holdToken}`]: '' } } : {}),
            },
        );
    }

    /**
     * Recreates a settled counted row after a delayed commit whose hold row was already
     * swept. Existing row fields are preserved; settlement fields are forced.
     */
    async restoreSettledRun(
        usageId: string,
        scope: { domainId: string; uid: number; levelId: string; dayKey: string; designDigest: string },
        recordId: unknown,
        now: Date,
    ) {
        return this.gameRuns.updateOne(
            { _id: usageId },
            {
                $set: {
                    settled: true,
                    settledAt: now,
                    updatedAt: now,
                    ...(recordId !== undefined && recordId !== null ? { recordId: String(recordId) } : {}),
                },
                $setOnInsert: {
                    domainId: scope.domainId,
                    uid: scope.uid,
                    levelId: scope.levelId,
                    dayKey: scope.dayKey,
                    designDigest: scope.designDigest,
                    refs: 0,
                    createdAt: now,
                },
            },
            { upsert: true },
        );
    }

    /**
     * Un-settled rows that carry no live holder (refs <= 0) or were abandoned by a crashed
     * process before `staleBefore`. Legacy rows without `refs` never match either branch.
     */
    async findStaleRunCandidates(domainId: string, uid: number, dayKey: string, staleBefore: Date) {
        return this.gameRuns
            .find({
                domainId,
                uid,
                dayKey,
                settled: { $ne: true },
                $or: [
                    { refs: { $lte: 0 } },
                    { refs: { $gte: 1 }, updatedAt: { $lt: staleBefore } },
                ],
            })
            .toArray();
    }

    /**
     * Atomically settles a stale row that admission evidence proves was charged, preserving
     * refs and re-applying the stale predicate so a concurrent joiner or settler wins cleanly.
     */
    async settleStaleRun(id: string, recordId: unknown, now: Date, staleBefore: Date) {
        return this.gameRuns.updateOne(
            {
                _id: id,
                settled: { $ne: true },
                $or: [
                    { refs: { $lte: 0 } },
                    { refs: { $gte: 1 }, updatedAt: { $lt: staleBefore } },
                ],
            },
            {
                $set: {
                    settled: true,
                    settledAt: now,
                    updatedAt: now,
                    ...(recordId !== undefined && recordId !== null ? { recordId: String(recordId) } : {}),
                },
            },
        );
    }

    /** Deletes a stale candidate only while it still matches the stale predicate. */
    async deleteStaleRun(id: string, staleBefore: Date) {
        return this.gameRuns.deleteOne({
            _id: id,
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
