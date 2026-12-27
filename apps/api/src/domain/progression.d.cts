/**
 * Static contract for `progression.cjs`, the campaign projection rules: streak keys,
 * week windows, star awards and caps, world unlocking, title ranks, weekly points and
 * the map position (see ADR 0014).
 *
 * Date overloads: a real `Date` cannot produce the `null` that an unparseable value
 * does, so callers that already hold an instant keep a non-null result while dynamic
 * record fields stay nullable.
 *
 * Keep the member list identical to `progression.cjs`; `tests/api/domain-contract.test.ts`
 * fails when the two drift apart.
 */

declare const progressionRules: {
    TIMEZONE: string;
    WORLD_UNLOCK_RATIO: number;
    SOLUTION_HINT_TIER: 'solution';
    SOLUTION_TIER_STAR_CAP: number;
    TITLE_RANKS: ReadonlyArray<{ id: string; minStars: number }>;
    WORLD_BADGE_TIERS: ReadonlyArray<{ id: string; ratio: number }>;

    dayKeyOf(value: Date): string;
    dayKeyOf(value: unknown): string | null;
    weekKeyOf(value: Date): string;
    weekKeyOf(value: unknown): string | null;
    weekWindowOf(value: Date): { weekKey: string; start: Date; end: Date };
    weekWindowOf(value: unknown): { weekKey: string | null; start: Date; end: Date } | null;

    effectiveStars(engineStars: unknown, hintTiers?: readonly string[]): number;
    effectiveStarsFor(campaign: unknown, engineStars: unknown, hintTiers?: readonly string[]): number;
    solutionHintStarCapOf(campaign: unknown): number;
    worldUnlockRatioOf(campaign: unknown): number;
    dailyRunQuotaOf(campaign: unknown): number;

    titleRankOf(totalStars: number): { id: string; minStars: number };
    rankProgressOf(totalStars: number): {
        rankId: string;
        currentMinStars: number;
        nextRankId: string | null;
        nextRankMinStars: number | null;
        starsToNextRank: number;
    };

    perWorldTotals(
        campaign: any,
        bestStarsByLevel: any,
    ): Record<string, { earned: number; possible: number; cleared: number; levels: number }>;
    worldUnlocked(campaign: any, totals: any, worldId: string, previouslyUnlocked?: readonly string[]): boolean;
    bestStarsAsOf(records: unknown, hintRows: unknown, at: unknown): Record<string, any>;
    unlockedWorldIds(campaign: any, records: unknown, hintRows: unknown, now?: unknown): string[];

    bossAndTopicStats(campaign: any, bestStarsByLevel: any): any;
    badgesOf(campaign: any, totals: any, stats?: any): any;
    weeklyPointsOf(records: unknown, now?: unknown): number;
    weeklyBoardOf(records: unknown, now?: unknown, options?: any): any;
    mapPosition(
        campaign: any,
        bestStarsByLevel: any,
    ): { levelId: any; worldId?: string; chapterId?: string; last?: boolean };
};

export = progressionRules;
