import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import type { AuthUser } from '../../../domain/constants.ts';
import type { Store } from '../../../platform/store.ts';
import { GameRepository, type GameSources } from '../repository/game-repository.ts';
import { fail } from '../../../platform/contracts/errors.ts';

const require = createRequire(import.meta.url);
const progression = require('../../../domain/progression.cjs');

const HINT_TIERS = ['nudge', 'diagram', 'solution'];
const HINT_PILLARS = ['system_design', 'design_pattern'];
const STALE_HOLD_MS = 15 * 60 * 1000;
const MAX_RESERVE_ATTEMPTS = 8;
const WEEKLY_BOARD_LIMIT = 50;

function canonicalJsonString(value: any, depth = 0, budget = { nodes: 0 }): string {
    budget.nodes += 1;
    if (budget.nodes > 100000 || depth > 64) throw new Error('TOPOLOGY_COMPLEXITY_LIMIT');
    if (value === null || typeof value !== 'object') return JSON.stringify(value);
    if (Array.isArray(value)) {
        return `[${value.map((item) => canonicalJsonString(item, depth + 1, budget)).join(',')}]`;
    }
    const entries = Object.entries(value).sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJsonString(item, depth + 1, budget)}`).join(',')}}`;
}

/** Canonical topology digest: equivalent JSON objects share one identity, plain strings hash verbatim. */
function topologyDigestOf(topology: string) {
    const raw = String(topology);
    let payload = raw;
    try {
        const parsed = JSON.parse(raw);
        if (parsed !== null && typeof parsed === 'object') payload = canonicalJsonString(parsed);
    } catch {
        payload = raw;
    }
    return createHash('sha256').update(payload).digest('hex');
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

    private bestFromInputs(rows: any[], unlocks: any[]) {
        const out: Record<string, number | string[]> = {};
        for (const record of rows) {
            const levelId = String(record?.pid ?? '');
            if (!levelId) continue;
            const stars = Number.isSafeInteger(record?.codenavi?.stars) ? record.codenavi.stars : 0;
            if (stars > (out[levelId] || 0)) out[levelId] = stars;
        }
        for (const unlock of unlocks) {
            const key = `${unlock.levelId}:hints`;
            const tiers = (out[key] as string[]) || [];
            if (!tiers.includes(unlock.tier)) tiers.push(unlock.tier);
            out[key] = tiers.sort((a, b) => HINT_TIERS.indexOf(a) - HINT_TIERS.indexOf(b));
        }
        return out;
    }

    private async projectionInputs(domainId: string, uid: number) {
        const [records, hintRows] = await Promise.all([
            this.repository.finishedCampaignRecords(domainId, uid),
            this.repository.hintUnlockProjection(domainId, uid),
        ]);
        return { records, hintRows, best: this.bestFromInputs(records, hintRows) };
    }

    async bestStarsByLevel(domainId: string, uid: number): Promise<Record<string, number | string[]>> {
        const { best } = await this.projectionInputs(domainId, uid);
        return best;
    }

    private worldRows(campaign: any, totals: any, unlockedSet: Set<string>) {
        return campaign.worlds.map((world: any) => ({
            id: world.id,
            ...(world.title ? { title: world.title } : {}),
            ...(world.pillar ? { pillar: world.pillar } : {}),
            maxStars: world.maxStars,
            earned: totals[world.id]?.earned || 0,
            cleared: totals[world.id]?.cleared || 0,
            levels: totals[world.id]?.levels || 0,
            unlocked: unlockedSet.has(world.id),
        }));
    }

    async profile(domainId: string, user: AuthUser, now = new Date()) {
        const campaign = this.repository.campaign();
        if (!user?.id) return { signedIn: false, totalStars: 0, rank: progression.titleRankOf(0).id, worlds: [] };
        const { records, hintRows, best } = await this.projectionInputs(domainId, user.id);
        const totals = progression.perWorldTotals(campaign, best);
        const totalStars = Object.values(totals).reduce((sum: number, bucket: any) => sum + bucket.earned, 0);
        const unlockedSet = new Set<string>(progression.unlockedWorldIds(campaign, records, hintRows, now));
        return {
            signedIn: true,
            totalStars,
            rank: progression.titleRankOf(totalStars).id,
            rankProgress: progression.rankProgressOf(totalStars),
            position: progression.mapPosition(campaign, best),
            weekKey: progression.weekKeyOf(now),
            badges: progression.badgesOf(campaign, totals, progression.bossAndTopicStats(campaign, best)),
            runsUsed: await this.runsToday(domainId, user.id, now),
            runLimit: progression.dailyRunQuotaOf(campaign),
            worlds: this.worldRows(campaign, totals, unlockedSet),
        };
    }

    async map(domainId: string, user: AuthUser, now = new Date()) {
        const campaign = this.repository.campaign();
        const inputs = user?.id
            ? await this.projectionInputs(domainId, user.id)
            : { records: [], hintRows: [], best: {} as Record<string, number | string[]> };
        const { records, hintRows, best } = inputs;
        const totals = progression.perWorldTotals(campaign, best);
        const totalStars = Object.values(totals).reduce((sum: number, bucket: any) => sum + bucket.earned, 0);
        const unlockedSet = new Set<string>(progression.unlockedWorldIds(campaign, records, hintRows, now));
        return {
            rank: progression.titleRankOf(totalStars).id,
            totalStars,
            position: progression.mapPosition(campaign, best),
            worlds: this.worldRows(campaign, totals, unlockedSet),
            levels: campaign.levels.map((level: any) => {
                const hintTiers = [...((best[`${level.levelId}:hints`] as string[]) || [])];
                const engineStars = Number.isSafeInteger(best[level.levelId]) ? (best[level.levelId] as number) : 0;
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
                    engineStars,
                    worldUnlocked: unlockedSet.has(level.worldId),
                    stars: progression.effectiveStarsFor(campaign, engineStars, hintTiers),
                };
            }),
        };
    }

    async weekly(domainId: string, user: AuthUser | null, now = new Date()) {
        const campaign = this.repository.campaign();
        const win = progression.weekWindowOf(now);
        const problemIds = campaign.levels
            .map((level: any) => Number(level.levelId))
            .filter((id: number) => Number.isSafeInteger(id));
        const bossByPid = new Map<number, boolean>(
            campaign.levels.map((level: any) => [Number(level.levelId), level.isBoss === true]),
        );
        const raw = problemIds.length
            ? await this.repository.weeklyCampaignRecords(domainId, problemIds, win.start, win.end)
            : [];
        const records = raw.map((record: any) => ({
            uid: record.uid,
            levelId: String(record.pid),
            stars: Number.isSafeInteger(record?.codenavi?.stars) ? record.codenavi.stars : 0,
            isBoss: bossByPid.get(Number(record.pid)) === true,
            weekKey: progression.weekKeyOf(record?.codenavi?.createdAt),
        }));
        const viewerUid = user?.id ?? null;
        const board = progression.weeklyBoardOf(records, now, { limit: WEEKLY_BOARD_LIMIT, viewerUid });
        const uids = board.entries.map((entry: any) => entry.uid);
        if (board.viewer && !uids.includes(board.viewer.uid)) uids.push(board.viewer.uid);
        const profiles = await this.repository.profilesById(domainId, uids);
        const names = new Map<number, string>(profiles.map((profile: any) => [Number(profile.uid), profile.displayName || '']));
        const decorate = (entry: any) => ({
            uid: entry.uid,
            displayName: names.get(Number(entry.uid)) || null,
            points: entry.points,
            clearedLevels: entry.clearedLevels,
            bossClears: entry.bossClears,
            rank: entry.rank,
            isMe: viewerUid !== null && entry.uid === viewerUid,
        });
        return {
            weekKey: board.weekKey,
            window: { start: win.start.toISOString(), end: win.end.toISOString() },
            totalPlayers: board.totalPlayers,
            entries: board.entries.map(decorate),
            viewer: board.viewer ? decorate(board.viewer) : null,
        };
    }

    async runsToday(domainId: string, uid: number, now = new Date()) {
        return this.repository.countRuns(domainId, uid, progression.dayKeyOf(now));
    }

    private usageId(domainId: string, uid: number, dayKey: string, levelId: string, designDigest: string) {
        return `${domainId}:${uid}:${dayKey}:${levelId}:${designDigest}`;
    }

    async releaseRun(domainId: string, uid: number, levelId: string, topology: string, now = new Date()) {
        const keyLevel = String(levelId);
        const dayKey = progression.dayKeyOf(now);
        const designDigest = topologyDigestOf(topology);
        const removed = await this.repository.deleteRun({
            _id: this.usageId(domainId, uid, dayKey, keyLevel, designDigest),
            domainId,
            uid,
            levelId: keyLevel,
        });
        return { released: !!removed?.deletedCount };
    }

    async reserveRun(domainId: string, uid: number, levelId: string, topology: string, now = new Date()) {
        const campaign = this.repository.campaign();
        const keyLevel = String(levelId);
        if (!campaign.levels.some((entry: any) => String(entry.levelId) === keyLevel)) {
            fail('LEVEL_NOT_FOUND', 404, 'Unknown campaign level');
        }
        const dayKey = progression.dayKeyOf(now);
        const limit = progression.dailyRunQuotaOf(campaign);
        const designDigest = topologyDigestOf(topology);
        const _id = this.usageId(domainId, uid, dayKey, keyLevel, designDigest);
        await this.repository.purgeAbandonedRuns(domainId, uid, dayKey, new Date(now.getTime() - STALE_HOLD_MS));

        for (let attempt = 0; attempt < MAX_RESERVE_ATTEMPTS; attempt += 1) {
            try {
                await this.repository.insertRun({
                    _id,
                    domainId,
                    uid,
                    levelId: keyLevel,
                    dayKey,
                    designDigest,
                    refs: 1,
                    settled: false,
                    createdAt: now,
                    updatedAt: now,
                });
            } catch (error: any) {
                if (error?.code !== 11000) throw error;
                const existing = await this.repository.findRun(_id);
                if (!existing) continue;
                if (existing.settled === true) {
                    return {
                        counted: false,
                        holdsRef: false,
                        usageId: _id,
                        runsUsed: await this.runsToday(domainId, uid, now),
                        limit,
                        designDigest,
                    };
                }
                const joined = await this.repository.joinRunHold(_id, now);
                if (joined?.matchedCount === 1) {
                    return {
                        counted: false,
                        holdsRef: true,
                        usageId: _id,
                        runsUsed: await this.runsToday(domainId, uid, now),
                        limit,
                        designDigest,
                    };
                }
                // Row hit refs = 0 and its last leaver is deleting it; brief backoff then fresh insert.
                await new Promise((resolve) => setTimeout(resolve, 1));
                continue;
            }
            const runsUsed = await this.runsToday(domainId, uid, now);
            if (runsUsed > limit) {
                await this.repository.releaseRunHold(_id, now);
                fail('GAME_DAILY_RUN_QUOTA', 429, 'Daily run quota exhausted');
            }
            return { counted: true, holdsRef: true, usageId: _id, runsUsed, limit, designDigest };
        }
        fail('GAME_RUN_BUSY', 409, 'Concurrent run reservation is settling, retry');
    }

    async commitRun(domainId: string, uid: number, reservation: any, recordId?: unknown, now = new Date()) {
        const limit = reservation?.limit ?? progression.dailyRunQuotaOf(this.repository.campaign());
        if (!reservation?.holdsRef || reservation.closed || !reservation.usageId) {
            return { settled: false, runsUsed: await this.runsToday(domainId, uid, now), limit };
        }
        await this.repository.commitRunHold(reservation.usageId, recordId, now);
        reservation.closed = true;
        return { settled: true, runsUsed: await this.runsToday(domainId, uid, now), limit };
    }

    async releaseReservation(domainId: string, uid: number, reservation: any, now = new Date()) {
        if (!reservation?.holdsRef || reservation.closed || !reservation.usageId) return { released: false };
        reservation.closed = true;
        return this.repository.releaseRunHold(reservation.usageId, now);
    }

    async openHint(domainId: string, uid: number, levelId: string, tier: string, now = new Date()) {
        if (!HINT_TIERS.includes(tier)) fail('INVALID_HINT_TIER', 400, 'Unknown hint tier');
        const keyLevel = String(levelId);
        const campaign = this.repository.campaign();
        const level = campaign.levels?.find((entry: any) => String(entry.levelId) === keyLevel);
        if (!level) fail('LEVEL_NOT_FOUND', 404, 'Unknown campaign level');
        if (!HINT_PILLARS.includes(String(level.pillar))) {
            fail('HINT_UNSUPPORTED', 400, 'Hints are not available for this level');
        }
        const { inserted } = await this.repository.upsertHint({
            domainId,
            uid,
            levelId: keyLevel,
            tier,
            openedAt: now,
        });
        if (inserted) await this.repository.logHintOpen(domainId, uid, keyLevel, tier);
        const [tiers, best] = await Promise.all([
            this.hintTiers(domainId, uid, keyLevel),
            this.bestStarsByLevel(domainId, uid),
        ]);
        const engineStars = Number.isSafeInteger(best[keyLevel]) ? (best[keyLevel] as number) : 0;
        const totals = progression.perWorldTotals(campaign, best);
        const totalStars = Object.values(totals).reduce((sum: number, bucket: any) => sum + bucket.earned, 0);
        return {
            opened: inserted,
            tiers,
            capped: tiers.includes(progression.SOLUTION_HINT_TIER),
            levelId: keyLevel,
            stars: progression.effectiveStarsFor(campaign, engineStars, tiers),
            totalStars,
        };
    }

    async hintTiers(domainId: string, uid: number, levelId: string) {
        const rows = await this.repository.hintRows(domainId, uid, String(levelId));
        return rows
            .map((row: any) => row.tier)
            .sort((a: string, b: string) => HINT_TIERS.indexOf(a) - HINT_TIERS.indexOf(b));
    }
}
