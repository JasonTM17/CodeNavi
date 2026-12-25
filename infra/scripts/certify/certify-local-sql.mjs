#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { existsSync, statSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import {
    buildComposeEnvironment,
    CERTIFICATE_FRAGMENT_NAME,
    readCertificateFragment,
    writeCertificateFragment,
} from '../lib/local-env.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const composeFile = resolve(root, 'infra/docker/compose.yaml');
const envPath = resolve(root, '.env');
const certDir = resolve(root, '.codenavi/certificates');
const fragmentPath = resolve(certDir, CERTIFICATE_FRAGMENT_NAME);
const containerRoot = '/work';
const evidenceHostPath = resolve(certDir, 'sql-evidence.json');
const contentEvidenceHostPath = resolve(certDir, 'sql-content-evidence.json');

if (!existsSync(envPath)) {
    console.error('Run node infra/scripts/local/prepare-local.mjs first.');
    process.exit(2);
}
if (process.platform === 'win32') {
    console.error('BLOCKED: SQL bind-mount certification requires a Linux host path shared with the Docker daemon; named-volume migration is out of scope.');
    process.exit(2);
}

const dockerPath = (path) => path.split(String.fromCharCode(92)).join('/');
const run = (args, options = {}) => {
    const result = spawnSync(args[0], args.slice(1), {
        cwd: root,
        encoding: 'utf8',
        stdio: options.inherit ? 'inherit' : 'pipe',
        env: options.env || process.env,
    });
    if (result.status !== 0) {
        if (!options.inherit) {
            process.stderr.write(result.stderr || '');
            process.stdout.write(result.stdout || '');
        }
        throw new Error(`Command failed: ${args[0]} ${args.slice(1).join(' ')}`);
    }
    return (result.stdout || '').trim();
};
const runAsync = (args, label) => new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(args[0], args.slice(1), { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('error', rejectPromise);
    child.on('close', (status) => {
        if (status === 0) {
            console.log(`${label}: pass`);
            resolvePromise();
        } else {
            process.stdout.write(stdout);
            process.stderr.write(stderr);
            rejectPromise(new Error(`${label} failed with exit ${status}`));
        }
    });
});
const git = (args) => run(['git', ...args]);
const envValue = (text, key) => new RegExp(`^${key}=(.*)$`, 'm').exec(text)?.[1]?.trim() || '';

const commit = git(['rev-parse', 'HEAD']);
if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error('Cannot resolve exact source commit');
if (git(['status', '--porcelain']) !== '') {
    console.error('BLOCKED: commit or stash all worktree changes before certifying; evidence must bind a clean exact commit.');
    process.exit(2);
}
await mkdir(certDir, { recursive: true, mode: 0o700 });
let composeEnv = buildComposeEnvironment(process.env, await readCertificateFragment(fragmentPath));

const compose = ['docker', 'compose', '--env-file', envPath, '-f', composeFile, '--profile', 'judge'];
const envText = await readFile(envPath, 'utf8');
const project = envValue(envText, 'COMPOSE_PROJECT_NAME') || 'codenavi';
const uid = envValue(envText, 'CODENAVI_UID') || '1000';
const gid = envValue(envText, 'CODENAVI_GID') || '1000';
const dockerGid = envValue(envText, 'CODENAVI_DOCKER_GID') || '0';
const postgresImage = envValue(envText, 'CODENAVI_POSTGRES_IMAGE');
const mysqlImage = envValue(envText, 'CODENAVI_MYSQL_IMAGE');
const sqlSlotRoot = envValue(envText, 'CODENAVI_SQL_SLOT_ROOT');
if (!postgresImage.includes('@sha256:') || !mysqlImage.includes('@sha256:')) {
    throw new Error('Pinned PostgreSQL/MySQL image digests are required in .env');
}
if (!sqlSlotRoot.startsWith('/') || /[\s,]/.test(sqlSlotRoot) || !existsSync(sqlSlotRoot) || !statSync(sqlSlotRoot).isDirectory()) {
    throw new Error('CODENAVI_SQL_SLOT_ROOT must be an existing absolute Linux directory without whitespace or commas so sibling bind sources match the Docker host');
}
if ((statSync(sqlSlotRoot).mode & 0o077) !== 0) {
    throw new Error('CODENAVI_SQL_SLOT_ROOT must be private to the application owner (mode 700)');
}

for (const image of [postgresImage, mysqlImage]) {
    const present = spawnSync('docker', ['image', 'inspect', image], { stdio: 'ignore' }).status === 0;
    if (!present) run(['docker', 'pull', image], { inherit: true });
}
if (!process.argv.includes('--skip-build')) {
    run([...compose, 'build', 'sql-worker', 'web'], { inherit: true, env: composeEnv });
}

const workerImage = `${project}-sql-worker`;
run(['docker', 'image', 'inspect', workerImage, '--format', '{{.Id}}']);

const files = {
    postgresql: {
        nativeHost: resolve(certDir, 'postgres-native.json'),
        catalogHost: resolve(certDir, 'postgres-catalog.json'),
    },
    mysql: {
        nativeHost: resolve(certDir, 'mysql-native.json'),
        catalogHost: resolve(certDir, 'mysql-catalog.json'),
    },
};
for (const dialect of Object.keys(files)) {
    await rm(files[dialect].nativeHost, { force: true });
    await rm(files[dialect].catalogHost, { force: true });
}
await rm(evidenceHostPath, { force: true });
await rm(contentEvidenceHostPath, { force: true });

const integrationArgs = (dialect, kind) => {
    const hostPath = kind === 'native' ? files[dialect].nativeHost : files[dialect].catalogHost;
    const relative = hostPath.slice(root.length + 1).split(String.fromCharCode(92)).join('/');
    const reportContainerPath = `${containerRoot}/${relative}`;
    return [
        'docker', 'run', '--rm',
        '--user', `${uid}:${gid}`,
        '--group-add', dockerGid,
        '--entrypoint', 'python',
        '--network', `${project}_control`,
        '-v', '/var/run/docker.sock:/var/run/docker.sock',
        '-v', `${dockerPath(sqlSlotRoot)}:${sqlSlotRoot}`,
        '-v', `${dockerPath(root)}:${containerRoot}:ro`,
        '-v', `${dockerPath(certDir)}:${containerRoot}/.codenavi/certificates:rw`,
        '-w', containerRoot,
        '-e', `CODENAVI_POSTGRES_IMAGE=${postgresImage}`,
        '-e', `CODENAVI_MYSQL_IMAGE=${mysqlImage}`,
        '-e', `CODENAVI_SQL_SLOT_ROOT=${sqlSlotRoot}`,
        '-e', `CODENAVI_SOURCE_COMMIT=${commit}`,
        '-e', 'CODENAVI_SQL_CATALOG_WORKERS=4',
        '-e', 'GIT_OPTIONAL_LOCKS=0',
        workerImage,
        '-m', 'codenavi_sql.cli', 'integration',
        '--dialect', dialect,
        ...(kind === 'catalog' ? ['--catalog', `${containerRoot}/content/problems/sql`] : []),
        '--report', reportContainerPath,
        '--source-commit', commit,
        '--evidence-ref', `local-${kind}-${dialect}`,
    ];
};

await Promise.all([
    runAsync(integrationArgs('postgresql', 'native'), 'postgresql native SQL gate'),
    runAsync(integrationArgs('mysql', 'native'), 'mysql native SQL gate'),
]);
await Promise.all([
    runAsync(integrationArgs('postgresql', 'catalog'), 'postgresql SQL catalog gate'),
    runAsync(integrationArgs('mysql', 'catalog'), 'mysql SQL catalog gate'),
]);

run([
    'node', resolve(root, 'infra/scripts/certify/merge-sql-evidence.mjs'),
    files.postgresql.nativeHost,
    files.mysql.nativeHost,
    evidenceHostPath,
], { inherit: true });

const contentReports = {};
for (const dialect of ['postgresql', 'mysql']) {
    const raw = JSON.parse(await readFile(files[dialect].catalogHost, 'utf8'));
    if (
        raw.contractVersion !== 1 ||
        raw.gate !== 'sql-content-native' ||
        raw.passed !== true ||
        raw.sourceCommit !== commit ||
        raw.sourceTreeVerified !== true ||
        raw.dialect !== dialect ||
        raw.status !== 'pass' ||
        !Number.isSafeInteger(raw.parallelism) ||
        raw.parallelism < 1 ||
        raw.parallelism > 4 ||
        !Array.isArray(raw.checks) ||
        raw.checks.length !== 20 ||
        raw.checks.some((check) => check.reference !== 'AC' || !check.mutants?.length || check.mutants.some((v) => v !== 'WA'))
    ) {
        throw new Error(`${dialect} catalog evidence is incomplete`);
    }
    contentReports[dialect] = raw;
}
const contentEvidence = `${JSON.stringify({
    contractVersion: 1,
    gate: 'sql-content-native',
    passed: true,
    sourceCommit: commit,
    sourceTreeVerified: true,
    dialects: {
        postgresql: { passed: true, problems: 20 },
        mysql: { passed: true, problems: 20 },
    },
    reports: contentReports,
}, null, 2)}\n`;
await writeFile(contentEvidenceHostPath, contentEvidence, { mode: 0o600 });

const evidence = await readFile(evidenceHostPath);
const evidenceDigest = `sha256:${createHash('sha256').update(evidence).digest('hex')}`;
const contentDigest = `sha256:${createHash('sha256').update(contentEvidence).digest('hex')}`;
const updates = {
    CODENAVI_SOURCE_COMMIT: commit,
    CODENAVI_SQL_CERT: '/run/codenavi-certificates/sql-evidence.json',
    CODENAVI_SQL_EVIDENCE_SHA256: evidenceDigest,
};
const fragment = await writeCertificateFragment(fragmentPath, updates);
composeEnv = buildComposeEnvironment(process.env, fragment.text);
if (!process.argv.includes('--defer-web')) {
    run([...compose, 'up', '-d', '--wait', 'sql-worker', 'web', 'gateway'], { inherit: true, env: composeEnv });
}
const fragmentDisplayPath = relative(root, fragmentPath).replace(/\\/g, '/');
console.log(`SQL runtimes certified locally for ${commit.slice(0, 12)}; evidence digest ${evidenceDigest}; content digest ${contentDigest}`);
console.log(`Certificate env fragment written: ${fragmentDisplayPath} (existing .env left untouched)`);
console.log(`Supply it to a shell with: set -a; . ./${fragmentDisplayPath}; set +a`);
console.log(`Or pass it to Compose after --env-file .env: --env-file ${fragmentDisplayPath}`);
