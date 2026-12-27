import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
    REPO_ROOT,
    REPORT_DIR,
    RUNTIME_IDS,
    applyLocalCertEnvironment,
    listPatternTempDirs,
    resolveToolchain,
    runPatternCurriculumAudit,
} from '../../infra/release/pattern-curriculum-audit.mjs';

// Configure local certification port before any executor is created. This file runs all 4
// runtimes for real and never skips Java/C++.
process.env.CODENAVI_LOCAL_PATTERN_CERT = '1';
const toolchain = resolveToolchain();
applyLocalCertEnvironment(toolchain);

function gitStatusShort() {
    if (!existsSync(join(REPO_ROOT, '.git'))) return null;
    const res = spawnSync('git', ['status', '--short'], { cwd: REPO_ROOT, encoding: 'utf8', shell: false });
    assert.equal(res.status, 0, `git status failed: ${res.stderr}`);
    return res.stdout.replaceAll('\r\n', '\n');
}

const OWN_AUDIT_FILES = [
    'infra/release/pattern-curriculum-audit.mjs',
    'infra/release/pattern-transfer-scenarios-v1.json',
    'docs/pattern-curriculum-tc69.md',
    'tests/infra/pattern-curriculum-tc69.test.mjs',
];
function ownFileHashes() {
    return OWN_AUDIT_FILES.map((p) => [p, createHash('sha256').update(readFileSync(join(REPO_ROOT, p))).digest('hex')]);
}

function findLeftoverTempProcesses() {
    if (process.platform !== 'win32') return [];
    const ps = spawnSync('powershell.exe', [
        '-NoProfile',
        '-Command',
        "Get-CimInstance Win32_Process | Where-Object { ($_.Name -in @('g++.exe','javac.exe','java.exe','cc1plus.exe','program.exe')) -and (($_.CommandLine -like '*codenavi-pattern-*') -or ($_.ExecutablePath -like '*codenavi-pattern-*')) } | Select-Object Name,ProcessId,ExecutablePath | ConvertTo-Json -Compress",
    ], { encoding: 'utf8', timeout: 30000, windowsHide: true, shell: false });
    if (ps.status !== 0) throw new Error(`Process inspection failed: ${ps.stderr}`);
    const out = (ps.stdout || '').trim();
    if (!out) return [];
    const parsed = JSON.parse(out);
    return Array.isArray(parsed) ? parsed : [parsed];
}

test('TC-69 offline curriculum audit on 15 patterns x 4 runtimes (local toolchain, no skips)', { timeout: 900_000 }, async (t) => {
    assert.equal(process.env.CODENAVI_LOCAL_PATTERN_CERT, '1');
    const gitBaseline = gitStatusShort();
    const ownHashesBefore = ownFileHashes();
    const tempBaseline = listPatternTempDirs();
    const report = await runPatternCurriculumAudit({ writeReports: true, concurrency: 6 });
    const s = report.summary;

    await t.test('all 4 toolchain runtimes probed with matching JDK 25 compiler/runtime and no skips', () => {
        assert.deepEqual(s.runtimeIds, ['cpp', 'python', 'java', 'javascript']);
        assert.equal(report.meta.toolchainVersions.cpp.exitCode, 0, JSON.stringify(report.meta.toolchainVersions.cpp));
        assert.equal(report.meta.toolchainVersions.javac.exitCode, 0, JSON.stringify(report.meta.toolchainVersions.javac));
        assert.equal(report.meta.toolchainVersions.java.exitCode, 0, JSON.stringify(report.meta.toolchainVersions.java));
        assert.equal(report.meta.toolchainVersions.python.exitCode, 0, JSON.stringify(report.meta.toolchainVersions.python));
        assert.match(report.meta.toolchainVersions.javac.versionText, /25\.0\.2/);
        assert.match(report.meta.toolchainVersions.java.versionText, /25\.0\.2/);
        assert.ok(report.meta.toolchain.javaBin.includes('zulu-25'), report.meta.toolchain.javaBin);
        assert.ok(report.meta.toolchain.javacBin.includes('zulu-25'), report.meta.toolchain.javacBin);
    });

    await t.test('60 reference submit AC (phase A/B/C passed) and 60 reference run AC without phase C', () => {
        assert.equal(s.combinationsExpected, 60);
        assert.equal(s.problemsCount, 15);
        assert.equal(s.catalogCount, 15);
        assert.equal(s.referenceSubmitAC, 60);
        assert.equal(s.referenceSubmitAllPhasesPassed, 60);
        for (const r of report.referenceSubmits) {
            assert.equal(r.verdict, 'AC');
            assert.equal(r.phases.phaseA.passed, true);
            assert.equal(r.phases.phaseB.passed, true);
            assert.equal(r.phases.phaseC.passed, true);
        }
        assert.equal(s.referenceRunAC, 60);
        assert.equal(s.referenceRunWithoutPhaseC, 60);
        for (const r of report.referenceRuns) {
            assert.equal(r.verdict, 'AC');
            assert.equal(r.hasPhaseC, false);
            assert.equal(r.hasExtensionPointsVerified, false);
            assert.equal(Object.hasOwn(r.phases || {}, 'phaseC'), false);
        }
    });

    await t.test('120 manifest mutants: verdict/reasonCode distribution and behavioral-vs-structural split', () => {
        assert.equal(s.mutantsTotal, 120);
        assert.equal(s.mutantsWA, 120, `non-WA mutants: ${JSON.stringify(report.mutants.filter((m) => m.verdict !== 'WA'))}`);
        assert.equal(s.mutantsCE, 0);
        assert.equal(s.mutantsOtherVerdict, 0);
        assert.equal(s.structuralMutantBlockedTotal + s.behavioralMutantWaTotal, 120);
        assert.equal(s.structuralMutantBlockedTotal, 67);
        assert.equal(s.behavioralMutantWaTotal, 53);
        assert.equal(s.mutantsByCategory.behavior_phaseA, 28);
        assert.equal(s.mutantsByCategory.behavior_phaseB, 21);
        assert.equal(s.mutantsByCategory.behavior_phaseC, 4);
        for (const m of report.mutants) {
            assert.equal(m.verdict, 'WA');
            if (m.category === 'structural_rule_blocked') {
                assert.equal(m.compiledAndRan, false);
                assert.equal(m.phases.phaseA.reasonCode, 'SKIPPED_STRUCTURAL_FAIL');
                assert.ok(m.failedStructuralRuleIds.length >= 1, `${m.slug} ${m.runtimeId} missing failed ruleIds`);
            } else {
                assert.equal(m.compiledAndRan, true);
                assert.notEqual(m.phases.phaseA.reasonCode, 'SKIPPED_STRUCTURAL_FAIL');
                assert.notEqual(m.reasonCode, 'COMPILE_ERROR');
            }
        }
        // Every problem has at least one mutant rejected behaviorally after real compilation.
        assert.equal(s.problemsWithAtLeastOneBehavioralWaMutant, 15);
        assert.equal(report.perProblem.filter((p) => p.hasBehavioralWaMutant).length, 15);
    });

    await t.test('public preview / pre-submit spec / run preview leak 0 hidden harness sentinels across 15 problems', () => {
        assert.equal(s.publicSpecCleanCount, 15);
        assert.equal(s.publicSpecProblemsTotal, 15);
        assert.equal(s.hiddenSentinelsLeaked, 0);
        assert.ok(s.hiddenSentinelsChecked >= 60, `too few sentinels: ${s.hiddenSentinelsChecked}`);
        assert.equal(s.runPreviewsWithoutPhaseC, 60);
        assert.equal(s.previewChecksTotal, 60);
        assert.equal(s.submitPreviewRejectedForRunProjectionCount, 60);
        for (const c of report.previewAudit.checks) {
            assert.equal(c.publicSpecClean, true);
            assert.deepEqual(c.publicSpecPhaseCFields.sort(), ['description', 'title', 'totalCount']);
            assert.ok(c.hiddenSentinelCount >= 1, `${c.slug} ${c.runtimeId} needs >=1 hidden-only sentinel`);
            assert.equal(c.publicSpecSentinelLeaks, 0);
            assert.equal(c.publicProblemSentinelLeaks, 0);
            assert.equal(c.runPreviewSentinelLeaks, 0);
            assert.equal(c.runPreviewHasPhaseC, false);
            assert.equal(c.runPreviewHasExtensionPointsVerified, false);
            assert.deepEqual(c.publicRecordRunning, { verdict: null, hasPreview: false });
            assert.deepEqual(c.publicRecordFinishedRunOwner, { hasPreview: true, hasPhaseC: false, hasStars: false });
            assert.deepEqual(c.publicRecordFinishedRunList, { hasPreview: false });
            assert.deepEqual(c.publicRecordFinishedSubmitOwner, { hasPreview: true, hasPhaseC: true, stars: 3 });
            assert.equal(c.submitPreviewRejectedForRunProjectionCode, 'HIDDEN_DATA_FORBIDDEN');
        }
        // Hint tiers and editorial verified against domain functions.
        assert.equal(report.hintsAudit.manifestHasHintsKeyCount, 0);
        assert.equal(report.hintsAudit.progressionTiersConsistent, true);
        assert.deepEqual(report.hintsAudit.domainHintTiers, ['nudge', 'diagram', 'solution']);
        assert.equal(report.hintsAudit.solutionHintStarCap, 1);
        assert.equal(report.hintsAudit.effectiveStarsSamples.engine3Nudge, 3);
        assert.equal(report.hintsAudit.effectiveStarsSamples.engine3Diagram, 3);
        assert.equal(report.hintsAudit.effectiveStarsSamples.engine3Solution, 1);
        assert.equal(report.hintsAudit.referenceInEditorialLeaks, 0);
        assert.equal(report.hintsAudit.referenceInStatementLeaks, 0);
        for (const p of report.perProblem) assert.equal(p.previewClean, true);
    });

    await t.test('15 cross-domain transfer scenarios map 1:1 and hide pattern name in both prompts (15/15)', () => {
        assert.equal(s.transferScenariosTotal, 15);
        assert.equal(s.transferScenariosCleanPrompts, 15);
        assert.equal(report.transferScenarios.allFifteenSlugsMapped, true);
        const slugs = new Set(report.transferScenarios.results.map((r) => r.slug));
        assert.equal(slugs.size, 15);
        for (const r of report.transferScenarios.results) {
            assert.equal(r.mappedToManifestSlug, true);
            assert.equal(r.problemIdMatchesCatalog, true);
            assert.equal(r.problemIdMatchesCampaignLevelId, true);
            assert.equal(r.uniqueSlugMappingOk, true);
            assert.equal(r.promptContainsFullPatternName, false);
            assert.equal(r.promptContainsBasePatternName, false);
            assert.equal(r.cleanPrompt, true);
        }
    });

    await t.test('free identifier rename passes AC on 4 runtimes (60/60 with real renames); contract type rename blocked by structure', () => {
        const fr = s.freeIdentifierRename;
        assert.equal(fr.total, 60);
        assert.equal(fr.ac, 60);
        assert.equal(fr.structuralBlocked, 0);
        assert.equal(fr.other, 0);
        assert.equal(fr.casesWithActualRenames, 60);
        assert.ok(fr.minRenamedPerCase >= 1, `expected every case to rename >=1 free identifier, got ${fr.minRenamedPerCase}`);
        for (const c of report.identifierRenameAudit.free.cases) {
            assert.equal(c.extra.structuralPassed, true);
            assert.ok(c.extra.renames.length >= 1);
            assert.equal(c.verdict, 'AC');
        }
        // Strategy's pattern-flavored field was renamed to a neutral name and still passed.
        const stratJava = report.identifierRenameAudit.free.cases.find((c) => c.slug === '10-strategy-dynamic-pricing' && c.runtimeId === 'java');
        assert.ok(stratJava.extra.renames.some((r) => r.from === 'strategy'));

        const ct = s.contractTypeRename;
        assert.equal(ct.total, 60);
        assert.equal(ct.structuralBlocked, 60);
        assert.equal(ct.ac, 0);
        assert.equal(ct.reasonCodes.MISSING_REQUIRED_DECLARATION, 60);
        for (const c of report.identifierRenameAudit.contractType.cases) {
            assert.equal(c.extra.structuralPassed, false);
            assert.equal(c.extra.structuralReasonCode, 'MISSING_REQUIRED_DECLARATION');
            assert.equal(c.verdict, 'WA');
            assert.equal(c.phases.phaseA.reasonCode, 'SKIPPED_STRUCTURAL_FAIL');
        }
    });

    await t.test('60 wrong-delegation variants are behavioral WA (not CE, not structural block) and 4 CE probes return COMPILE_ERROR', () => {
        const wd = s.wrongDelegation;
        assert.equal(wd.total, 60);
        assert.equal(wd.behavioralWa, 60);
        assert.equal(wd.ce, 0);
        assert.equal(wd.structuralBlocked, 0);
        assert.equal(wd.other, 0);
        for (const c of report.wrongDelegationAudit.cases) {
            assert.equal(c.extra.structuralPassed, true, `${c.slug} ${c.runtimeId} failed structural`);
            assert.equal(c.verdict, 'WA');
            assert.equal(c.reasonCode, 'FUNCTIONAL_PARITY_FAILED');
            assert.equal(c.phases.phaseA.passed, false);
            assert.notEqual(c.phases.phaseA.reasonCode, 'SKIPPED_STRUCTURAL_FAIL');
        }
        assert.equal(s.compileErrorChecks.total, 4);
        assert.equal(s.compileErrorChecks.ce, 4);
        for (const c of report.compileErrorAudit.cases) {
            assert.equal(c.verdict, 'CE');
            assert.equal(c.reasonCode, 'COMPILE_ERROR');
        }
    });

    await t.test('campaign 4 pattern worlds map 15 levels 1:1 to catalog problemIds and problem.json folders', () => {
        const expected = {
            'patterns-behavioral': { levelIds: ['62', '63', '64', '65', '66'], maxStars: 15, bosses: ['66'] },
            'patterns-creational': { levelIds: ['53', '54', '55', '56'], maxStars: 12, bosses: ['56'] },
            'patterns-resilience': { levelIds: ['67'], maxStars: 3, bosses: ['67'] },
            'patterns-structural': { levelIds: ['57', '58', '59', '60', '61'], maxStars: 15, bosses: ['61'] },
        };
        assert.deepEqual(report.campaignMap.worlds.length, 4);
        for (const w of report.campaignMap.worlds) {
            assert.deepEqual(w.levelIds, expected[w.id].levelIds, w.id);
            assert.equal(w.maxStars, expected[w.id].maxStars, w.id);
            assert.deepEqual(w.bosses, expected[w.id].bosses, w.id);
            assert.equal(w.maxStarsMatchesSum3xLevels, true, w.id);
            assert.equal(w.pillar, 'design_pattern');
        }
        assert.equal(report.campaignMap.totalPatternMaxStars, 45);
        assert.equal(report.campaignMap.totalPatternMaxStars, 15 * 3);
        assert.equal(report.campaignMap.campaignLevelMappings.length, 15);
        assert.equal(new Set(report.campaignMap.campaignLevelMappings.map((m) => m.levelId)).size, 15);
        assert.equal(new Set(report.campaignMap.campaignLevelMappings.map((m) => m.catalogProblemId)).size, 15);
        for (const m of report.campaignMap.campaignLevelMappings) {
            assert.equal(Number(m.levelId), m.catalogProblemId);
            assert.equal(m.problemJsonIdFieldPresent, false, `${m.slug}: problem.json should have no id field`);
            assert.ok(m.patternId);
        }
    });

    await t.test('patterns-resilience domain progression functions: 0/1/2/3 stars, boss, badges, 70% ceil, no NaN/div0', () => {
        const d = report.resilienceWorldDomainAudit;
        assert.equal(d.hasNaNOrDivisionByZero, false);
        assert.equal(d.worldUnlockRatioRule, 0.7);
        assert.equal(d.predecessorUnlockThresholdCeil, Math.ceil(0.7 * 27)); // 19
        assert.equal(d.nextWorldUnlockThresholdCeil, Math.ceil(0.7 * 30)); // 21
        assert.equal(d.matrix.length, 16);
        for (const r of d.matrix) {
            assert.equal(r.consistentWithUnlockedWorldIds, true);
            assert.equal(r.finiteCheckViolations, 0);
        }
        const at19 = d.matrix.filter((r) => r.predecessorEarnedStars === 19);
        const byStar = Object.fromEntries(at19.map((r) => [r.level67EngineStars, r]));
        assert.equal(byStar[0].resilienceUnlocked, true);
        assert.equal(byStar[0].bossCleared, false);
        assert.deepEqual(byStar[0].resilienceBadges, []);
        assert.equal(byStar[0].structuralNextWorldUnlocked, false);

        assert.equal(byStar[1].resilienceUnlocked, true);
        assert.equal(byStar[1].bossCleared, true);
        assert.deepEqual(byStar[1].resilienceBadges, ['bronze', 'boss']);
        assert.equal(byStar[1].structuralNextWorldUnlocked, false);

        assert.equal(byStar[2].resilienceUnlocked, true);
        assert.equal(byStar[2].bossCleared, true);
        assert.deepEqual(byStar[2].resilienceBadges, ['bronze', 'silver', 'boss']);
        assert.equal(byStar[2].structuralNextWorldUnlocked, true); // 19 + 2 = 21 >= ceil(30*0.7)

        assert.equal(byStar[3].bossCleared, true);
        assert.deepEqual(byStar[3].resilienceBadges, ['bronze', 'silver', 'gold', 'legend', 'boss']);
        assert.equal(byStar[3].structuralNextWorldUnlocked, true);
        assert.equal(byStar[3].standaloneCeil70Of3, 3); // ceil(2.1) = 3 if standalone 70% of 3

        // Below predecessor threshold (18 < 19), resilience stays locked even at 3 stars on level 67.
        const at18s3 = d.matrix.find((r) => r.predecessorEarnedStars === 18 && r.level67EngineStars === 3);
        assert.equal(at18s3.resilienceUnlocked, false);
        // With 1 star on 67 + solution hint cap: effective stars drops to 1 (still clears boss since >0).
        assert.equal(d.solutionHintCapCase.level67EngineStars, 3);
        assert.equal(d.solutionHintCapCase.level67EffectiveStars, 1);
        assert.equal(d.solutionHintCapCase.bossCleared, true);
        assert.equal(d.zeroMaxStarsGuards.worldUnlockedWithZeroPossible, true);
        assert.equal(d.zeroMaxStarsGuards.badgesWithZeroMaxStarsCount, 0);
        assert.equal(d.zeroMaxStarsGuards.finiteCheckViolations, 0);
    });

    await t.test('TC-64 numbers verified honestly in manifest + synthetic 4-value probe + policy separation', () => {
        const t64 = report.tc64Audit;
        assert.equal(t64.expectedPresence['850'].status, 'FOUND_IN_MANIFEST');
        assert.equal(t64.expectedPresence['850'].locations.length, 1);
        assert.equal(t64.expectedPresence['850'].locations[0].kind, 'testcase');
        assert.equal(t64.expectedPresence['850'].locations[0].index, 1);
        assert.equal(t64.expectedPresence['850'].locations[0].id, 'case-02');
        assert.equal(t64.expectedPresence['850'].locations[0].input.unitCents, 100);
        assert.equal(t64.expectedPresence['850'].locations[0].input.qty, 10);
        for (const n of ['900', '935', '1000']) {
            assert.equal(t64.expectedPresence[n].status, 'NOT_FOUND_IN_MANIFEST', `${n} expected status`);
        }
        assert.equal(t64.grepResults.literal935Hits.filter((h) => h.file.startsWith('content/problems/design-patterns/10-strategy-dynamic-pricing/')).length, 0);
        assert.equal(t64.phaseADriverContainsExpected850, true);
        assert.equal(t64.phaseADriverContainsLiteral1000AsInputUnitCents, true);
        assert.equal(t64.syntheticBoundaryProbe.status, 'PASS');
        assert.equal(t64.syntheticBoundaryProbe.probes.length, 4);
        for (const p of t64.syntheticBoundaryProbe.probes) {
            assert.equal(p.verdict, 'AC', `${p.runtimeId} probe failed: ${p.reasonCode}`);
            assert.equal(p.phases.phaseA.passed, true);
            assert.equal(p.phases.phaseA.passedCount, 4);
            assert.equal(p.phases.phaseA.totalCount, 4);
        }
        for (const r of t64.policySeparation.wrongPolicyOnlyRuns) {
            assert.equal(r.verdict, 'WA');
            assert.equal(r.reasonCode, 'FUNCTIONAL_PARITY_FAILED');
        }
        for (const rt of RUNTIME_IDS) {
            assert.equal(t64.policySeparation.starterFailsStructuralByRuntime[rt].passed, false);
            const dr = t64.directManifestRuns.find((x) => x.runtimeId === rt);
            assert.equal(dr.manifestSamplesRunVerdict, 'AC');
            assert.equal(dr.mutatedTestcasesIgnoredProofVerdict, 'AC');
        }
    });

    await t.test('gitignored result/report files exist with LF endings and expected metrics', () => {
        const jsonPath = join(REPORT_DIR, 'phase-69-tc69-results.json');
        const mdPath = join(REPORT_DIR, 'phase-69-report.md');
        assert.ok(existsSync(jsonPath));
        assert.ok(existsSync(mdPath));
        const jsonText = readFileSync(jsonPath, 'utf8');
        const mdText = readFileSync(mdPath, 'utf8');
        assert.ok(!jsonText.includes('\r\n'));
        assert.ok(!mdText.includes('\r\n'));
        const parsed = JSON.parse(jsonText);
        assert.equal(parsed.summary.referenceSubmitAC, 60);
        assert.equal(parsed.summary.mutantsWA, 120);
        assert.ok(mdText.includes('Phase 69 / TC-69'));
        assert.ok(mdText.includes('patterns-resilience'));
        assert.ok(mdText.includes('TC-64'));
    });

    await t.test('cleanup: no new codenavi-pattern-* temp dirs, no leftover compiler/JVM children, git status unchanged', () => {
        assert.deepEqual(report.tempCleanup.newTempLeftovers, []);
        const tempNow = listPatternTempDirs();
        const newTemp = tempNow.filter((name) => !tempBaseline.includes(name));
        assert.deepEqual(newTemp, [], `leftover temp dirs: ${JSON.stringify(newTemp)}`);
        assert.ok(tempNow.every((name) => existsSync(join(tmpdir(), name))));

        const procs = findLeftoverTempProcesses();
        assert.deepEqual(procs, [], `leftover child processes in pattern temp dirs: ${JSON.stringify(procs)}`);

        // Audit restores env vars to their pre-audit values.
        assert.equal(process.env.CODENAVI_LOCAL_PATTERN_CERT, '1');
        // Shared working tree may receive untracked files from other concurrent sessions; verify
        // that no NEW tracked file became modified during our audit and our own files are untouched.
        const trackedModified = (txt) => txt.split('\n').filter((l) => l.startsWith(' M') || l.startsWith('M ') || l.startsWith('A ') || l.startsWith('MM')).map((l) => l.slice(3));
        const afterGit = gitStatusShort();
        if (gitBaseline !== null && afterGit !== null) {
            const baselineTracked = trackedModified(gitBaseline);
            const afterTracked = trackedModified(afterGit);
            const newTrackedModifications = afterTracked.filter((p) => !baselineTracked.includes(p));
            assert.deepEqual(newTrackedModifications, [], `audit modified tracked files: ${JSON.stringify(newTrackedModifications)}`);
        }
        assert.deepEqual(ownFileHashes(), ownHashesBefore, 'audit must not modify its own source, fixture, doc or test files');
        for (const p of OWN_AUDIT_FILES) {
            assert.ok(existsSync(join(REPO_ROOT, p)), `missing expected audit file ${p}`);
        }
    });
});
