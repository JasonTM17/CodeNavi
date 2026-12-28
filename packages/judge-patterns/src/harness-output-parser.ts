import type { DesignPatternPhasePreview, Purpose } from '@codenavi/contracts';

export interface ParsedHarnessResult {
    valid: boolean;
    reasonCode?: string;
    phaseA?: DesignPatternPhasePreview;
    phaseB?: DesignPatternPhasePreview;
    phaseC?: DesignPatternPhasePreview;
}

export function parseHarnessOutput(
    stdout: string,
    nonce: string,
    purpose: Purpose,
): ParsedHarnessResult {
    const prefix = `__CN_PAT_${nonce}__ `;
    const seen = new Map<string, any>();
    let sawDone = false;

    for (const rawLine of stdout.split(/\r?\n/)) {
        if (!rawLine.startsWith(prefix)) continue;
        const jsonPart = rawLine.slice(prefix.length).trim();
        let obj: any;
        try {
            obj = JSON.parse(jsonPart);
        } catch {
            return { valid: false, reasonCode: 'HARNESS_PROTOCOL_VIOLATION' };
        }
        if (!obj || typeof obj !== 'object' || typeof obj.phase !== 'string') {
            return { valid: false, reasonCode: 'HARNESS_PROTOCOL_VIOLATION' };
        }
        if (obj.phase === 'DONE') {
            if (sawDone || obj.ok !== true) return { valid: false, reasonCode: 'HARNESS_PROTOCOL_VIOLATION' };
            sawDone = true;
            continue;
        }
        if (!['A', 'B', 'C'].includes(obj.phase) || seen.has(obj.phase)) {
            return { valid: false, reasonCode: 'HARNESS_PROTOCOL_VIOLATION' };
        }
        seen.set(obj.phase, obj);
    }

    if (!sawDone || !seen.has('A') || !seen.has('B')) {
        return { valid: false, reasonCode: 'HARNESS_PROTOCOL_VIOLATION' };
    }
    if (purpose === 'run' && seen.has('C')) {
        return { valid: false, reasonCode: 'HARNESS_PROTOCOL_VIOLATION' };
    }
    if (purpose !== 'run' && !seen.has('C')) {
        return { valid: false, reasonCode: 'HARNESS_PROTOCOL_VIOLATION' };
    }

    const toPhasePreview = (raw: any): DesignPatternPhasePreview => ({
        passed: Boolean(raw.passed),
        ...(Number.isSafeInteger(raw.passedCount) && raw.passedCount >= 0 ? { passedCount: raw.passedCount } : {}),
        ...(Number.isSafeInteger(raw.totalCount) && raw.totalCount >= 0 ? { totalCount: raw.totalCount } : {}),
        ...(typeof raw.reasonCode === 'string' && /^[A-Z][A-Z0-9_]{0,79}$/.test(raw.reasonCode)
            ? { reasonCode: raw.reasonCode }
            : {}),
    });

    return {
        valid: true,
        phaseA: toPhasePreview(seen.get('A')),
        phaseB: toPhasePreview(seen.get('B')),
        ...(purpose !== 'run' && seen.has('C') ? { phaseC: toPhasePreview(seen.get('C')) } : {}),
    };
}
