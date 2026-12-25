import { createApp } from './app.ts';
import { MemoryStore, MongoStore } from './platform/store.ts';
import { judgeServiceOptions, readRuntimeConfig } from './bootstrap/config/runtime-config.ts';
import { MetricsRegistry, StructuredLogger } from './platform/observability/index.ts';
import { parseSmtpUrl, sendMail } from './platform/messaging/smtp-mailer.ts';

const config = readRuntimeConfig();
const logger = new StructuredLogger({ service: 'codenavi-api', role: config.role });
const metrics = new MetricsRegistry();
// This entry owns the HTTP edge. A judging process is started by worker.ts so its container can
// hold neither the session secret nor an inbound port.
if (config.role === 'worker') throw new Error('CODENAVI_ROLE=worker is started by apps/api/src/worker.ts');
const store = config.mongoUrl ? await MongoStore.connect(config.mongoUrl, config.mongoDb) : new MemoryStore();

// Delivery is hook-injected: without a mailer no token is created at all, so a
// misconfigured SMTP endpoint fails closed instead of silently dropping mail.
const smtpConfig = config.smtpUrl ? parseSmtpUrl(config.smtpUrl, config.mailFrom) : null;
const mailer = smtpConfig
    ? {
          send: async (to: string, subject: string, text: string) => {
              await sendMail(smtpConfig, { to, subject, text });
          },
      }
    : null;
const publicBaseUrl = (config.publicBaseUrl || '').replace(/\/+$/, '');
const resetDeliveryHook = mailer
    ? async (_domainId: string, _username: string, email: string | null, token: string) => {
          if (!email) return;
          await mailer.send(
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
          await mailer.send(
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
    host: config.host,
    port: config.port,
    devLocal: config.devLocal,
    secureCookies: config.production,
    sessionSecret: config.sessionSecret,
    bootstrapAdminPassword: config.bootstrapAdminPassword,
    publicBaseUrl: config.publicBaseUrl,
    oidcProviders: config.oidcProviders,
    passwordResetDelivery: resetDeliveryHook,
    emailVerificationDelivery: emailVerificationHook,
    seedProblems: config.seedProblems,
    judgeRoster: config.dispatches,
    ...judgeServiceOptions(config),
    goJudge: config.goJudge,
    patternJudge: config.patternJudge,
    sql: config.sql,
    logger,
    metrics,
    metricsToken: config.metricsToken,
    shutdownTimeoutMs: config.shutdownTimeoutMs,
});

const info = await app.start();
logger.info('codenavi.ready', {
    url: `${info.origin}/codenavi`,
    store: store.kind,
    devLocal: config.devLocal,
    capabilities: (await app.service.listSharedCapabilities()).length,
    seeded: info.seeded || null,
});

let closing = false;
async function shutdown(signal: string) {
    if (closing) return;
    closing = true;
    logger.info('codenavi.signal', { signal });
    try {
        await app.close();
        if (config.mongoUrl) await store.close();
        process.exit(0);
    } catch (error) {
        logger.error('codenavi.shutdown.failed', { errorName: error instanceof Error ? error.name : 'UnknownError' });
        process.exit(1);
    }
}

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
