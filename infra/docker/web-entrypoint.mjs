import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { MongoClient } from 'mongodb';

const secret = async (name) => (await readFile(`/run/secrets/${name}`, 'utf8')).trim();
const password = await secret('mongo_app_password');
const sessionKey = await secret('session_key');
if (password.length < 32 || sessionKey.length < 32) {
    throw new Error('Private deployment secrets are required');
}
process.env.CODENAVI_SQL_TOKEN = await secret('sql_token');
const mongoUrl = `mongodb://codenavi_app:${encodeURIComponent(password)}@mongo:27017/codenavi?authSource=codenavi`;
const dataDir = process.env.CODENAVI_DATA_DIR
    ? resolve(process.env.CODENAVI_DATA_DIR)
    : '/data/codenavi';
await mkdir(dataDir, { recursive: true, mode: 0o700 });
await writeFile(
    resolve(dataDir, 'config.json'),
    JSON.stringify({ uri: mongoUrl, dbName: 'codenavi' }),
    { mode: 0o600 },
);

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
    ['/app/backend/src/main.ts'],
    {
        stdio: 'inherit',
        env: {
            ...process.env,
            CI: '',
            HOST: process.env.HOST || '0.0.0.0',
            PORT: process.env.PORT || '8888',
            CODENAVI_MONGO_URL: mongoUrl,
            CODENAVI_MONGO_DB: 'codenavi',
            CODENAVI_SESSION_SECRET: sessionKey,
            CODENAVI_SQL_ENDPOINT: process.env.CODENAVI_SQL_ENDPOINT || 'http://sql-worker:8110',
        },
    },
);
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => child.kill(sig));
child.once('error', () => process.exit(1));
child.once('exit', (code) => process.exit(code ?? 1));
