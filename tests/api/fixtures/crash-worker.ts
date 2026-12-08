import { MongoClient } from 'mongodb';
import { MongoStore } from '../../../apps/api/src/repositories/store.ts';
import { CodeNaviService } from '../../../apps/api/src/modules/core/codenavi-service.ts';

const [uri, databaseName] = process.argv.slice(2);
if (!uri || !databaseName) {
    console.error('usage: crash-worker <mongo-uri> <database>');
    process.exit(2);
}

const client = await MongoClient.connect(uri);
const service = new CodeNaviService(new MongoStore(client.db(databaseName), client), {
    worker: false,
    leaseMs: 10000,
});
await service.registerExecutor('stdin_stdout', 'python', {
    execute: async () => {
        console.log('CRASH_WORKER_EXECUTING');
        await new Promise(() => {});
    },
    version: 'trusted-fault-test-v1',
    runtimeDigest: `sha256:${'a'.repeat(64)}`,
    verified: true,
    cancellationSafe: true,
    evidenceRef: 'integration:crash-worker-fixture',
});
await service.initialize();
const task = await service.queue.findOneAndUpdate(
    { type: 'codenavi', status: 'pending' },
    { $set: { status: 'claimed', claimedAt: new Date() } },
    { returnDocument: 'after' },
);
if (!task) {
    console.error('CRASH_WORKER_NO_TASK');
    process.exit(3);
}
await service.executeTask(task);
