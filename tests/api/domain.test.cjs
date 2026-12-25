'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const domain = require('../../apps/api/src/domain/validation.cjs');
const { canonicalJson } = require('../../packages/contracts/index.cjs');

function manifest() {
    return {
        contractVersion: 1,
        title: 'Cộng hai số',
        statement: { vi: 'Tính tổng hai số nguyên.', en: 'Add two integers.' },
        mode: 'stdin_stdout',
        runtimes: ['python'],
        difficulty: 'easy',
        tags: ['arithmetic'],
        limits: { cpuMs: 1000, wallMs: 2000, memoryMb: 128, pids: 16, outputBytes: 100000, compileMs: 10000, maxSourceBytes: 10000 },
        algorithm: { version: 1, mode: 'stdin_stdout', comparison: { kind: 'tokens' } },
        samples: [{ input: '2 3', expected: '5', explanation: '2 + 3 = 5' }],
        testcases: [{ id: 'private-1', input: '314 159', expected: '473', hidden: true }],
        starterCode: { python: '# Viết lời giải' },
        referenceSolutions: { python: 'print(sum(map(int,input().split())))' },
        mutantSolutions: { python: ['print(0)'] },
        provenance: { author: 'CodeNavi', license: 'CC-BY-4.0', origin: 'original' },
    };
}
const valid = () => domain.validateManifest(manifest());

test('immutable content digest is canonical and changes when private tests change', () => {
    const m = valid();
    const clone = JSON.parse(canonicalJson(m));
    assert.equal(domain.digest(m), domain.digest(clone));
    clone.testcases[0].expected = '0';
    assert.notEqual(domain.digest(m), domain.digest(clone));
});

test('reject missing reference, mutant, hidden case and unsupported runtime', () => {
    for (const change of [
        (m) => {
            delete m.referenceSolutions.python;
        },
        (m) => {
            m.mutantSolutions.python = [];
        },
        (m) => {
            m.testcases[0].hidden = false;
        },
        (m) => {
            m.runtimes = ['postgresql'];
        },
    ]) {
        const m = manifest();
        change(m);
        assert.throws(() => domain.validateManifest(m));
    }
});

test('manifest cloning and digest retain declared negative zero semantics', () => {
    const m = manifest();
    m.mode = 'function';
    m.algorithm = {
        version: 1,
        mode: 'function',
        invocation: { kind: 'function', functionName: 'identity' },
        parameters: [{ name: 'value', type: 'float64' }],
        returns: 'float64',
        comparison: { kind: 'numeric', absolute: 0, relative: 0, signedZero: 'distinct' },
    };
    m.samples = [{ input: [-0], expected: -0 }];
    m.testcases = [{ id: 'negative-zero', input: [-0], expected: -0, hidden: true }];
    const validated = domain.validateManifest(m);
    assert.ok(Object.is(validated.samples[0].input[0], -0));
    assert.ok(Object.is(validated.testcases[0].expected, -0));
    const changed = structuredClone(validated);
    changed.testcases[0].expected = 0;
    assert.notEqual(domain.digest(validated), domain.digest(changed));
});

test('catalog search treats every regular expression metacharacter as literal text', () => {
    const query = 'a.*(b)[c]$^?+|\\';
    const pattern = new RegExp(domain.literalSearchPattern(query));
    assert.equal(pattern.test(query), true);
    assert.equal(pattern.test('anything'), false);
    assert.equal(new RegExp(domain.literalSearchPattern('(a+)+$')).test('a'.repeat(100)), false);
});

test('reject bad limit and unknown nested algorithm fields', () => {
    const m = manifest();
    m.limits.pids = 100000;
    assert.throws(() => domain.validateManifest(m));
    const n = manifest();
    n.algorithm.hiddenExpected = 'DO_NOT_LEAK';
    assert.throws(() => domain.validateManifest(n));
});

test('public problem uses explicit allowlist and cannot expose private judges', () => {
    const m = valid();
    m.hiddenCanary = 'DO_NOT_LEAK';
    m.referenceSolutions.python = 'DO_NOT_LEAK';
    m.testcases[0].input = 'DO_NOT_LEAK';
    m.testPackageUrl = 'https://private/DO_NOT_LEAK';
    const result = domain.publicProblem({ _id: 'revision', manifest: m }, { docId: 1, data: ['DO_NOT_LEAK'] });
    assert.equal(JSON.stringify(result).includes('DO_NOT_LEAK'), false);
    assert.equal(result.samples[0].expected, '5');
    assert.equal(result.statement.vi, m.statement.vi);
});

test('publicProblem exposes sanitized editorial while stripping hidden canaries, reference solutions and testcases', () => {
    const m = valid();
    m.editorial = { vi: 'Phân tích lời giải.', en: 'Solution analysis.', hidden: 'DO_NOT_LEAK_EDITORIAL' };
    m.hiddenCanary = 'DO_NOT_LEAK';
    m.referenceSolutions.python = 'print("DO_NOT_LEAK")';
    m.testcases[0].input = 'DO_NOT_LEAK';
    const result = domain.publicProblem({ _id: 'revision-editorial', manifest: m }, { docId: 2 }, {});
    assert.deepEqual(result.editorial, { vi: 'Phân tích lời giải.', en: 'Solution analysis.' });
    assert.equal(Object.hasOwn(result.editorial, 'hidden'), false);
    assert.equal(JSON.stringify(result).includes('DO_NOT_LEAK'), false);

    const oversized = valid();
    oversized.editorial = { vi: 'x'.repeat(17 * 1024), en: 'Bounded editorial.' };
    const bounded = domain.publicProblem({ _id: 'revision-editorial-big', manifest: oversized }, { docId: 3 }, {});
    assert.deepEqual(bounded.editorial, { en: 'Bounded editorial.' });
    assert.equal(domain.publicProblem({ _id: 'revision-no-editorial', manifest: valid() }, { docId: 4 }, {}).editorial, null);
});

test('public record redacts lease, private metadata, diagnostic text and source by default', () => {
    const r = {
        _id: 'id',
        pid: 1,
        code: 'DO_NOT_LEAK',
        judgeTexts: ['DO_NOT_LEAK'],
        compilerTexts: ['DO_NOT_LEAK'],
        time: 1,
        memory: 2,
        codenavi: {
            revisionId: 'rev',
            runtimeId: 'python',
            mode: 'function',
            purpose: 'submit',
            lifecycle: 'finished',
            generation: 2,
            sequence: 5,
            verdict: 'WA',
            leaseToken: 'DO_NOT_LEAK',
            hidden: 'DO_NOT_LEAK',
        },
    };
    assert.equal(JSON.stringify(domain.publicRecord(r)).includes('DO_NOT_LEAK'), false);
    assert.equal(domain.publicRecord(r, true).source, 'DO_NOT_LEAK');
});

test('worker result cannot smuggle hidden rows through diagnostics', () => {
    const r = domain.sanitizeResult({
        verdict: 'WA',
        reasonCode: 'private diagnostics',
        timeMs: Infinity,
        memoryKiB: -2,
        stdout: 'DO_NOT_LEAK',
        rawRows: ['DO_NOT_LEAK'],
        publicFeedback: { canary: 'DO_NOT_LEAK' },
    });
    assert.equal(r.reasonCode, 'JUDGE_RESULT');
    assert.equal(r.timeMs, 0);
    assert.equal(r.memoryKiB, 0);
    assert.equal(JSON.stringify(r).includes('DO_NOT_LEAK'), false);
    assert.throws(() => domain.sanitizeResult({ verdict: 'Accepted' }));
});

test('same-origin JSON session CSRF policy rejects ambient cross-site form credentials', () => {
    const request = { host: 'judge.example', headers: { origin: 'https://judge.example', 'content-type': 'application/json' } };
    assert.doesNotThrow(() => domain.assertSameOrigin(request, 'token', 'token'));
    for (const modify of [
        (r) => (r.headers.origin = 'https://attacker.example'),
        (r) => delete r.headers.origin,
        (r) => (r.headers['content-type'] = 'application/x-www-form-urlencoded'),
        (r) => (r.headers['sec-fetch-site'] = 'cross-site'),
    ]) {
        const r = structuredClone(request);
        modify(r);
        assert.throws(() => domain.assertSameOrigin(r, 'token', 'token'));
    }
    assert.throws(() => domain.assertSameOrigin(request, 'token', 'wrong'));
    assert.throws(() => domain.assertSameOrigin(request, null, null));
});

test('stale, duplicate, expired, canceled, wrong-lease attempts cannot finalize', () => {
    const now = new Date('2026-11-27T00:00:00Z');
    const identity = { recordId: 'x', domainId: 'd', attemptId: 'a', generation: 2, leaseToken: 'x'.repeat(32) };
    const state = {
        attemptId: 'a',
        generation: 2,
        leaseHash: domain.tokenHash(identity.leaseToken),
        leaseUntil: new Date(+now + 1000),
        lifecycle: 'running',
        sequence: 5,
    };
    assert.equal(domain.mayFinalize(state, identity, now, 6), true);
    for (const patch of [{ generation: 1 }, { attemptId: 'old' }, { leaseToken: 'bad' }]) {
        assert.equal(domain.mayFinalize(state, { ...identity, ...patch }, now, 6), false);
    }
    assert.equal(domain.mayFinalize(state, identity, now, 5), false);
    assert.equal(domain.mayFinalize(state, identity, new Date(+now + 1001), 6), false);
    assert.equal(domain.mayFinalize({ ...state, lifecycle: 'canceled' }, identity, now, 6), false);
    assert.equal(domain.mayFinalize({ ...state, lifecycle: 'finished' }, identity, now, 6), false);
    const filter = domain.fenceFilter(identity, now, 6);
    assert.equal(filter['codenavi.generation'], 2);
    assert.equal(filter['codenavi.leaseHash'], state.leaseHash);
    assert.equal(filter.domainId, 'd');
});

test('certificate is invalidated by runtime digest, version, capability or content changes', () => {
    const m = valid();
    const revision = { manifest: m, digest: domain.digest(m) };
    const capability = { verified: true, cancellationSafe: true, version: 'v1', runtimeDigest: `sha256:${'a'.repeat(64)}` };
    const capabilities = new Map([['stdin_stdout:python', capability]]);
    revision.certificate = {
        contractVersion: 1,
        manifestDigest: revision.digest,
        runtimes: { python: { referencePassed: true, mutantsRejected: true, executorVersion: 'v1', runtimeDigest: capability.runtimeDigest } },
    };
    assert.equal(domain.certificateValid(revision, capabilities), true);
    capability.version = 'v2';
    assert.equal(domain.certificateValid(revision, capabilities), false);
    capability.version = 'v1';
    capability.verified = false;
    assert.equal(domain.certificateValid(revision, capabilities), false);
    capability.verified = true;
    revision.digest = 'changed';
    assert.equal(domain.certificateValid(revision, capabilities), false);
});

test('archive paths reject traversal, Windows drives, NULs, symlink-like absolute paths', () => {
    for (const p of ['../manifest.json', '/manifest.json', 'a/../../x', 'a\\b', 'C:canary', 'a\0b', 'a//b', './manifest.json']) {
        assert.throws(() => domain.assertImportPath(p));
    }
    assert.equal(domain.assertImportPath('manifest.json'), 'manifest.json');
});

function systemDesignManifest() {
    return {
        contractVersion: 1,
        title: 'Flash Sale Cache Stampede',
        statement: { vi: 'Thiết kế hệ thống chịu tải flash sale.', en: 'Design a flash-sale resilient architecture.' },
        mode: 'system_design',
        runtimes: ['sysdesign_sim'],
        difficulty: 'medium',
        tags: ['caching', 'rate-limiting'],
        limits: { cpuMs: 2000, wallMs: 4000, memoryMb: 256, pids: 16, outputBytes: 100000, compileMs: 1000, maxSourceBytes: 32768 },
        systemDesign: {
            version: 1,
            world: 'world-1-surge',
            worldTitle: 'Traffic Surge Lab',
            scenarioBrief: 'Handle 10k RPS flash sale without cache stampede.',
            sla: { maxP95Ms: 120, maxErrorRate: 0.01, maxMonthlyCostUsd: 500 },
            allowedComponents: ['api_gateway', 'cache', 'db_primary'],
            publicWaves: [{ id: 'wave-pub-1', rps: 2000, hiddenFaultSchedule: 'DO_NOT_LEAK_WAVE_FAULT' }],
            hiddenWaves: [{ id: 'wave-hid-1', rps: 10000, faultSchedule: { kind: 'cache_flush', canary: 'DO_NOT_LEAK_HIDDEN_WAVE' } }],
            hiddenFaultSchedules: [{ id: 'hf-1', canary: 'DO_NOT_LEAK_FAULT_SCHEDULE' }],
            starterTopology: { nodes: [{ id: 'gw', type: 'api_gateway' }], edges: [] },
        },
        samples: [{ input: { waveId: 'wave-pub-1' }, expected: { sloMet: true } }],
        testcases: [{ id: 'hidden-surge', input: { waveId: 'wave-hid-1' }, expected: { sloMet: true }, hidden: true }],
        starterCode: { sysdesign_sim: '{"nodes":[{"id":"gw","type":"api_gateway"}],"edges":[]}' },
        referenceSolutions: { sysdesign_sim: '{"nodes":[{"id":"gw","type":"api_gateway"},{"id":"c","type":"cache"}],"edges":[]}' },
        mutantSolutions: { sysdesign_sim: ['{"nodes":[],"edges":[]}'] },
        provenance: { author: 'CodeNavi', license: 'CC-BY-4.0', origin: 'original' },
    };
}

function designPatternManifest() {
    return {
        contractVersion: 1,
        title: 'Checkout Discount Strategy',
        statement: { vi: 'Tái cấu trúc logic giảm giá sang Strategy.', en: 'Refactor discount logic into Strategy.' },
        mode: 'design_pattern',
        runtimes: ['python', 'javascript'],
        difficulty: 'easy',
        tags: ['strategy', 'ocp'],
        limits: { cpuMs: 1000, wallMs: 2000, memoryMb: 128, pids: 16, outputBytes: 100000, compileMs: 10000, maxSourceBytes: 32768 },
        designPattern: {
            version: 1,
            patternId: 'strategy',
            patternName: 'Strategy Pattern',
            patternFamily: 'behavioral',
            antiPattern: 'Monolithic if/elif chain dispatching discount types.',
            umlGraph: { nodes: [{ id: 'DiscountContext' }, { id: 'DiscountStrategy' }], edges: [] },
            sequenceSteps: [{ from: 'Client', to: 'DiscountContext', message: 'checkout()' }],
            tradeoffs: { pros: ['Open/Closed Principle'], cons: ['Extra classes'] },
            structuralRules: [{ id: 'no-type-branch', kind: 'forbidden_branch', target: 'discount_type' }],
            phases: {
                phaseA: { title: 'Refactor', publicPrompt: 'Extract strategy interface' },
                phaseB: { title: 'Structural AST', ruleIds: ['no-type-branch'] },
                phaseC: {
                    title: 'OCP Extension Probe',
                    probeHarness: 'DO_NOT_LEAK_PROBE_HARNESS',
                    testVectors: ['DO_NOT_LEAK_VECTOR'],
                    source: 'DO_NOT_LEAK_SOURCE',
                },
            },
            hiddenTestVectors: ['DO_NOT_LEAK_TOP_VECTOR'],
            ocpProbeHarnesses: { python: 'DO_NOT_LEAK_PY_HARNESS' },
        },
        samples: [{ input: { kind: 'vip', amount: 100 }, expected: 80 }],
        testcases: [{ id: 'ocp-extension', input: { kind: 'flash', amount: 100 }, expected: 70, hidden: true }],
        starterCode: { python: 'class Checkout: pass', javascript: 'class Checkout {}' },
        referenceSolutions: { python: 'class Strategy: pass', javascript: 'class Strategy {}' },
        mutantSolutions: { python: ['if kind == "vip": pass'], javascript: ['if (kind === "vip") {}'] },
        provenance: { author: 'CodeNavi', license: 'CC-BY-4.0', origin: 'original' },
    };
}

test('system_design and design_pattern manifests validate envelopes, runtimes, and reject mismatches', () => {
    const sd = domain.validateManifest(systemDesignManifest());
    assert.equal(sd.mode, 'system_design');
    assert.deepEqual(sd.runtimes, ['sysdesign_sim']);

    for (const mutate of [
        (m) => {
            m.runtimes = ['python'];
        },
        (m) => {
            m.runtimes = ['sysdesign_sim', 'python'];
        },
        (m) => {
            delete m.starterCode.sysdesign_sim;
        },
        (m) => {
            delete m.referenceSolutions.sysdesign_sim;
        },
        (m) => {
            m.mutantSolutions.sysdesign_sim = [];
        },
        (m) => {
            m.systemDesign.version = 2;
        },
        (m) => {
            m.systemDesign.hiddenWaves = [];
        },
        (m) => {
            m.systemDesign.extra = 'bad';
        },
    ]) {
        const m = systemDesignManifest();
        mutate(m);
        assert.throws(() => domain.validateManifest(m));
    }

    const dp = domain.validateManifest(designPatternManifest());
    assert.equal(dp.mode, 'design_pattern');
    assert.deepEqual(dp.runtimes, ['python', 'javascript']);

    for (const mutate of [
        (m) => {
            m.runtimes = ['sysdesign_sim'];
        },
        (m) => {
            m.runtimes = ['postgresql'];
        },
        (m) => {
            m.designPattern.version = 2;
        },
        (m) => {
            m.designPattern.structuralRules = [];
        },
        (m) => {
            delete m.designPattern.umlGraph;
        },
        (m) => {
            m.designPattern.extra = 'bad';
        },
    ]) {
        const m = designPatternManifest();
        mutate(m);
        assert.throws(() => domain.validateManifest(m));
    }
});

test('publicProblem strips hiddenWaves, hidden fault schedules, and hidden Phase C OCP probe harnesses/vectors', () => {
    const sdManifest = domain.validateManifest(systemDesignManifest());
    const sdPub = domain.publicProblem({ _id: 'rev-sd', manifest: sdManifest }, { docId: 101 }, { bestStars: 3, progress: 'solved' });
    const sdText = JSON.stringify(sdPub);
    assert.equal(sdText.includes('DO_NOT_LEAK'), false);
    assert.equal(sdPub.world, 'world-1-surge');
    assert.equal(sdPub.bestStars, 3);
    assert.equal(sdPub.patternFamily, null);
    assert.equal(sdPub.systemDesign.publicWaves.length, 1);
    assert.equal(Object.hasOwn(sdPub.systemDesign, 'hiddenWaves'), false);
    assert.equal(Object.hasOwn(sdPub.systemDesign, 'hiddenFaultSchedules'), false);

    const dpManifest = domain.validateManifest(designPatternManifest());
    const dpPub = domain.publicProblem({ _id: 'rev-dp', manifest: dpManifest }, { docId: 102 }, { progress: 'attempted' });
    const dpText = JSON.stringify(dpPub);
    assert.equal(dpText.includes('DO_NOT_LEAK'), false);
    assert.equal(dpPub.patternFamily, 'behavioral');
    assert.equal(dpPub.world, null);
    assert.equal(dpPub.bestStars, null);
    assert.equal(dpPub.designPattern.phases.phaseC.title, 'OCP Extension Probe');
    assert.equal(Object.hasOwn(dpPub.designPattern.phases.phaseC, 'probeHarness'), false);
    assert.equal(Object.hasOwn(dpPub.designPattern.phases.phaseC, 'testVectors'), false);
    assert.equal(Object.hasOwn(dpPub.designPattern, 'hiddenTestVectors'), false);
});

test('publicRecord projects stars, monthlyCostUsd, and sanitized previews only on authorized detail DTOs', () => {
    const sdRec = {
        _id: 'rec-sd',
        pid: 101,
        code: '{"nodes":[]}',
        time: 20,
        memory: 128,
        codenavi: {
            revisionId: 'rev-sd',
            runtimeId: 'sysdesign_sim',
            mode: 'system_design',
            purpose: 'submit',
            lifecycle: 'finished',
            generation: 1,
            sequence: 3,
            verdict: 'AC',
            reasonCode: 'JUDGE_RESULT',
            stars: 3,
            monthlyCostUsd: -0,
            systemDesignPreview: {
                stars: 3,
                monthlyCostUsd: -0,
                sloMet: true,
                waves: [{ waveId: 'wave-pub-1', visibility: 'public', passed: true }],
                timeline: [{ tick: 0, waveId: 'wave-pub-1', visibility: 'public', rps: 500, droppedRps: -0 }],
            },
        },
    };
    const historyDto = domain.publicRecord(sdRec, false);
    assert.equal(historyDto.stars, 3);
    assert.ok(Object.is(historyDto.monthlyCostUsd, -0));
    assert.equal(Object.hasOwn(historyDto, 'systemDesignPreview'), false);

    const detailDto = domain.publicRecord(sdRec, true);
    assert.equal(detailDto.systemDesignPreview.stars, 3);
    assert.ok(Object.is(detailDto.systemDesignPreview.timeline[0].droppedRps, -0));

    const dpRec = {
        _id: 'rec-dp',
        pid: 102,
        code: 'class Strategy: pass',
        time: 15,
        memory: 64,
        codenavi: {
            revisionId: 'rev-dp',
            runtimeId: 'python',
            mode: 'design_pattern',
            purpose: 'submit',
            lifecycle: 'finished',
            generation: 1,
            sequence: 3,
            verdict: 'AC',
            reasonCode: 'JUDGE_RESULT',
            stars: 3,
            monthlyCostUsd: 12,
            designPatternPreview: {
                patternId: 'strategy',
                phases: { phaseA: { passed: true }, phaseB: { passed: true }, phaseC: { passed: true, passedCount: 2, totalCount: 2 } },
                metrics: { scoreDelta: -0 },
            },
        },
    };
    const dpHistory = domain.publicRecord(dpRec, false);
    assert.equal(Object.hasOwn(dpHistory, 'designPatternPreview'), false);
    assert.equal(dpHistory.stars, 3, 'finished design-pattern submit AC projects its stars');
    assert.equal(Object.hasOwn(dpHistory, 'monthlyCostUsd'), false, 'monthly cost stays system-design only');
    const dpDetail = domain.publicRecord(dpRec, true);
    assert.equal(dpDetail.stars, 3);
    assert.equal(Object.hasOwn(dpDetail, 'monthlyCostUsd'), false);
    assert.equal(dpDetail.designPatternPreview.phases.phaseC.passed, true);
    assert.ok(Object.is(dpDetail.designPatternPreview.metrics.scoreDelta, -0));

    for (const [label, patch] of [
        ['WA submit', { verdict: 'WA' }],
        ['run', { purpose: 'run' }],
        ['unfinished', { lifecycle: 'running' }],
    ]) {
        const variant = {
            ...dpRec,
            codenavi: { ...dpRec.codenavi, ...patch },
        };
        assert.equal(
            Object.hasOwn(domain.publicRecord(variant, false), 'stars'),
            false,
            `design-pattern ${label} must not project stars`,
        );
        assert.equal(
            Object.hasOwn(domain.publicRecord(variant, true), 'stars'),
            false,
            `design-pattern ${label} detail must not project stars`,
        );
    }
});

module.exports = { manifest, systemDesignManifest, designPatternManifest };
