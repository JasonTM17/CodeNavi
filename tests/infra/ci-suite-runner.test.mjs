import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
    extractCatalog,
    globToRegExp,
    isSuiteTriggered,
    parseRunnerCounts,
    resolveChangedFiles,
    runSuiteCommand,
} from '../../infra/scripts/gates/ci-suite-runner.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const runnerScript = resolve(root, 'infra/scripts/gates/ci-suite-runner.mjs');
const gateScript = resolve(root, 'infra/scripts/gates/ci-evidence-gate.mjs');
const SHA = 'a'.repeat(40);

function tempDir(t) {
    const dir = mkdtempSync(join(os.tmpdir(), 'cn-ci-runner-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    return dir;
}

function writeNodeTestFile(path, count) {
    const lines = ["import test from 'node:test';", "import assert from 'node:assert/strict';"];
    for (let i = 1; i <= count; i++) lines.push(`test('case ${i}', () => { assert.equal(1 + 1, 2); });`);
    writeFileSync(path, lines.join('\n'), 'utf8');
}

function runProcess(cmd, args) {
    const env = { ...process.env, PYTHONDONTWRITEBYTECODE: '1' };
    delete env.NODE_TEST_CONTEXT;
    return spawnSync(cmd, args, { encoding: 'utf8', env, timeout: 120_000 });
}

test('globToRegExp handles ** across zero or more segments, * within segment and literal regex chars', () => {
    const cases = [
        ['apps/web/**', 'apps/web', true],
        ['apps/web/**', 'apps/web/src/main.mjs', true],
        ['apps/web/**', 'apps/webapi/x.mjs', false],
        ['packages/**', 'packages/contracts/openapi/route-catalog-v1.json', true],
        ['workers/sql/**/contracts/**', 'workers/sql/contracts/a.py', true],
        ['workers/sql/**/contracts/**', 'workers/sql/src/codenavi_sql/contracts/codec.py', true],
        ['workers/sql/**/contracts/**', 'workers/sql/src/codenavi_sql/execution/executor.py', false],
        ['packages/judge-*/**', 'packages/judge-algorithm/src/x.ts', true],
        ['packages/judge-*/**', 'packages/judgepatterns/x.ts', false],
        ['package.json', 'package.json', true],
        ['package.json', 'packages/package.json', false],
        ['tests/sql/test_contract_transport.py', 'tests/sql/test_contract_transport.py', true],
        ['tests/sql/test_contract_transport.py', 'tests/sql/test_contract_transportXpy', false],
        ['content/game/**', 'content/game/campaign.json', true],
    ];
    for (const [pattern, target, expected] of cases) {
        assert.equal(globToRegExp(pattern).test(target), expected, `${pattern} vs ${target}`);
    }
});

test('parseRunnerCounts handles TAP/spec, JUnit XML, Python unittest, Go and unknown output honestly', (t) => {
    const dir = tempDir(t);
    const file = join(dir, 'sample.test.mjs');
    writeNodeTestFile(file, 3);
    const spec = runProcess(process.execPath, ['--test', file]);
    assert.equal(spec.status, 0);
    assert.deepEqual(parseRunnerCounts(`${spec.stdout}\n${spec.stderr}`), { tests: 3, pass: 3, fail: 0, skipped: 0, todo: 0 });

    const junit = '<testsuites><testsuite name="a" tests="3"><testcase name="1"/><testcase name="2"><skipped/></testcase><testcase name="3"><failure message="x"/></testcase></testsuite><testsuite name="b" tests="2"><testcase name="4"/><testcase name="5"/></testsuite></testsuites>';
    assert.deepEqual(parseRunnerCounts(junit), { tests: 5, pass: 3, fail: 1, skipped: 1, todo: 0 });

    assert.deepEqual(parseRunnerCounts('......\nRan 6 tests in 0.042s\n\nOK (skipped=1)\n'), { tests: 6, pass: 5, fail: 0, skipped: 1, todo: 0 });
    assert.deepEqual(parseRunnerCounts('EFs...\nRan 7 tests in 1.00s\n\nFAILED (failures=1, errors=1, skipped=1)\n'), { tests: 7, pass: 4, fail: 2, skipped: 1, todo: 0 });

    const goOut = '=== RUN   TestA\n--- PASS: TestA (0.01s)\n=== RUN   TestB\n--- FAIL: TestB (0.02s)\n=== RUN   TestC\n    --- SKIP: TestC (0.00s)\nFAIL\nFAIL\tcodenavi.test\t0.1s\n';
    assert.deepEqual(parseRunnerCounts(goOut), { tests: 3, pass: 1, fail: 1, skipped: 1, todo: 0 });

    assert.equal(parseRunnerCounts('tsc compiled with 0 errors\n').tests, null);
});

test('isSuiteTriggered and resolveChangedFiles fail safe toward running all suites when diff unavailable', (t) => {
    const browser = { id: 'web-p', pathPatterns: ['apps/web/**'] };
    assert.equal(isSuiteTriggered(browser, ['apps/web/src/main.mjs']), true);
    assert.equal(isSuiteTriggered(browser, ['docs/README.md']), false);
    assert.equal(isSuiteTriggered(browser, null), true);

    const dir = tempDir(t);
    const listFile = join(dir, 'changed.txt');
    writeFileSync(listFile, 'docs/README.md\r\napps/web/src/x.mjs\r\n', 'utf8');
    assert.deepEqual(resolveChangedFiles({ changedFilesPath: listFile }), ['docs/README.md', 'apps/web/src/x.mjs']);
    assert.equal(resolveChangedFiles({ baseSha: '0'.repeat(40), headSha: SHA }), null);
});

function makeFixtureWorkspace(t) {
    const dir = tempDir(t);
    const a = join(dir, 'a.test.mjs');
    const b = join(dir, 'b.test.mjs');
    writeNodeTestFile(a, 2);
    writeNodeTestFile(b, 3);
    const catalog = {
        policyVersion: 1,
        suites: [
            { id: 'suite-a', required: true, allowSkipped: false, pathPatterns: ['apps/web/**'], commands: [`node --test "${a}"`] },
            { id: 'suite-b', required: true, allowSkipped: false, pathPatterns: ['apps/web/**'], commands: [`node --test "${b}"`] },
            { id: 'zero-suite', required: true, allowSkipped: false, commands: ['node -e "console.log(\'built only\')"'] },
            { id: 'fake-green-suite', required: true, allowSkipped: false, commands: ['node -e "console.log(\'ℹ tests 2\'); console.log(\'ℹ fail 2\'); process.exit(0)"'] },
            { id: 'exit1-suite', required: true, allowSkipped: false, commands: ['node -e "process.exit(1)"'] },
        ],
    };
    const catalogPath = join(dir, 'catalog.json');
    writeFileSync(catalogPath, JSON.stringify(catalog), 'utf8');
    return { dir, catalogPath };
}

function runRunnerAndGate(ws, extraRunnerArgs, evidenceSuffix = 'ev') {
    const manifestPath = join(ws.dir, `manifest-${evidenceSuffix}.json`);
    const evidenceDir = join(ws.dir, evidenceSuffix);
    const runner = runProcess(process.execPath, [
        runnerScript,
        '--catalog-json', ws.catalogPath,
        '--manifest-out', manifestPath,
        '--evidence-dir', evidenceDir,
        '--sha', SHA,
        ...extraRunnerArgs,
    ]);
    const gate = runProcess(process.execPath, [
        gateScript,
        '--manifest', manifestPath,
        '--evidence-dir', evidenceDir,
        '--expected-sha', SHA,
    ]);
    return { runner, gate, manifestPath, evidenceDir };
}

test('runner produces real evidence accepted by ci-evidence-gate on all-pass suites', (t) => {
    const ws = makeFixtureWorkspace(t);
    const { runner, gate, evidenceDir } = runRunnerAndGate(ws, ['--batch-suites', 'suite-a,suite-b', '--no-diff-guard']);
    assert.equal(runner.status, 0, runner.stderr + runner.stdout);
    assert.equal(gate.status, 0, gate.stdout + gate.stderr);
    assert.match(gate.stdout, /PASS ci-evidence-gate/);
    const rec = JSON.parse(readFileSync(join(evidenceDir, 'suite-b.json'), 'utf8'));
    assert.equal(rec.tests, 3);
    assert.equal(rec.pass, 3);
    assert.equal(rec.exitCode, 0);
    assert.equal(rec.contractVersion, 1);
    assert.match(rec.fixtureDigest, /^[0-9a-f]{64}$/);
    const manifest = JSON.parse(readFileSync(join(ws.dir, 'manifest-ev.json'), 'utf8'));
    assert.equal(manifest.policy.fixtureDigest, rec.fixtureDigest);
    assert.equal(manifest.policy.contractVersion, 1);
    assert.equal(manifest.policy.requireFixtureParity, true);
});

test('gate blocks cross-stack fixture digest/contractVersion drift from runner evidence', (t) => {
    const ws = makeFixtureWorkspace(t);
    const okRun = runRunnerAndGate(ws, ['--batch-suites', 'suite-a,suite-b', '--no-diff-guard'], 'parity-ev');
    assert.equal(okRun.gate.status, 0, okRun.gate.stdout + okRun.gate.stderr);
    const suiteBPath = join(okRun.evidenceDir, 'suite-b.json');
    const suiteAPath = join(okRun.evidenceDir, 'suite-a.json');
    const suiteA = JSON.parse(readFileSync(suiteAPath, 'utf8'));

    const digestDrift = JSON.parse(readFileSync(suiteBPath, 'utf8'));
    digestDrift.fixtureDigest = 'f'.repeat(64);
    writeFileSync(suiteBPath, JSON.stringify(digestDrift, null, 2));
    const digestGate = runProcess(process.execPath, [gateScript, '--manifest', okRun.manifestPath, '--evidence-dir', okRun.evidenceDir, '--expected-sha', SHA]);
    assert.equal(digestGate.status, 1);
    assert.match(digestGate.stdout, /FIXTURE_PARITY_MISMATCH suite=suite-b/);

    const versionDrift = JSON.parse(readFileSync(suiteBPath, 'utf8'));
    versionDrift.fixtureDigest = suiteA.fixtureDigest;
    versionDrift.contractVersion = 2;
    writeFileSync(suiteBPath, JSON.stringify(versionDrift, null, 2));
    const versionGate = runProcess(process.execPath, [gateScript, '--manifest', okRun.manifestPath, '--evidence-dir', okRun.evidenceDir, '--expected-sha', SHA]);
    assert.equal(versionGate.status, 1);
    assert.match(versionGate.stdout, /CONTRACT_VERSION_MISMATCH suite=suite-b/);
});

test('TC-95 live gate wiring blocks MISSING_SUITE, ZERO_TESTS, hidden fail and SUITE_EXIT_NONZERO even when runner exits 0', (t) => {
    const ws = makeFixtureWorkspace(t);

    const okRun = runRunnerAndGate(ws, ['--batch-suites', 'suite-a,suite-b', '--no-diff-guard'], 'drop-ev');
    assert.equal(okRun.gate.status, 0);
    // Drop suite-b completely (both json and log so .log fallback cannot reconstruct it)
    rmSync(join(okRun.evidenceDir, 'suite-b.json'));
    rmSync(join(okRun.evidenceDir, 'suite-b.log'));
    const droppedGate = runProcess(process.execPath, [gateScript, '--manifest', okRun.manifestPath, '--evidence-dir', okRun.evidenceDir, '--expected-sha', SHA]);
    assert.equal(droppedGate.status, 1);
    assert.match(droppedGate.stdout, /MISSING_SUITE suite=suite-b/);

    for (const [suiteId, reason] of [['zero-suite', 'ZERO_TESTS'], ['fake-green-suite', 'UNEXPECTED_FAILURES'], ['exit1-suite', 'SUITE_EXIT_NONZERO']]) {
        const { runner, gate } = runRunnerAndGate(ws, ['--run-suite', suiteId, '--no-diff-guard'], `neg-${suiteId}`);
        assert.equal(runner.status, 0, `runner must finish evidence collection: ${runner.stderr}`);
        assert.equal(gate.status, 1, `${suiteId} must be blocked by gate: ${gate.stdout}`);
        assert.match(gate.stdout, new RegExp(reason));
    }
});

test('path diff guard selects matching suites and includes them in manifest; missing base fails safe to running all', (t) => {
    const ws = makeFixtureWorkspace(t);
    const changedFile = join(ws.dir, 'changed.txt');
    writeFileSync(changedFile, 'docs/README.md\n', 'utf8');

    const noneTriggered = runRunnerAndGate(ws, ['--batch-suites', 'suite-a,suite-b', '--changed-files', changedFile], 'docs-only');
    assert.equal(noneTriggered.runner.status, 0);
    assert.equal(noneTriggered.gate.status, 0, noneTriggered.gate.stdout);
    assert.match(noneTriggered.gate.stdout, /suites=0/);
    assert.equal(existsSync(join(noneTriggered.evidenceDir, 'suite-a.json')), false);

    writeFileSync(changedFile, 'apps/web/src/app.mjs\n', 'utf8');
    const webTriggered = runRunnerAndGate(ws, ['--batch-suites', 'suite-a,suite-b', '--changed-files', changedFile], 'web-only');
    assert.equal(webTriggered.gate.status, 0, webTriggered.gate.stdout);
    assert.equal(existsSync(join(webTriggered.evidenceDir, 'suite-a.json')), true);
    assert.equal(existsSync(join(webTriggered.evidenceDir, 'suite-b.json')), true);
    const manifest = JSON.parse(readFileSync(webTriggered.manifestPath, 'utf8'));
    assert.deepEqual(manifest.suites.map((s) => s.id), ['suite-a', 'suite-b']);

    const failSafe = runRunnerAndGate(ws, ['--batch-suites', 'suite-a,suite-b', '--base-sha', '0'.repeat(40), '--head-sha', SHA], 'zero-base');
    assert.equal(failSafe.runner.status, 0);
    assert.match(failSafe.runner.stdout, /fail-safe running ALL requested candidate suites/);
    assert.equal(failSafe.gate.status, 0, failSafe.gate.stdout);
});

test('canonical doc catalog parses via runner extractCatalog and matches required shape', () => {
    const doc = readFileSync(join(root, 'docs/ci-evidence-matrix.md'), 'utf8');
    const catalog = extractCatalog(doc);
    assert.equal(catalog.policyVersion, 1);
    assert.ok(catalog.suites.length >= 20);
    assert.ok(catalog.suites.every((s) => s.required === true && s.commands.length > 0));
});

test('runSuiteCommand junitXmlDir wipes stale XML, sums fresh Gradle XML and blocks zero-XML runs', (t) => {
    const dir = tempDir(t);
    const xmlDir = join(dir, 'app/build/test-results/testDebugUnitTest');
    mkdirSync(xmlDir, { recursive: true });
    writeFileSync(join(xmlDir, 'TEST-stale.xml'), '<testsuite name="stale"><testcase name="s1"/><testcase name="s2"/></testsuite>', 'utf8');

    const writeXmlScript = [
        "const fs=require('node:fs');",
        `const d=${JSON.stringify(xmlDir)};`,
        "fs.writeFileSync(d+'/TEST-a.xml','<testsuite name=\"a\" tests=\"2\"><testcase name=\"1\"/><testcase name=\"2\"><failure message=\"boom\"/></testcase></testsuite>');",
        "fs.writeFileSync(d+'/TEST-b.xml','<testsuite name=\"b\" tests=\"2\"><testcase name=\"3\"/><testcase name=\"4\"><skipped/></testcase></testsuite>');",
    ].join('');
    const suite = {
        id: 'android-junit-fixture',
        junitXmlDir: 'app/build/test-results/testDebugUnitTest',
        commands: [`node -e "${writeXmlScript.replace(/"/g, '\\"')}"`],
    };
    // Use spawnImpl-free real run via a script file to avoid shell quoting issues.
    const scriptPath = join(dir, 'emit-xml.cjs');
    writeFileSync(scriptPath, writeXmlScript, 'utf8');
    suite.commands = [`node "${scriptPath}"`];
    const failed = runSuiteCommand(suite, { cwd: dir, sha: SHA });
    assert.equal(failed.record.exitCode, 0);
    assert.equal(failed.record.tests, 4, 'stale 2-case XML must have been deleted before run');
    assert.equal(failed.record.pass, 2);
    assert.equal(failed.record.fail, 1);
    assert.equal(failed.record.skipped, 1);
    assert.equal(existsSync(join(xmlDir, 'TEST-stale.xml')), false);
    assert.match(failed.log, /# junitXmlFiles=2 tests=4 fail=1 skipped=1/);

    // A run that exits 0 but produces no XML must yield tests=0 so gate blocks ZERO_TESTS.
    rmSync(join(xmlDir, 'TEST-a.xml'), { force: true });
    rmSync(join(xmlDir, 'TEST-b.xml'), { force: true });
    const empty = runSuiteCommand({ ...suite, commands: ['node -e "process.exit(0)"'] }, { cwd: dir, sha: SHA });
    assert.equal(empty.record.exitCode, 0);
    assert.equal(empty.record.tests, 0);
});

test('runSuiteCommand junitXmlDirs wipes stale XML in every module dir and sums fresh Gradle XML', (t) => {
    const dir = tempDir(t);
    const relDirs = ['platform/build/test-results/test', 'contract-tests/build/test-results/test'];
    for (const rel of relDirs) {
        mkdirSync(join(dir, rel), { recursive: true });
        writeFileSync(join(dir, rel, 'TEST-stale.xml'), '<testsuite name="stale"><testcase name="s1"/><testcase name="s2"/></testsuite>', 'utf8');
    }
    const emitPath = join(dir, 'emit-multi-xml.cjs');
    writeFileSync(emitPath, [
        "const fs=require('node:fs');",
        `fs.writeFileSync(${JSON.stringify(join(dir, relDirs[0], 'TEST-a.xml'))}, '<testsuite name="a" tests="2"><testcase name="1"/><testcase name="2"><failure message="boom"/></testcase></testsuite>');`,
        `fs.writeFileSync(${JSON.stringify(join(dir, relDirs[1], 'TEST-b.xml'))}, '<testsuite name="b" tests="1"><testcase name="3"/></testsuite>');`,
    ].join(''), 'utf8');
    const suite = { id: 'spring-junit-fixture', junitXmlDirs: relDirs, commands: [`node "${emitPath}"`] };
    const result = runSuiteCommand(suite, { cwd: dir, sha: SHA });
    assert.equal(result.record.exitCode, 0);
    assert.equal(result.record.tests, 3);
    assert.equal(result.record.pass, 2);
    assert.equal(result.record.fail, 1);
    assert.equal(result.record.skipped, 0);
    for (const rel of relDirs) assert.equal(existsSync(join(dir, rel, 'TEST-stale.xml')), false);
    assert.match(result.log, /# junitXmlFiles=2 tests=3 fail=1 skipped=0/);
});

test('runSuiteCommand rewrites ./gradlew for Windows shells and catalog Go commands use -v', () => {
    const calls = [];
    const fakeSpawn = (cmd) => { calls.push(cmd); return { status: 0, stdout: '', stderr: '' }; };
    runSuiteCommand({ id: 'gradlew-fixture', commands: ['./gradlew :app:assembleDebug'] }, { cwd: root, sha: SHA, spawnImpl: fakeSpawn });
    if (process.platform === 'win32') {
        assert.equal(calls[0], 'gradlew.bat :app:assembleDebug');
    } else {
        assert.equal(calls[0], './gradlew :app:assembleDebug');
    }
    const catalog = extractCatalog(readFileSync(join(root, 'docs/ci-evidence-matrix.md'), 'utf8'));
    for (const id of ['go-vet-test', 'go-race', 'go-integration']) {
        const s = catalog.suites.find((item) => item.id === id);
        assert.ok(s.commands.some((c) => c.includes('go test') && c.includes('-v')), `${id} must pass -v so parseGoTestCounts sees --- PASS lines`);
    }
});

test('canonical catalog wires Spring unit/arch suite for spring-jvm and contracts-compat includes fixture parity', () => {
    const catalog = extractCatalog(readFileSync(join(root, 'docs/ci-evidence-matrix.md'), 'utf8'));
    assert.ok(catalog.workflow.jobs.includes('spring-jvm'));
    const springUnit = catalog.suites.find((s) => s.id === 'spring-unit-arch');
    assert.ok(springUnit);
    assert.equal(springUnit.commandDir, 'apps/server');
    assert.ok(springUnit.commands.some((c) => c.includes('./gradlew test') && c.includes(':app:bootJar')));
    assert.ok(Array.isArray(springUnit.junitXmlDirs) && springUnit.junitXmlDirs.length === 6);
    const compat = catalog.suites.find((s) => s.id === 'contracts-compat');
    assert.ok(compat.commands.some((c) => c.includes('tests/contracts/fixture-parity.test.mjs')));
});
