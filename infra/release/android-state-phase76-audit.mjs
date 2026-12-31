#!/usr/bin/env node
/**
 * Phase 76 Android state / ViewModel / Room v3 audit.
 *
 * Deterministic, offline static inspection of the Android source tree plus an
 * optional normalized summary of a real `testDebugUnitTest` Gradle run parsed
 * from JUnit XML. The audit never runs Gradle itself, never opens sockets,
 * never reads plans/ or .git, and never emits host paths, timestamps or wall
 * durations.
 *
 * CLI (after running the Android JVM test task):
 *   node infra/release/android-state-phase76-audit.mjs [gradleResultsDir]
 * Without an argument the CLI reads the default Gradle XML directory under
 * apps/android/app/build/test-results/testDebugUnitTest and writes
 * infra/release/android-state-phase76-evidence-v1.json.
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '..', '..');

export const EVIDENCE_REL = 'infra/release/android-state-phase76-evidence-v1.json';
export const SCOPE_LABEL = 'JVM_ROBOLECTRIC_OFFLINE_SOURCE_AUDIT_PLUS_RECORDED_GRADLE_TEST_RUN';
export const BASE_GRADLE_COMMAND =
    'gradlew.bat --no-daemon --max-workers=1 --offline --console=plain testDebugUnitTest';
export const OBSERVED_GRADLE_COMMAND =
    'gradlew.bat --no-daemon --max-workers=1 --offline --console=plain ' +
    '"-Dorg.gradle.jvmargs=-Xmx1024m -XX:MaxMetaspaceSize=512m -XX:+UseSerialGC -Dfile.encoding=UTF-8" ' +
    '"-Pkotlin.compiler.execution.strategy=in-process" testDebugUnitTest';
export const GRADLE_ENVIRONMENT_ADAPTATION =
    'base-command-hit-host-paging-file-oom-lowered-gradle-heap-and-kotlin-in-process';

export const FILES = {
    workspaceScreen:
        'apps/android/app/src/main/java/dev/codenavi/app/feature/workspace/WorkspaceScreen.kt',
    workspaceViewModel:
        'apps/android/app/src/main/java/dev/codenavi/app/feature/workspace/WorkspaceViewModel.kt',
    entities: 'apps/android/app/src/main/java/dev/codenavi/app/core/database/Entities.kt',
    migrations: 'apps/android/app/src/main/java/dev/codenavi/app/core/database/Migrations.kt',
    daos: 'apps/android/app/src/main/java/dev/codenavi/app/core/database/Daos.kt',
    database: 'apps/android/app/src/main/java/dev/codenavi/app/core/database/CodeNaviDatabase.kt',
    // FakeApiClient is test-only support code and lives in the unit-test source set.
    fakeApiClient: 'apps/android/app/src/test/java/dev/codenavi/app/core/testing/FakeApiClient.kt',
    apiClient: 'apps/android/app/src/main/java/dev/codenavi/app/core/network/ApiClient.kt',
    appContainer: 'apps/android/app/src/main/java/dev/codenavi/app/AppContainer.kt',
    mainActivity: 'apps/android/app/src/main/java/dev/codenavi/app/MainActivity.kt',
    buildGradle: 'apps/android/app/build.gradle.kts',
    stringsVi: 'apps/android/app/src/main/res/values/strings.xml',
    stringsEn: 'apps/android/app/src/main/res/values-en/strings.xml',
    schemaV3: 'apps/android/app/schemas/dev.codenavi.app.core.database.CodeNaviDatabase/3.json',
    draftRecoveryTest:
        'apps/android/app/src/test/java/dev/codenavi/app/feature/workspace/DraftRecoveryAndRotationTest.kt',
    modeScopedTest:
        'apps/android/app/src/test/java/dev/codenavi/app/feature/workspace/ModeScopedDraftIsolationTest.kt',
    roomMigrationTest:
        'apps/android/app/src/test/java/dev/codenavi/app/core/database/RoomMigrationTest.kt',
    localeParityTest:
        'apps/android/app/src/test/java/dev/codenavi/app/testing/AndroidStringsLocaleParityTest.kt',
};

const FOCUS_SUITES = new Set([
    'dev.codenavi.app.feature.workspace.DraftRecoveryAndRotationTest',
    'dev.codenavi.app.feature.workspace.ModeScopedDraftIsolationTest',
    'dev.codenavi.app.core.database.RoomMigrationTest',
]);

// Route literals are intentionally absent; this audit describes Android symbols only.
const FORBIDDEN_EVIDENCE_PATTERNS = [
    /[A-Za-z]:\\/,
    /\/Users\//,
    /AppData/i,
    /hs_err_pid/,
];

function sortKeys(value) {
    if (Array.isArray(value)) return value.map(sortKeys);
    if (value && typeof value === 'object') {
        const out = {};
        for (const key of Object.keys(value).sort()) out[key] = sortKeys(value[key]);
        return out;
    }
    return value;
}

export function canonicalJson(value) {
    return JSON.stringify(sortKeys(value), null, 2) + '\n';
}

function readNormalized(rootDir, relPath) {
    const abs = resolve(rootDir, ...relPath.split('/'));
    if (!existsSync(abs)) throw new Error(`Missing required source file: ${relPath}`);
    return readFileSync(abs, 'utf8').replace(/\r\n/g, '\n');
}

function lineCount(text) {
    if (text.length === 0) return 0;
    return text.endsWith('\n') ? text.split('\n').length - 1 : text.split('\n').length;
}

function uniqueSorted(values) {
    return [...new Set(values)].sort();
}

function parseStringKeys(xml) {
    const entries = new Map();
    for (const match of xml.matchAll(/<string name="([^"]+)">([\s\S]*?)<\/string>/g)) {
        entries.set(match[1], match[2]);
    }
    return entries;
}

function placeholders(value) {
    return value.match(/%(?:\d+\$)?[a-zA-Z%]/g) ?? [];
}

function walkImageFiles(rootDir, relDir, out) {
    const absDir = resolve(rootDir, ...relDir.split('/'));
    if (!existsSync(absDir)) return;
    for (const entry of readdirSync(absDir, { withFileTypes: true })) {
        if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === 'build') continue;
        const childRel = `${relDir}/${entry.name}`;
        if (entry.isDirectory()) walkImageFiles(rootDir, childRel, out);
        else if (/\.(png|jpe?g|webp|gif)$/i.test(entry.name)) out.push(childRel);
    }
}

function countMatches(text, regex) {
    return (text.match(regex) ?? []).length;
}

function extractBlock(text, startPattern) {
    const match = startPattern.exec(text);
    if (!match) return '';
    let depth = 0;
    let seen = false;
    for (let i = match.index; i < text.length; i += 1) {
        if (text[i] === '(') {
            depth += 1;
            seen = true;
        } else if (text[i] === ')') {
            depth -= 1;
            if (seen && depth === 0) return text.slice(match.index, i + 1);
        }
    }
    return '';
}

function parseGradleSuiteXml(xmlPath) {
    const raw = readFileSync(xmlPath, 'utf8').replace(/\r\n/g, '\n');
    const suiteMatch = /<testsuite\b([^>]*)>/.exec(raw);
    if (!suiteMatch) throw new Error(`Missing testsuite header in ${xmlPath.split(/[\\/]/).pop()}`);
    const attrs = {};
    for (const m of suiteMatch[1].matchAll(/(\w+)="([^"]*)"/g)) attrs[m[1]] = m[2];
    const suite = {
        name: attrs.name,
        tests: Number(attrs.tests),
        failures: Number(attrs.failures),
        errors: Number(attrs.errors),
        skipped: Number(attrs.skipped),
    };
    if (!suite.name || !Number.isInteger(suite.tests)) {
        throw new Error(`Invalid testsuite attributes in ${xmlPath.split(/[\\/]/).pop()}`);
    }
    const testCases = [];
    for (const m of raw.matchAll(/<testcase\b([^>]*?)(\/>|>([\s\S]*?)<\/testcase>)/g)) {
        const tcAttrs = {};
        for (const a of m[1].matchAll(/(\w+)="([^"]*)"/g)) tcAttrs[a[1]] = a[2];
        const body = m[3] ?? '';
        let status = 'PASS';
        if (/<failure\b/.test(body)) status = 'FAIL';
        else if (/<error\b/.test(body)) status = 'ERROR';
        else if (/<skipped\b/.test(body)) status = 'SKIPPED';
        testCases.push({ name: tcAttrs.name, status });
    }
    return { suite, testCases };
}

/**
 * Parse real JUnit XML files produced by `testDebugUnitTest` into canonical,
 * path-free test counts. Only suite class names and test method names survive.
 */
export function parseGradleTestResults(xmlDir) {
    if (!existsSync(xmlDir)) throw new Error('Gradle test-results directory not found');
    const xmlFiles = readdirSync(xmlDir)
        .filter((name) => name.startsWith('TEST-') && name.endsWith('.xml'))
        .sort();
    if (xmlFiles.length === 0) throw new Error('No TEST-*.xml files found in Gradle test-results directory');
    const suites = [];
    const focusTestCases = [];
    for (const file of xmlFiles) {
        const { suite, testCases } = parseGradleSuiteXml(resolve(xmlDir, file));
        suites.push(suite);
        if (FOCUS_SUITES.has(suite.name)) {
            for (const tc of testCases) {
                focusTestCases.push({ suite: suite.name, name: tc.name, status: tc.status });
            }
        }
    }
    suites.sort((a, b) => a.name.localeCompare(b.name));
    focusTestCases.sort((a, b) => a.suite.localeCompare(b.suite) || a.name.localeCompare(b.name));
    const totals = {
        suites: suites.length,
        tests: suites.reduce((sum, s) => sum + s.tests, 0),
        failures: suites.reduce((sum, s) => sum + s.failures, 0),
        errors: suites.reduce((sum, s) => sum + s.errors, 0),
        skipped: suites.reduce((sum, s) => sum + s.skipped, 0),
    };
    return { totals, suites, focusTestCases };
}

export function buildGradleTestRun(xmlDir) {
    const parsed = parseGradleTestResults(xmlDir);
    return {
        command: OBSERVED_GRADLE_COMMAND,
        baseCommand: BASE_GRADLE_COMMAND,
        environmentAdaptation: GRADLE_ENVIRONMENT_ADAPTATION,
        scopeLabel: 'JVM_ROBOLECTRIC_UNIT_TESTS_OFFLINE',
        totals: parsed.totals,
        suites: parsed.suites,
        focusTestCases: parsed.focusTestCases,
    };
}

/**
 * Validate and normalize a recorded Gradle run block. Rejects host paths,
 * non-integer counts, mismatched totals, and non-passing focused tests.
 */
export function normalizeGradleTestRun(input) {
    if (input === null || input === undefined) return null;
    if (typeof input !== 'object' || Array.isArray(input)) throw new Error('gradleTestRun must be an object');
    const strings = [
        input.command,
        input.baseCommand,
        input.environmentAdaptation,
        input.scopeLabel,
    ];
    for (const value of strings) {
        if (typeof value !== 'string' || value.length === 0) throw new Error('gradleTestRun metadata strings must be non-empty');
        for (const pattern of FORBIDDEN_EVIDENCE_PATTERNS) {
            if (pattern.test(value)) throw new Error('gradleTestRun metadata must not contain host paths');
        }
    }
    if (input.command !== OBSERVED_GRADLE_COMMAND) throw new Error('Unexpected gradleTestRun.command');
    if (input.baseCommand !== BASE_GRADLE_COMMAND) throw new Error('Unexpected gradleTestRun.baseCommand');
    if (input.environmentAdaptation !== GRADLE_ENVIRONMENT_ADAPTATION) {
        throw new Error('Unexpected gradleTestRun.environmentAdaptation');
    }
    if (input.scopeLabel !== 'JVM_ROBOLECTRIC_UNIT_TESTS_OFFLINE') throw new Error('Unexpected gradleTestRun.scopeLabel');
    const totals = input.totals;
    if (!totals || typeof totals !== 'object') throw new Error('gradleTestRun.totals missing');
    for (const key of ['suites', 'tests', 'failures', 'errors', 'skipped']) {
        if (!Number.isInteger(totals[key]) || totals[key] < 0) throw new Error(`gradleTestRun.totals.${key} must be a non-negative integer`);
    }
    if (!Array.isArray(input.suites) || input.suites.length === 0) throw new Error('gradleTestRun.suites must be a non-empty array');
    const suites = input.suites.map((s) => {
        if (!s || typeof s !== 'object' || typeof s.name !== 'string' || s.name.length === 0) {
            throw new Error('gradleTestRun suite entry invalid');
        }
        for (const key of ['tests', 'failures', 'errors', 'skipped']) {
            if (!Number.isInteger(s[key]) || s[key] < 0) throw new Error(`gradleTestRun suite ${s.name} ${key} invalid`);
        }
        return { name: s.name, tests: s.tests, failures: s.failures, errors: s.errors, skipped: s.skipped };
    }).sort((a, b) => a.name.localeCompare(b.name));
    if (new Set(suites.map((s) => s.name)).size !== suites.length) throw new Error('Duplicate suite in gradleTestRun');
    const sums = {
        suites: suites.length,
        tests: suites.reduce((n, s) => n + s.tests, 0),
        failures: suites.reduce((n, s) => n + s.failures, 0),
        errors: suites.reduce((n, s) => n + s.errors, 0),
        skipped: suites.reduce((n, s) => n + s.skipped, 0),
    };
    for (const key of Object.keys(sums)) {
        if (sums[key] !== totals[key]) throw new Error(`gradleTestRun totals.${key} does not equal suite sum`);
    }
    if (totals.failures !== 0 || totals.errors !== 0 || totals.skipped !== 0) {
        throw new Error('gradleTestRun must record zero failures, errors and skipped tests');
    }
    if (!Array.isArray(input.focusTestCases) || input.focusTestCases.length === 0) {
        throw new Error('gradleTestRun.focusTestCases must be non-empty');
    }
    const focusTestCases = input.focusTestCases.map((tc) => {
        if (!tc || typeof tc !== 'object' || typeof tc.suite !== 'string' || typeof tc.name !== 'string') {
            throw new Error('gradleTestRun focus test case invalid');
        }
        if (!['PASS', 'FAIL', 'ERROR', 'SKIPPED'].includes(tc.status)) throw new Error('gradleTestRun focus status invalid');
        if (!FOCUS_SUITES.has(tc.suite)) throw new Error(`Unexpected focus suite: ${tc.suite}`);
        if (tc.status !== 'PASS') throw new Error(`Focused test did not pass: ${tc.suite}.${tc.name}`);
        return { suite: tc.suite, name: tc.name, status: tc.status };
    }).sort((a, b) => a.suite.localeCompare(b.suite) || a.name.localeCompare(b.name));
    if (new Set(focusTestCases.map((tc) => `${tc.suite}#${tc.name}`)).size !== focusTestCases.length) {
        throw new Error('Duplicate focus test case in gradleTestRun');
    }
    for (const suiteName of FOCUS_SUITES) {
        if (!suites.some((s) => s.name === suiteName)) throw new Error(`Missing focus suite: ${suiteName}`);
        if (!focusTestCases.some((tc) => tc.suite === suiteName)) throw new Error(`Missing focus test cases for ${suiteName}`);
    }
    return {
        command: input.command,
        baseCommand: input.baseCommand,
        environmentAdaptation: input.environmentAdaptation,
        scopeLabel: input.scopeLabel,
        totals: {
            suites: totals.suites,
            tests: totals.tests,
            failures: totals.failures,
            errors: totals.errors,
            skipped: totals.skipped,
        },
        suites,
        focusTestCases,
    };
}

function auditStatic(rootDir) {
    const src = {};
    for (const [key, rel] of Object.entries(FILES)) src[key] = readNormalized(rootDir, rel);

    const screen = src.workspaceScreen;
    const vm = src.workspaceViewModel;
    const entities = src.entities;
    const migrations = src.migrations;
    const daos = src.daos;
    const database = src.database;
    const fake = src.fakeApiClient;
    const apiClient = src.apiClient;
    const appContainer = src.appContainer;
    const mainActivity = src.mainActivity;
    const buildGradle = src.buildGradle;

    // --- Immutable WorkspaceUiState ---
    const stateBlock = extractBlock(vm, /data class WorkspaceUiState\s*\(/);
    const stateFields = [...stateBlock.matchAll(/\bval\s+(\w+)\s*:/g)].map((m) => m[1]);
    const stateBodyLines = stateBlock
        .slice(stateBlock.indexOf('(') + 1, -1)
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line.length > 0);
    const stateImmutableValsOnly =
        stateBlock.includes('data class WorkspaceUiState(') &&
        stateBodyLines.length === stateFields.length &&
        stateBodyLines.every((line) => /^val\s+\w+\s*:/.test(line)) &&
        !/\bvar\s+\w+\s*:/.test(stateBlock);
    const stateMappedFields = stateFields.filter((field) => new RegExp(`state\\.${field}\\b`).test(screen));
    const stateFieldsNotRendered = stateFields.filter((field) => !stateMappedFields.includes(field));

    // --- One-shot effects separated from persistent state ---
    const effectBlockMatch = vm.match(/sealed interface WorkspaceUiEffect\s*\{([\s\S]*?)\n\}/);
    const effectBlock = effectBlockMatch ? effectBlockMatch[0] : '';
    const effectVariants = effectBlockMatch
        ? [...effectBlockMatch[1].matchAll(/data class\s+(\w+)\s*\(/g)].map((m) => m[1])
        : [];
    const stateHasEffectField = stateFields.some((field) => /effect/i.test(field));
    const trySendMatches = [...vm.matchAll(/_effects\.trySend\(/g)];
    const trySendCount = trySendMatches.length;
    const initBlock = (vm.match(/\n    init \{([\s\S]*?)\n    \}/) ?? ['', ''])[1];
    // A one-shot effect may only be emitted from explicit user-triggered actions
    // (submit / validated navigation), never from init or persistent save paths.
    const functionRange = (name) => {
        const match = new RegExp(`\\bfun\\s+${name}\\s*\\(`).exec(vm);
        if (!match) return null;
        let index = vm.indexOf('{', match.index);
        if (index === -1) return null;
        let depth = 0;
        for (; index < vm.length; index += 1) {
            if (vm[index] === '{') depth += 1;
            else if (vm[index] === '}') {
                depth -= 1;
                if (depth === 0) return [match.index, index + 1];
            }
        }
        return null;
    };
    const userActionRanges = ['onSubmitSucceededNavigateToHistory', 'submit']
        .map(functionRange)
        .filter(Boolean);
    const trySendOnlyInUserActions =
        trySendCount > 0 &&
        trySendMatches.every((match) =>
            userActionRanges.some(([start, end]) => match.index >= start && match.index < end),
        );

    // --- Compose screen mapping ---
    const screenStringKeys = uniqueSorted([...screen.matchAll(/R\.string\.(\w+)/g)].map((m) => m[1]));
    const screenTestTags = uniqueSorted([...screen.matchAll(/testTag\("([^"]+)"\)/g)].map((m) => m[1]));

    // --- Room v3 drafts ---
    const dbVersionMatch = database.match(/version\s*=\s*(\d+)/);
    const dbVersion = dbVersionMatch ? Number(dbVersionMatch[1]) : null;
    const draftEntityKeyMatch = entities.match(/@Entity\(tableName = "drafts", primaryKeys = \[([^\]]+)\]\)/);
    const draftEntityPrimaryKeys = draftEntityKeyMatch
        ? [...draftEntityKeyMatch[1].matchAll(/"([^"]+)"/g)].map((m) => m[1])
        : [];
    const draftEntityBlock = extractBlock(entities, /data class DraftEntity\s*\(/);
    const draftEntityFields = [...draftEntityBlock.matchAll(/\bval\s+(\w+)\s*:/g)].map((m) => m[1]);

    let schemaV3 = null;
    try {
        schemaV3 = JSON.parse(readNormalized(rootDir, FILES.schemaV3));
    } catch {
        schemaV3 = null;
    }
    const schemaDrafts =
        schemaV3?.database?.entities?.find((entity) => entity.tableName === 'drafts') ?? null;
    const schemaV3PrimaryKeys = schemaDrafts?.primaryKey?.columnNames ?? [];
    const schemaV3DraftFields = (schemaDrafts?.fields ?? []).map((f) => f.columnName);

    const draftSelectQueries = [...daos.matchAll(/@Query\(\s*"([^"]*SELECT \* FROM drafts[^"]*)"/g)].map((m) => m[1]);
    const scopedDraftSelectQueries = draftSelectQueries.filter((q) =>
        q.includes('WHERE accountId = :accountId AND mode = :mode AND problemId = :problemId AND revisionId = :revisionId'),
    );
    const migration12Present = /val MIGRATION_1_2: Migration = object : Migration\(1, 2\)/.test(migrations);
    const migration23Present = /val MIGRATION_2_3: Migration = object : Migration\(2, 3\)/.test(migrations);
    const migration23PreservesRows =
        migrations.includes('CREATE TABLE IF NOT EXISTS `drafts_new`') &&
        migrations.includes('PRIMARY KEY(`accountId`, `mode`, `problemId`, `revisionId`)') &&
        migrations.includes("'' ") &&
        migrations.includes('FROM `drafts`') &&
        migrations.includes('DROP TABLE `drafts`') &&
        migrations.includes('ALTER TABLE `drafts_new` RENAME TO `drafts`');
    const allMigrationsRegistered =
        /ALL_MIGRATIONS: Array<Migration> = arrayOf\(MIGRATION_1_2, MIGRATION_2_3\)/.test(migrations);
    const migration23AddsModeColumn = migrations.includes("`mode` TEXT NOT NULL DEFAULT ''");

    // --- Fake server 09 alignment ---
    const apiClientMethods = [...apiClient.matchAll(/suspend fun\s+(\w+)\s*\(/g)].map((m) => m[1]);
    const fakeOverrideMethods = [...fake.matchAll(/override suspend fun\s+(\w+)\s*\(/g)].map((m) => m[1]);
    const missingApiClientMethods = apiClientMethods.filter((m) => !fakeOverrideMethods.includes(m));
    const extraFakeMethods = fakeOverrideMethods.filter((m) => !apiClientMethods.includes(m));
    const zeroSocketClient = !/\b(?:ServerSocket|OkHttpClient|InetAddress|http:\/\/|https:\/\/)\b/.test(fake);
    const apiClientSubmitRunHistoryMethods = apiClientMethods.filter((m) => /submit|run|history/i.test(m));

    const mobileV1TestDir = resolve(
        rootDir,
        'apps/android/app/src/test/java/dev/codenavi/app/core/network',
    );
    const mobileV1TestFiles = existsSync(mobileV1TestDir)
        ? readdirSync(mobileV1TestDir)
              .filter((name) => /^MobileV1.*Test\.kt$/.test(name))
              .sort()
        : [];
    const phase09ContractLockPresent = existsSync(
        resolve(rootDir, 'packages/contracts/openapi/codenavi-v1.yaml'),
    );
    const phase09ManifestPresent = existsSync(
        resolve(rootDir, 'packages/contracts/fixtures/mobile-v1/manifest.json'),
    );

    // --- Localization parity ---
    const viStrings = parseStringKeys(src.stringsVi);
    const enStrings = parseStringKeys(src.stringsEn);
    const viKeys = uniqueSorted([...viStrings.keys()]);
    const enKeys = uniqueSorted([...enStrings.keys()]);
    const exactKeyParity = viKeys.length === enKeys.length && viKeys.every((k) => enStrings.has(k));
    const placeholderParity =
        exactKeyParity &&
        viKeys.every(
            (k) =>
                JSON.stringify(placeholders(viStrings.get(k) ?? '')) ===
                JSON.stringify(placeholders(enStrings.get(k) ?? '')),
        );
    const workspaceKeysVi = viKeys.filter((k) => k.startsWith('workspace_'));
    const workspaceKeysEn = enKeys.filter((k) => k.startsWith('workspace_'));

    // --- Tests present in source ---
    const testCounts = {
        DraftRecoveryAndRotationTest: countMatches(src.draftRecoveryTest, /@Test\b/g),
        ModeScopedDraftIsolationTest: countMatches(src.modeScopedTest, /@Test\b/g),
        RoomMigrationTest: countMatches(src.roomMigrationTest, /@Test\b/g),
    };
    const recoveryCoversRotation = /createVm\(sharedHandle\)/.test(src.draftRecoveryTest) &&
        (src.draftRecoveryTest.match(/createVm\(sharedHandle\)/g) ?? []).length >= 2;
    const recoveryCoversProcessDeath =
        src.draftRecoveryTest.includes('freshProcessStore') &&
        src.draftRecoveryTest.includes('restoredFromRoom');
    const recoveryCoversAccountIsolation =
        src.draftRecoveryTest.includes('account-B') &&
        src.draftRecoveryTest.includes('account-A') &&
        src.draftRecoveryTest.includes('B must see empty draft');
    const recoveryAssertsNoReplay =
        src.draftRecoveryTest.includes('effectsAfterDeath.size') &&
        src.draftRecoveryTest.includes('History navigation must not replay on rotation');
    const modeScopedCoversAlgorithmSqlLegacy =
        src.modeScopedTest.includes('mode = "algorithm"') &&
        src.modeScopedTest.includes('mode = "sql"') &&
        src.modeScopedTest.includes('mode = ""') &&
        src.modeScopedTest.includes('assertNull');
    const roomMigrationCovers2to3 =
        src.roomMigrationTest.includes('migration2to3PreservesV2DraftsWithEmptyModeAndModeScopedRowsCoexist') &&
        src.roomMigrationTest.includes('runMigrationsAndValidate(dbName, 3, true, MIGRATION_2_3)');
    const localeTestAsserts15Keys = src.localeParityTest.includes('assertEquals(15, vi.size)');

    // --- Wiring status (honest gaps) ---
    const workspaceScreenWiredInMainActivity = /\bWorkspaceScreen\b/.test(mainActivity);
    const appContainerExposesDraftStore = /\bval draftStore\b/.test(appContainer);
    const appContainerExposesWorkspaceViewModelFactory =
        /workspaceViewModelFactory|WorkspaceViewModel\.factory/.test(appContainer);

    // --- Screenshot artifacts (must stay empty unless genuinely committed) ---
    const images = [];
    walkImageFiles(rootDir, 'docs', images);
    walkImageFiles(rootDir, 'infra/release', images);
    const screenshotArtifacts = images
        .filter((rel) => /(?:workspace|phase-?76)/i.test(rel))
        .sort();

    const composeScreen = {
        exists: true,
        lineCount: lineCount(screen),
        composableWithViewModelParameter: /@Composable\s+fun WorkspaceScreen\(\s*viewModel:\s*WorkspaceViewModel/.test(screen),
        statelessStateOverload: /@Composable\s+fun WorkspaceScreen\(\s*state:\s*WorkspaceUiState/.test(screen),
        collectsStateWithLifecycle: screen.includes('viewModel.uiState.collectAsStateWithLifecycle()'),
        lifecycleImportPresent: screen.includes('import androidx.lifecycle.compose.collectAsStateWithLifecycle'),
        collectsOneShotEffectsInLaunchedEffect: /LaunchedEffect\(viewModel\)\s*\{[\s\S]*?viewModel\.effects\.collect/.test(screen),
        invokesViewModel: {
            onTextChanged: screen.includes('viewModel.onTextChanged('),
            persistNow: screen.includes('viewModel::persistNow'),
            submit: screen.includes('viewModel::submit'),
        },
        mappedUiStateFields: stateMappedFields,
        uiStateFieldsNotRendered: stateFieldsNotRendered,
        stringKeysUsed: screenStringKeys,
        testTags: screenTestTags,
    };

    const uiState = {
        dataClassDeclared: stateBlock.startsWith('data class WorkspaceUiState('),
        immutableValsOnly: stateImmutableValsOnly,
        fieldCount: stateFields.length,
        fields: stateFields,
        effectOrChannelFieldInsideState: stateHasEffectField,
        separateErrorBannerState: stateFields.includes('errorMessage'),
    };

    const oneShotEffects = {
        sealedInterfacePresent: effectBlock.startsWith('sealed interface WorkspaceUiEffect'),
        variants: effectVariants,
        channelBacked: /private val _effects = Channel<WorkspaceUiEffect>\(Channel\.BUFFERED\)/.test(vm),
        receiveAsFlow: vm.includes('val effects = _effects.receiveAsFlow()'),
        exposedAsStateFlow: /val uiState: StateFlow<WorkspaceUiState>/.test(vm),
        trySendCallCount: trySendCount,
        trySendOnlyInUserActions,
        trySendInInit: initBlock.includes('_effects.trySend('),
    };

    const roomV3 = {
        databaseVersion: dbVersion,
        exportSchemaEnabled: /exportSchema\s*=\s*true/.test(database),
        databaseDeclaresDraftEntity: /DraftEntity::class/.test(database),
        draftEntityTable: draftEntityKeyMatch ? 'drafts' : null,
        draftEntityPrimaryKeys,
        draftEntityFieldCount: draftEntityFields.length,
        modeColumnPresentInEntity: draftEntityFields.includes('mode'),
        revisionIdColumnPresentInEntity: draftEntityFields.includes('revisionId'),
        baseVersionColumnPresentInEntity: draftEntityFields.includes('baseVersion'),
        selectionEndColumnPresentInEntity: draftEntityFields.includes('selectionEnd'),
        schemaV3Version: schemaV3?.database?.version ?? null,
        schemaV3DraftPrimaryKeys: schemaV3PrimaryKeys,
        schemaV3DraftFieldCount: schemaV3DraftFields.length,
        schemaV3HasModeColumn: schemaV3DraftFields.includes('mode'),
        schemaV3MatchesEntityKey:
            JSON.stringify(schemaV3PrimaryKeys) === JSON.stringify(draftEntityPrimaryKeys) &&
            JSON.stringify(schemaV3PrimaryKeys) === JSON.stringify(['accountId', 'mode', 'problemId', 'revisionId']),
        migration1to2Present: migration12Present,
        migration2to3Present: migration23Present,
        migration2to3AddsModeColumn: migration23AddsModeColumn,
        migration2to3PreservesV2RowsWithEmptyMode: migration23PreservesRows,
        allMigrationsRegistered: allMigrationsRegistered,
        migrationsCount: allMigrationsRegistered ? 2 : null,
        daoDraftSelectQueryCount: draftSelectQueries.length,
        daoDraftSelectQueriesScopedByAllFourKeyColumns: scopedDraftSelectQueries.length,
        daoDraftQueriesFullyModeScoped:
            draftSelectQueries.length > 0 && scopedDraftSelectQueries.length === draftSelectQueries.length,
        destructiveFallbackDisabled: !/fallbackToDestructiveMigration/.test(appContainer) &&
            appContainer.includes('.addMigrations(*ALL_MIGRATIONS)'),
        viewModelStoresRevisionAsBaseVersion: vm.includes('baseVersion = revisionId'),
    };

    const fakeServer09 = {
        fakeApiClientImplementsApiClient: /class FakeApiClient\s*:\s*ApiClient\b/.test(fake),
        apiClientMethodNames: apiClientMethods,
        fakeApiClientOverrideMethods: fakeOverrideMethods,
        missingApiClientMethods,
        extraFakeMethods,
        implementsEveryApiClientMethod:
            apiClientMethods.length > 0 && missingApiClientMethods.length === 0,
        zeroSocketClient,
        apiClientSubmitRunHistoryMethods,
        apiClientSubmitRunHistoryMethodsImplemented: apiClientSubmitRunHistoryMethods.length > 0,
        phase09ContractLockPresent,
        phase09MobileV1ManifestPresent: phase09ManifestPresent,
        mobileV1FixtureTestFiles: mobileV1TestFiles,
        mobileV1FixtureTestFileCount: mobileV1TestFiles.length,
    };

    const sourceTests = {
        files: {
            DraftRecoveryAndRotationTest: FILES.draftRecoveryTest,
            ModeScopedDraftIsolationTest: FILES.modeScopedTest,
            RoomMigrationTest: FILES.roomMigrationTest,
        },
        testCounts,
        totalTestsAcrossFocusFiles:
            testCounts.DraftRecoveryAndRotationTest +
            testCounts.ModeScopedDraftIsolationTest +
            testCounts.RoomMigrationTest,
        draftRecoveryCoversRotation: recoveryCoversRotation,
        draftRecoveryCoversProcessDeath: recoveryCoversProcessDeath,
        draftRecoveryCoversAccountIsolation: recoveryCoversAccountIsolation,
        draftRecoveryAssertsNoEffectReplay: recoveryAssertsNoReplay,
        modeScopedCoversAlgorithmSqlAndLegacyEmpty: modeScopedCoversAlgorithmSqlLegacy,
        roomMigrationCovers2to3: roomMigrationCovers2to3,
    };

    const stringsParity = {
        valuesKeyCount: viKeys.length,
        valuesEnKeyCount: enKeys.length,
        exactKeyParity,
        placeholderParity,
        workspaceKeyCount: workspaceKeysVi.length,
        workspaceKeysParity:
            workspaceKeysVi.length > 0 &&
            JSON.stringify(workspaceKeysVi) === JSON.stringify(workspaceKeysEn),
        localeParityTestAsserts15Keys: localeTestAsserts15Keys,
    };

    const wiring = {
        workspaceScreenWiredInMainActivity,
        appContainerExposesDraftStore,
        appContainerExposesWorkspaceViewModelFactory,
        lifecycleRuntimeComposeDependencyPresent: buildGradle.includes(
            'androidx.lifecycle:lifecycle-runtime-compose',
        ),
        navHostStatus: workspaceScreenWiredInMainActivity ? 'WIRED' : 'NOT_IMPLEMENTED_PHASE_12',
    };

    const item1Proven =
        composeScreen.composableWithViewModelParameter &&
        composeScreen.collectsStateWithLifecycle &&
        composeScreen.collectsOneShotEffectsInLaunchedEffect &&
        Object.values(composeScreen.invokesViewModel).every(Boolean) &&
        uiState.immutableValsOnly &&
        !uiState.effectOrChannelFieldInsideState &&
        oneShotEffects.channelBacked &&
        oneShotEffects.receiveAsFlow &&
        oneShotEffects.trySendOnlyInUserActions &&
        !oneShotEffects.trySendInInit &&
        roomV3.databaseVersion === 3 &&
        roomV3.schemaV3MatchesEntityKey &&
        roomV3.migration2to3Present &&
        roomV3.daoDraftQueriesFullyModeScoped &&
        roomV3.viewModelStoresRevisionAsBaseVersion &&
        sourceTests.modeScopedCoversAlgorithmSqlAndLegacyEmpty &&
        sourceTests.draftRecoveryCoversRotation &&
        sourceTests.draftRecoveryCoversProcessDeath &&
        sourceTests.draftRecoveryCoversAccountIsolation &&
        sourceTests.roomMigrationCovers2to3;

    const item2Proven =
        composeScreen.collectsStateWithLifecycle &&
        wiring.lifecycleRuntimeComposeDependencyPresent &&
        oneShotEffects.receiveAsFlow &&
        !oneShotEffects.trySendInInit &&
        roomV3.revisionIdColumnPresentInEntity &&
        roomV3.baseVersionColumnPresentInEntity &&
        roomV3.viewModelStoresRevisionAsBaseVersion &&
        fakeServer09.fakeApiClientImplementsApiClient &&
        fakeServer09.implementsEveryApiClientMethod &&
        fakeServer09.phase09ContractLockPresent &&
        fakeServer09.phase09MobileV1ManifestPresent &&
        fakeServer09.mobileV1FixtureTestFileCount >= 4 &&
        sourceTests.testCounts.RoomMigrationTest >= 2;

    const acceptance = {
        item1ComposeMappingImmutableStateOneShotEventsModeScopedDraft: item1Proven,
        item2LifecycleFlowOneShotRoomDraftVersionFakeServer09: item2Proven,
        item3RecoveryTestsPresent: sourceTests.draftRecoveryCoversRotation &&
            sourceTests.draftRecoveryCoversProcessDeath &&
            sourceTests.draftRecoveryCoversAccountIsolation,
        item3ComposeScreenshotCommitted: screenshotArtifacts.length > 0,
        item3HandoffComplete: false,
        wiringGapsRemain:
            !wiring.workspaceScreenWiredInMainActivity ||
            !wiring.appContainerExposesWorkspaceViewModelFactory ||
            !fakeServer09.apiClientSubmitRunHistoryMethodsImplemented,
    };

    return {
        scopeLabel: SCOPE_LABEL,
        sourceFiles: FILES,
        sourceLineCounts: {
            WorkspaceScreen: lineCount(screen),
            WorkspaceViewModel: lineCount(vm),
            Entities: lineCount(entities),
            Migrations: lineCount(migrations),
            Daos: lineCount(daos),
            FakeApiClient: lineCount(fake),
            ApiClient: lineCount(apiClient),
        },
        composeScreen,
        uiState,
        oneShotEffects,
        roomV3,
        fakeServer09,
        sourceTests,
        stringsParity,
        wiring,
        screenshot: {
            status: 'NOT_RUN',
            committedArtifacts: screenshotArtifacts,
            reason: 'no-emulator-or-physical-device-allowed-offline-jvm-only',
        },
        acceptance,
    };
}

/**
 * Run the deterministic audit.
 * @param {{rootDir?: string, gradleTestRun?: object|null}} [options]
 */
export function runAudit(options = {}) {
    const rootDir = options.rootDir ?? REPO_ROOT;
    const staticAudit = auditStatic(rootDir);
    const gradleTestRun = normalizeGradleTestRun(options.gradleTestRun ?? null);
    const result = {
        schemaVersion: 1,
        scopeLabel: SCOPE_LABEL,
        staticAudit,
        gradleTestRun,
        notRun: {
            composeScreenshot: 'NOT_RUN_SCREENSHOT',
            physicalDevice: 'NOT_RUN_PHYSICAL_DEVICE',
            talkback: 'NOT_RUN_TALKBACK',
            ci: 'NOT_RUN_CI',
            humanStudy: 'NOT_RUN_HUMAN_STUDY',
        },
    };
    const serialized = canonicalJson(result);
    for (const pattern of FORBIDDEN_EVIDENCE_PATTERNS) {
        if (pattern.test(serialized)) throw new Error(`Audit output contains forbidden host-path pattern: ${pattern}`);
    }
    return result;
}

const invokedDirectly =
    process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (invokedDirectly) {
    const argDir = process.argv[2];
    const xmlDir = argDir
        ? resolve(argDir)
        : resolve(REPO_ROOT, 'apps/android/app/build/test-results/testDebugUnitTest');
    if (!existsSync(xmlDir)) {
        console.error(
            'Gradle test-results directory not found. Run the Android JVM test task first or pass the XML directory.',
        );
        process.exit(1);
    }
    const gradleTestRun = buildGradleTestRun(xmlDir);
    const evidence = runAudit({ rootDir: REPO_ROOT, gradleTestRun });
    const target = resolve(REPO_ROOT, ...EVIDENCE_REL.split('/'));
    writeFileSync(target, canonicalJson(evidence), 'utf8');
    console.log(
        `Wrote ${EVIDENCE_REL}: suites=${evidence.gradleTestRun.totals.suites} tests=${evidence.gradleTestRun.totals.tests} failures=${evidence.gradleTestRun.totals.failures} errors=${evidence.gradleTestRun.totals.errors} skipped=${evidence.gradleTestRun.totals.skipped}`,
    );
}
