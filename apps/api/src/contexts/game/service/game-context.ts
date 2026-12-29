import { createHash, randomUUID } from 'node:crypto';
import type { AuthUser } from '../../../domain/constants.ts';
import type { Store } from '../../../platform/store.ts';
import { GameRepository, type GameSources } from '../repository/game-repository.ts';
import { HINT_TIERS } from '../dto/game-dto.ts';
import { fail } from '../../../platform/contracts/errors.ts';
import domain, { progression } from '../../../domain/bridge.ts';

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
        const rawUids = [...new Set(raw.map((record: any) => Number(record.uid)).filter((uid: number) => Number.isSafeInteger(uid)))];
        const hintTiersByUid = new Map<number, Map<string, string[]>>();
        await Promise.all(rawUids.map(async (uid) => {
            const hintRows = await this.repository.hintUnlockProjection(domainId, uid);
            const byLevel = new Map<string, string[]>();
            for (const hint of hintRows) {
                const levelId = String(hint?.levelId ?? '');
                if (!levelId || !hint?.tier) continue;
                const tiers = byLevel.get(levelId) || [];
                if (!tiers.includes(hint.tier)) tiers.push(hint.tier);
                byLevel.set(levelId, tiers);
            }
            hintTiersByUid.set(uid, byLevel);
        }));
        const records = raw.map((record: any) => {
            const levelId = String(record.pid);
            const rawStars = Number.isSafeInteger(record?.codenavi?.stars) ? record.codenavi.stars : 0;
            const hintTiers = hintTiersByUid.get(Number(record.uid))?.get(levelId) || [];
            return {
                uid: record.uid,
                levelId,
                stars: progression.effectiveStarsFor(campaign, rawStars, hintTiers),
                isBoss: bossByPid.get(Number(record.pid)) === true,
                weekKey: progression.weekKeyOf(record?.codenavi?.createdAt),
            };
        });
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

    private evidenceMatchesUsage(evidence: { recordId: string; quotaUnitRef?: string }, usageId: string) {
        return (
            typeof evidence.quotaUnitRef === 'string' &&
            evidence.quotaUnitRef.length > 0 &&
            evidence.quotaUnitRef === usageId
        );
    }

    private async restoreSettledRun(domainId: string, uid: number, reservation: any, recordId: unknown, now: Date) {
        const usageId = String(reservation.usageId);
        const parts = usageId.split(':');
        return this.repository.restoreSettledRun(
            usageId,
            {
                domainId,
                uid,
                levelId: String(reservation.levelId ?? parts[3] ?? ''),
                dayKey: String(reservation.dayKey ?? parts[2] ?? ''),
                designDigest: String(reservation.designDigest ?? parts.slice(4).join(':')),
            },
            recordId,
            now,
        );
    }

    /**
     * Reconciles stale holds before sweeping them. Evidence is read for every
     * candidate first so a port failure deletes nothing; an admitted unit tied to
     * the row is settled with its record id instead of being deleted. Candidates
     * without a match are re-read once more before deletion to close the race with
     * a late admission commit.
     */
    private async reconcileStaleRuns(domainId: string, uid: number, dayKey: string, staleBefore: Date, now: Date) {
        const candidates = await this.repository.findStaleRunCandidates(domainId, uid, dayKey, staleBefore);
        if (!candidates.length) return;
        const admission = this.repository.admission;
        const decisions: Array<{ id: any; settleRecordId: string | null }> = [];
        for (const row of candidates) {
            const holdKeys = row?.holdKeys && typeof row.holdKeys === 'object' ? Object.values(row.holdKeys) : [];
            const keys = Array.from(
                new Set(holdKeys.filter((value): value is string => typeof value === 'string' && value.length > 0)),
            );
            if (!admission || !keys.length) {
                decisions.push({ id: row._id, settleRecordId: null });
                continue;
            }
            const source = admission;
            const readMatch = async () => {
                for (const keyHash of keys) {
                    const evidence = await source.submitAdmissionByKeyHash(domainId, uid, keyHash);
                    if (evidence && this.evidenceMatchesUsage(evidence, row._id)) return evidence;
                }
                return null;
            };
            let matched = await readMatch();
            if (!matched) {
                // Admission may commit between the first read and the sweep: re-read
                // once more so a late admitted unit is preserved instead of deleted.
                matched = await readMatch();
            }
            decisions.push({ id: row._id, settleRecordId: matched ? matched.recordId : null });
        }
        for (const decision of decisions) {
            if (decision.settleRecordId !== null) {
                await this.repository.settleStaleRun(decision.id, decision.settleRecordId, now, staleBefore);
            } else {
                await this.repository.deleteStaleRun(decision.id, staleBefore);
            }
        }
    }

    /**
     * Reserves one game budget hold for the Vietnam day of `now`.
     * `idempotencyKey` is optional and stays last so existing positional `now` callers keep working;
     * when supplied, the hold records the submit key hash so reconciliation and replay can find
     * the admitted operation.
     */
    async reserveRun(
        domainId: string,
        uid: number,
        levelId: string,
        topology: string,
        now = new Date(),
        idempotencyKey?: string,
    ) {
        const campaign = this.repository.campaign();
        const keyLevel = String(levelId);
        if (!campaign.levels.some((entry: any) => String(entry.levelId) === keyLevel)) {
            fail('LEVEL_NOT_FOUND', 404, 'Unknown campaign level');
        }
        const dayKey = progression.dayKeyOf(now);
        const limit = progression.dailyRunQuotaOf(campaign);
        const designDigest = topologyDigestOf(topology);
        const _id = this.usageId(domainId, uid, dayKey, keyLevel, designDigest);
        let keyHash: string | undefined;
        let holdToken: string | undefined;
        if (typeof idempotencyKey === 'string' && idempotencyKey.length > 0) {
            keyHash = domain.digest([domainId, uid, 'submit', idempotencyKey]);
            holdToken = randomUUID();
        }
        const keyFields = keyHash && holdToken ? { holdToken, keyHash } : {};

        const admission = this.repository.admission;
        if (keyHash && admission) {
            // Replay before reserving: an admitted game idempotency key must never be
            // charged again, including across the Vietnam midnight boundary. Only an
            // operation carrying a game budget unit proves a game admission; an
            // operation admitted outside the game budget fails closed as a conflict.
            const evidence = await admission.submitAdmissionByKeyHash(domainId, uid, keyHash);
            if (evidence) {
                if (typeof evidence.quotaUnitRef !== 'string' || !evidence.quotaUnitRef) {
                    fail('IDEMPOTENCY_CONFLICT', 409, 'Idempotency key already used outside game budget');
                }
                return {
                    counted: false,
                    holdsRef: false,
                    usageId: evidence.quotaUnitRef,
                    runsUsed: await this.runsToday(domainId, uid, now),
                    limit,
                    designDigest,
                    levelId: keyLevel,
                    dayKey,
                    ...keyFields,
                };
            }
        }
        await this.reconcileStaleRuns(domainId, uid, dayKey, new Date(now.getTime() - STALE_HOLD_MS), now);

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
                    ...(keyHash && holdToken ? { holdKeys: { [holdToken]: keyHash } } : {}),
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
                        levelId: keyLevel,
                        dayKey,
                        ...keyFields,
                    };
                }
                const joined = await this.repository.joinRunHold(_id, now, holdToken, keyHash);
                if (joined?.matchedCount === 1) {
                    const runsUsed = await this.runsToday(domainId, uid, now);
                    if (runsUsed > limit) {
                        await this.repository.releaseRunHold(_id, now, holdToken);
                        fail('GAME_DAILY_RUN_QUOTA', 429, 'Daily run quota exhausted');
                    }
                    return {
                        counted: false,
                        holdsRef: true,
                        usageId: _id,
                        runsUsed,
                        limit,
                        designDigest,
                        levelId: keyLevel,
                        dayKey,
                        ...keyFields,
                    };
                }
                // Row hit refs = 0 and its last leaver is deleting it; brief backoff then fresh insert.
                await new Promise((resolve) => setTimeout(resolve, 1));
                continue;
            }
            const runsUsed = await this.runsToday(domainId, uid, now);
            if (runsUsed > limit) {
                await this.repository.releaseRunHold(_id, now, holdToken);
                fail('GAME_DAILY_RUN_QUOTA', 429, 'Daily run quota exhausted');
            }
            return {
                counted: true,
                holdsRef: true,
                usageId: _id,
                runsUsed,
                limit,
                designDigest,
                levelId: keyLevel,
                dayKey,
                ...keyFields,
            };
        }
        fail('GAME_RUN_BUSY', 409, 'Concurrent run reservation is settling, retry');
    }

    async commitRun(domainId: string, uid: number, reservation: any, recordId?: unknown, now = new Date()) {
        const limit = reservation?.limit ?? progression.dailyRunQuotaOf(this.repository.campaign());
        if (!reservation?.holdsRef || reservation.closed || !reservation.usageId) {
            return { settled: false, runsUsed: await this.runsToday(domainId, uid, now), limit };
        }
        const admission = this.repository.admission;
        if (reservation.keyHash && admission) {
            const evidence = await admission.submitAdmissionByKeyHash(domainId, uid, reservation.keyHash);
            if (evidence && !this.evidenceMatchesUsage(evidence, reservation.usageId)) {
                // The admitted operation belongs to a different budget unit (for example
                // a same-key hold created across Vietnam midnight before evidence existed).
                // Release this duplicate hold and report counted false to the caller.
                const released = await this.repository.releaseRunHold(
                    reservation.usageId,
                    now,
                    reservation.holdToken,
                );
                reservation.closed = true;
                return {
                    settled: false,
                    counted: false,
                    duplicate: true,
                    released: released.released,
                    runsUsed: await this.runsToday(domainId, uid, now),
                    limit,
                };
            }
            // Matching evidence or no evidence (legacy direct commit) settles normally.
        }
        const committed = await this.repository.commitRunHold(
            reservation.usageId,
            recordId,
            now,
            reservation.holdToken,
        );
        if ((committed?.matchedCount ?? 0) === 0) {
            // The hold row was swept before this delayed commit (or had no live ref).
            // Recreate the settled counted unit with its record link.
            await this.restoreSettledRun(domainId, uid, reservation, recordId, now);
        }
        reservation.closed = true;
        return { settled: true, runsUsed: await this.runsToday(domainId, uid, now), limit };
    }

    async releaseReservation(domainId: string, uid: number, reservation: any, now = new Date()) {
        if (!reservation?.holdsRef || reservation.closed || !reservation.usageId) return { released: false };
        const admission = this.repository.admission;
        if (reservation.keyHash && admission) {
            // Admission may already have succeeded when a later step threw: settle the
            // matching unit from evidence instead of returning its budget to the player.
            const evidence = await admission.submitAdmissionByKeyHash(domainId, uid, reservation.keyHash);
            if (evidence && this.evidenceMatchesUsage(evidence, reservation.usageId)) {
                const settled = await this.repository.commitRunHold(
                    reservation.usageId,
                    evidence.recordId,
                    now,
                    reservation.holdToken,
                );
                if ((settled?.matchedCount ?? 0) === 0) {
                    await this.restoreSettledRun(domainId, uid, reservation, evidence.recordId, now);
                }
                reservation.closed = true;
                return { released: false, settled: true };
            }
        }
        const released = await this.repository.releaseRunHold(reservation.usageId, now, reservation.holdToken);
        reservation.closed = true;
        return released;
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
