// Judging-tier entrypoint: claims and finalizes queue work with no HTTP listener, no session
// secret and no catalog seeding. It is the ADR 0009 extraction proven as a running process
// rather than as a paragraph — the same contexts, adapters and ports, wired here.
import { MemoryStore, MongoStore } from './platform/store.ts';
import { StructuredLogger } from './platform/observability/index.ts';
import { judgeServiceOptions, readRuntimeConfig } from './bootstrap/config/runtime-config.ts';
import { createJudgeRuntime } from './bootstrap/judge/judge-runtime.ts';

const config = readRuntimeConfig({ ...process.env, CODENAVI_ROLE: 'worker' });
if (!config.dispatches) throw new Error('Worker role must dispatch');
const logger = new StructuredLogger({ service: 'codenavi-worker', role: 'worker' });

const store = config.mongoUrl ? await MongoStore.connect(config.mongoUrl, config.mongoDb) : new MemoryStore();
const runtime = await createJudgeRuntime(store, {
    service: judgeServiceOptions(config),
    roster: {
        devLocal: config.devLocal,
        goJudge: config.goJudge,
        patternJudge: config.patternJudge,
        sql: config.sql,
    },
    log: (line) => {
        try {
            const parsed = JSON.parse(line);
            const { event, ...rest } = parsed;
            logger.info(typeof event === 'string' ? event : 'codenavi.worker.log', rest);
        } catch {
            logger.info('codenavi.worker.log', { message: line });
        }
    },
});

logger.info('codenavi.worker.ready', { role: 'worker', ...runtime.advertise() });

// Every lease and heartbeat timer inside the judging context is unref'd, and this role has no
// server handle, so without an anchor the process would exit the moment it finishes booting.
const keepAlive = setInterval(() => {}, 60_000);

let closing = false;
async function shutdown(signal: string) {
    if (closing) return;
    closing = true;
    clearInterval(keepAlive);
    logger.info('codenavi.worker.shutdown.start', { signal });
    await runtime.drain(signal);
    await store.close();
    logger.info('codenavi.worker.shutdown.done', { signal });
    process.exit(0);
}

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
