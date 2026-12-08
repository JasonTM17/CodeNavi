// Liveness for a judging container, which owns no port to probe. Its heartbeat rows in the shared
// capability registry are the only outward sign the tier is still claiming queue work: if they go
// stale, submissions pile up silently and every other check still looks green.
import { readFile } from 'node:fs/promises';
import { MongoClient } from 'mongodb';
import { MONGO_DB, mongoUrlFromSecrets } from './mongo-url.mjs';

const STALE_AFTER_MS = 30_000;
const prefix = (process.env.CODENAVI_INSTANCE_ID || 'dispatcher').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

let client;
try {
    const password = (await readFile('/run/secrets/mongo_app_password', 'utf8')).trim();
    client = new MongoClient(mongoUrlFromSecrets(password), { serverSelectionTimeoutMS: 4000 });
    await client.connect();
    const fresh = await client
        .db(MONGO_DB)
        .collection('codenavi.executor.capabilities')
        .countDocuments({
            instanceId: { $regex: `^${prefix}:` },
            lastHeartbeatAt: { $gt: new Date(Date.now() - STALE_AFTER_MS) },
        });
    if (fresh === 0) process.exit(1);
} catch {
    process.exit(1);
} finally {
    await client?.close().catch(() => undefined);
}
