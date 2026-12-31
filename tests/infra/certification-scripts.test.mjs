import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PATTERN_RUNTIMES } from '../../packages/judge-patterns/src/types.ts';
import { createLocalCommand } from '../../infra/scripts/certify/local-command.mjs';
import {
    assertCertificateFragmentPath,
    buildComposeEnvironment,
    CERTIFICATE_FRAGMENT_NAME,
    isProtectedEnvPath,
    mergeEnvFragment,
    parseEnvText,
    readCertificateFragment,
    writeCertificateFragment,
} from '../../infra/scripts/lib/local-env.mjs';
import {
    CommandError,
    createCommandRunner,
    filterCommandOutput,
} from '../../infra/scripts/lib/command-runner.mjs';
import {
    CertificationBlockedError,
    assertCleanWorktree,
    buildBootstrapScript,
    buildSandboxRunArgs,
    dockerPath,
    evidenceDigestOf,
    exitCodeForCertificationError,
    parseComposeProject,
    resolveExactCommit,
    verifySandboxImage,
} from '../../infra/scripts/certify/certify-common.mjs';
import { algorithmSubject, certifyAlgorithm } from '../../infra/scripts/certify/certify-local-algorithm.mjs';
import { patternSubject, certifyPattern } from '../../infra/scripts/certify/certify-local-pattern.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const read = (path) => readFileSync(resolve(root, path), 'utf8');
const sql = read('infra/scripts/certify/certify-local-sql.mjs');
const judges = read('infra/scripts/certify/certify-local-judges.mjs');
const matrix = read('tests/patterns/gojudge-matrix.ts');
const TEMP_ROOT = resolve(tmpdir(), 'opencode');

function tempWorkspace(t, prefix = 'codenavi-o6a-') {
    mkdirSync(TEMP_ROOT, { recursive: true });
    const dir = mkdtempSync(join(TEMP_ROOT, prefix));
    assert.equal(resolve(dir).startsWith(TEMP_ROOT), true, 'test temp dir must stay under the approved temp root');
    t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
    return dir;
}

function makeSubjectFixture(t, { rootName = 'repo', envName = 'compose-settings.fixture', project = 'codenavi-o6' } = {}) {
    const base = tempWorkspace(t);
    const fixtureRoot = join(base, rootName);
    mkdirSync(fixtureRoot, { recursive: true, mode: 0o700 });
    const envPath = join(fixtureRoot, envName);
    writeFileSync(envPath, `COMPOSE_PROJECT_NAME=${project}\nBASE=fixture\n`, {
        encoding: 'utf8',
        mode: 0o600,
        flag: 'wx',
    });
    const certDir = join(fixtureRoot, '.codenavi', 'certificates');
    return {
        base,
        root: fixtureRoot,
        envPath,
        certDir,
        composeFile: join(fixtureRoot, 'compose.yaml'),
        fragmentPath: join(certDir, CERTIFICATE_FRAGMENT_NAME),
        project,
    };
}

function makeFakeRunner({
    commit = 'a'.repeat(40),
    porcelain = '',
    imageDigest = `sha256:${'b'.repeat(64)}`,
    containerDigest = imageDigest,
    evidencePath = null,
    evidenceBytes = Buffer.from('{"status":"pass","synthetic":true}\n'),
    failOn = null,
} = {}) {
    const calls = [];
    const run = (argv, options = {}) => {
        calls.push({ argv: [...argv], inherit: options.inherit === true, env: options.env });
        if (failOn?.(argv)) throw new CommandError(argv, { status: 7, stderr: 'synthetic child failure' });
        if (argv[0] === 'git' && argv[1] === 'rev-parse') return commit;
        if (argv[0] === 'git' && argv[1] === 'status') return porcelain;
        if (argv[0] === 'docker' && argv[1] === 'image' && argv.includes('{{.Id}}')) return imageDigest;
        if (argv[0] === 'docker' && argv[1] === 'compose' && argv.includes('ps')) return 'sandbox-container-id';
        if (argv[0] === 'docker' && argv[1] === 'inspect' && argv.includes('{{.Image}}')) return containerDigest;
        if (argv[0] === 'docker' && argv[1] === 'run') {
            if (evidencePath) writeFileSync(evidencePath, evidenceBytes, { mode: 0o600 });
            return '';
        }
        return '';
    };
    return { run, calls };
}

function argAfter(argv, flag) {
    const index = argv.indexOf(flag);
    return index >= 0 ? argv[index + 1] : undefined;
}

function hasPair(argv, first, second) {
    for (let index = 0; index < argv.length - 1; index += 1) {
        if (argv[index] === first && argv[index + 1] === second) return true;
    }
    return false;
}

test('shared certification command preserves argv, trims output and omits arguments from errors', () => {
    const run = createLocalCommand(root);
    const value = 'mẫu a & b';
    assert.equal(run([process.execPath, '-e', 'console.log(process.env.SAMPLE, process.argv[1])', value],
        { env: { SAMPLE: 'fixture' } }), 'fixture ' + value);
    assert.throws(() => run([process.execPath, '-e', 'process.exit(7)', 'private-canary']),
        (error) => error.message.endsWith('(7)') && !error.message.includes('private-canary'));
});

// --- O6.A shared command runner ---------------------------------------------

test('shared command runner forwards argv without shell, reports exit codes and filters redacted output', () => {
    const calls = [];
    const writes = { stdout: [], stderr: [] };
    const spawnImpl = (command, args, options) => {
        calls.push({ command, args, options });
        return { status: 0, stdout: '  ok output  \n', stderr: '' };
    };
    const { run } = createCommandRunner({
        cwd: 'C:\\synthetic\\work space',
        env: { SYNTHETIC: '1' },
        spawnImpl,
        writeStdout: (text) => writes.stdout.push(text),
        writeStderr: (text) => writes.stderr.push(text),
    });
    assert.equal(run(['git', 'status', '--porcelain'], { env: { COMPOSE: 'fixture' } }), 'ok output');
    assert.equal(calls[0].command, 'git');
    assert.deepEqual(calls[0].args, ['status', '--porcelain']);
    assert.equal(calls[0].options.cwd, 'C:\\synthetic\\work space');
    assert.deepEqual(calls[0].options.env, { COMPOSE: 'fixture' });
    assert.equal(calls[0].options.encoding, 'utf8');
    assert.equal(calls[0].options.stdio, 'pipe');

    const failingSpawn = () => ({ status: 7, stdout: 'stdout SECRET-VALUE', stderr: 'stderr SECRET-VALUE' });
    const failing = createCommandRunner({
        spawnImpl: failingSpawn,
        redact: ['SECRET-VALUE'],
        writeStdout: (text) => writes.stdout.push(text),
        writeStderr: (text) => writes.stderr.push(text),
    });
    assert.throws(
        () => failing.run(['docker', 'compose', 'build', 'sandbox']),
        (error) => {
            assert.ok(error instanceof CommandError);
            assert.equal(error.status, 7);
            assert.deepEqual(error.argv, ['docker', 'compose', 'build', 'sandbox']);
            assert.match(error.message, /exit 7/);
            assert.match(error.message, /docker compose build sandbox/);
            assert.equal(error.stdout.includes('SECRET-VALUE'), false);
            assert.equal(error.stderr.includes('SECRET-VALUE'), false);
            return true;
        },
    );
    assert.equal(writes.stderr.join('').includes('SECRET-VALUE'), false);
    assert.equal(writes.stdout.join('').includes('SECRET-VALUE'), false);
    assert.match(writes.stderr.join(''), /stderr \[redacted\]/);

    const inherited = createCommandRunner({
        spawnImpl: () => ({ status: 3, stdout: 'ignored', stderr: 'ignored' }),
        writeStdout: () => assert.fail('inherit mode must not reprint stdout'),
        writeStderr: () => assert.fail('inherit mode must not reprint stderr'),
    });
    assert.throws(() => inherited.run(['docker', 'run'], { inherit: true }), CommandError);
    const allowed = createCommandRunner({ spawnImpl: () => ({ status: 3, stdout: ' allowed \n' }) });
    assert.equal(allowed.run(['tool'], { allowExitCodes: [0, 3] }), 'allowed');
    assert.equal(filterCommandOutput('a TOKEN b TOKEN', { redact: ['TOKEN'] }), 'a [redacted] b [redacted]');
    const spawnError = createCommandRunner({ spawnImpl: () => ({ error: new Error('ENOENT') }) });
    assert.throws(() => spawnError.run(['missing-binary']), /Command failed \(no exit status\)/);
    assert.throws(() => spawnError.run([]), /non-empty argv/);
});

// --- O6.A shared certification module and subject conditions ---------------

test('shared certification helpers keep project-scoped resources and subject conditions separate', () => {
    assert.deepEqual(parseComposeProject('COMPOSE_PROJECT_NAME=my-project\n'), {
        project: 'my-project',
        sandboxImage: 'my-project-sandbox',
        network: 'my-project_control',
    });
    assert.deepEqual(parseComposeProject('COMPOSE_PROJECT_NAME=  spaced-value  \n'), {
        project: 'spaced-value',
        sandboxImage: 'spaced-value-sandbox',
        network: 'spaced-value_control',
    });
    assert.deepEqual(parseComposeProject(''), {
        project: 'codenavi',
        sandboxImage: 'codenavi-sandbox',
        network: 'codenavi_control',
    });

    for (const [name, entry] of [['algorithm', './tests/algorithm/live-matrix.ts'], ['pattern', './tests/patterns/gojudge-matrix.ts']]) {
        const bootstrap = buildBootstrapScript(entry);
        for (const link of [
            "algorithm: '/work/packages/judge-algorithm'",
            "api: '/work/apps/api'",
            "contracts: '/work/packages/contracts'",
            "patterns: '/work/packages/judge-patterns'",
            "sysdesign: '/work/packages/judge-sysdesign'",
            "web: '/work/apps/web'",
        ]) {
            assert.ok(bootstrap.includes(link), `${name}: ${link}`);
        }
        assert.equal(bootstrap.includes('/work/backend'), false);
        assert.equal(bootstrap.includes('/work/frontend'), false);
        assert.ok(bootstrap.includes(`import(${JSON.stringify(entry)})`), `${name}: matrix entry`);
    }
    assert.throws(() => buildBootstrapScript('../escape.ts'), /relative TypeScript test/);

    const commit = 'a'.repeat(40);
    const digest = `sha256:${'b'.repeat(64)}`;
    const common = {
        root: 'X:\\fixture\\work space\\repo',
        certDir: 'X:\\fixture\\work space\\repo\\.codenavi\\certificates',
        containerRoot: '/work',
        network: 'my-project_control',
        sandboxImage: 'my-project-sandbox',
        commit,
        imageDigest: digest,
    };
    const algorithmArgs = buildSandboxRunArgs({
        ...common,
        preCommitEnv: algorithmSubject([]).preCommitEnv,
        postDigestEnv: algorithmSubject([]).postDigestEnv({ evidenceContainerPath: '/work/.codenavi/certificates/algorithm-evidence.json' }),
        bootstrap: buildBootstrapScript(algorithmSubject([]).bootstrapEntry),
    });
    assert.equal(argAfter(algorithmArgs, '--network'), 'my-project_control');
    assert.equal(argAfter(algorithmArgs, '--tmpfs'), '/work/node_modules');
    assert.equal(hasPair(algorithmArgs, '-v', `${dockerPath(common.root)}:/work:ro`), true);
    assert.equal(hasPair(algorithmArgs, '-v', `${dockerPath(common.certDir)}:/work/.codenavi/certificates:rw`), true);
    assert.equal(argAfter(algorithmArgs, '-w'), '/work');
    assert.ok(algorithmArgs.includes('GO_JUDGE_URL=http://sandbox:5050'));
    assert.ok(algorithmArgs.includes('GO_JUDGE_METRICS_URL=http://sandbox:5052/metrics'));
    assert.ok(algorithmArgs.includes(`CODENAVI_SOURCE_COMMIT=${commit}`));
    assert.ok(algorithmArgs.includes('CODENAVI_WORKTREE_DIRTY=0'));
    assert.ok(algorithmArgs.includes(`CODENAVI_RUNTIME_IMAGE_DIGEST=${digest}`));
    assert.ok(algorithmArgs.includes('CODENAVI_ALGORITHM_EVIDENCE=/work/.codenavi/certificates/algorithm-evidence.json'));
    assert.equal(algorithmArgs.includes('CODENAVI_ALGORITHM_ALL=1'), false);
    assert.equal(algorithmArgs.includes('my-project-sandbox'), true);
    assert.equal(
        algorithmArgs.indexOf('GO_JUDGE_METRICS_URL=http://sandbox:5052/metrics') < algorithmArgs.indexOf('my-project-sandbox'),
        true,
    );

    const patternArgs = buildSandboxRunArgs({
        ...common,
        preCommitEnv: patternSubject().preCommitEnv,
        postDigestEnv: patternSubject().postDigestEnv({ evidenceContainerPath: '/work/.codenavi/certificates/pattern-evidence.json' }),
        bootstrap: buildBootstrapScript(patternSubject().bootstrapEntry),
    });
    assert.equal(patternArgs.includes('GO_JUDGE_METRICS_URL=http://sandbox:5052/metrics'), false);
    assert.equal(patternArgs.includes('CODENAVI_ALGORITHM_EVIDENCE=/work/.codenavi/certificates/algorithm-evidence.json'), false);
    assert.ok(patternArgs.includes('CODENAVI_PATTERN_EVIDENCE=/work/.codenavi/certificates/pattern-evidence.json'));
    assert.equal(patternArgs.includes('my-project-sandbox'), true);
    assert.equal(patternArgs.some((part) => part === 'codenavi-sandbox' || part === 'codenavi_control'), false);

    const fullScanSubject = algorithmSubject(['node', 'certify-local-algorithm.mjs', '--all']);
    const fullScanArgs = buildSandboxRunArgs({
        ...common,
        preCommitEnv: fullScanSubject.preCommitEnv,
        postDigestEnv: fullScanSubject.postDigestEnv({ evidenceContainerPath: '/work/.codenavi/certificates/algorithm-evidence.json' }),
        bootstrap: buildBootstrapScript(fullScanSubject.bootstrapEntry),
    });
    assert.ok(fullScanArgs.includes('CODENAVI_ALGORITHM_ALL=1'));
    assert.ok(
        fullScanArgs.indexOf('CODENAVI_ALGORITHM_ALL=1') < fullScanArgs.indexOf('my-project-sandbox'),
        'full scan env must precede the image argument',
    );
});

test('shared commit and image verification fail closed on dirty git, bad digest and image mismatch', () => {
    assert.equal(resolveExactCommit(() => 'a'.repeat(40)), 'a'.repeat(40));
    assert.throws(() => resolveExactCommit(() => 'not-a-sha'), /Cannot resolve exact source commit/);
    assert.doesNotThrow(() => assertCleanWorktree(() => ''));
    assert.throws(
        () => assertCleanWorktree(() => ' M apps/api/src/app.ts'),
        (error) => error instanceof CertificationBlockedError && error.exitCode === 2 && /BLOCKED: commit or stash/.test(error.message),
    );
    assert.deepEqual(exitCodeForCertificationError(new CertificationBlockedError('blocked'), () => {}), 2);
    assert.equal(exitCodeForCertificationError(new CommandError(['x'], { status: 1 }), () => {}), 1);
    assert.equal(exitCodeForCertificationError(new Error('plain failure'), () => {}), 1);

    const compose = ['docker', 'compose', '--env-file', 'fixture', '-f', 'compose.yaml', '--profile', 'judge'];
    const digest = `sha256:${'b'.repeat(64)}`;
    const fake = makeFakeRunner({ imageDigest: digest, containerDigest: digest });
    assert.equal(
        verifySandboxImage({
            run: fake.run,
            compose,
            composeEnv: { SYNTHETIC: '1' },
            sandboxImage: 'my-project-sandbox',
        }),
        digest,
    );
    assert.throws(
        () => verifySandboxImage({
            run: makeFakeRunner({ imageDigest: digest, containerDigest: `sha256:${'c'.repeat(64)}` }).run,
            compose,
            composeEnv: {},
            sandboxImage: 'my-project-sandbox',
        }),
        /Live sandbox image sha256:cccc.* does not match certified image/,
    );
    assert.throws(
        () => verifySandboxImage({
            run: makeFakeRunner({ imageDigest: 'not-a-digest' }).run,
            compose,
            composeEnv: {},
            sandboxImage: 'my-project-sandbox',
        }),
        /Cannot resolve local sandbox image digest/,
    );
});

// --- O6.A full flow with fake runner, fixtures in isolated temp dir ---------

test('algorithm certification uses the shared flow, preserves other subject output and binds exact argv', async (t) => {
    const fixture = makeSubjectFixture(t, { rootName: 'repo with spaces' });
    const sqlFragment = { CODENAVI_SQL_CERT: '/run/codenavi-certificates/sql-evidence.json' };
    await writeCertificateFragment(fixture.fragmentPath, sqlFragment);
    const envBefore = readFileSync(fixture.envPath, 'utf8');
    const evidencePath = join(fixture.certDir, 'algorithm-evidence.json');
    const fake = makeFakeRunner({
        evidencePath,
        evidenceBytes: Buffer.from('{"algorithm":"synthetic-pass"}\n'),
    });
    const logs = [];
    const result = await certifyAlgorithm({
        root: fixture.root,
        envPath: fixture.envPath,
        composeFile: fixture.composeFile,
        certDir: fixture.certDir,
        fragmentPath: fixture.fragmentPath,
        argv: ['node', 'certify-local-algorithm.mjs'],
        run: fake.run,
        env: { SYNTHETIC_BASE: '1' },
        logger: (line) => logs.push(line),
    });

    assert.equal(result.commit, 'a'.repeat(40));
    assert.equal(result.imageDigest, `sha256:${'b'.repeat(64)}`);
    assert.equal(result.evidenceDigest, evidenceDigestOf(readFileSync(evidencePath)));
    assert.ok(logs.some((line) => line.includes('Algorithm runtime certified locally')));
    assert.ok(logs.some((line) => line.includes('existing .env left untouched')));
    assert.equal(readFileSync(fixture.envPath, 'utf8'), envBefore, 'certification must not rewrite fixture env file');
    assert.equal(readFileSync(fixture.envPath, 'utf8').includes('.env'), false);

    const fragmentText = await readCertificateFragment(fixture.fragmentPath);
    const values = parseEnvText(fragmentText);
    assert.equal(values.CODENAVI_SQL_CERT, sqlFragment.CODENAVI_SQL_CERT, 'other subject result must survive');
    assert.equal(values.CODENAVI_SOURCE_COMMIT, 'a'.repeat(40));
    assert.equal(values.CODENAVI_GOJUDGE_URL, 'http://sandbox:5050');
    assert.equal(values.CODENAVI_GOJUDGE_ATTESTATION, '/run/codenavi-certificates/algorithm-evidence.json');
    assert.equal(values.CODENAVI_GOJUDGE_EVIDENCE_SHA256, result.evidenceDigest);
    assert.equal(values.CODENAVI_RUNTIME_IMAGE_DIGEST, result.imageDigest);

    const buildCall = fake.calls.find((call) => call.argv[0] === 'docker' && call.argv[1] === 'compose' && call.argv.includes('build'));
    assert.ok(buildCall, 'compose build called');
    assert.equal(buildCall.inherit, true);
    assert.ok(buildCall.argv.includes('sandbox'));
    assert.ok(buildCall.argv.includes('web'));
    assert.equal(buildCall.env.SYNTHETIC_BASE, '1');
    assert.equal(buildCall.env.CODENAVI_SQL_CERT, sqlFragment.CODENAVI_SQL_CERT);

    const runCall = fake.calls.find((call) => call.argv[0] === 'docker' && call.argv[1] === 'run');
    assert.ok(runCall, 'sandbox matrix container launched');
    assert.equal(hasPair(runCall.argv, '-v', `${dockerPath(fixture.root)}:/work:ro`), true);
    assert.equal(hasPair(runCall.argv, '--network', `${fixture.project}_control`), true);
    assert.ok(runCall.argv.includes(`${fixture.project}-sandbox`));
    assert.ok(runCall.argv.includes('GO_JUDGE_METRICS_URL=http://sandbox:5052/metrics'));
    assert.ok(runCall.argv.includes('CODENAVI_ALGORITHM_EVIDENCE=/work/.codenavi/certificates/algorithm-evidence.json'));
    assert.equal(runCall.argv.includes('CODENAVI_ALGORITHM_ALL=1'), false);
    assert.ok(runCall.argv[runCall.argv.length - 1].includes('./tests/algorithm/live-matrix.ts'));
    assert.ok(runCall.argv.indexOf('GO_JUDGE_METRICS_URL=http://sandbox:5052/metrics') < runCall.argv.indexOf(`${fixture.project}-sandbox`));

    const activation = fake.calls.filter((call) => call.argv[0] === 'docker' && call.argv[1] === 'compose' && call.argv.includes('up')).at(-1);
    assert.ok(activation.argv.includes('web') && activation.argv.includes('gateway'));
    assert.equal(activation.env.CODENAVI_SQL_CERT, sqlFragment.CODENAVI_SQL_CERT);
    assert.equal(activation.env.CODENAVI_GOJUDGE_EVIDENCE_SHA256, result.evidenceDigest);
});

test('pattern certification keeps its own evidence conditions, flags and preserves algorithm output', async (t) => {
    const fixture = makeSubjectFixture(t, { project: 'pattern-project' });
    await writeCertificateFragment(fixture.fragmentPath, {
        CODENAVI_SOURCE_COMMIT: 'a'.repeat(40),
        CODENAVI_GOJUDGE_ATTESTATION: '/run/codenavi-certificates/algorithm-evidence.json',
        CODENAVI_GOJUDGE_EVIDENCE_SHA256: 'sha256:' + 'e'.repeat(64),
    });
    const evidencePath = join(fixture.certDir, 'pattern-evidence.json');
    const fake = makeFakeRunner({ evidencePath });
    const logs = [];
    const result = await certifyPattern({
        root: fixture.root,
        envPath: fixture.envPath,
        composeFile: fixture.composeFile,
        certDir: fixture.certDir,
        fragmentPath: fixture.fragmentPath,
        argv: ['node', 'certify-local-pattern.mjs', '--skip-build', '--defer-web'],
        run: fake.run,
        env: { SYNTHETIC_BASE: '1' },
        logger: (line) => logs.push(line),
    });
    assert.ok(logs.some((line) => line.includes('Design Pattern runtime certified locally')));
    const values = parseEnvText(await readCertificateFragment(fixture.fragmentPath));
    assert.equal(values.CODENAVI_GOJUDGE_ATTESTATION, '/run/codenavi-certificates/algorithm-evidence.json', 'algorithm result preserved');
    assert.equal(values.CODENAVI_PATTERN_ATTESTATION, '/run/codenavi-certificates/pattern-evidence.json');
    assert.equal(values.CODENAVI_PATTERN_EVIDENCE_SHA256, result.evidenceDigest);
    assert.equal(values.CODENAVI_RUNTIME_IMAGE_DIGEST, result.imageDigest);

    assert.equal(fake.calls.some((call) => call.argv[0] === 'docker' && call.argv[1] === 'compose' && call.argv.includes('build')), false, '--skip-build respected');
    const activation = fake.calls.filter((call) => call.argv[0] === 'docker' && call.argv[1] === 'compose' && call.argv.includes('up'));
    assert.equal(activation.length, 1, '--defer-web skips the final activation compose up');
    assert.deepEqual(activation[0].argv.slice(-2), ['--wait', 'sandbox']);
    const runCall = fake.calls.find((call) => call.argv[0] === 'docker' && call.argv[1] === 'run');
    assert.ok(runCall.argv.includes(`${fixture.project}-sandbox`));
    assert.ok(runCall.argv.includes('CODENAVI_PATTERN_EVIDENCE=/work/.codenavi/certificates/pattern-evidence.json'));
    assert.equal(runCall.argv.includes('GO_JUDGE_METRICS_URL=http://sandbox:5052/metrics'), false);
    assert.equal(runCall.argv.includes('CODENAVI_ALGORITHM_ALL=1'), false);
    assert.ok(runCall.argv[runCall.argv.length - 1].includes('./tests/patterns/gojudge-matrix.ts'));
});

test('algorithm --all forwards the full-scan flag into the sandbox container args', async (t) => {
    const fixture = makeSubjectFixture(t);
    const evidencePath = join(fixture.certDir, 'algorithm-evidence.json');
    const fake = makeFakeRunner({ evidencePath });
    await certifyAlgorithm({
        root: fixture.root,
        envPath: fixture.envPath,
        composeFile: fixture.composeFile,
        certDir: fixture.certDir,
        fragmentPath: fixture.fragmentPath,
        argv: ['node', 'certify-local-algorithm.mjs', '--all'],
        run: fake.run,
        env: {},
        logger: () => {},
    });
    const runCall = fake.calls.find((call) => call.argv[0] === 'docker' && call.argv[1] === 'run');
    assert.ok(runCall.argv.includes('CODENAVI_ALGORITHM_ALL=1'));
    assert.ok(runCall.argv.indexOf('CODENAVI_ALGORITHM_ALL=1') < runCall.argv.indexOf(`${fixture.project}-sandbox`));
});

test('certification failures leave no new certificate and preserve other subject evidence', async (t) => {
    const commit = 'a'.repeat(40);
    const subject = (fixture) => ({
        root: fixture.root,
        envPath: fixture.envPath,
        composeFile: fixture.composeFile,
        certDir: fixture.certDir,
        fragmentPath: fixture.fragmentPath,
        argv: ['node', 'certify-local-algorithm.mjs'],
        env: {},
        logger: () => {},
    });
    const preserve = async (t, label) => {
        const fixture = makeSubjectFixture(t, { envName: `${label}.fixture` });
        await writeCertificateFragment(fixture.fragmentPath, { CODENAVI_SQL_CERT: '/run/codenavi-certificates/sql-evidence.json' });
        const before = readFileSync(fixture.fragmentPath, 'utf8');
        return { fixture, before };
    };

    // 1. Missing local env fixture blocks with exit code 2 before running any command.
    {
        const fixture = makeSubjectFixture(t, { envName: 'missing-check.fixture' });
        const missing = join(fixture.root, 'absent-settings.fixture');
        const fake = makeFakeRunner();
        await assert.rejects(
            () => certifyAlgorithm({ ...subject(fixture), envPath: missing, run: fake.run }),
            (error) => error instanceof CertificationBlockedError && error.exitCode === 2 && /prepare-local/.test(error.message),
        );
        assert.equal(fake.calls.length, 0);
        assert.equal(existsSync(fixture.fragmentPath), false);
    }

    // 2. Dirty git worktree blocks and leaves an existing other-subject fragment untouched.
    {
        const { fixture, before } = await preserve(t, 'dirty');
        const fake = makeFakeRunner({ porcelain: ' M apps/api/src/app.ts' });
        await assert.rejects(
            () => certifyAlgorithm({ ...subject(fixture), run: fake.run }),
            (error) => error instanceof CertificationBlockedError && error.exitCode === 2,
        );
        assert.deepEqual(fake.calls.map((call) => `${call.argv[0]} ${call.argv[1]}`), ['git rev-parse', 'git status']);
        assert.equal(readFileSync(fixture.fragmentPath, 'utf8'), before);
    }

    // 3. Live container image mismatch fails before executing the matrix container.
    {
        const { fixture, before } = await preserve(t, 'mismatch');
        const fake = makeFakeRunner({
            imageDigest: `sha256:${'b'.repeat(64)}`,
            containerDigest: `sha256:${'c'.repeat(64)}`,
        });
        await assert.rejects(
            () => certifyAlgorithm({ ...subject(fixture), run: fake.run }),
            /does not match certified image/,
        );
        assert.equal(fake.calls.some((call) => call.argv[0] === 'docker' && call.argv[1] === 'run'), false);
        assert.equal(readFileSync(fixture.fragmentPath, 'utf8'), before);
    }

    // 4. Child command error aborts without writing a certificate.
    {
        const { fixture, before } = await preserve(t, 'child');
        const fake = makeFakeRunner({
            evidencePath: join(fixture.certDir, 'algorithm-evidence.json'),
            failOn: (argv) => argv[0] === 'docker' && argv[1] === 'run',
        });
        await assert.rejects(
            () => certifyAlgorithm({ ...subject(fixture), run: fake.run }),
            (error) => error instanceof CommandError && error.status === 7,
        );
        assert.equal(readFileSync(fixture.fragmentPath, 'utf8'), before);
    }

    // 5. Missing matrix result fails without writing a certificate.
    {
        const { fixture, before } = await preserve(t, 'missing-result');
        const fake = makeFakeRunner({});
        await assert.rejects(() => certifyAlgorithm({ ...subject(fixture), run: fake.run }), /ENOENT/);
        assert.equal(readFileSync(fixture.fragmentPath, 'utf8'), before);
        assert.equal(
            fake.calls.some((call) => call.argv[0] === 'docker' && call.argv[1] === 'compose' && call.argv.slice(-2).join(',') === 'web,gateway'),
            false,
            'activation must not run after missing evidence',
        );
    }

    // 6. Evidence/certificate write failure preserves the previous fragment atomically.
    {
        const { fixture, before } = await preserve(t, 'write-error');
        const fake = makeFakeRunner({ evidencePath: join(fixture.certDir, 'algorithm-evidence.json') });
        await assert.rejects(
            () => certifyAlgorithm({
                ...subject(fixture),
                run: fake.run,
                writeCertificateFragment: async () => {
                    throw new Error('EIO synthetic evidence write failure');
                },
            }),
            /EIO synthetic evidence write failure/,
        );
        assert.equal(readFileSync(fixture.fragmentPath, 'utf8'), before);
        assert.equal(
            fake.calls.some((call) => call.argv[0] === 'docker' && call.argv[1] === 'compose' && call.argv.slice(-2).join(',') === 'web,gateway'),
            false,
        );
    }
});

test('certification modules never overwrite protected environment files', () => {
    for (const [name, script] of [
        ['algorithm', read('infra/scripts/certify/certify-local-algorithm.mjs')],
        ['pattern', read('infra/scripts/certify/certify-local-pattern.mjs')],
        ['common', read('infra/scripts/certify/certify-common.mjs')],
        ['sql', read('infra/scripts/certify/certify-local-sql.mjs')],
    ]) {
        assert.equal(/writeFile\s*\(\s*envPath/.test(script), false, `${name}: must never overwrite envPath`);
        assert.equal(/writeFile\s*\([^)]*['"]\.env/.test(script), false, `${name}: must never target a .env file`);
        assert.equal(script.includes('writeFile(envPath'), false, `${name}: must not write envPath`);
    }
    const common = read('infra/scripts/certify/certify-common.mjs');
    assert.match(common, /writeCertificateFragment/);
    assert.match(common, /buildComposeEnvironment/);
    assert.match(common, /CODENAVI_WORKTREE_DIRTY=0/);
    assert.match(common, /\^\[0-9a-f\]\{40\}\$/);
    for (const script of [read('infra/scripts/certify/certify-local-algorithm.mjs'), read('infra/scripts/certify/certify-local-pattern.mjs')]) {
        assert.equal(script.includes('writeFile'), false);
    }
    assert.match(sql, /CERTIFICATE_FRAGMENT_NAME/);
    assert.match(sql, /writeCertificateFragment\(fragmentPath, updates\)/);
    assert.match(sql, /buildComposeEnvironment\(process\.env,/);
    assert.match(sql, /env: composeEnv/);
});

test('local env helper merges certificate fragments atomically and refuses protected .env targets', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'codenavi-certificate-fragment-'));
    try {
        assert.equal(isProtectedEnvPath(join(dir, '.env')), true);
        assert.equal(isProtectedEnvPath(join(dir, '.env.local')), true);
        assert.equal(isProtectedEnvPath(join(dir, CERTIFICATE_FRAGMENT_NAME)), false);
        assert.throws(() => assertCertificateFragmentPath(join(dir, '.env')), /protected environment file/i);
        await assert.rejects(() => writeCertificateFragment(join(dir, '.env'), { CODENAVI_SOURCE_COMMIT: 'a'.repeat(40) }), /protected environment file/i);
        await assert.rejects(() => writeCertificateFragment(join(dir, '.env.local'), { CODENAVI_SOURCE_COMMIT: 'a'.repeat(40) }), /protected environment file/i);
        assert.equal(existsSync(join(dir, '.env')), false);
        assert.equal(existsSync(join(dir, '.env.local')), false);

        const untouchedFixture = join(dir, 'existing-env.fixture');
        const untouchedBytes = 'COMPOSE_PROJECT_NAME=fixture\n';
        writeFileSync(untouchedFixture, untouchedBytes, { mode: 0o600 });

        assert.equal(
            mergeEnvFragment('KEEP=one\nOVERRIDE=old\n', { OVERRIDE: 'new', ADDED: 'two' }),
            'ADDED=two\nKEEP=one\nOVERRIDE=new\n',
        );
        assert.deepEqual(
            parseEnvText('# comment\nQUOTED="x y"\nSINGLE=\'z\'\nEMPTY=\n'),
            { QUOTED: 'x y', SINGLE: 'z', EMPTY: '' },
        );
        assert.deepEqual(
            buildComposeEnvironment({ BASE: 'base', OVERRIDE: 'shell' }, 'FROM_FRAGMENT=yes\nOVERRIDE=fragment\n', { EXTRA: 'cert' }),
            { BASE: 'base', OVERRIDE: 'fragment', FROM_FRAGMENT: 'yes', EXTRA: 'cert' },
        );

        const fragmentPath = join(dir, 'nested', CERTIFICATE_FRAGMENT_NAME);
        const first = await writeCertificateFragment(fragmentPath, {
            CODENAVI_SOURCE_COMMIT: 'a'.repeat(40),
            CODENAVI_SQL_CERT: '/run/codenavi-certificates/sql-evidence.json',
        });
        assert.deepEqual(first.values, {
            CODENAVI_SOURCE_COMMIT: 'a'.repeat(40),
            CODENAVI_SQL_CERT: '/run/codenavi-certificates/sql-evidence.json',
        });
        const second = await writeCertificateFragment(fragmentPath, {
            CODENAVI_PATTERN_ATTESTATION: '/run/codenavi-certificates/pattern-evidence.json',
            CODENAVI_SOURCE_COMMIT: 'b'.repeat(40),
        });
        assert.deepEqual(second.values, {
            CODENAVI_PATTERN_ATTESTATION: '/run/codenavi-certificates/pattern-evidence.json',
            CODENAVI_SOURCE_COMMIT: 'b'.repeat(40),
            CODENAVI_SQL_CERT: '/run/codenavi-certificates/sql-evidence.json',
        });
        assert.equal(await readCertificateFragment(fragmentPath), second.text);
        assert.deepEqual(readdirSync(join(dir, 'nested')), [CERTIFICATE_FRAGMENT_NAME]);
        if (process.platform !== 'win32') assert.equal(statSync(fragmentPath).mode & 0o777, 0o600);
        await assert.rejects(() => writeCertificateFragment(fragmentPath, { CODENAVI_BAD: 'line1\nline2' }), /single line/);
        assert.equal(await readCertificateFragment(fragmentPath), second.text, 'failed atomic write leaves prior fragment intact');
        assert.equal(readFileSync(untouchedFixture, 'utf8'), untouchedBytes);
    } finally {
        rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
});

// --- SQL and content assumptions stay separate by subject ------------------

test('SQL certification keeps host-matching bind mounts, current content paths and verified source evidence', () => {
    assert.match(sql, /process\.platform === 'win32'/);
    assert.match(sql, /CODENAVI_SQL_SLOT_ROOT must be an existing absolute Linux directory/);
    assert.match(sql, /statSync\(sqlSlotRoot\)\.mode & 0o077/);
    assert.ok(sql.includes("'-v', `${dockerPath(sqlSlotRoot)}:${sqlSlotRoot}`"), 'sibling SQL containers must share the identical host path');
    assert.ok(sql.includes("'--catalog', `${containerRoot}/content/problems/sql`"));
    assert.match(sql, /'GIT_OPTIONAL_LOCKS=0'/);
    assert.match(sql, /'--source-commit', commit/);
    assert.match(sql, /raw\.sourceTreeVerified !== true/);
    assert.match(sql, /raw\.sourceCommit !== commit/);
    assert.match(sql, /raw\.parallelism > 4/);
    assert.match(sql, /raw\.checks\.length !== 32/);
    assert.doesNotMatch(sql, /CODENAVI_SQL_SLOT_VOLUME|sqlVolume|_sql_slots|\/var\/lib\/codenavi-sql\/slots/);
});

test('SQL certification catalog assumptions match all current manifests and both dialect payloads', () => {
    const catalogRoot = resolve(root, 'content/problems/sql');
    const entries = readdirSync(catalogRoot, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && /^\d\d-/.test(entry.name))
        .map((entry) => entry.name)
        .sort();
    assert.equal(entries.length, 32);
    for (const id of entries) {
        const manifest = JSON.parse(readFileSync(join(catalogRoot, id, 'manifest.json'), 'utf8'));
        assert.ok(Array.isArray(manifest.testcases) && manifest.testcases.length > 0, id);
        for (const dialect of ['postgresql', 'mysql']) {
            assert.equal(typeof manifest.referenceSolutions[dialect], 'string', `${id}/${dialect} reference`);
            assert.ok(Array.isArray(manifest.mutantSolutions[dialect]) && manifest.mutantSolutions[dialect].length > 0, `${id}/${dialect} mutants`);
            assert.equal(manifest.sql.dialects[dialect].dialect, dialect, `${id}/${dialect} spec`);
            for (const testcase of manifest.testcases) {
                assert.ok(Array.isArray(testcase.input[dialect].schema), `${id}/${dialect}/${testcase.id} schema`);
                assert.ok(Array.isArray(testcase.input[dialect].seed), `${id}/${dialect}/${testcase.id} seed`);
                assert.ok(testcase.expected[dialect], `${id}/${dialect}/${testcase.id} expected`);
            }
        }
    }
});

test('the pattern matrix has resolvable imports and its catalog assumptions match current content', () => {
    assert.match(matrix, /^import assert from 'node:assert\/strict';/m);
    assert.match(matrix, /from '\.\.\/\.\.\/packages\/judge-patterns\/src\/types\.ts'/);
    assert.match(matrix, /join\(root, 'content\/problems\/design-patterns'\)/);
    assert.doesNotMatch(matrix, /join\(root, 'problems\/design-patterns'\)/);
    assert.match(matrix, /1\\\.14\\\.0/);
    assert.match(matrix, /sandbox\.seccomp, true/);
    assert.match(matrix, /sandbox\.fixSymlinkEscape, true/);

    const catalogRoot = resolve(root, 'content/problems/design-patterns');
    const entries = readdirSync(catalogRoot, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && /^\d\d-/.test(entry.name))
        .map((entry) => entry.name)
        .sort();
    assert.equal(entries.length, 15);
    let pairs = 0;
    let mutants = 0;
    for (const id of entries) {
        const manifest = JSON.parse(readFileSync(join(catalogRoot, id, 'problem.json'), 'utf8'));
        assert.deepEqual([...manifest.runtimes].sort(), [...PATTERN_RUNTIMES].sort(), id);
        for (const runtime of PATTERN_RUNTIMES) {
            pairs += 1;
            assert.equal(typeof manifest.referenceSolutions[runtime], 'string', `${id}/${runtime} reference`);
            assert.equal(manifest.mutantSolutions[runtime].length, 2, `${id}/${runtime} mutants`);
            mutants += manifest.mutantSolutions[runtime].length;
        }
        assert.equal(manifest.designPattern.version, 1, id);
        assert.ok(Array.isArray(manifest.testcases) && manifest.testcases.length > 0, id);
    }
    assert.equal(pairs, 60);
    assert.equal(mutants, 120);
});

test('the pattern matrix parses as ESM after type stripping without executing the runner', () => {
    const parser = `
        import { readFileSync } from 'node:fs';
        import { stripTypeScriptTypes } from 'node:module';
        import { SourceTextModule } from 'node:vm';
        const filename = process.argv[1];
        const source = readFileSync(filename, 'utf8');
        new SourceTextModule(stripTypeScriptTypes(source, { mode: 'strip' }), { identifier: filename });
    `;
    const result = spawnSync(process.execPath, [
        '--experimental-vm-modules',
        '--input-type=module',
        '--eval',
        parser,
        resolve(root, 'tests/patterns/gojudge-matrix.ts'),
    ], { encoding: 'utf8' });
    assert.equal(result.status, 0, `Pattern matrix ESM parse failed:\n${result.stdout}\n${result.stderr}`);
});

test('the aggregate local judge gate preserves current capability contracts and activation order', () => {
    const required = [
        ['stdin_stdout', 'cpp'], ['stdin_stdout', 'python'], ['function', 'java'],
        ['class_sequence', 'javascript'], ['sql_query', 'postgresql'], ['sql_query', 'mysql'],
        ['system_design', 'sysdesign_sim'], ['design_pattern', 'cpp'], ['design_pattern', 'python'],
        ['design_pattern', 'java'], ['design_pattern', 'javascript'],
    ];
    for (const [mode, runtime] of required) {
        assert.ok(judges.includes(`['${mode}', '${runtime}']`), `missing ${mode}/${runtime}`);
    }
    assert.match(judges, /entry\.mode === mode && entry\.runtimeId === runtimeId && entry\.available/);
    const sqlStep = judges.indexOf("'infra/scripts/certify/certify-local-sql.mjs'");
    const patternStep = judges.indexOf("'infra/scripts/certify/certify-local-pattern.mjs'");
    const algorithmStep = judges.indexOf("'infra/scripts/certify/certify-local-algorithm.mjs'");
    assert.ok(sqlStep >= 0 && sqlStep < patternStep && patternStep < algorithmStep);
    assert.match(judges, /\/codenavi\/api\/v1\/judging\/capabilities/);

    const pkg = JSON.parse(read('package.json'));
    assert.deepEqual({
        algorithm: pkg.scripts['certify:algorithm:local'],
        sql: pkg.scripts['certify:sql:local'],
        pattern: pkg.scripts['certify:pattern:local'],
        judges: pkg.scripts['certify:judges:local'],
    }, {
        algorithm: 'node infra/scripts/certify/certify-local-algorithm.mjs',
        sql: 'node infra/scripts/certify/certify-local-sql.mjs',
        pattern: 'node infra/scripts/certify/certify-local-pattern.mjs',
        judges: 'node infra/scripts/certify/certify-local-judges.mjs',
    });
});
