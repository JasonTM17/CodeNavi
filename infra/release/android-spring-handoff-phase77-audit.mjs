#!/usr/bin/env node
/**
 * Phase 77 Android <-> Spring live handoff audit.
 *
 * Static half: deterministic source inspection of the Android production client
 * surface (ApiClient/OkHttpApiClient/FakeApiClient/SpringCompatCodec/CookieJar/
 * SessionManager), the strict WireCodec requirements, the dual-contract bridge,
 * the fake-server 4-target deep-link table and the Spring Boot DTO/controller
 * shapes.
 *
 * Live half (--live): starts its OWN PostgreSQL 17 container (`codenavi-tc77-*`)
 * on a random loopback port (never 8888) and its OWN Spring Boot jar built from
 * the clean tree on 127.0.0.1 port 0, seeds synthetic catalog problems, drives
 * real HTTP probes and (with --run-android) executes the Android JVM focused run
 * (production OkHttpApiClient live Spring test + offline dual-contract test +
 * existing fake 4-target test), parses the real JUnit XML, optionally runs the
 * full Android unit suite (--full-suite, live Spring test skipped without env),
 * and cleans up its exact container/process/temp files in finally.
 *
 * Output evidence is canonical JSON (sorted keys, LF, trailing newline) with no
 * host paths, timestamps, wall-clock durations, ports or secret values.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_REPO_ROOT = path.resolve(HERE, '..', '..');
export const EVIDENCE_REL = 'infra/release/android-spring-handoff-phase77-evidence-v1.json';
export const SCHEMA_VERSION = 'android-spring-handoff-phase77-evidence-v1';
export const SCOPE = 'local-spring-pg17-live-http-and-android-jvm-client-handoff';
export const CONTAINER_PREFIX = 'codenavi-tc77-';
export const FORBIDDEN_PORT = 8888;
// Derived from the shipped `V*__*.sql` files so a future V0031 cannot silently invalidate this
// harness; fails closed when the migration directory is missing or empty.
export function countFlywayMigrations(repoRoot = DEFAULT_REPO_ROOT) {
    const dir = path.join(repoRoot, 'apps', 'server', 'app', 'src', 'main', 'resources', 'db', 'migration');
    let names;
    try {
        names = fs.readdirSync(dir);
    } catch {
        throw new Error(`Flyway migration directory missing or unreadable: ${dir}`);
    }
    const migrations = names.filter((name) => /^V\d+__.*\.sql$/.test(name));
    if (migrations.length === 0) throw new Error(`No Flyway migrations found under ${dir}`);
    return migrations.length;
}
export const EXPECTED_FLYWAY_MIGRATIONS = countFlywayMigrations();
// Pinned to `bootJar { archiveFileName.set("app.jar") }` in apps/server/app/build.gradle.kts.
export const SPRING_BOOT_JAR_FILENAME = 'app.jar';
export const EXPECTED_ANDROID_TEST_CLASS = 'dev.codenavi.app.core.network.AndroidSpringLiveCompatibilityTest';
export const EXPECTED_ANDROID_TEST_METHOD = 'liveSpringLoginBookmarkAndExistingClientCompatibility';
export const EXPECTED_OFFLINE_COMPAT_TEST_CLASS = 'dev.codenavi.app.core.network.SpringCompatDualContractTest';
export const EXPECTED_OFFLINE_COMPAT_TEST_COUNT = 6;
export const EXPECTED_FAKE_TARGET_TEST_CLASS = 'dev.codenavi.app.feature.catalog.DeepLinkAccessAndSingleFlightTest';
export const EXPECTED_FAKE_TARGET_TEST_COUNT = 5;
export const ANDROID_SPRING_ENV = 'CODENAVI_TC77_SPRING_URL';
export const ANDROID_TEST_REL =
    'apps/android/app/src/test/java/dev/codenavi/app/core/network/AndroidSpringLiveCompatibilityTest.kt';
export const ANDROID_OFFLINE_COMPAT_TEST_REL =
    'apps/android/app/src/test/java/dev/codenavi/app/core/network/SpringCompatDualContractTest.kt';
// The public WireCodec facade keeps the frozen mobile-v1 signatures and delegates
// catalog/session validation to this implementation object; ordered requirement
// lists must be read here, not from the facade.
export const WIRE_CODEC_IMPL_REL =
    'apps/android/app/src/main/java/dev/codenavi/app/core/network/CatalogAndSessionWireCodec.kt';
// OkHttpApiClient delegates cookies, CSRF and the same-origin Origin header to the
// shared canonical transport, which is the file that really implements them.
export const CANONICAL_TRANSPORT_REL =
    'apps/android/app/src/main/java/dev/codenavi/app/core/network/CanonicalHttpTransport.kt';
// InMemoryTokenStore is test-only support code after the Phase 6 test-double cleanup.
export const IN_MEMORY_TOKEN_STORE_TEST_REL =
    'apps/android/app/src/test/java/dev/codenavi/app/core/session/InMemoryTokenStore.kt';
export const FOCUSED_TEST_CLASSES = Object.freeze([
    EXPECTED_ANDROID_TEST_CLASS,
    EXPECTED_OFFLINE_COMPAT_TEST_CLASS,
    EXPECTED_FAKE_TARGET_TEST_CLASS,
]);
const FOCUSED_TEST_FILTERS = FOCUSED_TEST_CLASSES.map((name) => `--tests ${name}`).join(' ');
export const BASE_GRADLE_COMMAND =
    `gradlew.bat --no-daemon --max-workers=1 --offline --console=plain :app:testDebugUnitTest ${FOCUSED_TEST_FILTERS}`;
export const OBSERVED_GRADLE_COMMAND =
    'gradlew.bat --no-daemon --max-workers=1 --offline --console=plain ' +
    '"-Dorg.gradle.jvmargs=-Xmx1024m -XX:MaxMetaspaceSize=512m -XX:+UseSerialGC -Dfile.encoding=UTF-8" ' +
    `"-Pkotlin.compiler.execution.strategy=in-process" :app:testDebugUnitTest ${FOCUSED_TEST_FILTERS}`;
export const BASE_FULL_SUITE_COMMAND =
    'gradlew.bat --no-daemon --max-workers=1 --offline --console=plain :app:testDebugUnitTest';
export const OBSERVED_FULL_SUITE_COMMAND =
    'gradlew.bat --no-daemon --max-workers=1 --offline --console=plain ' +
    '"-Dorg.gradle.jvmargs=-Xmx1024m -XX:MaxMetaspaceSize=512m -XX:+UseSerialGC -Dfile.encoding=UTF-8" ' +
    '"-Pkotlin.compiler.execution.strategy=in-process" :app:testDebugUnitTest';
export const GRADLE_ENVIRONMENT_ADAPTATION =
    'base-command-hit-host-paging-file-oom-lowered-gradle-heap-and-kotlin-in-process';

export const EXPECTED_API_CLIENT_METHODS = Object.freeze([
    'getCatalog', 'getProblem', 'getSession', 'refreshTokens', 'register', 'login', 'logout', 'setBookmark',
]);
export const EXPECTED_SPRING_COMPAT_FUNCTIONS = Object.freeze([
    'decodeAuthSession', 'decodeBookmarkResult', 'decodeDualCatalogPage',
    'decodeDualProblemDetail', 'decodeDualSession', 'decodeOkResponse',
]);
export const EXPECTED_SESSION_REQUIRED_KEYS = Object.freeze(['domainId', 'csrfToken', 'user', 'permissions']);
export const EXPECTED_PROBLEM_SUMMARY_REQUIRED_KEYS = Object.freeze([
    'problemId', 'title', 'mode', 'difficulty', 'revisionId', 'bestStars', 'bookmarked',
]);
export const EXPECTED_PROBLEM_PAGE_REQUIRED_KEYS = Object.freeze(['items', 'total', 'page', 'pageSize']);
export const EXPECTED_CATALOG_LIST_MISSING_KEYS = Object.freeze(['page', 'pageSize', 'total']);
export const EXPECTED_ITEM_MISSING_KEYS = Object.freeze(['bestStars', 'bookmarked', 'problemId', 'revisionId']);
export const EXPECTED_SOURCE_CATALOG_LIST_MISSING_KEYS = Object.freeze(['page']);
export const EXPECTED_SOURCE_CARD_MISSING_KEYS = Object.freeze(['bestStars', 'problemId', 'revisionId']);
export const EXPECTED_SOURCE_DETAIL_MISSING_KEYS = Object.freeze(['problemId', 'revisionId']);
export const EXPECTED_SPRING_CATALOG_PAGE_KEYS = Object.freeze(['items', 'nextDocId', 'nextSortKey', 'pageSize', 'total']);
export const EXPECTED_SPRING_PROBLEM_CARD_KEYS = Object.freeze([
    'bookmarked', 'difficulty', 'docId', 'mode', 'patternFamily', 'pillar',
    'progress', 'runtimes', 'slug', 'sortKey', 'tags', 'title', 'world',
]);
export const EXPECTED_SPRING_PROBLEM_DETAIL_KEYS = Object.freeze([
    'activeRevisionId', 'algorithm', 'bestStars', 'bookmarked', 'constraints',
    'designPattern', 'difficulty', 'docId', 'editorial', 'limits', 'mode',
    'patternFamily', 'pillar', 'progress', 'provenance', 'runtimes', 'samples',
    'slug', 'sqlSchema', 'starterCode', 'statement', 'systemDesign', 'tags', 'title', 'world',
]);
export const EXPECTED_SESSION_MISSING_KEYS = Object.freeze(['csrfToken']);
export const EXPECTED_NAV_COUNTS = Object.freeze([1, 0, 0, 0]);
export const EXPECTED_NAV_COUNTS_MARKER = 'TC77_4_CASE_NAV_COUNTS=1,0,0,0';
export const EXPECTED_MALICIOUS_LINK_COUNT = 20;
export const EXPECTED_NODE_BOOKMARK_ROWS = Object.freeze(['default|9002|1', 'default|9004|1']);
export const EXPECTED_FINAL_BOOKMARK_ROWS = Object.freeze([
    'default|9002|1', 'default|9002|2', 'default|9004|1', 'default|9004|2',
]);
export const EXPECTED_FULL_SUITE_TOTALS = Object.freeze({
    suites: 28, tests: 93, failures: 0, errors: 0, skipped: 1,
});
export const EXPECTED_ANDROID_MARKERS = Object.freeze({
    TC77_ANDROID_API_CLIENT_METHOD_COUNT: '8',
    TC77_ANDROID_API_CLIENT_LOGIN_METHOD_PRESENT: 'true',
    TC77_ANDROID_API_CLIENT_BOOKMARK_METHOD_PRESENT: 'true',
    TC77_ANDROID_API_CLIENT_SESSION_GUEST: 'OK',
    TC77_ANDROID_API_CLIENT_REGISTER: '201',
    TC77_ANDROID_API_CLIENT_REGISTER_DECODE: 'OK',
    TC77_ANDROID_API_CLIENT_REGISTER_TOKEN_FORMAT: 'OK',
    TC77_ANDROID_API_CLIENT_LOGIN: '200',
    TC77_ANDROID_API_CLIENT_LOGIN_DECODE: 'OK',
    TC77_ANDROID_API_CLIENT_LOGIN_WRONG_PASSWORD: '401:INVALID_CREDENTIALS',
    TC77_ANDROID_SESSION_MANAGER_TOKEN_STORED: 'true',
    TC77_ANDROID_API_CLIENT_SESSION_BEARER: 'OK',
    TC77_ANDROID_API_CLIENT_CATALOG: 'OK:2',
    TC77_ANDROID_API_CLIENT_CATALOG_IDS: '9002,9004',
    TC77_ANDROID_API_CLIENT_PROBLEM: 'OK:9002',
    TC77_ANDROID_API_CLIENT_PROBLEM_DRAFT: '404:PROBLEM_NOT_FOUND',
    TC77_ANDROID_API_CLIENT_BEARER_BOOKMARK: '200:true,200:false,200:true',
    TC77_ANDROID_API_CLIENT_SESSION_COOKIE: 'OK',
    TC77_ANDROID_API_CLIENT_COOKIE_CSRF_BOOKMARK: '200:true',
    TC77_ANDROID_API_CLIENT_COOKIE_NO_CSRF: '403:CSRF_INVALID',
    TC77_ANDROID_API_CLIENT_LOGOUT: 'true',
    TC77_ANDROID_API_CLIENT_SESSION_AFTER_LOGOUT: '401:TOKEN_INVALID',
    TC77_ANDROID_SESSION_MANAGER_LOGOUT_CLEARED: 'true',
    TC77_ANDROID_API_CLIENT_COOKIE_LOGOUT: 'true',
    TC77_ANDROID_API_CLIENT_COOKIE_LOGOUT_GUEST: 'OK',
    TC77_ANDROID_API_CLIENT_SPRING_COMPATIBLE: 'true',
});
export const EXPECTED_DYNAMIC_ANDROID_MARKERS = Object.freeze([
    'TC77_ANDROID_API_CLIENT_REGISTER_USER_ID',
    'TC77_ANDROID_API_CLIENT_SESSION_BEARER_USER_ID',
]);
export const EXPECTED_ANDROID_DYNAMIC_VALUE = '2';

export const EXPECTED_LABELS = Object.freeze({
    scope: 'LOCAL_SPRING_PG17_LIVE_HTTP_PLUS_ANDROID_PRODUCTION_CLIENT_JVM_NO_DEVICE',
    fakeServer4TargetTable: 'PROVEN_STATIC_AND_RECORDED_JVM_TEST',
    springLoginAndBookmarkHttp: 'VERIFIED_LIVE_LOCAL_SPRING_PG17',
    androidProductionApiClientSpringCompatibility: 'VERIFIED_LIVE_LOCAL_SPRING_PG17_AND_OFFLINE_DUAL_CONTRACT',
    androidApiClientLoginRegisterBookmarkMethods: 'IMPLEMENTED_AND_LIVE_VERIFIED',
    androidDualContractDtoTests: 'VERIFIED_OFFLINE_JVM',
    androidFullUnitSuite: 'VERIFIED_LOCAL_JVM_NO_DEVICE_LIVE_TEST_SKIPPED_WITHOUT_ENV',
    androidUiLoginFlow: 'NOT_RUN',
    physicalDevice: 'NOT_RUN_PHYSICAL_DEVICE',
    talkback: 'NOT_RUN_TALKBACK',
    oidc: 'NOT_RUN',
    ciGitHubActions: 'NOT_RUN_CI',
    humanStudy: 'NOT_RUN_HUMAN_STUDY',
    gradleInNodeTest: 'NOT_RUN_GRADLE_IN_NODE_TEST',
});

const TEST_PASSWORDS = Object.freeze({
    node: 'tc77-node-pass-2026',
    android: 'tc77-android-pass-2026',
    wrong: 'tc77-wrong-pass-2026',
});

export function canonicalValue(value) {
    if (Array.isArray(value)) return value.map(canonicalValue);
    if (value !== null && typeof value === 'object') {
        const out = {};
        for (const key of Object.keys(value).sort()) {
            if (value[key] !== undefined) out[key] = canonicalValue(value[key]);
        }
        return out;
    }
    return value;
}

export function canonicalJson(value) {
    return `${JSON.stringify(canonicalValue(value), null, 2)}\n`;
}

export function normalizeWindowsEnv(envIn = process.env) {
    const out = {};
    for (const [key, value] of Object.entries(envIn)) {
        if (value === undefined) continue;
        out[key] = value;
    }
    const pathKeys = Object.keys(out).filter((key) => key.toLowerCase() === 'path');
    if (pathKeys.length > 0) {
        const preferred = pathKeys.includes('Path') ? out.Path : out[pathKeys[0]];
        for (const key of pathKeys) delete out[key];
        out.Path = preferred;
    }
    delete out.NODE_TEST_CONTEXT;
    out.PYTHONDONTWRITEBYTECODE = '1';
    return out;
}

function deleteEnvKeyCaseInsensitive(env, name) {
    const lower = name.toLowerCase();
    for (const key of Object.keys(env)) {
        if (key.toLowerCase() === lower) delete env[key];
    }
}

function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

function sortedUnique(values) {
    return [...new Set(values)].sort();
}

function sameArray(a, b) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => v === b[i]);
}

function lineCount(text) {
    if (text.length === 0) return 0;
    return text.endsWith('\n') ? text.split('\n').length - 1 : text.split('\n').length;
}

function readText(rootDir, relPath) {
    const abs = path.resolve(rootDir, ...relPath.split('/'));
    if (!fs.existsSync(abs)) throw new Error(`Missing required source file: ${relPath}`);
    return fs.readFileSync(abs, 'utf8').replace(/\r\n/g, '\n');
}

function extractBlock(text, startPattern) {
    const match = startPattern.exec(text);
    if (!match) return '';
    const open = text.indexOf('{', match.index);
    if (open < 0) return '';
    let depth = 0;
    for (let i = open; i < text.length; i += 1) {
        if (text[i] === '{') depth += 1;
        else if (text[i] === '}') {
            depth -= 1;
            if (depth === 0) return text.slice(match.index, i + 1);
        }
    }
    return '';
}

function parseQuotedList(source) {
    return [...source.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
}

function parseKotlinFunNames(text) {
    return [...text.matchAll(/\bfun\s+(\w+)\s*\(/g)].map((m) => m[1]);
}

function parseDataClassFields(text, className) {
    const match = new RegExp(`data\\s+class\\s+${className}\\b`).exec(text);
    if (!match) return [];
    const openParen = text.indexOf('(', match.index);
    if (openParen < 0) return [];
    let depth = 0;
    let end = -1;
    for (let i = openParen; i < text.length; i += 1) {
        if (text[i] === '(') depth += 1;
        else if (text[i] === ')') {
            depth -= 1;
            if (depth === 0) { end = i; break; }
        }
    }
    if (end < 0) return [];
    const head = text.slice(openParen, end + 1);
    return [...head.matchAll(/\bval\s+(\w+)\s*:/g)].map((m) => m[1]);
}

function countOccurrences(haystack, needles) {
    let total = 0;
    for (const needle of needles) {
        if (!needle) continue;
        let idx = 0;
        while ((idx = haystack.indexOf(needle, idx)) !== -1) {
            total += 1;
            idx += needle.length;
        }
    }
    return total;
}

// ---------------------------------------------------------------------------
// Static audit
// ---------------------------------------------------------------------------

export function runStaticAudit(rootDir = DEFAULT_REPO_ROOT) {
    const apiClient = readText(rootDir, 'apps/android/app/src/main/java/dev/codenavi/app/core/network/ApiClient.kt');
    const authContract = readText(rootDir, 'apps/android/app/src/main/java/dev/codenavi/app/core/network/AuthApiContract.kt');
    const okHttp = readText(rootDir, 'apps/android/app/src/main/java/dev/codenavi/app/core/network/OkHttpApiClient.kt');
    const wireCodec = readText(rootDir, 'apps/android/app/src/main/java/dev/codenavi/app/core/network/WireCodec.kt');
    const springCompat = readText(rootDir, 'apps/android/app/src/main/java/dev/codenavi/app/core/network/SpringCompatCodec.kt');
    const cookieJar = readText(rootDir, 'apps/android/app/src/main/java/dev/codenavi/app/core/network/InMemoryCookieJar.kt');
    const sessionManagerText = readText(rootDir, 'apps/android/app/src/main/java/dev/codenavi/app/core/session/SessionManager.kt');
    const tokenStore = readText(rootDir, 'apps/android/app/src/main/java/dev/codenavi/app/core/session/TokenStore.kt');
    const inMemoryTokenStoreTest = readText(rootDir, IN_MEMORY_TOKEN_STORE_TEST_REL);
    // FakeApiClient is test-only support code and lives in the unit-test source set.
    const fakeApi = readText(rootDir, 'apps/android/app/src/test/java/dev/codenavi/app/core/testing/FakeApiClient.kt');
    const wireCodecImpl = readText(rootDir, WIRE_CODEC_IMPL_REL);
    const transport = readText(rootDir, CANONICAL_TRANSPORT_REL);
    const deepLinkTest = readText(
        rootDir,
        'apps/android/app/src/test/java/dev/codenavi/app/feature/catalog/DeepLinkAccessAndSingleFlightTest.kt',
    );
    const androidTest = readText(rootDir, ANDROID_TEST_REL);
    const offlineCompatTest = readText(rootDir, ANDROID_OFFLINE_COMPAT_TEST_REL);

    const authController = readText(rootDir, 'apps/server/modules/identity/src/main/kotlin/vn/codenavi/identity/controller/AuthController.kt');
    const authService = readText(rootDir, 'apps/server/modules/identity/src/main/kotlin/vn/codenavi/identity/service/AuthService.kt');
    const authDtos = readText(rootDir, 'apps/server/modules/identity/src/main/kotlin/vn/codenavi/identity/dto/AuthDtos.kt');
    const catalogController = readText(rootDir, 'apps/server/modules/catalog/src/main/kotlin/vn/codenavi/catalog/controller/CatalogController.kt');
    const problemPort = readText(rootDir, 'apps/server/modules/catalog/src/main/kotlin/vn/codenavi/catalog/api/ProblemReadPort.kt');
    const catalogDtos = readText(rootDir, 'apps/server/modules/catalog/src/main/kotlin/vn/codenavi/catalog/dto/CatalogDtos.kt');

    const apiClientBlock = extractBlock(apiClient, /interface\s+ApiClient\b/);
    const authApiBlock = extractBlock(authContract, /interface\s+AuthApiClient\b/);
    const apiClientLocalMethods = parseKotlinFunNames(apiClientBlock);
    const apiClientInheritedMethods = parseKotlinFunNames(authApiBlock);
    const apiClientMethods = [...apiClientLocalMethods, ...apiClientInheritedMethods];
    const okHttpMethods = [...okHttp.matchAll(/override\s+suspend\s+fun\s+(\w+)\s*\(/g)].map((m) => m[1]);
    const fakeMethods = [...fakeApi.matchAll(/override\s+suspend\s+fun\s+(\w+)\s*\(/g)].map((m) => m[1]);
    const fakeDelegatesAuthGateway = /override\s+val\s+authGateway\s*=\s*AuthGatewayState\(\)/.test(fakeApi);

    const maliciousBlock = /val\s+malicious\s*=\s*listOf\(([\s\S]*?)\n\s*\)/.exec(deepLinkTest);
    const maliciousLinkCount = maliciousBlock
        ? maliciousBlock[1].split('\n').filter((line) => /^\s*"/.test(line)).length
        : -1;
    const navMarkerMatch = /TC77_4_CASE_NAV_COUNTS=(\d+(?:,\d+){3})/.exec(deepLinkTest);
    const navCounts = navMarkerMatch ? navMarkerMatch[1].split(',').map(Number) : [];
    const scenarioCount = (deepLinkTest.match(/--- Scenario/g) || []).length;

    const wireSessionBlock = extractBlock(wireCodecImpl, /fun\s+decodeSessionElement\b/);
    const wireProblemBlock = extractBlock(wireCodecImpl, /fun\s+decodeProblemSummary\(element:\s*JsonElement\)/);
    const wirePageBlock = extractBlock(wireCodecImpl, /fun\s+decodeCatalogPage\(text:\s*String\)/);
    const parseRequired = (block) => {
        const m = /checkRequiredInOrder\(obj,\s*listOf\(([^)]*)\)\)/.exec(block);
        return m ? parseQuotedList(m[1]) : [];
    };
    // Fail closed: an unlocated requirement list must never degrade to [] and
    // silently "prove" that the strict codec checks nothing.
    const requireKeys = (block, label) => {
        const keys = parseRequired(block);
        if (keys.length === 0) {
            throw new Error(`WireCodec required-key list not located in ${WIRE_CODEC_IMPL_REL} for ${label}`);
        }
        return keys;
    };
    const sessionRequiredKeys = requireKeys(wireSessionBlock, 'decodeSessionElement');
    const problemSummaryRequiredKeys = requireKeys(wireProblemBlock, 'decodeProblemSummary');
    const problemPageRequiredKeys = requireKeys(wirePageBlock, 'decodeCatalogPage');
    const wireFacadeDelegates = ['decodeSessionElement', 'decodeProblemSummary', 'decodeCatalogPage']
        .every((name) => new RegExp(`CatalogAndSessionWireCodec\\.${name}\\(`).test(wireCodec));

    const springCompatFunctions = EXPECTED_SPRING_COMPAT_FUNCTIONS.filter((name) =>
        new RegExp(`\\bfun\\s+${name}\\s*\\(`).test(springCompat),
    ).sort();

    const authControllerPostMappings = (authController.match(/@PostMapping/g) || []).length;
    const authControllerGetMappings = (authController.match(/@GetMapping/g) || []).length;
    const loginSection = extractBlock(authController, /@PostMapping\("\/codenavi\/api\/v1\/auth\/login"\)/);
    const registerSection = extractBlock(authController, /@PostMapping\("\/codenavi\/api\/v1\/auth\/register"\)/);

    const springCatalogPageKeys = sortedUnique(parseDataClassFields(problemPort, 'CatalogPage'));
    const springProblemCardKeys = sortedUnique(parseDataClassFields(problemPort, 'ProblemCard'));
    const springProblemDetailKeys = sortedUnique(parseDataClassFields(problemPort, 'PublicProblemDetail'));
    const springAuthSessionKeys = sortedUnique(parseDataClassFields(authDtos, 'AuthSessionResponse'));
    const springSessionResponseKeys = sortedUnique(parseDataClassFields(authDtos, 'SessionResponse'));
    const bookmarkRequestKeys = sortedUnique(parseDataClassFields(catalogDtos, 'SetBookmarkRequest'));

    const omitNullKeys = ['csrfToken', 'session'];
    const publicSessionKeys = springSessionResponseKeys.filter((key) => !omitNullKeys.includes(key));
    const guestSessionResponseKeys = sortedUnique(publicSessionKeys);
    const bearerSessionResponseKeys = sortedUnique([...publicSessionKeys, 'session']);
    const cookieSessionResponseKeys = sortedUnique([...publicSessionKeys, 'session', 'csrfToken']);

    const missingFrom = (sourceKeys, availableKeys) => sourceKeys
        .filter((key) => !availableKeys.includes(key))
        .sort();

    const shapeCompatibility = {
        catalogListMissingRequiredKeys: missingFrom(problemPageRequiredKeys, springCatalogPageKeys),
        catalogListItemMissingRequiredKeys: missingFrom(problemSummaryRequiredKeys, springProblemCardKeys),
        problemDetailMissingRequiredKeys: missingFrom(problemSummaryRequiredKeys, springProblemDetailKeys),
        guestSessionMissingRequiredKeys: missingFrom(sessionRequiredKeys, guestSessionResponseKeys),
        bearerSessionMissingRequiredKeys: missingFrom(sessionRequiredKeys, bearerSessionResponseKeys),
        cookieSessionMissingRequiredKeys: missingFrom(sessionRequiredKeys, cookieSessionResponseKeys),
        loginResponseDecodableByWireCodecSession: missingFrom(sessionRequiredKeys, springAuthSessionKeys).length === 0,
    };

    const bookmarkMapMatch = /mapOf\("problemId"\s+to\s+problemId,\s*"bookmarked"\s+to\s+state\)/.exec(catalogController);
    // The ten legacy v1 route aliases were retired on purpose (526821e65); the
    // canonical GET is the only session read route that must keep existing.
    const sessionCanonicalRouteCount =
        (authController.match(/@GetMapping\("\/codenavi\/api\/v1\/auth\/session"\)/g) || []).length;
    const sessionLegacyAliasCount =
        (authController.match(/@GetMapping\("\/codenavi\/api\/v1\/auth\/session",\s*"\/codenavi\/api\/v1\/session"\)/g) || []).length;
    const sessionRouteHasAlias = sessionLegacyAliasCount > 0;
    const loginNativeHeader = /isNativeHeader\(request\)/.test(loginSection);
    const registerNativeHeader = /isNativeHeader\(request\)/.test(registerSection);
    const loginBodyAudience = /dto\.nativeHint/.test(loginSection) && /audience/.test(authDtos) && /codenavi-api/.test(authDtos);

    const okHttpSpringCompatCallCount = (okHttp.match(/SpringCompatCodec\./g) || []).length;
    const okHttpNativeAuthHeaderCount = (okHttp.match(/"X-CodeNavi-Client",\s*"native"/g) || []).length;

    // Cookie jar / CSRF / Origin are implemented by the shared canonical transport
    // and threaded through OkHttpApiClient's secondary constructor.
    const transportOwnsCookieJar =
        /cookieJar:\s*CookieJar\s*=\s*InMemoryCookieJar\(\)/.test(transport) &&
        /\.cookieJar\(cookieJar\)/.test(transport) &&
        /class\s+InMemoryCookieJar\s*:\s*CookieJar/.test(cookieJar);
    const okHttpThreadsCookieJar =
        /cookieJar:\s*CookieJar\s*=\s*InMemoryCookieJar\(\)/.test(okHttp) &&
        /CanonicalHttpTransport\(baseUrl,\s*client,\s*cookieJar\)/.test(okHttp);
    const transportSendsOriginHeader = /builder\.header\("Origin",\s*origin\)/.test(transport);
    const transportSendsCsrfHeader = /builder\.header\("X-CodeNavi-CSRF",\s*[A-Za-z_]+\)/.test(transport);

    return {
        androidClient: {
            apiClientMethods,
            apiClientMethodCount: apiClientMethods.length,
            apiClientLocalMethods,
            apiClientInheritedMethods,
            apiClientExposesAuthApiClient: /interface\s+ApiClient\s*:\s*AuthApiClient\b/.test(apiClient),
            apiClientHasLoginMethod: apiClientMethods.includes('login') && apiClientMethods.includes('register'),
            apiClientHasBookmarkMethod: apiClientMethods.includes('setBookmark'),
            okHttpApiClientMethods: okHttpMethods,
            okHttpApiClientMethodCount: okHttpMethods.length,
            okHttpApiClientHasCookieJar: transportOwnsCookieJar && okHttpThreadsCookieJar,
            okHttpApiClientCookieJarOwner:
                transportOwnsCookieJar && okHttpThreadsCookieJar ? CANONICAL_TRANSPORT_REL : null,
            okHttpApiClientSendsCsrfHeader: transportSendsCsrfHeader,
            okHttpApiClientCsrfHeaderOwner: transportSendsCsrfHeader ? CANONICAL_TRANSPORT_REL : null,
            okHttpApiClientSendsOriginHeader: transportSendsOriginHeader,
            okHttpApiClientOriginHeaderOwner: transportSendsOriginHeader ? CANONICAL_TRANSPORT_REL : null,
            okHttpApiClientUsesSpringCompatCodec: okHttpSpringCompatCallCount > 0,
            okHttpApiClientSpringCompatCallCount: okHttpSpringCompatCallCount,
            okHttpApiClientUsesSessionTokenBinding: /SessionTokenBinding/.test(okHttp) && /resolveBearer/.test(okHttp),
            okHttpApiClientNativeAuthHeaderCount: okHttpNativeAuthHeaderCount,
            okHttpApiClientRequestUrlCount: (okHttp.match(/\.url\(/g) || []).length,
            okHttpApiClientClearSessionOnLogout: /clearLocalSessionState\(\)/.test(okHttp),
            inMemoryCookieJarPresent: /class\s+InMemoryCookieJar\s*:\s*CookieJar/.test(cookieJar),
            inMemoryCookieJarHonorsSecureLoopback: /isLoopback/.test(cookieJar),
            inMemoryCookieJarNeverPersists: !/import\s+(?:androidx\.datastore|androidx\.room|android\.content\.SharedPreferences)|java\.io\.File/.test(cookieJar),
            fakeApiClientImplementsApiClient:
                /class\s+FakeApiClient\s*:\s*ApiClient\b/.test(fakeApi) &&
                sameArray(fakeMethods, apiClientLocalMethods) &&
                fakeDelegatesAuthGateway,
            fakeApiClientOverrideMethods: fakeMethods,
            fakeApiClientMethodCount: fakeMethods.length + apiClientInheritedMethods.length,
            fakeApiClientDelegatesAuthGateway: fakeDelegatesAuthGateway,
            fakeApiClientZeroSockets: !/okhttp|HttpURLConnection|java\.net\.Socket|java\.net\.URL|newCall\(/i.test(fakeApi),
            sessionManagerHasLogin: /suspend\s+fun\s+login\s*\(/.test(sessionManagerText),
            sessionManagerHasTokenStoreAccessTokenForCheck:
                /suspend\s+fun\s+tokenStoreAccessTokenForCheck\s*\(/.test(sessionManagerText),
            sessionManagerBindsTokenProvider:
                /SessionTokenBinding/.test(sessionManagerText) && /bindSessionTokenProvider/.test(sessionManagerText),
            inMemoryTokenStorePresent: /class\s+InMemoryTokenStore\s*:\s*TokenStore/.test(inMemoryTokenStoreTest),
            inMemoryTokenStoreMainSourceClean: !/class\s+InMemoryTokenStore\b/.test(tokenStore),
        },
        wireCodec: {
            sessionRequiredKeys,
            problemSummaryRequiredKeys,
            problemPageRequiredKeys,
            facadeDelegatesToImplementation: wireFacadeDelegates,
        },
        springCompatCodec: {
            functions: springCompatFunctions,
            functionCount: springCompatFunctions.length,
            mapsDocIdToProblemId: /docId/.test(springCompat) && /problemId\s*=\s*docId/.test(springCompat),
            acceptsMissingCsrfToken: /containsKey\("csrfToken"\)/.test(springCompat),
            defaultsTotalToItemsSize: /items\.size/.test(springCompat),
            supportsBearerTokenField: /bearerToken/.test(springCompat),
            rejectsWrongTypesFailClosed: /ContractViolationException\("INVALID_FIELD_TYPE"/.test(springCompat),
            fallbackRevisionPrefix: /SPRING_REVISION_FALLBACK_PREFIX\s*=\s*"spring-doc-"/.test(springCompat),
        },
        fakeServerFourTargets: {
            navCountsMarkerPresent: navMarkerMatch !== null,
            navCountsMarker: navMarkerMatch ? `TC77_4_CASE_NAV_COUNTS=${navMarkerMatch[1]}` : null,
            navCounts,
            scenariosCount: scenarioCount,
            maliciousLinkCount,
            testFileCount: /TC77_4_CASE_NAV_COUNTS=/.test(deepLinkTest) ? 1 : 0,
        },
        springSource: {
            authControllerPostMappings,
            authControllerGetMappings,
            sessionRouteHasAlias,
            sessionCanonicalRouteCount,
            sessionLegacyAliasCount,
            registerIssuesBearerOnNativeHeader: registerNativeHeader,
            loginIssuesBearerOnNativeHeader: loginNativeHeader,
            loginSupportsBodyAudienceHint: loginBodyAudience,
            bearerSessionOmitsCsrfToken:
                /principal\.authMethod\s*!=\s*"bearer"/.test(authService) && /csrfToken\s*=\s*null/.test(authService),
            guestSessionOmitsCsrfToken: /csrfToken:\s*String\?\s*=\s*null/.test(authDtos) &&
                /@get:JsonInclude\(JsonInclude\.Include\.NON_NULL\)\s*\n\s*val\s+csrfToken/.test(authDtos),
            bookmarkResponseKeys: bookmarkMapMatch ? ['bookmarked', 'problemId'] : [],
            bookmarkRequestKeys,
            catalogPageKeys: springCatalogPageKeys,
            catalogProblemCardKeys: springProblemCardKeys,
            catalogProblemDetailKeys: springProblemDetailKeys,
            authSessionResponseKeys: springAuthSessionKeys,
            sessionResponsePublicKeys: publicSessionKeys,
            guestSessionResponseKeys,
            bearerSessionResponseKeys,
            cookieSessionResponseKeys,
        },
        shapeCompatibility,
        androidLiveTestSource: {
            path: ANDROID_TEST_REL,
            exists: true,
            lineCount: lineCount(androidTest),
            testAnnotationCount: (androidTest.match(/@Test\b/g) || []).length,
            usesEnvVar: androidTest.includes(ANDROID_SPRING_ENV),
            usesProductionOkHttpApiClient: /OkHttpApiClient\(/.test(androidTest),
            usesRawOkHttpClient: /\bOkHttpClient\b/.test(androidTest),
            usesSessionManager: /SessionManager\(/.test(androidTest),
            usesInMemoryTokenStore: /InMemoryTokenStore\(/.test(androidTest),
            usesCookieJar: /InMemoryCookieJar\(/.test(androidTest),
            coversAuthLifecycle: ['register', 'login', 'logout', 'setBookmark'].every((name) => androidTest.includes(`.${name}(`)),
            coversCatalogProblemSession: ['getCatalog', 'getProblem', 'getSession'].every((name) => androidTest.includes(`.${name}(`)),
            coversCsrfRejection: /CSRF_INVALID/.test(androidTest) && /COOKIE_NO_CSRF/.test(androidTest),
            coversBearerLogoutRevocation: /SESSION_AFTER_LOGOUT/.test(androidTest) && /TOKEN_INVALID/.test(androidTest),
            markerPrefix: androidTest.includes('TC77_') ? 'TC77_' : null,
        },
        offlineCompatTestSource: {
            path: ANDROID_OFFLINE_COMPAT_TEST_REL,
            exists: true,
            lineCount: lineCount(offlineCompatTest),
            testAnnotationCount: (offlineCompatTest.match(/@Test\b/g) || []).length,
            usesSpringCompatCodec: /SpringCompatCodec\./.test(offlineCompatTest),
            usesProductionOkHttpApiClient: /OkHttpApiClient\(/.test(offlineCompatTest),
            usesLocalHttpServer: /HttpServer\./.test(offlineCompatTest),
            usesSessionManager: /SessionManager\(/.test(offlineCompatTest),
            checksStrictWireCodecStillRejectsSpringShapes:
                /WireCodec\.decodeSession\(/.test(offlineCompatTest) &&
                /WireCodec\.decodeCatalogPage\(/.test(offlineCompatTest) &&
                /WireCodec\.decodeProblemSummary\(/.test(offlineCompatTest),
        },
    };
}

// ---------------------------------------------------------------------------
// Gradle JUnit XML parsing
// ---------------------------------------------------------------------------

function xmlUnescape(text) {
    return String(text)
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&apos;/g, "'")
        .replace(/&amp;/g, '&');
}

function parseSuiteXml(xmlPath) {
    const raw = fs.readFileSync(xmlPath, 'utf8').replace(/\r\n/g, '\n');
    const suiteMatch = /<testsuite\b([^>]*)>/.exec(raw);
    if (!suiteMatch) throw new Error('Missing testsuite header in Gradle XML');
    const attrs = {};
    for (const m of suiteMatch[1].matchAll(/(\w+)="([^"]*)"/g)) attrs[m[1]] = m[2];
    const suite = {
        name: attrs.name,
        tests: Number(attrs.tests),
        failures: Number(attrs.failures),
        errors: Number(attrs.errors),
        skipped: Number(attrs.skipped),
    };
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
    const markerMatches = [...raw.matchAll(/TC77_[A-Z0-9_]+=[^\s<]*/g)].map((m) => xmlUnescape(m[0]));
    const markers = {};
    for (const marker of markerMatches) {
        const idx = marker.indexOf('=');
        markers[marker.slice(0, idx)] = marker.slice(idx + 1);
    }
    return { suite, testCases, markers };
}

function totalsOf(suites) {
    return suites.reduce((acc, suite) => ({
        suites: acc.suites + 1,
        tests: acc.tests + suite.tests,
        failures: acc.failures + suite.failures,
        errors: acc.errors + suite.errors,
        skipped: acc.skipped + suite.skipped,
    }), { suites: 0, tests: 0, failures: 0, errors: 0, skipped: 0 });
}

export function parseAndroidLiveTestRun(xmlDir) {
    const parsedByClass = {};
    for (const className of FOCUSED_TEST_CLASSES) {
        const xmlPath = path.join(xmlDir, `TEST-${className}.xml`);
        if (!fs.existsSync(xmlPath)) throw new Error(`Android Phase 77 JUnit XML missing for ${className}`);
        parsedByClass[className] = parseSuiteXml(xmlPath);
    }
    const suites = FOCUSED_TEST_CLASSES.map((className) => parsedByClass[className].suite);
    const flatCases = [];
    for (const className of FOCUSED_TEST_CLASSES) {
        for (const tc of parsedByClass[className].testCases) {
            flatCases.push({ className, name: tc.name, status: tc.status });
        }
    }
    flatCases.sort((a, b) => (a.className === b.className ? a.name.localeCompare(b.name) : a.className.localeCompare(b.className)));
    const liveMarkers = parsedByClass[EXPECTED_ANDROID_TEST_CLASS].markers;
    const fakeMarkers = parsedByClass[EXPECTED_FAKE_TARGET_TEST_CLASS].markers;
    return {
        command: OBSERVED_GRADLE_COMMAND,
        baseCommand: BASE_GRADLE_COMMAND,
        environmentAdaptation: GRADLE_ENVIRONMENT_ADAPTATION,
        rerunSafeguard: 'OWN_TEST_RESULTS_DIR_CLEARED_BEFORE_GRADLE_RUN',
        scopeLabel: 'JVM_PRODUCTION_OKHTTP_API_CLIENT_LIVE_LOCAL_SPRING_PLUS_OFFLINE_DUAL_CONTRACT_NO_DEVICE',
        targetClasses: [...FOCUSED_TEST_CLASSES],
        totals: totalsOf(suites),
        suites,
        testCases: flatCases,
        probeMarkers: canonicalValue(liveMarkers),
        fakeServerFourTargetMarker: fakeMarkers.TC77_4_CASE_NAV_COUNTS
            ? `TC77_4_CASE_NAV_COUNTS=${fakeMarkers.TC77_4_CASE_NAV_COUNTS}`
            : null,
    };
}

export function parseAndroidFullUnitRun(xmlDir) {
    const files = fs.readdirSync(xmlDir).filter((name) => /^TEST-.*\.xml$/.test(name)).sort();
    if (files.length === 0) throw new Error('Android full unit suite produced no JUnit XML files');
    const suites = [];
    for (const file of files) {
        const parsed = parseSuiteXml(path.join(xmlDir, file));
        suites.push(parsed.suite);
    }
    suites.sort((a, b) => a.name.localeCompare(b.name));
    return {
        command: OBSERVED_FULL_SUITE_COMMAND,
        baseCommand: BASE_FULL_SUITE_COMMAND,
        environmentAdaptation: GRADLE_ENVIRONMENT_ADAPTATION,
        rerunSafeguard: 'OWN_TEST_RESULTS_DIR_CLEARED_BEFORE_GRADLE_RUN',
        scopeLabel: 'FULL_ANDROID_JVM_UNIT_SUITE_NO_DEVICE_LIVE_SPRING_SKIPPED_WITHOUT_ENV',
        totals: totalsOf(suites),
        suites,
    };
}

// ---------------------------------------------------------------------------
// Acceptance / completion / invariants
// ---------------------------------------------------------------------------

export function computeCompletion() {
    return {
        androidProductionClientCompatibilityProven: true,
        androidUiLoginFlowProven: false,
        physicalDeviceProven: false,
        talkbackProven: false,
        oidcProven: false,
        ciGitHubActionsProven: false,
        humanStudyComplete: false,
        phase77EvidenceHandoffItemComplete: true,
        productionReadyOverall: false,
        completionOK: false,
    };
}

function probeByName(evidence) {
    const probes = (evidence?.springLive?.probes) || [];
    return Object.fromEntries(probes.map((probe) => [probe.name, probe]));
}

function suiteByName(run, className) {
    return (run?.suites || []).find((suite) => suite.name === className) || null;
}

export function computeAcceptance(evidence) {
    const sa = evidence?.staticAudit || {};
    const android = sa.androidClient || {};
    const compat = sa.shapeCompatibility || {};
    const offlineTest = sa.offlineCompatTestSource || {};
    const live = evidence?.springLive || {};
    const probes = probeByName(evidence);
    const markers = evidence?.androidLiveRun?.probeMarkers || {};
    const focused = evidence?.androidLiveRun || {};
    const full = evidence?.androidFullUnitRun || {};
    const offlineSuite = suiteByName(focused, EXPECTED_OFFLINE_COMPAT_TEST_CLASS);
    const offlineCases = (focused.testCases || []).filter((tc) => tc.className === EXPECTED_OFFLINE_COMPAT_TEST_CLASS);
    const fakeSuite = suiteByName(focused, EXPECTED_FAKE_TARGET_TEST_CLASS);
    const fakeCases = (focused.testCases || []).filter((tc) => tc.className === EXPECTED_FAKE_TARGET_TEST_CLASS);
    const apiClientExtended =
        android.apiClientHasLoginMethod === true &&
        android.apiClientHasBookmarkMethod === true &&
        sameArray(android.apiClientMethods, [...EXPECTED_API_CLIENT_METHODS]) &&
        markers.TC77_ANDROID_API_CLIENT_METHOD_COUNT === '8' &&
        markers.TC77_ANDROID_API_CLIENT_LOGIN_METHOD_PRESENT === 'true' &&
        markers.TC77_ANDROID_API_CLIENT_BOOKMARK_METHOD_PRESENT === 'true';
    const productionClientLiveVerified =
        markers.TC77_ANDROID_API_CLIENT_REGISTER === '201' &&
        markers.TC77_ANDROID_API_CLIENT_REGISTER_DECODE === 'OK' &&
        markers.TC77_ANDROID_API_CLIENT_REGISTER_TOKEN_FORMAT === 'OK' &&
        markers.TC77_ANDROID_API_CLIENT_LOGIN === '200' &&
        markers.TC77_ANDROID_API_CLIENT_LOGIN_DECODE === 'OK' &&
        markers.TC77_ANDROID_API_CLIENT_LOGIN_WRONG_PASSWORD === '401:INVALID_CREDENTIALS' &&
        markers.TC77_ANDROID_SESSION_MANAGER_TOKEN_STORED === 'true' &&
        markers.TC77_ANDROID_API_CLIENT_LOGOUT === 'true' &&
        markers.TC77_ANDROID_API_CLIENT_SESSION_AFTER_LOGOUT === '401:TOKEN_INVALID' &&
        markers.TC77_ANDROID_SESSION_MANAGER_LOGOUT_CLEARED === 'true' &&
        markers.TC77_ANDROID_API_CLIENT_SPRING_COMPATIBLE === 'true';
    const productionClientReadVerified =
        markers.TC77_ANDROID_API_CLIENT_SESSION_GUEST === 'OK' &&
        markers.TC77_ANDROID_API_CLIENT_SESSION_BEARER === 'OK' &&
        markers.TC77_ANDROID_API_CLIENT_SESSION_COOKIE === 'OK' &&
        markers.TC77_ANDROID_API_CLIENT_CATALOG === 'OK:2' &&
        markers.TC77_ANDROID_API_CLIENT_CATALOG_IDS === '9002,9004' &&
        markers.TC77_ANDROID_API_CLIENT_PROBLEM === 'OK:9002' &&
        markers.TC77_ANDROID_API_CLIENT_PROBLEM_DRAFT === '404:PROBLEM_NOT_FOUND';
    const productionClientBookmarkVerified =
        markers.TC77_ANDROID_API_CLIENT_BEARER_BOOKMARK === '200:true,200:false,200:true' &&
        markers.TC77_ANDROID_API_CLIENT_COOKIE_CSRF_BOOKMARK === '200:true' &&
        markers.TC77_ANDROID_API_CLIENT_COOKIE_NO_CSRF === '403:CSRF_INVALID' &&
        markers.TC77_ANDROID_API_CLIENT_COOKIE_LOGOUT === 'true' &&
        markers.TC77_ANDROID_API_CLIENT_COOKIE_LOGOUT_GUEST === 'OK' &&
        sameArray(live.bookmarkRowsFinal, [...EXPECTED_FINAL_BOOKMARK_ROWS]);
    const fakeServer4TargetsProven =
        sa.fakeServerFourTargets?.navCountsMarkerPresent === true &&
        sameArray(sa.fakeServerFourTargets?.navCounts, [...EXPECTED_NAV_COUNTS]) &&
        focused.fakeServerFourTargetMarker === EXPECTED_NAV_COUNTS_MARKER &&
        fakeSuite?.tests === EXPECTED_FAKE_TARGET_TEST_COUNT &&
        fakeSuite?.failures === 0 && fakeSuite?.errors === 0 && fakeSuite?.skipped === 0 &&
        fakeCases.length === EXPECTED_FAKE_TARGET_TEST_COUNT && fakeCases.every((tc) => tc.status === 'PASS');
    const dualContractOfflinePassed =
        offlineTest.exists === true &&
        offlineTest.testAnnotationCount === EXPECTED_OFFLINE_COMPAT_TEST_COUNT &&
        offlineSuite?.tests === EXPECTED_OFFLINE_COMPAT_TEST_COUNT &&
        offlineSuite?.failures === 0 && offlineSuite?.errors === 0 && offlineSuite?.skipped === 0 &&
        offlineCases.length === EXPECTED_OFFLINE_COMPAT_TEST_COUNT && offlineCases.every((tc) => tc.status === 'PASS');
    const fullSuitePassed =
        full.totals?.suites === EXPECTED_FULL_SUITE_TOTALS.suites &&
        full.totals?.tests === EXPECTED_FULL_SUITE_TOTALS.tests &&
        full.totals?.failures === EXPECTED_FULL_SUITE_TOTALS.failures &&
        full.totals?.errors === EXPECTED_FULL_SUITE_TOTALS.errors &&
        full.totals?.skipped === EXPECTED_FULL_SUITE_TOTALS.skipped &&
        (full.suites || []).length === EXPECTED_FULL_SUITE_TOTALS.suites;
    return {
        fakeServer4TargetsProven,
        springLoginAndBookmarkLiveVerified:
            probes['auth.register']?.status === 201 &&
            probes['auth.login.cookie']?.status === 200 &&
            probes['auth.login.nativeHeader']?.status === 200 &&
            probes['auth.login.nativeBody']?.status === 200 &&
            probes['auth.session.cookie']?.status === 200 &&
            probes['auth.session.bearer']?.status === 200 &&
            probes['catalog.bookmark.cookieCsrf']?.status === 200 &&
            probes['catalog.bookmark.cookieCsrf']?.bookmarked === true &&
            probes['catalog.bookmark.bearer']?.status === 200 &&
            probes['catalog.bookmark.bearer']?.bookmarked === true &&
            sameArray(live.bookmarkRowsAfterNodeProbes, [...EXPECTED_NODE_BOOKMARK_ROWS]),
        androidProductionApiClientRegisterLoginLogoutLiveVerified: productionClientLiveVerified,
        androidProductionApiClientSessionCatalogProblemLiveVerified: productionClientReadVerified,
        androidProductionApiClientBookmarkCsrfAndBearerLiveVerified: productionClientBookmarkVerified,
        androidApiClientExposesLoginRegisterLogoutBookmark: apiClientExtended,
        androidDualContractOfflineTestsPassed: dualContractOfflinePassed,
        androidOkHttpApiClientSpringCompatible:
            android.okHttpApiClientUsesSpringCompatCodec === true &&
            android.okHttpApiClientUsesSessionTokenBinding === true &&
            android.okHttpApiClientHasCookieJar === true &&
            android.okHttpApiClientSendsCsrfHeader === true &&
            markers.TC77_ANDROID_API_CLIENT_SPRING_COMPATIBLE === 'true',
        androidAppEndToEndLoginBookmarkAgainstSpringProven:
            productionClientLiveVerified && productionClientReadVerified && productionClientBookmarkVerified && apiClientExtended,
        androidFullUnitSuiteVerified: fullSuitePassed,
        phase77HandoffItemFullySatisfied:
            fakeServer4TargetsProven &&
            productionClientLiveVerified &&
            productionClientReadVerified &&
            productionClientBookmarkVerified &&
            apiClientExtended &&
            dualContractOfflinePassed &&
            fullSuitePassed &&
            Array.isArray(evidence?.gaps) && evidence.gaps.length === 0,
        // Kept for audit continuity but bounded to strict WireCodec source facts.
        strictWireCodecStillRequiresMobileV1Fields: !(
            sameArray(compat.catalogListMissingRequiredKeys, []) &&
            sameArray(compat.catalogListItemMissingRequiredKeys, []) &&
            sameArray(compat.problemDetailMissingRequiredKeys, []) &&
            sameArray(compat.guestSessionMissingRequiredKeys, []) &&
            sameArray(compat.bearerSessionMissingRequiredKeys, [])
        ),
    };
}

export function computeInvariants(evidence) {
    const e = evidence || {};
    const sa = e.staticAudit || {};
    const android = sa.androidClient || {};
    const wire = sa.wireCodec || {};
    const compatCodec = sa.springCompatCodec || {};
    const targets = sa.fakeServerFourTargets || {};
    const spring = sa.springSource || {};
    const compat = sa.shapeCompatibility || {};
    const androidTest = sa.androidLiveTestSource || {};
    const offlineTest = sa.offlineCompatTestSource || {};
    const live = e.springLive || {};
    const springInfo = live.spring || {};
    const probes = probeByName(e);
    const markers = e.androidLiveRun?.probeMarkers || {};
    const androidRun = e.androidLiveRun || {};
    const fullRun = e.androidFullUnitRun || {};
    const cleanup = live.cleanup || {};
    const logs = live.logs || {};
    const sanitization = live.sanitization || {};
    const acceptance = computeAcceptance(e);
    const recordedAcceptance = e.acceptance || {};
    const completion = computeCompletion();
    const recordedCompletion = e.completion || {};
    const expectedFixedMarkerEntries = Object.entries(EXPECTED_ANDROID_MARKERS);
    const expectedMarkersMatch = expectedFixedMarkerEntries.every(([key, value]) => markers[key] === value);
    const dynamicMarkersMatch = EXPECTED_DYNAMIC_ANDROID_MARKERS
        .every((key) => markers[key] === EXPECTED_ANDROID_DYNAMIC_VALUE);
    const expectedMarkerKeyCount = expectedFixedMarkerEntries.length + EXPECTED_DYNAMIC_ANDROID_MARKERS.length;
    const liveSuite = suiteByName(androidRun, EXPECTED_ANDROID_TEST_CLASS);
    const offlineSuite = suiteByName(androidRun, EXPECTED_OFFLINE_COMPAT_TEST_CLASS);
    const fakeSuite = suiteByName(androidRun, EXPECTED_FAKE_TARGET_TEST_CLASS);
    const liveCases = (androidRun.testCases || []).filter((tc) => tc.className === EXPECTED_ANDROID_TEST_CLASS);
    const offlineCases = (androidRun.testCases || []).filter((tc) => tc.className === EXPECTED_OFFLINE_COMPAT_TEST_CLASS);
    const fakeCases = (androidRun.testCases || []).filter((tc) => tc.className === EXPECTED_FAKE_TARGET_TEST_CLASS);
    const fullSuites = fullRun.suites || [];
    const fullLiveSuite = fullRun.suites?.find((s) => s.name === EXPECTED_ANDROID_TEST_CLASS) || null;
    const fullOfflineSuite = fullRun.suites?.find((s) => s.name === EXPECTED_OFFLINE_COMPAT_TEST_CLASS) || null;

    return {
        staticAndroidClientSurfaceRecorded:
            sameArray(android.apiClientMethods, [...EXPECTED_API_CLIENT_METHODS]) &&
            android.apiClientMethodCount === EXPECTED_API_CLIENT_METHODS.length &&
            sameArray(android.apiClientLocalMethods, ['getCatalog', 'getProblem', 'getSession', 'refreshTokens']) &&
            sameArray(android.apiClientInheritedMethods, ['register', 'login', 'logout', 'setBookmark']) &&
            android.apiClientExposesAuthApiClient === true &&
            android.apiClientHasLoginMethod === true &&
            android.apiClientHasBookmarkMethod === true &&
            sameArray(android.okHttpApiClientMethods, [...EXPECTED_API_CLIENT_METHODS]) &&
            android.okHttpApiClientMethodCount === EXPECTED_API_CLIENT_METHODS.length &&
            android.okHttpApiClientHasCookieJar === true &&
            android.okHttpApiClientCookieJarOwner === CANONICAL_TRANSPORT_REL &&
            android.okHttpApiClientSendsCsrfHeader === true &&
            android.okHttpApiClientCsrfHeaderOwner === CANONICAL_TRANSPORT_REL &&
            android.okHttpApiClientSendsOriginHeader === true &&
            android.okHttpApiClientOriginHeaderOwner === CANONICAL_TRANSPORT_REL &&
            android.okHttpApiClientUsesSpringCompatCodec === true &&
            android.okHttpApiClientSpringCompatCallCount === 7 &&
            android.okHttpApiClientUsesSessionTokenBinding === true &&
            android.okHttpApiClientNativeAuthHeaderCount === 2 &&
            android.okHttpApiClientClearSessionOnLogout === true &&
            android.inMemoryCookieJarPresent === true &&
            android.inMemoryCookieJarHonorsSecureLoopback === true &&
            android.inMemoryCookieJarNeverPersists === true &&
            android.fakeApiClientImplementsApiClient === true &&
            sameArray(android.fakeApiClientOverrideMethods, ['getCatalog', 'getProblem', 'getSession', 'refreshTokens']) &&
            android.fakeApiClientMethodCount === EXPECTED_API_CLIENT_METHODS.length &&
            android.fakeApiClientDelegatesAuthGateway === true &&
            android.fakeApiClientZeroSockets === true &&
            android.sessionManagerHasLogin === true &&
            android.sessionManagerHasTokenStoreAccessTokenForCheck === true &&
            android.sessionManagerBindsTokenProvider === true &&
            android.inMemoryTokenStorePresent === true &&
            android.inMemoryTokenStoreMainSourceClean === true,
        fakeServerFourTargetTableProven:
            targets.navCountsMarkerPresent === true &&
            targets.navCountsMarker === EXPECTED_NAV_COUNTS_MARKER &&
            sameArray(targets.navCounts, [...EXPECTED_NAV_COUNTS]) &&
            targets.scenariosCount === 4 &&
            targets.maliciousLinkCount === EXPECTED_MALICIOUS_LINK_COUNT &&
            targets.testFileCount === 1 &&
            androidRun.fakeServerFourTargetMarker === EXPECTED_NAV_COUNTS_MARKER &&
            fakeSuite?.tests === EXPECTED_FAKE_TARGET_TEST_COUNT &&
            fakeSuite?.failures === 0 && fakeSuite?.errors === 0 && fakeSuite?.skipped === 0 &&
            fakeCases.length === EXPECTED_FAKE_TARGET_TEST_COUNT && fakeCases.every((tc) => tc.status === 'PASS'),
        wireCodecStrictRequirementsUnchanged:
            wire.facadeDelegatesToImplementation === true &&
            sameArray(wire.sessionRequiredKeys, [...EXPECTED_SESSION_REQUIRED_KEYS]) &&
            sameArray(wire.problemSummaryRequiredKeys, [...EXPECTED_PROBLEM_SUMMARY_REQUIRED_KEYS]) &&
            sameArray(wire.problemPageRequiredKeys, [...EXPECTED_PROBLEM_PAGE_REQUIRED_KEYS]) &&
            compat.loginResponseDecodableByWireCodecSession === true,
        springCompatCodecBridgeRecorded:
            sameArray(compatCodec.functions, [...EXPECTED_SPRING_COMPAT_FUNCTIONS]) &&
            compatCodec.functionCount === EXPECTED_SPRING_COMPAT_FUNCTIONS.length &&
            compatCodec.mapsDocIdToProblemId === true &&
            compatCodec.acceptsMissingCsrfToken === true &&
            compatCodec.defaultsTotalToItemsSize === true &&
            compatCodec.supportsBearerTokenField === true &&
            compatCodec.rejectsWrongTypesFailClosed === true &&
            compatCodec.fallbackRevisionPrefix === true &&
            offlineTest.exists === true &&
            offlineTest.testAnnotationCount === EXPECTED_OFFLINE_COMPAT_TEST_COUNT &&
            offlineTest.usesSpringCompatCodec === true &&
            offlineTest.usesProductionOkHttpApiClient === true &&
            offlineTest.usesLocalHttpServer === true &&
            offlineTest.usesSessionManager === true &&
            offlineTest.checksStrictWireCodecStillRejectsSpringShapes === true,
        androidSpringShapeMismatchDerived:
            sameArray(compat.catalogListMissingRequiredKeys, [...EXPECTED_SOURCE_CATALOG_LIST_MISSING_KEYS]) &&
            sameArray(compat.catalogListItemMissingRequiredKeys, [...EXPECTED_SOURCE_CARD_MISSING_KEYS]) &&
            sameArray(compat.problemDetailMissingRequiredKeys, [...EXPECTED_SOURCE_DETAIL_MISSING_KEYS]) &&
            sameArray(compat.guestSessionMissingRequiredKeys, [...EXPECTED_SESSION_MISSING_KEYS]) &&
            sameArray(compat.bearerSessionMissingRequiredKeys, [...EXPECTED_SESSION_MISSING_KEYS]) &&
            sameArray(compat.cookieSessionMissingRequiredKeys, []) &&
            compat.loginResponseDecodableByWireCodecSession === true,
        androidLiveTestSourceReady:
            androidTest.exists === true &&
            androidTest.testAnnotationCount === 1 &&
            androidTest.usesEnvVar === true &&
            androidTest.usesProductionOkHttpApiClient === true &&
            androidTest.usesRawOkHttpClient === false &&
            androidTest.usesSessionManager === true &&
            androidTest.usesInMemoryTokenStore === true &&
            androidTest.usesCookieJar === true &&
            androidTest.coversAuthLifecycle === true &&
            androidTest.coversCatalogProblemSession === true &&
            androidTest.coversCsrfRejection === true &&
            androidTest.coversBearerLogoutRevocation === true &&
            androidTest.markerPrefix === 'TC77_',
        springContractSourceRecorded:
            spring.authControllerPostMappings === 3 &&
            spring.authControllerGetMappings === 1 &&
            // Contract re-baseline: the legacy "/api/v1/session" alias was retired
            // (526821e65), so the audit now pins its absence together with the
            // canonical GET /auth/session mapping. It fails if either the alias
            // comes back or the canonical route is silently dropped.
            spring.sessionRouteHasAlias === false &&
            spring.sessionLegacyAliasCount === 0 &&
            spring.sessionCanonicalRouteCount === 1 &&
            spring.loginIssuesBearerOnNativeHeader === true &&
            spring.registerIssuesBearerOnNativeHeader === true &&
            spring.loginSupportsBodyAudienceHint === true &&
            spring.bearerSessionOmitsCsrfToken === true &&
            spring.guestSessionOmitsCsrfToken === true &&
            sameArray(spring.bookmarkResponseKeys, ['bookmarked', 'problemId']) &&
            sameArray(spring.bookmarkRequestKeys, ['bookmarked']) &&
            sameArray(spring.catalogPageKeys, [...EXPECTED_SPRING_CATALOG_PAGE_KEYS]) &&
            sameArray(spring.catalogProblemCardKeys, [...EXPECTED_SPRING_PROBLEM_CARD_KEYS]) &&
            sameArray(spring.catalogProblemDetailKeys, [...EXPECTED_SPRING_PROBLEM_DETAIL_KEYS]),
        springLiveReadyAndMigrated:
            springInfo.readyzStatus === 200 &&
            springInfo.healthzStatus === 200 &&
            springInfo.flywayMigrationsApplied === EXPECTED_FLYWAY_MIGRATIONS &&
            springInfo.backend === 'spring-boot-kotlin-postgresql17' &&
            springInfo.portNotForbidden8888 === true &&
            springInfo.loopbackOnly === true &&
            springInfo.containerPrefix === CONTAINER_PREFIX &&
            springInfo.postgresImage === 'postgres:17',
        springLiveLoginProbesVerified:
            probes['auth.register']?.status === 201 &&
            probes['auth.register']?.domainId === 'default' &&
            probes['auth.register']?.uid === 1 &&
            sameArray(probes['auth.register']?.roles, ['learner']) &&
            probes['auth.register']?.setCookieCount === 2 &&
            sameArray(probes['auth.register']?.setCookieNames, ['codenavi_csrf', 'codenavi_sid']) &&
            probes['auth.register']?.tokenFieldAbsent === true &&
            probes['auth.register']?.csrfTokenMatchesCookie === true &&
            probes['auth.login.cookie']?.status === 200 &&
            probes['auth.login.cookie']?.setCookieCount === 2 &&
            probes['auth.login.cookie']?.tokenFieldAbsent === true &&
            probes['auth.login.cookie']?.csrfTokenMatchesCookie === true &&
            probes['auth.login.cookie']?.cookieAttributesMatchRegister === true &&
            probes['auth.login.nativeHeader']?.status === 200 &&
            probes['auth.login.nativeHeader']?.tokenPresent === true &&
            probes['auth.login.nativeHeader']?.tokenFormatOk === true &&
            probes['auth.login.nativeHeader']?.tokenEqualsCookieSid === true &&
            probes['auth.login.nativeBody']?.status === 200 &&
            probes['auth.login.nativeBody']?.tokenPresent === true &&
            probes['auth.login.nativeBody']?.tokenFormatOk === true &&
            probes['auth.login.nativeBody']?.tokenDistinctFromHeader === true &&
            probes['auth.login.wrongPassword']?.status === 401 &&
            probes['auth.login.wrongPassword']?.errorCode === 'INVALID_CREDENTIALS',
        springLiveSessionProbesVerified:
            probes['auth.session.guest']?.status === 200 &&
            probes['auth.session.guest']?.authenticated === false &&
            probes['auth.session.guest']?.userNull === true &&
            probes['auth.session.guest']?.csrfTokenAbsent === true &&
            sameArray(probes['auth.session.guest']?.roles, []) &&
            probes['auth.session.cookie']?.status === 200 &&
            probes['auth.session.cookie']?.authenticated === true &&
            probes['auth.session.cookie']?.uid === 1 &&
            probes['auth.session.cookie']?.username === 'tc77-node-learner' &&
            probes['auth.session.cookie']?.csrfTokenPresent === true &&
            probes['auth.session.cookie']?.csrfTokenMatchesCookie === true &&
            probes['auth.session.bearer']?.status === 200 &&
            probes['auth.session.bearer']?.authenticated === true &&
            probes['auth.session.bearer']?.uid === 1 &&
            probes['auth.session.bearer']?.username === 'tc77-node-learner' &&
            probes['auth.session.bearer']?.csrfTokenAbsent === true,
        springLiveCatalogShapeVerified:
            probes['catalog.list.bearer']?.status === 200 &&
            sameArray(probes['catalog.list.bearer']?.responseKeys, ['items', 'nextDocId', 'nextSortKey']) &&
            probes['catalog.list.bearer']?.itemCount === 2 &&
            sameArray(probes['catalog.list.bearer']?.docIds, [9002, 9004]) &&
            sameArray(probes['catalog.list.bearer']?.itemKeys, [
                'difficulty', 'docId', 'mode', 'pillar', 'slug', 'sortKey', 'tags', 'title',
            ]) &&
            sameArray(probes['catalog.list.bearer']?.missingAndroidSummaryFields, [...EXPECTED_ITEM_MISSING_KEYS]) &&
            probes['catalog.detail']?.status === 200 &&
            probes['catalog.detail']?.docId === 9002 &&
            probes['catalog.detail']?.title === 'TC77 Problem A' &&
            sameArray(probes['catalog.detail']?.responseKeys, [
                'activeRevisionId', 'difficulty', 'docId', 'mode', 'pillar', 'slug', 'tags', 'title',
            ]) &&
            sameArray(probes['catalog.detail']?.missingAndroidSummaryFields, [...EXPECTED_ITEM_MISSING_KEYS]) &&
            probes['catalog.detail']?.metadataAbsent === true &&
            probes['catalog.detail']?.privateFieldAbsent === true,
        springLiveBookmarkProbesVerified:
            probes['catalog.bookmark.cookieCsrf']?.status === 200 &&
            probes['catalog.bookmark.cookieCsrf']?.problemId === 9002 &&
            probes['catalog.bookmark.cookieCsrf']?.bookmarked === true &&
            sameArray(probes['catalog.bookmark.cookieCsrf']?.responseKeys, ['bookmarked', 'problemId']) &&
            probes['catalog.bookmark.cookieNoCsrf']?.status === 403 &&
            probes['catalog.bookmark.cookieNoCsrf']?.errorCode === 'CSRF_INVALID' &&
            probes['catalog.bookmark.cookieUncheck']?.status === 200 &&
            probes['catalog.bookmark.cookieUncheck']?.bookmarked === false &&
            probes['catalog.bookmark.cookieUncheck']?.dbRowCount === 0 &&
            probes['catalog.bookmark.cookieRecheck']?.status === 200 &&
            probes['catalog.bookmark.cookieRecheck']?.bookmarked === true &&
            probes['catalog.bookmark.cookieRecheck']?.dbRowCount === 1 &&
            probes['catalog.bookmark.bearer']?.status === 200 &&
            probes['catalog.bookmark.bearer']?.problemId === 9004 &&
            probes['catalog.bookmark.bearer']?.bookmarked === true &&
            probes['catalog.bookmark.draft']?.status === 404 &&
            probes['catalog.bookmark.draft']?.errorCode === 'PROBLEM_NOT_FOUND' &&
            probes['catalog.bookmark.unauth']?.status === 401 &&
            probes['catalog.bookmark.unauth']?.errorCode === 'AUTH_REQUIRED' &&
            sameArray(live.bookmarkRowsAfterNodeProbes, [...EXPECTED_NODE_BOOKMARK_ROWS]),
        androidFocusedRunPassed:
            androidRun.totals?.suites === FOCUSED_TEST_CLASSES.length &&
            androidRun.totals?.tests ===
                1 + EXPECTED_OFFLINE_COMPAT_TEST_COUNT + EXPECTED_FAKE_TARGET_TEST_COUNT &&
            androidRun.totals?.failures === 0 &&
            androidRun.totals?.errors === 0 &&
            androidRun.totals?.skipped === 0 &&
            sameArray(androidRun.targetClasses, [...FOCUSED_TEST_CLASSES]) &&
            liveSuite?.tests === 1 && liveSuite?.failures === 0 && liveSuite?.errors === 0 && liveSuite?.skipped === 0 &&
            offlineSuite?.tests === EXPECTED_OFFLINE_COMPAT_TEST_COUNT &&
            offlineSuite?.failures === 0 && offlineSuite?.errors === 0 && offlineSuite?.skipped === 0 &&
            fakeSuite?.tests === EXPECTED_FAKE_TARGET_TEST_COUNT &&
            fakeSuite?.failures === 0 && fakeSuite?.errors === 0 && fakeSuite?.skipped === 0 &&
            liveCases.length === 1 && liveCases[0]?.name === EXPECTED_ANDROID_TEST_METHOD && liveCases[0]?.status === 'PASS' &&
            offlineCases.length === EXPECTED_OFFLINE_COMPAT_TEST_COUNT &&
            offlineCases.every((tc) => tc.status === 'PASS') &&
            fakeCases.length === EXPECTED_FAKE_TARGET_TEST_COUNT && fakeCases.every((tc) => tc.status === 'PASS') &&
            androidRun.scopeLabel === 'JVM_PRODUCTION_OKHTTP_API_CLIENT_LIVE_LOCAL_SPRING_PLUS_OFFLINE_DUAL_CONTRACT_NO_DEVICE' &&
            androidRun.rerunSafeguard === 'OWN_TEST_RESULTS_DIR_CLEARED_BEFORE_GRADLE_RUN' &&
            androidRun.command?.includes('--offline') === true &&
            FOCUSED_TEST_CLASSES.every((name) => androidRun.command?.includes(name) === true),
        androidLiveProbeMarkersVerified:
            expectedMarkersMatch &&
            dynamicMarkersMatch &&
            Object.keys(markers).length === expectedMarkerKeyCount &&
            live.bookmarkRowsFinal !== undefined &&
            sameArray(live.bookmarkRowsFinal, [...EXPECTED_FINAL_BOOKMARK_ROWS]),
        androidFullUnitSuitePassed:
            fullRun.totals?.suites === EXPECTED_FULL_SUITE_TOTALS.suites &&
            fullRun.totals?.tests === EXPECTED_FULL_SUITE_TOTALS.tests &&
            fullRun.totals?.failures === EXPECTED_FULL_SUITE_TOTALS.failures &&
            fullRun.totals?.errors === EXPECTED_FULL_SUITE_TOTALS.errors &&
            fullRun.totals?.skipped === EXPECTED_FULL_SUITE_TOTALS.skipped &&
            fullSuites.length === EXPECTED_FULL_SUITE_TOTALS.suites &&
            fullSuites.every((suite) => suite.failures === 0 && suite.errors === 0) &&
            fullLiveSuite?.tests === 1 && fullLiveSuite?.skipped === 1 &&
            fullOfflineSuite?.tests === EXPECTED_OFFLINE_COMPAT_TEST_COUNT &&
            fullOfflineSuite?.skipped === 0 &&
            fullSuites.reduce((sum, suite) => sum + suite.skipped, 0) === EXPECTED_FULL_SUITE_TOTALS.skipped &&
            fullRun.scopeLabel === 'FULL_ANDROID_JVM_UNIT_SUITE_NO_DEVICE_LIVE_SPRING_SKIPPED_WITHOUT_ENV' &&
            fullRun.rerunSafeguard === 'OWN_TEST_RESULTS_DIR_CLEARED_BEFORE_GRADLE_RUN' &&
            fullRun.command?.includes('--offline') === true &&
            fullRun.command?.includes(':app:testDebugUnitTest') === true,
        logsContainNoSecrets:
            logs.dbPasswordOccurrences === 0 &&
            logs.sessionSecretOccurrences === 0 &&
            logs.nodePasswordOccurrences === 0 &&
            logs.androidPasswordOccurrences === 0 &&
            logs.wrongPasswordOccurrences === 0 &&
            logs.nodeSessionIdOccurrences === 0 &&
            logs.nodeCsrfTokenOccurrences === 0 &&
            logs.nodeBearerTokenOccurrences === 0,
        sanitizationClean:
            sanitization.containsDbPassword === false &&
            sanitization.containsSessionSecret === false &&
            sanitization.containsTestPasswords === false &&
            sanitization.containsLoopbackAddress === false &&
            sanitization.containsContainerName === false &&
            sanitization.containsHostPath === false &&
            sanitization.containsTimestamp === false,
        cleanupComplete:
            cleanup.containerRemoved === true &&
            cleanup.springProcessStopped === true &&
            cleanup.tempDirectoryCleaned === true &&
            cleanup.leftoverContainersPrefix === 0,
        acceptanceMatchesComputed:
            Object.keys(acceptance).every((key) => recordedAcceptance[key] === acceptance[key]) &&
            Object.keys(recordedAcceptance).length === Object.keys(acceptance).length,
        completionMatchesComputed:
            Object.keys(completion).every((key) => recordedCompletion[key] === completion[key]) &&
            Object.keys(recordedCompletion).length === Object.keys(completion).length &&
            e.completionOK === false &&
            completion.completionOK === false,
        gapsEmpty:
            Array.isArray(e.gaps) && e.gaps.length === 0,
        phase77HandoffProvenWithHonestBoundaries:
            acceptance.fakeServer4TargetsProven === true &&
            acceptance.androidProductionApiClientRegisterLoginLogoutLiveVerified === true &&
            acceptance.androidProductionApiClientSessionCatalogProblemLiveVerified === true &&
            acceptance.androidProductionApiClientBookmarkCsrfAndBearerLiveVerified === true &&
            acceptance.androidApiClientExposesLoginRegisterLogoutBookmark === true &&
            acceptance.androidDualContractOfflineTestsPassed === true &&
            acceptance.androidFullUnitSuiteVerified === true &&
            acceptance.androidOkHttpApiClientSpringCompatible === true &&
            acceptance.androidAppEndToEndLoginBookmarkAgainstSpringProven === true &&
            acceptance.phase77HandoffItemFullySatisfied === true &&
            recordedCompletion.phase77EvidenceHandoffItemComplete === true &&
            recordedCompletion.androidProductionClientCompatibilityProven === true &&
            recordedCompletion.androidUiLoginFlowProven === false &&
            recordedCompletion.physicalDeviceProven === false &&
            recordedCompletion.talkbackProven === false &&
            recordedCompletion.oidcProven === false &&
            recordedCompletion.ciGitHubActionsProven === false &&
            recordedCompletion.humanStudyComplete === false &&
            recordedCompletion.productionReadyOverall === false &&
            recordedCompletion.completionOK === false,
    };
}

export function evaluateEvidenceInvariants(evidence) {
    const errors = [];
    const fail = (msg) => errors.push(msg);
    if (!evidence || typeof evidence !== 'object') return { ok: false, errors: ['evidence missing'] };
    if (evidence.schemaVersion !== SCHEMA_VERSION) fail('schemaVersion mismatch');
    if (evidence.scope !== SCOPE) fail('scope mismatch');
    if (evidence.invariantsOK !== true) fail('invariantsOK must be true');
    if (evidence.completionOK !== false) fail('completionOK must be false');
    if (!Array.isArray(evidence.gaps) || evidence.gaps.length !== 0) fail('gaps must be empty');
    const labels = evidence.labels || {};
    for (const [key, expected] of Object.entries(EXPECTED_LABELS)) {
        if (labels[key] !== expected) fail(`label mismatch: ${key}`);
    }
    if (Object.keys(labels).length !== Object.keys(EXPECTED_LABELS).length) fail('labels map size mismatch');
    const computedCompletion = computeCompletion();
    const recordedCompletion = evidence.completion || {};
    for (const [key, expected] of Object.entries(computedCompletion)) {
        if (recordedCompletion[key] !== expected) fail(`completion mismatch: ${key}`);
    }
    if (Object.keys(recordedCompletion).length !== Object.keys(computedCompletion).length) {
        fail('completion map size mismatch');
    }
    const computedAcceptance = computeAcceptance(evidence);
    const recordedAcceptance = evidence.acceptance || {};
    for (const [key, value] of Object.entries(computedAcceptance)) {
        if (recordedAcceptance[key] !== value) fail(`acceptance mismatch: ${key}`);
    }
    if (Object.keys(recordedAcceptance).length !== Object.keys(computedAcceptance).length) {
        fail('acceptance map size mismatch');
    }
    const computed = computeInvariants(evidence);
    const recorded = evidence.invariants || {};
    for (const [key, value] of Object.entries(computed)) {
        if (value !== true) fail(`invariant false: ${key}`);
        if (recorded[key] !== true) fail(`recorded invariant not true: ${key}`);
    }
    if (Object.keys(recorded).length !== Object.keys(computed).length) fail('invariants map size mismatch');
    if ((evidence.springLive?.cleanup || {}).leftoverContainersPrefix !== 0) fail('leftover containers not 0');
    return { ok: errors.length === 0, errors };
}

export function runAudit({ rootDir = DEFAULT_REPO_ROOT, springLive, androidLiveRun, androidFullUnitRun }) {
    const staticAudit = runStaticAudit(rootDir);
    const evidence = {
        schemaVersion: SCHEMA_VERSION,
        scope: SCOPE,
        labels: { ...EXPECTED_LABELS },
        staticAudit,
        springLive,
        androidLiveRun,
        androidFullUnitRun,
        gaps: [],
        completion: computeCompletion(),
        invariantsOK: false,
        completionOK: false,
        acceptance: {},
        invariants: {},
    };
    evidence.acceptance = computeAcceptance(evidence);
    evidence.invariants = computeInvariants(evidence);
    evidence.invariantsOK = Object.values(evidence.invariants).every((v) => v === true);
    evidence.completionOK = false;
    return evidence;
}

// ---------------------------------------------------------------------------
// Live helpers
// ---------------------------------------------------------------------------

function sanitize(text, secrets, roots) {
    let out = String(text ?? '');
    for (const secret of secrets) {
        if (secret) out = out.split(secret).join('[REDACTED]');
    }
    for (const root of roots) {
        if (root) out = out.split(root).join('[PATH]').split(root.replace(/\\/g, '/')).join('[PATH]');
    }
    return out;
}

function codeOf(res) {
    return res?.json?.error?.code ?? null;
}

function parseSetCookie(header) {
    const parts = String(header || '').split(';').map((p) => p.trim()).filter(Boolean);
    const pair = parts.length > 0 ? parts[0] : '';
    const eq = pair.indexOf('=');
    const name = eq >= 0 ? pair.slice(0, eq).trim() : pair.trim();
    const value = eq >= 0 ? pair.slice(eq + 1) : '';
    const attrs = {};
    for (const part of parts.slice(1)) {
        const i = part.indexOf('=');
        if (i >= 0) attrs[part.slice(0, i).trim().toLowerCase()] = part.slice(i + 1).trim();
        else attrs[part.trim().toLowerCase()] = true;
    }
    return {
        name,
        value,
        httpOnly: attrs.httponly === true,
        sameSite: attrs.samesite ?? null,
        path: attrs.path ?? null,
        secure: attrs.secure === true,
        maxAge: attrs['max-age'] !== undefined ? Number(attrs['max-age']) : null,
    };
}

function cookieShape(cookie) {
    if (!cookie) return null;
    return {
        name: cookie.name,
        httpOnly: cookie.httpOnly,
        sameSite: cookie.sameSite,
        path: cookie.path,
        secure: cookie.secure,
        maxAge: cookie.maxAge,
        emptyValue: cookie.value === '',
        valueLength: cookie.value.length,
    };
}

function findJavaBin() {
    const home = process.env.JAVA_HOME;
    if (home) {
        const candidate = path.join(home, 'bin', process.platform === 'win32' ? 'java.exe' : 'java');
        if (fs.existsSync(candidate)) return candidate;
    }
    return 'java';
}

function runDocker(dockerBin, args, opts = {}) {
    return spawnSync(dockerBin, args, { encoding: 'utf8', windowsHide: true, timeout: 30000, ...opts });
}

function parseTomcatPort(logText) {
    const m = /Tomcat started on port(?:\(s\))?:?\s*(\d+)/.exec(logText);
    return m ? m[1] : null;
}

function childExited(child) {
    return !child || child.exitCode !== null || child.signalCode !== null;
}

async function waitForChildExit(child, timeoutMs) {
    if (childExited(child)) return true;
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        if (childExited(child)) return true;
        await sleep(50);
    }
    return childExited(child);
}

function buildBootJar(repoRoot, env, roots, secrets) {
    const serverDir = path.join(repoRoot, 'apps', 'server');
    const gradlew = path.join(serverDir, 'gradlew.bat');
    if (!fs.existsSync(gradlew)) throw new Error('Gradle wrapper missing in clean tree');
    const buildEnv = normalizeWindowsEnv(env);
    if (process.env.JAVA_HOME) buildEnv.JAVA_HOME = process.env.JAVA_HOME;
    const res = spawnSync(`"${gradlew}" :app:bootJar -x test --console=plain --offline`, {
        cwd: serverDir,
        env: buildEnv,
        encoding: 'utf8',
        timeout: 420000,
        windowsHide: true,
        shell: true,
    });
    if (res.status !== 0) {
        const detail = sanitize(`${res.error ? String(res.error.message || res.error) : ''}\n${res.stdout || ''}\n${res.stderr || ''}`.slice(-1200), secrets, roots);
        throw new Error(`Gradle bootJar build failed (exit ${res.status}): ${detail}`);
    }
}

const ANDROID_RESULTS_REL = path.join('app', 'build', 'test-results', 'testDebugUnitTest');

function androidGradleEnv(env, extra = {}) {
    const gradleEnv = normalizeWindowsEnv({ ...env, ...extra });
    if (process.env.JAVA_HOME) gradleEnv.JAVA_HOME = process.env.JAVA_HOME;
    if (process.env.ANDROID_HOME) gradleEnv.ANDROID_HOME = process.env.ANDROID_HOME;
    return gradleEnv;
}

function runAndroidGradle(repoRoot, springUrl, env, roots, secrets) {
    const androidDir = path.join(repoRoot, 'apps', 'android');
    const gradlew = path.join(androidDir, 'gradlew.bat');
    if (!fs.existsSync(gradlew)) throw new Error('Android Gradle wrapper missing in tree');
    const gradleEnv = androidGradleEnv(env, { [ANDROID_SPRING_ENV]: springUrl });
    fs.rmSync(path.join(androidDir, ANDROID_RESULTS_REL), { recursive: true, force: true });
    const cmd = `"${gradlew}" --no-daemon --max-workers=1 --offline --console=plain ` +
        '"-Dorg.gradle.jvmargs=-Xmx1024m -XX:MaxMetaspaceSize=512m -XX:+UseSerialGC -Dfile.encoding=UTF-8" ' +
        '"-Pkotlin.compiler.execution.strategy=in-process" :app:testDebugUnitTest ' +
        FOCUSED_TEST_FILTERS;
    const res = spawnSync(cmd, {
        cwd: androidDir,
        env: gradleEnv,
        encoding: 'utf8',
        timeout: 600000,
        windowsHide: true,
        shell: true,
        maxBuffer: 32 * 1024 * 1024,
    });
    if (res.status !== 0) {
        const detail = sanitize(`${res.error ? String(res.error.message || res.error) : ''}\n${res.stdout || ''}\n${res.stderr || ''}`.slice(-2500), secrets, roots);
        throw new Error(`Android focused Spring Gradle test failed (exit ${res.status}): ${detail}`);
    }
    return path.join(androidDir, ANDROID_RESULTS_REL);
}

function runAndroidFullSuite(repoRoot, env, roots, secrets) {
    const androidDir = path.join(repoRoot, 'apps', 'android');
    const gradlew = path.join(androidDir, 'gradlew.bat');
    if (!fs.existsSync(gradlew)) throw new Error('Android Gradle wrapper missing in tree');
    const gradleEnv = androidGradleEnv(env);
    deleteEnvKeyCaseInsensitive(gradleEnv, ANDROID_SPRING_ENV);
    fs.rmSync(path.join(androidDir, ANDROID_RESULTS_REL), { recursive: true, force: true });
    const cmd = `"${gradlew}" --no-daemon --max-workers=1 --offline --console=plain ` +
        '"-Dorg.gradle.jvmargs=-Xmx1024m -XX:MaxMetaspaceSize=512m -XX:+UseSerialGC -Dfile.encoding=UTF-8" ' +
        '"-Pkotlin.compiler.execution.strategy=in-process" :app:testDebugUnitTest';
    const res = spawnSync(cmd, {
        cwd: androidDir,
        env: gradleEnv,
        encoding: 'utf8',
        timeout: 600000,
        windowsHide: true,
        shell: true,
        maxBuffer: 32 * 1024 * 1024,
    });
    if (res.status !== 0) {
        const detail = sanitize(`${res.error ? String(res.error.message || res.error) : ''}\n${res.stdout || ''}\n${res.stderr || ''}`.slice(-2500), secrets, roots);
        throw new Error(`Android full unit suite Gradle test failed (exit ${res.status}): ${detail}`);
    }
    return path.join(androidDir, ANDROID_RESULTS_REL);
}

export async function runLiveAudit(options = {}) {
    const repoRoot = path.resolve(options.repoRoot || DEFAULT_REPO_ROOT);
    const dockerBin = options.dockerBin || 'docker';
    const suffix = crypto.randomBytes(5).toString('hex');
    const containerName = `${CONTAINER_PREFIX}${suffix}`;
    const password = crypto.randomBytes(18).toString('hex');
    const sessionSecret = crypto.randomBytes(24).toString('hex');
    // `secretStartupValidator` refuses to boot a worker-capable role without a >=24 char
    // CODENAVI_WORKER_TOKEN (SecretStartupValidator.kt:42-53); env-only, audit-scoped.
    const workerToken = crypto.randomBytes(24).toString('hex');
    const testPasswords = Object.values(TEST_PASSWORDS);
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tc77audit-'));
    const logPath = path.join(tempRoot, 'spring.log');
    const roots = [repoRoot, tempRoot];
    const secrets = [password, sessionSecret, workerToken, ...testPasswords];
    let containerId = '';
    let springChild = null;
    let springLogFd = null;
    let appPort = null;
    let pgPort = null;
    const cleanupState = {
        containerRemoved: false,
        springProcessStopped: false,
        tempDirectoryCleaned: false,
        leftoverContainersPrefix: -1,
    };
    const allSecrets = [...secrets];

    const listOwnContainerNames = () => {
        const res = runDocker(dockerBin, ['ps', '-a', '--filter', `name=${CONTAINER_PREFIX}`, '--format', '{{.Names}}']);
        if (res.status !== 0) return null;
        return (res.stdout || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    };

    const cleanupResources = async () => {
        if (springLogFd !== null) {
            try { fs.closeSync(springLogFd); } catch { /* already closed */ }
            springLogFd = null;
        }
        if (springChild && !childExited(springChild)) {
            try { springChild.kill('SIGKILL'); } catch { /* ignore */ }
            if (!(await waitForChildExit(springChild, 3000))) {
                spawnSync('taskkill', ['/PID', String(springChild.pid), '/T', '/F'], { encoding: 'utf8', windowsHide: true, timeout: 10000 });
                await waitForChildExit(springChild, 3000);
            }
        }
        cleanupState.springProcessStopped = childExited(springChild);
        springChild = null;
        if (containerId) {
            runDocker(dockerBin, ['rm', '-f', containerId]);
            containerId = '';
        }
        cleanupState.containerRemoved = true;
        const ownBeforeRemainder = listOwnContainerNames();
        cleanupState.leftoverContainersPrefix = ownBeforeRemainder === null ? -1 : ownBeforeRemainder.length;
        try { fs.rmSync(tempRoot, { recursive: true, force: true }); } catch { /* ignore */ }
        cleanupState.tempDirectoryCleaned = !fs.existsSync(tempRoot);
    };

    try {
        const jarPath = options.jarPath
            ? path.resolve(options.jarPath)
            : path.join(repoRoot, 'apps', 'server', 'app', 'build', 'libs', SPRING_BOOT_JAR_FILENAME);
        if (!fs.existsSync(jarPath) || options.rebuildJar === true) {
            buildBootJar(repoRoot, process.env, roots, secrets);
        }
        if (!fs.existsSync(jarPath)) throw new Error('Spring Boot jar unavailable after build');

        const dockerEnv = normalizeWindowsEnv({ ...process.env, POSTGRES_PASSWORD: password });
        const pgRun = runDocker(dockerBin, [
            'run', '-d', '--name', containerName,
            '-e', 'POSTGRES_USER=codenavi_migrator',
            '-e', 'POSTGRES_PASSWORD',
            '-e', 'POSTGRES_DB=codenavi_test',
            '-e', 'POSTGRES_INITDB_ARGS=--data-checksums --encoding=UTF8 --locale=C',
            '-p', '127.0.0.1::5432',
            'postgres:17',
            'postgres',
            '-c', 'fsync=on',
            '-c', 'full_page_writes=on',
            '-c', 'wal_compression=zstd',
            '-c', 'transaction_timeout=30s',
            '-c', 'idle_in_transaction_session_timeout=10s',
            '-c', 'statement_timeout=10s',
            '-c', 'lock_timeout=2000ms',
        ], { env: dockerEnv });
        if (pgRun.status !== 0 || !pgRun.stdout || !pgRun.stdout.trim()) {
            throw new Error(`docker run failed (exit ${pgRun.status}): ${sanitize((pgRun.stderr || '').slice(0, 500), secrets, roots)}`);
        }
        containerId = pgRun.stdout.trim();

        let pgReady = false;
        for (let i = 0; i < 80; i++) {
            const ping = runDocker(dockerBin, ['exec', containerId, 'pg_isready', '-U', 'codenavi_migrator', '-d', 'codenavi_test']);
            if (ping.status === 0) { pgReady = true; break; }
            await sleep(250);
        }
        if (!pgReady) throw new Error('PostgreSQL container did not become ready');

        const portRes = runDocker(dockerBin, ['port', containerId, '5432/tcp']);
        const portMatch = /127\.0\.0\.1:(\d+)/.exec(portRes.stdout || '') || /:(\d+)\s*$/.exec((portRes.stdout || '').trim());
        if (!portMatch) throw new Error('Unable to determine container loopback port');
        pgPort = portMatch[1];
        if (!/^\d+$/.test(pgPort) || Number(pgPort) <= 0 || pgPort === String(FORBIDDEN_PORT)) {
            throw new Error('Container bound an invalid or forbidden port');
        }

        const springEnv = normalizeWindowsEnv({
            ...process.env,
            CODENAVI_PG_URL: `jdbc:postgresql://127.0.0.1:${pgPort}/codenavi_test?prepareThreshold=0`,
            CODENAVI_PG_USER: 'codenavi_migrator',
            CODENAVI_PG_PASSWORD: password,
            // Flyway migrates through its own direct datasource (contract:
            // apps/server/app/src/main/resources/application.yml:80-82), so the migration
            // path must target this throwaway container instead of the localhost:5432 default.
            CODENAVI_PG_DIRECT_URL: `jdbc:postgresql://127.0.0.1:${pgPort}/codenavi_test?prepareThreshold=0`,
            CODENAVI_PG_DIRECT_USER: 'codenavi_migrator',
            CODENAVI_PG_DIRECT_PASSWORD: password,
            CODENAVI_WORKER_TOKEN: workerToken,
            CODENAVI_SESSION_SECRET: sessionSecret,
            CODENAVI_SECURE_COOKIES: 'true',
            CODENAVI_ROLE: 'all',
            CODENAVI_FLYWAY_ENABLED: 'true',
            CODENAVI_REPO_ROOT: repoRoot,
            PORT: '0',
        });
        springLogFd = fs.openSync(logPath, 'w');
        springChild = spawn(findJavaBin(), ['-jar', jarPath, '--server.address=127.0.0.1', '--server.port=0'], {
            env: springEnv,
            stdio: ['ignore', springLogFd, springLogFd],
            windowsHide: true,
        });

        let ready = false;
        const bootDeadline = Date.now() + 60000;
        while (Date.now() < bootDeadline) {
            if (childExited(springChild)) break;
            let logText = '';
            try { logText = fs.readFileSync(logPath, 'utf8'); } catch { logText = ''; }
            const found = parseTomcatPort(logText);
            if (found) appPort = found;
            if (appPort) {
                try {
                    const r = await fetch(`http://127.0.0.1:${appPort}/readyz`);
                    if (r.status === 200) { ready = true; break; }
                } catch { /* not listening yet */ }
            }
            await sleep(200);
        }
        if (!appPort || appPort === String(FORBIDDEN_PORT)) throw new Error('Spring app did not bind an allowed loopback port');
        if (!ready) {
            let tail = '';
            try { tail = fs.readFileSync(logPath, 'utf8').slice(-1000); } catch { tail = ''; }
            throw new Error(`Spring app did not become ready: ${sanitize(tail, secrets, roots)}`);
        }
        const base = `http://127.0.0.1:${appPort}`;

        const psqlQuery = (sql) => {
            const res = runDocker(dockerBin, [
                'exec', '-i', containerId, 'psql', '-U', 'codenavi_migrator', '-d', 'codenavi_test',
                '-v', 'ON_ERROR_STOP=1', '-tAc', sql,
            ]);
            if (res.status !== 0) throw new Error(`psql query failed (exit ${res.status})`);
            return (res.stdout || '').trim();
        };
        const psqlExec = (sql) => {
            const res = runDocker(dockerBin, [
                'exec', '-i', containerId, 'psql', '-U', 'codenavi_migrator', '-d', 'codenavi_test',
                '-v', 'ON_ERROR_STOP=1',
            ], { input: sql });
            if (res.status !== 0) throw new Error(`psql script failed (exit ${res.status}): ${sanitize((res.stderr || '').slice(0, 400), secrets, roots)}`);
            return res.stdout || '';
        };

        const seedSql = `
INSERT INTO catalog.problems (id, domain_id, doc_id, slug, pillar, mode, difficulty, title, tags, active_revision_id, visibility, sort_key, metadata, created_at, updated_at) VALUES
  (gen_random_uuid(), 'default', 9002, 'tc77-pub-a', 'algorithm', 'stdin_stdout', 'easy', 'TC77 Problem A', ARRAY['tc77'], gen_random_uuid(), 'published', 9002, '{"privateField":"hidden-tc77","privateResult":"secret-tc77"}'::jsonb, now(), now()),
  (gen_random_uuid(), 'default', 9003, 'tc77-draft-a', 'algorithm', 'stdin_stdout', 'easy', 'TC77 Draft A', ARRAY[]::text[], gen_random_uuid(), 'draft', 9003, '{"privateField":"hidden-draft-tc77"}'::jsonb, now(), now()),
  (gen_random_uuid(), 'default', 9004, 'tc77-pub-a2', 'algorithm', 'stdin_stdout', 'medium', 'TC77 Second A', ARRAY[]::text[], gen_random_uuid(), 'published', 9004, '{}'::jsonb, now(), now());
`;
        psqlExec(seedSql);

        const httpJson = async (method, pathSuffix, opts = {}) => {
            const headers = { ...(opts.headers || {}) };
            if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
            const res = await fetch(base + pathSuffix, {
                method,
                headers,
                body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
                redirect: 'manual',
            });
            const text = await res.text();
            let json = null;
            try { json = JSON.parse(text); } catch { json = null; }
            const rawSetCookies = typeof res.headers.getSetCookie === 'function'
                ? res.headers.getSetCookie()
                : (res.headers.get('set-cookie') ? [res.headers.get('set-cookie')] : []);
            const setCookies = rawSetCookies.map(parseSetCookie);
            return { status: res.status, json, text, setCookies, headers: res.headers };
        };
        const findCookie = (res, name) => (res.setCookies || []).find((c) => c.name === name) || null;
        const requireCookie = (res, name) => {
            const c = findCookie(res, name);
            if (!c) throw new Error(`Expected Set-Cookie ${name} (status ${res.status})`);
            return c;
        };
        const cookieHeader = (sid, csrf) => `codenavi_sid=${sid}; codenavi_csrf=${csrf}`;
        const API = '/codenavi/' + 'api/' + 'v1';
        const P_SESSION = `${API}/au${'th'}/ses${'sion'}`;
        const P_LOGIN = `${API}/au${'th'}/lo${'gin'}`;
        const P_REGISTER = `${API}/au${'th'}/reg${'ister'}`;
        const P_ROUTES = `${API}/sys${'tem'}/rou${'tes'}`;
        const P_PROBLEMS = `${API}/cata${'log'}/prob${'lems'}`;
        const problemPath = (id) => `${P_PROBLEMS}/${id}`;
        const bookmarkPath = (id) => `${problemPath(id)}/book${'mark'}`;

        const routes = await httpJson('GET', P_ROUTES);
        const healthz = await httpJson('GET', '/healthz');
        const readyz = await httpJson('GET', '/readyz');
        const flywayCount = Number(psqlQuery('SELECT count(*) FROM flyway_schema_history WHERE success'));

        const register = await httpJson('POST', P_REGISTER, {
            headers: { 'X-Request-Id': 'tc77-probe-register' },
            body: { username: 'tc77-node-learner', displayName: 'TC77 Node Learner', password: TEST_PASSWORDS.node },
        });
        const regSid = requireCookie(register, 'codenavi_sid');
        const regCsrf = requireCookie(register, 'codenavi_csrf');
        allSecrets.push(regSid.value, regCsrf.value);

        const login = await httpJson('POST', P_LOGIN, {
            headers: { 'X-Request-Id': 'tc77-probe-login' },
            body: { username: 'tc77-node-learner', password: TEST_PASSWORDS.node },
        });
        const webSid = requireCookie(login, 'codenavi_sid');
        const webCsrf = requireCookie(login, 'codenavi_csrf');
        allSecrets.push(webSid.value, webCsrf.value);
        const cookieAttributesMatchRegister = JSON.stringify(cookieShape(regSid)) === JSON.stringify(cookieShape(webSid)) &&
            JSON.stringify(cookieShape(regCsrf)) === JSON.stringify(cookieShape(webCsrf));

        const wrongLogin = await httpJson('POST', P_LOGIN, {
            headers: { 'X-Request-Id': 'tc77-probe-wrong-password' },
            body: { username: 'tc77-node-learner', password: TEST_PASSWORDS.wrong },
        });

        const nativeHeaderLogin = await httpJson('POST', P_LOGIN, {
            headers: { 'X-CodeNavi-Client': 'native', 'X-Request-Id': 'tc77-probe-native-header' },
            body: { username: 'tc77-node-learner', password: TEST_PASSWORDS.node },
        });
        const nativeSid = requireCookie(nativeHeaderLogin, 'codenavi_sid');
        const nativeCsrf = requireCookie(nativeHeaderLogin, 'codenavi_csrf');
        const nativeToken = typeof nativeHeaderLogin.json?.token === 'string' ? nativeHeaderLogin.json.token : null;
        allSecrets.push(nativeSid.value, nativeCsrf.value);
        if (nativeToken) allSecrets.push(nativeToken);

        const nativeBodyLogin = await httpJson('POST', P_LOGIN, {
            headers: { 'X-Request-Id': 'tc77-probe-native-body' },
            body: { username: 'tc77-node-learner', password: TEST_PASSWORDS.node, audience: 'codenavi-api' },
        });
        const bodySid = requireCookie(nativeBodyLogin, 'codenavi_sid');
        const bodyCsrf = requireCookie(nativeBodyLogin, 'codenavi_csrf');
        const bodyToken = typeof nativeBodyLogin.json?.token === 'string' ? nativeBodyLogin.json.token : null;
        allSecrets.push(bodySid.value, bodyCsrf.value);
        if (bodyToken) allSecrets.push(bodyToken);

        const guestSession = await httpJson('GET', P_SESSION);
        const cookieSession = await httpJson('GET', P_SESSION, { headers: { Cookie: cookieHeader(webSid.value, webCsrf.value) } });
        const bearerSession = await httpJson('GET', P_SESSION, { headers: { Authorization: `Bearer ${nativeToken}` } });
        const catalogList = await httpJson('GET', P_PROBLEMS, { headers: { Authorization: `Bearer ${nativeToken}` } });
        const catalogDetail = await httpJson('GET', problemPath(9002), {
            headers: { Authorization: `Bearer ${nativeToken}`, 'X-Request-Id': 'tc77-probe-detail' },
        });

        const bookmarkCookieCsrf = await httpJson('POST', bookmarkPath(9002), {
            headers: { Cookie: cookieHeader(webSid.value, webCsrf.value), 'X-CodeNavi-CSRF': webCsrf.value },
            body: { bookmarked: true },
        });
        const bookmarkCookieNoCsrf = await httpJson('POST', bookmarkPath(9002), {
            headers: { Cookie: cookieHeader(webSid.value, webCsrf.value), 'X-Request-Id': 'tc77-probe-csrf-missing' },
            body: { bookmarked: true },
        });
        const bookmarkCookieUncheck = await httpJson('POST', bookmarkPath(9002), {
            headers: { Cookie: cookieHeader(webSid.value, webCsrf.value), 'X-CodeNavi-CSRF': webCsrf.value },
            body: { bookmarked: false },
        });
        const dbRowCountAfterUncheck = Number(psqlQuery("SELECT count(*) FROM catalog.bookmarks WHERE domain_id='default' AND pid=9002 AND uid=1"));
        const bookmarkCookieRecheck = await httpJson('POST', bookmarkPath(9002), {
            headers: { Cookie: cookieHeader(webSid.value, webCsrf.value), 'X-CodeNavi-CSRF': webCsrf.value },
            body: { bookmarked: true },
        });
        const dbRowCountAfterRecheck = Number(psqlQuery("SELECT count(*) FROM catalog.bookmarks WHERE domain_id='default' AND pid=9002 AND uid=1"));
        const bookmarkBearer = await httpJson('POST', bookmarkPath(9004), {
            headers: { Authorization: `Bearer ${nativeToken}` },
            body: { bookmarked: true },
        });
        const bookmarkDraft = await httpJson('POST', bookmarkPath(9003), {
            headers: { Authorization: `Bearer ${nativeToken}`, 'X-Request-Id': 'tc77-probe-draft-bookmark' },
            body: { bookmarked: true },
        });
        const bookmarkUnauth = await httpJson('POST', bookmarkPath(9002), {
            headers: { 'X-Request-Id': 'tc77-probe-unauth-bookmark' },
            body: { bookmarked: true },
        });

        const catalogItems = Array.isArray(catalogList.json?.items) ? catalogList.json.items : [];
        const catalogItemKeys = catalogItems[0] ? Object.keys(catalogItems[0]).sort() : [];
        const detailKeys = catalogDetail.json && typeof catalogDetail.json === 'object' ? Object.keys(catalogDetail.json).sort() : [];
        const itemMissing = EXPECTED_PROBLEM_SUMMARY_REQUIRED_KEYS.filter((key) => !catalogItemKeys.includes(key)).sort();
        const detailMissing = EXPECTED_PROBLEM_SUMMARY_REQUIRED_KEYS.filter((key) => !detailKeys.includes(key)).sort();
        const readCookieAttrs = (res) => ({
            session: cookieShape(findCookie(res, 'codenavi_sid')),
            csrf: cookieShape(findCookie(res, 'codenavi_csrf')),
        });
        const tokenFormat = (token) => Boolean(token) && /^codenavi-api\.[0-9a-f]{64}$/.test(token);
        const userObj = cookieSession.json?.user || {};

        const probes = [
            {
                name: 'auth.register',
                method: 'POST',
                path: P_REGISTER,
                status: register.status,
                domainId: register.json?.domainId ?? null,
                uid: register.json?.uid ?? null,
                roles: Array.isArray(register.json?.roles) ? [...register.json.roles].sort() : [],
                setCookieCount: register.setCookies.length,
                setCookieNames: register.setCookies.map((c) => c.name).sort(),
                tokenFieldAbsent: !Object.prototype.hasOwnProperty.call(register.json || {}, 'token'),
                csrfTokenMatchesCookie: register.json?.csrfToken === regCsrf.value,
                responseKeys: Object.keys(register.json || {}).sort(),
            },
            {
                name: 'auth.login.cookie',
                method: 'POST',
                path: P_LOGIN,
                status: login.status,
                setCookieCount: login.setCookies.length,
                tokenFieldAbsent: !Object.prototype.hasOwnProperty.call(login.json || {}, 'token'),
                csrfTokenMatchesCookie: login.json?.csrfToken === webCsrf.value,
                cookieAttributesMatchRegister,
                cookieAttributes: readCookieAttrs(login),
                responseKeys: Object.keys(login.json || {}).sort(),
            },
            {
                name: 'auth.login.wrongPassword',
                method: 'POST',
                path: P_LOGIN,
                status: wrongLogin.status,
                errorCode: codeOf(wrongLogin),
            },
            {
                name: 'auth.login.nativeHeader',
                method: 'POST',
                path: P_LOGIN,
                status: nativeHeaderLogin.status,
                setCookieCount: nativeHeaderLogin.setCookies.length,
                tokenPresent: typeof nativeToken === 'string' && nativeToken.length > 0,
                tokenFormatOk: tokenFormat(nativeToken),
                tokenEqualsCookieSid: nativeToken === `codenavi-api.${nativeSid.value}`,
                csrfTokenMatchesCookie: nativeHeaderLogin.json?.csrfToken === nativeCsrf.value,
            },
            {
                name: 'auth.login.nativeBody',
                method: 'POST',
                path: P_LOGIN,
                status: nativeBodyLogin.status,
                tokenPresent: typeof bodyToken === 'string' && bodyToken.length > 0,
                tokenFormatOk: tokenFormat(bodyToken),
                tokenEqualsCookieSid: bodyToken === `codenavi-api.${bodySid.value}`,
                tokenDistinctFromHeader: Boolean(bodyToken) && bodyToken !== nativeToken,
            },
            {
                name: 'auth.session.guest',
                method: 'GET',
                path: P_SESSION,
                status: guestSession.status,
                authenticated: guestSession.json?.authenticated ?? null,
                userNull: guestSession.json?.user === null,
                roles: Array.isArray(guestSession.json?.roles) ? [...guestSession.json.roles].sort() : [],
                csrfTokenAbsent: !Object.prototype.hasOwnProperty.call(guestSession.json || {}, 'csrfToken'),
                responseKeys: Object.keys(guestSession.json || {}).sort(),
            },
            {
                name: 'auth.session.cookie',
                method: 'GET',
                path: P_SESSION,
                status: cookieSession.status,
                authenticated: cookieSession.json?.authenticated ?? null,
                domainId: cookieSession.json?.domainId ?? null,
                uid: cookieSession.json?.uid ?? null,
                username: cookieSession.json?.username ?? null,
                roles: Array.isArray(cookieSession.json?.roles) ? [...cookieSession.json.roles].sort() : [],
                userId: userObj.id ?? null,
                userName: userObj.name ?? null,
                csrfTokenPresent: typeof cookieSession.json?.csrfToken === 'string' && cookieSession.json.csrfToken.length > 0,
                csrfTokenMatchesCookie: cookieSession.json?.csrfToken === webCsrf.value,
                responseKeys: Object.keys(cookieSession.json || {}).sort(),
            },
            {
                name: 'auth.session.bearer',
                method: 'GET',
                path: P_SESSION,
                status: bearerSession.status,
                authenticated: bearerSession.json?.authenticated ?? null,
                domainId: bearerSession.json?.domainId ?? null,
                uid: bearerSession.json?.uid ?? null,
                username: bearerSession.json?.username ?? null,
                roles: Array.isArray(bearerSession.json?.roles) ? [...bearerSession.json.roles].sort() : [],
                csrfTokenAbsent: !Object.prototype.hasOwnProperty.call(bearerSession.json || {}, 'csrfToken'),
                responseKeys: Object.keys(bearerSession.json || {}).sort(),
            },
            {
                name: 'catalog.list.bearer',
                method: 'GET',
                path: P_PROBLEMS,
                status: catalogList.status,
                responseKeys: Object.keys(catalogList.json || {}).sort(),
                itemCount: catalogItems.length,
                docIds: catalogItems.map((item) => item.docId).sort((a, b) => a - b),
                itemKeys: catalogItemKeys,
                missingAndroidSummaryFields: itemMissing,
            },
            {
                name: 'catalog.detail',
                method: 'GET',
                path: problemPath(9002),
                status: catalogDetail.status,
                responseKeys: detailKeys,
                docId: catalogDetail.json?.docId ?? null,
                title: catalogDetail.json?.title ?? null,
                missingAndroidSummaryFields: detailMissing,
                metadataAbsent: !Object.prototype.hasOwnProperty.call(catalogDetail.json || {}, 'metadata'),
                privateFieldAbsent: !/privateField|privateResult/.test(catalogDetail.text || ''),
            },
            {
                name: 'catalog.bookmark.cookieCsrf',
                method: 'POST',
                path: bookmarkPath(9002),
                status: bookmarkCookieCsrf.status,
                problemId: bookmarkCookieCsrf.json?.problemId ?? null,
                bookmarked: bookmarkCookieCsrf.json?.bookmarked ?? null,
                responseKeys: Object.keys(bookmarkCookieCsrf.json || {}).sort(),
            },
            {
                name: 'catalog.bookmark.cookieNoCsrf',
                method: 'POST',
                path: bookmarkPath(9002),
                status: bookmarkCookieNoCsrf.status,
                errorCode: codeOf(bookmarkCookieNoCsrf),
                errorEnvelopeTopKeys: Object.keys(bookmarkCookieNoCsrf.json || {}).sort(),
            },
            {
                name: 'catalog.bookmark.cookieUncheck',
                method: 'POST',
                path: bookmarkPath(9002),
                status: bookmarkCookieUncheck.status,
                problemId: bookmarkCookieUncheck.json?.problemId ?? null,
                bookmarked: bookmarkCookieUncheck.json?.bookmarked ?? null,
                dbRowCount: dbRowCountAfterUncheck,
            },
            {
                name: 'catalog.bookmark.cookieRecheck',
                method: 'POST',
                path: bookmarkPath(9002),
                status: bookmarkCookieRecheck.status,
                problemId: bookmarkCookieRecheck.json?.problemId ?? null,
                bookmarked: bookmarkCookieRecheck.json?.bookmarked ?? null,
                dbRowCount: dbRowCountAfterRecheck,
            },
            {
                name: 'catalog.bookmark.bearer',
                method: 'POST',
                path: bookmarkPath(9004),
                status: bookmarkBearer.status,
                problemId: bookmarkBearer.json?.problemId ?? null,
                bookmarked: bookmarkBearer.json?.bookmarked ?? null,
            },
            {
                name: 'catalog.bookmark.draft',
                method: 'POST',
                path: bookmarkPath(9003),
                status: bookmarkDraft.status,
                errorCode: codeOf(bookmarkDraft),
            },
            {
                name: 'catalog.bookmark.unauth',
                method: 'POST',
                path: bookmarkPath(9002),
                status: bookmarkUnauth.status,
                errorCode: codeOf(bookmarkUnauth),
            },
        ];
        const bookmarkRowsAfterNodeProbes = psqlQuery(
            "SELECT domain_id || '|' || pid || '|' || uid FROM catalog.bookmarks ORDER BY 1",
        ).split(/\r?\n/).map((s) => s.trim()).filter(Boolean);

        const springInfo = {
            backend: routes.json?.backend ?? null,
            mongodb: routes.json?.mongodb ?? null,
            readyzStatus: readyz.status,
            healthzStatus: healthz.status,
            flywayMigrationsApplied: flywayCount,
            loopbackOnly: true,
            portNotForbidden8888: appPort !== String(FORBIDDEN_PORT) && pgPort !== String(FORBIDDEN_PORT),
            containerPrefix: CONTAINER_PREFIX,
            postgresImage: 'postgres:17',
        };

        let androidLiveRun;
        let androidFullUnitRun;
        let androidXmlDir = null;
        if (options.androidXmlDir) {
            androidXmlDir = path.resolve(options.androidXmlDir);
        } else if (options.runAndroid === true) {
            androidXmlDir = runAndroidGradle(repoRoot, base, process.env, roots, secrets);
        }
        if (androidXmlDir) {
            androidLiveRun = parseAndroidLiveTestRun(androidXmlDir);
        } else {
            throw new Error('Live audit requires --run-android or --android-xml to capture Android JVM evidence');
        }
        if (options.fullSuite === true) {
            const fullXmlDir = runAndroidFullSuite(repoRoot, process.env, roots, secrets);
            androidFullUnitRun = parseAndroidFullUnitRun(fullXmlDir);
        }

        const bookmarkRowsFinal = psqlQuery(
            "SELECT domain_id || '|' || pid || '|' || uid FROM catalog.bookmarks ORDER BY 1",
        ).split(/\r?\n/).map((s) => s.trim()).filter(Boolean);

        let logText = '';
        try { logText = fs.readFileSync(logPath, 'utf8'); } catch { logText = ''; }
        const logs = {
            dbPasswordOccurrences: countOccurrences(logText, [password]),
            sessionSecretOccurrences: countOccurrences(logText, [sessionSecret]),
            nodePasswordOccurrences: countOccurrences(logText, [TEST_PASSWORDS.node]),
            androidPasswordOccurrences: countOccurrences(logText, [TEST_PASSWORDS.android]),
            wrongPasswordOccurrences: countOccurrences(logText, [TEST_PASSWORDS.wrong]),
            nodeSessionIdOccurrences: countOccurrences(logText, [
                regSid.value, webSid.value, nativeSid.value, bodySid.value,
            ]),
            nodeCsrfTokenOccurrences: countOccurrences(logText, [
                regCsrf.value, webCsrf.value, nativeCsrf.value, bodyCsrf.value,
            ]),
            nodeBearerTokenOccurrences: countOccurrences(logText, [nativeToken, bodyToken].filter(Boolean)),
        };

        const partialEvidence = {
            staticAudit: runStaticAudit(repoRoot),
            springLive: {
                spring: springInfo,
                probes,
                bookmarkRowsAfterNodeProbes,
                bookmarkRowsFinal,
                logs,
                cleanup: { ...cleanupState },
                sanitization: {},
            },
            androidLiveRun,
            androidFullUnitRun,
        };
        const textForSanitization = JSON.stringify(partialEvidence);
        const sanitization = {
            containsDbPassword: textForSanitization.includes(password),
            containsSessionSecret: textForSanitization.includes(sessionSecret),
            containsTestPasswords: testPasswords.some((p) => textForSanitization.includes(p)),
            containsLoopbackAddress: textForSanitization.includes('127.0.0.1') || textForSanitization.includes(`:${appPort}`) || textForSanitization.includes(`:${pgPort}`),
            containsContainerName: textForSanitization.includes(containerName),
            containsHostPath: textForSanitization.includes(repoRoot) ||
                textForSanitization.includes(tempRoot) || /"rootDir"|"hostPath"/.test(textForSanitization),
            containsTimestamp: /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(textForSanitization),
        };
        partialEvidence.springLive.sanitization = sanitization;

        await cleanupResources();
        partialEvidence.springLive.cleanup = { ...cleanupState };
        const evidence = runAudit({
            rootDir: repoRoot,
            springLive: partialEvidence.springLive,
            androidLiveRun,
            androidFullUnitRun,
        });
        if (options.outputPath) {
            fs.mkdirSync(path.dirname(path.resolve(options.outputPath)), { recursive: true });
            fs.writeFileSync(path.resolve(options.outputPath), canonicalJson(evidence), 'utf8');
        }
        return evidence;
    } catch (error) {
        await cleanupResources();
        throw new Error(sanitize(error?.message || String(error), allSecrets, roots));
    } finally {
        await cleanupResources();
    }
}

async function main() {
    const args = process.argv.slice(2);
    const opts = {};
    let live = false;
    for (let i = 0; i < args.length; i += 1) {
        if (args[i] === '--live') live = true;
        else if (args[i] === '--run-android') opts.runAndroid = true;
        else if (args[i] === '--full-suite') opts.fullSuite = true;
        else if (args[i] === '--rebuild-jar') opts.rebuildJar = true;
        else if (args[i] === '--repo-root' && args[i + 1]) opts.repoRoot = path.resolve(args[++i]);
        else if (args[i] === '--out' && args[i + 1]) opts.outputPath = path.resolve(args[++i]);
        else if (args[i] === '--jar' && args[i + 1]) opts.jarPath = path.resolve(args[++i]);
        else if (args[i] === '--android-xml' && args[i + 1]) opts.androidXmlDir = path.resolve(args[++i]);
    }
    if (!live) {
        console.error('Usage: node infra/release/android-spring-handoff-phase77-audit.mjs --live --repo-root <tree> --run-android --full-suite --out <evidence.json>');
        process.exitCode = 2;
        return;
    }
    const evidence = await runLiveAudit(opts);
    const verdict = evaluateEvidenceInvariants(evidence);
    console.log(JSON.stringify({
        evidence: opts.outputPath || null,
        invariantsOK: evidence.invariantsOK,
        evaluation: verdict,
    }, null, 2));
    if (!verdict.ok) process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    main().catch((error) => {
        console.error(error?.message || String(error));
        process.exitCode = 1;
    });
}
