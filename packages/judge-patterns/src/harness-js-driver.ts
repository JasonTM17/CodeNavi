import type { ExpectedPhaseCounts } from './harness-driver-types.ts';

export function buildJsDriver(
    phaseA: string,
    phaseB: string,
    phaseC: string | null,
    expectedCounts: ExpectedPhaseCounts,
): string {
    return `'use strict';
const fs = require('node:fs');
const __cn_write = process.stdout.write.bind(process.stdout);
const __cn_exit = process.exit.bind(process);
const __cn_stringify = JSON.stringify;
const __cn_is = Object.is;
const __cn_create = Object.create;
const __cn_keys = Object.keys;
const __cn_hasOwn = Object.hasOwn;
const __cn_isArray = Array.isArray;
const __cn_isNaN = Number.isNaN;
const __cn_WeakMap = WeakMap;
const __cn_wmHas = WeakMap.prototype.has;
const __cn_wmGet = WeakMap.prototype.get;
const __cn_wmSet = WeakMap.prototype.set;
const __cn_wmDelete = WeakMap.prototype.delete;
const __cn_nonce = fs.readFileSync(0, 'utf8').trim();
if (!__cn_nonce) __cn_exit(2);

const sub = require('./submission.cjs');

function __cn_deepEq(a, b, seen) {
    if (__cn_is(a, b)) return true;
    if (typeof a === 'number' && typeof b === 'number') return a === b || (__cn_isNaN(a) && __cn_isNaN(b));
    if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
    const aArr = __cn_isArray(a);
    if (aArr !== __cn_isArray(b)) return false;
    if (__cn_wmHas.call(seen, a)) return __cn_wmGet.call(seen, a) === b;
    __cn_wmSet.call(seen, a, b);
    try {
        if (aArr) {
            if (a.length !== b.length) return false;
            for (let i = 0; i < a.length; i++) {
                if (__cn_hasOwn(a, i) !== __cn_hasOwn(b, i)) return false;
                if (__cn_hasOwn(a, i) && !__cn_deepEq(a[i], b[i], seen)) return false;
            }
            return true;
        }
        const aKeys = __cn_keys(a);
        const bKeys = __cn_keys(b);
        if (aKeys.length !== bKeys.length) return false;
        for (let i = 0; i < aKeys.length; i++) {
            const k = aKeys[i];
            if (!__cn_hasOwn(b, k) || !__cn_deepEq(a[k], b[k], seen)) return false;
        }
        return true;
    } finally {
        __cn_wmDelete.call(seen, a);
    }
}

function __cn_emit(phase, passed, passedCount, totalCount, reasonCode) {
    const payload = __cn_create(null);
    payload.phase = phase;
    payload.passed = !!passed;
    payload.passedCount = passedCount;
    payload.totalCount = totalCount;
    if (reasonCode) payload.reasonCode = reasonCode;
    __cn_write(\`__CN_PAT_\${__cn_nonce}__ \${__cn_stringify(payload)}\\n\`);
}

function __cn_runPhase(phase, fn, fallbackTotal, failCode) {
    const state = { passed: 0, total: 0, errored: false };
    const check = (cond) => { state.total++; if (cond) state.passed++; };
    const assertEq = (a, b) => {
        state.total++;
        let eq = false;
        try { eq = __cn_deepEq(a, b, new __cn_WeakMap()); } catch { eq = false; }
        if (eq) state.passed++;
    };
    try {
        fn(sub, check, assertEq);
    } catch {
        state.errored = true;
    }
    const tot = state.total > 0 ? state.total : fallbackTotal;
    const ok = !state.errored && state.total > 0 && state.passed === state.total;
    __cn_emit(phase, ok, state.passed, tot, ok ? undefined : failCode);
    return ok;
}

const __okA = __cn_runPhase('A', (sub, check, assertEq) => {
${phaseA}
}, ${expectedCounts.phaseA}, 'FUNCTIONAL_PARITY_FAILED');

let __okB = false;
if (__okA) {
    __okB = __cn_runPhase('B', (sub, check, assertEq) => {
${phaseB}
    }, ${expectedCounts.phaseB}, 'PATTERN_INVARIANT_FAILED');
} else {
    __cn_emit('B', false, 0, ${expectedCounts.phaseB}, 'SKIPPED_PHASE_A_FAILED');
}
${phaseC !== null ? `
if (__okB) {
    __cn_runPhase('C', (sub, check, assertEq) => {
${phaseC}
    }, ${expectedCounts.phaseC}, 'OCP_EXTENSION_PROBE_FAILED');
} else {
    __cn_emit('C', false, 0, ${expectedCounts.phaseC}, __okA ? 'SKIPPED_PHASE_B_FAILED' : 'SKIPPED_PHASE_A_FAILED');
}
` : ''}
const __done = __cn_create(null);
__done.phase = 'DONE';
__done.ok = true;
__cn_write(\`__CN_PAT_\${__cn_nonce}__ \${__cn_stringify(__done)}\\n\`);
`;
}
