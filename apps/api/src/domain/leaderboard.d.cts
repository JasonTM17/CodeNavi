/**
 * Static contract for `leaderboard.cjs` (see ADR 0014). The row shape is the public
 * practice-standings item, so the service that forwards it to the API cannot invent
 * a field the reducer never produced.
 *
 * Keep the member list identical to `leaderboard.cjs`; `tests/api/domain-contract.test.ts`
 * fails when the two drift apart.
 */

declare const leaderboardRules: {
    computeLeaderboard(records: unknown, profiles: unknown, now?: unknown): {
        generatedAt: Date;
        rows: Array<{
            rank: number;
            uid: number;
            displayName: string | null;
            solved: number;
            submissions: number;
            accepted: number;
            acceptanceRate: number;
            lastActivityAt: Date | null;
        }>;
    };
};

export = leaderboardRules;
