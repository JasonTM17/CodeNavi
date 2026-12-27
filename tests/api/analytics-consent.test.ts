import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
    ANALYTICS_EVENTS,
    AnalyticsConsent,
    CAPTURE_CLASSES,
    EVENT_FIELDS,
    OUTCOME_CLASSES,
    RECORD_FIELDS,
    analyticsRateWindow,
    hashProblemId,
} from '../../apps/api/src/platform/analytics/consent.ts';
import { createNoopLogger, MetricsRegistry } from '../../apps/api/src/platform/observability/index.ts';
import { JudgeMetrics } from '../../apps/api/src/platform/observability/judge-metrics.ts';
import { createTelemetryMiddleware } from '../../apps/api/src/transport/middleware/index.ts';
import type { HttpRequestState } from '../../apps/api/src/transport/types.ts';

const DAY_MS = 86_400_000;
const START = 1_700_000_000_000;
const SALT_A = 'salt-a-canary-0123456789';
const SALT_B = 'salt-b-canary-0123456789';

/** Fixture ids double as the "simple lookup" set for the hash test. */
const FIXTURE_IDS = [
    'algo-two-sum-raw-0001',
    'algo-array-window-raw-0002',
    'sql-join-order-raw-0003',
    'sysdesign-cache-raw-0004',
    'pattern-observer-raw-0005',
    'algo-graph-bfs-raw-0006',
    'sql-null-filter-raw-0007',
    'sysdesign-queue-raw-0008',
];

const APPROVED_PURPOSES = ['learning_journey', 'retention'];

function makeConsent(
    overrides: Partial<{ purposes: string[]; retentionDays: number; approved: boolean; userOptOut: boolean; windowDays: number }> = {},
    clock = { ms: START },
    salt = SALT_A,
) {
    const consent = new AnalyticsConsent(
        {
            approved: true,
            purposes: APPROVED_PURPOSES,
            retentionDays: 30,
            userOptOut: false,
            windowDays: 7,
            ...overrides,
        },
        { salt, now: () => clock.ms },
    );
    return { consent, clock };
}

function rejectionReason(decision: ReturnType<AnalyticsConsent['emit']>): string | undefined {
    return decision.accepted ? undefined : decision.reason;
}

function assertAllowlistedRecord(record: object): void {
    for (const key of Object.keys(record)) {
        assert.ok(
            (RECORD_FIELDS as readonly string[]).includes(key),
            `record field ${key} is outside the analytics allowlist`,
        );
    }
}

function sourceFiles(directory: string): string[] {
    if (!existsSync(directory)) return [];
    return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
        const path = resolve(directory, entry.name);
        if (entry.isDirectory()) return sourceFiles(path);
        return /\.(?:ts|js|mjs|cjs)$/.test(entry.name) ? [path] : [];
    });
}

function mockRes() {
    const emitter = new EventEmitter();
    return Object.assign(emitter, {
        statusCode: 200,
        setHeader() {},
        end() {
            this.emit('finish');
            return this;
        },
    });
}

function makeEdgeState(pathname: string, method = 'GET'): { state: HttpRequestState; res: ReturnType<typeof mockRes> } {
    const res = mockRes();
    const url = new URL(`http://127.0.0.1:8888${pathname}`);
    const state = {
        req: { url: pathname, method, headers: {} },
        res,
        method,
        requestId: 'req-analytics-1',
        startedNs: process.hrtime.bigint(),
        routeTemplate: url.pathname,
        url,
        pathname: url.pathname,
    } as unknown as HttpRequestState;
    return { state, res };
}

test('the consent matrix refuses each unmet gate with its exact reason code', () => {
    const payload = { event: 'view_problem', problemId: FIXTURE_IDS[0], sessionPseudoId: 'psess-ae-0001' };

    const { consent: unapproved } = makeConsent({ approved: false });
    assert.equal(rejectionReason(unapproved.emit(payload)), 'not-approved');
    assert.equal(unapproved.size(), 0);

    const { consent: optedOut } = makeConsent({ userOptOut: true });
    assert.equal(rejectionReason(optedOut.emit(payload)), 'user-opted-out');
    assert.equal(optedOut.size(), 0);

    const { consent: noRetention } = makeConsent({ retentionDays: 0 });
    assert.equal(rejectionReason(noRetention.emit(payload)), 'retention-not-set');
    assert.equal(noRetention.size(), 0);

    const { consent: wrongPurpose } = makeConsent({ purposes: ['retention'] });
    assert.equal(rejectionReason(wrongPurpose.emit(payload)), 'purpose-not-approved');
    assert.equal(wrongPurpose.size(), 0);

    // The retention purpose alone does not cover the journey events, and vice versa.
    const { consent: retentionOnly } = makeConsent({ purposes: ['retention'] });
    assert.equal(
        rejectionReason(retentionOnly.emit({ event: 'returned_to_learn', sessionPseudoId: 'psess-ae-0001' })),
        undefined,
    );
    assert.equal(retentionOnly.size(), 1);

    const { consent: malformedRetention } = makeConsent({ retentionDays: Number.NaN });
    assert.equal(rejectionReason(malformedRetention.emit(payload)), 'retention-not-set');

    const { consent: gate } = makeConsent();
    assert.equal(rejectionReason(gate.emit({ event: 'telemetry_dump' })), 'unknown-event');
    assert.equal(rejectionReason(gate.emit({ email: 'learner@example.test' })), 'invalid-payload');
    assert.equal(rejectionReason(gate.emit({ event: 42 })), 'invalid-payload');
    assert.equal(gate.size(), 0);

    // All four gates open: one accepted record, and the clock is server-injected.
    const accepted = gate.emit({ ...payload, occurredAt: 0 });
    assert.equal(accepted.accepted, true);
    if (!accepted.accepted) throw new Error('unreachable');
    assert.equal(accepted.record.occurredAt, new Date(START).toISOString());
    assertAllowlistedRecord(accepted.record);
    assert.equal(gate.size(), 1);
});

test('redaction refuses PII keys, hashes the problem id per salt, and drops unbounded values', () => {
    const canaries = {
        source: 'CANARY-SOURCE-not-for-events',
        code: 'CANARY-CODE-not-for-events',
        input: 'CANARY-INPUT-not-for-events',
        output: 'CANARY-OUTPUT-not-for-events',
        email: 'learner.canary@example.test',
        userId: 'CANARY-USERID-not-for-events',
        uid: 'CANARY-UID-not-for-events',
        ip: '203.0.113.77',
        token: 'CANARY-TOKEN-not-for-events',
    };

    const { consent } = makeConsent();
    for (const [key, value] of Object.entries(canaries)) {
        const decision = consent.emit({ event: 'view_problem', sessionPseudoId: 'psess-ae-0001', [key]: value });
        assert.equal(rejectionReason(decision), 'invalid-payload', `payload key ${key} must be refused`);
    }
    assert.equal(consent.size(), 0);

    // A caller-supplied hash would bypass the salt, so it is refused as well.
    assert.equal(
        rejectionReason(
            consent.emit({
                event: 'view_problem',
                problemId: FIXTURE_IDS[0],
                problemIdHash: 'ph:self-made-hash',
                sessionPseudoId: 'psess-ae-0001',
            }),
        ),
        'invalid-payload',
    );

    const rawId = FIXTURE_IDS[3];
    const decision = consent.emit({
        event: 'problem_solved',
        problemId: rawId,
        sessionPseudoId: 'psess-ae-0001',
        runtime: 'python',
        mode: 'stdin_stdout',
        outcomeClass: 'accepted',
        durationBucket: 'lt_1m',
        deviceClass: 'desktop',
        pillar: 'algorithm',
    });
    assert.equal(decision.accepted, true);
    if (!decision.accepted) throw new Error('unreachable');
    assertAllowlistedRecord(decision.record);
    assert.equal(Object.prototype.hasOwnProperty.call(decision.record, 'problemId'), false);
    assert.match(String(decision.record.problemIdHash), /^ph:[0-9a-f]{32}$/);

    const stored = JSON.stringify(consent.snapshot());
    for (const value of Object.values(canaries)) {
        assert.equal(stored.includes(value), false, `refused value ${value} must never reach a record`);
    }
    assert.equal(stored.includes(rawId), false, 'the raw problem id must never reach a record');

    // Salt is caller-supplied: the same id hashes differently under another salt.
    const { consent: otherSalt } = makeConsent({}, { ms: START }, SALT_B);
    const other = otherSalt.emit({
        event: 'view_problem',
        problemId: rawId,
        sessionPseudoId: 'psess-ae-0001',
    });
    assert.equal(other.accepted, true);
    if (!other.accepted) throw new Error('unreachable');
    assert.notEqual(other.record.problemIdHash, decision.record.problemIdHash);

    // Not reversible by a simple lookup over the fixture set: the emitted hash
    // matches exactly one fixture id, and no record carries the plain id.
    const emittedHash = String(decision.record.problemIdHash);
    const matches = FIXTURE_IDS.filter((id) => hashProblemId(id, SALT_A) === emittedHash);
    assert.deepEqual(matches, [rawId]);
    assert.equal(emittedHash.includes(rawId), false);
    for (const id of FIXTURE_IDS) {
        assert.notEqual(hashProblemId(id, SALT_A), id, 'a hash never equals its plain input');
    }

    // Token-like strings reach only bounded dims, where they collapse to `other`,
    // and an off-list pillar never survives verbatim.
    const dims = consent.emit({
        event: 'view_problem',
        problemId: rawId,
        sessionPseudoId: 'psess-ae-0002',
        pillar: canaries.token,
        deviceClass: 'watch',
    });
    assert.equal(dims.accepted, true);
    if (!dims.accepted) throw new Error('unreachable');
    assert.equal(dims.record.pillar, 'other');
    assert.equal(dims.record.deviceClass, 'other');
    const afterDims = JSON.stringify(consent.snapshot());
    assert.equal(afterDims.includes(canaries.token), false);

    // A pseudo id that carries an identity is refused instead of stored.
    assert.equal(
        rejectionReason(consent.emit({ event: 'view_problem', sessionPseudoId: 'learner.canary@example.test' })),
        'invalid-payload',
    );
    assert.equal(
        rejectionReason(consent.emit({ event: 'view_problem', sessionPseudoId: 'u_123' })),
        'invalid-payload',
    );
    assert.ok(CAPTURE_CLASSES.includes('other'));
    assert.ok(OUTCOME_CLASSES.includes('accepted'));
});

test('denominators keep "judging service alive" separate from "problem solved"', () => {
    const { consent, clock } = makeConsent();
    for (const id of [FIXTURE_IDS[0], FIXTURE_IDS[1], FIXTURE_IDS[2]]) {
        const decision = consent.emit({
            event: 'submit_accepted',
            problemId: id,
            sessionPseudoId: 'psess-ae-0001',
            runtime: 'python',
            mode: 'stdin_stdout',
            outcomeClass: 'accepted',
        });
        assert.equal(decision.accepted, true);
    }
    // Three accepted receipts, zero solved problems.
    const receiptsOnly = analyticsRateWindow(consent.snapshot(), { nowMs: clock.ms, windowDays: 7 });
    assert.equal(receiptsOnly.serviceAlive, 3);
    assert.equal(receiptsOnly.acceptedSubmissions, 3);
    assert.equal(receiptsOnly.solved, 0, 'submit_accepted is never counted as solved');
    assert.equal(receiptsOnly.solveRate, 0);

    const solvedDecision = consent.emit({
        event: 'problem_solved',
        problemId: FIXTURE_IDS[0],
        sessionPseudoId: 'psess-ae-0001',
        runtime: 'python',
        mode: 'stdin_stdout',
        outcomeClass: 'accepted',
    });
    assert.equal(solvedDecision.accepted, true);
    // A solved event on another problem with a failing outcome is not a solve.
    assert.equal(
        consent.emit({
            event: 'problem_solved',
            problemId: FIXTURE_IDS[1],
            sessionPseudoId: 'psess-ae-0001',
            outcomeClass: 'wrong_answer',
        }).accepted,
        true,
    );

    const window = analyticsRateWindow(consent.snapshot(), { nowMs: clock.ms, windowDays: 7 });
    assert.equal(window.serviceAlive, 3);
    assert.equal(window.solved, 1);
    assert.equal(window.solveRate, 1 / 3);
    assert.equal(window.windowDays, 7);

    // Records older than the window leave both denominators.
    const later = analyticsRateWindow(consent.snapshot(), { nowMs: clock.ms + 8 * DAY_MS, windowDays: 7 });
    assert.equal(later.serviceAlive, 0);
    assert.equal(later.solved, 0);
});

test('dedupe counts a one-per-window event once, even across a device switch', () => {
    const { consent, clock } = makeConsent();
    const payload = {
        event: 'first_run_complete',
        problemId: FIXTURE_IDS[4],
        sessionPseudoId: 'psess-ae-0001',
        runtime: 'javascript',
        mode: 'stdin_stdout',
        outcomeClass: 'accepted',
        durationBucket: 'lt_1m',
        deviceClass: 'desktop',
    };

    assert.equal(consent.emit(payload).accepted, true);
    clock.ms += DAY_MS;
    assert.equal(rejectionReason(consent.emit(payload)), 'duplicate-within-window');
    clock.ms += DAY_MS;
    assert.equal(
        rejectionReason(consent.emit({ ...payload, deviceClass: 'phone' })),
        'duplicate-within-window',
        'a device-class switch must not double count the same pseudo session',
    );
    assert.equal(consent.size(), 1);

    // Outside the window the same event is a new record.
    clock.ms += 6 * DAY_MS;
    assert.equal(consent.emit({ ...payload, deviceClass: 'phone' }).accepted, true);
    assert.equal(consent.size(), 2);

    // Other deduped events are independent, and a non-deduped event repeats freely.
    assert.equal(
        consent.emit({ event: 'submit_accepted', problemId: FIXTURE_IDS[4], sessionPseudoId: 'psess-ae-0001' }).accepted,
        true,
    );
    assert.equal(
        consent.emit({ event: 'view_problem', problemId: FIXTURE_IDS[4], sessionPseudoId: 'psess-ae-0001' }).accepted,
        true,
    );
    assert.equal(consent.emit({ event: 'view_problem', sessionPseudoId: 'psess-ae-0001' }).accepted, true);
    assert.equal(consent.size(), 5);

    // A one-per-window event with no pseudo session cannot be counted once, so it is refused.
    const anonymous = makeConsent();
    assert.equal(
        rejectionReason(anonymous.consent.emit({ event: 'problem_solved', problemId: FIXTURE_IDS[0] })),
        'invalid-payload',
    );
});

test('purge applies the exact retention boundary and deletes one pseudo session idempotently', () => {
    const { consent, clock } = makeConsent({ retentionDays: 30 });
    clock.ms = START - 31 * DAY_MS;
    assert.equal(consent.emit({ event: 'view_problem', problemId: FIXTURE_IDS[0], sessionPseudoId: 'psess-ae-0001' }).accepted, true);
    clock.ms = START - 30 * DAY_MS;
    assert.equal(consent.emit({ event: 'view_problem', problemId: FIXTURE_IDS[1], sessionPseudoId: 'psess-ae-0001' }).accepted, true);
    clock.ms = START;
    assert.equal(consent.emit({ event: 'view_problem', problemId: FIXTURE_IDS[2], sessionPseudoId: 'psess-ae-0002' }).accepted, true);
    assert.equal(consent.emit({ event: 'view_problem', problemId: FIXTURE_IDS[3], sessionPseudoId: 'psess-ae-0002' }).accepted, true);
    assert.equal(consent.size(), 4);

    // Exactly `retentionDays` old is still inside retention; one day older is past it.
    assert.equal(consent.purgeBefore(START), 1);
    assert.equal(consent.size(), 3);
    assert.equal(consent.purgeBefore(START), 0, 'a second purge of the same instant removes nothing');
    assert.equal(consent.purgeBefore(START + 1), 1);
    assert.equal(consent.size(), 2);

    assert.equal(consent.purgeUser('psess-ae-0002'), 2);
    assert.equal(consent.purgeUser('psess-ae-0002'), 0, 'an idempotent user purge removes nothing the second time');
    assert.equal(consent.size(), 0);

    // A session purge also clears its dedupe reservation, so it can be recorded again.
    const { consent: replay } = makeConsent();
    const payload = { event: 'first_run_complete', problemId: FIXTURE_IDS[5], sessionPseudoId: 'psess-ae-0003' };
    assert.equal(replay.emit(payload).accepted, true);
    assert.equal(replay.purgeUser('psess-ae-0003'), 1);
    assert.equal(replay.emit(payload).accepted, true);
});

test('analytics stays out of judging and submission, and metrics carry no id-bearing label', () => {
    const apiRoot = resolve(import.meta.dirname, '../../apps/api/src');
    for (const context of ['judging', 'submission', 'leaderboard', 'catalog']) {
        for (const file of sourceFiles(resolve(apiRoot, 'contexts', context))) {
            const source = readFileSync(file, 'utf8');
            assert.doesNotMatch(
                source,
                /platform\/analytics|analytics\/consent/,
                `${file} must not import product analytics: telemetry is not a grading source`,
            );
        }
    }
    // The gate must be reachable from a production entrypoint, otherwise it is dead code.
    const telemetry = readFileSync(resolve(apiRoot, 'transport/middleware/telemetry.ts'), 'utf8');
    assert.match(telemetry, /from '\.\.\/\.\.\/platform\/analytics\/consent\.ts'/);
    assert.match(telemetry, /createTelemetryAnalyticsHandle\(deps\.analytics\)/);

    const metrics = new MetricsRegistry();
    const judge = new JudgeMetrics(metrics);
    metrics.incCounter('codenavi_http_requests_total', { method: 'GET', route: '/healthz', status: '200' });
    metrics.incCounter('codenavi_http_errors_total', { route: '/healthz', status: '500', code: 'OTHER' });
    metrics.incCounter('codenavi_submission_admissions_total', { outcome: 'admitted', purpose: 'submit' });
    metrics.observeHistogram('codenavi_submission_admission_lock_wait_seconds', 0.01, { tier: 'user' });
    metrics.incCounter('codenavi_submission_verdicts_total', { mode: 'stdin_stdout', purpose: 'submit', verdict: 'AC' });
    judge.observeQueueAge('stdin_stdout', 'python', START);
    judge.observePhaseDuration('stdin_stdout', 'python', 'total', 1);
    judge.recordLeaseLost('function', 'java');
    judge.setCleanupUnconfirmed('sql_query', 1);
    judge.observeLeaderboardUpdate(0.1);

    const exposition = metrics.renderPrometheus();
    const allowedLabels = new Set([
        'method',
        'route',
        'status',
        'code',
        'outcome',
        'purpose',
        'tier',
        'mode',
        'runtime',
        'phase',
        'verdict',
        'le',
    ]);
    const labelNames = new Set<string>();
    for (const line of exposition.split('\n')) {
        for (const match of line.matchAll(/\{([^}]*)\}/g)) {
            for (const pair of match[1].split(',')) {
                const name = pair.split('=')[0].trim();
                if (name) labelNames.add(name);
            }
        }
    }
    assert.ok(labelNames.size > 0, 'the labelling check must observe real series');
    for (const name of labelNames) {
        assert.ok(allowedLabels.has(name), `metrics label ${name} is not in the bounded allowlist`);
    }
    assert.doesNotMatch(exposition, /(?:uid|pid|rid|sid|session|problem|email|ip|token|hash)="/);
});

test('telemetry middleware wires the gate with a default-OFF switch and unchanged metrics', async () => {
    const baseDeps = {
        metrics: new MetricsRegistry(),
        logger: createNoopLogger(),
        isDraining: () => false,
        onRequestStart: () => 1,
        onRequestEnd: () => 0,
        onDrainedIdle: () => {},
    };

    const off = createTelemetryMiddleware(baseDeps);
    assert.equal(off.analytics.enabled, false, 'no analytics option means no collection');
    const refused = off.analytics.emit({
        event: 'view_problem',
        problemId: FIXTURE_IDS[0],
        sessionPseudoId: 'psess-ae-0001',
    });
    assert.equal(rejectionReason(refused), 'not-approved');
    assert.equal(off.analytics.snapshot().length, 0);

    // Existing request telemetry is untouched by the added option.
    const { state } = makeEdgeState('/healthz');
    await off(state, async () => {
        state.res.statusCode = 200;
        state.res.end();
    });
    const exposition = baseDeps.metrics.renderPrometheus();
    assert.match(exposition, /codenavi_http_requests_total\{method="GET",route="\/healthz",status="200"\} 1/);

    // Approved and opted in: the exported hook stores one allowlisted record.
    const clock = { ms: START };
    const on = createTelemetryMiddleware({
        ...baseDeps,
        metrics: new MetricsRegistry(),
        analytics: {
            enabled: true,
            approved: true,
            purposes: APPROVED_PURPOSES,
            retentionDays: 30,
            salt: SALT_A,
            now: () => clock.ms,
        },
    });
    assert.equal(on.analytics.enabled, true);
    const accepted = on.analytics.emit({
        event: 'first_run_complete',
        problemId: FIXTURE_IDS[6],
        sessionPseudoId: 'psess-ae-0001',
        runtime: 'python',
        mode: 'stdin_stdout',
        outcomeClass: 'accepted',
        durationBucket: 'lt_1m',
        deviceClass: 'desktop',
    });
    assert.equal(accepted.accepted, true);
    assert.equal(on.analytics.snapshot().length, 1);
    assertAllowlistedRecord(on.analytics.snapshot()[0]);
    assert.equal(JSON.stringify(on.analytics.snapshot()).includes(FIXTURE_IDS[6]), false);

    // Learner opt-out and the deployment switch both win over approval.
    const optedOut = createTelemetryMiddleware({
        ...baseDeps,
        analytics: { enabled: true, approved: true, purposes: APPROVED_PURPOSES, retentionDays: 30, userOptOut: true },
    });
    assert.equal(optedOut.analytics.enabled, false);
    assert.equal(
        rejectionReason(optedOut.analytics.emit({ event: 'view_problem', sessionPseudoId: 'psess-ae-0001' })),
        'user-opted-out',
    );

    const switchedOff = createTelemetryMiddleware({
        ...baseDeps,
        analytics: { enabled: false, approved: true, purposes: APPROVED_PURPOSES, retentionDays: 30 },
    });
    assert.equal(
        rejectionReason(switchedOff.analytics.emit({ event: 'view_problem', sessionPseudoId: 'psess-ae-0001' })),
        'not-approved',
    );

    assert.deepEqual([...ANALYTICS_EVENTS], [
        'view_problem',
        'edit_start',
        'first_run_complete',
        'submit_accepted',
        'result_viewed',
        'problem_solved',
        'returned_to_learn',
    ]);
    for (const event of ANALYTICS_EVENTS) {
        for (const field of EVENT_FIELDS[event]) {
            assert.ok((RECORD_FIELDS as readonly string[]).includes(field), `${event} may only allowlist ${field}`);
        }
    }
});
