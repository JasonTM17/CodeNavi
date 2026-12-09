import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import type { AuthUser } from '../../domain/constants.ts';
import type { CollectionLike, Store } from '../../platform/store.ts';
import type { CampaignManifest } from '../../platform/ports.ts';

const require = createRequire(import.meta.url);
const progression = require('../../domain/progression.cjs');

const CAMPAIGN_PILLARS = ['system_design', 'design_pattern'];
const MAX_RECORDS_SCANNED = 5000;
const DAILY_RUN_LIMIT = 100;
const HINT_TIERS = ['nudge', 'diagram', 'solution'];

/**
 * Game context. Reads are replays of finished submit records through the progression spine;
 * writes are limited to the two facts that cannot be replayed: which design ran on which Vietnam
 * day, and which hint tiers a player has opened. ADR 0010 records why nothing else is stored.
 */
export interface GameSources {
    records: CollectionLike<any>;
    campaign: () => CampaignManifest;
}

function digestOf(topology: string) {
    return createHash('sha256').update(String(topology)).digest('hex');
}

function fail(code: string, status: number, message: string) {
    const error: any = new Error(message);
    error.code = code;
    error.status = status;
    throw error;
}

export class GameContext {
    public readonly gameRuns: CollectionLike<any>;
    public readonly gameHintUnlocks: CollectionLike<any>;
    private readonly sources: GameSources;

    constructor(store: Store, sources: GameSources) {
        this.sources = sources;
        this.gameRuns = store.collection('codenavi.game.runs');
        this.gameHintUnlocks = store.collection('codenavi.game.hintunlocks');
    }

    async createIndexes() {
        await Promise.all([
            // _id is domain:uid:dayKey:designDigest, so re-running a design already run today
            // collides with its own row and is treated as a replay, not a new attempt.
            this.gameRuns.createIndex({ domainId: 1, uid: 1, dayKey: 1 }),
            this.gameHintUnlocks.createIndex({ domainId: 1, uid: 1, levelId: 1, tier: 1 }, { unique: true }),
        ]);
    }

    /** Best award per campaign level, with the hint tiers opened for that level. */
    async bestStarsByLevel(domainId: string, uid: number): Promise<Record<string, number | string[]>> {
        const rows = await this.sources.records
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
        const out: Record<string, number | string[]> = {};
        for (const record of rows) {
            const levelId = String(record?.pid ?? '');
            if (!levelId) continue;
            const stars = Number.isSafeInteger(record?.codenavi?.stars) ? record.codenavi.stars : 0;
            if (stars > (out[levelId] || 0)) out[levelId] = stars;
        }
        const unlocks = await this.gameHintUnlocks
            .find({ domainId, uid })
            .project({ levelId: 1, tier: 1 })
            .limit(MAX_RECORDS_SCANNED)
            .toArray();
        for (const unlock of unlocks) {
            const key = `${unlock.levelId}:hints`;
            const tiers = (out[key] as string[]) || [];
            if (!tiers.includes(unlock.tier)) tiers.push(unlock.tier);
            out[key] = tiers.sort((a, b) => HINT_TIERS.indexOf(a) - HINT_TIERS.indexOf(b));
        }
        return out;
    }

    async profile(domainId: string, user: AuthUser, now = new Date()) {
        const campaign = this.sources.campaign();
        if (!user?.id) return { signedIn: false, totalStars: 0, rank: progression.titleRankOf(0).id, worlds: [] };
        const best = await this.bestStarsByLevel(domainId, user.id);
        const totals = progression.perWorldTotals(campaign, best);
        const totalStars = Object.values(totals).reduce((sum: number, bucket: any) => sum + bucket.earned, 0);
        return {
            signedIn: true,
            totalStars,
            rank: progression.titleRankOf(totalStars).id,
            position: progression.mapPosition(campaign, best),
            weekKey: progression.weekKeyOf(now),
            badges: progression.badgesOf(campaign, totals, {}),
            runsUsed: await this.runsToday(domainId, user.id, now),
            runLimit: DAILY_RUN_LIMIT,
            worlds: campaign.worlds.map((world) => ({
                id: world.id,
                maxStars: world.maxStars,
                earned: totals[world.id]?.earned || 0,
                cleared: totals[world.id]?.cleared || 0,
                levels: totals[world.id]?.levels || 0,
                unlocked: progression.worldUnlocked(campaign, totals, world.id),
            })),
        };
    }

    async map(domainId: string, user: AuthUser, now = new Date()) {
        const profile = await this.profile(domainId, user, now);
        const campaign = this.sources.campaign();
        const best = user?.id ? await this.bestStarsByLevel(domainId, user.id) : {};
        return {
            rank: profile.rank,
            totalStars: profile.totalStars,
            position: profile.position,
            levels: campaign.levels.map((level) => ({
                levelId: level.levelId,
                worldId: level.worldId,
                chapterId: level.chapterId,
                isBoss: level.isBoss,
                pillar: level.pillar,
                stars: progression.effectiveStars((best[level.levelId] as number) || 0, (best[`${level.levelId}:hints`] as string[]) || []),
            })),
        };
    }

    async runsToday(domainId: string, uid: number, now = new Date()) {
        return this.gameRuns.countDocuments({ domainId, uid, dayKey: progression.dayKeyOf(now) });
    }

    /** Gives a reserved run back when the attempt never reached the queue. */
    async releaseRun(domainId: string, uid: number, levelId: string, topology: string, now = new Date()) {
        const removed = await this.gameRuns.deleteOne({
            _id: `${domainId}:${uid}:${progression.dayKeyOf(now)}:${digestOf(topology)}`,
            domainId,
            uid,
            levelId,
        });
        return { released: !!removed?.deletedCount };
    }

    /**
     * Reserves one run of the daily budget for a design. A topology already run today is free,
     * because its deterministic ledger key already exists.
     */
    async reserveRun(domainId: string, uid: number, levelId: string, topology: string, now = new Date()) {
        const dayKey = progression.dayKeyOf(now);
        const designDigest = digestOf(topology);
        const _id = `${domainId}:${uid}:${dayKey}:${designDigest}`;
        try {
            await this.gameRuns.insertOne({ _id, domainId, uid, levelId, dayKey, designDigest, createdAt: now });
        } catch (error: any) {
            if (error?.code === 11000) {
                if (await this.gameRuns.findOne({ _id })) {
                    return { counted: false, runsUsed: await this.runsToday(domainId, uid, now), limit: DAILY_RUN_LIMIT, designDigest };
                }
            }
            throw error;
        }
        const runsUsed = await this.runsToday(domainId, uid, now);
        if (runsUsed > DAILY_RUN_LIMIT) {
            await this.gameRuns.deleteOne({ _id });
            fail('GAME_DAILY_RUN_QUOTA', 429, 'Daily run quota exhausted');
        }
        return { counted: true, runsUsed, limit: DAILY_RUN_LIMIT, designDigest };
    }

    async openHint(domainId: string, uid: number, levelId: string, tier: string, now = new Date()) {
        if (!HINT_TIERS.includes(tier)) fail('INVALID_HINT_TIER', 400, 'Unknown hint tier');
        const existing = await this.gameHintUnlocks.findOne({ domainId, uid, levelId, tier });
        if (existing) return { opened: false, tiers: await this.hintTiers(domainId, uid, levelId), capped: tier === progression.SOLUTION_HINT_TIER };
        await this.gameHintUnlocks.insertOne({ domainId, uid, levelId, tier, openedAt: now });
        return { opened: true, tiers: await this.hintTiers(domainId, uid, levelId), capped: tier === progression.SOLUTION_HINT_TIER };
    }

    async hintTiers(domainId: string, uid: number, levelId: string) {
        const rows = await this.gameHintUnlocks.find({ domainId, uid, levelId }).toArray();
        return rows
            .map((row: any) => row.tier)
            .sort((a: string, b: string) => HINT_TIERS.indexOf(a) - HINT_TIERS.indexOf(b));
    }
}
