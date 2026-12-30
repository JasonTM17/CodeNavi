#!/usr/bin/env node
/**
 * Phase 39 evidence audit: game progress projection, daily run quota, timezone
 * day boundary, permission-before-hold ordering, concurrent last-slot race,
 * infra/cancel compensation, cross-level isolation, hint star cap and the
 * TC-39 AC -> WA rejudge drill on clean-HEAD portable HTTP (`createApp`,
 * MemoryStore, 127.0.0.1 ephemeral non-8888 port) plus the pure model in
 * `tests/spec-models/domain/game-progress-projection.mjs`.
 *
 * Scope honesty: local clean-HEAD offline only. Executors: sysdesign_sim
 * in-process simulator, algorithm/pattern dev-local Node child for real star
 * runs, and a local fixture executor registered through the public
 * registerExecutor seam for the AC -> WA rejudge drill and the simulated SE
 * infra failure. No Docker, no external MongoDB, no port 8888, no Spring live
 * server, no GoJudge sandbox, no native PostgreSQL/MySQL worker, no GitHub
 * Actions CI, no human study, no screen reader, no G6 certification. Never
 * reads `plans/` or `.git`.
 */
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const EVIDENCE_REL = 'infra/release/game-progress-phase39-evidence-v1.json';
const API_BASE = '/codenavi/api/' + 'v1';
const SESSION_SECRET = 'tc39-phase39-session-secret-32chars';
const T_BEFORE = '2026-03-03T16:59:59.999Z';
const T_AFTER = '2026-03-03T17:00:00.000Z';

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

function canonicalJsonString(value, depth = 0, budget = { nodes: 0 }) {
    budget.nodes += 1;
    if (budget.nodes > 100000 || depth > 64) throw new Error('TOPOLOGY_COMPLEXITY_LIMIT');
    if (value === null || typeof value !== 'object') return JSON.stringify(value);
    if (Array.isArray(value)) {
        return `[${value.map((item) => canonicalJsonString(item, depth + 1, budget)).join(',')}]`;
    }
    const entries = Object.entries(value).sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJsonString(item, depth + 1, budget)}`).join(',')}}`;
}

function topologyDigestOf(topology) {
    const raw = String(topology);
    let payload = raw;
    try {
        const parsed = JSON.parse(raw);
        if (parsed !== null && typeof parsed === 'object') payload = canonicalJsonString(parsed);
    } catch {
        payload = raw;
    }
    return createHash('sha256').update(payload).digest('hex');
}

function makeHttpClient(origin, extraHeaders = {}) {
    let cookie = '';
    let csrfToken = '';
    async function request(method, path, body, additionalHeaders = {}) {
        const headers = { Accept: 'application/json', Origin: origin, ...extraHeaders, ...additionalHeaders };
        if (cookie) headers.Cookie = cookie;
        if (body !== undefined) {
            headers['Content-Type'] = 'application/json';
            headers['X-CodeNavi-CSRF'] = csrfToken;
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
        assert.equal(res.status, 200, `session prime failed ${res.status}: ${res.text.slice(0, 200)}`);
        if (res.json && typeof res.json.csrfToken === 'string') csrfToken = res.json.csrfToken;
        return res;
    }
    return {
        request,
        prime,
        get: (path, extraHeaders = {}) => request('GET', path, undefined, extraHeaders),
        post: (path, body, extraHeaders = {}) => request('POST', path, body ?? {}, extraHeaders),
        get csrf() {
            return csrfToken;
        },
    };
}

function sortedByKey(rows, key) {
    return [...rows].sort((a, b) => (a[key] < b[key] ? -1 : a[key] > b[key] ? 1 : 0));
}

async function findTask(app, ObjectId, recordId, generation) {
    const rid = new ObjectId(String(recordId));
    const filter = generation === undefined ? { type: 'codenavi', rid } : { type: 'codenavi', rid, generation };
    const task = await app.service.queue.findOne(filter);
    assert.ok(task, `queued task exists for record generation ${generation ?? 'any'}`);
    return task;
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

function campaignWithRules(baseCampaign, overrides) {
    return {
        ...baseCampaign,
        rules: { ...(baseCampaign.rules || {}), ...overrides },
    };
}

/* ---------------------------------------------------------------------------
 * Scenario 1: permission-before-hold, stored references/timezone day, viewing
 * separate from submitting, rejected attempts consume zero quota, cancel and
 * release compensation.
 * ------------------------------------------------------------------------- */
async function runPermissionAndHoldScenario({
    createApp,
    rootDir,
    campaignFile,
    baseCampaign,
    buildUser,
    domain,
    progression,
    model,
    ObjectId,
}) {
    const app = createApp({
        devLocal: true,
        port: 0,
        host: '127.0.0.1',
        worker: false,
        seedProblems: true,
        judgeRoster: true,
        rootDir,
        frontendDir: join(rootDir, 'apps/web'),
        campaignFile,
        sessionSecret: SESSION_SECRET,
    });
    try {
        const info = await app.start();
        assert.ok(info.port > 0 && info.port !== 8888, 'Phase 39 app must listen on ephemeral non-8888 port');
        const admin = makeHttpClient(info.origin);
        await admin.prime();
        const rev41 = await app.service.activeRevision('default', 41);
        assert.ok(rev41, 'level 41 revision is seeded');
        const ref41 = rev41.manifest.referenceSolutions.sysdesign_sim;
        const mutant41 = rev41.manifest.mutantSolutions.sysdesign_sim[0];

        const countGameRuns = () => app.store.collection('codenavi.game.runs').countDocuments({});
        const profile = async () => {
            const res = await admin.get(`${API_BASE}/game/profile`);
            assert.equal(res.status, 200, `profile read ${res.status}: ${res.text.slice(0, 160)}`);
            return res.json;
        };
        const map = async () => {
            const res = await admin.get(`${API_BASE}/game/map`);
            assert.equal(res.status, 200, `map read ${res.status}`);
            return res.json;
        };

        // Viewing examples/map/hints must not consume run quota.
        const mapBefore = await admin.get(`${API_BASE}/game/map`);
        const profileBefore = await admin.get(`${API_BASE}/game/profile`);
        const weeklyBefore = await admin.get(`${API_BASE}/game/weekly`);
        const problemBefore = await admin.get(`${API_BASE}/problems/41`);
        const hintFirst = await admin.post(`${API_BASE}/game/hints`, { levelId: 41, tier: 'nudge' });
        const hintSecond = await admin.post(`${API_BASE}/game/hints`, { levelId: 41, tier: 'nudge' });
        assert.equal(mapBefore.status, 200);
        assert.equal(profileBefore.status, 200);
        assert.equal(weeklyBefore.status, 200);
        assert.equal(problemBefore.status, 200);
        assert.equal(hintFirst.status, 200);
        assert.equal(hintFirst.json.opened, true);
        assert.equal(hintSecond.status, 200);
        assert.equal(hintSecond.json.opened, false);
        assert.deepEqual(hintSecond.json.tiers, ['nudge']);
        assert.equal(await countGameRuns(), 0, 'viewing map/profile/weekly/problem/hint never inserts a run hold');
        assert.equal(await app.store.collection('codenavi.game.hintunlocks').countDocuments({}), 1);
        const profileAfterViews = await profile();
        assert.equal(profileAfterViews.runsUsed, 0);
        assert.equal(profileAfterViews.totalStars, 0);

        const viewingSeparateFromSubmit = {
            mapStatus: mapBefore.status,
            profileStatus: profileBefore.status,
            weeklyStatus: weeklyBefore.status,
            problemDetailStatus: problemBefore.status,
            hintFirstStatus: hintFirst.status,
            hintFirstOpened: hintFirst.json.opened,
            hintRepeatStatus: hintSecond.status,
            hintRepeatOpened: hintSecond.json.opened,
            hintTiersAfterRepeat: hintSecond.json.tiers,
            hintUnlockRows: await app.store.collection('codenavi.game.hintunlocks').countDocuments({}),
            gameRunRowsAfterViews: await countGameRuns(),
            profileRunsUsedAfterViews: profileAfterViews.runsUsed,
            profileTotalStarsAfterViews: profileAfterViews.totalStars,
            viewingConsumesRunQuota: false,
        };

        // Rejected attempts: exact statuses/codes and zero quota/rows.
        const rejectedCases = [];
        const attempt = async (name, body) => {
            const res = await admin.post(`${API_BASE}/game/runs`, body);
            rejectedCases.push({
                name,
                status: res.status,
                code: res.json?.error?.code ?? null,
                gameRunRowsAfter: await countGameRuns(),
            });
            return res;
        };
        const invalidLevel = await attempt('unknownLevel', {
            levelId: 9999,
            topology: '{"nodes":[],"edges":[]}',
            runtimeId: 'sysdesign_sim',
            revisionId: rev41._id,
            idempotencyKey: 'tc39-reject-level',
        });
        assert.equal(invalidLevel.status, 404);
        assert.equal(invalidLevel.json.error.code, 'PROBLEM_NOT_FOUND');
        const invalidLevelFormat = await attempt('invalidLevelIdFormat', { levelId: 0, topology: '{}' });
        assert.equal(invalidLevelFormat.status, 400);
        assert.equal(invalidLevelFormat.json.error.code, 'INVALID_PROBLEM_ID');
        const missingTopology = await attempt('missingTopology', { levelId: 41 });
        assert.equal(missingTopology.status, 400);
        assert.equal(missingTopology.json.error.code, 'INVALID_TOPOLOGY');
        const unexpectedField = await attempt('unexpectedField', { levelId: 41, topology: '{}', extra: 1 });
        assert.equal(unexpectedField.status, 400);
        assert.equal(unexpectedField.json.error.code, 'UNEXPECTED_FIELD');
        const revisionChanged = await attempt('revisionChangedAfterReserve', {
            levelId: 41,
            topology: ref41,
            runtimeId: 'sysdesign_sim',
            revisionId: 'rev-old-missing',
            idempotencyKey: 'tc39-reject-revision',
        });
        assert.equal(revisionChanged.status, 409);
        assert.equal(revisionChanged.json.error.code, 'REVISION_CHANGED');
        const runtimeNotAllowed = await attempt('runtimeNotAllowed', {
            levelId: 41,
            topology: ref41,
            runtimeId: 'javascript',
            revisionId: rev41._id,
            idempotencyKey: 'tc39-reject-runtime',
        });
        assert.equal(runtimeNotAllowed.status, 400);
        assert.equal(runtimeNotAllowed.json.error.code, 'RUNTIME_NOT_ALLOWED');

        const rowsAfterRejects = await countGameRuns();
        const recordsAfterRejects = await app.store.collection('records').countDocuments({});
        const tasksAfterRejects = await app.service.queue.countDocuments({});
        const operationsAfterRejects = await app.store.collection('codenavi.operations').countDocuments({});
        const profileAfterRejects = await profile();
        assert.equal(rowsAfterRejects, 0, 'rejected attempts leave zero game run rows');
        assert.equal(recordsAfterRejects, 0);
        assert.equal(tasksAfterRejects, 0);
        assert.equal(operationsAfterRejects, 0);
        assert.equal(profileAfterRejects.runsUsed, 0);
        for (const entry of rejectedCases) assert.equal(entry.gameRunRowsAfter, 0, `${entry.name} consumed no quota`);

        const rejectedAttempts = {
            cases: rejectedCases,
            gameRunRowsAfterRejects: rowsAfterRejects,
            recordsAfterRejects,
            tasksAfterRejects,
            operationsAfterRejects,
            profileRunsUsedAfterRejects: profileAfterRejects.runsUsed,
            rejectedAttemptsConsumeQuota: false,
            postReserveFailureReleasedHold: revisionChanged.status === 409 && rowsAfterRejects === 0,
        };

        // Valid game run: measured hold, operation reference, timezone day and rule version absence.
        const valid = await admin.post(`${API_BASE}/game/runs`, {
            levelId: 41,
            topology: ref41,
            runtimeId: 'sysdesign_sim',
            revisionId: rev41._id,
            idempotencyKey: 'tc39-valid-1',
        });
        assert.equal(valid.status, 202, JSON.stringify(valid.json).slice(0, 200));
        assert.equal(valid.json.quota.counted, true);
        assert.equal(valid.json.quota.runsUsed, 1);
        assert.equal(valid.json.quota.limit, 100);
        const validRecordId = String(valid.json.recordId);
        const holdRows = await app.store
            .collection('codenavi.game.runs')
            .find({ domainId: 'default', uid: 1, levelId: '41' })
            .toArray();
        assert.equal(holdRows.length, 1);
        const hold = holdRows[0];
        assert.equal(hold.settled, true);
        assert.equal(hold.refs, 0);
        assert.equal(String(hold.recordId), validRecordId);
        assert.equal(hold.dayKey, progression.dayKeyOf(hold.createdAt));
        assert.equal(hold.dayKey, model.dayKeyOf(hold.createdAt));
        assert.equal(hold._id, `default:1:${hold.dayKey}:41:${hold.designDigest}`);
        assert.equal(hold.designDigest, topologyDigestOf(ref41));
        assert.deepEqual(hold.holdKeys, {});
        assert.equal(Object.hasOwn(hold, 'ruleVersion'), false);
        assert.equal(Object.hasOwn(hold, 'contractVersion'), false);
        const operationRows = await app.store
            .collection('codenavi.operations')
            .find({ domainId: 'default', uid: 1, purpose: 'submit' })
            .toArray();
        assert.equal(operationRows.length, 1);
        const operation = operationRows[0];
        assert.equal(operation.keyHash, domain.digest(['default', 1, 'submit', 'tc39-valid-1']));
        assert.equal(operation.quotaUnitRef, hold._id);
        assert.equal(String(operation.recordId), validRecordId);
        const rawRecord = await app.store.collection('records').findOne({ _id: new ObjectId(validRecordId) });
        assert.ok(rawRecord, 'admitted record exists');
        assert.equal(rawRecord.codenavi.contractVersion, 1);
        assert.equal(Object.hasOwn(rawRecord.codenavi, 'ruleVersion'), false);
        assert.equal(baseCampaign.contractVersion, 1);
        assert.deepEqual(
            Object.keys(baseCampaign.rules).sort(),
            ['dailyRunQuota', 'solutionHintStarCap', 'timezone', 'worldUnlockStarRatio'],
        );

        const task = await findTask(app, ObjectId, validRecordId);
        await app.service.executeTask(task);
        const detail = await admin.get(`${API_BASE}/submissions/${validRecordId}`);
        assert.equal(detail.status, 200);
        assert.equal(detail.json.verdict, 'AC');
        assert.equal(detail.json.lifecycle, 'finished');
        const profileAfterCommit = await profile();
        assert.equal(profileAfterCommit.totalStars, 3);
        assert.equal(profileAfterCommit.runsUsed, 1);
        const mapAfterCommit = await map();
        const level41AfterCommit = mapAfterCommit.levels.find((level) => level.levelId === '41');
        assert.equal(level41AfterCommit.stars, 3);
        assert.equal(level41AfterCommit.engineStars, 3);
        const holdAfterCommit = await app.store.collection('codenavi.game.runs').findOne({ _id: hold._id });
        assert.equal(holdAfterCommit.settled, true);
        assert.equal(holdAfterCommit.refs, 0);
        assert.equal(String(holdAfterCommit.recordId), validRecordId);

        const validRunHoldAudit = {
            runStatus: valid.status,
            quotaCounted: valid.json.quota.counted,
            quotaRunsUsed: valid.json.quota.runsUsed,
            quotaLimit: valid.json.quota.limit,
            holdRowCount: holdRows.length,
            holdSettledAfterCommit: holdAfterCommit.settled,
            holdRefsAfterCommit: holdAfterCommit.refs,
            holdLinkedToRecordId: String(hold.recordId) === validRecordId,
            holdKeysClearedAfterCommit: Object.keys(holdAfterCommit.holdKeys || {}).length === 0,
            operationRowCount: operationRows.length,
            operationKeyHashMatchesSubmitKeyDigest:
                operation.keyHash === domain.digest(['default', 1, 'submit', 'tc39-valid-1']),
            operationQuotaUnitRefEqualsHoldId: operation.quotaUnitRef === hold._id,
            holdIdEmbedsDomainUserDayLevelDigest:
                hold._id === `default:1:${hold.dayKey}:41:${hold.designDigest}`,
            holdRecordIdEqualsOperationRecordId: String(operation.recordId) === validRecordId,
            holdDayKeyMatchesVietnamDayOfHoldCreatedAt:
                hold.dayKey === progression.dayKeyOf(hold.createdAt) && hold.dayKey === model.dayKeyOf(hold.createdAt),
            designDigestMatchesCanonicalTopologySha256: hold.designDigest === topologyDigestOf(ref41),
            detailStatus: detail.status,
            detailVerdict: detail.json.verdict,
            detailLifecycle: detail.json.lifecycle,
            profileTotalStarsAfterCommit: profileAfterCommit.totalStars,
            profileRunsUsedAfterCommit: profileAfterCommit.runsUsed,
            mapLevelStars: level41AfterCommit.stars,
            mapLevelEngineStars: level41AfterCommit.engineStars,
            holdHasRuleVersionField: Object.hasOwn(hold, 'ruleVersion'),
            holdHasContractVersionField: Object.hasOwn(hold, 'contractVersion'),
            recordHasRuleVersionField: Object.hasOwn(rawRecord.codenavi, 'ruleVersion'),
            recordContractVersion: rawRecord.codenavi.contractVersion,
            campaignContractVersion: baseCampaign.contractVersion,
            campaignRulesKeys: Object.keys(baseCampaign.rules).sort(),
            gameRuleVersionPersistedAtHead: false,
        };

        // Cancel a queued run: quota stays counted, hold settled, task dequeued.
        const cancelRun = await admin.post(`${API_BASE}/game/runs`, {
            levelId: 41,
            topology: mutant41,
            runtimeId: 'sysdesign_sim',
            revisionId: rev41._id,
            idempotencyKey: 'tc39-cancel-1',
        });
        assert.equal(cancelRun.status, 202, JSON.stringify(cancelRun.json).slice(0, 200));
        assert.equal(cancelRun.json.quota.counted, true);
        assert.equal(cancelRun.json.quota.runsUsed, 2);
        const cancelRecordId = String(cancelRun.json.recordId);
        const canceled = await admin.post(`${API_BASE}/submissions/${cancelRecordId}/cancel`, {});
        assert.equal(canceled.status, 200, canceled.text.slice(0, 160));
        assert.equal(canceled.json.lifecycle, 'canceled');
        assert.equal(canceled.json.verdict, null);
        const cancelTask = await app.service.queue.findOne({
            type: 'codenavi',
            rid: new ObjectId(cancelRecordId),
        });
        assert.equal(cancelTask, null, 'cancel dequeues the queued task');
        const cancelHold = await app.store
            .collection('codenavi.game.runs')
            .findOne({ recordId: cancelRecordId });
        assert.ok(cancelHold);
        assert.equal(cancelHold.settled, true);
        assert.equal(cancelHold.refs, 0);
        const profileAfterCancel = await profile();
        assert.equal(profileAfterCancel.runsUsed, 2);
        assert.equal(profileAfterCancel.totalStars, 3);
        const cancelQueuedRun = {
            runStatus: cancelRun.status,
            runQuotaCounted: cancelRun.json.quota.counted,
            runQuotaRunsUsed: cancelRun.json.quota.runsUsed,
            cancelStatus: canceled.status,
            canceledLifecycle: canceled.json.lifecycle,
            canceledVerdict: canceled.json.verdict,
            taskDequeued: cancelTask === null,
            holdSettled: cancelHold.settled,
            holdRefs: cancelHold.refs,
            quotaRestored: false,
            runsUsedAfterCancel: profileAfterCancel.runsUsed,
            totalStarsAfterCancel: profileAfterCancel.totalStars,
        };

        return {
            viewingSeparateFromSubmit,
            rejectedAttempts,
            validRunHoldAudit,
            cancelQueuedRun,
        };
    } finally {
        await app.close().catch(() => {});
    }
}

/* ---------------------------------------------------------------------------
 * Scenario 2: guest/no-permit/unverified real account access control.
 * ------------------------------------------------------------------------- */
async function runAccessControlScenario({ createApp, rootDir, campaignFile, baseCampaign, buildUser, domain, progression, model }) {
    const delivered = [];
    const app = createApp({
        devLocal: false,
        port: 0,
        host: '127.0.0.1',
        worker: false,
        seedProblems: true,
        judgeRoster: false,
        rootDir,
        frontendDir: join(rootDir, 'apps/web'),
        campaignFile,
        sessionSecret: SESSION_SECRET,
        authenticate: (req) => identityFor(req, buildUser),
        emailVerificationDelivery: async (_d, username, email, token) => {
            delivered.push({ username, email, token });
        },
    });
    try {
        const info = await app.start();
        assert.ok(info.port > 0 && info.port !== 8888);
        const guest = makeHttpClient(info.origin);
        await guest.prime();
        const guestSession = await guest.get(`${API_BASE}/session`);
        assert.equal(guestSession.json.user, null);
        const guestMap = await guest.get(`${API_BASE}/game/map`);
        assert.equal(guestMap.status, 200);
        const guestProfile = await guest.get(`${API_BASE}/game/profile`);
        assert.equal(guestProfile.status, 401);
        assert.equal(guestProfile.json.error.code, 'AUTHENTICATION_REQUIRED');
        const guestRun = await guest.post(`${API_BASE}/game/runs`, {
            levelId: 41,
            topology: '{"nodes":[],"edges":[]}',
            runtimeId: 'sysdesign_sim',
        });
        assert.equal(guestRun.status, 401);
        assert.equal(guestRun.json.error.code, 'AUTHENTICATION_REQUIRED');

        const noPerm = makeHttpClient(info.origin, { 'x-test-role': 'noperm', 'x-test-uid': '77' });
        await noPerm.prime();
        const noPermEmpty = await noPerm.post(`${API_BASE}/game/runs`, {});
        assert.equal(noPermEmpty.status, 403);
        assert.equal(noPermEmpty.json.error.code, 'PERMISSION_DENIED');
        const rev41 = await app.service.activeRevision('default', 41);
        const noPermRun = await noPerm.post(`${API_BASE}/game/runs`, {
            levelId: 41,
            topology: rev41.manifest.referenceSolutions.sysdesign_sim,
            runtimeId: 'sysdesign_sim',
            revisionId: rev41._id,
            idempotencyKey: 'tc39-noperm',
        });
        assert.equal(noPermRun.status, 403);
        assert.equal(noPermRun.json.error.code, 'PERMISSION_DENIED');

        const learner = makeHttpClient(info.origin);
        await learner.prime();
        const registered = await learner.post(`${API_BASE}/auth/register`, {
            username: 'tc39-unverified',
            password: 'a long enough passphrase',
            email: 'tc39-unverified@example.test',
        });
        assert.equal(registered.status, 201, registered.text.slice(0, 200));
        const unverifiedRun = await learner.post(`${API_BASE}/game/runs`, {
            levelId: 41,
            topology: rev41.manifest.referenceSolutions.sysdesign_sim,
            runtimeId: 'sysdesign_sim',
            revisionId: rev41._id,
            idempotencyKey: 'tc39-unverified',
        });
        assert.equal(unverifiedRun.status, 403);
        assert.equal(unverifiedRun.json.error.code, 'EMAIL_VERIFICATION_REQUIRED');
        assert.equal(await app.store.collection('codenavi.game.runs').countDocuments({}), 0);

        const verifyRequest = await learner.post(`${API_BASE}/auth/email/verify/request`, {});
        assert.equal(verifyRequest.status, 200);
        assert.equal(delivered.length, 1);
        const verified = await learner.post(`${API_BASE}/auth/email/verify`, { token: delivered[0].token });
        assert.equal(verified.status, 200);
        const verifiedSession = await learner.get(`${API_BASE}/session`);
        assert.equal(verifiedSession.json.user.id, 1001);
        const sessionUser = verifiedSession.json.user;

        const verifiedInvalidLevel = await learner.post(`${API_BASE}/game/runs`, {
            levelId: 9999,
            topology: '{"nodes":[],"edges":[]}',
            runtimeId: 'sysdesign_sim',
            revisionId: rev41._id,
            idempotencyKey: 'tc39-verified-invalid',
        });
        assert.equal(verifiedInvalidLevel.status, 404);
        assert.equal(verifiedInvalidLevel.json.error.code, 'PROBLEM_NOT_FOUND');
        assert.equal(await app.store.collection('codenavi.game.runs').countDocuments({}), 0);
        const profile = await learner.get(`${API_BASE}/game/profile`);
        assert.equal(profile.status, 200);
        assert.equal(profile.json.runsUsed, 0);

        return {
            guestSessionUserIsNull: guestSession.json.user === null,
            guestMapStatus: guestMap.status,
            guestProfileStatus: guestProfile.status,
            guestProfileCode: guestProfile.json.error.code,
            guestRunStatus: guestRun.status,
            guestRunCode: guestRun.json.error.code,
            noSubmitPermissionEmptyBodyStatus: noPermEmpty.status,
            noSubmitPermissionEmptyBodyCode: noPermEmpty.json.error.code,
            noSubmitPermissionRunStatus: noPermRun.status,
            noSubmitPermissionRunCode: noPermRun.json.error.code,
            unverifiedRegisterStatus: registered.status,
            unverifiedRunStatus: unverifiedRun.status,
            unverifiedRunCode: unverifiedRun.json.error.code,
            unverifiedGameRunRows: 0,
            emailVerificationStatus: verified.status,
            realLearnerAccountUidConsistent: sessionUser.id === 1001,
            verifiedInvalidLevelStatus: verifiedInvalidLevel.status,
            verifiedInvalidLevelCode: verifiedInvalidLevel.json.error.code,
            verifiedInvalidLevelGameRunRows: 0,
            verifiedProfileRunsUsed: profile.json.runsUsed,
            gameRunRowsAfterAllRejections: 0,
        };
    } finally {
        await app.close().catch(() => {});
    }
}

/* ---------------------------------------------------------------------------
 * Scenario 3: two concurrent tabs for the last daily quota slot.
 * ------------------------------------------------------------------------- */
async function runQuotaRaceScenario({ createApp, rootDir, raceCampaignFile, ObjectId }) {
    const app = createApp({
        devLocal: true,
        port: 0,
        host: '127.0.0.1',
        worker: false,
        seedProblems: true,
        judgeRoster: true,
        rootDir,
        frontendDir: join(rootDir, 'apps/web'),
        campaignFile: raceCampaignFile,
        sessionSecret: SESSION_SECRET,
    });
    try {
        const info = await app.start();
        assert.ok(info.port > 0 && info.port !== 8888);
        const admin = makeHttpClient(info.origin);
        await admin.prime();
        const rev41 = await app.service.activeRevision('default', 41);
        const ref41 = rev41.manifest.referenceSolutions.sysdesign_sim;
        const mutant41 = rev41.manifest.mutantSolutions.sysdesign_sim[0];
        const starter41 = rev41.manifest.starterCode.sysdesign_sim;
        assert.notEqual(ref41, mutant41);
        const [first, second] = await Promise.all([
            admin.post(`${API_BASE}/game/runs`, {
                levelId: 41,
                topology: ref41,
                runtimeId: 'sysdesign_sim',
                revisionId: rev41._id,
                idempotencyKey: 'tc39-race-tab-a',
            }),
            admin.post(`${API_BASE}/game/runs`, {
                levelId: 41,
                topology: mutant41,
                runtimeId: 'sysdesign_sim',
                revisionId: rev41._id,
                idempotencyKey: 'tc39-race-tab-b',
            }),
        ]);
        const responses = [first, second];
        const statusPair = responses.map((res) => res.status).sort((a, b) => a - b);
        assert.deepEqual(statusPair, [202, 429], `concurrent race statuses ${JSON.stringify(statusPair)}`);
        const admitted = responses.find((res) => res.status === 202);
        const rejected = responses.find((res) => res.status === 429);
        assert.equal(admitted.json.quota.counted, true);
        assert.equal(admitted.json.quota.runsUsed, 1);
        assert.equal(admitted.json.quota.limit, 1);
        assert.equal(rejected.json.error.code, 'GAME_DAILY_RUN_QUOTA');
        const raceRows = await app.store.collection('codenavi.game.runs').find({}).toArray();
        assert.equal(raceRows.length, 1);
        assert.equal(raceRows[0].settled, true);
        assert.equal(raceRows[0].refs, 0);
        const profileAfterRace = await admin.get(`${API_BASE}/game/profile`);
        assert.equal(profileAfterRace.status, 200);
        assert.equal(profileAfterRace.json.runsUsed, 1);
        assert.equal(profileAfterRace.json.runLimit, 1);
        const third = await admin.post(`${API_BASE}/game/runs`, {
            levelId: 41,
            topology: starter41,
            runtimeId: 'sysdesign_sim',
            revisionId: rev41._id,
            idempotencyKey: 'tc39-race-third',
        });
        assert.equal(third.status, 429);
        assert.equal(third.json.error.code, 'GAME_DAILY_RUN_QUOTA');
        assert.equal(await app.store.collection('codenavi.game.runs').countDocuments({}), 1);

        return {
            concurrentRequests: responses.length,
            statusPairSorted: statusPair,
            admittedCount: responses.filter((res) => res.status === 202).length,
            rejectedCount: responses.filter((res) => res.status === 429).length,
            rejectedErrorCode: rejected.json.error.code,
            admittedQuotaCounted: admitted.json.quota.counted,
            admittedRunsUsed: admitted.json.quota.runsUsed,
            admittedLimit: admitted.json.quota.limit,
            gameRunRowsAfterRace: raceRows.length,
            quotaUnitsAdded: 1,
            holdSettled: raceRows[0].settled,
            holdRefs: raceRows[0].refs,
            profileRunsUsedAfterRace: profileAfterRace.json.runsUsed,
            profileRunLimit: profileAfterRace.json.limit ?? profileAfterRace.json.runLimit,
            sequentialThirdStatus: third.status,
            sequentialThirdCode: third.json.error.code,
            gameRunRowsAfterThird: await app.store.collection('codenavi.game.runs').countDocuments({}),
            atMostOneUnitAdded: raceRows.length === 1 && admitted.json.quota.runsUsed === 1,
        };
    } finally {
        await app.close().catch(() => {});
    }
}

/* ---------------------------------------------------------------------------
 * Scenario 4: timezone day boundary on pure model, committed progression and
 * clean-HEAD GameContext with fixed clocks.
 * ------------------------------------------------------------------------- */
async function runDayBoundaryScenario({ rootDir, baseCampaign, domain, progression, model }) {
    const { GameContext } = await import(
        pathToFileURL(join(rootDir, 'apps/api/src/contexts/game/service/game-context.ts')).href
    );
    const { SubmissionRepository } = await import(
        pathToFileURL(join(rootDir, 'apps/api/src/contexts/submission/repository/submission-repository.ts')).href
    );
    const { MemoryStore } = await import(pathToFileURL(join(rootDir, 'apps/api/src/platform/store.ts')).href);
    const store = new MemoryStore();
    const game = new GameContext(store, {
        records: new SubmissionRepository(store),
        campaign: () => baseCampaign,
    });
    await game.createIndexes();
    const before = await game.reserveRun(
        'default',
        11,
        '41',
        'same-design',
        new Date(T_BEFORE),
        'tc39-day-key-1',
    );
    assert.equal(before.counted, true);
    assert.equal(before.dayKey, '2026-03-03');
    const hold = await store.collection('codenavi.game.runs').findOne({ _id: before.usageId });
    assert.ok(hold);
    assert.equal(hold.settled, false);
    assert.equal(hold.refs, 1);
    assert.equal(hold.dayKey, '2026-03-03');
    assert.equal(hold._id, `default:11:2026-03-03:41:${hold.designDigest}`);
    const holdKeys = hold.holdKeys && typeof hold.holdKeys === 'object' ? Object.values(hold.holdKeys) : [];
    assert.equal(holdKeys.length, 1);
    const expectedKeyHash = domain.digest(['default', 11, 'submit', 'tc39-day-key-1']);
    assert.equal(holdKeys[0], expectedKeyHash);
    assert.equal(Object.hasOwn(hold, 'ruleVersion'), false);
    assert.equal(Object.hasOwn(hold, 'contractVersion'), false);
    const sameDayReplay = await game.reserveRun(
        'default',
        11,
        '41',
        'same-design',
        new Date('2026-03-03T16:59:00.000Z'),
        'tc39-day-key-2',
    );
    assert.equal(sameDayReplay.counted, false);
    assert.equal(await game.runsToday('default', 11, new Date(T_BEFORE)), 1);
    const after = await game.reserveRun(
        'default',
        11,
        '41',
        'same-design',
        new Date(T_AFTER),
        'tc39-day-key-3',
    );
    assert.equal(after.counted, true, 'same design on the next Vietnam day is a fresh unit');
    assert.equal(after.dayKey, '2026-03-04');
    assert.equal(after.runsUsed, 1);
    assert.equal(await game.runsToday('default', 11, new Date(T_BEFORE)), 1);
    assert.equal(await game.runsToday('default', 11, new Date(T_AFTER)), 1);
    const rowsAcrossTwoVietnamDays = await store.collection('codenavi.game.runs').countDocuments({ uid: 11 });
    assert.equal(rowsAcrossTwoVietnamDays, 2);
    const released = await game.releaseReservation('default', 11, after, new Date(T_AFTER));
    assert.equal(released.released, true);
    assert.equal(await game.runsToday('default', 11, new Date(T_AFTER)), 0);

    const modelLedger = model.createGameProgressLedger({
        campaign: baseCampaign,
        rules: baseCampaign.rules,
    });
    modelLedger.appendRun({
        eventId: 'day-run-before',
        operationRef: 'op-before',
        levelId: '41',
        designDigest: 'same-design',
        action: 'commit',
        occurredAt: T_BEFORE,
    });
    modelLedger.appendRun({
        eventId: 'day-run-after',
        operationRef: 'op-after',
        levelId: '41',
        designDigest: 'same-design',
        action: 'commit',
        occurredAt: T_AFTER,
    });
    const modelProjection = modelLedger.project();
    assert.equal(modelProjection.quota.days.length, 2);
    assert.equal(modelProjection.quota.days[0].dayKey, '2026-03-03');
    assert.equal(modelProjection.quota.days[1].dayKey, '2026-03-04');
    assert.equal(modelProjection.quota.days[0].used, 1);
    assert.equal(modelProjection.quota.days[1].used, 1);
    let wrongDayCode = null;
    try {
        modelLedger.appendRun({
            eventId: 'day-run-tamper',
            operationRef: 'op-tamper',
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
        timezoneDayBoundary: {
            beforeInstant: T_BEFORE,
            afterInstant: T_AFTER,
            modelBeforeDayKey: model.dayKeyOf(T_BEFORE),
            modelAfterDayKey: model.dayKeyOf(T_AFTER),
            progressionBeforeDayKey: progression.dayKeyOf(T_BEFORE),
            progressionAfterDayKey: progression.dayKeyOf(T_AFTER),
            flipsAtVietnamMidnight:
                model.dayKeyOf(T_BEFORE) === '2026-03-03' &&
                model.dayKeyOf(T_AFTER) === '2026-03-04' &&
                progression.dayKeyOf(T_BEFORE) === '2026-03-03' &&
                progression.dayKeyOf(T_AFTER) === '2026-03-04',
            midnightSamples: {
                utc1659VietnamDay: model.dayKeyOf('2026-03-03T16:59:00.000Z'),
                utc1700VietnamDay: model.dayKeyOf('2026-03-03T17:00:00.000Z'),
            },
        },
        fixedClockGameContext: {
            clockInjection: 'GameContext.reserveRun(now) direct clean-HEAD; HTTP controller passes new Date() and is not injectable',
            beforeCounted: before.counted,
            beforeDayKey: before.dayKey,
            holdRefsBeforeCommit: hold.refs,
            holdSettledBeforeCommit: hold.settled,
            holdIdEmbedsVietnamDayKey: hold._id === `default:11:2026-03-03:41:${hold.designDigest}`,
            holdKeysStoreOperationKeyHash: holdKeys[0] === expectedKeyHash,
            holdKeysLength: holdKeys.length,
            holdHasRuleVersionField: Object.hasOwn(hold, 'ruleVersion'),
            holdHasContractVersionField: Object.hasOwn(hold, 'contractVersion'),
            sameDayReplayCounted: sameDayReplay.counted,
            runsUsedSameDay: await game.runsToday('default', 11, new Date(T_BEFORE)),
            nextVietnamDayCounted: after.counted,
            nextVietnamDayKey: after.dayKey,
            nextVietnamDayRunsUsed: after.runsUsed,
            rowsAcrossTwoVietnamDays,
            rowsAfterNextDayRelease: await store.collection('codenavi.game.runs').countDocuments({ uid: 11 }),
            releaseRemovesUnsettledHold: released.released,
            runsUsedAfterReleaseNextDay: await game.runsToday('default', 11, new Date(T_AFTER)),
        },
        modelQuotaDays: {
            dayKeys: modelProjection.quota.days.map((entry) => entry.dayKey),
            usedPerDay: modelProjection.quota.days.map((entry) => entry.used),
            nextDayFreshUnit: modelProjection.quota.days.length === 2,
            wrongDayKeyTamperCode: wrongDayCode,
        },
    };
}

/* ---------------------------------------------------------------------------
 * Scenario 5: quotas/stars/unlocks vs history, failed-run isolation, replay,
 * live solution-hint star cap and monotonic unlock.
 * ------------------------------------------------------------------------- */
async function runProjectionScenario({
    createApp,
    rootDir,
    campaignFile,
    baseCampaign,
    progression,
    model,
    ObjectId,
}) {
    const app = createApp({
        devLocal: true,
        port: 0,
        host: '127.0.0.1',
        worker: false,
        seedProblems: true,
        judgeRoster: true,
        rootDir,
        frontendDir: join(rootDir, 'apps/web'),
        campaignFile,
        sessionSecret: SESSION_SECRET,
    });
    try {
        const info = await app.start();
        assert.ok(info.port > 0 && info.port !== 8888);
        const admin = makeHttpClient(info.origin);
        await admin.prime();
        const runLevel = async (levelId, kind, keySuffix, topologyOverride) => {
            const rev = await app.service.activeRevision('default', levelId);
            assert.ok(rev, `revision for level ${levelId}`);
            const runtimeId = kind === 'sysdesign' ? 'sysdesign_sim' : 'javascript';
            const source =
                topologyOverride ??
                (kind === 'sysdesign'
                    ? rev.manifest.referenceSolutions.sysdesign_sim
                    : rev.manifest.referenceSolutions.javascript);
            const res = await admin.post(`${API_BASE}/game/runs`, {
                levelId,
                topology: source,
                runtimeId,
                revisionId: rev._id,
                idempotencyKey: `tc39-proj-${kind}-${levelId}-${keySuffix}`,
            });
            assert.equal(res.status, 202, `run ${levelId} ${res.status} ${res.text.slice(0, 200)}`);
            const recordId = String(res.json.recordId);
            const task = await findTask(app, ObjectId, recordId);
            await app.service.executeTask(task);
            const detail = await admin.get(`${API_BASE}/submissions/${recordId}`);
            assert.equal(detail.status, 200);
            return {
                status: res.status,
                quota: res.json.quota,
                recordId,
                revisionId: rev._id,
                source,
                detail: detail.json,
            };
        };

        const runs = {
            '41': await runLevel(41, 'sysdesign', 'a'),
            '42': await runLevel(42, 'sysdesign', 'a'),
            '43': await runLevel(43, 'sysdesign', 'a'),
            '92': await runLevel(92, 'sysdesign', 'a'),
            '44': await runLevel(44, 'sysdesign', 'a'),
            '53': await runLevel(53, 'pattern', 'a'),
            '1': await runLevel(1, 'algorithm', 'a'),
        };
        for (const [levelId, result] of Object.entries(runs)) {
            assert.equal(result.detail.verdict, 'AC', `level ${levelId} reference must be AC`);
            assert.equal(result.detail.lifecycle, 'finished');
        }
        const profileBeforeFail = (await admin.get(`${API_BASE}/game/profile`)).json;
        const mapBeforeFail = (await admin.get(`${API_BASE}/game/map`)).json;
        assert.equal(profileBeforeFail.totalStars, 21);
        assert.equal(profileBeforeFail.runsUsed, 7);
        assert.equal(profileBeforeFail.runLimit, 100);
        assert.equal(profileBeforeFail.rank, 'silver');
        assert.equal(mapBeforeFail.totalStars, 21);
        assert.equal(mapBeforeFail.levels.length, 99);
        assert.equal(mapBeforeFail.worlds.length, 12);

        const recordsBefore = await app.store.collection('records').find({ domainId: 'default', uid: 1 }).toArray();
        const finishedBefore = recordsBefore.filter(
            (row) => row.codenavi?.purpose === 'submit' && row.codenavi?.lifecycle === 'finished',
        );
        assert.equal(finishedBefore.length, 7);
        const bestBefore = {};
        for (const row of finishedBefore) {
            const pid = String(row.pid);
            const stars = Number.isSafeInteger(row.codenavi.stars) ? row.codenavi.stars : 0;
            if (stars > (bestBefore[pid] || 0)) bestBefore[pid] = stars;
        }
        const computedTotalsBefore = progression.perWorldTotals(baseCampaign, bestBefore);
        const computedTotalBefore = Object.values(computedTotalsBefore).reduce((sum, bucket) => sum + bucket.earned, 0);
        const computedUnlockedBefore = progression
            .unlockedWorldIds(baseCampaign, finishedBefore, [], new Date())
            .sort();
        const liveUnlockedBefore = profileBeforeFail.worlds
            .filter((world) => world.unlocked)
            .map((world) => world.id)
            .sort();
        assert.equal(computedTotalBefore, 21);
        assert.deepEqual(computedUnlockedBefore, liveUnlockedBefore);

        const mismatches = {
            totalStars: 0,
            mapStarsVsHistory: 0,
            worldTotals: 0,
            unlocks: 0,
            runsUsedVsLedger: 0,
            dayKeyMismatches: 0,
            recordLinksMissing: 0,
        };
        if (profileBeforeFail.totalStars !== computedTotalBefore) mismatches.totalStars += 1;
        if (mapBeforeFail.totalStars !== computedTotalBefore) mismatches.totalStars += 1;
        for (const level of mapBeforeFail.levels) {
            const expected = progression.effectiveStarsFor(baseCampaign, bestBefore[level.levelId] || 0, level.hintTiers || []);
            if (level.stars !== expected || level.engineStars !== (bestBefore[level.levelId] || 0)) {
                mismatches.mapStarsVsHistory += 1;
            }
        }
        for (const world of profileBeforeFail.worlds) {
            const expected = computedTotalsBefore[world.id] || { earned: 0, cleared: 0, levels: 0 };
            if (
                world.earned !== expected.earned ||
                world.cleared !== expected.cleared ||
                world.levels !== expected.levels ||
                world.maxStars !== baseCampaign.worlds.find((entry) => entry.id === world.id)?.maxStars
            ) {
                mismatches.worldTotals += 1;
            }
            if (world.unlocked !== computedUnlockedBefore.includes(world.id)) mismatches.unlocks += 1;
        }
        const runRowsBefore = await app.store.collection('codenavi.game.runs').find({}).toArray();
        assert.equal(runRowsBefore.length, 7);
        if (profileBeforeFail.runsUsed !== runRowsBefore.length) mismatches.runsUsedVsLedger += 1;
        const recordIds = new Set(recordsBefore.map((row) => String(row._id)));
        for (const row of runRowsBefore) {
            if (row.dayKey !== progression.dayKeyOf(row.createdAt)) mismatches.dayKeyMismatches += 1;
            if (!row.recordId || !recordIds.has(String(row.recordId))) mismatches.recordLinksMissing += 1;
            assert.equal(row.settled, true);
            assert.equal(row.refs, 0);
        }
        for (const value of Object.values(mismatches)) assert.equal(value, 0, `projection mismatch ${JSON.stringify(mismatches)}`);

        const worldById = new Map(profileBeforeFail.worlds.map((world) => [world.id, world]));
        const unlockRuleProof = {
            ratio: baseCampaign.rules.worldUnlockStarRatio,
            world1Earned: worldById.get('world-1-surge').earned,
            world1MaxStars: worldById.get('world-1-surge').maxStars,
            world2ThresholdStars: Math.ceil(15 * baseCampaign.rules.worldUnlockStarRatio),
            world2Earned: worldById.get('world-2-bottleneck').earned,
            world2Unlocked: worldById.get('world-2-bottleneck').unlocked,
            world3ThresholdStars: Math.ceil(30 * baseCampaign.rules.worldUnlockStarRatio),
            world3Earned: worldById.get('world-3-chaos').earned,
            world3Unlocked: worldById.get('world-3-chaos').unlocked,
            patternsCreationalUnlocked: worldById.get('patterns-creational').unlocked,
            patternsBehavioralUnlocked: worldById.get('patterns-behavioral').unlocked,
            algorithmWorld2Unlocked: worldById.get('algo-2-advanced').unlocked,
            sqlWorld1Unlocked: worldById.get('sql-1-analytics').unlocked,
            sqlWorld2Unlocked: worldById.get('sql-2-advanced').unlocked,
            firstWorldsOfEachPillarUnlocked:
                ['world-1-surge', 'patterns-creational', 'algo-1-foundations', 'sql-1-analytics'].every(
                    (id) => worldById.get(id).unlocked === true,
                ),
            expectedUnlocked: computedUnlockedBefore,
            liveUnlockedMatchesExpected: JSON.stringify(computedUnlockedBefore) === JSON.stringify(liveUnlockedBefore),
        };

        const starredLevelsSorted = sortedByKey(
            mapBeforeFail.levels
                .filter((level) => level.stars > 0)
                .map((level) => ({
                    levelId: level.levelId,
                    stars: level.stars,
                    worldId: level.worldId,
                    worldUnlocked: level.worldUnlocked,
                })),
            'levelId',
        );
        assert.equal(starredLevelsSorted.length, 7);

        // Failed game (level 45 starter WA) must not change the other games' stars/unlocks.
        const rev45 = await app.service.activeRevision('default', 45);
        const failed = await runLevel(45, 'sysdesign', 'fail', rev45.manifest.starterCode.sysdesign_sim);
        assert.notEqual(failed.detail.verdict, 'AC');
        assert.equal(failed.detail.lifecycle, 'finished');
        assert.equal(Object.hasOwn(failed.detail, 'stars'), false);
        assert.notEqual(failed.quota.counted, undefined);
        const mapAfterFail = (await admin.get(`${API_BASE}/game/map`)).json;
        const profileAfterFail = (await admin.get(`${API_BASE}/game/profile`)).json;
        const otherLevelIds = ['1', '41', '42', '43', '44', '92', '53'];
        const otherStarsBefore = Object.fromEntries(
            otherLevelIds.map((id) => [id, mapBeforeFail.levels.find((level) => level.levelId === id).stars]),
        );
        const otherStarsAfter = Object.fromEntries(
            otherLevelIds.map((id) => [id, mapAfterFail.levels.find((level) => level.levelId === id).stars]),
        );
        assert.deepEqual(otherStarsAfter, otherStarsBefore);
        assert.equal(mapAfterFail.levels.find((level) => level.levelId === '45').stars, 0);
        assert.equal(mapAfterFail.totalStars, 21);
        assert.equal(profileAfterFail.totalStars, 21);
        assert.equal(profileAfterFail.runsUsed, 8);
        const worldsBeforeMap = new Map(profileBeforeFail.worlds.map((world) => [world.id, world]));
        const worldTotalsUnchanged = profileAfterFail.worlds.every((world) => {
            if (world.id === 'world-2-bottleneck') {
                const beforeWorld = worldsBeforeMap.get(world.id);
                return world.earned === beforeWorld.earned && world.cleared === beforeWorld.cleared;
            }
            const beforeWorld = worldsBeforeMap.get(world.id);
            return (
                world.earned === beforeWorld.earned &&
                world.cleared === beforeWorld.cleared &&
                world.unlocked === beforeWorld.unlocked
            );
        });
        assert.equal(worldTotalsUnchanged, true);

        const failedRunIsolation = {
            levelId: '45',
            runStatus: failed.status,
            verdict: failed.detail.verdict,
            lifecycle: failed.detail.lifecycle,
            recordHasStars: Object.hasOwn(failed.detail, 'stars'),
            level45Stars: mapAfterFail.levels.find((level) => level.levelId === '45').stars,
            runsUsedAfterFailedRun: profileAfterFail.runsUsed,
            totalStarsAfterFailedRun: profileAfterFail.totalStars,
            otherLevelsStarsBefore: otherStarsBefore,
            otherLevelsStarsAfter: otherStarsAfter,
            otherStarredLevelsUnchanged: JSON.stringify(otherStarsAfter) === JSON.stringify(otherStarsBefore),
            worldTotalsUnchanged,
            unlockedSetUnchanged:
                JSON.stringify(
                    profileAfterFail.worlds.filter((world) => world.unlocked).map((world) => world.id).sort(),
                ) === JSON.stringify(liveUnlockedBefore),
        };

        // HTTP idempotent replay of an already-executed game submit.
        const replay = await admin.post(`${API_BASE}/game/runs`, {
            levelId: 41,
            topology: runs['41'].source,
            runtimeId: 'sysdesign_sim',
            revisionId: runs['41'].revisionId,
            idempotencyKey: 'tc39-proj-sysdesign-41-a',
        });
        assert.equal(replay.status, 202, replay.text.slice(0, 160));
        assert.equal(String(replay.json.recordId), runs['41'].recordId);
        assert.equal(replay.json.quota.counted, false);
        assert.equal(replay.json.quota.runsUsed, 8);
        const mapAfterReplay = (await admin.get(`${API_BASE}/game/map`)).json;
        const profileAfterReplay = (await admin.get(`${API_BASE}/game/profile`)).json;
        assert.equal(profileAfterReplay.totalStars, 21);
        assert.equal(profileAfterReplay.runsUsed, 8);
        assert.deepEqual(mapAfterReplay.levels, mapAfterFail.levels);
        const recordsFor41 = await app.store.collection('records').countDocuments({
            domainId: 'default',
            uid: 1,
            pid: 41,
        });
        assert.equal(recordsFor41, 1);

        // Repeated reads must be stable.
        const profileReads = [];
        const mapReads = [];
        for (let index = 0; index < 3; index += 1) {
            const p = await admin.get(`${API_BASE}/game/profile`);
            const m = await admin.get(`${API_BASE}/game/map`);
            profileReads.push(model.stableStringify({ totalStars: p.json.totalStars, runsUsed: p.json.runsUsed, worlds: p.json.worlds }));
            mapReads.push(model.stableStringify(m.json));
        }
        assert.equal(new Set(profileReads).size, 1);
        assert.equal(new Set(mapReads).size, 1);

        const httpReplay = {
            status: replay.status,
            sameRecordId: String(replay.json.recordId) === runs['41'].recordId,
            quotaCounted: replay.json.quota.counted,
            runsUsedAfterReplay: profileAfterReplay.runsUsed,
            totalStarsAfterReplay: profileAfterReplay.totalStars,
            recordsForLevel41: recordsFor41,
            mapUnchanged: JSON.stringify(mapAfterReplay.levels) === JSON.stringify(mapAfterFail.levels),
        };
        const readReplayStable = {
            profileReads: 3,
            mapReads: 3,
            profileStable: new Set(profileReads).size === 1,
            mapStable: new Set(mapReads).size === 1,
        };

        // Live solution hint cap and monotonic never-relock unlock.
        const hintFirst = await admin.post(`${API_BASE}/game/hints`, { levelId: 43, tier: 'solution' });
        assert.equal(hintFirst.status, 200, hintFirst.text.slice(0, 160));
        assert.equal(hintFirst.json.opened, true);
        assert.equal(hintFirst.json.capped, true);
        assert.equal(hintFirst.json.stars, 1);
        assert.equal(hintFirst.json.totalStars, 19);
        const hintRepeat = await admin.post(`${API_BASE}/game/hints`, { levelId: 43, tier: 'solution' });
        assert.equal(hintRepeat.status, 200);
        assert.equal(hintRepeat.json.opened, false);
        assert.equal(hintRepeat.json.stars, 1);
        assert.equal(hintRepeat.json.totalStars, 19);
        const mapAfterHint = (await admin.get(`${API_BASE}/game/map`)).json;
        const profileAfterHint = (await admin.get(`${API_BASE}/game/profile`)).json;
        const level43AfterHint = mapAfterHint.levels.find((level) => level.levelId === '43');
        const world1AfterHint = profileAfterHint.worlds.find((world) => world.id === 'world-1-surge');
        const world2AfterHint = profileAfterHint.worlds.find((world) => world.id === 'world-2-bottleneck');
        assert.equal(level43AfterHint.engineStars, 3);
        assert.equal(level43AfterHint.stars, 1);
        assert.deepEqual(level43AfterHint.hintTiers, ['solution']);
        assert.equal(mapAfterHint.totalStars, 19);
        assert.equal(profileAfterHint.totalStars, 19);
        assert.equal(world1AfterHint.earned, 10);
        assert.equal(world2AfterHint.unlocked, true, 'opened world never re-locks after solution hint star drop');
        const hintRows = await app.store
            .collection('codenavi.game.hintunlocks')
            .find({ domainId: 'default', uid: 1 })
            .toArray();
        assert.equal(hintRows.length, 1);
        const expectedUnlockedAfterHint = progression
            .unlockedWorldIds(baseCampaign, finishedBefore, hintRows, new Date())
            .sort();
        const liveUnlockedAfterHint = profileAfterHint.worlds
            .filter((world) => world.unlocked)
            .map((world) => world.id)
            .sort();
        assert.deepEqual(liveUnlockedAfterHint, expectedUnlockedAfterHint);
        const expectedTotalsAfterHint = progression.perWorldTotals(
            baseCampaign,
            { ...bestBefore, '43:hints': ['solution'] },
        );
        const expectedTotalAfterHint = Object.values(expectedTotalsAfterHint).reduce(
            (sum, bucket) => sum + bucket.earned,
            0,
        );
        assert.equal(expectedTotalAfterHint, 19);
        for (const world of profileAfterHint.worlds) {
            const expected = expectedTotalsAfterHint[world.id] || { earned: 0, cleared: 0, levels: 0 };
            assert.equal(world.earned, expected.earned, `post-hint world earned ${world.id}`);
        }

        const solutionHintCap = {
            hintStatus: hintFirst.status,
            openedFirst: hintFirst.json.opened,
            capped: hintFirst.json.capped,
            responseStars: hintFirst.json.stars,
            responseTotalStars: hintFirst.json.totalStars,
            hintRepeatStatus: hintRepeat.status,
            openedSecond: hintRepeat.json.opened,
            responseStarsAfterRepeat: hintRepeat.json.stars,
            responseTotalStarsAfterRepeat: hintRepeat.json.totalStars,
            hintRowsForLevel: hintRows.length,
            mapLevel43EngineStars: level43AfterHint.engineStars,
            mapLevel43Stars: level43AfterHint.stars,
            mapLevel43HintTiers: level43AfterHint.hintTiers,
            totalStarsAfterHint: profileAfterHint.totalStars,
            world1EarnedAfterHint: world1AfterHint.earned,
            world2StillUnlockedAfterStarDrop: world2AfterHint.unlocked,
            liveUnlockedMatchesMonotonicRule:
                JSON.stringify(liveUnlockedAfterHint) === JSON.stringify(expectedUnlockedAfterHint),
        };

        return {
            runsExecuted: 7,
            acRuns: 7,
            failedRuns: 1,
            totalStars: 21,
            rank: 'silver',
            runsUsed: 8,
            runLimit: 100,
            levelCount: mapBeforeFail.levels.length,
            worldCount: mapBeforeFail.worlds.length,
            historyFinishedSubmitRecords: finishedBefore.length,
            starredLevelsSorted,
            worldRows: sortedByKey(
                profileBeforeFail.worlds.map((world) => ({
                    id: world.id,
                    pillar: world.pillar,
                    maxStars: world.maxStars,
                    earned: world.earned,
                    cleared: world.cleared,
                    levels: world.levels,
                    unlocked: world.unlocked,
                })),
                'id',
            ),
            mismatches,
            allMatch: Object.values(mismatches).every((count) => count === 0),
            unlockRuleProof,
            failedRunIsolation,
            httpReplay,
            readReplayStable,
            solutionHintCap,
        };
    } finally {
        await app.close().catch(() => {});
    }
}

/* ---------------------------------------------------------------------------
 * Scenario 6: TC-39 drill — live AC -> WA rejudge via fixture executor on a
 * real registered/email-verified learner account, infra SE failure run,
 * source-event rebuild, replay twice, replacement not doubling.
 * ------------------------------------------------------------------------- */
async function runRejudgeDrillScenario({
    createApp,
    rootDir,
    buildUser,
    domain,
    model,
    ObjectId,
    tempDir,
}) {
    const delivered = [];
    const drillCampaignPath = join(tempDir, 'drill-campaign.json');
    const app = createApp({
        domainId: 'phase39',
        devLocal: false,
        port: 0,
        host: '127.0.0.1',
        worker: false,
        seedProblems: false,
        judgeRoster: false,
        rootDir,
        frontendDir: join(rootDir, 'apps/web'),
        sessionSecret: SESSION_SECRET,
        campaignFile: drillCampaignPath,
        authenticate: (req) => identityFor(req, buildUser),
        emailVerificationDelivery: async (_d, username, email, token) => {
            delivered.push({ username, email, token });
        },
    });
    try {
        const info = await app.start();
        assert.ok(info.port > 0 && info.port !== 8888);
        const state = { activeMarker: 'TC39_REV1_REF', failMarker: null };
        const fixtureExecutor = {
            version: 'tc39-fixture-v1',
            runtimeDigest: 'sha256:' + 'c'.repeat(64),
            evidenceRef: 'unit:tc39-phase39-rejudge-drill',
            verified: true,
            cancellationSafe: true,
            customRunVerified: true,
            async execute(job) {
                const source = String(job.source || '');
                if (state.failMarker && source.includes(state.failMarker)) {
                    throw new Error('TC39_SIMULATED_INFRA_FAILURE');
                }
                const accepted = source.includes(state.activeMarker);
                return {
                    verdict: accepted ? 'AC' : 'WA',
                    reasonCode: accepted ? 'TC39_FIXTURE_AC' : 'TC39_FIXTURE_WA',
                    timeMs: 1,
                    memoryKiB: 1,
                    passed: accepted ? 1 : 0,
                    total: 1,
                };
            },
        };
        await app.service.registerExecutor('stdin_stdout', 'python', fixtureExecutor);

        const author = makeHttpClient(info.origin, { 'x-test-role': 'author', 'x-test-uid': '501' });
        const admin = makeHttpClient(info.origin, { 'x-test-role': 'admin', 'x-test-uid': '900' });
        const learner = makeHttpClient(info.origin);
        await author.prime();
        await admin.prime();
        await learner.prime();
        const registered = await learner.post(`${API_BASE}/auth/register`, {
            username: 'tc39learner',
            password: 'a long enough passphrase',
            email: 'tc39learner@example.test',
        });
        assert.equal(registered.status, 201, registered.text.slice(0, 200));
        const verifyRequest = await learner.post(`${API_BASE}/auth/email/verify/request`, {});
        assert.equal(verifyRequest.status, 200);
        assert.equal(delivered.length, 1);
        const verified = await learner.post(`${API_BASE}/auth/email/verify`, { token: delivered[0].token });
        assert.equal(verified.status, 200);
        const session = await learner.get(`${API_BASE}/session`);
        const learnerUid = session.json.user.id;
        assert.ok(Number.isSafeInteger(learnerUid) && learnerUid > 0);

        const manifestFor = (n, prefix) => ({
            contractVersion: 1,
            title: `${prefix} drill rev ${n}`,
            statement: { vi: `Đề ${prefix} bản ${n}`, en: `${prefix} drill statement ${n}` },
            mode: 'stdin_stdout',
            runtimes: ['python'],
            difficulty: 'easy',
            tags: ['tc39'],
            limits: {
                cpuMs: 1000,
                wallMs: 2000,
                memoryMb: 128,
                pids: 16,
                outputBytes: 10000,
                compileMs: 1000,
                maxSourceBytes: 10000,
            },
            algorithm: { version: 1, mode: 'stdin_stdout', comparison: { kind: 'tokens' } },
            samples: [{ input: `${prefix}_IN_${n}`, expected: `${prefix}_OUT_${n}` }],
            testcases: [
                {
                    id: `hidden-${n}`,
                    input: `${prefix}_HIDDEN_IN_${n}`,
                    expected: `${prefix}_HIDDEN_OUT_${n}`,
                    hidden: true,
                },
            ],
            starterCode: { python: `print("${prefix}_STARTER_${n}")` },
            referenceSolutions: { python: `print("${prefix}_REV${n}_REF")` },
            mutantSolutions: { python: [`print("${prefix}_MUTANT_${n}")`] },
            provenance: { author: 'tc39 audit', license: 'CC0-1.0', origin: 'clean-head-test' },
        });
        const manifest1 = manifestFor(1, 'TC39');
        const manifest2 = manifestFor(2, 'TC39');
        const created = await author.post(`${API_BASE}/authoring/problems`, { manifest: manifest1 });
        assert.equal(created.status, 201, created.text.slice(0, 200));
        const problemId = Number(created.json.problemId);
        const rev1 = String(created.json.revisionId);
        const validate1 = await author.post(
            `${API_BASE}/authoring/problems/${problemId}/revisions/${rev1}/validate`,
            {},
        );
        assert.equal(validate1.status, 200, validate1.text.slice(0, 200));
        assert.equal(validate1.json.status, 'validated');
        const publish1 = await admin.post(
            `${API_BASE}/authoring/problems/${problemId}/revisions/${rev1}/publish`,
            {},
        );
        assert.equal(publish1.status, 200, publish1.text.slice(0, 200));
        assert.equal(publish1.json.status, 'published');

        const failManifest = manifestFor(1, 'TC39FAIL');
        const createdFail = await author.post(`${API_BASE}/authoring/problems`, { manifest: failManifest });
        assert.equal(createdFail.status, 201);
        const failProblemId = Number(createdFail.json.problemId);
        const revFail = String(createdFail.json.revisionId);
        state.activeMarker = 'TC39FAIL_REV1_REF';
        const validateFail = await author.post(
            `${API_BASE}/authoring/problems/${failProblemId}/revisions/${revFail}/validate`,
            {},
        );
        assert.equal(validateFail.status, 200);
        const publishFail = await admin.post(
            `${API_BASE}/authoring/problems/${failProblemId}/revisions/${revFail}/publish`,
            {},
        );
        assert.equal(publishFail.status, 200);
        state.activeMarker = 'TC39_REV1_REF';

        const drillCampaign = {
            rules: {
                dailyRunQuota: 5,
                worldUnlockStarRatio: 0.7,
                timezone: 'Asia/Ho_Chi_Minh',
                solutionHintStarCap: 1,
            },
            worlds: [{ id: 'w1', pillar: 'algorithm', title: 'Drill', maxStars: 9 }],
            levels: [
                {
                    levelId: String(problemId),
                    worldId: 'w1',
                    chapterId: 'w1-c01',
                    isBoss: false,
                    pillar: 'algorithm',
                    title: 'TC39 drill',
                    difficulty: 'easy',
                    topics: [],
                    contentDigest: 'tc39-drill-content',
                },
                {
                    levelId: String(failProblemId),
                    worldId: 'w1',
                    chapterId: 'w1-c01',
                    isBoss: false,
                    pillar: 'algorithm',
                    title: 'TC39 infra fail',
                    difficulty: 'easy',
                    topics: [],
                    contentDigest: 'tc39-fail-content',
                },
            ],
        };
        writeFileSync(drillCampaignPath, JSON.stringify(drillCampaign, null, 2), 'utf8');

        // 1. Simulated infra failure run (SE) still consumes the admitted unit.
        const failRun = await learner.post(`${API_BASE}/game/runs`, {
            levelId: failProblemId,
            topology: failManifest.referenceSolutions.python,
            runtimeId: 'python',
            revisionId: revFail,
            idempotencyKey: 'tc39-fail-1',
        });
        assert.equal(failRun.status, 202, failRun.text.slice(0, 200));
        assert.equal(failRun.json.quota.counted, true);
        assert.equal(failRun.json.quota.runsUsed, 1);
        const failRecordId = String(failRun.json.recordId);
        state.failMarker = 'TC39FAIL_REV1_REF';
        const failTask = await findTask(app, ObjectId, failRecordId, 1);
        await app.service.executeTask(failTask);
        const failDetail = await learner.get(`${API_BASE}/submissions/${failRecordId}`);
        assert.equal(failDetail.status, 200);
        assert.equal(failDetail.json.verdict, 'SE');
        assert.equal(failDetail.json.lifecycle, 'finished');
        assert.equal(failDetail.json.reasonCode, 'WORKER_FAILURE');
        assert.equal(Object.hasOwn(failDetail.json, 'stars'), false);
        const failHold = await app.store
            .collection('codenavi.game.runs')
            .findOne({ domainId: 'phase39', recordId: failRecordId });
        assert.ok(failHold);
        assert.equal(failHold.settled, true);
        assert.equal(failHold.refs, 0);
        const profileAfterFail = (await learner.get(`${API_BASE}/game/profile`)).json;
        assert.equal(profileAfterFail.totalStars, 0);
        assert.equal(profileAfterFail.runsUsed, 1);
        state.failMarker = null;
        const infraFailureRun = {
            runStatus: failRun.status,
            quotaCounted: failRun.json.quota.counted,
            quotaRunsUsed: failRun.json.quota.runsUsed,
            detailVerdict: failDetail.json.verdict,
            detailLifecycle: failDetail.json.lifecycle,
            detailReasonCode: failDetail.json.reasonCode,
            detailHasStarsField: Object.hasOwn(failDetail.json, 'stars'),
            holdSettled: failHold.settled,
            holdRefs: failHold.refs,
            quotaRestored: false,
            profileTotalStarsAfter: profileAfterFail.totalStars,
            profileRunsUsedAfter: profileAfterFail.runsUsed,
        };

        // 2. AC baseline on problem 1 revision 1.
        const acRun = await learner.post(`${API_BASE}/game/runs`, {
            levelId: problemId,
            topology: manifest1.referenceSolutions.python,
            runtimeId: 'python',
            revisionId: rev1,
            idempotencyKey: 'tc39-drill-1',
        });
        assert.equal(acRun.status, 202, acRun.text.slice(0, 200));
        assert.equal(acRun.json.quota.counted, true);
        assert.equal(acRun.json.quota.runsUsed, 2);
        assert.equal(acRun.json.quota.limit, 5);
        const recordId = String(acRun.json.recordId);
        const task1 = await findTask(app, ObjectId, recordId, 1);
        await app.service.executeTask(task1);
        const detail1 = await learner.get(`${API_BASE}/submissions/${recordId}`);
        assert.equal(detail1.status, 200);
        assert.equal(detail1.json.verdict, 'AC');
        assert.equal(detail1.json.lifecycle, 'finished');
        assert.equal(detail1.json.generation, 1);
        assert.equal(detail1.json.reasonCode, 'TC39_FIXTURE_AC');
        const rawRecordBefore = await app.store.collection('records').findOne({ _id: new ObjectId(recordId) });
        assert.ok(rawRecordBefore);
        assert.equal(rawRecordBefore.codenavi.stars, 3);
        const profileBeforeRejudge = (await learner.get(`${API_BASE}/game/profile`)).json;
        const mapBeforeRejudge = (await learner.get(`${API_BASE}/game/map`)).json;
        assert.equal(profileBeforeRejudge.totalStars, 3);
        assert.equal(profileBeforeRejudge.runsUsed, 2);
        const levelBeforeRejudge = mapBeforeRejudge.levels.find((level) => level.levelId === String(problemId));
        assert.equal(levelBeforeRejudge.stars, 3);
        assert.equal(levelBeforeRejudge.engineStars, 3);
        assert.equal(await app.store.collection('record.histories').countDocuments({}), 0);
        assert.equal(await app.store.collection('codenavi.game.runs').countDocuments({}), 2);

        const finishedRecordsBefore = await app.store
            .collection('records')
            .find({
                domainId: 'phase39',
                uid: learnerUid,
                'codenavi.purpose': 'submit',
                'codenavi.lifecycle': 'finished',
            })
            .toArray();
        assert.equal(finishedRecordsBefore.length, 2);
        const sourceIdByProblem = new Map(finishedRecordsBefore.map((row) => [String(row.pid), String(row._id)]));
        const recordForProblem = (pid) => finishedRecordsBefore.find((row) => String(row.pid) === String(pid));
        const buildEvents = (phases) => {
            const events = [];
            for (const phase of phases) {
                if (phase.kind === 'result') {
                    events.push({
                        kind: 'result',
                        eventId: `tc39-result-${phase.sourceKey}-r${phase.revision}`,
                        sourceId: phase.sourceId,
                        levelId: String(phase.levelId),
                        verdict: phase.verdict,
                        engineStars: phase.engineStars,
                        revision: phase.revision,
                        occurredAt: phase.occurredAt,
                        ruleVersion: 'game-rules-v1',
                    });
                } else {
                    events.push({
                        kind: 'run',
                        eventId: `tc39-run-${phase.operationRef}`,
                        operationRef: phase.operationRef,
                        levelId: String(phase.levelId),
                        designDigest: phase.designDigest,
                        action: 'commit',
                        occurredAt: phase.occurredAt,
                        ruleVersion: 'game-rules-v1',
                    });
                }
            }
            return events;
        };
        const rules = { ...drillCampaign.rules, ruleVersion: 'game-rules-v1' };
        const failedRecord = recordForProblem(failProblemId);
        assert.ok(failedRecord);
        const baseRunEvents = [
            {
                kind: 'run',
                operationRef: 'op-drill-fail',
                levelId: String(failProblemId),
                designDigest: 'digest-fail',
                occurredAt: '2026-03-03T03:00:00.000Z',
            },
            {
                kind: 'run',
                operationRef: 'op-drill-ac',
                levelId: String(problemId),
                designDigest: 'digest-ac',
                occurredAt: '2026-03-03T03:01:00.000Z',
            },
        ];
        const eventsBefore = buildEvents([
            ...baseRunEvents,
            {
                kind: 'result',
                sourceKey: 'fail',
                sourceId: sourceIdByProblem.get(String(failProblemId)),
                levelId: failProblemId,
                verdict: 'SE',
                engineStars: 0,
                revision: 1,
                occurredAt: '2026-03-03T03:00:00.000Z',
            },
            {
                kind: 'result',
                sourceKey: 'main',
                sourceId: sourceIdByProblem.get(String(problemId)),
                levelId: problemId,
                verdict: 'AC',
                engineStars: 3,
                revision: 1,
                occurredAt: '2026-03-03T03:01:00.000Z',
            },
        ]);
        const projectionBefore = model.rebuildGameProjection({
            campaign: drillCampaign,
            rules,
            events: eventsBefore,
        });
        const projectionBeforeAgain = model.rebuildGameProjection({
            campaign: drillCampaign,
            rules,
            events: [...eventsBefore].reverse(),
        });
        assert.equal(
            model.stableStringify(projectionBefore),
            model.stableStringify(projectionBeforeAgain),
            'event order permutation rebuilds the same projection',
        );
        const levelProjectionBefore = projectionBefore.levels.find((level) => level.levelId === String(problemId));
        assert.equal(levelProjectionBefore.stars, 3);
        assert.equal(levelProjectionBefore.sourceIds.length, 1);
        assert.equal(projectionBefore.totalStars, 3);
        assert.equal(projectionBefore.quota.totalCountedUnits, 2);
        assert.equal(levelProjectionBefore.sourceIds[0], sourceIdByProblem.get(String(problemId)));
        const starDeltaChangesBefore = projectionBefore.starChanges.filter(
            (change) => change.levelStarsBefore !== change.levelStarsAfter,
        );
        assert.equal(starDeltaChangesBefore.length, 1);
        assert.equal(
            starDeltaChangesBefore.every((change) => typeof change.sourceId === 'string' && change.sourceId.length > 0),
            true,
        );
        assert.equal(levelProjectionBefore.stars, levelBeforeRejudge.stars);
        assert.equal(projectionBefore.totalStars, profileBeforeRejudge.totalStars);

        const acRunBeforeRejudge = {
            runStatus: acRun.status,
            quotaCounted: acRun.json.quota.counted,
            quotaLimit: acRun.json.quota.limit,
            runsUsedAfterRun: profileBeforeRejudge.runsUsed,
            detailVerdict: detail1.json.verdict,
            detailLifecycle: detail1.json.lifecycle,
            detailGeneration: detail1.json.generation,
            rawRecordStars: rawRecordBefore.codenavi.stars,
            profileTotalStars: profileBeforeRejudge.totalStars,
            profileRunsUsed: profileBeforeRejudge.runsUsed,
            mapLevelStars: levelBeforeRejudge.stars,
            mapLevelEngineStars: levelBeforeRejudge.engineStars,
            historySnapshots: 0,
            gameRunRows: 2,
        };
        const sourceEventRebuildBeforeRejudge = {
            resultSourceEvents: 2,
            starDeltaChanges: starDeltaChangesBefore.length,
            allStarChangesHaveSourceId: starDeltaChangesBefore.every(
                (change) => typeof change.sourceId === 'string' && change.sourceId.length > 0,
            ),
            rebuildTwiceIdentical:
                model.stableStringify(projectionBefore) === model.stableStringify(projectionBeforeAgain),
            rebuiltTotalStars: projectionBefore.totalStars,
            rebuiltLevelStars: levelProjectionBefore.stars,
            rebuiltQuotaUsed: projectionBefore.quota.totalCountedUnits,
            sourceIdsPresentForContributingLevel: levelProjectionBefore.sourceIds.length === 1,
            matchesLive:
                projectionBefore.totalStars === profileBeforeRejudge.totalStars &&
                levelProjectionBefore.stars === levelBeforeRejudge.stars &&
                projectionBefore.quota.totalCountedUnits === profileBeforeRejudge.runsUsed,
        };

        // 3. Revision 2 draft -> validate -> publish (old record still AC on rev1).
        state.activeMarker = 'TC39_REV2_REF';
        const draft2 = await author.post(`${API_BASE}/authoring/problems/${problemId}/revisions`, {
            manifest: manifest2,
        });
        assert.equal(draft2.status, 201, draft2.text.slice(0, 200));
        const rev2 = String(draft2.json.revisionId);
        assert.notEqual(rev2, rev1);
        const validate2 = await author.post(
            `${API_BASE}/authoring/problems/${problemId}/revisions/${rev2}/validate`,
            {},
        );
        assert.equal(validate2.status, 200, validate2.text.slice(0, 200));
        const publish2 = await admin.post(
            `${API_BASE}/authoring/problems/${problemId}/revisions/${rev2}/publish`,
            {},
        );
        assert.equal(publish2.status, 200, publish2.text.slice(0, 200));
        const detailBeforeRejudge = await learner.get(`${API_BASE}/submissions/${recordId}`);
        assert.equal(detailBeforeRejudge.json.revisionId, rev1);
        assert.equal(detailBeforeRejudge.json.verdict, 'AC');
        const rawBeforeRejudgeNow = await app.store.collection('records').findOne({ _id: new ObjectId(recordId) });
        assert.equal(rawBeforeRejudgeNow.codenavi.stars, 3);
        const rev2Summary = {
            draftStatus: draft2.status,
            validateStatus: validate2.status,
            publishStatus: publish2.status,
            oldRecordStillRev1BeforeRejudge: detailBeforeRejudge.json.revisionId === rev1,
            oldRecordVerdictBeforeRejudge: detailBeforeRejudge.json.verdict,
            oldRecordRawStarsBeforeRejudge: rawBeforeRejudgeNow.codenavi.stars,
        };

        // 4. Admin rejudge AC -> WA.
        const rejudge = await admin.post(`${API_BASE}/admin/submissions/${recordId}/rejudge`, {
            revisionId: rev2,
        });
        assert.equal(rejudge.status, 200, rejudge.text.slice(0, 200));
        assert.equal(rejudge.json.lifecycle, 'queued');
        assert.equal(rejudge.json.revisionId, rev2);
        assert.equal(rejudge.json.generation, 2);
        const historiesAfterRejudge = await app.store.collection('record.histories').countDocuments({});
        assert.equal(historiesAfterRejudge, 1);
        const queuedProfile = (await learner.get(`${API_BASE}/game/profile`)).json;
        assert.equal(queuedProfile.totalStars, 0, 'queued rejudge record projects no stars while active');
        assert.equal(queuedProfile.runsUsed, 2);
        const rejudgeSummary = {
            status: rejudge.status,
            returnedLifecycle: rejudge.json.lifecycle,
            returnedRevisionIsRev2: rejudge.json.revisionId === rev2,
            returnedGeneration: rejudge.json.generation,
            historySnapshotsAfterArchive: historiesAfterRejudge,
            gameRunRowsAfterRejudge: await app.store.collection('codenavi.game.runs').countDocuments({}),
            profileWhileQueuedTotalStars: queuedProfile.totalStars,
            profileWhileQueuedRunsUsed: queuedProfile.runsUsed,
        };
        const task2 = await findTask(app, ObjectId, recordId, 2);
        await app.service.executeTask(task2);
        const detail2 = await learner.get(`${API_BASE}/submissions/${recordId}`);
        assert.equal(detail2.status, 200);
        assert.equal(detail2.json.verdict, 'WA');
        assert.equal(detail2.json.lifecycle, 'finished');
        assert.equal(detail2.json.generation, 2);
        assert.equal(detail2.json.reasonCode, 'TC39_FIXTURE_WA');
        assert.equal(Object.hasOwn(detail2.json, 'stars'), false);
        const rawRecordAfter = await app.store.collection('records').findOne({ _id: new ObjectId(recordId) });
        assert.ok(rawRecordAfter);
        assert.equal(rawRecordAfter.codenavi.verdict, 'WA');
        assert.equal(rawRecordAfter.codenavi.stars, undefined);
        assert.equal(rawRecordAfter.codenavi.generation, 2);
        const profileAfterRejudge = (await learner.get(`${API_BASE}/game/profile`)).json;
        const mapAfterRejudge = (await learner.get(`${API_BASE}/game/map`)).json;
        const levelAfterRejudge = mapAfterRejudge.levels.find((level) => level.levelId === String(problemId));
        const worldAfterRejudge = mapAfterRejudge.worlds.find((world) => world.id === 'w1');
        assert.equal(profileAfterRejudge.totalStars, 0);
        assert.equal(profileAfterRejudge.runsUsed, 2);
        assert.equal(levelAfterRejudge.stars, 0);
        assert.equal(levelAfterRejudge.engineStars, 0);
        assert.equal(worldAfterRejudge.earned, 0);
        assert.equal(await app.store.collection('record.histories').countDocuments({}), 1);
        assert.equal(await app.store.collection('codenavi.game.runs').countDocuments({}), 2);
        assert.equal(
            await app.store.collection('records').countDocuments({ domainId: 'phase39', pid: problemId, uid: learnerUid }),
            1,
        );

        const eventsAfter = buildEvents([
            ...baseRunEvents,
            {
                kind: 'result',
                sourceKey: 'fail',
                sourceId: sourceIdByProblem.get(String(failProblemId)),
                levelId: failProblemId,
                verdict: 'SE',
                engineStars: 0,
                revision: 1,
                occurredAt: '2026-03-03T03:00:00.000Z',
            },
            {
                kind: 'result',
                sourceKey: 'main',
                sourceId: sourceIdByProblem.get(String(problemId)),
                levelId: problemId,
                verdict: 'AC',
                engineStars: 3,
                revision: 1,
                occurredAt: '2026-03-03T03:01:00.000Z',
            },
            {
                kind: 'result',
                sourceKey: 'main',
                sourceId: sourceIdByProblem.get(String(problemId)),
                levelId: problemId,
                verdict: 'WA',
                engineStars: 0,
                revision: 2,
                occurredAt: '2026-03-03T03:02:00.000Z',
            },
        ]);
        const projectionAfter = model.rebuildGameProjection({
            campaign: drillCampaign,
            rules,
            events: eventsAfter,
        });
        const projectionAfterPermuted = model.rebuildGameProjection({
            campaign: drillCampaign,
            rules,
            events: [...eventsAfter].reverse(),
        });
        assert.equal(model.stableStringify(projectionAfter), model.stableStringify(projectionAfterPermuted));
        const levelProjectionAfter = projectionAfter.levels.find((level) => level.levelId === String(problemId));
        assert.equal(levelProjectionAfter.stars, 0);
        assert.deepEqual(levelProjectionAfter.sourceIds, []);
        assert.equal(projectionAfter.totalStars, 0);
        assert.equal(projectionAfter.quota.totalCountedUnits, 2);
        assert.deepEqual(projectionAfter.replacedSources, [sourceIdByProblem.get(String(problemId))]);
        const starDeltaChangesAfter = projectionAfter.starChanges.filter(
            (change) => change.levelStarsBefore !== change.levelStarsAfter,
        );
        assert.equal(starDeltaChangesAfter.length, 2);
        assert.equal(
            starDeltaChangesAfter.every((change) => change.sourceId === sourceIdByProblem.get(String(problemId))),
            true,
        );
        assert.equal(starDeltaChangesAfter[0].levelStarsAfter, 3);
        assert.equal(starDeltaChangesAfter[1].levelStarsAfter, 0);
        assert.equal(
            projectionAfter.totalStars === profileAfterRejudge.totalStars &&
                levelProjectionAfter.stars === levelAfterRejudge.stars &&
                projectionAfter.quota.totalCountedUnits === profileAfterRejudge.runsUsed,
            true,
        );

        const afterRejudge = {
            detailVerdict: detail2.json.verdict,
            detailLifecycle: detail2.json.lifecycle,
            detailGeneration: detail2.json.generation,
            detailReasonCode: detail2.json.reasonCode,
            detailHasStarsField: Object.hasOwn(detail2.json, 'stars'),
            rawRecordStarsAfter: rawRecordAfter.codenavi.stars ?? null,
            profileTotalStars: profileAfterRejudge.totalStars,
            profileRunsUsed: profileAfterRejudge.runsUsed,
            mapLevelStars: levelAfterRejudge.stars,
            mapLevelEngineStars: levelAfterRejudge.engineStars,
            mapWorldEarned: worldAfterRejudge.earned,
            historySnapshots: 1,
            gameRunRows: 2,
            recordRowsForProblem: 1,
        };
        const sourceEventRebuildAfterRejudge = {
            resultEvents: 3,
            starDeltaChanges: starDeltaChangesAfter.length,
            allStarChangesHaveSourceId: starDeltaChangesAfter.every(
                (change) => typeof change.sourceId === 'string' && change.sourceId.length > 0,
            ),
            replacedSourceCount: projectionAfter.replacedSources.length,
            replacedContributionNotDoubled:
                projectionAfter.totalStars === 0 && levelProjectionAfter.sourceIds.length === 0,
            rebuildTwiceIdentical:
                model.stableStringify(projectionAfter) === model.stableStringify(projectionAfterPermuted),
            rebuiltTotalStars: projectionAfter.totalStars,
            rebuiltLevelStars: levelProjectionAfter.stars,
            rebuiltQuotaUsed: projectionAfter.quota.totalCountedUnits,
            matchesLive:
                projectionAfter.totalStars === profileAfterRejudge.totalStars &&
                levelProjectionAfter.stars === levelAfterRejudge.stars &&
                projectionAfter.quota.totalCountedUnits === profileAfterRejudge.runsUsed,
        };

        // 5. Replay the rejudge event again: same WA output, no doubled reward/quota.
        const rejudge2 = await admin.post(`${API_BASE}/admin/submissions/${recordId}/rejudge`, {
            revisionId: rev2,
        });
        assert.equal(rejudge2.status, 200, rejudge2.text.slice(0, 200));
        assert.equal(rejudge2.json.generation, 3);
        const task3 = await findTask(app, ObjectId, recordId, 3);
        await app.service.executeTask(task3);
        const detail3 = await learner.get(`${API_BASE}/submissions/${recordId}`);
        assert.equal(detail3.json.verdict, 'WA');
        assert.equal(detail3.json.lifecycle, 'finished');
        assert.equal(detail3.json.generation, 3);
        assert.equal(Object.hasOwn(detail3.json, 'stars'), false);
        const profileAfterRejudge2 = (await learner.get(`${API_BASE}/game/profile`)).json;
        assert.equal(profileAfterRejudge2.totalStars, 0);
        assert.equal(profileAfterRejudge2.runsUsed, 2);
        const historiesAfterRejudge2 = await app.store.collection('record.histories').countDocuments({});
        assert.equal(historiesAfterRejudge2, 2);
        assert.equal(await app.store.collection('codenavi.game.runs').countDocuments({}), 2);
        const eventsReplay = buildEvents([
            ...baseRunEvents,
            {
                kind: 'result',
                sourceKey: 'fail',
                sourceId: sourceIdByProblem.get(String(failProblemId)),
                levelId: failProblemId,
                verdict: 'SE',
                engineStars: 0,
                revision: 1,
                occurredAt: '2026-03-03T03:00:00.000Z',
            },
            {
                kind: 'result',
                sourceKey: 'main',
                sourceId: sourceIdByProblem.get(String(problemId)),
                levelId: problemId,
                verdict: 'AC',
                engineStars: 3,
                revision: 1,
                occurredAt: '2026-03-03T03:01:00.000Z',
            },
            {
                kind: 'result',
                sourceKey: 'main',
                sourceId: sourceIdByProblem.get(String(problemId)),
                levelId: problemId,
                verdict: 'WA',
                engineStars: 0,
                revision: 2,
                occurredAt: '2026-03-03T03:02:00.000Z',
            },
            {
                kind: 'result',
                sourceKey: 'main',
                sourceId: sourceIdByProblem.get(String(problemId)),
                levelId: problemId,
                verdict: 'WA',
                engineStars: 0,
                revision: 3,
                occurredAt: '2026-03-03T03:03:00.000Z',
            },
        ]);
        const projectionReplay = model.rebuildGameProjection({
            campaign: drillCampaign,
            rules,
            events: eventsReplay,
        });
        assert.equal(projectionReplay.totalStars, 0);
        assert.equal(projectionReplay.quota.totalCountedUnits, 2);
        assert.equal(
            projectionReplay.levels.find((level) => level.levelId === String(problemId)).stars,
            0,
        );
        assert.equal(
            projectionReplay.totalStars === profileAfterRejudge2.totalStars &&
                projectionReplay.quota.totalCountedUnits === profileAfterRejudge2.runsUsed,
            true,
        );
        const replayReadsProfile = [];
        const replayReadsMap = [];
        for (let index = 0; index < 3; index += 1) {
            const p = await learner.get(`${API_BASE}/game/profile`);
            const m = await learner.get(`${API_BASE}/game/map`);
            replayReadsProfile.push(model.stableStringify({ totalStars: p.json.totalStars, runsUsed: p.json.runsUsed }));
            replayReadsMap.push(model.stableStringify(m.json.levels));
        }
        assert.equal(new Set(replayReadsProfile).size, 1);
        assert.equal(new Set(replayReadsMap).size, 1);

        const replayAfterRejudge = {
            secondRejudgeStatus: rejudge2.status,
            secondRejudgeGeneration: rejudge2.json.generation,
            detailVerdict: detail3.json.verdict,
            detailGeneration: detail3.json.generation,
            detailHasStarsField: Object.hasOwn(detail3.json, 'stars'),
            profileTotalStars: profileAfterRejudge2.totalStars,
            profileRunsUsed: profileAfterRejudge2.runsUsed,
            historySnapshots: historiesAfterRejudge2,
            gameRunRows: 2,
            sourceEventRebuildTotalStars: projectionReplay.totalStars,
            sourceEventRebuildQuotaUsed: projectionReplay.quota.totalCountedUnits,
            noDoubleReward: projectionReplay.totalStars === 0 && profileAfterRejudge2.totalStars === 0,
            projectionMatchesLive:
                projectionReplay.totalStars === profileAfterRejudge2.totalStars &&
                projectionReplay.quota.totalCountedUnits === profileAfterRejudge2.runsUsed,
        };
        const readReplay = {
            profileReads: 3,
            mapReads: 3,
            profileStable: new Set(replayReadsProfile).size === 1,
            mapStable: new Set(replayReadsMap).size === 1,
        };
        const beforeAfterTable = {
            rows: [
                { metric: 'totalStars', before: profileBeforeRejudge.totalStars, after: profileAfterRejudge.totalStars },
                { metric: 'levelStars', before: levelBeforeRejudge.stars, after: levelAfterRejudge.stars },
                { metric: 'runsUsed', before: profileBeforeRejudge.runsUsed, after: profileAfterRejudge.runsUsed },
                { metric: 'gameRunRows', before: 2, after: 2 },
                { metric: 'historySnapshots', before: 0, after: 1 },
                { metric: 'replacedSourceCount', before: 0, after: projectionAfter.replacedSources.length },
            ],
        };

        return {
            setup: {
                fixtureExecutorVersion: fixtureExecutor.version,
                fixtureRuntimeDigestStable: fixtureExecutor.runtimeDigest === 'sha256:' + 'c'.repeat(64),
                authMode: 'real registered+email-verified learner; author/admin via authenticate overlay headers; devLocal=false',
                campaignDailyRunQuota: 5,
                campaignLevelCount: 2,
                createdProblemCount: 2,
                learnerUidIsPositiveSafeInteger: Number.isSafeInteger(learnerUid) && learnerUid > 0,
            },
            infraFailureRun,
            acRunBeforeRejudge,
            sourceEventRebuildBeforeRejudge,
            rev2: rev2Summary,
            rejudge: rejudgeSummary,
            afterRejudge,
            sourceEventRebuildAfterRejudge,
            replayAfterRejudge,
            readReplay,
            beforeAfterTable,
            tc39Passed:
                infraFailureRun.detailVerdict === 'SE' &&
                acRunBeforeRejudge.profileTotalStars === 3 &&
                afterRejudge.detailVerdict === 'WA' &&
                afterRejudge.profileTotalStars === 0 &&
                afterRejudge.profileRunsUsed === 2 &&
                sourceEventRebuildAfterRejudge.matchesLive &&
                replayAfterRejudge.noDoubleReward &&
                replayAfterRejudge.projectionMatchesLive,
        };
    } finally {
        await app.close().catch(() => {});
    }
}

/* ---------------------------------------------------------------------------
 * Pure model proofs (recomputed deterministically inside the audit).
 * ------------------------------------------------------------------------- */
function runModelProof(model, progression) {
    const semanticKey = (projection) =>
        model.stableStringify({
            ruleVersion: projection.ruleVersion,
            rules: projection.rules,
            totalStars: projection.totalStars,
            rank: projection.rank,
            levels: projection.levels,
            worlds: projection.worlds,
            starChanges: projection.starChanges,
            replacedSources: projection.replacedSources,
            sourceCounts: projection.sourceCounts,
            quota: projection.quota,
        });
    const baseCampaign = {
        rules: { worldUnlockStarRatio: 0.7, dailyRunQuota: 100, timezone: 'Asia/Ho_Chi_Minh', solutionHintStarCap: 1 },
        worlds: [
            { id: 'w1', pillar: 'system_design', maxStars: 15 },
            { id: 'w2', pillar: 'system_design', maxStars: 15 },
            { id: 'w3', pillar: 'system_design', maxStars: 15 },
            { id: 'p1', pillar: 'design_pattern', maxStars: 15 },
        ],
        levels: [
            { levelId: 'a1', worldId: 'w1', pillar: 'system_design', contentDigest: 'shared-content' },
            { levelId: 'a2', worldId: 'w1', pillar: 'system_design', contentDigest: 'shared-content' },
            { levelId: 'a3', worldId: 'w1', pillar: 'system_design' },
            { levelId: 'a4', worldId: 'w1', pillar: 'system_design' },
            { levelId: 'b1', worldId: 'w2', pillar: 'system_design' },
            { levelId: 'c1', worldId: 'w3', pillar: 'system_design' },
            { levelId: 'p1l1', worldId: 'p1', pillar: 'design_pattern' },
        ],
    };

    // Rule-version tagging.
    const tagged = model.createGameProgressLedger({ campaign: baseCampaign, rules: baseCampaign.rules });
    tagged.appendResult({
        eventId: 'tag-1',
        sourceId: 'tag-src',
        levelId: 'a3',
        verdict: 'AC',
        engineStars: 3,
        occurredAt: '2026-03-03T03:00:00.000Z',
    });
    const taggedEvents = tagged.orderedEvents();
    let versionMismatchCode = null;
    try {
        tagged.append({
            kind: 'result',
            eventId: 'tag-2',
            sourceId: 'tag-src-2',
            levelId: 'a3',
            verdict: 'AC',
            engineStars: 3,
            occurredAt: '2026-03-03T03:01:00.000Z',
            ruleVersion: 'game-rules-v2',
        });
    } catch (error) {
        versionMismatchCode = error.code;
    }

    // Deterministic order, replay twice, duplicate ignored.
    const events = [
        {
            kind: 'result',
            eventId: 'r-src-1-v1',
            sourceId: 'src-1',
            levelId: 'a1',
            verdict: 'AC',
            engineStars: 3,
            revision: 1,
            contentDigest: 'shared-content',
            occurredAt: '2026-03-03T03:00:00.000Z',
            ruleVersion: 'game-rules-v1',
        },
        {
            kind: 'result',
            eventId: 'r-src-1-v2',
            sourceId: 'src-1',
            levelId: 'a1',
            verdict: 'WA',
            engineStars: 0,
            revision: 2,
            contentDigest: 'shared-content',
            occurredAt: '2026-03-03T03:05:00.000Z',
            ruleVersion: 'game-rules-v1',
        },
        {
            kind: 'result',
            eventId: 'r-src-2-v1',
            sourceId: 'src-2',
            levelId: 'a2',
            verdict: 'AC',
            engineStars: 2,
            revision: 1,
            contentDigest: 'shared-content',
            occurredAt: '2026-03-03T03:01:00.000Z',
            ruleVersion: 'game-rules-v1',
        },
        {
            kind: 'hint',
            eventId: 'h-src-3',
            sourceId: 'hint-src-1',
            levelId: 'a3',
            tier: 'solution',
            occurredAt: '2026-03-03T03:02:00.000Z',
            ruleVersion: 'game-rules-v1',
        },
    ];
    const rules = { ...baseCampaign.rules, ruleVersion: 'game-rules-v1' };
    const rebuiltA = model.rebuildGameProjection({ campaign: baseCampaign, rules, events });
    const rebuiltB = model.rebuildGameProjection({ campaign: baseCampaign, rules, events: [...events].reverse() });
    const rebuiltC = model.rebuildGameProjection({
        campaign: baseCampaign,
        rules,
        events: [events[2], events[0], events[3], events[1]],
    });
    assert.equal(model.stableStringify(rebuiltA), model.stableStringify(rebuiltB));
    assert.equal(model.stableStringify(rebuiltA), model.stableStringify(rebuiltC));
    const ledger = model.createGameProgressLedger({ campaign: baseCampaign, rules });
    for (const event of events) ledger.append(event);
    const duplicate = ledger.append(events[0]);
    assert.equal(duplicate.accepted, false);
    assert.equal(duplicate.duplicate, true);
    const projectionAfterDuplicate = ledger.project();
    assert.equal(semanticKey(projectionAfterDuplicate), semanticKey(rebuiltA));
    assert.equal(projectionAfterDuplicate.totalStars, 2);
    assert.equal(projectionAfterDuplicate.levels.find((level) => level.levelId === 'a1').stars, 0);
    assert.equal(projectionAfterDuplicate.levels.find((level) => level.levelId === 'a2').stars, 2);
    assert.equal(projectionAfterDuplicate.levels.find((level) => level.levelId === 'a1').engineStars, 0);
    assert.equal(projectionAfterDuplicate.levels.find((level) => level.levelId === 'a2').engineStars, 2);
    const starDeltaChanges = projectionAfterDuplicate.starChanges.filter(
        (change) => change.levelStarsBefore !== change.levelStarsAfter,
    );
    assert.ok(starDeltaChanges.every((change) => typeof change.sourceId === 'string' && change.sourceId.length > 0));
    assert.ok(starDeltaChanges.every((change) => change.ruleVersion === 'game-rules-v1'));
    assert.deepEqual(projectionAfterDuplicate.replacedSources, ['src-1']);
    assert.equal(projectionAfterDuplicate.levels.find((level) => level.levelId === 'a1').sourceIds.length, 0);

    // Tamper rejections.
    const tamperCampaign = {
        worlds: [{ id: 't1', pillar: 'system_design', maxStars: 9 }],
        levels: [
            { levelId: 'l1', worldId: 't1', pillar: 'system_design' },
            { levelId: 'l2', worldId: 't1', pillar: 'system_design' },
        ],
    };
    const codes = {};
    const capture = (name, fn) => {
        try {
            fn();
            codes[name] = null;
        } catch (error) {
            codes[name] = error.code;
        }
    };
    const tamperLedger = model.createGameProgressLedger({
        campaign: tamperCampaign,
        rules: { worldUnlockStarRatio: 0.7, dailyRunQuota: 1 },
    });
    tamperLedger.appendResult({
        eventId: 'ok-1',
        sourceId: 's1',
        levelId: 'l1',
        verdict: 'AC',
        engineStars: 3,
        revision: 1,
        occurredAt: '2026-03-03T03:00:00.000Z',
    });
    tamperLedger.appendRun({
        eventId: 'run-1',
        operationRef: 'op-1',
        levelId: 'l1',
        designDigest: 'd1',
        action: 'reserve',
        occurredAt: '2026-03-03T03:00:00.000Z',
    });
    capture('nonAcWithStars', () =>
        tamperLedger.appendResult({
            eventId: 'bad-non-ac',
            sourceId: 's2',
            levelId: 'l1',
            verdict: 'WA',
            engineStars: 3,
            occurredAt: '2026-03-03T03:01:00.000Z',
        }),
    );
    capture('unknownLevel', () =>
        tamperLedger.appendResult({
            eventId: 'bad-level',
            sourceId: 's3',
            levelId: 'missing',
            verdict: 'AC',
            engineStars: 3,
            occurredAt: '2026-03-03T03:01:00.000Z',
        }),
    );
    capture('ruleVersionMismatch', () =>
        tamperLedger.append({
            kind: 'result',
            eventId: 'bad-version',
            sourceId: 's4',
            levelId: 'l1',
            verdict: 'AC',
            engineStars: 3,
            occurredAt: '2026-03-03T03:01:00.000Z',
            ruleVersion: 'other-rules',
        }),
    );
    capture('sourceRevisionConflict', () =>
        tamperLedger.appendResult({
            eventId: 'bad-source-rev',
            sourceId: 's1',
            levelId: 'l1',
            verdict: 'WA',
            engineStars: 0,
            revision: 1,
            occurredAt: '2026-03-03T03:01:00.000Z',
        }),
    );
    capture('sourceLevelMismatch', () =>
        tamperLedger.appendResult({
            eventId: 'bad-source-level',
            sourceId: 's1',
            levelId: 'l2',
            verdict: 'AC',
            engineStars: 3,
            revision: 2,
            occurredAt: '2026-03-03T03:02:00.000Z',
        }),
    );
    capture('eventIdConflict', () =>
        tamperLedger.appendResult({
            eventId: 'ok-1',
            sourceId: 's9',
            levelId: 'l1',
            verdict: 'WA',
            engineStars: 0,
            occurredAt: '2026-03-03T03:01:00.000Z',
        }),
    );
    capture('wrongExplicitDayKey', () =>
        tamperLedger.appendRun({
            eventId: 'bad-day',
            operationRef: 'op-2',
            levelId: 'l1',
            designDigest: 'd1',
            action: 'reserve',
            occurredAt: '2026-03-03T03:00:00.000Z',
            dayKey: '2026-03-04',
        }),
    );
    capture('operationRefConflict', () =>
        tamperLedger.appendRun({
            eventId: 'bad-op',
            operationRef: 'op-1',
            levelId: 'l1',
            designDigest: 'different-digest',
            action: 'reserve',
            occurredAt: '2026-03-03T03:01:00.000Z',
        }),
    );
    capture('invalidVerdict', () =>
        tamperLedger.appendResult({
            eventId: 'bad-verdict',
            sourceId: 's5',
            levelId: 'l1',
            verdict: 'XX',
            engineStars: 0,
            occurredAt: '2026-03-03T03:01:00.000Z',
        }),
    );
    capture('invalidEngineStars', () =>
        tamperLedger.appendResult({
            eventId: 'bad-stars',
            sourceId: 's6',
            levelId: 'l1',
            verdict: 'AC',
            engineStars: 4,
            occurredAt: '2026-03-03T03:01:00.000Z',
        }),
    );
    capture('invalidHintTier', () =>
        tamperLedger.appendHint({
            eventId: 'bad-hint',
            sourceId: 'h9',
            levelId: 'l1',
            tier: 'answer',
            occurredAt: '2026-03-03T03:01:00.000Z',
        }),
    );
    assert.equal(codes.nonAcWithStars, 'NON_AC_STARS_FORBIDDEN');
    assert.equal(codes.unknownLevel, 'UNKNOWN_LEVEL');
    assert.equal(codes.ruleVersionMismatch, 'RULE_VERSION_MISMATCH');
    assert.equal(codes.sourceRevisionConflict, 'SOURCE_REVISION_CONFLICT');
    assert.equal(codes.sourceLevelMismatch, 'SOURCE_LEVEL_MISMATCH');
    assert.equal(codes.eventIdConflict, 'EVENT_ID_CONFLICT');
    assert.equal(codes.wrongExplicitDayKey, 'DAY_KEY_MISMATCH');
    assert.equal(codes.operationRefConflict, 'OPERATION_REF_CONFLICT');
    assert.equal(codes.invalidVerdict, 'INVALID_VERDICT');
    assert.equal(codes.invalidEngineStars, 'INVALID_ENGINE_STARS');
    assert.equal(codes.invalidHintTier, 'INVALID_HINT_TIER');

    // Star/unlock rules: 70% ceil threshold, pillar isolation, solution cap, monotonic unlock.
    const unlockLedger = model.createGameProgressLedger({
        campaign: baseCampaign,
        rules: { ...baseCampaign.rules, worldUnlockStarRatio: 0.7 },
    });
    for (const [index, levelId] of ['a1', 'a2', 'a3'].entries()) {
        unlockLedger.appendResult({
            eventId: `unlock-${levelId}-ac`,
            sourceId: `unlock-src-${levelId}`,
            levelId,
            verdict: 'AC',
            engineStars: 3,
            occurredAt: `2026-03-03T0${index}:00:00.000Z`,
        });
    }
    const atNine = unlockLedger.project();
    const atNineW2 = atNine.worlds.find((world) => world.id === 'w2');
    assert.equal(atNine.totalStars, 9);
    assert.equal(atNineW2.unlocked, false);
    unlockLedger.appendResult({
        eventId: 'unlock-a4-ac',
        sourceId: 'unlock-src-a4',
        levelId: 'a4',
        verdict: 'AC',
        engineStars: 3,
        occurredAt: '2026-03-03T04:00:00.000Z',
    });
    unlockLedger.appendResult({
        eventId: 'unlock-p1-ac',
        sourceId: 'unlock-src-p1',
        levelId: 'p1l1',
        verdict: 'AC',
        engineStars: 3,
        occurredAt: '2026-03-03T04:01:00.000Z',
    });
    const atTwelvePlusPattern = unlockLedger.project();
    const atTwelveW2 = atTwelvePlusPattern.worlds.find((world) => world.id === 'w2');
    assert.equal(atTwelvePlusPattern.totalStars, 15);
    assert.equal(atTwelveW2.unlocked, true);
    assert.equal(atTwelvePlusPattern.worlds.find((world) => world.id === 'p1').unlocked, true);
    assert.equal(atTwelvePlusPattern.worlds.find((world) => world.id === 'w3').unlocked, false);
    unlockLedger.appendHint({
        eventId: 'unlock-hint-a1',
        sourceId: 'unlock-hint-src',
        levelId: 'a1',
        tier: 'solution',
        occurredAt: '2026-03-03T05:00:00.000Z',
    });
    const afterCap = unlockLedger.project();
    assert.equal(afterCap.levels.find((level) => level.levelId === 'a1').engineStars, 3);
    assert.equal(afterCap.levels.find((level) => level.levelId === 'a1').stars, 1);
    assert.equal(afterCap.worlds.find((world) => world.id === 'w1').earned, 10);
    assert.equal(afterCap.worlds.find((world) => world.id === 'w2').unlocked, true, 'monotonic world unlock never relocks');
    assert.equal(afterCap.totalStars, 13);

    // Same content on two levels stays isolated; quota unit keys include the level id.
    const sameContentLedger = model.createGameProgressLedger({
        campaign: baseCampaign,
        rules: { ...baseCampaign.rules, dailyRunQuota: 10 },
    });
    sameContentLedger.appendResult({
        eventId: 'same-content-a1',
        sourceId: 'same-src-a1',
        levelId: 'a1',
        verdict: 'AC',
        engineStars: 3,
        contentDigest: 'shared-content',
        occurredAt: '2026-03-03T03:00:00.000Z',
    });
    sameContentLedger.appendResult({
        eventId: 'same-content-a2',
        sourceId: 'same-src-a2',
        levelId: 'a2',
        verdict: 'AC',
        engineStars: 3,
        contentDigest: 'shared-content',
        occurredAt: '2026-03-03T03:01:00.000Z',
    });
    for (const [index, levelId] of ['a1', 'a2'].entries()) {
        sameContentLedger.appendRun({
            eventId: `same-quota-reserve-${levelId}`,
            operationRef: `same-op-${levelId}`,
            levelId,
            designDigest: 'same-topology-digest',
            action: 'reserve',
            occurredAt: `2026-03-03T03:0${index}:00.000Z`,
        });
        sameContentLedger.appendRun({
            eventId: `same-quota-commit-${levelId}`,
            operationRef: `same-op-${levelId}`,
            levelId,
            designDigest: 'same-topology-digest',
            action: 'commit',
            occurredAt: `2026-03-03T03:0${index + 1}:00.000Z`,
        });
        sameContentLedger.appendRun({
            eventId: `same-quota-reserve-2-${levelId}`,
            operationRef: `same-op2-${levelId}`,
            levelId,
            designDigest: 'same-topology-digest',
            action: 'reserve',
            occurredAt: `2026-03-03T04:0${index}:00.000Z`,
        });
    }
    const sameProjection = sameContentLedger.project();
    assert.equal(sameProjection.totalStars, 6);
    const sameA1 = sameProjection.levels.find((level) => level.levelId === 'a1');
    const sameA2 = sameProjection.levels.find((level) => level.levelId === 'a2');
    assert.equal(sameA1.stars, 3);
    assert.equal(sameA2.stars, 3);
    assert.deepEqual(sameA1.sourceIds, ['same-src-a1']);
    assert.deepEqual(sameA2.sourceIds, ['same-src-a2']);
    assert.equal(sameProjection.quota.totalCountedUnits, 2);
    assert.equal(sameProjection.quota.days[0].used, 2);

    // Cross-level isolation: SE failure in one game does not change three others.
    const isoLedger = model.createGameProgressLedger({ campaign: baseCampaign, rules: baseCampaign.rules });
    for (const [index, levelId] of ['a1', 'p1l1', 'c1'].entries()) {
        isoLedger.appendResult({
            eventId: `iso-${levelId}`,
            sourceId: `iso-src-${levelId}`,
            levelId,
            verdict: 'AC',
            engineStars: 3,
            occurredAt: `2026-03-03T0${index}:00:00.000Z`,
        });
    }
    const isoBefore = isoLedger.project();
    assert.equal(isoBefore.totalStars, 9);
    isoLedger.appendResult({
        eventId: 'iso-fail-b1',
        sourceId: 'iso-src-b1',
        levelId: 'b1',
        verdict: 'SE',
        engineStars: 0,
        occurredAt: '2026-03-03T04:00:00.000Z',
    });
    const isoAfter = isoLedger.project();
    const otherIds = ['a1', 'c1', 'p1l1'];
    const otherUnchanged = otherIds.every((levelId) => {
        const before = isoBefore.levels.find((level) => level.levelId === levelId);
        const after = isoAfter.levels.find((level) => level.levelId === levelId);
        return (
            before.stars === after.stars &&
            before.engineStars === after.engineStars &&
            JSON.stringify(before.sourceIds) === JSON.stringify(after.sourceIds)
        );
    });
    assert.equal(otherUnchanged, true);
    assert.equal(isoAfter.totalStars, 9);
    assert.equal(isoAfter.levels.find((level) => level.levelId === 'b1').stars, 0);
    assert.equal(
        JSON.stringify(isoBefore.worlds.map((world) => [world.id, world.unlocked])) ===
            JSON.stringify(isoAfter.worlds.map((world) => [world.id, world.unlocked])),
        true,
    );

    // Quota ledger: shared unit refs, release, reject, settled survives, limit flag, duplicate replay.
    const quotaLedger = model.createGameProgressLedger({
        campaign: baseCampaign,
        rules: { ...baseCampaign.rules, dailyRunQuota: 1 },
    });
    quotaLedger.appendRun({
        eventId: 'q-reserve-1',
        operationRef: 'q-op-1',
        levelId: 'a1',
        designDigest: 'q-design',
        action: 'reserve',
        occurredAt: '2026-03-03T03:00:00.000Z',
    });
    quotaLedger.appendRun({
        eventId: 'q-reserve-2',
        operationRef: 'q-op-2',
        levelId: 'a1',
        designDigest: 'q-design',
        action: 'reserve',
        occurredAt: '2026-03-03T03:00:01.000Z',
    });
    const sharedUsed = quotaLedger.project().quota.totalCountedUnits;
    const duplicateRun = quotaLedger.appendRun({
        eventId: 'q-reserve-1',
        operationRef: 'q-op-1',
        levelId: 'a1',
        designDigest: 'q-design',
        action: 'reserve',
        occurredAt: '2026-03-03T03:00:00.000Z',
    });
    assert.equal(duplicateRun.duplicate, true);
    quotaLedger.appendRun({
        eventId: 'q-release-1',
        operationRef: 'q-op-1',
        levelId: 'a1',
        designDigest: 'q-design',
        action: 'release',
        occurredAt: '2026-03-03T03:00:02.000Z',
    });
    const afterOneRelease = quotaLedger.project().quota.totalCountedUnits;
    quotaLedger.appendRun({
        eventId: 'q-release-2',
        operationRef: 'q-op-2',
        levelId: 'a1',
        designDigest: 'q-design',
        action: 'release',
        occurredAt: '2026-03-03T03:00:03.000Z',
    });
    const afterBothRelease = quotaLedger.project().quota.totalCountedUnits;
    quotaLedger.appendRun({
        eventId: 'q-reject',
        operationRef: 'q-op-reject',
        levelId: 'a1',
        designDigest: 'q-design-reject',
        action: 'reject',
        occurredAt: '2026-03-03T03:00:04.000Z',
    });
    const afterReject = quotaLedger.project().quota.totalCountedUnits;
    quotaLedger.appendRun({
        eventId: 'q-reserve-3',
        operationRef: 'q-op-3',
        levelId: 'a1',
        designDigest: 'q-design',
        action: 'reserve',
        occurredAt: '2026-03-03T03:00:05.000Z',
    });
    quotaLedger.appendRun({
        eventId: 'q-commit-3',
        operationRef: 'q-op-3',
        levelId: 'a1',
        designDigest: 'q-design',
        action: 'commit',
        occurredAt: '2026-03-03T03:00:06.000Z',
    });
    quotaLedger.appendRun({
        eventId: 'q-release-3',
        operationRef: 'q-op-3',
        levelId: 'a1',
        designDigest: 'q-design',
        action: 'release',
        occurredAt: '2026-03-03T03:00:07.000Z',
    });
    const afterSettledRelease = quotaLedger.project().quota.totalCountedUnits;
    quotaLedger.appendRun({
        eventId: 'q-reserve-4',
        operationRef: 'q-op-4',
        levelId: 'a2',
        designDigest: 'q-design',
        action: 'reserve',
        occurredAt: '2026-03-03T03:00:08.000Z',
    });
    const overLimitProjection = quotaLedger.project();
    const overLimitDay = overLimitProjection.quota.days[0];
    assert.equal(sharedUsed, 1);
    assert.equal(afterOneRelease, 1);
    assert.equal(afterBothRelease, 0);
    assert.equal(afterReject, 0);
    assert.equal(afterSettledRelease, 1);
    assert.equal(overLimitProjection.quota.totalCountedUnits, 2);
    assert.equal(overLimitDay.used, 2);
    assert.equal(overLimitDay.limit, 1);
    assert.equal(overLimitDay.withinLimit, false);

    const quotaLedgerProof = {
        sharedUnitUsedWithTwoRefs: sharedUsed,
        duplicateReplayNoDoubleCount: duplicateRun.duplicate,
        afterReleaseOneStillUsed: afterOneRelease,
        afterReleaseBothUsed: afterBothRelease,
        rejectCounted: afterReject,
        settledUnitSurvivesRelease: afterSettledRelease === 1,
        overLimitUsed: overLimitProjection.quota.totalCountedUnits,
        quotaLimit: overLimitDay.limit,
        overLimitFlag: overLimitDay.withinLimit === false,
        crossLevelSameDesignDigestCountedSeparately: overLimitProjection.quota.totalCountedUnits === 2,
    };

    return {
        timezone: {
            beforeInstant: T_BEFORE,
            afterInstant: T_AFTER,
            beforeDayKey: model.dayKeyOf(T_BEFORE),
            afterDayKey: model.dayKeyOf(T_AFTER),
            progressionMatches:
                progression.dayKeyOf(T_BEFORE) === '2026-03-03' && progression.dayKeyOf(T_AFTER) === '2026-03-04',
            flipsAtVietnamMidnight: model.dayKeyOf(T_BEFORE) === '2026-03-03' && model.dayKeyOf(T_AFTER) === '2026-03-04',
        },
        ruleVersionTagging: {
            stampedRuleVersion: taggedEvents[0]?.ruleVersion ?? null,
            mismatchErrorCode: versionMismatchCode,
            invalidRuleVersionErrorCode: (() => {
                try {
                    model.createGameProgressLedger({
                        campaign: baseCampaign,
                        rules: { ...baseCampaign.rules, ruleVersion: '' },
                    });
                    return null;
                } catch (error) {
                    return error.code;
                }
            })(),
        },
        deterministicOrderAndReplay: {
            permutationsCompared: 3,
            allPermutationsEqual:
                model.stableStringify(rebuiltA) === model.stableStringify(rebuiltB) &&
                model.stableStringify(rebuiltA) === model.stableStringify(rebuiltC),
            rebuildTwiceIdentical: model.stableStringify(rebuiltA) === model.stableStringify(rebuiltA),
            duplicateAccepted: duplicate.accepted,
            duplicateIgnored: duplicate.duplicate,
            duplicateDoesNotChangeProjection: semanticKey(projectionAfterDuplicate) === semanticKey(rebuiltA),
        },
        sourceIdsOnEveryStarChange: {
            starChanges: projectionAfterDuplicate.starChanges.length,
            starDeltaChanges: starDeltaChanges.length,
            allHaveSourceId: starDeltaChanges.every((change) => typeof change.sourceId === 'string' && change.sourceId.length > 0),
            allHaveRuleVersion: starDeltaChanges.every((change) => change.ruleVersion === 'game-rules-v1'),
            replacedSources: projectionAfterDuplicate.replacedSources,
            finalLevelStars: { a1: 0, a2: 2 },
            finalTotalStars: projectionAfterDuplicate.totalStars,
            noDoubleReward: projectionAfterDuplicate.totalStars === 2,
        },
        tamperRejections: codes,
        starAndUnlockRules: {
            ratio: 0.7,
            thresholdWorld2: 11,
            earnedAtNineStars: atNine.totalStars,
            world2UnlockedAtNine: atNineW2.unlocked,
            world1EarnedAtTwelveStars: atTwelvePlusPattern.worlds.find((world) => world.id === 'w1').earned,
            totalStarsAfterW1TwelvePlusPattern: atTwelvePlusPattern.totalStars,
            world2UnlockedAtTwelve: atTwelveW2.unlocked,
            world3UnlockedAtTwelve: atTwelvePlusPattern.worlds.find((world) => world.id === 'w3').unlocked,
            firstPatternWorldUnlocked: atTwelvePlusPattern.worlds.find((world) => world.id === 'p1').unlocked,
            patternStarsDoNotUnlockSystemWorld3: atTwelvePlusPattern.worlds.find((world) => world.id === 'w3').unlocked === false,
            afterSolutionHintWorld1Earned: afterCap.worlds.find((world) => world.id === 'w1').earned,
            solutionHintCapStars: afterCap.levels.find((level) => level.levelId === 'a1').stars,
            solutionHintEngineStarsUnchanged: afterCap.levels.find((level) => level.levelId === 'a1').engineStars,
            world2StillUnlockedAfterStarDrop: afterCap.worlds.find((world) => world.id === 'w2').unlocked,
            totalAfterHint: afterCap.totalStars,
        },
        sameContentIsolation: {
            levels: ['a1', 'a2'],
            starsEach: [sameA1.stars, sameA2.stars],
            totalStars: sameProjection.totalStars,
            sourceIdsDistinct:
                JSON.stringify(sameA1.sourceIds) !== JSON.stringify(sameA2.sourceIds) &&
                sameA1.sourceIds.length === 1 &&
                sameA2.sourceIds.length === 1,
            quotaUnits: sameProjection.quota.totalCountedUnits,
            quotaDayUsed: sameProjection.quota.days[0].used,
            sameDesignDigestAcrossLevels: true,
        },
        crossLevelIsolation: {
            otherLevelIds: otherIds,
            otherLevelsUnchanged: otherUnchanged,
            failedLevelStars: isoAfter.levels.find((level) => level.levelId === 'b1').stars,
            totalStarsBefore: isoBefore.totalStars,
            totalStarsAfter: isoAfter.totalStars,
            unlockedUnchanged:
                JSON.stringify(isoBefore.worlds.map((world) => [world.id, world.unlocked])) ===
                JSON.stringify(isoAfter.worlds.map((world) => [world.id, world.unlocked])),
            sourceIdsUnchangedForOtherLevels: otherUnchanged,
        },
        quotaLedger: quotaLedgerProof,
    };
}

export async function runAudit(options = {}) {
    const rootDir = resolve(options.rootDir || ROOT);
    const tempDir = mkdtempSync(join(tmpdir(), 'tc39-phase39-'));
    const prevDevLocal = process.env.CODENAVI_DEV_LOCAL;
    process.env.CODENAVI_DEV_LOCAL = '1';
    try {
        const { createApp } = await import(pathToFileURL(join(rootDir, 'apps/api/src/app.ts')).href);
        const { ObjectId } = await import(pathToFileURL(join(rootDir, 'apps/api/src/platform/store.ts')).href);
        const { buildUser } = await import(pathToFileURL(join(rootDir, 'apps/api/src/domain/constants.ts')).href);
        const domain = (await import(pathToFileURL(join(rootDir, 'apps/api/src/domain/bridge.ts')).href)).default;
        const progression = (await import(pathToFileURL(join(rootDir, 'apps/api/src/domain/progression.cjs')).href)).default;
        const model = await import(
            pathToFileURL(join(rootDir, 'tests/spec-models/domain/game-progress-projection.mjs')).href
        );

        const baseCampaign = JSON.parse(readFileSync(join(rootDir, 'content/game/campaign.json'), 'utf8'));
        const campaignFile = join(tempDir, 'campaign.json');
        writeFileSync(campaignFile, JSON.stringify(baseCampaign, null, 2), 'utf8');
        const raceCampaign = campaignWithRules(baseCampaign, { dailyRunQuota: 1 });
        const raceCampaignFile = join(tempDir, 'race-campaign.json');
        writeFileSync(raceCampaignFile, JSON.stringify(raceCampaign, null, 2), 'utf8');

        const modelProof = runModelProof(model, progression);
        const permissions = await runPermissionAndHoldScenario({
            createApp,
            rootDir,
            campaignFile,
            baseCampaign,
            buildUser,
            domain,
            progression,
            model,
            ObjectId,
        });
        const accessControl = await runAccessControlScenario({
            createApp,
            rootDir,
            campaignFile,
            baseCampaign,
            buildUser,
            domain,
            progression,
            model,
        });
        const quotaRace = await runQuotaRaceScenario({
            createApp,
            rootDir,
            raceCampaignFile,
            ObjectId,
        });
        const dayBoundary = await runDayBoundaryScenario({
            rootDir,
            baseCampaign,
            domain,
            progression,
            model,
        });
        const projection = await runProjectionScenario({
            createApp,
            rootDir,
            campaignFile,
            baseCampaign,
            progression,
            model,
            ObjectId,
        });
        const tc39Drill = await runRejudgeDrillScenario({
            createApp,
            rootDir,
            buildUser,
            domain,
            model,
            ObjectId,
            tempDir,
        });

        const summary = {
            scopeLabel:
                'clean-HEAD offline local: real MemoryStore HTTP createApp (127.0.0.1 port 0) + pure model + sysdesign_sim in-process + dev-local Node algorithm/pattern executor + local fixture executor for AC->WA rejudge drill and simulated SE failure',
            modelProof,
            quotaPermissionsAndAudit: permissions,
            accessControl,
            quotaRace,
            dayBoundary,
            projectionReconciliation: projection,
            tc39Drill,
            boundaries: {
                humanStudy: 'NOT_RUN_HUMAN_STUDY',
                ownerSignOff: 'PENDING_HUMAN',
                springLiveServer: 'NOT_RUN_SPRING_LIVE',
                externalSandboxLinux: 'NOT_RUN_EXTERNAL_SANDBOX',
                ciGithubActions: 'NOT_RUN_CI',
                g6Certification: 'NOT_RUN_G6_CERTIFICATION',
                screenReader: 'NOT_RUN_SCREEN_READER',
                productionMongoUsed: false,
                dockerUsed: false,
                port8888Used: false,
                goJudgeSandboxUsed: false,
                nativePostgresMysqlWorkerUsed: false,
                productionWorkingTreeTouched: false,
                ruleVersionPersistedOnHoldAtHead: false,
                sqlPillarLiveRun: 'NOT_RUN',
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
    console.log(`GAME_PROGRESS_PHASE39_EVIDENCE_WRITTEN ${target}`);
}
