'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join, resolve, delimiter, dirname, relative } = require('node:path');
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
        if (!/\\(system32|windowsapps)$/i.test(entry) && existsSyncSafe(bashExe)) candidates.unshift(bashExe);
        if (existsSyncSafe(join(entry, 'git.exe'))) {
            candidates.push(join(dirname(entry), 'bin', 'bash.exe'), join(dirname(entry), 'usr', 'bin', 'bash.exe'));
        }
    }
    return candidates.find((c) => c && existsSyncSafe(c)) || 'bash';
}
function existsSyncSafe(path) {
    try { return require('node:fs').existsSync(path); } catch { return false; }
}
const bashBin = resolveBash();
const toBashPath = (p) =>
    process.platform === 'win32'
        ? p.replace(/^([A-Za-z]):/, (_, d) => `/${d.toLowerCase()}`).replaceAll('\\', '/')
        : p;
function removeDir(dir) {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
function runRestoreScript(scriptPath, args, { cwd, env, pathPrefix, timeout } = {}) {
    return spawnSync(
        bashBin,
        [
            '-c',
            'export PATH="$1:$PATH"; shift; exec bash "$@"',
            'bash',
            toBashPath(pathPrefix),
            toBashPath(scriptPath),
            ...args.map(toBashPath),
        ],
        { cwd, env, encoding: 'utf8', timeout },
    );
}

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
            const result = runRestoreScript(
                resolve(__dirname, '../../infra/scripts/ops/restore.sh'),
                [dir, 'codenavi-restore-fixture'],
                {
                    pathPrefix: dir,
                    env: { ...process.env, PATH: dir + delimiter + process.env.PATH, GUARD_LOG: toBashPath(log), GUARD_CASE: scenario },
                },
            );
            assert.equal(result.status, 2);
            const calls = readFileSync(log, 'utf8');
            assert.deepEqual(calls.trim().split(/\r?\n/).map((line) => line.split(' ')[0]), scenario === 'failed-volume-inventory' ? ['ps', 'volume'] : ['ps']);
        } finally {
            removeDir(dir);
        }
    });
}

test('restore builds the web image before capturing operational counts', () => {
    const dir = mkdtempSync(join(tmpdir(), 'codenavi-restore-success-'));
    try {
        const scripts = join(dir, 'infra/scripts');
        const dockerDir = join(dir, 'infra/docker');
        const bin = join(dir, 'bin');
        const backup = join(dir, 'backup-input');
        const payload = join(dir, 'payload');
        mkdirSync(join(scripts, 'ops'), { recursive: true });
        mkdirSync(dockerDir, { recursive: true });
        mkdirSync(bin);
        mkdirSync(backup);
        for (const name of ['data', 'secrets', 'certificates']) {
            mkdirSync(join(payload, name), { recursive: true });
            writeFileSync(join(payload, name, 'fixture'), name);
        }
        writeFileSync(join(scripts, 'ops/restore.sh'), readFileSync(resolve(__dirname, '../../infra/scripts/ops/restore.sh')), { mode: 0o700 });
        writeFileSync(join(dockerDir, 'compose.yaml'), 'services: {}\n');
        writeFileSync(join(dir, '.env'), 'COMPOSE_PROJECT_NAME=fixture\nCODENAVI_STATE_ROOT=/unused\nCODENAVI_SQL_SLOT_ROOT=/unused\nCODENAVI_HTTP_PORT=18080\n');
        // Relative paths avoid GNU tar parsing a Windows drive prefix (C:) as a remote host
        // while staying valid for bsdtar and POSIX tar alike.
        const tar = spawnSync(
            'tar',
            ['-czf', 'files-config.tar.gz', '-C', relative(backup, payload).replaceAll('\\', '/'), 'data', 'secrets', 'certificates'],
            { cwd: backup },
        );
        assert.equal(tar.status, 0, tar.stderr?.toString());
        writeFileSync(join(backup, 'mongo.archive.gz'), 'docker-double-does-not-read-this-archive');
        const counts = { activeOrCleanupPending: 0, pendingReservations: 0, activeValidations: 0, counts: { records: 0 } };
        writeFileSync(join(backup, 'counts.json'), JSON.stringify(counts));
        writeFileSync(join(backup, 'source-commit.txt'), 'a'.repeat(40));
        writeFileSync(join(backup, 'images.lock.json'), '{}');
        const { createHash } = require('node:crypto');
        const sums = ['mongo.archive.gz', 'files-config.tar.gz', 'counts.json', 'source-commit.txt', 'images.lock.json']
            .map((name) => `${createHash('sha256').update(readFileSync(join(backup, name))).digest('hex')}  ${name}`)
            .join('\n');
        writeFileSync(join(backup, 'SHA256SUMS'), `${sums}\n`);
        const log = join(dir, 'calls.jsonl');
        const dockerDouble = String.raw`#!/bin/sh
verb=""
if [ "$1" = ps ] || [ "$1" = volume ]; then verb="$1"; else
for arg in "$@"; do case "$arg" in build|up|exec|run) verb="$arg"; break;; esac; done
fi
echo "$verb" >> "$GUARD_LOG"
if [ "$verb" = run ]; then echo '${JSON.stringify(counts)}'; fi
exit 0
`;
        writeFileSync(join(bin, 'docker'), dockerDouble, { mode: 0o700 });
        writeFileSync(join(bin, 'git'), `#!/bin/sh\nif [ "$1" = rev-parse ]; then echo ${'a'.repeat(40)}; exit 0; fi\nexit 0\n`, { mode: 0o700 });
        const result = runRestoreScript(
            join(scripts, 'ops/restore.sh'),
            [backup, 'codenavi-restore-fixture', '18081'],
            {
                cwd: dir,
                pathPrefix: bin,
                env: { ...process.env, PATH: bin + delimiter + process.env.PATH, GUARD_LOG: toBashPath(log) },
                timeout: 20000,
            },
        );
        assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
        const verbs = readFileSync(log, 'utf8').trim().split(/\r?\n/);
        assert.ok(verbs.indexOf('build') !== -1 && verbs.indexOf('build') < verbs.indexOf('run'), JSON.stringify(verbs));
        const restoredCounts = readFileSync(join(dir, '.codenavi/restore/codenavi-restore-fixture/restored-counts.json'), 'utf8');
        assert.deepEqual(JSON.parse(restoredCounts), counts);
    } finally {
        removeDir(dir);
    }
});
