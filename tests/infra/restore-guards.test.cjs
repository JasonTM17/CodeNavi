const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join, resolve, delimiter, dirname } = require('node:path');
const { spawnSync } = require('node:child_process');

function resolveBash() {
    if (process.platform !== 'win32') return 'bash';
    const candidates = [
        process.env.ProgramFiles && join(process.env.ProgramFiles, 'Git', 'bin', 'bash.exe'),
        process.env['ProgramFiles(x86)'] && join(process.env['ProgramFiles(x86)'], 'Git', 'bin', 'bash.exe'),
        process.env.LocalAppData && join(process.env.LocalAppData, 'Programs', 'Git', 'bin', 'bash.exe'),
    ];
    for (const entry of (process.env.PATH || '').split(delimiter).filter(Boolean)) {
        const bashExe = join(entry, 'bash.exe');
        if (!/\\(system32|windowsapps)$/i.test(entry) && existsSync(bashExe)) candidates.unshift(bashExe);
        if (existsSync(join(entry, 'git.exe'))) {
            candidates.push(join(dirname(entry), 'bin', 'bash.exe'), join(dirname(entry), 'usr', 'bin', 'bash.exe'));
        }
    }
    return candidates.find((c) => c && existsSync(c)) || 'bash';
}
const bashBin = resolveBash();
const toBashPath = (p) =>
    process.platform === 'win32'
        ? p.replace(/^([A-Za-z]):/, (_, d) => `/${d.toLowerCase()}`).replaceAll('\\', '/')
        : p;

for (const scenario of ['failed-container-inventory', 'existing-target', 'failed-volume-inventory']) {
    test(`restore refuses ${scenario} before any mutation`, () => {
        const dir = mkdtempSync(join(tmpdir(), 'codenavi-restore-guard-'));
        try {
            const log = join(dir, 'calls');
            writeFileSync(
                join(dir, 'docker'),
                '#!/bin/sh\nprintf "%s\\n" "$*" >> "$GUARD_LOG"\ncase "$GUARD_CASE:$1" in\n failed-container-inventory:ps) exit 9;;\n existing-target:ps) printf "existing-container\\n";exit 0;;\n failed-volume-inventory:ps) exit 0;;\n failed-volume-inventory:volume) exit 9;;\n *) exit 88;;\nesac\n',
                { mode: 0o700 },
            );
            const result = spawnSync(
                bashBin,
                [toBashPath(resolve(__dirname, '../../infra/scripts/restore.sh')), toBashPath(dir), 'codenavi-restore-fixture'],
                { env: { ...process.env, PATH: dir + delimiter + process.env.PATH, GUARD_LOG: toBashPath(log), GUARD_CASE: scenario }, encoding: 'utf8' },
            );
            assert.equal(result.status, 2);
            const calls = readFileSync(log, 'utf8');
            assert.deepEqual(calls.trim().split('\n').map((line) => line.split(' ')[0]), scenario === 'failed-volume-inventory' ? ['ps', 'volume'] : ['ps']);
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });
}
