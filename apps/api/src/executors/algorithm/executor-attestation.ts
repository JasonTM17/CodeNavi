import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
// The certified cell set comes from the same versioned contracts table that
// manifest validation and executor registration read. The optional table is a
// pinned contract version for certification replay; production callers pass
// no table and therefore always certify the canonical table.
const { algorithmModeRuntimePairs } = require('../../../../../packages/contracts/index.cjs') as {
    algorithmModeRuntimePairs(table?: ModeRuntimeTable): ReadonlyArray<{ readonly mode: 'stdin_stdout' | 'function' | 'class_sequence'; readonly runtime: string }>;
};
type ModeRuntimeTable = Readonly<Record<string, readonly string[]>>;

const EVIDENCE_KINDS = ['reference', 'mutant'] as const;
const MODE_RUNTIME_SEPARATOR = ':';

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

export function validateRuntimeAttestation(
    bytes: Uint8Array,
    config: AttestationConfig,
    table?: ModeRuntimeTable,
) {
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
    const pairs = algorithmModeRuntimePairs(table);
    const declared = new Set(pairs.map((pair) => `${pair.mode}${MODE_RUNTIME_SEPARATOR}${pair.runtime}`));
    // `runs` legitimately repeats one cell per problem and per solution: two
    // mutants of one problem+runtime produce the same {problem,title,runtime,
    // mode,kind,testcases,status} cell, so a cell-level duplicate check would
    // reject a real report. Only pair/kind membership is validated here; the
    // one-cell-per-pair rule belongs to `customRun.cells`.
    for (const run of evidence.runs) {
        if (
            !run ||
            typeof run !== 'object' ||
            !declared.has(`${run.mode}${MODE_RUNTIME_SEPARATOR}${run.runtime}`) ||
            !EVIDENCE_KINDS.includes(run.kind)
        ) {
            throw new Error('Runtime matrix names an undeclared certification cell');
        }
    }
    for (const pair of pairs) {
        for (const kind of EVIDENCE_KINDS) {
            if (
                !evidence.runs.some(
                    (r: any) =>
                        r.runtime === pair.runtime &&
                        r.mode === pair.mode &&
                        r.kind === kind &&
                        r.status === 'pass' &&
                        r.testcases > 0,
                )
            ) {
                throw new Error('Runtime matrix has an uncertified cell');
            }
        }
    }
    let customRunVerified = false;
    if (Object.hasOwn(evidence, 'customRun')) {
        const custom = evidence.customRun;
        if (
            !custom ||
            custom.version !== 'codenavi-custom-run/1' ||
            custom.status !== 'pass' ||
            !Array.isArray(custom.cells) ||
            custom.cells.length !== pairs.length ||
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
                !declared.has(`${cell.mode}${MODE_RUNTIME_SEPARATOR}${cell.runtime}`) ||
                cell.status !== 'pass' ||
                !Number.isSafeInteger(cell.executions) ||
                cell.executions < 2 ||
                cell.completedWithoutOracle !== true ||
                cell.wrongAnswerUngraded !== true ||
                cells.has(`${cell.runtime}${MODE_RUNTIME_SEPARATOR}${cell.mode}`)
            ) {
                throw new Error('Custom Run matrix has an uncertified cell');
            }
            cells.add(`${cell.runtime}${MODE_RUNTIME_SEPARATOR}${cell.mode}`);
        }
        customRunVerified = true;
    }
    return { ...evidence, customRunVerified };
}
