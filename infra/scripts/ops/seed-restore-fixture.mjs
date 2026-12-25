#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import { MongoStore } from '../../../apps/api/src/platform/store.ts';
import { CodeNaviService } from '../../../apps/api/src/application/codenavi-service.ts';
import { AuthService } from '../../../apps/api/src/contexts/identity/service/auth-service.ts';
import { registerSysDesignExecutor } from '../../../apps/api/src/executors/sysdesign-executor.ts';
import { seedDevCatalog } from '../../../apps/api/src/bootstrap/content/problem-seeder.ts';

function fail(message) {
    console.error(message);
    process.exit(2);
}

if (process.env.CODENAVI_RESTORE_DRILL_FIXTURE !== '1') {
    fail('Refusing fixture seeding without CODENAVI_RESTORE_DRILL_FIXTURE=1');
}
const adminPassword = process.env.CODENAVI_BOOTSTRAP_ADMIN_PASSWORD || '';
if (adminPassword.length < 12 || adminPassword.length > 256) {
    fail('CODENAVI_BOOTSTRAP_ADMIN_PASSWORD must be 12..256 characters for the drill fixture');
}

const dataDir = process.env.CODENAVI_DATA_DIR || '/data/codenavi';
const configPath = resolve(dataDir, 'config.json');
let config;
try {
    config = JSON.parse(await readFile(configPath, 'utf8'));
} catch (error) {
    fail(`Cannot read Mongo config at ${configPath}: ${error.message}`);
}
if (!config?.uri) fail(`Mongo config at ${configPath} does not contain uri`);

const store = await MongoStore.connect(config.uri, config.dbName || 'codenavi');
const service = new CodeNaviService(store, { worker: false });
let unregister = null;
try {
    await service.initialize();
    unregister = await registerSysDesignExecutor(service);
    const seeded = await seedDevCatalog(service, {
        domainId: 'default',
        ownerUid: 1,
        problemsDir: resolve(import.meta.dirname, '../../../content/problems'),
    });
    const auth = new AuthService(store, randomBytes(32).toString('hex'));
    await auth.initialize();
    const adminCreated = await auth.ensureBootstrapAdmin('default', adminPassword);
    console.log(JSON.stringify({
        event: 'restore-fixture-seeded',
        catalog: seeded,
        adminCreated,
    }));
} finally {
    if (unregister) await unregister();
    await service.destroy();
    await store.close();
}
