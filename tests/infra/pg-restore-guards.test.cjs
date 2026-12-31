'use strict';
/**
 * A29 regression: infra/scripts/ops/pg-restore.sh must refuse an empty restore.
 *
 * The script verified platform.immutable_unaccent / flyway_schema_history / user
 * schemas by printing counts and then exiting 0 regardless of their value, so a
 * restore of a truncated or wrong dump reported success. Every case below runs the
 * real script against a `docker` double, so the assertion is on the exit code and the
 * observable docker argv, not on a mock of the script's own logic.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const {
    existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, chmodSync,
} = require('node:fs');
const { tmpdir } = require('node:os');
const { delimiter, dirname, join, resolve } = require('node:path');
const { spawnSync } = require('node:child_process');

function resolveBash() {
    if (process.platform !== 'win32') return 'bash';
    const candidates = [
        process.env.ProgramFiles && join(process.env.ProgramFiles, 'Git', 'bin', 'bash.exe'),
        process.env['ProgramFiles(x86)'] && join(process.env['ProgramFiles(x86)'], 'Git', 'bin', 'bash.exe'),
        process.env.LocalAppData && join(process.env.LocalAppData, 'Programs', 'Git', 'bin', 'bash.exe'),
    ];
    // `usr/bin/bash.exe` is not the supported entry point: it starts without the
    // MSYS mount table, so POSIX paths such as /d/<repo> cannot resolve.
    const usable = (path) => /[\\/]bin[\\/]bash\.exe$/i.test(path) && !/[\\/]usr[\\/]bin[\\/]bash\.exe$/i.test(path);
    for (const entry of (process.env.PATH || '').split(delimiter).filter(Boolean)) {
        const bashExe = join(entry, 'bash.exe');
        if (existsSync(bashExe) && usable(bashExe)) candidates.unshift(bashExe);
        if (existsSync(join(entry, 'git.exe'))) {
            const sibling = join(dirname(entry), 'bin', 'bash.exe');
            if (existsSync(sibling) && usable(sibling)) candidates.push(sibling);
        }
    }
    return candidates.find((candidate) => candidate && existsSync(candidate)) || 'bash';
}

const bashBin = resolveBash();
const repoRoot = resolve(__dirname, '../..');
const script = join(repoRoot, 'infra/scripts/ops/pg-restore.sh');
const toBashPath = (path) => (process.platform === 'win32'
    ? path.replace(/^([A-Za-z]):/, (_, drive) => `/${drive.toLowerCase()}`).replaceAll('\\', '/')
    : path);

const DUMP_BYTES = 'PGDMP synthetic custom-format dump for pg-restore guards\n';
const RS = '\x1e';
const US = '\x1f';

// Logs every docker argv, then answers pg_restore with 0 and the verification psql
// with the counts stored in $GUARD_COUNTS.
const dockerDouble = String.raw`#!/bin/sh
line="docker"
for a in "$@"; do line="$line$(printf '\037')$a"; done
printf '%s\036' "$line" >> "$GUARD_LOG"
verb="$1"
shift
case "$verb" in
  exec)
    last=""
    for a in "$@"; do last="$a"; done
    case "$last" in
      *immutable_unaccent*) cat "$GUARD_COUNTS"; exit 0 ;;
    esac
    exit 0
    ;;
  version) exit 0 ;;
esac
exit 0
`;

function calls(logPath) {
    if (!existsSync(logPath)) return [];
    return readFileSync(logPath, 'utf8').split(RS).filter(Boolean).map((line) => {
        const parts = line.split(US);
        return { bin: parts[0], verb: parts[1], args: parts.slice(2) };
    });
}

function stage(t, counts) {
    const root = mkdtempSync(join(tmpdir(), 'codenavi-pg-restore-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const backup = join(root, 'backup');
    const bin = join(root, 'bin');
    mkdirSync(backup, { recursive: true });
    mkdirSync(bin, { recursive: true });
    const dump = join(backup, 'postgres.dump');
    writeFileSync(dump, DUMP_BYTES);
    const digest = createHash('sha256').update(DUMP_BYTES).digest('hex');
    writeFileSync(`${dump}.sha256`, `${digest}  postgres.dump\n`);
    writeFileSync(join(root, 'counts.txt'), counts);
    const dockerPath = join(bin, 'docker');
    writeFileSync(dockerPath, dockerDouble);
    chmodSync(dockerPath, 0o755);
    const log = join(root, 'docker.log');
    return {
        root,
        dump,
        bin,
        log,
        env: {
            PATH: `${toBashPath(bin)}:${(process.env.PATH || '').split(delimiter).filter(Boolean).map(toBashPath).join(':')}`,
            GUARD_LOG: toBashPath(log),
            GUARD_COUNTS: toBashPath(join(root, 'counts.txt')),
        },
    };
}

function run(staged, { database = 'codenavi', user = 'codenavi_app' } = {}) {
    const env = { ...process.env, ...staged.env };
    for (const name of ['PG_CONTAINER', 'PG_DATABASE', 'PG_USER', 'DUMP_FILE']) delete env[name];
    return spawnSync(bashBin, [
        toBashPath(script),
        'codenavi-restore-fixture-postgres-1',
        database,
        user,
        toBashPath(staged.dump),
    ], {
        env,
        encoding: 'utf8',
        timeout: 30000,
    });
}

const HEALTHY_COUNTS = 'immutable_unaccent=1\nflyway_tables=1\nuser_schemas=6\n';

test('a fully restored snapshot still reports success', (t) => {
    const staged = stage(t, HEALTHY_COUNTS);
    const result = run(staged);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Restore and verification completed for database: codenavi/);
    const psql = calls(staged.log).filter((call) => call.verb === 'exec');
    assert.ok(psql.length >= 3, 'checksum, drop/create and verification ran through docker');
});

for (const [label, counts] of [
    ['an empty database', 'immutable_unaccent=0\nflyway_tables=0\nuser_schemas=0\n'],
    ['a database without the immutable_unaccent function', 'immutable_unaccent=0\nflyway_tables=1\nuser_schemas=6\n'],
    ['a database without Flyway history', 'immutable_unaccent=1\nflyway_tables=0\nuser_schemas=6\n'],
    ['a database without user schemas', 'immutable_unaccent=1\nflyway_tables=1\nuser_schemas=0\n'],
    ['a verification query that returned nothing', ''],
]) {
    test(`${label} exits 2 and never claims the restore completed`, (t) => {
        const staged = stage(t, counts);
        const result = run(staged);
        assert.equal(result.status, 2, `expected refusal, got stdout:\n${result.stdout}\nstderr:\n${result.stderr}`);
        assert.match(result.stderr, /Restore verification failed:/);
        assert.doesNotMatch(result.stdout, /Restore and verification completed/);
    });
}

test('non-identifier database and role names are refused before any docker call', (t) => {
    for (const [label, options] of [
        ['database', { database: 'codenavi"; DROP DATABASE codenavi; --' }],
        ['database', { database: 'codenavi-app' }],
        ['database', { database: '9codenavi' }],
        ['user', { user: 'codenavi_app OR TRUE' }],
        ['user', { user: 'app;select' }],
    ]) {
        const staged = stage(t, HEALTHY_COUNTS);
        const result = run(staged, options);
        assert.equal(result.status, 2, `${label} ${JSON.stringify(options[label])} must be refused`);
        assert.match(result.stderr, new RegExp(`Invalid PG_${label.toUpperCase()}`));
        assert.deepEqual(calls(staged.log), [], `no docker call may happen for an invalid ${label}`);
    }
});

test('a missing checksum manifest is refused before any docker call', (t) => {
    const staged = stage(t, HEALTHY_COUNTS);
    rmSync(`${staged.dump}.sha256`);
    const result = run(staged);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /Checksum manifest not found/);
    assert.deepEqual(calls(staged.log), []);
});

test('post-restore grants replay every V0026/V0029 statement so a --no-acl restore cannot drift', () => {
    const migrations = [
        'apps/server/app/src/main/resources/db/migration/V0026__least_privilege_app_role_grants.sql',
        'apps/server/app/src/main/resources/db/migration/V0029__submission_flow_enqueue_grants.sql',
    ];
    const replay = readFileSync(join(repoRoot, 'infra/scripts/ops/post-restore-grants.sql'), 'utf8');
    const statements = (text) => text
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line.length > 0 && !line.startsWith('--'));
    const replaySet = new Set(statements(replay));
    const missing = migrations.flatMap((rel) => {
        const lines = statements(readFileSync(join(repoRoot, rel), 'utf8'));
        return lines.filter((line) => !replaySet.has(line)).map((line) => `${rel}: ${line}`);
    });
    // V0028's role-scoped timeout must also survive a restore (pg_dump does not carry role settings).
    if (!replaySet.has("ALTER ROLE codenavi_app SET statement_timeout = '5s';")) {
        missing.push('V0028__outbox_dispatch_lease_columns.sql: ALTER ROLE codenavi_app SET statement_timeout');
    }
    assert.deepEqual(missing, [], `migration statements missing from post-restore-grants.sql:\n${missing.join('\n')}`);
});
