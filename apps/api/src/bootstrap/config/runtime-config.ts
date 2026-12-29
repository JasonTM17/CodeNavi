import { readFileSync } from 'node:fs';

// One environment parser for every deployable entrypoint. A second process role must not
// invent its own defaults, or the split works in the README and fails on the host.
import type { AlgorithmPluginConfig } from '../../executors/algorithm-executor.ts';
import type { PatternPluginConfig } from '../../executors/pattern-executor.ts';
import type { SqlConfig } from '../../executors/sql-executor.ts';
import type { OidcProviderConfig } from '../../contexts/identity/service/oidc-service.ts';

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
    /** Absolute public origin; in production the only allowed source of an OIDC redirect_uri. */
    publicBaseUrl?: string;
    oidcProviders?: Record<string, OidcProviderConfig>;
    smtpUrl?: string;
    mailFrom?: string;
    metricsToken?: string;
    shutdownTimeoutMs: number;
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

function readBootstrapAdminPassword(env: NodeJS.ProcessEnv): string | undefined {
    const direct = env.CODENAVI_BOOTSTRAP_ADMIN_PASSWORD;
    const file = env.CODENAVI_BOOTSTRAP_ADMIN_PASSWORD_FILE;
    if (direct && file) {
        throw new Error('Configure either CODENAVI_BOOTSTRAP_ADMIN_PASSWORD or CODENAVI_BOOTSTRAP_ADMIN_PASSWORD_FILE, not both');
    }
    if (!file) return direct || undefined;
    let value: string;
    try {
        value = readFileSync(file, 'utf8').trim();
    } catch {
        throw new Error('Unable to read CODENAVI_BOOTSTRAP_ADMIN_PASSWORD_FILE');
    }
    if (!value) throw new Error('CODENAVI_BOOTSTRAP_ADMIN_PASSWORD_FILE must not be empty');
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

/**
 * Fail-closed parsing of `CODENAVI_OIDC_PROVIDERS`. A malformed provider set must
 * stop the boot rather than silently disable external login, and in production every
 * endpoint must be https so a downgrade cannot be configured by accident.
 */
export function parseOidcProviders(raw: string, isProduction: boolean): Record<string, OidcProviderConfig> | undefined {
    if (!raw) return undefined;
    let parsed: unknown;
    try {
        parsed = JSON.parse(raw);
    } catch {
        throw new Error('Invalid CODENAVI_OIDC_PROVIDERS: not valid JSON');
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('Invalid CODENAVI_OIDC_PROVIDERS: expected a JSON object keyed by provider');
    }
    const providers: Record<string, OidcProviderConfig> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, any>)) {
        if (!/^[a-z0-9][a-z0-9-]{0,30}$/.test(key)) {
            throw new Error(`Invalid CODENAVI_OIDC_PROVIDERS: unsafe provider key ${JSON.stringify(key)}`);
        }
        const required = ['issuer', 'clientId', 'authorizeUrl', 'tokenUrl', 'jwksUrl'];
        if (!value || typeof value !== 'object' || required.some((field) => typeof value[field] !== 'string' || !value[field])) {
            throw new Error(`Invalid CODENAVI_OIDC_PROVIDERS: provider ${JSON.stringify(key)} misses required fields`);
        }
        for (const field of ['issuer', 'authorizeUrl', 'tokenUrl', 'jwksUrl']) {
            const url = value[field] as string;
            const valid = isProduction ? /^https:\/\/[a-zA-Z0-9.-]+(:[0-9]+)?(\/|$)/.test(url) : /^https?:\/\//.test(url);
            if (!valid) {
                throw new Error(
                    `Invalid CODENAVI_OIDC_PROVIDERS: provider ${JSON.stringify(key)} field ${field} must be ${isProduction ? 'an https' : 'an http(s)'} URL`,
                );
            }
        }
        if (value.clientSecret !== undefined && typeof value.clientSecret !== 'string') {
            throw new Error(`Invalid CODENAVI_OIDC_PROVIDERS: provider ${JSON.stringify(key)} clientSecret must be a string`);
        }
        if (value.displayName !== undefined && (typeof value.displayName !== 'string' || value.displayName.length > 100)) {
            throw new Error(`Invalid CODENAVI_OIDC_PROVIDERS: provider ${JSON.stringify(key)} displayName invalid`);
        }
        providers[key] = {
            issuer: value.issuer,
            clientId: value.clientId,
            ...(value.clientSecret !== undefined ? { clientSecret: value.clientSecret } : {}),
            authorizeUrl: value.authorizeUrl,
            tokenUrl: value.tokenUrl,
            jwksUrl: value.jwksUrl,
            ...(value.displayName !== undefined ? { displayName: value.displayName } : {}),
        } as OidcProviderConfig;
    }
    if (!Object.keys(providers).length) return undefined;
    return providers;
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
    const publicBaseUrl = env.CODENAVI_PUBLIC_BASE_URL || undefined;
    const oidcProviders = parseOidcProviders(env.CODENAVI_OIDC_PROVIDERS || '', production);
    const smtpUrl = env.CODENAVI_SMTP_URL || undefined;
    const metricsToken = env.CODENAVI_METRICS_TOKEN || undefined;
    const shutdownTimeoutMs = optionalPositiveInt('CODENAVI_SHUTDOWN_TIMEOUT_MS', 60000, 1000, env) ?? 10000;

    if (production) {
        if (!mongoUrl) throw new Error('Production requires CODENAVI_MONGO_URL');
        if (devLocal) throw new Error('CODENAVI_DEV_LOCAL is forbidden in production');
        if (metricsToken && metricsToken.length < 16) {
            throw new Error('Production CODENAVI_METRICS_TOKEN must be at least 16 characters');
        }
        // Only the cookie-issuing tier needs the signing secret; the judging tier never sees it.
        if (servesHttp && (env.CODENAVI_SESSION_SECRET || '').length < 32) {
            throw new Error('Production requires CODENAVI_SESSION_SECRET of at least 32 characters');
        }
        // Without a configured origin the callback URL would be derived from the Host header,
        // which an attacker can influence; production therefore refuses to boot.
        if (oidcProviders && !publicBaseUrl) {
            throw new Error('OIDC providers in production require CODENAVI_PUBLIC_BASE_URL so redirect_uri never derives from the Host header');
        }
        if (publicBaseUrl && !/^https:\/\/[a-zA-Z0-9.-]+(:[0-9]+)?(\/[^\s?#]*)?$/.test(publicBaseUrl)) {
            throw new Error('Production CODENAVI_PUBLIC_BASE_URL must be a valid https URL');
        }
    }
    if (smtpUrl && !publicBaseUrl) {
        throw new Error('CODENAVI_SMTP_URL requires CODENAVI_PUBLIC_BASE_URL so delivered links are absolute and stable');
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
        bootstrapAdminPassword: readBootstrapAdminPassword(env),
        publicBaseUrl,
        oidcProviders,
        smtpUrl,
        mailFrom: env.CODENAVI_MAIL_FROM || undefined,
        metricsToken,
        shutdownTimeoutMs,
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
