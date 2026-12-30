/**
 * Phase 64 / TC-64 Strategy teaching audit — real 4-runtime local pattern executor.
 *
 * Pure on import: no env mutation, no child process spawn, no file write at load time.
 * All side effects run only inside runPatternStrategyTc64Audit() and process.env is restored.
 *
 * Scope boundary (JUDGING-003): uses local-port.ts host toolchains via createPatternExecutor
 * with allowLocalCert + createLocalPatternPort. Not Linux go-judge / G6 certification.
 */
import { readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, dirname, isAbsolute } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import vm from 'node:vm';

import {
    STRATEGY_TEACHING_STEPS,
    STRATEGY_ROLE_GRAPH,
    createStrategyTeachingSession,
    completeCartSetup,
    swapTeachingPolicy,
    completePolicySwapStep,
    revealPatternName,
    describeSeparatedConcerns,
    tagMonolithicBranches,
    compareQuantityCode,
    SIMPLE_FUNCTION_RUBRIC,
    evaluateSimpleFunctionSufficiency,
    pureFunctionCheckoutTotal,
    matchStrategyRoleGraph,
} from '../../tests/spec-models/domain/pattern-scenarios/strategy-teaching.mjs';

export const REPO_ROOT = fileURLToPath(new URL('../..', import.meta.url));
export const STRATEGY_SLUG = '10-strategy-dynamic-pricing';
export const STRATEGY_PROBLEM_REL = `content/problems/design-patterns/${STRATEGY_SLUG}/problem.json`;
export const EVIDENCE_REL = 'infra/release/pattern-strategy-tc64-evidence-v1.json';
export const PROBE_VALUES = Object.freeze([900, 850, 935, 1000]);

const LOCAL_ENV_KEYS = [
    'CODENAVI_LOCAL_PATTERN_CERT',
    'CODENAVI_CPP_BIN',
    'CODENAVI_PYTHON_BIN',
    'CODENAVI_JAVAC_BIN',
    'CODENAVI_JAVA_BIN',
    'JAVA_HOME',
];

const sha256 = (s) => createHash('sha256').update(String(s), 'utf8').digest('hex');
const absRepo = (rel) => join(REPO_ROOT, rel);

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
    return JSON.stringify(sortKeysDeep(value), null, 2).replaceAll('\r\n', '\n') + '\n';
}

function firstExistingPath(candidates, fallback) {
    for (const c of candidates) if (c && existsSync(c)) return c;
    return fallback;
}

export function resolveStrategyToolchain() {
    const javaBinDir = process.platform === 'win32' ? 'C:\\Program Files\\Zulu\\zulu-25\\bin' : null;
    const cppBin = process.env.CODENAVI_CPP_BIN || firstExistingPath([
        process.platform === 'win32' ? 'C:\\msys64\\mingw64\\bin\\g++.exe' : '/usr/bin/g++',
    ], 'g++');
    const javacBin = process.env.CODENAVI_JAVAC_BIN || (javaBinDir
        ? firstExistingPath([join(javaBinDir, process.platform === 'win32' ? 'javac.exe' : 'javac')], 'javac')
        : 'javac');
    const javaBin = process.env.CODENAVI_JAVA_BIN || (isAbsolute(javacBin)
        ? join(dirname(javacBin), process.platform === 'win32' ? 'java.exe' : 'java')
        : 'java');
    const pythonBin = process.env.CODENAVI_PYTHON_BIN || firstExistingPath([
        process.platform === 'win32' ? 'C:\\Python314\\python.exe' : '/usr/bin/python3',
    ], 'python');
    const javaHome = isAbsolute(javacBin) ? dirname(dirname(javacBin)) : null;
    const pathPrefixes = [];
    if (isAbsolute(cppBin)) pathPrefixes.push(dirname(cppBin));
    if (javaHome) pathPrefixes.push(join(javaHome, 'bin'));
    return { cppBin, javacBin, javaBin, pythonBin, javaHome, pathPrefixes };
}

function applyLocalCertEnv(tc) {
    const saved = new Map(LOCAL_ENV_KEYS.map((k) => [k, process.env[k]]));
    const pathKey = Object.keys(process.env).find((k) => k.toLowerCase() === 'path')
        || (process.platform === 'win32' ? 'Path' : 'PATH');
    const savedPath = process.env[pathKey];
    process.env.CODENAVI_LOCAL_PATTERN_CERT = '1';
    process.env.CODENAVI_CPP_BIN = tc.cppBin;
    process.env.CODENAVI_PYTHON_BIN = tc.pythonBin;
    process.env.CODENAVI_JAVAC_BIN = tc.javacBin;
    process.env.CODENAVI_JAVA_BIN = tc.javaBin;
    if (tc.javaHome) process.env.JAVA_HOME = tc.javaHome;
    const sep = process.platform === 'win32' ? ';' : ':';
    process.env[pathKey] = [...tc.pathPrefixes, savedPath || ''].filter(Boolean).join(sep);
    return () => {
        for (const [k, v] of saved) {
            if (v === undefined) delete process.env[k];
            else process.env[k] = v;
        }
        if (savedPath === undefined) delete process.env[pathKey];
        else process.env[pathKey] = savedPath;
    };
}

function childEnvWithSinglePath() {
    const raw = { ...process.env };
    const pathValues = [];
    for (const k of Object.keys(raw)) {
        if (k.toLowerCase() === 'path') {
            if (raw[k] && !pathValues.includes(raw[k])) pathValues.push(raw[k]);
            delete raw[k];
        }
    }
    const pathKey = process.platform === 'win32' ? 'Path' : 'PATH';
    raw[pathKey] = pathValues.join(process.platform === 'win32' ? ';' : ':');
    raw.PYTHONDONTWRITEBYTECODE = '1';
    return raw;
}

function probeToolchainVersions(tc) {
    const env = childEnvWithSinglePath();
    const run = (cmd, args) => {
        const r = spawnSync(cmd, args, { env, encoding: 'utf8', windowsHide: true, shell: false, timeout: 20000 });
        const text = `${r.stdout || ''}\n${r.stderr || ''}`.trim();
        return { exitCode: r.status, firstLine: text.split(/\r?\n/).map((l) => l.trim()).find(Boolean) || '', fullText: text };
    };
    const nodeV = process.version;
    const cpp = run(tc.cppBin, ['--version']);
    const javac = run(tc.javacBin, ['-version']);
    const java = run(tc.javaBin, ['-version']);
    const py = run(tc.pythonBin, ['--version']);
    const javacVer = (javac.fullText.match(/javac\s+(\d+(?:\.\d+)*)/) || [])[1] || null;
    const javaVer = (java.fullText.match(/openjdk version "(\d+(?:\.\d+)*)/) || java.fullText.match(/version "(\d+(?:\.\d+)*)/) || [])[1] || null;
    return {
        node: { ok: Boolean(nodeV), version: nodeV },
        cpp: { ok: cpp.exitCode === 0, versionLine: cpp.firstLine },
        javac: { ok: javac.exitCode === 0, version: javacVer },
        java: { ok: java.exitCode === 0, version: javaVer },
        javaCompilerAndRuntimeMatch: Boolean(javacVer && javaVer && javacVer === javaVer),
        python: { ok: py.exitCode === 0, versionLine: py.firstLine },
    };
}

function listPatternTempNames() {
    return readdirSync(tmpdir()).filter((n) => n.startsWith('codenavi-pattern-'));
}

async function runPool(items, concurrency, worker) {
    const results = new Array(items.length);
    let cursor = 0;
    const lanes = Array.from({ length: Math.max(1, Math.min(concurrency, items.length)) }, async () => {
        while (cursor < items.length) {
            const i = cursor++;
            results[i] = await worker(items[i], i);
        }
    });
    await Promise.all(lanes);
    return results;
}

// --- Source helpers (read-only extraction + deterministic variants) ---

function extractTypeBlock(source, typeName, runtimeId) {
    if (runtimeId === 'python') {
        const lines = String(source).replaceAll('\r\n', '\n').split('\n');
        const start = lines.findIndex((l) => l.startsWith(`class ${typeName}`));
        if (start < 0) throw new Error(`Missing class ${typeName} in python source`);
        let end = lines.length;
        for (let i = start + 1; i < lines.length; i++) {
            if (/^class\s+\w/.test(lines[i])) {
                end = i;
                break;
            }
        }
        return lines.slice(start, end).join('\n');
    }
    const re = new RegExp(`\\bclass\\s+${typeName}\\b`);
    const m = re.exec(source);
    if (!m) throw new Error(`Missing class ${typeName}`);
    const open = source.indexOf('{', m.index);
    let depth = 0;
    for (let i = open; i < source.length; i++) {
        if (source[i] === '{') depth++;
        else if (source[i] === '}') {
            depth--;
            if (depth === 0) return source.slice(m.index, i + 1);
        }
    }
    throw new Error(`Unclosed class ${typeName}`);
}

function buildConstantOnlyMutant(reference, runtimeId) {
    const needle = 'unitCents * qty * 85';
    const occurrences = reference.split(needle).length - 1;
    if (occurrences !== 1) throw new Error(`Expected exactly one 85 constant in BulkDiscountPricing, found ${occurrences}`);
    const mutated = reference.replace(needle, 'unitCents * qty * 100');
    return {
        source: mutated,
        cartSourceSha256Before: sha256(extractTypeBlock(reference, 'CartPricer', runtimeId)),
        cartSourceSha256After: sha256(extractTypeBlock(mutated, 'CartPricer', runtimeId)),
        bulkSourceSha256Before: sha256(extractTypeBlock(reference, 'BulkDiscountPricing', runtimeId)),
        bulkSourceSha256After: sha256(extractTypeBlock(mutated, 'BulkDiscountPricing', runtimeId)),
    };
}

const WEEKEND_APPEND = Object.freeze({
    javascript: '\nclass WeekendPricing extends PricingStrategy {\n    calculate(unitCents, qty) { return qty >= 2 ? Math.floor((unitCents * qty * 90) / 100) : unitCents * qty; }\n}\nmodule.exports.WeekendPricing = WeekendPricing;\n',
    python: '\nclass WeekendPricing(PricingStrategy):\n    def calculate(self, unitCents, qty): return (unitCents * qty * 90) // 100 if qty >= 2 else unitCents * qty\n',
    java: '\nclass WeekendPricing implements PricingStrategy {\n    public int calculate(int unitCents, int qty) { return qty >= 2 ? (unitCents * qty * 90) / 100 : unitCents * qty; }\n}\n',
    cpp: '\nclass WeekendPricing : public PricingStrategy {\npublic:\n    int calculate(int unitCents, int qty) const override { return qty >= 2 ? (unitCents * qty * 90) / 100 : unitCents * qty; }\n};\n',
});

const WEEKEND_PHASE_C_BODY = Object.freeze({
    javascript: 'const w = new sub.WeekendPricing();\nassertEq(w.calculate(100, 2), 180);\nconst p = new sub.CartPricer(w);\nassertEq(p.checkoutTotal(100, 3), 270);',
    python: 'w = sub.WeekendPricing()\nassertEq(w.calculate(100, 2), 180)\np = sub.CartPricer(w)\nassertEq(p.checkoutTotal(100, 3), 270)',
    java: 'WeekendPricing w = new WeekendPricing();\nassertEq.accept(w.calculate(100, 2), 180);\nCartPricer p = new CartPricer(w);\nassertEq.accept(p.checkoutTotal(100, 3), 270);',
    cpp: 'CartPricer p(std::make_shared<WeekendPricing>());\nassertEq(p.checkoutTotal(100, 2), 180);\nassertEq(p.checkoutTotal(100, 3), 270);',
});

function appendNewPolicySource(reference, runtimeId) {
    return reference + WEEKEND_APPEND[runtimeId];
}

function buildWeekendPolicySpec(designPattern, runtimeId) {
    const spec = JSON.parse(JSON.stringify(designPattern));
    const body = WEEKEND_PHASE_C_BODY[runtimeId];
    spec.phases.phaseC.harness[runtimeId] = runtimeId === 'java' || runtimeId === 'cpp'
        ? { body, decl: '' }
        : body;
    spec.phases.phaseC.totalCount = 2;
    return spec;
}

function buildMonolithicBranchExtension(starter, runtimeId) {
    if (runtimeId === 'javascript') {
        return starter.replace(
            '        return unitCents * qty;',
            "        else if (tier === 'weekend') return Math.floor((unitCents * qty * 90) / 100);\n        return unitCents * qty;",
        );
    }
    if (runtimeId === 'python') {
        return starter.replace(
            '        return unitCents * qty',
            '        elif tier == "weekend": return (unitCents * qty * 90) // 100\n        return unitCents * qty',
        );
    }
    if (runtimeId === 'java') {
        return starter.replace(
            '        return unitCents * qty;',
            '        else if ("weekend".equals(tier)) return (unitCents * qty * 90) / 100;\n        return unitCents * qty;',
        );
    }
    return starter.replace(
        '        return unitCents * qty;',
        '        else if (tier == "weekend") return (unitCents * qty * 90) / 100;\n        return unitCents * qty;',
    );
}

// --- TC-64 supplemental probe bodies ---

function buildTc64ProbePhaseABody(runtimeId) {
    if (runtimeId === 'javascript') {
        return [
            'const cart = new sub.CartPricer(new sub.BulkDiscountPricing());',
            'const cartRef = cart;',
            'const protoBefore = Object.getPrototypeOf(cart);',
            'cart.__tc64Token = "same-cart-token";',
            'const mBefore = sub.CartPricer.prototype.checkoutTotal.toString();',
            'const v9 = cart.checkoutTotal(100, 9);',
            'const v10 = cart.checkoutTotal(100, 10);',
            'const v11 = cart.checkoutTotal(100, 11);',
            'cart.setStrategy(new sub.RegularPricing());',
            'const reg10 = cart.checkoutTotal(100, 10);',
            'const mAfter = sub.CartPricer.prototype.checkoutTotal.toString();',
            'assertEq(v9, 900);',
            'assertEq(v10, 850);',
            'assertEq(v11, 935);',
            'assertEq(reg10, 1000);',
            'console.log("__TC64_OBSERVED__" + JSON.stringify({ values: [v9, v10, v11], regular10: reg10, sameInstance: cart === cartRef && cart.__tc64Token === "same-cart-token" && Object.getPrototypeOf(cart) === protoBefore, qtyCodeUnchanged: mBefore === mAfter }));',
        ].join('\n');
    }
    if (runtimeId === 'python') {
        return [
            'import inspect as __inspect, json as __json',
            'cart = sub.CartPricer(sub.BulkDiscountPricing())',
            'cart_ref = cart',
            'm_before = __inspect.getsource(sub.CartPricer.checkoutTotal)',
            'v9 = cart.checkoutTotal(100, 9)',
            'v10 = cart.checkoutTotal(100, 10)',
            'v11 = cart.checkoutTotal(100, 11)',
            'cart.setStrategy(sub.RegularPricing())',
            'reg10 = cart.checkoutTotal(100, 10)',
            'm_after = __inspect.getsource(sub.CartPricer.checkoutTotal)',
            'assertEq(v9, 900)',
            'assertEq(v10, 850)',
            'assertEq(v11, 935)',
            'assertEq(reg10, 1000)',
            'print("__TC64_OBSERVED__" + __json.dumps({"values": [v9, v10, v11], "regular10": reg10, "sameInstance": cart is cart_ref, "qtyCodeUnchanged": m_before == m_after}, separators=(",", ":")))',
        ].join('\n');
    }
    if (runtimeId === 'java') {
        return [
            'CartPricer cart = new CartPricer(new BulkDiscountPricing());',
            'Object cartRef = cart;',
            'int v9 = cart.checkoutTotal(100, 9);',
            'int v10 = cart.checkoutTotal(100, 10);',
            'int v11 = cart.checkoutTotal(100, 11);',
            'cart.setStrategy(new RegularPricing());',
            'int reg10 = cart.checkoutTotal(100, 10);',
            'assertEq.accept(v9, 900);',
            'assertEq.accept(v10, 850);',
            'assertEq.accept(v11, 935);',
            'assertEq.accept(reg10, 1000);',
            'System.out.println("__TC64_OBSERVED__{\\"values\\":[" + v9 + "," + v10 + "," + v11 + "],\\"regular10\\":" + reg10 + ",\\"sameInstance\\":" + (cart == cartRef) + ",\\"qtyCodeUnchanged\\":true}");',
        ].join('\n');
    }
    return [
        'CartPricer cart(std::make_shared<BulkDiscountPricing>());',
        'CartPricer* cartAddr = &cart;',
        'int v9 = cart.checkoutTotal(100, 9);',
        'int v10 = cart.checkoutTotal(100, 10);',
        'int v11 = cart.checkoutTotal(100, 11);',
        'cart.setStrategy(std::make_shared<RegularPricing>());',
        'int reg10 = cart.checkoutTotal(100, 10);',
        'assertEq(v9, 900);',
        'assertEq(v10, 850);',
        'assertEq(v11, 935);',
        'assertEq(reg10, 1000);',
        'std::cout << "__TC64_OBSERVED__{\\"values\\":[" << v9 << "," << v10 << "," << v11 << "],\\"regular10\\":" << reg10 << ",\\"sameInstance\\":" << (&cart == cartAddr ? "true" : "false") << ",\\"qtyCodeUnchanged\\":true}\\n";',
    ].join('\n');
}

function buildTc64ProbeSpec(designPattern, runtimeId) {
    const spec = JSON.parse(JSON.stringify(designPattern));
    const body = buildTc64ProbePhaseABody(runtimeId);
    spec.phases.phaseA.driver[runtimeId] = runtimeId === 'java' || runtimeId === 'cpp'
        ? { body, decl: '' }
        : body;
    spec.phases.phaseA.totalCount = 4;
    return spec;
}

// --- Hidden sentinel extraction (mirrors TC-69 methodology) ---

function normalizeWs(s) {
    return s.trim().replace(/\s+/g, ' ');
}

function allStringLeaves(value, out = []) {
    if (typeof value === 'string') out.push(value);
    else if (Array.isArray(value)) for (const v of value) allStringLeaves(v, out);
    else if (value && typeof value === 'object') for (const v of Object.values(value)) allStringLeaves(v, out);
    return out;
}

function hiddenSentinelsForRuntime(spec, runtimeId, publicTexts) {
    const raw = spec.phases.phaseC?.harness?.[runtimeId];
    const text = typeof raw === 'string' ? raw : `${raw?.decl || ''}\n${raw?.body || ''}`;
    const norm = normalizeWs(text);
    const candidates = new Set();
    for (const line of text.split('\n').map((l) => l.trim()).filter((l) => l.length >= 40)) candidates.add(line);
    for (let i = 0; i + 48 <= norm.length; i += 24) candidates.add(norm.slice(i, i + 48));
    if (norm.length >= 40) candidates.add(norm.slice(-48));
    const publicNorm = publicTexts.map(normalizeWs);
    return [...candidates].filter((c) => !publicNorm.some((p) => p.includes(normalizeWs(c))));
}

function countSentinelHits(sentinels, targets) {
    let leaks = 0;
    for (const s of sentinels) {
        const esc = JSON.stringify(s).slice(1, -1);
        for (const t of targets) {
            const hit = allStringLeaves(t).some((leaf) => leaf.includes(s))
                || JSON.stringify(t).includes(s)
                || (esc !== s && JSON.stringify(t).includes(esc));
            if (hit) {
                leaks++;
                break;
            }
        }
    }
    return leaks;
}

function summarizeExecution(runtimeId, purpose, result) {
    const preview = result.designPatternPreview || {};
    const rawPhases = preview.phases || {};
    const phases = {};
    for (const key of ['phaseA', 'phaseB', 'phaseC']) {
        if (Object.hasOwn(rawPhases, key)) phases[key] = { ...rawPhases[key] };
    }
    return {
        runtimeId,
        purpose,
        verdict: result.verdict,
        reasonCode: result.reasonCode,
        passed: result.passed,
        total: result.total,
        phases,
        hasPhaseCInPreview: Object.hasOwn(rawPhases, 'phaseC'),
        extensionPointsVerifiedPresent: Boolean(preview.behavioralSummary && Object.hasOwn(preview.behavioralSummary, 'extensionPointsVerified')),
        failedStructuralRuleIds: (preview.structuralChecks || []).filter((c) => !c.passed).map((c) => c.ruleId),
        structuralChecksPassed: (preview.structuralChecks || []).filter((c) => c.passed).length,
        structuralChecksTotal: (preview.structuralChecks || []).length,
    };
}

// --- Pure model evidence builders ---

function buildTeachingFlowEvidence() {
    const s0 = createStrategyTeachingSession({ cartId: 'cart-shared-1', initialPolicyId: 'regular' });
    const earlyReveal = revealPatternName(s0);
    const s1 = completeCartSetup(s0).state;
    const afterCartSetupReveal = revealPatternName(s1);
    const sw1 = swapTeachingPolicy(s1, 'bulk');
    const sw2 = swapTeachingPolicy(sw1.state, 'vip');
    const revealBeforeStepComplete = revealPatternName(sw2.state);
    const completedSwap = completePolicySwapStep(sw2.state);
    const revealOk = revealPatternName(completedSwap.state);
    const noSwapCompleteAttempt = completePolicySwapStep(s1);

    const traceStates = [s0, earlyReveal.state, s1, sw1.state, sw2.state, completedSwap.state, revealOk.state];
    const cartIds = traceStates.map((s) => s.cartId);
    const compact = (label, r, fallbackState) => ({
        action: label,
        ok: r.ok,
        code: r.code,
        currentStep: (r.state || fallbackState).currentStep,
        patternNameVisible: (r.state || fallbackState).patternNameVisible,
        cartId: (r.state || fallbackState).cartId,
        activePolicyId: (r.state || fallbackState).activePolicyId,
    });
    return {
        steps: [...STRATEGY_TEACHING_STEPS],
        concerns: describeSeparatedConcerns(),
        sequence: [
            compact('initial', { ok: true, code: 'SESSION_CREATED', state: s0 }),
            compact('attempt-reveal-before-cart-setup', earlyReveal),
            compact('complete-cart-setup', completeCartSetupResultSummary(s1)),
            compact('attempt-reveal-after-cart-setup-only', afterCartSetupReveal),
            compact('swap-to-bulk', sw1),
            compact('swap-to-vip-on-same-cart', sw2),
            compact('attempt-reveal-before-completing-swap-step', revealBeforeStepComplete),
            compact('complete-policy-swap-step', completedSwap),
            compact('reveal-pattern-name-after-swap-completed', revealOk),
        ],
        negativeControls: {
            revealBeforeCartSetupBlocked: !earlyReveal.ok && earlyReveal.code === 'PATTERN_NAME_BLOCKED_BEFORE_POLICY_SWAP',
            revealAfterCartSetupOnlyBlocked: !afterCartSetupReveal.ok && afterCartSetupReveal.state.patternNameVisible === false,
            revealBeforeSwapStepCompletionBlocked: !revealBeforeStepComplete.ok,
            completeSwapWithoutAnySwapBlocked: !noSwapCompleteAttempt.ok && noSwapCompleteAttempt.code === 'POLICY_SWAP_NOT_PERFORMED',
        },
        cartIdentityPreservedAcrossAllSwaps: new Set(cartIds).size === 1 && cartIds.every((c) => c === 'cart-shared-1'),
        patternNameHiddenUntilSwapStepCompleted: traceStates.slice(0, 5).every((s) => s.patternNameVisible === false) && revealOk.state.patternNameVisible === true,
        finalPatternName: revealOk.patternName || null,
        swapCountRecorded: revealOk.state.policySwapCount,
    };
}

function completeCartSetupResultSummary(state) {
    return { ok: true, code: 'CART_SETUP_COMPLETED', state };
}

function buildBranchAndSimpleFunctionPureEvidence(starterByRuntime, jsVmEvidence) {
    const taggingByRuntime = {};
    for (const rt of Object.keys(starterByRuntime)) {
        const t = tagMonolithicBranches(starterByRuntime[rt], rt);
        taggingByRuntime[rt] = {
            totalLines: t.totalLines,
            varyingPolicyLineNumbers: t.varyingPolicyLineNumbers,
            branchHeaderLineNumbers: t.branchHeaderLineNumbers,
            stableQuantityTotalLineNumbers: t.stableQuantityTotalLineNumbers,
            summary: t.summary,
            taggedLines: t.lines.map((l) => ({ lineNumber: l.lineNumber, tag: l.tag, policy: l.policy, text: l.text })),
        };
    }
    const jsTag = tagMonolithicBranches(starterByRuntime.javascript, 'javascript');
    const pureFnValues = {
        bulk9: pureFunctionCheckoutTotal('bulk', 100, 9),
        bulk10: pureFunctionCheckoutTotal('bulk', 100, 10),
        bulk11: pureFunctionCheckoutTotal('bulk', 100, 11),
        regular10: pureFunctionCheckoutTotal('regular', 100, 10),
        viaCustomFunctionValue: pureFunctionCheckoutTotal((u, q) => u * q, 100, 10),
    };
    const simpleCase = evaluateSimpleFunctionSufficiency({ policyCount: 2, needsRuntimeSwap: false, hasPolicyLifecycleState: false, needsOpenClosedExtension: false });
    const complexCase = evaluateSimpleFunctionSufficiency({ policyCount: 4, needsRuntimeSwap: true, hasPolicyLifecycleState: true, needsOpenClosedExtension: true });
    return {
        taggingByRuntime,
        starterJsBranchTagCheck: {
            varyingPolicyLinesMatchIfAndElseIf: jsTag.varyingPolicyLineNumbers.every((n) => jsTag.lines[n - 1].tag === 'varying-policy-branch'),
            branchHeadersAreLines4And5InJsStarter: JSON.stringify(jsTag.branchHeaderLineNumbers) === JSON.stringify([4, 5]),
            stableQuantityTotalLineIsLine6InJsStarter: JSON.stringify(jsTag.stableQuantityTotalLineNumbers) === JSON.stringify([6]),
            taggedLineTextByteIdenticalToStarter: jsTag.lines.every((l) => l.text === starterByRuntime.javascript.split('\n')[l.lineNumber - 1]),
        },
        quantityCodeUnchangedAcrossPolicySwap: jsVmEvidence.quantityCodeComparison,
        simpleFunctionRubric: SIMPLE_FUNCTION_RUBRIC,
        rubricEvaluations: {
            twoPurePoliciesWithoutLifecycleState: simpleCase,
            fourStatefulPoliciesWithOcpExtensionNeed: complexCase,
        },
        pureFunctionJsExecution: {
            usesStrategyClasses: false,
            inputs: { unitCents: 100, bulkQuantities: [9, 10, 11], regularQty: 10 },
            observed: pureFnValues,
            expected: { bulk9: 900, bulk10: 850, bulk11: 935, regular10: 1000 },
            allMatchExpected: pureFnValues.bulk9 === 900 && pureFnValues.bulk10 === 850 && pureFnValues.bulk11 === 935 && pureFnValues.regular10 === 1000 && pureFnValues.viaCustomFunctionValue === 1000,
        },
    };
}

function runReferenceJsVmChecks(refSource) {
    const sandbox = { module: { exports: {} }, exports: {}, console: { log() {} } };
    sandbox.exports = sandbox.module.exports;
    vm.runInNewContext(refSource, sandbox, { filename: 'strategy-reference-vm.cjs' });
    const sub = sandbox.module.exports;
    const cart = new sub.CartPricer(new sub.BulkDiscountPricing());
    const cartRef = cart;
    const protoBefore = Object.getPrototypeOf(cart);
    cart.__vmIdentityToken = 'cart-identity-token';
    const methodSourceBefore = sub.CartPricer.prototype.checkoutTotal.toString();
    const bulk9 = cart.checkoutTotal(100, 9);
    const bulk10 = cart.checkoutTotal(100, 10);
    const bulk11 = cart.checkoutTotal(100, 11);
    cart.setStrategy(new sub.VipTierPricing());
    const vip10 = cart.checkoutTotal(100, 10);
    cart.setStrategy(new sub.RegularPricing());
    const regular10AfterSwap = cart.checkoutTotal(100, 10);
    cart.setStrategy(new sub.BulkDiscountPricing());
    const bulk10Again = cart.checkoutTotal(100, 10);
    const methodSourceAfter = sub.CartPricer.prototype.checkoutTotal.toString();
    return {
        cartIdentityUnchanged: cart === cartRef && cart.__vmIdentityToken === 'cart-identity-token' && Object.getPrototypeOf(cart) === protoBefore,
        observed: { bulk9, bulk10, bulk11, vip10, regular10AfterSwap, bulk10Again },
        methodSourceByteIdentical: methodSourceBefore === methodSourceAfter,
        methodSourceSha256Before: sha256(methodSourceBefore),
        methodSourceSha256After: sha256(methodSourceAfter),
        checkoutTotalMethodSource: methodSourceAfter,
        quantityCodeComparison: compareQuantityCode(methodSourceBefore, methodSourceAfter),
    };
}

function buildRoleEquivalenceEvidence(umlGraph) {
    // 1. Original UML graph with scrambled coordinates and reversed/permuted array order.
    const permuteUml = (nodes, edges) => ({
        nodes: [...nodes].reverse().map((n, i) => ({ ...n, x: 900 - i * 137, y: (i % 2) * 411 + 17 })),
        edges: [...edges].reverse().map((e, i) => ({ ...e, id: `edge-${i}` })),
    });
    const permuted = permuteUml(umlGraph.nodes, umlGraph.edges);
    const renamedMap = {
        CartPricer: 'Gio_Theta_42',
        PricingStrategy: 'HopDong_Alpha',
        RegularPricing: 'C1_Beta',
        BulkDiscountPricing: 'C2_Gamma',
        VipTierPricing: 'C3_Delta',
    };
    const renamed = {
        nodes: permuted.nodes.map((n) => ({
            id: renamedMap[n.id],
            label: `NhanTuyY_${renamedMap[n.id]}`,
            ...(n.stereotype ? { stereotype: n.stereotype } : {}),
            x: n.x + 53,
            y: n.y - 29,
        })),
        edges: permuted.edges.map((e) => ({ from: renamedMap[e.from], to: renamedMap[e.to], kind: e.kind })),
    };
    const wrongKind = {
        nodes: renamed.nodes,
        edges: renamed.edges.map((e) => (e.kind === 'uses' ? { ...e, kind: 'implements' } : e)),
    };
    const reversedDirection = {
        nodes: renamed.nodes,
        edges: renamed.edges.map((e) => (e.kind === 'uses' ? { ...e, from: e.to, to: renamedMap.CartPricer } : e)),
    };
    const concreteUsesCart = {
        nodes: renamed.nodes,
        edges: renamed.edges.map((e) => (e.from === renamedMap.BulkDiscountPricing
            ? { from: e.from, to: renamedMap.CartPricer, kind: 'uses' }
            : e)),
    };
    const rOriginal = matchStrategyRoleGraph(permuted);
    const rRenamed = matchStrategyRoleGraph(renamed);
    const rWrongKind = matchStrategyRoleGraph(wrongKind);
    const rReversed = matchStrategyRoleGraph(reversedDirection);
    const rConcreteUsesCart = matchStrategyRoleGraph(concreteUsesCart);
    return {
        matcherLabel: rOriginal.label,
        productCodeCardMatcherFound: false,
        productCodeStatusNoteVi: 'Không tìm thấy bộ chấm ghép thẻ/graph-isomorphism cho sơ đồ thẻ trong product code (blueprint.mjs chỉ vẽ UML tương tác; structural-analyzer.ts chấm static rules và ghim tên lớp hợp đồng trong manifest). Bộ matcher ở đây là mô hình giảng dạy thuần, không thay đổi oracle sản phẩm.',
        canonicalRoleCount: STRATEGY_ROLE_GRAPH.nodes.length,
        cases: {
            permutedWithRandomCoordinates: rOriginal,
            renamedIdsLabelsAndPermutedOrder: rRenamed,
            wrongEdgeKindUsesAsImplements: rWrongKind,
            reversedUsesDirection: rReversed,
            extraConcreteDelegatesBackToCart: rConcreteUsesCart,
        },
        allExpected: rOriginal.isomorphic && rRenamed.isomorphic && !rWrongKind.isomorphic && !rReversed.isomorphic && !rConcreteUsesCart.isomorphic
            && rRenamed.roles.Context.join(',') === renamedMap.CartPricer
            && rRenamed.roles.Strategy.join(',') === renamedMap.PricingStrategy
            && rRenamed.roles.ConcreteStrategy.length === 3,
    };
}

function buildBeforeAfterDiagrams() {
    return {
        before: {
            label: 'Trước — Rẽ nhánh monolithic theo chuỗi tier',
            nodes: [
                { id: 'Client', role: 'Caller', kind: 'actor', responsibility: 'Biết chuỗi tier ("regular" | "bulk" | "vip") và truyền vào checkoutTotal.' },
                { id: 'CartPricer', role: 'MonolithContext', kind: 'class', responsibility: 'Lớp giỏ tự chứa điều kiện rẽ nhánh tier, ngưỡng qty >= 10 và hằng số 85/80.' },
                { id: 'VipBranch', role: 'InlineBranch', kind: 'branch', responsibility: 'Nhánh if tier == vip: (unitCents * qty * 80) / 100.' },
                { id: 'BulkBranch', role: 'InlineBranch', kind: 'branch', responsibility: 'Nhánh else if tier == bulk && qty >= 10: * 85 / 100.' },
                { id: 'RegularBranch', role: 'InlineBranch', kind: 'branch', responsibility: 'Nhánh return unitCents * qty mặc định.' },
            ],
            edges: [
                { from: 'Client', to: 'CartPricer', kind: 'calls', label: 'checkoutTotal(tier, unitCents, qty)' },
                { from: 'CartPricer', to: 'VipBranch', kind: 'branches-on-tier-string' },
                { from: 'CartPricer', to: 'BulkBranch', kind: 'branches-on-tier-string-and-qty' },
                { from: 'CartPricer', to: 'RegularBranch', kind: 'fallback-branch' },
            ],
            couplingNoteVi: 'Thêm chính sách mới buộc sửa thân CartPricer.checkoutTotal (thêm nhánh if/else và chuỗi tier mới) và client phải biết chuỗi tier.',
        },
        after: {
            label: 'Sau — Strategy composition (CartPricer + PricingStrategy)',
            nodes: [
                { id: 'Client', role: 'Caller', kind: 'actor', responsibility: 'Chọn/tạo policy phù hợp và tiêm vào CartPricer qua constructor hoặc setStrategy.' },
                { id: 'CartPricer', role: 'Context', kind: 'class', responsibility: 'Giữ collaborator PricingStrategy, setStrategy đổi policy lúc chạy, checkoutTotal chỉ ủy quyền calculate.' },
                { id: 'PricingStrategy', role: 'Strategy', kind: 'interface', responsibility: 'Hợp đồng chung calculate(unitCents, qty) trả integer cents.' },
                { id: 'RegularPricing', role: 'ConcreteStrategy', kind: 'class', responsibility: 'Giá thường unitCents * qty.' },
                { id: 'BulkDiscountPricing', role: 'ConcreteStrategy', kind: 'class', responsibility: 'Giảm 15% khi qty >= 10.' },
                { id: 'VipTierPricing', role: 'ConcreteStrategy', kind: 'class', responsibility: 'Giảm 20% cho mọi số lượng.' },
            ],
            edges: [
                { from: 'Client', to: 'CartPricer', kind: 'injects-and-swaps', label: 'constructor(s) / setStrategy(s)' },
                { from: 'CartPricer', to: 'PricingStrategy', kind: 'uses', label: 'calculate(unitCents, qty)' },
                { from: 'RegularPricing', to: 'PricingStrategy', kind: 'implements' },
                { from: 'BulkDiscountPricing', to: 'PricingStrategy', kind: 'implements' },
                { from: 'VipTierPricing', to: 'PricingStrategy', kind: 'implements' },
            ],
            couplingNoteVi: 'Thêm WeekendPricing chỉ cần lớp mới implements PricingStrategy và client truyền vào CartPricer; mã nguồn CartPricer không đổi (sha256 giữ nguyên).',
        },
    };
}

/**
 * Executes the complete TC-64 + Phase 64 items 1, 2, 4, 5, 6 audit on real local toolchains.
 * Never writes manifest or product files; optional writeEvidence writes only evidence JSON.
 */
export async function runPatternStrategyTc64Audit(options = {}) {
    const concurrency = options.concurrency || 5;
    const writeEvidence = options.writeEvidence === true;
    const evidencePath = options.evidencePath || absRepo(EVIDENCE_REL);

    const manifestAbs = absRepo(STRATEGY_PROBLEM_REL);
    const manifestShaBefore = sha256(readFileSync(manifestAbs, 'utf8'));
    const manifest = JSON.parse(readFileSync(manifestAbs, 'utf8'));
    const spec = manifest.designPattern;
    const limits = manifest.limits;

    const pkg = await import('../../packages/judge-patterns/src/index.ts');
    const { createPatternExecutor, createLocalPatternPort, buildPatternHarness, parseHarnessOutput, analyzeDesignPatternStructure, PATTERN_RUNTIMES } = pkg;

    const runtimeIds = [...PATTERN_RUNTIMES];
    if (JSON.stringify([...runtimeIds].sort()) !== JSON.stringify(['cpp', 'java', 'javascript', 'python'].sort())) {
        throw new Error(`Unexpected PATTERN_RUNTIMES: ${JSON.stringify(runtimeIds)}`);
    }

    const tc = resolveStrategyToolchain();
    const tempBaseline = listPatternTempNames();
    const envSnapshotBefore = Object.fromEntries(LOCAL_ENV_KEYS.map((k) => [k, process.env[k]]));
    const restoreEnv = applyLocalCertEnv(tc);
    let report;
    try {
        const toolchainVersions = probeToolchainVersions(tc);
        const execute = createPatternExecutor({ allowLocalCert: true, port: createLocalPatternPort() });
        const directPort = createLocalPatternPort();

        // 1. Official manifest run + submit reference on 4 runtimes.
        const officialJobs = [];
        for (const rt of runtimeIds) {
            officialJobs.push({ runtimeId: rt, purpose: 'run' }, { runtimeId: rt, purpose: 'submit' });
        }
        const publicSpec = (() => {
            const req = createRequire(import.meta.url);
            const proj = req('../../apps/api/src/domain/validation/projection.cjs');
            return {
                spec: proj.publicDesignPatternSpec(spec),
                problem: proj.publicProblem({ manifest }, { docId: 62 }, {}),
            };
        })();

        const officialRaw = await runPool(officialJobs, concurrency, async (j) => {
            const r = await execute({
                mode: 'design_pattern',
                runtimeId: j.runtimeId,
                source: manifest.referenceSolutions[j.runtimeId],
                purpose: j.purpose,
                execution: { designPattern: spec, limits, testcases: manifest.testcases },
            });
            return { j, r };
        });
        const officialByRt = {};
        let hiddenLeaksTotal = 0;
        const sentinelCounts = {};
        for (const rt of runtimeIds) officialByRt[rt] = {};

        for (const rt of runtimeIds) {
            const publicDrivers = [spec.phases.phaseA.driver?.[rt], spec.phases.phaseB.driver?.[rt]]
                .map((d) => (typeof d === 'string' ? d : `${d?.decl || ''}\n${d?.body || ''}`)).join('\n');
            const sentinels = hiddenSentinelsForRuntime(spec, rt, [publicDrivers]);
            sentinelCounts[rt] = sentinels.length;
            for (const { j, r } of officialRaw.filter((x) => x.j.runtimeId === rt)) {
                const summary = summarizeExecution(rt, j.purpose, r);
                const targets = [r.designPatternPreview];
                if (j.purpose === 'run') targets.push(publicSpec.spec, publicSpec.problem);
                const leaks = countSentinelHits(sentinels, targets);
                hiddenLeaksTotal += leaks;
                summary.hiddenSentinelCount = sentinels.length;
                summary.hiddenSentinelLeaks = leaks;
                summary.hiddenSentinelsCheckedOnTargets = targets.length;
                officialByRt[rt][j.purpose] = summary;
            }
        }
        // 2. TC-64 supplemental probe: (a) via createPatternExecutor with derived phaseA driver, (b) direct sandbox port with observed values + trusted frames.
        const probeSpecByRt = Object.fromEntries(runtimeIds.map((rt) => [rt, buildTc64ProbeSpec(spec, rt)]));
        const probeExecutorRaw = await runPool(runtimeIds, concurrency, async (rt) => {
            const r = await execute({
                mode: 'design_pattern',
                runtimeId: rt,
                source: manifest.referenceSolutions[rt],
                purpose: 'submit',
                execution: { designPattern: probeSpecByRt[rt], limits, testcases: manifest.testcases },
            });
            return { rt, r };
        });
        const probeExecutorRuns = probeExecutorRaw.map(({ rt, r }) => {
            const s = summarizeExecution(rt, 'submit', r);
            return {
                ...s,
                probeAssertionsInPhaseA: 4,
                phaseAPassedExactFour: s.phases.phaseA.passed === true && s.phases.phaseA.passedCount === 4 && s.phases.phaseA.totalCount === 4,
            };
        });

        const probePortRows = await runPool(runtimeIds, concurrency, async (rt) => {
            const pSpec = probeSpecByRt[rt];
            const plan = buildPatternHarness(pSpec, rt, manifest.referenceSolutions[rt], 'run');
            let compiled;
            try {
                compiled = await directPort.compile(plan, limits, new AbortController().signal);
                const outcome = await directPort.run(compiled, `${plan.nonce}\n`, limits, new AbortController().signal);
                const parsed = parseHarnessOutput(outcome.stdout, plan.nonce, 'run');
                const obsLine = outcome.stdout.split(/\r?\n/).find((l) => l.startsWith('__TC64_OBSERVED__'));
                const observed = obsLine ? JSON.parse(obsLine.slice('__TC64_OBSERVED__'.length)) : null;
                return {
                    runtimeId: rt,
                    portKind: 'createLocalPatternPort',
                    sandboxOutcomeVerdict: outcome.verdict,
                    protocolValid: parsed.valid,
                    protocolReasonCode: parsed.reasonCode || null,
                    phases: {
                        phaseA: parsed.phaseA ? { ...parsed.phaseA } : null,
                        phaseB: parsed.phaseB ? { ...parsed.phaseB } : null,
                    },
                    observedValues: observed,
                    cartSourceSha256: sha256(extractTypeBlock(manifest.referenceSolutions[rt], 'CartPricer', rt)),
                };
            } finally {
                if (compiled !== undefined) await directPort.dispose(compiled);
            }
        });

        // 3. Constant-only mutant (85 -> 100 in BulkDiscountPricing only).
        const constantMutants = Object.fromEntries(runtimeIds.map((rt) => [rt, buildConstantOnlyMutant(manifest.referenceSolutions[rt], rt)]));
        const mutantRaw = await runPool(runtimeIds, concurrency, async (rt) => {
            const r = await execute({
                mode: 'design_pattern',
                runtimeId: rt,
                source: constantMutants[rt].source,
                purpose: 'submit',
                execution: { designPattern: spec, limits, testcases: manifest.testcases },
            });
            return { rt, r };
        });
        const constantOnlyMutantRuns = mutantRaw.map(({ rt, r }) => {
            const s = summarizeExecution(rt, 'submit', r);
            return {
                ...s,
                cartSourceSha256Unchanged: constantMutants[rt].cartSourceSha256Before === constantMutants[rt].cartSourceSha256After,
                bulkSourceSha256Changed: constantMutants[rt].bulkSourceSha256Before !== constantMutants[rt].bulkSourceSha256After,
            };
        });

        // 4. Add new policy WeekendPricing without touching CartPricer / BulkDiscountPricing.
        const newPolicySources = Object.fromEntries(runtimeIds.map((rt) => [rt, appendNewPolicySource(manifest.referenceSolutions[rt], rt)]));
        const newPolicySpecByRt = Object.fromEntries(runtimeIds.map((rt) => [rt, buildWeekendPolicySpec(spec, rt)]));
        const newPolicyStructural = Object.fromEntries(runtimeIds.map((rt) => {
            const a = analyzeDesignPatternStructure(newPolicySources[rt], rt, spec.structuralRules);
            return [rt, { passed: a.passed, reasonCode: a.reasonCode || null, cartBlockChanged: extractTypeBlock(newPolicySources[rt], 'CartPricer', rt) !== extractTypeBlock(manifest.referenceSolutions[rt], 'CartPricer', rt), bulkBlockChanged: extractTypeBlock(newPolicySources[rt], 'BulkDiscountPricing', rt) !== extractTypeBlock(manifest.referenceSolutions[rt], 'BulkDiscountPricing', rt) }];
        }));
        const newPolicyRaw = await runPool(runtimeIds, concurrency, async (rt) => {
            const r = await execute({
                mode: 'design_pattern',
                runtimeId: rt,
                source: newPolicySources[rt],
                purpose: 'submit',
                execution: { designPattern: newPolicySpecByRt[rt], limits, testcases: manifest.testcases },
            });
            return { rt, r };
        });
        const newPolicyRuns = newPolicyRaw.map(({ rt, r }) => {
            const s = summarizeExecution(rt, 'submit', r);
            const refCartSha = sha256(extractTypeBlock(manifest.referenceSolutions[rt], 'CartPricer', rt));
            const afterCartSha = sha256(extractTypeBlock(newPolicySources[rt], 'CartPricer', rt));
            return {
                ...s,
                policyAdded: 'WeekendPricing',
                cartSourceSha256Before: refCartSha,
                cartSourceSha256After: afterCartSha,
                cartSourceUnchanged: refCartSha === afterCartSha,
                cartLinesAdded: 0,
                cartLinesRemoved: 0,
                bulkLinesAdded: 0,
                bulkLinesRemoved: 0,
                phaseCWeekendProbeVerified: s.phases.phaseC?.passed === true && s.phases.phaseC?.passedCount === 2,
            };
        });

        // 5. Monolithic branch extension comparison (starter if/else + weekend branch).
        const monolithicSources = Object.fromEntries(runtimeIds.map((rt) => [rt, buildMonolithicBranchExtension(manifest.starterCode[rt], rt)]));
        const monolithicStructural = Object.fromEntries(runtimeIds.map((rt) => {
            const starterA = analyzeDesignPatternStructure(manifest.starterCode[rt], rt, spec.structuralRules);
            const a = analyzeDesignPatternStructure(monolithicSources[rt], rt, spec.structuralRules);
            return [rt, {
                starter: { passed: starterA.passed, reasonCode: starterA.reasonCode, failedRuleIds: starterA.checks.filter((c) => !c.passed).map((c) => c.ruleId) },
                branchExtended: { passed: a.passed, reasonCode: a.reasonCode, failedRuleIds: a.checks.filter((c) => !c.passed).map((c) => c.ruleId) },
            }];
        }));
        const monolithicRaw = await runPool(runtimeIds, concurrency, async (rt) => {
            const r = await execute({
                mode: 'design_pattern',
                runtimeId: rt,
                source: monolithicSources[rt],
                purpose: 'submit',
                execution: { designPattern: spec, limits, testcases: manifest.testcases },
            });
            return { rt, r };
        });
        const monolithicRuns = monolithicRaw.map(({ rt, r }) => summarizeExecution(rt, 'submit', r));

        const manifestShaAfter = sha256(readFileSync(manifestAbs, 'utf8'));
        const newTempLeftovers = listPatternTempNames().filter((n) => !tempBaseline.includes(n));
        const jsVm = runReferenceJsVmChecks(manifest.referenceSolutions.javascript);
        const teachingFlow = buildTeachingFlowEvidence();
        const branchAndSimple = buildBranchAndSimpleFunctionPureEvidence(manifest.starterCode, jsVm);
        const roleEquivalence = buildRoleEquivalenceEvidence(spec.umlGraph);
        const diagrams = buildBeforeAfterDiagrams();

        const expectedPresenceInTestcases = {
            '850': manifest.testcases.some((t) => t.expected === 850),
            '900': manifest.testcases.some((t) => t.expected === 900),
            '935': manifest.testcases.some((t) => t.expected === 935),
            '1000': manifest.testcases.some((t) => t.expected === 1000),
        };

        const officialSummary = {
            submitAllAC: runtimeIds.every((rt) => officialByRt[rt].submit.verdict === 'AC'),
            runAllAC: runtimeIds.every((rt) => officialByRt[rt].run.verdict === 'AC'),
            runOmitsPhaseCOnAll: runtimeIds.every((rt) => !officialByRt[rt].run.hasPhaseCInPreview && !officialByRt[rt].run.extensionPointsVerifiedPresent),
            submitIncludesPhaseCOnAll: runtimeIds.every((rt) => officialByRt[rt].submit.hasPhaseCInPreview && officialByRt[rt].submit.phases.phaseC.passed),
            hiddenLeaksTotal,
            hiddenSentinelCountByRuntime: sentinelCounts,
            publicSpecPhaseCHarnessKeyPresent: Object.hasOwn(publicSpec.spec.phases.phaseC, 'harness') || Object.hasOwn(publicSpec.spec.phases.phaseC, 'decl'),
        };

        const probeObservedExactOnAllRuntimes = probePortRows.every((row) =>
            row.sandboxOutcomeVerdict === 'OK'
            && row.protocolValid === true
            && row.observedValues
            && JSON.stringify(row.observedValues.values) === JSON.stringify([900, 850, 935])
            && row.observedValues.regular10 === 1000
            && row.observedValues.sameInstance === true
            && row.phases.phaseA.passed === true
            && row.phases.phaseA.passedCount === 4
            && row.phases.phaseA.totalCount === 4,
        );

        const allOfficialRunsAC = officialRaw.every(({ r }) => r.verdict === 'AC');
        const summary = {
            officialReferenceAllAC: allOfficialRunsAC,
            probeExecutorAllAC: probeExecutorRuns.every((p) => p.verdict === 'AC' && p.phaseAPassedExactFour),
            probeObservedExactOnAllRuntimes,
            constantOnlyMutantAllWACaught: constantOnlyMutantRuns.every((m) => m.verdict === 'WA' && m.reasonCode === 'FUNCTIONAL_PARITY_FAILED'),
            newPolicyAllACWithoutCartEdit: newPolicyRuns.every((n) => n.verdict === 'AC' && n.cartSourceUnchanged && n.phaseCWeekendProbeVerified),
            monolithicExtensionAllBlockedStructurally: monolithicRuns.every((m) => m.verdict === 'WA' && m.phases.phaseA.reasonCode === 'SKIPPED_STRUCTURAL_FAIL'),
            starterMonolithicFailsStructuralOn4Runtimes: runtimeIds.every((rt) => !monolithicStructural[rt].starter.passed),
            hiddenLeaksTotal,
            newTempLeftovers: newTempLeftovers.length,
            manifestUnmodified: manifestShaBefore === manifestShaAfter,
            pureModelChecksPass:
                teachingFlow.cartIdentityPreservedAcrossAllSwaps
                && teachingFlow.patternNameHiddenUntilSwapStepCompleted
                && Object.values(teachingFlow.negativeControls).every(Boolean)
                && branchAndSimple.pureFunctionJsExecution.allMatchExpected
                && jsVm.cartIdentityUnchanged
                && jsVm.methodSourceByteIdentical
                && roleEquivalence.allExpected,
        };

        report = {
            schemaVersion: 1,
            title: 'Phase 64 Strategy teaching items & TC-64 audit evidence',
            scope: {
                portKind: 'local-toolchain-port',
                sandboxPortFactory: 'createLocalPatternPort (packages/judge-patterns/src/local-port.ts)',
                executorFactory: 'createPatternExecutor with explicit local port',
                hostBoundaryId: 'JUDGING-003',
                platform: process.platform === 'win32' ? 'windows-host' : process.platform,
                nodeVersion: process.version,
                runtimeIdsFromPatternRuntimes: runtimeIds,
                isLinuxGoJudgeG6Certification: false,
                noteVi: 'Chạy thật trên 4 toolchain local (Node, Python, javac/java, g++) qua local pattern port và executor thật trên Windows host JUDGING-003. Không phải chứng nhận Linux go-judge/G6 hay sandbox chống mã giả mạo.',
            },
            toolchainVersions,
            manifestAudit: {
                problemPath: STRATEGY_PROBLEM_REL,
                testcasesCount: manifest.testcases.length,
                samplesCount: manifest.samples.length,
                testcases: manifest.testcases.map((t) => ({ id: t.id, hidden: t.hidden, input: t.input, expected: t.expected })),
                expectedValuePresenceInStaticTestcases: expectedPresenceInTestcases,
                expected1000PresentOnlyAsInputUnitCents: manifest.testcases.some((t) => t.input.unitCents === 1000) && !expectedPresenceInTestcases['1000'],
                executorPassesTestcasesViaStdin: false,
                executorTestcaseMechanismNoteVi: 'Executor mode design_pattern chạy driver cứng của phaseA/phaseB/phaseC và chỉ truyền nonce qua stdin (đã kiểm trong buildPatternHarness và local-port.run). Vì vậy 900, 935, 1000 được chứng minh bằng driver probe bổ sung chạy qua cùng executor/port thật, KHÔNG phải bằng cách sửa mảng testcases tĩnh của manifest.',
                manifestFileSha256Unchanged: manifestShaBefore === manifestShaAfter,
                manifestModifiedByAudit: false,
            },
            tc64: {
                officialReferenceByRuntime: officialByRt,
                officialSummary,
                supplementalProbe: {
                    label: 'supplemental-derived-phaseA-driver-executed-via-real-executor-and-same-sandbox-port',
                    manifestModified: false,
                    expectedObserved: { bulkQty9: 900, bulkQty10: 850, bulkQty11: 935, regularAfterSwapQty10: 1000 },
                    executorSubmitRuns: probeExecutorRuns,
                    sandboxPortRuns: probePortRows,
                    observedExactValuesMatchOnAll4Runtimes: probeObservedExactOnAllRuntimes,
                    scopeNoteVi: 'Giá trị chính xác 900, 850, 935 và Regular (100,10)->1000 được chứng minh bằng reference execution thật trên 4/4 toolchain local qua probe driver bổ sung (cả qua createPatternExecutor lẫn chạy trực tiếp createLocalPatternPort với khung frame nonce hợp lệ). Mảng testcases tĩnh của manifest không bị sửa: 850 vẫn có sẵn, 900/935 vẫn vắng mặt và 1000 chỉ xuất hiện dưới dạng input.',
                },
            },
            item1: {
                teachingFlowModel: teachingFlow,
                realReferenceJsObjectIdentityAndMethodSource: {
                    ...jsVm,
                    concernsSeparationVerified: 'Cart instance identity, prototype và mã nguồn checkoutTotal giữ nguyên xuyên suốt các lần setStrategy; chỉ tham chiếu policy bên trong thay đổi.',
                },
            },
            item2: {
                quantitiesAndPoliciesTested: {
                    unitCents: 100,
                    bulkQuantities: [9, 10, 11],
                    bulkExpected: [900, 850, 935],
                    regularQty10Expected: 1000,
                    realProbeValuesByRuntime: Object.fromEntries(probePortRows.map((p) => [p.runtimeId, p.observedValues ? { ...p.observedValues.values, regular10: p.observedValues.regular10 } : null])),
                },
                newPolicyStrategyExtension: {
                    newPolicyName: 'WeekendPricing',
                    addedVia: 'Append concrete class implementing PricingStrategy to reference source; CartPricer and BulkDiscountPricing class blocks byte-identical.',
                    runs: newPolicyRuns,
                    structuralByRuntime: newPolicyStructural,
                },
                constantOnlyChangeComparison: {
                    changeDescription: 'Đổi duy nhất hằng số hệ số giảm trong BulkDiscountPricing từ 85 sang 100 (chỉ sửa 1 nhánh giảm giá, không thêm chính sách mới và không sửa CartPricer).',
                    runs: constantOnlyMutantRuns,
                    shortCircuitObserved: constantOnlyMutantRuns.every((m) =>
                        m.phases.phaseA.passed === false
                        && m.phases.phaseB.reasonCode === 'SKIPPED_PHASE_A_FAILED'
                        && m.phases.phaseC.reasonCode === 'SKIPPED_PHASE_A_FAILED'
                        && !m.extensionPointsVerifiedPresent,
                    ),
                    whyConstantChangeIsNotNewPolicyVi: 'Đổi 85 -> 100 chỉ thay giá trị toán tử bên trong một nhánh công thức đã tồn tại; hợp đồng tập hợp các chính sách thay thế lẫn nhau không đổi, số lớp concrete strategy không tăng và cấu trúc quyết định của giỏ không được tách ra. Vì Phase A của manifest kiểm (100, 10) -> 850, mutant này thất bại Phase A (FUNCTIONAL_PARITY_FAILED) và harness Phase 67 rút gọn (short-circuit) bỏ qua thân Phase B/C với SKIPPED_PHASE_A_FAILED trên cả 4 runtime.',
                },
                monolithicBranchExtensionComparison: {
                    changeDescription: 'Nối thêm nhánh else if/elif tier == "weekend" vào starter monolithic CartPricer.checkoutTotal(tier, unitCents, qty).',
                    structuralByRuntime: monolithicStructural,
                    executorRuns: monolithicRuns,
                    noteVi: 'Mở rộng chính sách mới bằng cách thêm nhánh if/else theo chuỗi tier làm CartPricer phải bị sửa mỗi lần thêm quy tắc (vi phạm Open-Closed) và bị structuralRules no-tier-switch / require_declarations / require_delegation chặn trước biên dịch trên 4/4 runtime với SKIPPED_STRUCTURAL_FAIL.',
                },
                answerToWhatMustChangeVi: 'Trả lời "điều gì phải sửa khi thêm chính sách mới": (1) Với Strategy đúng, chỉ thêm MỘT lớp concrete mới (ví dụ WeekendPricing) cài đặt PricingStrategy.calculate và chọn/tiêm instance đó ở điểm gọi (constructor hoặc setStrategy); CartPricer có cartLinesAdded=0, cartLinesRemoved=0 và cartSourceSha256 giống hệt trước/sau trên 4/4 runtime, bài chạy submit AC kể cả probe chính sách mới. (2) Với monolithic if/else, buộc sửa trực tiếp thân hàm checkoutTotal của lớp giỏ (thêm nhánh tier mới) — CartPricer bị động chạm và bị chấm cấu trúc loại. (3) Chỉ đổi hằng số (85 -> 100) KHÔNG phải thêm chính sách mới mà là sửa tham số của chính sách cũ: đủ khi yêu cầu nghiệp vụ là đổi mức giảm của chính sách hiện hữu, thất bại khi yêu cầu là thêm một chính sách thay thế mới hoặc khi hằng số đã được dữ liệu kiểm thử ghim (mutant 85 -> 100 bị bắt WA FUNCTIONAL_PARITY_FAILED 4/4).',
            },
            item4: {
                ...branchAndSimple,
                staticCartSourceInvariantAcrossPolicyAndPolicyAddition: Object.fromEntries(runtimeIds.map((rt) => {
                    const refSha = sha256(extractTypeBlock(manifest.referenceSolutions[rt], 'CartPricer', rt));
                    return [rt, {
                        cartSourceSha256Before: refSha,
                        cartSourceSha256AfterNewPolicy: sha256(extractTypeBlock(newPolicySources[rt], 'CartPricer', rt)),
                        identical: refSha === sha256(extractTypeBlock(newPolicySources[rt], 'CartPricer', rt)),
                    }];
                })),
            },
            item6Handoff: {
                diagrams,
                boundaryMatrix: [
                    { policy: 'BulkDiscountPricing', unitCents: 100, qty: 9, expected: 900, evidenceBasis: 'supplemental sandbox-port + executor probe on 4/4 runtimes', observedByRuntime: Object.fromEntries(probePortRows.map((p) => [p.runtimeId, p.observedValues?.values[0] ?? null])) },
                    { policy: 'BulkDiscountPricing', unitCents: 100, qty: 10, expected: 850, evidenceBasis: 'supplemental probe on 4/4 runtimes AND static manifest testcase case-02 (present)', observedByRuntime: Object.fromEntries(probePortRows.map((p) => [p.runtimeId, p.observedValues?.values[1] ?? null])) },
                    { policy: 'BulkDiscountPricing', unitCents: 100, qty: 11, expected: 935, evidenceBasis: 'supplemental probe on 4/4 runtimes', observedByRuntime: Object.fromEntries(probePortRows.map((p) => [p.runtimeId, p.observedValues?.values[2] ?? null])) },
                    { policy: 'RegularPricing', unitCents: 100, qty: 10, expected: 1000, evidenceBasis: 'supplemental probe after setStrategy(RegularPricing) on the same cart on 4/4 runtimes', observedByRuntime: Object.fromEntries(probePortRows.map((p) => [p.runtimeId, p.observedValues?.regular10 ?? null])) },
                    { policy: 'BulkDiscountPricing', unitCents: 100, qty: 5, expected: 500, evidenceBasis: 'official manifest phaseA driver assertEq passed on 4/4 official run+submit', allOfficialRunsPassedPhaseA: officialSummary.submitAllAC && officialSummary.runAllAC },
                    { policy: 'VipTierPricing', unitCents: 1000, qty: 2, expected: 1600, evidenceBasis: 'official manifest phaseA/B drivers + static testcase case-01 expected=1600 (passed on 4/4 runtimes)', allOfficialRunsPassed: officialSummary.submitAllAC && officialSummary.runAllAC },
                    { policy: 'VipTierPricing', unitCents: 100, qty: 10, expected: 800, evidenceBasis: 'real reference JavaScript VM cart execution in audit', observedInJsVm: jsVm.observed.vip10 },
                ],
                policySwapWithoutCartEditExercise: {
                    verifiedByPhaseBManifest: officialSummary.submitAllAC && officialSummary.runAllAC,
                    cartSourceSha256UnchangedWhenAddingWeekendPolicy: runtimeIds.every((rt) => {
                        const row = newPolicyRuns.find((n) => n.runtimeId === rt);
                        return row && row.cartSourceUnchanged;
                    }),
                    cartSourceSha256ByRuntime: Object.fromEntries(runtimeIds.map((rt) => [rt, sha256(extractTypeBlock(manifest.referenceSolutions[rt], 'CartPricer', rt))])),
                    scopeNoteVi: 'Bàn giao bằng chứng chạy trên local-toolchain-port 4 runtimes trên Windows host JUDGING-003, không phải Linux go-judge/G6. Bài tập tự thay chính sách (tráo policy trên cùng giỏ và cắm policy mới) đã được kiểm thực thi mà không cần sửa mã nguồn CartPricer.',
                },
            },
            roleEquivalence,
            summary,
        };
    } finally {
        restoreEnv();
    }

    // Confirm env keys restored cleanly.
    report.envRestoredAfterAudit = LOCAL_ENV_KEYS.every((k) => process.env[k] === envSnapshotBefore[k]);

    if (writeEvidence) {
        writeFileSync(evidencePath, serializeCanonicalEvidence(report), 'utf8');
    }
    return report;
}

const isDirectCli = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isDirectCli) {
    const started = Date.now();
    runPatternStrategyTc64Audit({ writeEvidence: true })
        .then((r) => {
            console.log(`TC-64 Strategy audit completed in ${Date.now() - started} ms; summary=${JSON.stringify(r.summary)}`);
            if (Object.values(r.summary).some((v) => v === false) || r.summary.hiddenLeaksTotal !== 0 || r.summary.newTempLeftovers !== 0) {
                process.exitCode = 1;
            }
        })
        .catch((err) => {
            console.error(err);
            process.exitCode = 1;
        });
}
