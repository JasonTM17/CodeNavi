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
const secretNames = ['mongo-root', 'mongo-app', 'bootstrap-admin-password', 'session-key', 'sql-token'];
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
            MONGO_IMAGE: 'mongo@example.test',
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

test('fresh preparation creates private secrets and current local defaults only inside its own root', { skip: skipRoot }, (t) => {
    const { root, script } = fixture(t);
    const result = prepare(root, script);
    const envPath = join(root, '.env');
    const env = readFileSync(envPath, 'utf8');

    assert.equal(envValue(env, 'COMPOSE_PROJECT_NAME'), 'codenavi');
    assert.equal(envValue(env, 'CODENAVI_SEED_PROBLEMS'), '1');
    assert.equal(envValue(env, 'CODENAVI_SOURCE_COMMIT'), 'dev');
    assert.equal(envValue(env, 'CODENAVI_STATE_ROOT'), join(root, '.codenavi'));
    assert.equal(envValue(env, 'CODENAVI_SQL_SLOT_ROOT'), join(root, '.codenavi', 'slots'));
    assert.equal(envValue(env, 'NODE_IMAGE'), 'node@example.test');
    assert.equal(envValue(env, 'CODENAVI_BOOTSTRAP_ADMIN_EMAIL'), undefined);
    assert.equal(envValue(env, 'CODENAVI_BOOTSTRAP_ADMIN_NAME'), undefined);

    const secrets = secretNames.map((name) => {
        const path = join(root, '.codenavi/secrets', name);
        assert.equal(existsSync(path), true, `${name} was not created`);
        const value = readFileSync(path, 'utf8');
        assert.match(value, /^[A-Za-z0-9_-]{64}\n$/);
        if (process.platform !== 'win32') assert.equal(statSync(path).mode & 0o077, 0, `${name} is not private`);
        return value;
    });
    assert.equal(new Set(secrets).size, secretNames.length, 'secrets must be independently generated');
    assert.equal(result.stdout.includes(secrets[2]), false, 'admin password leaked into logs');
    assert.match(result.stdout, /Local admin username: admin/);
    assert.match(result.stdout, /No containers started and no runtime certified/);
    if (process.platform !== 'win32') {
        assert.equal(statSync(envPath).mode & 0o077, 0, '.env is not private');
        assert.equal(statSync(join(root, '.codenavi/secrets')).mode & 0o077, 0, 'secret directory is not private');
    }
});

test('existing env and secrets are preserved while only a missing seed default is appended', { skip: skipRoot }, (t) => {
    const { root, script } = fixture(t);
    mkdirSync(join(root, '.codenavi/secrets'), { recursive: true });
    writeFileSync(join(root, '.codenavi/secrets/bootstrap-admin-password'), 'keep-this-secret\n', { mode: 0o600 });
    writeFileSync(join(root, '.env'), 'CODENAVI_HTTP_PORT=9090\nCODENAVI_STATE_ROOT=/custom/state\nKEEP_ME=yes', { mode: 0o600 });

    const result = prepare(root, script);
    const env = readFileSync(join(root, '.env'), 'utf8');
    assert.match(env, /^CODENAVI_HTTP_PORT=9090$/m);
    assert.match(env, /^CODENAVI_STATE_ROOT=\/custom\/state$/m);
    assert.match(env, /^KEEP_ME=yes$/m);
    assert.equal([...env.matchAll(/^CODENAVI_SEED_PROBLEMS=(.*)$/gm)].length, 1);
    assert.equal(envValue(env, 'CODENAVI_SEED_PROBLEMS'), '1');
    assert.equal(readFileSync(join(root, '.codenavi/secrets/bootstrap-admin-password'), 'utf8'), 'keep-this-secret\n');
    assert.match(result.stdout, /Existing \.env preserved; added missing local defaults: CODENAVI_SEED_PROBLEMS/);
});

test('an existing complete env is byte-for-byte untouched', { skip: skipRoot }, (t) => {
    const { root, script } = fixture(t);
    const existing = 'CODENAVI_HTTP_PORT=9090\nCODENAVI_SEED_PROBLEMS=0\nKEEP_ME=yes\n';
    writeFileSync(join(root, '.env'), existing, { mode: 0o600 });

    const result = prepare(root, script);
    assert.equal(readFileSync(join(root, '.env'), 'utf8'), existing);
    assert.match(result.stdout, /Existing \.env preserved\./);
    assert.doesNotMatch(result.stdout, /added missing local defaults/);
});
