import type { CollectionLike, Store } from '../../../platform/store.ts';
import type { CampaignManifest } from '../../../platform/ports.ts';

const CAMPAIGN_PILLARS = ['system_design', 'design_pattern'];
const MAX_RECORDS_SCANNED = 5000;

export interface GameSources {
    records: CollectionLike<any>;
    campaign: () => CampaignManifest;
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
        return this.sources.records
            .find({
                domainId,
                uid,
                'codenavi.purpose': 'submit',
                'codenavi.lifecycle': 'finished',
                'codenavi.mode': { $in: CAMPAIGN_PILLARS },
            })
            .project({ pid: 1, 'codenavi.stars': 1, 'codenavi.mode': 1 })
            .sort({ 'codenavi.createdAt': 1, _id: 1 })
            .limit(MAX_RECORDS_SCANNED)
            .toArray();
    }

    async hintUnlockProjection(domainId: string, uid: number) {
        return this.gameHintUnlocks
            .find({ domainId, uid })
            .project({ levelId: 1, tier: 1 })
            .limit(MAX_RECORDS_SCANNED)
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

    async findHint(domainId: string, uid: number, levelId: string, tier: string) {
        return this.gameHintUnlocks.findOne({ domainId, uid, levelId, tier });
    }

    async insertHint(record: any) {
        await this.gameHintUnlocks.insertOne(record);
    }

    async hintRows(domainId: string, uid: number, levelId: string) {
        return this.gameHintUnlocks.find({ domainId, uid, levelId }).toArray();
    }
}
