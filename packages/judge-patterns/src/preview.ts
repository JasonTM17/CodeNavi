import { sanitizeDesignPatternPreview } from '@codenavi/contracts';
import type { DesignPatternPhasePreview, DesignPatternPreview, Purpose } from '@codenavi/contracts';
import type { DesignPatternSpec } from './types.ts';

function isSkippedPhasePreview(p: DesignPatternPhasePreview): boolean {
    return typeof p.reasonCode === 'string' && p.reasonCode.startsWith('SKIPPED_');
}

export function buildSanitizedPreview(
    spec: DesignPatternSpec,
    purpose: Purpose,
    structuralChecks: Array<{ ruleId: string; kind: string; passed: boolean; message: string }>,
    metrics: DesignPatternPreview['metrics'],
    phases?: { phaseA?: DesignPatternPhasePreview; phaseB?: DesignPatternPhasePreview; phaseC?: DesignPatternPhasePreview },
): Readonly<DesignPatternPreview> {
    const cleanPhases: DesignPatternPreview['phases'] = phases
        ? {
            ...(phases.phaseA ? { phaseA: phases.phaseA } : {}),
            ...(phases.phaseB ? { phaseB: phases.phaseB } : {}),
            ...(purpose !== 'run' && phases.phaseC ? { phaseC: phases.phaseC } : {}),
        }
        : undefined;

    const publicPassed = (phases?.phaseA?.passedCount || 0) + (phases?.phaseB?.passedCount || 0);
    const publicTotal = (phases?.phaseA?.totalCount || spec.phases.phaseA.totalCount)
        + (phases?.phaseB?.totalCount || spec.phases.phaseB.totalCount);

    const raw: DesignPatternPreview = {
        patternId: spec.patternId,
        ...(cleanPhases && Object.keys(cleanPhases).length ? { phases: cleanPhases } : {}),
        structuralChecks: structuralChecks.map((c) => ({
            ruleId: c.ruleId,
            kind: c.kind,
            passed: c.passed,
            message: c.message.slice(0, 500),
        })),
        behavioralSummary: {
            publicPassed,
            publicTotal,
            ...(purpose !== 'run' && phases?.phaseC && !isSkippedPhasePreview(phases.phaseC) ? { extensionPointsVerified: phases.phaseC.passed } : {}),
        },
        ...(metrics ? { metrics } : {}),
    };

    return sanitizeDesignPatternPreview(raw, purpose);
}