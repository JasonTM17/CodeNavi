import { readFileSync } from 'node:fs';

export interface RuntimeConfig {
    nodeEnv: string;
    production: boolean;
    devLocal: boolean;
    mongoUrl?: string;
    mongoDb: string;
    host: string;
    port: number;
    seedProblems: boolean;
    worker: boolean;
    secureCookies: boolean;
    trustProxy: boolean;
    bootstrapAdmin?: { email: string; password: string; name?: string };
    goJudge?: {
        enabled: true;
        endpoint: string;
        attestationFile: string;
        evidenceSha256: string;
        sourceCommit: string;
        runtimeImageDigest: string;
    };
    patternJudge?: {
        enabled: true;
        endpoint: string;
        attestationFile: string;
        evidenceSha256: string;
        sourceCommit: string;
        runtimeImageDigest: string;
    };
    sql?: {
        endpoint: string;
        certificateFile: string;
        sourceCommit: string;
        evidenceSha256: string;
    };
}

function required(name: string, value: string | undefined): string {
    if (!value || !value.trim()) throw new Error(`Missing required environment variable: ${name}`);
    return value.trim();
}

function booleanEnv(value: string | undefined, fallback = false): boolean {
    if (value === undefined || value === '') return fallback;
    if (['1', 'true', 'yes', 'on'].includes(value.toLowerCase())) return true;
    if (['0', 'false', 'no', 'off'].includes(value.toLowerCase())) return false;
    throw new Error(`Invalid boolean environment value: ${value}`);
}

function readBootstrapPassword(env: NodeJS.ProcessEnv, enabled: boolean): string | undefined {
    if (!enabled) return undefined;
    const direct = env.CODENAVI_BOOTSTRAP_ADMIN_PASSWORD;
    const file = env.CODENAVI_BOOTSTRAP_ADMIN_PASSWORD_FILE;
    if (direct && file) {
        throw new Error('Configure either CODENAVI_BOOTSTRAP_ADMIN_PASSWORD or CODENAVI_BOOTSTRAP_ADMIN_PASSWORD_FILE, not both');
    }
    if (!file) return direct;
    try {
        return readFileSync(file, 'utf8').trim();
    } catch {
        throw new Error('Unable to read CODENAVI_BOOTSTRAP_ADMIN_PASSWORD_FILE');
    }
}

function portEnv(value: string | undefined): number {
    const port = value ? Number(value) : 8888;
    if (!Number.isSafeInteger(port) || port < 1 || port > 65535) {
        throw new Error(`Invalid PORT: ${value}`);
    }
    return port;
}

/**
 * Validates process configuration before any socket or judge worker starts.
 * Production fails closed: MongoDB is mandatory, dev bypasses are forbidden,
 * and bootstrap credentials must be explicit and complete.
 */
export function loadRuntimeConfig(env: NodeJS.ProcessEnv = process.env): RuntimeConfig {
    const nodeEnv = (env.NODE_ENV || 'development').trim().toLowerCase();
    const production = nodeEnv === 'production';
    const devLocal = booleanEnv(env.CODENAVI_DEV_LOCAL, false);
    const mongoUrl = env.CODENAVI_MONGO_URL || env.MONGO_URL;
    const bootstrapEmail = env.CODENAVI_BOOTSTRAP_ADMIN_EMAIL;
    const bootstrapPassword = readBootstrapPassword(env, !!bootstrapEmail);

    if (production && devLocal) {
        throw new Error('CODENAVI_DEV_LOCAL is forbidden when NODE_ENV=production');
    }
    if (production && !mongoUrl) {
        throw new Error('CODENAVI_MONGO_URL or MONGO_URL is required when NODE_ENV=production');
    }
    if ((bootstrapEmail && !bootstrapPassword) || (!bootstrapEmail && bootstrapPassword)) {
        throw new Error('CODENAVI_BOOTSTRAP_ADMIN_EMAIL and CODENAVI_BOOTSTRAP_ADMIN_PASSWORD must be configured together');
    }

    return {
        nodeEnv,
        production,
        devLocal,
        mongoUrl: mongoUrl?.trim() || undefined,
        mongoDb: env.CODENAVI_MONGO_DB || 'codenavi',
        host: env.HOST || (production ? '0.0.0.0' : '127.0.0.1'),
        port: portEnv(env.PORT),
        seedProblems: env.CODENAVI_SEED_PROBLEMS !== undefined
            ? booleanEnv(env.CODENAVI_SEED_PROBLEMS)
            : devLocal,
        worker: env.CODENAVI_WORKER !== '0',
        secureCookies: env.CODENAVI_SECURE_COOKIES !== undefined
            ? booleanEnv(env.CODENAVI_SECURE_COOKIES)
            : production,
        trustProxy: booleanEnv(env.CODENAVI_TRUST_PROXY, false),
        bootstrapAdmin: bootstrapEmail
            ? {
                  email: bootstrapEmail,
                  password: required('CODENAVI_BOOTSTRAP_ADMIN_PASSWORD', bootstrapPassword),
                  name: env.CODENAVI_BOOTSTRAP_ADMIN_NAME || 'Administrator',
              }
            : undefined,
        goJudge: env.CODENAVI_GOJUDGE_URL
            ? {
                  enabled: true,
                  endpoint: env.CODENAVI_GOJUDGE_URL,
                  attestationFile: env.CODENAVI_GOJUDGE_ATTESTATION || '',
                  evidenceSha256: env.CODENAVI_GOJUDGE_EVIDENCE_SHA256 || '',
                  sourceCommit: env.CODENAVI_SOURCE_COMMIT || '',
                  runtimeImageDigest: env.CODENAVI_RUNTIME_IMAGE_DIGEST || '',
              }
            : undefined,
        patternJudge: env.CODENAVI_PATTERN_GOJUDGE_URL
            ? {
                  enabled: true,
                  endpoint: env.CODENAVI_PATTERN_GOJUDGE_URL,
                  attestationFile: env.CODENAVI_PATTERN_ATTESTATION || '',
                  evidenceSha256: env.CODENAVI_PATTERN_EVIDENCE_SHA256 || '',
                  sourceCommit: env.CODENAVI_SOURCE_COMMIT || '',
                  runtimeImageDigest: env.CODENAVI_RUNTIME_IMAGE_DIGEST || '',
              }
            : undefined,
        sql: env.CODENAVI_SQL_CERT
            ? {
                  endpoint: env.CODENAVI_SQL_ENDPOINT || 'http://127.0.0.1:8110',
                  certificateFile: env.CODENAVI_SQL_CERT,
                  sourceCommit: env.CODENAVI_SOURCE_COMMIT || '',
                  evidenceSha256: env.CODENAVI_SQL_EVIDENCE_SHA256 || '',
              }
            : undefined,
    };
}
