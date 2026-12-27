import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
    CODES,
    NOW_DEFAULT,
    evaluateCases,
    runWireSelfTest as jsWireSelfTest,
} from './job-v1-reference.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../..');
const goRunnerDir = path.join(repoRoot, 'workers/go-runner');
const kotlinSource = path.join(repoRoot, 'tests/contracts/tc46/KotlinCodec.kt');
const tc46CasesPath = path.join(repoRoot, 'tests/contracts/tc46/fixtures/cases.json');
const schemaFixturesDir = path.join(repoRoot, 'packages/contracts/fixtures/judging');
const manifestPath = path.join(schemaFixturesDir, 'manifest.json');

const PYTHON = process.env.PYTHON || 'python';
const GRADLE_MODULES_CACHE = process.env.GRADLE_MODULES_CACHE
    || 'D:\\gradle-home-fresh\\caches\\modules-2\\files-2.1';

let tmpRoot;
let goExe;
let kotlinOutDir;
let kotlinRuntimeCp;
let kotlinCompilerCp;
let kotlinStdlib;

function findJarInVersionDir(group, artifact, version, explicitEnv) {
    if (explicitEnv && fs.existsSync(explicitEnv)) return path.resolve(explicitEnv);
    const dir = path.join(GRADLE_MODULES_CACHE, group, artifact, version);
    if (!fs.existsSync(dir)) throw new Error(`Gradle cache dir missing: ${dir}`);
    for (const hashDir of fs.readdirSync(dir).sort()) {
        const candidate = path.join(dir, hashDir, `${artifact}-${version}.jar`);
        if (fs.existsSync(candidate)) return candidate;
    }
    throw new Error(`Non-sources jar not found for ${artifact}-${version} under ${dir}`);
}

function findCoroutinesJar() {
    const base = path.join(GRADLE_MODULES_CACHE, 'org.jetbrains.kotlinx', 'kotlinx-coroutines-core-jvm');
    if (!fs.existsSync(base)) throw new Error(`kotlinx-coroutines-core-jvm cache missing: ${base}`);
    const versions = fs.readdirSync(base).filter((v) => /^\d+\.\d+\.\d+$/.test(v));
    const cmp = (a, b) => {
        const pa = a.split('.').map(Number);
        const pb = b.split('.').map(Number);
        for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i] - pb[i];
        return 0;
    };
    versions.sort(cmp);
    for (let i = versions.length - 1; i >= 0; i--) {
        const v = versions[i];
        for (const hashDir of fs.readdirSync(path.join(base, v)).sort()) {
            const candidate = path.join(base, v, hashDir, `kotlinx-coroutines-core-jvm-${v}.jar`);
            if (fs.existsSync(candidate)) return candidate;
        }
    }
    throw new Error('No non-sources kotlinx-coroutines-core-jvm jar found');
}

function runSync(cmd, args, label, options = {}) {
    const r = spawnSync(cmd, args, {
        encoding: 'utf8',
        maxBuffer: 16 * 1024 * 1024,
        windowsHide: true,
        ...options,
        env: { ...process.env, PYTHONIOENCODING: 'utf-8', GOPROXY: 'off', ...(options.env || {}) },
    });
    if (r.error) throw new Error(`${label} spawn error: ${r.error.message}`);
    return r;
}

before(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'codenavi-tc46-'));
    // 1. Build Go codec binary once into OS temp (stdlib only; GOPROXY=off).
    goExe = path.join(tmpRoot, 'go-codec.exe');
    const goBuild = runSync('go', ['build', '-o', goExe, './cmd/contract-codec'], 'go build', { cwd: goRunnerDir });
    assert.equal(goBuild.status, 0, `go build failed:\n${goBuild.stderr}`);

    // 2. Compile Kotlin codec once into OS temp using cached compiler jars.
    const comp = findJarInVersionDir(
        'org.jetbrains.kotlin', 'kotlin-compiler-embeddable', '2.2.10',
        process.env.KOTLIN_COMPILER_JAR,
    );
    kotlinStdlib = findJarInVersionDir('org.jetbrains.kotlin', 'kotlin-stdlib', '2.2.10');
    const refl = findJarInVersionDir('org.jetbrains.kotlin', 'kotlin-reflect', '2.2.10');
    const sr = findJarInVersionDir('org.jetbrains.kotlin', 'kotlin-script-runtime', '2.2.10');
    const ann = findJarInVersionDir('org.jetbrains', 'annotations', '13.0');
    const cor = findCoroutinesJar();
    kotlinCompilerCp = [comp, kotlinStdlib, refl, sr, ann, cor].join(';');
    kotlinOutDir = path.join(tmpRoot, 'kotlin-classes');
    kotlinRuntimeCp = `${kotlinOutDir};${kotlinStdlib}`;

    const ktCompile = runSync('java', [
        '-cp', kotlinCompilerCp,
        'org.jetbrains.kotlin.cli.jvm.K2JVMCompiler',
        '-no-stdlib', '-nowarn',
        '-cp', kotlinStdlib,
        '-d', kotlinOutDir,
        kotlinSource,
    ], 'Kotlin compile');
    assert.equal(ktCompile.status, 0, `Kotlin compile failed:\n${ktCompile.stdout}\n${ktCompile.stderr}`);
});

after(() => {
    if (tmpRoot && fs.existsSync(tmpRoot)) {
        fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 3 });
    }
});

function runGo(cases, { now = NOW_DEFAULT, maxBytes = 1048576 } = {}, tag = 'in') {
    const file = path.join(tmpRoot, `go-${tag}.json`);
    fs.writeFileSync(file, JSON.stringify(cases), 'utf8');
    const r = runSync(goExe, ['--now', now, '--max-bytes', String(maxBytes), file], 'go binary');
    assert.equal(r.status, 0, `go binary exit ${r.status}: ${r.stderr}`);
    return JSON.parse(r.stdout);
}

function runPy(cases, { now = NOW_DEFAULT, maxBytes = 1048576 } = {}, tag = 'in') {
    const file = path.join(tmpRoot, `py-${tag}.json`);
    fs.writeFileSync(file, JSON.stringify(cases), 'utf8');
    const r = runSync(PYTHON, [
        path.join(goRunnerDir, 'tools/python_codec.py'),
        '--now', now, '--max-bytes', String(maxBytes), file,
    ], 'python script');
    assert.equal(r.status, 0, `python script exit ${r.status}: ${r.stderr}`);
    return JSON.parse(r.stdout);
}

function runKt(cases, { now = NOW_DEFAULT, maxBytes = 1048576 } = {}, tag = 'in') {
    const file = path.join(tmpRoot, `kt-${tag}.json`);
    fs.writeFileSync(file, JSON.stringify(cases), 'utf8');
    const r = runSync('java', [
        '-Dfile.encoding=UTF-8',
        '-cp', kotlinRuntimeCp,
        'KotlinCodecKt',
        '--now', now, '--max-bytes', String(maxBytes), file,
    ], 'kotlin main');
    assert.equal(r.status, 0, `kotlin main exit ${r.status}: ${r.stderr}`);
    return JSON.parse(r.stdout);
}

function runAllFour(cases, opts = {}, tag = 'in') {
    return {
        js: evaluateCases(cases, opts),
        go: runGo(cases, opts, tag),
        py: runPy(cases, opts, tag),
        kt: runKt(cases, opts, tag),
    };
}

function runSelfTests() {
    const go = JSON.parse(runSync(goExe, ['--self-test'], 'go self-test').stdout);
    const py = JSON.parse(runSync(PYTHON, [
        path.join(goRunnerDir, 'tools/python_codec.py'), '--self-test',
    ], 'py self-test').stdout);
    const kt = JSON.parse(runSync('java', [
        '-Dfile.encoding=UTF-8', '-cp', kotlinRuntimeCp, 'KotlinCodecKt', '--self-test',
    ], 'kt self-test').stdout);
    const js = jsWireSelfTest();
    return { js, go, py, kt };
}

test('TC-46 canonical 6 cases: 18/18 Go/Python/Kotlin decisions and JS reference 24/24 agree', (t) => {
    const fixtureCases = JSON.parse(fs.readFileSync(tc46CasesPath, 'utf8'));
    assert.deepEqual(fixtureCases.map((c) => c.caseId), [
        'valid', 'bad-version', 'bad-deadline', 'bad-generation', 'bad-mode', 'missing-attemptId',
    ]);

    const inputCases = fixtureCases.map((c) => ({
        caseId: c.caseId,
        kind: c.kind || 'job',
        raw: JSON.stringify(c.payload),
    }));
    const res = runAllFour(inputCases, { now: NOW_DEFAULT, maxBytes: 1048576 }, 'canonical');

    const lines = [];
    let langMatchCount = 0;
    let withJsMatchCount = 0;
    for (const fc of fixtureCases) {
        const expectedCode = fc.expect === 'accept' ? CODES.OK : fc.code;
        const expectedAccepted = fc.expect === 'accept';
        const expected = { caseId: fc.caseId, accepted: expectedAccepted, code: expectedCode };

        for (const lang of ['go', 'py', 'kt']) {
            const d = res[lang].find((x) => x.caseId === fc.caseId);
            assert.deepEqual(d, expected, `${lang} mismatch on ${fc.caseId}: got ${JSON.stringify(d)} want ${JSON.stringify(expected)}`);
            langMatchCount++;
        }
        const jd = res.js.find((x) => x.caseId === fc.caseId);
        assert.deepEqual(jd, expected, `JS reference mismatch on ${fc.caseId}`);
        withJsMatchCount += 4;

        const byId = (arr) => arr.find((x) => x.caseId === fc.caseId);
        lines.push([
            fc.caseId.padEnd(20),
            `Go=${byId(res.go).code}(${byId(res.go).accepted})`.padEnd(22),
            `Py=${byId(res.py).code}(${byId(res.py).accepted})`.padEnd(28),
            `Kt=${byId(res.kt).code}(${byId(res.kt).accepted})`.padEnd(28),
            `JS=${jd.code}`,
        ].join(' | '));
    }
    assert.equal(langMatchCount, 18);
    assert.equal(withJsMatchCount, 24);
    t.diagnostic('\n' + lines.join('\n'));
    t.diagnostic(`TC-46 canonical matrix agreement: 18/18 Go+Python+Kotlin decisions, 24/24 including JS reference`);
});

test('Extra cross-language vectors: manifest fixtures, generation "2", missing recordId, schema boundaries', (t) => {
    const baseValid = JSON.parse(fs.readFileSync(path.join(schemaFixturesDir, 'valid-submit-job.json'), 'utf8'));
    const baseResult = JSON.parse(fs.readFileSync(path.join(schemaFixturesDir, 'valid-ac-result.json'), 'utf8'));

    const vectors = [];
    const expectedById = new Map();

    // All 19 frozen schema manifest fixtures with kind-aware evaluation.
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    const manifestExpectedCode = {
        'valid-submit-job.json': CODES.OK,
        'valid-run-job.json': CODES.OK,
        'valid-ac-result.json': CODES.OK,
        'valid-wa-result.json': CODES.OK,
        'valid-ce-result.json': CODES.OK,
        'valid-infra-timeout-result.json': CODES.OK,
        'invalid-missing-attemptId.json': CODES.ERR_MISSING_FIELD,
        'invalid-missing-generation.json': CODES.ERR_MISSING_FIELD,
        'invalid-wrong-generation-type.json': CODES.ERR_INVALID_GENERATION,
        'invalid-stale-lease-empty.json': CODES.ERR_INVALID_FIELD,
        'invalid-infra-as-wa.json': CODES.ERR_INFRA_VERDICT_CONFLICT,
        'invalid-infra-as-ce.json': CODES.ERR_INFRA_VERDICT_CONFLICT,
        'invalid-negative-timing.json': CODES.ERR_INVALID_FIELD,
        'invalid-unknown-verdict.json': CODES.ERR_INVALID_FIELD,
        'invalid-unknown-schema-version.json': CODES.ERR_UNSUPPORTED_VERSION,
        'invalid-unknown-mode.json': CODES.ERR_UNKNOWN_MODE,
        'invalid-legacy-priority-on-envelope.json': CODES.ERR_INVALID_FIELD,
    };
    for (const entry of manifest.cases) {
        const payload = JSON.parse(fs.readFileSync(path.join(schemaFixturesDir, entry.file), 'utf8'));
        const caseId = `manifest:${entry.file}`;
        const kind = entry.envelope === 'ResultEnvelopeV1' ? 'result' : 'job';
        vectors.push({ caseId, kind, raw: JSON.stringify(payload) });
        expectedById.set(caseId, { accepted: entry.expectValid, code: manifestExpectedCode[entry.file] });
    }

    // Explicit extra boundary vectors required by prompt / schema truth.
    const withGenString = { ...baseValid, generation: '2' };
    vectors.push({ caseId: 'gen-string-2', kind: 'job', raw: JSON.stringify(withGenString) });
    expectedById.set('gen-string-2', { accepted: false, code: CODES.ERR_INVALID_GENERATION });

    const noRecordId = { ...baseValid };
    delete noRecordId.recordId;
    vectors.push({ caseId: 'missing-recordId', kind: 'job', raw: JSON.stringify(noRecordId) });
    expectedById.set('missing-recordId', { accepted: false, code: CODES.ERR_MISSING_FIELD });

    const infraTle = { ...baseResult, infraErrorCode: 'SANDBOX_TIMEOUT', reasonCode: 'SANDBOX_TIMEOUT', verdict: 'TLE' };
    vectors.push({ caseId: 'infra-as-tle', kind: 'result', raw: JSON.stringify(infraTle) });
    expectedById.set('infra-as-tle', { accepted: false, code: CODES.ERR_INFRA_VERDICT_CONFLICT });

    const badTiming = { ...baseResult, phaseTimingsMs: { run: 50, total: 10 } };
    vectors.push({ caseId: 'timing-total-lt-phase', kind: 'result', raw: JSON.stringify(badTiming) });
    expectedById.set('timing-total-lt-phase', { accepted: false, code: CODES.ERR_INVALID_FIELD });

    // Raw lexeme 2.0 (JSON.stringify would collapse to 2): JSON Schema integer accepts 2.0 in all 4.
    const raw20 = JSON.stringify(baseValid).replace('"generation":1', '"generation":2.0');
    assert.ok(raw20.includes('"generation":2.0'));
    vectors.push({ caseId: 'gen-float-lexeme-2.0', kind: 'job', raw: raw20 });
    expectedById.set('gen-float-lexeme-2.0', { accepted: true, code: CODES.OK });

    vectors.push({ caseId: 'gen-max-safe', kind: 'job', raw: JSON.stringify({ ...baseValid, generation: 9007199254740991 }) });
    expectedById.set('gen-max-safe', { accepted: true, code: CODES.OK });

    vectors.push({ caseId: 'gen-over-max-safe', kind: 'job', raw: JSON.stringify({ ...baseValid, generation: 9007199254740992 }) });
    expectedById.set('gen-over-max-safe', { accepted: false, code: CODES.ERR_INVALID_GENERATION });

    vectors.push({ caseId: 'additional-prop', kind: 'job', raw: JSON.stringify({ ...baseValid, hackerField: 1 }) });
    expectedById.set('additional-prop', { accepted: false, code: CODES.ERR_INVALID_FIELD });

    const res = runAllFour(vectors, { now: NOW_DEFAULT, maxBytes: 1048576 }, 'extras');
    for (const v of vectors) {
        const exp = expectedById.get(v.caseId);
        for (const lang of ['js', 'go', 'py', 'kt']) {
            const got = res[lang].find((x) => x.caseId === v.caseId);
            assert.deepEqual(got, { caseId: v.caseId, ...exp }, `${lang} mismatch on ${v.caseId}: got ${JSON.stringify(got)}`);
        }
    }
    t.diagnostic(`Extra cross-language vectors: ${vectors.length} cases x 4 evaluators = ${vectors.length * 4} decisions all match expected`);
});

test('Wire-payload self-test parity: $int64 min/max exact, -0.0 signbit, astral Unicode, maxBytes', (t) => {
    const st = runSelfTests();
    for (const lang of ['js', 'go', 'py', 'kt']) {
        assert.deepEqual(st[lang], st.js, `self-test structure/values differ for ${lang}`);
        assert.equal(st[lang].int64.maxRoundTrip, '9223372036854775807');
        assert.equal(st[lang].int64.minRoundTrip, '-9223372036854775808');
        assert.equal(st[lang].int64.maxMatches, true);
        assert.equal(st[lang].int64.minMatches, true);
        assert.equal(st[lang].negativeZero.isNegativeZero, true, `isNegativeZero must be true in ${lang}`);
        assert.equal(st[lang].negativeZero.reserialized, '{"v":-0.0}');
        assert.equal(st[lang].unicode.roundTrip, 'CodeNavi 😀🚀');
        assert.equal(st[lang].unicode.roundTripEquals, true);
        assert.equal(st[lang].unicode.codePointCount, 11);
        assert.equal(st[lang].unicode.utf16Length, 13);
        assert.equal(st[lang].unicode.astralFirstCodePoint, 128512);
        assert.equal(st[lang].unicode.utf8ByteLength, 17);
        assert.equal(st[lang].maxBytes.rejected, true);
        assert.equal(st[lang].maxBytes.largeRejectedCode, CODES.ERR_PAYLOAD_TOO_LARGE);
    }
    t.diagnostic('Self-test parity: JS === Go === Python === Kotlin (deepStrictEqual) including isNegativeZero=true in all 4');
});

test('CLI --max-bytes pre-decode boundary: exact size passes, size-1 rejects with ERR_PAYLOAD_TOO_LARGE', (t) => {
    const fixtureCases = JSON.parse(fs.readFileSync(tc46CasesPath, 'utf8'));
    const validCase = fixtureCases.find((c) => c.caseId === 'valid');
    const raw = JSON.stringify(validCase.payload);
    const exactBytes = Buffer.byteLength(raw, 'utf8');
    const cases = [{ caseId: 'size-probe', kind: 'job', raw }];

    const fit = runAllFour(cases, { now: NOW_DEFAULT, maxBytes: exactBytes }, 'maxfit');
    for (const lang of ['js', 'go', 'py', 'kt']) {
        assert.deepEqual(fit[lang][0], { caseId: 'size-probe', accepted: true, code: CODES.OK });
    }

    const over = runAllFour(cases, { now: NOW_DEFAULT, maxBytes: exactBytes - 1 }, 'maxover');
    for (const lang of ['js', 'go', 'py', 'kt']) {
        assert.deepEqual(over[lang][0], { caseId: 'size-probe', accepted: false, code: CODES.ERR_PAYLOAD_TOO_LARGE });
    }
    t.diagnostic(`maxBytes exact boundary verified on ${exactBytes}-byte payload: limit=${exactBytes} OK, limit=${exactBytes - 1} ERR_PAYLOAD_TOO_LARGE in all 4`);
});
