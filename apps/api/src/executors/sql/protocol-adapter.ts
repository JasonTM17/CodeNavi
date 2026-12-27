import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { canonicalJson, sha256, validateIdentity, VERDICTS } = require('../../../../../packages/contracts/index.cjs');

export function assertSqlResultIdentity(job: any, result: any) {
    const identity = validateIdentity(result.identity);
    for (const key of ['recordId', 'domainId', 'attemptId', 'generation', 'leaseToken']) {
        if (identity[key] !== job[key]) throw new Error('WORKER_IDENTITY_MISMATCH');
    }
    return identity;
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
    const identity = assertSqlResultIdentity(job, result);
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
