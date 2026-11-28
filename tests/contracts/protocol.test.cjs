const { test } = require('node:test');
const assert = require('node:assert/strict');
const contracts = require('../../packages/contracts/index.cjs');

const submission = {
    problemId: 1,
    revisionId: 'revision-a',
    runtimeId: 'python',
    source: 'print(1)',
    idempotencyKey: 'req-idem-alpha-0001',
};

test('browser request cannot select authority, verdict, limits or private assets', () => {
    for (const field of ['uid', 'domainId', 'verdict', 'limits', 'testdata', 'runtimeCommand', '__proto__']) {
        const input = JSON.parse(JSON.stringify(submission));
        Object.defineProperty(input, field, { value: 'injected', enumerable: true });
        assert.throws(() => contracts.parseSubmissionRequest(input), { code: 'UNEXPECTED_FIELD' });
    }
    assert.deepEqual(contracts.parseSubmissionRequest(submission), submission);
});

test('source size limit uses UTF-8 bytes and custom input stays bounded', () => {
    assert.throws(() => contracts.parseSubmissionRequest({ ...submission, source: 'ễ'.repeat(100000) }));
    assert.throws(() => contracts.parseSubmissionRequest({ ...submission, input: 'x'.repeat(70000) }));
    assert.throws(() => contracts.parseSubmissionRequest({ ...submission, problemId: '1' }));
    assert.throws(() => contracts.parseSubmissionRequest({ ...submission, runtimeId: 'sqlite' }));
});

test('fingerprints are deterministic and distinguish source, null and array order', () => {
    assert.equal(contracts.sha256({ b: 2, a: 1 }), contracts.sha256({ a: 1, b: 2 }));
    assert.notEqual(contracts.sha256({ source: 'a' }), contracts.sha256({ source: 'b' }));
    assert.notEqual(contracts.sha256([1, 2]), contracts.sha256([2, 1]));
    assert.notEqual(contracts.sha256(null), contracts.sha256([]));
    assert.throws(() => contracts.canonicalJson({ x: undefined }));
    assert.throws(() => contracts.canonicalJson([NaN]));
    const x = {};
    x.child = x;
    assert.throws(() => contracts.canonicalJson(x));
});

test('hidden marker cannot escape result allowlist through diagnostics or nested data', () => {
    const marker = 'HIDDEN_ORACLE_CANARY_TEXT';
    for (const purpose of contracts.PURPOSES) {
        const publicValue = contracts.safePublicResult(
            {
                verdict: 'WA',
                passed: 2,
                total: 4,
                stdout: marker,
                error: marker,
                expected: { rows: [[marker]] },
                leaseToken: marker,
            },
            purpose,
        );
        assert.equal(JSON.stringify(publicValue).includes(marker), false);
        assert.deepEqual(publicValue, { verdict: 'WA', passed: 2, total: 4 });
    }
    assert.throws(() => contracts.safePublicResult({ verdict: 'Accepted' }));
});

test('attempt identity requires exact authority and bounded sequence', () => {
    const identity = {
        recordId: 'a'.repeat(24),
        domainId: 'demo',
        attemptId: 'a'.repeat(32),
        generation: 1,
        leaseToken: 't'.repeat(48),
        sequence: 0,
    };
    assert.deepEqual(contracts.validateIdentity(identity), identity);
    for (const field of Object.keys(identity)) {
        const broken = { ...identity };
        delete broken[field];
        assert.throws(() => contracts.validateIdentity(broken));
    }
    assert.throws(() => contracts.validateIdentity({ ...identity, generation: 0 }));
    assert.throws(() => contracts.validateIdentity({ ...identity, sequence: Number.MAX_SAFE_INTEGER + 1 }));
});

test('canonical snapshots preserve signed zero', () => {
    assert.notEqual(contracts.sha256({ value: -0 }), contracts.sha256({ value: 0 }));
    assert.ok(Object.is(JSON.parse(contracts.canonicalJson({ value: -0 })).value, -0));
    assert.ok(Object.is(contracts.parseSubmissionRequest({ ...submission, input: -0 }).input, -0));
});

test('protocol-v1 includes 4-pillar modes and sysdesign_sim runtime while safePublicResult stays strict', () => {
    assert.deepEqual(contracts.EXECUTION_MODES, ['stdin_stdout', 'function', 'class_sequence', 'sql_query', 'system_design', 'design_pattern']);
    assert.deepEqual(contracts.RUNTIMES, ['cpp', 'python', 'java', 'javascript', 'postgresql', 'mysql', 'sysdesign_sim']);
    const sysReq = contracts.parseSubmissionRequest({ ...submission, runtimeId: 'sysdesign_sim', source: '{"nodes":[]}' });
    assert.equal(sysReq.runtimeId, 'sysdesign_sim');
    const stripped = contracts.safePublicResult(
        {
            verdict: 'AC',
            timeMs: 12,
            memoryKiB: 64,
            passed: 5,
            total: 5,
            stars: 3,
            monthlyCostUsd: 120,
            systemDesignPreview: { stars: 3 },
            designPatternPreview: { patternId: 'strategy' },
        },
        'submit',
    );
    assert.deepEqual(stripped, { verdict: 'AC', timeMs: 12, memoryKiB: 64, passed: 5, total: 5 });
});

test('sanitizeSystemDesignPreview enforces exactKeys, timeline <= 120, purpose filtering, and -0.0 preservation', () => {
    const rawRun = {
        stars: 3,
        monthlyCostUsd: -0,
        sloMet: true,
        bottleneckNodeId: 'cache-1',
        summary: { p95LatencyMs: 42.5, droppedRps: -0 },
        waves: [{ waveId: 'wave-public-1', visibility: 'public', passed: true, p95LatencyMs: 30, monthlyCostUsd: -0 }],
        timeline: Array.from({ length: 120 }, (_, tick) => ({
            tick,
            waveId: 'wave-public-1',
            visibility: 'public',
            rps: 100 + tick,
            droppedRps: -0,
        })),
    };
    const sanitizedRun = contracts.sanitizeSystemDesignPreview(rawRun, 'run');
    assert.ok(Object.is(sanitizedRun.monthlyCostUsd, -0));
    assert.ok(Object.is(sanitizedRun.summary.droppedRps, -0));
    assert.ok(Object.is(sanitizedRun.waves[0].monthlyCostUsd, -0));
    assert.ok(Object.is(sanitizedRun.timeline[0].droppedRps, -0));
    assert.equal(sanitizedRun.timeline.length, 120);

    assert.throws(
        () => contracts.sanitizeSystemDesignPreview({ ...rawRun, timeline: Array.from({ length: 121 }, (_, tick) => ({ tick })) }, 'run'),
        { code: 'TIMELINE_LIMIT' },
    );

    assert.throws(() => contracts.sanitizeSystemDesignPreview({ ...rawRun, hiddenSecret: 'LEAK' }, 'run'), { code: 'UNEXPECTED_FIELD' });
    assert.throws(() => contracts.sanitizeSystemDesignPreview({ ...rawRun, summary: { p95LatencyMs: 10, canary: 1 } }, 'run'), { code: 'UNEXPECTED_FIELD' });
    assert.throws(() => contracts.sanitizeSystemDesignPreview({ ...rawRun, timeline: [{ tick: 0, canary: 1 }] }, 'run'), { code: 'UNEXPECTED_FIELD' });

    assert.throws(
        () => contracts.sanitizeSystemDesignPreview({ waves: [{ waveId: 'hidden-1', visibility: 'hidden', passed: false }] }, 'run'),
        { code: 'HIDDEN_DATA_FORBIDDEN' },
    );
    assert.throws(
        () => contracts.sanitizeSystemDesignPreview({ timeline: [{ tick: 0, visibility: 'hidden', rps: 500 }] }, 'run'),
        { code: 'HIDDEN_DATA_FORBIDDEN' },
    );

    const mixedSubmit = contracts.sanitizeSystemDesignPreview(
        {
            stars: 2,
            monthlyCostUsd: 250,
            waves: [
                { waveId: 'pub-1', visibility: 'public', passed: true },
                { waveId: 'hid-1', visibility: 'hidden', passed: false, reasonCode: 'HIDDEN_FAIL' },
            ],
            timeline: [
                { tick: 0, waveId: 'pub-1', visibility: 'public', rps: 100 },
                { tick: 1, waveId: 'hid-1', visibility: 'hidden', rps: 9999 },
            ],
        },
        'submit',
    );
    assert.equal(mixedSubmit.waves.length, 1);
    assert.equal(mixedSubmit.waves[0].waveId, 'pub-1');
    assert.equal(mixedSubmit.timeline.length, 1);
    assert.equal(mixedSubmit.timeline[0].tick, 0);

    const unmarkedSubmit = contracts.sanitizeSystemDesignPreview({ stars: 3, timeline: [{ tick: 0, rps: 100 }] }, 'submit');
    assert.equal(Object.hasOwn(unmarkedSubmit, 'timeline'), false);

    const validated = contracts.sanitizeSystemDesignPreview(rawRun, 'validate');
    assert.equal(Object.hasOwn(validated, 'timeline'), false);
    assert.throws(() => contracts.sanitizeSystemDesignPreview({ stars: 4 }, 'submit'), { code: 'INVALID_INTEGER' });
});

test('sanitizeDesignPatternPreview enforces exactKeys, phaseC visibility, and -0.0 preservation', () => {
    const raw = {
        patternId: 'strategy',
        phases: {
            phaseA: { passed: true, passedCount: 2, totalCount: 2 },
            phaseB: { passed: true, passedCount: 3, totalCount: 3, reasonCode: 'STRUCTURAL_OK' },
            phaseC: { passed: true, passedCount: 4, totalCount: 4, reasonCode: 'OCP_PASSED' },
        },
        structuralChecks: [{ ruleId: 'no-type-switch', kind: 'ast_branch', passed: true, message: 'No concrete switch' }],
        behavioralSummary: { publicPassed: 2, publicTotal: 2, extensionPointsVerified: true },
        metrics: { cyclomaticComplexity: 3, couplingScore: -0, scoreDelta: -0 },
    };
    const submitPreview = contracts.sanitizeDesignPatternPreview(raw, 'submit');
    assert.equal(submitPreview.phases.phaseC.passed, true);
    assert.ok(Object.is(submitPreview.metrics.couplingScore, -0));
    assert.ok(Object.is(submitPreview.metrics.scoreDelta, -0));

    assert.throws(() => contracts.sanitizeDesignPatternPreview(raw, 'run'), { code: 'HIDDEN_DATA_FORBIDDEN' });
    const runRaw = { ...raw, phases: { phaseA: raw.phases.phaseA, phaseB: raw.phases.phaseB } };
    const runPreview = contracts.sanitizeDesignPatternPreview(runRaw, 'run');
    assert.equal(runPreview.phases.phaseB.passed, true);
    assert.equal(Object.hasOwn(runPreview.phases, 'phaseC'), false);

    assert.throws(() => contracts.sanitizeDesignPatternPreview({ ...raw, probeHarness: 'CANARY' }, 'submit'), { code: 'UNEXPECTED_FIELD' });
    assert.throws(
        () =>
            contracts.sanitizeDesignPatternPreview(
                { ...raw, phases: { ...raw.phases, phaseC: { passed: true, testVectors: ['CANARY'] } } },
                'submit',
            ),
        { code: 'UNEXPECTED_FIELD' },
    );
});
