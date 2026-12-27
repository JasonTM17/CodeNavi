#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rm } from 'node:fs/promises';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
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
const evidenceHostPath = resolve(certDir, 'algorithm-evidence.json');
const containerRoot = '/work';
const evidenceContainerPath = `${containerRoot}/.codenavi/certificates/algorithm-evidence.json`;
const fullScan = process.argv.includes('--all');

const bootstrap = `
const fs = require('node:fs');
const base = '/work/node_modules/@codenavi';
fs.mkdirSync(base, { recursive: true });
for (const [name, target] of Object.entries({
    algorithm: '/work/packages/judge-algorithm',
    api: '/work/apps/api',
    contracts: '/work/packages/contracts',
    patterns: '/work/packages/judge-patterns',
    sysdesign: '/work/packages/judge-sysdesign',
    web: '/work/apps/web',
})) {
    fs.symlinkSync(target, base + '/' + name, 'dir');
}
import('./tests/algorithm/live-matrix.ts').catch((error) => {
    console.error(error);
    process.exit(1);
});
`;


if (!existsSync(envPath)) {
    console.error('Run node infra/scripts/local/prepare-local.mjs first.');
    process.exit(2);
}
const envText = await readFile(envPath, 'utf8');
const project = /^COMPOSE_PROJECT_NAME=(.+)$/m.exec(envText)?.[1]?.trim() || 'codenavi';
const sandboxImage = `${project}-sandbox`;
const network = `${project}_control`;

const dockerPath = (path) => path.replace(/\\/g, '/');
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
const git = (args) => run(['git', ...args]);

const commit = git(['rev-parse', 'HEAD']);
if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error('Cannot resolve exact source commit');
if (git(['status', '--porcelain']) !== '') {
    console.error('BLOCKED: commit or stash all worktree changes before certifying; evidence must bind a clean exact commit.');
    process.exit(2);
}
await mkdir(certDir, { recursive: true, mode: 0o700 });
let composeEnv = buildComposeEnvironment(process.env, await readCertificateFragment(fragmentPath));

const compose = ['docker', 'compose', '--env-file', envPath, '-f', composeFile, '--profile', 'judge'];
if (!process.argv.includes('--skip-build')) {
    run([...compose, 'build', 'sandbox', 'web'], { inherit: true, env: composeEnv });
}
run([...compose, 'up', '-d', '--force-recreate', '--wait', 'sandbox'], { inherit: true, env: composeEnv });

const imageDigest = run(['docker', 'image', 'inspect', sandboxImage, '--format', '{{.Id}}']);
if (!/^sha256:[0-9a-f]{64}$/.test(imageDigest)) throw new Error('Cannot resolve local sandbox image digest');
const sandboxContainer = run([...compose, 'ps', '-q', 'sandbox'], { env: composeEnv });
const sandboxContainerImage = run(['docker', 'inspect', sandboxContainer, '--format', '{{.Image}}']);
if (sandboxContainerImage !== imageDigest) {
    throw new Error(`Live sandbox image ${sandboxContainerImage} does not match certified image ${imageDigest}`);
}
await rm(evidenceHostPath, { force: true });

const runArgs = [
    'docker', 'run', '--rm',
    '--user', '0:0',
    '--entrypoint', 'node',
    '--network', network,
    '-v', `${dockerPath(root)}:${containerRoot}:ro`,
    '-v', `${dockerPath(certDir)}:${containerRoot}/.codenavi/certificates:rw`,
    '--tmpfs', `${containerRoot}/node_modules`,
    '-w', containerRoot,
    '-e', 'GO_JUDGE_URL=http://sandbox:5050',
    '-e', 'GO_JUDGE_METRICS_URL=http://sandbox:5052/metrics',
    '-e', `CODENAVI_SOURCE_COMMIT=${commit}`,
    '-e', 'CODENAVI_WORKTREE_DIRTY=0',
    '-e', `CODENAVI_RUNTIME_IMAGE_DIGEST=${imageDigest}`,
    '-e', `CODENAVI_ALGORITHM_EVIDENCE=${evidenceContainerPath}`,
    ...(fullScan ? ['-e', 'CODENAVI_ALGORITHM_ALL=1'] : []),
    sandboxImage,
    '-e',
    bootstrap,
];
run(runArgs, { inherit: true });

const evidence = await readFile(evidenceHostPath);
const evidenceDigest = `sha256:${createHash('sha256').update(evidence).digest('hex')}`;
const updates = {
    CODENAVI_SOURCE_COMMIT: commit,
    CODENAVI_GOJUDGE_URL: 'http://sandbox:5050',
    CODENAVI_GOJUDGE_ATTESTATION: '/run/codenavi-certificates/algorithm-evidence.json',
    CODENAVI_GOJUDGE_EVIDENCE_SHA256: evidenceDigest,
    CODENAVI_RUNTIME_IMAGE_DIGEST: imageDigest,
};
const fragment = await writeCertificateFragment(fragmentPath, updates);
composeEnv = buildComposeEnvironment(process.env, fragment.text);
if (!process.argv.includes('--defer-web')) {
    run([...compose, 'up', '-d', '--wait', 'web', 'gateway'], { inherit: true, env: composeEnv });
}
const fragmentDisplayPath = relative(root, fragmentPath).replace(/\\/g, '/');
console.log(`Algorithm runtime certified locally for ${commit.slice(0, 12)}; evidence digest ${evidenceDigest}`);
console.log(`Certificate env fragment written: ${fragmentDisplayPath} (existing .env left untouched)`);
console.log(`Supply it to a shell with: set -a; . ./${fragmentDisplayPath}; set +a`);
console.log(`Or pass it to Compose after --env-file .env: --env-file ${fragmentDisplayPath}`);
