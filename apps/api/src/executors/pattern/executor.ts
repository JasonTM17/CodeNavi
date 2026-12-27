import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { isReleaseCommit, isSha256Identity, sha256EvidenceDigest } from '../../platform/execution/evidence-identity.ts';
import {
    createLocalPatternPort,
    createPatternExecutor,
    GoJudgePatternClient,
    PATTERN_RUNTIMES,
    PatternSandboxCleanupError,
    PatternSandboxExecutionError,
} from '@codenavi/patterns';
import type { ExecutorRegistryPort } from '../../platform/contracts/ports.ts';

export {
    createPatternExecutor,
    createLocalPatternPort,
    GoJudgePatternClient,
    PatternSandboxCleanupError,
    PatternSandboxExecutionError,
};

export interface PatternPluginConfig {
    enabled?: boolean;
    endpoint?: string;
    attestationFile?: string;
    evidenceSha256?: string;
    sourceCommit?: string;
    runtimeImageDigest?: string;
    devLocal?: boolean;
}

export function verifyPatternAttestation(bytes: Uint8Array, config: PatternPluginConfig) {
    if (bytes.byteLength > 4 * 1024 * 1024) throw new Error('Pattern runtime evidence is oversized');
    const evidenceSha256 = config.evidenceSha256 || '';
    for (const digest of [config.runtimeImageDigest || '', evidenceSha256]) {
        if (!isSha256Identity(digest)) throw new Error('Resolved SHA-256 identity required');
    }
    if (!isReleaseCommit(config.sourceCommit || '')) throw new Error('Exact release commit required');
    if (sha256EvidenceDigest(bytes) !== config.evidenceSha256) {
        throw new Error('Pattern runtime evidence digest mismatch');
    }
    const evidence = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    if (
        evidence.gate !== 'P04_PATTERN_MATRIX' ||
        evidence.status !== 'pass' ||
        evidence.dirty !== false ||
        evidence.commit !== config.sourceCommit ||
        evidence.runtimeImageDigest !== config.runtimeImageDigest ||
        evidence.contractVersion !== 1 ||
        evidence.cancellation?.status !== 'pass' ||
        evidence.resources?.status !== 'pass' ||
        evidence.sandbox?.seccomp !== true ||
        evidence.sandbox?.fixSymlinkEscape !== true
    ) {
        throw new Error('Pattern runtime evidence does not certify this release');
    }
    return evidence;
}

export const DEV_PATTERN_DIGEST = `sha256:${createHash('sha256').update('codenavi-dev-local-patterns-v1').digest('hex')}` as const;

export async function registerPatternExecutors(
    service: ExecutorRegistryPort,
    config: PatternPluginConfig = {},
): Promise<() => Promise<void>> {
    if (config.enabled) {
        if (!config.attestationFile || !config.endpoint || !config.runtimeImageDigest || !config.evidenceSha256) {
            throw new Error('Design Pattern runtime attestation and endpoint are required');
        }
        const evidence = verifyPatternAttestation(readFileSync(config.attestationFile), config);
        const dispose: Array<() => void | Promise<void>> = [];
        const unregister = () => {
            for (const remove of dispose.splice(0)) void remove();
        };
        const sandbox = new GoJudgePatternClient(config.endpoint, unregister);
        const observed = await sandbox.inspect();
        if (
            observed.buildVersion !== evidence.sandbox.buildVersion ||
            observed.cgroupType !== evidence.sandbox.cgroupType
        ) {
            throw new Error('Live sandbox differs from certified pattern sandbox');
        }
        const execute = createPatternExecutor({
            port: sandbox.port({ cancellationVerified: true, resourceLimitsVerified: true }),
        });
        for (const runtimeId of PATTERN_RUNTIMES) {
            dispose.push(
                await service.registerExecutor('design_pattern', runtimeId, {
                    execute,
                    version: 'codenavi-patterns/1',
                    runtimeDigest: config.runtimeImageDigest,
                    verified: true,
                    cancellationSafe: true,
                    evidenceRef: config.evidenceSha256,
                }),
            );
        }
        return async () => {
            unregister();
            await sandbox.close();
        };
    }

    if (process.env.CODENAVI_LOCAL_PATTERN_CERT === '1' || (config.devLocal && process.env.CODENAVI_DEV_LOCAL === '1')) {
        const prev = process.env.CODENAVI_LOCAL_PATTERN_CERT;
        if (config.devLocal && process.env.CODENAVI_DEV_LOCAL === '1' && prev !== '1') {
            process.env.CODENAVI_LOCAL_PATTERN_CERT = '1';
        }
        let execute: ReturnType<typeof createPatternExecutor>;
        try {
            execute = createPatternExecutor({ port: createLocalPatternPort() });
        } finally {
            if (prev === undefined) delete process.env.CODENAVI_LOCAL_PATTERN_CERT;
            else process.env.CODENAVI_LOCAL_PATTERN_CERT = prev;
        }
        const runtimes =
            prev === '1' ? PATTERN_RUNTIMES : (['javascript', 'python'] as const);
        const dispose: Array<() => void | Promise<void>> = [];
        for (const runtimeId of runtimes) {
            dispose.push(
                await service.registerExecutor('design_pattern', runtimeId, {
                    execute,
                    version: 'codenavi-patterns/1',
                    runtimeDigest: DEV_PATTERN_DIGEST,
                    verified: true,
                    cancellationSafe: true,
                    evidenceRef: prev === '1' ? 'local-pattern-cert:1' : 'dev-local:unsandboxed',
                }),
            );
        }
        return async () => {
            for (const remove of dispose.splice(0)) await remove();
        };
    }

    return async () => {};
}
