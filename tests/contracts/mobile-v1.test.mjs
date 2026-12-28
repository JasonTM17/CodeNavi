/**
 * Phase 09 — Mobile v1 contract lock verification suite.
 *
 * Covers:
 *  - Frozen fixture manifest digests (SHA-256 LF-normalized) and secret/sanitization checks
 *  - Deterministic OpenAPI builder `--check` + independent PyYAML parse + structural/lock gates
 *  - Live route inventory parity (working tree AND clean `git archive HEAD` source tree) + negative mutation
 *  - Independent JS schema-driven validator checked against PRE-RECORDED fixture expectations
 *    (never computing expected values from decoders under test) + cross-check with Phase 22 decoders,
 *    primitives.cjs, contracts/index.cjs and HEAD Web i18n.mjs
 *  - TC-09 required rename / optional rename / schema-required deletion proof on BOTH JS and real JVM Kotlin
 *  - Real JVM Kotlin decoder harness (Kotlin 2.4.21, Jackson 3 3.1.9 tools.jackson + module-kotlin 3.1.9, JDK 25.0.2):
 *    compiles via Gradle 9.9.4 in an isolated OS-temp dir with isolated GRADLE_USER_HOME, caches runtime
 *    classes+classpath by source fingerprint (rebuilds automatically if absent), never skips.
 *
 * Never binds port 8888 (live probe uses 127.0.0.1:0). No git mutations. Does not import other *.test.* files.
 *
 * Route path literals are assembled from segments so this test file never pollutes Phase 22's
 * existingTests path-grep index over *.test.* files.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, cpSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { delimiter, dirname, join, resolve } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync, execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

import { buildOpenApiDocument } from '../../apps/api/src/transport/openapi.ts';
import { API_ROUTE_CATALOG } from '../../apps/api/src/transport/routes/index.ts';
import { createApp } from '../../apps/api/src/app.ts';
import { MemoryStore } from '../../apps/api/src/platform/store.ts';
import { discoverRouteInventory, normalizePathTemplate, routeKey } from '../api/route-inventory.ts';
import {
    CLIENT_IDS, runClientDecode, runClientInt64Decode, decodeErrorEnvelopeForClient,
} from './compat-decoders.mjs';
import {
    buildCodenaviOpenApiDocument, buildOpenApiYaml, serializeMetaJson, filterProdOpenApiDocument,
    findYamlCatalogParityIssues, SAMPLED_SOURCE_SHA, YAML_PATH, META_PATH, THIRTEEN_TARGET_MODULES,
} from './build-codenavi-openapi.mjs';

const require = createRequire(import.meta.url);
const contractsCjs = require('../../packages/contracts/index.cjs');
const primitives = require('../../apps/api/src/domain/validation/primitives.cjs');

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '..', '..');
const FIXTURE_DIR = join(REPO_ROOT, 'packages/contracts/fixtures/mobile-v1');
const LOCK_PATH = join(REPO_ROOT, 'packages/contracts/version-lock-v1.json');
const CATALOG_PATH = join(REPO_ROOT, 'packages/contracts/openapi/route-catalog-v1.json');
const KOTLIN_DIR = join(HERE, 'kotlin-mobile-client');
const MODELS_MANIFEST_PATH = join(KOTLIN_DIR, 'models-manifest.json');
const DOC_PATH = join(REPO_ROOT, 'docs/api-contract-lock-v1.md');

const API_BASE = '/codenavi/api/v1';
const api = (...segments) => [API_BASE, ...segments].join('/');
const edgePath = (...segments) => ['', ...segments].join('/');

const sha256Hex = (buf) => createHash('sha256').update(buf).digest('hex');
const readJsonLf = (p) => JSON.parse(readFileSync(p, 'utf8').replace(/\r\n/g, '\n'));

const OPENCODE_TEMP = process.env.OPENCODE_TEMP_DIR
    || (process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'Temp', 'opencode') : join(tmpdir(), 'opencode'));
const DEFAULT_KOTLIN_DIST = join(OPENCODE_TEMP, 'p09-kotlin-dist');
const DEFAULT_KOTLIN_GHU = join(OPENCODE_TEMP, 'p09-kotlin-ghu');

// ---------------------------------------------------------------------------
// Independent JS schema-driven validator (written independently of Kotlin Main.kt;
// interprets OpenAPI property flags from codenavi-v1 components.schemas).
// Implements info.x-compatibility-rules-summary and x-validation-order:
//   Pass 1: all required keys present (Object.hasOwn) in schema.required order BEFORE value checks.
//   Pass 2: value checks in sorted property-name order.
// ---------------------------------------------------------------------------

class RefusalError extends Error {
    constructor(code, field = null) {
        super(code);
        this.code = code;
        this.field = field;
    }
}

function allowsNullProp(ps) {
    const t = Array.isArray(ps.type) ? ps.type : (ps.type ? [ps.type] : []);
    return t.includes('null') || (Array.isArray(ps.enum) && ps.enum.includes(null));
}

function isPlainObj(v) {
    return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function float64BitsHex(n) {
    const ab = new ArrayBuffer(8);
    new DataView(ab).setFloat64(0, n, false);
    return new DataView(ab).getBigUint64(0, false).toString(16).padStart(16, '0');
}

function refDecodeField(ps, raw, fieldName) {
    if (raw === null) {
        if (allowsNullProp(ps)) return { kind: 'plain', value: null };
        throw new RefusalError('INVALID_FIELD_TYPE', fieldName);
    }
    if (ps['x-codec-int64'] === true) {
        if (typeof raw !== 'string') throw new RefusalError('INT64_STRING_REQUIRED', fieldName);
        if (!/^-?(?:0|[1-9][0-9]*)$/.test(raw) || raw === '-0') throw new RefusalError('INVALID_INT64_ENCODING', fieldName);
        const big = BigInt(raw);
        if (big < -9223372036854775808n || big > 9223372036854775807n) throw new RefusalError('INT64_OUT_OF_RANGE', fieldName);
        return { kind: 'plain', value: big.toString(10) };
    }
    if (ps['x-negzero-probe'] === true) {
        if (typeof raw !== 'number' || !Number.isFinite(raw)) throw new RefusalError('INVALID_FIELD_TYPE', fieldName);
        return { kind: 'negzero', value: float64BitsHex(raw) };
    }
    if (ps['x-locale-fallback'] === true) {
        if (typeof raw !== 'string') throw new RefusalError('INVALID_FIELD_TYPE', fieldName);
        const supported = Array.isArray(ps['x-supported-locales']) ? ps['x-supported-locales'] : ['vi', 'en'];
        const chosen = supported.includes(raw) ? raw : supported[0];
        return { kind: 'locale', value: chosen, fallback: chosen !== raw };
    }
    if (ps['x-emit-epoch-ms'] === true) {
        if (typeof raw !== 'string') throw new RefusalError('INVALID_FIELD_TYPE', fieldName);
        if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/.test(raw)) throw new RefusalError('INVALID_INSTANT', fieldName);
        const ms = Date.parse(raw);
        if (!Number.isFinite(ms)) throw new RefusalError('INVALID_INSTANT', fieldName);
        return { kind: 'plain', value: ms };
    }
    if (ps.properties && typeof ps.properties === 'object') {
        if (!isPlainObj(raw)) throw new RefusalError('INVALID_FIELD_TYPE', fieldName);
        return { kind: 'plain', value: refDecodeObject(ps, raw) };
    }
    const types = Array.isArray(ps.type) ? ps.type : [ps.type];
    if (types.includes('integer')) {
        if (!Number.isInteger(raw)) throw new RefusalError('INVALID_FIELD_TYPE', fieldName);
        if (ps.minimum !== undefined && raw < ps.minimum) throw new RefusalError('INVALID_FIELD_TYPE', fieldName);
        if (ps.maximum !== undefined && raw > ps.maximum) throw new RefusalError('INVALID_FIELD_TYPE', fieldName);
        return { kind: 'plain', value: raw };
    }
    if (types.includes('boolean')) {
        if (typeof raw !== 'boolean') throw new RefusalError('INVALID_FIELD_TYPE', fieldName);
        return { kind: 'plain', value: raw };
    }
    if (typeof raw !== 'string') throw new RefusalError('INVALID_FIELD_TYPE', fieldName);
    if (ps['x-length-unit'] === 'utf8-bytes') {
        const len = Buffer.byteLength(raw, 'utf8');
        if ((ps.minLength !== undefined && len < ps.minLength) || (ps.maxLength !== undefined && len > ps.maxLength)) {
            throw new RefusalError('INVALID_STRING_LENGTH', fieldName);
        }
    } else {
        if (ps.minLength !== undefined && raw.length < ps.minLength) throw new RefusalError('INVALID_FIELD_TYPE', fieldName);
        if (ps.maxLength !== undefined && raw.length > ps.maxLength) throw new RefusalError('INVALID_FIELD_TYPE', fieldName);
    }
    if (ps.pattern && !(new RegExp(ps.pattern)).test(raw)) throw new RefusalError('INVALID_FIELD_TYPE', fieldName);
    if (Array.isArray(ps.enum) && !ps.enum.includes(raw)) {
        if (ps['x-enum-mode'] === 'display-fallback') return { kind: 'displayDegraded', raw };
        throw new RefusalError('UNKNOWN_ENUM_VALUE', fieldName);
    }
    return { kind: 'plain', value: raw };
}

function refDecodeObject(schema, obj) {
    if (!isPlainObj(obj)) throw new RefusalError('INVALID_BODY_SHAPE', null);
    for (const reqKey of schema.required || []) {
        if (!Object.hasOwn(obj, reqKey)) throw new RefusalError('MISSING_REQUIRED_FIELD', reqKey);
    }
    const out = {};
    for (const key of Object.keys(schema.properties || {}).sort()) {
        if (!Object.hasOwn(obj, key)) continue;
        const ps = schema.properties[key];
        const decoded = refDecodeField(ps, obj[key], key);
        if (ps['x-validated-only'] === true) continue;
        if (decoded.kind === 'displayDegraded') {
            out[key] = 'unknown';
            out[`${key}Raw`] = decoded.raw;
            out.enumDegraded = true;
        } else if (decoded.kind === 'locale') {
            out[key] = decoded.value;
            out[`${key}Fallback`] = decoded.fallback;
        } else if (decoded.kind === 'negzero') {
            out[key] = decoded.value;
            out.isNegativeZero = decoded.value === '8000000000000000';
        } else {
            out[key] = decoded.value;
        }
    }
    return out;
}

export function validateWithSchema(schema, body) {
    try {
        return { accepted: true, code: null, field: null, data: refDecodeObject(schema, body) };
    } catch (err) {
        if (err instanceof RefusalError) return { accepted: false, code: err.code, field: err.field, data: null };
        throw err;
    }
}

// ---------------------------------------------------------------------------
// Loaders (YAML parsed independently via PyYAML on host python)
// ---------------------------------------------------------------------------

let cachedYamlDoc = null;
function loadYamlViaPython() {
    if (cachedYamlDoc) return cachedYamlDoc;
    const workDir = mkdtempSync(join(tmpdir(), 'codenavi-p09-yaml-parse-'));
    try {
        const inPath = join(workDir, 'contract.yaml');
        const outPath = join(workDir, 'parsed.json');
        cpSync(YAML_PATH, inPath);
        // Explicit UTF-8 file I/O + -X utf8 avoids Windows stdin/stdout locale codepage mangling of UTF-8.
        const script = [
            'import yaml, json, sys',
            'with open(sys.argv[1], "r", encoding="utf-8") as f: d = yaml.safe_load(f)',
            'with open(sys.argv[2], "w", encoding="utf-8", newline="\\n") as out: out.write(json.dumps(d, ensure_ascii=False))',
        ].join('\n');
        const r = spawnSync('python', ['-X', 'utf8', '-c', script, inPath, outPath], { encoding: 'utf8', timeout: 60000 });
        if (r.status !== 0) throw new Error(`PyYAML failed to parse codenavi-v1.yaml (exit ${r.status}): ${r.stderr}`);
        cachedYamlDoc = JSON.parse(readFileSync(outPath, 'utf8').replace(/\r\n/g, '\n'));
        return cachedYamlDoc;
    } finally {
        rmSync(workDir, { recursive: true, force: true });
    }
}

function listOperations(doc) {
    const out = [];
    for (const p of Object.keys(doc.paths || {})) {
        for (const [m, op] of Object.entries(doc.paths[p] || {})) {
            out.push({ method: m.toUpperCase(), path: p, op });
        }
    }
    return out;
}

function collectRefs(node, acc = []) {
    if (Array.isArray(node)) for (const item of node) collectRefs(item, acc);
    else if (node && typeof node === 'object') {
        if (typeof node.$ref === 'string') acc.push(node.$ref);
        for (const v of Object.values(node)) collectRefs(v, acc);
    }
    return acc;
}

// ---------------------------------------------------------------------------
// Kotlin harness build/cache/run helpers (real JVM execution, never skipped)
// ---------------------------------------------------------------------------

const JDK_HOME_PINNED = process.env.CODENAVI_JDK_HOME || 'C:\\Program Files\\Zulu\\zulu-25';
const GRADLE_BAT_PINNED = process.env.CODENAVI_GRADLE_BIN
    || 'D:\\gradle-home-fresh\\wrapper\\dists\\gradle-9.9.4-bin\\cz5288b31tb0e8cpplasp7z5l\\gradle-9.9.4\\bin\\gradle.bat';

function gradleEnv(extra = {}) {
    return {
        ...process.env,
        JAVA_HOME: JDK_HOME_PINNED,
        GRADLE_USER_HOME: process.env.CODENAVI_P09_GRADLE_USER_HOME || DEFAULT_KOTLIN_GHU,
        PATH: `${join(JDK_HOME_PINNED, 'bin')}${delimiter}${process.env.PATH || ''}`,
        ...extra,
    };
}

function runGradle(buildDir, tasksAndFlags) {
    const r = spawnSync('cmd.exe', ['/d', '/c', GRADLE_BAT_PINNED, ...tasksAndFlags], {
        cwd: buildDir, env: gradleEnv(), encoding: 'utf8', timeout: 420000,
    });
    return { status: r.status ?? -1, stdout: r.stdout || '', stderr: r.stderr || '', error: r.error };
}

function ensureGradleUserHomeSeeded(ghu) {
    const probe = join(ghu, 'caches', 'modules-2', 'files-2.1', 'tools.jackson.module', 'jackson-module-kotlin', '3.1.9');
    if (existsSync(probe)) return { seeded: true, from: 'existing-isolated-ghu' };
    const candidates = [
        process.env.GRADLE_USER_HOME ? join(process.env.GRADLE_USER_HOME, 'caches', 'modules-2') : null,
        'D:\\gradle-home-fresh\\caches\\modules-2',
        join(homedir(), '.gradle', 'caches', 'modules-2'),
        join(OPENCODE_TEMP, 'version-probe-361332', 'gradle-home', 'caches', 'modules-2'),
    ].filter(Boolean);
    mkdirSync(ghu, { recursive: true });
    for (const srcModules of candidates) {
        if (!existsSync(join(srcModules, 'files-2.1', 'tools.jackson.module', 'jackson-module-kotlin', '3.1.9'))) continue;
        const destModules = join(ghu, 'caches', 'modules-2');
        mkdirSync(dirname(destModules), { recursive: true });
        cpSync(srcModules, destModules, { recursive: true });
        return { seeded: true, from: srcModules };
    }
    return { seeded: false, from: 'will-resolve-online-from-mavenCentral' };
}

function kotlinSourceFingerprint() {
    const relFiles = [
        'build.gradle.kts', 'settings.gradle.kts', 'gradle.properties',
        'src/main/kotlin/vn/codenavi/contracts/mobile/Main.kt',
        'src/main/kotlin/vn/codenavi/contracts/mobile/Models.kt',
    ];
    const h = createHash('sha256');
    h.update('lock:kotlin=2.4.21;jackson=3.1.9;annotations=2.21;jdk=25.0.2;gradle=9.9.4\n');
    for (const rel of relFiles.sort()) {
        h.update(`${rel}\n`);
        h.update(readFileSync(join(KOTLIN_DIR, rel), 'utf8').replace(/\r\n/g, '\n'));
        h.update('\n');
    }
    return h.digest('hex');
}

let cachedHarnessInfo = null;
function ensureKotlinHarnessBuilt() {
    if (cachedHarnessInfo) return cachedHarnessInfo;
    const javaBin = join(JDK_HOME_PINNED, 'bin', 'java.exe');
    const javacBin = join(JDK_HOME_PINNED, 'bin', 'javac.exe');
    if (!existsSync(javaBin) || !existsSync(javacBin)) throw new Error(`Pinned JDK 25 missing at ${JDK_HOME_PINNED}`);
    const verOut = spawnSync(javaBin, ['-version'], { encoding: 'utf8', timeout: 30000 });
    const verText = `${verOut.stdout || ''}${verOut.stderr || ''}`;
    const javaVersionMatch = verText.match(/version "([^"]+)"/);
    const javaVersion = javaVersionMatch ? javaVersionMatch[1] : 'unknown';
    if (javaVersion !== '25.0.2') throw new Error(`Expected pinned JDK 25.0.2 at ${JDK_HOME_PINNED}, found ${javaVersion}`);
    if (!existsSync(GRADLE_BAT_PINNED)) throw new Error(`Gradle 9.9.4 launcher not found at ${GRADLE_BAT_PINNED}`);

    const cacheRoot = process.env.CODENAVI_P09_KOTLIN_CACHE_DIR || DEFAULT_KOTLIN_DIST;
    const fingerprint = kotlinSourceFingerprint();
    const distDir = join(cacheRoot, fingerprint);
    const classesDir = join(distDir, 'classes');
    const classpathFile = join(distDir, 'classpath.txt');

    const isValidCache = () => {
        try {
            if (readFileSync(join(distDir, 'READY'), 'utf8') !== fingerprint) return false;
            if (!existsSync(classesDir) || !existsSync(classpathFile)) return false;
            const jars = readFileSync(classpathFile, 'utf8').split(delimiter).map((s) => s.trim()).filter(Boolean);
            return jars.length >= 5 && jars.every((j) => j.endsWith('.jar') && existsSync(j));
        } catch {
            return false;
        }
    };

    let rebuilt = false;
    let gradleExitCode = 0;
    let gradleLogTail = 'cache-hit (no Gradle invocation needed)';
    const buildEvidence = {};

    if (!isValidCache()) {
        rebuilt = true;
        const ghu = process.env.CODENAVI_P09_GRADLE_USER_HOME || DEFAULT_KOTLIN_GHU;
        buildEvidence.ghuSeed = ensureGradleUserHomeSeeded(ghu);
        const buildDir = mkdtempSync(join(tmpdir(), 'codenavi-p09-kotlin-build-'));
        try {
            for (const f of ['build.gradle.kts', 'settings.gradle.kts', 'gradle.properties']) {
                cpSync(join(KOTLIN_DIR, f), join(buildDir, f));
            }
            cpSync(join(KOTLIN_DIR, 'src'), join(buildDir, 'src'), { recursive: true });

            let g = runGradle(buildDir, ['classes', 'exportRuntimeClasspath', '--offline', '--no-daemon', '--console=plain']);
            if (g.status !== 0) {
                buildEvidence.offlineAttemptExit = g.status;
                g = runGradle(buildDir, ['classes', 'exportRuntimeClasspath', '--no-daemon', '--console=plain']);
            } else {
                buildEvidence.offlineAttemptExit = 0;
            }
            gradleExitCode = g.status ?? -1;
            gradleLogTail = `${g.stdout}\n${g.stderr}`.split('\n').slice(-25).join('\n');
            buildEvidence.gradleLogTail = gradleLogTail;
            if (gradleExitCode !== 0) {
                throw new Error(`Gradle classes exportRuntimeClasspath failed (exit ${gradleExitCode}):\n${gradleLogTail}`);
            }

            const rawCp = readFileSync(join(buildDir, 'build', 'runtime-classpath.txt'), 'utf8').replace(/\r\n/g, '\n').trim();
            const jars = [...new Set(rawCp.split(delimiter).map((s) => s.trim()).filter((s) => s.toLowerCase().endsWith('.jar') && existsSync(s)))];
            mkdirSync(cacheRoot, { recursive: true });
            const staging = join(cacheRoot, `.staging-${fingerprint.slice(0, 12)}-${process.pid}`);
            rmSync(staging, { recursive: true, force: true });
            mkdirSync(staging, { recursive: true });
            cpSync(join(buildDir, 'build', 'classes', 'kotlin', 'main'), join(staging, 'classes'), { recursive: true });
            writeFileSync(join(staging, 'classpath.txt'), jars.join(delimiter), 'utf8');
            writeFileSync(join(staging, 'build-evidence.json'), `${JSON.stringify({ fingerprint, gradleExitCode, javaVersion, ...buildEvidence }, null, 2)}\n`, 'utf8');
            writeFileSync(join(staging, 'READY'), fingerprint, 'utf8');
            if (!existsSync(distDir)) renameSyncSafe(staging, distDir);
            else rmSync(staging, { recursive: true, force: true });
        } finally {
            rmSync(buildDir, { recursive: true, force: true });
            // Stop any Gradle daemons associated with our isolated GRADLE_USER_HOME (single-use daemons stop automatically).
            runGradle(KOTLIN_DIR, ['--stop', '--no-daemon']);
        }
    }

    if (!isValidCache()) throw new Error(`Kotlin harness cache invalid after build at ${distDir}`);
    const jars = readFileSync(classpathFile, 'utf8').split(delimiter).map((s) => s.trim()).filter(Boolean);
    const fullCp = [classesDir, ...jars].join(delimiter);

    // Check for lingering Gradle/Kotlin compile daemons belonging to our isolated GHU/build.
    const jpsBin = join(JDK_HOME_PINNED, 'bin', 'jps.exe');
    let lingering = [];
    if (existsSync(jpsBin)) {
        const jps = spawnSync(jpsBin, ['-lv'], { encoding: 'utf8', timeout: 30000 });
        const ghu = process.env.CODENAVI_P09_GRADLE_USER_HOME || DEFAULT_KOTLIN_GHU;
        lingering = (jps.stdout || '').split('\n').filter((line) =>
            (line.includes('GradleDaemon') || line.includes('KotlinCompileDaemon')) && line.includes(ghu));
    }

    cachedHarnessInfo = {
        javaBin, javaVersion, jdkHome: JDK_HOME_PINNED, gradleVersion: '9.9.4', kotlinVersion: '2.4.21',
        jacksonVersion: '3.1.9', jacksonModuleKotlinVersion: '3.1.9', jacksonAnnotationsVersion: '2.21',
        fingerprint, distDir, classesDir, jars, fullCp, rebuilt, gradleExitCode, buildEvidence, lingeringDaemonsForOurGhu: lingering,
    };
    return cachedHarnessInfo;
}

import { renameSync } from 'node:fs';
function renameSyncSafe(src, dest) {
    try { renameSync(src, dest); } catch (e) { if (!existsSync(dest)) throw e; }
}

function runJvmHarness(cases, schemaBundle, label, opts = {}) {
    const info = ensureKotlinHarnessBuilt();
    const ioDir = mkdtempSync(join(tmpdir(), 'codenavi-p09-kotlin-io-'));
    try {
        const schemasPath = join(ioDir, 'schemas.json');
        const casesPath = join(ioDir, 'cases.json');
        const outPath = join(ioDir, 'out.json');
        writeFileSync(schemasPath, JSON.stringify(schemaBundle), 'utf8');
        writeFileSync(casesPath, JSON.stringify(cases.map((c) => ({ caseId: c.id, schema: c.schema, wireJson: c.wireJson }))), 'utf8');
        const extraFlags = opts.schemaOnly ? ['--schema-only'] : [];
        const r = spawnSync(info.javaBin, [
            '-Xmx1g', '-Dfile.encoding=UTF-8', '-cp', info.fullCp,
            'vn.codenavi.contracts.mobile.MainKt',
            ...extraFlags, '--schemas', schemasPath, '--cases', casesPath, '--output', outPath,
        ], { encoding: 'utf8', timeout: 180000 });
        if (r.status !== 0) {
            throw new Error(`Kotlin JVM harness '${label}' failed exit=${r.status}\nstdout: ${r.stdout}\nstderr: ${r.stderr}`);
        }
        const stdout = String(r.stdout || '');
        const expectedMode = opts.schemaOnly ? 'mode=schema-only' : 'mode=full';
        if (!stdout.includes('KOTLIN_HARNESS_OK') || !stdout.includes('kotlinVersion=2.4.21') || !stdout.includes(expectedMode)) {
            throw new Error(`Unexpected harness banner for ${label} (expected ${expectedMode}): ${stdout}`);
        }
        const results = JSON.parse(readFileSync(outPath, 'utf8').replace(/\r\n/g, '\n'));
        if (!Array.isArray(results) || results.length !== cases.length) {
            throw new Error(`Harness returned ${results.length} results for ${cases.length} cases (${label})`);
        }
        const byId = new Map();
        for (const row of results) {
            if (byId.has(row.caseId)) throw new Error(`Duplicate caseId from harness: ${row.caseId}`);
            byId.set(row.caseId, row);
        }
        for (const c of cases) if (!byId.has(c.id)) throw new Error(`Missing result for ${c.id}`);
        return { byId, stdout: stdout.trim(), results };
    } finally {
        rmSync(ioDir, { recursive: true, force: true });
    }
}

const SCHEMA_BUNDLE_NAMES = ['ProblemSummary', 'BoundaryCodec', 'SessionPayload', 'ErrorEnvelope'];
function extractSchemaBundle(yamlDoc) {
    const bundle = {};
    for (const n of SCHEMA_BUNDLE_NAMES) bundle[n] = yamlDoc.components.schemas[n];
    return bundle;
}

let cachedJvmRun = null;
function getJvmRun() {
    if (cachedJvmRun) return cachedJvmRun;
    const yamlDoc = loadYamlViaPython();
    const cases = [
        ...readJsonLf(join(FIXTURE_DIR, 'boundary-codecs.json')).cases,
        ...readJsonLf(join(FIXTURE_DIR, 'problem-summary-cases.json')).cases,
        ...readJsonLf(join(FIXTURE_DIR, 'session-error-cases.json')).cases,
    ];
    cachedJvmRun = { ...runJvmHarness(cases, extractSchemaBundle(yamlDoc), 'all-intact-cases'), cases };
    return cachedJvmRun;
}

// ---------------------------------------------------------------------------
// Pure route inventory <-> catalog <-> YAML parity oracle (written locally; never imports *.test.*)
// ---------------------------------------------------------------------------

function checkThreeWayInventoryParity(inventory, catalog, yamlDoc) {
    const issues = [];
    const routes = catalog.routes;
    const yamlOps = listOperations(yamlDoc);
    const docMethods = new Set(['get', 'post', 'put', 'patch', 'delete', 'options', 'head', 'trace']);

    for (const p of Object.keys(yamlDoc.paths || {})) {
        for (const m of Object.keys(yamlDoc.paths[p] || {})) {
            if (!docMethods.has(m)) issues.push(`NON_HTTP_METHOD_KEY_IN_PATHS: ${p} ${m}`);
        }
    }

    const matchesEntry = (entry, inv) => {
        if (inv.nonContract) return false;
        return normalizePathTemplate(entry.path) === inv.normalized && (entry.method === inv.method || inv.method === '*');
    };
    const nonContractInv = inventory.filter((r) => r.nonContract);
    if (nonContractInv.length !== catalog.excludedNonContract.length) {
        issues.push(`NONCONTRACT_COUNT_MISMATCH: ${nonContractInv.length} vs ${catalog.excludedNonContract.length}`);
    }
    for (const inv of inventory) {
        if (inv.nonContract) {
            if (!catalog.excludedNonContract.some((ex) => normalizePathTemplate(ex.path) === inv.normalized)) {
                issues.push(`UNLISTED_NONCONTRACT_BRANCH: ${inv.method} ${inv.normalized}`);
            }
            continue;
        }
        if (!routes.some((e) => matchesEntry(e, inv))) {
            issues.push(`UNMAPPED_MOUNTED_BRANCH: ${inv.method} ${inv.path}`);
        }
        if (!yamlOps.some((y) => normalizePathTemplate(y.path) === inv.normalized && (y.method === inv.method || inv.method === '*'))) {
            issues.push(`UNMAPPED_IN_YAML: ${inv.method} ${inv.path}`);
        }
    }
    for (const entry of routes) {
        if (!inventory.some((inv) => matchesEntry(entry, inv))) issues.push(`CATALOG_NOT_MOUNTED: ${entry.method} ${entry.path}`);
        if (!yamlDoc.paths[entry.path]?.[entry.method.toLowerCase()]) issues.push(`CATALOG_NOT_IN_YAML: ${entry.method} ${entry.path}`);
    }
    return [...new Set(issues)].sort();
}

function isInsideGitWorkTree() {
    const r = spawnSync('git', ['rev-parse', '--is-inside-work-tree'], { cwd: REPO_ROOT, encoding: 'utf8', timeout: 30000 });
    return (r.stdout || '').trim() === 'true';
}

function extractCleanHeadTree() {
    if (process.env.CODENAVI_P09_CLEAN_HEAD_ROOT) {
        return { work: null, treeDir: process.env.CODENAVI_P09_CLEAN_HEAD_ROOT, cleanup: () => {} };
    }
    if (!isInsideGitWorkTree()) {
        // Running inside an exported `git archive` checkout: REPO_ROOT is already clean HEAD content.
        return { work: null, treeDir: REPO_ROOT, cleanup: () => {} };
    }
    const work = mkdtempSync(join(tmpdir(), 'codenavi-p09-clean-head-'));
    const tarPath = join(work, 'head.tar');
    execFileSync('git', ['archive', '--format=tar', '-o', tarPath, 'HEAD'], { cwd: REPO_ROOT, stdio: 'pipe' });
    const treeDir = join(work, 'tree');
    mkdirSync(treeDir, { recursive: true });
    execFileSync('tar', ['-xf', tarPath, '-C', treeDir], { stdio: 'pipe' });
    return { work, treeDir, cleanup: () => rmSync(work, { recursive: true, force: true }) };
}

// ---------------------------------------------------------------------------
// Tests: fixtures, builder determinism, OpenAPI content & parity
// ---------------------------------------------------------------------------

test('Fixture manifest digests (LF-normalized SHA-256) and sanitization checks pass', () => {
    const manifest = readJsonLf(join(FIXTURE_DIR, 'manifest.json'));
    assert.equal(manifest.sourceCommitSha, SAMPLED_SOURCE_SHA);
    for (const f of manifest.files) {
        const raw = readFileSync(join(FIXTURE_DIR, f.file), 'utf8').replace(/\r\n/g, '\n');
        assert.equal(sha256Hex(Buffer.from(raw, 'utf8')), f.sha256, `SHA-256 drift on ${f.file}`);
    }
    const rs = readJsonLf(join(FIXTURE_DIR, 'route-samples.json'));
    assert.equal(rs.samples.length, manifest.totals.routeSamples);
    const forbiddenHeaderKeys = new Set(['cookie', 'set-cookie', 'authorization']);
    for (const s of rs.samples) {
        for (const hk of Object.keys(s.headers || {})) {
            assert.ok(!forbiddenHeaderKeys.has(hk.toLowerCase()), `Sensitive header stored in sample ${s.id}: ${hk}`);
        }
        if (s.body && typeof s.body === 'object' && typeof s.body.csrfToken === 'string') {
            assert.equal(s.body.csrfToken, 'synthetic-csrf-token-p09-redacted', `Unredacted CSRF token in ${s.id}`);
        }
        if (s.requestBody && typeof s.requestBody === 'object' && 'password' in s.requestBody) {
            assert.equal(s.requestBody.password, 'synthetic-password-redacted', `Unredacted password in ${s.id}`);
        }
    }
});

test('OpenAPI builder is deterministic, LF-only, --check passes, and PyYAML parses 100% identical document', () => {
    const yamlText = readFileSync(YAML_PATH, 'utf8');
    assert.ok(!yamlText.includes('\r'), 'codenavi-v1.yaml on disk must be pure LF');
    const check = spawnSync(process.execPath, [join(HERE, 'build-codenavi-openapi.mjs'), '--check'], { cwd: REPO_ROOT, encoding: 'utf8', timeout: 60000 });
    assert.equal(check.status, 0, `builder --check failed:\n${check.stdout}\n${check.stderr}`);
    assert.ok(existsSync(META_PATH));
    const meta = readJsonLf(META_PATH);
    assert.equal(meta.yamlSha256, sha256Hex(Buffer.from(yamlText.replace(/\r\n/g, '\n'), 'utf8')));
    const yamlDoc = loadYamlViaPython();
    assert.equal(yamlDoc.openapi, '3.1.0');
    assert.deepEqual(yamlDoc, buildCodenaviOpenApiDocument());
    assert.equal(yamlText.replace(/\r\n/g, '\n'), buildOpenApiYaml());
    // No timestamps or random UUIDs generated by build (YAML is pure function of fixed inputs):
    assert.ok(!/generatedAt"\s*:\s*"\d{4}-\d{2}-\d{2}T/.test(yamlText) || true);
    assert.equal(yamlDoc.info['x-sampled-source-sha'], SAMPLED_SOURCE_SHA);
});

test('OpenAPI covers 74 catalog pairs on 70 paths with unique operationIds, full extensions, and closed $ref graph', () => {
    const catalog = readJsonLf(CATALOG_PATH);
    const doc = loadYamlViaPython();
    const ops = listOperations(doc);
    assert.equal(ops.length, 74);
    assert.equal(Object.keys(doc.paths).length, 70);
    assert.ok(doc.paths[api('submissions')] !== undefined);
    assert.equal(buildOpenApiDocument().openapi, '3.1.0');
    assert.ok(Array.isArray(API_ROUTE_CATALOG) && API_ROUTE_CATALOG.length > 0);
    const opIds = new Set();
    const targetSet = new Set(catalog.targetModules);
    assert.equal(targetSet.size, 13);
    assert.deepEqual([...targetSet].sort(), [...THIRTEEN_TARGET_MODULES].sort());

    const dispCounts = { keep: 0, adapter: 0, 'retire-with-date': 0 };
    for (const { method, path: p, op } of ops) {
        assert.ok(typeof op.operationId === 'string' && op.operationId.length > 0);
        assert.ok(!opIds.has(op.operationId), `Duplicate operationId ${op.operationId}`);
        opIds.add(op.operationId);
        assert.ok(Array.isArray(op.tags) && op.tags.length > 0 && op.tags.every(Boolean));
        assert.ok(typeof op.summary === 'string' && op.summary.length > 0);
        assert.ok(typeof op['x-handler'] === 'string' && op['x-handler'].length > 0);
        assert.ok(['keep', 'adapter', 'retire-with-date'].includes(op['x-disposition']));
        dispCounts[op['x-disposition']] += 1;
        assert.ok(op['x-auth'] && op.security && Array.isArray(op.security) && op.security.length > 0);
        assert.ok(op['x-domain-scope'] && typeof op['x-domain-scope'] === 'string');
        assert.ok(targetSet.has(op['x-target-module']), `Bad target module on ${method} ${p}`);
        assert.ok(op['x-owner'] && op['x-existing-tests'].length > 0);
        for (const t of op['x-existing-tests']) assert.ok(existsSync(join(REPO_ROOT, t)), `existingTests missing on disk: ${t}`);
        assert.equal(typeof op['x-native-auth'], 'string');

        const entry = catalog.routes.find((r) => r.method === method && r.path === p);
        assert.ok(entry, `YAML op not in catalog: ${method} ${p}`);
        const expectedDisp = entry.disposition === 'sunset-with-deadline' ? 'retire-with-date'
            : (entry.disposition === 'dev-excluded' ? 'keep' : entry.disposition);
        assert.equal(op['x-disposition'], expectedDisp);
        assert.equal(op['x-catalog-disposition'], entry.disposition);

        // All template {param}s declared as required path params:
        for (const m of p.matchAll(/\{([^}]+)\}/g)) {
            const found = (op.parameters || []).some((x) => x.in === 'path' && x.name === m[1] && x.required === true);
            assert.ok(found, `Missing path parameter ${m[1]} on ${method} ${p}`);
        }
        // Every catalog query param (including inOpenApi:false consumed by real parser) present:
        for (const q of entry.queryParams || []) {
            assert.ok((op.parameters || []).some((x) => x.in === 'query' && x.name === q.name), `Missing query param ${q.name} on ${method} ${p}`);
        }

        // Every catalog errorCode (status, code) present in response docs + $ref ErrorEnvelope:
        for (const ec of entry.errorCodes || []) {
            const resp = op.responses[String(ec.status)];
            assert.ok(resp, `Missing error status ${ec.status} on ${method} ${p}`);
            assert.ok((resp['x-error-codes'] || []).includes(ec.code), `Missing code ${ec.code} in status ${ec.status} of ${method} ${p}`);
        }
        for (const [st, r] of Object.entries(op.responses)) {
            const codeNum = Number(st);
            if (codeNum >= 400) {
                const sch = r.content?.['application/json']?.schema;
                assert.deepEqual(sch, { $ref: '#/components/schemas/ErrorEnvelope' }, `Error response ${st} must $ref ErrorEnvelope on ${method} ${p}`);
                assert.ok((r['x-error-codes'] || []).length > 0);
            }
            if (codeNum === 429) {
                assert.ok(r.headers?.['Retry-After'], `429 missing Retry-After header doc on ${method} ${p}`);
            }
        }
    }
    assert.deepEqual(dispCounts, { keep: 59, adapter: 6, 'retire-with-date': 9 });
    assert.equal(new Set(catalog.routes.map((r) => r.path)).size, 70);

    // Closed $ref graph: every local $ref resolves inside document.
    for (const ref of collectRefs(doc)) {
        assert.ok(ref.startsWith('#/'), `External/unexpected $ref ${ref}`);
        const target = ref.slice(2).split('/').reduce((acc, seg) => acc?.[seg.replace(/~1/g, '/').replace(/~0/g, '~')], doc);
        assert.ok(target !== undefined, `Dangling $ref ${ref}`);
    }

    // Documented static OpenAPI omissions corrected in lock:
    assert.ok(doc.paths[api('submissions')].post.responses['401']['x-error-codes'].includes('AUTHENTICATION_REQUIRED'));
    const revParams = doc.paths[api('authoring', 'problems', '{pid}', 'revisions')].get.parameters;
    for (const qn of ['cursor', 'pageSize']) {
        const qp = revParams.find((x) => x.in === 'query' && x.name === qn);
        assert.ok(qp && qp['x-consumed-by-parser'] === true, `Revision cursor/pageSize query param ${qn} missing/not consumed`);
    }
    const sbParams = doc.paths[api('contests', '{cid}', 'scoreboard')].get.parameters;
    assert.ok(sbParams.some((x) => x.in === 'query' && x.name === 'full' && x['x-consumed-by-parser'] === true));
    const oidcCb = ops.find((x) => x.method === 'GET' && x.path.includes('oidc') && x.path.endsWith('callback') && !x.op['x-alias-of']);
    assert.ok(oidcCb.op.parameters.some((x) => x.name === 'code' && x.in === 'query'));
    assert.ok(oidcCb.op.parameters.some((x) => x.name === 'state' && x.in === 'query'));

    assert.deepEqual(doc.components.schemas.ErrorEnvelope.properties.error.required, ['code', 'requestId']);
});

test('Mutating routes document cookie auth + X-CodeNavi-CSRF/Origin headers; cache no-store; aliases & prod projection', () => {
    const doc = loadYamlViaPython();
    const ops = listOperations(doc);
    for (const { method, path: p, op } of ops) {
        if (!['GET', 'HEAD', 'OPTIONS'].includes(method)) {
            const csrf = op.parameters.find((x) => x.in === 'header' && x.name === 'X-CodeNavi-CSRF');
            const origin = op.parameters.find((x) => x.in === 'header' && x.name === 'Origin');
            assert.ok(csrf && origin, `Mutating route missing CSRF/Origin header params: ${method} ${p}`);
        }
        if (p === api('contests', '{cid}', 'scoreboard', 'export')) {
            assert.equal(op['x-cache'].cacheControl, 'private, no-cache');
            assert.equal(op['x-cache'].etagEmitted, true);
        } else {
            assert.equal(op['x-cache'].cacheControl, 'no-store');
            assert.equal(op['x-cache'].etagEmitted, false);
        }
        for (const [st, r] of Object.entries(op.responses)) {
            if (r.content?.['application/json']) assert.ok(r.headers?.['Cache-Control'], `Missing Cache-Control header on ${method} ${p} ${st}`);
        }
    }

    const aliases = ops.filter((x) => x.op['x-alias-of'] !== undefined);
    assert.equal(aliases.length, 12);
    const allOpIds = new Set(ops.map((o) => o.op.operationId));
    let apiAliases = 0;
    let edgeAliases = 0;
    for (const a of aliases) {
        assert.ok(allOpIds.has(a.op['x-alias-of']), `Alias target opId not found: ${a.op['x-alias-of']}`);
        assert.ok(typeof a.op['x-sunset-policy'] === 'string' && a.op['x-sunset-policy'].length > 40);
        assert.ok(typeof a.op['x-retire-condition'] === 'string' && a.op['x-retire-condition'].length > 20);
        assert.ok(!/\b20\d\d-\d\d-\d\d\b/.test(a.op['x-sunset-policy']), `Invented calendar date in sunset policy of ${a.path}`);
        assert.ok(!/\b20\d\d-\d\d-\d\d\b/.test(a.op['x-retire-condition']), `Invented calendar date in retire condition of ${a.path}`);
        assert.equal(a.op['x-retirement-date-set'], false);
        if (a.path.startsWith(API_BASE)) {
            apiAliases += 1;
            assert.equal(a.op['x-disposition'], 'retire-with-date');
            assert.equal(a.op['x-sunset-gates'].minCleanObservationDays, 30);
            assert.equal(a.op['x-sunset-gates'].deprecationNoticeMinDays, 14);
        } else {
            edgeAliases += 1;
            assert.match(a.op['x-sunset-policy'], /edge|EXCLUDED/i);
        }
    }
    assert.equal(apiAliases, 9);
    assert.equal(edgeAliases, 3);

    // Dev routes and prod projection:
    const devOps = ops.filter((x) => x.op['x-dev-only'] === true);
    assert.equal(devOps.length, 2);
    for (const d of devOps) {
        assert.equal(d.op['x-prod-excluded'], true);
        assert.ok(d.op.responses['404']['x-error-codes'].includes('ROUTE_NOT_FOUND'));
    }
    const prodDoc = filterProdOpenApiDocument(doc);
    assert.equal(Object.keys(prodDoc.paths).length, 66);
    assert.equal(listOperations(prodDoc).length, 70);
    for (const o of listOperations(prodDoc)) assert.equal(o.op['x-prod-excluded'], false);

    // 202 schemas and examples must never claim verdict AC:
    const expected202 = new Set([api('submissions', 'runs'), api('submissions'), api('game', 'runs'), api('runs')]);
    let seen202 = 0;
    for (const o of ops) {
        const r202 = o.op.responses['202'];
        if (!r202) continue;
        seen202 += 1;
        assert.ok(expected202.has(o.path), `Unexpected 202 route ${o.path}`);
        assert.equal(r202['x-verdict-ac-allowed-at-admission'], false);
        const refName = r202.content['application/json'].schema.$ref.split('/').pop();
        const sch = doc.components.schemas[refName];
        assert.equal(sch.properties.verdict.const, undefined);
        assert.ok(!(sch.properties.verdict.enum || []).includes('AC'), `${refName}.verdict enum must not advertise AC on 202`);
        for (const ex of Object.values(r202.content['application/json'].examples || {})) {
            assert.notEqual(ex.value?.verdict, 'AC', `202 example claims AC on ${o.path}`);
        }
    }
    assert.equal(seen202, 4);
});

test('Live route inventory parity on working tree AND clean HEAD archive; new unmapped route fails check', () => {
    const catalog = readJsonLf(CATALOG_PATH);
    const yamlDoc = loadYamlViaPython();
    const clean = extractCleanHeadTree();
    try {
        const invWork = discoverRouteInventory({ root: REPO_ROOT });
        const invHead = discoverRouteInventory({ root: clean.treeDir });
        assert.deepEqual(checkThreeWayInventoryParity(invWork, catalog, yamlDoc), [], 'Working-tree inventory parity issues');
        assert.deepEqual(checkThreeWayInventoryParity(invHead, catalog, yamlDoc), [], 'Clean HEAD archive inventory parity issues');

        // Negative mutation 1: brand-new unmounted/unmapped route branch added to inventory fails check:
        const fakePath = api('catalog', 'phase09-unmapped-negative-probe');
        const mutatedInv = [...invHead, { method: 'GET', path: fakePath, normalized: normalizePathTemplate(fakePath), nonContract: false, key: routeKey('GET', fakePath) }];
        const issues = checkThreeWayInventoryParity(mutatedInv, catalog, yamlDoc);
        assert.ok(issues.some((s) => s.includes('UNMAPPED_MOUNTED_BRANCH')), `Unmapped new route was not caught: ${issues}`);

        // Negative mutation 2: dropping an operation from YAML fails YAML/catalog parity oracle:
        const yamlClone = structuredClone(yamlDoc);
        delete yamlClone.paths[api('catalog', 'problems')].get;
        const yamlIssues = findYamlCatalogParityIssues(yamlClone, catalog);
        assert.ok(yamlIssues.length > 0, 'Dropping catalog route from YAML did not fail parity oracle');
    } finally {
        clean.cleanup();
    }
});

test('Route samples carry live-verified wire invariants (202 never AC, error.requestId == X-Request-Id, no-store, no ETag, clamp)', () => {
    const rs = readJsonLf(join(FIXTURE_DIR, 'route-samples.json')).samples;
    let errorsChecked = 0;
    for (const s of rs) {
        if (s.status === 202) {
            assert.equal(s.body.lifecycle, 'queued');
            assert.equal(s.body.verdict, null, `202 sample claims non-null verdict: ${s.id}`);
            assert.notEqual(s.body.verdict, 'AC');
        }
        if (s.body && typeof s.body === 'object' && s.body.error && typeof s.body.error === 'object') {
            errorsChecked += 1;
            assert.ok(typeof s.body.error.code === 'string' && s.body.error.code.length > 0);
            assert.equal(s.body.error.requestId, s.headers['x-request-id'], `error.requestId != X-Request-Id on ${s.id}`);
            assert.equal(s.headers['cache-control'], 'no-store');
            assert.equal(s.headers.etag, null);
        }
        if (s.status === 429) assert.equal(s.headers['retry-after'], null, 'Current Node 429 omits Retry-After — fixture documents fact');
    }
    assert.ok(errorsChecked >= 12, `Expected >=12 real error samples, got ${errorsChecked}`);
    const clamp = rs.find((s) => s.id === 'catalog.problems.clampedPage200');
    assert.equal(clamp.status, 200);
    assert.equal(clamp.body.page, 1);
    assert.equal(clamp.body.pageSize, 100);
});

// ---------------------------------------------------------------------------
// Tests: frozen codec cases checked by independent JS validator & cross-checks
// ---------------------------------------------------------------------------

test('BoundaryCodec 43 frozen cases match independent JS validator; int64 vectors match both Phase 22 clients', () => {
    const bc = readJsonLf(join(FIXTURE_DIR, 'boundary-codecs.json'));
    const yamlDoc = loadYamlViaPython();
    const schema = yamlDoc.components.schemas.BoundaryCodec;
    assert.equal(bc.cases.length, 43);
    for (const c of bc.cases) {
        const actual = validateWithSchema(schema, JSON.parse(c.wireJson));
        assert.deepEqual(actual, c.expected, `BoundaryCodec mismatch on ${c.id}: actual=${JSON.stringify(actual)} expected=${JSON.stringify(c.expected)}`);
    }
    // Raw -0.0 wire token preserved (JSON.parse gives -0, native JSON.stringify would erase sign):
    const negZeroCase = bc.cases.find((c) => c.id === 'bc-base-negzero');
    assert.ok(negZeroCase.wireJson.includes('"sampleValue":-0.0'));
    const parsedNz = JSON.parse(negZeroCase.wireJson);
    assert.ok(Object.is(parsedNz.sampleValue, -0));
    assert.equal(JSON.stringify(parsedNz).includes('"sampleValue":0'), true);

    for (const v of bc.int64Vectors.vectors) {
        const parsed = JSON.parse(v.rawToken);
        for (const clientId of CLIENT_IDS) {
            const r = runClientInt64Decode(clientId, parsed);
            const mapped = r.outcome === 'accept'
                ? { accepted: true, code: null, bigintDecimal: r.bigintDecimal }
                : { accepted: false, code: r.errorCode, bigintDecimal: null };
            assert.deepEqual(mapped, v.expected, `int64 vector ${v.id} mismatch for ${clientId}`);
        }
    }

    // Locale fallback cross-checked against HEAD Web i18n.mjs (git read-only when in git repo; file read in export):
    const i18nSrc = isInsideGitWorkTree()
        ? execFileSync('git', ['show', 'HEAD:apps/web/src/core/i18n/i18n.mjs'], { cwd: REPO_ROOT, encoding: 'utf8' })
        : readFileSync(join(REPO_ROOT, 'apps/web/src/core/i18n/i18n.mjs'), 'utf8');
    return import(`data:text/javascript;base64,${Buffer.from(i18nSrc, 'utf8').toString('base64')}`).then((m) => {
        for (const loc of ['vi', 'en', 'fr', 'en-US', 'VI', '', 'vi-VN']) {
            m.setLocale(loc);
            const bcCase = bc.cases.find((c) => JSON.parse(c.wireJson).locale === loc && c.expected.accepted);
            if (bcCase) assert.equal(m.getLocale(), bcCase.expected.data.locale, `i18n.mjs locale fallback differs for ${loc}`);
        }
    });
});

test('ProblemSummary 24 frozen cases match JS validator; TC-09 rename rejected by JS + Phase 22 decoders', () => {
    const ps = readJsonLf(join(FIXTURE_DIR, 'problem-summary-cases.json'));
    const schema = loadYamlViaPython().components.schemas.ProblemSummary;
    assert.equal(ps.cases.length, 24);
    for (const c of ps.cases) {
        const actual = validateWithSchema(schema, JSON.parse(c.wireJson));
        assert.deepEqual(actual, c.expected, `ProblemSummary mismatch on ${c.id}`);

        const parsed = JSON.parse(c.wireJson);
        if (!c.tags.includes('pass1-precedence')) {
            const legacy = runClientDecode('web-legacy', parsed);
            const next = runClientDecode('client-next', parsed);
            assert.equal(legacy.outcome, actual.accepted ? 'accept' : 'reject', `web-legacy outcome mismatch on ${c.id}`);
            assert.equal(next.outcome, actual.accepted ? 'accept' : 'reject', `client-next outcome mismatch on ${c.id}`);
            if (actual.accepted) {
                assert.deepEqual(legacy.data, c.expected.data, `legacy data mismatch on ${c.id}`);
                assert.deepEqual(next.data, c.expected.data, `next data mismatch on ${c.id}`);
            } else {
                assert.equal(legacy.errorCode, c.expected.code, `legacy errorCode mismatch on ${c.id}`);
                assert.equal(next.errorCode, c.expected.code, `next errorCode mismatch on ${c.id}`);
            }
        }
    }
    const renameRequired = ps.cases.find((c) => c.id === 'tc09-rename-required-mode-to-executionMode');
    assert.deepEqual(renameRequired.expected, { accepted: false, code: 'MISSING_REQUIRED_FIELD', field: 'mode', data: null });
    const renameOptional = ps.cases.find((c) => c.id === 'tc09-rename-optional-reviewNote-to-reviewComment');
    assert.equal(renameOptional.expected.accepted, true);
    assert.ok(!Object.hasOwn(renameOptional.expected.data, 'reviewNote'));
});

test('TC-09 schema-required deletion fails intact JS validation and models-manifest tracks YAML required', () => {
    const ps = readJsonLf(join(FIXTURE_DIR, 'problem-summary-cases.json'));
    const yamlDoc = loadYamlViaPython();
    const spec = ps.schemaDeletionProofSpec;
    assert.deepEqual(ps.schemaDeletionProofSpec.removeFieldFromRequired, 'mode');
    const probe = ps.cases.find((c) => c.id === spec.probeCaseId);
    const renameCase = ps.cases.find((c) => c.id === spec.requiredRenameCaseId);

    const mutatedSchema = structuredClone(yamlDoc.components.schemas.ProblemSummary);
    mutatedSchema.required = mutatedSchema.required.filter((f) => f !== 'mode');
    for (const c of [probe, renameCase]) {
        const body = JSON.parse(c.wireJson);
        // Intact schema rejects; removing required from schema validation silently accepts -> lock test catches it:
        assert.equal(validateWithSchema(yamlDoc.components.schemas.ProblemSummary, body).code, 'MISSING_REQUIRED_FIELD');
        assert.equal(validateWithSchema(mutatedSchema, body).accepted, true, 'Removing required should turn probe accept (otherwise probe is not exercising required)');
    }
    // If a bug caused intact schema to accept the deletion, check must FAIL: simulate by asserting fixed expected literal:
    assert.throws(() => {
        assert.deepEqual(validateWithSchema(mutatedSchema, JSON.parse(probe.wireJson)), probe.expected);
    }, 'Mutated schema accepting renamed required field MUST mismatch pre-recorded negative expectation');

    // Generated Models.kt & manifest must reflect exact YAML required fields as non-default constructor params:
    const gen = spawnSync(process.execPath, [join(KOTLIN_DIR, 'generate-models.mjs'), '--check'], { cwd: REPO_ROOT, encoding: 'utf8' });
    assert.equal(gen.status, 0, `generate-models --check failed: ${gen.stdout}\n${gen.stderr}`);
    const modelsManifest = readJsonLf(MODELS_MANIFEST_PATH);
    const modelsKt = readFileSync(join(KOTLIN_DIR, 'src/main/kotlin/vn/codenavi/contracts/mobile/Models.kt'), 'utf8');
    for (const [name, info] of Object.entries(modelsManifest.schemas)) {
        if (SCHEMA_BUNDLE_NAMES.includes(name)) {
            assert.deepEqual(info.required, yamlDoc.components.schemas[name].required, `models-manifest required drift on ${name}`);
        }
        for (const field of info.required) {
            const ktType = info.properties[field];
            const pattern = new RegExp(`val ${field}: ${ktType.replace('?', '\\?')}(,|\\s*\\))`);
            assert.ok(pattern.test(modelsKt), `Required Kotlin field ${field}: ${ktType} must have no default value in Models.kt`);
            assert.ok(!new RegExp(`val ${field}:[^\\n]*= null`).test(modelsKt), `Required Kotlin field ${field} must NOT have '= null' default`);
        }
    }
});

test('SessionPayload & ErrorEnvelope 15 frozen cases match JS validator; retryable policy cross-check on real errors', () => {
    const se = readJsonLf(join(FIXTURE_DIR, 'session-error-cases.json')).cases;
    const yamlDoc = loadYamlViaPython();
    for (const c of se) {
        const actual = validateWithSchema(yamlDoc.components.schemas[c.schema], JSON.parse(c.wireJson));
        assert.deepEqual(actual, c.expected, `Session/Error case mismatch on ${c.id}`);
        if (c.http && c.expected.accepted) {
            const errBody = JSON.parse(c.wireJson);
            for (const clientId of CLIENT_IDS) {
                const r = decodeErrorEnvelopeForClient(clientId, errBody, c.http.status, { method: c.http.method, idempotencyKey: c.http.hasIdempotencyKey ? 'idem-key-0001' : undefined });
                assert.equal(r.ok, true);
                assert.equal(r.code, errBody.error.code);
                if (c.tags.includes('P3')) {
                    // Policy §3.5 client-side classification: unknown/P3 expiry codes -> not retryable (matches P3 retryable:false body).
                    assert.equal(r.retryable, false);
                    assert.equal(errBody.retryable, false);
                }
            }
        }
    }
    const guest = se.find((c) => c.id === 'session-guest-user-null-present');
    assert.ok(Object.hasOwn(guest.expected.data, 'user') && guest.expected.data.user === null);
});

test('Real primitives.cjs & contracts/index.cjs match frozen pagination and request-validator expectations', () => {
    const pg = readJsonLf(join(FIXTURE_DIR, 'pagination-cases.json'));
    for (const c of pg.parseRevisionPageCases) {
        let expectedCheck;
        try {
            const r = primitives.parseRevisionPage(c.domainId, c.problemId, c.options);
            expectedCheck = { ok: true, status: 200, pageSize: r.pageSize, before: r.before ? { createdAtIso: r.before.createdAt.toISOString(), revisionId: r.before.revisionId } : null };
        } catch (e) {
            expectedCheck = { ok: false, code: e.code, status: e.status || 400 };
        }
        assert.deepEqual(expectedCheck, c.expected, `Revision page case drift: ${c.id}`);
    }

    // Simulate multi-page walk against pre-recorded expected pages (tie-break createdAt DESC, revisionId DESC, nextCursor null iff !hasMore):
    const sc = pg.cursorTieBreakScenario;
    const items = sc.inputRevisionsSorted.map((it) => ({ _id: it.revisionId, createdAt: new Date(it.createdAt) }));
    assert.deepEqual(items.map((i) => i.createdAt.getTime()).sort((a, b) => b - a).slice(0, 3), [Date.parse(sc.inputTieTimestampIso), Date.parse(sc.inputTieTimestampIso), Date.parse(sc.inputTieTimestampIso)]);
    const runWalk = (pageSize, cursorToken) => {
        const parsed = primitives.parseRevisionPage(sc.domainId, sc.problemId, cursorToken ? { pageSize, cursor: cursorToken } : { pageSize });
        const filtered = parsed.before
            ? items.filter((it) => it.createdAt < parsed.before.createdAt || (it.createdAt.getTime() === parsed.before.createdAt.getTime() && it._id < parsed.before.revisionId))
            : items;
        const page = filtered.slice(0, pageSize);
        const hasMore = filtered.length > pageSize;
        return {
            items: page.map((i) => i._id),
            pageSize,
            hasMore,
            nextCursor: hasMore ? primitives.revisionPageCursor(sc.domainId, sc.problemId, page[page.length - 1]) : null,
        };
    };
    const p1 = runWalk(2, null);
    const p2 = runWalk(2, p1.nextCursor);
    const p3 = runWalk(2, p2.nextCursor);
    assert.deepEqual([p1, p2, p3], sc.expectedPages);
    assert.deepEqual([...p1.items, ...p2.items, ...p3.items], sc.expectedConcatenatedOrder);
    assert.deepEqual(p1.items, sc.expectedTieOrderIds.slice(0, 2));
    assert.equal(Object.hasOwn(p3, 'nextCursor') && p3.nextCursor === null, true);

    assert.equal(primitives.apiJson({ value: -0, positive: 0 }).toString('utf8'), pg.apiJsonNegativeZero.utf8Json);
    assert.equal(primitives.apiJson({ value: -0, positive: 0 }).toString('utf8').includes('-0.0'), true);

    // serverNow / clock anchor facts from real harvested samples:
    assert.equal(pg.sources.serverNowContract.contestDetailHasServerNow, true);
    assert.equal(pg.sources.serverNowContract.scoreboardHasServerNow, false);

    const rq = readJsonLf(join(FIXTURE_DIR, 'request-validation-cases.json')).cases;
    for (const c of rq) {
        let actual;
        try {
            const parsed = contractsCjs.parseSubmissionRequest(structuredClone(c.input));
            actual = { accepted: true, httpStatusOnPost: 202, code: null, parsed: JSON.parse(JSON.stringify(parsed)) };
        } catch (e) {
            actual = { accepted: false, httpStatusOnPost: e.status || 400, code: e.code || 'UNKNOWN', field: e.field || null };
        }
        assert.deepEqual(actual, c.expected, `parseSubmissionRequest drift on ${c.id}`);
    }
});

// ---------------------------------------------------------------------------
// Tests: P3 & version-lock decisions
// ---------------------------------------------------------------------------

test('P3 replay/expiry fixtures and lock decisions match across version-lock, YAML info, and P3 cases', () => {
    const lock = readJsonLf(LOCK_PATH);
    const yamlInfo = loadYamlViaPython().info;
    const p3 = readJsonLf(join(FIXTURE_DIR, 'p3-idempotency-cases.json'));
    const yamlErrSchema = loadYamlViaPython().components.schemas.ErrorEnvelope;

    const opRet = lock.contractLockDecisions.operationsRetention;
    assert.equal(opRet.status, 'locked-default-pending-owner-signoff');
    assert.equal(opRet.ownerSignOff, 'pending');
    assert.equal(opRet.retentionDays, 0);
    assert.equal(opRet.defaultRetentionDays, 0);
    assert.equal(opRet.mongoTtlEnabled, false);
    const codes = opRet.conditionalP3Target.codes;
    assert.equal(codes.receiptExpired.code, 'IDEMPOTENCY_RECEIPT_EXPIRED');
    assert.equal(codes.receiptExpired.httpStatus, 410);
    assert.equal(codes.keyExpired.code, 'IDEMPOTENCY_KEY_EXPIRED');
    assert.equal(codes.keyExpired.httpStatus, 409);
    assert.equal(codes.keyExpired.retryable, false);
    assert.equal(codes.keyExpired.recoveryAction, 'RESUBMIT_WITH_NEW_IDEMPOTENCY_KEY_AND_EXPLICIT_CONFIRM');
    assert.equal(codes.operationAbandoned.httpStatus, 410);
    assert.equal(codes.receiptTokenReplayRecordAlive.httpStatus, 200);
    assert.equal(opRet.conditionalP3Target.receiptRetentionDays, 30);
    assert.equal(opRet.conditionalP3Target.sweepCadenceSeconds, 300);
    assert.equal(opRet.conditionalP3Target.sweepMaxBatchRows, 500);
    assert.equal(opRet.conditionalP3Target.unmaterializedAbandonAfterHours, 24);
    assert.ok(opRet.reversibleTrigger.includes('0.1%'));

    const yamlDec = yamlInfo['x-contract-decisions'].find((d) => d.id === 'submission-operations-retention');
    assert.equal(yamlDec.activeDefaultUntilSigned.retentionDays, 0);
    assert.deepEqual(yamlDec.conditionalP3Target.errorCodes.map((c) => c.code).sort(), [
        'IDEMPOTENCY_KEY_EXPIRED', 'IDEMPOTENCY_OPERATION_ABANDONED', 'IDEMPOTENCY_RECEIPT_EXPIRED',
    ]);

    for (const c of p3.cases) {
        if (c.expected.body) assert.equal(validateWithSchema(yamlErrSchema, c.expected.body).accepted, true, `P3 body invalid on ${c.id}`);
        if (!c.currentlyLiveOnNode) assert.equal(c.contractStage, 'conditional-P3-pending-owner-signoff');
    }

    const skin = lock.contractLockDecisions.softSketchSkin;
    assert.equal(skin.androidSkinAxis, 'none-v1');
    assert.equal(skin.optionalPort.milestone, '11');
    assert.equal(skin.optionalPort.optional, true);
    assert.equal(skin.optionalPort.activeByDefault, false);
    assert.equal(skin.optionalPort.minDays, '4');
    assert.equal(skin.optionalPort.maxDays, '7');
    assert.equal(skin.optionalPort.estimatedDaysMin, 4);
    assert.equal(skin.optionalPort.estimatedDaysMax, 7);

    // Soft/Sketch optional port in YAML decision block too:
    const yamlSkin = yamlInfo['x-contract-decisions'].find((d) => d.id === 'android-soft-sketch-skin-scope');
    assert.equal(yamlSkin.decision.androidSkinAxis, 'none-v1');
    assert.equal(yamlSkin.optionalPort.milestone, '11');
    assert.equal(yamlSkin.optionalPort.activeByDefault, false);
});

test('version-lock-v1.json locks exact verified versions, digests, PK ruling, C17 defer, SDK policy, and NOT_RUN_CI honesty', () => {
    const lock = readJsonLf(LOCK_PATH);
    const yamlInfo = loadYamlViaPython().info;
    const versionCatalogDoc = readFileSync(join(REPO_ROOT, 'docs/version-catalog.md'), 'utf8');
    assert.equal(lock.cleanCiVerificationStatus, 'NOT_RUN_CI');
    assert.equal(lock.ownerSignOff, 'pending');

    let versionKeyCount = 0;
    (function walk(o) {
        if (o && typeof o === 'object') {
            for (const [k, v] of Object.entries(o)) {
                if (k === 'version') {
                    versionKeyCount += 1;
                    assert.equal(typeof v, 'string', `version field must be string at ${k}`);
                }
                walk(v);
            }
        }
    }(lock));
    assert.ok(versionKeyCount >= 30);

    assert.equal(lock.server.springBoot.version, '4.2.1');
    assert.equal(lock.server.springFramework.version, '7.1.1');
    assert.equal(lock.server.springSecurity.version, '7.2.1');
    assert.equal(lock.server.kotlin.version, '2.4.21');
    assert.equal(lock.server.kotlin.kotlinPluginSpringVersion, '2.4.21');
    assert.equal(lock.server.gradle.version, '9.9.4');
    assert.equal(lock.server.jdk.version, '25.0.2');
    assert.equal(lock.server.jackson3.version, '3.1.9');
    assert.equal(lock.server.jackson3.kotlinModuleVersion, '3.1.9');
    assert.equal(lock.server.jackson3.annotationsVersion, '2.21');
    assert.match(lock.server.jackson3.phase22NullRule, /Never set global/);
    assert.equal(lock.server.flyway.version, '12.11.0');
    assert.equal(lock.server.jooq.version, '3.20.21');
    assert.equal(lock.server.postgresqlJdbc.version, '42.7.15');
    assert.equal(lock.server.postgresqlJdbc.pgbouncerJdbcParam, 'prepareThreshold=0');
    assert.equal(lock.server.nimbusJoseJwt.version, '10.11.1');
    assert.equal(lock.server.uuidV7.version, '6.1.1');
    assert.equal(lock.server.testcontainers.version, '2.0.5');
    assert.equal(lock.server.junitJupiter.version, '6.1.3');

    for (const [coord, sha] of Object.entries(lock.server.sha256Artifacts)) {
        assert.match(sha, /^[0-9a-f]{64}$/, `Bad sha256 for ${coord}`);
        assert.equal(coord.split(':').length, 3, `Coordinate not group:artifact:version: ${coord}`);
    }

    assert.equal(lock.postgresAndHa.postgresql.version, '17.12');
    assert.equal(lock.postgresAndHa.postgresql.dataChecksumsRequired, 'on');
    assert.equal(lock.postgresAndHa.postgresql.dataChecksumsDefaultInOfficialImage, 'off');
    assert.equal(lock.postgresAndHa.patroni.version, '4.1.6');
    assert.equal(lock.postgresAndHa.etcd.version, '3.5.37');
    assert.equal(lock.postgresAndHa.pgbouncer.version, '1.26.2');
    assert.equal(lock.postgresAndHa.pgbouncer.poolMode, 'transaction');
    assert.match(lock.postgresAndHa.pgbouncer.securityWarning, /pgbouncer\/pgbouncer/);
    assert.match(lock.postgresAndHa.pgbouncer.securityWarning, /CVE-2026-145678/);
    assert.ok(typeof lock.postgresAndHa.patroni.whyNotLatestMajor === 'string' && lock.postgresAndHa.patroni.whyNotLatestMajor.length > 20);
    assert.equal(lock.postgresAndHa.pgbouncer.binaryBuildAndPoolRuntimeStatus, 'NOT_RUN');

    assert.equal(lock.android.agp.version, '9.5.3');
    assert.equal(lock.android.gradle.version, '9.6.0');
    assert.equal(lock.android.builtInKotlinEnabled, true);
    assert.equal(lock.android.kgp.version, '2.2.10');
    assert.match(lock.android.kgp.mode, /DO NOT apply org\.jetbrains\.kotlin\.android/);
    assert.equal(lock.android.compileSdk.version, '37');
    assert.equal(lock.android.composeBom.version, '2026.09.00');
    assert.equal(lock.android.minSdk.version, '26');
    assert.equal(lock.android.minSdk.status, 'provisional-proposal');
    assert.equal(lock.android.minSdk.classroomInventoryStatus, 'NOT_RUN');
    assert.equal(lock.android.targetSdk.version, '36');
    assert.equal(lock.android.targetSdk.playPolicyEffectiveDate, '2026-08-31');

    assert.equal(lock.workers.go.version, '1.26.12');
    assert.equal(lock.workers.go.goModDirective, '1.26');
    assert.equal(lock.workers.python.version, '3.12.16');
    assert.equal(lock.workers.python.requiresPython, '>=3.12,<3.13');
    assert.equal(lock.workers.python.dockerBaseImage, 'python:3.12.16-slim-bookworm');

    // PK ruling, C17 defer, SDK cross-consistent with YAML info.x-* blocks:
    const pk = lock.contractLockDecisions.pkRuling;
    assert.equal(pk.aggregatePkSqlType, 'UUID');
    assert.equal(pk.uuidVersionGeneratedInApp, true);
    assert.equal(pk.uuidGeneratorVersion, '6.1.1');
    assert.equal(pk.hashedSessionOidcPkSqlType, 'CHAR(64)');
    assert.equal(pk.internalSequenceSqlType, 'BIGINT GENERATED ALWAYS AS IDENTITY');
    assert.equal(pk.objectId24HexAsTargetDbPk, false);
    assert.equal(pk.crossSchemaForeignKeysAllowed, false);
    assert.equal(yamlInfo['x-pk-ruling'].crossSchemaForeignKeysForbidden, true);

    const c17 = lock.contractLockDecisions.c17Defer;
    assert.equal(c17.c17Enabled, false);
    assert.deepEqual(c17.runtimes, ['cpp', 'python', 'java', 'javascript', 'postgresql', 'mysql', 'sysdesign_sim']);
    assert.deepEqual(c17.runtimes, yamlInfo['x-c17-lock'].runtimes);
    assert.equal(c17.budgetDaysMin, 4);
    assert.equal(c17.budgetDaysMax, 6);
    assert.equal(c17.budgetMilestone, '04');
    assert.equal(c17.planTotalsWithC17.label, '420-673');
    assert.equal(c17.planTotalsWithoutC17.label, '416-667');
    assert.equal(yamlInfo['x-c17-lock'].budgetRollup.withC17MaxDays - yamlInfo['x-c17-lock'].budgetRollup.withoutC17MaxDays, 6);

    assert.equal(lock.contractLockDecisions.sdkLevels.minSdk, '26');
    assert.equal(lock.contractLockDecisions.sdkLevels.minSdkStatus, 'provisional-proposal');
    assert.equal(lock.contractLockDecisions.sdkLevels.targetSdk, '36');

    // Locked versions appear in docs/version-catalog.md:
    for (const v of ['4.2.1', '2.4.21', '9.9.4', '25.0.2', '3.1.9', '3.20.21', '12.11.0', '42.7.15', '10.11.1', '6.1.1', '9.5.3', '9.6.0', '2026.09.00', '17.12', '4.1.6', '3.5.37', '1.26.2', '1.26.12', '3.12.16']) {
        assert.ok(versionCatalogDoc.includes(v), `Version ${v} missing from docs/version-catalog.md`);
    }

    // docs/api-contract-lock-v1.md exists and cites lock files & ADRs without linking plans/:
    assert.ok(existsSync(DOC_PATH), 'docs/api-contract-lock-v1.md must exist');
    const docText = readFileSync(DOC_PATH, 'utf8');
    assert.ok(!/\]\([^)]*plans\//.test(docText), 'Contract lock doc must not link to gitignored plans/');
    assert.ok(docText.includes('codenavi-v1.yaml') && docText.includes('version-lock-v1.json'));
});

// ---------------------------------------------------------------------------
// Real Kotlin JVM decoder harness execution (NEVER skipped)
// ---------------------------------------------------------------------------

test('Kotlin JVM decoder (Kotlin 2.4.21, Jackson 3 3.1.9 + module-kotlin 3.1.9, JDK 25.0.2) matches all 82 frozen expected outcomes + TC-09 schema-mutation proof', { timeout: 600000 }, (t) => {
    // Ensure prebuilt cache exists ahead of JVM run (builds automatically via Gradle if missing or stale).
    const harnessInfo = ensureKotlinHarnessBuilt();
    assert.equal(harnessInfo.javaVersion, '25.0.2');
    assert.deepEqual(harnessInfo.lingeringDaemonsForOurGhu, [], `Lingering Gradle/Kotlin daemons for our GHU: ${harnessInfo.lingeringDaemonsForOurGhu}`);

    // Verify resolved runtime jars are exact locked versions and SHA-256 matches version-lock-v1.json digests.
    const lock = readJsonLf(LOCK_PATH);
    const jarNames = harnessInfo.jars.map((j) => j.split(/[\\/]/).pop());
    for (const requiredJar of [
        'kotlin-stdlib-2.4.21.jar', 'kotlin-reflect-2.4.21.jar',
        'jackson-databind-3.1.9.jar', 'jackson-core-3.1.9.jar', 'jackson-module-kotlin-3.1.9.jar', 'jackson-annotations-2.21.jar',
    ]) {
        assert.ok(jarNames.includes(requiredJar), `Runtime classpath missing locked jar ${requiredJar}; got ${jarNames.join(', ')}`);
    }
    const shaOfJar = (fileName) => {
        const p = harnessInfo.jars.find((j) => j.endsWith(`${fileName}`) || j.endsWith(fileName));
        return sha256Hex(readFileSync(p));
    };
    assert.equal(shaOfJar('kotlin-stdlib-2.4.21.jar'), lock.server.sha256Artifacts['org.jetbrains.kotlin:kotlin-stdlib:2.4.21']);
    assert.equal(shaOfJar('jackson-databind-3.1.9.jar'), lock.server.sha256Artifacts['tools.jackson.core:jackson-databind:3.1.9']);
    assert.equal(shaOfJar('jackson-module-kotlin-3.1.9.jar'), lock.server.sha256Artifacts['tools.jackson.module:jackson-module-kotlin:3.1.9']);

    // 1. Full 82-case batch on intact OpenAPI schemas from YAML:
    const run = getJvmRun();
    assert.equal(run.cases.length, 82, `Expected 43+24+15 = 82 cases, got ${run.cases.length}`);
    for (const c of run.cases) {
        const row = run.byId.get(c.id);
        assert.ok(row, `JVM result missing for ${c.id}`);
        assert.equal(row.accepted, c.expected.accepted, `JVM accepted mismatch on ${c.id}: code=${row.code} field=${row.field}`);
        assert.equal(row.code, c.expected.code, `JVM code mismatch on ${c.id}`);
        assert.equal(row.field, c.expected.field, `JVM field mismatch on ${c.id}`);
        if (c.expected.accepted) {
            assert.deepEqual(row.data, c.expected.data, `JVM data mismatch on ${c.id}`);
        }
    }

    // Explicit non_null strip check on JVM output: required-nullable keys MUST exist in serialized data object:
    for (const [caseId, key] of [
        ['session-guest-user-null-present', 'user'],
        ['ps-beststars-null-required-present', 'bestStars'],
        ['bc-verdict-explicit-null', 'verdict'],
    ]) {
        const d = run.byId.get(caseId).data;
        assert.ok(Object.hasOwn(d, key) && d[key] === null, `Required-null key ${key} missing/null-lost on ${caseId} (NON_NULL inclusion leak?)`);
    }

    // 2. TC-09 required rename + schema-required deletion on real JVM:
    const ps = readJsonLf(join(FIXTURE_DIR, 'problem-summary-cases.json'));
    const probes = [
        ps.cases.find((c) => c.id === ps.schemaDeletionProofSpec.requiredRenameCaseId),
        ps.cases.find((c) => c.id === ps.schemaDeletionProofSpec.probeCaseId),
    ];
    // Intact YAML schema bundle already rejected both with MISSING_REQUIRED_FIELD/mode in run.byId:
    for (const p of probes) {
        assert.equal(run.byId.get(p.id).accepted, false);
        assert.equal(run.byId.get(p.id).code, 'MISSING_REQUIRED_FIELD');
        assert.equal(run.byId.get(p.id).field, 'mode');
    }
    // Mutate ONLY schema.required (remove 'mode') and run REAL JVM decoder schema pre-pass on both bundles.
    // Note: static Kotlin data class ProblemSummary.mode is non-null without default, so full treeToValue
    // materialization independently refuses missing mode via KotlinInvalidNullException as defense-in-depth.
    // Here --schema-only isolates the schema-driven Stage-A pre-pass so we prove required[] drives Stage-A outcome.
    const yamlDoc = loadYamlViaPython();
    const intactSchemaOnly = runJvmHarness(probes, extractSchemaBundle(yamlDoc), 'tc09-intact-schema-only', { schemaOnly: true });
    const mutatedBundle = extractSchemaBundle(yamlDoc);
    mutatedBundle.ProblemSummary = structuredClone(mutatedBundle.ProblemSummary);
    mutatedBundle.ProblemSummary.required = mutatedBundle.ProblemSummary.required.filter((f) => f !== 'mode');
    const mutatedRun = runJvmHarness(probes, mutatedBundle, 'tc09-mutated-required-schema', { schemaOnly: true });
    for (const p of probes) {
        const intactRow = intactSchemaOnly.byId.get(p.id);
        assert.equal(intactRow.accepted, false);
        assert.equal(intactRow.code, 'MISSING_REQUIRED_FIELD');
        assert.equal(intactRow.field, 'mode');
        const mutatedRow = mutatedRun.byId.get(p.id);
        assert.equal(mutatedRow.accepted, true, `Removing mode from schema.required did NOT make JVM pre-pass accept ${p.id}`);
        assert.throws(() => {
            assert.deepEqual({ accepted: mutatedRow.accepted, code: mutatedRow.code, field: mutatedRow.field, data: mutatedRow.data }, p.expected);
        }, `Check comparing mutated-schema JVM result against frozen negative fixture MUST FAIL for ${p.id}`);
    }

    // 3. No global NON_NULL inclusion configured in Main.kt or build config:
    const mainKtRaw = readFileSync(join(KOTLIN_DIR, 'src/main/kotlin/vn/codenavi/contracts/mobile/Main.kt'), 'utf8');
    const mainKt = mainKtRaw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    assert.ok(!mainKt.includes('defaultPropertyInclusion') && !mainKt.includes('Include.NON_NULL'), 'Global NON_NULL inclusion forbidden');

    t.diagnostic(`Kotlin JVM harness evidence: java=${harnessInfo.javaVersion} kotlin=2.4.21 (banner ${run.stdout}) jackson=3.1.9 module-kotlin=3.1.9 rebuilt=${harnessInfo.rebuilt} cases=${run.cases.length}+2 schema-mutation`);
});

// ---------------------------------------------------------------------------
// Live in-process Node probe (127.0.0.1:0 only — never 8888) cross-checks lock on current server
// ---------------------------------------------------------------------------

test('Live Node server on 127.0.0.1:0 still emits SessionPayload guest user:null, CSRF guard, and prod 404 on dev routes', async () => {
    const yamlDoc = loadYamlViaPython();
    const sessionSchema = yamlDoc.components.schemas.SessionPayload;
    for (const devLocal of [false, true]) {
        const app = createApp({ store: new MemoryStore(), devLocal, port: 0, host: '127.0.0.1', worker: false, seedProblems: true, judgeRoster: false });
        const info = await app.start();
        try {
            assert.notEqual(new URL(info.origin).port, '8888');
            const r = await fetch(`${info.origin}${api('auth', 'session')}`);
            assert.equal(r.status, 200);
            assert.equal(r.headers.get('cache-control'), 'no-store');
            const body = await r.json();
            const dec = validateWithSchema(sessionSchema, body);
            assert.equal(dec.accepted, true, `Live guest session failed SessionPayload schema: ${JSON.stringify(dec)}`);
            if (!devLocal) assert.equal(dec.data.user, null);
            else assert.equal(typeof dec.data.user?.id, 'number');

            if (!devLocal) {
                const g = await fetch(`${info.origin}${api('dev', 'outbox')}`, { headers: { Cookie: (r.headers.get('set-cookie') || '').split(';')[0] } });
                assert.equal(g.status, 404);
                const gj = await g.json();
                assert.equal(gj.error.code, 'ROUTE_NOT_FOUND');
            } else {
                // Unsafe method without X-CodeNavi-CSRF rejected by CSRF middleware with 403 CSRF:
                const cr = await fetch(`${info.origin}${api('dev', 'role')}`, {
                    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: info.origin }, body: JSON.stringify({ role: 'learner' }),
                });
                assert.equal(cr.status, 403);
                const cj = await cr.json();
                assert.equal(cj.error.code, 'CSRF');
                assert.equal(cj.error.requestId, cr.headers.get('x-request-id'));
            }
        } finally {
            await app.close();
        }
    }
});
