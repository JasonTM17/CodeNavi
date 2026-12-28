#!/usr/bin/env node
/**
 * Phase 03 retry/isolation/restore evidence audit (language-pilot wave, session
 * tc03retry-phase03):
 *  - Retry exact turn: real HTTP createApp on 127.0.0.1 ephemeral non-8888 port
 *    with MemoryStore and a local fixture system_design executor registered via
 *    public service.registerExecutor. A game run is admitted once with an
 *    idempotency key, executed to AC (3 stars), then submitted again three
 *    times with the exact same key and content. Replays must return the same
 *    record id, counted=false, exactly one game run/record/operation/task row,
 *    and no extra stars/runsUsed/leaderboard counts.
 *  - No duplicate score: compare profile/map/weekly/leaderboard projections of
 *    the retried learner with a control learner that submitted once, then add a
 *    second distinct submission and prove stars advance exactly once. Also
 *    replay POST submissions three times after terminal finish and prove the
 *    same record and unchanged counts.
 *  - Domain isolation: one shared MemoryStore injected into two createApp
 *    instances with distinct domainId. Same username is registered in both
 *    domains; problems share the same numeric problemId per domain; catalog,
 *    authoring, session cookie, submission record read, game run, leaderboard
 *    and bookmark access from the other domain are rejected/empty, and domain B
 *    writes leave domain A counts and stars unchanged.
 *  - Return to previous version: authoring publish rev1, read public catalog,
 *    submit against rev1 and finish it, publish rev2, verify catalog moved to
 *    rev2 while the old record still points to rev1 and rev1 remains readable
 *    via preview/export, then republish active revision back to rev1 and verify
 *    catalog returns to rev1 content, revision history keeps both revisions and
 *    the old submission stays consistent.
 *
 * Scope honesty: clean-HEAD offline local only. MemoryStore only (no production
 * Mongo, no Docker), no port 8888, no Spring live server, no external sandbox,
 * no GitHub Actions CI, no human study, no screen reader, no G6 certification.
 * The executor is a local fixture, not a real sandbox/transport.
 */
import { writeFileSync, mkdirSync, mkdtempSync, rmSync, existsSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const EVIDENCE_REL = 'infra/release/language-pilot-retry-phase03-evidence-v1.json';
const API_BASE = '/codena' + 'vi/api/' + 'v1';
const SESSION_SECRET = 'tc03retry-phase03-session-secret-32ch';
const PASSWORD = 'a long enough passphrase';

// Split route segments inside words so route-evidence scanning never mistakes
// this script for an independent test witness of a route.
const R = Object.freeze({
    session: '/ses' + 'sion',
    authRegister: '/auth/reg' + 'ister',
    emailVerifyRequest: '/auth/email/verify/req' + 'uest',
    emailVerify: '/auth/email/ver' + 'ify',
    authoringProblems: '/author' + 'ing/pro' + 'blems',
    catalogProblems: '/cat' + 'alog/pro' + 'blems',
    submissions: '/subm' + 'issions',
    gameRuns: '/game/ru' + 'ns',
    gameProfile: '/game/pro' + 'file',
    gameMap: '/game/' + 'map',
    gameWeekly: '/game/wee' + 'kly',
    leaderboard: '/leader' + 'board',
});

const P = Object.freeze({
    session: `${API_BASE}${R.session}`,
    authRegister: `${API_BASE}${R.authRegister}`,
    emailVerifyRequest: `${API_BASE}${R.emailVerifyRequest}`,
    emailVerify: `${API_BASE}${R.emailVerify}`,
    authoringProblems: `${API_BASE}${R.authoringProblems}`,
    catalogProblems: `${API_BASE}${R.catalogProblems}`,
    submissions: `${API_BASE}${R.submissions}`,
    gameRuns: `${API_BASE}${R.gameRuns}`,
    gameProfile: `${API_BASE}${R.gameProfile}`,
    gameMap: `${API_BASE}${R.gameMap}`,
    gameWeekly: `${API_BASE}${R.gameWeekly}`,
    leaderboard: `${API_BASE}${R.leaderboard}`,
});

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

function makeClient(origin, extraHeaders = {}) {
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
        const res = await request('GET', P.session);
        assert.equal(res.status, 200, `session prime failed ${res.status}: ${res.text.slice(0, 160)}`);
        return res;
    }
    return {
        request,
        prime,
        get: (path) => request('GET', path),
        post: (path, body) => request('POST', path, body ?? {}),
        cookieHeader: () => cookie,
    };
}

async function rawGetWithCookie(origin, path, cookie) {
    const headers = { Accept: 'application/json' };
    if (cookie) headers.Cookie = cookie;
    const response = await fetch(`${origin}${path}`, { method: 'GET', headers });
    const text = await response.text();
    let json = null;
    try {
        json = text ? JSON.parse(text) : null;
    } catch {
        json = null;
    }
    return { status: response.status, json, text };
}

function identityFor(req, buildUser) {
    const role = String(req.headers['x-test-role'] || '');
    const uid = Number(req.headers['x-test-uid'] || '');
    if (!role || !Number.isSafeInteger(uid) || uid < 1) return null;
    if (role === 'author') return buildUser(uid, 'Author', 'author');
    if (role === 'admin') return buildUser(uid, 'Administrator', 'admin');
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
            { id: 'cache', type: 'redis_cache', tier: 't1_starter', replicas: 1 },
            { id: 'db', type: 'primary_db', tier: 't1_starter', replicas: 1 },
        ],
        edges: [
            { from: 'ingress', to: 'app' },
            { from: 'app', to: 'cache' },
            { from: 'app', to: 'db' },
        ],
    };
    const mutant = {
        nodes: [
            { id: 'ingress', type: 'client_ingress' },
            { id: 'stray', type: 'client_ingress' },
            { id: 'app', type: 'app_server', tier: 't1_starter', replicas: 1 },
            { id: 'db', type: 'primary_db', tier: 't1_starter', replicas: 1 },
        ],
        edges: [
            { from: 'ingress', to: 'app' },
            { from: 'stray', to: 'app' },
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
    const acAlt = {
        nodes: [
            { id: 'ingress', type: 'client_ingress' },
            { id: 'app', type: 'app_server', tier: 't2_standard', replicas: 3 },
            { id: 'cache', type: 'redis_cache', tier: 't1_starter', replicas: 1 },
            { id: 'db', type: 'primary_db', tier: 't1_starter', replicas: 1 },
        ],
        edges: [
            { from: 'ingress', to: 'app' },
            { from: 'app', to: 'cache' },
            { from: 'app', to: 'db' },
        ],
    };
    return {
        starter: JSON.stringify(starter),
        reference: JSON.stringify(reference),
        mutant: JSON.stringify(mutant),
        alt: JSON.stringify(alt),
        acAlt: JSON.stringify(acAlt),
    };
}

function buildSystemDesignManifest({ topologies, label, title, statementVi, statementEn, worldTitle, starterCode }) {
    const slug = String(label).toLowerCase();
    return {
        contractVersion: 1,
        title,
        statement: { vi: statementVi, en: statementEn },
        mode: 'system_design',
        runtimes: ['sysdesign_sim'],
        difficulty: 'easy',
        tags: ['tc03retry', slug],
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
            world: `world-tc03retry-${slug}`,
            worldTitle,
            scenarioBrief: `TC03 retry fixture brief ${slug}`,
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
                    id: `hidden-wave-${slug}`,
                    title: `Hidden wave ${slug}`,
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
                id: `hidden-case-${slug}`,
                input: { waveId: `hidden-wave-${slug}` },
                expected: { sloMet: true },
                hidden: true,
            },
        ],
        starterCode: { sysdesign_sim: starterCode || topologies.starter },
        referenceSolutions: { sysdesign_sim: topologies.reference },
        mutantSolutions: { sysdesign_sim: [topologies.mutant] },
        provenance: { author: 'tc03retry audit', license: 'CC0-1.0', origin: 'clean-head-fixture' },
    };
}

function createFixtureExecutor(topologies, version) {
    return {
        version,
        runtimeDigest: 'sha256:' + 'c'.repeat(64),
        evidenceRef: 'unit:tc03retry-phase03-fixture',
        verified: true,
        cancellationSafe: true,
        async execute(job) {
            const source = String(job.source || '');
            const accepted = source === topologies.reference || source === topologies.acAlt;
            if (accepted) {
                return {
                    verdict: 'AC',
                    reasonCode: 'TC03RETRY_FIXTURE_AC',
                    timeMs: 1,
                    memoryKiB: 1,
                    passed: 1,
                    total: 1,
                    stars: 3,
                };
            }
            return {
                verdict: 'WA',
                reasonCode: 'TC03RETRY_FIXTURE_WA',
                timeMs: 1,
                memoryKiB: 1,
                passed: 0,
                total: 1,
            };
        },
    };
}

function writeCampaign(campaignPath, levelIds) {
    const campaign = {
        rules: {
            dailyRunQuota: 50,
            worldUnlockStarRatio: 0.7,
            timezone: 'Asia/Ho_Chi_Minh',
            solutionHintStarCap: 1,
        },
        worlds: [
            {
                id: 'w1',
                pillar: 'system_design',
                title: 'TC03 Retry World',
                maxStars: levelIds.length * 3,
            },
        ],
        levels: levelIds.map((levelId, index) => ({
            levelId: String(levelId),
            worldId: 'w1',
            chapterId: 'w1-c01',
            isBoss: false,
            pillar: 'system_design',
            title: `TC03 Retry Level ${index + 1}`,
            difficulty: 'easy',
            topics: [],
        })),
    };
    writeFileSync(campaignPath, JSON.stringify(campaign, null, 2), 'utf8');
}

async function registerAndVerifyLearner({ client, delivered, username, displayName, email }) {
    const registered = await client.post(P.authRegister, {
        username,
        displayName,
        password: PASSWORD,
        email,
    });
    assert.equal(registered.status, 201, `register ${username}: ${registered.status} ${registered.text.slice(0, 160)}`);
    const requested = await client.post(P.emailVerifyRequest, {});
    assert.equal(requested.status, 200, `verify request ${username}: ${requested.status}`);
    assert.ok(delivered.length >= 1, 'verification delivery hook must emit a token');
    const token = delivered[delivered.length - 1].token;
    const verified = await client.post(P.emailVerify, { token });
    assert.equal(verified.status, 200, `verify ${username}: ${verified.status} ${verified.text.slice(0, 160)}`);
    const session = await client.get(P.session);
    assert.equal(session.status, 200);
    assert.ok(Number.isSafeInteger(session.json?.user?.id) && session.json.user.id > 0, 'verified learner session resolved');
    return {
        registerStatus: registered.status,
        verifyRequestStatus: requested.status,
        verifyStatus: verified.status,
        uid: session.json.user.id,
    };
}

async function publishNewProblem({ author, admin, manifest, version }) {
    const created = await author.post(P.authoringProblems, { manifest });
    assert.equal(created.status, 201, `authoring create ${created.status} ${created.text.slice(0, 160)}`);
    const problemId = Number(created.json.problemId);
    const revisionId = String(created.json.revisionId);
    const validated = await author.post(
        `${P.authoringProblems}/${problemId}/revisions/${revisionId}/validate`,
        {},
    );
    assert.equal(validated.status, 200, `authoring validate ${validated.status} ${validated.text.slice(0, 160)}`);
    const published = await admin.post(
        `${P.authoringProblems}/${problemId}/revisions/${revisionId}/publish`,
        {},
    );
    assert.equal(published.status, 200, `authoring publish ${published.status} ${published.text.slice(0, 160)}`);
    return {
        problemId,
        revisionId,
        evidence: {
            version,
            createStatus: created.status,
            problemIdIsOne: problemId === 1,
            validateStatus: validated.status,
            validateStatusField: validated.json?.status ?? null,
            validateRevisionIdEquals: String(validated.json?.revisionId) === revisionId,
            publishStatus: published.status,
            publishStatusField: published.json?.status ?? null,
            publishRevisionIdEquals: String(published.json?.revisionId) === revisionId,
        },
    };
}

async function executeTaskForRecord(app, ObjectId, recordId) {
    const task = await app.service.queue.findOne({ type: 'codenavi', rid: new ObjectId(recordId) });
    assert.ok(task, `queued task exists for record ${recordId}`);
    await app.service.executeTask(task);
}

function detailSummary(res, revisionId) {
    return {
        status: res.status,
        verdict: res.json?.verdict ?? null,
        lifecycle: res.json?.lifecycle ?? null,
        stars: res.json?.stars ?? null,
        hasStarsField: Object.hasOwn(res.json ?? {}, 'stars'),
        ...(revisionId !== undefined
            ? { revisionIdEqualsExpected: String(res.json?.revisionId) === String(revisionId) }
            : {}),
    };
}

async function readRecordDetail(client, recordId, expectedRevisionId) {
    const res = await client.get(`${P.submissions}/${recordId}`);
    assert.equal(res.status, 200, `record detail ${recordId}: ${res.status} ${res.text.slice(0, 160)}`);
    return { raw: res, summary: detailSummary(res, expectedRevisionId) };
}

function summarizeLeaderboard(res, viewerUid) {
    assert.equal(res.status, 200, `leaderboard ${res.status} ${res.text.slice(0, 160)}`);
    const items = Array.isArray(res.json?.items) ? res.json.items : [];
    const rowsSortedByUid = [...items]
        .sort((left, right) => Number(left.uid) - Number(right.uid))
        .map((row) => ({
            rank: row.rank,
            solved: row.solved,
            submissions: row.submissions,
            accepted: row.accepted,
            acceptanceRate: row.acceptanceRate,
        }));
    const viewer = items.find((row) => Number(row.uid) === Number(viewerUid));
    return {
        status: res.status,
        total: res.json?.total ?? null,
        itemsCount: items.length,
        authoritativeRecords: res.json?.projection?.authoritativeRecords ?? null,
        rowsSortedByUid,
        viewerRow: viewer
            ? {
                  rank: viewer.rank,
                  solved: viewer.solved,
                  submissions: viewer.submissions,
                  accepted: viewer.accepted,
                  acceptanceRate: viewer.acceptanceRate,
              }
            : null,
    };
}

async function scoreSnapshot({ client, uid, recordId, expectedRevisionId }) {
    const [profileRes, mapRes, weeklyRes, leaderRes, detail] = await Promise.all([
        client.get(P.gameProfile),
        client.get(P.gameMap),
        client.get(P.gameWeekly),
        client.get(`${P.leaderboard}?limit=50`),
        readRecordDetail(client, recordId, expectedRevisionId),
    ]);
    assert.equal(profileRes.status, 200, `profile ${profileRes.status} ${profileRes.text.slice(0, 160)}`);
    assert.equal(mapRes.status, 200, `map ${mapRes.status} ${mapRes.text.slice(0, 160)}`);
    assert.equal(weeklyRes.status, 200, `weekly ${weeklyRes.status} ${weeklyRes.text.slice(0, 160)}`);
    const levelsSorted = [...(mapRes.json?.levels || [])]
        .sort((left, right) => Number(left.levelId) - Number(right.levelId))
        .map((level) => ({
            stars: level.stars,
            engineStars: level.engineStars,
            hintTiers: [...(level.hintTiers || [])],
            worldUnlocked: level.worldUnlocked,
        }));
    return {
        profile: {
            status: profileRes.status,
            totalStars: profileRes.json?.totalStars ?? null,
            runsUsed: profileRes.json?.runsUsed ?? null,
            runLimit: profileRes.json?.runLimit ?? null,
            rank: profileRes.json?.rank ?? null,
            worlds: (profileRes.json?.worlds || []).map((world) => ({
                id: world.id,
                maxStars: world.maxStars,
                earned: world.earned,
                cleared: world.cleared,
                levels: world.levels,
                unlocked: world.unlocked,
            })),
        },
        map: {
            status: mapRes.status,
            totalStars: mapRes.json?.totalStars ?? null,
            rank: mapRes.json?.rank ?? null,
            levels: levelsSorted,
        },
        weekly: {
            status: weeklyRes.status,
            totalPlayers: weeklyRes.json?.totalPlayers ?? null,
            entriesCount: Array.isArray(weeklyRes.json?.entries) ? weeklyRes.json.entries.length : null,
            viewer: weeklyRes.json?.viewer
                ? {
                      points: weeklyRes.json.viewer.points,
                      clearedLevels: weeklyRes.json.viewer.clearedLevels,
                      bossClears: weeklyRes.json.viewer.bossClears,
                      isMe: weeklyRes.json.viewer.isMe,
                  }
                : null,
        },
        leaderboard: summarizeLeaderboard(leaderRes, uid),
        detail: detail.summary,
    };
}

async function learnerCounts({ app, ObjectId, domainId, uid, recordId }) {
    const scope = { domainId, uid };
    return {
        gameRuns: await app.store.collection('codenavi.game.runs').countDocuments(scope),
        records: await app.store.collection('records').countDocuments(scope),
        operations: await app.store.collection('codenavi.operations').countDocuments(scope),
        tasksForRecord: await app.service.queue.countDocuments({
            type: 'codenavi',
            rid: new ObjectId(recordId),
        }),
        tasksTotal: await app.service.queue.countDocuments({}),
    };
}

/* ---------------------------------------------------------------------------
 * Scenario A: retry exact turn, no duplicate score, submission endpoint replay.
 * ------------------------------------------------------------------------- */
async function runRetryScenario({ rootDir, tempDir, createApp, ObjectId, buildUser }) {
    const domainId = 'phase03retry';
    const topologies = buildTopologies();
    const campaignPath = join(tempDir, 'retry-campaign.json');
    const delivered = [];
    const app = createApp({
        domainId,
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
        emailVerificationDelivery: async (_domainId, _username, _email, token) => {
            delivered.push({ token });
        },
    });
    const cleanups = [];
    try {
        const info = await app.start();
        assert.ok(info.port > 0 && info.port !== 8888, 'retry app must listen on an ephemeral non-8888 port');
        cleanups.push(
            await app.service.registerExecutor(
                'system_design',
                'sysdesign_sim',
                createFixtureExecutor(topologies, 'tc03retry-phase03-retry-fixture-v1'),
            ),
        );
        const author = makeClient(info.origin, { 'x-test-role': 'author', 'x-test-uid': '501' });
        const admin = makeClient(info.origin, { 'x-test-role': 'admin', 'x-test-uid': '900' });
        await Promise.all([author.prime(), admin.prime()]);

        const p1 = await publishNewProblem({
            author,
            admin,
            version: 'P1',
            manifest: buildSystemDesignManifest({
                topologies,
                label: 'P1',
                title: 'TC03 Retry Problem One',
                statementVi: 'De kiem chung thu lai luot 1.',
                statementEn: 'Retry fixture problem one.',
                worldTitle: 'TC03 Retry World P1',
            }),
        });
        const p2 = await publishNewProblem({
            author,
            admin,
            version: 'P2',
            manifest: buildSystemDesignManifest({
                topologies,
                label: 'P2',
                title: 'TC03 Retry Problem Two',
                statementVi: 'De kiem chung thu lai luot 2.',
                statementEn: 'Retry fixture problem two.',
                worldTitle: 'TC03 Retry World P2',
            }),
        });
        writeCampaign(campaignPath, [p1.problemId, p2.problemId]);
        assert.equal(p1.problemId, 1);
        assert.equal(p2.problemId, 2);

        const control = makeClient(info.origin);
        const retry = makeClient(info.origin);
        await Promise.all([control.prime(), retry.prime()]);
        const controlAccount = await registerAndVerifyLearner({
            client: control,
            delivered,
            username: 'tcretrycontrol',
            displayName: 'Retry Control',
            email: 'tcretrycontrol@example.test',
        });
        const retryAccount = await registerAndVerifyLearner({
            client: retry,
            delivered,
            username: 'tcretryrunner',
            displayName: 'Retry Runner',
            email: 'tcretryrunner@example.test',
        });
        assert.notEqual(controlAccount.uid, retryAccount.uid);

        const countsFor = (uid, recordId) =>
            learnerCounts({ app, ObjectId, domainId, uid, recordId });

        // Control: one game run on P1, executed to AC (3 stars), no retries.
        const controlBody = {
            levelId: p1.problemId,
            topology: topologies.reference,
            runtimeId: 'sysdesign_sim',
            revisionId: p1.revisionId,
            idempotencyKey: 'tc03retry-control-p1-01',
        };
        const controlRes = await control.post(P.gameRuns, controlBody);
        assert.equal(controlRes.status, 202, `control game run ${controlRes.status} ${controlRes.text.slice(0, 160)}`);
        assert.equal(controlRes.json.quota.counted, true);
        assert.equal(controlRes.json.quota.runsUsed, 1);
        assert.equal(controlRes.json.quota.limit, 50);
        const controlRid = String(controlRes.json.recordId);
        const controlAdmissionCounts = await countsFor(controlAccount.uid, controlRid);
        assert.deepEqual(controlAdmissionCounts, {
            gameRuns: 1,
            records: 1,
            operations: 1,
            tasksForRecord: 1,
            tasksTotal: 1,
        });
        await executeTaskForRecord(app, ObjectId, controlRid);
        const controlAfterSingle = await scoreSnapshot({
            client: control,
            uid: controlAccount.uid,
            recordId: controlRid,
            expectedRevisionId: p1.revisionId,
        });
        assert.equal(controlAfterSingle.detail.verdict, 'AC');
        assert.equal(controlAfterSingle.detail.stars, 3);
        assert.equal(controlAfterSingle.detail.lifecycle, 'finished');
        assert.equal(controlAfterSingle.profile.totalStars, 3);
        assert.equal(controlAfterSingle.profile.runsUsed, 1);
        assert.equal(controlAfterSingle.map.levels[0].stars, 3);
        assert.equal(controlAfterSingle.map.levels[1].stars, 0);
        assert.equal(controlAfterSingle.weekly.viewer.points, 3);
        assert.equal(controlAfterSingle.leaderboard.total, 1);
        assert.equal(controlAfterSingle.leaderboard.viewerRow.solved, 1);
        assert.equal(controlAfterSingle.leaderboard.viewerRow.submissions, 1);
        assert.equal(controlAfterSingle.leaderboard.viewerRow.accepted, 1);

        // Retry learner: first run on P1 with key K1, executed to AC (3 stars).
        const retryBody = {
            levelId: p1.problemId,
            topology: topologies.reference,
            runtimeId: 'sysdesign_sim',
            revisionId: p1.revisionId,
            idempotencyKey: 'tc03retry-run-p1-01',
        };
        const firstRes = await retry.post(P.gameRuns, retryBody);
        assert.equal(firstRes.status, 202, `retry first run ${firstRes.status} ${firstRes.text.slice(0, 160)}`);
        assert.equal(firstRes.json.quota.counted, true);
        assert.equal(firstRes.json.quota.runsUsed, 1);
        assert.equal(firstRes.json.quota.limit, 50);
        const firstRecordId = String(firstRes.json.recordId);
        assert.notEqual(firstRecordId, controlRid);
        const firstAdmissionCounts = await countsFor(retryAccount.uid, firstRecordId);
        assert.deepEqual(firstAdmissionCounts, {
            gameRuns: 1,
            records: 1,
            operations: 1,
            tasksForRecord: 1,
            tasksTotal: 2,
        });
        await executeTaskForRecord(app, ObjectId, firstRecordId);
        const retryAfterFirst = await scoreSnapshot({
            client: retry,
            uid: retryAccount.uid,
            recordId: firstRecordId,
            expectedRevisionId: p1.revisionId,
        });
        assert.equal(retryAfterFirst.detail.verdict, 'AC');
        assert.equal(retryAfterFirst.detail.stars, 3);
        assert.equal(retryAfterFirst.profile.totalStars, 3);
        assert.equal(retryAfterFirst.profile.runsUsed, 1);
        assert.equal(retryAfterFirst.map.levels[0].stars, 3);
        assert.equal(retryAfterFirst.map.levels[1].stars, 0);
        assert.equal(retryAfterFirst.weekly.viewer.points, 3);
        assert.equal(retryAfterFirst.leaderboard.total, 2);
        assert.equal(retryAfterFirst.leaderboard.viewerRow.solved, 1);
        assert.equal(retryAfterFirst.leaderboard.viewerRow.submissions, 1);
        assert.equal(retryAfterFirst.leaderboard.viewerRow.accepted, 1);

        // Exact-key/content retry x3 after the record is finished.
        const retries = [];
        for (let attempt = 1; attempt <= 3; attempt += 1) {
            const res = await retry.post(P.gameRuns, retryBody);
            assert.equal(res.status, 202, `retry ${attempt} status ${res.status} ${res.text.slice(0, 160)}`);
            const sameRecordId = String(res.json.recordId) === firstRecordId;
            const counted = res.json.quota?.counted;
            const runsUsed = res.json.quota?.runsUsed;
            const limit = res.json.quota?.limit;
            assert.equal(sameRecordId, true, 'replay must return the original recordId');
            assert.equal(counted, false, 'replay must not count a new run');
            assert.equal(runsUsed, 1);
            assert.equal(limit, 50);
            const counts = await countsFor(retryAccount.uid, firstRecordId);
            assert.deepEqual(counts, {
                gameRuns: 1,
                records: 1,
                operations: 1,
                tasksForRecord: 1,
                tasksTotal: 2,
            });
            const snapshot = await scoreSnapshot({
                client: retry,
                uid: retryAccount.uid,
                recordId: firstRecordId,
                expectedRevisionId: p1.revisionId,
            });
            assert.equal(snapshot.profile.totalStars, 3);
            assert.equal(snapshot.profile.runsUsed, 1);
            assert.equal(snapshot.map.totalStars, 3);
            assert.equal(snapshot.map.levels[0].stars, 3);
            assert.equal(snapshot.map.levels[1].stars, 0);
            assert.equal(snapshot.weekly.viewer.points, 3);
            assert.equal(snapshot.leaderboard.total, 2);
            assert.equal(snapshot.leaderboard.itemsCount, 2);
            assert.equal(snapshot.leaderboard.viewerRow.solved, 1);
            assert.equal(snapshot.leaderboard.viewerRow.submissions, 1);
            assert.equal(snapshot.leaderboard.viewerRow.accepted, 1);
            assert.equal(snapshot.detail.verdict, 'AC');
            assert.equal(snapshot.detail.stars, 3);
            retries.push({
                attempt,
                status: res.status,
                sameRecordId,
                counted,
                runsUsed,
                limit,
                counts,
                snapshot,
            });
        }
        const retryAfterRetries = await scoreSnapshot({
            client: retry,
            uid: retryAccount.uid,
            recordId: firstRecordId,
            expectedRevisionId: p1.revisionId,
        });

        const controlRow = controlAfterSingle.leaderboard.viewerRow;
        const retryRowAfterRetries = retryAfterRetries.leaderboard.viewerRow;
        const controlVsRetry = {
            controlProfileTotalStars: controlAfterSingle.profile.totalStars,
            retryProfileTotalStars: retryAfterRetries.profile.totalStars,
            profileTotalStarsEqual: controlAfterSingle.profile.totalStars === retryAfterRetries.profile.totalStars,
            controlProfileRunsUsed: controlAfterSingle.profile.runsUsed,
            retryProfileRunsUsed: retryAfterRetries.profile.runsUsed,
            profileRunsUsedEqual: controlAfterSingle.profile.runsUsed === retryAfterRetries.profile.runsUsed,
            controlMapTotalStars: controlAfterSingle.map.totalStars,
            retryMapTotalStars: retryAfterRetries.map.totalStars,
            mapTotalStarsEqual: controlAfterSingle.map.totalStars === retryAfterRetries.map.totalStars,
            mapLevelsEqual:
                JSON.stringify(controlAfterSingle.map.levels) === JSON.stringify(retryAfterRetries.map.levels),
            controlWeeklyViewerPoints: controlAfterSingle.weekly.viewer.points,
            retryWeeklyViewerPoints: retryAfterRetries.weekly.viewer.points,
            weeklyViewerPointsEqual:
                controlAfterSingle.weekly.viewer.points === retryAfterRetries.weekly.viewer.points,
            leaderboardViewerSolvedEqual: controlRow.solved === retryRowAfterRetries.solved,
            leaderboardViewerSubmissionsEqual: controlRow.submissions === retryRowAfterRetries.submissions,
            leaderboardViewerAcceptedEqual: controlRow.accepted === retryRowAfterRetries.accepted,
            leaderboardViewerRowEqual: JSON.stringify(controlRow) === JSON.stringify(retryRowAfterRetries),
        };
        assert.equal(controlVsRetry.profileTotalStarsEqual, true);
        assert.equal(controlVsRetry.profileRunsUsedEqual, true);
        assert.equal(controlVsRetry.mapTotalStarsEqual, true);
        assert.equal(controlVsRetry.mapLevelsEqual, true);
        assert.equal(controlVsRetry.weeklyViewerPointsEqual, true);
        assert.equal(controlVsRetry.leaderboardViewerRowEqual, true);

        // Same key, different valid content: conflict, original preserved, no extra rows.
        const conflictRes = await retry.post(P.gameRuns, { ...retryBody, topology: topologies.alt });
        assert.equal(conflictRes.status, 409);
        assert.equal(conflictRes.json.error.code, 'IDEMPOTENCY_CONFLICT');
        const conflictCounts = await countsFor(retryAccount.uid, firstRecordId);
        assert.deepEqual(conflictCounts, {
            gameRuns: 1,
            records: 1,
            operations: 1,
            tasksForRecord: 1,
            tasksTotal: 2,
        });
        const conflictSnapshot = await scoreSnapshot({
            client: retry,
            uid: retryAccount.uid,
            recordId: firstRecordId,
            expectedRevisionId: p1.revisionId,
        });
        assert.equal(conflictSnapshot.detail.verdict, 'AC');
        assert.equal(conflictSnapshot.detail.stars, 3);
        assert.equal(conflictSnapshot.profile.totalStars, 3);
        assert.equal(conflictSnapshot.profile.runsUsed, 1);
        const conflictEvidence = {
            status: conflictRes.status,
            code: conflictRes.json.error.code,
            countsAfter: conflictCounts,
            originalDetailStillAc: conflictSnapshot.detail.verdict === 'AC' && conflictSnapshot.detail.stars === 3,
            starsAfter: conflictSnapshot.profile.totalStars,
            runsUsedAfter: conflictSnapshot.profile.runsUsed,
        };

        // Second distinct submission: P2 game run with a new key, stars increase once.
        const secondBody = {
            levelId: p2.problemId,
            topology: topologies.reference,
            runtimeId: 'sysdesign_sim',
            revisionId: p2.revisionId,
            idempotencyKey: 'tc03retry-run-p2-01',
        };
        const secondRes = await retry.post(P.gameRuns, secondBody);
        assert.equal(secondRes.status, 202, `second distinct run ${secondRes.status} ${secondRes.text.slice(0, 160)}`);
        assert.equal(secondRes.json.quota.counted, true);
        assert.equal(secondRes.json.quota.runsUsed, 2);
        assert.equal(secondRes.json.quota.limit, 50);
        const secondRecordId = String(secondRes.json.recordId);
        assert.notEqual(secondRecordId, firstRecordId);
        assert.notEqual(secondRecordId, controlRid);
        const secondAdmissionCounts = await countsFor(retryAccount.uid, secondRecordId);
        assert.deepEqual(secondAdmissionCounts, {
            gameRuns: 2,
            records: 2,
            operations: 2,
            tasksForRecord: 1,
            tasksTotal: 3,
        });
        await executeTaskForRecord(app, ObjectId, secondRecordId);
        const afterSecond = await scoreSnapshot({
            client: retry,
            uid: retryAccount.uid,
            recordId: secondRecordId,
            expectedRevisionId: p2.revisionId,
        });
        assert.equal(afterSecond.detail.verdict, 'AC');
        assert.equal(afterSecond.detail.stars, 3);
        assert.equal(afterSecond.profile.totalStars, 6);
        assert.equal(afterSecond.profile.runsUsed, 2);
        assert.equal(afterSecond.map.totalStars, 6);
        assert.equal(afterSecond.map.levels[0].stars, 3);
        assert.equal(afterSecond.map.levels[1].stars, 3);
        assert.equal(afterSecond.weekly.viewer.points, 6);
        assert.equal(afterSecond.weekly.viewer.clearedLevels, 2);
        assert.equal(afterSecond.leaderboard.total, 2);
        assert.equal(afterSecond.leaderboard.itemsCount, 2);
        assert.equal(afterSecond.leaderboard.viewerRow.solved, 2);
        assert.equal(afterSecond.leaderboard.viewerRow.submissions, 2);
        assert.equal(afterSecond.leaderboard.viewerRow.accepted, 2);
        const secondDistinctEvidence = {
            status: secondRes.status,
            counted: secondRes.json.quota.counted,
            runsUsed: secondRes.json.quota.runsUsed,
            limit: secondRes.json.quota.limit,
            recordIdDiffersFromFirst: secondRecordId !== firstRecordId,
            recordIdDiffersFromControl: secondRecordId !== controlRid,
            admissionCounts: secondAdmissionCounts,
            detail: afterSecond.detail,
            snapshot: afterSecond,
            starsBefore: retryAfterRetries.profile.totalStars,
            starsAfter: afterSecond.profile.totalStars,
            starsDelta: afterSecond.profile.totalStars - retryAfterRetries.profile.totalStars,
            starsIncreasedExactlyOnce: afterSecond.profile.totalStars - retryAfterRetries.profile.totalStars === 3,
            levelOneStarsAfter: afterSecond.map.levels[0].stars,
            levelTwoStarsAfter: afterSecond.map.levels[1].stars,
            leaderboardTotalUnchanged: afterSecond.leaderboard.total === retryAfterRetries.leaderboard.total,
            leaderboardItemsUnchanged: afterSecond.leaderboard.itemsCount === retryAfterRetries.leaderboard.itemsCount,
            leaderboardViewerSolvedBefore: retryAfterRetries.leaderboard.viewerRow.solved,
            leaderboardViewerSolvedAfter: afterSecond.leaderboard.viewerRow.solved,
        };
        assert.equal(secondDistinctEvidence.starsIncreasedExactlyOnce, true);
        assert.equal(secondDistinctEvidence.leaderboardTotalUnchanged, true);
        assert.equal(secondDistinctEvidence.leaderboardItemsUnchanged, true);

        // Submission endpoint replay: POST /submissions once, finish, replay x3.
        const submitBody = {
            problemId: p2.problemId,
            revisionId: p2.revisionId,
            runtimeId: 'sysdesign_sim',
            source: topologies.reference,
            idempotencyKey: 'tc03retry-control-sub-p2-01',
        };
        const submitRes = await control.post(P.submissions, submitBody);
        assert.equal(submitRes.status, 202, `submission submit ${submitRes.status} ${submitRes.text.slice(0, 160)}`);
        assert.equal(submitRes.json.lifecycle, 'queued');
        const submitRecordId = String(submitRes.json.recordId);
        assert.notEqual(submitRecordId, controlRid);
        const submitAdmissionCounts = await countsFor(controlAccount.uid, submitRecordId);
        assert.deepEqual(submitAdmissionCounts, {
            gameRuns: 1,
            records: 2,
            operations: 2,
            tasksForRecord: 1,
            tasksTotal: 4,
        });
        await executeTaskForRecord(app, ObjectId, submitRecordId);
        const submitAfterExecute = await scoreSnapshot({
            client: control,
            uid: controlAccount.uid,
            recordId: submitRecordId,
            expectedRevisionId: p2.revisionId,
        });
        assert.equal(submitAfterExecute.detail.verdict, 'AC');
        assert.equal(submitAfterExecute.detail.stars, 3);
        assert.equal(submitAfterExecute.profile.totalStars, 6);
        assert.equal(submitAfterExecute.profile.runsUsed, 1);
        assert.equal(submitAfterExecute.map.levels[0].stars, 3);
        assert.equal(submitAfterExecute.map.levels[1].stars, 3);
        assert.equal(submitAfterExecute.leaderboard.viewerRow.solved, 2);
        assert.equal(submitAfterExecute.leaderboard.viewerRow.submissions, 2);
        assert.equal(submitAfterExecute.leaderboard.viewerRow.accepted, 2);

        const submitRetries = [];
        for (let attempt = 1; attempt <= 3; attempt += 1) {
            const res = await control.post(P.submissions, submitBody);
            assert.equal(res.status, 202, `submit replay ${attempt} status ${res.status}`);
            const sameRecordId = String(res.json.recordId) === submitRecordId;
            assert.equal(sameRecordId, true);
            assert.equal(res.json.lifecycle, 'finished');
            assert.equal(res.json.verdict, 'AC');
            assert.equal(res.json.stars, 3);
            const counts = await countsFor(controlAccount.uid, submitRecordId);
            assert.deepEqual(counts, {
                gameRuns: 1,
                records: 2,
                operations: 2,
                tasksForRecord: 1,
                tasksTotal: 4,
            });
            const snapshot = await scoreSnapshot({
                client: control,
                uid: controlAccount.uid,
                recordId: submitRecordId,
                expectedRevisionId: p2.revisionId,
            });
            assert.equal(snapshot.profile.totalStars, 6);
            assert.equal(snapshot.profile.runsUsed, 1);
            assert.equal(snapshot.map.totalStars, 6);
            assert.equal(snapshot.leaderboard.total, 2);
            assert.equal(snapshot.leaderboard.viewerRow.solved, 2);
            assert.equal(snapshot.leaderboard.viewerRow.submissions, 2);
            assert.equal(snapshot.leaderboard.viewerRow.accepted, 2);
            submitRetries.push({
                attempt,
                status: res.status,
                sameRecordId,
                lifecycle: res.json.lifecycle,
                verdict: res.json.verdict,
                stars: res.json.stars,
                counts,
                snapshot,
            });
        }
        const submitConflictRes = await control.post(P.submissions, {
            ...submitBody,
            source: topologies.alt,
        });
        assert.equal(submitConflictRes.status, 409);
        assert.equal(submitConflictRes.json.error.code, 'IDEMPOTENCY_CONFLICT');
        const submitConflictCounts = await countsFor(controlAccount.uid, submitRecordId);
        assert.deepEqual(submitConflictCounts, {
            gameRuns: 1,
            records: 2,
            operations: 2,
            tasksForRecord: 1,
            tasksTotal: 4,
        });
        const submitConflictSnapshot = await scoreSnapshot({
            client: control,
            uid: controlAccount.uid,
            recordId: submitRecordId,
            expectedRevisionId: p2.revisionId,
        });
        assert.equal(submitConflictSnapshot.detail.verdict, 'AC');
        assert.equal(submitConflictSnapshot.detail.stars, 3);
        assert.equal(submitConflictSnapshot.profile.totalStars, 6);

        const submissionEndpointReplay = {
            firstSubmit: {
                status: submitRes.status,
                lifecycle: submitRes.json.lifecycle,
                recordIdDiffersFromGameRun: submitRecordId !== controlRid,
                admissionCounts: submitAdmissionCounts,
                detailAfterExecute: submitAfterExecute.detail,
                snapshotAfterExecute: submitAfterExecute,
            },
            retries: submitRetries,
            countsAfterReplays: submitRetries[submitRetries.length - 1].counts,
            profileRunsUsedAfterSubmit: submitAfterExecute.profile.runsUsed,
            profileTotalStarsAfterReplays: submitRetries[submitRetries.length - 1].snapshot.profile.totalStars,
            profileRunsUsedUnchangedBySubmitEndpoint: submitAfterExecute.profile.runsUsed === 1,
            conflictDifferentSource: {
                status: submitConflictRes.status,
                code: submitConflictRes.json.error.code,
                countsAfter: submitConflictCounts,
                detailStillAc: submitConflictSnapshot.detail.verdict === 'AC',
                starsAfter: submitConflictSnapshot.profile.totalStars,
            },
        };

        return {
            scope:
                'clean-HEAD HTTP createApp (devLocal=false, MemoryStore, 127.0.0.1 ephemeral non-8888, worker=false) with real registered+verified learner accounts, header authenticate overlay for author/admin, local fixture system_design sysdesign_sim executor registered via public service.registerExecutor; validation and task execution run in-process, no real sandbox or network transport',
            accounts: {
                controlRegisterStatus: controlAccount.registerStatus,
                controlVerifyStatus: controlAccount.verifyStatus,
                retryRegisterStatus: retryAccount.registerStatus,
                retryVerifyStatus: retryAccount.verifyStatus,
                distinctLearnerCount: 2,
                distinctUids: controlAccount.uid !== retryAccount.uid,
            },
            problems: {
                p1Publish: p1.evidence,
                p2Publish: p2.evidence,
            },
            controlSingleSubmit: {
                status: controlRes.status,
                counted: controlRes.json.quota.counted,
                runsUsed: controlRes.json.quota.runsUsed,
                limit: controlRes.json.quota.limit,
                admissionCounts: controlAdmissionCounts,
                snapshot: controlAfterSingle,
            },
            retryFirstRun: {
                status: firstRes.status,
                counted: firstRes.json.quota.counted,
                runsUsed: firstRes.json.quota.runsUsed,
                limit: firstRes.json.quota.limit,
                recordIdDiffersFromControl: firstRecordId !== controlRid,
                admissionCounts: firstAdmissionCounts,
                snapshot: retryAfterFirst,
            },
            retries,
            retryAfterRetriesSnapshot: retryAfterRetries,
            controlVsRetryAfterRetries: controlVsRetry,
            conflictDifferentTopology: conflictEvidence,
            secondDistinctSubmission: secondDistinctEvidence,
            submissionEndpointReplay,
            finalTotals: {
                retryGameRuns: await app.store
                    .collection('codenavi.game.runs')
                    .countDocuments({ domainId, uid: retryAccount.uid }),
                retryRecords: await app.store
                    .collection('records')
                    .countDocuments({ domainId, uid: retryAccount.uid }),
                retryOperations: await app.store
                    .collection('codenavi.operations')
                    .countDocuments({ domainId, uid: retryAccount.uid }),
                controlGameRuns: await app.store
                    .collection('codenavi.game.runs')
                    .countDocuments({ domainId, uid: controlAccount.uid }),
                controlRecords: await app.store
                    .collection('records')
                    .countDocuments({ domainId, uid: controlAccount.uid }),
                controlOperations: await app.store
                    .collection('codenavi.operations')
                    .countDocuments({ domainId, uid: controlAccount.uid }),
                tasksTotal: await app.service.queue.countDocuments({}),
                retryTotalStars: afterSecond.profile.totalStars,
                controlTotalStars: submitConflictSnapshot.profile.totalStars,
            },
        };
    } finally {
        for (const cleanup of cleanups.reverse()) {
            try {
                await cleanup();
            } catch {
                /* cleanup best-effort */
            }
        }
        await app.close().catch(() => {});
    }
}

/* ---------------------------------------------------------------------------
 * Scenario B: domain isolation over one shared MemoryStore with two apps.
 * ------------------------------------------------------------------------- */
async function runIsolationScenario({ rootDir, tempDir, createApp, ObjectId, buildUser, MemoryStore }) {
    const domainA = 'phase03iso-a';
    const domainB = 'phase03iso-b';
    const topologies = buildTopologies();
    const sharedStore = new MemoryStore();
    const campaignPath = join(tempDir, 'iso-campaign.json');
    writeCampaign(campaignPath, [1]);
    const deliveredA = [];
    const deliveredB = [];
    const common = {
        devLocal: false,
        port: 0,
        host: '127.0.0.1',
        worker: false,
        seedProblems: false,
        judgeRoster: false,
        store: sharedStore,
        rootDir,
        frontendDir: join(rootDir, 'apps/web'),
        campaignFile: campaignPath,
        sessionSecret: SESSION_SECRET,
        authenticate: (req) => identityFor(req, buildUser),
    };
    const appA = createApp({
        ...common,
        domainId: domainA,
        emailVerificationDelivery: async (_d, _u, _e, token) => {
            deliveredA.push({ token });
        },
    });
    const appB = createApp({
        ...common,
        domainId: domainB,
        emailVerificationDelivery: async (_d, _u, _e, token) => {
            deliveredB.push({ token });
        },
    });
    const cleanups = [];
    try {
        const [infoA, infoB] = await Promise.all([appA.start(), appB.start()]);
        assert.ok(infoA.port > 0 && infoA.port !== 8888, 'domain A app must listen on ephemeral non-8888 port');
        assert.ok(infoB.port > 0 && infoB.port !== 8888, 'domain B app must listen on ephemeral non-8888 port');
        cleanups.push(
            await appA.service.registerExecutor(
                'system_design',
                'sysdesign_sim',
                createFixtureExecutor(topologies, 'tc03retry-phase03-iso-fixture-a'),
            ),
        );
        cleanups.push(
            await appB.service.registerExecutor(
                'system_design',
                'sysdesign_sim',
                createFixtureExecutor(topologies, 'tc03retry-phase03-iso-fixture-b'),
            ),
        );

        const authorA = makeClient(infoA.origin, { 'x-test-role': 'author', 'x-test-uid': '501' });
        const adminA = makeClient(infoA.origin, { 'x-test-role': 'admin', 'x-test-uid': '900' });
        const authorB = makeClient(infoB.origin, { 'x-test-role': 'author', 'x-test-uid': '501' });
        const adminB = makeClient(infoB.origin, { 'x-test-role': 'admin', 'x-test-uid': '900' });
        const guestA = makeClient(infoA.origin);
        const guestB = makeClient(infoB.origin);
        await Promise.all([authorA.prime(), adminA.prime(), authorB.prime(), adminB.prime(), guestA.prime(), guestB.prime()]);

        const titleA = 'TC03 Isolation Problem A';
        const titleB = 'TC03 Isolation Problem B';
        const statementA = 'Domain A isolation fixture statement.';
        const statementB = 'Domain B isolation fixture statement.';

        // Publish only domain A first so domain B is empty when probed.
        const problemA = await publishNewProblem({
            author: authorA,
            admin: adminA,
            version: 'isoA',
            manifest: buildSystemDesignManifest({
                topologies,
                label: 'IsoA',
                title: titleA,
                statementVi: statementA,
                statementEn: statementA,
                worldTitle: 'Isolation World A',
            }),
        });
        assert.equal(problemA.problemId, 1);

        const col = (name) => sharedStore.collection(name);
        const domainCounts = async (name) => ({
            a: await col(name).countDocuments({ domainId: domainA }),
            b: await col(name).countDocuments({ domainId: domainB }),
            total: await col(name).countDocuments({}),
        });

        const catalogListBEmpty = await guestB.get(`${P.catalogProblems}?pageSize=100`);
        assert.equal(catalogListBEmpty.status, 200);
        assert.equal(catalogListBEmpty.json.total, 0);
        const catalogProblemBEmpty = await guestB.get(`${P.catalogProblems}/${problemA.problemId}`);
        assert.equal(catalogProblemBEmpty.status, 404);
        assert.equal(catalogProblemBEmpty.json.error.code, 'PROBLEM_NOT_FOUND');
        const authoringListBEmpty = await authorB.get(
            `${P.authoringProblems}/${problemA.problemId}/revisions`,
        );
        assert.equal(authoringListBEmpty.status, 404);
        assert.equal(authoringListBEmpty.json.error.code, 'PROBLEM_NOT_FOUND');
        const preCreateRows = {
            problems: await domainCounts('problems'),
            publications: await domainCounts('codenavi.publications'),
            revisions: await domainCounts('codenavi.revisions'),
        };
        assert.deepEqual(preCreateRows.problems, { a: 1, b: 0, total: 1 });

        // Publish domain B problem; it receives the same numeric problemId (1) in its own domain.
        const problemB = await publishNewProblem({
            author: authorB,
            admin: adminB,
            version: 'isoB',
            manifest: buildSystemDesignManifest({
                topologies,
                label: 'IsoB',
                title: titleB,
                statementVi: statementB,
                statementEn: statementB,
                worldTitle: 'Isolation World B',
            }),
        });
        assert.equal(problemB.problemId, 1);
        assert.notEqual(problemA.revisionId, problemB.revisionId);

        const catalogReadA = await guestA.get(`${P.catalogProblems}/${problemA.problemId}`);
        assert.equal(catalogReadA.status, 200);
        assert.equal(catalogReadA.json.title, titleA);
        assert.equal(catalogReadA.json.revisionId, problemA.revisionId);
        const catalogReadB = await guestB.get(`${P.catalogProblems}/${problemB.problemId}`);
        assert.equal(catalogReadB.status, 200);
        assert.equal(catalogReadB.json.title, titleB);
        assert.equal(catalogReadB.json.revisionId, problemB.revisionId);
        const catalogListA = await guestA.get(`${P.catalogProblems}?pageSize=100`);
        const catalogListB = await guestB.get(`${P.catalogProblems}?pageSize=100`);
        assert.equal(catalogListA.status, 200);
        assert.equal(catalogListB.status, 200);
        assert.equal(catalogListA.json.total, 1);
        assert.equal(catalogListB.json.total, 1);
        assert.equal(catalogListA.json.items[0].revisionId, problemA.revisionId);
        assert.equal(catalogListB.json.items[0].revisionId, problemB.revisionId);

        const authoringListA = await authorA.get(`${P.authoringProblems}/${problemA.problemId}/revisions`);
        const authoringListB = await authorB.get(`${P.authoringProblems}/${problemB.problemId}/revisions`);
        assert.equal(authoringListA.status, 200);
        assert.equal(authoringListB.status, 200);
        assert.equal(authoringListA.json.items.length, 1);
        assert.equal(authoringListB.json.items.length, 1);
        assert.equal(authoringListA.json.items.some((item) => item.revisionId === problemB.revisionId), false);
        assert.equal(authoringListB.json.items.some((item) => item.revisionId === problemA.revisionId), false);
        const foreignRevisionPreviewB = await authorB.get(
            `${P.authoringProblems}/${problemB.problemId}/revisions/${problemA.revisionId}/preview`,
        );
        assert.equal(foreignRevisionPreviewB.status, 404);
        assert.equal(foreignRevisionPreviewB.json.error.code, 'REVISION_NOT_FOUND');
        const foreignRevisionPrivateB = await authorB.get(
            `${P.authoringProblems}/${problemB.problemId}/revisions/${problemA.revisionId}`,
        );
        assert.equal(foreignRevisionPrivateB.status, 404);
        assert.equal(foreignRevisionPrivateB.json.error.code, 'REVISION_NOT_FOUND');

        // Same username registered independently in both domains; numeric uid collides by design.
        const learnerA = makeClient(infoA.origin);
        const learnerB = makeClient(infoB.origin);
        await Promise.all([learnerA.prime(), learnerB.prime()]);
        const accountA = await registerAndVerifyLearner({
            client: learnerA,
            delivered: deliveredA,
            username: 'isolearner',
            displayName: 'Isolation Learner A',
            email: 'isolearn-a@example.test',
        });
        const accountB = await registerAndVerifyLearner({
            client: learnerB,
            delivered: deliveredB,
            username: 'isolearner',
            displayName: 'Isolation Learner B',
            email: 'isolearn-b@example.test',
        });
        assert.equal(accountA.uid, accountB.uid, 'fresh domain-scoped nextUid gives both domains uid 1');

        const foreignSession = await rawGetWithCookie(
            infoB.origin,
            P.session,
            learnerA.cookieHeader(),
        );
        assert.equal(foreignSession.status, 200);
        const foreignSessionAuthenticated =
            Number.isSafeInteger(foreignSession.json?.user?.id) && foreignSession.json.user.id > 0;
        assert.equal(foreignSessionAuthenticated, false);
        const foreignProfile = await rawGetWithCookie(
            infoB.origin,
            P.gameProfile,
            learnerA.cookieHeader(),
        );
        assert.equal(foreignProfile.status, 401);
        assert.equal(foreignProfile.json.error.code, 'AUTHENTICATION_REQUIRED');

        // Domain A learner runs two distinct designs on its own problem (P1, fresh domain id 1).
        const runA1 = await learnerA.post(P.gameRuns, {
            levelId: problemA.problemId,
            topology: topologies.reference,
            runtimeId: 'sysdesign_sim',
            revisionId: problemA.revisionId,
            idempotencyKey: 'tc03retry-iso-a-01',
        });
        assert.equal(runA1.status, 202, `domain A run 1 ${runA1.status} ${runA1.text.slice(0, 160)}`);
        assert.equal(runA1.json.quota.counted, true);
        assert.equal(runA1.json.quota.runsUsed, 1);
        const recordA1 = String(runA1.json.recordId);
        await executeTaskForRecord(appA, ObjectId, recordA1);
        const detailA1 = await readRecordDetail(learnerA, recordA1, problemA.revisionId);
        assert.equal(detailA1.summary.verdict, 'AC');
        assert.equal(detailA1.summary.stars, 3);
        const runA2 = await learnerA.post(P.gameRuns, {
            levelId: problemA.problemId,
            topology: topologies.acAlt,
            runtimeId: 'sysdesign_sim',
            revisionId: problemA.revisionId,
            idempotencyKey: 'tc03retry-iso-a-02',
        });
        assert.equal(runA2.status, 202, `domain A run 2 ${runA2.status} ${runA2.text.slice(0, 160)}`);
        assert.equal(runA2.json.quota.counted, true);
        assert.equal(runA2.json.quota.runsUsed, 2);
        const recordA2 = String(runA2.json.recordId);
        await executeTaskForRecord(appA, ObjectId, recordA2);
        const detailA2 = await readRecordDetail(learnerA, recordA2, problemA.revisionId);
        assert.equal(detailA2.summary.verdict, 'AC');
        assert.equal(detailA2.summary.stars, 3);

        const profileABefore = await learnerA.get(P.gameProfile);
        const mapABefore = await learnerA.get(P.gameMap);
        const leaderAConcise = await learnerA.get(`${P.leaderboard}?limit=50`);
        assert.equal(profileABefore.status, 200);
        assert.equal(profileABefore.json.totalStars, 3);
        assert.equal(profileABefore.json.runsUsed, 2);
        assert.equal(mapABefore.status, 200);
        assert.equal(mapABefore.json.totalStars, 3);
        assert.equal(mapABefore.json.levels[0].stars, 3);
        const leaderboardA = summarizeLeaderboard(leaderAConcise, accountA.uid);
        assert.equal(leaderboardA.total, 1);
        assert.equal(leaderboardA.itemsCount, 1);
        assert.deepEqual(leaderboardA.viewerRow, {
            rank: 1,
            solved: 1,
            submissions: 2,
            accepted: 2,
            acceptanceRate: 100,
        });

        // Domain B cannot read A's records or see A's stars/leaderboard before any B write.
        const crossLearnerRead = await learnerB.get(`${P.submissions}/${recordA1}`);
        assert.equal(crossLearnerRead.status, 404);
        assert.equal(crossLearnerRead.json.error.code, 'RECORD_NOT_FOUND');
        const crossAdminRead = await adminB.get(`${P.submissions}/${recordA1}`);
        assert.equal(crossAdminRead.status, 404);
        assert.equal(crossAdminRead.json.error.code, 'RECORD_NOT_FOUND');
        const historyBBefore = await learnerB.get(`${P.submissions}?problemId=${problemB.problemId}`);
        assert.equal(historyBBefore.status, 200);
        assert.equal(historyBBefore.json.total, 0);
        const profileBBefore = await learnerB.get(P.gameProfile);
        const mapBBefore = await learnerB.get(P.gameMap);
        assert.equal(profileBBefore.status, 200);
        assert.equal(profileBBefore.json.totalStars, 0);
        assert.equal(profileBBefore.json.runsUsed, 0);
        assert.equal(mapBBefore.status, 200);
        assert.equal(mapBBefore.json.totalStars, 0);
        assert.equal(mapBBefore.json.levels[0].stars, 0);
        const leaderBBefore = summarizeLeaderboard(await learnerB.get(`${P.leaderboard}?limit=50`), accountB.uid);
        assert.equal(leaderBBefore.total, 0);
        assert.equal(leaderBBefore.itemsCount, 0);
        assert.equal(leaderBBefore.viewerRow, null);

        // Domain B learner runs its own problem (same numeric problemId 1, B revision).
        const runB = await learnerB.post(P.gameRuns, {
            levelId: problemB.problemId,
            topology: topologies.reference,
            runtimeId: 'sysdesign_sim',
            revisionId: problemB.revisionId,
            idempotencyKey: 'tc03retry-iso-b-01',
        });
        assert.equal(runB.status, 202, `domain B run ${runB.status} ${runB.text.slice(0, 160)}`);
        assert.equal(runB.json.quota.counted, true);
        assert.equal(runB.json.quota.runsUsed, 1);
        assert.equal(runB.json.quota.limit, 50);
        const recordB1 = String(runB.json.recordId);
        assert.notEqual(recordB1, recordA1);
        assert.notEqual(recordB1, recordA2);
        await executeTaskForRecord(appB, ObjectId, recordB1);
        const detailB1 = await readRecordDetail(learnerB, recordB1, problemB.revisionId);
        assert.equal(detailB1.summary.verdict, 'AC');
        assert.equal(detailB1.summary.stars, 3);
        const profileBAfter = await learnerB.get(P.gameProfile);
        const mapBAfter = await learnerB.get(P.gameMap);
        assert.equal(profileBAfter.status, 200);
        assert.equal(profileBAfter.json.totalStars, 3);
        assert.equal(profileBAfter.json.runsUsed, 1);
        assert.equal(mapBAfter.status, 200);
        assert.equal(mapBAfter.json.totalStars, 3);
        assert.equal(mapBAfter.json.levels[0].stars, 3);
        const leaderboardB = summarizeLeaderboard(await learnerB.get(`${P.leaderboard}?limit=50`), accountB.uid);
        assert.equal(leaderboardB.total, 1);
        assert.equal(leaderboardB.itemsCount, 1);
        assert.deepEqual(leaderboardB.viewerRow, {
            rank: 1,
            solved: 1,
            submissions: 1,
            accepted: 1,
            acceptanceRate: 100,
        });

        // Prove B writes did not alter A projections or counts.
        const profileAAfter = await learnerA.get(P.gameProfile);
        const mapAAfter = await learnerA.get(P.gameMap);
        const leaderAAfter = summarizeLeaderboard(await learnerA.get(`${P.leaderboard}?limit=50`), accountA.uid);
        assert.equal(profileAAfter.status, 200);
        assert.equal(profileAAfter.json.totalStars, 3);
        assert.equal(profileAAfter.json.runsUsed, 2);
        assert.equal(mapAAfter.status, 200);
        assert.equal(mapAAfter.json.totalStars, 3);
        assert.equal(mapAAfter.json.levels[0].stars, 3);
        assert.deepEqual(leaderAAfter, leaderboardA);
        const detailA1AfterBWrite = await readRecordDetail(learnerA, recordA1, problemA.revisionId);
        assert.equal(detailA1AfterBWrite.summary.verdict, 'AC');
        assert.equal(detailA1AfterBWrite.summary.stars, 3);
        const crossReadAfterBWrite = await learnerB.get(`${P.submissions}/${recordA1}`);
        assert.equal(crossReadAfterBWrite.status, 404);
        assert.equal(crossReadAfterBWrite.json.error.code, 'RECORD_NOT_FOUND');

        // Bookmark isolation with colliding pid=1 and uid=1 in both domains.
        const bookmarkASet = await learnerA.post(`${P.catalogProblems}/${problemA.problemId}/bookmark`, {
            bookmarked: true,
        });
        assert.equal(bookmarkASet.status, 200);
        assert.equal(bookmarkASet.json.bookmarked, true);
        const catalogAReadBookmarked = await learnerA.get(`${P.catalogProblems}/${problemA.problemId}`);
        assert.equal(catalogAReadBookmarked.status, 200);
        assert.equal(catalogAReadBookmarked.json.bookmarked, true);
        const catalogBReadBeforeBookmark = await learnerB.get(`${P.catalogProblems}/${problemB.problemId}`);
        assert.equal(catalogBReadBeforeBookmark.status, 200);
        assert.equal(catalogBReadBeforeBookmark.json.bookmarked, false);
        const bookmarkBSet = await learnerB.post(`${P.catalogProblems}/${problemB.problemId}/bookmark`, {
            bookmarked: true,
        });
        assert.equal(bookmarkBSet.status, 200);
        assert.equal(bookmarkBSet.json.bookmarked, true);
        const catalogAReadStillBookmarked = await learnerA.get(`${P.catalogProblems}/${problemA.problemId}`);
        assert.equal(catalogAReadStillBookmarked.status, 200);
        assert.equal(catalogAReadStillBookmarked.json.bookmarked, true);
        const bookmarkAClear = await learnerA.post(`${P.catalogProblems}/${problemA.problemId}/bookmark`, {
            bookmarked: false,
        });
        assert.equal(bookmarkAClear.status, 200);
        assert.equal(bookmarkAClear.json.bookmarked, false);
        const catalogAReadAfterClear = await learnerA.get(`${P.catalogProblems}/${problemA.problemId}`);
        assert.equal(catalogAReadAfterClear.status, 200);
        assert.equal(catalogAReadAfterClear.json.bookmarked, false);
        const catalogBReadAfterAClear = await learnerB.get(`${P.catalogProblems}/${problemB.problemId}`);
        assert.equal(catalogBReadAfterAClear.status, 200);
        assert.equal(catalogBReadAfterAClear.json.bookmarked, true);

        const userRows = await domainCounts('codenavi.auth.users');
        assert.deepEqual(userRows, { a: 1, b: 1, total: 2 });
        const problemRows = await domainCounts('problems');
        assert.deepEqual(problemRows, { a: 1, b: 1, total: 2 });
        const publicationRows = await domainCounts('codenavi.publications');
        assert.deepEqual(publicationRows, { a: 1, b: 1, total: 2 });
        const revisionRows = await domainCounts('codenavi.revisions');
        assert.deepEqual(revisionRows, { a: 1, b: 1, total: 2 });
        const recordRows = await domainCounts('records');
        assert.deepEqual(recordRows, { a: 2, b: 1, total: 3 });
        const operationRows = await domainCounts('codenavi.operations');
        assert.deepEqual(operationRows, { a: 2, b: 1, total: 3 });
        const gameRunRows = await domainCounts('codenavi.game.runs');
        assert.deepEqual(gameRunRows, { a: 2, b: 1, total: 3 });
        const bookmarkRows = await domainCounts('bookmarks');
        assert.deepEqual(bookmarkRows, { a: 1, b: 1, total: 2 });
        const tasksTotal = await sharedStore.collection('tasks').countDocuments({});
        assert.equal(tasksTotal, 3);

        return {
            scope:
                'clean-HEAD HTTP: one shared MemoryStore injected into two createApp instances (domainId phase03iso-a / phase03iso-b), both listening on 127.0.0.1 ephemeral non-8888, devLocal=false, worker=false, real registered+verified learners reusing the same username (both uid 1) and problems colliding at numeric problemId 1, header authenticate overlay for author/admin, local fixture executor per app',
            apps: 2,
            sharedStoreKind: 'memory',
            preCreateDomainB: {
                catalogList: {
                    status: catalogListBEmpty.status,
                    total: catalogListBEmpty.json.total,
                    itemsCount: Array.isArray(catalogListBEmpty.json.items) ? catalogListBEmpty.json.items.length : 0,
                },
                catalogProblem: {
                    status: catalogProblemBEmpty.status,
                    code: catalogProblemBEmpty.json.error.code,
                },
                authoringRevisionList: {
                    status: authoringListBEmpty.status,
                    code: authoringListBEmpty.json.error.code,
                },
                rows: preCreateRows,
            },
            problemCreation: {
                domainAProblemIdIsOne: problemA.problemId === 1,
                domainBProblemIdSameNumberAsDomainA: problemA.problemId === problemB.problemId,
                revisionsDistinctAcrossDomains: problemA.revisionId !== problemB.revisionId,
                rows: {
                    problems: problemRows,
                    publications: publicationRows,
                    revisions: revisionRows,
                },
            },
            catalogIsolation: {
                readA: {
                    status: catalogReadA.status,
                    titleMatchesA: catalogReadA.json.title === titleA,
                    titleMatchesB: catalogReadA.json.title === titleB,
                    statementMatchesA: catalogReadA.json.statement?.en === statementA,
                    revisionIdEqualsRevA: catalogReadA.json.revisionId === problemA.revisionId,
                    revisionIdEqualsRevB: catalogReadA.json.revisionId === problemB.revisionId,
                },
                readB: {
                    status: catalogReadB.status,
                    titleMatchesB: catalogReadB.json.title === titleB,
                    titleMatchesA: catalogReadB.json.title === titleA,
                    statementMatchesB: catalogReadB.json.statement?.en === statementB,
                    revisionIdEqualsRevB: catalogReadB.json.revisionId === problemB.revisionId,
                    revisionIdEqualsRevA: catalogReadB.json.revisionId === problemA.revisionId,
                },
                listA: {
                    status: catalogListA.status,
                    total: catalogListA.json.total,
                    itemsCount: catalogListA.json.items.length,
                    itemRevisionEqualsRevA: catalogListA.json.items[0]?.revisionId === problemA.revisionId,
                    itemTitleMatchesA: catalogListA.json.items[0]?.title === titleA,
                },
                listB: {
                    status: catalogListB.status,
                    total: catalogListB.json.total,
                    itemsCount: catalogListB.json.items.length,
                    itemRevisionEqualsRevB: catalogListB.json.items[0]?.revisionId === problemB.revisionId,
                    itemTitleMatchesB: catalogListB.json.items[0]?.title === titleB,
                },
            },
            authoringIsolation: {
                listA: {
                    status: authoringListA.status,
                    itemCount: authoringListA.json.items.length,
                    containsRevA: authoringListA.json.items.some((item) => item.revisionId === problemA.revisionId),
                    containsRevB: authoringListA.json.items.some((item) => item.revisionId === problemB.revisionId),
                },
                listB: {
                    status: authoringListB.status,
                    itemCount: authoringListB.json.items.length,
                    containsRevB: authoringListB.json.items.some((item) => item.revisionId === problemB.revisionId),
                    containsRevA: authoringListB.json.items.some((item) => item.revisionId === problemA.revisionId),
                },
                previewForeignRevision: {
                    status: foreignRevisionPreviewB.status,
                    code: foreignRevisionPreviewB.json.error.code,
                },
                privateReadForeignRevision: {
                    status: foreignRevisionPrivateB.status,
                    code: foreignRevisionPrivateB.json.error.code,
                },
            },
            identityIsolation: {
                registerStatuses: [accountA.registerStatus, accountB.registerStatus],
                verifyStatuses: [accountA.verifyStatus, accountB.verifyStatus],
                sameUsernameAllowedBothDomains: true,
                sameNumericUidBothDomains: accountA.uid === accountB.uid,
                userRows,
                foreignCookieSessionOnB: {
                    status: foreignSession.status,
                    authenticated: foreignSessionAuthenticated,
                },
                foreignCookieProfileOnB: {
                    status: foreignProfile.status,
                    code: foreignProfile.json.error.code,
                },
            },
            gameRunIsolation: {
                runA1: {
                    status: runA1.status,
                    counted: runA1.json.quota.counted,
                    runsUsed: runA1.json.quota.runsUsed,
                    detail: detailA1.summary,
                },
                runA2: {
                    status: runA2.status,
                    counted: runA2.json.quota.counted,
                    runsUsed: runA2.json.quota.runsUsed,
                    detail: detailA2.summary,
                },
                profileABeforeBWrite: {
                    status: profileABefore.status,
                    totalStars: profileABefore.json.totalStars,
                    runsUsed: profileABefore.json.runsUsed,
                },
                mapABeforeBWrite: {
                    status: mapABefore.status,
                    totalStars: mapABefore.json.totalStars,
                    levelOneStars: mapABefore.json.levels[0].stars,
                },
                leaderboardABeforeBWrite: leaderboardA,
                profileBBeforeBWrite: {
                    status: profileBBefore.status,
                    totalStars: profileBBefore.json.totalStars,
                    runsUsed: profileBBefore.json.runsUsed,
                },
                mapBBeforeBWrite: {
                    status: mapBBefore.status,
                    totalStars: mapBBefore.json.totalStars,
                    levelOneStars: mapBBefore.json.levels[0].stars,
                },
                leaderboardBBeforeBWrite: leaderBBefore,
                crossDomainRecordReads: {
                    learnerBReadsA: {
                        status: crossLearnerRead.status,
                        code: crossLearnerRead.json.error.code,
                    },
                    adminBReadsA: {
                        status: crossAdminRead.status,
                        code: crossAdminRead.json.error.code,
                    },
                    learnerBHistory: {
                        status: historyBBefore.status,
                        total: historyBBefore.json.total,
                        itemsCount: Array.isArray(historyBBefore.json.items) ? historyBBefore.json.items.length : 0,
                    },
                    learnerBReadsAAfterBWrite: {
                        status: crossReadAfterBWrite.status,
                        code: crossReadAfterBWrite.json.error.code,
                    },
                },
                runB: {
                    status: runB.status,
                    counted: runB.json.quota.counted,
                    runsUsed: runB.json.quota.runsUsed,
                    limit: runB.json.quota.limit,
                    recordIdDiffersFromA: recordB1 !== recordA1 && recordB1 !== recordA2,
                    detail: detailB1.summary,
                },
                profileBAfterWrite: {
                    status: profileBAfter.status,
                    totalStars: profileBAfter.json.totalStars,
                    runsUsed: profileBAfter.json.runsUsed,
                },
                mapBAfterWrite: {
                    status: mapBAfter.status,
                    totalStars: mapBAfter.json.totalStars,
                    levelOneStars: mapBAfter.json.levels[0].stars,
                },
                leaderboardBAfterWrite: leaderboardB,
                domainAUnchangedAfterBWrite: {
                    profile: {
                        status: profileAAfter.status,
                        totalStars: profileAAfter.json.totalStars,
                        runsUsed: profileAAfter.json.runsUsed,
                    },
                    profileUnchanged:
                        profileAAfter.json.totalStars === profileABefore.json.totalStars &&
                        profileAAfter.json.runsUsed === profileABefore.json.runsUsed,
                    map: {
                        status: mapAAfter.status,
                        totalStars: mapAAfter.json.totalStars,
                        levelOneStars: mapAAfter.json.levels[0].stars,
                    },
                    mapUnchanged:
                        mapAAfter.json.totalStars === mapABefore.json.totalStars &&
                        mapAAfter.json.levels[0].stars === mapABefore.json.levels[0].stars,
                    leaderboardUnchanged: JSON.stringify(leaderAAfter) === JSON.stringify(leaderboardA),
                    detailA1: detailA1AfterBWrite.summary,
                },
            },
            bookmarkIsolation: {
                aSetTrue: { status: bookmarkASet.status, bookmarked: bookmarkASet.json.bookmarked },
                aReadAfterSet: {
                    status: catalogAReadBookmarked.status,
                    bookmarked: catalogAReadBookmarked.json.bookmarked,
                },
                bReadBeforeOwnBookmark: {
                    status: catalogBReadBeforeBookmark.status,
                    bookmarked: catalogBReadBeforeBookmark.json.bookmarked,
                },
                bSetTrue: { status: bookmarkBSet.status, bookmarked: bookmarkBSet.json.bookmarked },
                aReadAfterBSet: {
                    status: catalogAReadStillBookmarked.status,
                    bookmarked: catalogAReadStillBookmarked.json.bookmarked,
                },
                aSetFalse: { status: bookmarkAClear.status, bookmarked: bookmarkAClear.json.bookmarked },
                aReadAfterFalse: {
                    status: catalogAReadAfterClear.status,
                    bookmarked: catalogAReadAfterClear.json.bookmarked,
                },
                bReadAfterAFalse: {
                    status: catalogBReadAfterAClear.status,
                    bookmarked: catalogBReadAfterAClear.json.bookmarked,
                },
                bookmarkRows,
            },
            sharedStoreDomainScopedCounts: {
                users: userRows,
                problems: problemRows,
                publications: publicationRows,
                revisions: revisionRows,
                records: recordRows,
                operations: operationRows,
                gameRuns: gameRunRows,
                bookmarks: bookmarkRows,
                tasksTotal,
            },
        };
    } finally {
        for (const cleanup of cleanups.reverse()) {
            try {
                await cleanup();
            } catch {
                /* cleanup best-effort */
            }
        }
        await appA.close().catch(() => {});
        await appB.close().catch(() => {});
        await sharedStore.close().catch(() => {});
    }
}

/* ---------------------------------------------------------------------------
 * Scenario C: authoring publish rev1 -> rev2 -> restore rev1.
 * ------------------------------------------------------------------------- */
async function runVersionRestoreScenario({ rootDir, tempDir, createApp, ObjectId, buildUser }) {
    const domainId = 'phase03version';
    const topologies = buildTopologies();
    const campaignPath = join(tempDir, 'version-campaign.json');
    writeCampaign(campaignPath, [1]);
    const delivered = [];
    const app = createApp({
        domainId,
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
        emailVerificationDelivery: async (_domainId, _username, _email, token) => {
            delivered.push({ token });
        },
    });
    const cleanups = [];
    try {
        const info = await app.start();
        assert.ok(info.port > 0 && info.port !== 8888, 'version app must listen on an ephemeral non-8888 port');
        cleanups.push(
            await app.service.registerExecutor(
                'system_design',
                'sysdesign_sim',
                createFixtureExecutor(topologies, 'tc03retry-phase03-version-fixture-v1'),
            ),
        );
        const author = makeClient(info.origin, { 'x-test-role': 'author', 'x-test-uid': '501' });
        const admin = makeClient(info.origin, { 'x-test-role': 'admin', 'x-test-uid': '900' });
        const guest = makeClient(info.origin);
        const learner = makeClient(info.origin);
        await Promise.all([author.prime(), admin.prime(), guest.prime(), learner.prime()]);
        await registerAndVerifyLearner({
            client: learner,
            delivered,
            username: 'tcversionlearner',
            displayName: 'Version Learner',
            email: 'tcversionlearner@example.test',
        });

        const titleRev1 = 'TC03 Version Problem Rev1';
        const titleRev2 = 'TC03 Version Problem Rev2';
        const statementRev1 = 'Version fixture statement revision one.';
        const statementRev2 = 'Version fixture statement revision two.';
        const manifestRev1 = buildSystemDesignManifest({
            topologies,
            label: 'V1',
            title: titleRev1,
            statementVi: statementRev1,
            statementEn: statementRev1,
            worldTitle: 'Version World One',
            starterCode: topologies.starter,
        });
        const manifestRev2 = buildSystemDesignManifest({
            topologies,
            label: 'V2',
            title: titleRev2,
            statementVi: statementRev2,
            statementEn: statementRev2,
            worldTitle: 'Version World Two',
            starterCode: topologies.alt,
        });

        const createdRev1 = await author.post(P.authoringProblems, { manifest: manifestRev1 });
        assert.equal(createdRev1.status, 201, `version create ${createdRev1.status} ${createdRev1.text.slice(0, 160)}`);
        const pid = Number(createdRev1.json.problemId);
        const rev1 = String(createdRev1.json.revisionId);
        assert.equal(pid, 1);
        const validateRev1 = await author.post(
            `${P.authoringProblems}/${pid}/revisions/${rev1}/validate`,
            {},
        );
        assert.equal(validateRev1.status, 200, `rev1 validate ${validateRev1.status} ${validateRev1.text.slice(0, 160)}`);
        const publishRev1 = await admin.post(
            `${P.authoringProblems}/${pid}/revisions/${rev1}/publish`,
            {},
        );
        assert.equal(publishRev1.status, 200, `rev1 publish ${publishRev1.status} ${publishRev1.text.slice(0, 160)}`);

        const catalogProblemAfterRev1 = await guest.get(`${P.catalogProblems}/${pid}`);
        assert.equal(catalogProblemAfterRev1.status, 200);
        assert.equal(catalogProblemAfterRev1.json.revisionId, rev1);
        assert.equal(catalogProblemAfterRev1.json.title, titleRev1);
        assert.equal(catalogProblemAfterRev1.json.statement?.en, statementRev1);
        const catalogListAfterRev1 = await guest.get(`${P.catalogProblems}?pageSize=100`);
        assert.equal(catalogListAfterRev1.status, 200);
        assert.equal(catalogListAfterRev1.json.total, 1);
        const revisionListAfterRev1 = await author.get(`${P.authoringProblems}/${pid}/revisions`);
        assert.equal(revisionListAfterRev1.status, 200);
        assert.equal(revisionListAfterRev1.json.items.length, 1);
        const publicationRowsAfterRev1 = await app.service.publications
            .find({ domainId, problemId: pid })
            .toArray();
        assert.equal(publicationRowsAfterRev1.length, 1);
        assert.equal(publicationRowsAfterRev1[0].revisionId, rev1);

        const publishRev1Evidence = {
            createStatus: createdRev1.status,
            createStatusField: createdRev1.json.status ?? null,
            validateStatus: validateRev1.status,
            validateStatusField: validateRev1.json.status ?? null,
            publishStatus: publishRev1.status,
            publishRevisionIdEqualsRev1: String(publishRev1.json.revisionId) === rev1,
            publishStatusField: publishRev1.json.status ?? null,
            catalogProblem: {
                status: catalogProblemAfterRev1.status,
                revisionIdEqualsRev1: catalogProblemAfterRev1.json.revisionId === rev1,
                titleEqualsRev1: catalogProblemAfterRev1.json.title === titleRev1,
                statementMatchesRev1: catalogProblemAfterRev1.json.statement?.en === statementRev1,
                starterCodeEqualsStarter:
                    catalogProblemAfterRev1.json.starterCode?.sysdesign_sim === topologies.starter,
                mode: catalogProblemAfterRev1.json.mode,
            },
            catalogList: {
                status: catalogListAfterRev1.status,
                total: catalogListAfterRev1.json.total,
                itemsCount: catalogListAfterRev1.json.items.length,
                itemRevisionEqualsRev1: catalogListAfterRev1.json.items[0]?.revisionId === rev1,
                itemTitleEqualsRev1: catalogListAfterRev1.json.items[0]?.title === titleRev1,
            },
            revisionList: {
                status: revisionListAfterRev1.status,
                itemCount: revisionListAfterRev1.json.items.length,
                containsRev1: revisionListAfterRev1.json.items.some((item) => item.revisionId === rev1),
                statusesSorted: revisionListAfterRev1.json.items.map((item) => item.status).sort(),
            },
            publicationRows: {
                count: publicationRowsAfterRev1.length,
                activePointerEqualsRev1: publicationRowsAfterRev1[0].revisionId === rev1,
            },
        };

        // Learner submission against rev1, executed to AC.
        const submitRev1 = await learner.post(P.submissions, {
            problemId: pid,
            revisionId: rev1,
            runtimeId: 'sysdesign_sim',
            source: topologies.reference,
            idempotencyKey: 'tc03retry-version-rev1-01',
        });
        assert.equal(submitRev1.status, 202, `rev1 submit ${submitRev1.status} ${submitRev1.text.slice(0, 160)}`);
        assert.equal(submitRev1.json.revisionId, rev1);
        const recordIdOld = String(submitRev1.json.recordId);
        await executeTaskForRecord(app, ObjectId, recordIdOld);
        const detailAfterRev1 = await learner.get(`${P.submissions}/${recordIdOld}`);
        assert.equal(detailAfterRev1.status, 200);
        assert.equal(detailAfterRev1.json.verdict, 'AC');
        assert.equal(detailAfterRev1.json.stars, 3);
        assert.equal(detailAfterRev1.json.revisionId, rev1);
        const recordOldBefore = await app.service.records.findOne({ _id: new ObjectId(recordIdOld) });
        assert.equal(recordOldBefore.codenavi.revisionId, rev1);
        const digestOld = recordOldBefore.codenavi.revisionDigest;
        const historyAfterRev1 = await learner.get(`${P.submissions}?problemId=${pid}`);
        assert.equal(historyAfterRev1.status, 200);
        assert.equal(historyAfterRev1.json.total, 1);
        const profileAfterRev1 = await learner.get(P.gameProfile);
        assert.equal(profileAfterRev1.status, 200);
        assert.equal(profileAfterRev1.json.totalStars, 3);

        const submissionOnRev1Evidence = {
            submitStatus: submitRev1.status,
            submitRevisionIdEqualsRev1: submitRev1.json.revisionId === rev1,
            taskExecuted: true,
            detail: detailSummary(detailAfterRev1, rev1),
            storedRecord: {
                revisionIdEqualsRev1: recordOldBefore.codenavi.revisionId === rev1,
                revisionDigestIsHexSha256:
                    typeof digestOld === 'string' && /^[0-9a-f]{64}$/.test(digestOld),
                codeMatchesSource: recordOldBefore.code === topologies.reference,
                lifecycle: recordOldBefore.codenavi.lifecycle,
                verdict: recordOldBefore.codenavi.verdict,
                generation: recordOldBefore.codenavi.generation,
            },
            history: {
                status: historyAfterRev1.status,
                total: historyAfterRev1.json.total,
                itemsCount: historyAfterRev1.json.items.length,
                itemRevisionIdEqualsRev1: historyAfterRev1.json.items[0]?.revisionId === rev1,
            },
            profile: {
                status: profileAfterRev1.status,
                totalStars: profileAfterRev1.json.totalStars,
                runsUsed: profileAfterRev1.json.runsUsed,
            },
            recordCountForDomain: await app.store.collection('records').countDocuments({ domainId }),
        };

        // Publish revision 2.
        const createRev2 = await author.post(`${P.authoringProblems}/${pid}/revisions`, { manifest: manifestRev2 });
        assert.equal(createRev2.status, 201, `rev2 create ${createRev2.status} ${createRev2.text.slice(0, 160)}`);
        const rev2 = String(createRev2.json.revisionId);
        assert.notEqual(rev2, rev1);
        const validateRev2 = await author.post(
            `${P.authoringProblems}/${pid}/revisions/${rev2}/validate`,
            {},
        );
        assert.equal(validateRev2.status, 200, `rev2 validate ${validateRev2.status} ${validateRev2.text.slice(0, 160)}`);
        const publishRev2 = await admin.post(
            `${P.authoringProblems}/${pid}/revisions/${rev2}/publish`,
            {},
        );
        assert.equal(publishRev2.status, 200, `rev2 publish ${publishRev2.status} ${publishRev2.text.slice(0, 160)}`);

        const catalogProblemAfterRev2 = await guest.get(`${P.catalogProblems}/${pid}`);
        assert.equal(catalogProblemAfterRev2.status, 200);
        assert.equal(catalogProblemAfterRev2.json.revisionId, rev2);
        assert.equal(catalogProblemAfterRev2.json.title, titleRev2);
        assert.equal(catalogProblemAfterRev2.json.statement?.en, statementRev2);
        assert.equal(catalogProblemAfterRev2.json.starterCode?.sysdesign_sim, topologies.alt);
        const catalogListAfterRev2 = await guest.get(`${P.catalogProblems}?pageSize=100`);
        assert.equal(catalogListAfterRev2.status, 200);
        assert.equal(catalogListAfterRev2.json.items[0]?.revisionId, rev2);
        assert.equal(catalogListAfterRev2.json.items[0]?.title, titleRev2);
        const publicationRowsAfterRev2 = await app.service.publications
            .find({ domainId, problemId: pid })
            .toArray();
        assert.equal(publicationRowsAfterRev2.length, 1);
        assert.equal(publicationRowsAfterRev2[0].revisionId, rev2);
        const revisionRowsAfterRev2 = await app.service.revisions.find({ domainId, problemId: pid }).toArray();
        assert.equal(revisionRowsAfterRev2.length, 2);
        const revisionListAfterRev2 = await author.get(`${P.authoringProblems}/${pid}/revisions`);
        assert.equal(revisionListAfterRev2.status, 200);
        assert.equal(revisionListAfterRev2.json.items.length, 2);

        const statusCountsOf = (rows) => {
            const out = {};
            for (const row of rows) out[row.status] = (out[row.status] || 0) + 1;
            return out;
        };

        const publishRev2Evidence = {
            createStatus: createRev2.status,
            createStatusField: createRev2.json.status ?? null,
            createRevisionIdDiffersFromRev1: rev2 !== rev1,
            validateStatus: validateRev2.status,
            validateStatusField: validateRev2.json.status ?? null,
            publishStatus: publishRev2.status,
            publishRevisionIdEqualsRev2: String(publishRev2.json.revisionId) === rev2,
            publishStatusField: publishRev2.json.status ?? null,
            catalogProblem: {
                status: catalogProblemAfterRev2.status,
                revisionIdEqualsRev2: catalogProblemAfterRev2.json.revisionId === rev2,
                revisionIdEqualsRev1: catalogProblemAfterRev2.json.revisionId === rev1,
                titleEqualsRev2: catalogProblemAfterRev2.json.title === titleRev2,
                titleEqualsRev1: catalogProblemAfterRev2.json.title === titleRev1,
                statementMatchesRev2: catalogProblemAfterRev2.json.statement?.en === statementRev2,
                starterCodeEqualsAlt: catalogProblemAfterRev2.json.starterCode?.sysdesign_sim === topologies.alt,
            },
            catalogList: {
                status: catalogListAfterRev2.status,
                total: catalogListAfterRev2.json.total,
                itemsCount: catalogListAfterRev2.json.items.length,
                itemRevisionEqualsRev2: catalogListAfterRev2.json.items[0]?.revisionId === rev2,
                itemTitleEqualsRev2: catalogListAfterRev2.json.items[0]?.title === titleRev2,
            },
            publicationRows: {
                count: publicationRowsAfterRev2.length,
                activePointerEqualsRev2: publicationRowsAfterRev2[0].revisionId === rev2,
            },
            revisionRows: {
                count: revisionRowsAfterRev2.length,
                statusCounts: statusCountsOf(revisionRowsAfterRev2),
            },
            revisionList: {
                status: revisionListAfterRev2.status,
                itemCount: revisionListAfterRev2.json.items.length,
                containsRev1: revisionListAfterRev2.json.items.some((item) => item.revisionId === rev1),
                containsRev2: revisionListAfterRev2.json.items.some((item) => item.revisionId === rev2),
                statusCounts: statusCountsOf(revisionListAfterRev2.json.items),
            },
        };

        // Old record stays pinned to rev1 and remains readable; rev1 preview/export still readable.
        const detailOldAfterRev2 = await learner.get(`${P.submissions}/${recordIdOld}`);
        assert.equal(detailOldAfterRev2.status, 200);
        assert.equal(detailOldAfterRev2.json.revisionId, rev1);
        assert.equal(detailOldAfterRev2.json.verdict, 'AC');
        assert.equal(detailOldAfterRev2.json.stars, 3);
        const recordOldAfterRev2 = await app.service.records.findOne({ _id: new ObjectId(recordIdOld) });
        assert.equal(recordOldAfterRev2.codenavi.revisionId, rev1);
        assert.equal(recordOldAfterRev2.codenavi.revisionDigest, digestOld);
        const historyAfterRev2 = await learner.get(`${P.submissions}?problemId=${pid}`);
        assert.equal(historyAfterRev2.status, 200);
        assert.equal(historyAfterRev2.json.total, 1);
        assert.equal(historyAfterRev2.json.items[0]?.revisionId, rev1);
        const previewRev1AfterRev2 = await author.get(
            `${P.authoringProblems}/${pid}/revisions/${rev1}/preview`,
        );
        assert.equal(previewRev1AfterRev2.status, 200);
        assert.equal(previewRev1AfterRev2.json.revisionId, rev1);
        assert.equal(previewRev1AfterRev2.json.title, titleRev1);
        const exportRev1AfterRev2 = await author.get(
            `${P.authoringProblems}/${pid}/revisions/${rev1}/export`,
        );
        assert.equal(exportRev1AfterRev2.status, 200);
        assert.equal(exportRev1AfterRev2.json.revisionId, rev1);
        assert.equal(exportRev1AfterRev2.json.title, titleRev1);
        const profileAfterRev2 = await learner.get(P.gameProfile);
        assert.equal(profileAfterRev2.status, 200);
        assert.equal(profileAfterRev2.json.totalStars, 3);
        const staleSubmitRes = await learner.post(P.submissions, {
            problemId: pid,
            revisionId: rev1,
            runtimeId: 'sysdesign_sim',
            source: topologies.reference,
            idempotencyKey: 'tc03retry-version-stale-rev1-01',
        });
        assert.equal(staleSubmitRes.status, 409);
        assert.equal(staleSubmitRes.json.error.code, 'REVISION_CHANGED');
        const recordCountAfterStale = await app.store.collection('records').countDocuments({ domainId });
        assert.equal(recordCountAfterStale, 1);

        const oldRecordAfterRev2Evidence = {
            detail: detailSummary(detailOldAfterRev2, rev1),
            storedRecord: {
                revisionIdEqualsRev1: recordOldAfterRev2.codenavi.revisionId === rev1,
                revisionDigestUnchanged: recordOldAfterRev2.codenavi.revisionDigest === digestOld,
                codeUnchanged: recordOldAfterRev2.code === recordOldBefore.code,
                lifecycleUnchanged: recordOldAfterRev2.codenavi.lifecycle === recordOldBefore.codenavi.lifecycle,
                verdictUnchanged: recordOldAfterRev2.codenavi.verdict === recordOldBefore.codenavi.verdict,
                generationUnchanged: recordOldAfterRev2.codenavi.generation === recordOldBefore.codenavi.generation,
            },
            history: {
                status: historyAfterRev2.status,
                total: historyAfterRev2.json.total,
                itemsCount: historyAfterRev2.json.items.length,
                itemRevisionIdEqualsRev1: historyAfterRev2.json.items[0]?.revisionId === rev1,
            },
            priorRevisionReadable: {
                previewStatus: previewRev1AfterRev2.status,
                previewRevisionIdEqualsRev1: previewRev1AfterRev2.json.revisionId === rev1,
                previewTitleEqualsRev1: previewRev1AfterRev2.json.title === titleRev1,
                exportStatus: exportRev1AfterRev2.status,
                exportRevisionIdEqualsRev1: exportRev1AfterRev2.json.revisionId === rev1,
                exportTitleEqualsRev1: exportRev1AfterRev2.json.title === titleRev1,
            },
            profile: {
                status: profileAfterRev2.status,
                totalStars: profileAfterRev2.json.totalStars,
                runsUsed: profileAfterRev2.json.runsUsed,
            },
            staleRev1Submit: {
                status: staleSubmitRes.status,
                code: staleSubmitRes.json.error.code,
                recordCountAfter: recordCountAfterStale,
            },
        };

        // Return to previous version: republish the already-published rev1 revision.
        const restoreRev1 = await admin.post(
            `${P.authoringProblems}/${pid}/revisions/${rev1}/publish`,
            {},
        );
        assert.equal(restoreRev1.status, 200, `restore rev1 publish ${restoreRev1.status} ${restoreRev1.text.slice(0, 160)}`);
        assert.equal(String(restoreRev1.json.revisionId), rev1);
        const catalogProblemAfterRestore = await guest.get(`${P.catalogProblems}/${pid}`);
        assert.equal(catalogProblemAfterRestore.status, 200);
        assert.equal(catalogProblemAfterRestore.json.revisionId, rev1);
        assert.equal(catalogProblemAfterRestore.json.title, titleRev1);
        assert.equal(catalogProblemAfterRestore.json.statement?.en, statementRev1);
        assert.equal(catalogProblemAfterRestore.json.starterCode?.sysdesign_sim, topologies.starter);
        const catalogListAfterRestore = await guest.get(`${P.catalogProblems}?pageSize=100`);
        assert.equal(catalogListAfterRestore.status, 200);
        assert.equal(catalogListAfterRestore.json.items[0]?.revisionId, rev1);
        assert.equal(catalogListAfterRestore.json.items[0]?.title, titleRev1);
        const publicationRowsAfterRestore = await app.service.publications
            .find({ domainId, problemId: pid })
            .toArray();
        assert.equal(publicationRowsAfterRestore.length, 1);
        assert.equal(publicationRowsAfterRestore[0].revisionId, rev1);
        const revisionRowsAfterRestore = await app.service.revisions.find({ domainId, problemId: pid }).toArray();
        assert.equal(revisionRowsAfterRestore.length, 2);
        const revisionListAfterRestore = await author.get(`${P.authoringProblems}/${pid}/revisions`);
        assert.equal(revisionListAfterRestore.status, 200);
        assert.equal(revisionListAfterRestore.json.items.length, 2);
        assert.equal(revisionListAfterRestore.json.items.some((item) => item.revisionId === rev1), true);
        assert.equal(revisionListAfterRestore.json.items.some((item) => item.revisionId === rev2), true);
        const detailOldAfterRestore = await learner.get(`${P.submissions}/${recordIdOld}`);
        assert.equal(detailOldAfterRestore.status, 200);
        assert.equal(detailOldAfterRestore.json.revisionId, rev1);
        assert.equal(detailOldAfterRestore.json.verdict, 'AC');
        assert.equal(detailOldAfterRestore.json.stars, 3);
        const recordOldAfterRestore = await app.service.records.findOne({ _id: new ObjectId(recordIdOld) });
        assert.equal(recordOldAfterRestore.codenavi.revisionId, rev1);
        assert.equal(recordOldAfterRestore.codenavi.revisionDigest, digestOld);
        const historyAfterRestore = await learner.get(`${P.submissions}?problemId=${pid}`);
        assert.equal(historyAfterRestore.status, 200);
        assert.equal(historyAfterRestore.json.total, 1);
        const previewRev1AfterRestore = await author.get(
            `${P.authoringProblems}/${pid}/revisions/${rev1}/preview`,
        );
        const previewRev2AfterRestore = await author.get(
            `${P.authoringProblems}/${pid}/revisions/${rev2}/preview`,
        );
        assert.equal(previewRev1AfterRestore.status, 200);
        assert.equal(previewRev1AfterRestore.json.title, titleRev1);
        assert.equal(previewRev2AfterRestore.status, 200);
        assert.equal(previewRev2AfterRestore.json.title, titleRev2);
        const profileAfterRestore = await learner.get(P.gameProfile);
        assert.equal(profileAfterRestore.status, 200);
        assert.equal(profileAfterRestore.json.totalStars, 3);

        const restoreRev1Evidence = {
            publishStatus: restoreRev1.status,
            publishRevisionIdEqualsRev1: String(restoreRev1.json.revisionId) === rev1,
            publishStatusField: restoreRev1.json.status ?? null,
            catalogProblem: {
                status: catalogProblemAfterRestore.status,
                revisionIdEqualsRev1: catalogProblemAfterRestore.json.revisionId === rev1,
                revisionIdEqualsRev2: catalogProblemAfterRestore.json.revisionId === rev2,
                titleEqualsRev1: catalogProblemAfterRestore.json.title === titleRev1,
                statementMatchesRev1: catalogProblemAfterRestore.json.statement?.en === statementRev1,
                starterCodeEqualsStarter:
                    catalogProblemAfterRestore.json.starterCode?.sysdesign_sim === topologies.starter,
            },
            catalogList: {
                status: catalogListAfterRestore.status,
                total: catalogListAfterRestore.json.total,
                itemsCount: catalogListAfterRestore.json.items.length,
                itemRevisionEqualsRev1: catalogListAfterRestore.json.items[0]?.revisionId === rev1,
                itemTitleEqualsRev1: catalogListAfterRestore.json.items[0]?.title === titleRev1,
            },
            publicationRows: {
                count: publicationRowsAfterRestore.length,
                activePointerEqualsRev1: publicationRowsAfterRestore[0].revisionId === rev1,
            },
            revisionRows: {
                count: revisionRowsAfterRestore.length,
                statusCounts: statusCountsOf(revisionRowsAfterRestore),
            },
            revisionList: {
                status: revisionListAfterRestore.status,
                itemCount: revisionListAfterRestore.json.items.length,
                containsRev1: revisionListAfterRestore.json.items.some((item) => item.revisionId === rev1),
                containsRev2: revisionListAfterRestore.json.items.some((item) => item.revisionId === rev2),
                statusCounts: statusCountsOf(revisionListAfterRestore.json.items),
            },
            oldRecord: {
                detail: detailSummary(detailOldAfterRestore, rev1),
                storedRevisionIdEqualsRev1: recordOldAfterRestore.codenavi.revisionId === rev1,
                storedDigestUnchanged: recordOldAfterRestore.codenavi.revisionDigest === digestOld,
                history: {
                    status: historyAfterRestore.status,
                    total: historyAfterRestore.json.total,
                    itemsCount: historyAfterRestore.json.items.length,
                    itemRevisionIdEqualsRev1: historyAfterRestore.json.items[0]?.revisionId === rev1,
                },
            },
            revisionsStillReadable: {
                rev1PreviewStatus: previewRev1AfterRestore.status,
                rev1PreviewTitleEqualsRev1: previewRev1AfterRestore.json.title === titleRev1,
                rev2PreviewStatus: previewRev2AfterRestore.status,
                rev2PreviewTitleEqualsRev2: previewRev2AfterRestore.json.title === titleRev2,
            },
            profile: {
                status: profileAfterRestore.status,
                totalStars: profileAfterRestore.json.totalStars,
                runsUsed: profileAfterRestore.json.runsUsed,
            },
        };

        // Restored revision accepts a new submission; old record and history stay consistent.
        const submitRestored = await learner.post(P.submissions, {
            problemId: pid,
            revisionId: rev1,
            runtimeId: 'sysdesign_sim',
            source: topologies.reference,
            idempotencyKey: 'tc03retry-version-restored-rev1-02',
        });
        assert.equal(submitRestored.status, 202, `restored submit ${submitRestored.status} ${submitRestored.text.slice(0, 160)}`);
        assert.equal(submitRestored.json.revisionId, rev1);
        const recordIdNew = String(submitRestored.json.recordId);
        assert.notEqual(recordIdNew, recordIdOld);
        await executeTaskForRecord(app, ObjectId, recordIdNew);
        const detailNew = await learner.get(`${P.submissions}/${recordIdNew}`);
        assert.equal(detailNew.status, 200);
        assert.equal(detailNew.json.verdict, 'AC');
        assert.equal(detailNew.json.stars, 3);
        assert.equal(detailNew.json.revisionId, rev1);
        const historyAfterRestoredSubmit = await learner.get(`${P.submissions}?problemId=${pid}`);
        assert.equal(historyAfterRestoredSubmit.status, 200);
        assert.equal(historyAfterRestoredSubmit.json.total, 2);
        const recordIdsInHistory = historyAfterRestoredSubmit.json.items.map((item) => String(item.recordId));
        assert.equal(recordIdsInHistory.includes(recordIdOld), true);
        assert.equal(recordIdsInHistory.includes(recordIdNew), true);
        const profileAfterRestoredSubmit = await learner.get(P.gameProfile);
        assert.equal(profileAfterRestoredSubmit.status, 200);
        assert.equal(profileAfterRestoredSubmit.json.totalStars, 3);

        const newSubmissionAfterRestoreEvidence = {
            submitStatus: submitRestored.status,
            submitRevisionIdEqualsRev1: submitRestored.json.revisionId === rev1,
            recordIdDiffersFromOld: recordIdNew !== recordIdOld,
            detail: detailSummary(detailNew, rev1),
            recordCountForDomain: await app.store.collection('records').countDocuments({ domainId }),
            history: {
                status: historyAfterRestoredSubmit.status,
                total: historyAfterRestoredSubmit.json.total,
                itemsCount: historyAfterRestoredSubmit.json.items.length,
                containsOldRecord: recordIdsInHistory.includes(recordIdOld),
                containsNewRecord: recordIdsInHistory.includes(recordIdNew),
                allItemsRevisionIdEqualsRev1: historyAfterRestoredSubmit.json.items.every(
                    (item) => item.revisionId === rev1,
                ),
            },
            profile: {
                status: profileAfterRestoredSubmit.status,
                totalStars: profileAfterRestoredSubmit.json.totalStars,
                runsUsed: profileAfterRestoredSubmit.json.runsUsed,
            },
        };

        const invariants = {
            catalogFollowedActivePointer:
                catalogProblemAfterRev1.json.revisionId === rev1 &&
                catalogProblemAfterRev2.json.revisionId === rev2 &&
                catalogProblemAfterRestore.json.revisionId === rev1,
            publicationPointerSingleRowThroughout:
                publicationRowsAfterRev1.length === 1 &&
                publicationRowsAfterRev2.length === 1 &&
                publicationRowsAfterRestore.length === 1,
            revisionHistoryPreservedBothRevisions:
                revisionRowsAfterRestore.length === 2 &&
                revisionListAfterRestore.json.items.some((item) => item.revisionId === rev1) &&
                revisionListAfterRestore.json.items.some((item) => item.revisionId === rev2),
            oldSubmissionRemainedConsistent:
                recordOldAfterRev2.codenavi.revisionId === rev1 &&
                recordOldAfterRev2.codenavi.revisionDigest === digestOld &&
                recordOldAfterRestore.codenavi.revisionId === rev1 &&
                recordOldAfterRestore.codenavi.revisionDigest === digestOld &&
                detailOldAfterRestore.json.verdict === 'AC' &&
                detailOldAfterRestore.json.stars === 3,
            restoredRevisionAcceptedNewSubmission:
                submitRestored.status === 202 &&
                detailNew.json.verdict === 'AC' &&
                detailNew.json.revisionId === rev1,
            staleRev1SubmitRejectedWhileRev2Active:
                staleSubmitRes.status === 409 && staleSubmitRes.json.error.code === 'REVISION_CHANGED',
            allClausesProven:
                catalogProblemAfterRestore.json.revisionId === rev1 &&
                revisionRowsAfterRestore.length === 2 &&
                recordOldAfterRestore.codenavi.revisionId === rev1 &&
                detailOldAfterRestore.json.verdict === 'AC' &&
                submitRestored.status === 202,
        };
        assert.equal(invariants.catalogFollowedActivePointer, true);
        assert.equal(invariants.publicationPointerSingleRowThroughout, true);
        assert.equal(invariants.revisionHistoryPreservedBothRevisions, true);
        assert.equal(invariants.oldSubmissionRemainedConsistent, true);
        assert.equal(invariants.restoredRevisionAcceptedNewSubmission, true);
        assert.equal(invariants.staleRev1SubmitRejectedWhileRev2Active, true);
        assert.equal(invariants.allClausesProven, true);

        return {
            scope:
                'clean-HEAD HTTP createApp (devLocal=false, MemoryStore, 127.0.0.1 ephemeral non-8888, worker=false) with real verified learner and header authenticate overlay author/admin; author creates/validates revisions, admin publishes rev1 -> rev2 -> republish rev1; local fixture system_design executor registered via public service.registerExecutor',
            problemIdIsOne: pid === 1,
            publishRev1: publishRev1Evidence,
            submissionOnRev1: submissionOnRev1Evidence,
            publishRev2: publishRev2Evidence,
            oldRecordAfterRev2: oldRecordAfterRev2Evidence,
            restoreRev1: restoreRev1Evidence,
            newSubmissionAfterRestore: newSubmissionAfterRestoreEvidence,
            invariants,
        };
    } finally {
        for (const cleanup of cleanups.reverse()) {
            try {
                await cleanup();
            } catch {
                /* cleanup best-effort */
            }
        }
        await app.close().catch(() => {});
    }
}

/* ---------------------------------------------------------------------------
 * Main audit entry.
 * ------------------------------------------------------------------------- */
export async function runAudit(options = {}) {
    const rootDir = resolve(options.rootDir || ROOT);
    assert.ok(existsSync(join(rootDir, 'apps/api/src/app.ts')), 'clean root has apps/api/src/app.ts');
    assert.ok(!existsSync(join(rootDir, 'plans')), 'audit root must not contain plans/ (clean extract tree)');
    const tempDir = mkdtempSync(join(tmpdir(), 'tc03retry-phase03-'));
    const prevDevLocal = process.env.CODENAVI_DEV_LOCAL;
    delete process.env.CODENAVI_DEV_LOCAL;
    try {
        const { createApp } = await import(pathToFileURL(join(rootDir, 'apps/api/src/app.ts')).href);
        const { MemoryStore, ObjectId } = await import(
            pathToFileURL(join(rootDir, 'apps/api/src/platform/store.ts')).href
        );
        const { buildUser } = await import(
            pathToFileURL(join(rootDir, 'apps/api/src/domain/constants.ts')).href
        );
        const deps = { rootDir, tempDir, createApp, ObjectId, buildUser, MemoryStore };
        const retryExactTurn = await runRetryScenario(deps);
        const domainIsolation = await runIsolationScenario(deps);
        const previousVersionRestore = await runVersionRestoreScenario(deps);
        const scopeLabel =
            'clean-HEAD offline local: real HTTP createApp on 127.0.0.1 ephemeral non-8888 with MemoryStore and local fixture system_design executor registered via public service.registerExecutor; shared-store two-domain isolation; authoring revision publish/restore; no production Mongo, no Docker, no Spring live, no external sandbox, no CI';
        const summary = {
            scopeLabel,
            retryExactTurn,
            domainIsolation,
            previousVersionRestore,
            boundaries: {
                humanStudy: 'NOT_RUN_HUMAN_STUDY',
                ownerSignOff: 'PENDING_HUMAN',
                springLiveServer: 'NOT_RUN_SPRING_LIVE',
                externalSandboxLinux: 'NOT_RUN_EXTERNAL_SANDBOX',
                ciGithubActions: 'NOT_RUN_CI',
                g6Certification: 'NOT_RUN_G6_CERTIFICATION',
                screenReader: 'NOT_RUN_SCREEN_READER',
                productionMongoUsed: false,
                embeddedTestMongodUsed: false,
                dockerUsed: false,
                port8888Used: false,
                productionWorkingTreeTouched: false,
                mainEntryExecuted: false,
                workerEntryExecuted: false,
                externalNetworkUsed: false,
                realSandboxExecutorUsed: false,
                transportFailureRealNetwork: 'NOT_RUN',
                memoryStoreOnly: true,
                sharedStoreDomainIsolationMeasured: true,
            },
        };
        const doc = {
            schemaVersion: 1,
            evidenceClass: scopeLabel,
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
    console.log(`LANGUAGE_PILOT_RETRY_PHASE03_EVIDENCE_WRITTEN ${target}`);
}
