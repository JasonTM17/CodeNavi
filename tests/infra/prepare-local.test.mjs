import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
    copyFileSync,
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    rmSync,
    statSync,
    writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const sourceScript = resolve(projectRoot, 'infra/scripts/local/prepare-local.mjs');
const composeText = readFileSync(resolve(projectRoot, 'infra/docker/compose.yaml'), 'utf8');

// A05: every compose variable whose only default is "empty" is a value the stack
// cannot boot without. Documented opt-ins stay allowed to be empty.
const OPTIONAL_EMPTY_COMPOSE_KEYS = new Set([
    'DEEPSEEK_API_KEY',
    'CODENAVI_REDIS_URL',
    'SPRING_PROFILES_ACTIVE',
    'CODENAVI_TRUSTED_PROXY_CIDRS',
    // Optional alias: compose falls back to CODENAVI_PG_PASSWORD, which prepare-local always generates.
    'CODENAVI_PG_APP_PASSWORD',
]);
const requiredComposeSecrets = [...new Set([...composeText.matchAll(/\$\{([A-Z0-9_]+):-\}/g)].map((match) => match[1]))]
    .filter((key) => !OPTIONAL_EMPTY_COMPOSE_KEYS.has(key))
    .sort();
const SECRET_ENV_KEYS = [
    'CODENAVI_PG_PASSWORD',
    'CODENAVI_SESSION_SECRET',
    'CODENAVI_WORKER_TOKEN',
    'CODENAVI_SANDBOX_PG_PASSWORD',
    'CODENAVI_SANDBOX_MYSQL_PASSWORD',
];
const RETIRED_SECRET_FILES = ['mongo-root', 'mongo-app', 'session-key', 'sql-token'];
const skipRoot = process.getuid?.() === 0 ? 'prepare-local intentionally refuses root; run this behavioral test as an application owner' : false;

function fixture(t) {
    const root = mkdtempSync(join(tmpdir(), 'codenavi-prepare-local-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    mkdirSync(join(root, 'infra/scripts/local'), { recursive: true });
    mkdirSync(join(root, 'infra/docker'), { recursive: true });
    const script = join(root, 'infra/scripts/local/prepare-local.mjs');
    copyFileSync(sourceScript, script);
    writeFileSync(join(root, 'infra/docker/images.lock.json'), `${JSON.stringify({
        images: {
            NODE_IMAGE: 'node@example.test',
            POSTGRES_IMAGE: 'postgres@example.test',
            CADDY_IMAGE: 'caddy@example.test',
        },
    }, null, 2)}\n`);
    return { root, script };
}

function prepare(root, script) {
    const result = spawnSync(process.execPath, [script], {
        cwd: root,
        encoding: 'utf8',
        env: { ...process.env, GIT_CEILING_DIRECTORIES: root },
    });
    assert.equal(result.status, 0, `prepare-local failed:\n${result.stdout}\n${result.stderr}`);
    return result;
}

function envValue(text, key) {
    return new RegExp(`^${key}=(.*)$`, 'm').exec(text)?.[1];
}

test('fresh preparation creates the PostgreSQL 17 secret set and current local defaults only inside its own root', { skip: skipRoot }, (t) => {
    const { root, script } = fixture(t);
    const result = prepare(root, script);
    const envPath = join(root, '.env');
    const env = readFileSync(envPath, 'utf8');

    assert.equal(envValue(env, 'COMPOSE_PROJECT_NAME'), 'codenavi');
    assert.equal(envValue(env, 'CODENAVI_CONTENT_SEED_ON_STARTUP'), 'true');
    assert.equal(envValue(env, 'CODENAVI_SOURCE_COMMIT'), 'dev');
    assert.equal(envValue(env, 'CODENAVI_STATE_ROOT'), join(root, '.codenavi'));
    assert.equal(envValue(env, 'CODENAVI_SQL_SLOT_ROOT'), join(root, '.codenavi', 'slots'));
    assert.equal(envValue(env, 'POSTGRES_IMAGE'), 'postgres@example.test');
    assert.equal(envValue(env, 'CODENAVI_BOOTSTRAP_ADMIN_EMAIL'), undefined);
    assert.equal(envValue(env, 'CODENAVI_BOOTSTRAP_ADMIN_NAME'), undefined);

    // Retired Mongo/lane-gap defaults must not come back.
    for (const key of ['CODENAVI_SEED_PROBLEMS', 'CODENAVI_DOCKER_GID']) {
        assert.equal(envValue(env, key), undefined, `${key} is no longer part of the PG17 stack`);
    }

    // Each generated secret is strong, independent, private to its owner and never logged.
    const secretValues = SECRET_ENV_KEYS.map((key) => {
        const value = envValue(env, key);
        assert.ok(value, `${key} missing from .env`);
        assert.match(value, /^[A-Za-z0-9_-]{43}$/, `${key} must be a 32-byte url-safe secret`);
        assert.equal(result.stdout.includes(value), false, `${key} leaked into logs`);
        return value;
    });
    assert.equal(new Set(secretValues).size, secretValues.length, 'secrets must be independently generated');

    // Only the private admin password and go-runner token file remain file secrets.
    const bootstrap = join(root, '.codenavi/secrets/bootstrap-admin-password');
    assert.equal(existsSync(bootstrap), true, 'admin password was not created');
    assert.match(readFileSync(bootstrap, 'utf8'), /^[A-Za-z0-9_-]{64}\n$/);
    assert.equal(result.stdout.includes(readFileSync(bootstrap, 'utf8').trim()), false, 'admin password leaked into logs');
    const workerTokenFile = join(root, '.codenavi/secrets/worker-token');
    assert.equal(existsSync(workerTokenFile), true, 'go-runner token secret file was not created');
    const workerTokenValue = envValue(env, 'CODENAVI_WORKER_TOKEN');
    assert.equal(readFileSync(workerTokenFile, 'utf8'), `${workerTokenValue}\n`);
    assert.equal(result.stdout.includes(workerTokenValue), false, 'worker token leaked into logs');
    for (const retired of RETIRED_SECRET_FILES) {
        assert.equal(existsSync(join(root, '.codenavi/secrets', retired)), false, `${retired} is a retired secret file`);
    }

    assert.match(result.stdout, /Local admin username: admin/);
    assert.match(result.stdout, /No containers started and no runtime certified/);
    if (process.platform !== 'win32') {
        assert.equal(statSync(envPath).mode & 0o077, 0, '.env is not private');
        assert.equal(statSync(bootstrap).mode & 0o077, 0, 'admin password is not private');
        assert.equal(statSync(workerTokenFile).mode & 0o077, 0, 'worker token secret is not private');
        assert.equal(statSync(join(root, '.codenavi/secrets')).mode & 0o077, 0, 'secret directory is not private');
    }
});

test('the generated .env satisfies every non-optional compose secret the stack needs to boot', { skip: skipRoot }, (t) => {
    // Cross-file contract: a new `${NAME:-}` reference in compose.yaml fails this test
    // until prepare-local.mjs generates it (or the key is declared intentionally optional).
    const { root, script } = fixture(t);
    prepare(root, script);
    const env = readFileSync(join(root, '.env'), 'utf8');
    assert.deepEqual(requiredComposeSecrets, [...SECRET_ENV_KEYS].sort(), 'compose required secrets drifted from prepare-local');
    for (const key of requiredComposeSecrets) {
        assert.ok((envValue(env, key) ?? '').length >= 32, `${key} must carry a strong value`);
    }
});

test('existing env and secrets are preserved while only missing defaults are appended', { skip: skipRoot }, (t) => {
    const { root, script } = fixture(t);
    mkdirSync(join(root, '.codenavi/secrets'), { recursive: true });
    writeFileSync(join(root, '.codenavi/secrets/bootstrap-admin-password'), 'keep-this-secret\n', { mode: 0o600 });
    writeFileSync(join(root, '.env'), 'CODENAVI_HTTP_PORT=9090\nCODENAVI_STATE_ROOT=/custom/state\nKEEP_ME=yes', { mode: 0o600 });

    const result = prepare(root, script);
    const env = readFileSync(join(root, '.env'), 'utf8');
    assert.match(env, /^CODENAVI_HTTP_PORT=9090$/m);
    assert.match(env, /^CODENAVI_STATE_ROOT=\/custom\/state$/m);
    assert.match(env, /^KEEP_ME=yes$/m);
    for (const key of requiredComposeSecrets) {
        assert.equal([...env.matchAll(new RegExp(`^${key}=(.*)$`, 'gm'))].length, 1, `${key} must appear exactly once`);
    }
    assert.match(result.stdout, /Existing \.env preserved; added missing local defaults: /);
    assert.match(result.stdout, /CODENAVI_CONTENT_SEED_ON_STARTUP/);
    assert.equal(readFileSync(join(root, '.codenavi/secrets/bootstrap-admin-password'), 'utf8'), 'keep-this-secret\n');
});

test('an existing complete env is byte-for-byte untouched', { skip: skipRoot }, (t) => {
    const { root, script } = fixture(t);
    const existing = [
        'CODENAVI_HTTP_PORT=9090',
        'CODENAVI_STATE_ROOT=/custom/state',
        'CODENAVI_CONTENT_SEED_ON_STARTUP=false',
        'COMPOSE_PROJECT_NAME=owner-project',
        'CODENAVI_SQL_SLOT_ROOT=/custom/slots',
        'CODENAVI_SOURCE_COMMIT=owner-pinned-release',
        ...requiredComposeSecrets.map((key) => `${key}=owner-supplied-value-for-${key.toLowerCase()}`),
        'KEEP_ME=yes',
        '',
    ].join('\n');
    writeFileSync(join(root, '.env'), existing, { mode: 0o600 });

    const result = prepare(root, script);
    assert.equal(readFileSync(join(root, '.env'), 'utf8'), existing);
    assert.match(result.stdout, /Existing \.env preserved\./);
    assert.doesNotMatch(result.stdout, /added missing local defaults/);
});
