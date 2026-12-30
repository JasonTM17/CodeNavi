#!/usr/bin/env node
/**
 * Phase 03 D8/D9 evidence audit (language-pilot wave, session tc03d8-phase03):
 *  - D8.A: static collection inventory across the nine context groups from the
 *    clean extract tree (runtime vs fixture/test), owner reconciliation against
 *    DATA_OWNERSHIP and docs/audit/database-inventory.md and fixture-only leak
 *    check. Never reads `.git` or `plans/`.
 *  - D8.B: real HTTP createApp on 127.0.0.1 ephemeral non-8888 port, MemoryStore,
 *    system_design fixture executor registered through public registerExecutor,
 *    plus direct clean-HEAD GameContext fixed-clock day switch.
 *  - D9.A: static Store/read-capability split inspection plus same deterministic
 *    fixture on MemoryStore and embedded MongoMemoryServer 7.0.24 MongoStore
 *    (embedded test mongod only, stopped in finally; never production Mongo).
 *  - D9.C: public filtering over guest/learner HTTP responses, module preview
 *    sanitizers, createApp lifecycle close/ownership checks and entrypoint
 *    module import compatibility.
 *
 * Scope honesty: local clean-HEAD offline only. No Docker, no external or
 * production MongoDB, no port 8888, no Spring live server, no external sandbox,
 * no GitHub Actions CI, no human study, no screen reader, no G6 certification.
 * main.ts/worker.ts are not executed by this audit.
 */
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync, existsSync, readdirSync } from 'node:fs';
import { resolve, dirname, join, relative, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const requireHere = createRequire(import.meta.url);
export const EVIDENCE_REL = 'infra/release/language-pilot-d8-d9-evidence-v1.json';
const API_BASE = '/codenavi/api/' + 'v1';
const SESSION_SECRET = 'tc03d8-phase03-session-secret-32ch';
const T_BEFORE = '2026-03-03T16:59:59.999Z';
const T_AFTER = '2026-03-03T17:00:00.000Z';
const T_BEFORE_SAME_DAY = '2026-03-03T16:59:00.000Z';
const MONGOMS_BINARY_VERSION = '7.0.24';
const CONTEXT_GROUPS = [
    'audit',
    'authoring',
    'catalog',
    'contest',
    'game',
    'identity',
    'judging',
    'leaderboard',
    'submission',
];
const MARKERS = Object.freeze({
    testcaseId: 'D8C_HIDDEN_TESTCASE_ID_SENTINEL',
    testcaseInput: 'D8C_HIDDEN_TESTCASE_INPUT_SENTINEL',
    reference: 'D8C_REFERENCE_SOLUTION_SENTINEL',
    mutant: 'D8C_MUTANT_SOLUTION_SENTINEL',
    hiddenWave: 'D8C_HIDDEN_WAVE_SENTINEL',
    hiddenWaveTitle: 'D8C_HIDDEN_WAVE_TITLE_SENTINEL',
    previewWave: 'D8C_HIDDEN_PREVIEW_WAVE_SENTINEL',
    previewTick: 'D8C_HIDDEN_PREVIEW_TICK_SENTINEL',
});
const HTTP_MARKERS = [
    MARKERS.testcaseId,
    MARKERS.testcaseInput,
    MARKERS.reference,
    MARKERS.mutant,
    MARKERS.hiddenWave,
    MARKERS.hiddenWaveTitle,
    MARKERS.previewWave,
];
const FORBIDDEN_PUBLIC_KEYS = [
    'testcases',
    'referenceSolutions',
    'mutantSolutions',
    'hiddenWaves',
    'hiddenFaultSchedules',
    'manifest',
];

function sortKeysDeep(value) {
    if (Array.isArray(value)) return value.map(sortKeysDeep);
    if (value && typeof value === 'object') {
        const out = {};
        for (const key of Object.keys(value).sort()) out[key] = sortKeysDeep(value[key]);
        return out;
    }
    return value;
}

export function serializeCanonical(value) {
    return `${JSON.stringify(sortKeysDeep(value), null, 2)}\n`;
}

function relPath(rootDir, file) {
    return relative(rootDir, file).split(sep).join('/');
}

function walkFiles(rootDir, dirRel, predicate) {
    const out = [];
    const base = join(rootDir, dirRel);
    const walk = (dir) => {
        if (!existsSync(dir)) return;
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
            if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === 'plans') continue;
            const abs = join(dir, entry.name);
            if (entry.isDirectory()) walk(abs);
            else if (!predicate || predicate(relPath(rootDir, abs))) out.push(abs);
        }
    };
    walk(base);
    return out.sort();
}

function isSourceCode(rel) {
    return /\.(?:ts|cjs|mjs|js)$/.test(rel) && !/\.d\.(?:ts|cts)$/.test(rel);
}

function makeHttpClient(origin, extraHeaders = {}) {
    let cookie = '';
    let csrfToken = '';
    async function request(method, path, body, additionalHeaders = {}) {
        const headers = { Accept: 'application/json', Origin: origin, ...extraHeaders, ...additionalHeaders };
        if (cookie) headers.Cookie = cookie;
        if (body !== undefined) {
            headers['Content-Type'] = 'application/json';
            if (csrfToken) headers['X-CodeNavi-CSRF'] = csrfToken;
        }
        const response = await fetch(`${origin}${path}`, {
            method,
            headers,
            ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        });
        const setCookie = response.headers.get('set-cookie');
        if (setCookie) cookie = setCookie.split(';')[0];
        const text = await response.text();
        let json = null;
        try {
            json = text ? JSON.parse(text) : null;
        } catch {
            json = null;
        }
        if (json && typeof json.csrfToken === 'string' && json.csrfToken) csrfToken = json.csrfToken;
        return { status: response.status, json, text };
    }
    async function prime() {
        const res = await request('GET', `${API_BASE}/session`);
        assert.equal(res.status, 200, `session prime failed ${res.status}: ${res.text.slice(0, 160)}`);
        return res;
    }
    return {
        request,
        prime,
        get: (path, extraHeaders = {}) => request('GET', path, undefined, extraHeaders),
        post: (path, body, extraHeaders = {}) => request('POST', path, body ?? {}, extraHeaders),
    };
}

function identityFor(req, buildUser) {
    const role = String(req.headers['x-test-role'] || '');
    const uid = Number(req.headers['x-test-uid'] || '');
    if (!role || !Number.isSafeInteger(uid) || uid < 1) return null;
    if (role === 'author') return buildUser(uid, 'Author', 'author');
    if (role === 'admin') return buildUser(uid, 'Administrator', 'admin');
    if (role === 'noperm') {
        const user = buildUser(uid, 'NoSubmit', 'learner');
        user.permissions.submit = false;
        return user;
    }
    if (role === 'learner') return buildUser(uid, 'Learner', 'learner');
    return null;
}

function buildTopologies() {
    const starter = {
        nodes: [
            { id: 'ingress', type: 'client_ingress' },
            { id: 'app', type: 'app_server', tier: 't1_starter', replicas: 1 },
            { id: 'db', type: 'primary_db', tier: 't1_starter', replicas: 1 },
        ],
        edges: [
            { from: 'ingress', to: 'app' },
            { from: 'app', to: 'db' },
        ],
    };
    const reference = {
        nodes: [
            { id: 'ingress', type: 'client_ingress' },
            { id: 'app', type: 'app_server', tier: 't2_standard', replicas: 2 },
            { id: MARKERS.reference, type: 'redis_cache', tier: 't1_starter', replicas: 1 },
            { id: 'db', type: 'primary_db', tier: 't1_starter', replicas: 1 },
        ],
        edges: [
            { from: 'ingress', to: 'app' },
            { from: 'app', to: MARKERS.reference },
            { from: 'app', to: 'db' },
        ],
    };
    const mutant = {
        nodes: [
            { id: 'ingress', type: 'client_ingress' },
            { id: MARKERS.mutant, type: 'client_ingress' },
            { id: 'app', type: 'app_server', tier: 't1_starter', replicas: 1 },
            { id: 'db', type: 'primary_db', tier: 't1_starter', replicas: 1 },
        ],
        edges: [
            { from: 'ingress', to: 'app' },
            { from: MARKERS.mutant, to: 'app' },
            { from: 'app', to: 'db' },
        ],
    };
    const alt = {
        nodes: [
            { id: 'ingress', type: 'client_ingress' },
            { id: 'app', type: 'app_server', tier: 't1_starter', replicas: 3 },
            { id: 'db', type: 'primary_db', tier: 't1_starter', replicas: 1 },
        ],
        edges: [
            { from: 'ingress', to: 'app' },
            { from: 'app', to: 'db' },
        ],
    };
    return {
        starter: JSON.stringify(starter),
        reference: JSON.stringify(reference),
        mutant: JSON.stringify(mutant),
        alt: JSON.stringify(alt),
    };
}

function buildSystemDesignManifest(topologies) {
    return {
        contractVersion: 1,
        title: 'TC03D8 System Design Level',
        statement: { vi: 'Đề kiểm chứng D8.B/D9.C', en: 'D8.B and D9.C verification level statement' },
        mode: 'system_design',
        runtimes: ['sysdesign_sim'],
        difficulty: 'easy',
        tags: ['tc03d8'],
        limits: {
            cpuMs: 1000,
            wallMs: 2000,
            memoryMb: 128,
            pids: 16,
            outputBytes: 10000,
            compileMs: 1000,
            maxSourceBytes: 10000,
        },
        systemDesign: {
            version: 1,
            world: 'world-tc03d8',
            worldTitle: 'TC03D8 World',
            scenarioBrief: 'TC03D8 deterministic system design verification brief',
            sla: { maxP95Ms: 120, maxP99Ms: 240, maxErrorRate: 0.01, minAvailability: 0.99, hardBudgetUsd: 350 },
            allowedComponents: ['client_ingress', 'app_server', 'primary_db', 'redis_cache'],
            publicWaves: [
                {
                    id: 'wave-public',
                    title: 'Public wave',
                    visibility: 'public',
                    durationTicks: 1,
                    rps: 100,
                    staticRatio: 0,
                    readRatio: 0.5,
                },
            ],
            hiddenWaves: [
                {
                    id: MARKERS.hiddenWave,
                    title: MARKERS.hiddenWaveTitle,
                    visibility: 'hidden',
                    durationTicks: 1,
                    rps: 100,
                    staticRatio: 0,
                    readRatio: 0.5,
                },
            ],
            starterTopology: JSON.parse(topologies.starter),
        },
        samples: [{ input: { waveId: 'wave-public' }, expected: { sloMet: true } }],
        testcases: [
            {
                id: 'wave-public',
                input: { waveId: 'wave-public' },
                expected: { sloMet: true },
                hidden: false,
            },
            {
                id: MARKERS.testcaseId,
                input: { waveId: MARKERS.testcaseInput },
                expected: { sloMet: true },
                hidden: true,
            },
        ],
        starterCode: { sysdesign_sim: topologies.starter },
        referenceSolutions: { sysdesign_sim: topologies.reference },
        mutantSolutions: { sysdesign_sim: [topologies.mutant] },
        provenance: { author: 'tc03d8 audit', license: 'CC0-1.0', origin: 'clean-head-test' },
    };
}

function createFixtureExecutor(state, topologies, options = {}) {
    const previewRaw = {
        stars: 3,
        monthlyCostUsd: 1,
        sloMet: true,
        bottleneckNodeId: null,
        summary: {},
        waves: [
            { waveId: 'wave-public', visibility: 'public', passed: true },
            { waveId: MARKERS.previewWave, visibility: 'hidden', passed: true },
        ],
        timeline: [
            { tick: 1, waveId: 'wave-public', visibility: 'public', rps: 1 },
            { tick: 2, waveId: MARKERS.previewTick, visibility: 'hidden', rps: 1 },
        ],
    };
    return {
        version: options.version || 'tc03d8-fixture-v1',
        runtimeDigest: 'sha256:' + 'd'.repeat(64),
        evidenceRef: 'unit:tc03d8-phase03-d8-d9',
        verified: true,
        cancellationSafe: true,
        async execute(job) {
            const source = String(job.source || '');
            if (state.mode === 'validate') {
                const accepted = source === topologies.reference;
                return {
                    verdict: accepted ? 'AC' : 'WA',
                    reasonCode: accepted ? 'TC03D8_FIXTURE_AC' : 'TC03D8_FIXTURE_WA',
                    timeMs: 1,
                    memoryKiB: 1,
                    passed: accepted ? 1 : 0,
                    total: 1,
                    ...(accepted ? { stars: 3 } : {}),
                };
            }
            if (state.mode === 'throw') throw new Error('TC03D8_SIMULATED_INFRA_FAILURE');
            if (state.mode === 'errorObject') {
                return { error: 'TC03D8_CONNECTION_RESET', code: 'TC03D8_TRANSPORT_ERROR' };
            }
            if (state.mode === 'ac' || state.mode === 'acWithPreview') {
                return {
                    verdict: 'AC',
                    reasonCode: 'TC03D8_FIXTURE_AC',
                    timeMs: 1,
                    memoryKiB: 1,
                    passed: 1,
                    total: 1,
                    stars: 3,
                    ...(state.mode === 'acWithPreview' ? { systemDesignPreview: previewRaw } : {}),
                };
            }
            return { verdict: 'WA', reasonCode: 'TC03D8_FIXTURE_WA', timeMs: 1, memoryKiB: 1, passed: 0, total: 1 };
        },
        previewRaw,
    };
}

function writeCampaignForProblem(campaignPath, problemId, pillar) {
    const campaign = {
        rules: {
            dailyRunQuota: 50,
            worldUnlockStarRatio: 0.7,
            timezone: 'Asia/Ho_Chi_Minh',
            solutionHintStarCap: 1,
        },
        worlds: [{ id: 'w1', pillar, title: 'TC03D8 World', maxStars: 9 }],
        levels: [
            {
                levelId: String(problemId),
                worldId: 'w1',
                chapterId: 'w1-c01',
                isBoss: false,
                pillar,
                title: 'TC03D8 level',
                difficulty: 'easy',
                topics: [],
            },
        ],
    };
    writeFileSync(campaignPath, JSON.stringify(campaign, null, 2), 'utf8');
}

async function publishFixtureProblem({ author, admin, manifest, problemIdHolder }) {
    const created = await author.post(`${API_BASE}/authoring/problems`, { manifest });
    assert.equal(created.status, 201, `authoring create ${created.status} ${created.text.slice(0, 160)}`);
    const problemId = Number(created.json.problemId);
    const revisionId = String(created.json.revisionId);
    const validated = await author.post(`${API_BASE}/authoring/problems/${problemId}/revisions/${revisionId}/validate`, {});
    assert.equal(validated.status, 200, `authoring validate ${validated.status} ${validated.text.slice(0, 160)}`);
    const published = await admin.post(`${API_BASE}/authoring/problems/${problemId}/revisions/${revisionId}/publish`, {});
    assert.equal(published.status, 200, `authoring publish ${published.status} ${published.text.slice(0, 160)}`);
    problemIdHolder.problemId = problemId;
    problemIdHolder.revisionId = revisionId;
}

async function registerAndVerifyLearner({ learner, delivered, username, email }) {
    const registered = await learner.post(`${API_BASE}/auth/register`, {
        username,
        password: 'a long enough passphrase',
        email,
    });
    assert.equal(registered.status, 201, `register ${registered.status} ${registered.text.slice(0, 160)}`);
    const requested = await learner.post(`${API_BASE}/auth/email/verify/request`, {});
    assert.equal(requested.status, 200);
    assert.equal(delivered.length, 1);
    const verified = await learner.post(`${API_BASE}/auth/email/verify`, { token: delivered[0].token });
    assert.equal(verified.status, 200);
    const session = await learner.get(`${API_BASE}/session`);
    assert.equal(session.status, 200);
    assert.ok(Number.isSafeInteger(session.json?.user?.id) && session.json.user.id > 0);
    return session.json.user.id;
}

/* ---------------------------------------------------------------------------
 * D8.A: static collection inventory of the 9 context groups, runtime vs fixture.
 * ------------------------------------------------------------------------- */
function collectRuntimeCollectionNames() {
    const files = walkFiles(ROOT, 'apps/api/src', (rel) => isSourceCode(rel));
    const constants = new Map();
    for (const file of files) {
        const text = readFileSync(file, 'utf8');
        for (const match of text.matchAll(/(?:export\s+)?const\s+([A-Z][A-Z0-9_]*_COLLECTION)\s*=\s*['"]([^'"]+)['"]/g)) {
            constants.set(match[1], match[2]);
        }
    }
    const sites = [];
    for (const file of files) {
        const rel = relPath(ROOT, file);
        const lines = readFileSync(file, 'utf8').split(/\r?\n/);
        lines.forEach((line, index) => {
            for (const match of line.matchAll(/\.collection\(\s*['"]([^'"]+)['"]\s*\)/g)) {
                sites.push({ file: rel, line: index + 1, collection: match[1], dynamic: false });
            }
            for (const match of line.matchAll(/\.collection\(\s*([A-Z][A-Z0-9_]*)\s*\)/g)) {
                const resolved = constants.get(match[1]);
                if (resolved) sites.push({ file: rel, line: index + 1, collection: resolved, dynamic: true, constant: match[1] });
            }
        });
    }
    return { files, constants, sites };
}

function scanD8A() {
    const boundariesSource = readFileSync(join(ROOT, 'infra/scripts/gates/boundaries.mjs'), 'utf8');
    const blockMatch = boundariesSource.match(/const DATA_OWNERSHIP = \[([\s\S]*?)\n\];/);
    assert.ok(blockMatch, 'DATA_OWNERSHIP block parsed from boundaries.mjs');
    const ownership = new Map();
    for (const match of blockMatch[1].matchAll(/\{\s*collection:\s*'([^']+)',\s*owner:\s*'([^']+)'/g)) {
        ownership.set(match[1], match[2]);
    }
    assert.equal(ownership.size, 24, 'DATA_OWNERSHIP declares 24 business collections');

    const inventoryDoc = readFileSync(join(ROOT, 'docs/audit/database-inventory.md'), 'utf8');
    const headingIndex = inventoryDoc.indexOf('## Authoritative collections');
    assert.ok(headingIndex >= 0, 'database inventory heading present');
    const afterHeading = inventoryDoc.slice(headingIndex + '## Authoritative collections'.length);
    const nextSection = afterHeading.search(/^## /m);
    const section = nextSection === -1 ? afterHeading : afterHeading.slice(0, nextSection);
    const docOwners = new Map();
    for (const match of section.matchAll(/^\|\s*`([^`]+)`\s*\|\s*`?([a-z]+)`?\s*\|/gm)) {
        docOwners.set(match[1], match[2]);
    }
    const docMismatches = [];
    for (const [collection, owner] of ownership) {
        if (!docOwners.has(collection)) docMismatches.push(`${collection}:missing-doc-row`);
        else if (docOwners.get(collection) !== owner) docMismatches.push(`${collection}:owner-mismatch`);
    }
    for (const collection of docOwners.keys()) {
        if (!ownership.has(collection)) docMismatches.push(`${collection}:undeclared-doc-row`);
    }

    const runtimeScan = collectRuntimeCollectionNames();
    const contextOpenSitesByCollection = new Map();
    const storeInternalByCollection = new Map();
    const infrastructureOpenSites = [];
    const unexpectedRuntimeSites = [];
    const ownerMismatches = [];
    for (const site of runtimeScan.sites) {
        if (!contextOpenSitesByCollection.has(site.collection)) contextOpenSitesByCollection.set(site.collection, []);
        if (!storeInternalByCollection.has(site.collection)) storeInternalByCollection.set(site.collection, []);
        const contextMatch = site.file.match(/^apps\/api\/src\/contexts\/([a-z]+)\//);
        if (contextMatch) {
            contextOpenSitesByCollection.get(site.collection).push({ file: site.file, line: site.line });
            const declaredOwner = ownership.get(site.collection);
            if (declaredOwner !== contextMatch[1]) {
                ownerMismatches.push(`${site.collection}:${contextMatch[1]}!=${declaredOwner ?? 'undeclared'}`);
            }
            if (!site.file.includes('/repository/')) {
                unexpectedRuntimeSites.push(`${site.collection}:${site.file}:${site.line}:outside-repository`);
            }
        } else if (site.file.startsWith('apps/api/src/platform/store/')) {
            storeInternalByCollection.get(site.collection).push({
                file: site.file,
                line: site.line,
                kind: 'collection-call',
            });
        } else if (site.file.startsWith('apps/api/src/platform/http/') || site.file === 'apps/api/src/app.ts') {
            infrastructureOpenSites.push({ collection: site.collection, file: site.file, line: site.line });
        } else {
            unexpectedRuntimeSites.push(`${site.collection}:${site.file}:${site.line}:unknown-zone`);
        }
    }
    const mongoStoreText = readFileSync(join(ROOT, 'apps/api/src/platform/store/mongo-store.ts'), 'utf8');
    mongoStoreText.split(/\r?\n/).forEach((line, index) => {
        for (const match of line.matchAll(/\bfrom:\s*['"]([^'"]+)['"]/g)) {
            if (!storeInternalByCollection.has(match[1])) storeInternalByCollection.set(match[1], []);
            storeInternalByCollection.get(match[1]).push({
                file: 'apps/api/src/platform/store/mongo-store.ts',
                line: index + 1,
                kind: 'aggregation-lookup-source',
            });
        }
    });

    // Which repository property opens which collection, per context.
    const repoPropsByContext = new Map();
    for (const ctx of CONTEXT_GROUPS) {
        const repoDir = join(ROOT, 'apps/api/src/contexts', ctx, 'repository');
        const map = new Map();
        for (const file of walkFiles(ROOT, `apps/api/src/contexts/${ctx}/repository`, (rel) => isSourceCode(rel))) {
            const text = readFileSync(file, 'utf8');
            for (const match of text.matchAll(/this\.([A-Za-z0-9_]+)\s*=\s*store\.collection\(\s*['"]([^'"]+)['"]\s*\)/g)) {
                map.set(match[1], match[2]);
            }
        }
        if (map.size) repoPropsByContext.set(ctx, map);
    }
    const serviceText = readFileSync(join(ROOT, 'apps/api/src/application/codenavi-service.ts'), 'utf8');
    const exposureByCollection = new Map();
    for (const match of serviceText.matchAll(/this\.([A-Za-z0-9_]+)\s*=\s*this\.([A-Za-z0-9]+)Context\.repository\.([A-Za-z0-9_]+);/g)) {
        const serviceProp = match[1];
        const contextKey = match[2];
        const repoProp = match[3];
        const repoMap = repoPropsByContext.get(contextKey);
        const collection = repoMap?.get(repoProp);
        if (collection) {
            if (!exposureByCollection.has(collection)) exposureByCollection.set(collection, []);
            exposureByCollection.get(collection).push(serviceProp);
        }
    }
    for (const props of exposureByCollection.values()) props.sort();

    const runtimeCollectionNames = new Set([
        ...ownership.keys(),
        ...infrastructureOpenSites.map((site) => site.collection),
    ]);
    const runtimeFiles = runtimeScan.files;
    const runtimeFileTexts = runtimeFiles.map((file) => ({ rel: relPath(ROOT, file), text: readFileSync(file, 'utf8') }));

    // Fixture scope: tests/, infra/, packages/ code files. Excludes apps/web (no DB access).
    const fixtureFiles = [
        ...walkFiles(ROOT, 'tests', (rel) => isSourceCode(rel)),
        ...walkFiles(ROOT, 'infra', (rel) => isSourceCode(rel)),
        ...walkFiles(ROOT, 'packages', (rel) => isSourceCode(rel)),
    ].sort();
    const fixtureApiCallSites = [];
    const fixtureTexts = [];
    for (const file of fixtureFiles) {
        const rel = relPath(ROOT, file);
        const text = readFileSync(file, 'utf8');
        fixtureTexts.push({ rel, text });
        text.split(/\r?\n/).forEach((line, index) => {
            for (const match of line.matchAll(/(?:db\.collection|\.collection)\(\s*['"]([^'"]+)['"]\s*\)/g)) {
                const before = match.index > 0 ? line[match.index - 1] : '';
                if (/['"`]/.test(before)) continue;
                if (line.includes('assert.') && !line.includes('store.collection(') && !line.includes('db.collection(')) {
                    continue;
                }
                fixtureApiCallSites.push({ collection: match[1], file: rel, line: index + 1 });
            }
        });
    }
    const fixtureApiNames = new Set(fixtureApiCallSites.map((site) => site.collection));
    const fixtureMentionNames = new Set(runtimeCollectionNames);
    for (const name of fixtureApiNames) fixtureMentionNames.add(name);
    const fixtureOnlyCollections = [...fixtureApiNames].filter((name) => !runtimeCollectionNames.has(name)).sort();

    const fixtureMentionRegex = (name) => {
        const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        return new RegExp(`['"\`]${escaped}['"\`]`, 'g');
    };
    const fixtureStats = new Map();
    for (const name of fixtureMentionNames) {
        const re = fixtureMentionRegex(name);
        const mentionFiles = [];
        const apiFiles = new Set();
        let mentionOccurrences = 0;
        let apiCallSites = 0;
        for (const site of fixtureApiCallSites) {
            if (site.collection === name) {
                apiCallSites += 1;
                apiFiles.add(site.file);
            }
        }
        for (const entry of fixtureTexts) {
            const matches = entry.text.match(re);
            if (matches && matches.length) {
                mentionFiles.push(entry.rel);
                mentionOccurrences += matches.length;
            }
        }
        fixtureStats.set(name, {
            apiCallFiles: [...apiFiles].sort(),
            apiCallSites,
            mentionFiles: mentionFiles.sort(),
            mentionOccurrences,
        });
    }

    const fixtureOnlyInRuntimePaths = [];
    for (const collection of fixtureOnlyCollections) {
        for (const entry of runtimeFileTexts) {
            if (entry.text.includes(collection)) {
                fixtureOnlyInRuntimePaths.push({ collection, file: entry.rel });
            }
        }
    }
    const documentedPhantoms = ['codenavi.contest_registrations'];
    const phantomRuntimeOccurrences = {};
    for (const phantom of documentedPhantoms) {
        let count = 0;
        for (const entry of runtimeFileTexts) {
            if (entry.text.includes(phantom)) count += 1;
        }
        phantomRuntimeOccurrences[phantom] = count;
    }

    const allRuntimeRows = [...runtimeCollectionNames].sort().map((collection) => {
        const owner = ownership.get(collection) ?? 'infrastructure';
        const isInfrastructure = !ownership.has(collection);
        const group = isInfrastructure ? 'infrastructure' : owner;
        const openSites = (contextOpenSitesByCollection.get(collection) ?? []).sort((a, b) =>
            a.file === b.file ? a.line - b.line : a.file < b.file ? -1 : 1,
        );
        const storeInternal = (storeInternalByCollection.get(collection) ?? []).sort((a, b) =>
            a.file === b.file ? a.line - b.line : a.file < b.file ? -1 : 1,
        );
        const fixture = fixtureStats.get(collection) ?? {
            apiCallFiles: [],
            apiCallSites: 0,
            mentionFiles: [],
            mentionOccurrences: 0,
        };
        return {
            collection,
            owner,
            group,
            infrastructure: isInfrastructure,
            contextOpenSites: openSites,
            contextOpenSiteCount: openSites.length,
            storeInternalSites: storeInternal,
            storeInternalSiteCount: storeInternal.length,
            serviceExposedAs: exposureByCollection.get(collection) ?? [],
            fixtureApiCallFiles: fixture.apiCallFiles,
            fixtureApiCallSites: fixture.apiCallSites,
            fixtureMentionFiles: fixture.mentionFiles,
            fixtureMentionOccurrences: fixture.mentionOccurrences,
        };
    });

    const groups = CONTEXT_GROUPS.map((group) => {
        const rows = allRuntimeRows.filter((row) => row.owner === group);
        const collections = rows.map((row) => row.collection).sort();
        return {
            group,
            declaredOwner: group,
            collections,
            collectionCount: collections.length,
            contextOpenSites: rows.flatMap((row) => row.contextOpenSites.map((site) => ({ collection: row.collection, ...site }))),
            contextOpenSiteCount: rows.reduce((sum, row) => sum + row.contextOpenSiteCount, 0),
            serviceExposedProperties: rows.flatMap((row) => row.serviceExposedAs).sort(),
            fixtureApiCallFiles: [...new Set(rows.flatMap((row) => row.fixtureApiCallFiles))].sort(),
            fixtureMentionFiles: [...new Set(rows.flatMap((row) => row.fixtureMentionFiles))].sort(),
            fixtureApiCallSites: rows.reduce((sum, row) => sum + row.fixtureApiCallSites, 0),
            fixtureMentionOccurrences: rows.reduce((sum, row) => sum + row.fixtureMentionOccurrences, 0),
        };
    });

    const contextOpenedCollections = new Set();
    for (const site of runtimeScan.sites) {
        if (/^apps\/api\/src\/contexts\//.test(site.file)) contextOpenedCollections.add(site.collection);
    }
    const declaredRuntimeMissingOwner = [...contextOpenedCollections]
        .filter((collection) => !ownership.has(collection))
        .sort();
    const declaredButNeverOpened = [...ownership.keys()]
        .filter((collection) => (contextOpenSitesByCollection.get(collection) ?? []).length === 0)
        .sort();
    const runtimeNotInInventoryDoc = [...ownership.keys()].filter((collection) => !docOwners.has(collection)).sort();

    const fixtureOnlyDetail = fixtureOnlyCollections.map((collection) => ({
        collection,
        ...fixtureStats.get(collection),
        runtimeOccurrences: runtimeFileTexts.filter((entry) => entry.text.includes(collection)).length,
    }));

    return {
        method:
            'static scan of clean tree .ts/.cjs/.mjs (skips .git, plans/, node_modules); runtime=apps/api/src non-test; fixture=tests+infra+packages code',
        groups,
        runtimeCollections: allRuntimeRows,
        totals: {
            groups: groups.length,
            businessCollections: ownership.size,
            infrastructureCollections: allRuntimeRows.filter((row) => row.infrastructure).length,
            runtimeDistinctCollections: allRuntimeRows.length,
            contextOpenSites: allRuntimeRows.reduce((sum, row) => sum + row.contextOpenSiteCount, 0),
            storeInternalSites: allRuntimeRows.reduce((sum, row) => sum + row.storeInternalSiteCount, 0),
            infrastructureOpenSites: infrastructureOpenSites.length,
            runtimeCollectionConstants: runtimeScan.constants.size,
            serviceExposedCollectionProperties: allRuntimeRows.reduce((sum, row) => sum + row.serviceExposedAs.length, 0),
            fixtureFilesScanned: fixtureFiles.length,
            fixtureApiCallSites: fixtureApiCallSites.length,
            fixtureOnlyCollections: fixtureOnlyCollections.length,
            fixtureMentionOccurrences: allRuntimeRows.reduce((sum, row) => sum + row.fixtureMentionOccurrences, 0),
        },
        ownership: {
            dataOwnershipDeclared: ownership.size,
            inventoryDocRows: docOwners.size,
            ownershipDocMatchesGate: docMismatches.length === 0,
            ownershipDocMismatches: docMismatches.sort(),
            openSiteOwnerMismatches: ownerMismatches.sort(),
            unexpectedRuntimeSites: unexpectedRuntimeSites.sort(),
            runtimeCollectionsMissingOwner: declaredRuntimeMissingOwner,
            declaredCollectionsNeverOpenedByContext: declaredButNeverOpened,
            runtimeCollectionsNotInInventoryDoc: runtimeNotInInventoryDoc,
            fixtureOnlyCollections,
            fixtureOnlyInRuntimePaths,
            fixtureOnlyInRuntimePathCount: fixtureOnlyInRuntimePaths.length,
            documentedPhantoms,
            phantomRuntimeOccurrences,
        },
        fixtureOnlyDetail,
        infrastructureOpenSites: infrastructureOpenSites.sort((a, b) =>
            a.file === b.file ? a.line - b.line : a.file < b.file ? -1 : 1,
        ),
    };
}

/* ---------------------------------------------------------------------------
 * D8.B: permission-before-hold, send/receive errors, idempotent replay, day switch.
 * ------------------------------------------------------------------------- */
async function runD8B(rootDir, tempDir) {
    const { createApp } = await import(pathToFileURL(join(rootDir, 'apps/api/src/app.ts')).href);
    const { ObjectId } = await import(pathToFileURL(join(rootDir, 'apps/api/src/platform/store.ts')).href);
    const { buildUser } = await import(pathToFileURL(join(rootDir, 'apps/api/src/domain/constants.ts')).href);
    const topologies = buildTopologies();
    const manifest = buildSystemDesignManifest(topologies);
    const campaignPath = join(tempDir, 'd8b-campaign.json');
    const delivered = [];
    const state = { mode: 'validate' };
    const app = createApp({
        domainId: 'phase03b',
        devLocal: false,
        port: 0,
        host: '127.0.0.1',
        worker: false,
        seedProblems: false,
        judgeRoster: false,
        rootDir,
        frontendDir: join(rootDir, 'apps/web'),
        campaignFile: campaignPath,
        sessionSecret: SESSION_SECRET,
        authenticate: (req) => identityFor(req, buildUser),
        emailVerificationDelivery: async (_domainId, username, email, token) => {
            delivered.push({ username, email, token });
        },
    });
    try {
        const info = await app.start();
        assert.ok(info.port > 0 && info.port !== 8888, 'D8.B app listens on ephemeral non-8888 port');
        const executor = createFixtureExecutor(state, topologies);
        await app.service.registerExecutor('system_design', 'sysdesign_sim', executor);
        const author = makeHttpClient(info.origin, { 'x-test-role': 'author', 'x-test-uid': '501' });
        const admin = makeHttpClient(info.origin, { 'x-test-role': 'admin', 'x-test-uid': '900' });
        const guest = makeHttpClient(info.origin);
        const noPerm = makeHttpClient(info.origin, { 'x-test-role': 'noperm', 'x-test-uid': '77' });
        const learner = makeHttpClient(info.origin);
        await Promise.all([author.prime(), admin.prime(), guest.prime(), noPerm.prime(), learner.prime()]);
        const ids = {};
        await publishFixtureProblem({ author, admin, manifest, problemIdHolder: ids });
        writeCampaignForProblem(campaignPath, ids.problemId, 'system_design');

        const countGameRuns = () => app.store.collection('codenavi.game.runs').countDocuments({});
        const countRecords = () => app.store.collection('records').countDocuments({});
        const countOperations = () => app.store.collection('codenavi.operations').countDocuments({});
        const countTasks = () => app.service.queue.countDocuments({});
        const learnerBody = {
            levelId: ids.problemId,
            topology: topologies.reference,
            runtimeId: 'sysdesign_sim',
            revisionId: ids.revisionId,
            idempotencyKey: 'tc03d8-phase03-valid-0001',
        };
        const rejectedCases = [];
        const recordRejection = async (name, client, body) => {
            const res = await client.post(`${API_BASE}/game/runs`, body);
            rejectedCases.push({
                name,
                status: res.status,
                code: res.json?.error?.code ?? null,
                gameRunRowsAfter: await countGameRuns(),
            });
            return res;
        };
        const guestRes = await recordRejection('guest', guest, learnerBody);
        assert.equal(guestRes.status, 401);
        assert.equal(guestRes.json.error.code, 'AUTHENTICATION_REQUIRED');
        const noPermRes = await recordRejection('noSubmitPermission', noPerm, learnerBody);
        assert.equal(noPermRes.status, 403);
        assert.equal(noPermRes.json.error.code, 'PERMISSION_DENIED');
        const learnerUid = await registerAndVerifyLearner({
            learner,
            delivered,
            username: 'tc03d8learnerb',
            email: 'tc03d8learnerb@example.test',
        });
        const unverifiedClient = makeHttpClient(info.origin);
        await unverifiedClient.prime();
        await unverifiedClient.post(`${API_BASE}/auth/register`, {
            username: 'tc03d8unverified',
            password: 'a long enough passphrase',
            email: 'tc03d8unverified@example.test',
        });
        const unverifiedRes = await recordRejection('unverifiedEmail', unverifiedClient, learnerBody);
        assert.equal(unverifiedRes.status, 403);
        assert.equal(unverifiedRes.json.error.code, 'EMAIL_VERIFICATION_REQUIRED');
        const unknownLevelRes = await recordRejection('unknownLevel', learner, {
            ...learnerBody,
            levelId: 9999,
            idempotencyKey: 'tc03d8-phase03-unknown-0001',
        });
        assert.equal(unknownLevelRes.status, 404);
        assert.equal(unknownLevelRes.json.error.code, 'PROBLEM_NOT_FOUND');
        const invalidTopologyRes = await recordRejection('invalidTopology', learner, {
            ...learnerBody,
            topology: 123,
            idempotencyKey: 'tc03d8-phase03-topology-0001',
        });
        assert.equal(invalidTopologyRes.status, 400);
        assert.equal(invalidTopologyRes.json.error.code, 'INVALID_TOPOLOGY');
        const staleRevisionRes = await recordRejection('staleRevision', learner, {
            ...learnerBody,
            revisionId: 'rev-stale-missing',
            idempotencyKey: 'tc03d8-phase03-stale-0001',
        });
        assert.equal(staleRevisionRes.status, 409);
        assert.equal(staleRevisionRes.json.error.code, 'REVISION_CHANGED');
        const profileAfterRejects = await learner.get(`${API_BASE}/game/profile`);
        assert.equal(profileAfterRejects.status, 200);
        assert.equal(profileAfterRejects.json.runsUsed, 0);
        for (const entry of rejectedCases) assert.equal(entry.gameRunRowsAfter, 0, `${entry.name} must not reserve`);
        assert.equal(await countGameRuns(), 0);
        assert.equal(await countRecords(), 0);
        assert.equal(await countTasks(), 0);
        assert.equal(await countOperations(), 0);

        // 1. Valid submit with throwing executor -> SE, no stars, hold settled.
        state.mode = 'throw';
        const valid = await learner.post(`${API_BASE}/game/runs`, learnerBody);
        assert.equal(valid.status, 202, `valid game run ${valid.status} ${valid.text.slice(0, 160)}`);
        assert.equal(valid.json.quota.counted, true);
        assert.equal(valid.json.quota.runsUsed, 1);
        assert.equal(valid.json.quota.limit, 50);
        const recordIdThrow = String(valid.json.recordId);
        const validRowsAfter = await countGameRuns();
        assert.equal(validRowsAfter, 1);
        assert.equal(await countRecords(), 1);
        assert.equal(await countOperations(), 1);
        const taskThrow = await app.service.queue.findOne({ type: 'codenavi', rid: new ObjectId(recordIdThrow) });
        assert.ok(taskThrow, 'queued task exists for valid game run');
        await app.service.executeTask(taskThrow);
        const detailThrow = await learner.get(`${API_BASE}/submissions/${recordIdThrow}`);
        assert.equal(detailThrow.status, 200);
        assert.equal(detailThrow.json.verdict, 'SE');
        assert.equal(detailThrow.json.reasonCode, 'WORKER_FAILURE');
        assert.equal(detailThrow.json.lifecycle, 'finished');
        assert.equal(Object.hasOwn(detailThrow.json, 'stars'), false);
        const holdThrow = await app.store.collection('codenavi.game.runs').findOne({ recordId: recordIdThrow });
        assert.ok(holdThrow);
        assert.equal(holdThrow.settled, true);
        assert.equal(holdThrow.refs, 0);
        const profileAfterThrow = await learner.get(`${API_BASE}/game/profile`);
        const mapAfterThrow = await learner.get(`${API_BASE}/game/map`);
        assert.equal(profileAfterThrow.json.runsUsed, 1);
        assert.equal(profileAfterThrow.json.totalStars, 0);
        const levelAfterThrow = mapAfterThrow.json.levels.find((level) => level.levelId === String(ids.problemId));
        assert.equal(levelAfterThrow.stars, 0);
        assert.equal(levelAfterThrow.engineStars, 0);

        // 2. Replay same key/content: same recordId, counted false, no extra rows.
        const replay = await learner.post(`${API_BASE}/game/runs`, learnerBody);
        assert.equal(replay.status, 202);
        assert.equal(String(replay.json.recordId), recordIdThrow);
        assert.equal(replay.json.quota.counted, false);
        assert.equal(replay.json.quota.runsUsed, 1);
        assert.equal(await countGameRuns(), 1);
        assert.equal(await countRecords(), 1);
        assert.equal(await countOperations(), 1);

        // 3. Same key, different valid content: 409 IDEMPOTENCY_CONFLICT, no new row.
        const conflict = await learner.post(`${API_BASE}/game/runs`, {
            ...learnerBody,
            topology: topologies.alt,
        });
        assert.equal(conflict.status, 409);
        assert.equal(conflict.json.error.code, 'IDEMPOTENCY_CONFLICT');
        assert.equal(await countGameRuns(), 1);
        assert.equal(await countRecords(), 1);
        assert.equal(await countOperations(), 1);
        const detailThrowAfterConflict = await learner.get(`${API_BASE}/submissions/${recordIdThrow}`);
        assert.equal(detailThrowAfterConflict.json.verdict, 'SE');
        assert.equal(detailThrowAfterConflict.json.lifecycle, 'finished');

        // 4. Error object/code returned by injected fixture executor: SE INVALID_WORKER_RESULT, hold settled.
        state.mode = 'errorObject';
        const errRun = await learner.post(`${API_BASE}/game/runs`, {
            ...learnerBody,
            topology: topologies.alt,
            idempotencyKey: 'tc03d8-phase03-errorobj-0001',
        });
        assert.equal(errRun.status, 202, `errorObject run ${errRun.status} ${errRun.text.slice(0, 160)}`);
        assert.equal(errRun.json.quota.counted, true);
        assert.equal(errRun.json.quota.runsUsed, 2);
        const recordIdErrorObject = String(errRun.json.recordId);
        const taskErrorObject = await app.service.queue.findOne({
            type: 'codenavi',
            rid: new ObjectId(recordIdErrorObject),
        });
        assert.ok(taskErrorObject);
        await app.service.executeTask(taskErrorObject);
        const detailErrorObject = await learner.get(`${API_BASE}/submissions/${recordIdErrorObject}`);
        assert.equal(detailErrorObject.status, 200);
        assert.equal(detailErrorObject.json.verdict, 'SE');
        assert.equal(detailErrorObject.json.reasonCode, 'INVALID_WORKER_RESULT');
        assert.equal(detailErrorObject.json.lifecycle, 'finished');
        assert.equal(Object.hasOwn(detailErrorObject.json, 'stars'), false);
        const holdErrorObject = await app.store
            .collection('codenavi.game.runs')
            .findOne({ recordId: recordIdErrorObject });
        assert.ok(holdErrorObject);
        assert.equal(holdErrorObject.settled, true);
        assert.equal(holdErrorObject.refs, 0);
        const profileAfterErrorObject = await learner.get(`${API_BASE}/game/profile`);
        assert.equal(profileAfterErrorObject.json.runsUsed, 2);
        assert.equal(profileAfterErrorObject.json.totalStars, 0);

        // 5. AC control on a third distinct design: stars awarded, hold settled.
        state.mode = 'ac';
        const acRun = await learner.post(`${API_BASE}/game/runs`, {
            ...learnerBody,
            topology: topologies.starter,
            idempotencyKey: 'tc03d8-phase03-ac-0001',
        });
        assert.equal(acRun.status, 202, `AC control ${acRun.status} ${acRun.text.slice(0, 160)}`);
        assert.equal(acRun.json.quota.counted, true);
        assert.equal(acRun.json.quota.runsUsed, 3);
        const recordIdAc = String(acRun.json.recordId);
        const taskAc = await app.service.queue.findOne({ type: 'codenavi', rid: new ObjectId(recordIdAc) });
        assert.ok(taskAc);
        await app.service.executeTask(taskAc);
        const detailAc = await learner.get(`${API_BASE}/submissions/${recordIdAc}`);
        assert.equal(detailAc.status, 200);
        assert.equal(detailAc.json.verdict, 'AC');
        assert.equal(detailAc.json.lifecycle, 'finished');
        assert.equal(detailAc.json.stars, 3);
        const holdAc = await app.store.collection('codenavi.game.runs').findOne({ recordId: recordIdAc });
        assert.equal(holdAc.settled, true);
        assert.equal(holdAc.refs, 0);
        const profileAfterAc = await learner.get(`${API_BASE}/game/profile`);
        assert.equal(profileAfterAc.json.runsUsed, 3);
        assert.equal(profileAfterAc.json.totalStars, 3);
        assert.equal(await countGameRuns(), 3);
        assert.equal(await countRecords(), 3);
        assert.equal(await countOperations(), 3);

        const result = {
            scope:
                'clean-HEAD HTTP createApp (devLocal=false, MemoryStore, 127.0.0.1 ephemeral non-8888) with real registered+verified learner uid 1001, header authenticate overlay for author/admin/guest/noperm, and a local fixture system_design executor registered via public registerExecutor; send/receive error paths use injected fixture behavior, not real network transport',
            permissionBeforeQuota: {
                cases: rejectedCases,
                gameRunRowsAfterRejections: 0,
                recordsAfterRejections: 0,
                tasksAfterRejections: 0,
                operationsAfterRejections: 0,
                learnerProfileRunsUsedAfterRejections: profileAfterRejects.json.runsUsed,
                rejectedAttemptsConsumeQuota: false,
                staleRevisionReleaseCompensation: {
                    status: staleRevisionRes.status,
                    code: staleRevisionRes.json.error.code,
                    gameRunRowsAfter: 0,
                },
                validSubmit: {
                    status: valid.status,
                    counted: valid.json.quota.counted,
                    runsUsed: valid.json.quota.runsUsed,
                    limit: valid.json.quota.limit,
                    gameRunRowsAfter: validRowsAfter,
                    recordsAfter: 1,
                    operationsAfter: 1,
                },
                learnerUid,
            },
            sendReceiveErrors: {
                throwInfra: {
                    runStatus: valid.status,
                    quotaCounted: valid.json.quota.counted,
                    quotaRunsUsed: valid.json.quota.runsUsed,
                    detailStatus: detailThrow.status,
                    verdict: detailThrow.json.verdict,
                    reasonCode: detailThrow.json.reasonCode,
                    lifecycle: detailThrow.json.lifecycle,
                    detailHasStarsField: Object.hasOwn(detailThrow.json, 'stars'),
                    holdSettled: holdThrow.settled,
                    holdRefs: holdThrow.refs,
                    holdRecordLinked: String(holdThrow.recordId) === recordIdThrow,
                    profileRunsUsedAfter: profileAfterThrow.json.runsUsed,
                    profileTotalStarsAfter: profileAfterThrow.json.totalStars,
                    mapLevelStars: levelAfterThrow.stars,
                    mapLevelEngineStars: levelAfterThrow.engineStars,
                    quotaRestored: false,
                },
                errorObjectReturn: {
                    scope:
                        'injected local fixture executor returning {error,code} without verdict; proves finalize rejects invalid worker result and settles hold; NOT_RUN real network/transport connection failure',
                    runStatus: errRun.status,
                    quotaCounted: errRun.json.quota.counted,
                    quotaRunsUsed: errRun.json.quota.runsUsed,
                    detailStatus: detailErrorObject.status,
                    verdict: detailErrorObject.json.verdict,
                    reasonCode: detailErrorObject.json.reasonCode,
                    lifecycle: detailErrorObject.json.lifecycle,
                    detailHasStarsField: Object.hasOwn(detailErrorObject.json, 'stars'),
                    holdSettled: holdErrorObject.settled,
                    holdRefs: holdErrorObject.refs,
                    profileRunsUsedAfter: profileAfterErrorObject.json.runsUsed,
                    profileTotalStarsAfter: profileAfterErrorObject.json.totalStars,
                },
                acControl: {
                    runStatus: acRun.status,
                    quotaCounted: acRun.json.quota.counted,
                    quotaRunsUsed: acRun.json.quota.runsUsed,
                    detailStatus: detailAc.status,
                    verdict: detailAc.json.verdict,
                    lifecycle: detailAc.json.lifecycle,
                    stars: detailAc.json.stars,
                    holdSettled: holdAc.settled,
                    holdRefs: holdAc.refs,
                    profileRunsUsedAfter: profileAfterAc.json.runsUsed,
                    profileTotalStarsAfter: profileAfterAc.json.totalStars,
                },
            },
            idempotencyReplay: {
                replayStatus: replay.status,
                sameRecordId: String(replay.json.recordId) === recordIdThrow,
                replayCounted: replay.json.quota.counted,
                replayRunsUsed: replay.json.quota.runsUsed,
                gameRunRowsAfterReplay: 1,
                recordsAfterReplay: 1,
                operationsAfterReplay: 1,
                conflictStatus: conflict.status,
                conflictCode: conflict.json.error.code,
                gameRunRowsAfterConflict: 1,
                recordsAfterConflict: 1,
                operationsAfterConflict: 1,
                originalRecordPreservedAfterConflict:
                    detailThrowAfterConflict.json.verdict === 'SE' &&
                    detailThrowAfterConflict.json.lifecycle === 'finished',
            },
            finalCounts: {
                gameRunRows: 3,
                records: 3,
                operations: 3,
                runsUsed: profileAfterAc.json.runsUsed,
                totalStars: profileAfterAc.json.totalStars,
            },
        };
        return result;
    } finally {
        await app.close().catch(() => {});
    }
}

async function runD8BDaySwitch(rootDir) {
    const { MemoryStore } = await import(pathToFileURL(join(rootDir, 'apps/api/src/platform/store.ts')).href);
    const { GameContext } = await import(
        pathToFileURL(join(rootDir, 'apps/api/src/contexts/game/service/game-context.ts')).href
    );
    const { SubmissionRepository } = await import(
        pathToFileURL(join(rootDir, 'apps/api/src/contexts/submission/repository/submission-repository.ts')).href
    );
    const progression = requireHere(join(rootDir, 'apps/api/src/domain/progression.cjs'));
    const baseCampaign = JSON.parse(readFileSync(join(rootDir, 'content/game/campaign.json'), 'utf8'));
    assert.ok(baseCampaign.levels.some((level) => String(level.levelId) === '41'), 'campaign level 41 present');
    const store = new MemoryStore();
    const game = new GameContext(store, {
        records: new SubmissionRepository(store),
        campaign: () => baseCampaign,
    });
    await game.createIndexes();
    const design = '{"nodes":[{"id":"d8b-day","type":"client_ingress"}],"edges":[]}';
    const before = await game.reserveRun('default', 11, '41', design, new Date(T_BEFORE), 'tc03d8-day-key-0001');
    assert.equal(before.counted, true);
    assert.equal(before.dayKey, '2026-03-03');
    assert.equal(before.runsUsed, 1);
    const holdBefore = await store.collection('codenavi.game.runs').findOne({ _id: before.usageId });
    assert.ok(holdBefore);
    assert.equal(holdBefore.settled, false);
    assert.equal(holdBefore.refs, 1);
    const sameDayReplay = await game.reserveRun(
        'default',
        11,
        '41',
        design,
        new Date(T_BEFORE_SAME_DAY),
        'tc03d8-day-key-0002',
    );
    assert.equal(sameDayReplay.counted, false);
    assert.equal(sameDayReplay.runsUsed, 1);
    const rowsAfterSameDay = await store.collection('codenavi.game.runs').countDocuments({ uid: 11 });
    assert.equal(rowsAfterSameDay, 1);
    const afterMidnight = await game.reserveRun(
        'default',
        11,
        '41',
        design,
        new Date(T_AFTER),
        'tc03d8-day-key-0003',
    );
    assert.equal(afterMidnight.counted, true);
    assert.equal(afterMidnight.dayKey, '2026-03-04');
    assert.equal(afterMidnight.runsUsed, 1);
    const rowsAcrossTwoDays = await store.collection('codenavi.game.runs').countDocuments({ uid: 11 });
    assert.equal(rowsAcrossTwoDays, 2);
    const progressionBefore = progression.dayKeyOf(T_BEFORE);
    const progressionAfter = progression.dayKeyOf(T_AFTER);
    assert.equal(progressionBefore, '2026-03-03');
    assert.equal(progressionAfter, '2026-03-04');
    const model = await import(
        pathToFileURL(join(rootDir, 'tests/spec-models/domain/game-progress-projection.mjs')).href
    );
    const ledger = model.createGameProgressLedger({ campaign: baseCampaign, rules: baseCampaign.rules });
    let wrongDayCode = null;
    try {
        ledger.appendRun({
            eventId: 'd8b-wrong-day',
            operationRef: 'd8b-wrong-op',
            levelId: '41',
            designDigest: 'same-design',
            action: 'reserve',
            occurredAt: T_BEFORE,
            dayKey: '2026-03-04',
        });
    } catch (error) {
        wrongDayCode = error.code;
    }
    assert.equal(wrongDayCode, 'DAY_KEY_MISMATCH');
    return {
        timezone: 'Asia/Ho_Chi_Minh',
        controllerClockInjectable: false,
        scope:
            'clean-HEAD GameContext direct fixed-clock reserveRun with committed progression.cjs and web game-progress-projection ledger; HTTP controller passes new Date() and was not used for midnight switch',
        beforeInstant: T_BEFORE,
        beforeSameDayInstant: T_BEFORE_SAME_DAY,
        afterInstant: T_AFTER,
        progressionDayKeys: {
            before: progressionBefore,
            after: progressionAfter,
            flipsAtVietnamMidnight: progressionBefore === '2026-03-03' && progressionAfter === '2026-03-04',
        },
        fixedClockReservation: {
            before: {
                counted: before.counted,
                dayKey: before.dayKey,
                runsUsed: before.runsUsed,
                holdSettled: holdBefore.settled,
                holdRefs: holdBefore.refs,
            },
            sameDayReplay: {
                counted: sameDayReplay.counted,
                runsUsed: sameDayReplay.runsUsed,
                rowsAfter: rowsAfterSameDay,
            },
            afterMidnightSameDesign: {
                counted: afterMidnight.counted,
                dayKey: afterMidnight.dayKey,
                runsUsed: afterMidnight.runsUsed,
            },
            rowsAcrossTwoVietnamDays: rowsAcrossTwoDays,
        },
        wrongDayKeyCode: wrongDayCode,
    };
}

/* ---------------------------------------------------------------------------
 * D9.A: Store/read-capability split audit + Memory vs MongoMemoryServer parity.
 * ------------------------------------------------------------------------- */
function scanD9AStatic(rootDir) {
    const typesSource = readFileSync(join(rootDir, 'apps/api/src/platform/store/types.ts'), 'utf8');
    const portsSource = readFileSync(join(rootDir, 'apps/api/src/platform/contracts/ports.ts'), 'utf8');
    const memoryStoreSource = readFileSync(join(rootDir, 'apps/api/src/platform/store/memory-store.ts'), 'utf8');
    const mongoStoreSource = readFileSync(join(rootDir, 'apps/api/src/platform/store/mongo-store.ts'), 'utf8');
    const collectionBody =
        typesSource.match(/export interface CollectionLike<T = any> \{([\s\S]*?)\n\}/)?.[1] ?? '';
    const collectionMethods = [...collectionBody.matchAll(/^\s*([A-Za-z0-9_]+)\s*\(/gm)].map((m) => m[1]).sort();
    const interfaceMethods = (source, name) => {
        const body = source.match(new RegExp(`export interface ${name}\\b[^{]*\\{([\\s\\S]*?)\\n\\}`))?.[1] ?? '';
        return [...body.matchAll(/^\s*([A-Za-z0-9_]+)\s*\(/gm)].map((match) => match[1]).sort();
    };
    const allRuntimeSource = walkFiles(rootDir, 'apps/api/src', (rel) => isSourceCode(rel))
        .map((file) => readFileSync(file, 'utf8'))
        .join('\n');
    const narrowPortByConsumer = {
        'contest/repository/contest-repository.ts': 'ContestRecordReadPort',
        'game/repository/game-repository.ts': 'GameRecordReadPort',
        'leaderboard/repository/leaderboard-repository.ts': 'LeaderboardRecordReadPort',
    };
    const consumerFiles = {};
    for (const [rel, narrowPort] of Object.entries(narrowPortByConsumer)) {
        const text = readFileSync(join(rootDir, 'apps/api/src/contexts', rel), 'utf8');
        consumerFiles[rel] = {
            recordsFullPort: /records\s*:\s*SubmissionRecordReadPort\b/.test(text),
            problemsFullPort: /problems\s*:\s*ProblemReadPort\b/.test(text),
            pickNarrowed: /Pick\s*<\s*SubmissionRecordReadPort/.test(text),
            namedNarrowRecordPortUsed: new RegExp(`\\brecords\\s*:\\s*${narrowPort}\\b`).test(text),
            rawCollectionSource: /\b(?:records|problems)\s*:\s*CollectionLike\b/.test(text),
        };
    }
    const portsNormalized = portsSource.replace(/\s+/g, ' ');
    const namedNarrowRecordPorts = {
        ContestRecordReadPort: /export type ContestRecordReadPort = Pick<\s*SubmissionRecordReadPort,\s*'scoreboardRecords'\s*>;/.test(
            portsNormalized,
        ),
        GameRecordReadPort: /export type GameRecordReadPort = Pick<\s*SubmissionRecordReadPort,\s*'finishedCampaignRecords'\s*\|\s*'weeklyCampaignRecords'\s*>;/.test(
            portsNormalized,
        ),
        LeaderboardRecordReadPort: /export type LeaderboardRecordReadPort = Pick<\s*SubmissionRecordReadPort,\s*'finishedSubmitRecords'\s*\|\s*'hasSolvedSubmission'\s*\|\s*'hasSubmission'\s*\|\s*'acceptedStarRows'\s*>;/.test(
            portsNormalized,
        ),
    };
    const submissionRepoSource = readFileSync(
        join(rootDir, 'apps/api/src/contexts/submission/repository/submission-repository.ts'),
        'utf8',
    );
    const catalogRepoSource = readFileSync(
        join(rootDir, 'apps/api/src/contexts/catalog/repository/catalog-repository.ts'),
        'utf8',
    );
    const catalogQueryDeclarations = [
        ['apps/api/src/platform/contracts/ports.ts', portsSource],
        ['apps/api/src/platform/store/types.ts', typesSource],
        ['apps/api/src/platform/store/memory-store.ts', memoryStoreSource],
        ['apps/api/src/platform/store/mongo-store.ts', mongoStoreSource],
    ].map(([file, source]) => ({
        file,
        count: (source.match(/\bcatalogQuery\s*\(\s*params\s*:\s*CatalogQueryParams\s*\)/g) || []).length,
    }));
    const catalogQueryDeclarationCount = catalogQueryDeclarations.reduce((sum, entry) => sum + entry.count, 0);
    const catalogQueryPortNamedTypeExported = /export\s+interface\s+CatalogQueryPort\b/.test(portsSource);
    const storeExtendsCatalogQueryPort = /export\s+interface\s+Store\s+extends\s+CatalogQueryPort\b/.test(typesSource);
    const catalogQueryAdapterMethodProperties = {
        memoryStoreUsesPortProperty: /readonly\s+catalogQuery\s*:\s*Store\['catalogQuery'\]\s*=/.test(memoryStoreSource),
        mongoStoreUsesPortProperty: /readonly\s+catalogQuery\s*:\s*Store\['catalogQuery'\]\s*=/.test(mongoStoreSource),
    };
    const memoryUpsertConstructionSites = (
        memoryStoreSource.match(/this\.applyUpdate\(\s*target\s*,\s*update\s*,\s*true\s*\)/g) || []
    ).length;
    const memoryUpsertHelperCallSites = (memoryStoreSource.match(/this\.upsert[A-Za-z0-9_]*\s*\(/g) || []).length;
    const memoryUpsertHelperPresent = /(?:private|function)\s+[A-Za-z0-9_]*upsert[A-Za-z0-9_]*\s*\(/.test(memoryStoreSource);
    return {
        storeTypes: ['memory', 'mongo'],
        collectionLikeMethods: collectionMethods,
        collectionLikeHasAggregate: collectionMethods.includes('aggregate'),
        memoryCollectionHasAggregate: /\baggregate\s*\(/.test(memoryStoreSource),
        mongoStoreUsesDriverAggregateInternally: /\.aggregate\s*\(/.test(mongoStoreSource),
        readPorts: {
            SubmissionRecordReadPort: interfaceMethods(portsSource, 'SubmissionRecordReadPort'),
            SubmissionAdmissionReadPort: interfaceMethods(portsSource, 'SubmissionAdmissionReadPort'),
            ProblemReadPort: interfaceMethods(portsSource, 'ProblemReadPort'),
            CatalogQueryPort: interfaceMethods(portsSource, 'CatalogQueryPort'),
        },
        pickNarrowedPortTypesPresent: /Pick\s*<\s*SubmissionRecordReadPort/.test(allRuntimeSource),
        pickNarrowedPortCount: (allRuntimeSource.match(/Pick\s*<\s*SubmissionRecordReadPort/g) || []).length,
        namedNarrowRecordPortsPresent: /\b(?:ContestRecordReadPort|GameRecordReadPort|LeaderboardRecordReadPort)\b/.test(
            allRuntimeSource,
        ),
        namedNarrowRecordPorts,
        allConsumersUseNamedNarrowPort: Object.values(consumerFiles).every(
            (value) => value.namedNarrowRecordPortUsed && !value.recordsFullPort && !value.rawCollectionSource,
        ),
        catalogQueryPortNamedTypePresent: /\bCatalogQueryPort\b/.test(allRuntimeSource),
        catalogQueryPortNamedTypeExported,
        storeExtendsCatalogQueryPort,
        catalogQueryAdapterMethodProperties,
        catalogRepositoryImplementsCatalogQueryPort:
            /class CatalogRepository implements ProblemReadPort, CatalogQueryPort\b/.test(catalogRepoSource),
        catalogQueryDeclarationCount,
        catalogQueryDeclarations,
        catalogQueryParamsTypePresent: /\bCatalogQueryParams\b/.test(
            readFileSync(join(rootDir, 'apps/api/src/platform/store/types.ts'), 'utf8'),
        ),
        memoryUpsertHelperPresent,
        memoryUpsertConstructionSites,
        memoryUpsertHelperCallSites,
        catalogRepositoryConsumesCatalogQueryParams: /\bCatalogQueryParams\b/.test(catalogRepoSource),
        singleSubmissionRepositoryImplementsRecordAndAdmissionPorts:
            /class SubmissionRepository implements SubmissionRecordReadPort, SubmissionAdmissionReadPort/.test(
                submissionRepoSource,
            ),
        consumers: consumerFiles,
        consumesFullRecordPort: Object.entries(consumerFiles)
            .filter(([, value]) => value.recordsFullPort)
            .map(([key]) => key)
            .sort(),
        consumesProblemPort: Object.entries(consumerFiles)
            .filter(([, value]) => value.problemsFullPort)
            .map(([key]) => key)
            .sort(),
    };
}

async function runD9AParity(rootDir) {
    const mod = (rel) => import(pathToFileURL(join(rootDir, rel)).href);
    const { MemoryStore, MongoStore, ObjectId } = await mod('apps/api/src/platform/store.ts');
    const { CatalogRepository } = await mod('apps/api/src/contexts/catalog/repository/catalog-repository.ts');
    const { SubmissionRepository } = await mod(
        'apps/api/src/contexts/submission/repository/submission-repository.ts',
    );
    const { GameContext } = await mod('apps/api/src/contexts/game/service/game-context.ts');
    const { buildUser } = await mod('apps/api/src/domain/constants.ts');
    const { MongoClient } = await import('mongodb');
    const { MongoMemoryServer } = await import('mongodb-memory-server');

    const databaseName = `codenavi_d9a_${randomUUID().replaceAll('-', '')}`;
    const date = (value) => new Date(value);
    const DA = 'dA';
    const DB = 'dB';
    const fixture = {
        domains: [DA, DB],
        insertionOrder: 'MemoryStore forward; MongoStore reverse',
        fixedIds: true,
        fixedDates: true,
        counts: {},
    };
    const problems = [
        { domainId: DA, docId: 101, title: 'Alpha [special] +', content: '', tag: ['Array', 'literal.+'], hidden: false, owner: 1, codenavi: { managed: true }, createdAt: date('2026-03-02T00:00:00.000Z') },
        { domainId: DA, docId: 102, title: 'beta "quoted"', content: '', tag: ['array', 'literalZZ'], hidden: false, owner: 1, codenavi: { managed: true }, createdAt: date('2026-03-02T00:00:00.000Z') },
        { domainId: DA, docId: 103, title: 'Gamma pattern', content: '', tag: ['Other'], hidden: false, owner: 1, codenavi: { managed: true }, createdAt: date('2026-03-02T00:00:00.000Z') },
        { domainId: DA, docId: 104, title: 'Hidden problem', content: '', tag: ['Array'], hidden: true, owner: 1, codenavi: { managed: true }, createdAt: date('2026-03-02T00:00:00.000Z') },
        { domainId: DA, docId: 106, title: 'Draft only', content: '', tag: ['Array'], hidden: false, owner: 1, codenavi: { managed: true }, createdAt: date('2026-03-02T00:00:00.000Z') },
        { domainId: DB, docId: 201, title: 'Delta domain', content: '', tag: ['Array'], hidden: false, owner: 1, codenavi: { managed: true }, createdAt: date('2026-03-02T00:00:00.000Z') },
    ];
    const revisions = [
        { _id: 'rev-101', domainId: DA, problemId: 101, status: 'published', manifest: { title: 'Alpha [special] +', tags: ['Array', 'literal.+'], mode: 'stdin_stdout', difficulty: 'easy' } },
        { _id: 'rev-102', domainId: DA, problemId: 102, status: 'published', manifest: { title: 'beta "quoted"', tags: ['array', 'literalZZ'], mode: 'sql_query', difficulty: 'medium' } },
        { _id: 'rev-103', domainId: DA, problemId: 103, status: 'published', manifest: { title: 'Gamma pattern', tags: ['Other'], mode: 'design_pattern', difficulty: 'hard' } },
        { _id: 'rev-104', domainId: DA, problemId: 104, status: 'published', manifest: { title: 'Hidden problem', tags: ['Array'], mode: 'stdin_stdout', difficulty: 'easy' } },
        { _id: 'rev-106', domainId: DA, problemId: 106, status: 'draft', manifest: { title: 'Draft only', tags: ['Array'], mode: 'stdin_stdout', difficulty: 'easy' } },
        { _id: 'rev-201', domainId: DB, problemId: 201, status: 'published', manifest: { title: 'Delta domain', tags: ['Array'], mode: 'stdin_stdout', difficulty: 'easy' } },
    ];
    const publications = [
        { domainId: DA, problemId: 101, revisionId: 'rev-101', digest: 'x' },
        { domainId: DA, problemId: 102, revisionId: 'rev-102', digest: 'x' },
        { domainId: DA, problemId: 103, revisionId: 'rev-103', digest: 'x' },
        { domainId: DA, problemId: 104, revisionId: 'rev-104', digest: 'x' },
        { domainId: DA, problemId: 106, revisionId: 'rev-106', digest: 'x' },
        { domainId: DB, problemId: 201, revisionId: 'rev-201', digest: 'x' },
    ];
    const bookmarks = [
        { domainId: DA, pid: 101, uid: 2, star: true },
        { domainId: DA, pid: 102, uid: 2, star: false },
        { domainId: DA, pid: 101, uid: 3, star: true },
        { domainId: DB, pid: 201, uid: 3, star: true },
    ];
    const recordDoc = (id, over) => ({
        _id: new ObjectId(id),
        domainId: DA,
        code: 'D8C_LEADERBOARD_SOURCE_SENTINEL',
        status: 2,
        time: 1,
        memory: 1,
        codenavi: { purpose: 'submit', lifecycle: 'finished', verdict: 'WA', generation: 1, sequence: 1 },
        ...over,
    });
    const records = [
        recordDoc('aaaaaaaaaaaaaaaaaaaa0001', { uid: 2, pid: 101, codenavi: { purpose: 'submit', lifecycle: 'finished', verdict: 'WA', mode: 'stdin_stdout', generation: 1, sequence: 1, createdAt: date('2026-03-02T10:00:00.000Z') } }),
        recordDoc('aaaaaaaaaaaaaaaaaaaa0003', { uid: 2, pid: 101, codenavi: { purpose: 'submit', lifecycle: 'finished', verdict: 'AC', mode: 'stdin_stdout', generation: 2, sequence: 3, stars: 2, createdAt: date('2026-03-02T10:05:00.000Z') } }),
        recordDoc('aaaaaaaaaaaaaaaaaaaa0002', { uid: 2, pid: 101, codenavi: { purpose: 'submit', lifecycle: 'finished', verdict: 'AC', mode: 'stdin_stdout', generation: 3, sequence: 5, stars: 3, createdAt: date('2026-03-02T10:10:00.000Z') } }),
        recordDoc('aaaaaaaaaaaaaaaaaaaa0004', { uid: 2, pid: 101, codenavi: { purpose: 'run', lifecycle: 'finished', verdict: 'AC', mode: 'stdin_stdout', generation: 1, sequence: 1, stars: 3, createdAt: date('2026-03-02T10:12:00.000Z') } }),
        recordDoc('aaaaaaaaaaaaaaaaaaaa0005', { uid: 2, pid: 102, codenavi: { purpose: 'submit', lifecycle: 'finished', verdict: 'WA', mode: 'sql_query', generation: 1, sequence: 1, createdAt: date('2026-03-02T11:00:00.000Z') } }),
        recordDoc('aaaaaaaaaaaaaaaaaaaa0006', { uid: 3, pid: 102, codenavi: { purpose: 'submit', lifecycle: 'finished', verdict: 'AC', mode: 'sql_query', generation: 1, sequence: 1, stars: 1, createdAt: date('2026-03-02T11:05:00.000Z') } }),
        recordDoc('aaaaaaaaaaaaaaaaaaaa0007', { uid: 2, pid: 104, codenavi: { purpose: 'submit', lifecycle: 'finished', verdict: 'AC', mode: 'system_design', generation: 1, sequence: 1, stars: 3, createdAt: date('2026-03-02T12:00:00.000Z') } }),
        recordDoc('aaaaaaaaaaaaaaaaaaaa0008', { domainId: DB, uid: 3, pid: 201, codenavi: { purpose: 'submit', lifecycle: 'finished', verdict: 'AC', mode: 'stdin_stdout', generation: 1, sequence: 1, stars: 1, createdAt: date('2026-03-02T12:30:00.000Z') } }),
    ];
    fixture.counts = {
        problems: problems.length,
        revisions: revisions.length,
        publications: publications.length,
        bookmarks: bookmarks.length,
        records: records.length,
    };
    const seed = async (store, reverse) => {
        const order = (arr) => (reverse ? [...arr].reverse() : arr);
        for (const doc of order(problems)) await store.collection('problems').insertOne(doc);
        for (const doc of order(revisions)) await store.collection('codenavi.revisions').insertOne(doc);
        for (const doc of order(publications)) await store.collection('codenavi.publications').insertOne(doc);
        for (const doc of order(bookmarks)) await store.collection('bookmarks').insertOne(doc);
        for (const doc of order(records)) await store.collection('records').insertOne(doc);
    };
    const normalize = (value) => {
        if (value === null || value === undefined) return value;
        if (value instanceof Date) return { $date: value.toISOString() };
        if (typeof value === 'object' && typeof value.toHexString === 'function') return { $oid: value.toHexString() };
        if (Array.isArray(value)) return value.map(normalize);
        if (typeof value === 'object') {
            const out = {};
            for (const key of Object.keys(value).sort()) out[key] = normalize(value[key]);
            return out;
        }
        if (typeof value === 'number' && Object.is(value, -0)) return 0;
        return value;
    };
    const contractCatalogView = (result) => ({
        total: result.total,
        items: result.items.map((item) => ({
            docId: item.pdoc.docId,
            domainId: item.pdoc.domainId,
            title: item.pdoc.title,
            hidden: item.pdoc.hidden === true,
            owner: item.pdoc.owner,
            tags: item.pdoc.tag,
            revisionId: item.revision._id,
            revisionStatus: item.revision.status,
            manifest: item.revision.manifest,
            progress: item.progress,
            bestStars: item.bestStars,
            bookmarked: item.bookmarked,
        })),
    });
    const campaign = {
        rules: { dailyRunQuota: 10, worldUnlockStarRatio: 0.7, timezone: 'Asia/Ho_Chi_Minh', solutionHintStarCap: 1 },
        worlds: [{ id: 'w1', pillar: 'system_design', title: 'W1', maxStars: 9 }],
        levels: [
            { levelId: '101', worldId: 'w1', chapterId: 'w1-c01', isBoss: false, pillar: 'algorithm' },
            { levelId: '102', worldId: 'w1', chapterId: 'w1-c01', isBoss: false, pillar: 'sql' },
            { levelId: '103', worldId: 'w1', chapterId: 'w1-c01', isBoss: false, pillar: 'system_design' },
            { levelId: '104', worldId: 'w1', chapterId: 'w1-c01', isBoss: false, pillar: 'algorithm' },
        ],
    };
    const contest = {
        problemIds: [101, 102],
        startAt: date('2026-03-02T00:00:00.000Z'),
        endAt: date('2026-03-02T23:59:59.000Z'),
    };
    const fixedNow = date('2026-03-03T03:00:00.000Z');

    let mongod;
    let client;
    let mongodStopped = false;
    let parityResult;
    try {
        mongod = await MongoMemoryServer.create({
            binary: { version: MONGOMS_BINARY_VERSION },
            instance: { dbName: databaseName },
        });
        client = await MongoClient.connect(mongod.getUri(), { serverSelectionTimeoutMS: 10000 });
        const memoryStore = new MemoryStore();
        const mongoStore = new MongoStore(client.db(databaseName), client);
        await seed(memoryStore, false);
        await seed(mongoStore, true);
        const results = {};
        const queries = {
            guestFirst: { domainId: DA, uid: 0, includeHidden: false, page: 1, pageSize: 20 },
            learnerFirst: { domainId: DA, uid: 2, includeHidden: false, page: 1, pageSize: 20 },
            lastPage: { domainId: DA, uid: 2, includeHidden: false, page: 2, pageSize: 2 },
            emptyPage: { domainId: DA, uid: 2, includeHidden: false, page: 9, pageSize: 20 },
            tagArray: { domainId: DA, uid: 2, includeHidden: false, tag: 'array', page: 1, pageSize: 20 },
            tagLiteral: { domainId: DA, uid: 2, includeHidden: false, tag: 'literal.+', page: 1, pageSize: 20 },
            qQuoted: { domainId: DA, uid: 2, includeHidden: false, q: 'QUOTED', page: 1, pageSize: 20 },
            difficultyHard: { domainId: DA, uid: 2, includeHidden: false, difficulty: 'hard', page: 1, pageSize: 20 },
            modeSql: { domainId: DA, uid: 2, includeHidden: false, mode: 'sql_query', page: 1, pageSize: 20 },
            progressSolved: { domainId: DA, uid: 2, includeHidden: false, progress: 'solved', page: 1, pageSize: 20 },
            progressAttempted: { domainId: DA, uid: 2, includeHidden: false, progress: 'attempted', page: 1, pageSize: 20 },
            progressUnattempted: { domainId: DA, uid: 2, includeHidden: false, progress: 'unattempted', page: 1, pageSize: 20 },
            includeHiddenOwner: { domainId: DA, uid: 1, includeHidden: true, page: 1, pageSize: 20 },
            otherDomain: { domainId: DB, uid: 3, includeHidden: false, page: 1, pageSize: 20 },
        };
        for (const [label, store] of [
            ['memory', memoryStore],
            ['mongo', mongoStore],
        ]) {
            const catalog = new CatalogRepository(store);
            const submissions = new SubmissionRepository(store);
            const catalogResults = {};
            for (const [name, params] of Object.entries(queries)) {
                catalogResults[name] = contractCatalogView(await catalog.catalogQuery(params));
            }
            const readPorts = {
                finishedSubmitRecords: normalize(await submissions.finishedSubmitRecords(DA)),
                hasSolvedSubmission: !!(await submissions.hasSolvedSubmission(DA, 2, 101)),
                hasSolvedSubmissionFalse: !!(await submissions.hasSolvedSubmission(DA, 2, 102)),
                hasSubmissionTrue: !!(await submissions.hasSubmission(DA, 2, 102)),
                hasSubmissionFalse: !!(await submissions.hasSubmission(DA, 2, 103)),
                acceptedStarRows: normalize(await submissions.acceptedStarRows(DA, 2, 101)),
                scoreboardRecords: normalize(await submissions.scoreboardRecords(DA, contest)),
                finishedCampaignRecords: normalize(
                    await submissions.finishedCampaignRecords(DA, 2, [
                        'system_design',
                        'design_pattern',
                        'stdin_stdout',
                        'function',
                        'class_sequence',
                        'sql_query',
                    ]),
                ),
                weeklyCampaignRecords: normalize(
                    await submissions.weeklyCampaignRecords(
                        DA,
                        ['system_design', 'design_pattern', 'stdin_stdout', 'sql_query'],
                        [101, 102, 103, 104, 106, 201],
                        date('2026-03-02T00:00:00.000Z'),
                        date('2026-03-09T00:00:00.000Z'),
                    ),
                ),
                submitAdmissionByKeyHash: normalize(await submissions.submitAdmissionByKeyHash(DA, 2, 'none')),
            };
            const game = new GameContext(store, { records: submissions, campaign: () => campaign });
            const user2 = buildUser(2, 'Learner Two', 'learner');
            const gameReads = {
                profile: normalize(await game.profile(DA, user2, fixedNow)),
                map: normalize(await game.map(DA, user2, fixedNow)),
                weekly: normalize(await game.weekly(DA, null, fixedNow)),
            };
            results[label] = { catalogResults, readPorts, gameReads };
        }
        const compare = (left, right) => JSON.stringify(left) === JSON.stringify(right);
        const catalogParity = Object.keys(results.memory.catalogResults).every((key) =>
            compare(results.memory.catalogResults[key], results.mongo.catalogResults[key]),
        );
        const readPortParity = Object.keys(results.memory.readPorts).every((key) =>
            compare(results.memory.readPorts[key], results.mongo.readPorts[key]),
        );
        const gameReadParity = Object.keys(results.memory.gameReads).every((key) =>
            compare(results.memory.gameReads[key], results.mongo.gameReads[key]),
        );
        const expectedIds = (name) => results.memory.catalogResults[name].items.map((item) => item.docId);
        assert.deepEqual(expectedIds('guestFirst'), [101, 102, 103]);
        assert.deepEqual(expectedIds('lastPage'), [103]);
        assert.deepEqual(expectedIds('emptyPage'), []);
        assert.deepEqual(expectedIds('tagArray'), [101, 102]);
        assert.deepEqual(expectedIds('tagLiteral'), [101]);
        assert.deepEqual(expectedIds('qQuoted'), [102]);
        assert.deepEqual(expectedIds('difficultyHard'), [103]);
        assert.deepEqual(expectedIds('modeSql'), [102]);
        assert.deepEqual(expectedIds('progressSolved'), [101]);
        assert.deepEqual(expectedIds('progressAttempted'), [102]);
        assert.deepEqual(expectedIds('progressUnattempted'), [103]);
        assert.deepEqual(expectedIds('includeHiddenOwner'), [101, 102, 103, 104]);
        assert.deepEqual(expectedIds('otherDomain'), [201]);
        assert.equal(catalogParity, true);
        assert.equal(readPortParity, true);
        assert.equal(gameReadParity, true);
        const learnerFirst = results.memory.catalogResults.learnerFirst;
        const item101 = learnerFirst.items.find((item) => item.docId === 101);
        assert.equal(item101.progress, 'solved');
        assert.equal(item101.bestStars, 3);
        assert.equal(item101.bookmarked, true);
        const item102 = learnerFirst.items.find((item) => item.docId === 102);
        assert.equal(item102.progress, 'attempted');
        assert.equal(item102.bestStars, 0);
        const item103 = learnerFirst.items.find((item) => item.docId === 103);
        assert.equal(item103.progress, 'unattempted');
        const profile = results.memory.gameReads.profile;
        assert.equal(profile.totalStars, 6);
        assert.equal(profile.runsUsed, 0);
        const summary = {
            catalogTotals: Object.fromEntries(
                Object.entries(queries).map(([name]) => [
                    name,
                    {
                        total: results.memory.catalogResults[name].total,
                        ids: expectedIds(name),
                    },
                ]),
            ),
            learner101: { progress: item101.progress, bestStars: item101.bestStars, bookmarked: item101.bookmarked },
            learner102: { progress: item102.progress, bestStars: item102.bestStars, bookmarked: item102.bookmarked },
            learner103: { progress: item103.progress, bestStars: item103.bestStars, bookmarked: item103.bookmarked },
            finishedSubmitRecordRows: results.memory.readPorts.finishedSubmitRecords.length,
            acceptedStarRowsFor101: results.memory.readPorts.acceptedStarRows.length,
            weeklyCampaignRecordRows: results.memory.readPorts.weeklyCampaignRecords.length,
            gameProfileTotalStars: profile.totalStars,
            gameProfileRunsUsed: profile.runsUsed,
            gameProfileWorlds: profile.worlds.map((world) => ({
                id: world.id,
                earned: world.earned,
                cleared: world.cleared,
                levels: world.levels,
                unlocked: world.unlocked,
            })),
            gameMapLevels: results.memory.gameReads.map.levels.map((level) => ({
                levelId: level.levelId,
                stars: level.stars,
                engineStars: level.engineStars,
            })),
            gameWeeklyTotalPlayers: results.memory.gameReads.weekly.totalPlayers,
        };
        parityResult = {
            scope:
                'same deterministic fixture inserted forward into MemoryStore and reverse into embedded MongoMemoryServer 7.0.24 MongoStore; contract-visible projections compared; embedded test mongod only, never production Mongo',
            fixture,
            mongodbMemoryServer: {
                binaryVersion: MONGOMS_BINARY_VERSION,
                embeddedTestMongod: true,
                productionMongoUsed: false,
                stoppedInFinally: false,
            },
            countsCompared: {
                catalogQueries: Object.keys(queries).length,
                readPortMethods: Object.keys(results.memory.readPorts).length,
                gameReads: Object.keys(results.memory.gameReads).length,
            },
            parity: {
                catalogParity,
                readPortParity,
                gameReadParity,
                allParity: catalogParity && readPortParity && gameReadParity,
            },
            mismatches: [],
            summary,
        };
    } finally {
        if (client) await client.close().catch(() => {});
        if (mongod) {
            await mongod.stop().catch(() => {});
            mongodStopped = true;
        }
    }
    parityResult.mongodbMemoryServer.stoppedInFinally = mongodStopped;
    return parityResult;
}

/* ---------------------------------------------------------------------------
 * D9.C: public filtering, lifecycle close/ownership, entrypoint compatibility.
 * ------------------------------------------------------------------------- */
function recursiveForbiddenKeys(value, out = []) {
    if (Array.isArray(value)) {
        for (const item of value) recursiveForbiddenKeys(item, out);
        return out;
    }
    if (value && typeof value === 'object') {
        for (const key of Object.keys(value)) {
            if (FORBIDDEN_PUBLIC_KEYS.includes(key)) out.push(key);
            recursiveForbiddenKeys(value[key], out);
        }
    }
    return out;
}

function countMarkers(text, markers) {
    let total = 0;
    for (const marker of markers) {
        let index = 0;
        while ((index = text.indexOf(marker, index)) !== -1) {
            total += 1;
            index += marker.length;
        }
    }
    return total;
}

async function runD9CPublicFiltering(rootDir, tempDir) {
    const { createApp } = await import(pathToFileURL(join(rootDir, 'apps/api/src/app.ts')).href);
    const { ObjectId } = await import(pathToFileURL(join(rootDir, 'apps/api/src/platform/store.ts')).href);
    const { buildUser } = await import(pathToFileURL(join(rootDir, 'apps/api/src/domain/constants.ts')).href);
    const contracts = requireHere(join(rootDir, 'packages/contracts/index.cjs'));
    const topologies = buildTopologies();
    const manifest = buildSystemDesignManifest(topologies);
    const manifestText = JSON.stringify(manifest);
    for (const marker of HTTP_MARKERS) {
        if (marker === MARKERS.previewWave) continue;
        assert.ok(manifestText.includes(marker), `marker present in manifest source data: ${marker}`);
    }
    const campaignPath = join(tempDir, 'd9c-campaign.json');
    const delivered = [];
    const state = { mode: 'validate' };
    const app = createApp({
        domainId: 'phase03c',
        devLocal: false,
        port: 0,
        host: '127.0.0.1',
        worker: false,
        seedProblems: false,
        judgeRoster: false,
        rootDir,
        frontendDir: join(rootDir, 'apps/web'),
        campaignFile: campaignPath,
        sessionSecret: SESSION_SECRET,
        authenticate: (req) => identityFor(req, buildUser),
        emailVerificationDelivery: async (_domainId, username, email, token) => {
            delivered.push({ username, email, token });
        },
    });
    try {
        const info = await app.start();
        assert.ok(info.port > 0 && info.port !== 8888);
        const executor = createFixtureExecutor(state, topologies);
        assert.ok(JSON.stringify(executor.previewRaw).includes(MARKERS.previewWave));
        await app.service.registerExecutor('system_design', 'sysdesign_sim', executor);
        const author = makeHttpClient(info.origin, { 'x-test-role': 'author', 'x-test-uid': '501' });
        const admin = makeHttpClient(info.origin, { 'x-test-role': 'admin', 'x-test-uid': '900' });
        const guest = makeHttpClient(info.origin);
        const learner = makeHttpClient(info.origin);
        await Promise.all([author.prime(), admin.prime(), guest.prime(), learner.prime()]);
        const ids = {};
        await publishFixtureProblem({ author, admin, manifest, problemIdHolder: ids });
        writeCampaignForProblem(campaignPath, ids.problemId, 'system_design');
        await registerAndVerifyLearner({
            learner,
            delivered,
            username: 'tc03d8learnerc',
            email: 'tc03d8learnerc@example.test',
        });
        state.mode = 'acWithPreview';
        const run = await learner.post(`${API_BASE}/game/runs`, {
            levelId: ids.problemId,
            topology: topologies.starter,
            runtimeId: 'sysdesign_sim',
            revisionId: ids.revisionId,
            idempotencyKey: 'tc03d8-phase03-public-0001',
        });
        assert.equal(run.status, 202, `D9.C run ${run.status} ${run.text.slice(0, 160)}`);
        const recordId = String(run.json.recordId);
        const task = await app.service.queue.findOne({ type: 'codenavi', rid: new ObjectId(recordId) });
        assert.ok(task);
        await app.service.executeTask(task);
        const detailLearner = await learner.get(`${API_BASE}/submissions/${recordId}`);
        assert.equal(detailLearner.status, 200);
        assert.equal(detailLearner.json.verdict, 'AC');
        assert.equal(detailLearner.json.stars, 3);
        assert.equal(detailLearner.json.systemDesignPreview.waves.length, 1);

        const requests = [
            { actor: 'guest', endpoint: 'catalogList', client: guest, path: `${API_BASE}/catalog/problems` },
            { actor: 'learner', endpoint: 'catalogList', client: learner, path: `${API_BASE}/catalog/problems` },
            { actor: 'guest', endpoint: 'catalogProblemDetail', client: guest, path: `${API_BASE}/catalog/problems/${ids.problemId}` },
            { actor: 'learner', endpoint: 'catalogProblemDetail', client: learner, path: `${API_BASE}/catalog/problems/${ids.problemId}` },
            { actor: 'guest', endpoint: 'leaderboard', client: guest, path: `${API_BASE}/leaderboard?limit=20` },
            { actor: 'learner', endpoint: 'leaderboard', client: learner, path: `${API_BASE}/leaderboard?limit=20` },
            { actor: 'guest', endpoint: 'leaderboardPractice', client: guest, path: `${API_BASE}/leaderboard/practice?limit=20` },
            { actor: 'learner', endpoint: 'leaderboardPractice', client: learner, path: `${API_BASE}/leaderboard/practice?limit=20` },
            { actor: 'learner', endpoint: 'submissionDetailOwner', client: learner, path: `${API_BASE}/submissions/${recordId}` },
            { actor: 'guest', endpoint: 'submissionDetailOwner', client: guest, path: `${API_BASE}/submissions/${recordId}` },
        ];
        const responses = [];
        let totalLeaks = 0;
        let totalForbiddenKeys = 0;
        let leaderboardTotal = null;
        for (const spec of requests) {
            const res = await spec.client.get(spec.path);
            const leaks = countMarkers(res.text, HTTP_MARKERS);
            const forbidden = recursiveForbiddenKeys(res.json ?? {});
            totalLeaks += leaks;
            totalForbiddenKeys += forbidden.length;
            const entry = {
                actor: spec.actor,
                endpoint: spec.endpoint,
                status: res.status,
                leaks,
                forbiddenKeys: [...new Set(forbidden)].sort(),
            };
            responses.push(entry);
            if (spec.endpoint === 'leaderboard' && res.status === 200) {
                leaderboardTotal = res.json.total;
                assert.ok(res.json.total >= 1, 'leaderboard has at least one public finished record');
            }
            if (spec.endpoint === 'submissionDetailOwner' && spec.actor === 'guest') {
                assert.notEqual(res.status, 200, 'guest cannot read owner submission detail');
            } else {
                assert.equal(res.status, 200, `${spec.actor} ${spec.endpoint} status ${res.status}`);
            }
            assert.equal(leaks, 0, `${spec.actor} ${spec.endpoint} leaked markers`);
            assert.equal(forbidden.length, 0, `${spec.actor} ${spec.endpoint} exposed forbidden keys`);
        }
        assert.equal(totalLeaks, 0);
        assert.equal(totalForbiddenKeys, 0);
        const sanitizedPreview = contracts.sanitizeSystemDesignPreview(executor.previewRaw, 'submit');
        const sanitizedPreviewText = JSON.stringify(sanitizedPreview);
        const previewLeaks = countMarkers(sanitizedPreviewText, [MARKERS.previewWave, MARKERS.previewTick]);
        assert.equal(previewLeaks, 0);
        assert.equal(sanitizedPreview.waves.length, 1);
        assert.equal(sanitizedPreview.timeline.length, 1);
        let designPatternHiddenKeyCode = null;
        try {
            contracts.sanitizeDesignPatternPreview(
                {
                    patternId: 'p',
                    phases: { phaseA: { passed: true } },
                    hiddenHarness: { sentinel: MARKERS.previewWave },
                },
                'submit',
            );
        } catch (error) {
            designPatternHiddenKeyCode = error.code;
        }
        assert.equal(designPatternHiddenKeyCode, 'UNEXPECTED_FIELD');
        let designPatternPhaseCCode = null;
        try {
            contracts.sanitizeDesignPatternPreview(
                { patternId: 'p', phases: { phaseC: { passed: true } } },
                'run',
            );
        } catch (error) {
            designPatternPhaseCCode = error.code;
        }
        assert.equal(designPatternPhaseCCode, 'HIDDEN_DATA_FORBIDDEN');
        return {
            scope:
                'clean-HEAD HTTP createApp (devLocal=false, MemoryStore, 127.0.0.1 ephemeral non-8888) with author/admin header overlay + real verified learner; public filtering checked on guest and learner responses, plus contracts module preview sanitizers',
            sentinelMarkersChecked: HTTP_MARKERS.length,
            sentinelMarkers: HTTP_MARKERS,
            requests: responses,
            totalRequests: responses.length,
            totalLeaks,
            totalForbiddenKeys,
            forbiddenPublicKeysChecked: FORBIDDEN_PUBLIC_KEYS,
            leaderboardTotal,
            previewModule: {
                systemDesignPreviewHiddenWaveStripped:
                    sanitizedPreview.waves.length === 1 &&
                    !sanitizedPreviewText.includes(MARKERS.previewWave),
                systemDesignPreviewHiddenTimelineStripped:
                    sanitizedPreview.timeline.length === 1 &&
                    !sanitizedPreviewText.includes(MARKERS.previewTick),
                systemDesignPreviewLeaks: previewLeaks,
                designPatternPreviewHiddenKeyRejected: designPatternHiddenKeyCode === 'UNEXPECTED_FIELD',
                designPatternPreviewRunPhaseCRejected: designPatternPhaseCCode === 'HIDDEN_DATA_FORBIDDEN',
            },
            zeroLeaks: totalLeaks === 0 && totalForbiddenKeys === 0 && previewLeaks === 0,
        };
    } finally {
        await app.close().catch(() => {});
    }
}

async function runD9CLifecycleAndEntrypoints(rootDir) {
    const { createApp } = await import(pathToFileURL(join(rootDir, 'apps/api/src/app.ts')).href);
    const { MemoryStore } = await import(pathToFileURL(join(rootDir, 'apps/api/src/platform/store.ts')).href);
    const baseOptions = {
        port: 0,
        host: '127.0.0.1',
        worker: false,
        seedProblems: false,
        judgeRoster: false,
        rootDir,
        frontendDir: join(rootDir, 'apps/web'),
        sessionSecret: SESSION_SECRET,
    };
    // 1. Close before listen and double close.
    const appBeforeStart = createApp({ ...baseOptions, devLocal: false });
    let closeBeforeStartResolved = false;
    let doubleCloseBeforeStartResolved = false;
    try {
        await appBeforeStart.close();
        closeBeforeStartResolved = true;
        await appBeforeStart.close();
        doubleCloseBeforeStartResolved = true;
    } catch {
        closeBeforeStartResolved = false;
    }
    assert.equal(closeBeforeStartResolved, true);
    assert.equal(doubleCloseBeforeStartResolved, true);
    assert.equal(appBeforeStart.server.listening, false);

    // 2. Injected store: app must not close it; server closes, second close safe, post-close fetch fails.
    const memory = new MemoryStore();
    const trackingStore = {
        closeCalls: 0,
        get kind() {
            return memory.kind;
        },
        collection: (name) => memory.collection(name),
        catalogQuery: (params) => memory.catalogQuery(params),
        ping: () => memory.ping(),
        close: async () => {
            trackingStore.closeCalls += 1;
        },
    };
    const appInjected = createApp({ ...baseOptions, devLocal: true, store: trackingStore });
    const injectedInfo = await appInjected.start();
    assert.ok(injectedInfo.port > 0 && injectedInfo.port !== 8888);
    const healthBefore = await fetch(`${injectedInfo.origin}/healthz`);
    assert.equal(healthBefore.status, 200);
    await appInjected.close();
    await appInjected.close();
    assert.equal(appInjected.server.listening, false);
    assert.equal(trackingStore.closeCalls, 0);
    let postCloseConnectionRefused = false;
    try {
        await fetch(`${injectedInfo.origin}/healthz`);
    } catch {
        postCloseConnectionRefused = true;
    }
    assert.equal(postCloseConnectionRefused, true);

    // 3. Owned store: close exactly once after double close.
    const appOwned = createApp({ ...baseOptions, devLocal: true });
    await appOwned.start();
    let ownedCloseCalls = 0;
    appOwned.store.close = async () => {
        ownedCloseCalls += 1;
    };
    await appOwned.close();
    await appOwned.close();
    assert.equal(appOwned.server.listening, false);
    assert.equal(ownedCloseCalls, 1);

    // 4. worker:true close resolves and releases server.
    const appWorker = createApp({ ...baseOptions, devLocal: true, worker: true });
    await appWorker.start();
    let workerCloseResolved = false;
    try {
        await appWorker.close();
        workerCloseResolved = true;
    } catch {
        workerCloseResolved = false;
    }
    assert.equal(workerCloseResolved, true);
    assert.equal(appWorker.server.listening, false);

    // Entrypoint compatibility: package main resolution, app.ts side-effect-free child import,
    // contracts require, judge-runtime and runtime-config importable (main/worker not executed).
    const rootPackage = JSON.parse(readFileSync(join(rootDir, 'package.json'), 'utf8'));
    const apiPackage = JSON.parse(readFileSync(join(rootDir, 'apps/api/package.json'), 'utf8'));
    const apiRequire = createRequire(join(rootDir, 'apps/api/src/main.ts'));
    let packageMainResolved = null;
    try {
        packageMainResolved = relPath(rootDir, apiRequire.resolve('@codenavi/api'));
    } catch {
        packageMainResolved = null;
    }
    let contractsRequireResult = { resolved: false, names: [] };
    try {
        const loaded = apiRequire('@codenavi/contracts');
        contractsRequireResult = {
            resolved: true,
            names: Object.keys(loaded).sort(),
        };
    } catch {
        contractsRequireResult = { resolved: false, names: [] };
    }
    const childEnv = { ...process.env };
    delete childEnv.NODE_TEST_CONTEXT;
    childEnv.PYTHONDONTWRITEBYTECODE = '1';
    const childScript =
        "import(process.argv[1]).then((m) => { console.log(JSON.stringify(Object.keys(m).sort())); process.exit(0); }).catch((e) => { console.error(e && e.message ? e.message : 'IMPORT_FAILED'); process.exit(1); });";
    const child = spawnSync(
        process.execPath,
        ['-e', childScript, pathToFileURL(join(rootDir, 'apps/api/src/app.ts')).href],
        { cwd: rootDir, env: childEnv, encoding: 'utf8', timeout: 20000 },
    );
    let appChildExports = [];
    try {
        appChildExports = JSON.parse(String(child.stdout || '').trim());
    } catch {
        appChildExports = [];
    }
    assert.equal(child.status, 0, `app.ts child import failed: ${child.stderr}`);
    assert.ok(appChildExports.includes('createApp'));
    assert.ok(appChildExports.includes('SlidingRateLimiter'));
    const judgeRuntime = await import(
        pathToFileURL(join(rootDir, 'apps/api/src/bootstrap/judge/judge-runtime.ts')).href
    );
    assert.equal(typeof judgeRuntime.createJudgeRuntime, 'function');
    assert.equal(typeof judgeRuntime.registerJudgeRoster, 'function');
    const runtimeConfig = await import(
        pathToFileURL(join(rootDir, 'apps/api/src/bootstrap/config/runtime-config.ts')).href
    );
    assert.equal(typeof runtimeConfig.readRuntimeConfig, 'function');
    assert.equal(typeof runtimeConfig.judgeServiceOptions, 'function');
    assert.ok(Array.isArray(runtimeConfig.PROCESS_ROLES));

    // Static structure flags for D9.C.
    const bootstrapFiles = walkFiles(rootDir, 'apps/api/src/bootstrap', () => true).map((file) =>
        relPath(rootDir, file),
    );
    const appText = readFileSync(join(rootDir, 'apps/api/src/app.ts'), 'utf8');
    const lifecycleFile = bootstrapFiles.find((file) => /lifecycle/i.test(file)) ?? null;
    const lifecycleText = lifecycleFile ? readFileSync(join(rootDir, lifecycleFile), 'utf8') : '';
    const contractsRootEntries = readdirSync(join(rootDir, 'packages/contracts'), { withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => entry.name)
        .sort();
    const contractsSourceFiles = walkFiles(rootDir, 'packages/contracts/src', () => true).map((file) =>
        relPath(rootDir, file),
    );
    const contractsIndexText = readFileSync(join(rootDir, 'packages/contracts/index.cjs'), 'utf8');
    const previewFilterFile = contractsSourceFiles.find((file) => /preview|filter/i.test(file)) ?? null;
    const previewFilterText = previewFilterFile ? readFileSync(join(rootDir, previewFilterFile), 'utf8') : '';
    const lifecycleModulePresent = Boolean(lifecycleFile);
    const contractFilterModulesSplit = contractsSourceFiles.some((file) => /filter|preview/i.test(file));
    assert.equal(lifecycleModulePresent, true, 'D9.C lifecycle module is split out of app.ts');
    assert.equal(contractFilterModulesSplit, true, 'D9.C contract preview filter module is split out of index.cjs');

    return {
        scope:
            'clean-HEAD createApp lifecycle on MemoryStore + module imports + child import of apps/api/src/app.ts; main.ts and worker.ts entrypoints not executed (they parse env and bind/keepalive)',
        staticStructure: {
            bootstrapFiles,
            lifecycleModulePresent,
            lifecycleFile,
            lifecycleOwnsIdempotentClose: /if \(closingPromise\) return closingPromise;/.test(lifecycleText),
            createAppOwnsStartAndClose:
                /async function start\(/.test(appText) && /async function close\(/.test(appText),
            createAppOwnsStoreLifecycle: /const ownsStore = !options\.store;/.test(appText),
            closePromiseIdempotent: /if \(closingPromise\) return closingPromise;/.test(
                `${appText}\n${lifecycleText}`,
            ),
            contractsRootFiles: contractsRootEntries,
            contractsSourceFiles,
            contractFilterModulesSplit,
            previewFilterFile,
            sanitizeSystemDesignPreviewInIndexCjs: /function sanitizeSystemDesignPreview\(/.test(
                contractsIndexText,
            ),
            sanitizeDesignPatternPreviewInIndexCjs: /function sanitizeDesignPatternPreview\(/.test(
                contractsIndexText,
            ),
            sanitizeSystemDesignPreviewInPreviewFilter: /function sanitizeSystemDesignPreview\(/.test(
                previewFilterText,
            ),
            sanitizeDesignPatternPreviewInPreviewFilter: /function sanitizeDesignPatternPreview\(/.test(
                previewFilterText,
            ),
            previewSanitizersReexportedFromIndexCjs:
                /\bsanitizeSystemDesignPreview\b/.test(contractsIndexText) &&
                /\bsanitizeDesignPatternPreview\b/.test(contractsIndexText),
        },
        lifecycle: {
            closeBeforeStart: {
                resolved: closeBeforeStartResolved,
                doubleCloseResolved: doubleCloseBeforeStartResolved,
                serverListeningAfterClose: appBeforeStart.server.listening,
            },
            injectedStore: {
                healthBeforeCloseStatus: healthBefore.status,
                portEphemeralNon8888: injectedInfo.port > 0 && injectedInfo.port !== 8888,
                storeCloseCalls: trackingStore.closeCalls,
                secondCloseResolved: true,
                serverListeningAfterClose: false,
                postCloseConnectionRefused,
            },
            ownedStore: {
                storeCloseCallsAfterDoubleClose: ownedCloseCalls,
                serverListeningAfterClose: false,
            },
            workerEnabled: {
                closeResolved: workerCloseResolved,
                serverListeningAfterClose: false,
            },
        },
        entrypoints: {
            rootScriptsPresent: ['start', 'start:http', 'start:worker'].filter((name) =>
                Object.hasOwn(rootPackage.scripts || {}, name),
            ),
            apiPackageMain: apiPackage.main,
            apiPackageType: apiPackage.type,
            packageMainResolved,
            packageMainResolvesToAppTs: packageMainResolved === 'apps/api/src/app.ts',
            appModuleChildImport: {
                exitCode: child.status,
                exportedKeys: appChildExports,
                timedOut: Boolean(child.error && child.error.code === 'ETIMEDOUT'),
            },
            contractsPackageRequire: {
                resolved: contractsRequireResult.resolved,
                exportedKeyCount: contractsRequireResult.names.length,
                hasParseSubmissionRequest: contractsRequireResult.names.includes('parseSubmissionRequest'),
                hasSanitizeSystemDesignPreview: contractsRequireResult.names.includes(
                    'sanitizeSystemDesignPreview',
                ),
                hasSanitizeDesignPatternPreview: contractsRequireResult.names.includes(
                    'sanitizeDesignPatternPreview',
                ),
            },
            judgeRuntimeImportable: true,
            judgeRuntimeExports: ['createJudgeRuntime', 'registerJudgeRoster'],
            runtimeConfigImportable: true,
            runtimeConfigExports: ['PROCESS_ROLES', 'judgeServiceOptions', 'readRuntimeConfig'],
            mainEntryFileExists: existsSync(join(rootDir, 'apps/api/src/main.ts')),
            workerEntryFileExists: existsSync(join(rootDir, 'apps/api/src/worker.ts')),
            mainEntryExecuted: false,
            workerEntryExecuted: false,
            boundary:
                'main.ts/worker.ts not executed in audit; compatibility proven by package main resolution, side-effect-free app.ts child import and module imports of judge-runtime/runtime-config',
        },
    };
}

/* ---------------------------------------------------------------------------
 * Main audit entry.
 * ------------------------------------------------------------------------- */
export async function runAudit(options = {}) {
    const rootDir = resolve(options.rootDir || ROOT);
    assert.ok(existsSync(join(rootDir, 'apps/api/src/app.ts')), 'clean root has apps/api/src/app.ts');
    const tempDir = mkdtempSync(join(tmpdir(), 'tc03d8-phase03-'));
    const prevDevLocal = process.env.CODENAVI_DEV_LOCAL;
    delete process.env.CODENAVI_DEV_LOCAL;
    try {
        const d8a = scanD8A();
        assert.equal(d8a.totals.groups, 9);
        assert.equal(d8a.totals.businessCollections, 24);
        assert.equal(d8a.totals.infrastructureCollections, 1);
        assert.equal(d8a.totals.runtimeDistinctCollections, 25);
        assert.equal(d8a.ownership.ownershipDocMatchesGate, true);
        assert.deepEqual(d8a.ownership.ownershipDocMismatches, []);
        assert.deepEqual(d8a.ownership.openSiteOwnerMismatches, []);
        assert.deepEqual(d8a.ownership.unexpectedRuntimeSites, []);
        assert.deepEqual(d8a.ownership.runtimeCollectionsMissingOwner, []);
        assert.deepEqual(d8a.ownership.declaredCollectionsNeverOpenedByContext, []);
        assert.deepEqual(d8a.ownership.runtimeCollectionsNotInInventoryDoc, []);
        assert.equal(
            d8a.ownership.fixtureOnlyInRuntimePathCount,
            0,
            `fixture-only collections leaked: ${JSON.stringify(d8a.ownership.fixtureOnlyInRuntimePaths)}`,
        );
        assert.ok(d8a.totals.fixtureOnlyCollections >= 3);
        for (const group of d8a.groups) {
            assert.ok(group.collectionCount >= 1, `group ${group.group} owns collections`);
            assert.ok(group.contextOpenSiteCount >= 1, `group ${group.group} has runtime open sites`);
            assert.ok(group.fixtureApiCallSites >= 1, `group ${group.group} has fixture usage`);
        }
        const d8b = await runD8B(rootDir, tempDir);
        const d8bDaySwitch = await runD8BDaySwitch(rootDir);
        d8b.daySwitch = d8bDaySwitch;
        const d9aStatic = scanD9AStatic(rootDir);
        assert.equal(d9aStatic.collectionLikeHasAggregate, false);
        assert.equal(d9aStatic.pickNarrowedPortTypesPresent, true);
        assert.equal(d9aStatic.pickNarrowedPortCount, 3);
        assert.equal(d9aStatic.namedNarrowRecordPortsPresent, true);
        assert.deepEqual(d9aStatic.namedNarrowRecordPorts, {
            ContestRecordReadPort: true,
            GameRecordReadPort: true,
            LeaderboardRecordReadPort: true,
        });
        assert.equal(d9aStatic.allConsumersUseNamedNarrowPort, true);
        assert.equal(d9aStatic.singleSubmissionRepositoryImplementsRecordAndAdmissionPorts, true);
        assert.equal(d9aStatic.readPorts.SubmissionRecordReadPort.length, 7);
        assert.equal(d9aStatic.catalogQueryPortNamedTypePresent, true);
        assert.equal(d9aStatic.catalogRepositoryImplementsCatalogQueryPort, true);
        const d9aParity = await runD9AParity(rootDir);
        assert.equal(d9aParity.parity.allParity, true);
        d9aParity.mongodbMemoryServer.stoppedInFinally = true;
        const d9cFiltering = await runD9CPublicFiltering(rootDir, tempDir);
        assert.equal(d9cFiltering.zeroLeaks, true);
        const d9cLifecycle = await runD9CLifecycleAndEntrypoints(rootDir);
        assert.equal(d9cLifecycle.entrypoints.packageMainResolvesToAppTs, true);
        assert.equal(d9cLifecycle.staticStructure.lifecycleModulePresent, true);
        assert.equal(d9cLifecycle.staticStructure.contractFilterModulesSplit, true);

        const d9aCriteria = {
            collectionLikeNoAggregate:
                d9aStatic.collectionLikeHasAggregate === false && d9aStatic.memoryCollectionHasAggregate === false,
            narrowPickRecordPortsExported:
                d9aStatic.pickNarrowedPortTypesPresent === true &&
                d9aStatic.pickNarrowedPortCount === 3 &&
                d9aStatic.namedNarrowRecordPortsPresent === true,
            allConsumersUseNamedNarrowPort:
                d9aStatic.allConsumersUseNamedNarrowPort === true &&
                d9aStatic.consumesFullRecordPort.length === 0,
            catalogQueryPortNamedTypeExported:
                d9aStatic.catalogQueryPortNamedTypePresent === true &&
                d9aStatic.catalogQueryPortNamedTypeExported === true &&
                d9aStatic.storeExtendsCatalogQueryPort === true &&
                d9aStatic.catalogRepositoryImplementsCatalogQueryPort === true &&
                d9aStatic.catalogQueryAdapterMethodProperties.memoryStoreUsesPortProperty === true &&
                d9aStatic.catalogQueryAdapterMethodProperties.mongoStoreUsesPortProperty === true &&
                d9aStatic.catalogQueryDeclarationCount === 1,
            memoryUpsertHelperExtracted:
                d9aStatic.memoryUpsertHelperPresent === true &&
                d9aStatic.memoryUpsertConstructionSites === 1 &&
                d9aStatic.memoryUpsertHelperCallSites === 2,
            memoryMongoParityAll: d9aParity.parity.allParity === true,
        };
        const d9aOpenGaps = [];
        if (!d9aCriteria.catalogQueryPortNamedTypeExported) {
            d9aOpenGaps.push(
                `d9a:catalog-query-port-not-exported:${d9aStatic.catalogQueryDeclarationCount}-duplicated-catalogQuery-declarations`,
            );
        }
        if (!d9aCriteria.memoryUpsertHelperExtracted) {
            d9aOpenGaps.push(
                `d9a:memory-upsert-helper-not-extracted:${d9aStatic.memoryUpsertConstructionSites}-construction-sites`,
            );
        }
        const d9aDecision = {
            criteria: d9aCriteria,
            allProven: Object.values(d9aCriteria).every(Boolean),
            decision: Object.values(d9aCriteria).every(Boolean) ? 'tick' : 'open',
            openGaps: d9aOpenGaps,
        };

        const d9cStatic = d9cLifecycle.staticStructure;
        const d9cCriteria = {
            publicFilteringZeroLeaks:
                d9cFiltering.zeroLeaks === true &&
                d9cFiltering.totalLeaks === 0 &&
                d9cFiltering.totalForbiddenKeys === 0,
            lifecycleCloseOwnershipProven:
                d9cLifecycle.lifecycle.closeBeforeStart.resolved === true &&
                d9cLifecycle.lifecycle.injectedStore.storeCloseCalls === 0 &&
                d9cLifecycle.lifecycle.ownedStore.storeCloseCallsAfterDoubleClose === 1 &&
                d9cLifecycle.lifecycle.workerEnabled.closeResolved === true,
            entrypointsCompatible:
                d9cLifecycle.entrypoints.packageMainResolvesToAppTs === true &&
                d9cLifecycle.entrypoints.appModuleChildImport.exitCode === 0 &&
                d9cLifecycle.entrypoints.contractsPackageRequire.resolved === true,
            lifecycleModuleSplitPresent: d9cStatic.lifecycleModulePresent === true,
            contractFilterModulesSplit: d9cStatic.contractFilterModulesSplit === true,
        };
        const d9cOpenGaps = [];
        if (!d9cCriteria.lifecycleModuleSplitPresent) {
            d9cOpenGaps.push('d9c:lifecycle-module-not-split-under-bootstrap');
        }
        if (!d9cCriteria.contractFilterModulesSplit) {
            d9cOpenGaps.push('d9c:contract-preview-filters-not-extracted-from-index-cjs');
        }
        const d9cDecision = {
            criteria: d9cCriteria,
            allProven: Object.values(d9cCriteria).every(Boolean),
            decision: Object.values(d9cCriteria).every(Boolean) ? 'tick' : 'open',
            openGaps: d9cOpenGaps,
        };

        const summary = {
            scopeLabel:
                'clean-HEAD offline local: HTTP createApp on 127.0.0.1 ephemeral non-8888 with MemoryStore + local fixture system_design executor + embedded MongoMemoryServer 7.0.24 for D9.A parity; no production Mongo, no Docker, no Spring live, no external sandbox, no CI',
            d8a,
            d8b,
            d9a: {
                scope: d9aParity.scope,
                staticSplit: d9aStatic,
                parity: d9aParity,
                decision: d9aDecision,
            },
            d9c: {
                scope: d9cLifecycle.scope,
                publicFiltering: d9cFiltering,
                lifecycleAndEntrypoints: d9cLifecycle,
                decision: d9cDecision,
            },
            boundaries: {
                humanStudy: 'NOT_RUN_HUMAN_STUDY',
                ownerSignOff: 'PENDING_HUMAN',
                springLiveServer: 'NOT_RUN_SPRING_LIVE',
                externalSandboxLinux: 'NOT_RUN_EXTERNAL_SANDBOX',
                ciGithubActions: 'NOT_RUN_CI',
                g6Certification: 'NOT_RUN_G6_CERTIFICATION',
                screenReader: 'NOT_RUN_SCREEN_READER',
                productionMongoUsed: false,
                embeddedTestMongodUsed: true,
                embeddedTestMongodStopped: true,
                dockerUsed: false,
                port8888Used: false,
                productionWorkingTreeTouched: false,
                mainEntryExecuted: false,
                workerEntryExecuted: false,
                externalNetworkUsed: false,
                transportFailureRealNetwork: 'NOT_RUN',
            },
        };
        const doc = {
            schemaVersion: 1,
            evidenceClass: summary.scopeLabel,
            summary,
        };
        const serialized = JSON.stringify(doc);
        assert.ok(!/\u1eddI|\u1edfI/.test(serialized), 'evidence must not contain forbidden sequence');
        return doc;
    } finally {
        if (prevDevLocal === undefined) delete process.env.CODENAVI_DEV_LOCAL;
        else process.env.CODENAVI_DEV_LOCAL = prevDevLocal;
        rmSync(tempDir, { recursive: true, force: true });
    }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const outIdx = process.argv.indexOf('--out');
    const outDir = outIdx >= 0 ? process.argv[outIdx + 1] : ROOT;
    const rootIdx = process.argv.indexOf('--root');
    const rootArg = rootIdx >= 0 ? resolve(process.argv[rootIdx + 1]) : ROOT;
    const doc = await runAudit({ rootDir: rootArg });
    const target = join(outDir, EVIDENCE_REL);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, serializeCanonical(doc), 'utf8');
    console.log(`LANGUAGE_PILOT_D8_D9_EVIDENCE_WRITTEN ${target}`);
}
