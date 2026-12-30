/**
 * Phase 68 / TC-68 pure domain model for test-protected refactoring.
 *
 * Every step's source string is compiled and executed for real (via Function constructor on
 * repo-authored constant strings — pure computation, browser-safe, no node:* imports).
 * Characterization tests compare BOTH return values and notification side-effect logs.
 */
import { deepClone, deepEqual, deepFreeze, immutableSnapshot } from './snapshot-utils.mjs';

export const BOUNDARY_CASES = deepFreeze([
    { id: 'lower-boundary', label: 'Giá trị biên dưới (đúng ngưỡng 5.000 xu bắt đầu SILVER)', input: { orderId: 'B-LOW', subtotalCents: 5000, coupon: 'NONE' } },
    { id: 'upper-boundary', label: 'Giá trị biên trên (19.999 xu cuối dải SILVER ngay dưới ngưỡng GOLD 20.000)', input: { orderId: 'B-UP', subtotalCents: 19999, coupon: 'NONE' } },
    { id: 'exception-freeze', label: 'Trường hợp ngoại lệ (coupon FREEZE chặn khuyến mãi dù subtotal 25.000 vượt GOLD)', input: { orderId: 'B-EXC', subtotalCents: 25000, coupon: 'FREEZE' } },
]);

export const EXPECTED_BASELINE = deepFreeze({
    'lower-boundary': {
        result: { subtotalCents: 5000, discountCents: 250, payableCents: 4750, tier: 'SILVER' },
        notifications: ['quote:received:5000', 'notify:promo:SILVER:250', 'notify:receipt:4750'],
    },
    'upper-boundary': {
        result: { subtotalCents: 19999, discountCents: 999, payableCents: 19000, tier: 'SILVER' },
        notifications: ['quote:received:19999', 'notify:promo:SILVER:999', 'notify:receipt:19000'],
    },
    'exception-freeze': {
        result: { subtotalCents: 25000, discountCents: 0, payableCents: 25000, tier: 'FROZEN' },
        notifications: ['quote:received:25000', 'notify:promo-suppressed:FREEZE', 'notify:receipt:25000'],
    },
});

export const NEW_POLICY_CASES = deepFreeze([
    {
        id: 'flash-10000',
        label: 'Chính sách mới FLASH 15% khi coupon FLASH (không có trong nhánh cũ ban đầu)',
        input: { orderId: 'N-1', subtotalCents: 10000, coupon: 'FLASH' },
        expected: {
            result: { subtotalCents: 10000, discountCents: 1500, payableCents: 8500, tier: 'FLASH' },
            notifications: ['quote:received:10000', 'notify:flash:1500', 'notify:receipt:8500'],
        },
    },
    {
        id: 'flash-no-coupon-unaffected',
        label: 'Chính sách FLASH không làm nhiễu đơn không dùng mã FLASH (25.000 vẫn GOLD 10%)',
        input: { orderId: 'N-2', subtotalCents: 25000, coupon: 'NONE' },
        expected: {
            result: { subtotalCents: 25000, discountCents: 2500, payableCents: 22500, tier: 'GOLD' },
            notifications: ['quote:received:25000', 'notify:promo:GOLD:2500', 'notify:receipt:22500'],
        },
    },
]);

// Step 0: legacy multi-branch code (allowed for pre-refactor illustration).
export const LEGACY_STEP0_SOURCE = [
    'function createModule() {',
    '    function evaluateLegacyQuote(ctx) {',
    '        const notifications = [];',
    '        notifications.push("quote:received:" + ctx.subtotalCents);',
    '        let discountCents;',
    '        let tier;',
    '        if (ctx.coupon === "FREEZE") {',
    '            discountCents = 0;',
    '            tier = "FROZEN";',
    '            notifications.push("notify:promo-suppressed:FREEZE");',
    '        } else if (ctx.subtotalCents >= 20000) {',
    '            discountCents = Math.floor(ctx.subtotalCents * 10 / 100);',
    '            tier = "GOLD";',
    '            notifications.push("notify:promo:" + tier + ":" + discountCents);',
    '        } else if (ctx.subtotalCents >= 5000) {',
    '            discountCents = Math.floor(ctx.subtotalCents * 5 / 100);',
    '            tier = "SILVER";',
    '            notifications.push("notify:promo:" + tier + ":" + discountCents);',
    '        } else {',
    '            discountCents = 0;',
    '            tier = "BASE";',
    '            notifications.push("notify:promo:" + tier + ":" + discountCents);',
    '        }',
    '        const payableCents = ctx.subtotalCents - discountCents;',
    '        notifications.push("notify:receipt:" + payableCents);',
    '        return { result: { subtotalCents: ctx.subtotalCents, discountCents: discountCents, payableCents: payableCents, tier: tier }, notifications: notifications };',
    '    }',
    '    return { evaluateQuote: evaluateLegacyQuote, callerEntry: "legacy" };',
    '}',
].join('\n');

// Policy registry source: Step 3 -> Step 4 inserts pure registration lines only (0 removed lines).
function buildRegistrySource(includeFlash) {
    const lines = [
        'function makePolicies() {',
        '    const freezePolicy = { id: "FREEZE", matches: function (ctx) { return ctx.coupon === "FREEZE"; }, apply: function (ctx) { return { discountCents: 0, tier: "FROZEN", notification: "notify:promo-suppressed:FREEZE" }; } };',
        '    const goldPolicy = { id: "GOLD", matches: function (ctx) { return ctx.subtotalCents >= 20000; }, apply: function (ctx) { var d = Math.floor(ctx.subtotalCents * 10 / 100); return { discountCents: d, tier: "GOLD", notification: "notify:promo:GOLD:" + d }; } };',
        '    const silverPolicy = { id: "SILVER", matches: function (ctx) { return ctx.subtotalCents >= 5000; }, apply: function (ctx) { var d = Math.floor(ctx.subtotalCents * 5 / 100); return { discountCents: d, tier: "SILVER", notification: "notify:promo:SILVER:" + d }; } };',
        '    const basePolicy = { id: "BASE", matches: function () { return true; }, apply: function () { return { discountCents: 0, tier: "BASE", notification: "notify:promo:BASE:0" }; } };',
        '    const policies = [freezePolicy, goldPolicy, silverPolicy, basePolicy];',
        ...(includeFlash
            ? [
                '    const flashPolicy = { id: "FLASH", matches: function (ctx) { return ctx.coupon === "FLASH"; }, apply: function (ctx) { var d = Math.floor(ctx.subtotalCents * 15 / 100); return { discountCents: d, tier: "FLASH", notification: "notify:flash:" + d }; } };',
                '    policies.splice(1, 0, flashPolicy);',
            ]
            : []),
        '    return policies;',
        '}',
        'function createPolicyRegistry() {',
        '    const policies = makePolicies();',
        '    function select(ctx) {',
        '        for (const policy of policies) { if (policy.matches(ctx)) return policy; }',
        '        throw new Error("no policy matched");',
        '    }',
        '    return { select: select, listIds: function () { return policies.map(function (p) { return p.id; }); } };',
        '}',
        'function createModule() {',
        '    const registry = createPolicyRegistry();',
        '    return { registry: registry, selectPolicy: function (ctx) { return registry.select(ctx); } };',
        '}',
    ];
    return lines.join('\n');
}

export const REGISTRY_SOURCE_STEP3 = buildRegistrySource(false);
export const REGISTRY_SOURCE_STEP4 = buildRegistrySource(true);

// Step 1: small policy strategy objects extracted for GOLD/SILVER/BASE via registry, but legacy
// branch chain is NOT removed yet (still handles FREEZE through legacyBranchDispatch fallback).
export const STEP1_SOURCE = [
    'function createModule() {',
    '    function legacyBranchDispatch(ctx) {',
    '        if (ctx.coupon === "FREEZE") {',
    '            return { discountCents: 0, tier: "FROZEN", notification: "notify:promo-suppressed:FREEZE" };',
    '        } else if (ctx.subtotalCents < 0) {',
    '            return { discountCents: 0, tier: "BASE", notification: "notify:promo:BASE:0" };',
    '        }',
    '        return null;',
    '    }',
    '    function evaluateQuote(ctx) {',
    '        const legacyFallback = legacyBranchDispatch(ctx);',
    '        let outcome;',
    '        if (legacyFallback !== null) {',
    '            outcome = legacyFallback;',
    '        } else {',
    '            outcome = ctx.subtotalCents >= 20000',
    '                ? { discountCents: Math.floor(ctx.subtotalCents * 10 / 100), tier: "GOLD", notification: "notify:promo:GOLD:" + Math.floor(ctx.subtotalCents * 10 / 100) }',
    '                : { discountCents: ctx.subtotalCents >= 5000 ? Math.floor(ctx.subtotalCents * 5 / 100) : 0, tier: ctx.subtotalCents >= 5000 ? "SILVER" : "BASE", notification: ctx.subtotalCents >= 5000 ? "notify:promo:SILVER:" + Math.floor(ctx.subtotalCents * 5 / 100) : "notify:promo:BASE:0" };',
    '        }',
    '        const discountCents = outcome.discountCents;',
    '        const payableCents = ctx.subtotalCents - discountCents;',
    '        const notifications = ["quote:received:" + ctx.subtotalCents, outcome.notification, "notify:receipt:" + payableCents];',
    '        return { result: { subtotalCents: ctx.subtotalCents, discountCents: discountCents, payableCents: payableCents, tier: outcome.tier }, notifications: notifications };',
    '    }',
    '    return { evaluateQuote: evaluateQuote, callerEntry: "partial-strategy-with-legacy-fallback" };',
    '}',
].join('\n');

// Step 2: caller entry switched to strategy-based module (registry.select) for ALL policies,
// while legacy if/else chain remains only inside compatibility wrapper legacyQuote.
export const STEP2_SOURCE = [
    'function createModule(createPolicyRegistry) {',
    '    const registry = createPolicyRegistry();',
    '    function legacyBranchEvaluate(ctx) {',
    '        if (ctx.coupon === "FREEZE") {',
    '            return { result: { subtotalCents: ctx.subtotalCents, discountCents: 0, payableCents: ctx.subtotalCents, tier: "FROZEN" }, notifications: ["quote:received:" + ctx.subtotalCents, "notify:promo-suppressed:FREEZE", "notify:receipt:" + ctx.subtotalCents] };',
    '        } else {',
    '            return null;',
    '        }',
    '    }',
    '    function evaluateQuote(ctx) {',
    '        const policy = registry.select(ctx);',
    '        const outcome = policy.apply(ctx);',
    '        const discountCents = outcome.discountCents;',
    '        const payableCents = ctx.subtotalCents - discountCents;',
    '        const notifications = ["quote:received:" + ctx.subtotalCents, outcome.notification, "notify:receipt:" + payableCents];',
    '        return { result: { subtotalCents: ctx.subtotalCents, discountCents: discountCents, payableCents: payableCents, tier: outcome.tier }, notifications: notifications };',
    '    }',
    '    function legacyQuote(ctx) { return legacyBranchEvaluate(ctx); }',
    '    return { evaluateQuote: evaluateQuote, legacyQuote: legacyQuote, callerEntry: "strategy-dispatcher-with-compat-wrapper" };',
    '}',
].join('\n');

// Step 3 & Step 4 dispatcher (oldFlowSource): byte-for-byte identical between Step 3 and Step 4.
// Contains zero policy branches / coupon checks: delegates selection to registry.select(ctx).
export const OLD_FLOW_SOURCE = [
    'function createModule(registry) {',
    '    function evaluateQuote(ctx) {',
    '        const policy = registry.select(ctx);',
    '        const outcome = policy.apply(ctx);',
    '        const discountCents = outcome.discountCents;',
    '        const payableCents = ctx.subtotalCents - discountCents;',
    '        const notifications = ["quote:received:" + ctx.subtotalCents, outcome.notification, "notify:receipt:" + payableCents];',
    '        return { result: { subtotalCents: ctx.subtotalCents, discountCents: discountCents, payableCents: payableCents, tier: outcome.tier }, notifications: notifications };',
    '    }',
    '    return { evaluateQuote: evaluateQuote };',
    '}',
].join('\n');

export function compileFactory(source) {
    return new Function(`"use strict";\n${source}\nreturn createModule;`)();
}

export function instantiateStep(stepId) {
    if (stepId === 'step0') return compileFactory(LEGACY_STEP0_SOURCE)();
    if (stepId === 'step1') return compileFactory(STEP1_SOURCE)();
    if (stepId === 'step2') {
        const makeRegistry = new Function(`"use strict";\n${REGISTRY_SOURCE_STEP3}\nreturn createPolicyRegistry;`)();
        return compileFactory(STEP2_SOURCE)(makeRegistry);
    }
    if (stepId === 'step3') {
        const makeRegistry = new Function(`"use strict";\n${REGISTRY_SOURCE_STEP3}\nreturn createPolicyRegistry;`)();
        return compileFactory(OLD_FLOW_SOURCE)(makeRegistry());
    }
    if (stepId === 'step4') {
        const makeRegistry = new Function(`"use strict";\n${REGISTRY_SOURCE_STEP4}\nreturn createPolicyRegistry;`)();
        return compileFactory(OLD_FLOW_SOURCE)(makeRegistry());
    }
    throw new Error(`Unknown refactor step: ${stepId}`);
}

export function instantiateCustom(oldFlowSource, registrySource) {
    const makeRegistry = new Function(`"use strict";\n${registrySource}\nreturn createPolicyRegistry;`)();
    return compileFactory(oldFlowSource)(makeRegistry());
}

/** Characterization + new-policy test runner (pure result object, browser-safe). */
export function runRefactorTestSuite(mod, options = {}) {
    const includeNewPolicy = options.includeNewPolicy === true;
    const baseline = options.baseline || EXPECTED_BASELINE;
    const checks = [];
    for (const c of BOUNDARY_CASES) {
        const out = mod.evaluateQuote(c.input);
        const exp = baseline[c.id];
        checks.push({ id: `return-value:${c.id}`, category: 'return-value', passed: deepEqual(out.result, exp.result), expected: exp.result, actual: out.result });
        checks.push({ id: `notification-log:${c.id}`, category: 'notification-log', passed: deepEqual(out.notifications, exp.notifications), expected: exp.notifications, actual: out.notifications });
    }
    if (includeNewPolicy) {
        for (const nc of NEW_POLICY_CASES) {
            const out = mod.evaluateQuote(nc.input);
            checks.push({ id: `new-policy-return:${nc.id}`, category: 'new-policy-return', passed: deepEqual(out.result, nc.expected.result), expected: nc.expected.result, actual: out.result });
            checks.push({ id: `new-policy-notification:${nc.id}`, category: 'new-policy-notification', passed: deepEqual(out.notifications, nc.expected.notifications), expected: nc.expected.notifications, actual: out.notifications });
        }
    }
    const failedTests = checks.filter((c) => !c.passed).map((c) => ({ id: c.id, category: c.category, expected: c.expected, actual: c.actual }));
    return {
        testsPassed: failedTests.length === 0,
        total: checks.length,
        passed: checks.length - failedTests.length,
        failed: failedTests.length,
        failedTestIds: failedTests.map((t) => t.id),
        failedTests,
        notificationLogChecksPassed: checks.filter((c) => c.category.includes('notification')).every((c) => c.passed),
        returnValueChecksPassed: checks.filter((c) => c.category.includes('return')).every((c) => c.passed),
        boundaryCasesPreserved: BOUNDARY_CASES.every((c) =>
            deepEqual(mod.evaluateQuote(c.input).result, baseline[c.id].result)
            && deepEqual(mod.evaluateQuote(c.input).notifications, baseline[c.id].notifications)),
        checks: checks.map((c) => ({ id: c.id, category: c.category, passed: c.passed })),
    };
}

// ---------------------------------------------------------------------------
// Pure LCS line diff + unified-style minimal hunks (no node imports).
// ---------------------------------------------------------------------------

export function diffLines(beforeText, afterText) {
    const a = beforeText.split('\n');
    const b = afterText.split('\n');
    const n = a.length;
    const m = b.length;
    const dp = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
    for (let i = n - 1; i >= 0; i--) {
        for (let j = m - 1; j >= 0; j--) {
            dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
        }
    }
    const ops = [];
    let i = 0;
    let j = 0;
    while (i < n || j < m) {
        if (i < n && j < m && a[i] === b[j]) { ops.push({ type: ' ', text: a[i] }); i++; j++; }
        else if (i < n && (j >= m || dp[i + 1][j] >= dp[i][j + 1])) { ops.push({ type: '-', text: a[i] }); i++; }
        else { ops.push({ type: '+', text: b[j] }); j++; }
    }
    // Group ops into hunks separated by >= 4 unchanged lines (1 context line each side).
    const hunks = [];
    let current = null;
    let lastChangeIdx = -10;
    ops.forEach((op, idx) => {
        if (op.type !== ' ') {
            if (!current || idx - lastChangeIdx > 4) {
                current = { ops: [] };
                hunks.push(current);
            }
            // add up to 1 context line before change
            if (current.ops.length === 0 && idx > 0 && ops[idx - 1].type === ' ') current.ops.push(ops[idx - 1]);
            current.ops.push(op);
            lastChangeIdx = idx;
        } else if (current && idx - lastChangeIdx <= 2 && current.ops[current.ops.length - 1] !== undefined) {
            // context lines between nearby changes inside same hunk
            if (idx - lastChangeIdx <= 2) current.ops.push(op);
        }
    });
    const hunksText = hunks.map((h) => h.ops.map((o) => `${o.type} ${o.text}`).join('\n')).join('\n');
    const addedLines = ops.filter((o) => o.type === '+').map((o) => o.text);
    const removedLines = ops.filter((o) => o.type === '-').map((o) => o.text);
    return {
        identical: beforeText === afterText,
        byteLengthBefore: beforeText.length,
        byteLengthAfter: afterText.length,
        addedLineCount: addedLines.length,
        removedLineCount: removedLines.length,
        editHunkCount: hunks.length,
        addedLines,
        removedLines,
        unifiedDiff: `--- before\n+++ after\n${hunksText}${hunksText ? '\n' : ''}`,
    };
}

// ---------------------------------------------------------------------------
// Negative controls + YAGNI parameter-table comparison + rollback state machine.
// ---------------------------------------------------------------------------

export function buildNegativeControlVariants() {
    const missingNotificationSource = OLD_FLOW_SOURCE.replace(
        '"quote:received:" + ctx.subtotalCents, outcome.notification, "notify:receipt:" + payableCents',
        '"quote:received:" + ctx.subtotalCents, "notify:receipt:" + payableCents',
    );
    if (missingNotificationSource === OLD_FLOW_SOURCE) throw new Error('Negative control anchor for missing notification not found');

    const wrongBoundaryValueSource = OLD_FLOW_SOURCE.replace(
        'payableCents: payableCents',
        'payableCents: payableCents - (ctx.subtotalCents === 5000 ? 1 : 0)',
    );
    if (wrongBoundaryValueSource === OLD_FLOW_SOURCE) throw new Error('Negative control anchor for wrong boundary value not found');

    const missingMod = instantiateCustom(missingNotificationSource, REGISTRY_SOURCE_STEP3);
    const wrongValueMod = instantiateCustom(wrongBoundaryValueSource, REGISTRY_SOURCE_STEP3);

    const missingReport = runRefactorTestSuite(missingMod);
    const missingReturnOnlyProbe = {
        allBoundaryReturnValuesIdentical: BOUNDARY_CASES.every((c) => deepEqual(missingMod.evaluateQuote(c.input).result, EXPECTED_BASELINE[c.id].result)),
        reportOnReturnValuesOnlyWouldPass: missingReport.returnValueChecksPassed,
    };

    const wrongValueReport = runRefactorTestSuite(wrongValueMod);
    return {
        missingOneNotification: {
            kind: 'drop-outcome-notification-keeping-return-value-identical',
            sourceChanged: missingNotificationSource !== OLD_FLOW_SOURCE,
            testReport: missingReport,
            testsFailedAsRequired: missingReport.testsPassed === false,
            returnValueIdenticalToBaseline: missingReturnOnlyProbe.allBoundaryReturnValuesIdentical,
            notificationMismatchCaught: !missingReport.notificationLogChecksPassed && missingReport.failedTestIds.some((id) => id.startsWith('notification-log:')),
        },
        wrongOneBoundaryValue: {
            kind: 'perturb-lower-boundary-payable-return-field',
            testReport: wrongValueReport,
            testsFailedAsRequired: wrongValueReport.testsPassed === false,
            failsLowerBoundaryReturnCheck: wrongValueReport.failedTestIds.includes('return-value:lower-boundary'),
            notificationLogsStillUntouchedByThisVariant: wrongValueReport.notificationLogChecksPassed,
        },
    };
}

// YAGNI / Anti-Overengineering: change is ONLY adding a rate tier parameter row (BRONZE 2% from 1000).
const RATE_TABLE_ROWS_BEFORE = [
    'function getRateRows() {',
    '    return [',
    '        { minCents: 20000, rateBps: 1000 },',
    '        { minCents: 5000, rateBps: 500 },',
    '        { minCents: 0, rateBps: 0 }',
    '    ];',
    '}',
].join('\n');

const RATE_TABLE_ROWS_AFTER = [
    'function getRateRows() {',
    '    return [',
    '        { minCents: 20000, rateBps: 1000 },',
    '        { minCents: 5000, rateBps: 500 },',
    '        { minCents: 1000, rateBps: 200 },',
    '        { minCents: 0, rateBps: 0 }',
    '    ];',
    '}',
].join('\n');

const RATE_LOOKUP_SOURCE = [
    'function createModule() {',
    '    function discountFor(subtotalCents, rows) {',
    '        for (const row of rows) { if (subtotalCents >= row.minCents) return Math.floor(subtotalCents * row.rateBps / 10000); }',
    '        return 0;',
    '    }',
    '    return { discountFor: discountFor };',
    '}',
].join('\n');

function countTypeDeclarations(source) {
    return (source.match(/\b(?:class|interface)\s+[A-Za-z_]\w*/g) || []).length;
}

const POLICY_CLASSES_BEFORE = [
    'function createPolicies() {',
    '    class RatePolicy { constructor() { this.kind = "BASE"; } }',
    '    class SilverPolicy extends RatePolicy { constructor() { super(); this.kind = "SILVER"; } apply(s) { return Math.floor(s * 5 / 100); } }',
    '    class GoldPolicy extends RatePolicy { constructor() { super(); this.kind = "GOLD"; } apply(s) { return Math.floor(s * 10 / 100); } }',
    '    return { RatePolicy, SilverPolicy, GoldPolicy };',
    '}',
].join('\n');

const POLICY_CLASSES_AFTER = POLICY_CLASSES_BEFORE
    .replace("    return { RatePolicy, SilverPolicy, GoldPolicy };", "    class BronzePolicy extends RatePolicy { constructor() { super(); this.kind = 'BRONZE'; } apply(s) { return Math.floor(s * 2 / 100); } }\n    return { RatePolicy, BronzePolicy, SilverPolicy, GoldPolicy };");

const POLICY_SELECTOR_BEFORE = [
    'function createSelector(policies) {',
    '    return { pick: function (s) {',
    '        if (s >= 20000) return new policies.GoldPolicy();',
    '        if (s >= 5000) return new policies.SilverPolicy();',
    '        return new policies.RatePolicy();',
    '    } };',
    '}',
].join('\n');

const POLICY_SELECTOR_AFTER = POLICY_SELECTOR_BEFORE
    .replace("        if (s >= 5000) return new policies.SilverPolicy();", "        if (s >= 5000) return new policies.SilverPolicy();\n        if (s >= 1000) return new policies.BronzePolicy();");
// Note: selection order bug if Gold/Silver checked before Bronze? Bronze is 1000..4999, Silver >=5000, Gold >=20000 -> disjoint order works!

export function runYagniParameterComparison() {
    // 1. Data-table approach: add 1 row to table source; lookup module source unchanged.
    const tableModAfter = (() => {
        const rowsFn = new Function(`"use strict";\n${RATE_TABLE_ROWS_AFTER}\nreturn getRateRows;`)();
        const lookup = compileFactory(RATE_LOOKUP_SOURCE);
        const rows = rowsFn();
        return { discountFor: (s) => lookup().discountFor(s, rows) };
    })();
    const tableDiffRows = diffLines(RATE_TABLE_ROWS_BEFORE, RATE_TABLE_ROWS_AFTER);
    const tableDiffLookup = diffLines(RATE_LOOKUP_SOURCE, RATE_LOOKUP_SOURCE);

    // 2. Strategy-class hierarchy approach: add class in policy module AND edit selector module.
    const hierarchyModAfter = (() => {
        const policies = new Function(`"use strict";\n${POLICY_CLASSES_AFTER}\nreturn createPolicies;`)()();
        const selectorFactory = new Function(`"use strict";\n${POLICY_SELECTOR_AFTER}\nreturn createSelector;`)();
        const selector = selectorFactory(policies);
        return { discountFor: (s) => (s < 1000 ? 0 : selector.pick(s).apply(s)) };
    })();

    const probeInputs = [500, 1000, 2500, 4999, 5000, 19999, 20000];
    const tableOutputs = probeInputs.map((s) => tableModAfter.discountFor(s));
    const hierarchyOutputs = probeInputs.map((s) => hierarchyModAfter.discountFor(s));
    const expectedOutputs = [0, 20, 50, 99, 250, 999, 2000];

    const tableRunsCorrectly = deepEqual(tableOutputs, expectedOutputs);
    const hierarchyRunsCorrectly = deepEqual(hierarchyOutputs, expectedOutputs);

    const tableClassesTotal = countTypeDeclarations(RATE_TABLE_ROWS_AFTER) + countTypeDeclarations(RATE_LOOKUP_SOURCE);
    const hierarchyClassesBefore = countTypeDeclarations(POLICY_CLASSES_BEFORE) + countTypeDeclarations(POLICY_SELECTOR_BEFORE);
    const hierarchyClassesAfter = countTypeDeclarations(POLICY_CLASSES_AFTER) + countTypeDeclarations(POLICY_SELECTOR_AFTER);
    const addedClassesHierarchy = hierarchyClassesAfter - hierarchyClassesBefore;

    const selectorDiff = diffLines(POLICY_SELECTOR_BEFORE, POLICY_SELECTOR_AFTER);
    const classesDiff = diffLines(POLICY_CLASSES_BEFORE, POLICY_CLASSES_AFTER);
    const hierarchyChangedSourceModules = [selectorDiff.identical, classesDiff.identical].filter((x) => !x).length;
    const hierarchyEditHunks = selectorDiff.editHunkCount + classesDiff.editHunkCount;
    const tableChangedSourceModules = [tableDiffRows.identical, tableDiffLookup.identical].filter((x) => !x).length;
    const tableEditHunks = tableDiffRows.editHunkCount + tableDiffLookup.editHunkCount;

    const scoreFor = (addedClasses, changedModules, editHunks) => Math.max(0, 10 - addedClasses * 3 - Math.max(0, changedModules - 1) * 2 - Math.max(0, editHunks - 1));
    const tableScore = scoreFor(0, tableChangedSourceModules, tableEditHunks);
    const hierarchyScore = scoreFor(addedClassesHierarchy, hierarchyChangedSourceModules, hierarchyEditHunks);

    return deepFreeze({
        requestedChange: 'Chỉ thêm mức giảm giá BRONZE 2% cho đơn 1.000..4.999 xu — biến thiên hoàn toàn là tham số/bảng dữ liệu.',
        decision: 'keepSimpleDataTable',
        reason: 'Khi thay đổi chỉ là tham số/tỷ lệ trong bảng tra, thêm một hàng dữ liệu giữ nguyên hàm tra cứu và không tạo thêm lớp hay interface mới; tách hierarchy lớp cho mỗi mức giá chỉ sinh chi phí lớp và điểm sửa kép.',
        keepSimpleWhen: 'Biến thiên chỉ đổi giá trị ngưỡng/hệ số/mức thuế và không thêm thuật toán riêng có trạng thái hoặc vòng đờI phức tạp; giữ bảng dữ liệu (Map/Array/table) thay vì tạo class hierarchy mới.',
        runsCorrectly: tableRunsCorrectly, // separate criterion 1
        hierarchyAlsoRunsCorrectly: hierarchyRunsCorrectly,
        probe: { inputs: probeInputs, expected: expectedOutputs, tableOutputs, hierarchyOutputs },
        extensionStructureScore: tableScore, // separate criterion 2 (numeric structure score)
        extensionStructureScoreMax: 10,
        hierarchyExtensionStructureScore: hierarchyScore,
        addedClassCost: {
            dataTable: {
                addedClasses: tableClassesTotal,
                totalClassOrInterfaceDeclarations: tableClassesTotal,
                changedSourceModules: tableChangedSourceModules,
                editLocationsHunks: tableEditHunks,
                lookupModuleByteUnchanged: tableDiffLookup.identical,
            },
            strategyHierarchy: {
                addedClasses: addedClassesHierarchy,
                totalClassOrInterfaceDeclarations: hierarchyClassesAfter,
                changedSourceModules: hierarchyChangedSourceModules,
                editLocationsHunks: hierarchyEditHunks,
                selectorModuleChanged: !selectorDiff.identical,
            },
        },
        fewerClassesAndFewerEdits: tableClassesTotal < hierarchyClassesAfter
            && addedClassesHierarchy > 0
            && tableChangedSourceModules < hierarchyChangedSourceModules
            && tableEditHunks < hierarchyEditHunks
            && tableScore > hierarchyScore,
        minimalTableRowDiff: tableDiffRows.unifiedDiff,
    });
}

/** Full TC-68 pipeline: Steps 0..4, negative controls, YAGNI comparison, rollback session. */
export function runRefactorPracticeAll() {
    const step0 = instantiateStep('step0');
    const step0Report = runRefactorTestSuite(step0);
    const step1 = instantiateStep('step1');
    const step1Report = runRefactorTestSuite(step1);
    const step2 = instantiateStep('step2');
    const step2Report = runRefactorTestSuite(step2);
    const step3 = instantiateStep('step3');
    const step3Report = runRefactorTestSuite(step3);
    const step4 = instantiateStep('step4');
    const step4Report = runRefactorTestSuite(step4, { includeNewPolicy: true });

    const oldFlowBeforeAddPolicy = OLD_FLOW_SOURCE;
    const oldFlowAfterAddPolicy = OLD_FLOW_SOURCE;
    const oldFlowDiff = diffLines(oldFlowBeforeAddPolicy, oldFlowAfterAddPolicy);
    const registryDiff = diffLines(REGISTRY_SOURCE_STEP3, REGISTRY_SOURCE_STEP4);

    const steps = [
        { stepId: 'step0', label: 'Bước 0: mã if/else if ban đầu + characterization tests khóa 3 ca biên', source: LEGACY_STEP0_SOURCE, legacyElseIfPresent: LEGACY_STEP0_SOURCE.includes('else if'), testReport: step0Report },
        { stepId: 'step1', label: 'Bước 1: tách điểm biến thiên policy, chưa bỏ nhánh cũ', source: STEP1_SOURCE, legacyElseIfPresent: STEP1_SOURCE.includes('else if'), testReport: step1Report },
        { stepId: 'step2', label: 'Bước 2: caller chuyển qua strategy registry, giữ wrapper tương thích legacyQuote', source: STEP2_SOURCE, legacyWrapperPresent: STEP2_SOURCE.includes('function legacyQuote'), callerEntry: step2.callerEntry, testReport: step2Report },
        { stepId: 'step3', label: 'Bước 3: bỏ nhánh cũ, dispatcher gọi registry.select duy nhất', source: OLD_FLOW_SOURCE, legacyElseIfPresent: OLD_FLOW_SOURCE.includes('else if'), testReport: step3Report },
        { stepId: 'step4', label: 'Bước 4: thêm chính sách FLASH mới qua đăng ký registry, luồng cũ không đổi', source: OLD_FLOW_SOURCE, legacyElseIfPresent: OLD_FLOW_SOURCE.includes('else if'), testReport: step4Report },
    ];

    const negativeControls = buildNegativeControlVariants();
    const yagni = runYagniParameterComparison();

    // Rollback state machine: apply passing Step 3 snapshot, then apply failing negative-control refactor
    // (missing notification), observe rollback to lastPassingSnapshot and smaller step granularity.
    const sessionTrace = [];
    let stepGranularity = 4;
    const buildSessionModule = (oldSrc, regSrc) => instantiateCustom(oldSrc, regSrc);
    const passingMod = buildSessionModule(OLD_FLOW_SOURCE, REGISTRY_SOURCE_STEP3);
    const passingReport = runRefactorTestSuite(passingMod);
    const lastPassingSnapshot = {
        label: 'step3-last-passing',
        oldFlowSource: OLD_FLOW_SOURCE,
        registrySource: REGISTRY_SOURCE_STEP3,
        testSummary: { testsPassed: passingReport.testsPassed, total: passingReport.total },
    };
    let workingOldFlowSource = lastPassingSnapshot.oldFlowSource;
    let workingRegistrySource = lastPassingSnapshot.registrySource;
    sessionTrace.push({ event: 'commit-passing-snapshot', label: lastPassingSnapshot.label, testsPassed: passingReport.testsPassed, stepGranularity });

    const failingCandidateSource = negativeControls.missingOneNotification.sourceChanged
        ? OLD_FLOW_SOURCE.replace('"quote:received:" + ctx.subtotalCents, outcome.notification, "notify:receipt:" + payableCents', '"quote:received:" + ctx.subtotalCents, "notify:receipt:" + payableCents')
        : OLD_FLOW_SOURCE;
    workingOldFlowSource = failingCandidateSource; // working tree now holds failing refactor code
    const candidateMod = buildSessionModule(workingOldFlowSource, workingRegistrySource);
    const candidateReport = runRefactorTestSuite(candidateMod);
    sessionTrace.push({ event: 'apply-refactor-step', label: 'candidate-drop-notification', testsPassed: candidateReport.testsPassed, failedTestIds: candidateReport.failedTestIds, stepGranularityBefore: stepGranularity });

    const granularityBefore = stepGranularity;
    let rollbackApplied = false;
    let restoredModule = candidateMod;
    if (!candidateReport.testsPassed) {
        rollbackApplied = true;
        stepGranularity = Math.max(1, Math.floor(stepGranularity / 2));
        // Restore exact code snapshot from lastPassingSnapshot and re-instantiate from those sources.
        workingOldFlowSource = lastPassingSnapshot.oldFlowSource;
        workingRegistrySource = lastPassingSnapshot.registrySource;
        restoredModule = buildSessionModule(workingOldFlowSource, workingRegistrySource);
    }
    const restoredReport = runRefactorTestSuite(restoredModule);
    const restoredByteIdentical = workingOldFlowSource === lastPassingSnapshot.oldFlowSource && workingRegistrySource === lastPassingSnapshot.registrySource;
    sessionTrace.push({
        event: 'rollback-to-last-passing-snapshot',
        rolledBack: rollbackApplied,
        restoredSnapshotLabel: lastPassingSnapshot.label,
        restoredTestsPassed: restoredReport.testsPassed,
        restoredSourceMatchesSnapshotByteForByte: restoredByteIdentical,
        granularityBefore,
        granularityAfter: stepGranularity,
        granularityReduced: stepGranularity < granularityBefore,
        nextSmallerStepGranularity: stepGranularity,
    });

    return deepFreeze({
        boundaryCases: BOUNDARY_CASES.map((c) => ({ ...c })),
        expectedBaseline: EXPECTED_BASELINE,
        steps: steps.map((s) => ({ stepId: s.stepId, label: s.label, legacyElseIfPresent: Boolean(s.legacyElseIfPresent), sourceLength: s.source.length, ...(s.callerEntry ? { callerEntry: s.callerEntry } : {}), ...(s.legacyWrapperPresent !== undefined ? { legacyWrapperPresent: s.legacyWrapperPresent } : {}), testReport: s.testReport })),
        sources: {
            step0: LEGACY_STEP0_SOURCE,
            step1: STEP1_SOURCE,
            step2: STEP2_SOURCE,
            oldFlowStep3: OLD_FLOW_SOURCE,
            oldFlowStep4: oldFlowAfterAddPolicy,
            registryStep3: REGISTRY_SOURCE_STEP3,
            registryStep4: REGISTRY_SOURCE_STEP4,
        },
        boundaryComparisonBeforeAfter: BOUNDARY_CASES.map((c) => {
            const before = step0.evaluateQuote(c.input);
            const afterStep3 = step3.evaluateQuote(c.input);
            const afterStep4 = step4.evaluateQuote(c.input);
            return {
                id: c.id,
                input: c.input,
                before: deepClone(before),
                afterStep3: deepClone(afterStep3),
                afterStep4: deepClone(afterStep4),
                unchangedReturnAndNotificationsAtStep3: deepEqual(before, afterStep3),
                unchangedReturnAndNotificationsAtStep4: deepEqual(before, afterStep4),
            };
        }),
        step4OldFlowUnchanged: {
            oldFlowSourceBefore: oldFlowBeforeAddPolicy,
            oldFlowSourceAfter: oldFlowAfterAddPolicy,
            stringByteForByteEqual: oldFlowBeforeAddPolicy === oldFlowAfterAddPolicy,
            diff: oldFlowDiff,
            registryDiff: registryDiff,
            oldFlowDiffEmptyHunks: oldFlowDiff.editHunkCount === 0 && oldFlowDiff.addedLineCount === 0 && oldFlowDiff.removedLineCount === 0,
            registryOnlyAddedPolicyLines: registryDiff.removedLineCount === 0 && registryDiff.addedLineCount === 2 && registryDiff.addedLines.some((l) => l.includes('flashPolicy')) && registryDiff.addedLines.some((l) => l.includes('policies.splice')),
            newPolicyTestsPassed: step4Report.testsPassed && step4Report.passed === step4Report.total,
        },
        negativeControls,
        yagni,
        rollback: {
            sessionTrace,
            rolledBack: rollbackApplied,
            lastPassingSnapshotLabel: lastPassingSnapshot.label,
            lastPassingSnapshotTestsPassed: lastPassingSnapshot.testSummary.testsPassed,
            restoredTestsPassed: restoredReport.testsPassed,
            restoredMatchesSnapshot: restoredByteIdentical,
            granularityBefore,
            granularityAfter: stepGranularity,
            granularityReduced: stepGranularity < granularityBefore,
        },
    });
}

export function getImmutableBoundaryCases() {
    return immutableSnapshot(BOUNDARY_CASES);
}
