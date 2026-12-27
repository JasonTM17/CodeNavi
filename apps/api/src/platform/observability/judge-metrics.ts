/**
 * Bounded judge/queue observability signals for roadmap Phase 07 O2.
 *
 * Every label axis is an allowlist copied from the protocol contract (mode, runtime)
 * plus a fixed phase list. A value outside the allowlist — an unknown id, an attempt
 * id, a token, a non-string — normalises to `other`, so cardinality stays a constant
 * and no caller can turn a metric label into a data leak.
 *
 * The sink is declared structurally instead of importing `MetricsRegistry`: the
 * boundary gate counts a type-only import as an edge, and `metrics.ts` already imports
 * this module to register the empty definitions at registry construction, so an
 * import back here would be a cycle. Call sites therefore take either the real
 * registry (which satisfies this shape) or a test double.
 */

export const OTHER_LABEL = 'other';

/** `packages/contracts/schema/protocol-v1.schema.json` `$defs.mode.enum`. */
export const JUDGE_MODES: readonly string[] = Object.freeze([
    'stdin_stdout',
    'function',
    'class_sequence',
    'sql_query',
    'system_design',
    'design_pattern',
]);

/** `packages/contracts/schema/protocol-v1.schema.json` `$defs.runtime.enum`. */
export const JUDGE_RUNTIMES: readonly string[] = Object.freeze([
    'cpp',
    'python',
    'java',
    'javascript',
    'postgresql',
    'mysql',
    'sysdesign_sim',
]);

/** Judge phases a worker can report separately; `total` is the whole attempt. */
export const JUDGE_PHASES: readonly string[] = Object.freeze(['compile', 'run', 'check', 'total']);

export const JUDGE_METRIC = Object.freeze({
    QUEUE_AGE: 'codenavi_judge_queue_age_seconds',
    PHASE_DURATION: 'codenavi_judge_phase_duration_seconds',
    LEASE_LOST: 'codenavi_judge_lease_lost_total',
    CLEANUP_UNCONFIRMED: 'codenavi_judge_cleanup_unconfirmed',
    LEADERBOARD_UPDATE: 'codenavi_leaderboard_update_seconds',
});

const PHASE_DURATION_BUCKETS = [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60] as const;
const LEADERBOARD_UPDATE_BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5] as const;

/** The subset of `MetricsRegistry` these signals write through. */
export interface MetricsSink {
    defineCounter(name: string, help: string): void;
    defineGauge(name: string, help: string): void;
    defineHistogram(name: string, help: string, buckets: readonly number[]): void;
    incCounter(name: string, labels?: Record<string, string>, delta?: number): void;
    setGauge(name: string, value: number, labels?: Record<string, string>): void;
    observeHistogram(name: string, value: number, labels?: Record<string, string>): void;
}

/**
 * Declares judge signal families. Idempotent, and callable for a single family
 * so a family only appears in `/metrics` once something can actually emit it.
 */
const FAMILY_DEFINITIONS: Record<string, (sink: MetricsSink) => void> = Object.freeze({
    [JUDGE_METRIC.QUEUE_AGE]: (sink) => sink.defineGauge(
        JUDGE_METRIC.QUEUE_AGE,
        'Seconds a judge task waited in the queue before a worker claimed it, grouped by mode and runtime.',
    ),
    [JUDGE_METRIC.PHASE_DURATION]: (sink) => sink.defineHistogram(
        JUDGE_METRIC.PHASE_DURATION,
        'Judge phase duration in seconds grouped by mode, runtime, and phase.',
        PHASE_DURATION_BUCKETS,
    ),
    [JUDGE_METRIC.LEASE_LOST]: (sink) => sink.defineCounter(
        JUDGE_METRIC.LEASE_LOST,
        'Judge lease renewals that could not be confirmed, grouped by mode and runtime.',
    ),
    [JUDGE_METRIC.CLEANUP_UNCONFIRMED]: (sink) => sink.defineGauge(
        JUDGE_METRIC.CLEANUP_UNCONFIRMED,
        'Records whose sandbox cleanup is still unconfirmed, grouped by mode.',
    ),
    [JUDGE_METRIC.LEADERBOARD_UPDATE]: (sink) => sink.defineHistogram(
        JUDGE_METRIC.LEADERBOARD_UPDATE,
        'Leaderboard request duration in seconds, including its projection read.',
        LEADERBOARD_UPDATE_BUCKETS,
    ),
});

export function defineJudgeMetrics(sink: MetricsSink, families: readonly string[] = Object.keys(FAMILY_DEFINITIONS)): void {
    for (const family of families) {
        // `hasOwn` keeps prototype names (`__proto__`, `toString`) from resolving to
        // an object member and calling something that is not a definition.
        if (!Object.hasOwn(FAMILY_DEFINITIONS, family)) continue;
        FAMILY_DEFINITIONS[family](sink);
    }
}

/** Map an arbitrary caller value onto its allowlist or the bounded `other` label. */
export function sanitizeLabel(allowed: readonly string[], value: unknown): string {
    return typeof value === 'string' && allowed.includes(value) ? value : OTHER_LABEL;
}

export interface JudgeMetricsOptions {
    /** Injected clock; production passes `Date.now`, tests pass a fixed instant. */
    now?: () => number;
}

/**
 * Emission points for the O2 signals. Every method validates its numeric input and
 * resolves its own labels, so a call site can never widen cardinality or observe a
 * negative/finite-check failure into the registry.
 */
export class JudgeMetrics {
    private readonly sink: MetricsSink;
    private readonly now: () => number;

    constructor(sink: MetricsSink, options: JudgeMetricsOptions = {}) {
        this.sink = sink;
        this.now = options.now ?? (() => Date.now());
        // Families are defined on first write, not at construction: until an emitter
        // really runs, `/metrics` must not show an empty family that looks healthy.
    }

    private defineFamily(family: string): void {
        FAMILY_DEFINITIONS[family]?.(this.sink);
    }

    /** Queue age is derived from the injected clock and the task's enqueue instant, never from wall time. */
    observeQueueAge(mode: unknown, runtime: unknown, enqueuedAtMs: unknown): void {
        if (typeof enqueuedAtMs !== 'number' || !Number.isFinite(enqueuedAtMs)) return;
        const reference = this.now();
        if (!Number.isFinite(reference)) return;
        const ageSeconds = Math.max(0, (reference - enqueuedAtMs) / 1000);
        this.defineFamily(JUDGE_METRIC.QUEUE_AGE);
        this.sink.setGauge(JUDGE_METRIC.QUEUE_AGE, ageSeconds, {
            mode: sanitizeLabel(JUDGE_MODES, mode),
            runtime: sanitizeLabel(JUDGE_RUNTIMES, runtime),
        });
    }

    observePhaseDuration(mode: unknown, runtime: unknown, phase: unknown, seconds: unknown): void {
        if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) return;
        this.defineFamily(JUDGE_METRIC.PHASE_DURATION);
        this.sink.observeHistogram(JUDGE_METRIC.PHASE_DURATION, seconds, {
            mode: sanitizeLabel(JUDGE_MODES, mode),
            runtime: sanitizeLabel(JUDGE_RUNTIMES, runtime),
            phase: sanitizeLabel(JUDGE_PHASES, phase),
        });
    }

    recordLeaseLost(mode: unknown, runtime: unknown, delta = 1): void {
        if (!Number.isFinite(delta) || delta <= 0) return;
        this.defineFamily(JUDGE_METRIC.LEASE_LOST);
        this.sink.incCounter(
            JUDGE_METRIC.LEASE_LOST,
            {
                mode: sanitizeLabel(JUDGE_MODES, mode),
                runtime: sanitizeLabel(JUDGE_RUNTIMES, runtime),
            },
            delta,
        );
    }

    setCleanupUnconfirmed(mode: unknown, count: unknown): void {
        if (typeof count !== 'number' || !Number.isFinite(count) || count < 0) return;
        this.defineFamily(JUDGE_METRIC.CLEANUP_UNCONFIRMED);
        this.sink.setGauge(JUDGE_METRIC.CLEANUP_UNCONFIRMED, count, { mode: sanitizeLabel(JUDGE_MODES, mode) });
    }

    observeLeaderboardUpdate(seconds: unknown): void {
        if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) return;
        this.defineFamily(JUDGE_METRIC.LEADERBOARD_UPDATE);
        this.sink.observeHistogram(JUDGE_METRIC.LEADERBOARD_UPDATE, seconds);
    }
}
