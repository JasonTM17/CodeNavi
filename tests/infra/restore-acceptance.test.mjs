import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createApp } from '../../apps/api/src/app.ts';

const adminPassword = 'restore-drill-admin-password';
const script = resolve(import.meta.dirname, '../../infra/scripts/restore-acceptance.mjs');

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
        await rm(dir, { recursive: true, force: true });
    });
    const fixture = join(dir, 'fixture.json');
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
});
