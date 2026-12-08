// One environment parser for every deployable entrypoint. A second process role must not
// invent its own defaults, or the split works in the README and fails on the host.
import type { AlgorithmPluginConfig } from '../executors/algorithm-executor.ts';
import type { PatternPluginConfig } from '../executors/pattern-executor.ts';
import type { SqlConfig } from '../executors/sql-executor.ts';

export const PROCESS_ROLES = ['http', 'worker', 'all'] as const;
export type ProcessRole = (typeof PROCESS_ROLES)[number];

export interface JudgeQueueConfig {
    concurrency?: number;
    leaseMs?: number;
    maxPending?: number;
    maxPendingPerUser?: number;
}

export interface RuntimeConfig {
    role: ProcessRole;
    servesHttp: boolean;
    dispatches: boolean;
    environment: string;
    production: boolean;
    devLocal: boolean;
    mongoUrl?: string;
    mongoDb: string;
    host: string;
    port: number;
    sessionSecret?: string;
    bootstrapAdminPassword?: string;
    seedProblems: boolean;
    judge: JudgeQueueConfig;
    goJudge?: AlgorithmPluginConfig;
    patternJudge?: PatternPluginConfig;
    sql?: SqlConfig;
}

function optionalPositiveInt(name: string, maximum = Number.MAX_SAFE_INTEGER, minimum = 1, env: NodeJS.ProcessEnv): number | undefined {
    const raw = env[name];
    if (raw === undefined || raw === '') return undefined;
    const value = Number(raw);
    if (!Number.isSafeInteger(value) || value < minimum || value > maximum) throw new Error(`Invalid ${name}`);
    return value;
}

// Shared by every tier that builds a CodeNaviService: a dispatcher that defaulted differently
// from the monolith would change queue behaviour the moment the topology split.
export const JUDGE_DEFAULTS = { concurrency: 2, leaseMs: 30000, maxPending: 1000, maxPendingPerUser: 10 } as const;

export function judgeServiceOptions(config: RuntimeConfig) {
    return {
        worker: config.dispatches,
        concurrency: config.judge.concurrency ?? JUDGE_DEFAULTS.concurrency,
        leaseMs: config.judge.leaseMs ?? JUDGE_DEFAULTS.leaseMs,
        maxPending: config.judge.maxPending ?? JUDGE_DEFAULTS.maxPending,
        maxPendingPerUser: config.judge.maxPendingPerUser ?? JUDGE_DEFAULTS.maxPendingPerUser,
    };
}

export function readRuntimeConfig(env: NodeJS.ProcessEnv = process.env): RuntimeConfig {
    const rawRole = env.CODENAVI_ROLE || 'all';
    if (!(PROCESS_ROLES as readonly string[]).includes(rawRole)) throw new Error('Invalid CODENAVI_ROLE');
    const role = rawRole as ProcessRole;
    // An explicit worker-role process that still served HTTP would hold the identity secrets
    // it does not need, so the role wins over the legacy worker switch.
    const dispatches = role === 'worker' || (role !== 'http' && env.CODENAVI_WORKER !== '0');
    const servesHttp = role !== 'worker';

    const environment = env.CODENAVI_ENV || env.NODE_ENV || 'development';
    if (!['development', 'test', 'staging', 'production'].includes(environment)) throw new Error('Invalid CODENAVI_ENV/NODE_ENV');
    const production = environment === 'production' || environment === 'staging';
    const devLocal = env.CODENAVI_DEV_LOCAL === '1';
    const mongoUrl = env.CODENAVI_MONGO_URL || env.MONGO_URL;
    const host = env.HOST || '127.0.0.1';
    const port = env.PORT ? Number(env.PORT) : 8888;
    if (!Number.isSafeInteger(port) || port < 1 || port > 65535) throw new Error('Invalid PORT');
    if (production) {
        if (!mongoUrl) throw new Error('Production requires CODENAVI_MONGO_URL');
        if (devLocal) throw new Error('CODENAVI_DEV_LOCAL is forbidden in production');
        // Only the cookie-issuing tier needs the signing secret; the judging tier never sees it.
        if (servesHttp && (env.CODENAVI_SESSION_SECRET || '').length < 32) {
            throw new Error('Production requires CODENAVI_SESSION_SECRET of at least 32 characters');
        }
    }

    const sourceCommit = env.CODENAVI_SOURCE_COMMIT || '';
    return {
        role,
        servesHttp,
        dispatches,
        environment,
        production,
        devLocal,
        mongoUrl,
        mongoDb: env.CODENAVI_MONGO_DB || 'codenavi',
        host,
        port,
        sessionSecret: env.CODENAVI_SESSION_SECRET || undefined,
        bootstrapAdminPassword: env.CODENAVI_BOOTSTRAP_ADMIN_PASSWORD || undefined,
        seedProblems: devLocal || env.CODENAVI_SEED_PROBLEMS === '1',
        judge: {
            concurrency: optionalPositiveInt('CODENAVI_JUDGE_CONCURRENCY', 8, 1, env),
            leaseMs: optionalPositiveInt('CODENAVI_LEASE_MS', 120000, 10000, env),
            maxPending: optionalPositiveInt('CODENAVI_MAX_PENDING', Number.MAX_SAFE_INTEGER, 1, env),
            maxPendingPerUser: optionalPositiveInt('CODENAVI_MAX_PENDING_PER_USER', Number.MAX_SAFE_INTEGER, 1, env),
        },
        goJudge: env.CODENAVI_GOJUDGE_URL
            ? {
                  enabled: true,
                  endpoint: env.CODENAVI_GOJUDGE_URL,
                  attestationFile: env.CODENAVI_GOJUDGE_ATTESTATION || '',
                  evidenceSha256: env.CODENAVI_GOJUDGE_EVIDENCE_SHA256 || '',
                  sourceCommit,
                  runtimeImageDigest: env.CODENAVI_RUNTIME_IMAGE_DIGEST || '',
              }
            : undefined,
        patternJudge: env.CODENAVI_PATTERN_GOJUDGE_URL
            ? {
                  enabled: true,
                  endpoint: env.CODENAVI_PATTERN_GOJUDGE_URL,
                  attestationFile: env.CODENAVI_PATTERN_ATTESTATION || '',
                  evidenceSha256: env.CODENAVI_PATTERN_EVIDENCE_SHA256 || '',
                  sourceCommit,
                  runtimeImageDigest: env.CODENAVI_RUNTIME_IMAGE_DIGEST || '',
              }
            : undefined,
        sql: env.CODENAVI_SQL_CERT
            ? {
                  endpoint: env.CODENAVI_SQL_ENDPOINT || 'http://127.0.0.1:8110',
                  certificateFile: env.CODENAVI_SQL_CERT,
                  sourceCommit,
                  evidenceSha256: env.CODENAVI_SQL_EVIDENCE_SHA256 || '',
              }
            : undefined,
    };
}
