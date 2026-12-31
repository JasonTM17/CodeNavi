#!/usr/bin/env node
import { mkdir, readFile, writeFile, stat } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
if (process.getuid?.() === 0) throw new Error('Run preparation as a non-root application owner.');
const state = resolve(root, '.codenavi');
for (const dir of ['secrets', 'data', 'certificates', 'slots']) {
    await mkdir(resolve(state, dir), { recursive: true, mode: 0o700 });
}
// The local admin password stays a private file: no service reads it from .env and
// nothing is printed. Everything else the PostgreSQL 17 stack needs is generated
// below as a compose-level secret.
for (const file of ['bootstrap-admin-password']) {
    const path = resolve(state, 'secrets', file);
    try {
        await stat(path);
    } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        await writeFile(path, `${randomBytes(48).toString('base64url')}\n`, {
            flag: 'wx',
            mode: 0o600,
        });
    }
}

// A05: compose.yaml boots PostgreSQL 17 + Spring + both judge workers only when these
// values exist. Each one has an empty default in compose, so a missing value is an
// unauthenticated or unbootable service rather than a documented fallback.
const SECRET_ENV_KEYS = [
    'CODENAVI_PG_PASSWORD',
    'CODENAVI_SESSION_SECRET',
    'CODENAVI_WORKER_TOKEN',
    'CODENAVI_SANDBOX_PG_PASSWORD',
    'CODENAVI_SANDBOX_MYSQL_PASSWORD',
];
const secrets = Object.fromEntries(SECRET_ENV_KEYS.map((key) => [key, randomBytes(32).toString('base64url')]));

const images = JSON.parse(await readFile(resolve(root, 'infra/docker/images.lock.json'), 'utf8')).images;
let sourceCommit = 'dev';
try {
    sourceCommit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
} catch {}

const values = {
    COMPOSE_PROJECT_NAME: 'codenavi',
    CODENAVI_HTTP_PORT: '8080',
    CODENAVI_STATE_ROOT: state,
    CODENAVI_SQL_SLOT_ROOT: resolve(state, 'slots'),
    CODENAVI_UID: process.getuid?.() ?? 1000,
    CODENAVI_GID: process.getgid?.() ?? 1000,
    CODENAVI_SOURCE_COMMIT: sourceCommit,
    CODENAVI_CONTENT_SEED_ON_STARTUP: 'true',
    ...secrets,
    ...images,
};
// Appended to an existing .env only when absent, so an owner-edited value is never
// overwritten and an already complete file stays byte-for-byte untouched.
const requiredKeys = [
    'COMPOSE_PROJECT_NAME',
    'CODENAVI_HTTP_PORT',
    'CODENAVI_STATE_ROOT',
    'CODENAVI_SQL_SLOT_ROOT',
    'CODENAVI_SOURCE_COMMIT',
    'CODENAVI_CONTENT_SEED_ON_STARTUP',
    ...SECRET_ENV_KEYS,
];
const env = `${Object.entries(values).map(([key, value]) => `${key}=${value}`).join('\n')}\n`;
const envPath = resolve(root, '.env');
let workerToken = secrets.CODENAVI_WORKER_TOKEN;
try {
    await writeFile(envPath, env, { flag: 'wx', mode: 0o600 });
} catch (error) {
    if (error.code !== 'EEXIST') throw error;
    const existing = await readFile(envPath, 'utf8');
    const existingToken = /^CODENAVI_WORKER_TOKEN=(.*)$/m.exec(existing)?.[1]?.trim();
    if (existingToken) workerToken = existingToken;
    const missing = requiredKeys.filter((key) => !new RegExp(`^${key}=`, 'm').test(existing));
    if (missing.length) {
        const suffix = missing.map((key) => `${key}=${values[key]}`).join('\n');
        await writeFile(envPath, `${existing.replace(/\s*$/, '\n')}${suffix}\n`);
        console.log(`Existing .env preserved; added missing local defaults: ${missing.join(', ')}`);
    } else {
        console.log('Existing .env preserved. Update CODENAVI_SOURCE_COMMIT explicitly when changing release.');
    }
}

// A/Phase 1 C03: go-runner reads the worker token from a 0400 compose secret file
// instead of an environment variable. The file mirrors .env's CODENAVI_WORKER_TOKEN
// (used by Spring/SQL services) and stays owner-only on the host.
const workerTokenPath = resolve(state, 'secrets', 'worker-token');
try {
    await stat(workerTokenPath);
} catch (error) {
    if (error.code !== 'ENOENT') throw error;
    await writeFile(workerTokenPath, `${workerToken}\n`, { flag: 'wx', mode: 0o600 });
}
console.log('Private local configuration prepared. No containers started and no runtime certified.');
console.log('Local admin username: admin; password is only in .codenavi/secrets/bootstrap-admin-password');
