import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import {
    REPO_ROOT,
    findLeftoverPatternTempProcesses,
    runPatternScenariosAudit,
} from '../../infra/release/pattern-scenarios-audit.mjs';
import { listPatternTempDirs } from '../../infra/release/pattern-curriculum-audit.mjs';
import { analyzeDesignPatternStructure } from '../../packages/judge-patterns/src/structural-analyzer.ts';
import { renderPatternVerdict } from '../../apps/web/src/components/pattern-studio/verdict.mjs';
import {
    PATTERN_DECISION_CARDS,
    runDecisionCounterexample,
} from '../spec-models/domain/pattern-scenarios/structure-decisions.mjs';
import {
    renderTextTimeline,
    renderStateTransitionTable,
} from '../spec-models/domain/pattern-scenarios/behavior-timeline.mjs';
import {
    projectPatternVerdict,
} from '../spec-models/domain/pattern-scenarios/verdict-projection.mjs';

const sha256 = (s) => createHash('sha256').update(s, 'utf8').digest('hex');
const readAbs = (p) => readFileSync(join(REPO_ROOT, p), 'utf8');

const DOMAIN_DIR_REL = 'tests/spec-models/domain/pattern-scenarios';
const OWN_NEW_FILES = [
    'tests/spec-models/domain/pattern-scenarios/snapshot-utils.mjs',
    'tests/spec-models/domain/pattern-scenarios/structure-decisions.mjs',
    'tests/spec-models/domain/pattern-scenarios/behavior-timeline.mjs',
    'tests/spec-models/domain/pattern-scenarios/circuit-breaker-model.mjs',
    'tests/spec-models/domain/pattern-scenarios/refactor-practice.mjs',
    'tests/spec-models/domain/pattern-scenarios/verdict-projection.mjs',
    'tests/spec-models/domain/pattern-scenarios/index.mjs',
    'infra/release/pattern-scenarios-audit.mjs',
    'tests/infra/pattern-scenarios-tc65-68.test.mjs',
    'docs/pattern-scenarios-65-68.md',
];
const PROTECTED_REFERENCE_FILES = [
    'packages/judge-patterns/src/structural-analyzer.ts',
    'packages/judge-patterns/src/harness.ts',
    'packages/judge-patterns/src/executor.ts',
    'apps/web/src/components/pattern-studio/verdict.mjs',
    'infra/release/pattern-curriculum-audit.mjs',
    'tests/infra/pattern-curriculum-tc69.test.mjs',
    'docs/pattern-curriculum-tc69.md',
    'infra/release/pattern-transfer-scenarios-v1.json',
];

function filesUnderDomain() {
    return readdirSync(join(REPO_ROOT, DOMAIN_DIR_REL))
        .filter((f) => f.endsWith('.mjs'))
        .map((f) => `${DOMAIN_DIR_REL}/${f}`);
}

test('browser-safe & layering: domain/pattern-scenarios has no node:*, process.env or components/ import', () => {
    const files = filesUnderDomain();
    assert.ok(files.includes(`${DOMAIN_DIR_REL}/index.mjs`));
    for (const rel of files) {
        const text = readAbs(rel);
        assert.equal(/\bfrom\s+['"]node:/.test(text) || /\bimport\s*\(\s*['"]node:/.test(text) || /require\(\s*['"]node:/.test(text), false, `${rel} imports node:*`);
        assert.equal(text.includes('process.env'), false, `${rel} references process.env`);
        assert.equal(/from\s+['"][^'"]*components\//.test(text), false, `${rel} imports components/ (violates web-domain-leaf)`);
        assert.equal(/from\s+['"][^'"]*apps\/api\//.test(text), false, `${rel} imports apps/api (violates web-http-only)`);
        assert.ok(!text.includes('\r\n'), `${rel} must use LF endings`);
    }
});

test('audit module and protected files are pure on import / present without side effects', async () => {
    const protectedBefore = Object.fromEntries(PROTECTED_REFERENCE_FILES.map((f) => [f, sha256(readAbs(f))]));
    // Fresh dynamic import (already cached or first import) must not change protected files.
    const mod = await import(pathToFileURL(join(REPO_ROOT, 'infra/release/pattern-scenarios-audit.mjs')).href);
    assert.equal(typeof mod.runPatternScenariosAudit, 'function');
    assert.equal(typeof renderPatternVerdict, 'function', 'real verdict.mjs exports renderPatternVerdict');
    const protectedAfter = Object.fromEntries(PROTECTED_REFERENCE_FILES.map((f) => [f, sha256(readAbs(f))]));
    assert.deepEqual(protectedAfter, protectedBefore);
});

test('TC-65..TC-68 offline audit (domain models + real local-toolchain-port + real structural analyzer + real verdict.mjs)', { timeout: 110_000 }, async (t) => {
    const tStart = performance.now();
    const tempBaseline = listPatternTempDirs();
    const protectedBefore = Object.fromEntries(PROTECTED_REFERENCE_FILES.map((f) => [f, sha256(readAbs(f))]));
    const ownExistingBefore = Object.fromEntries(
        OWN_NEW_FILES.filter((f) => existsSync(join(REPO_ROOT, f))).map((f) => [f, sha256(readAbs(f))]),
    );

    // Pure domain report used inside tests runs only inside this test body (never on module import).
    const report = await runPatternScenariosAudit({ writeReports: true, concurrency: 5 });
    const { tc65, tc66, tc67, tc68 } = report;

    await t.test('TC-65: Decorator 4 -> 18 vs 14 with real call traces and class checks', () => {
        const d = tc65.domainModels.decorator;
        assert.equal(d.input, 4);
        assert.equal(d.orders[0].result, 18);
        assert.equal(d.orders[1].result, 14);
        assert.equal(d.timesThreeOuterAddTwoInner, 18);
        assert.equal(d.addTwoOuterTimesThreeInner, 14);
        assert.equal(d.classCheck.timesThreeOuterOfAddTwo, 18);
        assert.equal(d.classCheck.addTwoOuterOfTimesThree, 14);
        assert.equal(d.orderMatters, true);
        assert.equal(d.changedCallOrderTrace, true);
        assert.deepEqual(d.orders[0].outerToInner, ['TimesThree', 'AddTwo']);
        assert.deepEqual(d.orders[1].outerToInner, ['AddTwo', 'TimesThree']);
        assert.deepEqual(d.orders[0].callTrace.slice(0, 2), ['TimesThree.enter(4)', 'AddTwo.enter(4)']);
        assert.deepEqual(d.orders[0].callTrace.slice(-2), ['AddTwo.apply(+2):4->6', 'TimesThree.apply(*3):6->18']);
        assert.deepEqual(d.orders[1].callTrace.slice(-2), ['TimesThree.apply(*3):4->12', 'AddTwo.apply(+2):12->14']);
        assert.equal(d.orders[0].callerPath[0], 'Client');
    });

    await t.test('TC-65: Prototype deep copy independent on nested state vs shallow alias flagged SHARED_STATE_ALIAS', () => {
        const p = tc65.domainModels.prototype;
        assert.equal(p.independent.code, 'INDEPENDENT_DEEP_CLONE');
        assert.equal(p.independent.independent, true);
        assert.equal(p.independent.originalChanged, false);
        assert.deepEqual(p.independent.sharedReferencePaths, []);
        assert.deepEqual(p.independent.originalAfter, p.independent.originalBefore);
        assert.equal(p.independent.copyAfter.env.PORT, '8080');
        assert.deepEqual(p.independent.copyAfter.volumes, ['/app', '/data']);
        assert.deepEqual(p.independent.copyAfter.nested.ports, [8080, 9090]);

        const sc = p.sharedStateCounterexample;
        assert.equal(sc.code, 'SHARED_STATE_ALIAS');
        assert.equal(sc.originalChanged, true);
        assert.equal(sc.sharedStateAliasDetected, true);
        assert.equal(sc.shallowOriginalWasMutated, true);
        for (const key of ['env', 'volumes', 'nested']) assert.ok(sc.sharedReferencePaths.includes(key), `missing shared path ${key}`);
        assert.equal(sc.originalAfterMutation.env.PORT, '9999');
        assert.deepEqual(sc.originalAfterMutation.volumes, ['/app', '/shared']);
        assert.deepEqual(sc.originalAfterMutation.nested.ports, [8080, 3000]);
        assert.equal(p.prototypeRegistryModel.originalTemplateUnchanged, true);
        // Repo Prototype reference 04 also passes real manifest driver.
        assert.equal(tc65.domainModels.prototypeReferenceJs.verdict, 'AC');
        assert.equal(tc65.domainModels.prototypeReferenceJs.phases.phaseA.passed, true);
        assert.equal(tc65.domainModels.prototypeReferenceJs.phases.phaseB.passed, true);
    });

    await t.test('TC-65: 9 decision cards complete, unique changeAxis within creational group, all counterexamples run', () => {
        const cards = PATTERN_DECISION_CARDS;
        assert.equal(cards.length, 9);
        assert.equal(tc65.domainModels.decisionCards.length, 9);
        const expectedIds = ['factory-method', 'abstract-factory', 'builder', 'prototype', 'adapter', 'decorator', 'proxy', 'composite', 'facade'];
        assert.deepEqual(cards.map((c) => c.patternId), expectedIds);
        const creational = cards.filter((c) => c.family === 'creational').map((c) => c.patternId);
        assert.deepEqual(creational, ['factory-method', 'abstract-factory', 'builder', 'prototype']);
        assert.equal(new Set(creational.map((id) => cards.find((c) => c.patternId === id).changeAxis)).size, 4);

        for (const c of cards) {
            assert.equal(typeof c.patternId, 'string');
            assert.ok(c.patternId.trim().length > 0, `${c.patternId} patternId empty`);
            for (const field of ['changeAxis', 'constraint', 'choice', 'callerContract', 'confusableAlternative', 'rejectionReason', 'callerPathEffect']) {
                assert.equal(typeof c[field], 'string', `${c.patternId}.${field} must be string`);
                assert.ok(c[field].trim().length > 10, `${c.patternId}.${field} too short`);
            }
            assert.ok(Array.isArray(c.callerPath) && c.callerPath.length >= 4, `${c.patternId} callerPath must trace client to real object`);
            assert.equal(c.callerPath[0], 'Client');
            assert.ok(c.counterexample && typeof c.counterexample.id === 'string' && c.counterexample.expected && typeof c.counterexample.expected === 'object');
            const direct = runDecisionCounterexample(c.patternId);
            assert.deepEqual(direct, c.counterexample.expected, `counterexample ${c.patternId} executable output drifted`);
        }
        const runs = tc65.domainModels.decisionCounterexampleRuns;
        assert.equal(runs.length, 9);
        for (const r of runs) {
            assert.equal(r.matchesExpected, true, `counterexample failed: ${r.patternId}`);
            assert.deepEqual(r.actual, r.expected);
        }
        // Explicit key counterexample numbers.
        const af = runs.find((r) => r.patternId === 'abstract-factory').actual;
        assert.equal(af.mixedFamilyAssembly.familyConsistent, false);
        assert.equal(af.familyFactoryAssembly.familyConsistent, true);
        const fac = runs.find((r) => r.patternId === 'facade').actual;
        assert.equal(fac.directSubsystemCalls.stockAfterFailure, 1);
        assert.equal(fac.facadeOrchestration.stockAfterCompensation, 4);
        assert.equal(tc65.domainModels.stressScenarios.wrongFamilyAssembly.detected, true);
        assert.equal(tc65.domainModels.stressScenarios.sharedPrototypeStateEdit.detected, true);
        assert.equal(tc65.domainModels.stressScenarios.decoratorOrderSwap.detected, true);
        assert.equal(tc65.domainModels.equivalentModelCheck.allOutputsEqual, true);
    });

    await t.test('TC-65: 15-slug map verified from content/problems/design-patterns and catalog.json (problem.json real name)', () => {
        const cm = tc65.catalogMap;
        assert.equal(cm.directorySlugCount, 15);
        assert.equal(cm.catalogCount, 15);
        assert.equal(cm.all15SlugsMatch, true);
        assert.equal(cm.allManifestJsonAbsent, true, 'repo stores problem.json, not manifest.json');
        assert.deepEqual(cm.levelIds, [53, 54, 55, 56, 57, 58, 59, 60, 61, 62, 63, 64, 65, 66, 67]);
    });

    await t.test('TC-65: idiomatic structural variants on 4 runtimes (13 passing variants all structural-pass + real AC)', () => {
        const s = tc65.structuralIdiomatic;
        assert.equal(s.totalPassingVariantsTried, 13);
        assert.equal(s.passingVariantsAllStructuralPassAndAC, true);
        assert.deepEqual(s.passingVariantsCountByRuntime.python, {
            passingVariantsTried: 4, passingVariantsStructuralAndBehavioralAC: 4,
            falsePositiveProbesTried: 3, confirmedFalsePositives: 3, totalVariantsTried: 7,
        });
        assert.deepEqual(s.passingVariantsCountByRuntime.javascript, {
            passingVariantsTried: 4, passingVariantsStructuralAndBehavioralAC: 4,
            falsePositiveProbesTried: 1, confirmedFalsePositives: 1, totalVariantsTried: 5,
        });
        assert.deepEqual(s.passingVariantsCountByRuntime.java, {
            passingVariantsTried: 3, passingVariantsStructuralAndBehavioralAC: 3,
            falsePositiveProbesTried: 0, confirmedFalsePositives: 0, totalVariantsTried: 3,
        });
        assert.deepEqual(s.passingVariantsCountByRuntime.cpp, {
            passingVariantsTried: 2, passingVariantsStructuralAndBehavioralAC: 2,
            falsePositiveProbesTried: 0, confirmedFalsePositives: 0, totalVariantsTried: 2,
        });
        for (const c of s.passingCases) {
            assert.equal(c.structuralAnalysis.passed, true, `${c.id} structural`);
            assert.equal(c.execution.verdict, 'AC', `${c.id} verdict`);
            assert.equal(c.execution.reasonCode, 'ALL_PATTERN_CHECKS_PASSED');
            assert.equal(c.execution.phases.phaseA.passed, true);
            assert.equal(c.execution.phases.phaseB.passed, true);
            if (c.purpose === 'submit') assert.equal(c.execution.phases.phaseC.passed, true);
            else assert.equal(Object.hasOwn(c.execution.phases, 'phaseC'), false);
        }
        // Scope honesty: only assert count on these 17 tested variants, never universal 0-FP claim.
        assert.equal(s.confirmedFalsePositiveCount, 4);
        assert.match(s.scopeNote, /KHÔNG tuyên bố/);
    });

    // Explicit named regression tests for the 4 proven false positives (oracle NOT modified).
    const expectedFpReasons = {
        REGRESSION_KNOWN_FALSE_POSITIVE_PY_DUCK_PRODUCTS_FM: { slug: '01-factory-method-logistics', rt: 'python', reason: 'MISSING_REQUIRED_DECLARATION', aTotal: 3, bTotal: 2, cTotal: 2 },
        REGRESSION_KNOWN_FALSE_POSITIVE_PY_DUCK_STRATEGY_PRODUCTS: { slug: '10-strategy-dynamic-pricing', rt: 'python', reason: 'MISSING_REQUIRED_DECLARATION', aTotal: 4, bTotal: 2, cTotal: 2 },
        REGRESSION_KNOWN_FALSE_POSITIVE_PY_STRUCTURAL_PROTOCOL: { slug: '10-strategy-dynamic-pricing', rt: 'python', reason: 'MISSING_COMPOSITION_DELEGATION', aTotal: 4, bTotal: 2, cTotal: 2 },
        REGRESSION_KNOWN_FALSE_POSITIVE_JS_CLOSURE_STRATEGY_COMPOSITION: { slug: '10-strategy-dynamic-pricing', rt: 'javascript', reason: 'MISSING_COMPOSITION_DELEGATION', aTotal: 4, bTotal: 2, cTotal: 2 },
    };
    for (const [testName, exp] of Object.entries(expectedFpReasons)) {
        await t.test(testName, () => {
            const row = tc65.structuralIdiomatic.falsePositiveProbes.find((p) => p.id === testName);
            assert.ok(row, `missing FP probe ${testName}`);
            assert.equal(row.slug, exp.slug);
            assert.equal(row.runtimeId, exp.rt);
            // 1) Current static analyzer observation (asserted as-is, oracle unchanged).
            assert.equal(row.structuralAnalysis.passed, false);
            assert.equal(row.structuralAnalysis.reasonCode, exp.reason);
            // 2) Real executor blocks before compiling with SKIPPED_STRUCTURAL_FAIL on all phases.
            assert.equal(row.execution.verdict, 'WA');
            assert.equal(row.execution.reasonCode, exp.reason);
            assert.equal(row.execution.phases.phaseA.reasonCode, 'SKIPPED_STRUCTURAL_FAIL');
            assert.equal(row.execution.phases.phaseB.reasonCode, 'SKIPPED_STRUCTURAL_FAIL');
            // 3) Exact same source on REAL interpreter/driver via direct local port achieves behavioral AC.
            assert.equal(row.directBehaviorRun.behavioralAc, true, JSON.stringify(row.directBehaviorRun));
            assert.equal(row.isConfirmedFalsePositive, true);
            const directPhases = row.directBehaviorRun.phases;
            assert.equal(directPhases.phaseA.passed, true);
            assert.equal(directPhases.phaseB.passed, true);
            assert.equal(directPhases.phaseC.passed, true);
            assert.equal(directPhases.phaseA.totalCount, exp.aTotal);
            assert.equal(directPhases.phaseB.totalCount, exp.bTotal);
            assert.equal(directPhases.phaseC.totalCount, exp.cTotal);
            // 4) Direct fresh analyzer call confirms still-failing state in current tree (regression pin).
            const spec = JSON.parse(readAbs(`content/problems/design-patterns/${exp.slug}/problem.json`)).designPattern;
            const variantSource = buildVariantSourceForCheck(exp.slug, exp.rt, testName);
            const fresh = analyzeDesignPatternStructure(variantSource, exp.rt, spec.structuralRules);
            assert.equal(fresh.passed, false);
            assert.equal(fresh.reasonCode, exp.reason);
            assert.equal(report.structuralAnalyzerUntouched, true, 'structural-analyzer.ts must NOT be modified');
        });
    }

    await t.test('TC-65: equivalent designs accepted on identical criteria (3/3 real executor pairs + pure model pair)', () => {
        assert.equal(tc65.equivalentDesignPairs.length, 3);
        assert.equal(tc65.allEquivalentPairsAccepted, true);
        for (const p of tc65.equivalentDesignPairs) {
            assert.equal(p.bothAcceptedBySameCriteria, true, p.pairId);
            assert.equal(p.designA.verdict, 'AC');
            assert.equal(p.designB.verdict, 'AC');
            assert.equal(p.designA.structuralPassed, true);
            assert.equal(p.designB.structuralPassed, true);
        }
    });

    await t.test('TC-66: structured timelines (seq, owner, sideEffect, frozen before/after) + text render from data', () => {
        assert.equal(tc66.models.length, 4);
        assert.deepEqual(tc66.models.map((m) => m.slug), [
            '11-observer-market-ticker', '12-command-transactional-editor', '13-state-order-lifecycle', '14-chain-middleware-guard',
        ]);
        for (const m of tc66.models) {
            assert.equal(m.sourceLabel, 'model-simulation');
            assert.match(m.policyLabel, /model-simulation/);
            assert.ok(m.timelineEventCount >= 5, `${m.pattern} timeline should be rich enough`);
            assert.equal(m.seqContiguous, true);
            assert.equal(m.snapshotsFrozen, true);
            assert.equal(m.textTimelineFull, renderTextTimeline(m.timeline || []), 'stored textTimeline should derive from timeline data');
            // Re-render from pure domain model by importing directly is also checked via text format:
            const lines = m.textTimelineFull.split('\n');
            assert.equal(lines.length, m.timelineEventCount);
            assert.ok(lines[0].startsWith('#1 ['));
            assert.equal(m.stateTransitionTable.length, m.timelineEventCount);
            assert.equal(m.stateTransitionTableRowCount, m.timelineEventCount);
            assert.deepEqual(renderStateTransitionTable(m.timeline), m.stateTransitionTable, 'state table must derive from timeline data');
        }
    });

    await t.test('TC-66: invariant 1 — Observer snapshot listener loop, pre-publish unsubscribe & self-unsubscribe counts', () => {
        const obs = tc66.models[0];
        assert.deepEqual(obs.counts, { A: 1, B: 2, C: 0, bCallsOnFirstPublish: 1, aCallsOnSecondPublish: 0, redundantUnsubscribeStateUnchanged: true });
        for (const [k, v] of Object.entries(obs.invariants)) assert.equal(v, true, `Observer invariant ${k}`);
        assert.equal(obs.extraDetails.buggyFirstPublishBCalls, 0, 'live-array mutation skips B');
        assert.equal(obs.extraDetails.correctFirstPublishBCalls, 1, 'snapshot notifies B even when A self-unsubscribes');
        assert.equal(obs.extraDetails.demonstratesSnapshotInvariant, true);
    });

    await t.test('TC-66: invariant 2 — Command single undo + redo branch cut on new execute', () => {
        const cmd = tc66.models[1];
        assert.equal(cmd.counts.cmd1ExecuteCalls, 1);
        assert.equal(cmd.counts.cmd2ExecuteCalls, 1);
        assert.equal(cmd.counts.cmd2UndoCalls, 1);
        assert.equal(cmd.checks.initialUndoReturned, false);
        assert.equal(cmd.checks.undoOnceReturned, true);
        assert.equal(cmd.checks.stateRightAfterUndoOnce, 'A');
        assert.equal(cmd.checks.redoReturnedAfterBranchCut, false);
        assert.equal(cmd.checks.rejectedRedoSideEffects, 0);
        assert.equal(cmd.checks.repeatedEmptyRedoReturned, false);
        assert.equal(cmd.checks.repeatedEmptyRedoSideEffects, 0);
        assert.equal(cmd.checks.finalTextAfterRestoringCmd3, 'AC');
        for (const [k, v] of Object.entries(cmd.invariants)) assert.equal(v, true, `Command invariant ${k}`);
    });

    await t.test('TC-66: invariant 3 — State forbidden transitions: 0 side effects and state unchanged', () => {
        const st = tc66.models[2];
        assert.equal(st.counts.forbiddenAttemptCount, 5);
        assert.equal(st.counts.totalSideEffectsEmittedByForbiddenTransitions, 0);
        assert.deepEqual(st.transitions.forbiddenShipOnPending, { transitionAccepted: false, stateBefore: 'PENDING', stateAfter: 'PENDING', sideEffectsEmitted: 0 });
        for (const [k, v] of Object.entries(st.invariants)) assert.equal(v, true, `State invariant ${k}`);
    });

    await t.test('TC-66: invariant 4 — Chain stops propagation with 0 calls on downstream handlers', () => {
        const ch = tc66.models[3];
        assert.deepEqual(ch.counts, { AuthMiddleware: 5, RateLimitMiddleware: 4, RoleGuardMiddleware: 2, TerminalOKHandler: 1 });
        for (const [k, v] of Object.entries(ch.invariants)) assert.equal(v, true, `Chain invariant ${k}`);
        const byId = Object.fromEntries(ch.extraDetails.requests.map((r) => [r.id, r]));
        assert.deepEqual(byId['r1-auth-stop'].perRequestCalls, { AuthMiddleware: 1, RateLimitMiddleware: 0, RoleGuardMiddleware: 0, TerminalOKHandler: 0 });
        assert.equal(byId['r1-auth-stop'].downstreamCallsAfterStoppingHandler, 0);
        assert.deepEqual(byId['r2-rate-stop'].perRequestCalls, { AuthMiddleware: 1, RateLimitMiddleware: 1, RoleGuardMiddleware: 0, TerminalOKHandler: 0 });
        assert.equal(byId['r2-rate-stop'].downstreamCallsAfterStoppingHandler, 0);
        assert.deepEqual(byId['r3-role-stop'].perRequestCalls, { AuthMiddleware: 1, RateLimitMiddleware: 1, RoleGuardMiddleware: 1, TerminalOKHandler: 0 });
        assert.equal(byId['r3-role-stop'].downstreamCallsAfterStoppingHandler, 0);
    });

    await t.test('TC-66: reference 4 patterns executed for real on JS (submit/run AC) + exact manifest driver B mapping', () => {
        assert.equal(tc66.referenceSubmitAllAC, true);
        assert.equal(tc66.referenceRunAllACWithoutC, true);
        assert.equal(tc66.referenceExecutions.length, 8);
        for (const m of tc66.manifestDriverInvariantMappings) {
            assert.equal(m.allDriverBAssertionsPresentInManifest, true, `${m.slug} driver B snippet mapping`);
            assert.equal(m.harnessCAssertionsPresentInManifest, true, `${m.slug} harness C snippet mapping`);
        }
        assert.equal(tc66.runAllModelsInvariantsTrue, true);
    });

    await t.test('TC-67: Circuit Breaker virtual clock trace 2 -> stays 2 when OPEN -> only +1 on half-open pair -> CLOSED', () => {
        assert.deepEqual(tc67.modelSourceClockCheck, { usesDateNow: false, usesSetTimeout: false, usesVirtualAdvance: true });
        const cb = tc67.modelTrace;
        assert.equal(cb.clockMode, 'virtual-advance-only');
        assert.deepEqual([cb.config.failureThreshold, cb.config.cooldownMs], [2, 1000]);
        const s = cb.summary;
        assert.equal(s.serviceCallsAfterTwoErrors, 2);
        assert.equal(s.serviceCallsDuringOpen, 2);
        assert.equal(s.serviceCallsAddedDuringOpenRejections, 0);
        assert.equal(s.serviceCallsAddedByTwoSimultaneousHalfOpenRequests, 1);
        assert.equal(s.serviceCallsAfterProbeSuccess, 3);
        assert.equal(s.finalMockServiceCalls, 3);
        assert.equal(s.mockServiceCounterMatches, true);
        assert.equal(s.firstTwoFailuresHadServiceErrorKind, true);
        assert.equal(s.openRejectionsDistinguishedFromServiceErrors, true);
        assert.equal(s.finalState, 'CLOSED');
        assert.equal(s.finalFailureCount, 0);
        // Breaker counter equals mock upstream's own counter on EVERY trace row.
        for (const row of cb.trace) {
            assert.equal(row.serviceCallCount, row.mockServiceCalls, `counter mismatch at step ${row.step}`);
        }
        const byMilestone = Object.fromEntries(cb.trace.map((r) => [r.milestone, r]));
        assert.equal(byMilestone.B.stateAfter, 'OPEN');
        assert.equal(byMilestone.B.serviceCallCount, 2);
        assert.equal(byMilestone['B-open-reject-1'].rejectedByPolicy, true);
        assert.equal(byMilestone['B-open-reject-1'].serviceCalled, false);
        assert.equal(byMilestone['B-open-reject-1'].errorKind, 'rejectedByPolicy');
        assert.equal(byMilestone['B-open-reject-2'].serviceCallCount, 2);
        assert.equal(byMilestone['C-half-open-enter'].stateBefore, 'OPEN');
        assert.equal(byMilestone['C-half-open-enter'].stateAfter, 'HALF_OPEN');
        assert.equal(byMilestone['C-probe-2-rejected'].rejectedByPolicy, true);
        assert.equal(byMilestone['C-probe-2-rejected'].rejectionDetail, 'halfOpenInFlight');
        assert.equal(byMilestone['C-probe-2-rejected'].serviceCallCount, 3);
        assert.equal(byMilestone['C-closed-after-probe'].stateAfter, 'CLOSED');
        assert.equal(byMilestone['C-closed-after-probe'].failureCount, 0);

        assert.equal(cb.milestones.A.state, 'CLOSED');
        assert.equal(cb.milestones.B.state, 'OPEN');
        assert.equal(cb.milestones.B.serviceCallCountAtOpen, 2);
        assert.equal(cb.milestones.B.serviceCallCountAfterOpenRejections, 2);
        assert.equal(cb.milestones.C.stateAtHalfOpen, 'HALF_OPEN');
        assert.equal(cb.milestones.C.forwardedDuringHalfOpenPair, 1);
        assert.equal(cb.milestones.C.rejectedDuringHalfOpenPair, 1);
        assert.equal(cb.milestones.C.serviceCallCountBeforeProbePair, 2);
        assert.equal(cb.milestones.C.serviceCallCountDuringInFlight, 3);
        assert.equal(cb.milestones.C.serviceCallCountFinal, 3);
        assert.equal(cb.milestones.C.finalState, 'CLOSED');

        // Failed probe is a real serviceError and re-opens (not policy rejection).
        assert.equal(tc67.failedProbeTrace.reopenedByServiceError, true);
        assert.equal(tc67.failedProbeTrace.failedProbeResult.errorKind, 'serviceError');
        assert.equal(tc67.failedProbeTrace.failedProbeResult.rejectedByPolicy, false);

        // Manifest level 67 thresholds explicitly documented (driver A/B 2 & 1000, harness C 1 & 500).
        assert.deepEqual(tc67.manifest67Thresholds.driverA && { failureThreshold: tc67.manifest67Thresholds.driverA.failureThreshold, cooldownMs: tc67.manifest67Thresholds.driverA.cooldownMs }, { failureThreshold: 2, cooldownMs: 1000 });
        assert.equal(tc67.manifest67Thresholds.harnessC.failureThreshold, 1);
        assert.equal(tc67.manifest67Thresholds.harnessC.cooldownMs, 500);

        // Real reference of level 67 on javascript: run AC without C, submit AC with C.
        const run67 = tc67.runs['cb67-reference-run'];
        assert.equal(run67.result.verdict, 'AC');
        assert.equal(run67.result.phases.phaseA.passed, true);
        assert.equal(run67.result.phases.phaseB.passed, true);
        assert.equal(run67.secrecyAudit.runPreviewHasPhaseC, false);
        assert.equal(run67.secrecyAudit.runPreviewHasExtensionPointsVerified, false);
        const sub67 = tc67.runs['cb67-reference-submit'];
        assert.equal(sub67.result.verdict, 'AC');
        assert.equal(sub67.result.phases.phaseC.passed, true);
        assert.equal(sub67.result.behavioralSummary.extensionPointsVerified, true);
    });

    await t.test('TC-67: 5 conclusions separated via real executor runs, policy projection and real verdict.mjs DOM', () => {
        assert.deepEqual(tc67.fiveConclusionsOrder, ['CE', 'Structural Fail', 'Phase A', 'Phase B', 'Phase C OCP']);
        const runs = tc67.runs;

        // Universal lifecycle & secrecy invariants across ALL real runs (submit and run).
        for (const row of Object.values(runs)) {
            assert.equal(row.realVerdictMjs.fromRunningPublicRecordDto.rendered, false, `${row.id} running record must render nothing`);
            assert.equal(row.realVerdictMjs.fromRunningPublicRecordDto.nodeCount, 0);
            assert.equal(row.realVerdictMjs.fromRunningPublicRecordDto.dtoVerdict, null);
            assert.equal(row.realVerdictMjs.fromRunningPublicRecordDto.dtoHasPreview, false);
            assert.equal(row.realVerdictMjs.fromFinishedListPublicRecordDto.rendered, false, `${row.id} list DTO without preview renders nothing`);
            assert.equal(row.realVerdictMjs.fromFinishedListPublicRecordDto.hasPreviewInDto, false);
            assert.equal(row.secrecyAudit.hiddenSentinelCountChecked >= 1, true);
            assert.equal(row.secrecyAudit.publicSpecLeaks, 0);
            assert.equal(row.secrecyAudit.publicProblemLeaks, 0);
            assert.equal(row.secrecyAudit.publicSpecHasHarnessKey, false);
            assert.deepEqual(row.secrecyAudit.publicSpecPhaseCFields, ['description', 'title', 'totalCount']);
        }
        // Running lifecycle policy projection: Chưa chạy everywhere, no guess.
        const runningPolicy = projectPatternVerdict({ lifecycle: 'running', purpose: 'submit', verdict: 'AC' });
        assert.equal(runningPolicy.conclusion, 'RUNNING');
        assert.equal(runningPolicy.verdict, null);
        assert.deepEqual(Object.values(runningPolicy.phases).map((p) => p.label), ['Chưa chạy', 'Chưa chạy', 'Chưa chạy']);

        // 1. CE real
        const ce = runs['ce-real-syntax-error'];
        assert.equal(ce.result.verdict, 'CE');
        assert.equal(ce.result.reasonCode, 'COMPILE_ERROR');
        assert.equal(ce.result.hasPhasesKey, true);
        assert.equal(ce.result.phases.phaseA.reasonCode, 'SKIPPED_COMPILE_ERROR');
        assert.equal(ce.result.phases.phaseB.reasonCode, 'SKIPPED_COMPILE_ERROR');
        assert.equal(ce.result.phases.phaseC.reasonCode, 'SKIPPED_COMPILE_ERROR');
        assert.equal(ce.realVerdictMjs.fromExecutorRecord.rendered, true);
        assert.deepEqual(ce.realVerdictMjs.fromExecutorRecord.phaseCards.map((c) => c.badgeText), ['Chưa chạy', 'Chưa chạy', 'Chưa chạy'], 'CE renders Chưa chạy on A/B/C in real verdict.mjs');
        assert.ok(ce.realVerdictMjs.fromExecutorRecord.phaseCards.every((c) => c.className.includes('skipped')));
        assert.deepEqual(ce.realVerdictMjs.fromFinishedOwnerPublicRecordDto.phaseCards.map((c) => c.badgeText), ['Chưa chạy', 'Chưa chạy', 'Chưa chạy'], 'public owner DTO and UI share identical skip labels');
        assert.equal(ce.realVerdictMjs.fromExecutorRecord.allText.includes('OCP xác minh'), false, 'skipped C never renders OCP verification badge');
        assert.equal(ce.policyProjection.conclusion, 'CE');
        assert.deepEqual(Object.values(ce.policyProjection.phases).map((p) => p.label), ['Chưa chạy', 'Chưa chạy', 'Chưa chạy']);

        // 2. Structural Fail real (MISSING_REQUIRED_DECLARATION from mutant, SKIPPED_STRUCTURAL_FAIL)
        const st = runs['structural-fail-mutant'];
        assert.equal(st.result.verdict, 'WA');
        assert.equal(st.result.reasonCode, 'MISSING_REQUIRED_DECLARATION');
        assert.equal(st.result.phases.phaseA.reasonCode, 'SKIPPED_STRUCTURAL_FAIL');
        assert.equal(st.result.phases.phaseB.reasonCode, 'SKIPPED_STRUCTURAL_FAIL');
        assert.equal(st.policyProjection.conclusion, 'Structural Fail');
        assert.deepEqual(Object.values(st.policyProjection.phases).map((p) => p.label), ['Chưa chạy', 'Chưa chạy', 'Chưa chạy']);
        assert.deepEqual(st.realVerdictMjs.fromExecutorRecord.phaseCards.map((c) => c.badgeText), ['Chưa chạy', 'Chưa chạy', 'Chưa chạy']);
        assert.deepEqual(st.realVerdictMjs.fromFinishedOwnerPublicRecordDto.phaseCards.map((c) => c.badgeText), ['Chưa chạy', 'Chưa chạy', 'Chưa chạy']);
        assert.ok(st.realVerdictMjs.fromExecutorRecord.phaseCards.every((c) => c.metaText.includes('SKIPPED_STRUCTURAL_FAIL')));

        // 3. Phase A fail: manifest mutant + isolated A-only mutant (A fail while B & C actually pass).
        const aMut = runs['phase-a-fail-manifest-mutant'];
        assert.equal(aMut.result.verdict, 'WA');
        assert.equal(aMut.result.reasonCode, 'FUNCTIONAL_PARITY_FAILED');
        assert.equal(aMut.result.phases.phaseA.passed, false);
        assert.equal(aMut.policyProjection.conclusion, 'Phase A');

        const aIso = runs['phase-a-only-fail-synthetic'];
        assert.equal(aIso.result.verdict, 'WA');
        assert.equal(aIso.result.phases.phaseA.passed, false);
        assert.equal(aIso.result.phases.phaseB.passed, false);
        assert.equal(aIso.result.phases.phaseC.passed, false);
        assert.equal(aIso.result.phases.phaseB.reasonCode, 'SKIPPED_PHASE_A_FAILED');
        assert.equal(aIso.result.phases.phaseC.reasonCode, 'SKIPPED_PHASE_A_FAILED');
        assert.equal(aIso.result.behavioralSummary.extensionPointsVerified, undefined);
        assert.equal(aIso.policyProjection.conclusion, 'Phase A');
        assert.equal(aIso.policyProjection.phases.phaseA.label, 'Chưa đạt');
        assert.equal(aIso.policyProjection.phases.phaseB.label, 'Chưa chạy');
        assert.equal(aIso.policyProjection.phases.phaseB.label === 'Đạt', false);
        assert.equal(aIso.policyProjection.phases.phaseC.label, 'Chưa chạy');
        assert.equal(aIso.policyProjection.phases.phaseB.harnessExecuted, false, 'honesty flag: harness short-circuited B when A failed');
        assert.equal(aIso.policyProjection.phases.phaseC.harnessExecuted, false);
        assert.deepEqual(aIso.realVerdictMjs.fromExecutorRecord.phaseCards.map((c) => c.badgeText), ['FAIL', 'Chưa chạy', 'Chưa chạy']);
        assert.deepEqual(aIso.realVerdictMjs.fromFinishedOwnerPublicRecordDto.phaseCards.map((c) => c.badgeText), ['FAIL', 'Chưa chạy', 'Chưa chạy']);

        // 4. Phase B fail (A pass, B fail, C policy Chưa chạy on policy projection; real harness ran C).
        const bSub = runs['phase-b-fail-mutant-submit'];
        assert.equal(bSub.result.verdict, 'WA');
        assert.equal(bSub.result.reasonCode, 'PATTERN_INVARIANT_FAILED');
        assert.equal(bSub.result.phases.phaseA.passed, true);
        assert.equal(bSub.result.phases.phaseB.passed, false);
        assert.equal(bSub.policyProjection.conclusion, 'Phase B');
        assert.equal(bSub.policyProjection.phases.phaseA.label, 'Đạt');
        assert.equal(bSub.policyProjection.phases.phaseB.label, 'Chưa đạt');
        assert.equal(bSub.policyProjection.phases.phaseC.label, 'Chưa chạy');
        assert.equal(bSub.result.phases.phaseC.reasonCode, 'SKIPPED_PHASE_B_FAILED');
        assert.equal(bSub.result.behavioralSummary.extensionPointsVerified, undefined);
        assert.equal(bSub.policyProjection.phases.phaseC.harnessExecuted, false);
        assert.deepEqual(bSub.realVerdictMjs.fromExecutorRecord.phaseCards.map((c) => c.badgeText), ['PASS', 'FAIL', 'Chưa chạy']);
        assert.deepEqual(bSub.realVerdictMjs.fromFinishedOwnerPublicRecordDto.phaseCards.map((c) => c.badgeText), ['PASS', 'FAIL', 'Chưa chạy']);

        const bRun = runs['phase-b-fail-mutant-run'];
        assert.equal(bRun.result.verdict, 'WA');
        assert.equal(bRun.result.phases.phaseA.passed, true);
        assert.equal(bRun.result.phases.phaseB.passed, false);
        assert.equal(bRun.secrecyAudit.runPreviewHasPhaseC, false);
        assert.deepEqual(bRun.realVerdictMjs.fromExecutorRecord.phaseCards.map((c) => c.phase), ['phaseA', 'phaseB']);
        assert.equal(bRun.policyProjection.phases.phaseC.visible, false);
        assert.equal(bRun.policyProjection.phases.phaseC.label, null);

        // 5. Phase C OCP fail: only runs on purpose === 'submit'; run on same source skips C completely.
        const cSub = runs['phase-c-fail-submit'];
        assert.equal(cSub.result.verdict, 'WA');
        assert.equal(cSub.result.reasonCode, 'OCP_EXTENSION_PROBE_FAILED');
        assert.equal(cSub.result.phases.phaseA.passed, true);
        assert.equal(cSub.result.phases.phaseB.passed, true);
        assert.equal(cSub.result.phases.phaseC.passed, false);
        assert.equal(cSub.policyProjection.conclusion, 'Phase C OCP');
        assert.deepEqual(Object.values(cSub.policyProjection.phases).map((p) => p.label), ['Đạt', 'Đạt', 'Chưa đạt']);
        assert.equal(cSub.policyProjection.exposesSecretProbeSourceOrHarness, false);
        assert.equal(cSub.secrecyAudit.submitPreviewPhaseCOnlyPublicSummaryKeys, true);
        assert.equal(cSub.secrecyAudit.finishedOwnerDtoLeaks, 0);
        assert.deepEqual(cSub.realVerdictMjs.fromExecutorRecord.phaseCards.map((c) => `${c.phase}:${c.badgeText}`), ['phaseA:PASS', 'phaseB:PASS', 'phaseC:FAIL']);
        const cCard = cSub.realVerdictMjs.fromExecutorRecord.phaseCards[2];
        assert.ok(cCard.metaText.includes('OCP_EXTENSION_PROBE_FAILED'));
        assert.ok(cCard.metaText.includes('2/4'));

        const cRun = runs['phase-c-mutant-as-run'];
        assert.equal(cRun.result.verdict, 'AC', 'mutant that fails Phase C passes run (A & B pass) because run skips C');
        assert.equal(cRun.secrecyAudit.runPreviewHasPhaseC, false);
        assert.equal(cRun.secrecyAudit.runPreviewHasExtensionPointsVerified, false);
        assert.equal(cRun.secrecyAudit.runExecutorResultLeaks, 0);
        assert.equal(cRun.secrecyAudit.finishedOwnerDtoLeaks, 0);
        assert.equal(cRun.secrecyAudit.publicSpecLeaks, 0);
        assert.equal(cRun.secrecyAudit.publicProblemLeaks, 0);
        assert.deepEqual(cRun.realVerdictMjs.fromExecutorRecord.phaseCards.map((c) => c.phase), ['phaseA', 'phaseB']);
        assert.deepEqual(cRun.realVerdictMjs.fromFinishedOwnerPublicRecordDto.phaseCards.map((c) => c.phase), ['phaseA', 'phaseB']);
        assert.equal(cRun.policyProjection.phases.phaseC.visible, false);
        assert.equal(cRun.policyProjection.phases.phaseC.label, null);

        assert.equal(tc67.sanitizeRunWithPhaseCErrorCode, 'HIDDEN_DATA_FORBIDDEN');
        assert.equal(tc67.runHarnessDriverChecks.nonceIs128BitHex, true);
        assert.equal(tc67.runHarnessDriverChecks.nonceBitLength, 128);
        assert.deepEqual(tc67.runHarnessDriverChecks.runPlanExpectedPhases, ['A', 'B']);
        assert.deepEqual(tc67.runHarnessDriverChecks.submitPlanExpectedPhases, ['A', 'B', 'C']);
        assert.equal(tc67.runHarnessDriverChecks.runDriverFileIncludesCHarnessProbeMarker, false);
        assert.equal(tc67.runHarnessDriverChecks.submitDriverFileIncludesCHarnessProbeMarker, true);
        assert.equal(tc67.runHarnessDriverChecks.runDriverFileIncludesRawHarnessCString, false);
        assert.equal(tc67.judge003SecurityBoundary.nonceBits, 128);
        assert.match(tc67.judge003SecurityBoundary.notAntiTamperSandbox, /không phải sandbox chống giả mạo|Không chống mã giả mạo/);
    });


    await t.test('TC-67 real harness short-circuit matrix on 4 local runtimes (16 runs) proves B/C bodies never execute', () => {
        const matrix = tc67.shortCircuitMatrix;
        assert.equal(matrix.length, 16);
        for (const row of matrix) {
            const label = row.runtime + '/' + row.caseId;
            if (row.caseId === 'failA_submit') {
                assert.equal(row.verdict, 'WA', label);
                assert.equal(row.reasonCode, 'FUNCTIONAL_PARITY_FAILED', label);
                assert.equal(row.phases.phaseA.passed, false, label);
                assert.deepEqual(row.phases.phaseB, { passed: false, passedCount: 0, totalCount: row.phases.phaseB.totalCount, reasonCode: 'SKIPPED_PHASE_A_FAILED' }, label);
                assert.deepEqual(row.phases.phaseC, { passed: false, passedCount: 0, totalCount: row.phases.phaseC.totalCount, reasonCode: 'SKIPPED_PHASE_A_FAILED' }, label);
                assert.equal(row.hasExtensionPointsVerified, false, label);
                assert.deepEqual(row.uiBadges, ['phaseA:FAIL', 'phaseB:Chưa chạy', 'phaseC:Chưa chạy'], label);
                assert.ok(row.uiCardClasses[1].includes('skipped') && row.uiCardClasses[2].includes('skipped'), label);
            } else if (row.caseId === 'failA_run') {
                assert.equal(row.verdict, 'WA', label);
                assert.equal(row.hasPhaseCKey, false, label);
                assert.equal(row.phases.phaseB.reasonCode, 'SKIPPED_PHASE_A_FAILED', label);
                assert.deepEqual(row.uiBadges, ['phaseA:FAIL', 'phaseB:Chưa chạy'], label);
            } else if (row.caseId === 'failB_submit') {
                assert.equal(row.verdict, 'WA', label);
                assert.equal(row.reasonCode, 'PATTERN_INVARIANT_FAILED', label);
                assert.equal(row.phases.phaseA.passed, true, label);
                assert.equal(row.phases.phaseB.passed, false, label);
                assert.equal(row.phases.phaseB.reasonCode, 'PATTERN_INVARIANT_FAILED', label);
                assert.deepEqual(row.phases.phaseC, { passed: false, passedCount: 0, totalCount: row.phases.phaseC.totalCount, reasonCode: 'SKIPPED_PHASE_B_FAILED' }, label);
                assert.equal(row.hasExtensionPointsVerified, false, label);
                assert.deepEqual(row.uiBadges, ['phaseA:PASS', 'phaseB:FAIL', 'phaseC:Chưa chạy'], label);
            } else {
                assert.equal(row.caseId, 'passAll_submit', label);
                assert.equal(row.verdict, 'AC', label);
                assert.equal(row.phases.phaseA.passed && row.phases.phaseB.passed && row.phases.phaseC.passed, true, label);
                assert.equal(row.hasExtensionPointsVerified, true, label);
                assert.deepEqual(row.uiBadges, ['phaseA:PASS', 'phaseB:PASS', 'phaseC:PASS'], label);
            }
        }
    });

    await t.test('TC-68: 4 refactor steps tested, 3 boundary cases preserved, oldFlow sha256 byte-identical on new policy', () => {
        assert.equal(tc68.steps.length, 5);
        assert.deepEqual(tc68.steps.map((s) => s.testReport.testsPassed), [true, true, true, true, true]);
        assert.deepEqual(tc68.steps.map((s) => s.testReport.total), [6, 6, 6, 6, 10]);
        assert.equal(tc68.steps[0].legacyElseIfPresent, true);
        assert.equal(tc68.steps[1].legacyElseIfPresent, true, 'Step 1 chưa bỏ nhánh cũ ngay');
        assert.equal(tc68.steps[2].legacyWrapperPresent, true, 'Step 2 giữ wrapper tương thích');
        assert.match(tc68.steps[2].callerEntry, /strategy/);
        assert.equal(tc68.steps[3].legacyElseIfPresent, false, 'Step 3 mới bỏ nhánh cũ');

        assert.equal(tc68.boundaryComparisonBeforeAfter.length, 3);
        for (const b of tc68.boundaryComparisonBeforeAfter) {
            assert.equal(b.unchangedReturnAndNotificationsAtStep3, true, `${b.id} step3`);
            assert.equal(b.unchangedReturnAndNotificationsAtStep4, true, `${b.id} step4`);
            assert.deepEqual(b.before, b.afterStep3);
            assert.deepEqual(b.before, b.afterStep4);
        }
        assert.deepEqual(tc68.expectedBaseline['lower-boundary'].result, { subtotalCents: 5000, discountCents: 250, payableCents: 4750, tier: 'SILVER' });
        assert.deepEqual(tc68.expectedBaseline['lower-boundary'].notifications, ['quote:received:5000', 'notify:promo:SILVER:250', 'notify:receipt:4750']);
        assert.equal(tc68.expectedBaseline['upper-boundary'].result.discountCents, 999);
        assert.equal(tc68.expectedBaseline['upper-boundary'].result.payableCents, 19000);
        assert.equal(tc68.expectedBaseline['exception-freeze'].result.tier, 'FROZEN');
        assert.deepEqual(tc68.expectedBaseline['exception-freeze'].notifications, ['quote:received:25000', 'notify:promo-suppressed:FREEZE', 'notify:receipt:25000']);

        // Independent sha256 check in test against Node crypto, plus exact string byte equality.
        const before = tc68.sources.oldFlowStep3;
        const after = tc68.sources.oldFlowStep4;
        assert.equal(before === after, true);
        const shaBefore = sha256(before);
        const shaAfter = sha256(after);
        assert.equal(shaBefore, shaAfter);
        assert.equal(tc68.oldFlowSha256.before, shaBefore);
        assert.equal(tc68.oldFlowSha256.after, shaAfter);
        assert.equal(tc68.oldFlowSha256.identical, true);
        const u = tc68.step4OldFlowUnchanged;
        assert.equal(u.stringByteForByteEqual, true);
        assert.equal(u.oldFlowDiffEmptyHunks, true);
        assert.equal(u.diff.editHunkCount, 0);
        assert.equal(u.diff.addedLineCount, 0);
        assert.equal(u.diff.removedLineCount, 0);
        assert.equal(u.registryOnlyAddedPolicyLines, true);
        assert.equal(u.registryDiff.removedLineCount, 0);
        assert.equal(u.registryDiff.addedLineCount, 2);
        assert.match(u.registryDiff.unifiedDiff, /^\+.*const flashPolicy =/m);
        assert.match(u.registryDiff.unifiedDiff, /^\+.*policies\.splice\(1, 0, flashPolicy\);/m);
        assert.equal(u.newPolicyTestsPassed, true);

        const vc = tc68.versionComparison;
        assert.deepEqual(vc.elseIfBranchCounts, { step0: 2, step1: 1, step2: 0, step3: 0, step4: 0 });
        assert.ok(vc.sourceLengths.step0 > vc.sourceLengths.step3OldFlow);
        assert.equal(vc.step3AgainstUnseenFlash.step3ServesFlash, false, 'unforeseen FLASH requirement is genuinely new vs Step 3');
        assert.equal(vc.step4FlashOutput.result.tier, 'FLASH');
        assert.equal(vc.step4FlashOutput.result.discountCents, 1500);
        assert.equal(vc.step4FlashOutput.result.payableCents, 8500);
        assert.equal(vc.step3ToStep4ChangeCost.totalChangedModules, 1);
        assert.equal(vc.step3ToStep4ChangeCost.oldFlowAddedLines, 0);
        assert.equal(vc.step3ToStep4ChangeCost.registryAddedLines, 2);
        assert.equal(vc.step3ToStep4ChangeCost.registryRemovedLines, 0);
        assert.equal(vc.step3ToStep4ChangeCost.oldFlowSourceLengthUnchanged, true);

        // TC-65 matrix creational/structural grouping.
        assert.equal(tc65.domainModels.decisionMatrix.creationalByChangeAxis.length, 4);
        assert.equal(tc65.domainModels.decisionMatrix.structuralByCallerContract.length, 5);
        assert.equal(new Set(tc65.domainModels.decisionMatrix.creationalByChangeAxis.map((c) => c.changeAxis)).size, 4);
    });

    await t.test('TC-68: negative controls — dropping 1 notification fails side-effect tests while return values still match', () => {
        const nc = tc68.negativeControls;
        const m = nc.missingOneNotification;
        assert.equal(m.testsFailedAsRequired, true);
        assert.equal(m.testReport.testsPassed, false);
        assert.equal(m.returnValueIdenticalToBaseline, true);
        assert.equal(m.testReport.returnValueChecksPassed, true, 'return values still pass on missing-notification mutant');
        assert.equal(m.testReport.notificationLogChecksPassed, false);
        assert.equal(m.notificationMismatchCaught, true);
        assert.deepEqual(m.testReport.failedTestIds, [
            'notification-log:lower-boundary',
            'notification-log:upper-boundary',
            'notification-log:exception-freeze',
        ]);

        const w = nc.wrongOneBoundaryValue;
        assert.equal(w.testsFailedAsRequired, true);
        assert.equal(w.testReport.testsPassed, false);
        assert.equal(w.failsLowerBoundaryReturnCheck, true);
        assert.equal(w.notificationLogsStillUntouchedByThisVariant, true);
        assert.deepEqual(w.testReport.failedTestIds, ['return-value:lower-boundary']);
    });

    await t.test('TC-68: YAGNI parameter-table counterexample separates runsCorrectly from extensionStructureScore', () => {
        const y = tc68.yagni;
        assert.equal(y.decision, 'keepSimpleDataTable');
        assert.equal(y.runsCorrectly, true);
        assert.equal(y.hierarchyAlsoRunsCorrectly, true, 'both run correctly -> structure criterion must be separate');
        assert.equal(typeof y.extensionStructureScore, 'number');
        assert.ok(y.extensionStructureScore > y.hierarchyExtensionStructureScore);
        assert.equal(y.addedClassCost.dataTable.addedClasses, 0);
        assert.equal(y.addedClassCost.strategyHierarchy.addedClasses, 1);
        assert.ok(y.addedClassCost.dataTable.totalClassOrInterfaceDeclarations < y.addedClassCost.strategyHierarchy.totalClassOrInterfaceDeclarations);
        assert.ok(y.addedClassCost.dataTable.changedSourceModules < y.addedClassCost.strategyHierarchy.changedSourceModules);
        assert.ok(y.addedClassCost.dataTable.editLocationsHunks < y.addedClassCost.strategyHierarchy.editLocationsHunks);
        assert.equal(y.addedClassCost.dataTable.lookupModuleByteUnchanged, true);
        assert.equal(y.fewerClassesAndFewerEdits, true);
        assert.ok(y.reason.length > 30 && y.keepSimpleWhen.length > 30);
        assert.match(y.minimalTableRowDiff, /^\+.*minCents: 1000, rateBps: 200/m);
    });

    await t.test('TC-68: rollback restores lastPassingSnapshot and shrinks step granularity when tests fail', () => {
        const rb = tc68.rollback;
        assert.equal(rb.rolledBack, true);
        assert.equal(rb.lastPassingSnapshotLabel, 'step3-last-passing');
        assert.equal(rb.lastPassingSnapshotTestsPassed, true);
        assert.equal(rb.restoredTestsPassed, true);
        assert.equal(rb.restoredMatchesSnapshot, true);
        assert.equal(rb.granularityBefore, 4);
        assert.equal(rb.granularityAfter, 2);
        assert.equal(rb.granularityReduced, true);
        assert.equal(rb.sessionTrace.length, 3);
        const last = rb.sessionTrace[2];
        assert.equal(last.event, 'rollback-to-last-passing-snapshot');
        assert.equal(last.restoredTestsPassed, true);
        assert.equal(last.restoredSourceMatchesSnapshotByteForByte, true);
        assert.equal(last.granularityReduced, true);
    });

    await t.test('evidence files, LF endings, temp cleanup, 0 leftover child processes, protected files untouched, <120s', () => {
        assert.ok(report.reportPaths.jsonPath && report.reportPaths.mdPath);
        assert.ok(existsSync(report.reportPaths.jsonPath));
        assert.ok(existsSync(report.reportPaths.mdPath));
        const jsonText = readFileSync(report.reportPaths.jsonPath, 'utf8');
        const mdText = readFileSync(report.reportPaths.mdPath, 'utf8');
        assert.equal(jsonText.includes('\r\n'), false);
        assert.equal(mdText.includes('\r\n'), false);
        const parsed = JSON.parse(jsonText);
        assert.equal(parsed.summary.tc65.confirmedFalsePositives, 4);
        assert.equal(parsed.summary.tc67.cbServiceCallsWhileOpen, 2);
        assert.ok(mdText.includes('TC-65') && mdText.includes('local-toolchain-port'));

        assert.deepEqual(report.tempCleanup.newTempDirsRemaining, []);
        const nowTemp = listPatternTempDirs();
        assert.deepEqual(nowTemp.filter((n) => !tempBaseline.includes(n)), []);
        assert.deepEqual(findLeftoverPatternTempProcesses(), []);

        assert.equal(report.structuralAnalyzerUntouched, true);
        const protectedAfter = Object.fromEntries(PROTECTED_REFERENCE_FILES.map((f) => [f, sha256(readAbs(f))]));
        assert.deepEqual(protectedAfter, protectedBefore);
        const ownAfter = Object.fromEntries(
            Object.keys(ownExistingBefore).filter((f) => f !== 'tests/infra/pattern-scenarios-tc65-68.test.mjs').map((f) => [f, sha256(readAbs(f))]),
        );
        const expectedOwn = Object.fromEntries(Object.entries(ownExistingBefore).filter(([f]) => f !== 'tests/infra/pattern-scenarios-tc65-68.test.mjs'));
        assert.deepEqual(ownAfter, expectedOwn);

        const elapsedMs = Math.round(performance.now() - tStart);
        console.log(`TC-65..68 audit+assertions wall time: ${elapsedMs} ms (budget 120000 ms)`);
        assert.ok(elapsedMs < 120_000, `elapsed ${elapsedMs}ms exceeds 120s budget`);
    });
});

/** Reconstructs the exact FP probe source independently in test for fresh analyzer regression check. */
function buildVariantSourceForCheck(slug, rt, testName) {
    const m = JSON.parse(readAbs(`content/problems/design-patterns/${slug}/problem.json`));
    const py = m.referenceSolutions[rt];
    if (testName === 'REGRESSION_KNOWN_FALSE_POSITIVE_PY_DUCK_PRODUCTS_FM') {
        return py.replace(
            'class Transport(ABC):\n    @abstractmethod\n    def deliver(self, weightKg):\n        raise NotImplementedError',
            'class Transport:\n    def deliver(self, weightKg):\n        pass',
        )
            .replace('class TruckTransport(Transport):', 'class TruckTransport:')
            .replace('class ShipTransport(Transport):', 'class ShipTransport:')
            .replace('class AirTransport(Transport):', 'class AirTransport:');
    }
    if (testName === 'REGRESSION_KNOWN_FALSE_POSITIVE_PY_DUCK_STRATEGY_PRODUCTS') {
        return py.replace(
            'class PricingStrategy(ABC):\n    @abstractmethod\n    def calculate(self, unitCents, qty): raise NotImplementedError',
            'class PricingStrategy:\n    def calculate(self, unitCents, qty):\n        pass',
        ).replace('from abc import ABC, abstractmethod\n\n', '').replaceAll('(PricingStrategy):', ':');
    }
    if (testName === 'REGRESSION_KNOWN_FALSE_POSITIVE_PY_STRUCTURAL_PROTOCOL') {
        return py.replace(
            'class PricingStrategy(ABC):\n    @abstractmethod\n    def calculate(self, unitCents, qty): raise NotImplementedError',
            'class PricingStrategy(Protocol):\n    def calculate(self, unitCents, qty): ...',
        ).replace('from abc import ABC, abstractmethod', 'from typing import Protocol').replaceAll('(PricingStrategy):', ':');
    }
    // JS closure composition strategy.
    const js = m.referenceSolutions.javascript;
    return js.replace(
        'class RegularPricing extends PricingStrategy {\n    calculate(unitCents, qty) { return unitCents * qty; }\n}',
        'function RegularPricing() { return { calculate(unitCents, qty) { return unitCents * qty; } }; }',
    )
        .replace('class BulkDiscountPricing extends PricingStrategy {\n    calculate(unitCents, qty) {\n        return qty >= 10 ? Math.floor((unitCents * qty * 85) / 100) : unitCents * qty;\n    }\n}',
            'function BulkDiscountPricing() { return { calculate(unitCents, qty) { return qty >= 10 ? Math.floor((unitCents * qty * 85) / 100) : unitCents * qty; } }; }')
        .replace('class VipTierPricing extends PricingStrategy {\n    calculate(unitCents, qty) { return Math.floor((unitCents * qty * 80) / 100); }\n}',
            'function VipTierPricing() { return { calculate(unitCents, qty) { return Math.floor((unitCents * qty * 80) / 100); } }; }');
}