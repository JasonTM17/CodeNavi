import { createHash } from 'node:crypto';

/**
 * O5 · Product analytics consent gate (`plan.md` mục O5, dòng 1485-1487).
 *
 * The roadmap only permits collection once purpose, retention and user choice are
 * approved, so this module is a gate before it is a collector: every `emit()` is
 * answered with a typed decision and a refused call stores nothing.
 *
 * Contract, in the order the gates run:
 *   1. `approved` — the product decision exists;
 *   2. `userOptOut` — the learner said no;
 *   3. `retentionDays` — a retention period was set;
 *   4. event name is one of the seven journey events;
 *   5. the event's purpose is in `purposes`;
 *   6. the payload carries no PII key, and an authoritative hash was not passed in;
 *   7. a repeat of a one-per-window event is suppressed.
 *
 * Redaction is structural: a record can only hold the `RECORD_FIELDS` allowlist,
 * per-event subsets come from `EVENT_FIELDS`, and a problem reference is accepted
 * only as an input to `hashProblemId` (caller-supplied salt) — the raw id is never
 * copied into a record.
 *
 * Dependencies: `node:crypto` only. No app module is imported, so the gate can be
 * lifted out of the monolith together with the store that replaces the in-memory
 * list.
 */

const DAY_MS = 86_400_000;

/** Records kept in memory before the oldest is evicted; the future store owns this policy. */
const MAX_RECORDS = 50_000;

/** Dedupe keys kept before entries older than one window are pruned. */
const MAX_DEDUPE_KEYS = 50_000;

/** A salt shorter than this is refused, not silently weakened. */
const MIN_SALT_LENGTH = 16;

/** Journey events, exactly as named in the roadmap item. */
export const ANALYTICS_EVENTS = [
    'view_problem',
    'edit_start',
    'first_run_complete',
    'submit_accepted',
    'result_viewed',
    'problem_solved',
    'returned_to_learn',
] as const;

export type AnalyticsEventName = (typeof ANALYTICS_EVENTS)[number];

/** Purposes a learner can approve separately. */
export const ANALYTICS_PURPOSES = ['learning_journey', 'retention'] as const;

export type AnalyticsPurpose = (typeof ANALYTICS_PURPOSES)[number];

/** Every field a stored record may ever carry (hard allowlist). */
export const RECORD_FIELDS = [
    'event',
    'occurredAt',
    'pillar',
    'problemIdHash',
    'runtime',
    'mode',
    'outcomeClass',
    'durationBucket',
    'deviceClass',
    'sessionPseudoId',
] as const;

/** Per-event allowlist: a field outside it is dropped, never stored. */
export const EVENT_FIELDS: Record<AnalyticsEventName, readonly string[]> = {
    view_problem: ['pillar', 'problemIdHash', 'deviceClass', 'sessionPseudoId'],
    edit_start: ['pillar', 'problemIdHash', 'runtime', 'mode', 'deviceClass', 'sessionPseudoId'],
    first_run_complete: [
        'pillar',
        'problemIdHash',
        'runtime',
        'mode',
        'outcomeClass',
        'durationBucket',
        'deviceClass',
        'sessionPseudoId',
    ],
    submit_accepted: [
        'pillar',
        'problemIdHash',
        'runtime',
        'mode',
        'outcomeClass',
        'durationBucket',
        'deviceClass',
        'sessionPseudoId',
    ],
    result_viewed: ['pillar', 'problemIdHash', 'outcomeClass', 'durationBucket', 'deviceClass', 'sessionPseudoId'],
    problem_solved: [
        'pillar',
        'problemIdHash',
        'runtime',
        'mode',
        'outcomeClass',
        'durationBucket',
        'deviceClass',
        'sessionPseudoId',
    ],
    returned_to_learn: ['pillar', 'deviceClass', 'sessionPseudoId'],
};

/** Purpose each event needs approved before it may be stored. */
export const EVENT_PURPOSE: Record<AnalyticsEventName, AnalyticsPurpose> = {
    view_problem: 'learning_journey',
    edit_start: 'learning_journey',
    first_run_complete: 'learning_journey',
    submit_accepted: 'learning_journey',
    result_viewed: 'learning_journey',
    problem_solved: 'learning_journey',
    returned_to_learn: 'retention',
};

/** Events counted once per (pseudo session, problem hash, event) inside the window. */
export const DEDUPED_EVENTS = ['first_run_complete', 'submit_accepted', 'problem_solved'] as const;

/**
 * Absolute refusal vocabulary. The first six are the consent/payload gates named by
 * the roadmap; `duplicate-within-window` is a counting rule, not a consent refusal, and
 * is kept separate so a caller can tell "you may not collect" from "you may not replay".
 */
export const ANALYTICS_REJECT_REASONS = [
    'not-approved',
    'purpose-not-approved',
    'user-opted-out',
    'retention-not-set',
    'unknown-event',
    'invalid-payload',
    'duplicate-within-window',
] as const;

export type AnalyticsRejectReason = (typeof ANALYTICS_REJECT_REASONS)[number];

/** Payload keys that are refused outright, whatever the event. */
export const FORBIDDEN_PAYLOAD_KEYS = [
    'source',
    'code',
    'input',
    'output',
    'email',
    'userId',
    'uid',
    'ip',
    'token',
    'password',
    'username',
    'displayName',
    'authorization',
    'cookie',
    'stdin',
    'stdout',
    'answer',
    'rawProblemId',
] as const;

export const CAPTURE_CLASSES = ['desktop', 'tablet', 'phone', 'other'] as const;

export const DURATION_BUCKETS = ['lt_1m', '1_to_5m', '5_to_15m', '15_to_60m', 'gte_60m', 'other'] as const;

/** Lower-case form of `packages/contracts/schema/protocol-v1.schema.json` `$defs.verdict`. */
export const OUTCOME_CLASSES = [
    'accepted',
    'wrong_answer',
    'compile_error',
    'runtime_error',
    'time_limit',
    'memory_limit',
    'output_limit',
    'system_error',
    'other',
] as const;

/** Mirrors `$defs.mode` and `$defs.runtime`; kept local so the gate imports no app module. */
export const ANALYTICS_MODES = [
    'stdin_stdout',
    'function',
    'class_sequence',
    'sql_query',
    'system_design',
    'design_pattern',
    'other',
] as const;

export const ANALYTICS_RUNTIMES = [
    'cpp',
    'python',
    'java',
    'javascript',
    'postgresql',
    'mysql',
    'sysdesign_sim',
    'other',
] as const;

/** Pillars as published in `content/game/campaign.json`. */
export const ANALYTICS_PILLARS = ['algorithm', 'design_pattern', 'sql', 'system_design', 'other'] as const;

const OTHER = 'other';
const EVENT_SET: ReadonlySet<string> = new Set(ANALYTICS_EVENTS);
const DEDUPE_SET: ReadonlySet<string> = new Set(DEDUPED_EVENTS);
const PSEUDO_ID_PATTERN = /^[A-Za-z0-9_-]{6,64}$/;

export interface AnalyticsConsentInput {
    /** Product decision that collection may run at all. */
    approved: boolean;
    /** Approved purposes; an event whose purpose is absent is refused. */
    purposes: readonly string[];
    /** Retention in days; `0` or negative means "not set" and blocks collection. */
    retentionDays: number;
    /** Learner-level refusal; wins over an approved product decision. */
    userOptOut: boolean;
    /** Dedupe window in days. Defaults to the roadmap's 7-day completion window. */
    windowDays?: number;
}

export interface AnalyticsConsentOptions {
    /** Caller-supplied salt for problem-id hashes; required for problem-scoped events. */
    salt?: string;
    /** Injected clock; production passes `Date.now`, tests pass a fixed instant. */
    now?: () => number;
}

/** Caller input. `problemId` is an input reference only and is never stored. */
export interface AnalyticsEventPayload {
    event?: unknown;
    pillar?: unknown;
    problemId?: unknown;
    problemIdHash?: unknown;
    runtime?: unknown;
    mode?: unknown;
    outcomeClass?: unknown;
    durationBucket?: unknown;
    deviceClass?: unknown;
    sessionPseudoId?: unknown;
    occurredAt?: unknown;
}

/** The only shape an accepted event may take. */
export interface AnalyticsRecord {
    event: AnalyticsEventName;
    occurredAt: string;
    pillar?: string;
    problemIdHash?: string;
    runtime?: string;
    mode?: string;
    outcomeClass?: string;
    durationBucket?: string;
    deviceClass?: string;
    sessionPseudoId?: string;
}

export type AnalyticsDecision =
    | { accepted: false; reason: AnalyticsRejectReason }
    | { accepted: true; record: AnalyticsRecord };

/** Salted, truncated SHA-256; a per-salt function, not a reversible encoding. */
export function hashProblemId(problemId: string, salt: string): string {
    const digest = createHash('sha256').update(`${salt}\u0000${problemId}`, 'utf8').digest('hex');
    return `ph:${digest.slice(0, 32)}`;
}

function boundedValue(allowed: readonly string[], value: unknown): string | undefined {
    if (value === undefined || value === null) return undefined;
    if (typeof value === 'string' && allowed.includes(value)) return value;
    // Anything else — a raw id, an email, a token-like string, a number — collapses.
    return OTHER;
}

function toIso(ms: number): string {
    return new Date(ms).toISOString();
}

export class AnalyticsConsent {
    private readonly approved: boolean;
    private readonly purposes: readonly string[];
    private readonly retentionDays: number;
    private readonly userOptOut: boolean;
    private readonly windowDays: number;
    private readonly salt: string | undefined;
    private readonly now: () => number;
    private readonly records: AnalyticsRecord[] = [];
    private dedupeIndex: Map<string, number> = new Map();

    constructor(input: AnalyticsConsentInput, options: AnalyticsConsentOptions = {}) {
        this.approved = input.approved === true;
        this.purposes = [...input.purposes];
        this.retentionDays = Number.isFinite(input.retentionDays) ? input.retentionDays : 0;
        this.userOptOut = input.userOptOut === true;
        const windowDays = input.windowDays;
        this.windowDays = typeof windowDays === 'number' && Number.isFinite(windowDays) && windowDays > 0 ? windowDays : 7;
        this.salt = typeof options.salt === 'string' && options.salt.length >= MIN_SALT_LENGTH ? options.salt : undefined;
        this.now = options.now ?? (() => Date.now());
    }

    /** True when the consent state alone would allow a record to be stored. */
    get collecting(): boolean {
        return this.approved && !this.userOptOut && this.retentionDays > 0;
    }

    get windowDaysValue(): number {
        return this.windowDays;
    }

    get retentionDaysValue(): number {
        return this.retentionDays;
    }

    size(): number {
        return this.records.length;
    }

    /** Copy of every stored record; callers cannot mutate the gate's state. */
    snapshot(): AnalyticsRecord[] {
        return this.records.map((record) => ({ ...record }));
    }

    emit(payload: AnalyticsEventPayload): AnalyticsDecision {
        if (!this.approved) return { accepted: false, reason: 'not-approved' };
        if (this.userOptOut) return { accepted: false, reason: 'user-opted-out' };
        if (!Number.isFinite(this.retentionDays) || this.retentionDays <= 0) {
            return { accepted: false, reason: 'retention-not-set' };
        }
        if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
            return { accepted: false, reason: 'invalid-payload' };
        }
        const event = payload.event;
        if (typeof event !== 'string') return { accepted: false, reason: 'invalid-payload' };
        if (!EVENT_SET.has(event)) return { accepted: false, reason: 'unknown-event' };
        const name = event as AnalyticsEventName;
        if (!this.purposes.includes(EVENT_PURPOSE[name])) {
            return { accepted: false, reason: 'purpose-not-approved' };
        }
        // These keys are forbidden precisely because the event type does not declare
        // them, so the scan reads a raw view of the object; `hasOwnProperty` keeps
        // prototype keys out of the answer.
        const rawPayload = payload as unknown as Record<string, unknown>;
        for (const key of FORBIDDEN_PAYLOAD_KEYS) {
            if (Object.prototype.hasOwnProperty.call(rawPayload, key) && rawPayload[key] !== undefined) {
                return { accepted: false, reason: 'invalid-payload' };
            }
        }
        // The hash is authoritative: a caller may not supply its own, or bypass the salt.
        if (payload.problemIdHash !== undefined) return { accepted: false, reason: 'invalid-payload' };

        const nowMs = this.now();
        if (!Number.isFinite(nowMs)) return { accepted: false, reason: 'invalid-payload' };
        const occurredAt = toIso(nowMs);

        let problemIdHash: string | undefined;
        const problemId = payload.problemId;
        if (problemId !== undefined) {
            if (typeof problemId !== 'string' || !problemId || problemId.length > 128) {
                return { accepted: false, reason: 'invalid-payload' };
            }
            if (!this.salt) return { accepted: false, reason: 'invalid-payload' };
            problemIdHash = hashProblemId(problemId, this.salt);
        }

        let sessionPseudoId: string | undefined;
        if (payload.sessionPseudoId !== undefined) {
            if (typeof payload.sessionPseudoId !== 'string' || !PSEUDO_ID_PATTERN.test(payload.sessionPseudoId)) {
                return { accepted: false, reason: 'invalid-payload' };
            }
            sessionPseudoId = payload.sessionPseudoId;
        }
        // A one-per-window event without a pseudo session cannot be counted once.
        if (DEDUPE_SET.has(name) && !sessionPseudoId) return { accepted: false, reason: 'invalid-payload' };

        const draft: Record<string, string> = { event: name, occurredAt };
        for (const field of EVENT_FIELDS[name]) {
            if (field === 'event' || field === 'occurredAt') continue;
            if (field === 'problemIdHash') {
                if (problemIdHash) draft.problemIdHash = problemIdHash;
                continue;
            }
            if (field === 'sessionPseudoId') {
                if (sessionPseudoId) draft.sessionPseudoId = sessionPseudoId;
                continue;
            }
            const value = boundedValue(ALLOWED_VALUES[field] ?? [], payload[field as keyof AnalyticsEventPayload]);
            if (value !== undefined) draft[field] = value;
        }
        const record = draft as unknown as AnalyticsRecord;

        // Defence in depth: a raw problem id must never surface, even as a substring.
        if (typeof problemId === 'string' && problemId.length >= 6) {
            if (JSON.stringify(record).includes(problemId)) {
                return { accepted: false, reason: 'invalid-payload' };
            }
        }

        if (DEDUPE_SET.has(name)) {
            const key = `${name}|${problemIdHash ?? ''}|${sessionPseudoId ?? ''}`;
            const lastAt = this.dedupeIndex.get(key);
            if (lastAt !== undefined && nowMs - lastAt < this.windowDays * DAY_MS) {
                return { accepted: false, reason: 'duplicate-within-window' };
            }
            this.dedupeIndex.set(key, nowMs);
        }

        this.records.push(record);
        if (this.records.length > MAX_RECORDS) {
            this.records.splice(0, this.records.length - MAX_RECORDS);
            this.pruneDedupe(nowMs);
        }
        return { accepted: true, record: { ...record } };
    }

    /** Drop records older than `nowMs - retentionDays`; returns how many were removed. */
    purgeBefore(nowMs: number): number {
        if (!Number.isFinite(nowMs) || this.retentionDays <= 0) return 0;
        const cutoff = nowMs - this.retentionDays * DAY_MS;
        let removed = 0;
        for (let index = this.records.length - 1; index >= 0; index -= 1) {
            if (Date.parse(this.records[index].occurredAt) < cutoff) {
                this.records.splice(index, 1);
                removed += 1;
            }
        }
        this.pruneDedupe(nowMs);
        return removed;
    }

    /** Remove every record of one pseudo session (opt-out or account deletion). */
    purgeUser(pseudoSessionId: string): number {
        if (typeof pseudoSessionId !== 'string' || !pseudoSessionId) return 0;
        let removed = 0;
        for (let index = this.records.length - 1; index >= 0; index -= 1) {
            if (this.records[index].sessionPseudoId === pseudoSessionId) {
                this.records.splice(index, 1);
                removed += 1;
            }
        }
        if (removed) {
            // A deleted/opted-out session must not be re-suppressed by a stale timestamp.
            for (const key of [...this.dedupeIndex.keys()]) {
                if (key.endsWith(`|${pseudoSessionId}`)) this.dedupeIndex.delete(key);
            }
        }
        return removed;
    }

    private pruneDedupe(nowMs: number): void {
        if (this.dedupeIndex.size < MAX_DEDUPE_KEYS) return;
        const cutoff = nowMs - this.windowDays * DAY_MS;
        for (const [key, at] of [...this.dedupeIndex.entries()]) {
            if (at < cutoff) this.dedupeIndex.delete(key);
        }
    }
}

const ALLOWED_VALUES: Record<string, readonly string[]> = {
    pillar: ANALYTICS_PILLARS,
    runtime: ANALYTICS_RUNTIMES,
    mode: ANALYTICS_MODES,
    outcomeClass: OUTCOME_CLASSES,
    durationBucket: DURATION_BUCKETS,
    deviceClass: CAPTURE_CLASSES,
};

export interface AnalyticsRateWindow {
    /** Window length in days as configured. */
    windowDays: number;
    windowStart: string;
    /** Accepted submit receipts: the judging service answered, nothing was solved. */
    serviceAlive: number;
    /** Alias of `serviceAlive`, named for the roadmap's "Submit được nhận" step. */
    acceptedSubmissions: number;
    /** `problem_solved` records whose outcome is `accepted`. Never a `submit_accepted`. */
    solved: number;
    /** `solved / serviceAlive`, `0` when the service produced no receipt in the window. */
    solveRate: number;
}

const SOLVED_OUTCOME = 'accepted';

/**
 * Window denominators for the roadmap's two separate questions: "did the judging
 * service answer" and "did the learner actually solve it". `submit_accepted` only
 * ever counts toward `serviceAlive`; `solved` needs an explicit `problem_solved`
 * accepted outcome, so a receipt can never be read as a grade.
 */
export function analyticsRateWindow(
    records: readonly AnalyticsRecord[],
    options: { nowMs?: number; windowDays?: number } = {},
): AnalyticsRateWindow {
    const windowDays =
        typeof options.windowDays === 'number' && Number.isFinite(options.windowDays) && options.windowDays > 0
            ? options.windowDays
            : 7;
    const nowMs = typeof options.nowMs === 'number' && Number.isFinite(options.nowMs) ? options.nowMs : Date.now();
    const startMs = nowMs - windowDays * DAY_MS;
    let serviceAlive = 0;
    let solved = 0;
    for (const record of records) {
        const at = Date.parse(record.occurredAt);
        if (!Number.isFinite(at) || at < startMs) continue;
        if (record.event === 'submit_accepted') serviceAlive += 1;
        if (record.event === 'problem_solved' && record.outcomeClass === SOLVED_OUTCOME) solved += 1;
    }
    return {
        windowDays,
        windowStart: toIso(startMs),
        serviceAlive,
        acceptedSubmissions: serviceAlive,
        solved,
        solveRate: serviceAlive > 0 ? solved / serviceAlive : 0,
    };
}
