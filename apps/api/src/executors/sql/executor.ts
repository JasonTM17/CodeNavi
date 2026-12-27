import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import type { ExecutorRegistryPort } from '../../platform/contracts/ports.ts';
import { isSha256Identity } from '../../platform/execution/evidence-identity.ts';
import { validateSqlCertificate } from './certificate.ts';
import { assertSqlResultIdentity, resultForCore, sqlJob } from './protocol-adapter.ts';

const require = createRequire(import.meta.url);
const { canonicalJson } = require('../../../../../packages/contracts/index.cjs');

export { requiredSqlChecks, validateSqlCertificate } from './certificate.ts';
export { sqlJob, resultForCore } from './protocol-adapter.ts';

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
                cancelPromise ??= call(
                    '/v1/cancel',
                    { identity: request.identity },
                    AbortSignal.timeout(5000),
                ).catch(() => null);
                return cancelPromise;
            };
            signal.addEventListener('abort', cancel, { once: true });
            try {
                const result = await call('/v1/execute', request, AbortSignal.timeout(150000));
                // Reject a mismatched worker response before it can become a result record.
                assertSqlResultIdentity(job, result);
                if (cancelPromise) await cancelPromise;
                return resultForCore(job, result);
            } catch (error) {
                await cancel();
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
