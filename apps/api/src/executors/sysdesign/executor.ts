import { createRequire } from 'node:module';
import { simulateArchitecture } from '@codenavi/sysdesign';
import type { Purpose } from '@codenavi/sysdesign';
import type { ExecutorRegistryPort } from '../../platform/contracts/ports.ts';
import { runStartupAttestation } from './startup-attestation.ts';
import type { SysDesignAttestation } from './startup-attestation.ts';

export { EXECUTOR_VERSION, runStartupAttestation } from './startup-attestation.ts';
export type { SysDesignAttestation } from './startup-attestation.ts';

const require = createRequire(import.meta.url);
const contracts = require('../../../../../packages/contracts/index.cjs');

export interface SysDesignJob {
    mode: string;
    runtimeId: string;
    purpose?: Purpose;
    source: string;
    execution?: {
        systemDesign?: unknown;
        limits?: {
            wallMs?: number;
            maxSourceBytes?: number;
        };
    };
}

export function createSysDesignExecutor() {
    return async (job: SysDesignJob, signal: AbortSignal) => {
        if (signal.aborted) {
            const err = new Error('Simulation aborted before start');
            (err as any).code = 'ABORTED';
            throw err;
        }
        if (job?.mode !== 'system_design' || job?.runtimeId !== 'sysdesign_sim') {
            return {
                verdict: 'SE',
                reasonCode: 'INVALID_RUNTIME_MODE',
                timeMs: 0,
                memoryKiB: 0,
                passed: 0,
                total: 0,
            };
        }
        const purpose: Purpose = job.purpose === 'run' || job.purpose === 'validate' ? job.purpose : 'submit';
        const maxBytes = job.execution?.limits?.maxSourceBytes ?? 131072;
        if (typeof job.source !== 'string' || Buffer.byteLength(job.source, 'utf8') > maxBytes) {
            return {
                verdict: 'CE',
                reasonCode: 'SOURCE_LIMIT',
                timeMs: 0,
                memoryKiB: 0,
                passed: 0,
                total: 0,
            };
        }

        const result = simulateArchitecture(job.execution?.systemDesign, job.source, { purpose });
        if (signal.aborted) {
            const err = new Error('Simulation aborted');
            (err as any).code = 'ABORTED';
            throw err;
        }

        const sanitizedPreview = contracts.sanitizeSystemDesignPreview(result.systemDesignPreview, purpose);

        return {
            verdict: result.verdict,
            reasonCode: result.reasonCode,
            timeMs: result.timeMs,
            memoryKiB: result.memoryKiB,
            passed: result.passed,
            total: result.total,
            ...(result.verdict === 'AC' ? { stars: result.stars, monthlyCostUsd: result.monthlyCostUsd } : {}),
            systemDesignPreview: sanitizedPreview,
        };
    };
}

export async function registerSysDesignExecutor(
    service: ExecutorRegistryPort,
    attest: () => SysDesignAttestation = runStartupAttestation,
): Promise<() => Promise<void>> {
    const attestation = attest();
    const execute = createSysDesignExecutor();
    return await service.registerExecutor('system_design', 'sysdesign_sim', {
        execute,
        version: attestation.version,
        runtimeDigest: attestation.runtimeDigest,
        verified: true,
        cancellationSafe: true,
        evidenceRef: attestation.evidenceRef,
    });
}
