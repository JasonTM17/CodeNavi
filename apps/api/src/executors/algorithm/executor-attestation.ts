import { createHash } from 'node:crypto';
import { RUNTIMES } from '@codenavi/algorithm';

export function isSha256Identity(value: unknown): value is `sha256:${string}` {
    return typeof value === 'string' && /^sha256:[0-9a-f]{64}$/.test(value);
}

export function isReleaseCommit(value: unknown): value is string {
    return typeof value === 'string' && /^[0-9a-f]{40}$/.test(value);
}

export function sha256EvidenceDigest(bytes: Uint8Array): `sha256:${string}` {
    return `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
}

export interface AttestationConfig {
    runtimeImageDigest: string;
    sourceCommit: string;
    evidenceSha256: string;
}

export function validateRuntimeAttestation(bytes: Uint8Array, config: AttestationConfig) {
    if (bytes.byteLength > 4 * 1024 * 1024) throw new Error('Runtime evidence is oversized');
    for (const value of [config.runtimeImageDigest, config.evidenceSha256]) {
        if (!isSha256Identity(value)) throw new Error('A resolved SHA-256 identity is required');
    }
    if (!isReleaseCommit(config.sourceCommit)) throw new Error('An exact release commit is required');
    if (sha256EvidenceDigest(bytes) !== config.evidenceSha256) {
        throw new Error('Runtime evidence digest differs');
    }
    const evidence = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    if (
        evidence.gate !== 'P04_ALGORITHM_MATRIX' ||
        evidence.status !== 'pass' ||
        evidence.dirty !== false ||
        evidence.commit !== config.sourceCommit ||
        evidence.runtimeImageDigest !== config.runtimeImageDigest ||
        evidence.harnessVersion !== 'codenavi-harness/1' ||
        evidence.contractVersion !== 1 ||
        evidence.cancellation?.status !== 'pass' ||
        evidence.resources?.status !== 'pass' ||
        evidence.sandbox?.seccomp !== true ||
        evidence.sandbox?.fixSymlinkEscape !== true ||
        !Array.isArray(evidence.runs)
    ) {
        throw new Error('Runtime evidence does not certify this release');
    }
    for (const runtime of RUNTIMES) {
        for (const mode of ['stdin_stdout', 'function', 'class_sequence']) {
            for (const kind of ['reference', 'mutant']) {
                if (
                    !evidence.runs.some(
                        (r: any) =>
                            r.runtime === runtime &&
                            r.mode === mode &&
                            r.kind === kind &&
                            r.status === 'pass' &&
                            r.testcases > 0,
                    )
                ) {
                    throw new Error('Runtime matrix has an uncertified cell');
                }
            }
        }
    }
    let customRunVerified = false;
    if (Object.hasOwn(evidence, 'customRun')) {
        const custom = evidence.customRun;
        const modes = ['stdin_stdout', 'function', 'class_sequence'];
        if (
            !custom ||
            custom.version !== 'codenavi-custom-run/1' ||
            custom.status !== 'pass' ||
            !Array.isArray(custom.cells) ||
            custom.cells.length !== RUNTIMES.length * modes.length ||
            evidence.cancellation?.acknowledged !== true ||
            !Number.isFinite(evidence.cancellation.elapsedMs) ||
            evidence.cancellation.elapsedMs < 0 ||
            evidence.cancellation.elapsedMs >= 5000
        ) {
            throw new Error('Custom Run evidence is incomplete');
        }
        const cells = new Set<string>();
        for (const cell of custom.cells) {
            if (
                !cell ||
                !RUNTIMES.includes(cell.runtime) ||
                !modes.includes(cell.mode) ||
                cell.status !== 'pass' ||
                !Number.isSafeInteger(cell.executions) ||
                cell.executions < 2 ||
                cell.completedWithoutOracle !== true ||
                cell.wrongAnswerUngraded !== true ||
                cells.has(`${cell.runtime}:${cell.mode}`)
            ) {
                throw new Error('Custom Run matrix has an uncertified cell');
            }
            cells.add(`${cell.runtime}:${cell.mode}`);
        }
        customRunVerified = true;
    }
    return { ...evidence, customRunVerified };
}
