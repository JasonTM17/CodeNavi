'use strict';
// Behavioral shell guards only. All Docker/tar calls use private test doubles;
// no daemon, database, source execution, or native backup is exercised.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, existsSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join, resolve, delimiter, dirname } = require('node:path');
const { spawnSync } = require('node:child_process');

function resolveBash() {
    if (process.platform !== 'win32') return 'bash';
    const candidates = [
        process.env.ProgramFiles && join(process.env.ProgramFiles, 'Git', 'bin', 'bash.exe'),
        process.env['ProgramFiles(x86)'] && join(process.env['ProgramFiles(x86)'], 'Git', 'bin', 'bash.exe'),
        process.env.LocalAppData && join(process.env.LocalAppData, 'Programs', 'Git', 'bin', 'bash.exe'),
    ].filter(Boolean);
    for (const entry of (process.env.PATH || '').split(delimiter).filter(Boolean)) {
        const bashExe = join(entry, 'bash.exe');
        if (!/\\(system32|windowsapps)$/i.test(entry) && existsSync(bashExe)) candidates.unshift(bashExe);
        const gitExe = join(entry, 'git.exe');
        if (existsSync(gitExe)) {
            candidates.push(join(dirname(entry), 'bin', 'bash.exe'));
            candidates.push(join(dirname(entry), 'usr', 'bin', 'bash.exe'));
        }
    }
    return candidates.find((candidate) => existsSync(candidate)) || 'bash';
}

const bashBin = resolveBash();
const toBashPath = (p) =>
    process.platform === 'win32'
        ? p.replace(/^([A-Za-z]):/, (_, d) => `/${d.toLowerCase()}`).replaceAll('\\', '/')
        : p;

const dockerDouble = `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync(process.env.GUARD_LOG, JSON.stringify({ program: 'docker', args }) + '\\n');
if (args[0] !== 'compose') process.exit(88);
const verbs = ['config', 'ps', 'stop', 'exec', 'run', 'up'];
const index = args.findIndex(arg => verbs.includes(arg));
const call = args.slice(index);
const counts = { activeOrCleanupPending: 0, pendingReservations: 0, activeValidations: 0, counts: {} };
if (call[0] === 'config') process.stdout.write(fs.readFileSync(process.env.GUARD_CONFIG));
else if (call[0] === 'ps') process.stdout.write('web\\ngateway\\n');
else if (call[0] === 'stop') {
  if (call[1] === 'gateway' && process.env.GUARD_CASE === 'partial-stop') process.exit(9);
} else if (call[0] === 'exec' && call[2] === 'web') {
  process.stdout.write(JSON.stringify(counts));
} else if (call[0] === 'run') {
  process.stdout.write(JSON.stringify({ ...counts, activeValidations: 1 }));
  if (call.at(-1) === 'drain') process.exitCode = 3;
} else if (call[0] === 'up') {
} else if (call[0] === 'exec' && call[2] === 'mongo') {
  process.stdout.write('UNEXPECTED_DUMP');
} else process.exit(88);
`;
const tarDouble = `#!/usr/bin/env node
require('node:fs').appendFileSync(process.env.GUARD_LOG, JSON.stringify({ program: 'tar', args: process.argv.slice(2) }) + '\\n');
`;

function runGuard(scenario) {
    const directory = mkdtempSync(join(tmpdir(), 'codenavi-backup-guard-'));
    try {
        const scripts = join(directory, 'infra/scripts');
        const bin = join(directory, 'bin');
        const state = join(directory, 'state');
        const log = join(directory, 'calls.jsonl');
        mkdirSync(scripts, { recursive: true });
        mkdirSync(bin);
        for (const name of ['data', 'secrets', 'certificates']) {
            mkdirSync(join(state, name), { recursive: true, mode: 0o700 });
        }
        for (const name of ['backup.sh', 'compose.sh']) {
            writeFileSync(join(scripts, name), readFileSync(resolve(__dirname, '../../infra/scripts', name)), { mode: 0o700 });
        }
        writeFileSync(join(directory, '.env'), 'COMPOSE_PROJECT_NAME=backup-guard-fixture\n', { mode: 0o600 });
        const config = join(directory, 'compose.json');
        writeFileSync(
            config,
            JSON.stringify({
                services: {
                    web: { volumes: [{ target: '/data/codenavi', type: 'bind', source: toBashPath(join(state, 'data')) }] },
                },
            }),
        );
        writeFileSync(join(bin, 'docker'), dockerDouble, { mode: 0o700 });
        writeFileSync(join(bin, 'tar'), tarDouble, { mode: 0o700 });
        const backup = join(directory, 'backup');
        const bashPath = process.platform === 'win32'
            ? [toBashPath(bin), toBashPath(dirname(process.execPath)), '/usr/bin', '/bin'].join(':')
            : bin + delimiter + process.env.PATH;
        const result = spawnSync(bashBin, [toBashPath(join(scripts, 'backup.sh')), toBashPath(backup)], {
            cwd: directory,
            encoding: 'utf8',
            timeout: 15000,
            env: { ...process.env, PATH: bashPath, GUARD_CASE: scenario, GUARD_LOG: log, GUARD_CONFIG: config },
        });
        const calls = readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
        const verbs = calls
            .filter((call) => call.program === 'docker')
            .map((call) => {
                const index = call.args.findIndex((arg) => ['config', 'ps', 'stop', 'exec', 'run', 'up'].includes(arg));
                return call.args.slice(index);
            });
        return {
            result,
            calls,
            verbs,
            dumpCreated: existsSync(join(backup, 'mongo.archive.gz')),
            archiveCreated: existsSync(join(backup, 'files-config.tar.gz')),
        };
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
}

test('backup refuses a nonzero final drain before dump/archive and resumes previously running services', () => {
    const { result, calls, verbs, dumpCreated, archiveCreated } = runGuard('final-drain-active');
    assert.equal(result.error, undefined);
    assert.equal(result.status, 3, result.stderr);
    assert.deepEqual(verbs.map((call) => call[0]), ['config', 'ps', 'stop', 'exec', 'stop', 'run', 'up']);
    assert.equal(verbs.find((call) => call[0] === 'run').at(-1), 'drain');
    assert.deepEqual(verbs.at(-1), ['up', '-d', 'web', 'gateway']);
    assert.equal(calls.some((call) => call.program === 'tar' || call.args.includes('mongo')), false);
    assert.equal(dumpCreated, false);
    assert.equal(archiveCreated, false);
});

test('backup arms service recovery before a partially failed gateway stop', () => {
    const { result, calls, verbs, dumpCreated, archiveCreated } = runGuard('partial-stop');
    assert.equal(result.error, undefined);
    assert.equal(result.status, 9, result.stderr);
    assert.deepEqual(verbs, [['config', '--format', 'json'], ['ps', '--status', 'running', '--services'], ['stop', 'gateway'], ['up', '-d', 'web', 'gateway']]);
    assert.equal(calls.some((call) => call.program === 'tar' || call.args.includes('mongo')), false);
    assert.equal(dumpCreated, false);
    assert.equal(archiveCreated, false);
});
