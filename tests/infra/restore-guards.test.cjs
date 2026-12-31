'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
    mkdtempSync,
    mkdirSync,
    writeFileSync,
    readFileSync,
    rmSync,
    existsSync,
    appendFileSync,
} = require('node:fs');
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

const repoRoot = resolve(__dirname, '../..');
const restoreScript = join(repoRoot, 'infra/scripts/ops/restore.sh');

// The restore lane refuses a backup whose source-commit.txt is not the current
// checkout revision, so the fixtures record the real repository HEAD and the
// `git` double in the fixture answers with that same revision.
const checkoutHead = (() => {
    const head = spawnSync(bashBin, ['-c', 'git rev-parse HEAD'], { cwd: repoRoot, encoding: 'utf8' });
    const value = (head.stdout || '').trim();
    assert.match(value, /^[0-9a-f]{40}$/, `cannot read the repository HEAD: ${head.stderr || head.error}`);
    return value;
})();

const PROJECT = 'codenavi-restore-fixture';
const PROJECT_FILTER = `label=com.docker.compose.project=${PROJECT}`;
const COUNTS = { database: 'codenavi', schemas: 3, tables: 12, liveTuplesApproximate: 0, bytes: 8192 };
// Records are terminated with RS and fields separated with US so a single call
// can be reconstructed exactly, including the multi-line counts SQL argument.
const RS = '\x1e';
const US = '\x1f';

// Every docker invocation is appended to $GUARD_LOG before the double decides
// what to answer, so a refused run still shows exactly which calls it made.
const dockerDouble = String.raw`#!/bin/sh
line="docker"
for a in "$@"; do line="$line$(printf '\037')$a"; done
printf '%s\036' "$line" >> "$GUARD_LOG"
verb="$1"
shift
case "$verb" in
  ps)
    case "$GUARD_CASE" in
      failed-container-inventory) exit 9 ;;
      existing-target) printf 'existing-container-id\n'; exit 0 ;;
    esac
    exit 0
    ;;
  volume)
    case "$GUARD_CASE" in
      failed-volume-inventory) exit 9 ;;
      existing-volume) printf 'existing-volume-name\n'; exit 0 ;;
    esac
    exit 0
    ;;
  container)
    case "$GUARD_CASE" in
      missing-restore-container) exit 1 ;;
    esac
    exit 0
    ;;
  compose)
    sub=""
    for a in "$@"; do
      case "$a" in up|exec|ps) sub="$a"; break ;; esac
    done
    if [ "$sub" = up ] && [ "$GUARD_CASE" = postgres-unhealthy ]; then
      printf 'postgres did not become healthy\n' >&2
      exit 1
    fi
    if [ "$sub" = ps ]; then
      if [ "$GUARD_CASE" = missing-restore-container ]; then exit 0; fi
      printf '%s-postgres-1\n' "$GUARD_PROJECT"
      exit 0
    fi
    if [ "$sub" = exec ]; then
      cat "$GUARD_COUNTS"
      exit 0
    fi
    exit 0
    ;;
esac
exit 88
`;

const pgRestoreDouble = String.raw`#!/bin/sh
line="pg-restore"
for a in "$@"; do line="$line$(printf '\037')$a"; done
printf '%s\036' "$line" >> "$GUARD_LOG"
exit "$GUARD_PGRESTORE_EXIT"
`;

const gitDouble = String.raw`#!/bin/sh
if [ "$1" = rev-parse ]; then printf '%s\n' "$GUARD_SOURCE_COMMIT"; exit 0; fi
exit 88
`;

/**
 * Stages a throwaway restore tree:
 *   <root>/infra/scripts/ops/restore.sh     copy of the script under test (root = <root>)
 *   <root>/infra/scripts/ops/pg-restore.sh  logging double for the delegated restore step
 *   <root>/infra/docker/compose.yaml        placeholder compose file for --env-file/-f argv
 *   <root>/.env                             throwaway env file inside the temp fixture only
 *   <backup>/postgres.dump, counts.json, source-commit.txt, SHA256SUMS
 * The backup directory lives outside the fixture repository, as the script demands.
 */
function stageFixture({ manifestCommit = checkoutHead, pgRestoreExit = 0 } = {}) {
    const dir = mkdtempSync(join(tmpdir(), 'codenavi-restore-root-'));
    const backup = mkdtempSync(join(tmpdir(), 'codenavi-restore-backup-'));
    const bin = join(dir, 'bin');
    const ops = join(dir, 'infra/scripts/ops');
    const log = join(dir, 'calls.log');
    const fixture = {
        dir,
        backup,
        bin,
        log,
        pgRestoreExit,
        cleanup() {
            removeDir(dir);
            removeDir(backup);
        },
    };
    assert.ok(
        !toBashPath(backup).startsWith(`${toBashPath(dir)}/`),
        `fixture backup must live outside the fixture repository: ${backup}`,
    );
    mkdirSync(ops, { recursive: true });
    mkdirSync(join(dir, 'infra/docker'), { recursive: true });
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(ops, 'restore.sh'), readFileSync(restoreScript), { mode: 0o755 });
    writeFileSync(join(ops, 'pg-restore.sh'), pgRestoreDouble, { mode: 0o755 });
    writeFileSync(join(dir, 'infra/docker/compose.yaml'), 'services: {}\n');
    writeFileSync(join(dir, '.env'), `CODENAVI_HTTP_PORT=18080\nCOMPOSE_PROJECT_NAME=${PROJECT}\n`);
    writeFileSync(join(bin, 'docker'), dockerDouble, { mode: 0o755 });
    writeFileSync(join(bin, 'git'), gitDouble, { mode: 0o755 });
    mkdirSync(backup, { recursive: true });
    writeFileSync(join(backup, 'postgres.dump'), 'PGDMP-fixture-placeholder-not-a-real-archive\n');
    writeFileSync(join(backup, 'counts.json'), `${JSON.stringify(COUNTS)}\n`);
    writeFileSync(join(backup, 'source-commit.txt'), `${manifestCommit}\n`);
    return fixture;
}

/** Generates the manifest with the real sha256sum so --check --strict stays meaningful. */
function writeManifest(backup) {
    const result = spawnSync(
        bashBin,
        ['-c', 'sha256sum postgres.dump counts.json source-commit.txt > SHA256SUMS'],
        { cwd: backup, encoding: 'utf8' },
    );
    assert.equal(result.status, 0, `cannot generate SHA256SUMS: ${result.stdout || ''}${result.stderr || ''}`);
}

function runRestore(fixture, { scenario = 'ok', backupArg, port = '18081', envFile } = {}) {
    const env = {
        ...process.env,
        PATH: fixture.bin + delimiter + process.env.PATH,
        GUARD_LOG: toBashPath(fixture.log),
        GUARD_COUNTS: toBashPath(join(fixture.backup, 'counts.json')),
        GUARD_SOURCE_COMMIT: checkoutHead,
        GUARD_PROJECT: PROJECT,
        GUARD_CASE: scenario,
        GUARD_PGRESTORE_EXIT: String(fixture.pgRestoreExit),
    };
    // The script reads PG_SERVICE/PG_USER/PG_DATABASE unless they are overridden;
    // drop any inherited value so the defaults the argv assertions pin stay visible.
    for (const name of ['PG_SERVICE', 'PG_USER', 'PG_DATABASE', 'RESTORE_ENV_FILE']) delete env[name];
    if (envFile !== undefined) env.RESTORE_ENV_FILE = envFile;
    return spawnSync(
        bashBin,
        [
            '-c',
            'export PATH="$1:$PATH"; shift; exec bash "$@"',
            'bash',
            toBashPath(fixture.bin),
            toBashPath(join(fixture.dir, 'infra/scripts/ops/restore.sh')),
            toBashPath(backupArg === undefined ? fixture.backup : backupArg),
            PROJECT,
            port,
        ],
        { encoding: 'utf8', timeout: 30000, env },
    );
}

/** Returns one array of argv per recorded call, in the order the script made them. */
function recordedCalls(logPath) {
    if (!existsSync(logPath)) return [];
    return readFileSync(logPath, 'utf8')
        .split(RS)
        .filter((record) => record.length > 0)
        .map((record) => record.split(US));
}

/** The counts SQL is a multi-line heredoc; keep it opaque but still assert it ran. */
function normalized(calls) {
    return calls.map((argv) =>
        argv.map((arg) => (arg.includes('json_build_object(') ? '<COUNTS_SQL>' : arg)),
    );
}

function composePrefix(fixture, envFile = '.env') {
    return [
        'compose',
        '--env-file',
        envFile,
        '-f',
        toBashPath(join(fixture.dir, 'infra/docker/compose.yaml')),
        '--project-name',
        PROJECT,
    ];
}

function psContainerCall(fixture, envFile = '.env') {
    return ['docker', ...composePrefix(fixture, envFile), 'ps', '-q', 'postgres'];
}

const PS_CALL = ['docker', 'ps', '-aq', '--filter', PROJECT_FILTER];
const VOLUME_CALL = ['docker', 'volume', 'ls', '-q', '--filter', PROJECT_FILTER];

const beforeDockerCases = [
    {
        name: 'a relative backup directory',
        prepare: () => {},
        backupArg: () => 'backup-input',
        reason: /absolute backup directory/i,
    },
    {
        name: 'a backup directory inside the repository',
        prepare: ({ dir }) => mkdirSync(join(dir, 'backup-inside'), { recursive: true }),
        backupArg: ({ dir }) => toBashPath(join(dir, 'backup-inside')),
        reason: /outside the repository/i,
    },
    {
        name: 'a missing SHA256SUMS manifest',
        prepare: ({ backup }) => rmSync(join(backup, 'SHA256SUMS'), { force: true }),
        reason: /SHA256SUMS/,
    },
    {
        name: 'a missing postgres.dump',
        prepare: ({ backup }) => {
            writeManifest(backup);
            rmSync(join(backup, 'postgres.dump'));
        },
        reason: /postgres\.dump not found/i,
    },
    {
        name: 'a missing source-commit.txt',
        prepare: ({ backup }) => {
            writeManifest(backup);
            rmSync(join(backup, 'source-commit.txt'));
        },
        reason: /source-commit\.txt not found/i,
    },
];

for (const scenario of beforeDockerCases) {
    test(`restore refuses ${scenario.name} without calling docker`, () => {
        const fixture = stageFixture();
        try {
            scenario.prepare(fixture);
            const result = runRestore(fixture, {
                backupArg: scenario.backupArg ? scenario.backupArg(fixture) : undefined,
            });
            assert.equal(result.status, 2, `${result.stdout}\n${result.stderr}`);
            assert.match(`${result.stderr}`, scenario.reason);
            assert.deepEqual(recordedCalls(fixture.log), [], 'no docker call may happen before the path/manifest guards pass');
            assert.equal(existsSync(join(fixture.dir, '.codenavi')), false, 'no restore state may be created');
        } finally {
            fixture.cleanup();
        }
    });
}

const inventoryCases = [
    {
        name: 'a failed container inventory',
        scenario: 'failed-container-inventory',
        expected: () => [PS_CALL],
        reason: /Cannot inspect restore containers/i,
    },
    {
        name: 'an existing restore project',
        scenario: 'existing-target',
        expected: () => [PS_CALL],
        reason: /already exists/i,
    },
    {
        name: 'a failed volume inventory',
        scenario: 'failed-volume-inventory',
        expected: () => [PS_CALL, VOLUME_CALL],
        reason: /Cannot inspect restore volumes/i,
    },
    {
        name: 'existing restore volumes',
        scenario: 'existing-volume',
        expected: () => [PS_CALL, VOLUME_CALL],
        reason: /Restore volumes already exist/i,
    },
];

for (const scenario of inventoryCases) {
    test(`restore refuses ${scenario.name} before any mutation`, () => {
        const fixture = stageFixture();
        try {
            writeManifest(fixture.backup);
            const result = runRestore(fixture, { scenario: scenario.scenario });
            assert.equal(result.status, 2, `${result.stdout}\n${result.stderr}`);
            assert.match(`${result.stderr}`, scenario.reason);
            assert.deepEqual(recordedCalls(fixture.log), scenario.expected(), JSON.stringify(recordedCalls(fixture.log)));
            assert.equal(existsSync(join(fixture.dir, '.codenavi')), false, 'no restore state may be created');
        } finally {
            fixture.cleanup();
        }
    });
}

test('restore refuses a checksum mismatch after the inventory guards', () => {
    const fixture = stageFixture();
    try {
        // The checksum verification runs after the docker inventory guards and
        // before the restore state directory: tampering must still stop the lane.
        writeManifest(fixture.backup);
        appendFileSync(join(fixture.backup, 'postgres.dump'), 'tampered-after-manifest\n');
        const result = runRestore(fixture);
        assert.equal(result.status, 2, `${result.stdout}\n${result.stderr}`);
        assert.match(result.stderr, /checksum verification failed/i);
        assert.deepEqual(recordedCalls(fixture.log), [PS_CALL, VOLUME_CALL]);
        assert.equal(existsSync(join(fixture.dir, '.codenavi')), false);
    } finally {
        fixture.cleanup();
    }
});

test('restore refuses a manifest built from another checkout revision', () => {
    const fixture = stageFixture({ manifestCommit: 'b'.repeat(40) });
    try {
        writeManifest(fixture.backup);
        const result = runRestore(fixture);
        assert.equal(result.status, 2, `${result.stdout}\n${result.stderr}`);
        assert.match(result.stderr, /exact backup source revision/i);
        // The revision guard sits after the inventory guards and before the state dir.
        assert.deepEqual(recordedCalls(fixture.log), [PS_CALL, VOLUME_CALL]);
        assert.equal(existsSync(join(fixture.dir, '.codenavi')), false);
    } finally {
        fixture.cleanup();
    }
});

test('restore aborts when the isolated postgres service never becomes healthy', () => {
    const fixture = stageFixture();
    try {
        writeManifest(fixture.backup);
        const result = runRestore(fixture, { scenario: 'postgres-unhealthy' });
        assert.equal(result.status, 2, `${result.stdout}\n${result.stderr}`);
        assert.match(result.stderr, /did not become healthy/i);
        assert.deepEqual(recordedCalls(fixture.log), [
            PS_CALL,
            VOLUME_CALL,
            ['docker', ...composePrefix(fixture), 'up', '-d', '--wait', 'postgres'],
        ]);
    } finally {
        fixture.cleanup();
    }
});

test('restore aborts when the restore container is missing after compose up', () => {
    const fixture = stageFixture();
    try {
        writeManifest(fixture.backup);
        const result = runRestore(fixture, { scenario: 'missing-restore-container' });
        assert.equal(result.status, 2, `${result.stdout}\n${result.stderr}`);
        assert.match(result.stderr, /not found/i);
        assert.deepEqual(recordedCalls(fixture.log), [
            PS_CALL,
            VOLUME_CALL,
            ['docker', ...composePrefix(fixture), 'up', '-d', '--wait', 'postgres'],
            psContainerCall(fixture),
        ]);
    } finally {
        fixture.cleanup();
    }
});

test('restore aborts when pg-restore.sh fails and never reads operational counts', () => {
    const fixture = stageFixture({ pgRestoreExit: 3 });
    try {
        writeManifest(fixture.backup);
        const result = runRestore(fixture);
        assert.equal(result.status, 2, `${result.stdout}\n${result.stderr}`);
        assert.match(result.stderr, /pg-restore\.sh failed/i);
        assert.deepEqual(recordedCalls(fixture.log), [
            PS_CALL,
            VOLUME_CALL,
            ['docker', ...composePrefix(fixture), 'up', '-d', '--wait', 'postgres'],
            psContainerCall(fixture),
            ['docker', 'container', 'inspect', `${PROJECT}-postgres-1`],
            [
                'pg-restore',
                `${PROJECT}-postgres-1`,
                'codenavi',
                'codenavi_migrator',
                toBashPath(join(fixture.backup, 'postgres.dump')),
            ],
        ]);
        assert.equal(existsSync(join(fixture.dir, '.codenavi/restore', PROJECT, 'restored-counts.json')), false);
    } finally {
        fixture.cleanup();
    }
});

test('restore runs the recorded PostgreSQL 17 sequence and stops before HTTP acceptance', () => {
    const fixture = stageFixture();
    try {
        writeManifest(fixture.backup);
        const result = runRestore(fixture);
        assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
        const expected = [
            PS_CALL,
            VOLUME_CALL,
            ['docker', ...composePrefix(fixture), 'up', '-d', '--wait', 'postgres'],
            psContainerCall(fixture),
            ['docker', 'container', 'inspect', `${PROJECT}-postgres-1`],
            [
                'pg-restore',
                `${PROJECT}-postgres-1`,
                'codenavi',
                'codenavi_migrator',
                toBashPath(join(fixture.backup, 'postgres.dump')),
            ],
            [
                'docker',
                ...composePrefix(fixture),
                'exec',
                '-T',
                'postgres',
                'psql',
                '-U',
                'codenavi_migrator',
                '-d',
                'codenavi',
                '-v',
                'ON_ERROR_STOP=1',
                '-Atc',
                '<COUNTS_SQL>',
            ],
            ['docker', ...composePrefix(fixture), 'up', '-d', '--wait', 'spring-server', 'gateway'],
        ];
        const calls = recordedCalls(fixture.log);
        assert.deepEqual(normalized(calls), expected, JSON.stringify(calls, null, 2));
        // The delegated restore must have been the shared pg-restore.sh, with the dump.
        assert.equal(calls.length, expected.length);
        assert.ok(
            calls[6][calls[6].indexOf('-Atc') + 1].includes('pg_database_size(current_database())'),
            'the counts query must be the one backup.sh uses',
        );
        const restoredCounts = readFileSync(
            join(fixture.dir, '.codenavi/restore', PROJECT, 'restored-counts.json'),
            'utf8',
        );
        assert.deepEqual(JSON.parse(restoredCounts), COUNTS);
        assert.match(result.stdout, /HTTP acceptance is NOT_RUN/i);
    } finally {
        fixture.cleanup();
    }
});

test('restore honors an isolated RESTORE_ENV_FILE without touching the default .env', () => {
    const fixture = stageFixture();
    try {
        writeManifest(fixture.backup);
        const isolated = 'restore-isolated.env';
        writeFileSync(join(fixture.dir, isolated), 'COMPOSE_PROJECT_NAME=codenavi-restore-fixture\n');
        const result = runRestore(fixture, { envFile: isolated });
        assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
        const calls = recordedCalls(fixture.log);
        const composeCalls = calls.filter((call) => call[0] === 'compose' || (call[0] === 'docker' && call[1] === 'compose'));
        assert.ok(composeCalls.length >= 4);
        for (const call of composeCalls) {
            const args = call[0] === 'docker' ? call.slice(1) : call;
            const envIndex = args.indexOf('--env-file');
            assert.notEqual(envIndex, -1, 'every compose call must pass --env-file');
            assert.equal(args[envIndex + 1], isolated, 'RESTORE_ENV_FILE must be used');
            assert.ok(!args.includes('.env'), 'default .env must not be used when RESTORE_ENV_FILE is set');
        }
        assert.match(readFileSync(join(fixture.dir, '.env'), 'utf8'), /CODENAVI_HTTP_PORT=18080/);
    } finally {
        fixture.cleanup();
    }
});
