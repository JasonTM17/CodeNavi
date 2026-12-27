import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import type { AuthUser } from '../../../domain/constants.ts';
import type { Store } from '../../../platform/store.ts';
import { GameRepository, type GameSources } from '../repository/game-repository.ts';
import { fail } from '../../../platform/contracts/errors.ts';

const require = createRequire(import.meta.url);
const progression = require('../../../domain/progression.cjs');

const DAILY_RUN_LIMIT = 100;
const HINT_TIERS = ['nudge', 'diagram', 'solution'];
const HINT_PILLARS = ['system_design', 'design_pattern'];

function digestOf(topology: string) {
    return createHash('sha256').update(String(topology)).digest('hex');
}

export type { GameSources } from '../repository/game-repository.ts';

/** Game use cases: quota, hints and replayed progression, without collection queries. */
export class GameContext {
    public readonly repository: GameRepository;

    constructor(store: Store, sources: GameSources) {
        this.repository = new GameRepository(store, sources);
    }

    async createIndexes() {
        return this.repository.createIndexes();
    }

    async bestStarsByLevel(domainId: string, uid: number): Promise<Record<string, number | string[]>> {
        const rows = await this.repository.finishedCampaignRecords(domainId, uid);
        const out: Record<string, number | string[]> = {};
        for (const record of rows) {
            const levelId = String(record?.pid ?? '');
            if (!levelId) continue;
            const stars = Number.isSafeInteger(record?.codenavi?.stars) ? record.codenavi.stars : 0;
            if (stars > (out[levelId] || 0)) out[levelId] = stars;
        }
        const unlocks = await this.repository.hintUnlockProjection(domainId, uid);
        for (const unlock of unlocks) {
            const key = `${unlock.levelId}:hints`;
            const tiers = (out[key] as string[]) || [];
            if (!tiers.includes(unlock.tier)) tiers.push(unlock.tier);
            out[key] = tiers.sort((a, b) => HINT_TIERS.indexOf(a) - HINT_TIERS.indexOf(b));
        }
        return out;
    }

    async profile(domainId: string, user: AuthUser, now = new Date()) {
        const campaign = this.repository.campaign();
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
                ...(world.title ? { title: world.title } : {}),
                ...(world.pillar ? { pillar: world.pillar } : {}),
                maxStars: world.maxStars,
                earned: totals[world.id]?.earned || 0,
                cleared: totals[world.id]?.cleared || 0,
                levels: totals[world.id]?.levels || 0,
                unlocked: progression.worldUnlocked(campaign, totals, world.id),
            })),
        };
    }

    async map(domainId: string, user: AuthUser, now = new Date()) {
        const campaign = this.repository.campaign();
        const best = user?.id ? await this.bestStarsByLevel(domainId, user.id) : {};
        const totals = progression.perWorldTotals(campaign, best);
        const totalStars = Object.values(totals).reduce((sum: number, bucket: any) => sum + bucket.earned, 0);
        return {
            rank: progression.titleRankOf(totalStars).id,
            totalStars,
            position: progression.mapPosition(campaign, best),
            worlds: campaign.worlds.map((world) => ({
                id: world.id,
                ...(world.title ? { title: world.title } : {}),
                ...(world.pillar ? { pillar: world.pillar } : {}),
                maxStars: world.maxStars,
                earned: totals[world.id]?.earned || 0,
                cleared: totals[world.id]?.cleared || 0,
                levels: totals[world.id]?.levels || 0,
                unlocked: progression.worldUnlocked(campaign, totals, world.id),
            })),
            levels: campaign.levels.map((level) => {
                const hintTiers = [...((best[`${level.levelId}:hints`] as string[]) || [])];
                return {
                    levelId: level.levelId,
                    worldId: level.worldId,
                    chapterId: level.chapterId,
                    isBoss: level.isBoss,
                    pillar: level.pillar,
                    ...(level.title ? { title: level.title } : {}),
                    ...(level.difficulty ? { difficulty: level.difficulty } : {}),
                    ...(level.topics ? { topics: [...level.topics] } : {}),
                    hintTiers,
                    stars: progression.effectiveStars((best[level.levelId] as number) || 0, hintTiers),
                };
            }),
        };
    }

    async runsToday(domainId: string, uid: number, now = new Date()) {
        return this.repository.countRuns(domainId, uid, progression.dayKeyOf(now));
    }

    async releaseRun(domainId: string, uid: number, levelId: string, topology: string, now = new Date()) {
        const removed = await this.repository.deleteRun({
            _id: `${domainId}:${uid}:${progression.dayKeyOf(now)}:${digestOf(topology)}`,
            domainId,
            uid,
            levelId,
        });
        return { released: !!removed?.deletedCount };
    }

    async reserveRun(domainId: string, uid: number, levelId: string, topology: string, now = new Date()) {
        const dayKey = progression.dayKeyOf(now);
        const designDigest = digestOf(topology);
        const _id = `${domainId}:${uid}:${dayKey}:${designDigest}`;
        try {
            await this.repository.insertRun({ _id, domainId, uid, levelId, dayKey, designDigest, createdAt: now });
        } catch (error: any) {
            if (error?.code === 11000) {
                if (await this.repository.findRun(_id)) {
                    return { counted: false, runsUsed: await this.runsToday(domainId, uid, now), limit: DAILY_RUN_LIMIT, designDigest };
                }
            }
            throw error;
        }
        const runsUsed = await this.runsToday(domainId, uid, now);
        if (runsUsed > DAILY_RUN_LIMIT) {
            await this.repository.deleteRun({ _id });
            fail('GAME_DAILY_RUN_QUOTA', 429, 'Daily run quota exhausted');
        }
        return { counted: true, runsUsed, limit: DAILY_RUN_LIMIT, designDigest };
    }

    async openHint(domainId: string, uid: number, levelId: string, tier: string, now = new Date()) {
        if (!HINT_TIERS.includes(tier)) fail('INVALID_HINT_TIER', 400, 'Unknown hint tier');
        const level = this.repository.campaign().levels?.find((entry: any) => String(entry.levelId) === String(levelId));
        if (!level) fail('LEVEL_NOT_FOUND', 404, 'Unknown campaign level');
        if (!HINT_PILLARS.includes(String(level.pillar))) {
            fail('HINT_UNSUPPORTED', 400, 'Hints are not available for this level');
        }
        const existing = await this.repository.findHint(domainId, uid, levelId, tier);
        if (existing) return { opened: false, tiers: await this.hintTiers(domainId, uid, levelId), capped: tier === progression.SOLUTION_HINT_TIER };
        await this.repository.insertHint({ domainId, uid, levelId, tier, openedAt: now });
        return { opened: true, tiers: await this.hintTiers(domainId, uid, levelId), capped: tier === progression.SOLUTION_HINT_TIER };
    }

    async hintTiers(domainId: string, uid: number, levelId: string) {
        const rows = await this.repository.hintRows(domainId, uid, levelId);
        return rows
            .map((row: any) => row.tier)
            .sort((a: string, b: string) => HINT_TIERS.indexOf(a) - HINT_TIERS.indexOf(b));
    }
}
