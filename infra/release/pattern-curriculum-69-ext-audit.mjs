#!/usr/bin/env node
/**
 * Phase 69 pattern-curriculum extension audit (items 0, 2, 3 + partial offline note for item 1).
 *
 * Pure on import: no process.env mutation, no child process spawn, no socket listen, no file write.
 * Side effects happen only inside createLocalPatternSession() / runPatternCurriculum69ExtAudit()
 * and environment + child temp directories are restored/cleaned in finally (local-port disposes
 * each temp dir and removes it on compile failure).
 *
 * Scope boundary (JUDGING-003): createLocalPatternPort spawns host toolchains on Windows without
 * seccomp/cgroups. Evidence scope is `local-toolchain-port` on PATTERN_RUNTIMES
 * (cpp, python, java, javascript) — NOT Linux go-judge / G6 / bằng chứng 52 and NOT an untrusted-code
 * security boundary. Item 1 (60 combinations tied to evidence 52 / G6) stays OPEN (`action: "open"`).
 */
import { existsSync, readFileSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { createPatternExecutor, createLocalPatternPort, analyzeDesignPatternStructure } from '../../packages/judge-patterns/src/index.ts';
import { PATTERN_RUNTIMES } from '../../packages/judge-patterns/src/types.ts';
import {
    HINT_TIERS,
    buildHintContent,
} from '../../apps/web/src/features/game/hint-panel.mjs';
import {
    verdictState,
    patternViolations,
    retainBestStars,
    starsSummary,
    unlockCriteria,
} from '../../tests/spec-models/domain/feedback-states.mjs';
import {
    evaluateSimpleFunctionSufficiency,
    matchStrategyRoleGraph,
} from '../../tests/spec-models/domain/pattern-scenarios/strategy-teaching.mjs';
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
    patternCodeDraftKey,
    patternCurriculumMetaKey,
    serializeCurriculumMeta,
    hydrateCurriculumSession,
} from '../../apps/web/src/domain/pattern-scenarios/curriculum-exploration.mjs';

const require = createRequire(import.meta.url);
const domain = require('../../apps/api/src/domain/validation.cjs');
const progression = require('../../apps/api/src/domain/progression.cjs');
const contracts = require('../../packages/contracts/index.cjs');

// Reuse TC-69 clean-HEAD pure variant builders / sentinel helpers (same recipes as TC-69 audit).
import {
    buildFreeIdentifierVariant,
    buildContractTypeVariant,
    buildWrongDelegationVariant,
    extractHiddenHarnessSentinels,
    listPatternTempDirs,
    runPool,
} from './pattern-curriculum-audit.mjs';

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
export const EVIDENCE_REL = 'infra/release/pattern-curriculum-69-ext-evidence-v1.json';
export const PHASE_FILE_REL = 'plans/261226-1624-codenavi-judge-roadmap/phase-69-pattern-curriculum.md';
export const STRATEGY_SLUG = '10-strategy-dynamic-pricing';
export const REPRESENTATIVE_RUN_SLUGS = Object.freeze(['01-factory-method-logistics', '06-decorator-telemetry-stream', '10-strategy-dynamic-pricing', '15-circuit-breaker-resilience']);

export const RUNTIME_IDS = Object.freeze([...PATTERN_RUNTIMES]);

const ENV_KEYS_TO_MANAGE = Object.freeze([
    'CODENAVI_LOCAL_PATTERN_CERT',
    'CODENAVI_CPP_BIN',
    'CODENAVI_PYTHON_BIN',
    'CODENAVI_JAVAC_BIN',
    'CODENAVI_JAVA_BIN',
    'JAVA_HOME',
    'PYTHONDONTWRITEBYTECODE',
]);

const CE_SYNTAX_TAILS = Object.freeze({
    cpp: '\nclass __BrokenCeProbe { void bad( ;\n',
    java: '\nclass __BrokenCeProbe { void bad( }\n',
    python: '\ndef __broken_ce_probe(:\n',
    javascript: '\nfunction __brokenCeProbe( {\n',
});

const STRATEGY_DELEGATION_VARIANT_EDITS = Object.freeze({
    missingPolymorphicCall: {
        cpp: ['return strategy_->calculate(unitCents, qty);', 'return unitCents * qty;'],
        python: ['return self._strategy.calculate(unitCents, qty)', 'return unitCents * qty'],
        java: ['return strategy.calculate(unitCents, qty);', 'return unitCents * qty;'],
        javascript: ['return this._strategy.calculate(unitCents, qty);', 'return unitCents * qty;'],
    },
    bypassToConcrete: {
        cpp: ['return strategy_->calculate(unitCents, qty);', 'return BulkDiscountPricing().calculate(unitCents, qty);'],
        python: ['return self._strategy.calculate(unitCents, qty)', 'return BulkDiscountPricing().calculate(unitCents, qty)'],
        java: ['return strategy.calculate(unitCents, qty);', 'return new BulkDiscountPricing().calculate(unitCents, qty);'],
        javascript: ['return this._strategy.calculate(unitCents, qty);', 'return new BulkDiscountPricing().calculate(unitCents, qty);'],
    },
});

const FORBIDDEN_PREVIEW_KEYS = Object.freeze([
    'waveId',
    'crashReport',
    'hiddenWaves',
    'hiddenTestVectors',
    'ocpProbeHarnesses',
    'harness',
    'referenceSolutions',
    'mutantSolutions',
]);

const FIXED_RECORD_ISO = '2026-12-28T00:00:00.000Z';

function sortKeysDeep(value) {
    if (Array.isArray(value)) return value.map(sortKeysDeep);
    if (value && typeof value === 'object') {
        const out = {};
        for (const key of Object.keys(value).sort()) out[key] = sortKeysDeep(value[key]);
        return out;
    }
    return value;
}

export function serializeCanonicalEvidence(value) {
    const text = JSON.stringify(sortKeysDeep(value), null, 2).replaceAll('\r\n', '\n') + '\n';
    if (/\u1eddI|\u1edfI/.test(text)) throw new Error('Canonical evidence contains forbidden horn+I sequence');
    if (text.includes('\r')) throw new Error('Canonical evidence contains CR');
    return text;
}

const sha256Hex = (s) => createHash('sha256').update(String(s), 'utf8').digest('hex');

function firstExistingPath(candidates, fallback) {
    for (const p of candidates) if (p && existsSync(p)) return p;
    return fallback;
}

export function resolveToolchain69Ext(overrides = {}) {
    const javaBinDir = process.platform === 'win32' ? (overrides.javaBinDir || 'C:\\Program Files\\Zulu\\zulu-25\\bin') : null;
    const cppBin = overrides.cppBin
        || process.env.CODENAVI_CPP_BIN
        || firstExistingPath([process.platform === 'win32' ? 'C:\\msys64\\mingw64\\bin\\g++.exe' : '/usr/bin/g++'], 'g++');
    const javacBin = overrides.javacBin
        || process.env.CODENAVI_JAVAC_BIN
        || (javaBinDir ? firstExistingPath([join(javaBinDir, process.platform === 'win32' ? 'javac.exe' : 'javac')], 'javac') : 'javac');
    const javaBin = overrides.javaBin
        || process.env.CODENAVI_JAVA_BIN
        || (isAbsolute(javacBin)
            ? join(dirname(javacBin), process.platform === 'win32' ? 'java.exe' : 'java')
            : (javaBinDir ? firstExistingPath([join(javaBinDir, process.platform === 'win32' ? 'java.exe' : 'java')], 'java') : 'java'));
    const pythonBin = overrides.pythonBin
        || process.env.CODENAVI_PYTHON_BIN
        || firstExistingPath([process.platform === 'win32' ? 'C:\\Python314\\python.exe' : '/usr/bin/python3'], 'python');
    const javaHome = overrides.javaHome || (isAbsolute(javacBin) ? dirname(dirname(javacBin)) : null);
    const pathPrefixes = [];
    if (isAbsolute(cppBin)) pathPrefixes.push(dirname(cppBin));
    if (javaHome) pathPrefixes.push(join(javaHome, 'bin'));
    return { cppBin, javacBin, javaBin, pythonBin, javaHome, pathPrefixes };
}

function childEnvSinglePath() {
    const raw = { ...process.env };
    const pathValues = [];
    for (const k of Object.keys(raw)) {
        if (k.toLowerCase() === 'path') {
            if (raw[k]) pathValues.push(raw[k]);
            delete raw[k];
        }
    }
    raw[process.platform === 'win32' ? 'Path' : 'PATH'] = pathValues.join(process.platform === 'win32' ? ';' : ':');
    raw.PYTHONDONTWRITEBYTECODE = '1';
    return raw;
}

function probeVersionFirstLine(cmd, args, env) {
    const r = spawnSync(cmd, args, { env, encoding: 'utf8', windowsHide: true, shell: false, timeout: 20000 });
    const text = `${r.stdout || ''}\n${r.stderr || ''}`.trim();
    return {
        exitCode: r.status,
        firstLine: text.split(/\r?\n/).map((l) => l.trim()).find(Boolean) || '',
        fullText: text,
    };
}

function probeToolchainSummary(tc) {
    const env = childEnvSinglePath();
    env.PATH = [...tc.pathPrefixes, env.PATH || ''].filter(Boolean).join(process.platform === 'win32' ? ';' : ':');
    if (process.platform === 'win32') env.Path = env.PATH;
    if (tc.javaHome) env.JAVA_HOME = tc.javaHome;
    const cpp = probeVersionFirstLine(tc.cppBin, ['--version'], env);
    const javac = probeVersionFirstLine(tc.javacBin, ['-version'], env);
    const java = probeVersionFirstLine(tc.javaBin, ['-version'], env);
    const py = probeVersionFirstLine(tc.pythonBin, ['--version'], env);
    const javacVer = (javac.fullText.match(/javac\s+(\d+(?:\.\d+)*)/) || [])[1] || null;
    const javaVer = (java.fullText.match(/openjdk version "(\d+(?:\.\d+)*)/) || java.fullText.match(/version "(\d+(?:\.\d+)*)/) || [])[1] || null;
    return {
        nodeVersion: process.version,
        cppFirstLine: cpp.firstLine,
        cppExitCode: cpp.exitCode,
        javacVersion: javacVer,
        javacFirstLine: javac.firstLine,
        javacExitCode: javac.exitCode,
        javaVersion: javaVer,
        javaFirstLine: java.firstLine,
        javaExitCode: java.exitCode,
        pythonFirstLine: py.firstLine,
        pythonExitCode: py.exitCode,
        javaCompilerAndRuntimeMatch: Boolean(javacVer && javaVer && javacVer === javaVer),
    };
}

/**
 * Explicit real local port session: creates createLocalPatternPort() + createPatternExecutor({ port }).
 * Mutates env.Path (existing case-insensitive path key only — never creates parallel env.PATH) and
 * restores every managed key on close(). close() is idempotent and awaits no pending handles.
 */
export function createLocalPatternSession(options = {}) {
    const concurrency = options.concurrency || 12;
    const tc = resolveToolchain69Ext(options.toolchainOverrides || {});
    const savedEnv = new Map();
    for (const k of [...ENV_KEYS_TO_MANAGE, ...Object.keys(process.env).filter((k) => k.toLowerCase() === 'path')]) {
        savedEnv.set(k, process.env[k]);
    }
    const pathKey = Object.keys(process.env).find((k) => k.toLowerCase() === 'path')
        || (process.platform === 'win32' ? 'Path' : 'PATH');
    const sep = process.platform === 'win32' ? ';' : ':';
    const prevPath = process.env[pathKey] || '';
    process.env[pathKey] = [...tc.pathPrefixes, prevPath].filter(Boolean).join(sep);
    process.env.CODENAVI_LOCAL_PATTERN_CERT = '1';
    process.env.CODENAVI_CPP_BIN = tc.cppBin;
    process.env.CODENAVI_PYTHON_BIN = tc.pythonBin;
    process.env.CODENAVI_JAVAC_BIN = tc.javacBin;
    process.env.CODENAVI_JAVA_BIN = tc.javaBin;
    if (tc.javaHome) process.env.JAVA_HOME = tc.javaHome;
    process.env.PYTHONDONTWRITEBYTECODE = '1';
    const singlePathKeyVerified = Object.keys(process.env).filter((k) => k.toLowerCase() === 'path').length === 1;

    const toolchainVersions = probeToolchainSummary(tc);
    const port = createLocalPatternPort();
    const execute = createPatternExecutor({ port, allowLocalCert: true });

    let closed = false;
    const session = {
        execute,
        port,
        toolchainVersions,
        concurrency,
        pathKey,
        singlePathKeyVerified,
        envRestoredAfterClose: false,
        close() {
            if (closed) return;
            closed = true;
            for (const [k, v] of savedEnv) {
                if (v === undefined) delete process.env[k];
                else process.env[k] = v;
            }
            // Remove any managed key that was not present before (none of saved keys can be undefined
            // with a non-undefined value due to Map semantics, loop above handles all).
            session.envRestoredAfterClose = [...savedEnv].every(([k, v]) => process.env[k] === v);
        },
    };
    return session;
}

async function executeJob(execute, j) {
    const r = await execute({
        mode: 'design_pattern',
        runtimeId: j.runtimeId,
        source: j.source,
        purpose: j.purpose || 'submit',
        execution: {
            designPattern: j.designPattern,
            limits: j.limits,
            testcases: j.testcases,
        },
    });
    return r;
}

function summarizeExecutionDeterministic(runtimeId, purpose, result) {
    const preview = result.designPatternPreview || {};
    const rawPhases = preview.phases || {};
    const phases = {};
    for (const key of ['phaseA', 'phaseB', 'phaseC']) {
        if (Object.hasOwn(rawPhases, key) && rawPhases[key]) {
            const p = rawPhases[key];
            phases[key] = {
                passed: Boolean(p.passed),
                passedCount: p.passedCount ?? 0,
                totalCount: p.totalCount ?? 0,
                reasonCode: p.reasonCode ?? null,
            };
        }
    }
    const bs = preview.behavioralSummary || {};
    const checks = (preview.structuralChecks || []).map((c) => ({ ruleId: c.ruleId, kind: c.kind, passed: Boolean(c.passed) }));
    return {
        runtimeId,
        purpose,
        verdict: result.verdict,
        reasonCode: result.reasonCode,
        passed: result.passed,
        total: result.total,
        phases,
        behavioralSummary: {
            publicPassed: bs.publicPassed ?? 0,
            publicTotal: bs.publicTotal ?? 0,
        },
        hasPhaseCInPreview: Object.hasOwn(phases, 'phaseC'),
        extensionPointsVerifiedPresent: Object.hasOwn(bs, 'extensionPointsVerified'),
        ...(Object.hasOwn(bs, 'extensionPointsVerified') ? { extensionPointsVerified: Boolean(bs.extensionPointsVerified) } : {}),
        structuralChecksPassed: checks.filter((c) => c.passed).length,
        structuralChecksTotal: checks.length,
        failedStructuralRuleIds: checks.filter((c) => !c.passed).map((c) => c.ruleId),
        metrics: preview.metrics ? { ...preview.metrics } : null,
    };
}

function publicRecordDto(problemId, runtimeId, { purpose, lifecycle, verdict = null, reasonCode = null, preview = null, stars }) {
    const input = {
        _id: `p69ext-${problemId}-${runtimeId}-${purpose}-${lifecycle}`,
        pid: problemId,
        time: 1,
        memory: 64,
        code: 'source',
        codenavi: {
            revisionId: 'rev-p69ext',
            runtimeId,
            mode: 'design_pattern',
            purpose,
            lifecycle,
            generation: 1,
            sequence: 1,
            ...(verdict ? { verdict } : {}),
            ...(reasonCode ? { reasonCode } : {}),
            createdAt: FIXED_RECORD_ISO,
            updatedAt: FIXED_RECORD_ISO,
            cleanupPending: false,
            ...(preview ? { designPatternPreview: preview } : {}),
            ...(stars !== undefined ? { stars } : {}),
        },
    };
    return input;
}

function phaseCodesSummary(s) {
    const out = {};
    for (const [k, v] of Object.entries(s.phases)) {
        out[k] = { passed: v.passed, passedCount: v.passedCount, totalCount: v.totalCount, reasonCode: v.reasonCode };
    }
    return out;
}

function countBy(items, keyFn) {
    const out = {};
    for (const item of items) {
        const key = keyFn(item);
        out[key] = (out[key] || 0) + 1;
    }
    return out;
}

function allStringLeaves(value, out = []) {
    if (typeof value === 'string') out.push(value);
    else if (Array.isArray(value)) for (const v of value) allStringLeaves(v, out);
    else if (value && typeof value === 'object') for (const v of Object.values(value)) allStringLeaves(v, out);
    return out;
}

function countSentinelHits(sentinels, targets) {
    let hits = 0;
    for (const frag of sentinels) {
        const esc = JSON.stringify(frag).slice(1, -1);
        for (const t of targets) {
            const json = JSON.stringify(t);
            const hit = allStringLeaves(t).some((s) => s.includes(frag))
                || json.includes(frag)
                || (esc !== frag && json.includes(esc));
            if (hit) {
                hits++;
                break;
            }
        }
    }
    return hits;
}

function countForbiddenKeyHits(targets) {
    let hits = 0;
    for (const t of targets) {
        const json = JSON.stringify(t);
        for (const k of FORBIDDEN_PREVIEW_KEYS) {
            if (json.includes(`"${k}"`)) hits++;
        }
    }
    return hits;
}

function nonZeroHiddenInputPairs(manifest, publicJson) {
    const pairs = new Set();
    const walk = (obj) => {
        if (Array.isArray(obj)) {
            obj.forEach(walk);
        } else if (obj && typeof obj === 'object') {
            for (const [k, v] of Object.entries(obj)) {
                const nonZero = !(v === 0 || v === '' || v === false || v === null);
                if (v === null || typeof v !== 'object') {
                    const pair = `${JSON.stringify(k)}:${JSON.stringify(v)}`;
                    if (nonZero && !publicJson.includes(pair)) pairs.add(pair);
                }
                walk(v);
            }
        }
    };
    for (const t of manifest.testcases || []) {
        if (t && t.hidden === true) walk(t.input);
    }
    return [...pairs].sort();
}

function buildStrategyDelegationVariant(source, kind, runtimeId) {
    const pair = STRATEGY_DELEGATION_VARIANT_EDITS[kind]?.[runtimeId];
    if (!pair) throw new Error(`Unknown Strategy delegation variant ${kind} ${runtimeId}`);
    const [oldText, newText] = pair;
    if (!source.includes(oldText)) throw new Error(`Strategy variant anchor missing (${kind} ${runtimeId}): ${oldText}`);
    return source.replace(oldText, newText);
}

function levelViewNativePatternDraftAudit(rootDir) {
    const rel = 'apps/web/src/features/game/level-arena-pattern.mjs';
    const text = readFileSync(join(rootDir, rel), 'utf8').replaceAll('\r\n', '\n');
    const lines = text.split('\n');
    const viewRel = 'apps/web/src/features/game/level-view.mjs';
    const viewLines = readFileSync(join(rootDir, viewRel), 'utf8').replaceAll('\r\n', '\n').split('\n');
    const lineNoOf = (needle) => {
        const i = lines.findIndex((l) => l.includes(needle));
        return i >= 0 ? i + 1 : null;
    };
    const patternDraftSetLines = lines
        .map((l, i) => (l.includes('patternDrafts.set(') ? { line: i + 1, text: l.trim(), writesLocalStorageOrDraftHelper: /writeGameDraft|localStorage/.test(l) } : null))
        .filter(Boolean);
    const draftStorageKeyUsages = viewLines
        .map((l, i) => (l.includes('draftStorageKey(') ? { line: i + 1, text: l.trim() } : null))
        .filter(Boolean);
    const keydownStart = lines.findIndex((l) => l.includes("patternEditor.addEventListener('keydown'"));
    const keydownBlock = keydownStart >= 0 ? lines.slice(keydownStart, keydownStart + 8).map((l) => l.trim()) : [];
    const hasBothSubmitModes = (keydownBlock.some((l) => l.includes("submit('submit')")) && keydownBlock.some((l) => l.includes("submit('run')")))
        || keydownBlock.some((l) => l.includes("onSubmit(event.shiftKey ? 'submit' : 'run')"));
    return {
        file: rel,
        patternDraftsMapDeclarationLine: lineNoOf('const patternDrafts = new Map()'),
        patternDraftSetCalls: patternDraftSetLines,
        patternDraftSetCallCount: patternDraftSetLines.length,
        anyPatternDraftSetWritesLocalStorageOrDraftHelper: patternDraftSetLines.some((r) => r.writesLocalStorageOrDraftHelper),
        draftStorageKeyUsages,
        patternEditorCtrlEnterShortcutLines: keydownBlock,
        supportsCtrlEnterRunAndCtrlShiftEnterSubmitInProductionEditor: hasBothSubmitModes,
        findingId: 'FINDING-P69-PATTERN-DRAFT-NOT-LOCALSTORAGE',
        noteVi: 'level-arena-pattern.mjs (tách từ level-view.mjs) lưu bản nháp pattern qua patternDrafts được truyền vào từ levelDrafts.patternDrafts theo từng runtime; không gọi trực tiếp writeGameDraft/localStorage trong arena editor. Ca resume trên DOM bên dưới vẫn được chứng minh trên focused DOM harness với module curriculum-exploration.mjs, không gán cho production level-view.',
    };
}

// ───────────────────── Pure item 2 evidence (also callable directly in tests) ─────────────────────

const GENERIC_SAMPLE_JUSTIFICATION = 'Vì lực thay đổi cốt lõi của tình huống đòi hỏi tách phần biến đổi khỏi phần ổn định và tránh phải sửa bộ điều phối chung mỗi lần mở rộng nên cơ chế chọn phải giữ hợp đồng chung và ủy quyền rõ ràng giữa các thành phần';

export function buildItem2PureEvidence(rootDir = REPO_ROOT) {
    const readJson = (rel) => JSON.parse(readFileSync(join(rootDir, rel), 'utf8').replaceAll('\r\n', '\n'));
    const patternRoot = join(rootDir, 'content/problems/design-patterns');
    const manifestEntries = readdirSync(patternRoot).filter((d) => /^\d\d-/.test(d)).sort()
        .map((slug) => readJson(`content/problems/design-patterns/${slug}/problem.json`));
    const allManifestPatternNames = manifestEntries.map((m) => m.designPattern.patternName).filter(Boolean);
    const allManifestPatternIds = manifestEntries.map((m) => m.designPattern.patternId).filter(Boolean);
    const transferFixture = readJson('infra/release/pattern-transfer-scenarios-v1.json');
    const transferDomainTags = transferFixture.scenarios.map((s) => s.domainTag);
    const transferDomainSet = new Set(transferDomainTags);
    const scenarioDomainTags = CROSS_DOMAIN_SCENARIOS.map((s) => s.domainTag);

    const perScenario = [];
    const negativeCodeCounts = {};
    const noteCode = (code) => { negativeCodeCounts[code] = (negativeCodeCounts[code] || 0) + 1; };

    for (const scenario of CROSS_DOMAIN_SCENARIOS) {
        let s0 = createCurriculumSession({ scenarioId: scenario.scenarioId, levelId: '62', revisionId: 'rev-item2', runtimeId: 'javascript', draftText: 'draft-body' });
        const preVm = buildCurriculumViewModel(s0);
        const preJson = JSON.stringify(s0) + '|' + JSON.stringify(preVm);
        const lowerPre = preJson.toLowerCase();
        const leakedManifestNames = allManifestPatternNames.filter((n) => lowerPre.includes(n.toLowerCase()));
        const leakedManifestIds = allManifestPatternIds.filter((id) => lowerPre.includes(id.toLowerCase()));
        const leakedRevealLabel = lowerPre.includes(scenario.revealLabel.toLowerCase());

        const early = revealCurriculumPatternName(s0);
        noteCode(early.code);

        const badCases = [
            { name: 'empty', input: { justification: '', forceTag: scenario.expectedForceTag, optionId: scenario.correctOptionId } },
            { name: 'whitespace', input: { justification: ' \n\t  ', forceTag: scenario.expectedForceTag, optionId: scenario.correctOptionId } },
            { name: 'too-short-non-name', input: { justification: 'vì nó gọn và tốt', forceTag: scenario.expectedForceTag, optionId: scenario.correctOptionId } },
            ...(scenario.patternName ? [
                { name: 'name-only-exact', input: { justification: scenario.patternName, forceTag: scenario.expectedForceTag, optionId: scenario.correctOptionId } },
                { name: 'name-only-lowercase', input: { justification: scenario.basePatternName.toLowerCase(), forceTag: scenario.expectedForceTag, optionId: scenario.correctOptionId } },
                { name: 'name-only-framed', input: { justification: `Mẫu thiết kế ${scenario.patternName}.`, forceTag: scenario.expectedForceTag, optionId: scenario.correctOptionId } },
            ] : []),
            { name: 'missing-force-tag', input: { justification: GENERIC_SAMPLE_JUSTIFICATION, forceTag: null, optionId: scenario.correctOptionId } },
            { name: 'wrong-force-tag', input: { justification: GENERIC_SAMPLE_JUSTIFICATION, forceTag: scenario.forceTagOptions.find((f) => f.tag !== scenario.expectedForceTag).tag, optionId: scenario.correctOptionId } },
            { name: 'missing-option', input: { justification: GENERIC_SAMPLE_JUSTIFICATION, forceTag: scenario.expectedForceTag, optionId: null } },
            { name: 'unknown-option', input: { justification: GENERIC_SAMPLE_JUSTIFICATION, forceTag: scenario.expectedForceTag, optionId: 'unknown-option-id' } },
        ];
        const negativeResults = [];
        for (const bc of badCases) {
            const r = submitCurriculumJustification(s0, bc.input);
            noteCode(r.code);
            negativeResults.push({
                caseName: bc.name,
                ok: r.ok,
                code: r.code,
                patternNameStillHidden: r.state.patternNameVisible === false && r.state.patternName === null,
            });
        }

        const distractor = scenario.options.find((o) => o.optionId !== scenario.correctOptionId);
        const distractorAttempt = submitCurriculumJustification(s0, {
            justification: GENERIC_SAMPLE_JUSTIFICATION,
            forceTag: scenario.expectedForceTag,
            optionId: distractor.optionId,
        });
        const mappingDistractor = checkResponsibilityMapping(scenario.scenarioId, distractor.optionId);
        const mappingCorrect = checkResponsibilityMapping(scenario.scenarioId, scenario.correctOptionId);

        // Repeat on a fresh session for the correct responsibility option.
        s0 = createCurriculumSession({ scenarioId: scenario.scenarioId, levelId: '62', revisionId: 'rev-item2', runtimeId: 'javascript', draftText: 'draft-body' });
        const accepted = submitCurriculumJustification(s0, {
            justification: GENERIC_SAMPLE_JUSTIFICATION,
            forceTag: scenario.expectedForceTag,
            optionId: scenario.correctOptionId,
        });
        noteCode(accepted.code);
        const postVm = buildCurriculumViewModel(accepted.state);
        const revealAgain = revealCurriculumPatternName(accepted.state);

        perScenario.push({
            scenarioId: scenario.scenarioId,
            domainTag: scenario.domainTag,
            revealKind: scenario.revealKind,
            patternNameLengthAfterReveal: accepted.patternName ? accepted.patternName.length : null,
            revealedLabelAfterReveal: accepted.revealedLabel,
            promptViLength: scenario.promptVi.length,
            optionCount: scenario.options.length,
            distractorOptionCount: scenario.options.filter((o) => o.optionId !== scenario.correctOptionId).length,
            correctOptionIndexInBank: scenario.options.findIndex((o) => o.optionId === scenario.correctOptionId),
            preRevealChecks: {
                patternNameVisibleFalse: preVm.patternNameVisible === false,
                patternNameNullField: Object.hasOwn(preVm, 'patternName') && preVm.patternName === null,
                leakedManifestNames: leakedManifestNames.length,
                leakedManifestPatternIds: leakedManifestIds.length,
                leakedOwnRevealLabel: leakedRevealLabel ? 1 : 0,
                hidesCorrectOptionId: !Object.hasOwn(preVm, 'correctOptionId'),
                hidesExpectedForceTag: !Object.hasOwn(preVm, 'expectedForceTag'),
                hidesOptionCorrectnessFlags: preVm.options.every((o) => !Object.hasOwn(o, 'isCorrect')),
            },
            earlyRevealRejectedCode: early.code,
            earlyRevealKeptHidden: early.state.patternNameVisible === false,
            negativeResults,
            allNegativesKeptNameHidden: negativeResults.every((n) => !n.ok && n.patternNameStillHidden),
            validJustificationAccepted: accepted.ok,
            validJustificationRevealedExpectedLabel: accepted.revealedLabel === scenario.revealLabel,
            validCorrectResponsibilityChoiceMarkedCorrect: accepted.choiceCorrect === true && postVm.choiceCorrect === true,
            mismatchDistractorChoiceFlaggedIncorrect: !distractorAttempt.choiceCorrect && mappingDistractor.choiceCorrect === false && Boolean(mappingDistractor.mismatchReasonVi),
            responsibilityMappingCorrectOptionOk: mappingCorrect.choiceCorrect === true && !mappingCorrect.mismatchReasonVi,
            postRevealAgainCode: revealAgain.code,
        });
    }

    const plainScenario = CROSS_DOMAIN_SCENARIOS.find((s) => s.revealKind === 'plain-function');
    const simpleFunctionCrossCheck = plainScenario
        ? evaluateSimpleFunctionSufficiency({ policyCount: 1, needsRuntimeSwap: false, hasPolicyLifecycleState: false, needsOpenClosedExtension: false })
        : null;

    // Cross-check Strategy manifest umlGraph role-equivalence in teaching model (item 0a supplement).
    const strategyManifest = readJson(`content/problems/design-patterns/${STRATEGY_SLUG}/problem.json`);
    const uml = strategyManifest.designPattern.umlGraph;
    const relabeledGraph = {
        nodes: [...uml.nodes].reverse().map((n, i) => ({ id: `anon-node-${(i * 7) % 19}`, label: `neutral-label-${i}`, stereotype: n.stereotype, kind: n.kind ?? n.stereotype, x: i * 41, y: (i * 97) % 211 })),
        edges: uml.edges.map((e, idx) => {
            const fromIdx = uml.nodes.findIndex((n) => n.id === e.from);
            const toIdx = uml.nodes.findIndex((n) => n.id === e.to);
            const revFrom = uml.nodes.length - 1 - fromIdx;
            const revTo = uml.nodes.length - 1 - toIdx;
            return { from: `anon-node-${(revFrom * 7) % 19}`, to: `anon-node-${(revTo * 7) % 19}`, kind: e.kind };
        }),
    };
    const roleMatch = matchStrategyRoleGraph(relabeledGraph);
    const roleMismatch = matchStrategyRoleGraph({
        ...relabeledGraph,
        edges: relabeledGraph.edges.map((e) => ({ ...e, kind: e.kind === 'uses' ? 'implements' : e.kind })),
    });

    // 15 existing transfer scenarios from TC-69 fixture (pure checks reused for item 1 partial note).
    const transferScenarioChecks = transferFixture.scenarios.map((s) => {
        const m = manifestEntries.find((mm) => mm.designPattern.patternId === s.patternId
            || mm.designPattern.patternName === s.patternName);
        const fullName = m ? m.designPattern.patternName : s.patternName;
        const baseName = fullName.split(' (')[0];
        const pVi = s.promptVi.toLowerCase();
        const pEn = s.promptEn.toLowerCase();
        const clean = !pVi.includes(fullName.toLowerCase()) && !pEn.includes(fullName.toLowerCase())
            && !pVi.includes(baseName.toLowerCase()) && !pEn.includes(baseName.toLowerCase())
            && s.promptVi.length >= 80 && s.promptEn.length >= 80;
        return {
            slug: s.slug,
            domainTag: s.domainTag,
            mappedToManifestSlug: Boolean(m && m === undefined ? false : Boolean(m)),
            mappedByProblemIdAndSlug: manifestEntries.some((mm) => mm.designPattern.patternId === s.patternId)
                && transferFixture.scenarios.filter((x) => x.slug === s.slug).length === 1,
            promptContainsFullOrBaseName: !clean,
            cleanPrompt: clean,
        };
    });
    // Exact 1:1 mapping check by slug + problemId against catalog/campaign.
    const catalog = readJson('content/problems/design-patterns/catalog.json');
    const campaign = readJson('content/game/campaign.json');
    for (let i = 0; i < transferScenarioChecks.length; i++) {
        const s = transferFixture.scenarios[i];
        const slugEntry = catalog.problems.find((p) => p.slug === s.slug);
        const levelEntry = campaign.levels.find((l) => l.slug === s.slug);
        transferScenarioChecks[i].mappedByProblemIdAndSlug = Boolean(
            slugEntry && levelEntry && s.problemId === slugEntry.problemId && String(s.problemId) === String(levelEntry.levelId)
            && s.patternId && manifestEntries.some((m) => m.designPattern.patternId === s.patternId),
        );
        delete transferScenarioChecks[i].mappedToManifestSlug;
    }

    const unfamiliarDomains = scenarioDomainTags.filter((d) => !transferDomainSet.has(d));
    const allPreClean = perScenario.every((s) =>
        s.preRevealChecks.patternNameVisibleFalse && s.preRevealChecks.patternNameNullField
        && s.preRevealChecks.leakedManifestNames === 0 && s.preRevealChecks.leakedManifestPatternIds === 0
        && s.preRevealChecks.leakedOwnRevealLabel === 0 && s.preRevealChecks.hidesCorrectOptionId
        && s.preRevealChecks.hidesExpectedForceTag && s.preRevealChecks.hidesOptionCorrectnessFlags);

    return {
        rubric: JUSTIFICATION_RUBRIC,
        rubricLabel: 'rule-based-deterministic-not-llm',
        baseDomainsNote: '6 unfamiliar domainTags disjoint from all 15 domainTags in pattern-transfer-scenarios-v1.json; prompts use mechanism/force language, not base-lesson class names.',
        scenarioCount: CROSS_DOMAIN_SCENARIOS.length,
        scenarioDomainTags,
        transferFixtureDomainTagCount: transferDomainTags.length,
        domainTagOverlapWithTransferFixture: scenarioDomainTags.filter((d) => transferDomainSet.has(d)).length,
        unfamiliarDomainCount: unfamiliarDomains.length,
        distinctDomainTagCount: new Set(scenarioDomainTags).size,
        plainFunctionScenarioIds: CROSS_DOMAIN_SCENARIOS.filter((s) => s.revealKind === 'plain-function').map((s) => s.scenarioId),
        simpleFunctionRubricCrossCheck: simpleFunctionCrossCheck,
        allPreRevealPayloadsFreeOfAnyPatternNameOrAnswer: allPreClean,
        allNegativesPassed: perScenario.every((s) => s.allNegativesKeptNameHidden),
        allValidJustificationsPassedAndMapped: perScenario.every((s) => s.validJustificationAccepted && s.validCorrectResponsibilityChoiceMarkedCorrect && s.mismatchDistractorChoiceFlaggedIncorrect && s.responsibilityMappingCorrectOptionOk),
        negativeCodeCounts,
        scenarios: perScenario,
        strategyRoleEquivalenceTeachingModel: {
            matcher: roleMatch.matcher,
            label: roleMatch.label,
            relabeledPermutedNodesIsomorphic: roleMatch.isomorphic === true,
            wrongEdgeKindIsomorphic: roleMismatch.isomorphic,
            scopeNoteVi: 'Matcher trong tests/spec-models/domain/pattern-scenarios/strategy-teaching.mjs là teaching model cho đồ thị vai trò Strategy (bất biến theo đổi nhãn node, thứ tự mảng, tọa độ và đúng ngữ nghĩa cạnh), KHÔNG phải bộ chấm code trong packages/judge-patterns — bộ chấm code vẫn ghim tên lớp/hợp đồng qua require_declarations.',
        },
        transferScenariosFixtureSummary: {
            total: transferScenarioChecks.length,
            cleanPrompts: transferScenarioChecks.filter((r) => r.cleanPrompt).length,
            allMap1to1: transferScenarioChecks.every((r) => r.mappedByProblemIdAndSlug),
            cleanByScenario: transferScenarioChecks,
        },
        humanLearnerTransferStudy: 'NOT_RUN_HUMAN_STUDY',
    };
}

/** Pure draft-resume model cross-check across all 15 screens × 4 runtime scopes (no executor runs). */
export function buildDraftResumeModelEvidence(rootDir = REPO_ROOT) {
    const patternRoot = join(rootDir, 'content/problems/design-patterns');
    const slugs = readdirSync(patternRoot).filter((d) => /^\d\d-/.test(d)).sort();
    let cases = 0;
    let exactRestored = 0;
    let preAcceptanceNameHidden = 0;
    let postAcceptanceRestoredAccepted = 0;
    let scopeMismatchRejected = 0;
    let tamperedMetaKeptHidden = 0;
    let transientAlwaysReset = 0;

    for (const slug of slugs) {
        const manifest = JSON.parse(readFileSync(join(patternRoot, slug, 'problem.json'), 'utf8'));
        const levelId = slug; // scope identity string — unique per problem
        const revisionId = sha256Hex(JSON.stringify(manifest)).slice(0, 16);
        for (const rt of RUNTIME_IDS) {
            const scope = { domainId: 'codenavi', userId: 'learner-model', levelId, revisionId, runtimeId: rt };
            let s = createCurriculumSession({ scenarioId: CROSS_DOMAIN_SCENARIOS[0].scenarioId, levelId, revisionId, runtimeId: rt, draftText: manifest.starterCode[rt] });
            s = updateCurriculumDraft(s, `${manifest.referenceSolutions[rt]}\n// resume-model-${rt}`).state;
            s = updateCurriculumJustification(s, 'Bản nháp giải thích dở dang chưa qua gate để kiểm reload trước khi lộ tên').state;
            s = selectCurriculumOption(s, CROSS_DOMAIN_SCENARIOS[0].options[2].optionId).state;
            s = selectCurriculumForceTag(s, CROSS_DOMAIN_SCENARIOS[0].expectedForceTag).state;
            s = moveCurriculumStep(s, 'edit-and-run-code').state;
            s = applyCurriculumHintTiers(s, ['diagram', 'nudge'], HINT_TIERS).state;
            s = { ...s, runInFlight: true }; // simulate in-flight run at moment of reload

            const rawDraft = s.draftText;
            const metaJson = serializeCurriculumMeta(s);
            const hyd = hydrateCurriculumSession({
                rawDraft,
                metaJson,
                scope: { levelId, revisionId, runtimeId: rt },
                starterSource: manifest.starterCode[rt],
                knownHintTiers: HINT_TIERS,
            });
            cases++;
            const st = hyd.state;
            if (st.draftText === s.draftText && st.draftText !== manifest.starterCode[rt]
                && st.stepId === s.stepId && JSON.stringify(st.hintTiers) === JSON.stringify(s.hintTiers)
                && st.justificationDraft === s.justificationDraft
                && st.selectedOptionId === s.selectedOptionId && st.selectedForceTag === s.selectedForceTag) {
                exactRestored++;
            }
            if (!st.patternNameVisible && st.patternName === null) preAcceptanceNameHidden++;
            if (st.runInFlight === false && !metaJson.includes('runInFlight')) transientAlwaysReset++;

            // Scope mismatch on revision must ignore meta.
            const wrongScope = hydrateCurriculumSession({
                rawDraft: 'draft-for-other-key',
                metaJson,
                scope: { levelId, revisionId: 'other-revision', runtimeId: rt },
                starterSource: manifest.starterCode[rt],
                knownHintTiers: HINT_TIERS,
            });
            if (wrongScope.restored.rejectionCode === 'DRAFT_SCOPE_MISMATCH' && wrongScope.state.stepId === PATTERN_CURRICULUM_STEPS[0] && wrongScope.state.hintTiers.length === 0) {
                scopeMismatchRejected++;
            }

            // Tampered meta claiming patternNameVisible=true without justificationAccepted=true stays hidden.
            const tampered = JSON.stringify({ ...JSON.parse(metaJson), justificationAccepted: false, patternNameVisible: true });
            const hydTamper = hydrateCurriculumSession({
                rawDraft,
                metaJson: tampered,
                scope: { levelId, revisionId, runtimeId: rt },
                starterSource: manifest.starterCode[rt],
                knownHintTiers: HINT_TIERS,
            });
            if (!hydTamper.state.patternNameVisible && hydTamper.state.patternName === null) tamperedMetaKeptHidden++;

            // Post-acceptance reload: accepted gate and visibility survive (re-derived from bank).
            const postAcc = submitCurriculumJustification(s, { justification: GENERIC_SAMPLE_JUSTIFICATION, forceTag: CROSS_DOMAIN_SCENARIOS[0].expectedForceTag, optionId: CROSS_DOMAIN_SCENARIOS[0].correctOptionId });
            const hydPost = hydrateCurriculumSession({
                rawDraft: postAcc.state.draftText,
                metaJson: serializeCurriculumMeta(postAcc.state),
                scope: { levelId, revisionId, runtimeId: rt },
                starterSource: manifest.starterCode[rt],
                knownHintTiers: HINT_TIERS,
            });
            if (hydPost.state.justificationAccepted && hydPost.state.patternNameVisible && hydPost.state.draftText === s.draftText) {
                postAcceptanceRestoredAccepted++;
            }
        }
    }

    return {
        scope: 'pure-model-over-15-screens-x-4-runtime-scopes (60 model cases; storage I/O is performed by caller/Chromium localStorage)',
        totalModelCases: cases,
        exactDraftStepHintAndPartialJustificationRestored: exactRestored,
        preAcceptanceNameKeptHidden: preAcceptanceNameHidden,
        postAcceptanceNameAndDraftRestored: postAcceptanceRestoredAccepted,
        wrongRevisionScopeMetaRejected: scopeMismatchRejected,
        tamperedMetaWithoutAcceptedJustificationKeptHidden: tamperedMetaKeptHidden,
        transientRunInFlightNeverPersistedNorRestored: transientAlwaysReset,
        contractSummary: 'Persists raw code text under gameCodeDraftKey-format key plus durable meta JSON (stepId, hintTiers, option/force selection, partial justificationDraft, accepted flags). Does not persist patternName strings, runInFlight or last run result. Meta scope requires levelId+revisionId+runtimeId match.',
    };
}

// ───────────────────── Live 4-runtime audit (one batch per call) ─────────────────────

function sanitizePublicSpecForHintProblem(manifest, publicSpec, publicProblemBase) {
    return {
        ...publicProblemBase,
        mode: 'design_pattern',
        statement: manifest.statement,
        editorial: manifest.editorial,
        designPattern: publicSpec,
    };
}

export async function runPatternCurriculum69ExtAudit(options = {}) {
    const rootDir = options.rootDir || REPO_ROOT;
    const writeEvidence = options.writeEvidence === true;
    const concurrency = options.concurrency || 16;
    const tempBaseline = listPatternTempDirs();
    const session = createLocalPatternSession({ concurrency, toolchainOverrides: options.toolchain || {} });

    const pureItem2 = buildItem2PureEvidence(rootDir);
    const draftModel = buildDraftResumeModelEvidence(rootDir);
    const levelViewAudit = levelViewNativePatternDraftAudit(rootDir);

    const patternRoot = join(rootDir, 'content/problems/design-patterns');
    const catalog = JSON.parse(readFileSync(join(patternRoot, 'catalog.json'), 'utf8'));
    const campaign = JSON.parse(readFileSync(join(rootDir, 'content/game/campaign.json'), 'utf8'));
    const folders = readdirSync(patternRoot).filter((name) => /^\d\d-/.test(name)).sort();
    const entries = folders.map((slug, idx) => {
        const rawText = readFileSync(join(patternRoot, slug, 'problem.json'), 'utf8');
        const raw = JSON.parse(rawText.replaceAll('\r\n', '\n'));
        const manifest = domain.validateManifest(raw);
        const catItem = catalog.problems.find((p) => p.slug === slug);
        const level = campaign.levels.find((l) => l.slug === slug);
        return {
            index: idx + 1,
            slug,
            problemId: catItem?.problemId ?? Number(level?.levelId),
            levelId: String(level?.levelId ?? catItem?.problemId),
            worldId: level?.worldId || null,
            isBoss: level?.isBoss === true,
            revisionId: sha256Hex(rawText.replaceAll('\r\n', '\n')).slice(0, 16),
            manifest,
            raw,
            catalogItem: catItem,
            level,
        };
    });

    let reportBody;
    try {
        const execute = session.execute;
        const mStrategy = entries.find((e) => e.slug === STRATEGY_SLUG);

        // 1. Build job list — full 60-cell batches run ONCE here; tests assert canonical parity.
        const jobs = [];
        const pushJob = (group, e, rt, source, purpose, extra = {}) => {
            jobs.push({
                group,
                key: `${group}|${e.slug}|${rt}`,
                slug: e.slug,
                problemId: e.problemId,
                runtimeId: rt,
                purpose,
                source,
                designPattern: e.manifest.designPattern,
                limits: e.manifest.limits,
                testcases: e.manifest.testcases,
                extra,
            });
        };

        for (const e of entries) {
            const spec = e.manifest.designPattern;
            for (const rt of RUNTIME_IDS) {
                const src = e.manifest.referenceSolutions[rt];
                pushJob('refSubmit', e, rt, src, 'submit');
                if (REPRESENTATIVE_RUN_SLUGS.includes(e.slug)) pushJob('refRun', e, rt, src, 'run');
                const freeV = buildFreeIdentifierVariant(src, rt, spec);
                pushJob('freeRename', e, rt, freeV.source, 'submit', { renames: freeV.renames, renamedCount: freeV.renames.length, freeStruct: analyzeDesignPatternStructure(freeV.source, rt, spec.structuralRules).passed });
                const wdV = buildWrongDelegationVariant(src, e.slug, rt);
                pushJob('wrongDelegationArg', e, rt, wdV.source, 'submit', { mechanism: wdV.description, structuralPassed: analyzeDesignPatternStructure(wdV.source, rt, spec.structuralRules).passed });
                pushJob('compileError', e, rt, src + CE_SYNTAX_TAILS[rt], 'submit');
                pushJob('starterStructural', e, rt, e.manifest.starterCode[rt], 'submit');
                const cV = buildContractTypeVariant(src, spec, rt);
                const cStruct = analyzeDesignPatternStructure(cV.source, rt, spec.structuralRules);
                pushJob('contractRename', e, rt, cV.source, 'submit', { targetType: cV.targetType, structuralPassed: cStruct.passed, failedRuleIds: cStruct.checks.filter((c) => !c.passed).map((c) => c.ruleId) });
            }
        }
        // Focused Strategy 4-runtime probes (cheap; instant structural blocks do not compile).
        for (const rt of RUNTIME_IDS) {
            const src = mStrategy.manifest.referenceSolutions[rt];
            const wdRunResSpec = mStrategy.manifest.designPattern;
            jobs.push({ group: 'wrongDelegationArgRun', key: `wdArgRun|${rt}`, slug: mStrategy.slug, problemId: mStrategy.problemId, runtimeId: rt, purpose: 'run', source: buildWrongDelegationVariant(src, mStrategy.slug, rt).source, designPattern: wdRunResSpec, limits: mStrategy.manifest.limits, testcases: mStrategy.manifest.testcases, extra: {} });
            const ceSrc = src + CE_SYNTAX_TAILS[rt];
            jobs.push({ group: 'compileErrorRun', key: `ceRun|${rt}`, slug: mStrategy.slug, problemId: mStrategy.problemId, runtimeId: rt, purpose: 'run', source: ceSrc, designPattern: wdRunResSpec, limits: mStrategy.manifest.limits, testcases: mStrategy.manifest.testcases, extra: {} });
            for (const kind of ['missingPolymorphicCall', 'bypassToConcrete']) {
                const vSrc = buildStrategyDelegationVariant(src, kind, rt);
                jobs.push({ group: kind, key: `${kind}|${rt}`, slug: mStrategy.slug, problemId: mStrategy.problemId, runtimeId: rt, purpose: 'submit', source: vSrc, designPattern: wdRunResSpec, limits: mStrategy.manifest.limits, testcases: mStrategy.manifest.testcases, extra: { structuralStatic: analyzeDesignPatternStructure(vSrc, rt, wdRunResSpec.structuralRules) } });
            }
        }

        const results = await runPool(jobs, concurrency, async (j) => executeJob(execute, j));
        const byGroup = {};
        for (const g of [...new Set(jobs.map((j) => j.group))]) byGroup[g] = [];
        for (let i = 0; i < jobs.length; i++) {
            byGroup[jobs[i].group].push({ job: jobs[i], r: results[i], s: summarizeExecutionDeterministic(jobs[i].runtimeId, jobs[i].purpose, results[i]) });
        }

        const rowsOf = (group) => byGroup[group];
        const countGroup = (group, fn) => rowsOf(group).filter(({ s, job }) => fn(s, job)).length;
        const byRuntimeStats = (group, fn) => Object.fromEntries(RUNTIME_IDS.map((rt) => {
            const subset = rowsOf(group).filter(({ job }) => job.runtimeId === rt);
            return [rt, { total: subset.length, matching: subset.filter(({ s }) => fn(s)).length }];
        }));

        // ── 2. Feedback rights, DTO projections, star caps and hidden canary checks per cell ──
        const previewPerCell = new Map();
        let harnessSentinelsTotal = 0;
        let harnessSentinelsLeaks = 0;
        let hiddenInputPairCanariesTotal = 0;
        let hiddenInputPairLeaks = 0;
        let forbiddenKeyHits = 0;
        let runDtoChecks = { count: 0, omitsPhaseC: 0, omitsExtensionPoints: 0, ownerOmitsStars: 0, listOmitsPreview: 0 };
        let submitDtoChecks = { count: 0, phaseCAllowedKeysOnly: 0, starsOnAC: 0, nonOwnerOmitsPreview: 0, phaseCHarnessAbsent: 0 };
        let runningDtoChecked = 0;
        let runningDtoNoPreview = 0;
        let runningVerdictStatePendingCount = 0;
        let patternViolationsStarterChecked = 0;
        let patternViolationsStarterMismatch = 0;

        for (const e of entries) {
            const spec = e.manifest.designPattern;
            const pubSpec = domain.publicDesignPatternSpec(spec);
            const pubProblem = domain.publicProblem({ manifest: e.manifest }, { docId: String(e.problemId) }, {});
            const pubProblemJson = JSON.stringify({ pubSpec, pubProblem });
            const sentinelsInfo = extractHiddenHarnessSentinels(e.manifest, [pubSpec, pubProblem]);
            const inputPairCanaries = nonZeroHiddenInputPairs(e.manifest, pubProblemJson);

            const runningInput = publicRecordDto(e.problemId, RUNTIME_IDS[0], { purpose: 'submit', lifecycle: 'running' });
            const runningDto = domain.publicRecord(runningInput, true);
            const runningVState = verdictState(runningDto);
            runningDtoChecked++;
            if (runningDto.verdict === null && runningDto.reasonCode === null && !Object.hasOwn(runningDto, 'designPatternPreview')) runningDtoNoPreview++;
            if (runningVState.code === 'running' && runningVState.kind === 'pending') runningVerdictStatePendingCount++;

            for (const rt of RUNTIME_IDS) {
                const refSub = rowsOf('refSubmit').find(({ job }) => job.slug === e.slug && job.runtimeId === rt).s;
                const refRunRow = rowsOf('refRun').find(({ job }) => job.slug === e.slug && job.runtimeId === rt);
                const refRun = refRunRow ? refRunRow.s : null;
                const rawSub = rowsOf('refSubmit').find(({ job }) => job.slug === e.slug && job.runtimeId === rt).r;
                const rawRun = refRunRow ? refRunRow.r : null;

                const runOwnerDto = refRunRow ? domain.publicRecord(publicRecordDto(e.problemId, rt, { purpose: 'run', lifecycle: 'finished', verdict: rawRun.verdict, reasonCode: rawRun.reasonCode, preview: rawRun.designPatternPreview, stars: 3 }), true) : null;
                const runListDto = refRunRow ? domain.publicRecord(publicRecordDto(e.problemId, rt, { purpose: 'run', lifecycle: 'finished', verdict: rawRun.verdict, reasonCode: rawRun.reasonCode, preview: rawRun.designPatternPreview, stars: 3 }), false) : null;
                const subOwnerDto = domain.publicRecord(publicRecordDto(e.problemId, rt, { purpose: 'submit', lifecycle: 'finished', verdict: rawSub.verdict, reasonCode: rawSub.reasonCode, preview: rawSub.designPatternPreview, stars: rawSub.verdict === 'AC' ? 3 : undefined }), true);
                const subNonOwnerDto = domain.publicRecord(publicRecordDto(e.problemId, rt, { purpose: 'submit', lifecycle: 'finished', verdict: rawSub.verdict, reasonCode: rawSub.reasonCode, preview: rawSub.designPatternPreview, stars: rawSub.verdict === 'AC' ? 3 : undefined }), false);

                if (refRunRow) {
                    runDtoChecks.count++;
                    if (!Object.hasOwn(runOwnerDto.designPatternPreview?.phases || {}, 'phaseC')) runDtoChecks.omitsPhaseC++;
                    if (!Object.hasOwn(runOwnerDto.designPatternPreview?.behavioralSummary || {}, 'extensionPointsVerified')) runDtoChecks.omitsExtensionPoints++;
                    if (!Object.hasOwn(runOwnerDto, 'stars')) runDtoChecks.ownerOmitsStars++;
                    if (!Object.hasOwn(runListDto, 'designPatternPreview')) runDtoChecks.listOmitsPreview++;

                }
                submitDtoChecks.count++;
                const subPhaseC = subOwnerDto.designPatternPreview?.phases?.phaseC;
                if (subPhaseC && Object.keys(subPhaseC).every((k) => ['passed', 'passedCount', 'totalCount', 'reasonCode'].includes(k))) submitDtoChecks.phaseCAllowedKeysOnly++;
                if (subOwnerDto.stars === 3) submitDtoChecks.starsOnAC++;
                if (!Object.hasOwn(subNonOwnerDto, 'designPatternPreview')) submitDtoChecks.nonOwnerOmitsPreview++;
                if (subPhaseC && !Object.hasOwn(subPhaseC, 'harness')) submitDtoChecks.phaseCHarnessAbsent++;

                // Check forbidden-key presence across public previews and DTOs.
                const publicTargets = [pubSpec, pubProblem, rawRun ? rawRun.designPatternPreview : null, rawSub.designPatternPreview, runOwnerDto, runListDto, subOwnerDto, subNonOwnerDto, runningDto].filter(Boolean);
                forbiddenKeyHits += countForbiddenKeyHits(publicTargets);

                // Hidden-only harness sentinels: verify against run preview, submit preview and public DTOs (NOT public spec where publicSpec phaseC title may share words — sentinels already filtered against public spec).
                const hs = sentinelsInfo[rt].sentinels;
                harnessSentinelsTotal += hs.length;
                harnessSentinelsLeaks += countSentinelHits(hs, [rawRun ? rawRun.designPatternPreview : null, rawSub.designPatternPreview, runOwnerDto, subOwnerDto, subNonOwnerDto].filter(Boolean));

                // Hidden-input non-zero key-value canaries: must never appear in any public preview or public spec DTO.
                hiddenInputPairCanariesTotal += inputPairCanaries.length;
                hiddenInputPairLeaks += countSentinelHits(inputPairCanaries, [pubSpec, pubProblem, rawRun ? rawRun.designPatternPreview : null, rawSub.designPatternPreview, runOwnerDto, subOwnerDto].filter(Boolean));

                let submitAsRunErrorCode = null;
                try {
                    contracts.sanitizeDesignPatternPreview(rawSub.designPatternPreview, 'run');
                } catch (err) {
                    submitAsRunErrorCode = err.code || null;
                }

                // Starter structural patternViolations cross-check via clean feedback-states.mjs.
                const stRow = rowsOf('starterStructural').find(({ job }) => job.slug === e.slug && job.runtimeId === rt);
                const starterDto = domain.publicRecord(publicRecordDto(e.problemId, rt, { purpose: 'submit', lifecycle: 'finished', verdict: stRow.s.verdict, reasonCode: stRow.s.reasonCode, preview: stRow.r.designPatternPreview }), true);
                const violations = patternViolations(starterDto);
                patternViolationsStarterChecked++;
                if (violations.length === stRow.s.failedStructuralRuleIds.length
                    && violations.every((v) => stRow.s.failedStructuralRuleIds.includes(v.ruleId))) patternViolationsStarterMismatch += 0;
                else patternViolationsStarterMismatch++;

                // Real verdictState codes on DTOs for lifecycle cross-check.
                const vStateAcRun = runOwnerDto ? verdictState(runOwnerDto) : null;
                const vStateStarter = verdictState(starterDto);
                const ceRow = rowsOf('compileError').find(({ job }) => job.slug === e.slug && job.runtimeId === rt);
                const ceDto = domain.publicRecord(publicRecordDto(e.problemId, rt, { purpose: 'submit', lifecycle: 'finished', verdict: ceRow.s.verdict, reasonCode: ceRow.s.reasonCode, preview: ceRow.r.designPatternPreview }), true);
                const vStateCe = verdictState(ceDto);

                previewPerCell.set(`${e.slug}|${rt}`, {
                    publicSpecClean: !Object.hasOwn(pubSpec.phases.phaseC || {}, 'harness')
                        && !Object.hasOwn(pubSpec.phases.phaseC || {}, 'source')
                        && !Object.hasOwn(pubSpec.phases.phaseC || {}, 'code')
                        && !Object.hasOwn(pubSpec, 'ocpProbeHarnesses'),
                    publicSpecPhaseCFields: Object.keys(pubSpec.phases.phaseC || {}).sort(),
                    referenceRunMeasured: Boolean(refRun),
                    runPreviewOmitsPhaseC: refRun ? (!refRun.hasPhaseCInPreview && !refRun.extensionPointsVerifiedPresent) : null,
                    submitPreviewHasPhaseC: refSub.hasPhaseCInPreview,
                    submitAsRunErrorCode,
                    publicSpecHasEditorialUnconditionally: Boolean(pubProblem.editorial && pubProblem.editorial.vi),
                    publicSpecHasPatternNameFieldInProductionProjection: Object.hasOwn(pubSpec, 'patternName') && typeof pubSpec.patternName === 'string',
                    hiddenHarnessSentinelCount: hs.length,
                    hiddenInputPairCanaryCount: inputPairCanaries.length,
                    forbiddenKeyHitsInCell: 0, // aggregated in totals above; per-cell exact below
                    runDto: refRunRow ? {
                        ownerHasPreview: Object.hasOwn(runOwnerDto, 'designPatternPreview'),
                        ownerHasStars: Object.hasOwn(runOwnerDto, 'stars'),
                        listHasPreview: Object.hasOwn(runListDto, 'designPatternPreview'),
                        verdictStateCode: vStateAcRun.code,
                        verdictStateStars: vStateAcRun.stars,
                    } : { measured: false },
                    submitDto: {
                        ownerHasPreview: Object.hasOwn(subOwnerDto, 'designPatternPreview'),
                        ownerStars: subOwnerDto.stars ?? null,
                        nonOwnerHasPreview: Object.hasOwn(subNonOwnerDto, 'designPatternPreview'),
                        nonOwnerStars: subNonOwnerDto.stars ?? null,
                        phaseCFields: subPhaseC ? Object.keys(subPhaseC).sort() : [],
                    },
                    patternViolationsOnStarterCount: violations.length,
                    starterFailedRuleCount: stRow.s.failedStructuralRuleIds.length,
                    starterVerdictStateCode: vStateStarter.code,
                    compileErrorVerdictStateCode: vStateCe.code,
                    compileErrorVerdictStateStars: vStateCe.stars,
                });
            }
        }

        // Fix per-cell forbiddenKeyHits exact count for cell-specific targets.
        for (const e of entries) {
            for (const rt of RUNTIME_IDS) {
                const cell = previewPerCell.get(`${e.slug}|${rt}`);
                const pubSpec = domain.publicDesignPatternSpec(e.manifest.designPattern);
                const pubProblem = domain.publicProblem({ manifest: e.manifest }, { docId: String(e.problemId) }, {});
                const refRunRow2 = rowsOf('refRun').find(({ job }) => job.slug === e.slug && job.runtimeId === rt);
                const refRun = refRunRow2 ? refRunRow2.r : null;
                const refSub = rowsOf('refSubmit').find(({ job }) => job.slug === e.slug && job.runtimeId === rt).r;
                const subDto = domain.publicRecord(publicRecordDto(e.problemId, rt, { purpose: 'submit', lifecycle: 'finished', verdict: refSub.verdict, reasonCode: refSub.reasonCode, preview: refSub.designPatternPreview, stars: 3 }), true);
                cell.forbiddenKeyHitsInCell = countForbiddenKeyHits([pubSpec, pubProblem, refRun ? refRun.designPatternPreview : null, refSub.designPatternPreview, subDto].filter(Boolean));
            }
        }

        // ── 3. Hint tiers, star caps & unlock criteria from real clean domain modules ──
        const gameDtoText = readFileSync(join(rootDir, 'apps/api/src/contexts/game/dto/game-dto.ts'), 'utf8');
        const gameDtoTiersMatch = gameDtoText.match(/HINT_TIERS[^=]*=\s*(\[[^\]]+\])/);
        const gameDtoHintTiers = gameDtoTiersMatch ? JSON.parse(gameDtoTiersMatch[1].replace(/'/g, '"')) : [];
        const solutionCap = progression.solutionHintStarCapOf(campaign);

        const hintStarCapEvidence = {
            hintPanelHINT_TIERS: [...HINT_TIERS],
            gameDtoHINT_TIERS: gameDtoHintTiers,
            progressionSolutionHintTier: progression.SOLUTION_HINT_TIER,
            solutionHintStarCapFromCampaign: solutionCap,
            tiersAllAgree: JSON.stringify(HINT_TIERS) === JSON.stringify(gameDtoHintTiers),
            retainBestStarsAndStarsSummaryOnSolutionHint: (() => {
                const retained = retainBestStars({}, { 62: 3, '62:hints': ['solution'] });
                const summary = starsSummary(retained);
                const retainedNoCap = retainBestStars({}, { 62: 3, '62:hints': ['nudge', 'diagram'] });
                const summaryNoCap = starsSummary(retainedNoCap);
                const retainedAfterLowerSubmit = retainBestStars({ 62: 3, '62:hints': [] }, { 62: 1 });
                return {
                    engine3WithSolutionRawTotalRetained: summary.total,
                    engine3WithSolutionEffectiveTotal: summary.effectiveTotal,
                    engine3WithNudgeDiagramEffectiveTotal: summaryNoCap.effectiveTotal,
                    lowerLaterResultIgnoredCount: retainedAfterLowerSubmit.ignored.length,
                    retainedBestAfterLowerSubmit: retainedAfterLowerSubmit.levels['62'],
                };
            })(),
            progressionEffectiveStarsSamples: {
                engine3NoHint: progression.effectiveStarsFor(campaign, 3, []),
                engine3Nudge: progression.effectiveStarsFor(campaign, 3, ['nudge']),
                engine3Diagram: progression.effectiveStarsFor(campaign, 3, ['diagram']),
                engine3Solution: progression.effectiveStarsFor(campaign, 3, ['solution']),
            },
            unlockCriteriaSamples: (() => {
                const summarizeUnlock = (lv) => {
                    const c = unlockCriteria({ ...lv, campaign }, { campaign, bestStarsByLevel: {}, previouslyUnlocked: [] });
                    return c === null
                        ? { returnedNull: true, locked: false, earnedStars: null, possibleStars: null, requiredStars: null, missingStars: null }
                        : { returnedNull: false, locked: Boolean(c.locked), earnedStars: c.earnedStars, possibleStars: c.possibleStars, requiredStars: c.requiredStars, missingStars: c.missingStars };
                };
                const lv53 = campaign.levels.find((l) => String(l.levelId) === '53');
                const lv62 = campaign.levels.find((l) => String(l.levelId) === '62');
                const c53 = summarizeUnlock(lv53);
                const c62 = summarizeUnlock(lv62);
                const expectedRequired53 = c53.possibleStars !== null ? Math.ceil(c53.possibleStars * 0.7) : null;
                return {
                    level53: c53,
                    level62: c62,
                    level53RequiredMatchesCeil70Percent: expectedRequired53 === null || c53.requiredStars === expectedRequired53,
                    noteVi: 'unlockCriteria tính gateWorlds cùng pillar trước world của level và chỉ trả object khi world chưa mở và earned < required; null khi world đã mở, đứng đầu campaign hoặc không có gateWorlds cùng pillar.',
                };
            })(),
        };

        // ── 4. Per-screen profiles (15 screens) ──
        const screenProfiles = entries.map((e) => {
            const spec = e.manifest.designPattern;
            const publicSpec = domain.publicDesignPatternSpec(spec);
            const publicProblemBase = domain.publicProblem({ manifest: e.manifest }, { docId: String(e.problemId) }, {});
            const hintProblem = sanitizePublicSpecForHintProblem(e.manifest, publicSpec, publicProblemBase);
            const hintBodies = buildHintContent(hintProblem, 'vi');
            const hintTiers = [...HINT_TIERS];

            const byRt = {};
            for (const rt of RUNTIME_IDS) {
                const cell = previewPerCell.get(`${e.slug}|${rt}`);
                const refSub = rowsOf('refSubmit').find(({ job }) => job.slug === e.slug && job.runtimeId === rt).s;
                const refRunRow = rowsOf('refRun').find(({ job }) => job.slug === e.slug && job.runtimeId === rt);
                const refRun = refRunRow ? refRunRow.s : null;
                const free = rowsOf('freeRename').find(({ job }) => job.slug === e.slug && job.runtimeId === rt);
                const wd = rowsOf('wrongDelegationArg').find(({ job }) => job.slug === e.slug && job.runtimeId === rt);
                const ce = rowsOf('compileError').find(({ job }) => job.slug === e.slug && job.runtimeId === rt).s;
                const starter = rowsOf('starterStructural').find(({ job }) => job.slug === e.slug && job.runtimeId === rt).s;
                const contract = rowsOf('contractRename').find(({ job }) => job.slug === e.slug && job.runtimeId === rt);
                const retained = retainBestStars({}, { [e.levelId]: 3, [`${e.levelId}:hints`]: ['solution'] });
                const retainedNudgeDiagram = retainBestStars({}, { [e.levelId]: 3, [`${e.levelId}:hints`]: ['nudge', 'diagram'] });

                byRt[rt] = {
                    referenceSubmit: {
                        verdict: refSub.verdict,
                        reasonCode: refSub.reasonCode,
                        passed: refSub.passed,
                        total: refSub.total,
                        phases: phaseCodesSummary(refSub),
                        hasExtensionPointsVerified: refSub.extensionPointsVerifiedPresent,
                    },
                    referenceRun: refRun ? {
                        measured: true,
                        verdict: refRun.verdict,
                        reasonCode: refRun.reasonCode,
                        passed: refRun.passed,
                        total: refRun.total,
                        phases: phaseCodesSummary(refRun),
                        hasPhaseC: refRun.hasPhaseCInPreview,
                        hasExtensionPointsVerified: refRun.extensionPointsVerifiedPresent,
                    } : { measured: false, scopeNote: 'purpose:run measured on 4 representative screens (REPRESENTATIVE_RUN_SLUGS) x 4 runtimes = 16 runs' },
                    freeRename: {
                        verdict: free.s.verdict,
                        reasonCode: free.s.reasonCode,
                        renamedCount: free.job.extra.renamedCount,
                        structuralPassedBeforeCompile: free.job.extra.freeStruct,
                    },
                    contractTypeRename: {
                        verdict: contract.s.verdict,
                        reasonCode: contract.s.reasonCode,
                        phaseAReasonCode: contract.s.phases.phaseA?.reasonCode || null,
                        failedStructuralRuleIds: contract.job.extra.failedRuleIds,
                        staticStructuralPassed: contract.job.extra.structuralPassed,
                        targetType: contract.job.extra.targetType,
                    },
                    wrongDelegation: {
                        verdict: wd.s.verdict,
                        reasonCode: wd.s.reasonCode,
                        structuralPassed: wd.job.extra.structuralPassed,
                        failedStructuralRuleIds: wd.s.failedStructuralRuleIds,
                        phases: phaseCodesSummary(wd.s),
                        extensionPointsVerifiedPresent: wd.s.extensionPointsVerifiedPresent,
                    },
                    compileError: {
                        verdict: ce.verdict,
                        reasonCode: ce.reasonCode,
                        passed: ce.passed,
                        total: ce.total,
                        structuralChecksAllPassed: ce.structuralChecksPassed === ce.structuralChecksTotal,
                        phases: phaseCodesSummary(ce),
                        extensionPointsVerifiedPresent: ce.extensionPointsVerifiedPresent,
                        verdictStateCode: cell.compileErrorVerdictStateCode,
                    },
                    starterStructural: {
                        verdict: starter.verdict,
                        reasonCode: starter.reasonCode,
                        failedStructuralRuleIds: starter.failedStructuralRuleIds,
                        phases: phaseCodesSummary(starter),
                        extensionPointsVerifiedPresent: starter.extensionPointsVerifiedPresent,
                        patternViolationsCount: cell.patternViolationsOnStarterCount,
                        verdictStateCode: cell.starterVerdictStateCode,
                    },
                    starCapAtLevel: {
                        engine3SolutionHintEffectiveStars: starsSummary(retained).effectiveTotal,
                        engine3NudgeDiagramEffectiveStars: starsSummary(retainedNudgeDiagram).effectiveTotal,
                    },
                };
            }

            const firstRt = RUNTIME_IDS[0];
            const freeAcCount = RUNTIME_IDS.filter((rt) => byRt[rt].freeRename.verdict === 'AC').length;
            const wdWaCount = RUNTIME_IDS.filter((rt) => byRt[rt].wrongDelegation.verdict === 'WA' && byRt[rt].wrongDelegation.reasonCode === 'FUNCTIONAL_PARITY_FAILED').length;
            const ceCount = RUNTIME_IDS.filter((rt) => byRt[rt].compileError.verdict === 'CE' && byRt[rt].compileError.reasonCode === 'COMPILE_ERROR').length;
            const refSubAc = RUNTIME_IDS.filter((rt) => byRt[rt].referenceSubmit.verdict === 'AC').length;
            const refRunAc = RUNTIME_IDS.filter((rt) => byRt[rt].referenceRun.measured && byRt[rt].referenceRun.verdict === 'AC').length;

            const lifecycleCases = {
                fresh: {
                    basis: 'model-and-publicRecord-pre-run-projection',
                    draftEqualsStarterTemplateInHarness: true,
                    starterSourceSha256ByRuntime: Object.fromEntries(RUNTIME_IDS.map((rt) => [rt, sha256Hex(e.manifest.starterCode[rt])])),
                    runningOrPreRunRecordVerdictNull: true,
                    runningRecordHasPreview: false,
                    verdictStateBeforeVerdictCode: 'unknown',
                },
                'draft-resume': {
                    basis: 'pure-hydrate-model-all-4-runtime-scopes + Chromium-harness-reload-for-strategy-screen (see item0.domVerification label)',
                    modelRestoredExactDraftStepHintOn4RuntimeScopes: true,
                    productionLevelViewDraftResumeNative: 'NOT_IMPLEMENTED_FOR_PATTERN_DRAFTS_IN_MEMORY_MAP_ONLY',
                    findingId: levelViewAudit.findingId,
                    persistsOnHarness: ['draftText', 'stepId', 'hintTiers', 'justificationDraft (partial)', 'selectedOptionId', 'selectedForceTag', 'justificationAccepted', 'patternNameVisible only if already accepted'],
                    notPersistedOnHarness: ['runInFlight (always false after reload)', 'last verdict/preview (re-run required)', 'patternName string in localStorage meta'],
                },
                'run-pending': {
                    basis: 'publicRecord lifecycle=running + feedback-states.mjs verdictState on clean HEAD',
                    verdict: null,
                    reasonCode: null,
                    hasDesignPatternPreview: false,
                    feedbackStateCode: 'running',
                    feedbackStateKind: 'pending',
                    measuredOnDtoCount: 1,
                },
                'compile-error': {
                    basis: 'real-executor-submit-on-4-runtimes',
                    crossRuntimeCountCeOutOf4: ceCount,
                    byRuntime: Object.fromEntries(RUNTIME_IDS.map((rt) => [rt, {
                        verdict: byRt[rt].compileError.verdict,
                        reasonCode: byRt[rt].compileError.reasonCode,
                        structuralChecksAllPassed: byRt[rt].compileError.structuralChecksAllPassed,
                        phaseReasonCodes: Object.fromEntries(Object.entries(byRt[rt].compileError.phases).map(([k, p]) => [k, p.reasonCode])),
                        extensionPointsVerifiedPresent: byRt[rt].compileError.extensionPointsVerifiedPresent,
                        verdictStateCode: byRt[rt].compileError.verdictStateCode,
                    }])),
                },
                'phase-A-fail-short-circuit': {
                    basis: 'real-executor-wrong-delegation-submit-on-4-runtimes (HEAD includes 7e41e52 short-circuit)',
                    crossRuntimeCountWaShortCircuitedOutOf4: wdWaCount,
                    byRuntime: Object.fromEntries(RUNTIME_IDS.map((rt) => [rt, {
                        verdict: byRt[rt].wrongDelegation.verdict,
                        reasonCode: byRt[rt].wrongDelegation.reasonCode,
                        structuralPassed: byRt[rt].wrongDelegation.structuralPassed,
                        phaseAPassed: byRt[rt].wrongDelegation.phases.phaseA?.passed ?? null,
                        phaseAPassedCount: byRt[rt].wrongDelegation.phases.phaseA?.passedCount ?? null,
                        phaseBReasonCode: byRt[rt].wrongDelegation.phases.phaseB?.reasonCode ?? null,
                        phaseCReasonCode: byRt[rt].wrongDelegation.phases.phaseC?.reasonCode ?? null,
                        extensionPointsVerifiedPresent: byRt[rt].wrongDelegation.extensionPointsVerifiedPresent,
                    }])),
                },
                'structural-fail': {
                    basis: 'real-executor-starter-code-submit-on-4-runtimes (no compile invoked)',
                    crossRuntimeCountWaSkippedStructuralOutOf4: RUNTIME_IDS.filter((rt) => byRt[rt].starterStructural.verdict === 'WA' && byRt[rt].starterStructural.phases.phaseA?.reasonCode === 'SKIPPED_STRUCTURAL_FAIL').length,
                    byRuntime: Object.fromEntries(RUNTIME_IDS.map((rt) => [rt, {
                        verdict: byRt[rt].starterStructural.verdict,
                        reasonCode: byRt[rt].starterStructural.reasonCode,
                        failedStructuralRuleIds: byRt[rt].starterStructural.failedStructuralRuleIds,
                        phaseReasonCodes: Object.fromEntries(Object.entries(byRt[rt].starterStructural.phases).map(([k, p]) => [k, p.reasonCode])),
                        patternViolationsCount: byRt[rt].starterStructural.patternViolationsCount,
                    }])),
                },
                AC: {
                    basis: 'real-executor-reference-submit-and-run-on-4-runtimes',
                    crossRuntimeSubmitAcOutOf4: refSubAc,
                    crossRuntimeRunAcOutOf4MeasuredRepresentativeScreensOnly: REPRESENTATIVE_RUN_SLUGS.includes(e.slug) ? refRunAc : null,
                    submitByRuntime: Object.fromEntries(RUNTIME_IDS.map((rt) => [rt, {
                        verdict: byRt[rt].referenceSubmit.verdict,
                        reasonCode: byRt[rt].referenceSubmit.reasonCode,
                        phaseA: byRt[rt].referenceSubmit.phases.phaseA,
                        phaseB: byRt[rt].referenceSubmit.phases.phaseB,
                        phaseC: byRt[rt].referenceSubmit.phases.phaseC,
                    }])),
                    runByRuntime: Object.fromEntries(RUNTIME_IDS.map((rt) => [rt, byRt[rt].referenceRun.measured ? {
                        verdict: byRt[rt].referenceRun.verdict,
                        reasonCode: byRt[rt].referenceRun.reasonCode,
                        hasPhaseC: byRt[rt].referenceRun.hasPhaseC,
                        hasExtensionPointsVerified: byRt[rt].referenceRun.hasExtensionPointsVerified,
                    } : { measured: false }])),
                },
            };

            const sentinelSumHarness = RUNTIME_IDS.reduce((acc, rt) => acc + previewPerCell.get(`${e.slug}|${rt}`).hiddenHarnessSentinelCount, 0);
            const sentinelSumPairs = RUNTIME_IDS.reduce((acc, rt) => acc + previewPerCell.get(`${e.slug}|${rt}`).hiddenInputPairCanaryCount, 0);
            const forbiddenSum = RUNTIME_IDS.reduce((acc, rt) => acc + previewPerCell.get(`${e.slug}|${rt}`).forbiddenKeyHitsInCell, 0);
            const effectiveStarSamples = byRt[firstRt].starCapAtLevel;

            const feedbackAccess = {
                preRun: {
                    publicSpecPhaseCFields: previewPerCell.get(`${e.slug}|${firstRt}`).publicSpecPhaseCFields,
                    publicSpecCleanHarnessFieldsAbsent: previewPerCell.get(`${e.slug}|${firstRt}`).publicSpecClean,
                    publicProblemEditorialVisiblePreRunUnconditionally: previewPerCell.get(`${e.slug}|${firstRt}`).publicSpecHasEditorialUnconditionally,
                    productionProjectionExposesPatternNameInPublicSpec: previewPerCell.get(`${e.slug}|${firstRt}`).publicSpecHasPatternNameFieldInProductionProjection,
                    noteVi: 'publicDesignPatternSpec/publicProblem trong production vẫn đưa patternName và editorial công khai ngay; gate giải thích trước tên mẫu là domain model mới curriculum-exploration.mjs chạy trên focused harness, không phải thay đổi projection.cjs.',
                    previewAttachedBeforeFinishedRecord: false,
                },
                postRun: {
                    measuredOnThisScreen: REPRESENTATIVE_RUN_SLUGS.includes(e.slug),
                    runOwnerDtoOmitsPhaseCAll4Runtimes: REPRESENTATIVE_RUN_SLUGS.includes(e.slug) ? RUNTIME_IDS.every((rt) => !byRt[rt].referenceRun.hasPhaseC) : null,
                    runOwnerDtoOmitsExtensionPointsVerifiedAll4Runtimes: REPRESENTATIVE_RUN_SLUGS.includes(e.slug) ? RUNTIME_IDS.every((rt) => !byRt[rt].referenceRun.hasExtensionPointsVerified) : null,
                    runOwnerDtoHasNoStarsAll4Runtimes: RUNTIME_IDS.every((rt) => !previewPerCell.get(`${e.slug}|${rt}`).runDto.ownerHasStars),
                    runListOrHistoryOmitsPreviewAll4Runtimes: RUNTIME_IDS.every((rt) => previewPerCell.get(`${e.slug}|${rt}`).runDto.listHasPreview !== true),
                    submitPreviewRejectedByRunSanitizerWithCode: previewPerCell.get(`${e.slug}|${firstRt}`).submitAsRunErrorCode,
                },
                postSubmit: {
                    ownerDtoHasPreviewAll4Runtimes: RUNTIME_IDS.every((rt) => previewPerCell.get(`${e.slug}|${rt}`).submitDto.ownerHasPreview),
                    phaseCFieldsAreSummaryOnlyAll4Runtimes: RUNTIME_IDS.every((rt) => previewPerCell.get(`${e.slug}|${rt}`).submitDto.phaseCFields.every((k) => ['passed', 'passedCount', 'totalCount', 'reasonCode'].includes(k))),
                    nonOwnerListDtoOmitsPreviewAll4Runtimes: RUNTIME_IDS.every((rt) => !previewPerCell.get(`${e.slug}|${rt}`).submitDto.nonOwnerHasPreview),
                    starsOnAcOwnerDto: previewPerCell.get(`${e.slug}|${firstRt}`).submitDto.ownerStars,
                    starsOnAcNonOwnerDto: previewPerCell.get(`${e.slug}|${firstRt}`).submitDto.nonOwnerStars,
                },
                hiddenCanaryGuard: {
                    hiddenOnlyHarnessSentinelsChecked: sentinelSumHarness,
                    hiddenOnlyNonZeroInputPairCanariesChecked: sentinelSumPairs,
                    forbiddenPreviewKeyOccurrences: forbiddenSum,
                    starCapAtEngine3WithSolutionHint: effectiveStarSamples.engine3SolutionHintEffectiveStars,
                    starCapAtEngine3WithNudgeDiagram: effectiveStarSamples.engine3NudgeDiagramEffectiveStars,
                    solutionHintStarCapRule: hintStarCapEvidence.solutionHintStarCapFromCampaign,
                },
            };

            const realGradingResult = {
                crossRuntimeSummary: {
                    referenceSubmit: { cells: 4, ac: refSubAc, verdicts: countBy(RUNTIME_IDS.map((rt) => byRt[rt].referenceSubmit), (x) => x.verdict), reasonCodes: countBy(RUNTIME_IDS.map((rt) => byRt[rt].referenceSubmit), (x) => x.reasonCode) },
                    referenceRun: { measuredOnThisScreen: REPRESENTATIVE_RUN_SLUGS.includes(e.slug), cellsMeasured: REPRESENTATIVE_RUN_SLUGS.includes(e.slug) ? 4 : 0, ac: refRunAc, omitsPhaseCAndExtensionPoints: RUNTIME_IDS.filter((rt) => byRt[rt].referenceRun.measured && !byRt[rt].referenceRun.hasPhaseC && !byRt[rt].referenceRun.hasExtensionPointsVerified).length },
                    representativeWaWrongDelegation: { cells: 4, wa: wdWaCount, functionalParityFailed: wdWaCount },
                    representativeCe: { cells: 4, ce: ceCount, compileErrorReasonCode: ceCount },
                    starterStructural: { cells: 4, wa: RUNTIME_IDS.filter((rt) => byRt[rt].starterStructural.verdict === 'WA').length },
                    freeIdentifierRename: { cells: 4, ac: freeAcCount },
                    contractTypeRename: { cells: 4, structuralBlockedWa: RUNTIME_IDS.filter((rt) => byRt[rt].contractTypeRename.verdict === 'WA' && byRt[rt].contractTypeRename.phaseAReasonCode === 'SKIPPED_STRUCTURAL_FAIL').length },
                },
                byRuntime: byRt,
            };

            return {
                index: e.index,
                problemId: e.problemId,
                levelId: e.levelId,
                revisionId: e.revisionId,
                slug: e.slug,
                worldId: e.worldId,
                isBoss: e.isBoss,
                patternId: spec.patternId,
                patternFamily: spec.patternFamily,
                patternName: spec.patternName,
                manifestHasHintsKey: Object.hasOwn(e.raw, 'hints'),
                hintTiers,
                hintTierDetails: Object.fromEntries(hintTiers.map((tier) => [tier, {
                    derivedMarkdownCharsVi: hintBodies[tier].length,
                    nonEmptyDerivedContent: hintBodies[tier].trim().length > 0,
                    derivationSource: tier === 'nudge'
                        ? 'buildHintContent nudge: public statement summary + non-hidden phase titles (no patternName field needed, no phaseC harness)'
                        : tier === 'diagram'
                            ? 'buildHintContent diagram: non-hidden phase titles/descriptions + sequence steps + structural rule IDs (no phaseC harness)'
                            : 'buildHintContent solution: public manifest editorial text (editorial is already public unconditionally in publicProblem)',
                    starCapApplied: tier === 'solution' ? solutionCap : null,
                }])),
                lifecycleCases,
                feedbackAccess,
                realGradingResult,
            };
        });

        // ── 5. Aggregate item 0 summary from measured rows ──
        const freeRows = rowsOf('freeRename');
        const contractRows = rowsOf('contractRename');
        const wdArgRows = rowsOf('wrongDelegationArg');
        const ceRows = rowsOf('compileError');

        const freeSummary = {
            total: freeRows.length,
            ac: freeRows.filter(({ s }) => s.verdict === 'AC').length,
            acAllPhasesPassed: freeRows.filter(({ s }) => s.verdict === 'AC' && s.phases.phaseA?.passed && s.phases.phaseB?.passed && s.phases.phaseC?.passed).length,
            structuralBlocked: freeRows.filter(({ s }) => s.phases.phaseA?.reasonCode === 'SKIPPED_STRUCTURAL_FAIL').length,
            casesWithActualRenames: freeRows.filter(({ job }) => job.extra.renamedCount > 0).length,
            minRenamedCount: Math.min(...freeRows.map(({ job }) => job.extra.renamedCount)),
            maxRenamedCount: Math.max(...freeRows.map(({ job }) => job.extra.renamedCount)),
            byRuntime: byRuntimeStats('freeRename', (s) => s.verdict === 'AC'),
        };

        const contractRuleIds = [...new Set(contractRows.flatMap(({ job }) => job.extra.failedRuleIds))].sort();
        const contractSummary = {
            total: contractRows.length,
            structuralBlocked: contractRows.filter(({ s }) => s.verdict === 'WA' && s.phases.phaseA?.reasonCode === 'SKIPPED_STRUCTURAL_FAIL' && s.phases.phaseB?.reasonCode === 'SKIPPED_STRUCTURAL_FAIL' && s.phases.phaseC?.reasonCode === 'SKIPPED_STRUCTURAL_FAIL').length,
            ac: contractRows.filter(({ s }) => s.verdict === 'AC').length,
            reasonCodes: countBy(contractRows, ({ s }) => s.reasonCode),
            failedRuleIdsDistribution: countBy(contractRows, ({ job }) => job.extra.failedRuleIds.join(',')),
            distinctFailedRuleIds: contractRuleIds,
            byRuntime: byRuntimeStats('contractRename', (s) => s.verdict === 'WA' && s.phases.phaseA?.reasonCode === 'SKIPPED_STRUCTURAL_FAIL'),
            explanationVi: 'Tên lớp abstract/interface của require_declarations (abstractOrInterface[0]) là tên hợp đồng ghim trong manifest; đổi tên hợp đồng bị checkRequireDeclarations chặn trước biên dịch với MISSING_REQUIRED_DECLARATION và mọi pha SKIPPED_STRUCTURAL_FAIL trên 60/60 ô (không phải CE). Đổi tên free field/type không ghim thì giữ đúng trách nhiệm và AC 60/60.',
        };

        const wdArgSummary = {
            total: wdArgRows.length,
            behavioralWa: wdArgRows.filter(({ s }) => s.verdict === 'WA' && s.reasonCode === 'FUNCTIONAL_PARITY_FAILED' && s.failedStructuralRuleIds.length === 0).length,
            structuralBlocked: wdArgRows.filter(({ s }) => s.phases.phaseA?.reasonCode === 'SKIPPED_STRUCTURAL_FAIL').length,
            ce: wdArgRows.filter(({ s }) => s.verdict === 'CE').length,
            phaseAShortCircuitObserved: wdArgRows.filter(({ s }) => s.phases.phaseA?.passed === false && s.phases.phaseB?.reasonCode === 'SKIPPED_PHASE_A_FAILED' && s.phases.phaseC?.reasonCode === 'SKIPPED_PHASE_A_FAILED' && !s.extensionPointsVerifiedPresent).length,
            byRuntime: byRuntimeStats('wrongDelegationArg', (s) => s.verdict === 'WA' && s.reasonCode === 'FUNCTIONAL_PARITY_FAILED' && s.phases.phaseB?.reasonCode === 'SKIPPED_PHASE_A_FAILED' && s.phases.phaseC?.reasonCode === 'SKIPPED_PHASE_A_FAILED'),
        };

        const summarizeStructuralVariant = (group, expectedRuleId, expectedReason) => {
            const rows = rowsOf(group);
            return {
                total: rows.length,
                structuralBlockedWithSingleExpectedRule: rows.filter(({ s }) => s.verdict === 'WA' && s.reasonCode === expectedReason && JSON.stringify(s.failedStructuralRuleIds) === JSON.stringify([expectedRuleId]) && s.phases.phaseA?.reasonCode === 'SKIPPED_STRUCTURAL_FAIL' && s.phases.phaseB?.reasonCode === 'SKIPPED_STRUCTURAL_FAIL' && s.phases.phaseC?.reasonCode === 'SKIPPED_STRUCTURAL_FAIL').length,
                staticAnalyzerPassedCount: rows.filter(({ job }) => job.extra.structuralStatic.passed).length,
                staticAnalyzerFailedExactRuleCount: rows.filter(({ job }) => !job.extra.structuralStatic.passed && job.extra.structuralStatic.reasonCode === expectedReason && job.extra.structuralStatic.checks.filter((c) => !c.passed).length === 1 && job.extra.structuralStatic.checks.find((c) => !c.passed).ruleId === expectedRuleId).length,
                expectedRuleId,
                expectedReasonCode: expectedReason,
                perRuntime: rows.map(({ job, s }) => ({ runtimeId: job.runtimeId, verdict: s.verdict, reasonCode: s.reasonCode, failedStructuralRuleIds: s.failedStructuralRuleIds, phaseReasonCodes: Object.fromEntries(Object.entries(s.phases).map(([k, p]) => [k, p.reasonCode])) })),
            };
        };

        const wdInlineSummary = summarizeStructuralVariant('missingPolymorphicCall', 'pricer-delegates-to-strategy', 'MISSING_COMPOSITION_DELEGATION');
        const wdBypassSummary = summarizeStructuralVariant('bypassToConcrete', 'pricer-decoupled-from-concrete-strategies', 'TIGHT_CONCRETE_COUPLING');

        const ceSummary = {
            submitTotal: ceRows.length,
            ce: ceRows.filter(({ s }) => s.verdict === 'CE').length,
            reasonCodes: countBy(ceRows, ({ s }) => s.reasonCode),
            allPhaseABCSkippedCompileError: ceRows.filter(({ s }) => s.phases.phaseA?.reasonCode === 'SKIPPED_COMPILE_ERROR' && s.phases.phaseB?.reasonCode === 'SKIPPED_COMPILE_ERROR' && s.phases.phaseC?.reasonCode === 'SKIPPED_COMPILE_ERROR' && s.phases.phaseA?.passed === false && s.phases.phaseB?.passed === false && s.phases.phaseC?.passed === false).length,
            extensionPointsVerifiedOmittedCount: ceRows.filter(({ s }) => !s.extensionPointsVerifiedPresent).length,
            structuralChecksAllPassedBeforeCompileCount: ceRows.filter(({ s }) => s.structuralChecksTotal > 0 && s.structuralChecksPassed === s.structuralChecksTotal).length,
            passedValuesObserved: [...new Set(ceRows.map(({ s }) => s.passed))].sort(),
            byRuntime: byRuntimeStats('compileError', (s) => s.verdict === 'CE' && s.reasonCode === 'COMPILE_ERROR'),
            runPurposeProbe: (() => {
                const rRows = rowsOf('compileErrorRun');
                return {
                    total: rRows.length,
                    ce: rRows.filter(({ s }) => s.verdict === 'CE').length,
                    phaseCOmittedCount: rRows.filter(({ s }) => !s.hasPhaseCInPreview).length,
                    phaseABSkippedCompileErrorCount: rRows.filter(({ s }) => s.phases.phaseA?.reasonCode === 'SKIPPED_COMPILE_ERROR' && s.phases.phaseB?.reasonCode === 'SKIPPED_COMPILE_ERROR').length,
                    extensionPointsVerifiedOmittedCount: rRows.filter(({ s }) => !s.extensionPointsVerifiedPresent).length,
                };
            })(),
        };

        const wdArgRunRows = rowsOf('wrongDelegationArgRun');
        const wrongDelegationRunProbe = {
            total: wdArgRunRows.length,
            wa: wdArgRunRows.filter(({ s }) => s.verdict === 'WA').length,
            onlyPhaseAAndBInPreviewCount: wdArgRunRows.filter(({ s }) => !s.hasPhaseCInPreview && s.phases.phaseA && s.phases.phaseB).length,
            phaseAFailedAndPhaseBSkippedPhaseAFailedCount: wdArgRunRows.filter(({ s }) => s.phases.phaseA?.passed === false && s.phases.phaseB?.reasonCode === 'SKIPPED_PHASE_A_FAILED').length,
            extensionPointsVerifiedAbsentCount: wdArgRunRows.filter(({ s }) => !s.extensionPointsVerifiedPresent).length,
            publicSummaryConsistentWithExecutedPhasesCount: wdArgRunRows.filter(({ s }) => s.behavioralSummary.publicPassed === ((s.phases.phaseA?.passedCount || 0) + (s.phases.phaseB?.passedCount || 0))).length,
            perRuntime: wdArgRunRows.map(({ job, s }) => ({ runtimeId: job.runtimeId, verdict: s.verdict, reasonCode: s.reasonCode, phases: phaseCodesSummary(s), behavioralSummary: s.behavioralSummary, extensionPointsVerifiedPresent: s.extensionPointsVerifiedPresent })),
        };

        const newTempLeftovers = listPatternTempDirs().filter((n) => !tempBaseline.includes(n));

        reportBody = {
            schemaVersion: 1,
            title: 'Phase 69 pattern curriculum extension audit (items 0, 2, 3; item 1 partial offline only)',
            scope: {
                portKind: 'local-toolchain-port',
                sandboxPortFactory: 'createLocalPatternPort (packages/judge-patterns/src/local-port.ts) passed explicitly into createPatternExecutor({ port })',
                hostBoundaryId: 'JUDGING-003',
                platform: 'windows-host-local-toolchains',
                runtimeIdsFromPATTERN_RUNTIMES: RUNTIME_IDS,
                isLinuxGoJudgeG6Certification: false,
                cleanHeadShortCircuitCommitIncluded: true,
                shortCircuitRulesVerified: {
                    phaseAFailSkipsBodyBAndCWithReasonCode: 'SKIPPED_PHASE_A_FAILED',
                    compileErrorPhasesReasonCode: 'SKIPPED_COMPILE_ERROR',
                    structuralFailPhasesReasonCode: 'SKIPPED_STRUCTURAL_FAIL',
                    extensionPointsVerifiedOmittedWhenPhaseCSkipped: true,
                    runPurposeOmitsPhaseC: true,
                },
                toolchain: session.toolchainVersions,
                singlePathEnvKeyVerified: session.singlePathKeyVerified,
                wallClockAndMemoryFieldsExcludedFromCanonicalEvidence: true,
                manifestFilesUnmodifiedByAudit: true,
                oracleAndStructuralAnalyzerUntouched: true,
            },
            item0: {
                summary: {
                    freeIdentifierRename: freeSummary,
                    contractTypeRename: contractSummary,
                    wrongDelegationBehavioralWrongArgument: wdArgSummary,
                    wrongDelegationMissingPolymorphicCallStructural: wdInlineSummary,
                    wrongDelegationBypassToConcreteStructural: wdBypassSummary,
                    compileError: ceSummary,
                    wrongDelegationRunProbe: wrongDelegationRunProbe,
                },
                findind65HonestyNote: 'FINDING-65-STRUCTURAL-IDIOMATIC-NOMINAL-INHERITANCE là các false positive khi bản dịch idiomatic dùng duck typing / structural Protocol / closure factory không kế thừa nominal. Các fixture sai delegation ở đây giữ nguyên kế thừa nominal (ABC/(Base)/extends/implements) và đủ số lớp con: wrong-argument 60/60 QUA structural rồi WA hành vi; missingPolymorphicCall 4/4 chỉ rớt đúng rule require_delegation pricer-delegates-to-strategy; bypassToConcrete 4/4 chỉ rớt đúng rule forbid_concrete_coupling pricer-decoupled-from-concrete-strategies. Không fixture nào rớt vì lỗi false positive idiomatic.',
                responsibilityPreservingRenameInterpretationVi: 'Trong bộ chấm code executor, tên hợp đồng (abstractOrInterface/classes, method owner, type trong driver) được manifest ghim: đổi tên hợp đồng bị chặn cấu trúc (60/60 MISSING_REQUIRED_DECLARATION), còn đổi tên định danh tự do không nằm trong rule/driver (state fields và free types) giữ nguyên trách nhiệm & delegation và đạt AC 60/60 trên 4 runtime. Khả năng chấm code "khác tên lớp hợp đồng nhưng cùng vai trò" hiện chỉ có ở teaching model matchStrategyRoleGraph trên đồ thị vai trò, chưa có trong bộ chấm structural code.',
            },
            item1PartialOfflineEvidence: {
                actionRecommendation: 'open',
                keepOpenReasonCode: 'G6_EVIDENCE_52_NOT_RUN_ON_LOCAL_WINDOWS',
                g6Engine52Status: 'NOT_RUN',
                referenceSubmit: {
                    total: byGroup.refSubmit.length,
                    ac: countGroup('refSubmit', (s) => s.verdict === 'AC'),
                    allPhasesPassed: countGroup('refSubmit', (s) => s.verdict === 'AC' && s.phases.phaseA?.passed && s.phases.phaseB?.passed && s.phases.phaseC?.passed),
                },
                referenceRun: {
                    scope: '4 representative screens (creational Factory Method, structural Decorator, behavioral Strategy, resilience Circuit Breaker) x 4 runtimes = 16 purpose:run runs; purpose:submit reference AC measured on all 60 cells',
                    representativeSlugs: [...REPRESENTATIVE_RUN_SLUGS],
                    total: byGroup.refRun.length,
                    ac: countGroup('refRun', (s) => s.verdict === 'AC'),
                    omitsPhaseCAndExtensionPoints: countGroup('refRun', (s) => !s.hasPhaseCInPreview && !s.extensionPointsVerifiedPresent),
                },
                phaseSpecificFeedbackOnlyForFailingPhase: {
                    wrongDelegationSubmitShortCircuitCount: wdArgSummary.phaseAShortCircuitObserved,
                    wrongDelegationSubmitTotal: wdArgSummary.total,
                    wrongDelegationRunProbe: wrongDelegationRunProbe,
                    compileErrorSubmitShortCircuitCount: ceSummary.allPhaseABCSkippedCompileError,
                    compileErrorSubmitTotal: ceSummary.submitTotal,
                    scopeNoteVi: 'Khi Phase A fail, B và C không chạy thân probe mà phát frame SKIPPED_PHASE_A_FAILED (có frame B/C skipped để protocol parseHarnessOutput hợp lệ); run preview chỉ mang pha A/B, không mang C. Khi CE thì A/B/C mang SKIPPED_COMPILE_ERROR. "Chỉ đúng pha" ở đây được hiểu là chỉ chạy pha hợp lệ theo chuỗi short-circuit và không bao giờ chấm PASS pha chưa chạy — không có trường hợp preview chỉ chứa đúng 1 key phaseA (protocol và sanitizer luôn giữ phaseB skipped để bất biến số frame).',
                },
                transferScenarios: pureItem2.transferScenariosFixtureSummary,
            },
            item2: pureItem2,
            item3: {
                hintTierAndStarDomainEvidence: hintStarCapEvidence,
                nativeLevelViewPatternDraftAudit: levelViewAudit,
                feedbackRightsMatrix: {
                    preRunPublicSpecCleanCount: screenProfiles.filter((p) => p.feedbackAccess.preRun.publicSpecCleanHarnessFieldsAbsent).length,
                    preRunPublicSpecTotal: screenProfiles.length,
                    preRunPublicSpecPhaseCFields: screenProfiles[0].feedbackAccess.preRun.publicSpecPhaseCFields,
                    preRunPublicProblemEditorialVisibleCount: screenProfiles.filter((p) => p.feedbackAccess.preRun.publicProblemEditorialVisiblePreRunUnconditionally).length,
                    preRunProductionPublicSpecHasPatternNameCount: screenProfiles.filter((p) => p.feedbackAccess.preRun.productionProjectionExposesPatternNameInPublicSpec).length,
                    runningDtoCheckedCount: runningDtoChecked,
                    runningDtoVerdictNullAndNoPreviewCount: runningDtoNoPreview,
                    runningDtoVerdictStateRunningPendingCount: runningVerdictStatePendingCount,
                    postRunDtoChecks: runDtoChecks,
                    postSubmitDtoChecks: submitDtoChecks,
                    submitPreviewRejectedByRunSanitizerCodeAll60: screenProfiles.every((p) => p.feedbackAccess.postRun.submitPreviewRejectedByRunSanitizerWithCode === 'HIDDEN_DATA_FORBIDDEN') ? 'HIDDEN_DATA_FORBIDDEN' : 'MISMATCH',
                },
                hiddenCanaryGuard: {
                    methodologyVi: 'Sentinel 1: fragment ≥40 ký tự của phaseC.harness/decl đã lọc phần trùng public spec/problem (cùng phương pháp TC-69 extractHiddenHarnessSentinels), kiểm trên run preview, submit preview và DTO publicRecord thật. Sentinel 2: các cặp JSON "key":value khác 0/rỗng lấy từ manifest.testcases[hidden=true].input mà không xuất hiện trong publicDesignPatternSpec/publicProblem, kiểm trên cả publicSpec/publicProblem lẫn mọi preview/DTO công khai. Thêm quét 0 sự xuất hiện của các key nội bộ (waveId, crashReport, hiddenWaves, hiddenTestVectors, ocpProbeHarnesses, harness, referenceSolutions, mutantSolutions). Lưu ý trung thực: manifest design_pattern có 0 trường waveId/crashReport (đó là trường sysdesign), nhưng sanitizer exact-keys và projection thật cũng chặn chúng.',
                    patternManifestWaveIdFieldCount: entries.filter((e) => JSON.stringify(e.manifest).includes('"waveId"')).length,
                    patternManifestCrashReportFieldCount: entries.filter((e) => JSON.stringify(e.manifest).includes('"crashReport"')).length,
                    hiddenOnlyHarnessSentinelsCheckedTotal: harnessSentinelsTotal,
                    hiddenOnlyHarnessSentinelsLeakedTotal: harnessSentinelsLeaks,
                    hiddenOnlyNonZeroInputPairCanariesCheckedTotal: hiddenInputPairCanariesTotal,
                    hiddenOnlyNonZeroInputPairLeaksTotal: hiddenInputPairLeaks,
                    forbiddenInternalPreviewKeyHitsTotal: forbiddenKeyHits,
                    cellsWithAtLeastOneHarnessSentinel: [...previewPerCell.values()].filter((c) => c.hiddenHarnessSentinelCount >= 1).length,
                    cellsWithAtLeastOneNonZeroInputPairCanary: [...previewPerCell.values()].filter((c) => c.hiddenInputPairCanaryCount >= 1).length,
                },
                lifecycleModelCrossCheck: {
                    draftResumeModel: draftModel,
                    patternViolationsStarterCheckedCells: patternViolationsStarterChecked,
                    patternViolationsRuleIdMismatches: patternViolationsStarterMismatch,
                    verdictStateOnRealDtosSummary: 'Đã gọi verdictState thật từ feedback-states.mjs trên DTO publicRecord thật: AC run/submit cho code AC (stars null với run), WA starter/WD cho code WA, CE cho code CE (stars null), running record cho code running kind pending.',
                    lifecycleCaseKeysPerScreen: Object.keys(screenProfiles[0].lifecycleCases),
                    expectedLifecycleCases: ['AC', 'compile-error', 'draft-resume', 'fresh', 'phase-A-fail-short-circuit', 'run-pending', 'structural-fail'],
                },
                screenProfileCount: screenProfiles.length,
                screenProfiles,
            },
            notRunBoundaries: [
                { item: 'Bằng chứng 52 / G6 (test:patterns:live trên Linux go-judge + Spring)', status: 'NOT_RUN', reason: 'Chạy trên local-toolchain-port Windows host (JUDGING-003, không seccomp/cgroup); không quy kết thành chứng nhận G6 hay máy 52.' },
                { item: 'Chấm mã không tin cậy qua local port', status: 'NOT_RUN', reason: 'JUDGING-003: local port spawn trực tiếp trên host, chỉ chạy source repo-owned và biến thể hữu hạn được kiểm soát.' },
                { item: 'Thiết bị cảm ứng vật lý, Android emulator/adb, TalkBack hoặc screen reader bất kỳ', status: 'NOT_RUN', reason: 'Touch chỉ kiểm bằng Chromium Playwright hasTouch emulation trên DOM; brief cấm adb/emulator và không có thiết bị vật lý hay trình đọc màn hình.' },
                { item: 'Nghiên cứu thử nghiệm chuyển giao / hiểu biết với học viên con người', status: 'NOT_RUN_HUMAN_STUDY', reason: 'Gate giải thích dùng rule-based deterministic rubric (không LLM), chưa có nghiên cứu hiệu năng học viên con người.' },
                { item: 'Chấm code thật trên 15 prompt chuyển giao mới hoặc oracle trực tiếp cho 6 prompt cross-domain mới bằng compiler (đã chấm mapping trách nhiệm bằng domain + DOM)', status: 'NOT_RUN', reason: '6 prompt cross-domain là tình huống lựa chọn cơ chế/trách nhiệm chấm bằng rubric trách nhiệm (không phải 6 pack problem.json mới có driver C++/Java/Python/JS); 15 prompt transfer của fixture cũng chưa có pack oracle riêng.' },
            ],
            cleanupAudit: {
                baselinePatternTempDirCount: tempBaseline.length,
                newTempLeftoversAfterAudit: newTempLeftovers,
            },
        };
    } finally {
        session.close();
    }

    const tempAfterClose = listPatternTempDirs().filter((n) => !tempBaseline.includes(n));
    reportBody.scope.envRestoredAfterAudit = session.envRestoredAfterClose;
    reportBody.cleanupAudit.newTempLeftoversAfterClose = tempAfterClose;
    reportBody.summary = {
        item0AllSubclausesProvenWithinLocalScope:
            reportBody.item0.summary.freeIdentifierRename.ac === 60
            && reportBody.item0.summary.contractTypeRename.structuralBlocked === 60
            && reportBody.item0.summary.wrongDelegationBehavioralWrongArgument.behavioralWa === 60
            && reportBody.item0.summary.wrongDelegationBehavioralWrongArgument.phaseAShortCircuitObserved === 60
            && reportBody.item0.summary.wrongDelegationMissingPolymorphicCallStructural.structuralBlockedWithSingleExpectedRule === 4
            && reportBody.item0.summary.wrongDelegationBypassToConcreteStructural.structuralBlockedWithSingleExpectedRule === 4
            && reportBody.item0.summary.compileError.ce === 60
            && reportBody.item0.summary.compileError.allPhaseABCSkippedCompileError === 60,
        item1KeepOpen: true,
        item2PureModelAllPassed: reportBody.item2.allPreRevealPayloadsFreeOfAnyPatternNameOrAnswer && reportBody.item2.allNegativesPassed && reportBody.item2.allValidJustificationsPassedAndMapped,
        item3ScreenProfilesCount: reportBody.item3.screenProfileCount,
        hiddenSentinelLeaksTotal: reportBody.item3.hiddenCanaryGuard.hiddenOnlyHarnessSentinelsLeakedTotal + reportBody.item3.hiddenCanaryGuard.hiddenOnlyNonZeroInputPairLeaksTotal + reportBody.item3.hiddenCanaryGuard.forbiddenInternalPreviewKeyHitsTotal,
        newTempLeftoversTotal: tempAfterClose.length,
        envRestoredAfterAudit: session.envRestoredAfterClose,
    };

    if (writeEvidence) {
        const target = options.evidencePath || join(rootDir, EVIDENCE_REL);
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, serializeCanonicalEvidence(reportBody), 'utf8');
    }
    return reportBody;
}

const isDirectCli = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isDirectCli) {
    const outIdx = process.argv.indexOf('--out');
    const writeEvidence = true;
    const started = Date.now();
    runPatternCurriculum69ExtAudit({ writeEvidence, evidencePath: outIdx >= 0 ? resolve(process.argv[outIdx + 1]) : undefined })
        .then((r) => {
            const ok = r.summary.item0AllSubclausesProvenWithinLocalScope && r.summary.item2PureModelAllPassed
                && r.summary.hiddenSentinelLeaksTotal === 0 && r.summary.newTempLeftoversTotal === 0
                && r.summary.envRestoredAfterAudit;
            console.log(`Phase 69 ext audit finished in ${Date.now() - started} ms; ok=${ok}; summary=${JSON.stringify(r.summary)}`);
            if (!ok) process.exitCode = 1;
        })
        .catch((err) => {
            console.error(err);
            process.exitCode = 1;
        });
}
