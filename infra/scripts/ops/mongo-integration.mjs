#!/usr/bin/env node
/** Lifecycle and Mongo integration verification only; trusted fixture executors only. */
import { spawn } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const selected = process.argv[2] || '--all';
if (!['--all', '--mongo', '--http'].includes(selected)) {
    console.error('Usage: node infra/scripts/ops/mongo-integration.mjs [--all|--mongo|--http]');
    process.exit(2);
}

const files = [
    ...(selected !== '--http' ? ['tests/api/lifecycle.integration.ts', 'tests/api/capability-mongo.integration.ts', 'tests/api/multiprocess-capability.integration.ts', 'tests/api/role-split.integration.ts', 'tests/api/auth-mongo.integration.ts', 'tests/api/session-revocation-tc02.integration.ts', 'tests/api/erasure-tombstone-tc23.integration.ts', 'tests/api/worker-fault.integration.ts', 'tests/api/revision-mongo.integration.ts', 'tests/api/contest-mongo.integration.ts', 'tests/api/contest-live-mongo.integration.ts', 'tests/api/finalize-race-mongo.integration.ts', 'tests/api/rolling-upgrade-mongo.integration.ts', 'tests/api/ratelimit-mongo.integration.ts', 'tests/api/contest-scale-mongo.integration.ts', 'tests/api/game-mongo.integration.ts', 'tests/api/ops-data-mongo.integration.ts', 'tests/api/authoring-mongo.integration.ts', 'tests/api/index-usage-mongo.integration.ts', 'tests/api/concurrent-publish-mongo.integration.ts'] : []),
    ...(selected !== '--mongo' ? ['tests/api/app.test.ts', 'tests/api/app-mongo.integration.ts'] : []),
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