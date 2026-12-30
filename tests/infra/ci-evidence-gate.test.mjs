// TC-95 / Phase 95: offline CI evidence gate tests. Uses only OS temp fixtures,
// real child-process CLI invocations and read-only repo workflow/catalog audits.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
    evaluateEvidence,
    loadEvidenceFromDir,
    parseJUnitSummary,
    parseLogEvidence,
    parseTapSummary,
    REASON_CODES,
} from '../../infra/scripts/gates/ci-evidence-gate.mjs';
import { parseRunnerCounts } from '../../infra/scripts/gates/ci-suite-runner.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const gateScript = resolve(root, 'infra/scripts/gates/ci-evidence-gate.mjs');
const SHA_A = 'a'.repeat(40);
const SHA_B = 'b'.repeat(40);
const NOW = 1_800_000_000_000;
const FRESH_ISO = new Date(NOW - 10_000).toISOString();

const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'));
const workflowText = readFileSync(resolve(root, '.github/workflows/ci.yml'), 'utf8');

function makeTempDir(t) {
    const dir = mkdtempSync(join(os.tmpdir(), 'cn-ci-gate-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    return dir;
}

function baseManifest(suiteIds = ['unit', 'contract', 'sql']) {
    return {
        sha: SHA_A,
        policy: { maxAgeMs: 3_600_000 },
        suites: suiteIds.map((id) => ({ id, required: true, pathPatterns: ['src/**'], allowSkipped: false })),
    };
}

function goodRecord(suiteId, overrides = {}) {
    return {
        suiteId,
        sha: SHA_A,
        exitCode: 0,
        tests: 5,
        pass: 5,
        fail: 0,
        skipped: 0,
        todo: 0,
        startedAt: FRESH_ISO,
        ...overrides,
    };
}

function goodEvidence(ids = ['unit', 'contract', 'sql']) {
    return ids.map((id) => goodRecord(id));
}

function runCliWithFiles(t, manifest, records, extraArgs = [], logFiles = {}) {
    const dir = makeTempDir(t);
    const evidenceDir = join(dir, 'evidence');
    mkdirSync(evidenceDir);
    const manifestPath = join(dir, 'manifest.json');
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
    for (const rec of records) {
        writeFileSync(join(evidenceDir, `${rec.suiteId}.json`), JSON.stringify(rec, null, 2));
    }
    for (const [name, content] of Object.entries(logFiles)) {
        writeFileSync(join(evidenceDir, name), content);
    }
    const res = spawnSync(
        process.execPath,
        [gateScript, '--manifest', manifestPath, '--evidence-dir', evidenceDir, '--now-ms', String(NOW), ...extraArgs],
        { encoding: 'utf8' },
    );
    return res;
}

function codes(result) {
    return result.reasons.map((r) => r.code);
}

// --- TC-95 mandatory negative cases: underlying runner exitCode is 0 in all three ---

test('TC-95 (a) dropping one required suite blocks with MISSING_SUITE despite exitCode 0 everywhere', (t) => {
    const manifest = baseManifest();
    const records = goodEvidence(['contract', 'sql']);
    assert.ok(records.every((r) => r.exitCode === 0), 'runner records must all carry exitCode 0');

    const result = evaluateEvidence({
        expectedSuites: manifest.suites,
        evidenceRecords: records,
        expectedSha: SHA_A,
        policy: manifest.policy,
        nowMs: NOW,
        manifestSha: manifest.sha,
    });
    assert.equal(result.ok, false);
    assert.equal(result.exitCode, 1);
    assert.deepEqual(codes(result), [REASON_CODES.MISSING_SUITE]);
    assert.equal(result.reasons[0].suiteId, 'unit');

    const cli = runCliWithFiles(t, manifest, records);
    assert.equal(cli.status, 1, `gate CLI must exit 1, got ${cli.status}: ${cli.stdout}${cli.stderr}`);
    assert.match(cli.stdout, /FAIL MISSING_SUITE suite=unit/);
});

test('TC-95 (b1) evidence record sha differing from expected commit blocks with SHA_MISMATCH (exitCode 0)', (t) => {
    const manifest = baseManifest(['unit']);
    const records = [goodRecord('unit', { sha: SHA_B, exitCode: 0 })];
    const result = evaluateEvidence({
        expectedSuites: manifest.suites,
        evidenceRecords: records,
        expectedSha: SHA_A,
        policy: manifest.policy,
        nowMs: NOW,
    });
    assert.equal(result.ok, false);
    assert.equal(result.exitCode, 1);
    assert.deepEqual(codes(result), [REASON_CODES.SHA_MISMATCH]);

    const cli = runCliWithFiles(t, manifest, records);
    assert.equal(cli.status, 1);
    assert.match(cli.stdout, /FAIL SHA_MISMATCH suite=unit/);
});

test('TC-95 (b2) manifest sha vs expected commit sha mismatch blocks with SHA_MISMATCH', (t) => {
    const manifest = baseManifest(['unit']);
    const records = [goodRecord('unit', { sha: SHA_B })];
    const result = evaluateEvidence({
        expectedSuites: manifest.suites,
        evidenceRecords: records,
        expectedSha: SHA_B,
        manifestSha: manifest.sha,
        policy: manifest.policy,
        nowMs: NOW,
    });
    assert.equal(result.ok, false);
    assert.equal(result.exitCode, 1);
    assert.ok(codes(result).includes(REASON_CODES.SHA_MISMATCH));

    const cli = runCliWithFiles(t, manifest, records, ['--expected-sha', SHA_B]);
    assert.equal(cli.status, 1);
    assert.match(cli.stdout, /SHA_MISMATCH/);
});

test('TC-95 (b3) embedded log/report SHA differs from expected commit blocks with SHA_MISMATCH', (t) => {
    const logText = [
        '# suite: unit',
        `# sha: ${SHA_B}`,
        '# exitCode: 0',
        'TAP version 13',
        'ok 1 - passes',
        '1..1',
        '# tests 1',
        '# pass 1',
        '# fail 0',
        '# skipped 0',
    ].join('\n');
    const embedded = evaluateEvidence({
        expectedSuites: baseManifest(['unit']).suites,
        evidenceRecords: [goodRecord('unit', { sha: SHA_A, log: logText, exitCode: 0 })],
        expectedSha: SHA_A,
        nowMs: NOW,
    });
    assert.equal(embedded.ok, false);
    assert.equal(embedded.exitCode, 1);
    assert.ok(codes(embedded).includes(REASON_CODES.SHA_MISMATCH));

    const reportSha = evaluateEvidence({
        expectedSuites: baseManifest(['unit']).suites,
        evidenceRecords: [goodRecord('unit', { reportSha: SHA_B })],
        expectedSha: SHA_A,
        nowMs: NOW,
    });
    assert.equal(reportSha.ok, false);
    assert.ok(codes(reportSha).includes(REASON_CODES.SHA_MISMATCH));

    const manifest = baseManifest(['unit']);
    const dir = makeTempDir(t);
    const evidenceDir = join(dir, 'evidence');
    mkdirSync(evidenceDir);
    const manifestPath = join(dir, 'manifest.json');
    writeFileSync(manifestPath, JSON.stringify(manifest));
    writeFileSync(join(evidenceDir, 'unit.tap'), logText);
    const cli = spawnSync(process.execPath, [gateScript, '--manifest', manifestPath, '--evidence-dir', evidenceDir, '--now-ms', String(NOW)], { encoding: 'utf8' });
    assert.equal(cli.status, 1, cli.stdout + cli.stderr);
    assert.match(cli.stdout, /SHA_MISMATCH/);
});

test('TC-95 (c1) structured tests=0 with runner exitCode 0 blocks with ZERO_TESTS', (t) => {
    const manifest = baseManifest(['unit', 'contract']);
    const records = [goodRecord('contract'), goodRecord('unit', { tests: 0, pass: 0, fail: 0, skipped: 0, exitCode: 0 })];
    const result = evaluateEvidence({
        expectedSuites: manifest.suites,
        evidenceRecords: records,
        expectedSha: SHA_A,
        policy: manifest.policy,
        nowMs: NOW,
    });
    assert.equal(result.ok, false);
    assert.equal(result.exitCode, 1);
    assert.deepEqual(codes(result), [REASON_CODES.ZERO_TESTS]);

    const cli = runCliWithFiles(t, manifest, records);
    assert.equal(cli.status, 1);
    assert.match(cli.stdout, /FAIL ZERO_TESTS suite=unit/);
});

test('TC-95 (c2) TAP 1..0 plan and spec reporter tests 0 with exitCode 0 block with ZERO_TESTS', (t) => {
    const tapZero = 'TAP version 13\n# sha: ' + SHA_A + '\n1..0\n# tests 0\n# pass 0\n# fail 0\n';
    const parsedTap = parseTapSummary(tapZero);
    assert.equal(parsedTap.tests, 0);
    assert.equal(parseLogEvidence(tapZero).tests, 0);

    const specZero = `\u001b[32mℹ tests 0\u001b[0m\nℹ pass 0\nℹ fail 0\nℹ skipped 0\n`;
    assert.equal(parseTapSummary(specZero).tests, 0);

    const jUnitZero = parseJUnitSummary('<testsuite name="empty" tests="0" failures="0" errors="0" skipped="0"/>');
    assert.equal(jUnitZero.tests, 0);

    for (const log of [tapZero, specZero]) {
        const result = evaluateEvidence({
            expectedSuites: baseManifest(['unit']).suites,
            evidenceRecords: [{ suiteId: 'unit', sha: SHA_A, exitCode: 0, startedAt: FRESH_ISO, log }],
            expectedSha: SHA_A,
            nowMs: NOW,
        });
        assert.equal(result.ok, false);
        assert.equal(result.exitCode, 1);
        assert.ok(codes(result).includes(REASON_CODES.ZERO_TESTS));
    }

    const junitResult = evaluateEvidence({
        expectedSuites: baseManifest(['unit']).suites,
        evidenceRecords: [{ suiteId: 'unit', sha: SHA_A, exitCode: 0, startedAt: FRESH_ISO, log: '<testsuite name="u" tests="0" failures="0"/>' }],
        expectedSha: SHA_A,
        nowMs: NOW,
    });
    assert.equal(junitResult.ok, false);
    assert.ok(codes(junitResult).includes(REASON_CODES.ZERO_TESTS));

    const cliDir = makeTempDir(t);
    const evidenceDir = join(cliDir, 'evidence');
    mkdirSync(evidenceDir);
    const manifestPath = join(cliDir, 'manifest.json');
    writeFileSync(manifestPath, JSON.stringify(baseManifest(['unit'])));
    writeFileSync(join(evidenceDir, 'unit.tap'), tapZero);
    const cli = spawnSync(process.execPath, [gateScript, '--manifest', manifestPath, '--evidence-dir', evidenceDir, '--now-ms', String(NOW)], { encoding: 'utf8' });
    assert.equal(cli.status, 1, cli.stdout + cli.stderr);
    assert.match(cli.stdout, /FAIL ZERO_TESTS suite=unit/);
});

// --- Additional negative cases ---

test('anti-false-pass: exitCode 1 with all-pass counts blocks with SUITE_EXIT_NONZERO', () => {
    const result = evaluateEvidence({
        expectedSuites: [{ id: 'unit', required: true }],
        evidenceRecords: [goodRecord('unit', { exitCode: 1, tests: 8, pass: 8, fail: 0 })],
        expectedSha: SHA_A,
        nowMs: NOW,
    });
    assert.equal(result.ok, false);
    assert.deepEqual(codes(result), [REASON_CODES.SUITE_EXIT_NONZERO]);
});

test('anti-false-pass: fail=2 / failed=2 with exitCode 0 blocks with UNEXPECTED_FAILURES', () => {
    for (const failureField of [{ fail: 2 }, { failed: 2 }]) {
        const result = evaluateEvidence({
            expectedSuites: [{ id: 'unit', required: true }],
            evidenceRecords: [goodRecord('unit', { fail: 0, ...failureField, pass: 3, tests: 5, exitCode: 0 })],
            expectedSha: SHA_A,
            nowMs: NOW,
        });
        assert.equal(result.ok, false);
        assert.ok(codes(result).includes(REASON_CODES.UNEXPECTED_FAILURES));
    }
});

test('anti-skip: required skipped/todo blocks unless platform skip is declared with reason in policy.allowedSkips', () => {
    const suite = [{ id: 'posix-suite', required: true }];
    const skippedRec = [goodRecord('posix-suite', { tests: 10, pass: 9, skipped: 1, platform: 'win32' })];
    const forbidden = evaluateEvidence({ expectedSuites: suite, evidenceRecords: skippedRec, expectedSha: SHA_A, nowMs: NOW });
    assert.equal(forbidden.ok, false);
    assert.ok(codes(forbidden).includes(REASON_CODES.FORBIDDEN_SKIP));

    const todo = evaluateEvidence({ expectedSuites: suite, evidenceRecords: [goodRecord('posix-suite', { todo: 1 })], expectedSha: SHA_A, nowMs: NOW });
    assert.equal(todo.ok, false);
    assert.ok(codes(todo).includes(REASON_CODES.FORBIDDEN_SKIP));

    const policy = {
        allowSkipped: false,
        allowedSkips: [{ suiteId: 'posix-suite', platform: 'win32', reason: 'POSIX-only signal test on Windows', maxSkipped: 1 }],
    };
    const allowed = evaluateEvidence({ expectedSuites: suite, evidenceRecords: skippedRec, expectedSha: SHA_A, policy, nowMs: NOW });
    assert.deepEqual(allowed, { ok: true, exitCode: 0, reasons: [] });

    const wrongPlatform = evaluateEvidence({
        expectedSuites: suite,
        evidenceRecords: [goodRecord('posix-suite', { skipped: 1, pass: 9, platform: 'linux' })],
        expectedSha: SHA_A,
        policy,
        nowMs: NOW,
    });
    assert.equal(wrongPlatform.ok, false);
    assert.ok(codes(wrongPlatform).includes(REASON_CODES.FORBIDDEN_SKIP));

    const noReason = evaluateEvidence({
        expectedSuites: suite,
        evidenceRecords: skippedRec,
        expectedSha: SHA_A,
        policy: { allowedSkips: [{ suiteId: 'posix-suite', platform: 'win32' }] },
        nowMs: NOW,
    });
    assert.equal(noReason.ok, false);
});

test('DUPLICATE_SUITE: conflicting duplicate records block by default; rerun-by-id needs unique attempt metadata', () => {
    const suites = [{ id: 'unit', required: true }];
    const conflict = [goodRecord('unit', { exitCode: 1 }), goodRecord('unit', { exitCode: 0, attempt: 2 })];
    const rejected = evaluateEvidence({ expectedSuites: suites, evidenceRecords: conflict, expectedSha: SHA_A, nowMs: NOW });
    assert.equal(rejected.ok, false);
    assert.ok(codes(rejected).includes(REASON_CODES.DUPLICATE_SUITE));

    const rerun = [
        goodRecord('unit', { exitCode: 1, attempt: 1 }),
        goodRecord('unit', { exitCode: 0, attempt: 2 }),
    ];
    const allowedRerun = evaluateEvidence({
        expectedSuites: suites,
        evidenceRecords: rerun,
        expectedSha: SHA_A,
        policy: { allowRerunById: true },
        nowMs: NOW,
    });
    assert.deepEqual(allowedRerun, { ok: true, exitCode: 0, reasons: [] });

    const noAttemptMeta = evaluateEvidence({
        expectedSuites: suites,
        evidenceRecords: [goodRecord('unit'), goodRecord('unit')],
        expectedSha: SHA_A,
        policy: { allowRerunById: true },
        nowMs: NOW,
    });
    assert.equal(noAttemptMeta.ok, false);
    assert.ok(codes(noAttemptMeta).includes(REASON_CODES.DUPLICATE_SUITE));
});

test('STALE_EVIDENCE: fixed nowMs enforces maxAgeMs and commit timestamp deterministically', () => {
    const policy = { maxAgeMs: 60_000 };
    const stale = evaluateEvidence({
        expectedSuites: [{ id: 'unit', required: true }],
        evidenceRecords: [goodRecord('unit', { startedAt: new Date(NOW - 120_000).toISOString() })],
        expectedSha: SHA_A,
        policy,
        nowMs: NOW,
    });
    assert.equal(stale.ok, false);
    assert.deepEqual(codes(stale), [REASON_CODES.STALE_EVIDENCE]);

    const fresh = evaluateEvidence({
        expectedSuites: [{ id: 'unit', required: true }],
        evidenceRecords: [goodRecord('unit', { startedAt: new Date(NOW - 5_000).toISOString() })],
        expectedSha: SHA_A,
        policy,
        nowMs: NOW,
    });
    assert.equal(fresh.ok, true);

    const beforeCommit = evaluateEvidence({
        expectedSuites: [{ id: 'unit', required: true }],
        evidenceRecords: [goodRecord('unit', { startedAt: new Date(NOW - 20_000).toISOString() })],
        expectedSha: SHA_A,
        commitTimestampMs: NOW - 10_000,
        nowMs: NOW,
    });
    assert.equal(beforeCommit.ok, false);
    assert.ok(codes(beforeCommit).includes(REASON_CODES.STALE_EVIDENCE));
});

test('DIGEST_MISMATCH: pinned suite digest and log sha256 are enforced', () => {
    const pinned = 'c'.repeat(64);
    const bad = evaluateEvidence({
        expectedSuites: [{ id: 'unit', required: true, digest: pinned }],
        evidenceRecords: [goodRecord('unit', { digest: 'd'.repeat(64) })],
        expectedSha: SHA_A,
        nowMs: NOW,
    });
    assert.equal(bad.ok, false);
    assert.ok(codes(bad).includes(REASON_CODES.DIGEST_MISMATCH));

    const logText = 'TAP version 13\n1..1\nok 1 - ok\n# tests 1\n# pass 1\n# fail 0\n';
    const badLogHash = evaluateEvidence({
        expectedSuites: [{ id: 'unit', required: true }],
        evidenceRecords: [goodRecord('unit', { log: logText, logSha256: '0'.repeat(64) })],
        expectedSha: SHA_A,
        nowMs: NOW,
    });
    assert.equal(badLogHash.ok, false);
    assert.ok(codes(badLogHash).includes(REASON_CODES.DIGEST_MISMATCH));
});

test('FIXTURE_PARITY_MISMATCH and CONTRACT_VERSION_MISMATCH: cross-stack fixture digest/version drift is blocked', () => {
    const parityA = '1'.repeat(64);
    const parityB = '2'.repeat(64);
    const suites = [{ id: 'web', required: true }, { id: 'spring', required: true }, { id: 'go', required: true }];
    const ok = evaluateEvidence({
        expectedSuites: suites,
        evidenceRecords: [
            goodRecord('web', { fixtureDigest: parityA, contractVersion: 1 }),
            goodRecord('spring', { fixtureDigest: parityA, contractVersion: 1 }),
            goodRecord('go', { fixtureDigest: parityA, contractVersion: 1 }),
        ],
        expectedSha: SHA_A,
        nowMs: NOW,
    });
    assert.deepEqual(ok, { ok: true, exitCode: 0, reasons: [] });

    const mismatch = evaluateEvidence({
        expectedSuites: suites,
        evidenceRecords: [
            goodRecord('web', { fixtureDigest: parityA, contractVersion: 1 }),
            goodRecord('spring', { fixtureDigest: parityB, contractVersion: 1 }),
            goodRecord('go', { fixtureDigest: parityA, contractVersion: 1 }),
        ],
        expectedSha: SHA_A,
        nowMs: NOW,
    });
    assert.equal(mismatch.ok, false);
    assert.ok(mismatch.reasons.some((r) => r.code === REASON_CODES.FIXTURE_PARITY_MISMATCH && r.suiteId === 'spring'));

    const pinnedBad = evaluateEvidence({
        expectedSuites: suites.slice(0, 1),
        evidenceRecords: [goodRecord('web', { fixtureDigest: parityB, contractVersion: 1 })],
        expectedSha: SHA_A,
        policy: { fixtureDigest: parityA, contractVersion: 1, requireFixtureParity: true },
        nowMs: NOW,
    });
    assert.equal(pinnedBad.ok, false);
    assert.ok(codes(pinnedBad).includes(REASON_CODES.DIGEST_MISMATCH));

    const missingFields = evaluateEvidence({
        expectedSuites: suites.slice(0, 1),
        evidenceRecords: [goodRecord('web')],
        expectedSha: SHA_A,
        policy: { requireFixtureParity: true },
        nowMs: NOW,
    });
    assert.equal(missingFields.ok, false);
    assert.ok(codes(missingFields).includes(REASON_CODES.FIXTURE_PARITY_MISMATCH));
    assert.ok(codes(missingFields).includes(REASON_CODES.CONTRACT_VERSION_MISMATCH));

    const versionDrift = evaluateEvidence({
        expectedSuites: suites,
        evidenceRecords: [
            goodRecord('web', { fixtureDigest: parityA, contractVersion: 1 }),
            goodRecord('spring', { fixtureDigest: parityA, contractVersion: 2 }),
            goodRecord('go', { fixtureDigest: parityA, contractVersion: 1 }),
        ],
        expectedSha: SHA_A,
        nowMs: NOW,
    });
    assert.equal(versionDrift.ok, false);
    assert.ok(versionDrift.reasons.some((r) => r.code === REASON_CODES.CONTRACT_VERSION_MISMATCH && r.suiteId === 'spring'));

    const pinnedVersionBad = evaluateEvidence({
        expectedSuites: suites.slice(0, 1),
        evidenceRecords: [goodRecord('web', { fixtureDigest: parityA, contractVersion: 2 })],
        expectedSha: SHA_A,
        policy: { fixtureDigest: parityA, contractVersion: 1, requireFixtureParity: true },
        nowMs: NOW,
    });
    assert.equal(pinnedVersionBad.ok, false);
    assert.ok(codes(pinnedVersionBad).includes(REASON_CODES.CONTRACT_VERSION_MISMATCH));
});

// --- Positive controls and real runner TAP/spec parsing ---

test('positive control: full valid evidence passes evaluateEvidence and real CLI exits 0', (t) => {
    const manifest = baseManifest();
    const records = goodEvidence();
    const result = evaluateEvidence({
        expectedSuites: manifest.suites,
        evidenceRecords: records,
        expectedSha: SHA_A,
        policy: manifest.policy,
        nowMs: NOW,
        manifestSha: manifest.sha,
    });
    assert.deepEqual(result, { ok: true, exitCode: 0, reasons: [] });

    const cli = runCliWithFiles(t, manifest, records);
    assert.equal(cli.status, 0, cli.stdout + cli.stderr);
    assert.match(cli.stdout, /PASS ci-evidence-gate/);

    // Pairing JSON summary + same-stem .log file must not create a false duplicate.
    const pairDir = makeTempDir(t);
    const pairEvidence = join(pairDir, 'evidence');
    mkdirSync(pairEvidence);
    writeFileSync(join(pairDir, 'manifest.json'), JSON.stringify(manifest));
    writeFileSync(join(pairEvidence, 'unit.json'), JSON.stringify(records[0]));
    writeFileSync(join(pairEvidence, 'unit.log'), `# sha: ${SHA_A}\nℹ tests 5\nℹ pass 5\nℹ fail 0\nℹ skipped 0\n`);
    writeFileSync(join(pairEvidence, 'contract.json'), JSON.stringify(records[1]));
    writeFileSync(join(pairEvidence, 'sql.json'), JSON.stringify(records[2]));
    const loaded = loadEvidenceFromDir(pairEvidence);
    assert.equal(loaded.length, 3);
    const pairCli = spawnSync(process.execPath, [gateScript, '--manifest', join(pairDir, 'manifest.json'), '--evidence-dir', pairEvidence, '--now-ms', String(NOW)], { encoding: 'utf8' });
    assert.equal(pairCli.status, 0, pairCli.stdout + pairCli.stderr);
});

test('importing the gate module has no process.exit / process.exitCode side effects', async () => {
    const before = process.exitCode;
    await import(`../../infra/scripts/gates/ci-evidence-gate.mjs?cacheBust=${Date.now()}`);
    assert.equal(process.exitCode, before);
});

test('parseTapSummary parses real Node --test output from a spawned 2-test file', (t) => {
    const dir = makeTempDir(t);
    const testFile = join(dir, 'two-pass.test.mjs');
    writeFileSync(testFile, [
        "import test from 'node:test';",
        "import assert from 'node:assert/strict';",
        "test('alpha passes', () => { assert.equal(1 + 1, 2); });",
        "test('beta passes', () => { assert.equal('cn'.length, 2); });",
    ].join('\n'));

    const cleanEnv = { ...process.env };
    delete cleanEnv.NODE_TEST_CONTEXT; // avoid Node skipping recursive node --test runs (which yields 0 tests)
    const specRun = spawnSync(process.execPath, ['--test', testFile], { encoding: 'utf8', env: cleanEnv });
    assert.equal(specRun.status, 0, specRun.stderr);
    const specSummary = parseTapSummary(`${specRun.stdout}\n${specRun.stderr}`);
    assert.equal(specSummary.tests, 2);
    assert.equal(specSummary.pass, 2);
    assert.equal(specSummary.fail, 0);

    const tapRun = spawnSync(process.execPath, ['--test', '--test-reporter=tap', testFile], { encoding: 'utf8', env: cleanEnv });
    assert.equal(tapRun.status, 0, tapRun.stderr);
    const tapSummary = parseTapSummary(`${tapRun.stdout}\n${tapRun.stderr}`);
    assert.equal(tapSummary.tests, 2);
    assert.equal(tapSummary.pass, 2);
    assert.equal(tapSummary.fail, 0);
});

// --- Workflow coverage audit + doc/code/repo anti-drift contract ---

const EXPECTED_11_NAMES = [
    'test:catalog:browser',
    'test:game:browser',
    'test:game:appearance',
    'test:split',
    'studio-browser.mjs',
    'contest-browser.mjs',
    'pages-contrast.mjs',
    'editor-layout.mjs',
    'design-system-page-browser.mjs',
    'test:patterns:live',
    'certify:*:local',
];

function walkFiles(dir) {
    const out = [];
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === 'build') continue;
        const full = join(dir, entry.name);
        if (entry.isDirectory()) out.push(...walkFiles(full));
        else out.push(full);
    }
    return out;
}

function computeExpectedStatus(item) {
    if (item.name === 'certify:*:local') {
        const matches = Object.keys(pkg.scripts).filter((name) => /^certify:.+:local$/.test(name));
        if (matches.length > 0) return 'EXISTS_SCRIPT';
        const certDir = resolve(root, 'infra/scripts/certify');
        const certFiles = existsSync(certDir) ? readdirSync(certDir).filter((f) => /^certify-local-.+\.mjs$/.test(f)) : [];
        return certFiles.length > 0 ? 'EXISTS_FILE' : 'NOT_FOUND_IN_REPO';
    }
    if (item.name.endsWith('.mjs')) {
        if (Object.values(pkg.scripts).some((cmd) => String(cmd).includes(item.name))) return 'EXISTS_SCRIPT';
        const searchRoots = [resolve(root, 'tests'), resolve(root, 'infra/scripts')];
        const found = searchRoots.flatMap((dir) => (existsSync(dir) ? walkFiles(dir) : [])).some((f) => f.endsWith(`/${item.name}`) || f.endsWith('\\' + item.name));
        return found ? 'EXISTS_FILE' : 'NOT_FOUND_IN_REPO';
    }
    if (Object.hasOwn(pkg.scripts, item.name)) return 'EXISTS_SCRIPT';
    return 'NOT_FOUND_IN_REPO';
}

function extractCatalog(docText) {
    for (const m of docText.matchAll(/```json\s*\n([\s\S]*?)```/g)) {
        try {
            const parsed = JSON.parse(m[1]);
            if (parsed && parsed.policyVersion !== undefined && Array.isArray(parsed.missingChecks)) return parsed;
        } catch {
            // Ignore non-catalog example blocks; the canonical block must parse below.
        }
    }
    assert.fail('docs/ci-evidence-matrix.md must contain the canonical fenced json catalog block');
}

function assertEntryTargetsExist(entry) {
    if (entry.npmScript) {
        assert.ok(Object.hasOwn(pkg.scripts, entry.npmScript), `${entry.id ?? entry.name}: npmScript ${entry.npmScript} must exist in package.json`);
    }
    for (const name of entry.npmScripts ?? []) {
        assert.ok(Object.hasOwn(pkg.scripts, name), `${entry.id ?? entry.name}: npmScripts entry ${name} must exist in package.json`);
    }
    if (entry.file) {
        assert.ok(existsSync(resolve(root, entry.file)), `${entry.id ?? entry.name}: file ${entry.file} must exist on disk`);
    }
    for (const file of entry.files ?? []) {
        assert.ok(existsSync(resolve(root, file)), `${entry.id ?? entry.name}: files entry ${file} must exist on disk`);
    }
}

test('bounded Spring CI job runs spring-unit-arch with evidence gate/upload and leaves Docker integration out honestly', () => {
    const lines = workflowText.split(/\r?\n/);
    const start = lines.findIndex((line) => line === '  spring-jvm:');
    assert.ok(start >= 0, 'ci.yml must declare spring-jvm job');
    const end = lines.findIndex((line, index) => index > start && /^ {2}[A-Za-z0-9_-]+:$/.test(line));
    const block = lines.slice(start, end === -1 ? undefined : end).join('\n');
    assert.match(block, /runs-on:\s*ubuntu-24\.04/);
    assert.match(block, /java-version:\s*'21'/);
    assert.match(block, /--run-suite spring-unit-arch/);
    assert.match(block, /ci-evidence-gate\.mjs/);
    assert.match(block, /ci-evidence-spring-jvm-\$\{\{ github\.sha \}\}/);
    assert.match(block, /apps\/server\/\*\*\/build\/test-results\/\*\*/);
    assert.ok(!workflowText.includes('--run-suite spring-pg17-integration'), 'Docker/Testcontainers integration job must not be claimed in bounded CI');
    const docText = readFileSync(resolve(root, 'docs/ci-evidence-matrix.md'), 'utf8');
    const catalog = extractCatalog(docText);
    const springUnit = catalog.suites.find((s) => s.id === 'spring-unit-arch');
    assert.ok(springUnit, 'catalog must expose spring-unit-arch');
    assert.deepEqual(springUnit.pathPatterns, ['apps/server/**', 'packages/contracts/**']);
    assert.equal(springUnit.commandDir, 'apps/server');
    assert.ok(springUnit.commands.some((cmd) => cmd.includes('./gradlew test') && cmd.includes(':app:bootJar')));
    assert.deepEqual(springUnit.junitXmlDirs, [
        'app/build/test-results/test',
        'platform/build/test-results/test',
        'modules/audit/build/test-results/test',
        'modules/contest/build/test-results/test',
        'architecture-tests/build/test-results/test',
        'contract-tests/build/test-results/test',
    ]);
});

test('workflow audit: ci.yml live jobs, SHA pins and package.json references match doc JSON catalog', (t) => {
    const docText = readFileSync(resolve(root, 'docs/ci-evidence-matrix.md'), 'utf8');
    const catalog = extractCatalog(docText);
    assert.equal(catalog.policyVersion, 1);
    assert.ok(Array.isArray(catalog.suites) && catalog.suites.length > 0);

    // Live job headers at two-space indentation after the top-level jobs: key.
    const lines = workflowText.split(/\r?\n/);
    const jobsStart = lines.findIndex((line) => line === 'jobs:');
    assert.ok(jobsStart >= 0, 'workflow must declare top-level jobs:');
    const liveJobs = lines.slice(jobsStart + 1).map((line) => /^ {2}([A-Za-z0-9_-]+):$/.exec(line)?.[1]).filter(Boolean);
    assert.deepEqual(liveJobs, catalog.workflow.jobs);

    const usesRefs = [...workflowText.matchAll(/^\s*(?:-\s+)?uses:\s+(\S+)\s*$/gm)].map((m) => m[1]);
    const shaPinned = usesRefs.every((ref) => /@[0-9a-f]{40}$/.test(ref));
    assert.equal(shaPinned, catalog.workflow.allActionsShaPinned);
    assert.deepEqual(usesRefs, catalog.workflow.usesRefs);

    for (const suite of catalog.suites) {
        assert.equal(suite.required, true, `suite ${suite.id} must be required in canonical catalog`);
        assertEntryTargetsExist(suite);
    }

    assert.deepEqual(catalog.missingChecks.map((c) => c.name).sort(), [...EXPECTED_11_NAMES].sort());
    for (const item of catalog.missingChecks) {
        const expectedStatus = computeExpectedStatus(item);
        assert.equal(item.status, expectedStatus, `status drift for ${item.name}`);
        assertEntryTargetsExist(item);

        // Each of the 11 maps to a real package.json script or real script file path.
        assert.ok(item.status !== 'NOT_FOUND_IN_REPO' || expectedStatus === 'NOT_FOUND_IN_REPO');
        if (item.status === 'EXISTS_SCRIPT') assert.ok((item.npmScript && pkg.scripts[item.npmScript]) || (item.npmScripts ?? []).length > 0);
        if (item.status === 'EXISTS_FILE') assert.ok((item.file && existsSync(resolve(root, item.file))) || (item.files ?? []).some((f) => existsSync(resolve(root, f))));

        const commands = item.commands ?? (item.command ? [item.command] : []);
        const directPresent = commands.some((cmd) => workflowText.includes(cmd));
        const runnerPresent = Array.isArray(item.ciSuiteIds) && item.ciSuiteIds.length > 0 && item.ciSuiteIds.every((sid) => {
            const suiteDef = catalog.suites.find((s) => s.id === sid);
            assert.ok(suiteDef, `ciSuiteIds reference missing suite ${sid}`);
            assert.deepEqual(suiteDef.commands, commands, `ciSuiteIds suite ${sid} must execute the exact commands of ${item.name}`);
            return new RegExp(`--run-suite\\s+${sid}(?:\\s|$)`).test(workflowText);
        });
        const livePresent = directPresent || runnerPresent;
        assert.equal(item.inCurrentCiWorkflow, livePresent, `ci.yml presence drift for ${item.name}`);
    }

    const patternsLive = catalog.missingChecks.find((c) => c.name === 'test:patterns:live');
    assert.equal(patternsLive.gate, 'G6');
    const certifyLocal = catalog.missingChecks.find((c) => c.name === 'certify:*:local');
    assert.equal(certifyLocal.gate, 'G6');

    // Verify the doc's suite catalog feeds evaluateEvidence directly, and via the real CLI.
    const SHA = 'e'.repeat(40);
    const policy = { maxAgeMs: 3_600_000 };
    const records = catalog.suites.map((s) => goodRecord(s.id, { sha: SHA, startedAt: new Date(NOW - 1_000).toISOString() }));
    const gateResult = evaluateEvidence({
        expectedSuites: catalog.suites,
        evidenceRecords: records,
        expectedSha: SHA,
        policy,
        nowMs: NOW,
        manifestSha: SHA,
    });
    assert.deepEqual(gateResult, { ok: true, exitCode: 0, reasons: [] });

    const dir = makeTempDir(t);
    const evidenceDir = join(dir, 'evidence');
    mkdirSync(evidenceDir);
    const manifestPath = join(dir, 'manifest.json');
    writeFileSync(manifestPath, JSON.stringify({ sha: SHA, suites: catalog.suites, policy }));
    for (const rec of records) writeFileSync(join(evidenceDir, `${rec.suiteId}.json`), JSON.stringify(rec));
    const cli = spawnSync(process.execPath, [gateScript, '--manifest', manifestPath, '--evidence-dir', evidenceDir, '--now-ms', String(NOW)], { encoding: 'utf8' });
    assert.equal(cli.status, 0, cli.stdout + cli.stderr);
});

test('catalog allowedSkips permits 1 opt-in skip for android-debug-checks, go-vet-test, go-race and blocks 2', () => {
    const docText = readFileSync(resolve(root, 'docs/ci-evidence-matrix.md'), 'utf8');
    const catalog = extractCatalog(docText);
    const SHA = 'f'.repeat(40);
    const policy = { maxAgeMs: 3_600_000, allowedSkips: catalog.allowedSkips };

    for (const suiteId of ['android-debug-checks', 'go-vet-test', 'go-race']) {
        const expectedSuites = [{ id: suiteId, required: true }];
        const allowed = evaluateEvidence({
            expectedSuites,
            evidenceRecords: [goodRecord(suiteId, { sha: SHA, skipped: 1, startedAt: new Date(NOW - 1_000).toISOString() })],
            expectedSha: SHA,
            policy,
            nowMs: NOW,
            manifestSha: SHA,
        });
        assert.equal(allowed.ok, true, `${suiteId} with skipped=1 should be allowed`);

        const blocked = evaluateEvidence({
            expectedSuites,
            evidenceRecords: [goodRecord(suiteId, { sha: SHA, skipped: 2, startedAt: new Date(NOW - 1_000).toISOString() })],
            expectedSha: SHA,
            policy,
            nowMs: NOW,
            manifestSha: SHA,
        });
        assert.equal(blocked.ok, false, `${suiteId} with skipped=2 should be blocked`);
        assert.ok(blocked.reasons.some((r) => r.code === REASON_CODES.FORBIDDEN_SKIP));
    }
});

test('browser suite TAP summary trailer parses positive count and missing output still triggers ZERO_TESTS', () => {
    const parsed = parseRunnerCounts('{"status":"PASS"}\n# tests 6\n# pass 6\n# fail 0\n');
    assert.equal(parsed.tests, 6);
    assert.equal(parsed.pass, 6);
    assert.equal(parsed.fail, 0);

    const missing = parseRunnerCounts('{"status":"PASS"}\n');
    assert.equal(missing.tests, null);

    const SHA = 'a'.repeat(40);
    const gate = evaluateEvidence({
        expectedSuites: [{ id: 'web-catalog-browser', required: true }],
        evidenceRecords: [goodRecord('web-catalog-browser', { sha: SHA, tests: missing.tests, startedAt: new Date(NOW - 1_000).toISOString() })],
        expectedSha: SHA,
        policy: { maxAgeMs: 3_600_000 },
        nowMs: NOW,
        manifestSha: SHA,
    });
    assert.equal(gate.ok, false);
    assert.ok(gate.reasons.some((r) => r.code === REASON_CODES.ZERO_TESTS));
});
