import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { IncomingMessage } from 'node:http';
import { MetricsRegistry, verifyMetricsAuth } from '../../apps/api/src/platform/observability/metrics.ts';
import {
    JUDGE_METRIC,
    JUDGE_MODES,
    JUDGE_PHASES,
    JUDGE_RUNTIMES,
    JudgeMetrics,
    OTHER_LABEL,
    defineJudgeMetrics,
    sanitizeLabel,
} from '../../apps/api/src/platform/observability/judge-metrics.ts';

const FIXED_CLOCK = 1_700_000_000_000;

function makeJudge(metrics: MetricsRegistry) {
    return new JudgeMetrics(metrics, { now: () => FIXED_CLOCK });
}

/** Distinct label sets of one non-histogram family in an exposition body. */
function seriesOf(exposition: string, family: string): string[] {
    const keys = new Set<string>();
    const match = new RegExp(`^${family}(?:\\{([^}]*)\\}|) `);
    for (const line of exposition.split('\n')) {
        const found = match.exec(line);
        if (found) keys.add(found[1] ?? '');
    }
    return [...keys];
}

/** Histogram series are counted from their `_count` line, which carries the base labels. */
function histogramSeriesOf(exposition: string, family: string): string[] {
    return seriesOf(exposition, `${family}_count`);
}

function bareRequest(): IncomingMessage {
    return { headers: {} } as unknown as IncomingMessage;
}

test('judge metrics emit every O2 signal with HELP, TYPE, and exact label pairs', () => {
    const metrics = new MetricsRegistry();
    const judge = makeJudge(metrics);

    judge.observeQueueAge('stdin_stdout', 'python', FIXED_CLOCK - 12_500);
    judge.observePhaseDuration('function', 'java', 'total', 3.5);
    judge.observePhaseDuration('function', 'java', 'compile', 1);
    judge.recordLeaseLost('class_sequence', 'cpp');
    judge.recordLeaseLost('class_sequence', 'cpp');
    judge.setCleanupUnconfirmed('sql_query', 3);
    judge.observeLeaderboardUpdate(0.25);

    const body = metrics.renderPrometheus();

    assert.match(body, new RegExp(`# HELP ${JUDGE_METRIC.QUEUE_AGE} `));
    assert.ok(body.includes(`# TYPE ${JUDGE_METRIC.QUEUE_AGE} gauge`));
    assert.ok(body.includes(`# TYPE ${JUDGE_METRIC.PHASE_DURATION} histogram`));
    assert.ok(body.includes(`# TYPE ${JUDGE_METRIC.LEASE_LOST} counter`));
    assert.ok(body.includes(`# TYPE ${JUDGE_METRIC.CLEANUP_UNCONFIRMED} gauge`));
    assert.ok(body.includes(`# TYPE ${JUDGE_METRIC.LEADERBOARD_UPDATE} histogram`));

    // Queue age: gauge, mode+runtime labels, value from the injected clock.
    assert.ok(body.includes(`${JUDGE_METRIC.QUEUE_AGE}{mode="stdin_stdout",runtime="python"} 12.5`));

    // Phase histogram: mode+phase+runtime labels, alphabetically ordered by the registry.
    assert.ok(body.includes(`${JUDGE_METRIC.PHASE_DURATION}_count{mode="function",phase="total",runtime="java"} 1`));
    assert.ok(body.includes(`${JUDGE_METRIC.PHASE_DURATION}_sum{mode="function",phase="total",runtime="java"} 3.5`));
    assert.ok(body.includes(`${JUDGE_METRIC.PHASE_DURATION}_count{mode="function",phase="compile",runtime="java"} 1`));
    assert.ok(body.includes(`${JUDGE_METRIC.PHASE_DURATION}_bucket{le="+Inf",mode="function",phase="total",runtime="java"} 1`));

    // Counter accumulates one series for the exact (mode, runtime) pair.
    assert.ok(body.includes(`${JUDGE_METRIC.LEASE_LOST}{mode="class_sequence",runtime="cpp"} 2`));

    // Cleanup gauge has a single label axis.
    assert.ok(body.includes(`${JUDGE_METRIC.CLEANUP_UNCONFIRMED}{mode="sql_query"} 3`));

    // Leaderboard histogram is unlabelled: bounded to one series by construction.
    assert.ok(body.includes(`${JUDGE_METRIC.LEADERBOARD_UPDATE}_sum 0.25`));
    assert.ok(body.includes(`${JUDGE_METRIC.LEADERBOARD_UPDATE}_count 1`));

    // Non-finite or negative inputs never become samples.
    judge.observePhaseDuration('function', 'java', 'run', -1);
    judge.observePhaseDuration('function', 'java', 'run', Number.NaN);
    judge.observeLeaderboardUpdate(Number.POSITIVE_INFINITY);
    judge.setCleanupUnconfirmed('sql_query', -1);
    const afterInvalid = metrics.renderPrometheus();
    assert.equal(afterInvalid.includes('phase="run"'), false);
    assert.ok(afterInvalid.includes(`${JUDGE_METRIC.LEADERBOARD_UPDATE}_count 1`));
});

test('a family appears only once it can actually emit, so empty is not mistaken for healthy', () => {
    const metrics = new MetricsRegistry();
    const judge = makeJudge(metrics);
    const before = metrics.renderPrometheus();
    for (const family of Object.values(JUDGE_METRIC)) {
        assert.ok(!before.includes(family), `${family} must not appear before any emitter runs`);
    }

    judge.observeLeaderboardUpdate(0.25);
    const after = metrics.renderPrometheus();
    assert.match(after, new RegExp(`# HELP ${JUDGE_METRIC.LEADERBOARD_UPDATE} `));
    assert.ok(after.includes(`# TYPE ${JUDGE_METRIC.LEADERBOARD_UPDATE} histogram`));
    assert.equal(seriesOf(after, `${JUDGE_METRIC.LEADERBOARD_UPDATE}_count`).length, 1, 'exactly one sample exists');
    for (const family of Object.values(JUDGE_METRIC)) {
        if (family === JUDGE_METRIC.LEADERBOARD_UPDATE) continue;
        assert.ok(!after.includes(family), `${family} stays hidden until its own method runs`);
    }
});

test('unknown mode/runtime/phase labels normalise to other and the series count stays bounded', () => {
    assert.equal(sanitizeLabel(JUDGE_MODES, 'stdin_stdout'), 'stdin_stdout');
    assert.equal(sanitizeLabel(JUDGE_MODES, 'not_a_mode'), OTHER_LABEL);
    assert.equal(sanitizeLabel(JUDGE_RUNTIMES, 'postgresql'), 'postgresql');
    assert.equal(sanitizeLabel(JUDGE_RUNTIMES, 'ruby'), OTHER_LABEL);
    assert.equal(sanitizeLabel(JUDGE_PHASES, 'check'), 'check');
    assert.equal(sanitizeLabel(JUDGE_PHASES, 'source'), OTHER_LABEL);
    // Non-string and identity-shaped values are label-free.
    assert.equal(sanitizeLabel(JUDGE_MODES, 42), OTHER_LABEL);
    assert.equal(sanitizeLabel(JUDGE_MODES, null), OTHER_LABEL);
    assert.equal(sanitizeLabel(JUDGE_MODES, '507f1f77bcf86cd799439011'), OTHER_LABEL);

    const metrics = new MetricsRegistry();
    const judge = makeJudge(metrics);
    // Deterministic LCG so the attempt stream is reproducible.
    let seed = 123456789;
    const next = () => {
        seed = (seed * 1103515245 + 12345) % 2147483648;
        return seed;
    };
    const modePool = [...JUDGE_MODES, 'ruby', 'not_a_mode', '507f1f77bcf86cd799439011', 'unknown'];
    const runtimePool = [...JUDGE_RUNTIMES, 'golang', 'mystery-runtime', '', 'other'];
    const phasePool = [...JUDGE_PHASES, 'setup', 'teardown', 'LEAKED_PHASE', ''];

    for (let attempt = 0; attempt < 1000; attempt += 1) {
        const mode = modePool[next() % modePool.length];
        const runtime = runtimePool[next() % runtimePool.length];
        const phase = phasePool[next() % phasePool.length];
        judge.observeQueueAge(mode, runtime, FIXED_CLOCK - (next() % 90) * 1000);
        judge.observePhaseDuration(mode, runtime, phase, (next() % 50) / 10);
        judge.recordLeaseLost(mode, runtime);
        judge.setCleanupUnconfirmed(mode, next() % 5);
        judge.observeLeaderboardUpdate((next() % 60) / 100);
    }

    const body = metrics.renderPrometheus();
    const queueSeries = seriesOf(body, JUDGE_METRIC.QUEUE_AGE);
    const phaseSeries = histogramSeriesOf(body, JUDGE_METRIC.PHASE_DURATION);
    const leaseSeries = seriesOf(body, JUDGE_METRIC.LEASE_LOST);
    const cleanupSeries = seriesOf(body, JUDGE_METRIC.CLEANUP_UNCONFIRMED);
    const leaderboardSeries = histogramSeriesOf(body, JUDGE_METRIC.LEADERBOARD_UPDATE);

    // Bounds: |mode|+1 * |runtime|+1 = 7 * 8 = 56, phases 5 axes -> 7 * 8 * 5 = 280, cleanup 7.
    assert.ok(queueSeries.length <= 56, `queue age had ${queueSeries.length} series`);
    assert.ok(phaseSeries.length <= 280, `phase duration had ${phaseSeries.length} series`);
    assert.ok(leaseSeries.length <= 56, `lease lost had ${leaseSeries.length} series`);
    assert.ok(cleanupSeries.length <= 7, `cleanup unconfirmed had ${cleanupSeries.length} series`);
    assert.equal(leaderboardSeries.length, 1);
    assert.ok(
        queueSeries.length + phaseSeries.length + leaseSeries.length + cleanupSeries.length + leaderboardSeries.length <=
            400,
        '1000 random label attempts must stay inside the bounded series envelope',
    );

    // Only allowlisted values survive; every rejected attempt became `other`.
    for (const key of queueSeries) assert.match(key, /mode="(stdin_stdout|function|class_sequence|sql_query|system_design|design_pattern|other)",runtime="(cpp|python|java|javascript|postgresql|mysql|sysdesign_sim|other)"/);
    for (const key of phaseSeries) assert.match(key, /phase="(compile|run|check|total|other)"/);
});

test('token-like label attempts never reach the exposition', () => {
    const metrics = new MetricsRegistry();
    const judge = makeJudge(metrics);
    const secrets = [
        'eyJhbGciOiJIUzI1NiJ9.secret-token-abc',
        'Bearer metrics-secret-token-0123456789',
        'sk-live-abcdef1234567890',
        'mongodb://admin:pass@localhost:27017/db',
    ];
    for (const secret of secrets) {
        judge.observeQueueAge(secret, secret, FIXED_CLOCK - 1000);
        judge.observePhaseDuration(secret, secret, secret, 1);
        judge.recordLeaseLost(secret, secret);
        judge.setCleanupUnconfirmed(secret, 1);
    }

    const body = metrics.renderPrometheus();
    for (const secret of secrets) assert.equal(body.includes(secret), false, `leaked ${secret}`);
    assert.equal(body.includes('Bearer metrics-secret-token-0123456789'), false);
    assert.equal(body.includes('eyJhbGciOiJIUzI1NiJ9'), false);
    assert.ok(body.includes(`${JUDGE_METRIC.QUEUE_AGE}{mode="other",runtime="other"}`));
    assert.ok(body.includes(`${JUDGE_METRIC.PHASE_DURATION}_count{mode="other",phase="other",runtime="other"} 4`));
    assert.equal(seriesOf(body, JUDGE_METRIC.QUEUE_AGE).length, 1);
});

test('/metrics auth stays fail-closed: no token outside devLocal is a 404, a token is required', () => {
    assert.equal(verifyMetricsAuth(bareRequest(), { devLocal: false }).status, 404);
    assert.equal(verifyMetricsAuth(bareRequest(), { devLocal: false }).allowed, false);
    assert.equal(verifyMetricsAuth(bareRequest(), { devLocal: false, metricsToken: 'x'.repeat(32) }).status, 401);
    assert.equal(verifyMetricsAuth(bareRequest(), { devLocal: true }).status, 200);
});

test('queue age comes from the injected clock, not wall time', async () => {
    const metrics = new MetricsRegistry();
    const judge = makeJudge(metrics);

    judge.observeQueueAge('stdin_stdout', 'python', FIXED_CLOCK - 15_000);
    const first = metrics.renderPrometheus();
    assert.ok(first.includes(`${JUDGE_METRIC.QUEUE_AGE}{mode="stdin_stdout",runtime="python"} 15`));

    // Real time passes; an injected clock keeps the sample byte-identical.
    await new Promise((resolve) => setTimeout(resolve, 25));
    judge.observeQueueAge('stdin_stdout', 'python', FIXED_CLOCK - 15_000);
    const second = metrics.renderPrometheus();
    assert.ok(second.includes(`${JUDGE_METRIC.QUEUE_AGE}{mode="stdin_stdout",runtime="python"} 15`));

    // A future enqueue instant clamps to zero instead of exposing a negative age.
    judge.observeQueueAge('stdin_stdout', 'python', FIXED_CLOCK + 5_000);
    assert.ok(metrics.renderPrometheus().includes(`${JUDGE_METRIC.QUEUE_AGE}{mode="stdin_stdout",runtime="python"} 0`));

    // A non-numeric queue timestamp is ignored, leaving the previous sample intact.
    judge.observeQueueAge('stdin_stdout', 'python', 'not-a-timestamp');
    assert.ok(metrics.renderPrometheus().includes(`${JUDGE_METRIC.QUEUE_AGE}{mode="stdin_stdout",runtime="python"} 0`));
});
test('family selection ignores prototype and unknown names instead of throwing', () => {
    const sink = new MetricsRegistry();
    for (const name of ['__proto__', 'toString', 'constructor', 'nope']) {
        defineJudgeMetrics(sink, [name]);
    }
    assert.ok(!sink.renderPrometheus().includes('codenavi_judge'), 'unknown names define nothing');

    defineJudgeMetrics(sink, [JUDGE_METRIC.QUEUE_AGE]);
    assert.match(sink.renderPrometheus(), new RegExp(`# TYPE ${JUDGE_METRIC.QUEUE_AGE} gauge`));
    assert.ok(!sink.renderPrometheus().includes(JUDGE_METRIC.PHASE_DURATION), 'only the selected family is defined');
});