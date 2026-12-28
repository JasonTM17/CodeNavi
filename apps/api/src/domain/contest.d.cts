/**
 * Static contract for `contest.cjs` (see ADR 0014 for why the facade pattern exists).
 * `contestState` returns the closed state set so a comparison against a state the
 * domain never produces is a build error, and the payload validators return the
 * exact shape the repository will store.
 *
 * Keep the member list identical to `contest.cjs`; `tests/api/domain-contract.test.ts`
 * fails when the two drift apart.
 */

declare const contestRules: {
    CONTEST_ID_PATTERN: RegExp;

    validateContestPayload(body: unknown): {
        title: string;
        description: string;
        problemIds: number[];
        startAt: Date;
        endAt: Date;
        freezeAt: Date | null;
        penaltyMinutes: number;
    };
    validateContestId(value: unknown): string;
    /** Answer-only form: the validated text is guaranteed present under `answer`. */
    validateClarificationPayload(body: unknown, answerOnly: true): { answer: string };
    /** Question/announcement form: `body` is present and `kind` is resolved (default `question`). */
    validateClarificationPayload(body: unknown, answerOnly?: false): { body: string; kind: 'question' | 'announcement' };

    contestState(contest: any, now?: unknown): 'archived' | 'upcoming' | 'running' | 'ended';
    projectionCutoff(contest: any, now?: unknown, includeFrozenOut?: boolean): { cutoffAt: Date; frozen: boolean };
    selectVisibleRecords(contest: any, records: unknown, now?: unknown, includeFrozenOut?: boolean): any[];
    computeStandingsFromRecords(contest: any, registrations: unknown, visibleRecords: unknown): any[];
    computeScoreboard(
        contest: any,
        registrations: unknown,
        records: unknown,
        now?: unknown,
        includeFrozenOut?: boolean,
    ): any;
    publicContest(contest: any, options?: any): any;
};

export = contestRules;
