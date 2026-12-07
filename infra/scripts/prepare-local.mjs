#!/usr/bin/env node
import { mkdir, readFile, writeFile, stat } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
if (process.getuid?.() === 0) throw new Error('Run preparation as a non-root application owner.');
const state = resolve(root, '.codenavi');
for (const dir of ['secrets', 'data', 'certificates', 'slots']) {
    await mkdir(resolve(state, dir), { recursive: true, mode: 0o700 });
}
for (const file of ['mongo-root', 'mongo-app', 'bootstrap-admin-password', 'session-key', 'sql-token']) {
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
let dockerGid = 0;
try {
    dockerGid = (await stat('/var/run/docker.sock')).gid;
} catch (error) {
    if (error.code !== 'ENOENT') throw error;
    console.log('Docker socket absent: set CODENAVI_DOCKER_GID from the target host before starting SQL workers.');
}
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
    CODENAVI_DOCKER_GID: dockerGid,
    CODENAVI_SOURCE_COMMIT: sourceCommit,
    CODENAVI_SEED_PROBLEMS: 'true',
    CODENAVI_BOOTSTRAP_ADMIN_EMAIL: 'admin@local.test',
    CODENAVI_BOOTSTRAP_ADMIN_NAME: 'Administrator',
    ...images,
};
const localDefaults = ['CODENAVI_SEED_PROBLEMS', 'CODENAVI_BOOTSTRAP_ADMIN_EMAIL', 'CODENAVI_BOOTSTRAP_ADMIN_NAME'];
const env = `${Object.entries(values).map(([key, value]) => `${key}=${value}`).join('\n')}\n`;
const envPath = resolve(root, '.env');
try {
    await writeFile(envPath, env, { flag: 'wx', mode: 0o600 });
} catch (error) {
    if (error.code !== 'EEXIST') throw error;
    const existing = await readFile(envPath, 'utf8');
    const missing = localDefaults.filter((key) => !new RegExp(`^${key}=`, 'm').test(existing));
    if (missing.length) {
        const suffix = missing.map((key) => `${key}=${values[key]}`).join('\n');
        await writeFile(envPath, `${existing.replace(/\s*$/, '\n')}${suffix}\n`);
        console.log(`Existing .env preserved; added missing local defaults: ${missing.join(', ')}`);
    } else {
        console.log('Existing .env preserved. Update CODENAVI_SOURCE_COMMIT explicitly when changing release.');
    }
}
console.log('Private local configuration prepared. No containers started and no runtime certified.');
console.log('Local admin: admin@local.test; password is only in .codenavi/secrets/bootstrap-admin-password');
