// Judging-tier entrypoint: claims and finalizes queue work with no HTTP listener, no session
// secret and no catalog seeding. It is the ADR 0009 extraction proven as a running process
// rather than as a paragraph — the same contexts, adapters and ports, wired here.
import { MemoryStore, MongoStore } from './platform/store.ts';
import { judgeServiceOptions, readRuntimeConfig } from './bootstrap/runtime-config.ts';
import { createJudgeRuntime } from './bootstrap/judge-runtime.ts';

const config = readRuntimeConfig({ ...process.env, CODENAVI_ROLE: 'worker' });
if (!config.dispatches) throw new Error('Worker role must dispatch');

const store = config.mongoUrl ? await MongoStore.connect(config.mongoUrl, config.mongoDb) : new MemoryStore();
const runtime = await createJudgeRuntime(store, {
    service: judgeServiceOptions(config),
    roster: {
        devLocal: config.devLocal,
        goJudge: config.goJudge,
        patternJudge: config.patternJudge,
        sql: config.sql,
    },
    log: (line) => console.log(line),
});

console.log(JSON.stringify({ event: 'codenavi.worker.ready', role: 'worker', ...runtime.advertise() }));

// Every lease and heartbeat timer inside the judging context is unref'd, and this role has no
// server handle, so without an anchor the process would exit the moment it finishes booting.
const keepAlive = setInterval(() => {}, 60_000);

let closing = false;
async function shutdown(signal: string) {
    if (closing) return;
    closing = true;
    clearInterval(keepAlive);
    await runtime.drain(signal);
    await store.close();
    process.exit(0);
}

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
