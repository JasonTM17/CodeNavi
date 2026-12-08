import { createApp } from './app.ts';
import { MemoryStore, MongoStore } from './platform/store.ts';
import { judgeServiceOptions, readRuntimeConfig } from './bootstrap/runtime-config.ts';

const config = readRuntimeConfig();
// This entry owns the HTTP edge. A judging process is started by worker.ts so its container can
// hold neither the session secret nor an inbound port.
if (config.role === 'worker') throw new Error('CODENAVI_ROLE=worker is started by apps/api/src/worker.ts');
const store = config.mongoUrl ? await MongoStore.connect(config.mongoUrl, config.mongoDb) : new MemoryStore();

const app = createApp({
    store,
    host: config.host,
    port: config.port,
    devLocal: config.devLocal,
    secureCookies: config.production,
    sessionSecret: config.sessionSecret,
    bootstrapAdminPassword: config.bootstrapAdminPassword,
    seedProblems: config.seedProblems,
    judgeRoster: config.dispatches,
    ...judgeServiceOptions(config),
    goJudge: config.goJudge,
    patternJudge: config.patternJudge,
    sql: config.sql,
});

const info = await app.start();
console.log(
    JSON.stringify({
        event: 'codenavi.ready',
        url: `${info.origin}/codenavi`,
        store: store.kind,
        devLocal: config.devLocal,
        capabilities: (await app.service.listSharedCapabilities()).length,
        seeded: info.seeded || null,
    }),
);

let closing = false;
async function shutdown() {
    if (closing) return;
    closing = true;
    await app.close();
    if (config.mongoUrl) await store.close();
    process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
