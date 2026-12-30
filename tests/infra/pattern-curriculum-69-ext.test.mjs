/**
 * Phase 69 pattern curriculum extension tests (items 0, 2, 3; item 1 partial offline evidence).
 *
 * - 0 skipped tests. Never touches phase checklist directories or git metadata on disk.
 * - Canonical live audit runs ONCE per test file and is compared byte-identical with the committed
 *   canonical evidence JSON (CRLF-normalized on read for autocrlf environments).
 * - Real Chromium DOM E2E runs over virtual origin http://pattern69ext.test via Playwright catch-all context route interception
 *   (0 listening sockets, port 8888 never used) serving modules from THIS clean tree and executing
 *   code via real createPatternExecutor + createLocalPatternPort on this host's 4 local toolchains.
 * - Browser contexts, page dialogs, local pattern port sessions and environment variables are all
 *   cleaned/restored in finally blocks; final after() hook asserts zero new codenavi-pattern-* temp dirs.
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { detectBrowserExecutable } from '../e2e/browser-setup.mjs';

import {
    CROSS_DOMAIN_SCENARIOS,
    JUSTIFICATION_RUBRIC,
    PATTERN_CURRICULUM_STEPS,
    createCurriculumSession,
    updateCurriculumDraft,
    updateCurriculumJustification,
    selectCurriculumOption,
    selectCurriculumForceTag,
    applyCurriculumHintTiers,
    moveCurriculumStep,
    submitCurriculumJustification,
    revealCurriculumPatternName,
    buildCurriculumViewModel,
    checkResponsibilityMapping,
    evaluateJustificationRubric,
    patternCodeDraftKey,
    patternCurriculumMetaKey,
    serializeCurriculumMeta,
    hydrateCurriculumSession,
} from '../../apps/web/src/domain/pattern-scenarios/curriculum-exploration.mjs';
import { HINT_TIERS, buildHintContent } from '../../apps/web/src/features/game/hint-panel.mjs';
import { evaluateSimpleFunctionSufficiency } from '../spec-models/domain/pattern-scenarios/strategy-teaching.mjs';
import { listPatternTempDirs, buildWrongDelegationVariant } from '../../infra/release/pattern-curriculum-audit.mjs';
import {
    REPO_ROOT,
    EVIDENCE_REL,
    STRATEGY_SLUG,
    REPRESENTATIVE_RUN_SLUGS,
    RUNTIME_IDS,
    createLocalPatternSession,
    runPatternCurriculum69ExtAudit,
    serializeCanonicalEvidence,
} from '../../infra/release/pattern-curriculum-69-ext-audit.mjs';

const require = createRequire(import.meta.url);
const domain = require('../../apps/api/src/domain/validation.cjs');
const progressions = require('../../apps/api/src/domain/progression.cjs');

const sha256Hex = (s) => createHash('sha256').update(String(s), 'utf8').digest('hex');
const readRepoText = (rel) => readFileSync(resolve(REPO_ROOT, rel), 'utf8').replaceAll('\r\n', '\n');
const readRepoJson = (rel) => JSON.parse(readRepoText(rel));
const VALID_JUSTIFICATION = 'Vì lực thay đổi cốt lõi của tình huống đòi hỏi tách phần biến đổi khỏi phần ổn định và tránh phải sửa bộ điều phối chung mỗi lần mở rộng nên cơ chế chọn phải giữ hợp đồng chung và ủy quyền rõ ràng giữa các thành phần';

const TEMP_BASELINE = listPatternTempDirs();
const MANAGED_ENV_KEYS = [
    'CODENAVI_LOCAL_PATTERN_CERT',
    'CODENAVI_CPP_BIN',
    'CODENAVI_PYTHON_BIN',
    'CODENAVI_JAVAC_BIN',
    'CODENAVI_JAVA_BIN',
    'JAVA_HOME',
    'PYTHONDONTWRITEBYTECODE',
];
const ENV_BASELINE = new Map(MANAGED_ENV_KEYS.map((k) => [k, process.env[k]]));
const PATH_KEYS_BASELINE = Object.keys(process.env).filter((k) => k.toLowerCase() === 'path');

after(() => {
    const afterTemp = listPatternTempDirs().filter((n) => !TEMP_BASELINE.includes(n));
    assert.deepEqual(afterTemp, [], `New codenavi-pattern-* temp dirs left behind: ${afterTemp.join(', ')}`);
    for (const [k, v] of ENV_BASELINE) {
        assert.equal(process.env[k], v, `Environment variable ${k} was not restored`);
    }
    assert.deepEqual(Object.keys(process.env).filter((k) => k.toLowerCase() === 'path'), PATH_KEYS_BASELINE);
});

function assertCleanText(text, label) {
    assert.equal(text.includes('\r'), false, `${label} contains CR (must be LF only)`);
    assert.ok(text.endsWith('\n'), `${label} must end with newline`);
    assert.equal(text.endsWith('\n\n'), false, `${label} must end with a single trailing newline`);
    assert.equal(/\u1eddI|\u1edfI/.test(text), false, `${label} contains forbidden U+1EDD/U+1EDF + I sequence`);
}

test('curriculum-exploration.mjs is a pure zero-import leaf and scoped draft key matches level-view pure gameCodeDraftKey', () => {
    const rel = 'apps/web/src/domain/pattern-scenarios/curriculum-exploration.mjs';
    const src = readRepoText(rel);
    assertCleanText(src, rel);
    assert.equal(/\bimport\b\s*(?:\(|[^'"]*from)/.test(src), false, 'domain module must have zero imports');
    const codeOnly = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1');
    for (const re of [/from\s+['"]node:/, /\brequire\s*\(/, /\bdocument\s*[.[]/, /\bwindow\s*[.[]/, /\blocalStorage\s*[.[]/, /\bfetch\s*\(/, /\bMath\.random\b/, /\bDate\.now\b/, /\bprocess\.env\b/]) {
        assert.equal(re.test(codeOnly), false, `domain module code must not match ${re}`);
    }

    // Extract pure draft key helpers from core/state/draft-store.mjs (re-exported by level-drafts.mjs / level-view.mjs) without importing DOM-bound code.
    const dsSrc = readRepoText('apps/web/src/core/state/draft-store.mjs');
    const startIdx = dsSrc.indexOf('function draftPart(value)');
    const endIdx = dsSrc.indexOf('function utf8Bytes(value)');
    const keyStart = dsSrc.indexOf('export function gameDraftOwnerSegment(');
    const keyEnd = dsSrc.indexOf('export function gamePatternDraftKey(');
    assert.ok(startIdx >= 0 && endIdx > startIdx && keyStart >= 0 && keyEnd > keyStart, 'pure draft key helpers present in core/state/draft-store.mjs');
    const snippet = 'const GAME_DRAFT_KEY_VERSION = 2; const GAME_CODE_DRAFT_PREFIX = "codenavi:game:code:draft"; const GAME_DRAFT_PREFIX = "codenavi:game:draft";\n'
        + dsSrc.slice(startIdx, endIdx).replace(/export /g, '')
        + '\n'
        + dsSrc.slice(keyStart, keyEnd).replace(/export /g, '')
        + '\n;({ gameCodeDraftKey, gameDraftKey });';
    const pureKeys = vm.runInNewContext(snippet, Object.create(null));

    const scopes = [
        { domainId: 'codenavi', userId: 'user 7', levelId: '62', revisionId: 'rev:abc', runtimeId: 'javascript' },
        { domainId: '', userId: '', levelId: '60', revisionId: '', runtimeId: 'cpp' },
        { domainId: 'design pattern', userId: 'u/1+2', levelId: 53, revisionId: 'r#9', runtimeId: 'java' },
        { domainId: 'x', userId: 'user;DROP', levelId: '67', revisionId: 'r?x=1', runtimeId: 'python' },
    ];
    for (const s of scopes) {
        const mine = patternCodeDraftKey(s);
        const prod = pureKeys.gameCodeDraftKey({ session: { domainId: s.domainId, user: { id: s.userId } }, levelId: s.levelId, revisionId: s.revisionId, runtimeId: s.runtimeId });
        assert.equal(mine, prod, `gameCodeDraftKey parity for ${JSON.stringify(s)}`);
        assert.ok(patternCurriculumMetaKey(s).startsWith(mine + ':'));
    }
    assert.equal(patternCodeDraftKey({ levelId: '', runtimeId: 'cpp' }), null);
    assert.equal(PATTERN_CURRICULUM_STEPS.length, 3);
});

test('explanation-before-name gate, cross-domain bank, responsibility mapping and draft resume model pass pure checks', () => {
    const manifestDir = resolve(REPO_ROOT, 'content/problems/design-patterns');
    const manifests = readdirSync(manifestDir).filter((d) => /^\d\d-/.test(d)).sort()
        .map((d) => readRepoJson(`content/problems/design-patterns/${d}/problem.json`));
    const allNames = manifests.map((m) => m.designPattern.patternName).filter(Boolean);
    const allIds = manifests.map((m) => m.designPattern.patternId).filter(Boolean);

    const transfer = readRepoJson('infra/release/pattern-transfer-scenarios-v1.json');
    const transferTags = new Set(transfer.scenarios.map((s) => s.domainTag));
    assert.ok(CROSS_DOMAIN_SCENARIOS.length >= 4);
    assert.equal(new Set(CROSS_DOMAIN_SCENARIOS.map((s) => s.domainTag)).size, CROSS_DOMAIN_SCENARIOS.length);
    for (const s of CROSS_DOMAIN_SCENARIOS) {
        assert.equal(transferTags.has(s.domainTag), false, `cross-domain tag ${s.domainTag} must be unfamiliar vs TC-69 transfer fixture`);
        assert.ok(s.promptVi.length >= 100);
        assert.equal(s.options.length, 4);
        assert.equal(s.options.filter((o) => o.optionId !== s.correctOptionId && o.mismatchReasonVi).length, 3);
    }
    const plainScenarios = CROSS_DOMAIN_SCENARIOS.filter((s) => s.revealKind === 'plain-function');
    assert.equal(plainScenarios.length, 1);
    assert.equal(plainScenarios[0].patternName, null);
    const simpleCross = evaluateSimpleFunctionSufficiency({ policyCount: 1, needsRuntimeSwap: false, hasPolicyLifecycleState: false, needsOpenClosedExtension: false });
    assert.equal(simpleCross.sufficient, true);
    assert.equal(simpleCross.recommendedForm, 'plain-function-parameter');

    assert.equal(JUSTIFICATION_RUBRIC.rubricMode, 'rule-based-deterministic-not-llm');
    assert.equal(JUSTIFICATION_RUBRIC.humanLearnerStudyStatus, 'NOT_RUN_HUMAN_STUDY');

    for (const scenario of CROSS_DOMAIN_SCENARIOS) {
        const s0 = createCurriculumSession({ scenarioId: scenario.scenarioId, levelId: '62', revisionId: 'rev1', runtimeId: 'javascript', draftText: 'starter-body' });
        const preVm = buildCurriculumViewModel(s0);
        const preJson = JSON.stringify(s0) + '|' + JSON.stringify(preVm);
        const lowerPre = preJson.toLowerCase();
        assert.equal(preVm.patternNameVisible, false);
        assert.ok(Object.hasOwn(preVm, 'patternName') && preVm.patternName === null);
        assert.equal(preVm.revealedLabel, null);
        assert.equal(Object.hasOwn(preVm, 'correctOptionId'), false);
        assert.equal(Object.hasOwn(preVm, 'expectedForceTag'), false);
        assert.equal(Object.hasOwn(preVm, 'justificationDraft'), false);
        assert.equal(preVm.options.every((o) => !Object.hasOwn(o, 'isCorrect')), true);
        for (const n of allNames) assert.equal(lowerPre.includes(n.toLowerCase()), false, `${scenario.scenarioId} pre-reveal leaked ${n}`);
        for (const id of allIds) assert.equal(lowerPre.includes(id.toLowerCase()), false, `${scenario.scenarioId} pre-reveal leaked patternId ${id}`);
        if (scenario.basePatternName) assert.equal(lowerPre.includes(scenario.basePatternName.toLowerCase()), false);
        assert.equal(lowerPre.includes(scenario.revealLabel.toLowerCase()), false);

        const early = revealCurriculumPatternName(s0);
        assert.equal(early.ok, false);
        assert.equal(early.code, 'JUSTIFICATION_REQUIRED_BEFORE_NAME_REVEAL');
        assert.equal(early.state.patternNameVisible, false);

        const negatives = [
            ['', 'JUSTIFICATION_EMPTY'],
            [' \n\t ', 'JUSTIFICATION_WHITESPACE_ONLY'],
            ['vì nó gọn và tốt', 'JUSTIFICATION_TOO_SHORT'],
            ...(scenario.patternName ? [
                [scenario.patternName, 'JUSTIFICATION_PATTERN_NAME_ONLY'],
                [scenario.basePatternName.toLowerCase(), 'JUSTIFICATION_PATTERN_NAME_ONLY'],
                [`Mẫu thiết kế ${scenario.patternName}.`, 'JUSTIFICATION_PATTERN_NAME_ONLY'],
            ] : []),
        ];
        for (const [text, expectedCode] of negatives) {
            const r = submitCurriculumJustification(s0, { justification: text, forceTag: scenario.expectedForceTag, optionId: scenario.correctOptionId });
            assert.equal(r.code, expectedCode, `${scenario.scenarioId} negative ${expectedCode}`);
            assert.equal(r.ok, false);
            assert.equal(r.state.patternNameVisible, false);
            assert.equal(r.state.patternName, null);
            assert.equal(JSON.stringify(buildCurriculumViewModel(r.state)).toLowerCase().includes((scenario.basePatternName || '___').toLowerCase()), false, 'view model must not echo typed pattern name');
        }

        // Force tag and option gate codes in exact check order.
        assert.equal(evaluateJustificationRubric(scenario, { justification: VALID_JUSTIFICATION, forceTag: null, optionId: scenario.correctOptionId }).code, 'JUSTIFICATION_FORCE_TAG_REQUIRED');
        assert.equal(evaluateJustificationRubric(scenario, { justification: VALID_JUSTIFICATION, forceTag: 'unknown-force', optionId: scenario.correctOptionId }).code, 'JUSTIFICATION_FORCE_TAG_REQUIRED');
        const wrongTag = scenario.forceTagOptions.find((f) => f.tag !== scenario.expectedForceTag).tag;
        assert.equal(evaluateJustificationRubric(scenario, { justification: VALID_JUSTIFICATION, forceTag: wrongTag, optionId: scenario.correctOptionId }).code, 'JUSTIFICATION_FORCE_TAG_MISMATCH');
        assert.equal(evaluateJustificationRubric(scenario, { justification: VALID_JUSTIFICATION, forceTag: scenario.expectedForceTag, optionId: null }).code, 'JUSTIFICATION_OPTION_REQUIRED');
        assert.equal(evaluateJustificationRubric(scenario, { justification: VALID_JUSTIFICATION, forceTag: scenario.expectedForceTag, optionId: 'bad-id' }).code, 'JUSTIFICATION_OPTION_UNKNOWN');

        // Distractor mapping mismatch vs correct responsibility mapping.
        const distractor = scenario.options.find((o) => o.optionId !== scenario.correctOptionId);
        const mBad = checkResponsibilityMapping(scenario.scenarioId, distractor.optionId);
        assert.equal(mBad.choiceCorrect, false);
        assert.ok(mBad.mismatchReasonVi && mBad.mismatchReasonVi.length > 10);
        const mOk = checkResponsibilityMapping(scenario.scenarioId, scenario.correctOptionId);
        assert.equal(mOk.choiceCorrect, true);

        const distAttempt = submitCurriculumJustification(s0, { justification: VALID_JUSTIFICATION, forceTag: scenario.expectedForceTag, optionId: distractor.optionId });
        assert.equal(distAttempt.ok, true);
        assert.equal(distAttempt.choiceCorrect, false);
        assert.equal(distAttempt.state.patternNameVisible, true);

        const accepted = submitCurriculumJustification(s0, { justification: VALID_JUSTIFICATION, forceTag: scenario.expectedForceTag, optionId: scenario.correctOptionId });
        assert.equal(accepted.ok, true);
        assert.equal(accepted.code, 'JUSTIFICATION_ACCEPTED');
        assert.equal(accepted.choiceCorrect, true);
        assert.equal(accepted.state.patternNameVisible, true);
        assert.equal(accepted.state.patternName, scenario.patternName);
        assert.equal(accepted.state.revealedLabel, scenario.revealLabel);
        assert.equal(revealCurriculumPatternName(accepted.state).ok, true);
    }

    // Draft key scope mismatch / tamper / transient non-persistence.
    const base = createCurriculumSession({ scenarioId: CROSS_DOMAIN_SCENARIOS[0].scenarioId, levelId: '62', revisionId: 'revA', runtimeId: 'javascript', draftText: 'draft-source' });
    let edited = updateCurriculumDraft(base, 'edited-draft-source').state;
    edited = updateCurriculumJustification(edited, 'nháp giải thích còn dở').state;
    edited = selectCurriculumOption(edited, CROSS_DOMAIN_SCENARIOS[0].options[1].optionId).state;
    edited = moveCurriculumStep(edited, 'edit-and-run-code').state;
    edited = applyCurriculumHintTiers(edited, ['diagram', 'invented-tier'], HINT_TIERS).state;
    edited = { ...edited, runInFlight: true };
    assert.deepEqual(edited.hintTiers, ['diagram']);
    const metaJson = serializeCurriculumMeta(edited);
    assert.equal(metaJson.includes('runInFlight'), false);
    assert.equal(metaJson.includes('"patternName"'), false);

    const hyd = hydrateCurriculumSession({ rawDraft: edited.draftText, metaJson, scope: { levelId: '62', revisionId: 'revA', runtimeId: 'javascript' }, starterSource: 'starter', knownHintTiers: HINT_TIERS });
    assert.equal(hyd.state.draftText, 'edited-draft-source');
    assert.equal(hyd.state.stepId, 'edit-and-run-code');
    assert.deepEqual(hyd.state.hintTiers, ['diagram']);
    assert.equal(hyd.state.runInFlight, false);
    assert.equal(hyd.state.patternNameVisible, false);

    const mismatch = hydrateCurriculumSession({ rawDraft: 'other-key-draft', metaJson, scope: { levelId: '62', revisionId: 'revB', runtimeId: 'javascript' }, starterSource: 'starter', knownHintTiers: HINT_TIERS });
    assert.equal(mismatch.restored.rejectionCode, 'DRAFT_SCOPE_MISMATCH');
    assert.equal(mismatch.state.stepId, PATTERN_CURRICULUM_STEPS[0]);
    assert.deepEqual(mismatch.state.hintTiers, []);

    const badJson = hydrateCurriculumSession({ rawDraft: 'raw-ok', metaJson: '{broken', scope: { levelId: '62', revisionId: 'revA', runtimeId: 'javascript' }, starterSource: 'starter', knownHintTiers: HINT_TIERS });
    assert.equal(badJson.restored.rejectionCode, 'DRAFT_META_JSON_INVALID');
    assert.equal(badJson.state.draftText, 'raw-ok');

    const tampered = hydrateCurriculumSession({ rawDraft: 'raw-ok', metaJson: JSON.stringify({ ...JSON.parse(metaJson), justificationAccepted: false, patternNameVisible: true }), scope: { levelId: '62', revisionId: 'revA', runtimeId: 'javascript' }, starterSource: 'starter', knownHintTiers: HINT_TIERS });
    assert.equal(tampered.state.patternNameVisible, false);
});

test('live 4-runtime local-toolchain audit matches committed canonical evidence byte-identically and proves item 0/2/3 numbers', { timeout: 110_000 }, async () => {
    const committedText = readRepoText(EVIDENCE_REL);
    const committed = JSON.parse(committedText);
    let report;
    try {
        report = await runPatternCurriculum69ExtAudit({ writeEvidence: false, concurrency: 12 });
    } finally {
        // Session inside audit closes in its own finally; verify temp/env invariants here too.
    }
    assert.deepEqual(report.cleanupAudit.newTempLeftoversAfterAudit, []);
    assert.deepEqual(report.cleanupAudit.newTempLeftoversAfterClose, []);
    assert.equal(report.scope.envRestoredAfterAudit, true);
    assert.equal(report.scope.singlePathEnvKeyVerified, true);

    const serialized = serializeCanonicalEvidence(report);
    assertCleanText(serialized, 'serialized canonical evidence');
    assert.equal(serialized, committedText, 'live audit canonical JSON must be byte-identical to committed evidence JSON');
    assert.deepEqual(report, committed);

    // Item 0 numbers.
    const s0 = report.item0.summary;
    assert.equal(s0.freeIdentifierRename.total, 60);
    assert.equal(s0.freeIdentifierRename.ac, 60);
    assert.equal(s0.freeIdentifierRename.acAllPhasesPassed, 60);
    assert.equal(s0.freeIdentifierRename.casesWithActualRenames, 60);
    assert.equal(s0.contractTypeRename.total, 60);
    assert.equal(s0.contractTypeRename.structuralBlocked, 60);
    assert.deepEqual(s0.contractTypeRename.reasonCodes, { MISSING_REQUIRED_DECLARATION: 60 });
    assert.equal(s0.wrongDelegationBehavioralWrongArgument.behavioralWa, 60);
    assert.equal(s0.wrongDelegationBehavioralWrongArgument.phaseAShortCircuitObserved, 60);
    assert.equal(s0.wrongDelegationMissingPolymorphicCallStructural.structuralBlockedWithSingleExpectedRule, 4);
    assert.equal(s0.wrongDelegationMissingPolymorphicCallStructural.expectedRuleId, 'pricer-delegates-to-strategy');
    assert.equal(s0.wrongDelegationBypassToConcreteStructural.structuralBlockedWithSingleExpectedRule, 4);
    assert.equal(s0.wrongDelegationBypassToConcreteStructural.expectedRuleId, 'pricer-decoupled-from-concrete-strategies');
    assert.equal(s0.compileError.ce, 60);
    assert.deepEqual(s0.compileError.passedValuesObserved, [0]);
    assert.deepEqual(s0.compileError.reasonCodes, { COMPILE_ERROR: 60 });
    assert.equal(s0.compileError.allPhaseABCSkippedCompileError, 60);
    assert.equal(s0.compileError.extensionPointsVerifiedOmittedCount, 60);
    assert.equal(s0.compileError.runPurposeProbe.ce, 4);
    assert.equal(s0.compileError.runPurposeProbe.phaseCOmittedCount, 4);

    // Item 1 partial offline (stays open).
    assert.equal(report.item1PartialOfflineEvidence.actionRecommendation, 'open');
    assert.equal(report.item1PartialOfflineEvidence.g6Engine52Status, 'NOT_RUN');
    assert.equal(report.item1PartialOfflineEvidence.referenceSubmit.ac, 60);
    assert.equal(report.item1PartialOfflineEvidence.referenceSubmit.allPhasesPassed, 60);
    assert.equal(report.item1PartialOfflineEvidence.referenceRun.total, 16);
    assert.equal(report.item1PartialOfflineEvidence.referenceRun.ac, 16);
    assert.equal(report.item1PartialOfflineEvidence.referenceRun.omitsPhaseCAndExtensionPoints, 16);
    assert.deepEqual(report.item1PartialOfflineEvidence.referenceRun.representativeSlugs, [...REPRESENTATIVE_RUN_SLUGS]);
    assert.equal(report.item2.transferScenariosFixtureSummary.total, 15);
    assert.equal(report.item2.transferScenariosFixtureSummary.cleanPrompts, 15);
    assert.equal(report.item2.transferScenariosFixtureSummary.allMap1to1, true);

    // Item 2.
    assert.equal(report.item2.rubricLabel, 'rule-based-deterministic-not-llm');
    assert.equal(report.item2.humanLearnerTransferStudy, 'NOT_RUN_HUMAN_STUDY');
    assert.equal(report.item2.allPreRevealPayloadsFreeOfAnyPatternNameOrAnswer, true);
    assert.equal(report.item2.allNegativesPassed, true);
    assert.equal(report.item2.allValidJustificationsPassedAndMapped, true);
    assert.equal(report.item2.domainTagOverlapWithTransferFixture, 0);
    assert.equal(report.item2.strategyRoleEquivalenceTeachingModel.relabeledPermutedNodesIsomorphic, true);

    // Item 3 profiles and canary guards.
    assert.equal(report.item3.screenProfiles.length, 15);
    assert.equal(report.item3.hintTierAndStarDomainEvidence.solutionHintStarCapFromCampaign, 1);
    assert.equal(report.item3.hintTierAndStarDomainEvidence.tiersAllAgree, true);
    assert.equal(report.item3.hintTierAndStarDomainEvidence.tiersAllAgree, JSON.stringify(HINT_TIERS) === JSON.stringify(report.item3.hintTierAndStarDomainEvidence.gameDtoHINT_TIERS));
    assert.deepEqual(report.item3.hintTierAndStarDomainEvidence.progressionEffectiveStarsSamples, {
        engine3NoHint: 3, engine3Nudge: 3, engine3Diagram: 3, engine3Solution: 1,
    });
    const expectedLifecycle = ['AC', 'compile-error', 'draft-resume', 'fresh', 'phase-A-fail-short-circuit', 'run-pending', 'structural-fail'];
    for (const p of report.item3.screenProfiles) {
        assert.deepEqual(p.hintTiers, [...HINT_TIERS]);
        assert.equal(Object.hasOwn(p, 'manifestHasHintsKey') && p.manifestHasHintsKey, false);
        for (const t of HINT_TIERS) assert.ok(p.hintTierDetails[t].nonEmptyDerivedContent, `non-empty derived hint body for ${p.slug} ${t}`);
        assert.deepEqual(Object.keys(p.lifecycleCases).sort(), [...expectedLifecycle].sort());
        assert.equal(p.lifecycleCases['compile-error'].crossRuntimeCountCeOutOf4, 4);
        assert.equal(p.lifecycleCases['phase-A-fail-short-circuit'].crossRuntimeCountWaShortCircuitedOutOf4, 4);
        assert.equal(p.lifecycleCases['structural-fail'].crossRuntimeCountWaSkippedStructuralOutOf4, 4);
        assert.equal(p.lifecycleCases.AC.crossRuntimeSubmitAcOutOf4, 4);
        assert.equal(p.feedbackAccess.preRun.publicSpecCleanHarnessFieldsAbsent, true);
        assert.equal(p.feedbackAccess.postRun.submitPreviewRejectedByRunSanitizerWithCode, 'HIDDEN_DATA_FORBIDDEN');
        assert.equal(p.feedbackAccess.postSubmit.ownerDtoHasPreviewAll4Runtimes, true);
        assert.equal(p.feedbackAccess.postSubmit.nonOwnerListDtoOmitsPreviewAll4Runtimes, true);
        assert.equal(p.feedbackAccess.hiddenCanaryGuard.starCapAtEngine3WithSolutionHint, 1);
        assert.equal(p.feedbackAccess.hiddenCanaryGuard.starCapAtEngine3WithNudgeDiagram, 3);
        assert.equal(p.realGradingResult.crossRuntimeSummary.referenceSubmit.ac, 4);
        assert.equal(p.realGradingResult.crossRuntimeSummary.representativeWaWrongDelegation.wa, 4);
        assert.equal(p.realGradingResult.crossRuntimeSummary.representativeCe.ce, 4);
        assert.equal(p.realGradingResult.crossRuntimeSummary.contractTypeRename.structuralBlockedWa, 4);
        if (REPRESENTATIVE_RUN_SLUGS.includes(p.slug)) {
            assert.equal(p.feedbackAccess.postRun.runOwnerDtoOmitsPhaseCAll4Runtimes, true);
            assert.equal(p.realGradingResult.crossRuntimeSummary.referenceRun.ac, 4);
        }
    }
    const guard = report.item3.hiddenCanaryGuard;
    assert.equal(guard.hiddenOnlyHarnessSentinelsLeakedTotal, 0);
    assert.equal(guard.hiddenOnlyNonZeroInputPairLeaksTotal, 0);
    assert.equal(guard.forbiddenInternalPreviewKeyHitsTotal, 0);
    assert.ok(guard.hiddenOnlyHarnessSentinelsCheckedTotal >= 1000);
    assert.ok(guard.hiddenOnlyNonZeroInputPairCanariesCheckedTotal >= 60);
    assert.equal(guard.cellsWithAtLeastOneHarnessSentinel, 60);
    assert.equal(guard.cellsWithAtLeastOneNonZeroInputPairCanary, 60);
    assert.equal(report.item3.lifecycleModelCrossCheck.draftResumeModel.exactDraftStepHintAndPartialJustificationRestored, 60);
    assert.equal(report.item3.lifecycleModelCrossCheck.draftResumeModel.tamperedMetaWithoutAcceptedJustificationKeptHidden, 60);
    assert.equal(report.item3.nativeLevelViewPatternDraftAudit.anyPatternDraftSetWritesLocalStorageOrDraftHelper, false);
    assert.equal(report.item3.nativeLevelViewPatternDraftAudit.supportsCtrlEnterRunAndCtrlShiftEnterSubmitInProductionEditor, true);

    assert.equal(report.summary.hiddenSentinelLeaksTotal, 0);
    assert.equal(report.summary.newTempLeftoversTotal, 0);
});

// ───────────────────────── Chromium DOM E2E (keyboard, touch, resume) ─────────────────────────

const VIRTUAL_ORIGIN = 'http://pattern69ext.test';

function detectChromeExecutable() {
    const detected = detectBrowserExecutable();
    return detected && isAbsolute(detected) && existsSync(detected) ? detected : null;
}

function resolvePlaywrightChromium() {
    try {
        return require('playwright-core').chromium;
    } catch {
        return require('playwright').chromium;
    }
}

function buildHarnessModuleSource() {
    // Runs inside Chromium as an ES module served from virtual origin /__ext-harness.mjs.
    return `
import { createHintPanel, HINT_TIERS } from '/apps/web/src/features/game/hint-panel.mjs';
import { renderPatternVerdict } from '/apps/web/src/components/pattern-studio/verdict.mjs';
import { verdictState, patternViolations, retainBestStars, starsSummary } from '/tests/spec-models/domain/feedback-states.mjs';
import { setLocale } from '/apps/web/src/core/i18n/i18n.mjs';
import {
    CROSS_DOMAIN_SCENARIOS,
    createCurriculumSession,
    updateCurriculumDraft,
    updateCurriculumJustification,
    selectCurriculumOption,
    selectCurriculumForceTag,
    applyCurriculumHintTiers,
    moveCurriculumStep,
    submitCurriculumJustification,
    revealCurriculumPatternName,
    buildCurriculumViewModel,
    patternCodeDraftKey,
    patternCurriculumMetaKey,
    serializeCurriculumMeta,
    hydrateCurriculumSession,
} from '/apps/web/src/domain/pattern-scenarios/curriculum-exploration.mjs';

setLocale('vi');
const BOOT = window.__BOOT__;
const scope = {
    domainId: BOOT.domainId,
    userId: BOOT.userId,
    levelId: BOOT.levelId,
    revisionId: BOOT.revisionId,
    runtimeId: BOOT.runtimeId,
};
const draftKey = patternCodeDraftKey(scope);
const metaKey = patternCurriculumMetaKey(scope);
const hintStorageKey = 'codenavi:game:hints:' + draftKey;

const hydrated = hydrateCurriculumSession({
    rawDraft: localStorage.getItem(draftKey),
    metaJson: localStorage.getItem(metaKey),
    scope: { levelId: BOOT.levelId, revisionId: BOOT.revisionId, runtimeId: BOOT.runtimeId },
    starterSource: BOOT.starterSource,
    knownHintTiers: HINT_TIERS,
    defaultScenarioId: BOOT.defaultScenarioId,
});
let state = hydrated.state;
window.__HYDRATE_INFO__ = hydrated.restored;

function el(tag, attrs = {}, children = []) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
        if (k === 'text') n.textContent = v;
        else if (k === 'checked') n.checked = Boolean(v);
        else if (k.startsWith('on') && typeof v === 'function') n[k] = v;
        else if (v !== null && v !== undefined) n.setAttribute(k, String(v));
    }
    for (const c of children) if (c) n.append(c);
    return n;
}

const root = document.getElementById('app');
root.replaceChildren();
const title = el('h1', { text: 'Focused curriculum DOM harness (not production level-view mount)' });
const gatePanel = el('section', { id: 'gate-panel', 'data-testid': 'gate-panel' });
const scenarioHost = el('fieldset', { id: 'scenario-radios' }, [el('legend', { text: 'Cross-domain scenario' })]);
gatePanel.append(scenarioHost);

const domainLabelEl = el('p', { 'data-testid': 'gate-domain-label' });
const promptEl = el('p', { 'data-testid': 'gate-prompt' });
const optionHost = el('fieldset', { id: 'option-radios' }, [el('legend', { text: 'Responsibility choice' })]);
const forceHost = el('fieldset', { id: 'force-radios' }, [el('legend', { text: 'Force tag' })]);
const justInput = el('textarea', { id: 'justification-input', 'data-testid': 'justification-input', rows: '4', cols: '60' });
const submitJustBtn = el('button', { type: 'button', 'data-testid': 'submit-justification-btn', text: 'Submit justification' });
const revealBtn = el('button', { type: 'button', 'data-testid': 'reveal-name-btn', text: 'Reveal name now' });
const statusOut = el('output', { 'data-testid': 'gate-status-code' });
const revealedOut = el('div', { 'data-testid': 'revealed-name' });
const choiceOut = el('div', { 'data-testid': 'choice-outcome', 'data-correct': '' });
const rationaleOut = el('div', { 'data-testid': 'responsibility-feedback' });
gatePanel.append(domainLabelEl, promptEl, optionHost, forceHost, justInput, submitJustBtn, revealBtn, statusOut, revealedOut, choiceOut, rationaleOut);

const stepCurrent = el('div', { 'data-testid': 'step-current' });
const stepButtons = PATTERN_CURRICULUM_STEPS_FOR_UI().map((sid, idx) =>
    el('button', { type: 'button', 'data-step-id': sid, 'data-testid': 'step-btn-' + idx, text: 'Step ' + sid, onclick: () => {
        const r = moveCurriculumStep(state, sid);
        if (r.ok) { state = r.state; persistNow(); syncGateView(); }
    } })
);
function PATTERN_CURRICULUM_STEPS_FOR_UI() {
    return ['explain-justification', 'edit-and-run-code', 'transfer-cross-domain'];
}

const codeDraft = el('textarea', { id: 'code-draft', 'data-testid': 'code-draft', rows: '12', cols: '70' });
codeDraft.value = state.draftText;
const runBtn = el('button', { type: 'button', 'data-testid': 'run-btn', text: 'Run code' });
const submitBtn = el('button', { type: 'button', 'data-testid': 'submit-btn', text: 'Submit code' });
codeDraft.addEventListener('keydown', (ev) => {
    // Mirrors level-view.mjs production shortcut: Ctrl+Enter run, Ctrl+Shift+Enter submit.
    if (ev.key !== 'Enter' || !(ev.ctrlKey || ev.metaKey)) return;
    ev.preventDefault();
    if (ev.shiftKey) submitCode('submit');
    else submitCode('run');
});
codeDraft.addEventListener('input', () => {
    state = updateCurriculumDraft(state, codeDraft.value).state;
    persistNow();
    syncGateView(false);
});
runBtn.addEventListener('click', () => submitCode('run'));
submitBtn.addEventListener('click', () => submitCode('submit'));

const verdictSummary = el('div', { 'data-testid': 'verdict-summary-box' });
const verdictCodeEl = el('span', { 'data-testid': 'verdict-code' });
const reasonCodeEl = el('span', { 'data-testid': 'reason-code' });
const purposeCodeEl = el('span', { 'data-testid': 'purpose-code' });
const fbStateCodeEl = el('span', { 'data-testid': 'feedback-state-code' });
const violCountEl = el('span', { 'data-testid': 'violation-count' });
const rawStarsEl = el('span', { 'data-testid': 'raw-stars' });
const effStarsEl = el('span', { 'data-testid': 'effective-stars' });
verdictSummary.append(verdictCodeEl, reasonCodeEl, purposeCodeEl, fbStateCodeEl, violCountEl, rawStarsEl, effStarsEl);
const verdictContainer = el('div', { id: 'verdict-container' });
const hintHost = el('div', { id: 'hint-host' });

root.append(
    title,
    stepCurrent,
    el('div', {}, stepButtons),
    gatePanel,
    el('h2', { text: 'Code draft' }),
    codeDraft,
    runBtn,
    submitBtn,
    hintHost,
    verdictSummary,
    verdictContainer,
);

const hintBodies = BOOT.hintBodies || {};
const hintPanel = createHintPanel({
    initialTiers: state.hintTiers,
    engineStars: 0,
    hints: hintBodies,
    storageKey: hintStorageKey,
    onOpen: async (tier) => {
        const union = [...new Set([...state.hintTiers, tier])];
        state = applyCurriculumHintTiers(state, union, HINT_TIERS).state;
        persistNow();
        syncStars();
        return { tiers: state.hintTiers };
    },
    onChange: ({ opened }) => {
        state = applyCurriculumHintTiers(state, opened, HINT_TIERS).state;
        persistNow();
        syncStars();
    },
});
hintHost.append(hintPanel.root);

let bestRawStars = 0;
let lastVerdictInfo = null;
let gradeInFlightCount = 0;

function persistNow() {
    localStorage.setItem(draftKey, state.draftText);
    localStorage.setItem(metaKey, serializeCurriculumMeta(state));
}

function syncStars() {
    const retained = retainBestStars({}, { [String(BOOT.levelId)]: bestRawStars, [String(BOOT.levelId) + ':hints']: state.hintTiers });
    const summary = starsSummary(retained);
    rawStarsEl.textContent = String(bestRawStars);
    effStarsEl.textContent = String(summary.effectiveTotal);
}

function buildScenarioRadiosOnce() {
    for (let i = 0; i < CROSS_DOMAIN_SCENARIOS.length; i++) {
        const s = CROSS_DOMAIN_SCENARIOS[i];
        const input = el('input', { type: 'radio', name: 'scenario', value: s.scenarioId, 'data-testid': 'scenario-radio-' + i, id: 'scenario-radio-' + i });
        input.addEventListener('change', () => {
            if (!input.checked) return;
            const prevDraft = state.draftText;
            const prevHints = state.hintTiers;
            state = createCurriculumSession({
                scenarioId: s.scenarioId,
                levelId: scope.levelId,
                revisionId: scope.revisionId,
                runtimeId: scope.runtimeId,
                draftText: prevDraft,
            });
            state = applyCurriculumHintTiers(state, prevHints, HINT_TIERS).state;
            persistNow();
            renderChoiceGroups();
            syncGateView(true);
        });
        const label = el('label', { 'data-testid': 'scenario-label-' + i, for: 'scenario-radio-' + i }, [input, el('span', { text: s.domainLabelVi })]);
        scenarioHost.append(label);
    }
}

function renderChoiceGroups() {
    const vmNow = buildCurriculumViewModel(state);
    optionHost.querySelectorAll('label').forEach((n) => n.remove());
    forceHost.querySelectorAll('label').forEach((n) => n.remove());
    vmNow.options.forEach((o) => {
        const input = el('input', { type: 'radio', name: 'option', value: o.optionId, 'data-testid': 'option-radio-' + o.optionId });
        input.addEventListener('change', () => {
            if (!input.checked) return;
            state = selectCurriculumOption(state, o.optionId).state;
            persistNow();
            syncGateView(false);
        });
        optionHost.append(el('label', { 'data-testid': 'option-label-' + o.optionId }, [input, el('span', { text: o.labelVi + ' — ' + o.responsibilityVi })]));
    });
    vmNow.forceTagOptions.forEach((f) => {
        const input = el('input', { type: 'radio', name: 'forceTag', value: f.tag, 'data-testid': 'force-radio-' + f.tag });
        input.addEventListener('change', () => {
            if (!input.checked) return;
            state = selectCurriculumForceTag(state, f.tag).state;
            persistNow();
            syncGateView(false);
        });
        forceHost.append(el('label', { 'data-testid': 'force-label-' + f.tag }, [input, el('span', { text: f.labelVi })]));
    });
}

function syncGateView(fullSync = true) {
    const vm = buildCurriculumViewModel(state);
    domainLabelEl.textContent = vm.domainLabelVi;
    promptEl.textContent = vm.promptVi;
    stepCurrent.textContent = vm.stepId;
    if (document.activeElement !== justInput) justInput.value = state.justificationDraft;
    for (const r of scenarioHost.querySelectorAll('input[type="radio"]')) r.checked = r.value === state.scenarioId;
    for (const r of optionHost.querySelectorAll('input[type="radio"]')) r.checked = r.value === state.selectedOptionId;
    for (const r of forceHost.querySelectorAll('input[type="radio"]')) r.checked = r.value === state.selectedForceTag;
    statusOut.textContent = state.lastRejectionCode || (vm.justificationAccepted ? 'JUSTIFICATION_ACCEPTED' : '');
    revealedOut.textContent = vm.patternNameVisible ? String(vm.revealedLabel || '') : '';
    revealedOut.setAttribute('data-visible', vm.patternNameVisible ? 'true' : 'false');
    choiceOut.setAttribute('data-correct', vm.patternNameVisible ? String(Boolean(vm.choiceCorrect)) : '');
    choiceOut.textContent = vm.patternNameVisible
        ? (vm.choiceCorrect ? 'RESPONSIBILITY_MATCH_OK' : 'RESPONSIBILITY_MISMATCH: ' + (vm.mismatchReasonVi || ''))
        : '';
    rationaleOut.textContent = vm.patternNameVisible && vm.forceRationaleVi ? vm.forceRationaleVi : '';
    if (fullSync) syncStars();
}

justInput.addEventListener('input', () => {
    state = updateCurriculumJustification(state, justInput.value).state;
    persistNow();
});
justInput.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter' && ev.ctrlKey) {
        ev.preventDefault();
        submitJust();
    }
});
submitJustBtn.addEventListener('click', submitJust);
revealBtn.addEventListener('click', () => {
    const r = revealCurriculumPatternName(state);
    state = r.state;
    persistNow();
    statusOut.textContent = r.code;
    syncGateView(false);
    statusOut.textContent = r.code;
});

function submitJust() {
    const r = submitCurriculumJustification(state);
    state = r.state;
    persistNow();
    syncGateView(false);
    statusOut.textContent = r.code;
}

async function submitCode(purpose) {
    const body = { slug: BOOT.slug, runtimeId: BOOT.runtimeId, source: codeDraft.value, purpose };
    state = { ...state, runInFlight: true };
    gradeInFlightCount++;
    try {
        const res = await fetch('/__grade', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
        const payload = await res.json();
        if (!res.ok) throw new Error(payload.error || 'grade failed');
        const record = payload.record;
        state = { ...state, runInFlight: false };
        const fbRow = verdictState(record);
        const violations = patternViolations(record);
        verdictContainer.replaceChildren();
        renderPatternVerdict(verdictContainer, record, {}, undefined);
        verdictCodeEl.textContent = String(record.verdict);
        reasonCodeEl.textContent = String(record.reasonCode);
        purposeCodeEl.textContent = String(record.purpose);
        fbStateCodeEl.textContent = String(fbRow.code);
        violCountEl.textContent = String(violations.length);
        if (record.verdict === 'AC' && purpose === 'submit' && Number.isSafeInteger(record.stars)) {
            bestRawStars = Math.max(bestRawStars, record.stars);
        }
        syncStars();
        lastVerdictInfo = {
            verdict: record.verdict,
            reasonCode: record.reasonCode,
            purpose: record.purpose,
            passed: record.passed,
            total: record.total,
            feedbackStateCode: fbRow.code,
            feedbackStateStars: fbRow.stars,
            violationCount: violations.length,
            hasExtensionPointsVerified: Boolean(record.designPatternPreview && record.designPatternPreview.behavioralSummary && Object.hasOwn(record.designPatternPreview.behavioralSummary, 'extensionPointsVerified')),
            gradeInFlightCount: gradeInFlightCount - 1,
        };
    } catch (err) {
        state = { ...state, runInFlight: false };
        verdictCodeEl.textContent = 'HARNESS_ERROR';
        reasonCodeEl.textContent = String(err && err.message || err);
    }
}

buildScenarioRadiosOnce();
renderChoiceGroups();
syncGateView(true);
syncStars();
persistNow();

window.__extHarness = {
    getState: () => ({ ...state, hintTiers: [...state.hintTiers], runInFlight: Boolean(state.runInFlight) }),
    getViewModel: () => buildCurriculumViewModel(state),
    getLastVerdict: () => lastVerdictInfo,
    getDraftKey: () => draftKey,
    getMetaKey: () => metaKey,
    getHintPanelOpened: () => hintPanel.getOpenedTiers(),
};
window.__EXT_READY__ = true;
`;
}

function buildPageHtml(bootConfig, harnessPath = '/__ext-harness.mjs') {
    const safeBoot = JSON.stringify(bootConfig).replaceAll('<', '\\u003c');
    return '<!doctype html><html lang="vi"><head><meta charset="utf-8"><title>Phase 69 ext harness</title>'
        + '<style>body{font-family:system-ui,sans-serif;margin:12px}label{display:block;margin:3px 0}textarea{display:block;margin:4px 0}button{margin:2px 4px 2px 0}</style>'
        + '</head><body><main id="app"></main>'
        + `<script>window.__BOOT__ = ${safeBoot};</script>`
        + `<script type="module" src="${harnessPath}"></script>`
        + '</body></html>';
}

function publicRecordInput(problemId, runtimeId, { purpose, lifecycle, verdict = null, reasonCode = null, preview = null, stars }) {
    const iso = '2026-12-28T00:00:00.000Z';
    return {
        _id: `p69ext-dom-${problemId}-${runtimeId}-${purpose}`,
        pid: problemId,
        time: 1,
        memory: 64,
        code: 'source',
        codenavi: {
            revisionId: 'rev-p69ext-dom',
            runtimeId,
            mode: 'design_pattern',
            purpose,
            lifecycle,
            generation: 1,
            sequence: 1,
            ...(verdict ? { verdict } : {}),
            ...(reasonCode ? { reasonCode } : {}),
            createdAt: iso,
            updatedAt: iso,
            cleanupPending: false,
            ...(preview ? { designPatternPreview: preview } : {}),
            ...(stars !== undefined ? { stars } : {}),
        },
    };
}

async function setupDomContext(context, shared) {
    const harnessJs = buildHarnessModuleSource();
    const srcRoot = resolve(REPO_ROOT, 'apps/web/src');
    const gradeQueue = shared.gradeQueues;

    await context.route('**/*', async (route) => {
        const req = route.request();
        const u = new URL(req.url());
        if (u.origin !== VIRTUAL_ORIGIN) {
            shared.externalRequests.push(req.url());
            await route.abort('blockedbyclient');
            return;
        }
        if (u.pathname === '/' || u.pathname === '/index.html') {
            const slug = u.searchParams.get('slug') || STRATEGY_SLUG;
            const scenarioId = u.searchParams.get('scenario') || CROSS_DOMAIN_SCENARIOS[0].scenarioId;
            const entry = shared.manifestsBySlug.get(slug);
            const rt = u.searchParams.get('rt') || 'javascript';
            const pubSpec = domain.publicDesignPatternSpec(entry.manifest.designPattern);
            const pubProblem = domain.publicProblem({ manifest: entry.manifest }, { docId: String(entry.problemId) }, {});
            const hintProblem = { ...pubProblem, mode: 'design_pattern', statement: entry.manifest.statement, editorial: entry.manifest.editorial, designPattern: pubSpec };
            const boot = {
                slug,
                levelId: entry.levelId,
                problemId: entry.problemId,
                revisionId: sha256Hex(JSON.stringify(entry.manifest)).slice(0, 16),
                domainId: 'codenavi',
                userId: 'dom-learner-69',
                runtimeId: rt,
                defaultScenarioId: scenarioId,
                starterSource: entry.manifest.starterCode[rt],
                hintBodies: buildHintContent(hintProblem, 'vi'),
            };
            await route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: buildPageHtml(boot) });
            return;
        }
        if (u.pathname === '/__ext-harness.mjs') {
            await route.fulfill({ status: 200, contentType: 'text/javascript; charset=utf-8', body: harnessJs });
            return;
        }
        if (u.pathname === '/__grade' && req.method() === 'POST') {
            const body = JSON.parse(req.postData() || '{}');
            const entry = shared.manifestsBySlug.get(body.slug);
            if (!entry || !RUNTIME_IDS.includes(body.runtimeId)) {
                await route.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ error: 'bad grade target' }) });
                return;
            }
            try {
                // Optional artificial in-flight delay so tests can reload while runInFlight is true.
                if (shared.delayNextGradePromise) {
                    const gate = shared.delayNextGradePromise;
                    shared.delayNextGradePromise = null;
                    const decision = await gate.promise;
                    if (decision === 'abort') {
                        await route.abort('aborted').catch(() => {});
                        return;
                    }
                }
                const r = await shared.session.execute({
                    mode: 'design_pattern',
                    runtimeId: body.runtimeId,
                    source: body.source,
                    purpose: body.purpose,
                    execution: {
                        designPattern: entry.manifest.designPattern,
                        limits: entry.manifest.limits,
                        testcases: entry.manifest.testcases,
                    },
                });
                const stars = body.purpose === 'submit' && r.verdict === 'AC' ? 3 : undefined;
                const dto = domain.publicRecord(publicRecordInput(entry.problemId, body.runtimeId, {
                    purpose: body.purpose,
                    lifecycle: 'finished',
                    verdict: r.verdict,
                    reasonCode: r.reasonCode,
                    preview: r.designPatternPreview,
                    stars,
                }), true);
                const rec = {
                    purpose: body.purpose,
                    runtimeId: body.runtimeId,
                    sourceSha256: sha256Hex(body.source),
                    starterSha256: sha256Hex(entry.manifest.starterCode[body.runtimeId]),
                    sourceLength: body.source.length,
                    verdict: r.verdict,
                    reasonCode: r.reasonCode,
                    verdictStateCode: undefined,
                };
                delete rec.verdictStateCode;
                gradeQueue.push(rec);
                await route.fulfill({ status: 200, contentType: 'application/json; charset=utf-8', body: JSON.stringify({ record: dto }) }).catch(() => {});
            } catch (err) {
                await route.fulfill({ status: 500, contentType: 'application/json; charset=utf-8', body: JSON.stringify({ error: String(err?.message || err) }) });
            }
            return;
        }
        if ((u.pathname.startsWith('/apps/web/src/') || u.pathname.startsWith('/tests/spec-models/domain/')) && u.pathname.endsWith('.mjs')) {
            const rel = decodeURIComponent(u.pathname).replace(/^\/+/, '');
            const abs = resolve(REPO_ROOT, rel);
            const allowedRoot = u.pathname.startsWith('/tests/spec-models/domain/')
                ? resolve(REPO_ROOT, 'tests/spec-models/domain')
                : srcRoot;
            if (!abs.startsWith(allowedRoot + sep)) {
                shared.unexpectedRequests.push(u.pathname);
                await route.abort('blockedbyclient');
                return;
            }
            if (!existsSync(abs)) {
                shared.unexpectedRequests.push('missing:' + u.pathname);
                await route.fulfill({ status: 404, contentType: 'text/plain', body: 'not found' });
                return;
            }
            await route.fulfill({ status: 200, contentType: 'text/javascript; charset=utf-8', body: readFileSync(abs, 'utf8') });
            return;
        }
        shared.unexpectedRequests.push(u.pathname);
        await route.abort('blockedbyclient');
    });
}

test('Chromium DOM E2E: keyboard flow, hint/star-cap domain rules, resume on reload, CE/short-circuit verdict cards and touch emulation', { timeout: 115_000 }, async (t) => {
    const chromium = resolvePlaywrightChromium();
    const executablePath = detectChromeExecutable();
    const launchOptions = { headless: true };
    if (executablePath) launchOptions.executablePath = executablePath;
    const browser = await chromium.launch(launchOptions);

    const manifestsBySlug = new Map();
    const contentDir = resolve(REPO_ROOT, 'content/problems/design-patterns');
    const catalog = readRepoJson('content/problems/design-patterns/catalog.json');
    const campaign = readRepoJson('content/game/campaign.json');
    for (const slug of readdirSync(contentDir).filter((d) => /^\d\d-/.test(d)).sort()) {
        const raw = readRepoJson(`content/problems/design-patterns/${slug}/problem.json`);
        const manifest = domain.validateManifest(raw);
        const catItem = catalog.problems.find((p) => p.slug === slug);
        const lv = campaign.levels.find((l) => l.slug === slug);
        manifestsBySlug.set(slug, {
            manifest,
            problemId: catItem.problemId,
            levelId: String(lv.levelId),
            worldId: lv.worldId,
        });
    }

    const session = createLocalPatternSession({ concurrency: 4 });
    const tempBefore = listPatternTempDirs();
    const shared = {
        manifestsBySlug,
        session,
        gradeQueues: [],
        externalRequests: [],
        unexpectedRequests: [],
        delayNextGradePromise: null,
    };
    const contextOptionsDesktop = { viewport: { width: 1280, height: 960 } };
    let desktopContext = null;
    let touchContext = null;
    let browserClosedCleanly = false;

    try {
        desktopContext = await browser.newContext(contextOptionsDesktop);
        await setupDomContext(desktopContext, shared);
        const page = await desktopContext.newPage();
        const pageErrors = [];
        page.on('pageerror', (err) => pageErrors.push(String(err?.stack || err)));
        page.on('dialog', (d) => d.accept());

        const strategyEntry = manifestsBySlug.get(STRATEGY_SLUG);
        const strategyStarter = strategyEntry.manifest.starterCode.javascript;
        const strategyRef = strategyEntry.manifest.referenceSolutions.javascript;

        // ── A. Cross-domain explanation-before-name + responsibility mapping via real keyboard ──
        await page.goto(`${VIRTUAL_ORIGIN}/?slug=${STRATEGY_SLUG}&scenario=${CROSS_DOMAIN_SCENARIOS[0].scenarioId}`, { waitUntil: 'load' });
        await page.waitForFunction(() => window.__EXT_READY__ === true, null, { timeout: 20000 });

        const panelTextPre = await page.getByTestId('gate-panel').textContent();
        const preGateState = await page.evaluate(() => ({ state: window.__extHarness.getState(), vm: window.__extHarness.getViewModel() }));
        assert.equal(preGateState.state.patternNameVisible, false);
        assert.equal(preGateState.vm.patternName, null);
        assert.equal(preGateState.vm.patternNameVisible, false);
        for (const name of manifestsBySlug.size ? [...manifestsBySlug.values()].map((m) => m.manifest.designPattern.patternName) : []) {
            assert.equal(panelTextPre.includes(name), false, `pre-reveal gate panel must not contain ${name}`);
        }

        // Early reveal via keyboard Enter on focused reveal button.
        await page.getByTestId('reveal-name-btn').focus();
        await page.keyboard.press('Enter');
        assert.equal(await page.getByTestId('gate-status-code').textContent(), 'JUSTIFICATION_REQUIRED_BEFORE_NAME_REVEAL');
        assert.equal(await page.getByTestId('revealed-name').textContent(), '');
        assert.equal((await page.evaluate(() => window.__extHarness.getState())).patternNameVisible, false);

        // Keyboard whitespace, short non-name, pattern-name-only rejections (Control+A + type + Ctrl+Enter).
        await page.getByTestId('justification-input').focus();
        for (const [text, expectedCode] of [
            ['   ', 'JUSTIFICATION_WHITESPACE_ONLY'],
            ['vì nó tốt', 'JUSTIFICATION_TOO_SHORT'],
            ['Strategy', 'JUSTIFICATION_PATTERN_NAME_ONLY'],
        ]) {
            await page.keyboard.press('Control+A');
            await page.keyboard.type(text);
            await page.keyboard.press('Control+Enter');
            assert.equal(await page.getByTestId('gate-status-code').textContent(), expectedCode, `keyboard gate code for ${JSON.stringify(text)}`);
            assert.equal(await page.getByTestId('revealed-name').textContent(), '');
            const vmNow = await page.evaluate(() => window.__extHarness.getViewModel());
            assert.equal(JSON.stringify(vmNow).includes('Strategy'), false, 'serialized VM never echoes typed pattern name');
            assert.equal((await page.getByTestId('gate-panel').textContent()).includes('Strategy'), false, 'panel textContent excludes textarea value');
        }

        // Keyboard force tag selection via ArrowDown/ArrowUp on native radio group: first check index 0 via Space, ArrowDown to index 1 (wrong tag).
        const forceTags0 = CROSS_DOMAIN_SCENARIOS[0].forceTagOptions.map((f) => f.tag);
        const expectedForceIndex0 = forceTags0.indexOf(CROSS_DOMAIN_SCENARIOS[0].expectedForceTag); // 0
        await page.getByTestId(`force-radio-${forceTags0[0]}`).focus();
        await page.keyboard.press('Space');
        let stNow = await page.evaluate(() => window.__extHarness.getState());
        assert.equal(stNow.selectedForceTag, forceTags0[0], 'Space checks first force radio');
        if (forceTags0.length > 1) {
            await page.keyboard.press('ArrowDown');
            const expectedIdx = (0 + 1) % forceTags0.length;
            stNow = await page.evaluate(() => window.__extHarness.getState());
            assert.equal(stNow.selectedForceTag, forceTags0[expectedIdx], 'ArrowDown moves native radio selection to next force tag');
        }
        // Move via keyboard to expected force tag exactly (0 mismatches along each step).
        let curIdx = forceTags0.indexOf(stNow.selectedForceTag);
        for (let guard = 0; curIdx !== expectedForceIndex0 && guard <= forceTags0.length; guard++) {
            await page.keyboard.press('ArrowDown');
            curIdx = (curIdx + 1) % forceTags0.length;
            stNow = await page.evaluate(() => window.__extHarness.getState());
            assert.equal(stNow.selectedForceTag, forceTags0[curIdx], 'each ArrowDown matches expected radio index');
        }
        // Verify wrong force tag rejection with valid justification via keyboard.
        const wrongForceTag = forceTags0[1 % forceTags0.length];
        if (wrongForceTag !== CROSS_DOMAIN_SCENARIOS[0].expectedForceTag) {
            await page.getByTestId(`force-radio-${wrongForceTag}`).focus();
            // Press Space in case focusing already checked; ensure deterministic check of wrongForceTag:
            stNow = await page.evaluate(() => window.__extHarness.getState());
            if (stNow.selectedForceTag !== wrongForceTag) await page.keyboard.press('Space');
            await page.getByTestId('justification-input').focus();
            await page.keyboard.press('Control+A');
            await page.keyboard.type(VALID_JUSTIFICATION);
            await page.keyboard.press('Control+Enter');
            assert.equal(await page.getByTestId('gate-status-code').textContent(), 'JUSTIFICATION_FORCE_TAG_MISMATCH');
        }

        // Choose distractor option index 0 via keyboard (focus radio 0, Space), valid justification + correct force tag via keyboard.
        const s0Options = CROSS_DOMAIN_SCENARIOS[0].options.map((o) => o.optionId);
        const distractorOptId = s0Options[0];
        await page.getByTestId(`force-radio-${forceTags0[expectedForceIndex0]}`).focus();
        await page.keyboard.press('Space'); // already checked radio stays checked, selection unchanged
        assert.equal((await page.evaluate(() => window.__extHarness.getState())).selectedForceTag, forceTags0[expectedForceIndex0]);
        await page.getByTestId(`option-radio-${s0Options[0]}`).focus();
        await page.keyboard.press('Space');
        assert.equal((await page.evaluate(() => window.__extHarness.getState())).selectedOptionId, s0Options[0]);
        await page.getByTestId('justification-input').focus();
        await page.keyboard.press('Control+A');
        await page.keyboard.type(VALID_JUSTIFICATION);
        await page.keyboard.press('Control+Enter');
        assert.equal(await page.getByTestId('gate-status-code').textContent(), 'JUSTIFICATION_ACCEPTED');
        assert.equal(await page.getByTestId('revealed-name').textContent(), 'Strategy');
        assert.equal(await page.getByTestId('choice-outcome').getAttribute('data-correct'), 'false');
        assert.ok((await page.getByTestId('choice-outcome').textContent()).startsWith('RESPONSIBILITY_MISMATCH'));

        // Now choose correct option via real ArrowDown steps from index 0 -> index 2 (log-opt-3) with 0 mismatch.
        const correctOptIdx0 = s0Options.indexOf(CROSS_DOMAIN_SCENARIOS[0].correctOptionId); // 2
        assert.equal(correctOptIdx0, 2);
        let optIdx = 0;
        await page.getByTestId(`option-radio-${s0Options[0]}`).focus();
        for (let step = 1; step <= correctOptIdx0; step++) {
            await page.keyboard.press('ArrowDown');
            optIdx = (optIdx + 1) % s0Options.length;
            const curOpt = (await page.evaluate(() => window.__extHarness.getState())).selectedOptionId;
            assert.equal(curOpt, s0Options[optIdx], `keyboard ArrowDown option ${step}`);
        }
        assert.equal((await page.evaluate(() => window.__extHarness.getState())).selectedOptionId, s0Options[correctOptIdx0]);
        // Re-accept with corrected responsibility choice (valid justification still in textarea).
        await page.getByTestId('justification-input').focus();
        await page.keyboard.press('Control+Enter');
        assert.equal(await page.getByTestId('choice-outcome').getAttribute('data-correct'), 'true');
        assert.equal((await page.getByTestId('choice-outcome').textContent()), 'RESPONSIBILITY_MATCH_OK');

        // Switch cross-domain scenario to scenario #1 (clinic, target Observer) via keyboard ArrowDown on scenario radio group.
        await page.getByTestId('scenario-radio-0').focus();
        await page.keyboard.press('Space');
        assert.equal((await page.evaluate(() => window.__extHarness.getState())).scenarioId, CROSS_DOMAIN_SCENARIOS[0].scenarioId);
        await page.keyboard.press('ArrowDown');
        const stScenario1 = await page.evaluate(() => window.__extHarness.getState());
        assert.equal(stScenario1.scenarioId, CROSS_DOMAIN_SCENARIOS[1].scenarioId, 'ArrowDown selects next cross-domain scenario radio');
        assert.equal(stScenario1.patternNameVisible, false, 'switching scenario resets name visibility gate');
        assert.equal(stScenario1.patternName, null);
        assert.equal(await page.getByTestId('revealed-name').textContent(), '');

        // Answer scenario #1 via responsibility mapping using keyboard only.
        const s1 = CROSS_DOMAIN_SCENARIOS[1];
        const s1ForceTags = s1.forceTagOptions.map((f) => f.tag);
        const s1ExpectedForceIdx = s1ForceTags.indexOf(s1.expectedForceTag); // 1
        await page.getByTestId(`force-radio-${s1ForceTags[0]}`).focus();
        await page.keyboard.press('Space');
        let fIdx = 0;
        for (let guard = 0; fIdx !== s1ExpectedForceIdx && guard <= s1ForceTags.length; guard++) {
            await page.keyboard.press('ArrowDown');
            fIdx = (fIdx + 1) % s1ForceTags.length;
            assert.equal((await page.evaluate(() => window.__extHarness.getState())).selectedForceTag, s1ForceTags[fIdx]);
        }
        const s1OptIds = s1.options.map((o) => o.optionId);
        const s1CorrectIdx = s1OptIds.indexOf(s1.correctOptionId); // 3
        await page.getByTestId(`option-radio-${s1OptIds[0]}`).focus();
        await page.keyboard.press('Space');
        let oIdx = 0;
        for (let guard = 0; oIdx !== s1CorrectIdx && guard <= s1OptIds.length; guard++) {
            await page.keyboard.press('ArrowDown');
            oIdx = (oIdx + 1) % s1OptIds.length;
            assert.equal((await page.evaluate(() => window.__extHarness.getState())).selectedOptionId, s1OptIds[oIdx]);
        }
        await page.getByTestId('justification-input').focus();
        await page.keyboard.press('Control+A');
        await page.keyboard.type(VALID_JUSTIFICATION);
        await page.keyboard.press('Control+Enter');
        assert.equal(await page.getByTestId('revealed-name').textContent(), 'Observer');
        assert.equal(await page.getByTestId('choice-outcome').getAttribute('data-correct'), 'true');

        // ── B. Step choice via keyboard + real hint panel keyboard + code draft Run/Submit via keyboard + real verdict.mjs ──
        // Step choice: click button via keyboard Space after focus.
        await page.getByTestId('step-btn-1').focus();
        await page.keyboard.press('Space');
        assert.equal((await page.evaluate(() => window.__extHarness.getState())).stepId, 'edit-and-run-code');
        assert.equal(await page.getByTestId('step-current').textContent(), 'edit-and-run-code');

        // Hint keyboard: focus nudge, ArrowDown moves focus to diagram, Space opens diagram (free tier -> cap stays 3).
        await page.locator('[data-testid="hint-tier-nudge"]').focus();
        await page.keyboard.press('ArrowDown');
        const focusedHintTestId = await page.evaluate(() => document.activeElement && document.activeElement.getAttribute('data-testid'));
        assert.equal(focusedHintTestId, 'hint-tier-diagram', 'hint panel ArrowDown roving focus');
        await page.keyboard.press('Space');
        await page.waitForFunction(() => document.querySelector('[data-testid="hint-tier-diagram"]').getAttribute('aria-pressed') === 'true');
        const hintOpenedAfterDiagram = await page.evaluate(() => window.__extHarness.getHintPanelOpened());
        assert.deepEqual(hintOpenedAfterDiagram, ['diagram']);
        assert.deepEqual((await page.evaluate(() => window.__extHarness.getState())).hintTiers, ['diagram']);

        // Edit code draft via keyboard Control+A + insertText + plain keyboard.type marker.
        const draftWithMarker = `${strategyRef}\n// typed-via-keyboard-run-69`;
        await page.getByTestId('code-draft').focus();
        await page.keyboard.press('Control+A');
        await page.keyboard.insertText(strategyRef + '\n');
        await page.keyboard.type('// typed-via-keyboard-run-69');
        const editedDraftDom = await page.getByTestId('code-draft').inputValue();
        assert.ok(editedDraftDom.includes(strategyRef));
        assert.ok(editedDraftDom.includes('// typed-via-keyboard-run-69'));
        assert.notEqual(editedDraftDom, strategyStarter);
        const draftKey = await page.evaluate(() => window.__extHarness.getDraftKey());
        assert.equal(await page.evaluate((k) => localStorage.getItem(k), draftKey), editedDraftDom, 'localStorage draft updated synchronously on input');

        // Run via Control+Enter shortcut on code textarea (mirrors level-view.mjs).
        await page.getByTestId('code-draft').focus();
        await page.keyboard.press('Control+Enter');
        await page.waitForFunction(() => document.querySelector('[data-testid="verdict-code"]').textContent === 'AC', null, { timeout: 30000 });
        assert.equal(await page.getByTestId('purpose-code').textContent(), 'run');
        assert.equal(await page.getByTestId('feedback-state-code').textContent(), 'AC');
        assert.equal(await page.getByTestId('effective-stars').textContent(), '0', 'run purpose never awards stars');
        let phaseCards = await page.locator('#verdict-container [data-phase]').evaluateAll((els) => els.map((e) => ({ phase: e.getAttribute('data-phase'), status: e.getAttribute('data-status') })));
        assert.deepEqual(phaseCards.map((c) => c.phase), ['phaseA', 'phaseB'], 'run verdict DOM has only phase A and phase B cards');
        assert.ok(phaseCards.every((c) => c.status === 'completed'));
        assert.equal(await page.locator('#verdict-container [data-phase="phaseC"]').count(), 0);
        assert.equal(shared.gradeQueues.at(-1).purpose, 'run');
        assert.equal(shared.gradeQueues.at(-1).sourceSha256, sha256Hex(editedDraftDom));
        assert.notEqual(shared.gradeQueues.at(-1).sourceSha256, sha256Hex(strategyStarter));

        // Submit via Tab navigation to Submit button + Enter (Tab from code-draft -> run-btn -> submit-btn).
        await page.getByTestId('code-draft').focus();
        await page.keyboard.press('Tab');
        assert.equal(await page.evaluate(() => document.activeElement.getAttribute('data-testid')), 'run-btn');
        await page.keyboard.press('Tab');
        assert.equal(await page.evaluate(() => document.activeElement.getAttribute('data-testid')), 'submit-btn');
        await page.keyboard.press('Enter');
        await page.waitForFunction(() => document.querySelector('[data-testid="purpose-code"]').textContent === 'submit' && document.querySelector('[data-testid="verdict-code"]').textContent === 'AC', null, { timeout: 30000 });
        phaseCards = await page.locator('#verdict-container [data-phase]').evaluateAll((els) => els.map((e) => ({ phase: e.getAttribute('data-phase'), status: e.getAttribute('data-status') })));
        assert.deepEqual(phaseCards.map((c) => c.phase), ['phaseA', 'phaseB', 'phaseC']);
        assert.ok(phaseCards.every((c) => c.status === 'completed'));
        assert.equal(await page.getByTestId('effective-stars').textContent(), '3', 'submit AC with nudge/diagram only earns 3 stars');
        assert.equal(await page.getByTestId('raw-stars').textContent(), '3');
        const submitCardBadges = await page.locator('#verdict-container .cn-ps-phase-card .cn-verdict').allTextContents();
        assert.deepEqual(submitCardBadges, ['PASS', 'PASS', 'PASS']);
        const submitInfo = await page.evaluate(() => window.__extHarness.getLastVerdict());
        assert.equal(submitInfo.hasExtensionPointsVerified, true, 'real AC submit preview carries extensionPointsVerified');

        // Open solution hint via keyboard -> window.confirm accepted -> star cap rule from feedback-states.mjs drops effective stars 3 -> 1.
        await page.locator('[data-testid="hint-tier-solution"]').focus();
        await page.keyboard.press('End'); // stays on last (solution) button via real hint key handler
        assert.equal(await page.evaluate(() => document.activeElement.getAttribute('data-testid')), 'hint-tier-solution');
        await page.keyboard.press('Enter');
        await page.waitForFunction(() => document.querySelector('[data-testid="hint-tier-solution"]').getAttribute('aria-pressed') === 'true');
        await page.waitForFunction(() => document.querySelector('[data-testid="effective-stars"]').textContent === '1');
        assert.equal(await page.getByTestId('raw-stars').textContent(), '3');
        assert.equal(await page.getByTestId('effective-stars').textContent(), '1', 'solution hint caps effective stars at 1 via real starsSummary');
        const metaWithSolution = JSON.parse(await page.evaluate((k) => localStorage.getItem(k), await page.evaluate(() => window.__extHarness.getMetaKey())));
        assert.ok(metaWithSolution.hintTiers.includes('solution'));

        // Compile error via real keyboard keystrokes + Control+Shift+Enter submit shortcut.
        await page.getByTestId('code-draft').focus();
        await page.keyboard.press('Control+End');
        await page.keyboard.type('\nfunction __brokenCeProbe( {\n');
        await page.keyboard.press('Control+Shift+Enter');
        await page.waitForFunction(() => document.querySelector('[data-testid="verdict-code"]').textContent === 'CE', null, { timeout: 30000 });
        assert.equal(await page.getByTestId('reason-code').textContent(), 'COMPILE_ERROR');
        assert.equal(await page.getByTestId('feedback-state-code').textContent(), 'CE');
        const ceCards = await page.locator('#verdict-container [data-phase]').evaluateAll((els) => els.map((e) => ({
            phase: e.getAttribute('data-phase'),
            status: e.getAttribute('data-status'),
            skipped: e.classList.contains('skipped'),
            text: e.textContent,
            badge: e.querySelector('.cn-verdict')?.textContent,
        })));
        assert.deepEqual(ceCards.map((c) => c.phase), ['phaseA', 'phaseB', 'phaseC']);
        for (const c of ceCards) {
            assert.equal(c.status, 'not-run');
            assert.equal(c.skipped, true);
            assert.equal(c.badge, 'Chưa chạy');
            assert.ok(c.text.includes('SKIPPED_COMPILE_ERROR'), `CE card meta shows SKIPPED_COMPILE_ERROR, got ${c.text}`);
        }
        assert.equal((await page.evaluate(() => window.__extHarness.getLastVerdict())).hasExtensionPointsVerified, false);

        // Structural fail from starter via keyboard -> SKIPPED_STRUCTURAL_FAIL not-run cards + patternViolations lines + failed AST rule items.
        await page.getByTestId('code-draft').focus();
        await page.keyboard.press('Control+A');
        await page.keyboard.insertText(strategyStarter);
        await page.getByTestId('code-draft').focus();
        await page.keyboard.press('Control+Shift+Enter');
        await page.waitForFunction(() => document.querySelector('[data-testid="reason-code"]').textContent !== 'COMPILE_ERROR' && document.querySelector('[data-testid="verdict-code"]').textContent === 'WA', null, { timeout: 30000 });
        const starterReason = await page.getByTestId('reason-code').textContent();
        const starterCards = await page.locator('#verdict-container [data-phase]').evaluateAll((els) => els.map((e) => ({ status: e.getAttribute('data-status'), text: e.textContent })));
        assert.ok(starterCards.every((c) => c.status === 'not-run' && c.text.includes('SKIPPED_STRUCTURAL_FAIL')), `starter WA cards SKIPPED_STRUCTURAL_FAIL (reason ${starterReason})`);
        assert.equal(await page.locator('#verdict-container li.cn-ps-rule.fail').count() > 0, true);
        assert.ok(Number(await page.getByTestId('violation-count').textContent()) > 0, 'feedback-states patternViolations returns violations in browser');

        // Wrong delegation via keyboard -> WA FUNCTIONAL_PARITY_FAILED + phaseA completed FAIL + B/C SKIPPED_PHASE_A_FAILED not-run.
        const wdSource = buildWrongDelegationVariant(strategyRef, STRATEGY_SLUG, 'javascript').source;
        await page.getByTestId('code-draft').focus();
        await page.keyboard.press('Control+A');
        await page.keyboard.insertText(wdSource);
        await page.keyboard.press('Control+Shift+Enter');
        await page.waitForFunction(() => document.querySelector('[data-testid="reason-code"]').textContent === 'FUNCTIONAL_PARITY_FAILED', null, { timeout: 30000 });
        assert.equal(await page.getByTestId('verdict-code').textContent(), 'WA');
        assert.equal(await page.getByTestId('feedback-state-code').textContent(), 'WA');
        const wdCards = await page.locator('#verdict-container [data-phase]').evaluateAll((els) => els.map((e) => ({
            phase: e.getAttribute('data-phase'),
            status: e.getAttribute('data-status'),
            badge: e.querySelector('.cn-verdict')?.textContent,
            text: e.textContent,
        })));
        assert.deepEqual(wdCards.map((c) => [c.phase, c.status]), [
            ['phaseA', 'completed'], ['phaseB', 'not-run'], ['phaseC', 'not-run'],
        ]);
        assert.equal(wdCards[0].badge, 'FAIL');
        assert.ok(wdCards[1].text.includes('SKIPPED_PHASE_A_FAILED') && wdCards[2].text.includes('SKIPPED_PHASE_A_FAILED'));
        assert.equal(await page.evaluate(() => window.__extHarness.getLastVerdict().hasExtensionPointsVerified), false);

        // ── C. Resume via page.reload(): pre-acceptance restore, in-flight transient reset, post-resume Run executes restored draft ──
        const resumeMarker = `// resume-draft-marker-${sha256Hex('p69').slice(0, 8)}`;
        const resumeDraft = `${strategyRef}\n${resumeMarker}\n`;
        await page.getByTestId('code-draft').focus();
        await page.keyboard.press('Control+A');
        await page.keyboard.insertText(resumeDraft);
        // Switch gate scenario back to scenario 0 via keyboard Home/ArrowUp (currently scenario 1 -> ArrowUp to scenario 0).
        await page.getByTestId('scenario-radio-1').focus();
        await page.keyboard.press('ArrowUp');
        assert.equal((await page.evaluate(() => window.__extHarness.getState())).scenarioId, CROSS_DOMAIN_SCENARIOS[0].scenarioId);
        // Enter partial justification draft (not accepted), pick option index 1 via keyboard ArrowDown from option 0.
        await page.getByTestId(`option-radio-${s0Options[0]}`).focus();
        await page.keyboard.press('Space');
        await page.keyboard.press('ArrowDown');
        const expectedPartialOpt = s0Options[1];
        assert.equal((await page.evaluate(() => window.__extHarness.getState())).selectedOptionId, expectedPartialOpt);
        const partialJustText = 'Bản nháp giải thích đang gõ dở trước khi tải lại trang và chưa hề được duyệt gate tên mẫu';
        await page.getByTestId('justification-input').focus();
        await page.keyboard.press('Control+A');
        await page.keyboard.type(partialJustText);
        // Set current step explicitly after scenario switch via keyboard Space on step button 1.
        await page.getByTestId('step-btn-1').focus();
        await page.keyboard.press('Space');
        assert.equal((await page.evaluate(() => window.__extHarness.getState())).stepId, 'edit-and-run-code');

        // Open nudge hint via keyboard too (so opened tiers are diagram + nudge).
        await page.locator('[data-testid="hint-tier-nudge"]').focus();
        await page.keyboard.press('Enter');
        await page.waitForFunction(() => document.querySelector('[data-testid="hint-tier-nudge"]').getAttribute('aria-pressed') === 'true');

        // Also exercise real in-flight transient at moment of reload: intercept /__grade once with a held promise and press Run.
        let releaseDelayedGrade;
        const delayedPromise = new Promise((res) => { releaseDelayedGrade = res; });
        shared.delayNextGradePromise = { promise: delayedPromise };
        const gradesBeforeReloadInFlight = shared.gradeQueues.length;
        await page.getByTestId('run-btn').focus();
        await page.keyboard.press('Enter'); // triggers real run; route handler is awaiting delayedPromise
        await page.waitForFunction(() => window.__extHarness.getState().runInFlight === true, null, { timeout: 5000 });
        const preReloadHintTiers = [...(await page.evaluate(() => window.__extHarness.getState())).hintTiers];
        await page.reload({ waitUntil: 'load' });
        releaseDelayedGrade('abort');
        await page.waitForFunction(() => window.__EXT_READY__ === true, null, { timeout: 20000 });
        // Give any late old-context response a moment to settle (old page context destroyed by navigation anyway).
        await page.waitForTimeout(300);

        const afterReload = await page.evaluate(() => ({
            state: window.__extHarness.getState(),
            hydrateInfo: window.__HYDRATE_INFO__,
            openedHints: window.__extHarness.getHintPanelOpened(),
            draftDom: document.querySelector('[data-testid="code-draft"]').value,
            metaRaw: localStorage.getItem(window.__extHarness.getMetaKey()),
        }));
        assert.equal(afterReload.draftDom, resumeDraft, 'exact draft text restored from localStorage after reload');
        assert.equal(afterReload.state.draftText, resumeDraft);
        assert.notEqual(afterReload.state.draftText, strategyStarter);
        assert.equal(afterReload.state.justificationDraft, partialJustText);
        assert.equal(afterReload.state.selectedOptionId, expectedPartialOpt);
        assert.equal(afterReload.state.stepId, 'edit-and-run-code');
        assert.deepEqual(new Set(afterReload.state.hintTiers), new Set(preReloadHintTiers), 'exact hintTiers round-trip across reload');
        assert.ok(afterReload.state.hintTiers.includes('diagram') && afterReload.state.hintTiers.includes('nudge'));
        assert.deepEqual(new Set(afterReload.openedHints), new Set(preReloadHintTiers), 'real hint panel opened tiers restored');
        assert.equal(await page.locator('[data-testid="hint-tier-diagram"]').getAttribute('aria-pressed'), 'true');
        assert.equal(await page.locator('[data-testid="hint-tier-nudge"]').getAttribute('aria-pressed'), 'true');
        assert.equal(afterReload.state.runInFlight, false, 'in-flight flag never restored after reload');
        assert.equal(afterReload.state.patternNameVisible, false, 'name stays hidden pre-acceptance after reload');
        assert.equal(afterReload.state.patternName, null);
        assert.equal(await page.getByTestId('revealed-name').textContent(), '');
        assert.equal(afterReload.metaRaw.includes('runInFlight'), false);
        assert.equal(afterReload.metaRaw.includes('"patternName"'), false);
        assert.equal(afterReload.metaRaw.includes('resume-draft-marker'), false, 'code draft text lives in raw draft key, not meta JSON');
        // Reload itself never auto-reruns grading.
        await page.waitForTimeout(200);
        assert.equal(shared.gradeQueues.length, gradesBeforeReloadInFlight, 'no automatic grading run triggered by reload itself');

        // After resume, keyboard Run executes restored draft (not starter template).
        await page.getByTestId('code-draft').focus();
        assert.equal(await page.getByTestId('code-draft').inputValue(), resumeDraft);
        await page.keyboard.press('Control+Enter');
        await page.waitForFunction(() => document.querySelector('[data-testid="verdict-code"]').textContent === 'AC', null, { timeout: 30000 });
        assert.equal(shared.gradeQueues.length, gradesBeforeReloadInFlight + 1, 'exactly one explicit Run executed after resume');
        const lastGradeAfterResume = shared.gradeQueues.at(-1);
        assert.equal(lastGradeAfterResume.purpose, 'run');
        assert.equal(lastGradeAfterResume.sourceSha256, sha256Hex(resumeDraft), 'post-resume run executed the restored draft sha256');
        assert.notEqual(lastGradeAfterResume.sourceSha256, sha256Hex(strategyStarter));

        // Post-acceptance reload restores accepted gate + name + hint tiers.
        await page.getByTestId('justification-input').focus();
        await page.keyboard.press('Control+A');
        await page.keyboard.type(VALID_JUSTIFICATION);
        await page.getByTestId(`force-radio-${forceTags0[expectedForceIndex0]}`).focus();
        await page.keyboard.press('Space');
        await page.getByTestId(`option-radio-${CROSS_DOMAIN_SCENARIOS[0].correctOptionId}`).focus();
        await page.keyboard.press('Space');
        await page.getByTestId('justification-input').focus();
        await page.keyboard.press('Control+Enter');
        assert.equal(await page.getByTestId('gate-status-code').textContent(), 'JUSTIFICATION_ACCEPTED');
        await page.reload({ waitUntil: 'load' });
        await page.waitForFunction(() => window.__EXT_READY__ === true, null, { timeout: 20000 });
        const postAccReload = await page.evaluate(() => window.__extHarness.getState());
        assert.equal(postAccReload.justificationAccepted, true);
        assert.equal(postAccReload.patternNameVisible, true);
        assert.equal(postAccReload.patternName, 'Strategy');
        assert.equal(postAccReload.draftText, resumeDraft);
        assert.equal(await page.getByTestId('revealed-name').textContent(), 'Strategy');
        assert.equal(pageErrors.length, 0, `desktop pageerrors: ${pageErrors.join(' | ')}`);

        // ── D. Touch context (Playwright hasTouch emulation) ──
        touchContext = await browser.newContext({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });
        await setupDomContext(touchContext, shared);
        const tPage = await touchContext.newPage();
        const touchPageErrors = [];
        tPage.on('pageerror', (err) => touchPageErrors.push(String(err?.stack || err)));
        await tPage.goto(`${VIRTUAL_ORIGIN}/?slug=${STRATEGY_SLUG}&scenario=${CROSS_DOMAIN_SCENARIOS[0].scenarioId}`, { waitUntil: 'load' });
        await tPage.waitForFunction(() => window.__EXT_READY__ === true, null, { timeout: 20000 });

        const touchEnv = await tPage.evaluate(() => ({
            maxTouchPoints: navigator.maxTouchPoints,
            coarsePointer: window.matchMedia('(pointer: coarse)').matches,
        }));
        assert.ok(touchEnv.maxTouchPoints > 0, `navigator.maxTouchPoints must be >0 under hasTouch emulation (got ${touchEnv.maxTouchPoints})`);

        // Touch tap scenario label 0 then option label for correct option and force label.
        await tPage.tap('[data-testid="scenario-label-0"]');
        assert.equal((await tPage.evaluate(() => window.__extHarness.getState())).scenarioId, CROSS_DOMAIN_SCENARIOS[0].scenarioId);
        await tPage.tap(`[data-testid="option-label-${CROSS_DOMAIN_SCENARIOS[0].correctOptionId}"]`);
        assert.equal((await tPage.evaluate(() => window.__extHarness.getState())).selectedOptionId, CROSS_DOMAIN_SCENARIOS[0].correctOptionId);
        await tPage.tap(`[data-testid="force-label-${CROSS_DOMAIN_SCENARIOS[0].expectedForceTag}"]`);
        assert.equal((await tPage.evaluate(() => window.__extHarness.getState())).selectedForceTag, CROSS_DOMAIN_SCENARIOS[0].expectedForceTag);

        await tPage.tap('[data-testid="justification-input"]');
        await tPage.keyboard.insertText(VALID_JUSTIFICATION);
        const submitJustBox = await tPage.getByTestId('submit-justification-btn').boundingBox();
        assert.ok(submitJustBox && submitJustBox.width > 0);
        await tPage.touchscreen.tap(submitJustBox.x + submitJustBox.width / 2, submitJustBox.y + submitJustBox.height / 2);
        assert.equal(await tPage.getByTestId('revealed-name').textContent(), 'Strategy');
        assert.equal(await tPage.getByTestId('choice-outcome').getAttribute('data-correct'), 'true');

        // Touch edit code draft + touch Run via page.tap and touch Submit via touchscreen.tap.
        const touchDraft = `${strategyRef}\n// touch-emulated-draft-69\n`;
        await tPage.tap('[data-testid="code-draft"]');
        await tPage.keyboard.press('Control+A');
        await tPage.keyboard.insertText(touchDraft);
        const gradesBeforeTouchRun = shared.gradeQueues.length;
        await tPage.tap('[data-testid="run-btn"]');
        await tPage.waitForFunction(() => document.querySelector('[data-testid="verdict-code"]').textContent === 'AC', null, { timeout: 30000 });
        assert.equal(shared.gradeQueues.length, gradesBeforeTouchRun + 1);
        assert.equal(shared.gradeQueues.at(-1).purpose, 'run');
        assert.equal(shared.gradeQueues.at(-1).sourceSha256, sha256Hex(touchDraft));
        assert.equal(await tPage.locator('#verdict-container [data-phase="phaseC"]').count(), 0);

        const submitBtnBox = await tPage.getByTestId('submit-btn').boundingBox();
        await tPage.touchscreen.tap(submitBtnBox.x + submitBtnBox.width / 2, submitBtnBox.y + submitBtnBox.height / 2);
        await tPage.waitForFunction(() => document.querySelector('[data-testid="purpose-code"]').textContent === 'submit' && document.querySelector('[data-testid="verdict-code"]').textContent === 'AC', null, { timeout: 30000 });
        assert.equal(await tPage.getByTestId('effective-stars').textContent(), '3');
        assert.equal(touchPageErrors.length, 0, `touch pageerrors: ${touchPageErrors.join(' | ')}`);

        assert.deepEqual(shared.externalRequests, [], 'zero requests outside virtual origin');
        assert.deepEqual(shared.unexpectedRequests, [], 'zero unexpected virtual-origin requests');
    } finally {
        try {
            if (touchContext) await touchContext.close();
        } finally {
            try {
                if (desktopContext) await desktopContext.close();
            } finally {
                session.close();
                await browser.close();
                browserClosedCleanly = true;
            }
        }
    }
    assert.equal(browserClosedCleanly, true);
    assert.equal(session.envRestoredAfterClose, true);
    assert.deepEqual(listPatternTempDirs().filter((n) => !tempBefore.includes(n)), [], 'zero new codenavi-pattern-* temp leftovers after browser grading session');

    // Touch scope labels surfaced in test output diagnostics (documented in doc + proposals).
    t.diagnostic('touchEmulation=playwright-hasTouch-chromium; physicalTouchDevice=NOT_RUN; talkBackScreenReader=NOT_RUN; anyScreenReader=NOT_RUN');
});
