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

    const toPhasePreview = (raw: any): DesignPatternPhasePreview | null => {
        const hasPassed = Number.isSafeInteger(raw.passedCount) && raw.passedCount >= 0;
        const hasTotal = Number.isSafeInteger(raw.totalCount) && raw.totalCount >= 0;
        if (hasPassed && hasTotal && raw.passedCount > raw.totalCount) return null;
        return {
            passed: Boolean(raw.passed),
            ...(hasPassed ? { passedCount: raw.passedCount } : {}),
            ...(hasTotal ? { totalCount: raw.totalCount } : {}),
            ...(typeof raw.reasonCode === 'string' && /^[A-Z][A-Z0-9_]{0,79}$/.test(raw.reasonCode)
                ? { reasonCode: raw.reasonCode }
                : {}),
        };
    };

    const phaseA = toPhasePreview(seen.get('A'));
    const phaseB = toPhasePreview(seen.get('B'));
    const phaseC = purpose !== 'run' && seen.has('C') ? toPhasePreview(seen.get('C')) : undefined;
    if (!phaseA || !phaseB || (purpose !== 'run' && !phaseC)) {
        return { valid: false, reasonCode: 'HARNESS_PROTOCOL_VIOLATION' };
    }

    return {
        valid: true,
        phaseA,
        phaseB,
        ...(phaseC ? { phaseC } : {}),
    };
}
