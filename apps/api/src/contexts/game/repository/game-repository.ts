import type { CollectionLike, Store } from '../../../platform/store.ts';
import type { CampaignManifest, SubmissionRecordReadPort } from '../../../platform/contracts/ports.ts';

// Campaign progression spans all four pillars. The port names the filter `pillars`,
// while submission records store the problem manifest `mode`; these are the six modes
// that make a problem addressable as a campaign level.
const CAMPAIGN_MODES = ['system_design', 'design_pattern', 'stdin_stdout', 'function', 'class_sequence', 'sql_query'];
const MAX_RECORDS_SCANNED = 5000;

export interface GameSources {
    records: SubmissionRecordReadPort;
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
        return this.sources.records.finishedCampaignRecords(domainId, uid, CAMPAIGN_MODES);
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
