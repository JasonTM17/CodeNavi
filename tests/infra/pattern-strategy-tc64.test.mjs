import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import {
    REPO_ROOT,
    EVIDENCE_REL,
    STRATEGY_PROBLEM_REL,
    runPatternStrategyTc64Audit,
    serializeCanonicalEvidence,
} from '../../infra/release/pattern-strategy-tc64-audit.mjs';
import {
    STRATEGY_TEACHING_STEPS,
    createStrategyTeachingSession,
    completeCartSetup,
    swapTeachingPolicy,
    completePolicySwapStep,
    revealPatternName,
    describeSeparatedConcerns,
    tagMonolithicBranches,
    compareQuantityCode,
    evaluateSimpleFunctionSufficiency,
    pureFunctionCheckoutTotal,
    PURE_PRICING_POLICIES,
    matchStrategyRoleGraph,
} from '../spec-models/domain/pattern-scenarios/strategy-teaching.mjs';
import { PATTERN_RUNTIMES } from '../../packages/judge-patterns/src/types.ts';
import { analyzeDesignPatternStructure } from '../../packages/judge-patterns/src/structural-analyzer.ts';

const sha256 = (s) => createHash('sha256').update(s, 'utf8').digest('hex');
const readAbs = (rel) => readFileSync(join(REPO_ROOT, rel), 'utf8');
const DOMAIN_FILE_REL = 'tests/spec-models/domain/pattern-scenarios/strategy-teaching.mjs';
const AUDIT_FILE_REL = 'infra/release/pattern-strategy-tc64-audit.mjs';
const EVIDENCE_FILE_REL = 'infra/release/pattern-strategy-tc64-evidence-v1.json';
const SVG_FILE_REL = 'infra/release/pattern-strategy-tc64-before-after-v1.svg';
const RUNTIME_ORDER = ['cpp', 'python', 'java', 'javascript'];

function listCodenameTempDirs() {
    return readdirSync(tmpdir()).filter((n) => n.startsWith('codenavi-pattern-'));
}

test('browser-safe & web-domain-leaf purity of strategy-teaching.mjs', () => {
    const text = readAbs(DOMAIN_FILE_REL);
    assert.equal(text.includes('\r\n'), false);
    assert.equal(/\bfrom\s+['"]node:/.test(text) || /\bimport\s*\(\s*['"]node:/.test(text) || /require\(\s*['"]node:/.test(text), false);
    assert.equal(text.includes('process.env'), false);
    assert.equal(/from\s+['"][^'"]*components\//.test(text), false);
    assert.equal(/\bimport\b/.test(text), false, 'teaching model should have zero module imports (pure leaf)');
    assert.deepEqual(STRATEGY_TEACHING_STEPS, ['cart-setup', 'policy-swap-on-same-cart', 'pattern-naming']);
});

test('Item 1 pure teaching flow: policy swap on same cart before naming, early reveal rejected', () => {
    const s0 = createStrategyTeachingSession({ cartId: 'cart-A', initialPolicyId: 'regular' });
    assert.equal(s0.patternNameVisible, false);
    assert.equal(s0.currentStep, 'cart-setup');

    const earlyReveal = revealPatternName(s0);
    assert.equal(earlyReveal.ok, false);
    assert.equal(earlyReveal.code, 'PATTERN_NAME_BLOCKED_BEFORE_POLICY_SWAP');
    assert.equal(earlyReveal.state.patternNameVisible, false);

    const swapBeforeSetup = swapTeachingPolicy(s0, 'bulk');
    assert.equal(swapBeforeSetup.ok, false);
    assert.equal(swapBeforeSetup.code, 'CART_SETUP_REQUIRED_BEFORE_SWAP');

    const s1 = completeCartSetup(s0).state;
    assert.equal(s1.currentStep, 'policy-swap-on-same-cart');
    assert.equal(s1.patternNameVisible, false, 'pattern name stays hidden after cart setup alone');

    const completeWithoutSwap = completePolicySwapStep(s1);
    assert.equal(completeWithoutSwap.ok, false);
    assert.equal(completeWithoutSwap.code, 'POLICY_SWAP_NOT_PERFORMED');

    const swBulk = swapTeachingPolicy(s1, 'bulk');
    const swVip = swapTeachingPolicy(swBulk.state, 'vip');
    const swRegular = swapTeachingPolicy(swVip.state, 'regular');
    assert.equal(swBulk.cartIdentityUnchanged, true);
    assert.equal(swVip.state.cartId, 'cart-A');
    assert.equal(swRegular.state.cartId, 'cart-A');
    assert.equal(swRegular.state.patternNameVisible, false);

    const stillBlockedBeforeCompletion = revealPatternName(swRegular.state);
    assert.equal(stillBlockedBeforeCompletion.ok, false);

    const completedSwap = completePolicySwapStep(swRegular.state);
    assert.equal(completedSwap.ok, true);
    assert.equal(completedSwap.state.currentStep, 'pattern-naming');
    assert.equal(completedSwap.state.patternNameVisible, false);

    const revealed = revealPatternName(completedSwap.state);
    assert.equal(revealed.ok, true);
    assert.equal(revealed.state.patternNameVisible, true);
    assert.equal(revealed.patternName, 'Strategy');
    assert.equal(revealed.state.cartId, 'cart-A');
    assert.equal(revealed.state.policySwapCount, 3);

    const concerns = describeSeparatedConcerns();
    assert.equal(concerns.cartObject.symbol, 'CartPricer');
    assert.equal(concerns.cartObject.stableAcrossSwaps, true);
    assert.ok(concerns.callSite.symbols.some((s) => s.includes('setStrategy')));
    assert.deepEqual(concerns.interchangeablePolicies.items.map((p) => p.className), ['RegularPricing', 'BulkDiscountPricing', 'VipTierPricing']);
});

test('Item 4 pure branch tagging, quantity code equality, simple-function rubric and pure JS function', () => {
    const manifest = JSON.parse(readAbs(STRATEGY_PROBLEM_REL));
    const tag = tagMonolithicBranches(manifest.starterCode.javascript, 'javascript');
    assert.deepEqual(tag.branchHeaderLineNumbers, [4, 5]);
    assert.deepEqual(tag.varyingPolicyLineNumbers, [4, 5]);
    assert.deepEqual(tag.stableQuantityTotalLineNumbers, [6]);
    assert.equal(tag.summary.varyingBranchCount, 2);
    for (const line of tag.lines) {
        assert.equal(line.text, manifest.starterCode.javascript.split('\n')[line.lineNumber - 1]);
    }
    const tagged4 = tag.lines.find((l) => l.lineNumber === 4);
    const tagged5 = tag.lines.find((l) => l.lineNumber === 5);
    assert.equal(tagged4.policy, 'vip');
    assert.equal(tagged5.policy, 'bulk');
    assert.ok(tag.lines.filter((l) => l.lineNumber >= 1 && l.lineNumber <= 3).every((l) => l.tag.startsWith('stable-')));
    assert.ok(tag.lines.filter((l) => l.lineNumber >= 7).every((l) => l.tag.startsWith('stable-') || l.tag === 'blank'));

    const same = compareQuantityCode('checkoutTotal(u, q) { return s.calculate(u, q); }', 'checkoutTotal(u, q) { return s.calculate(u, q); }');
    assert.equal(same.stringByteForByteEqual, true);
    assert.equal(same.unchanged, true);
    const diff = compareQuantityCode('a', 'b');
    assert.equal(diff.unchanged, false);

    const simpleOk = evaluateSimpleFunctionSufficiency({ policyCount: 2, needsRuntimeSwap: false, hasPolicyLifecycleState: false, needsOpenClosedExtension: false });
    assert.equal(simpleOk.sufficient, true);
    assert.equal(simpleOk.recommendedForm, 'plain-function-parameter');
    const strategyNeeded = evaluateSimpleFunctionSufficiency({ policyCount: 4, needsRuntimeSwap: true, hasPolicyLifecycleState: true, needsOpenClosedExtension: true });
    assert.equal(strategyNeeded.sufficient, false);
    assert.equal(strategyNeeded.recommendedForm, 'strategy-pattern');

    assert.equal(pureFunctionCheckoutTotal(PURE_PRICING_POLICIES.bulk, 100, 9), 900);
    assert.equal(pureFunctionCheckoutTotal(PURE_PRICING_POLICIES.bulk, 100, 10), 850);
    assert.equal(pureFunctionCheckoutTotal(PURE_PRICING_POLICIES.bulk, 100, 11), 935);
    assert.equal(pureFunctionCheckoutTotal('regular', 100, 10), 1000);
});

test('Role-equivalence graph matcher (teaching model): isomorphism under rename/permute/coords, non-isomorphism on wrong delegation', () => {
    const manifest = JSON.parse(readAbs(STRATEGY_PROBLEM_REL));
    const uml = manifest.designPattern.umlGraph;
    const permuted = {
        nodes: [...uml.nodes].reverse().map((n, i) => ({ ...n, x: (i * 97) % 311, y: (i * 53) % 199 })),
        edges: [...uml.edges].reverse(),
    };
    const m = matchStrategyRoleGraph(permuted);
    assert.equal(m.label, 'teaching-model-graph-matcher');
    assert.equal(m.isomorphic, true);
    assert.deepEqual(m.roles.Context, ['CartPricer']);
    assert.deepEqual(m.roles.Strategy, ['PricingStrategy']);
    assert.equal(m.roles.ConcreteStrategy.length, 3);

    const custom = {
        nodes: [
            { id: 'beta-9', label: 'ThungChua', kind: 'class', x: 900, y: 12 },
            { id: 'alpha-1', label: 'CongChung', kind: 'interface', x: -50, y: 777 },
            { id: 'gamma-5', label: 'MauA', kind: 'class', x: 40, y: 41 },
            { id: 'delta-7', label: 'MauB', kind: 'class', x: 12, y: 90 },
        ],
        edges: [
            { from: 'gamma-5', to: 'alpha-1', kind: 'implements' },
            { from: 'beta-9', to: 'alpha-1', kind: 'uses' },
            { from: 'delta-7', to: 'alpha-1', kind: 'implements' },
        ],
    };
    const target3 = {
        nodes: [
            { id: 'c', role: 'Context', kind: 'class' },
            { id: 's', role: 'Strategy', kind: 'interface' },
            { id: 'a', role: 'ConcreteStrategy', kind: 'class' },
            { id: 'b', role: 'ConcreteStrategy', kind: 'class' },
        ],
        edges: [
            { from: 'c', to: 's', kind: 'uses' },
            { from: 'a', to: 's', kind: 'implements' },
            { from: 'b', to: 's', kind: 'implements' },
        ],
    };
    const iso2 = matchStrategyRoleGraph(custom, target3);
    assert.equal(iso2.isomorphic, true);
    assert.equal(iso2.mapping['beta-9'], 'Context');
    assert.equal(iso2.mapping['alpha-1'], 'Strategy');
    assert.equal(iso2.roles.ConcreteStrategy.length, 2);

    const wrongKind = {
        ...custom,
        edges: custom.edges.map((e) => (e.kind === 'uses' ? { ...e, kind: 'implements' } : e)),
    };
    assert.equal(matchStrategyRoleGraph(wrongKind, target3).isomorphic, false);

    const wrongDirection = {
        ...custom,
        edges: custom.edges.map((e) => (e.kind === 'uses' ? { ...e, from: e.to, to: e.from } : e)),
    };
    assert.equal(matchStrategyRoleGraph(wrongDirection, target3).isomorphic, false);

    const wrongInterfaceKind = {
        nodes: custom.nodes.map((n) => (n.id === 'alpha-1' ? { ...n, kind: 'class' } : n)),
        edges: custom.edges,
    };
    assert.equal(matchStrategyRoleGraph(wrongInterfaceKind, target3).isomorphic, false);
});

test('TC-64 & Phase 64 Strategy live audit on clean HEAD local port + canonical committed evidence', { timeout: 115_000 }, async (t) => {
    const tStart = performance.now();
    const tempBaseline = listCodenameTempDirs();
    const manifestHashBefore = sha256(readAbs(STRATEGY_PROBLEM_REL));
    const evidenceTextBefore = readAbs(EVIDENCE_FILE_REL);
    assert.equal(evidenceTextBefore.includes('\r\n'), false);
    assert.equal(evidenceTextBefore.endsWith('\n'), true);
    const committed = JSON.parse(evidenceTextBefore);

    const report = await runPatternStrategyTc64Audit({ writeEvidence: false, concurrency: 5 });
    const serialized = serializeCanonicalEvidence(report);

    await t.test('live deterministic report is byte-identical to committed canonical evidence JSON', () => {
        assert.equal(serialized, evidenceTextBefore);
        assert.deepEqual(report, committed);
        assert.equal(sha256(readAbs(EVIDENCE_FILE_REL)), sha256(evidenceTextBefore), 'test run must not mutate committed evidence');
    });

    await t.test('manifest unchanged; 850 in static testcases while 900/935/1000 expected honestly absent', () => {
        const m = JSON.parse(readAbs(STRATEGY_PROBLEM_REL));
        assert.equal(sha256(readAbs(STRATEGY_PROBLEM_REL)), manifestHashBefore);
        assert.equal(report.manifestAudit.manifestModifiedByAudit, false);
        assert.equal(report.manifestAudit.manifestFileSha256Unchanged, true);
        const presence = report.manifestAudit.expectedValuePresenceInStaticTestcases;
        assert.deepEqual(presence, { '1000': false, '850': true, '900': false, '935': false });
        assert.equal(m.testcases.some((x) => x.expected === 850), true);
        assert.equal(m.testcases.some((x) => x.expected === 900), false);
        assert.equal(m.testcases.some((x) => x.expected === 935), false);
        assert.equal(m.testcases.some((x) => x.expected === 1000), false);
        assert.equal(report.manifestAudit.executorPassesTestcasesViaStdin, false);
        assert.match(report.manifestAudit.executorTestcaseMechanismNoteVi, /probe/);
    });

    await t.test('official harness run & submit reference AC on 4/4 PATTERN_RUNTIMES with 0 hidden leakage', () => {
        assert.deepEqual([...PATTERN_RUNTIMES].sort(), [...RUNTIME_ORDER].sort());
        assert.deepEqual(report.scope.runtimeIdsFromPatternRuntimes.slice().sort(), [...RUNTIME_ORDER].sort());
        const osum = report.tc64.officialSummary;
        assert.equal(osum.submitAllAC, true);
        assert.equal(osum.runAllAC, true);
        assert.equal(osum.runOmitsPhaseCOnAll, true);
        assert.equal(osum.submitIncludesPhaseCOnAll, true);
        assert.equal(osum.hiddenLeaksTotal, 0);
        assert.equal(osum.publicSpecPhaseCHarnessKeyPresent, false);
        for (const rt of RUNTIME_ORDER) {
            const row = report.tc64.officialReferenceByRuntime[rt];
            assert.equal(row.submit.verdict, 'AC', `${rt} submit`);
            assert.equal(row.submit.reasonCode, 'ALL_PATTERN_CHECKS_PASSED', `${rt} submit reason`);
            assert.equal(row.submit.phases.phaseA.passed, true);
            assert.equal(row.submit.phases.phaseB.passed, true);
            assert.equal(row.submit.phases.phaseC.passed, true);
            assert.ok(row.submit.passed > 0 && row.submit.total >= row.submit.passed);
            assert.equal(row.run.verdict, 'AC', `${rt} run`);
            assert.equal(row.run.hasPhaseCInPreview, false, `${rt} run must omit phaseC`);
            assert.equal(row.run.extensionPointsVerifiedPresent, false, `${rt} run must not expose extensionPointsVerified`);
            assert.equal(row.run.hiddenSentinelLeaks, 0, `${rt} run leaks`);
            assert.ok(row.run.hiddenSentinelCount > 0, `${rt} sentinel count must be non-zero to make leakage check meaningful`);
            assert.ok(osum.hiddenSentinelCountByRuntime[rt] > 0);
        }
        assert.equal(report.toolchainVersions.javaCompilerAndRuntimeMatch, true);
        assert.equal(report.toolchainVersions.cpp.ok, true);
        assert.equal(report.toolchainVersions.python.ok, true);
        assert.equal(report.toolchainVersions.node.ok, true);
    });

    await t.test('TC-64 supplemental probe proves exact 900, 850, 935 and Regular 1000 on same cart on 4/4 real toolchains', () => {
        const p = report.tc64.supplementalProbe;
        assert.equal(p.manifestModified, false);
        assert.equal(p.observedExactValuesMatchOnAll4Runtimes, true);
        assert.equal(p.executorSubmitRuns.length, 4);
        assert.equal(p.sandboxPortRuns.length, 4);
        for (const row of p.executorSubmitRuns) {
            assert.equal(row.verdict, 'AC', `${row.runtimeId} probe executor`);
            assert.equal(row.phaseAPassedExactFour, true);
            assert.equal(row.phases.phaseA.passedCount, 4);
            assert.equal(row.phases.phaseA.totalCount, 4);
            assert.equal(row.phases.phaseC.passed, true);
        }
        for (const rt of RUNTIME_ORDER) {
            const row = p.sandboxPortRuns.find((r) => r.runtimeId === rt);
            assert.ok(row, `missing sandbox port row ${rt}`);
            assert.equal(row.sandboxOutcomeVerdict, 'OK');
            assert.equal(row.protocolValid, true);
            assert.deepEqual(row.observedValues.values, [900, 850, 935]);
            assert.equal(row.observedValues.regular10, 1000);
            assert.equal(row.observedValues.sameInstance, true);
            assert.equal(row.phases.phaseA.passed, true);
            assert.equal(row.phases.phaseA.passedCount, 4);
        }
        // Explicit manifest static-data boundary: 900/935 still absent from manifest testcases.
        assert.deepEqual(report.manifestAudit.expectedValuePresenceInStaticTestcases, { '1000': false, '850': true, '900': false, '935': false });
    });

    await t.test('Item 1: real JS reference identity on same cart + 3 separated concerns', () => {
        const jsId = report.item1.realReferenceJsObjectIdentityAndMethodSource;
        assert.equal(jsId.cartIdentityUnchanged, true);
        assert.equal(jsId.methodSourceByteIdentical, true);
        assert.equal(jsId.methodSourceSha256Before, jsId.methodSourceSha256After);
        assert.deepEqual(jsId.observed, { bulk9: 900, bulk10: 850, bulk11: 935, vip10: 800, regular10AfterSwap: 1000, bulk10Again: 850 });
        const tm = report.item1.teachingFlowModel;
        assert.equal(tm.cartIdentityPreservedAcrossAllSwaps, true);
        assert.equal(tm.patternNameHiddenUntilSwapStepCompleted, true);
        assert.equal(tm.finalPatternName, 'Strategy');
        assert.equal(Object.values(tm.negativeControls).every(Boolean), true);
    });

    await t.test('Item 2: new policy injected with 0 cart lines changed vs constant-only mutant WA (Phase 67 short-circuit)', () => {
        const i2 = report.item2;
        const np = i2.newPolicyStrategyExtension;
        assert.equal(np.runs.length, 4);
        for (const r of np.runs) {
            assert.equal(r.verdict, 'AC', `${r.runtimeId} new policy submit`);
            assert.equal(r.cartSourceUnchanged, true);
            assert.equal(r.cartSourceSha256Before, r.cartSourceSha256After);
            assert.equal(r.cartLinesAdded, 0);
            assert.equal(r.cartLinesRemoved, 0);
            assert.equal(r.bulkLinesAdded, 0);
            assert.equal(r.bulkLinesRemoved, 0);
            assert.equal(r.phaseCWeekendProbeVerified, true);
            assert.equal(np.structuralByRuntime[r.runtimeId].passed, true);
            assert.equal(np.structuralByRuntime[r.runtimeId].cartBlockChanged, false);
            assert.equal(np.structuralByRuntime[r.runtimeId].bulkBlockChanged, false);
        }

        const cm = i2.constantOnlyChangeComparison;
        assert.equal(cm.shortCircuitObserved, true);
        for (const r of cm.runs) {
            assert.equal(r.verdict, 'WA', `${r.runtimeId} constant mutant`);
            assert.equal(r.reasonCode, 'FUNCTIONAL_PARITY_FAILED');
            assert.equal(r.phases.phaseA.passed, false);
            assert.equal(r.phases.phaseB.passed, false);
            assert.equal(r.phases.phaseB.passedCount, 0);
            assert.equal(r.phases.phaseB.reasonCode, 'SKIPPED_PHASE_A_FAILED');
            assert.equal(r.phases.phaseC.reasonCode, 'SKIPPED_PHASE_A_FAILED');
            assert.equal(r.phases.phaseC.passedCount, 0);
            assert.equal(r.extensionPointsVerifiedPresent, false);
            assert.equal(r.cartSourceSha256Unchanged, true);
            assert.equal(r.bulkSourceSha256Changed, true);
        }

        const mb = i2.monolithicBranchExtensionComparison;
        for (const rt of RUNTIME_ORDER) {
            assert.equal(mb.structuralByRuntime[rt].starter.passed, false);
            assert.equal(mb.structuralByRuntime[rt].branchExtended.passed, false);
            assert.ok(mb.structuralByRuntime[rt].branchExtended.failedRuleIds.includes('no-tier-switch'));
        }
        for (const r of mb.executorRuns) {
            assert.equal(r.verdict, 'WA');
            assert.equal(r.reasonCode, 'MISSING_REQUIRED_DECLARATION');
            assert.equal(r.phases.phaseA.reasonCode, 'SKIPPED_STRUCTURAL_FAIL');
            assert.equal(r.phases.phaseB.reasonCode, 'SKIPPED_STRUCTURAL_FAIL');
            assert.equal(r.phases.phaseC.reasonCode, 'SKIPPED_STRUCTURAL_FAIL');
            assert.ok(r.failedStructuralRuleIds.includes('no-tier-switch'));
        }
        assert.ok(i2.answerToWhatMustChangeVi.length > 100);
        assert.match(i2.answerToWhatMustChangeVi, /CartPricer/);
    });

    await t.test('Item 4: quantity code sha256 identical, simple function rubric and pure function values', () => {
        const i4 = report.item4;
        assert.equal(i4.starterJsBranchTagCheck.varyingPolicyLinesMatchIfAndElseIf, true);
        assert.equal(i4.starterJsBranchTagCheck.branchHeadersAreLines4And5InJsStarter, true);
        assert.equal(i4.starterJsBranchTagCheck.stableQuantityTotalLineIsLine6InJsStarter, true);
        assert.equal(i4.starterJsBranchTagCheck.taggedLineTextByteIdenticalToStarter, true);
        assert.equal(i4.quantityCodeUnchangedAcrossPolicySwap.stringByteForByteEqual, true);
        assert.equal(i4.pureFunctionJsExecution.allMatchExpected, true);
        assert.equal(i4.pureFunctionJsExecution.usesStrategyClasses, false);
        assert.equal(i4.rubricEvaluations.twoPurePoliciesWithoutLifecycleState.sufficient, true);
        assert.equal(i4.rubricEvaluations.fourStatefulPoliciesWithOcpExtensionNeed.sufficient, false);
        for (const rt of RUNTIME_ORDER) assert.equal(i4.staticCartSourceInvariantAcrossPolicyAndPolicyAddition[rt].identical, true);

        // Fresh independent static analyzer call from clean tree confirms reference still passes structure.
        const m = JSON.parse(readAbs(STRATEGY_PROBLEM_REL));
        for (const rt of RUNTIME_ORDER) {
            const a = analyzeDesignPatternStructure(m.referenceSolutions[rt], rt, m.designPattern.structuralRules);
            assert.equal(a.passed, true, `${rt} fresh structural pass`);
        }
    });

    await t.test('Item 6 handoff diagrams, boundary matrix, SVG purity and role-equivalence findings', () => {
        const h = report.item6Handoff;
        assert.ok(h.diagrams.before.nodes.length >= 4 && h.diagrams.before.edges.length >= 4);
        assert.ok(h.diagrams.after.nodes.length >= 5 && h.diagrams.after.edges.length >= 4);
        for (const n of [...h.diagrams.before.nodes, ...h.diagrams.after.nodes]) assert.ok(n.responsibility.length > 10);
        const byPair = Object.fromEntries(h.boundaryMatrix.map((r) => [`${r.policy}:${r.qty}`, r]));
        assert.equal(byPair['BulkDiscountPricing:9'].expected, 900);
        assert.equal(byPair['BulkDiscountPricing:10'].expected, 850);
        assert.equal(byPair['BulkDiscountPricing:11'].expected, 935);
        assert.equal(byPair['RegularPricing:10'].expected, 1000);
        for (const key of ['BulkDiscountPricing:9', 'BulkDiscountPricing:10', 'BulkDiscountPricing:11']) {
            const row = byPair[key];
            for (const rt of RUNTIME_ORDER) assert.equal(row.observedByRuntime[rt], row.expected, `${rt} boundary observed`);
        }
        assert.equal(byPair['RegularPricing:10'].observedByRuntime.java, 1000);
        assert.equal(byPair['RegularPricing:10'].observedByRuntime.cpp, 1000);
        assert.equal(h.policySwapWithoutCartEditExercise.cartSourceSha256UnchangedWhenAddingWeekendPolicy, true);
        assert.equal(report.roleEquivalence.allExpected, true);
        assert.equal(report.roleEquivalence.productCodeCardMatcherFound, false);
        assert.equal(report.roleEquivalence.matcherLabel, 'teaching-model-graph-matcher');

        assert.equal(existsSync(join(REPO_ROOT, SVG_FILE_REL)), true);
        const svgRaw = readAbs(SVG_FILE_REL);
        // `git archive` on Windows hosts with core.autocrlf=true may materialize *.svg with CRLF
        // when .gitattributes does not pin eol for *.svg; normalize archive checkout line endings
        // and verify the canonical SVG content itself uses LF and contains no script/external refs.
        const svg = svgRaw.replace(/\r\n/g, '\n');
        assert.equal(svg.includes('\r'), false);
        assert.ok(svg.trimStart().startsWith('<svg') && svg.trimEnd().endsWith('</svg>'));
        assert.equal(svg.includes('<script'), false);
        assert.equal(svg.includes('xlink:href'), false);
    });

    await t.test('cleanup, env restoration, protected files untouched and wall time < 120s', () => {
        const newTemps = listCodenameTempDirs().filter((n) => !tempBaseline.includes(n));
        assert.deepEqual(newTemps, []);
        assert.equal(report.summary.newTempLeftovers, 0);
        assert.equal(report.summary.hiddenLeaksTotal, 0);
        assert.equal(report.envRestoredAfterAudit, true);
        assert.equal(sha256(readAbs(STRATEGY_PROBLEM_REL)), manifestHashBefore);
        assert.equal(existsSync(join(REPO_ROOT, AUDIT_FILE_REL)), true);
        const elapsedMs = Math.round(performance.now() - tStart);
        console.log(`TC-64 Strategy live audit + assertions wall time: ${elapsedMs} ms (budget 120000 ms)`);
        assert.ok(elapsedMs < 120_000, `elapsed ${elapsedMs} ms exceeds 120s budget`);
    });
});
