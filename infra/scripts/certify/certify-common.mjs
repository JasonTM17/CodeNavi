/**
 * Shared runtime-certification flow for sandbox subjects (Algorithm, Design
 * Pattern). Subject-specific entrypoints, evidence file names, environment
 * variables, certificate updates, and activation order stay with each subject.
 */
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rm } from 'node:fs/promises';
import { relative, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { CommandError, createCommandRunner } from '../lib/command-runner.mjs';
import {
    buildComposeEnvironment,
    parseEnvText,
    readCertificateFragment,
    writeCertificateFragment,
} from '../lib/local-env.mjs';

const COMMIT_SHA = /^[0-9a-f]{40}$/;
const IMAGE_DIGEST = /^sha256:[0-9a-f]{64}$/;
const BOOTSTRAP_ENTRY = /^\.\/tests\/[A-Za-z0-9_./-]+\.ts$/;

export class CertificationBlockedError extends Error {
    constructor(message) {
        super(message);
        this.name = 'CertificationBlockedError';
        this.code = 'CERTIFICATION_BLOCKED';
        this.exitCode = 2;
    }
}

export function isDirectInvocation(metaUrl, argv1 = process.argv[1]) {
    if (!argv1) return false;
    const modulePath = resolve(fileURLToPath(metaUrl));
    const entryPath = resolve(argv1);
    return process.platform === 'win32'
        ? modulePath.toLowerCase() === entryPath.toLowerCase()
        : modulePath === entryPath;
}

export function exitCodeForCertificationError(error, writeError = (text) => process.stderr.write(text)) {
    if (error instanceof CertificationBlockedError) {
        writeError(`${error.message}\n`);
        return error.exitCode;
    }
    if (error instanceof CommandError) {
        writeError(`${error.message}\n`);
        return 1;
    }
    writeError(`${error?.message ?? String(error)}\n`);
    return 1;
}

export function parseComposeProject(envText) {
    const text = String(envText ?? '');
    const env = parseEnvText(text);
    const legacy = /^COMPOSE_PROJECT_NAME=(.+)$/m.exec(text)?.[1]?.trim();
    const project = (env.COMPOSE_PROJECT_NAME?.trim() || legacy || 'codenavi').trim();
    return {
        project,
        sandboxImage: `${project}-sandbox`,
        network: `${project}_control`,
    };
}

export function dockerPath(path) {
    return String(path).replace(/\\/g, '/');
}

export function resolveExactCommit(run) {
    const commit = run(['git', 'rev-parse', 'HEAD']);
    if (!COMMIT_SHA.test(commit)) throw new Error('Cannot resolve exact source commit');
    return commit;
}

export function assertCleanWorktree(run) {
    if (run(['git', 'status', '--porcelain']) !== '') {
        throw new CertificationBlockedError(
            'BLOCKED: commit or stash all worktree changes before certifying; evidence must bind a clean exact commit.',
        );
    }
}

export function buildBootstrapScript(entry) {
    if (typeof entry !== 'string' || !BOOTSTRAP_ENTRY.test(entry)) {
        throw new TypeError('Bootstrap entry must be a relative TypeScript test under ./tests/');
    }
    return `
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
import(${JSON.stringify(entry)}).catch((error) => {
    console.error(error);
    process.exit(1);
});
`;
}

export function assertSandboxImageDigest(imageDigest) {
    if (!IMAGE_DIGEST.test(String(imageDigest))) {
        throw new Error('Cannot resolve local sandbox image digest');
    }
    return imageDigest;
}

export function verifySandboxImage({ run, compose, composeEnv, sandboxImage }) {
    const imageDigest = assertSandboxImageDigest(
        run(['docker', 'image', 'inspect', sandboxImage, '--format', '{{.Id}}']),
    );
    const sandboxContainer = run([...compose, 'ps', '-q', 'sandbox'], { env: composeEnv });
    const sandboxContainerImage = run(['docker', 'inspect', sandboxContainer, '--format', '{{.Image}}']);
    if (sandboxContainerImage !== imageDigest) {
        throw new Error(
            `Live sandbox image ${sandboxContainerImage} does not match certified image ${imageDigest}`,
        );
    }
    return imageDigest;
}

export function buildSandboxRunArgs({
    root,
    certDir,
    containerRoot = '/work',
    network,
    sandboxImage,
    commit,
    imageDigest,
    preCommitEnv = [],
    postDigestEnv = [],
    bootstrap,
}) {
    if (!COMMIT_SHA.test(String(commit))) throw new Error('Cannot resolve exact source commit');
    assertSandboxImageDigest(imageDigest);
    if (typeof bootstrap !== 'string' || !bootstrap) throw new TypeError('bootstrap script is required');
    return [
        'docker', 'run', '--rm',
        '--user', '0:0',
        '--entrypoint', 'node',
        '--network', network,
        '-v', `${dockerPath(root)}:${containerRoot}:ro`,
        '-v', `${dockerPath(certDir)}:${containerRoot}/.codenavi/certificates:rw`,
        '--tmpfs', `${containerRoot}/node_modules`,
        '-w', containerRoot,
        '-e', 'GO_JUDGE_URL=http://sandbox:5050',
        ...preCommitEnv.flatMap((entry) => ['-e', entry]),
        '-e', `CODENAVI_SOURCE_COMMIT=${commit}`,
        '-e', 'CODENAVI_WORKTREE_DIRTY=0',
        '-e', `CODENAVI_RUNTIME_IMAGE_DIGEST=${imageDigest}`,
        ...postDigestEnv.flatMap((entry) => ['-e', entry]),
        sandboxImage,
        '-e',
        bootstrap,
    ];
}

export function evidenceDigestOf(bytes) {
    return `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
}

export async function certifySubject({ subject, options = {}, argv = process.argv, defaultRoot }) {
    const { root: rootOverride, envPath, composeFile, certDir, fragmentPath, ...rest } = options;
    const root = rootOverride ?? defaultRoot;
    return certifySandboxSubject({
        root,
        envPath: envPath ?? resolve(root, '.env'),
        composeFile: composeFile ?? resolve(root, 'infra/docker/compose.yaml'),
        certDir: certDir ?? resolve(root, '.codenavi/certificates'),
        fragmentPath: fragmentPath ?? resolve(root, '.codenavi/certificates', CERTIFICATE_FRAGMENT_NAME),
        ...rest,
        argv,
        subject,
    });
}

export async function certifySandboxSubject(options = {}) {
    const {
        root,
        envPath,
        composeFile,
        certDir,
        fragmentPath,
        containerRoot = '/work',
        subject,
        argv = process.argv,
        env = process.env,
        run: injectedRun,
        spawnImpl = spawnSync,
        redact = [],
        fs = { existsSync, mkdir, readFile, rm },
        readCertificateFragment: readFragment = readCertificateFragment,
        writeCertificateFragment: writeFragment = writeCertificateFragment,
        buildComposeEnvironment: composeEnvironment = buildComposeEnvironment,
        logger = console.log,
        stdout = process.stdout,
        stderr = process.stderr,
    } = options;

    if (!subject || typeof subject !== 'object') throw new TypeError('subject configuration is required');
    if (typeof subject.evidenceFileName !== 'string' || !subject.evidenceFileName) {
        throw new TypeError('subject.evidenceFileName is required');
    }
    if (typeof subject.bootstrapEntry !== 'string') throw new TypeError('subject.bootstrapEntry is required');
    if (typeof subject.label !== 'string' || !subject.label) throw new TypeError('subject.label is required');
    if (typeof subject.fragmentUpdates !== 'function') throw new TypeError('subject.fragmentUpdates is required');

    if (!fs.existsSync(envPath)) {
        throw new CertificationBlockedError('Run node infra/scripts/local/prepare-local.mjs first.');
    }
    const envText = await fs.readFile(envPath, 'utf8');
    const { sandboxImage, network } = parseComposeProject(envText);
    const run = injectedRun ?? createCommandRunner({ cwd: root, env, spawnImpl, redact }).run;

    const commit = resolveExactCommit(run);
    assertCleanWorktree(run);
    await fs.mkdir(certDir, { recursive: true, mode: 0o700 });
    let composeEnv = composeEnvironment(env, await readFragment(fragmentPath));

    const compose = ['docker', 'compose', '--env-file', envPath, '-f', composeFile, '--profile', 'judge'];
    if (!argv.includes('--skip-build')) {
        run([...compose, 'build', ...(subject.buildTargets ?? ['sandbox', 'web'])], { inherit: true, env: composeEnv });
    }
    run([...compose, 'up', '-d', '--force-recreate', '--wait', 'sandbox'], { inherit: true, env: composeEnv });

    const imageDigest = verifySandboxImage({ run, compose, composeEnv, sandboxImage });
    const evidenceHostPath = resolve(certDir, subject.evidenceFileName);
    const evidenceContainerPath = `${containerRoot}/.codenavi/certificates/${subject.evidenceFileName}`;
    await fs.rm(evidenceHostPath, { force: true });

    const runArgs = buildSandboxRunArgs({
        root,
        certDir,
        containerRoot,
        network,
        sandboxImage,
        commit,
        imageDigest,
        preCommitEnv: subject.preCommitEnv ?? [],
        postDigestEnv: subject.postDigestEnv
            ? subject.postDigestEnv({ commit, imageDigest, evidenceContainerPath, argv })
            : [],
        bootstrap: buildBootstrapScript(subject.bootstrapEntry),
    });
    run(runArgs, { inherit: true });

    const evidence = await fs.readFile(evidenceHostPath);
    const evidenceDigest = evidenceDigestOf(evidence);
    const updates = subject.fragmentUpdates({ commit, imageDigest, evidenceDigest, evidenceContainerPath, argv });
    const fragment = await writeFragment(fragmentPath, updates);
    composeEnv = composeEnvironment(env, fragment.text);
    if (!argv.includes('--defer-web')) {
        run([...compose, 'up', '-d', '--wait', ...(subject.activateServices ?? ['web', 'gateway'])], {
            inherit: true,
            env: composeEnv,
        });
    }

    const fragmentDisplayPath = relative(root, fragmentPath).replace(/\\/g, '/');
    const logLine = (text) => logger(text);
    logLine(`${subject.label} runtime certified locally for ${commit.slice(0, 12)}; evidence digest ${evidenceDigest}`);
    logLine(`Certificate env fragment written: ${fragmentDisplayPath} (existing .env left untouched)`);
    logLine(`Supply it to a shell with: set -a; . ./${fragmentDisplayPath}; set +a`);
    logLine(`Or pass it to Compose after --env-file .env: --env-file ${fragmentDisplayPath}`);

    return {
        commit,
        imageDigest,
        evidenceDigest,
        fragmentDisplayPath,
        fragment,
        composeEnv,
        runArgs,
        stdout,
        stderr,
    };
}
