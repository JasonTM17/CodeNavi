import { MongoClient } from 'mongodb';
import { MongoStore } from '../../../apps/api/src/repositories/store.ts';
import { CodeNaviService } from '../../../apps/api/src/modules/core/codenavi-service.ts';

const [uri, databaseName] = process.argv.slice(2);
if (!uri || !databaseName) {
    console.error('usage: capability-worker <mongo-uri> <database>');
    process.exit(2);
}

const client = await MongoClient.connect(uri);
const service = new CodeNaviService(new MongoStore(client.db(databaseName), client), {
    worker: true,
    concurrency: 1,
    leaseMs: 10000,
});
await service.initialize();
await service.registerExecutor('stdin_stdout', 'python', {
    execute: async (job: any) => ({
        verdict: job.source === 'TRUSTED_MUTANT_MARKER' ? 'WA' : 'AC',
        reasonCode: 'TRUSTED_MULTIPROCESS_TEST',
        timeMs: 1,
        memoryKiB: 1,
    }),
    version: 'mp-capability-v1',
    runtimeDigest: `sha256:${'a'.repeat(64)}`,
    verified: true,
    cancellationSafe: true,
    evidenceRef: 'integration:multiprocess-capability-worker',
});
console.log('CAPABILITY_WORKER_READY');
