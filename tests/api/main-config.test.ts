import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readRuntimeConfig } from '../../apps/api/src/bootstrap/config/runtime-config.ts';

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
    delete env.CODENAVI_BOOTSTRAP_ADMIN_PASSWORD_FILE;
    delete env.CODENAVI_WORKER;
    delete env.CODENAVI_OIDC_PROVIDERS;
    delete env.CODENAVI_PUBLIC_BASE_URL;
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
    ['oidc providers malformed json', { CODENAVI_OIDC_PROVIDERS: 'not-json' }, 'CODENAVI_OIDC_PROVIDERS: not valid JSON'],
    ['oidc providers non-object', { CODENAVI_OIDC_PROVIDERS: '[1]' }, 'expected a JSON object keyed by provider'],
    ['oidc providers unsafe key', { CODENAVI_OIDC_PROVIDERS: JSON.stringify({ 'evil/../x': {} }) }, 'unsafe provider key'],
    ['oidc providers missing fields', { CODENAVI_OIDC_PROVIDERS: JSON.stringify({ acme: { issuer: 'https://a.example' } }) }, 'misses required fields'],
    ['oidc production requires https urls', {
        CODENAVI_ENV: 'production', CODENAVI_MONGO_URL: mongo, CODENAVI_SESSION_SECRET: secret, PORT: '18884',
        CODENAVI_PUBLIC_BASE_URL: 'https://cn.example',
        CODENAVI_OIDC_PROVIDERS: JSON.stringify({ acme: { issuer: 'http://insecure.example', clientId: 'c', authorizeUrl: 'https://a.example', tokenUrl: 'https://t.example', jwksUrl: 'https://j.example' } }),
    }, 'must be an https URL'],
    ['oidc production requires public base url', {
        CODENAVI_ENV: 'production', CODENAVI_MONGO_URL: mongo, CODENAVI_SESSION_SECRET: secret, PORT: '18885',
        CODENAVI_OIDC_PROVIDERS: JSON.stringify({ acme: { issuer: 'https://i.example', clientId: 'c', authorizeUrl: 'https://a.example', tokenUrl: 'https://t.example', jwksUrl: 'https://j.example' } }),
    }, 'require CODENAVI_PUBLIC_BASE_URL'],
];

test('bootstrap admin password file is exclusive, readable and non-empty', () => {
    const dir = mkdtempSync(join(tmpdir(), 'codenavi-config-'));
    const secretPath = join(dir, 'bootstrap-password');
    const emptyPath = join(dir, 'empty-password');
    writeFileSync(secretPath, 'File-Generated-Secret-42!\n', { mode: 0o600 });
    writeFileSync(emptyPath, '\n', { mode: 0o600 });
    try {
        assert.equal(readRuntimeConfig({ CODENAVI_BOOTSTRAP_ADMIN_PASSWORD: 'direct-secret' }).bootstrapAdminPassword, 'direct-secret');
        assert.equal(
            readRuntimeConfig({ CODENAVI_BOOTSTRAP_ADMIN_PASSWORD_FILE: secretPath }).bootstrapAdminPassword,
            'File-Generated-Secret-42!',
        );
        assert.throws(
            () => readRuntimeConfig({
                CODENAVI_BOOTSTRAP_ADMIN_PASSWORD: 'direct-secret',
                CODENAVI_BOOTSTRAP_ADMIN_PASSWORD_FILE: secretPath,
            }),
            /not both/,
        );
        assert.throws(
            () => readRuntimeConfig({ CODENAVI_BOOTSTRAP_ADMIN_PASSWORD_FILE: join(dir, 'missing') }),
            /Unable to read CODENAVI_BOOTSTRAP_ADMIN_PASSWORD_FILE/,
        );
        assert.throws(
            () => readRuntimeConfig({ CODENAVI_BOOTSTRAP_ADMIN_PASSWORD_FILE: emptyPath }),
            /must not be empty/,
        );
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

test('dev boot with valid oidc provider json gets past config validation', () => {
    // Positive control: valid provider config must not be rejected at boot. The process
    // keeps running (boot succeeds), so the spawn times out instead of exiting with an error.
    const result = bootCase(bootEnv({
        PORT: '18886',
        CODENAVI_OIDC_PROVIDERS: JSON.stringify({ acme: { issuer: 'https://i.example', clientId: 'c', authorizeUrl: 'https://a.example', tokenUrl: 'https://t.example', jwksUrl: 'https://j.example' } }),
    }));
    const output = `${result.stdout}
${result.stderr}`;
    assert.ok(!output.includes('Invalid CODENAVI_OIDC_PROVIDERS'), `valid provider config must not be rejected
${output}`);
    assert.ok(!output.includes('require CODENAVI_PUBLIC_BASE_URL'), `public base url is not required outside production
${output}`);
    assert.match(output, /"event":"codenavi\.ready"/, `boot must reach the ready state before the probe deadline
${output}`);
    // On Windows spawnSync terminates the child (status null); on POSIX the timeout delivers
    // SIGTERM, which main.ts handles by closing cleanly (exit 0). Both prove boot stayed alive.
    assert.ok(
        result.status === null || result.status === 0,
        `process must either still be running at the probe deadline or exit cleanly on SIGTERM, got status ${result.status}
${output}`,
    );
    assert.ok(
        result.error?.code === 'ETIMEDOUT' || result.signal === 'SIGTERM' || result.status === 0,
        `process must still be running at the probe deadline (killed by the timeout) or shut down gracefully on SIGTERM
${output}`,
    );
});

test('production boot refuses a non-https public base url', () => {
    const result = bootCase(bootEnv({
        CODENAVI_ENV: 'production', CODENAVI_MONGO_URL: mongo, CODENAVI_SESSION_SECRET: secret, PORT: '18887',
        CODENAVI_PUBLIC_BASE_URL: 'http://insecure.example',
    }));
    const output = `${result.stdout}
${result.stderr}`;
    assert.notEqual(result.status, 0, 'process unexpectedly booted');
    assert.ok(output.includes('must be a valid https URL'), `missing expected refusal
${output}`);
});

test('production config rejects public base urls containing query strings or fragments', () => {
    const base = {
        CODENAVI_ENV: 'production',
        CODENAVI_MONGO_URL: mongo,
        CODENAVI_SESSION_SECRET: secret,
    };
    assert.throws(
        () => readRuntimeConfig({ ...base, CODENAVI_PUBLIC_BASE_URL: 'https://cn.example/?a=1' }),
        /must be a valid https URL/,
    );
    assert.throws(
        () => readRuntimeConfig({ ...base, CODENAVI_PUBLIC_BASE_URL: 'https://cn.example/#frag' }),
        /must be a valid https URL/,
    );
    assert.equal(
        readRuntimeConfig({ ...base, CODENAVI_PUBLIC_BASE_URL: 'https://cn.example/codenavi' }).publicBaseUrl,
        'https://cn.example/codenavi',
    );
});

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
