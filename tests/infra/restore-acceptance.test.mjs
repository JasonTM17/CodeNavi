import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createApp } from '../../apps/api/src/app.ts';
import { fixtureAccessError, fixturePathKind } from '../../infra/scripts/lib/restore-fixture.mjs';

const adminPassword = 'restore-drill-admin-password';
const script = resolve(import.meta.dirname, '../../infra/scripts/ops/restore-acceptance.mjs');

function runScript(args, env = {}) {
    return new Promise((resolveRun, rejectRun) => {
        const child = spawn(process.execPath, [script, ...args], {
            env: { ...process.env, ...env },
        });
        let stdout = '';
        let stderr = '';
        child.stdout.setEncoding('utf8');
        child.stderr.setEncoding('utf8');
        child.stdout.on('data', (chunk) => { stdout += chunk; });
        child.stderr.on('data', (chunk) => { stderr += chunk; });
        child.on('error', rejectRun);
        child.on('close', (status) => resolveRun({ status, stdout, stderr }));
    });
}

test('restore acceptance script prepares and verifies the drill journey', async (t) => {
    const app = createApp({
        host: '127.0.0.1',
        port: 0,
        devLocal: false,
        seedProblems: true,
        bootstrapAdminPassword: adminPassword,
        worker: true,
    });
    const started = await app.start();
    t.after(async () => {
        await app.close();
    });

    const dir = await mkdtemp(join(tmpdir(), 'codenavi-restore-acceptance-'));
    t.after(async () => {
        await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    });
    const fixtureParent = join(dir, 'private');
    const fixture = join(fixtureParent, 'fixture.json');
    const origin = `http://127.0.0.1:${started.port}`;

    const prepared = await runScript(['prepare', origin, fixture], { CODENAVI_RESTORE_ADMIN_PASSWORD: adminPassword });
    assert.equal(prepared.status, 0, prepared.stderr);
    assert.match(prepared.stdout, /restore-acceptance-fixture-ready/);

    const verified = await runScript(['verify', origin, fixture, '--execute-smoke']);
    assert.equal(verified.status, 0, verified.stderr);
    assert.match(verified.stdout, /restore-acceptance-passed/);
    assert.match(verified.stdout, /cross-user-record-404/);
    assert.match(verified.stdout, /learner-full-export-403/);
    assert.match(verified.stdout, /"verdict":"AC"/);
    if (process.platform !== 'win32') {
        assert.equal((await stat(fixtureParent)).mode & 0o777, 0o700);
        assert.equal((await stat(fixture)).mode & 0o777, 0o600);
    }
});

test('restore acceptance prepare refuses existing paths without overwriting them', async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'codenavi-restore-acceptance-existing-'));
    t.after(async () => {
        await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    });
    const fixture = join(dir, 'fixture.json');
    await writeFile(fixture, '{"sentinel":"keep"}\n', { mode: 0o600 });
    const prepared = await runScript(['prepare', 'http://127.0.0.1:1', fixture], {
        CODENAVI_RESTORE_ADMIN_PASSWORD: adminPassword,
    });
    assert.equal(prepared.status, 1, prepared.stderr);
    assert.match(prepared.stderr, /RESTORE_ACCEPTANCE_FAIL/);
    assert.match(prepared.stderr, /existing fixture path/);
    assert.equal(await readFile(fixture, 'utf8'), '{"sentinel":"keep"}\n');

    const directoryTarget = join(dir, 'fixture-dir');
    await mkdir(directoryTarget);
    const second = await runScript(['prepare', 'http://127.0.0.1:1', directoryTarget], {
        CODENAVI_RESTORE_ADMIN_PASSWORD: adminPassword,
    });
    assert.equal(second.status, 1, second.stderr);
    assert.match(second.stderr, /RESTORE_ACCEPTANCE_FAIL/);
    assert.match(second.stderr, /existing fixture path/);
    assert.ok((await stat(directoryTarget)).isDirectory());
});

test('restore acceptance refuses symlink fixture paths for prepare and verify', async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'codenavi-restore-acceptance-link-'));
    t.after(async () => {
        await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    });
    const target = join(dir, 'target.json');
    const link = join(dir, 'link.json');
    const targetBytes = '{"sentinel":"target"}\n';
    await writeFile(target, targetBytes, { mode: 0o600 });
    try {
        await symlink(target, link, 'file');
    } catch (error) {
        if (process.platform === 'win32' && ['EPERM', 'EACCES'].includes(error?.code)) {
            const targetDir = join(dir, 'target-dir');
            await mkdir(targetDir);
            await symlink(targetDir, link, 'junction');
        } else if (error?.code === 'ENOSYS') {
            t.skip('symlink creation is unavailable on this host');
            return;
        } else {
            throw error;
        }
    }
    const prepared = await runScript(['prepare', 'http://127.0.0.1:1', link], {
        CODENAVI_RESTORE_ADMIN_PASSWORD: adminPassword,
    });
    assert.equal(prepared.status, 1, prepared.stderr);
    assert.match(prepared.stderr, /RESTORE_ACCEPTANCE_FAIL/);
    assert.match(prepared.stderr, /existing fixture path/);
    assert.equal(await readFile(target, 'utf8'), targetBytes);

    const verified = await runScript(['verify', 'http://127.0.0.1:1', link]);
    assert.equal(verified.status, 1, verified.stderr);
    assert.match(verified.stderr, /RESTORE_ACCEPTANCE_FAIL/);
    assert.match(verified.stderr, /fixture must not be a symlink/);
});

test('restore acceptance fixture guard rejects symlinks, non-files and non-private modes', () => {
    const regularPrivate = { isSymbolicLink: () => false, isDirectory: () => false, isFile: () => true, mode: 0o100600 };
    assert.equal(fixtureAccessError(null), 'fixture file does not exist');
    assert.equal(fixtureAccessError({ ...regularPrivate, isSymbolicLink: () => true, isFile: () => false }), 'fixture must not be a symlink');
    assert.equal(fixtureAccessError({ ...regularPrivate, isDirectory: () => true, isFile: () => false }), 'fixture must be a regular file');
    assert.equal(fixtureAccessError({ ...regularPrivate, mode: 0o100644 }, 'linux'), 'fixture must be private to the owner (0600)');
    assert.equal(fixtureAccessError({ ...regularPrivate, mode: 0o100640 }, 'linux'), 'fixture must be private to the owner (0600)');
    assert.equal(fixtureAccessError({ ...regularPrivate, mode: 0o100644 }, 'win32'), null);
    assert.equal(fixtureAccessError(regularPrivate, 'linux'), null);
    assert.equal(fixturePathKind({ isSymbolicLink: () => true }), 'symlink');
    assert.equal(fixturePathKind({ isSymbolicLink: () => false, isDirectory: () => true }), 'directory');
    assert.equal(fixturePathKind({ isSymbolicLink: () => false, isDirectory: () => false, isFile: () => true }), 'file');
});

test('restore acceptance verify refuses a non-private plaintext credential fixture', async (t) => {
    if (process.platform === 'win32') {
        t.skip('POSIX owner/group/other permission bits are not represented on Windows');
        return;
    }
    const dir = await mkdtemp(join(tmpdir(), 'codenavi-restore-acceptance-perm-'));
    t.after(async () => {
        await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    });
    const fixture = join(dir, 'fixture.json');
    await writeFile(fixture, '{"version":1}\n', { mode: 0o600 });
    await chmod(fixture, 0o644);
    const verified = await runScript(['verify', 'http://127.0.0.1:1', fixture]);
    assert.equal(verified.status, 1, verified.stderr);
    assert.match(verified.stderr, /RESTORE_ACCEPTANCE_FAIL/);
    assert.match(verified.stderr, /fixture must be private to the owner/);
});
