import type { ExpectedPhaseCounts } from './harness-driver-types.ts';

export function buildJsDriver(
    phaseA: string,
    phaseB: string,
    phaseC: string | null,
    expectedCounts: ExpectedPhaseCounts,
): string {
    return `'use strict';
const fs = require('node:fs');
const __cn_nonce = fs.readFileSync(0, 'utf8').trim();
if (!__cn_nonce) process.exit(2);

const sub = require('./submission.cjs');

function __cn_emit(phase, passed, passedCount, totalCount, reasonCode) {
    const payload = { phase, passed: !!passed, passedCount, totalCount };
    if (reasonCode) payload.reasonCode = reasonCode;
    process.stdout.write(\`__CN_PAT_\${__cn_nonce}__ \${JSON.stringify(payload)}\\n\`);
}

function __cn_runPhase(phase, fn, fallbackTotal, failCode) {
    const state = { passed: 0, total: 0, errored: false };
    const check = (cond) => { state.total++; if (cond) state.passed++; };
    const assertEq = (a, b) => { state.total++; if (Object.is(a, b) || JSON.stringify(a) === JSON.stringify(b)) state.passed++; };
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
process.stdout.write(\`__CN_PAT_\${__cn_nonce}__ \${JSON.stringify({ phase: 'DONE', ok: true })}\\n\`);
`;
}
