import { createApp } from './app.ts';
import { parseSmtpUrl, sendMail } from './modules/core/smtp-mailer.ts';
import { MemoryStore, MongoStore } from './repositories/store.ts';

const devLocal = process.env.CODENAVI_DEV_LOCAL === '1';
const mongoUrl = process.env.CODENAVI_MONGO_URL || process.env.MONGO_URL;
const mongoDb = process.env.CODENAVI_MONGO_DB || 'codenavi';
const host = process.env.HOST || '127.0.0.1';
const port = process.env.PORT ? Number(process.env.PORT) : 8888;
const environment = process.env.CODENAVI_ENV || process.env.NODE_ENV || 'development';
if (!['development', 'test', 'staging', 'production'].includes(environment)) throw new Error('Invalid CODENAVI_ENV/NODE_ENV');
const production = environment === 'production' || environment === 'staging';

function optionalPositiveInt(name: string, maximum = Number.MAX_SAFE_INTEGER, minimum = 1): number | undefined {
    const raw = process.env[name];
    if (raw === undefined || raw === '') return undefined;
    const value = Number(raw);
    if (!Number.isSafeInteger(value) || value < minimum || value > maximum) throw new Error(`Invalid ${name}`);
    return value;
}

if (!Number.isSafeInteger(port) || port < 1 || port > 65535) throw new Error('Invalid PORT');
if (production) {
    if (!mongoUrl) throw new Error('Production requires CODENAVI_MONGO_URL');
    if (devLocal) throw new Error('CODENAVI_DEV_LOCAL is forbidden in production');
    if ((process.env.CODENAVI_SESSION_SECRET || '').length < 32) throw new Error('Production requires CODENAVI_SESSION_SECRET of at least 32 characters');
}

const publicBaseUrl = process.env.CODENAVI_PUBLIC_BASE_URL || undefined;
const oidcProviders = parseOidcProviders(process.env.CODENAVI_OIDC_PROVIDERS || '', production);
if (oidcProviders && production && !publicBaseUrl) {
    throw new Error('OIDC providers in production require CODENAVI_PUBLIC_BASE_URL so redirect_uri never derives from the Host header');
}
if (production && publicBaseUrl && !/^https:\/\/[a-zA-Z0-9.-]+(:[0-9]+)?(\/[^\s]*)?$/.test(publicBaseUrl)) {
    throw new Error('Production CODENAVI_PUBLIC_BASE_URL must be a valid https URL');
}

const store = mongoUrl ? await MongoStore.connect(mongoUrl, mongoDb) : new MemoryStore();

const smtpUrl = process.env.CODENAVI_SMTP_URL || '';

function parseOidcProviders(raw, isProduction) {
    if (!raw) return undefined;
    let parsed;
    try {
        parsed = JSON.parse(raw);
    } catch {
        throw new Error('Invalid CODENAVI_OIDC_PROVIDERS: not valid JSON');
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Invalid CODENAVI_OIDC_PROVIDERS: expected a JSON object keyed by provider');
    const providers = {};
    for (const [key, value] of Object.entries(parsed) as [string, any][]) {
        if (!/^[a-z0-9][a-z0-9-]{0,30}$/.test(key)) throw new Error(`Invalid CODENAVI_OIDC_PROVIDERS: unsafe provider key ${JSON.stringify(key)}`);
        const required = ['issuer', 'clientId', 'authorizeUrl', 'tokenUrl', 'jwksUrl'];
        if (!value || typeof value !== 'object' || required.some((field) => typeof value[field] !== 'string' || !value[field])) {
            throw new Error(`Invalid CODENAVI_OIDC_PROVIDERS: provider ${JSON.stringify(key)} misses required fields`);
        }
        const urlFields = ['issuer', 'authorizeUrl', 'tokenUrl', 'jwksUrl'];
        for (const field of urlFields) {
            const url = value[field];
            const valid = isProduction ? /^https:\/\/[a-zA-Z0-9.-]+(:[0-9]+)?(\/|$)/.test(url) : /^https?:\/\//.test(url);
            if (!valid) throw new Error(`Invalid CODENAVI_OIDC_PROVIDERS: provider ${JSON.stringify(key)} field ${field} must be ${isProduction ? 'an https' : 'an http(s)'} URL`);
        }
        if (value.clientSecret !== undefined && typeof value.clientSecret !== 'string') throw new Error(`Invalid CODENAVI_OIDC_PROVIDERS: provider ${JSON.stringify(key)} clientSecret must be a string`);
        if (value.displayName !== undefined && (typeof value.displayName !== 'string' || value.displayName.length > 100)) throw new Error(`Invalid CODENAVI_OIDC_PROVIDERS: provider ${JSON.stringify(key)} displayName invalid`);
        providers[key] = {
            issuer: value.issuer,
            clientId: value.clientId,
            ...(value.clientSecret !== undefined ? { clientSecret: value.clientSecret } : {}),
            authorizeUrl: value.authorizeUrl,
            tokenUrl: value.tokenUrl,
            jwksUrl: value.jwksUrl,
            ...(value.displayName !== undefined ? { displayName: value.displayName } : {}),
        };
    }
    if (!Object.keys(providers).length) return undefined;
    return providers;
}


let mailer: { send: (to: string, subject: string, text: string) => Promise<void> } | null = null;
if (smtpUrl) {
    const smtpConfig = parseSmtpUrl(smtpUrl, process.env.CODENAVI_MAIL_FROM || undefined);
    if (!publicBaseUrl) throw new Error('CODENAVI_SMTP_URL requires CODENAVI_PUBLIC_BASE_URL so delivered links are absolute and stable');
    mailer = {
        send: async (to: string, subject: string, text: string) => {
            await sendMail(smtpConfig, { to, subject, text });
        },
    };
}
const resetDeliveryHook = mailer
    ? async (_domainId: string, _username: string, email: string | null, token: string) => {
          if (!email) return;
          await mailer!.send(
              email,
              'CodeNavi password reset',
              [
                  'A password reset was requested for this CodeNavi account.',
                  '',
                  `Reset link (valid for 30 minutes, single use): ${publicBaseUrl}/codenavi/account?reset=${token}`,
                  '',
                  'If you did not request this reset, ignore this message.',
              ].join('\n'),
          );
      }
    : null;
const emailVerificationHook = mailer
    ? async (_domainId: string, _username: string, email: string, token: string) => {
          await mailer!.send(
              email,
              'CodeNavi email verification',
              [
                  'Verify this email address for your CodeNavi account.',
                  '',
                  `Verification link (valid for 24 hours, single use): ${publicBaseUrl}/codenavi/account?verify=${token}`,
                  '',
                  'If you did not request this verification, ignore this message.',
              ].join('\n'),
          );
      }
    : null;

const app = createApp({
    store,
    host,
    port,
    devLocal,
    secureCookies: production,
    sessionSecret: process.env.CODENAVI_SESSION_SECRET || undefined,
    publicBaseUrl,
    oidcProviders,
    passwordResetDelivery: resetDeliveryHook,
    emailVerificationDelivery: emailVerificationHook,
    bootstrapAdminPassword: process.env.CODENAVI_BOOTSTRAP_ADMIN_PASSWORD || undefined,
    seedProblems: devLocal || process.env.CODENAVI_SEED_PROBLEMS === '1',
    worker: process.env.CODENAVI_WORKER !== '0',
    concurrency: optionalPositiveInt('CODENAVI_JUDGE_CONCURRENCY', 8),
    leaseMs: optionalPositiveInt('CODENAVI_LEASE_MS', 120000, 10000),
    maxPending: optionalPositiveInt('CODENAVI_MAX_PENDING'),
    maxPendingPerUser: optionalPositiveInt('CODENAVI_MAX_PENDING_PER_USER'),
    goJudge: process.env.CODENAVI_GOJUDGE_URL
        ? {
              enabled: true,
              endpoint: process.env.CODENAVI_GOJUDGE_URL,
              attestationFile: process.env.CODENAVI_GOJUDGE_ATTESTATION || '',
              evidenceSha256: process.env.CODENAVI_GOJUDGE_EVIDENCE_SHA256 || '',
              sourceCommit: process.env.CODENAVI_SOURCE_COMMIT || '',
              runtimeImageDigest: process.env.CODENAVI_RUNTIME_IMAGE_DIGEST || '',
          }
        : undefined,
    patternJudge: process.env.CODENAVI_PATTERN_GOJUDGE_URL
        ? {
              enabled: true,
              endpoint: process.env.CODENAVI_PATTERN_GOJUDGE_URL,
              attestationFile: process.env.CODENAVI_PATTERN_ATTESTATION || '',
              evidenceSha256: process.env.CODENAVI_PATTERN_EVIDENCE_SHA256 || '',
              sourceCommit: process.env.CODENAVI_SOURCE_COMMIT || '',
              runtimeImageDigest: process.env.CODENAVI_RUNTIME_IMAGE_DIGEST || '',
          }
        : undefined,
    sql: process.env.CODENAVI_SQL_CERT
        ? {
              endpoint: process.env.CODENAVI_SQL_ENDPOINT || 'http://127.0.0.1:8110',
              certificateFile: process.env.CODENAVI_SQL_CERT,
              sourceCommit: process.env.CODENAVI_SOURCE_COMMIT || '',
              evidenceSha256: process.env.CODENAVI_SQL_EVIDENCE_SHA256 || '',
          }
        : undefined,
});

const info = await app.start();
console.log(
    JSON.stringify({
        event: 'codenavi.ready',
        url: `${info.origin}/codenavi`,
        store: store.kind,
        devLocal,
        capabilities: (await app.service.listSharedCapabilities()).length,
        seeded: info.seeded || null,
    }),
);

let closing = false;
async function shutdown() {
    if (closing) return;
    closing = true;
    await app.close();
    if (mongoUrl) await store.close();
    process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
