'use strict';
// Behavioral shell guards only. All Docker/tar/git calls are real binaries or private
// test doubles; no daemon, database, source execution, or native backup is exercised.
// The production lane is PostgreSQL 17 (`postgres` service + pg_dump -Fc). The legacy
// Mongo lane (`web`/`mongo` services + mongodump) must not reappear in any call.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, existsSync, readdirSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join, resolve, delimiter, dirname } = require('node:path');
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');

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
// Git for Windows ships next to bash in `<Git>/cmd`; POSIX runners use PATH git.
const gitBin = process.platform === 'win32' ? join(dirname(dirname(bashBin)), 'cmd', 'git.exe') : 'git';
const toBashPath = (p) =>
    process.platform === 'win32'
        ? p.replace(/^([A-Za-z]):/, (_, d) => `/${d.toLowerCase()}`).replaceAll('\\', '/')
        : p;

// Test double: records every compose call and answers only the PostgreSQL 17 lane.
// Legacy service names answer with exit 88 so a Mongo/web regression fails loudly.
const dockerDouble = `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync(process.env.GUARD_LOG, JSON.stringify({ program: 'docker', args }) + '\\n');
if (args[0] !== 'compose') process.exit(88);
const verbs = ['config', 'ps', 'stop', 'start', 'restart', 'exec', 'run', 'up'];
const index = args.findIndex(arg => verbs.includes(arg));
const call = args.slice(index);
const counts = { database: 'codenavi', schemas: 7, tables: 43, liveTuplesApproximate: 512, bytes: 1048576 };
const scenario = process.env.GUARD_CASE;
const fail = (code) => process.exit(code);
if (call[0] === 'config') process.stdout.write(fs.readFileSync(process.env.GUARD_CONFIG));
else if (call[0] === 'ps') {
  if (scenario === 'postgres-missing') process.stdout.write('spring-server\\ngateway\\n');
  else process.stdout.write('postgres\\nspring-server\\ngateway\\n');
} else if (call[0] === 'stop' || call[0] === 'start' || call[0] === 'restart') fail(88);
else if (call[0] === 'exec' && call[2] === 'postgres') {
  const program = call[3];
  if (program === 'pg_dump') {
    if (scenario === 'dump-fails') fail(9);
    process.stdout.write('PGDUMP_CUSTOM_ARCHIVE_PLACEHOLDER\\n');
  } else if (program === 'pg_restore') process.stdout.write('; pg_restore TOC\\n');
  else if (program === 'psql') process.stdout.write(JSON.stringify(counts));
  else fail(88);
} else if (call[0] === 'exec') fail(87);
else fail(88);
`;
const tarDouble = `#!/usr/bin/env node
require('node:fs').appendFileSync(process.env.GUARD_LOG, JSON.stringify({ program: 'tar', args: process.argv.slice(2) }) + '\\n');
`;

function gitFixture(directory) {
    const run = (args) =>
        spawnSync(gitBin, ['-c', 'user.name=Guard Fixture', '-c', 'user.email=guard@fixture.invalid',
            '-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', '-c', 'init.defaultBranch=main', ...args],
        { cwd: directory, encoding: 'utf8' });
    run(['init', '--quiet']);
    writeFileSync(join(directory, 'fixture-marker.txt'), 'guard fixture\n');
    run(['add', 'fixture-marker.txt']);
    run(['commit', '--quiet', '-m', 'guard fixture']);
    const head = spawnSync(gitBin, ['rev-parse', 'HEAD'], { cwd: directory, encoding: 'utf8' });
    assert.equal(head.error, undefined, `git fixture could not run: ${head.error?.message}`);
    assert.equal(head.status, 0, `git fixture HEAD failed: ${head.stderr}`);
    const sha = (head.stdout || '').trim();
    assert.match(sha, /^[0-9a-f]{40}$/, `git fixture must record a real commit, got "${sha}"`);
    return sha;
}

function runGuard(scenario, target) {
    const directory = mkdtempSync(join(tmpdir(), 'codenavi-backup-guard-'));
    const outRoot = mkdtempSync(join(tmpdir(), 'codenavi-backup-out-'));
    const scripts = join(directory, 'infra/scripts');
    const bin = join(directory, 'bin');
    const log = join(directory, 'calls.jsonl');
    try {
        mkdirSync(join(scripts, 'ops'), { recursive: true });
        mkdirSync(join(scripts, 'local'), { recursive: true });
        mkdirSync(join(directory, 'infra/docker'), { recursive: true });
        mkdirSync(bin);
        for (const relative of ['ops/backup.sh', 'local/compose.sh']) {
            writeFileSync(join(scripts, relative), readFileSync(resolve(__dirname, '../../infra/scripts', relative)), { mode: 0o700 });
        }
        writeFileSync(join(directory, 'infra/docker/images.lock.json'), '{"images":{}}\n');
        writeFileSync(join(directory, '.env'), 'COMPOSE_PROJECT_NAME=backup-guard-fixture\n', { mode: 0o600 });
        // Committed provenance so `git rev-parse HEAD` inside the fixture is real, not faked.
        const head = gitFixture(directory);
        const config = join(directory, 'compose.json');
        writeFileSync(config, JSON.stringify({ services: { postgres: { volumes: [] } } }), { mode: 0o600 });
        writeFileSync(join(bin, 'docker'), dockerDouble, { mode: 0o700 });
        writeFileSync(join(bin, 'tar'), tarDouble, { mode: 0o700 });

        const backup = join(outRoot, 'backup');
        let argument;
        const kind = typeof target === 'function' ? target({ directory, outRoot, backup }) : target;
        if (kind === 'external' || kind === undefined) argument = toBashPath(backup);
        else if (kind === 'relative') argument = 'backup';
        else if (kind === 'existing') {
            mkdirSync(backup);
            argument = toBashPath(backup);
        } else argument = kind;

        const result = spawnSync(bashBin, [toBashPath(join(scripts, 'ops/backup.sh')), argument], {
            cwd: directory,
            encoding: 'utf8',
            timeout: 20000,
            env: { ...process.env, PATH: bin + delimiter + process.env.PATH, GUARD_CASE: scenario, GUARD_LOG: log, GUARD_CONFIG: config },
        });
        const calls = existsSync(log)
            ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line))
            : [];
        const verbs = calls
            .filter((call) => call.program === 'docker')
            .map((call) => {
                const index = call.args.findIndex((arg) => ['config', 'ps', 'stop', 'exec', 'run', 'up'].includes(arg));
                return call.args.slice(index);
            });
        const artifacts = ['postgres.dump', 'postgres.dump.sha256', 'counts.json', 'source-commit.txt', 'images.lock.json', 'SHA256SUMS'];
        const files = {};
        for (const name of artifacts) {
            const file = join(backup, name);
            files[name] = existsSync(file) ? readFileSync(file) : null;
        }
        return {
            result,
            head,
            calls,
            verbs,
            backup,
            published: existsSync(backup) ? readdirSync(backup).sort() : [],
            files,
        };
    } finally {
        rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
        rmSync(outRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
}

test('backup refuses a relative backup directory without contacting Docker', () => {
    const { result, calls } = runGuard('ok', 'relative');
    assert.equal(result.error, undefined);
    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stderr, /absolute/);
    assert.deepEqual(calls, [], 'no Docker call may happen before the path guards pass');
});

test('backup refuses parent-directory traversal and a directory inside the repository', () => {
    const traversal = runGuard('ok', ({ outRoot }) => `${toBashPath(outRoot)}/nested/../../../escape`);
    assert.equal(traversal.result.status, 2, traversal.result.stderr);
    assert.match(traversal.result.stderr, /traversal/);
    assert.deepEqual(traversal.calls, []);

    const insideRepo = runGuard('ok', ({ directory }) => toBashPath(join(directory, 'backup')));
    assert.equal(insideRepo.result.status, 2, insideRepo.result.stderr);
    assert.match(insideRepo.result.stderr, /outside the repository/);
    assert.deepEqual(insideRepo.calls, []);
    assert.deepEqual(insideRepo.published, []);
});

test('backup refuses an existing backup directory and publishes nothing', () => {
    const { result, calls, published } = runGuard('ok', 'existing');
    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stderr, /already exists|new absolute/i);
    assert.deepEqual(calls, []);
    assert.deepEqual(published, []);
});

test('backup refuses when the postgres service is not running and publishes nothing', () => {
    const { result, verbs, published } = runGuard('postgres-missing');
    assert.equal(result.error, undefined);
    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stderr, /postgres/);
    assert.deepEqual(verbs.map((call) => call[0]), ['ps']);
    assert.equal(published.length, 0);
});

test('backup publishes no artifact when pg_dump fails', () => {
    const { result, verbs, published } = runGuard('dump-fails');
    assert.equal(result.error, undefined);
    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stderr, /pg_dump/);
    assert.deepEqual(verbs.map((call) => call[0]), ['ps', 'exec']);
    assert.equal(verbs.at(-1)[3], 'pg_dump');
    assert.equal(published.length, 0, `no artifact may survive a failed dump, saw ${published.join(', ')}`);
});

test('backup delegates to PostgreSQL 17 pg_dump and publishes a checksummed manifest', () => {
    const { result, verbs, calls, published, files, head } = runGuard('ok');
    assert.equal(result.error, undefined);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(
        published,
        ['SHA256SUMS', 'counts.json', 'images.lock.json', 'postgres.dump', 'postgres.dump.sha256', 'source-commit.txt'],
    );

    const dumpCall = verbs.find((call) => call[3] === 'pg_dump');
    assert.deepEqual(dumpCall.slice(0, 4), ['exec', '-T', 'postgres', 'pg_dump']);
    assert.ok(dumpCall.includes('-Fc'), 'the dump must be PostgreSQL custom format');
    assert.ok(dumpCall.includes('--no-owner') && dumpCall.includes('--no-acl'), 'dump must not record ownership');
    assert.equal(verbs.some((call) => call[3] === 'psql'), true, 'row/schema counts must come from psql');

    const forbidden = calls.filter((call) => call.args.some((arg) => /mongo|mongodump|mongorestore/i.test(arg)));
    assert.deepEqual(forbidden, [], 'the legacy Mongo lane must never be called');
    assert.equal(calls.some((call) => call.program === 'tar'), false, 'no filesystem/secrets archive may be taken');
    assert.equal(verbs.some((call) => ['stop', 'start', 'restart', 'run'].includes(call[0])), false);
    assert.equal(calls.every((call) => call.program === 'docker' && call.args[0] === 'compose'), true);

    const dump = files['postgres.dump'];
    assert.ok(dump && dump.length > 0, 'dump must not be empty');
    const digest = createHash('sha256').update(dump).digest('hex');
    // Git-bash sha256sum marks binary mode with a leading '*'; accept both output forms.
    const normalizeSums = (text) => text.replace(/([0-9a-f]{64}) \*([^\s]+)/g, '$1  $2');
    const sums = normalizeSums(files.SHA256SUMS.toString('utf8'));
    for (const artifact of ['postgres.dump', 'postgres.dump.sha256', 'counts.json', 'source-commit.txt', 'images.lock.json']) {
        assert.match(
            sums,
            new RegExp(`^[0-9a-f]{64}  ${artifact.replaceAll('.', '\\.')}$`, 'm'),
            `SHA256SUMS must cover ${artifact}`,
        );
    }
    assert.match(sums, new RegExp(`^${digest}  postgres\\.dump$`, 'm'), 'SHA256SUMS must carry the real dump digest');
    assert.equal(
        normalizeSums(files['postgres.dump.sha256'].toString('utf8').trim()),
        `${digest}  postgres.dump`,
        'the .sha256 sidecar keeps pg-restore.sh reusable',
    );
    assert.equal(files['source-commit.txt'].toString('utf8').trim(), head, 'source-commit.txt must record HEAD');
    assert.equal(files['images.lock.json'].toString('utf8'), '{"images":{}}\n', 'images.lock.json must be copied');
    const counts = JSON.parse(files['counts.json'].toString('utf8'));
    assert.equal(counts.database, 'codenavi');
    assert.equal(counts.tables, 43);
});
