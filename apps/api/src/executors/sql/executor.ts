import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import type { ExecutorRegistryPort } from '../../platform/contracts/ports.ts';
import { isReleaseCommit, isSha256Identity, sha256EvidenceDigest } from '../../platform/execution/evidence-identity.ts';

const require = createRequire(import.meta.url);
const { canonicalJson, sha256, validateIdentity, VERDICTS } = require('../../../../../packages/contracts/index.cjs');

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

export function sqlJob(job: any) {
    const { runtimeId, execution } = job;
    if (!['postgresql', 'mysql'].includes(runtimeId) || job.mode !== 'sql_query') {
        throw new Error('UNSUPPORTED_SQL_CAPABILITY');
    }
    const identity = validateIdentity(
        Object.fromEntries(
            ['recordId', 'domainId', 'attemptId', 'generation', 'leaseToken', 'sequence'].map((k) => [
                k,
                job[k],
            ]),
        ),
    );
    const variant = execution.sql?.dialects?.[runtimeId];
    if (!variant || variant.dialect !== runtimeId) throw new Error('SQL_DIALECT_VARIANT_REQUIRED');
    const limits = execution.limits;
    const spec = {
        ...variant,
        limits: {
            ...variant.limits,
            query_ms: Math.min(2000, limits.wallMs, variant.limits?.query_ms || 2000),
            max_source_bytes: Math.min(
                65536,
                limits.maxSourceBytes,
                variant.limits?.max_source_bytes || 65536,
            ),
            max_bytes: Math.min(8388608, limits.outputBytes, variant.limits?.max_bytes || 8388608),
        },
    };
    const datasets = execution.testcases.map((test: any) => ({
        id: test.id,
        visibility: test.hidden ? 'hidden' : 'public',
        schema: test.input[runtimeId].schema,
        seed: test.input[runtimeId].seed,
        expected: test.expected[runtimeId],
    }));
    const raw = canonicalJson(datasets);
    return {
        contractVersion: 1,
        identity,
        purpose: job.purpose,
        source: job.source,
        spec,
        datasets,
        testPackageDigest: `sha256:${sha256(raw)}`,
        problemRevisionId: job.revisionId,
    };
}

export function resultForCore(job: any, result: any) {
    const identity = validateIdentity(result.identity);
    for (const key of ['recordId', 'domainId', 'attemptId', 'generation', 'leaseToken']) {
        if (identity[key] !== job[key]) throw new Error('WORKER_IDENTITY_MISMATCH');
    }
    if (
        identity.sequence <= job.sequence ||
        !VERDICTS.includes(result.verdict) ||
        result.contractVersion !== 1
    ) {
        throw new Error('WORKER_PROTOCOL_MISMATCH');
    }
    const output: Record<string, any> = {
        verdict: result.verdict,
        reasonCode: /^[A-Z0-9_]+$/.test(result.reasonCode || '') ? result.reasonCode : 'WORKER_ERROR',
        timeMs: Math.max(0, Number(result.timingMs?.query) || 0),
        passed: result.passed,
        total: result.total,
    };
    if (Number.isFinite(result.memoryKiB)) output.memoryKiB = result.memoryKiB;
    if (
        job.purpose === 'run' &&
        job.mode === 'sql_query' &&
        job.execution.testcases.every((test: any) => test.hidden === false) &&
        Array.isArray(result.publicFeedback)
    ) {
        const publicIds = new Set(job.execution.testcases.map((test: any) => test.id));
        if (result.publicFeedback.every((item: any) => publicIds.has(item.datasetId))) {
            output.publicFeedback = result.publicFeedback;
        }
    }
    return output;
}

export function createSqlExecutor({
    endpoint,
    token,
    dialect,
    runtimeDigest,
    evidenceRef,
    fetchImpl = fetch,
}: {
    endpoint: string;
    token: string;
    dialect: string;
    runtimeDigest: string;
    evidenceRef: string;
    fetchImpl?: typeof fetch;
}) {
    const url = new URL(endpoint);
    if (
        !['http:', 'https:'].includes(url.protocol) ||
        url.username ||
        url.password ||
        url.search ||
        url.hash
    ) {
        throw new Error('INVALID_SQL_ENDPOINT');
    }
    if (!token || token.length < 32) throw new Error('SQL_AUTH_TOKEN_REQUIRED');
    const call = async (path: string, body: any, signal: AbortSignal) => {
        const response = await fetchImpl(new URL(path, url), {
            method: body ? 'POST' : 'GET',
            redirect: 'error',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
            body: body ? canonicalJson(body) : undefined,
            signal,
        });
        if (!response.ok) throw new Error(`SQL_WORKER_HTTP_${response.status}`);
        if (!response.body?.getReader) throw new Error('WORKER_STREAM_REQUIRED');
        const reader = response.body.getReader();
        const chunks: Buffer[] = [];
        let bytes = 0;
        try {
            while (true) {
                const { value, done } = await reader.read();
                if (done) break;
                bytes += value.byteLength;
                if (bytes > 1024 * 1024) {
                    await reader.cancel();
                    throw new Error('WORKER_RESPONSE_LIMIT');
                }
                chunks.push(Buffer.from(value));
            }
        } finally {
            reader.releaseLock();
        }
        return JSON.parse(Buffer.concat(chunks).toString('utf8'));
    };
    return {
        version: 'codenavi-sql/1',
        runtimeDigest,
        evidenceRef,
        verified: true,
        cancellationSafe: true,
        async execute(job: any, signal: AbortSignal) {
            if (job.runtimeId !== dialect) throw new Error('WORKER_DIALECT_MISMATCH');
            if (signal.aborted) throw new Error('ATTEMPT_CANCELED');
            const request = { ...sqlJob(job), runtimeImageDigest: runtimeDigest };
            let cancelPromise: Promise<any> | undefined;
            const cancel = () => {
                cancelPromise = call(
                    '/v1/cancel',
                    { identity: request.identity },
                    AbortSignal.timeout(5000),
                ).catch(() => null);
            };
            signal.addEventListener('abort', cancel, { once: true });
            try {
                const result = await call('/v1/execute', request, AbortSignal.timeout(150000));
                if (cancelPromise) await cancelPromise;
                return resultForCore(job, result);
            } catch (error) {
                cancel();
                await cancelPromise;
                throw Object.assign(new Error('WORKER_CLEANUP_UNCONFIRMED', { cause: error }), {
                    code: 'WORKER_CLEANUP_UNCONFIRMED',
                    cleanupPending: true,
                });
            } finally {
                signal.removeEventListener('abort', cancel);
            }
        },
    };
}

export interface SqlConfig {
    endpoint?: string;
    certificateFile?: string;
    sourceCommit?: string;
    evidenceSha256?: string;
}

export async function registerSqlExecutors(
    service: ExecutorRegistryPort,
    config: SqlConfig = {},
): Promise<() => void> {
    const token = process.env.CODENAVI_SQL_TOKEN || '';
    const endpoint = config.endpoint || process.env.CODENAVI_SQL_ENDPOINT || 'http://127.0.0.1:8110';
    if (!config.certificateFile || token.length < 32) return () => {};
    const certificate = validateSqlCertificate(await readFile(config.certificateFile), {
        sourceCommit: config.sourceCommit || '',
        evidenceSha256: config.evidenceSha256 || '',
    });
    if (certificate.contractVersion !== 1 || certificate.gate !== 'sql-native' || !certificate.passed) {
        return () => {};
    }
    const response = await fetch(new URL('/healthz', endpoint), {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(5000),
        redirect: 'error',
    });
    if (!response.ok) return () => {};
    const health = (await response.json()) as any;
    const dispose: Array<() => void | Promise<void>> = [];
    for (const dialect of ['postgresql', 'mysql']) {
        const proof = certificate.dialects?.[dialect];
        const live = health.capabilities?.[dialect];
        if (
            !proof?.passed ||
            !proof.cancellationSafe ||
            !live?.available ||
            live.imageId !== proof.imageId ||
            !isSha256Identity(proof.runtimeDigest) ||
            !certificate.sourceCommit
        ) {
            continue;
        }
        dispose.push(
            await service.registerExecutor(
                'sql_query',
                dialect,
                createSqlExecutor({
                    endpoint,
                    token,
                    dialect,
                    runtimeDigest: proof.runtimeDigest,
                    evidenceRef: `${certificate.sourceCommit}:${proof.evidenceRef}`,
                }),
            ),
        );
    }
    return async () => {
        for (const remove of dispose.splice(0)) await remove();
    };
}
