#!/usr/bin/env node
/** Lifecycle and Mongo integration verification only; trusted fixture executors only. */
import { spawn } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const selected = process.argv[2] || '--all';
if (!['--all', '--mongo', '--http'].includes(selected)) {
    console.error('Usage: node infra/scripts/mongo-integration.mjs [--all|--mongo|--http]');
    process.exit(2);
}

const files = [
    ...(selected !== '--http' ? ['tests/backend/lifecycle.integration.ts', 'tests/backend/capability-mongo.integration.ts', 'tests/backend/multiprocess-capability.integration.ts', 'tests/backend/auth-mongo.integration.ts', 'tests/backend/worker-fault.integration.ts', 'tests/backend/revision-mongo.integration.ts', 'tests/backend/contest-mongo.integration.ts', 'tests/backend/contest-live-mongo.integration.ts', 'tests/backend/finalize-race-mongo.integration.ts', 'tests/backend/rolling-upgrade-mongo.integration.ts', 'tests/backend/ratelimit-mongo.integration.ts', 'tests/backend/contest-scale-mongo.integration.ts', 'tests/backend/ops-data-mongo.integration.ts', 'tests/backend/authoring-mongo.integration.ts'] : []),
    ...(selected !== '--mongo' ? ['tests/backend/app.test.ts', 'tests/backend/app-mongo.integration.ts'] : []),
];

const mongoMode =
    process.env.CODENAVI_MONGO_URL || process.env.MONGO_URL
        ? 'external MongoDB URL'
        : `MongoMemoryServer ${process.env.MONGOMS_VERSION || '7.0.24'}`;
console.log(`Classification: CodeNavi store/HTTP integration (${mongoMode}); trusted fixture executors only.`);

for (const file of files) {
    const code = await new Promise((done, reject) => {
        const child = spawn(process.execPath, ['--test', '--test-concurrency=1', file], {
            cwd: root,
            stdio: 'inherit',
            env: {
                ...process.env,
                MONGOMS_VERSION: process.env.MONGOMS_VERSION || '7.0.24',
                CODENAVI_TEST_MONGO_HTTP: file.includes('app.test.ts') ? '1' : process.env.CODENAVI_TEST_MONGO_HTTP,
            },
        });
        child.once('error', reject);
        child.once('exit', (exitCode, signal) => done(signal ? 1 : exitCode ?? 1));
    });
    if (code) {
        console.error(`MONGO_INTEGRATION_NOT_PASSED: ${file}`);
        process.exit(code);
    }
}

console.log('PLATFORM_LIFECYCLE_HTTP_PASSED');
