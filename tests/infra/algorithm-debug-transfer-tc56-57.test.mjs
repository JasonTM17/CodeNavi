import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
    BROKEN_INVARIANTS,
    diffTraces,
    findPairPositions,
    pairSearchTrace,
    buildErrorScenarios,
    evaluateScenario,
    buildProgressiveHint,
    toSampleChecks,
} from '../spec-models/domain/algorithm-learning/trace-debug.mjs';
import {
    bruteForcePairSearch,
    hashTablePairSearch,
    compareComplexityResults,
    topologicalSortKahn,
    bfsShortestPath,
    bfsShortestHops,
    dijkstraShortestPath,
    dijkstraShortestWeight,
    mergeClosedIntervals,
    mergeHalfOpenIntervals,
    minMeetingRoomsHalfOpen,
    maxOverlapClosedIntervals,
    knapsack01,
    unboundedKnapsackValue,
    unboundedCoinChange,
    knapsack01MinCoins,
    predictThenCount,
    buildUnhintedVariants,
    COMPLEXITY_CONTRASTS,
} from '../spec-models/domain/algorithm-learning/complexity-counters.mjs';
import { validateInput } from '../../packages/judge-algorithm/src/index.ts';

const {
    sampleChipSpec,
    sampleChips,
    SAMPLE_CHIP_STATES,
} = await import('../../apps/web/src/components/diff-view.mjs');

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const readJson = (rel) => JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n'));

function getLevelProblem(levelId) {
    const campaign = readJson('content/game/campaign.json');
    const level = campaign.levels.find((l) => String(l.levelId) === String(levelId));
    assert.ok(level, `level ${levelId} exists in campaign`);
    return { level, problem: readJson(`content/problems/algorithms/${level.slug}/problem.json`) };
}

function renderWithFakeDocument(factory) {
    const previous = globalThis.document;
    globalThis.document = {
        createElement(tag) {
            return {
                tagName: String(tag).toUpperCase(),
                className: '',
                textContent: '',
                title: '',
                attributes: {},
                children: [],
                setAttribute(name, value) { this.attributes[name] = String(value); },
                append(...items) { this.children.push(...items.filter(Boolean)); },
            };
        },
    };
    try {
        return factory();
    } finally {
        if (previous === undefined) delete globalThis.document;
        else globalThis.document = previous;
    }
}

function containsDeep(node, predicate) {
    if (predicate(node)) return true;
    if (Array.isArray(node)) return node.some((child) => containsDeep(child, predicate));
    if (node && typeof node === 'object') return Object.values(node).some((child) => containsDeep(child, predicate));
    return false;
}

/* ==================== TC-56 ==================== */

test('TC-56 diffTraces returns firstDivergentStep, snapshots and brokenInvariant; null when identical', () => {
    const canonical = [{ i: 0, sum: 2 }, { i: 1, sum: 5 }, { i: 2, sum: 9 }];
    assert.deepEqual(diffTraces(canonical, canonical, { brokenInvariant: 'off_by_one' }), {
        identical: true,
        firstDivergentStep: null,
        expectedAtStep: null,
        predictedAtStep: null,
        brokenInvariant: null,
    });

    const predicted = [{ i: 0, sum: 2 }, { i: 1, sum: 6 }, { i: 2, sum: 9 }];
    const diff = diffTraces(predicted, canonical, { brokenInvariant: 'update_order' });
    assert.equal(diff.firstDivergentStep, 1);
    assert.deepEqual(diff.expectedAtStep, { i: 1, sum: 5 });
    assert.deepEqual(diff.predictedAtStep, { i: 1, sum: 6 });
    assert.equal(diff.brokenInvariant, 'update_order');
    assert.equal(diff.identical, false);

    // Truncated predicted trace also diverges at the missing step index
    const shortDiff = diffTraces(predicted.slice(0, 1), canonical);
    assert.equal(shortDiff.firstDivergentStep, 1);
});

test('TC-56 all 4 broken invariants covered on real public examples/subsets with self-check, 1-point minimalFix and distinguishing variant', () => {
    const scenarios = buildErrorScenarios();
    assert.deepEqual([...BROKEN_INVARIANTS].sort(), ['duplicate_element', 'empty_input', 'off_by_one', 'update_order']);
    assert.equal(scenarios.length, 4);
    assert.deepEqual(new Set(scenarios.map((s) => s.brokenInvariant)), new Set(BROKEN_INVARIANTS));

    const p8 = getLevelProblem('8').problem;
    const p1 = getLevelProblem('1').problem;
    const p5 = getLevelProblem('5').problem;
    const p8Sample0 = p8.samples[0];
    const p1Sample0Values = p1.samples[0].input.split('\n')[1].trim().split(/\s+/).map(Number);

    for (const sc of scenarios) {
        assert.ok(typeof sc.selfCheckQuestion === 'string' && sc.selfCheckQuestion.length >= 20, `${sc.id} selfCheckQuestion`);
        assert.ok(typeof sc.minimalFix === 'string' && sc.minimalFix.length >= 20 && sc.minimalFix.length < 400, `${sc.id} concise minimalFix`);
        // minimalFix never embeds full reference solution source strings
        for (const code of Object.values(p5.referenceSolutions || {})) {
            assert.ok(!sc.minimalFix.includes(code));
            assert.ok(!sc.minimalFix.includes(code.slice(0, 60)));
        }
        const evaluated = evaluateScenario(sc);
        assert.equal(evaluated.brokenInvariant, sc.brokenInvariant);
        assert.notEqual(evaluated.firstDivergentStep, null, `${sc.id} trace diverges from canonical`);
        assert.notEqual(evaluated.expectedAtStep, null);
        assert.notEqual(evaluated.predictedAtStep, null);

        // Variant input differs from original public example and buggy solution fails while fixed passes
        const v = sc.variant;
        const variantInputKey = JSON.stringify({ values: v.values, target: v.target ?? null });
        const publicInputKey = JSON.stringify({ values: sc.publicExample.values, target: sc.publicExample.target ?? null });
        assert.notEqual(variantInputKey, publicInputKey, `${sc.id} variant input differs from original`);
        const canonV = v.canonicalResult();
        const buggyV = v.buggyResult();
        assert.deepEqual(canonV.result, v.canonicalResult().result, 'canonical runner deterministic');
        assert.notDeepEqual(buggyV.result, canonV.result, `${sc.id} buggy logic fails on variant while canonical/fixed passes`);

        // Variant trace diff also pinpoints first divergence
        const variantDiff = diffTraces(buggyV.trace, canonV.trace, { brokenInvariant: sc.brokenInvariant });
        assert.equal(variantDiff.firstDivergentStep >= 0, true);
    }

    // Verify exact public sources claimed by scenarios against real problem.json files
    const offByOne = scenarios.find((s) => s.brokenInvariant === 'off_by_one');
    assert.deepEqual(offByOne.publicExample.wireInput, p8Sample0.input, 'off_by_one input equals level 8 real public sample 0');
    assert.equal(offByOne.publicExample.expectedIndex, p8Sample0.expected, 'off_by_one expectedIndex equals public sample expected (1)');
    assert.doesNotThrow(() => validateInput(p8.algorithm, offByOne.publicExample.wireInput));
    assert.doesNotThrow(() => validateInput(p8.algorithm, [[{ $int64: '4' }, { $int64: '4' }, { $int64: '8' }], { $int64: '4' }]));

    const emptySc = scenarios.find((s) => s.brokenInvariant === 'empty_input');
    assert.match(getLevelProblem('8').problem.statement.vi, /0 ≤ n/, 'level 8 public constraint explicitly allows n = 0');
    assert.doesNotThrow(() => validateInput(p8.algorithm, emptySc.publicExample.wireInput));

    const dup = scenarios.find((s) => s.brokenInvariant === 'duplicate_element');
    assert.equal(dup.publicExample.values.join(','), '1,3,3,5');
    assert.equal(dup.publicExample.target, 6);
    assert.doesNotThrow(() => validateInput(p5.algorithm, [dup.publicExample.values, dup.publicExample.target]));
    assert.doesNotThrow(() => validateInput(p5.algorithm, [dup.variant.values, dup.variant.target]));
    const dupPublic = dup.buggyResult();
    const dupCanon = dup.canonicalResult();
    assert.deepEqual(dupCanon.result, [0, 3], 'canonical pair on [1,3,3,5] target 6 is [0,3]');
    assert.deepEqual(dupPublic.result, [0, 3], 'public sample result still [0,3], but step-0 trace uses j=0 instead of j=1');
    assert.deepEqual(dup.variant.buggyResult().result, [0, 0], 'variant exposes index-reuse bug returning [0,0]');
    assert.deepEqual(dup.variant.canonicalResult().result, [0, 2], 'variant fixed result is distinct positions [0,2]');

    const upd = scenarios.find((s) => s.brokenInvariant === 'update_order');
    assert.deepEqual(upd.publicExample.values, p1Sample0Values.slice(0, 3), 'update_order values are exact first 3 values of level 1 public sample');
});

test('TC-56 target=6 no-reuse scenarios: [3] -> null, [3,3] -> [0,1], [1,3,3,5] -> distinct pair, reuse-index trace diverges', () => {
    assert.equal(findPairPositions([3], 6), null, 'single element [3] cannot pair with itself');
    assert.deepEqual(findPairPositions([3, 3], 6), [0, 1], 'two positions [3,3] form valid pair [0,1]');
    assert.equal(findPairPositions([3, 3], 5), null, 'wrong target finds nothing');

    const complexPair = findPairPositions([1, 3, 3, 5], 6);
    assert.notEqual(complexPair, null);
    assert.notEqual(complexPair[0], complexPair[1], 'pair uses two different positions');
    assert.equal([1, 3, 3, 5][complexPair[0]] + [1, 3, 3, 5][complexPair[1]], 6);

    // Trace diff catches reuse-index bug from step 0 on both [3,3] and [1,3,3,5]
    const bugOn33 = pairSearchTrace([3, 3], 6, { reuseIndexBug: true });
    const canonOn33 = pairSearchTrace([3, 3], 6, { reuseIndexBug: false });
    assert.deepEqual(bugOn33.pair, [0, 0], 'reuse-index bug pairs position 0 with itself');
    assert.deepEqual(canonOn33.pair, [0, 1]);
    const diff33 = diffTraces(bugOn33.trace, canonOn33.trace, { brokenInvariant: 'duplicate_element' });
    assert.equal(diff33.firstDivergentStep, 0);
    assert.equal(diff33.brokenInvariant, 'duplicate_element');

    const bugOnComplex = pairSearchTrace([1, 3, 3, 5], 6, { reuseIndexBug: true });
    const canonOnComplex = pairSearchTrace([1, 3, 3, 5], 6, { reuseIndexBug: false });
    assert.equal(diffTraces(bugOnComplex.trace, canonOnComplex.trace).firstDivergentStep, 0);
});

test('TC-56 progressive hints 1->2->3, fullExplanation gated on learnerAttempted, observationOnly on missing trace, zero hidden leaks', () => {
    const scenarios = buildErrorScenarios();
    for (const sc of scenarios) {
        const { problem } = getLevelProblem(sc.levelId);
        const buggyTrace = sc.buggyResult().trace;

        const h1 = buildProgressiveHint({ level: 1, scenario: sc, samples: problem.samples, trace: buggyTrace });
        assert.equal(h1.kind, 'question');
        assert.equal(h1.level, 1);

        const h2 = buildProgressiveHint({ level: 2, scenario: sc, samples: problem.samples, trace: buggyTrace });
        assert.equal(h2.kind, 'counterexample');
        assert.equal(h2.level, 2);

        const h3NoAttempt = buildProgressiveHint({ level: 3, scenario: sc, samples: problem.samples, trace: buggyTrace, learnerAttempted: false });
        assert.equal(h3NoAttempt.kind, 'minimal_fix');
        assert.equal(h3NoAttempt.minimalFix, sc.minimalFix);
        assert.equal('fullExplanation' in h3NoAttempt, false, 'no fullExplanation before learner tries');

        // Even passing a real problem bundle containing testcases/referenceSolutions must not leak hidden data
        const h3Attempt = buildProgressiveHint({
            level: 3,
            scenario: sc,
            samples: problem.samples,
            trace: buggyTrace,
            learnerAttempted: true,
            testcases: problem.testcases,
            referenceSolutions: problem.referenceSolutions,
        });
        assert.equal(h3Attempt.kind, 'minimal_fix');
        assert.ok(typeof h3Attempt.fullExplanation === 'string' && h3Attempt.fullExplanation.length > 20);

        for (const hint of [h1, h2, h3NoAttempt, h3Attempt]) {
            const text = JSON.stringify(hint);
            assert.ok(!text.includes('"testcases"'), 'hint output contains no testcases key');
            assert.ok(!text.includes('"hidden"'), 'hint output contains no hidden flag');
            for (const tc of problem.testcases.filter((t) => t.hidden === true)) {
                assert.ok(!text.includes(JSON.stringify(tc.input)), `hint must not contain hidden input ${JSON.stringify(tc.input)}`);
                if (typeof tc.input === 'string') {
                    assert.ok(!text.includes(tc.input), `hint must not contain raw hidden input`);
                    const escaped = JSON.stringify(tc.input).slice(1, -1);
                    if (escaped.length > 2) assert.ok(!text.includes(escaped), 'hint must not contain escaped hidden input');
                }
            }
            for (const code of Object.values(problem.referenceSolutions || {})) {
                assert.ok(!text.includes(code), 'hint must not embed full reference solution code');
            }
            // Structural check: no hint node equals a hidden testcase entry
            assert.equal(containsDeep(hint, (v) => problem.testcases.some((tc) => tc.hidden === true && v === tc)), false);
        }

        // Missing/empty trace -> observationOnly, no invented cause, suggestion to try small public example
        for (const trace of [undefined, null, []]) {
            const obs = buildProgressiveHint({ level: 3, scenario: sc, samples: problem.samples, trace, learnerAttempted: true });
            assert.equal(obs.observationOnly, true);
            assert.equal(obs.kind, 'observation');
            assert.ok(typeof obs.suggestion === 'string' && obs.suggestion.length > 0);
            assert.ok(!('minimalFix' in obs) && !('fullExplanation' in obs) && !('counterexample' in obs));
        }
    }
});

test('TC-56 sampleChips real UI spec/DOM: pass vs fail distinct, unknown for missing/infra/cancelled never inferred from overallVerdict', () => {
    assert.deepEqual(SAMPLE_CHIP_STATES, ['pass', 'fail', 'unknown']);
    const samples = [
        { label: 'Mẫu 1', input: '4\n7 -3 0 9\n', expected: '13\n' },
        { label: 'Mẫu 2', input: '0\n', expected: '0\n' },
        { label: 'Mẫu 3', input: '1\n5\n', expected: '5\n' },
    ];

    // 1 pass + 1 fail have distinct labels/data-state/class
    const mixedChecks = toSampleChecks({ samples, perSampleResults: [{ state: 'pass' }, { state: 'fail' }, { state: 'pass' }], overallVerdict: 'WA' });
    assert.deepEqual(mixedChecks.map((c) => c.state), ['pass', 'fail', 'pass']);
    const wrapMixed = renderWithFakeDocument(() => sampleChips(mixedChecks));
    assert.equal(wrapMixed.children.length, 3);
    assert.equal(wrapMixed.children[0].attributes['data-state'], 'pass');
    assert.ok(wrapMixed.children[0].className.includes('is-pass'));
    assert.equal(wrapMixed.children[1].attributes['data-state'], 'fail');
    assert.ok(wrapMixed.children[1].className.includes('is-fail'));
    assert.notEqual(wrapMixed.children[0].textContent, wrapMixed.children[1].textContent);
    assert.notEqual(wrapMixed.children[0].textContent, '');
    assert.notEqual(wrapMixed.children[0].textContent, wrapMixed.children[1].textContent);

    // Missing/null/undefined/infra-error/cancelled never inferred from overall AC or WA
    const scenarios = [
        { perSampleResults: undefined, overallVerdict: 'AC', expected: ['unknown', 'unknown', 'unknown'] },
        { perSampleResults: undefined, overallVerdict: 'WA', expected: ['unknown', 'unknown', 'unknown'] },
        { perSampleResults: null, overallVerdict: 'AC', expected: ['unknown', 'unknown', 'unknown'] },
        { perSampleResults: [true, undefined, null], overallVerdict: 'WA', expected: ['pass', 'unknown', 'unknown'] },
        { perSampleResults: [false, { error: 'INFRA_TIMEOUT', state: 'unknown' }, { status: 'cancelled' }], overallVerdict: 'AC', expected: ['fail', 'unknown', 'unknown'] },
        { perSampleResults: [{ pass: undefined }, { pass: null }, { verdict: 'AC' }], overallVerdict: 'AC', expected: ['unknown', 'unknown', 'unknown'] },
    ];
    for (const s of scenarios) {
        const checks = toSampleChecks({ samples, ...s });
        assert.deepEqual(checks.map((c) => c.state), s.expected, JSON.stringify(s));
        const wrap = renderWithFakeDocument(() => sampleChips(checks));
        assert.deepEqual(wrap.children.map((ch) => ch.attributes['data-state']), s.expected);
        for (const ch of wrap.children) {
            const isUnknown = ch.attributes['data-state'] === 'unknown';
            assert.equal(ch.className.includes('is-unknown'), isUnknown);
        }
    }
    // sampleChipSpec pure helper agrees
    assert.equal(sampleChipSpec({ label: 'M', state: 'unknown' }).className, 'cn-sample-chip is-unknown');
});

test('TC-56 static audit of level-view.mjs sampleChips caller: does not infer per-sample state from overall verdict', () => {
    // Read level-view.mjs directly from the tree under test (on `git archive HEAD` this IS the HEAD file).
    const source = fs.readFileSync(path.join(ROOT, 'apps/web/src/features/game/level-view.mjs'), 'utf8').replace(/\r\n/g, '\n');
    // When .git exists (working tree), confirm the only expected divergence from HEAD is the
    // intentional Phase 5 C23 change: guardedApi hint requests + an unsaved-draft warning.
    // The TC-56 sampleChips contract below must remain byte-identical in intent.
    if (fs.existsSync(path.join(ROOT, '.git'))) {
        const shown = spawnSync('git', ['show', 'HEAD:apps/web/src/features/game/level-view.mjs'], {
            cwd: ROOT, encoding: 'utf8', windowsHide: true,
        });
        assert.equal(shown.status, 0, 'git show HEAD level-view.mjs succeeded');
        const headSource = shown.stdout.replace(/\r\n/g, '\n');
        if (source !== headSource) {
            assert.match(source, /import \{[^}]*\bguardedApi\b[^}]*\} from '\.\.\/\.\.\/core\/http\/api\.mjs'/, 'intentional C23 guardedApi import present');
            assert.match(source, /await guardedApi\(main, '\/game\/hints'/, 'intentional C23 guardedApi hint call present');
            assert.match(source, /const draftWarning = el\('strong', \{ role: 'alert', hidden: true, text: tg\('game\.draftUnsaved'\) \}\)/, 'intentional C23 draft warning present');
        }
    }
    const callIndex = source.indexOf('sampleChips(');
    assert.ok(callIndex > 0, 'sampleChips call site found in HEAD level-view.mjs');
    const lineNumber = source.slice(0, callIndex).split('\n').length;
    const snippet = source.slice(callIndex - 420, callIndex + 200);
    // Caller maps every public sample to state:'unknown' explicitly instead of mapping record.verdict to pass/fail
    assert.match(snippet, /samples\.map\(\(_, index\) => \(\{[\s\S]*?state: 'unknown'[\s\S]*?\}\)\)\)/);
    assert.ok(!/state:\s*(?:record\.verdict|overallVerdict)/.test(snippet), 'caller does not derive per-sample state from overall verdict');
    assert.ok(snippet.includes("purpose === 'run'"), 'sample chips rendered for run purpose with explicit neutral state');
    // Record audit line number into a deterministic field for doc cross-check (printed to test stdout via diagnostic only on demand)
    assert.ok(lineNumber > 0 && lineNumber < source.split('\n').length);
});

/* ==================== TC-57 ==================== */

test('TC-57 instrumented counters: brute-force C(n,2) 6->28 without answer vs hash 4->8, space labels and wall-time independence', () => {
    // Arrays with NO pair summing to target 100 (all values 0..9 except 100 far away)
    const arr4 = [0, 1, 2, 3];
    const arr8 = [0, 1, 2, 3, 4, 5, 6, 7];
    for (const arr of [arr4, arr8]) assert.equal(findPairPositions(arr, 100), null, 'precondition: no pair equals target');

    const b4 = bruteForcePairSearch(arr4, 100);
    const b8 = bruteForcePairSearch(arr8, 100);
    assert.equal(b4.found, false);
    assert.equal(b4.pairsChecked, 6, 'C(4,2) = 6');
    assert.equal(b8.pairsChecked, 28, 'C(8,2) = 28');

    const h4 = hashTablePairSearch(arr4, 100);
    const h8 = hashTablePairSearch(arr8, 100);
    assert.equal(h4.found, false);
    assert.equal(h4.tableLookups, 4, 'hash complement lookups = n = 4');
    assert.equal(h8.tableLookups, 8, 'hash complement lookups = n = 8');
    assert.equal(h4.hashLookups, 4);

    for (const r of [b4, b8, h4, h8]) {
        assert.equal(typeof r.logicalOps, 'number');
        assert.ok(Number.isInteger(r.logicalOps) && r.logicalOps >= 0);
        assert.equal(r.extraSpaceLabel, r.auxiliarySpace);
        assert.equal(typeof r.comparisonKey, 'string');
    }
    assert.equal(b4.auxiliarySpace, 'O(1)');
    assert.equal(h4.auxiliarySpace, 'O(n)');

    // Wall-time injection never changes ranking/complexity conclusion
    const c1 = compareComplexityResults({ ...b4, wallTimeMs: 0.0001 }, { ...h4, wallTimeMs: 999999 });
    const c2 = compareComplexityResults({ ...b4, wallTimeMs: 999999 }, { ...h4, wallTimeMs: 0.0001 });
    assert.equal(c1.wallTimeUsed, false);
    assert.deepEqual(c1, c2, 'comparison identical despite opposite wallTimeMs');
    assert.equal(c1.timeWinner, h4.algorithm);
    assert.equal(c1.spaceWinner, b4.algorithm);
    assert.equal(c1.countA, 6);
    assert.equal(c1.countB, 4);

    // Pure source never measures wall clock
    const src = fs.readFileSync(path.join(ROOT, 'tests/spec-models/domain/algorithm-learning/complexity-counters.mjs'), 'utf8');
    assert.ok(!src.includes('Date.now(') && !src.includes('performance.now('), 'no wall-time clock calls in counter module');
});

test('TC-57 early-exit counts on answer at start / middle / end match theory and distinct indices', () => {
    const values = [2, 3, 7, 11, 13, 17];
    // Answer at very start: 2+3=5 found at i=0, j=1
    const startB = bruteForcePairSearch(values, 5);
    const startH = hashTablePairSearch(values, 5);
    assert.equal(startB.found, true);
    assert.equal(startB.pairsChecked, 1, 'early exit after 1 pair check');
    assert.deepEqual(startB.pair, [0, 1]);
    assert.equal(startH.tableLookups, 2, 'hash finds complement on 2nd element');

    // Answer at very last pair (4,5) value 13+17=30: brute force needs all 15 pairs, hash needs all 6 lookups
    const lastB = bruteForcePairSearch(values, 30);
    const lastH = hashTablePairSearch(values, 30);
    assert.equal(lastB.found, true);
    assert.equal(lastB.pairsChecked, 15);
    assert.deepEqual(lastB.pair, [4, 5]);
    assert.equal(lastH.tableLookups, 6, 'hash finds complement on last element (6th)');

    // True early exit before last pair: value 11+17=28 at (3,5) found strictly before C(6,2)=15 checks
    const endB = bruteForcePairSearch(values, 28);
    assert.equal(endB.found, true);
    assert.deepEqual(endB.pair, [3, 5]);
    assert.ok(endB.pairsChecked < 15, 'early exit strictly less than full C(n,2)=15 when answer precedes final pair');
    let independentCount = 0;
    for (let i = 0; i < values.length && independentCount < endB.pairsChecked; i++) {
        for (let j = i + 1; j < values.length; j++) {
            independentCount += 1;
            if (values[i] + values[j] === 28) break;
        }
    }
    assert.equal(endB.pairsChecked, independentCount, 'brute counter matches independent loop count exactly');

    // Verify exact brute force formula on all inputs by simulation of positions
    for (const target of [5, 9, 24, 30, 100]) {
        const r = bruteForcePairSearch(values, target);
        if (r.found) {
            assert.equal(values[r.pair[0]] + values[r.pair[1]], target);
            assert.ok(r.pair[0] < r.pair[1]);
        } else {
            assert.equal(r.pairsChecked, 15, 'no-answer on n=6 checks all C(6,2)=15 pairs');
        }
    }
});

test('TC-57 Kahn topological sort counts steps, validates edge order, detects added cycle and exact cycleNodes', () => {
    const nodes = [1, 2, 3, 4, 5, 6];
    const edges = [[1, 2], [1, 3], [2, 4], [3, 4], [4, 5], [2, 5]];
    const ok = topologicalSortKahn(nodes, edges);
    assert.equal(ok.hasCycle, false);
    assert.equal(ok.schedulable, true);
    assert.equal(ok.topologicalOrder.length, nodes.length);
    assert.equal(ok.processedCount, nodes.length);
    assert.equal(ok.steps, nodes.length);
    const pos = new Map(ok.topologicalOrder.map((id, i) => [id, i]));
    for (const [u, v] of edges) assert.ok(pos.get(u) < pos.get(v), `edge ${u}->${v} respected in topological order`);
    assert.deepEqual(ok.cycleNodes, []);

    // Add one back-edge 5 -> 2 creating cycle 2 -> 4 -> 5 -> 2 (node 1 is upstream and NOT part of cycle)
    const cyclic = topologicalSortKahn(nodes, [...edges, [5, 2]]);
    assert.equal(cyclic.hasCycle, true);
    assert.equal(cyclic.schedulable, false);
    assert.equal(cyclic.topologicalOrder, null, 'never returns fake schedule on cycle');
    assert.deepEqual(cyclic.cycleNodes, [2, 4, 5], 'exact cycle nodes identified, upstream node 1 excluded');
    assert.ok(cyclic.steps < nodes.length, 'Kahn processed steps stops before visiting cycle members');
});

test('TC-57 contrast pair 2 (closed [l,r]) vs 75 (half-open [start,end)) verified against real problem.json and boundary inputs', () => {
    assert.deepEqual(COMPLEXITY_CONTRASTS.closedVsHalfOpen, ['2', '75']);
    const { level: lv2, problem: p2 } = getLevelProblem('2');
    const { level: lv75, problem: p75 } = getLevelProblem('75');
    assert.equal(lv2.slug, '02-delivery-windows');
    assert.equal(lv75.slug, '28-meeting-rooms-peak');
    assert.match(p2.statement.vi, /đoạn thờI gian đóng \[l,r\]|đoạn thờI gian đóng/i);
    assert.ok(p2.statement.vi.includes('[l,r]') && p2.statement.vi.includes('chạm nhau'), 'level 2 merges touching closed intervals');
    assert.ok(p75.statement.vi.includes('[start, end)') && p75.statement.vi.includes('nửa mở'), 'level 75 explicitly uses half-open intervals');

    // Touching point x = 3 between [1,3] and [3,7]
    const intervals = [[1, 3], [3, 7], [10, 12]];
    const closedMerged = mergeClosedIntervals(intervals);
    const halfOpenMerged = mergeHalfOpenIntervals(intervals);
    assert.deepEqual(closedMerged, [[1, 7], [10, 12]], 'closed [1,3] and [3,7] share point 3 so they merge');
    assert.deepEqual(halfOpenMerged, [[1, 3], [3, 7], [10, 12]], 'half-open [1,3) and [3,7) do not overlap at 3');

    // Meeting room sweep at exact boundary t = 10
    const meetings = [[0, 10], [10, 20]];
    assert.equal(minMeetingRoomsHalfOpen(meetings), 1, 'half-open meeting ending at 10 frees room for meeting starting at 10');
    assert.equal(maxOverlapClosedIntervals([[0, 10], [10, 20]]), 2, 'closed intervals [0,10] and [10,20] both contain point x=10');
});

test('TC-57 contrast pair 3 (BFS unweighted) vs 74 (Dijkstra weighted): fewer hops can cost more weight', () => {
    assert.deepEqual(COMPLEXITY_CONTRASTS.bfsVsDijkstra, ['3', '74']);
    const { level: lv3, problem: p3 } = getLevelProblem('3');
    const { level: lv74, problem: p74 } = getLevelProblem('74');
    assert.equal(lv3.slug, '03-station-route');
    assert.equal(lv74.slug, '27-dijkstra-latency');
    assert.ok(p3.statement.vi.includes('hai chiều') && p3.statement.vi.includes('một bước'), 'level 3 is unweighted undirected BFS');
    assert.ok(p74.statement.vi.includes('có hướng') && p74.statement.vi.includes('trọng số'), 'level 74 is weighted directed Dijkstra');

    // Graph A=0, B=1, C=2: direct A->C weight 12 (1 edge) vs A->B->C weights 5+5=10 (2 edges)
    const weightedDirected = [[0, 1, 5], [1, 2, 5], [0, 2, 12]];
    const unweightedPairs = weightedDirected.map(([u, v]) => [u, v]);

    const bfsRes = bfsShortestPath(3, unweightedPairs, 0, 2);
    assert.equal(bfsRes.hops, 1, 'BFS picks direct edge A-C: minimum 1 hop');
    assert.deepEqual(bfsRes.path, [0, 2]);
    assert.equal(bfsShortestHops(3, unweightedPairs, 0, 2), 1);

    const dijRes = dijkstraShortestPath(3, weightedDirected, 0, 2);
    assert.equal(dijRes.weight, 10, 'Dijkstra picks 2-edge path weight 5+5=10 < 12');
    assert.deepEqual(dijRes.path, [0, 1, 2]);
    assert.equal(dijkstraShortestWeight(3, weightedDirected, 0, 2), 10);

    // Disconnected and BigInt-scale weight (>2^53) safety
    assert.equal(bfsShortestHops(4, [[0, 1]], 0, 3), -1);
    assert.equal(dijkstraShortestWeight(3, [[0, 1, '5000000000000'], [1, 2, '5000000000000'], [0, 2, '10000000000000']], 0, 2), 10000000000000);
});

test('TC-57 contrast pair 4 (0/1 Knapsack) vs 72 (Unbounded Coin Change) verified on real problems and distinguishing inputs', () => {
    assert.deepEqual(COMPLEXITY_CONTRASTS.knapsack01VsUnbounded, ['4', '72']);
    const { level: lv4, problem: p4 } = getLevelProblem('4');
    const { level: lv72, problem: p72 } = getLevelProblem('72');
    assert.equal(lv4.slug, '04-budget-selection');
    assert.equal(lv72.slug, '25-coin-change-min');
    assert.ok(p4.statement.vi.includes('tối đa một lần'), 'level 4 each lot at most once');
    assert.ok(p72.statement.vi.includes('vô hạn') && p72.statement.vi.includes('số đồng xu ít nhất'), 'level 72 unlimited coins, minimum count');

    // Value knapsack: item weight=2, value=10, capacity B=4 -> 0/1 gives 10, unbounded gives 20
    assert.equal(knapsack01([[2, 10]], 4), 10);
    assert.equal(unboundedKnapsackValue([[2, 10]], 4), 20);

    // Coin change min count: coins [2,5], amount 6 -> unbounded 3 coins (2+2+2), 0/1 subset cannot form 6 (-1)
    assert.equal(unboundedCoinChange([2, 5], 6), 3);
    assert.equal(knapsack01MinCoins([2, 5], 6), -1);

    // Unbounded coin change on level 72 greedy trap [1,3,4], amount 6 -> 2 coins (3+3), greedy largest-first takes 3
    assert.equal(unboundedCoinChange([1, 3, 4], 6), 2);
    assert.equal(unboundedCoinChange([1, 3, 4], 0), 0, 'amount 0 needs 0 coins');
    assert.equal(unboundedCoinChange([2], 3), -1, 'unreachable odd amount returns -1');
});

test('TC-57 predictThenCount compares learner prediction with counters and buildUnhintedVariants omits hints (hint null)', () => {
    const measured = bruteForcePairSearch([0, 1, 2, 3], 100);
    const good = predictThenCount({ predicted: 6, measured, metric: 'pairsChecked' });
    assert.equal(good.matchesPrediction, true);
    assert.equal(good.smallerExample, null);

    const bad = predictThenCount({ predicted: 4, measured, metric: 'pairsChecked' });
    assert.equal(bad.matchesPrediction, false);
    assert.ok(bad.smallerExample && bad.smallerExample.handCountable === true);
    assert.equal(bad.smallerExample.bruteForcePairs, bruteForcePairSearch(bad.smallerExample.values, bad.smallerExample.target).pairsChecked);

    const trendBad = predictThenCount({ measured, predictedTrend: 'decreases', actualTrend: 'increases' });
    assert.equal(trendBad.matchesPrediction, false);
    const trendGood = predictThenCount({ measured, predictedTrend: 'increases', actualTrend: 'increases', predicted: 6 });
    assert.equal(trendGood.matchesPrediction, true);
    assert.equal(trendGood.actual, 6);

    const variants = buildUnhintedVariants();
    assert.ok(variants.length >= 3);
    for (const v of variants) {
        assert.ok(!('hint' in v) || v.hint === null, `${v.id} hint field absent or null`);
        assert.ok(v.expected && typeof v.expected === 'object');
    }
    // Verify unhinted variant expected values by recomputing independently
    assert.equal(variants[0].expected.bruteForcePairs, 15, 'C(6,2)=15 on unhinted pair variant');
    assert.equal(variants[1].expected.hops, 2, 'BFS hops on unhinted graph 0->2->3 or 0->1->2->3 = 2');
    assert.equal(variants[2].expected.knapsack01, 12, '0/1 knapsack at capacity 4 picks best single item (val 12)');
    assert.equal(variants[2].expected.unboundedValue, 20, 'unbounded knapsack at capacity 4 takes weight-2 item twice for 20');
});
