import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

function bootEnv(overrides: Record<string, string>) {
    const env: Record<string, string> = { ...process.env } as Record<string, string>;
    delete env.CODENAVI_MONGO_URL;
    delete env.MONGO_URL;
    delete env.CODENAVI_DEV_LOCAL;
    delete env.CODENAVI_SESSION_SECRET;
    delete env.CODENAVI_ENV;
    delete env.NODE_ENV;
    delete env.PORT;
    delete env.CODENAVI_JUDGE_CONCURRENCY;
    delete env.CODENAVI_LEASE_MS;
    delete env.CODENAVI_MAX_PENDING;
    delete env.CODENAVI_MAX_PENDING_PER_USER;
    delete env.CODENAVI_BOOTSTRAP_ADMIN_PASSWORD;
    delete env.CODENAVI_WORKER;
    return { ...env, HOST: '127.0.0.1', ...overrides };
}

function bootCase(env: Record<string, string>) {
    return spawnSync(process.execPath, ['apps/api/src/main.ts'], {
        cwd: process.cwd(),
        env,
        encoding: 'utf8',
        timeout: 8000,
    });
}

const secret = 'x'.repeat(32);
const mongo = 'mongodb://127.0.0.1:27017/codenavi-config-test';
const cases: Array<[string, Record<string, string>, string]> = [
    ['environment allowlist', { CODENAVI_ENV: 'invalid' }, 'Invalid CODENAVI_ENV/NODE_ENV'],
    ['port range', { PORT: '70000' }, 'Invalid PORT'],
    ['production mongo requirement', { CODENAVI_ENV: 'production', CODENAVI_SESSION_SECRET: secret, PORT: '18881' }, 'Production requires CODENAVI_MONGO_URL'],
    ['production dev-local ban', { CODENAVI_ENV: 'production', CODENAVI_MONGO_URL: mongo, CODENAVI_DEV_LOCAL: '1', CODENAVI_SESSION_SECRET: secret, PORT: '18882' }, 'CODENAVI_DEV_LOCAL is forbidden in production'],
    ['production session secret length', { CODENAVI_ENV: 'production', CODENAVI_MONGO_URL: mongo, CODENAVI_SESSION_SECRET: 'short', PORT: '18883' }, 'at least 32 characters'],
    ['judge concurrency lower bound', { CODENAVI_JUDGE_CONCURRENCY: '0' }, 'Invalid CODENAVI_JUDGE_CONCURRENCY'],
    ['judge concurrency upper bound', { CODENAVI_JUDGE_CONCURRENCY: '9' }, 'Invalid CODENAVI_JUDGE_CONCURRENCY'],
    ['lease floor', { CODENAVI_LEASE_MS: '9999' }, 'Invalid CODENAVI_LEASE_MS'],
    ['lease ceiling', { CODENAVI_LEASE_MS: '120001' }, 'Invalid CODENAVI_LEASE_MS'],
    ['global pending positivity', { CODENAVI_MAX_PENDING: '0' }, 'Invalid CODENAVI_MAX_PENDING'],
    ['per-user pending positivity', { CODENAVI_MAX_PENDING_PER_USER: '0' }, 'Invalid CODENAVI_MAX_PENDING_PER_USER'],
];

test('production boot and judge queue configuration fail closed for invalid environment matrix', () => {
    for (const [label, overrides, expected] of cases) {
        const result = bootCase(bootEnv(overrides));
        assert.notEqual(result.status, 0, `${label}: process unexpectedly booted\n${result.stdout}\n${result.stderr}`);
        assert.equal(result.error?.code === 'ETIMEDOUT' || result.signal === 'SIGTERM', false, `${label}: negative boot case timed out`);
        const output = `${result.stdout}
${result.stderr}`;
        assert.ok(output.includes(expected), `${label}: missing expected refusal
${output}`);
    }
});
