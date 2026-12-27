/**
 * Pure lifecycle/verdict policy projection for Pattern Studio phase conclusions.
 *
 * Kept in apps/web/src/domain (pure, browser-safe) rather than importing components/pattern-studio:
 * ADR 0009 web-domain-leaf rule forbids domain/ from importing components/.
 * Tests and Node audit call BOTH this pure policy projection AND the real renderPatternVerdict()
 * from components/pattern-studio/verdict.mjs and compare them side by side (never conflating them).
 */

export const NOT_RUN_LABEL = 'Chưa chạy';
export const PASS_LABEL = 'Đạt';
export const FAIL_LABEL = 'Chưa đạt';

export const FIVE_PATTERN_CONCLUSIONS = Object.freeze([
    'CE',
    'Structural Fail',
    'Phase A',
    'Phase B',
    'Phase C OCP',
]);

const STRUCTURAL_REASON_CODES = new Set([
    'ANTI_PATTERN_TYPE_SWITCH_DETECTED',
    'BROKEN_ENCAPSULATION',
    'MISSING_COMPOSITION_DELEGATION',
    'MISSING_REQUIRED_DECLARATION',
    'TIGHT_CONCRETE_COUPLING',
    'STRUCTURAL_RULE_FAILED',
]);

function pickPhasePublicSummary(p) {
    if (!p || typeof p !== 'object') return null;
    return Object.freeze({
        passed: Boolean(p.passed),
        ...(p.passedCount !== undefined ? { passedCount: p.passedCount } : {}),
        ...(p.totalCount !== undefined ? { totalCount: p.totalCount } : {}),
        ...(p.reasonCode !== undefined ? { reasonCode: p.reasonCode } : {}),
    });
}

export function isSkippedByStructure(phase) {
    return Boolean(phase && phase.reasonCode === 'SKIPPED_STRUCTURAL_FAIL');
}

export function isSkippedPhase(phase) {
    return Boolean(phase && typeof phase.reasonCode === 'string' && phase.reasonCode.startsWith('SKIPPED_'));
}

/**
 * Projects plan-aligned phase labels ('Chưa chạy' / 'Đạt' / 'Chưa đạt') with explicit honesty fields
 * showing which phases the current harness actually executed vs skipped.
 */
export function projectPatternVerdict(record) {
    const purpose = record.purpose || record.designPatternPreview?.purpose || 'submit';
    const lifecycle = record.lifecycle || 'finished';
    const preview = record.designPatternPreview || null;
    const phases = (preview && preview.phases) || {};

    const base = {
        purpose,
        lifecycle,
        verdict: lifecycle === 'finished' ? (record.verdict ?? null) : null,
        reasonCode: lifecycle === 'finished' ? (record.reasonCode ?? null) : null,
        hasDesignPatternPreview: Boolean(preview),
        runNeverIncludesPhaseC: purpose === 'run',
        judge003Note: 'Nonce 128-bit của harness chỉ bảo đảm khung giao thức output, không phải sandbox chống giả mạo.',
    };

    if (lifecycle !== 'finished') {
        return Object.freeze({
            ...base,
            conclusion: 'RUNNING',
            labelVi: 'Đang chạy',
            phases: {
                phaseA: { label: NOT_RUN_LABEL, policyRan: false, harnessExecuted: false, visible: true },
                phaseB: { label: NOT_RUN_LABEL, policyRan: false, harnessExecuted: false, visible: true },
                phaseC: { label: NOT_RUN_LABEL, policyRan: false, harnessExecuted: false, visible: purpose === 'submit' },
            },
            feedbackNote: 'Record chưa finished: publicRecord không gắn designPatternPreview, không gán đạt/chưa đạt.',
        });
    }

    const structSkipped = isSkippedPhase(phases.phaseA)
        || STRUCTURAL_REASON_CODES.has(record.reasonCode)
        || (Array.isArray(preview?.structuralChecks) && preview.structuralChecks.some((c) => c.passed === false));

    if (record.verdict === 'CE' || record.reasonCode === 'COMPILE_ERROR' || record.reasonCode === 'SOURCE_LIMIT') {
        return Object.freeze({
            ...base,
            conclusion: 'CE',
            labelVi: 'CE',
            phases: {
                phaseA: { label: NOT_RUN_LABEL, policyRan: false, harnessExecuted: false, visible: true },
                phaseB: { label: NOT_RUN_LABEL, policyRan: false, harnessExecuted: false, visible: true },
                phaseC: { label: NOT_RUN_LABEL, policyRan: false, harnessExecuted: false, visible: purpose === 'submit' },
            },
            neverAssignsBehavioralFailToABC: true,
        });
    }

    if (structSkipped) {
        return Object.freeze({
            ...base,
            conclusion: 'Structural Fail',
            labelVi: 'Structural Fail',
            phases: {
                phaseA: { label: NOT_RUN_LABEL, policyRan: false, harnessExecuted: false, visible: true, rawReasonCode: phases.phaseA?.reasonCode || null },
                phaseB: { label: NOT_RUN_LABEL, policyRan: false, harnessExecuted: false, visible: true, rawReasonCode: phases.phaseB?.reasonCode || null },
                phaseC: { label: NOT_RUN_LABEL, policyRan: false, harnessExecuted: false, visible: purpose === 'submit', rawReasonCode: phases.phaseC?.reasonCode || null },
            },
            rawPreviewMarksSkippedPhasesPassedFalse: Boolean(phases.phaseA && phases.phaseA.passed === false),
            neverAssignsBehavioralFailToABC: true,
        });
    }

    const a = phases.phaseA || null;
    const b = phases.phaseB || null;
    const c = purpose === 'submit' ? (phases.phaseC || null) : null;

    // On purpose === 'run', Phase C is never shown and never guessed pass/fail.
    const runPhaseC = { label: null, policyRan: false, harnessExecuted: false, visible: false, neverGuessed: true };

    if (a && a.passed === false) {
        const harnessRanB = Boolean(b && !isSkippedPhase(b));
        const harnessRanC = Boolean(c && !isSkippedPhase(c));
        return Object.freeze({
            ...base,
            conclusion: 'Phase A',
            labelVi: 'Phase A fail',
            phases: {
                phaseA: { label: FAIL_LABEL, policyRan: true, harnessExecuted: true, visible: true },
                phaseB: { label: NOT_RUN_LABEL, policyRan: false, harnessExecuted: harnessRanB, visible: true, neverAssignedPassOnAFail: true },
                ...(purpose === 'run' ? { phaseC: runPhaseC } : { phaseC: { label: NOT_RUN_LABEL, policyRan: false, harnessExecuted: harnessRanC, visible: true } }),
            },
            honestyNote: 'Policy projection hiển thị Chưa chạy cho pha sau A fail theo kỳ vọng plan; harnessExecuted cho biết sự thật harness hiện tại có chạy B/C độc lập hay không.',
        });
    }

    if (a && a.passed === true && b && b.passed === false) {
        const harnessRanC = Boolean(c && !isSkippedPhase(c));
        return Object.freeze({
            ...base,
            conclusion: 'Phase B',
            labelVi: 'Phase B fail',
            phases: {
                phaseA: { label: PASS_LABEL, policyRan: true, harnessExecuted: true, visible: true },
                phaseB: { label: FAIL_LABEL, policyRan: true, harnessExecuted: true, visible: true },
                ...(purpose === 'run' ? { phaseC: runPhaseC } : { phaseC: { label: NOT_RUN_LABEL, policyRan: false, harnessExecuted: harnessRanC, visible: true } }),
            },
            publicPhaseCFeedbackOnSubmitOnly: c && !isSkippedPhase(c) ? pickPhasePublicSummary(c) : null,
            honestyNote: 'Policy projection hiển thị Phase C Chưa chạy sau khi B fail; harnessExecuted phản ánh việc harness thật chạy C độc lập hay không.',
        });
    }

    if (purpose === 'submit' && a?.passed && b?.passed && c && c.passed === false) {
        return Object.freeze({
            ...base,
            conclusion: 'Phase C OCP',
            labelVi: 'Phase C OCP fail',
            phases: {
                phaseA: { label: PASS_LABEL, policyRan: true, harnessExecuted: true, visible: true },
                phaseB: { label: PASS_LABEL, policyRan: true, harnessExecuted: true, visible: true },
                phaseC: { label: FAIL_LABEL, policyRan: true, harnessExecuted: true, visible: true },
            },
            publicPhaseCFeedbackOnSubmitOnly: pickPhasePublicSummary(c),
            publicFeedbackAllowedKeysOnly: ['passed', 'passedCount', 'totalCount', 'reasonCode'],
            exposesSecretProbeSourceOrHarness: false,
        });
    }

    return Object.freeze({
        ...base,
        conclusion: record.verdict === 'AC' ? 'AC' : 'OTHER',
        labelVi: record.verdict === 'AC' ? 'AC' : String(record.verdict || 'OTHER'),
        phases: {
            phaseA: { label: isSkippedPhase(a) ? NOT_RUN_LABEL : (a?.passed ? PASS_LABEL : (a ? FAIL_LABEL : NOT_RUN_LABEL)), policyRan: Boolean(a && !isSkippedPhase(a)), harnessExecuted: Boolean(a && !isSkippedPhase(a)), visible: true },
            phaseB: { label: isSkippedPhase(b) ? NOT_RUN_LABEL : (b?.passed ? PASS_LABEL : (b ? FAIL_LABEL : NOT_RUN_LABEL)), policyRan: Boolean(b && !isSkippedPhase(b)), harnessExecuted: Boolean(b && !isSkippedPhase(b)), visible: true },
            ...(purpose === 'run' ? { phaseC: runPhaseC } : { phaseC: c ? { label: isSkippedPhase(c) ? NOT_RUN_LABEL : (c.passed ? PASS_LABEL : FAIL_LABEL), policyRan: !isSkippedPhase(c), harnessExecuted: !isSkippedPhase(c), visible: true } : { label: NOT_RUN_LABEL, policyRan: false, harnessExecuted: false, visible: true } }),
        },
    });
}