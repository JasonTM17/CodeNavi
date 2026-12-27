import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { Runtime } from '@codenavi/algorithm';
import type { Executor, ExecutorRegistryPort } from '../../platform/contracts/ports.ts';
import { createDevLocalAlgorithmPort, DEV_ALGORITHM_DIGEST } from './dev-local-sandbox.ts';
import { validateRuntimeAttestation } from './executor-attestation.ts';
import { GoJudgeClient } from './gojudge-client.ts';
import type { NativeSandboxPort } from './sandbox-contract.ts';

const require = createRequire(import.meta.url);
// Registration is derived from the versioned contracts table, never from a
// literal RUNTIMES x modes product: a future stdin/stdout-only runtime gets
// exactly the modes the table declares.
const { algorithmModeRuntimePairs } = require('../../../../../packages/contracts/index.cjs') as {
    algorithmModeRuntimePairs(): ReadonlyArray<{ readonly mode: 'stdin_stdout' | 'function' | 'class_sequence'; readonly runtime: Runtime }>;
};

export interface AlgorithmPluginConfig {
    enabled?: boolean;
    endpoint?: string;
    attestationFile?: string;
    evidenceSha256?: string;
    sourceCommit?: string;
    runtimeImageDigest?: string;
    devLocal?: boolean;
}

export type AlgorithmExecutorFactory = (port: NativeSandboxPort) => Executor['execute'];

export async function registerAlgorithmExecutors(
    service: ExecutorRegistryPort,
    createExecutor: AlgorithmExecutorFactory,
    config: AlgorithmPluginConfig = {},
): Promise<() => Promise<void>> {
    if (config.enabled) {
        if (!config.attestationFile || !config.endpoint || !config.evidenceSha256 || !config.sourceCommit || !config.runtimeImageDigest) {
            throw new Error('Algorithm runtime attestation and endpoint are required');
        }
        const evidence = validateRuntimeAttestation(readFileSync(config.attestationFile), {
            evidenceSha256: config.evidenceSha256,
            sourceCommit: config.sourceCommit,
            runtimeImageDigest: config.runtimeImageDigest,
        });
        const dispose: Array<() => void | Promise<void>> = [];
        const unregister = () => {
            for (const remove of dispose.splice(0)) void remove();
        };
        const sandbox = new GoJudgeClient(config.endpoint, unregister);
        const observed = await sandbox.inspect();
        if (
            observed.buildVersion !== evidence.sandbox.buildVersion ||
            observed.cgroupType !== evidence.sandbox.cgroupType
        ) {
            throw new Error('Live sandbox differs from certified sandbox');
        }
        const execute = createExecutor(
            sandbox.port({
                cancellationVerified: true,
                resourceLimitsVerified: true,
                customRunVerified: evidence.customRunVerified,
            }),
        );
        for (const pair of algorithmModeRuntimePairs()) {
            dispose.push(
                await service.registerExecutor(pair.mode, pair.runtime, {
                    execute,
                    version: 'codenavi-harness/1',
                    runtimeDigest: config.runtimeImageDigest,
                    verified: true,
                    cancellationSafe: true,
                    customRunVerified: evidence.customRunVerified,
                    evidenceRef: config.evidenceSha256,
                }),
            );
        }
        return async () => {
            unregister();
            await sandbox.close();
        };
    }

    if (config.devLocal && process.env.CODENAVI_DEV_LOCAL === '1') {
        const execute = createExecutor(createDevLocalAlgorithmPort());
        const dispose: Array<() => void | Promise<void>> = [];
        for (const runtimeId of ['javascript', 'python'] as const) {
            for (const mode of ['stdin_stdout', 'function', 'class_sequence']) {
                dispose.push(
                    await service.registerExecutor(mode, runtimeId, {
                        execute,
                        version: 'codenavi-dev-local/1',
                        runtimeDigest: DEV_ALGORITHM_DIGEST,
                        verified: true,
                        cancellationSafe: true,
                        customRunVerified: true,
                        evidenceRef: 'dev-local:unsandboxed',
                    }),
                );
            }
        }
        return async () => {
            for (const remove of dispose.splice(0)) await remove();
        };
    }

    return async () => {};
}
