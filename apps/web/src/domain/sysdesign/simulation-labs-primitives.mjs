/**
 * Pure numeric/XML/privacy primitives for the Phase 72/73 labs (P3 domain split out of
 * ./simulation-labs.mjs so both the lab model and the chart/hypothesis models share one
 * definition without an import cycle). Pure: no DOM, no fetch, no clock, no randomness.
 */

export const HIDDEN_DATA_FORBIDDEN = 'HIDDEN_DATA_FORBIDDEN';
export const HYPOTHESIS_MIN_STATEMENT_CHARS = 20;
export const HYPOTHESIS_OUTCOME_OPTIONS = Object.freeze(['AC', 'WA']);

export const round3 = (v) => {
    const r = Math.round(Number(v) * 1000) / 1000;
    return Object.is(r, -0) ? 0 : r;
};

export const round2 = (v) => {
    const r = Math.round(Number(v) * 100) / 100;
    return Object.is(r, -0) ? 0 : r;
};


export function escapeXml(value) {
    return String(value ?? '')
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;')
        .replaceAll("'", '&apos;');
}

/**
 * Guard a simulator `systemDesignPreview` so only public waves/timeline and public-safe
 * fields are admitted. Throws an Error with `.code = 'HIDDEN_DATA_FORBIDDEN'` on any leak.
 */
export function assertPublicPreview(preview, extraForbiddenTokens = []) {
    if (!preview || typeof preview !== 'object' || Array.isArray(preview)) {
        throw Object.assign(new Error('Missing systemDesignPreview object'), { code: HIDDEN_DATA_FORBIDDEN });
    }
    const forbiddenKeys = ['crashReport', 'crashes', 'nodeStats', 'hiddenWaves', 'hiddenFaultSchedules', 'peakUtilizationWaveLeak'];
    for (const key of forbiddenKeys) {
        if (Object.hasOwn(preview, key)) {
            throw Object.assign(new Error(`Public preview contains forbidden field '${key}'`), { code: HIDDEN_DATA_FORBIDDEN });
        }
    }
    for (const w of Array.isArray(preview.waves) ? preview.waves : []) {
        if (!w || w.visibility !== 'public') {
            throw Object.assign(new Error('Preview wave without visibility=public rejected'), { code: HIDDEN_DATA_FORBIDDEN });
        }
    }
    for (const t of Array.isArray(preview.timeline) ? preview.timeline : []) {
        if (!t || (t.visibility !== undefined && t.visibility !== 'public')) {
            throw Object.assign(new Error('Preview timeline entry with non-public visibility rejected'), { code: HIDDEN_DATA_FORBIDDEN });
        }
    }
    const serialized = JSON.stringify(preview);
    for (const token of extraForbiddenTokens || []) {
        if (token && String(token).length > 0 && serialized.includes(String(token))) {
            throw Object.assign(new Error('Preview contains a private wave identifier token'), { code: HIDDEN_DATA_FORBIDDEN });
        }
    }
    return true;
}

/**
 * Star-tier conditions 1★/2★/3★ directly from `spec.sla` using simulator.ts's exact rule:
 * verdict AC (sloMet true) and monthlyCostUsd <= hardBudgetUsd (1★ threshold), <= silverBudgetUsd
 * (2★ threshold), <= goldBudgetUsd (3★ threshold). Threshold pass vs exact achieved stars are
 * both reported so there is no ambiguity.
 */
