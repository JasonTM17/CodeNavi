import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { MongoClient } from 'mongodb';
import { MONGO_DB, mongoUrlFromSecrets } from './mongo-url.mjs';

const secret = async (name) => (await readFile(`/run/secrets/${name}`, 'utf8')).trim();

// One image, several roles. The judging tier signs no sessions and binds no port, so it must not be
// handed (or required to hold) the session key — that is the privilege split the containers promise.
const role = process.env.CODENAVI_ROLE || 'all';
if (!['http', 'worker', 'all'].includes(role)) throw new Error(`Unknown CODENAVI_ROLE: ${role}`);
const servesHttp = role !== 'worker';

const password = await secret('mongo_app_password');
const sessionKey = servesHttp ? await secret('session_key') : '';
if (password.length < 32 || (servesHttp && sessionKey.length < 32)) {
    throw new Error('Private deployment secrets are required');
}
process.env.CODENAVI_SQL_TOKEN = await secret('sql_token');
const mongoUrl = mongoUrlFromSecrets(password);
// The operator data file belongs to the tier that serves traffic; a judging container keeps no
// writable state, which is also what lets its root stay read-only without a data mount.
if (servesHttp) {
    const dataDir = process.env.CODENAVI_DATA_DIR
        ? resolve(process.env.CODENAVI_DATA_DIR)
        : '/data/codenavi';
    await mkdir(dataDir, { recursive: true, mode: 0o700 });
    await writeFile(
        resolve(dataDir, 'config.json'),
        JSON.stringify({ uri: mongoUrl, dbName: MONGO_DB }),
        { mode: 0o600 },
    );
}

const db = new MongoClient(mongoUrl, { serverSelectionTimeoutMS: 5000 });
let ready = false;
for (let attempt = 0; attempt < 12; attempt++) {
    try {
        await db.connect();
        ready = true;
        break;
    } catch {
        await new Promise((r) => setTimeout(r, 1000));
    }
}
if (!ready) throw new Error('MongoDB readiness deadline exceeded');
await db.close();

const child = spawn(
    process.execPath,
    [role === 'worker' ? '/app/apps/api/src/worker.ts' : '/app/apps/api/src/main.ts'],
    {
        stdio: 'inherit',
        env: {
            ...process.env,
            CI: '',
            HOST: process.env.HOST || '0.0.0.0',
            PORT: process.env.PORT || '8888',
            CODENAVI_ROLE: role,
            CODENAVI_MONGO_URL: mongoUrl,
            CODENAVI_MONGO_DB: MONGO_DB,
            ...(servesHttp ? { CODENAVI_SESSION_SECRET: sessionKey } : {}),
            CODENAVI_SQL_ENDPOINT: process.env.CODENAVI_SQL_ENDPOINT || 'http://sql-worker:8110',
        },
    },
);
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => child.kill(sig));
child.once('error', () => process.exit(1));
child.once('exit', (code) => process.exit(code ?? 1));
