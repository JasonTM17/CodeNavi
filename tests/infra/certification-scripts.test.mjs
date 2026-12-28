import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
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

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const read = (path) => readFileSync(resolve(root, path), 'utf8');
const algorithm = read('infra/scripts/certify/certify-local-algorithm.mjs');
const pattern = read('infra/scripts/certify/certify-local-pattern.mjs');
const sql = read('infra/scripts/certify/certify-local-sql.mjs');
const judges = read('infra/scripts/certify/certify-local-judges.mjs');
const matrix = read('tests/patterns/gojudge-matrix.ts');

test('shared certification command preserves argv, trims output and omits arguments from errors', () => {
    const run = createLocalCommand(root);
    const value = 'mẫu a & b';
    assert.equal(run([process.execPath, '-e', 'console.log(process.env.SAMPLE, process.argv[1])', value],
        { env: { SAMPLE: 'fixture' } }), 'fixture ' + value);
    assert.throws(() => run([process.execPath, '-e', 'process.exit(7)', 'private-canary']),
        (error) => error.message.endsWith('(7)') && !error.message.includes('private-canary'));
});

test('algorithm and pattern certification use current workspace links and project-scoped Docker resources', () => {
    for (const [name, script] of [['algorithm', algorithm], ['pattern', pattern]]) {
        assert.match(script, /algorithm: '\/work\/packages\/judge-algorithm'/, name);
        assert.match(script, /api: '\/work\/apps\/api'/, name);
        assert.match(script, /web: '\/work\/apps\/web'/, name);
        assert.match(script, /patterns: '\/work\/packages\/judge-patterns'/, name);
        assert.match(script, /sysdesign: '\/work\/packages\/judge-sysdesign'/, name);
        assert.doesNotMatch(script, /backend: '\/work\/backend'|frontend: '\/work\/frontend'/, name);
        assert.match(script, /const sandboxImage = `\$\{project\}-sandbox`/, name);
        assert.match(script, /const network = `\$\{project\}_control`/, name);
        assert.doesNotMatch(script, /['"]codenavi-sandbox['"]|['"]codenavi_control['"]/, name);
        assert.match(script, /'--tmpfs', `\$\{containerRoot\}\/node_modules`/, name);
        assert.match(script, /'CODENAVI_WORKTREE_DIRTY=0'/, name);
        assert.match(script, /git\(\['status', '--porcelain'\]\) !== ''/, name);
        assert.match(script, /\^\[0-9a-f\]\{40\}\$/, name);
    }
    assert.match(algorithm, /CODENAVI_GOJUDGE_ATTESTATION: '\/run\/codenavi-certificates\/algorithm-evidence\.json'/);
    assert.match(algorithm, /CODENAVI_GOJUDGE_EVIDENCE_SHA256: evidenceDigest/);
    assert.match(pattern, /CODENAVI_PATTERN_ATTESTATION: '\/run\/codenavi-certificates\/pattern-evidence\.json'/);
    assert.match(pattern, /CODENAVI_PATTERN_EVIDENCE_SHA256: evidenceDigest/);
});

test('certification scripts write a merged certificate fragment without rewriting protected .env files', () => {
    assert.equal(CERTIFICATE_FRAGMENT_NAME, 'local-certification.fragment');
    assert.doesNotMatch(CERTIFICATE_FRAGMENT_NAME, /^\.env/);
    for (const [name, script] of [['algorithm', algorithm], ['pattern', pattern], ['sql', sql]]) {
        assert.match(script, /CERTIFICATE_FRAGMENT_NAME/, `${name}: shared fragment name`);
        assert.match(script, /writeCertificateFragment\(fragmentPath, updates\)/, `${name}: fragment writer`);
        assert.match(script, /buildComposeEnvironment\(process\.env,/, `${name}: process env for Compose`);
        assert.match(script, /env: composeEnv/, `${name}: Compose invocation receives certificate env`);
        assert.doesNotMatch(script, /writeFile\s*\(\s*envPath/, `${name}: must never overwrite .env`);
        assert.doesNotMatch(script, /writeFile\s*\([^)]*['"]\.env/, `${name}: must never target a .env file`);
        assert.ok(!script.includes('writeFile(envPath'), `${name}: must not write envPath`);
    }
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
        assert.equal(readFileSync(untouchedFixture, 'utf8'), untouchedBytes);
    } finally {
        rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
});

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
    assert.match(judges, /\/codenavi\/api\/v1\/capabilities/);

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

test('algorithm certification forwards the full scan flag into the evidence container', () => {
    assert.match(algorithm, /process\.argv\.includes\('--all'\)/, 'the wrapper must read --all');
    const runArgs = algorithm.slice(algorithm.indexOf('const runArgs = ['));
    assert.match(
        runArgs,
        /\.\.\.\(fullScan \? \['-e', 'CODENAVI_ALGORITHM_ALL=1'\] : \[\]\)/,
        'the env must be conditional so the default run stays fast',
    );
    assert.ok(runArgs.includes('CODENAVI_ALGORITHM_ALL=1'), 'the full scan flag must reach the matrix container');
    assert.ok(
        runArgs.indexOf('CODENAVI_ALGORITHM_ALL=1') < runArgs.indexOf('sandboxImage,'),
        'the forwarded env must precede the image argument',
    );
});
