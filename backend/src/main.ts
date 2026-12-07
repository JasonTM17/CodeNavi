import { createApp } from './app.ts';
import { MemoryStore, MongoStore } from './repositories/store.ts';
import { loadRuntimeConfig } from './platform/config.ts';

async function main() {
    const config = loadRuntimeConfig();
    const store = config.mongoUrl ? await MongoStore.connect(config.mongoUrl, config.mongoDb) : new MemoryStore();

    const app = createApp({
        store,
        host: config.host,
        port: config.port,
        devLocal: config.devLocal,
        seedProblems: config.seedProblems,
        worker: config.worker,
        secureCookies: config.secureCookies,
        trustProxy: config.trustProxy,
        bootstrapAdmin: config.bootstrapAdmin,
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
            nodeEnv: config.nodeEnv,
            devLocal: config.devLocal,
            capabilities: app.service.listCapabilities().length,
            seeded: info.seeded || null,
        }),
    );

    let closing = false;
    async function shutdown() {
        if (closing) return;
        closing = true;
        try {
            await app.close();
            await store.close();
        } finally {
            process.exit(0);
        }
    }

    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
}

main().catch((error) => {
    console.error(
        JSON.stringify({
            event: 'codenavi.startup_failed',
            error: error instanceof Error ? error.message : String(error),
        }),
    );
    process.exit(1);
});
