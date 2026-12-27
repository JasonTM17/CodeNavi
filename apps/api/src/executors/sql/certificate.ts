import { isReleaseCommit, isSha256Identity, sha256EvidenceDigest } from '../../platform/execution/evidence-identity.ts';

export const requiredSqlChecks = [
    'native reference, null, duplicate, bigint',
    'native protocol and privilege defense',
    'native cancel + destruction',
    'native watchdog + destruction',
    'two concurrent slots preserve separate state',
    'expired manifest recovers abandoned slot',
];

export function validateSqlCertificate(
    bytes: Uint8Array,
    { sourceCommit, evidenceSha256 }: { sourceCommit: string; evidenceSha256: string },
) {
    if (
        bytes.byteLength > 2 * 1024 * 1024 ||
        !isSha256Identity(evidenceSha256) ||
        !isReleaseCommit(sourceCommit)
    ) {
        throw new Error('SQL_CERTIFICATE_IDENTITY_REQUIRED');
    }
    if (sha256EvidenceDigest(bytes) !== evidenceSha256) {
        throw new Error('SQL_EVIDENCE_DIGEST_MISMATCH');
    }
    const cert = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    if (
        cert.contractVersion !== 1 ||
        cert.gate !== 'sql-native' ||
        cert.passed !== true ||
        cert.sourceCommit !== sourceCommit
    ) {
        throw new Error('SQL_CERTIFICATE_RELEASE_MISMATCH');
    }
    if (cert.sourceTreeVerified !== true) throw new Error('SQL_SOURCE_TREE_UNVERIFIED');
    const verified: Record<string, any> = {};
    for (const dialect of ['postgresql', 'mysql']) {
        const proof = cert.dialects?.[dialect];
        if (!proof) continue;
        const report = cert.reports?.[dialect] || (cert.dialect === dialect ? cert : null);
        if (
            !report ||
            report.gate !== 'sql-native' ||
            report.passed !== true ||
            report.sourceCommit !== sourceCommit ||
            report.dialect !== dialect ||
            report.status !== 'pass' ||
            report.sourceTreeVerified !== true ||
            !Array.isArray(report.checks)
        ) {
            throw new Error('SQL_NATIVE_REPORT_REQUIRED');
        }
        if (
            !requiredSqlChecks.every((name) =>
                report.checks.some((check: any) => check.gate === name && check.status === 'pass'),
            ) ||
            report.checks.some((check: any) => check.status !== 'pass')
        ) {
            throw new Error('SQL_NATIVE_GATES_INCOMPLETE');
        }
        const environment = report.environment;
        if (
            environment?.hostPlatform !== 'linux' ||
            environment?.hostOs !== 'posix' ||
            environment?.containerNetwork !== 'none' ||
            environment?.databaseTransport !== 'unix-socket' ||
            environment?.socketMountPresent !== true ||
            environment?.productionIsolationEvidence !== true
        ) {
            throw new Error('SQL_ISOLATION_ENVIRONMENT_UNVERIFIED');
        }
        if (
            proof.passed !== true ||
            proof.cancellationSafe !== true ||
            !isSha256Identity(proof.runtimeDigest) ||
            !isSha256Identity(proof.imageId) ||
            typeof proof.evidenceRef !== 'string' ||
            !proof.evidenceRef
        ) {
            throw new Error('SQL_RUNTIME_IDENTITY_REQUIRED');
        }
        verified[dialect] = proof;
    }
    if (!Object.keys(verified).length) throw new Error('SQL_NATIVE_REPORT_REQUIRED');
    return { ...cert, dialects: verified };
}
