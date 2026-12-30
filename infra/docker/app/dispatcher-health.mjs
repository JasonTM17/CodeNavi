// Liveness for a judging container, which owns no port to probe. Its heartbeat rows in the shared
// capability registry are the only outward sign the tier is still claiming queue work: if they go
// stale, submissions pile up silently and every other check still looks green.
//
// Legacy Mongo-era audit fixture. It is not copied into any image (`Dockerfile.web` builds only
// `apps/web`), not started by compose, and kept solely because phase-02/phase-03 release evidence
// names it as a pre-cutover probe. The judge lane now heartbeat-checks through
// `workers/go-runner` and `/internal/judging/v1/*`, so do not resurrect this as a live probe.
import { readFile } from 'node:fs/promises';
import { MongoClient } from 'mongodb';

const MONGO_DB = 'codenavi';
const MONGO_APP_USER = 'codenavi_app';
const mongoUrlFromSecrets = (password, host = process.env.CODENAVI_MONGO_HOST || 'mongo') =>
    `mongodb://${MONGO_APP_USER}:${encodeURIComponent(password)}@${host}:27017/${MONGO_DB}?authSource=${MONGO_DB}`;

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
