import { createRequire } from 'node:module';
import type { AuthUser } from '../../domain/constants.ts';
import type { CollectionLike } from '../../platform/store.ts';
import type { CampaignManifest } from '../../platform/ports.ts';

const require = createRequire(import.meta.url);
const progression = require('../../domain/progression.cjs');

const CAMPAIGN_PILLARS = ['system_design', 'design_pattern'];
const MAX_RECORDS_SCANNED = 5000;

/**
 * Reads the campaign's player-facing state. It opens no collection of its own: stars come from
 * replaying finished submit records (ADR 0008), and the campaign shape comes from the published
 * catalogs. Hint-tier facts arrive as an injected lookup in Phase 4, because that is the one piece
 * of progression that cannot be replayed.
 */
export interface GameSources {
    records: CollectionLike<any>;
    campaign: () => CampaignManifest;
    hintTiers?: (domainId: string, uid: number, levelId: string) => Promise<string[]>;
}

export class GameContext {
    private readonly sources: GameSources;

    constructor(sources: GameSources) {
        this.sources = sources;
    }

    /** Best awarded stars per campaign level, keeping the engine verdict the engine recorded. */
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
        if (this.sources.hintTiers) {
            for (const key of Object.keys(out)) {
                if (key.includes(':')) continue;
                const tiers = await this.sources.hintTiers(domainId, uid, key);
                if (tiers.length) out[`${key}:hints`] = tiers;
            }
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
                stars: progression.effectiveStars(best[level.levelId] || 0, best[`${level.levelId}:hints`] || []),
            })),
        };
    }
}
