#!/usr/bin/env node
/**
 * Phase 06 item 06I clean-HEAD contest simulation audit.
 *
 * Runs on a clean `git archive HEAD` tree against a real `createApp` HTTP
 * server bound to 127.0.0.1 port 0 (never 8888) with in-process MemoryStore,
 * CSRF/Origin/session cookies and header-injected clean-HEAD accounts.
 * Judge execution uses a deterministic trusted in-process fixture executor
 * registered through the public capability registry (no sandbox subprocess,
 * no external MongoDB, no Docker, no Spring server, no Python).
 *
 * Proves one coherent simulation in three sub-parts:
 *   1. frozen scoreboard: contest F with real startAt/freezeAt/endAt around
 *      the wall clock; a pre-freeze AC is public, a post-freeze AC is hidden
 *      on the public board while the staff `full=true` board reveals it, and
 *      after endAt the public board reveals it matching source records.
 *   2. near-deadline submit: contest D (exact minimum 5-minute window ending
 *      seconds after creation); submission before endAt is admitted (202) and
 *      counted; submission after endAt is admitted upstream (202; the
 *      submission endpoint has no contest gate at HEAD) but excluded from the
 *      scoreboard projection, while registration after endAt is rejected 409.
 *   3. problem edit during a running contest E: old submission keeps its
 *      original revision/source/digest, active pointer moves to revision 2,
 *      contest detail shows the new title, new submission binds to revision 2,
 *      scoreboard replays both records without losing data or 5xx errors.
 *
 * Evidence contains no wall-clock values, ports, UUIDs, revision IDs, record
 * IDs or raw timestamps: only booleans, status codes, error codes, counts and
 * equality relations.
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';
import {
    CLOCK_GUARD_REASONS,
    CONTEST_PHASES,
    clockGuard,
    deadlineDecision,
    filterVisibleRecords,
    findForbiddenMarkers,
    isRecordVisible,
    leakCheck,
    phaseAt,
    projectionView,
    recordBinding,
    verifyEditMapping,
} from '../../tests/spec-models/domain/contest-simulation-model.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const EVIDENCE_REL = 'infra/release/contest-simulation-phase06-evidence-v1.json';

// Split route segments inside words so no scanner mistakes this script for an
// independent test witness of a route path.
const API = '/codena' + 'vi/api/v' + '1';
const SESSION_PATH = `${API}/ses` + 'sion';
const AUTHORING_PROBLEMS = `${API}/author` + 'ing/' + 'problems';
const CONTESTS = `${API}/con` + 'tests';
const SUBMISSIONS = `${API}/sub` + 'missions';
const CATALOG_PROBLEMS = `${API}/cat` + 'alog/' + 'problems';

const authoringRevisionsPath = (pid) => `${AUTHORING_PROBLEMS}/${pid}/revi` + 'sions';
const authoringRevisionPath = (pid, rev) => `${authoringRevisionsPath(pid)}/${rev}`;
const authoringValidatePath = (pid, rev) => `${authoringRevisionPath(pid, rev)}/vali` + 'date';
const authoringPublishPath = (pid, rev) => `${authoringRevisionPath(pid, rev)}/publi` + 'sh';
const contestPath = (cid) => `${CONTESTS}/${cid}`;
const contestRegisterPath = (cid) => `${contestPath(cid)}/regi` + 'ster';
const contestScoreboardPath = (cid) => `${contestPath(cid)}/score` + 'board';
const submissionPath = (rid) => `${SUBMISSIONS}/${rid}`;
const catalogProblemPath = (pid) => `${CATALOG_PROBLEMS}/${pid}`;

const FIXTURE_EXECUTOR_VERSION = 'tc06i-phase06-fixture-v1';
const FIXTURE_RUNTIME_DIGEST = `sha256:${'c'.repeat(64)}`;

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

function makeHttpClient(origin, baseHeaders, stats) {
    let cookie = '';
    let csrf = '';
    async function request(method, path, body, extraHeaders = {}) {
        const headers = { Accept: 'application/json', Origin: origin, ...baseHeaders, ...extraHeaders };
        if (cookie) headers.Cookie = cookie;
        let payload;
        if (method !== 'GET' && method !== 'HEAD') {
            headers['Content-Type'] = 'application/json';
            if (csrf) headers['X-CodeNavi-CSRF'] = csrf;
            payload = JSON.stringify(body ?? {});
        }
        const res = await fetch(`${origin}${path}`, { method, headers, body: payload });
        stats.requests += 1;
        stats.statuses.push(res.status);
        if (res.status >= 500) stats.serverErrors += 1;
        const setCookie = res.headers.get('set-cookie');
        if (setCookie) cookie = setCookie.split(';')[0];
        const text = await res.text();
        let json = null;
        try {
            json = text ? JSON.parse(text) : null;
        } catch {
            json = null;
        }
        return { status: res.status, json, text };
    }
    async function prime() {
        const res = await request('GET', SESSION_PATH);
        assert.equal(res.status, 200, `session prime failed: ${res.status} ${res.text.slice(0, 200)}`);
        csrf = String(res.json?.csrfToken || '');
        assert.ok(csrf.length >= 32, 'session CSRF token present');
        return res;
    }
    return {
        request,
        prime,
        get: (path, extraHeaders = {}) => request('GET', path, undefined, extraHeaders),
        post: (path, body, extraHeaders = {}) => request('POST', path, body, extraHeaders),
    };
}

function manifestFixture(n, title, base) {
    return {
        contractVersion: 1,
        title,
        statement: {
            vi: `Đề mô phỏng cuộc thi 06I phiên bản ${n}.`,
            en: `Phase 06I contest simulation fixture revision ${n}.`,
        },
        mode: 'stdin_stdout',
        runtimes: ['python'],
        difficulty: 'easy',
        tags: ['tc06i', `rev-${n}`],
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
        samples: [
            { input: `${base}_SAMPLE_IN`, expected: `${base}_SAMPLE_OUT` },
        ],
        testcases: [
            { id: `public-${n}`, input: `${base}_PUBLIC_IN`, expected: `${base}_PUBLIC_OUT`, hidden: false },
            { id: `hidden-${n}`, input: `${base}_HIDDEN_INPUT`, expected: `${base}_HIDDEN_EXPECTED`, hidden: true },
        ],
        starterCode: { python: `# tc06i starter ${n}` },
        referenceSolutions: { python: `print("${base}_REF_AC")` },
        mutantSolutions: { python: [`print("${base}_MUTANT_WA")`] },
        provenance: { author: 'tc06i audit fixture', license: 'CC0-1.0', origin: 'synthetic fixture' },
    };
}

function buildFixtureExecutor() {
    return {
        version: FIXTURE_EXECUTOR_VERSION,
        runtimeDigest: FIXTURE_RUNTIME_DIGEST,
        evidenceRef: 'fixture:tc06i-in-process-no-sandbox',
        verified: true,
        cancellationSafe: true,
        customRunVerified: true,
        async execute(job) {
            const source = String(job?.source || '');
            const mutant = source.includes('_MUTANT_');
            return {
                verdict: mutant ? 'WA' : 'AC',
                reasonCode: mutant ? 'FIXTURE_MUTANT_REJECTED' : 'FIXTURE_REFERENCE_ACCEPTED',
                timeMs: 1,
                memoryKiB: 1,
                passed: mutant ? 0 : 1,
                total: 1,
            };
        },
    };
}

function rowForUid(board, uid) {
    return board.rows.find((row) => row.uid === uid) || null;
}

function cellOf(row, pid) {
    return row && row.problems ? row.problems[String(pid)] : null;
}

async function sleepUntil(epochMs) {
    const remaining = epochMs - Date.now();
    if (remaining > 0) await delay(remaining);
}

async function runTaskForRecord(app, ObjectId, recordId) {
    const task = await app.service.queue.findOne({ type: 'codenavi', rid: new ObjectId(recordId) });
    assert.ok(task, `queued task exists for record ${recordId}`);
    await app.service.executeTask(task);
}

async function recordRowOf(app, ObjectId, recordId) {
    const row = await app.store.collection('records').findOne({ _id: new ObjectId(recordId) });
    assert.ok(row, `record row exists for ${recordId}`);
    return row;
}

async function runContestSimulation({ rootDir, createApp, ObjectId, buildUser }) {
    const stats = { requests: 0, serverErrors: 0, statuses: [] };
    const authenticate = (req) => {
        const role = String(req.headers['x-test-role'] || '');
        const uid = Number(req.headers['x-test-uid'] || '');
        if (!role || !Number.isSafeInteger(uid) || uid < 1) return null;
        if (role === 'admin') return buildUser(uid, 'Phase06 Admin', 'admin');
        if (role === 'author') return buildUser(uid, 'Phase06 Author', 'author');
        if (role === 'learner') return buildUser(uid, `Phase06 Learner ${uid}`, 'learner');
        return null;
    };
    const app = createApp({
        domainId: 'tc06i',
        devLocal: false,
        port: 0,
        host: '127.0.0.1',
        worker: false,
        seedProblems: false,
        judgeRoster: false,
        rootDir,
        frontendDir: join(rootDir, 'apps/web'),
        authenticate,
        sessionSecret: 'tc06i-phase06-session-secret-32chars',
    });
    try {
        const appInfo = await app.start();
        assert.ok(appInfo.port > 0 && appInfo.port !== 8888, '06I app listens on ephemeral non-8888 port');
        await app.service.registerExecutor('stdin_stdout', 'python', buildFixtureExecutor());

        const admin = makeHttpClient(appInfo.origin, { 'x-test-role': 'admin', 'x-test-uid': '900' }, stats);
        const author = makeHttpClient(appInfo.origin, { 'x-test-role': 'author', 'x-test-uid': '501' }, stats);
        const learnerA = makeHttpClient(appInfo.origin, { 'x-test-role': 'learner', 'x-test-uid': '701' }, stats);
        const learnerB = makeHttpClient(appInfo.origin, { 'x-test-role': 'learner', 'x-test-uid': '702' }, stats);
        const learnerC = makeHttpClient(appInfo.origin, { 'x-test-role': 'learner', 'x-test-uid': '703' }, stats);
        const learnerD = makeHttpClient(appInfo.origin, { 'x-test-role': 'learner', 'x-test-uid': '704' }, stats);
        for (const client of [admin, author, learnerA, learnerB, learnerC, learnerD]) await client.prime();

        // --- Authoring setup: three published problems via real HTTP ----------
        const privateMarkers = [];
        const createProblem = async (n, title, base) => {
            const manifest = manifestFixture(n, title, base);
            privateMarkers.push(
                `${base}_HIDDEN_INPUT`,
                `${base}_HIDDEN_EXPECTED`,
                `${base}_REF_AC`,
                `${base}_MUTANT_WA`,
            );
            const created = await author.post(AUTHORING_PROBLEMS, { manifest });
            assert.equal(created.status, 201, `create problem ${n}: ${created.status} ${created.text.slice(0, 200)}`);
            const problemId = Number(created.json.problemId);
            const rev1 = String(created.json.revisionId);
            const rev1Digest = String(created.json.digest);
            assert.ok(Number.isSafeInteger(problemId) && problemId > 0);
            assert.ok(rev1.length > 0 && rev1Digest.length > 0);
            assert.equal(created.json.status, 'draft');
            const validated = await author.post(authoringValidatePath(problemId, rev1), {});
            assert.equal(validated.status, 200, `validate problem ${n}: ${validated.status} ${validated.text.slice(0, 200)}`);
            assert.equal(validated.json.status, 'validated');
            assert.deepEqual(validated.json.runtimes, ['python']);
            const published = await admin.post(authoringPublishPath(problemId, rev1), {});
            assert.equal(published.status, 200, `publish problem ${n}: ${published.status} ${published.text.slice(0, 200)}`);
            assert.equal(published.json.status, 'published');
            return {
                problemId,
                rev1,
                rev1Digest,
                manifest,
                createStatus: created.status,
                validateStatus: validated.status,
                publishStatus: published.status,
            };
        };
        const p1 = await createProblem(1, 'Phase 06I Freeze Problem', 'TC06I_P1');
        const p2 = await createProblem(2, 'Phase 06I Deadline Problem', 'TC06I_P2');
        const p3 = await createProblem(3, 'Phase 06I Editable Problem rev1', 'TC06I_P3');

        // --- Phase A: contests F (freeze) and D (near deadline) windows -------
        const fBase = Date.now();
        const fStartMs = fBase - 295000;
        const fFreezeMs = fBase + 2500;
        const fEndMs = fBase + 8000;
        const fCreated = await admin.post(CONTESTS, {
            title: 'Phase 06I Frozen Scoreboard Cup',
            description: 'Freeze projection simulation',
            problemIds: [p1.problemId],
            startAt: new Date(fStartMs).toISOString(),
            endAt: new Date(fEndMs).toISOString(),
            freezeAt: new Date(fFreezeMs).toISOString(),
            penaltyMinutes: 20,
        });
        assert.equal(fCreated.status, 201, `create F: ${fCreated.status} ${fCreated.text.slice(0, 200)}`);
        const fId = String(fCreated.json.contestId);
        assert.equal(fCreated.json.state, 'running');
        assert.equal(fCreated.json.scoring, 'acm');
        assert.equal(fCreated.json.canManage, true);

        const dBase = Date.now();
        const dEndMs = dBase + 5000;
        const dStartMs = dEndMs - 300000;
        const dCreated = await admin.post(CONTESTS, {
            title: 'Phase 06I Near Deadline Cup',
            description: 'Near-deadline submission simulation',
            problemIds: [p2.problemId],
            startAt: new Date(dStartMs).toISOString(),
            endAt: new Date(dEndMs).toISOString(),
            penaltyMinutes: 20,
        });
        assert.equal(dCreated.status, 201, `create D: ${dCreated.status} ${dCreated.text.slice(0, 200)}`);
        const dId = String(dCreated.json.contestId);
        assert.equal(dCreated.json.state, 'running');
        assert.equal(dCreated.json.freezeAt, null);
        const dDurationExactlyMinimum = dEndMs - dStartMs === 300000;

        // Learner cannot create contests.
        const learnerCreate = await learnerA.post(CONTESTS, {
            title: 'Phase 06I Forbidden Cup',
            problemIds: [p1.problemId],
            startAt: new Date(fStartMs).toISOString(),
            endAt: new Date(fEndMs).toISOString(),
        });
        assert.equal(learnerCreate.status, 403);
        assert.equal(learnerCreate.json?.error?.code, 'PERMISSION_DENIED');

        // Registrations before freeze / deadline.
        const fRegA = await learnerA.post(contestRegisterPath(fId), {});
        assert.equal(fRegA.status, 200, `register A on F: ${fRegA.status} ${fRegA.text.slice(0, 200)}`);
        assert.equal(fRegA.json.registered, true);
        assert.equal(fRegA.json.participantCount, 1);
        const fRegB = await learnerB.post(contestRegisterPath(fId), {});
        assert.equal(fRegB.status, 200, `register B on F: ${fRegB.status} ${fRegB.text.slice(0, 200)}`);
        assert.equal(fRegB.json.participantCount, 2);
        const dRegC = await learnerC.post(contestRegisterPath(dId), {});
        assert.equal(dRegC.status, 200, `register C on D: ${dRegC.status} ${dRegC.text.slice(0, 200)}`);
        assert.equal(dRegC.json.participantCount, 1);

        // Pre-freeze AC on F (learner A) and pre-deadline AC on D (learner C).
        const fPreSubmit = await learnerA.post(SUBMISSIONS, {
            problemId: p1.problemId,
            revisionId: p1.rev1,
            runtimeId: 'python',
            source: p1.manifest.referenceSolutions.python,
            idempotencyKey: 'tc06i-p06-f-a-pre-0001',
        });
        assert.equal(fPreSubmit.status, 202, `pre-freeze submit: ${fPreSubmit.status} ${fPreSubmit.text.slice(0, 200)}`);
        const fPreRid = String(fPreSubmit.json.recordId);
        await runTaskForRecord(app, ObjectId, fPreRid);
        const fPreDetail = await learnerA.get(submissionPath(fPreRid));
        assert.equal(fPreDetail.status, 200);
        assert.equal(fPreDetail.json.lifecycle, 'finished');
        assert.equal(fPreDetail.json.verdict, 'AC');
        assert.equal(fPreDetail.json.revisionId, p1.rev1);
        const fPreRow = await recordRowOf(app, ObjectId, fPreRid);
        const fPreCreatedBeforeFreeze = +fPreRow.codenavi.createdAt < fFreezeMs;
        assert.equal(fPreCreatedBeforeFreeze, true, 'pre-freeze record must be created before freezeAt');

        const dPreSubmit = await learnerC.post(SUBMISSIONS, {
            problemId: p2.problemId,
            revisionId: p2.rev1,
            runtimeId: 'python',
            source: p2.manifest.referenceSolutions.python,
            idempotencyKey: 'tc06i-p06-d-c-pre-0001',
        });
        assert.equal(dPreSubmit.status, 202, `pre-deadline submit: ${dPreSubmit.status} ${dPreSubmit.text.slice(0, 200)}`);
        const dPreRid = String(dPreSubmit.json.recordId);
        await runTaskForRecord(app, ObjectId, dPreRid);
        const dPreDetail = await learnerC.get(submissionPath(dPreRid));
        assert.equal(dPreDetail.status, 200);
        assert.equal(dPreDetail.json.lifecycle, 'finished');
        assert.equal(dPreDetail.json.verdict, 'AC');
        const dPreRow = await recordRowOf(app, ObjectId, dPreRid);
        const dPreCreatedMs = +dPreRow.codenavi.createdAt;
        const dPreCreatedBeforeEnd = dPreCreatedMs < dEndMs;
        const dPreWithinWindow = dPreCreatedMs >= dStartMs && dPreCreatedMs < dEndMs;
        assert.equal(dPreCreatedBeforeEnd, true, 'pre-deadline record must be created before endAt');
        assert.equal(dPreWithinWindow, true, 'pre-deadline record must be inside [startAt, endAt)');

        // --- Frozen phase on F ------------------------------------------------
        await sleepUntil(fFreezeMs + 350);
        const fDetailDuring = await admin.get(contestPath(fId));
        assert.equal(fDetailDuring.status, 200);
        assert.equal(fDetailDuring.json.state, 'running', 'F must still be running after freezeAt');
        const fFrozenSubmit = await learnerB.post(SUBMISSIONS, {
            problemId: p1.problemId,
            revisionId: p1.rev1,
            runtimeId: 'python',
            source: p1.manifest.referenceSolutions.python,
            idempotencyKey: 'tc06i-p06-f-b-frozen-0001',
        });
        assert.equal(fFrozenSubmit.status, 202, `frozen submit: ${fFrozenSubmit.status} ${fFrozenSubmit.text.slice(0, 200)}`);
        const fFrozenRid = String(fFrozenSubmit.json.recordId);
        await runTaskForRecord(app, ObjectId, fFrozenRid);
        const fFrozenDetail = await learnerB.get(submissionPath(fFrozenRid));
        assert.equal(fFrozenDetail.status, 200);
        assert.equal(fFrozenDetail.json.lifecycle, 'finished');
        assert.equal(fFrozenDetail.json.verdict, 'AC');
        assert.equal(fFrozenDetail.json.revisionId, p1.rev1);
        const fFrozenRow = await recordRowOf(app, ObjectId, fFrozenRid);
        const fFrozenCreatedMs = +fFrozenRow.codenavi.createdAt;
        assert.ok(fFrozenCreatedMs >= fFreezeMs, 'frozen record must be created at/after freezeAt');
        assert.ok(fFrozenCreatedMs < fEndMs, 'frozen record must be created before endAt');

        const fPublicFrozen = await learnerB.get(contestScoreboardPath(fId));
        assert.equal(fPublicFrozen.status, 200, `F public board: ${fPublicFrozen.status} ${fPublicFrozen.text.slice(0, 200)}`);
        assert.equal(fPublicFrozen.json.frozen, true);
        assert.equal(Date.parse(fPublicFrozen.json.cutoffAt), fFreezeMs);
        assert.equal(fPublicFrozen.json.projection.replaySafe, true);
        assert.equal(fPublicFrozen.json.projection.source, 'finished-submit-records');
        const fPublicFrozenARow = rowForUid(fPublicFrozen.json, 701);
        const fPublicFrozenBRow = rowForUid(fPublicFrozen.json, 702);
        assert.ok(fPublicFrozenARow && fPublicFrozenBRow);
        const fPublicFrozenBCell = cellOf(fPublicFrozenBRow, p1.problemId);
        assert.equal(fPublicFrozen.json.participantCount, 2);
        assert.equal(fPublicFrozenARow.solved, 1);
        assert.equal(fPublicFrozenARow.attempts, 1);
        assert.equal(fPublicFrozenBRow.solved, 0);
        assert.equal(fPublicFrozenBRow.attempts, 0);
        assert.equal(fPublicFrozenBCell.solved, false);
        assert.equal(fPublicFrozenBCell.attempts, 0);
        assert.equal(fPublicFrozenBCell.acceptedAt, null);

        const fAdminFullFrozen = await admin.get(`${contestScoreboardPath(fId)}?full=true`);
        assert.equal(fAdminFullFrozen.status, 200, `F admin full: ${fAdminFullFrozen.status} ${fAdminFullFrozen.text.slice(0, 200)}`);
        assert.equal(fAdminFullFrozen.json.frozen, false);
        assert.equal(Date.parse(fAdminFullFrozen.json.cutoffAt), fEndMs);
        const fAdminFullARow = rowForUid(fAdminFullFrozen.json, 701);
        const fAdminFullBRow = rowForUid(fAdminFullFrozen.json, 702);
        const fAdminFullBCell = cellOf(fAdminFullBRow, p1.problemId);
        assert.equal(fAdminFullARow.solved, 1);
        assert.equal(fAdminFullBRow.solved, 1);
        assert.equal(fAdminFullBRow.attempts, 1);
        assert.equal(fAdminFullBCell.solved, true);
        assert.equal(fAdminFullBCell.attempts, 1);

        const fLearnerFullFrozen = await learnerB.get(`${contestScoreboardPath(fId)}?full=true`);
        assert.equal(fLearnerFullFrozen.status, 403);
        assert.equal(fLearnerFullFrozen.json?.error?.code, 'PERMISSION_DENIED');

        // --- Phase B: problem edit during a running contest E -----------------
        const eNow = Date.now();
        const eStartMs = eNow - 60000;
        const eEndMs = eNow + 3600000;
        const eCreated = await admin.post(CONTESTS, {
            title: 'Phase 06I Problem Edit Cup',
            description: 'Edit-during-contest simulation',
            problemIds: [p3.problemId],
            startAt: new Date(eStartMs).toISOString(),
            endAt: new Date(eEndMs).toISOString(),
            penaltyMinutes: 20,
        });
        assert.equal(eCreated.status, 201, `create E: ${eCreated.status} ${eCreated.text.slice(0, 200)}`);
        const eId = String(eCreated.json.contestId);
        assert.equal(eCreated.json.state, 'running');

        const eRegA = await learnerA.post(contestRegisterPath(eId), {});
        assert.equal(eRegA.status, 200);
        assert.equal(eRegA.json.registered, true);

        const eOldSubmit = await learnerA.post(SUBMISSIONS, {
            problemId: p3.problemId,
            revisionId: p3.rev1,
            runtimeId: 'python',
            source: p3.manifest.referenceSolutions.python,
            idempotencyKey: 'tc06i-p06-e-a-rev1-0001',
        });
        assert.equal(eOldSubmit.status, 202, `E old submit: ${eOldSubmit.status} ${eOldSubmit.text.slice(0, 200)}`);
        const eOldRid = String(eOldSubmit.json.recordId);
        await runTaskForRecord(app, ObjectId, eOldRid);
        const eOldDetailBefore = await learnerA.get(submissionPath(eOldRid));
        assert.equal(eOldDetailBefore.status, 200);
        assert.equal(eOldDetailBefore.json.lifecycle, 'finished');
        assert.equal(eOldDetailBefore.json.verdict, 'AC');
        assert.equal(eOldDetailBefore.json.revisionId, p3.rev1);
        assert.equal(eOldDetailBefore.json.source, p3.manifest.referenceSolutions.python);
        const eOldRowBefore = await recordRowOf(app, ObjectId, eOldRid);
        assert.equal(eOldRowBefore.codenavi.revisionId, p3.rev1);
        assert.equal(eOldRowBefore.codenavi.revisionDigest, p3.rev1Digest);

        const eBoardBeforeEdit = await learnerA.get(contestScoreboardPath(eId));
        assert.equal(eBoardBeforeEdit.status, 200);
        assert.equal(eBoardBeforeEdit.json.frozen, false);
        const eBeforeRow = rowForUid(eBoardBeforeEdit.json, 701);
        const eBeforeCell = cellOf(eBeforeRow, p3.problemId);
        assert.equal(eBeforeRow.solved, 1);
        assert.equal(eBeforeRow.attempts, 1);
        assert.equal(eBeforeCell.solved, true);
        assert.equal(eBeforeCell.attempts, 1);
        const eDetailBeforeEdit = await learnerA.get(contestPath(eId));
        assert.equal(eDetailBeforeEdit.status, 200);
        assert.equal(eDetailBeforeEdit.json.state, 'running');
        const eBeforeProblemEntry = eDetailBeforeEdit.json.problems.find((entry) => entry.problemId === p3.problemId);
        assert.ok(eBeforeProblemEntry);
        assert.equal(eBeforeProblemEntry.available, true);
        assert.equal(eBeforeProblemEntry.title, 'Phase 06I Editable Problem rev1');

        // Edit problem P3: new draft -> validate -> publish as admin while E runs.
        const manifest2 = manifestFixture(4, 'Phase 06I Editable Problem rev2', 'TC06I_P3R2');
        privateMarkers.push(
            'TC06I_P3R2_HIDDEN_INPUT',
            'TC06I_P3R2_HIDDEN_EXPECTED',
            'TC06I_P3R2_REF_AC',
            'TC06I_P3R2_MUTANT_WA',
        );
        const draft2 = await author.post(authoringRevisionsPath(p3.problemId), { manifest: manifest2 });
        assert.equal(draft2.status, 201, `rev2 draft: ${draft2.status} ${draft2.text.slice(0, 200)}`);
        const rev2 = String(draft2.json.revisionId);
        const rev2Digest = String(draft2.json.digest);
        assert.notEqual(rev2, p3.rev1);
        assert.equal(draft2.json.status, 'draft');
        const draftCatalog = await learnerA.get(catalogProblemPath(p3.problemId));
        assert.equal(draftCatalog.status, 200);
        assert.equal(draftCatalog.json.revisionId, p3.rev1, 'draft rev2 must not replace active rev1 before publish');
        assert.equal(draftCatalog.json.title, 'Phase 06I Editable Problem rev1');
        const validate2 = await author.post(authoringValidatePath(p3.problemId, rev2), {});
        assert.equal(validate2.status, 200, `rev2 validate: ${validate2.status} ${validate2.text.slice(0, 200)}`);
        assert.equal(validate2.json.status, 'validated');
        const publish2 = await admin.post(authoringPublishPath(p3.problemId, rev2), {});
        assert.equal(publish2.status, 200, `rev2 publish: ${publish2.status} ${publish2.text.slice(0, 200)}`);
        assert.equal(publish2.json.status, 'published');

        const eDetailAfterEdit = await learnerA.get(contestPath(eId));
        assert.equal(eDetailAfterEdit.status, 200);
        assert.equal(eDetailAfterEdit.json.state, 'running');
        const eAfterProblemEntry = eDetailAfterEdit.json.problems.find((entry) => entry.problemId === p3.problemId);
        assert.ok(eAfterProblemEntry);
        assert.equal(eAfterProblemEntry.available, true);
        assert.equal(eAfterProblemEntry.title, 'Phase 06I Editable Problem rev2');

        const catalogAfterPublish = await learnerA.get(catalogProblemPath(p3.problemId));
        assert.equal(catalogAfterPublish.status, 200);
        assert.equal(catalogAfterPublish.json.revisionId, rev2);
        assert.equal(catalogAfterPublish.json.title, 'Phase 06I Editable Problem rev2');

        const eOldDetailAfterEdit = await learnerA.get(submissionPath(eOldRid));
        assert.equal(eOldDetailAfterEdit.status, 200);
        assert.equal(eOldDetailAfterEdit.json.revisionId, p3.rev1, 'old submission keeps original revision');
        assert.equal(eOldDetailAfterEdit.json.source, p3.manifest.referenceSolutions.python);
        assert.equal(eOldDetailAfterEdit.json.verdict, 'AC');
        assert.equal(eOldDetailAfterEdit.json.lifecycle, 'finished');
        const eOldRowAfterEdit = await recordRowOf(app, ObjectId, eOldRid);
        assert.equal(eOldRowAfterEdit.codenavi.revisionId, p3.rev1);
        assert.equal(eOldRowAfterEdit.codenavi.revisionDigest, p3.rev1Digest);

        const eNewSubmit = await learnerA.post(SUBMISSIONS, {
            problemId: p3.problemId,
            revisionId: rev2,
            runtimeId: 'python',
            source: manifest2.referenceSolutions.python,
            idempotencyKey: 'tc06i-p06-e-a-rev2-0001',
        });
        assert.equal(eNewSubmit.status, 202, `E new submit: ${eNewSubmit.status} ${eNewSubmit.text.slice(0, 200)}`);
        const eNewRid = String(eNewSubmit.json.recordId);
        assert.notEqual(eNewRid, eOldRid);
        await runTaskForRecord(app, ObjectId, eNewRid);
        const eNewDetail = await learnerA.get(submissionPath(eNewRid));
        assert.equal(eNewDetail.status, 200);
        assert.equal(eNewDetail.json.lifecycle, 'finished');
        assert.equal(eNewDetail.json.verdict, 'AC');
        assert.equal(eNewDetail.json.revisionId, rev2);
        assert.equal(eNewDetail.json.source, manifest2.referenceSolutions.python);
        const eNewRow = await recordRowOf(app, ObjectId, eNewRid);
        assert.equal(eNewRow.codenavi.revisionId, rev2);
        assert.equal(eNewRow.codenavi.revisionDigest, rev2Digest);

        const eOldDetailAfterNewSubmit = await learnerA.get(submissionPath(eOldRid));
        assert.equal(eOldDetailAfterNewSubmit.status, 200);
        assert.equal(eOldDetailAfterNewSubmit.json.revisionId, p3.rev1);
        assert.equal(eOldDetailAfterNewSubmit.json.source, p3.manifest.referenceSolutions.python);

        const eBoardAfterEdit = await learnerA.get(contestScoreboardPath(eId));
        assert.equal(eBoardAfterEdit.status, 200);
        const eAfterRow = rowForUid(eBoardAfterEdit.json, 701);
        const eAfterCell = cellOf(eAfterRow, p3.problemId);
        assert.equal(eAfterRow.solved, 1);
        assert.equal(eAfterRow.attempts, 1);
        assert.equal(eAfterCell.solved, true);
        assert.equal(eAfterCell.attempts, 1);
        assert.equal(eAfterRow.penaltyMinutes, eBeforeRow.penaltyMinutes);
        assert.equal(eBoardAfterEdit.json.projection.authoritativeRecords, 2);
        const p3StoreRows = await app.store
            .collection('records')
            .find({ domainId: 'tc06i', pid: p3.problemId, uid: 701, 'codenavi.purpose': 'submit', 'codenavi.lifecycle': 'finished' })
            .toArray();
        assert.equal(p3StoreRows.length, 2);
        const editMapping = verifyEditMapping({
            oldBefore: recordBinding(eOldRowBefore),
            oldAfter: recordBinding(eOldRowAfterEdit),
            newRecord: recordBinding(eNewRow),
            oldRevisionId: p3.rev1,
            newRevisionId: rev2,
            activeRevisionId: String(catalogAfterPublish.json.revisionId),
            oldSource: p3.manifest.referenceSolutions.python,
            newSource: manifest2.referenceSolutions.python,
        });
        assert.equal(editMapping.ok, true, `edit mapping: ${editMapping.violations.join(',')}`);

        const leakCounts = {
            publicBoardFrozen: leakCheck(fPublicFrozen.json, privateMarkers).leakCount,
            adminBoardFrozen: leakCheck(fAdminFullFrozen.json, privateMarkers).leakCount,
            contestDetailE: leakCheck(eDetailAfterEdit.json, privateMarkers).leakCount,
            boardE: leakCheck(eBoardAfterEdit.json, privateMarkers).leakCount,
            catalogP3AfterRev2: leakCheck(catalogAfterPublish.json, privateMarkers).leakCount,
        };
        for (const [name, count] of Object.entries(leakCounts)) {
            assert.equal(count, 0, `private marker leaked into ${name}`);
        }

        // --- Wait for F/D deadlines, then read reveal and near-deadline late ---
        await sleepUntil(Math.max(fEndMs, dEndMs) + 500);
        const fDetailAfter = await admin.get(contestPath(fId));
        assert.equal(fDetailAfter.json.state, 'ended', 'F must be ended after endAt');
        const dDetailAfter = await admin.get(contestPath(dId));
        assert.equal(dDetailAfter.json.state, 'ended', 'D must be ended after endAt');

        const fPublicAfterEnd = await learnerB.get(contestScoreboardPath(fId));
        assert.equal(fPublicAfterEnd.status, 200);
        assert.equal(fPublicAfterEnd.json.frozen, false);
        assert.equal(Date.parse(fPublicAfterEnd.json.cutoffAt), fEndMs);
        const fAfterARow = rowForUid(fPublicAfterEnd.json, 701);
        const fAfterBRow = rowForUid(fPublicAfterEnd.json, 702);
        const fAfterBCell = cellOf(fAfterBRow, p1.problemId);
        assert.equal(fAfterARow.solved, 1);
        assert.equal(fAfterBRow.solved, 1);
        assert.equal(fAfterBRow.attempts, 1);
        assert.equal(fAfterBCell.solved, true);
        assert.equal(fAfterBCell.attempts, 1);
        assert.equal(fPublicAfterEnd.json.projection.authoritativeRecords, 2);
        const fAdminFullAfterEnd = await admin.get(`${contestScoreboardPath(fId)}?full=true`);
        assert.equal(fAdminFullAfterEnd.status, 200);
        assert.equal(fAdminFullAfterEnd.json.frozen, false);
        assert.equal(JSON.stringify(fAdminFullAfterEnd.json.rows), JSON.stringify(fPublicAfterEnd.json.rows));
        const fSourceRows = await app.store
            .collection('records')
            .find({ domainId: 'tc06i', pid: p1.problemId, 'codenavi.purpose': 'submit', 'codenavi.lifecycle': 'finished' })
            .toArray();
        const fSourceInWindow = fSourceRows.filter((row) => {
            const t = +row.codenavi.createdAt;
            return t >= fStartMs && t < fEndMs;
        });
        assert.equal(fSourceRows.length, 2);
        assert.equal(fSourceInWindow.length, 2);
        const fSourceSolvedRows = fPublicAfterEnd.json.rows.filter((row) => row.solved === 1).length;
        assert.equal(fSourceSolvedRows, 2);

        const dBoardBeforeLate = await learnerC.get(contestScoreboardPath(dId));
        assert.equal(dBoardBeforeLate.status, 200);
        assert.equal(dBoardBeforeLate.json.frozen, false);
        assert.equal(dBoardBeforeLate.json.participantCount, 1);
        const dBeforeLateRow = rowForUid(dBoardBeforeLate.json, 703);
        const dBeforeLateCell = cellOf(dBeforeLateRow, p2.problemId);
        assert.equal(dBeforeLateRow.solved, 1);
        assert.equal(dBeforeLateRow.attempts, 1);
        assert.equal(dBeforeLateCell.solved, true);
        assert.equal(dBeforeLateCell.attempts, 1);
        assert.equal(dBoardBeforeLate.json.projection.authoritativeRecords, 1);

        const dLateSubmit = await learnerC.post(SUBMISSIONS, {
            problemId: p2.problemId,
            revisionId: p2.rev1,
            runtimeId: 'python',
            source: p2.manifest.referenceSolutions.python,
            idempotencyKey: 'tc06i-p06-d-c-late-0001',
        });
        assert.equal(dLateSubmit.status, 202, `post-deadline submit: ${dLateSubmit.status} ${dLateSubmit.text.slice(0, 200)}`);
        const dLateRid = String(dLateSubmit.json.recordId);
        await runTaskForRecord(app, ObjectId, dLateRid);
        const dLateDetail = await learnerC.get(submissionPath(dLateRid));
        assert.equal(dLateDetail.status, 200);
        assert.equal(dLateDetail.json.lifecycle, 'finished');
        assert.equal(dLateDetail.json.verdict, 'AC');
        const dLateRow = await recordRowOf(app, ObjectId, dLateRid);
        const dLateCreatedAtMs = +dLateRow.codenavi.createdAt;
        assert.ok(dLateCreatedAtMs >= dEndMs, 'post-deadline record must be created at/after endAt');

        const dBoardAfterLate = await learnerC.get(contestScoreboardPath(dId));
        assert.equal(dBoardAfterLate.status, 200);
        assert.equal(dBoardAfterLate.json.frozen, false);
        assert.equal(dBoardAfterLate.json.participantCount, 1);
        assert.equal(JSON.stringify(dBoardAfterLate.json.rows), JSON.stringify(dBoardBeforeLate.json.rows));
        assert.equal(dBoardAfterLate.json.projection.authoritativeRecords, 1);
        const dSourceRows = await app.store
            .collection('records')
            .find({ domainId: 'tc06i', pid: p2.problemId, uid: 703, 'codenavi.purpose': 'submit', 'codenavi.lifecycle': 'finished' })
            .toArray();
        const dSourceInWindow = dSourceRows.filter((row) => {
            const t = +row.codenavi.createdAt;
            return t >= dStartMs && t < dEndMs;
        });
        assert.equal(dSourceRows.length, 2);
        assert.equal(dSourceInWindow.length, 1);
        assert.equal(leakCheck(dBoardAfterLate.json, privateMarkers).leakCount, 0);

        const dRegLate = await learnerD.post(contestRegisterPath(dId), {});
        assert.equal(dRegLate.status, 409, `late registration: ${dRegLate.status} ${dRegLate.text.slice(0, 200)}`);
        assert.equal(dRegLate.json?.error?.code, 'CONTEST_ENDED');

        assert.equal(stats.serverErrors, 0, 'no HTTP 5xx during the simulation');

        const frozenScoreboard = {
            contestCreateStatus: fCreated.status,
            creationState: fCreated.json.state,
            windowValid: fStartMs < fFreezeMs && fFreezeMs < fEndMs,
            registrationStatuses: { learnerA: fRegA.status, learnerB: fRegB.status },
            preFreezeSubmissionStatus: fPreSubmit.status,
            preFreezeVerdict: fPreDetail.json.verdict,
            preFreezeCreatedBeforeFreeze: fPreCreatedBeforeFreeze,
            frozenPhaseObservedBeforeEnd: fDetailDuring.json.state === 'running',
            frozenSubmissionStatus: fFrozenSubmit.status,
            frozenSubmissionVerdict: fFrozenDetail.json.verdict,
            frozenSubmissionCreatedAtOrAfterFreeze: fFrozenCreatedMs >= fFreezeMs,
            frozenSubmissionBeforeEnd: fFrozenCreatedMs < fEndMs,
            publicBoardDuringFreeze: {
                status: fPublicFrozen.status,
                frozen: fPublicFrozen.json.frozen,
                cutoffMatchesFreeze: Date.parse(fPublicFrozen.json.cutoffAt) === fFreezeMs,
                replaySafe: fPublicFrozen.json.projection.replaySafe === true,
                projectionSource: fPublicFrozen.json.projection.source,
                participantCount: fPublicFrozen.json.participantCount,
                authoritativeRecords: fPublicFrozen.json.projection.authoritativeRecords,
                learnerASolved: fPublicFrozenARow.solved,
                learnerAAttempts: fPublicFrozenARow.attempts,
                learnerBSolved: fPublicFrozenBRow.solved,
                learnerBAttempts: fPublicFrozenBRow.attempts,
                learnerBProblemSolved: fPublicFrozenBCell.solved,
                learnerBProblemAttempts: fPublicFrozenBCell.attempts,
                learnerBProblemAcceptedAtNull: fPublicFrozenBCell.acceptedAt === null,
                frozenAchievementAbsent: fPublicFrozenBRow.solved === 0 && fPublicFrozenBCell.solved === false,
            },
            adminFullBoardDuringFreeze: {
                status: fAdminFullFrozen.status,
                frozen: fAdminFullFrozen.json.frozen,
                cutoffMatchesEnd: Date.parse(fAdminFullFrozen.json.cutoffAt) === fEndMs,
                learnerASolved: fAdminFullARow.solved,
                learnerBSolved: fAdminFullBRow.solved,
                learnerBAttempts: fAdminFullBRow.attempts,
                learnerBProblemSolved: fAdminFullBCell.solved,
                learnerBProblemAttempts: fAdminFullBCell.attempts,
                frozenAchievementRevealed: fAdminFullBRow.solved === 1 && fAdminFullBCell.solved === true,
            },
            learnerFullBoardStatus: fLearnerFullFrozen.status,
            learnerFullBoardCode: fLearnerFullFrozen.json?.error?.code ?? null,
            publicBoardAfterEnd: {
                status: fPublicAfterEnd.status,
                frozen: fPublicAfterEnd.json.frozen,
                cutoffMatchesEnd: Date.parse(fPublicAfterEnd.json.cutoffAt) === fEndMs,
                participantCount: fPublicAfterEnd.json.participantCount,
                learnerASolved: fAfterARow.solved,
                learnerBSolved: fAfterBRow.solved,
                learnerBAttempts: fAfterBRow.attempts,
                learnerBProblemSolved: fAfterBCell.solved,
                learnerBProblemAttempts: fAfterBCell.attempts,
                projectionAuthoritativeRecords: fPublicAfterEnd.json.projection.authoritativeRecords,
                sourceFinishedSubmitRecords: fSourceRows.length,
                sourceInWindowRecords: fSourceInWindow.length,
                solvedRowsMatchSourceRecords: fSourceSolvedRows === 2,
                matchesSourceRecords:
                    fAfterBRow.solved === 1 &&
                    fPublicAfterEnd.json.projection.authoritativeRecords === fSourceInWindow.length &&
                    fSourceSolvedRows === 2,
                adminFullMatchesPublicAfterEnd: JSON.stringify(fAdminFullAfterEnd.json.rows) === JSON.stringify(fPublicAfterEnd.json.rows),
            },
            allSubChecksPass:
                fPublicFrozen.json.frozen === true &&
                fPublicFrozenBRow.solved === 0 &&
                fAdminFullFrozen.json.frozen === false &&
                fAdminFullBRow.solved === 1 &&
                fAfterBRow.solved === 1 &&
                fPublicAfterEnd.json.frozen === false,
        };

        const nearDeadline = {
            contestCreateStatus: dCreated.status,
            creationState: dCreated.json.state,
            durationExactlyMinimum: dDurationExactlyMinimum,
            registrationStatusBeforeEnd: dRegC.status,
            preDeadlineSubmit: {
                status: dPreSubmit.status,
                verdict: dPreDetail.json.verdict,
                createdBeforeEnd: dPreCreatedBeforeEnd,
                withinWindow: dPreWithinWindow,
            },
            afterEndDetailState: dDetailAfter.json.state,
            postDeadlineSubmit: {
                admissionStatus: dLateSubmit.status,
                verdict: dLateDetail.json.verdict,
                createdAtOrAfterEnd: dLateCreatedAtMs >= dEndMs,
                contestScopedRejectionImplementedAtHead: false,
                excludedFromScoreboardProjection: JSON.stringify(dBoardAfterLate.json.rows) === JSON.stringify(dBoardBeforeLate.json.rows),
            },
            publicBoardAfterEnd: {
                status: dBoardAfterLate.status,
                frozen: dBoardAfterLate.json.frozen,
                participantCount: dBoardAfterLate.json.participantCount,
                learnerSolved: dBoardAfterLate.json.rows[0]?.solved ?? null,
                learnerAttempts: dBoardAfterLate.json.rows[0]?.attempts ?? null,
                problemSolved: cellOf(dBoardAfterLate.json.rows[0], p2.problemId)?.solved ?? null,
                problemAttempts: cellOf(dBoardAfterLate.json.rows[0], p2.problemId)?.attempts ?? null,
                projectionAuthoritativeRecords: dBoardAfterLate.json.projection.authoritativeRecords,
                storeFinishedSubmitRecords: dSourceRows.length,
                storeInWindowRecords: dSourceInWindow.length,
                postDeadlineRecordExcluded:
                    dSourceRows.length === 2 &&
                    dSourceInWindow.length === 1 &&
                    dBoardAfterLate.json.projection.authoritativeRecords === 1,
                standingsUnchangedByLateRecord:
                    JSON.stringify(dBoardAfterLate.json.rows) === JSON.stringify(dBoardBeforeLate.json.rows),
            },
            registerAfterEndStatus: dRegLate.status,
            registerAfterEndCode: dRegLate.json?.error?.code ?? null,
            lateRegistrationRejected: dRegLate.status === 409 && dRegLate.json?.error?.code === 'CONTEST_ENDED',
            allSubChecksPass:
                dPreSubmit.status === 202 &&
                dPreCreatedMs < dEndMs &&
                dDetailAfter.json.state === 'ended' &&
                dLateCreatedAtMs >= dEndMs &&
                dSourceRows.length === 2 &&
                dSourceInWindow.length === 1 &&
                dRegLate.status === 409,
        };

        const problemEdit = {
            contestCreateStatus: eCreated.status,
            contestStateWhileEditing: eDetailAfterEdit.json.state,
            learnerRegistrationStatus: eRegA.status,
            oldSubmission: {
                admissionStatus: eOldSubmit.status,
                verdict: eOldDetailBefore.json.verdict,
                revisionMatchesRev1: eOldDetailBefore.json.revisionId === p3.rev1,
                sourceMatchesRev1: eOldDetailBefore.json.source === p3.manifest.referenceSolutions.python,
                digestMatchesRev1: eOldRowBefore.codenavi.revisionDigest === p3.rev1Digest,
            },
            beforeEdit: {
                scoreboardStatus: eBoardBeforeEdit.status,
                contestProblemTitleIsRev1: eBeforeProblemEntry.title === 'Phase 06I Editable Problem rev1',
                solved: eBeforeRow.solved,
                attempts: eBeforeRow.attempts,
                problemSolved: eBeforeCell.solved,
                problemAttempts: eBeforeCell.attempts,
            },
            editFlow: {
                draftCreateStatus: draft2.status,
                draftInitialStatus: draft2.json.status,
                rev2DistinctFromRev1: rev2 !== p3.rev1,
                draftDidNotReplaceActiveBeforePublish:
                    draftCatalog.json.revisionId === p3.rev1 &&
                    draftCatalog.json.title === 'Phase 06I Editable Problem rev1',
                validateStatus: validate2.status,
                validateResultStatus: validate2.json.status,
                publishStatus: publish2.status,
                publishResultStatus: publish2.json.status,
            },
            afterEdit: {
                contestDetailStatus: eDetailAfterEdit.status,
                contestProblemAvailable: eAfterProblemEntry.available === true,
                contestProblemTitleIsRev2:
                    eAfterProblemEntry.title === 'Phase 06I Editable Problem rev2' &&
                    eAfterProblemEntry.title !== eBeforeProblemEntry.title,
                catalogActiveRevisionIsRev2: catalogAfterPublish.json.revisionId === rev2,
                catalogTitleIsRev2: catalogAfterPublish.json.title === 'Phase 06I Editable Problem rev2',
                oldRecordDetailStatus: eOldDetailAfterEdit.status,
                oldRecordStillRev1: eOldDetailAfterEdit.json.revisionId === p3.rev1,
                oldRecordSourceStillRev1: eOldDetailAfterEdit.json.source === p3.manifest.referenceSolutions.python,
                oldRecordVerdict: eOldDetailAfterEdit.json.verdict,
                oldRecordDigestMatchesRev1: eOldRowAfterEdit.codenavi.revisionDigest === p3.rev1Digest,
            },
            newSubmission: {
                admissionStatus: eNewSubmit.status,
                distinctRecordId: eNewRid !== eOldRid,
                verdict: eNewDetail.json.verdict,
                revisionMatchesRev2: eNewDetail.json.revisionId === rev2,
                sourceMatchesRev2: eNewDetail.json.source === manifest2.referenceSolutions.python,
                digestMatchesRev2: eNewRow.codenavi.revisionDigest === rev2Digest,
            },
            scoreboardAfterEdit: {
                status: eBoardAfterEdit.status,
                solved: eAfterRow.solved,
                attempts: eAfterRow.attempts,
                problemSolved: eAfterCell.solved,
                problemAttempts: eAfterCell.attempts,
                penaltyUnchanged: eAfterRow.penaltyMinutes === eBeforeRow.penaltyMinutes,
                secondSolveAfterFirstIgnoredByReplay:
                    eAfterRow.solved === 1 && eAfterRow.attempts === 1 && eAfterCell.attempts === 1,
                projectionAuthoritativeRecords: eBoardAfterEdit.json.projection.authoritativeRecords,
                storeFinishedSubmitRecords: p3StoreRows.length,
                recordsNotLost: p3StoreRows.length === 2 && eBoardAfterEdit.json.projection.authoritativeRecords === 2,
            },
            oldRecordStillRev1AfterNewSubmission: eOldDetailAfterNewSubmit.json.revisionId === p3.rev1,
            editMapping: {
                ok: editMapping.ok,
                violationCount: editMapping.violations.length,
                checks: editMapping.checks,
            },
            leakChecks: {
                publicBoardFrozenLeakCount: leakCounts.publicBoardFrozen,
                adminBoardFrozenLeakCount: leakCounts.adminBoardFrozen,
                contestDetailLeakCount: leakCounts.contestDetailE,
                boardEditLeakCount: leakCounts.boardE,
                catalogProblemLeakCount: leakCounts.catalogP3AfterRev2,
            },
            allSubChecksPass:
                editMapping.ok === true &&
                eOldDetailAfterEdit.json.revisionId === p3.rev1 &&
                eNewDetail.json.revisionId === rev2 &&
                eAfterProblemEntry.title === 'Phase 06I Editable Problem rev2' &&
                p3StoreRows.length === 2,
        };

        return {
            scopeLabel:
                'clean-HEAD offline local HTTP createApp (127.0.0.1 port 0, MemoryStore) + deterministic in-process python stdin_stdout fixture executor + pure contest simulation model',
            authoringSetup: {
                problemsCreated: 3,
                problemsValidated: 3,
                problemsPublished: 3,
                statuses: {
                    create: [p1.createStatus, p2.createStatus, p3.createStatus],
                    validate: [p1.validateStatus, p2.validateStatus, p3.validateStatus],
                    publish: [p1.publishStatus, p2.publishStatus, p3.publishStatus],
                },
            },
            httpSurface: {
                requestCount: stats.requests,
                serverErrorCount: stats.serverErrors,
                learnerCreateContestStatus: learnerCreate.status,
                learnerCreateContestCode: learnerCreate.json?.error?.code ?? null,
            },
            frozenScoreboard,
            nearDeadline,
            problemEdit,
            liveSubPartsProven: {
                frozenScoreboard:
                    frozenScoreboard.allSubChecksPass === true &&
                    frozenScoreboard.adminFullBoardDuringFreeze.frozenAchievementRevealed === true &&
                    frozenScoreboard.publicBoardAfterEnd.matchesSourceRecords === true,
                nearDeadlineSubmit:
                    nearDeadline.allSubChecksPass === true &&
                    nearDeadline.postDeadlineSubmit.excludedFromScoreboardProjection === true,
                problemEdit: problemEdit.allSubChecksPass === true && problemEdit.afterEdit.oldRecordStillRev1 === true,
            },
            method:
                'real HTTP createApp (MemoryStore, 127.0.0.1 port 0) with CSRF/Origin/session + header-injected clean-HEAD accounts; short real waits place events inside freeze/deadline windows; evidence stores only booleans, status codes, counts and equality flags',
        };
    } finally {
        await app.close().catch(() => {});
    }
}

function runPureModelProof() {
    const start = new Date('2026-01-01T10:00:00.000Z');
    const freeze = new Date('2026-01-01T11:00:00.000Z');
    const end = new Date('2026-01-01T12:00:00.000Z');
    const contest = { status: 'published', startAt: start, endAt: end, freezeAt: freeze };
    const offset = (base, delta) => new Date(+base + delta);

    const phaseChecks = {
        beforeStart: phaseAt(contest, offset(start, -1)) === CONTEST_PHASES.UPCOMING,
        atStart: phaseAt(contest, offset(start, 0)) === CONTEST_PHASES.RUNNING,
        beforeFreeze: phaseAt(contest, offset(freeze, -1)) === CONTEST_PHASES.RUNNING,
        atFreeze: phaseAt(contest, offset(freeze, 0)) === CONTEST_PHASES.FROZEN,
        beforeEnd: phaseAt(contest, offset(end, -1)) === CONTEST_PHASES.FROZEN,
        atEnd: phaseAt(contest, offset(end, 0)) === CONTEST_PHASES.ENDED,
        afterEnd: phaseAt(contest, offset(end, 1)) === CONTEST_PHASES.ENDED,
        archived: phaseAt({ ...contest, status: 'archived' }, offset(freeze, 0)) === CONTEST_PHASES.ARCHIVED,
        noFreezeContestNeverFrozen:
            phaseAt({ status: 'published', startAt: start, endAt: end, freezeAt: null }, offset(freeze, 0)) === CONTEST_PHASES.RUNNING,
    };
    assert.equal(Object.values(phaseChecks).every(Boolean), true, 'pure phase boundaries');

    const frozenView = projectionView(contest, offset(freeze, 1000), false);
    const fullView = projectionView(contest, offset(freeze, 1000), true);
    const endedView = projectionView(contest, offset(end, 1), false);
    const viewChecks = {
        frozenDuringFreeze: frozenView.frozen === true,
        frozenCutoffAtFreeze: frozenView.cutoffAtMs === +freeze,
        fullViewNotFrozen: fullView.frozen === false,
        fullCutoffAtEnd: fullView.cutoffAtMs === +end,
        endedViewNotFrozen: endedView.frozen === false,
        endedCutoffAtEnd: endedView.cutoffAtMs === +end,
    };
    assert.equal(Object.values(viewChecks).every(Boolean), true, 'pure projection view');

    const markers = ['MODEL_HIDDEN_INPUT', 'MODEL_REFERENCE'];
    const recordTimes = [
        offset(start, -1),
        offset(start, 0),
        offset(freeze, -1),
        offset(freeze, 0),
        offset(end, -1),
        offset(end, 0),
        offset(end, 1),
    ];
    const duringFreeze = offset(freeze, 1000);
    const publicFrozenFlags = recordTimes.map((t) => isRecordVisible(contest, t, duringFreeze, false));
    const staffFrozenFlags = recordTimes.map((t) => isRecordVisible(contest, t, duringFreeze, true));
    const publicEndedFlags = recordTimes.map((t) => isRecordVisible(contest, t, offset(end, 1), false));
    const beforeFreezeFlags = recordTimes.map((t) => isRecordVisible(contest, t, offset(freeze, -1), false));
    const inputRecords = recordTimes.map((t) => ({ createdAt: t, tag: 'r' }));
    const filtered = filterVisibleRecords(contest, inputRecords, duringFreeze, false);
    const frozenFlags = {
        publicDuringFreeze: publicFrozenFlags,
        staffDuringFreeze: staffFrozenFlags,
        publicAfterEnd: publicEndedFlags,
        publicBeforeFreeze: beforeFreezeFlags,
    };
    assert.deepEqual(publicFrozenFlags, [false, true, true, false, false, false, false]);
    assert.deepEqual(staffFrozenFlags, [false, true, true, true, true, false, false]);
    assert.deepEqual(publicEndedFlags, [false, true, true, true, true, false, false]);
    assert.deepEqual(beforeFreezeFlags, [false, true, true, true, true, false, false]);
    assert.equal(filtered.length, 2);
    assert.equal(inputRecords.length, 7);

    const noFreeze = { status: 'published', startAt: start, endAt: end, freezeAt: null };
    const deadlineAtEndMinus1 = deadlineDecision(contest, offset(end, -1));
    const deadlineAtEnd = deadlineDecision(contest, offset(end, 0));
    const deadlineAfterEnd = deadlineDecision(contest, offset(end, 1));
    const deadlineBeforeStart = deadlineDecision(noFreeze, offset(start, -1));
    const deadlineAtStart = deadlineDecision(noFreeze, offset(start, 0));
    const deadlineChecks = {
        endMinus1PhaseRunningOrFrozen:
            deadlineAtEndMinus1.phase === CONTEST_PHASES.FROZEN &&
            deadlineAtEndMinus1.registrationAllowed === true &&
            deadlineAtEndMinus1.recordScoringEligible === true &&
            deadlineAtEndMinus1.inContestWindow === true &&
            deadlineAtEndMinus1.marginToEndMs === 1,
        atEndClosed:
            deadlineAtEnd.phase === CONTEST_PHASES.ENDED &&
            deadlineAtEnd.registrationAllowed === false &&
            deadlineAtEnd.recordScoringEligible === false &&
            deadlineAtEnd.inContestWindow === false,
        afterEndClosed: deadlineAfterEnd.registrationAllowed === false && deadlineAfterEnd.recordScoringEligible === false,
        beforeStartRegistrationOpen:
            deadlineBeforeStart.phase === CONTEST_PHASES.UPCOMING &&
            deadlineBeforeStart.registrationAllowed === true &&
            deadlineBeforeStart.recordScoringEligible === false,
        atStartScoringOpen:
            deadlineAtStart.phase === CONTEST_PHASES.RUNNING &&
            deadlineAtStart.recordScoringEligible === true &&
            deadlineAtStart.inContestWindow === true,
    };
    assert.equal(Object.values(deadlineChecks).every(Boolean), true, 'pure deadline rule');

    const base = 1767261600000;
    const trustedAnchor = clockGuard({
        serverNow: new Date(base + 100 - 750),
        clientSentAt: new Date(base),
        clientReceivedAt: new Date(base + 200),
        maxSkewMs: 5000,
    });
    const edgeSkew = clockGuard({
        serverNow: new Date(base + 100 + 5000),
        clientSentAt: new Date(base),
        clientReceivedAt: new Date(base + 200),
        maxSkewMs: 5000,
    });
    const overSkew = clockGuard({
        serverNow: new Date(base + 100 + 5001),
        clientSentAt: new Date(base),
        clientReceivedAt: new Date(base + 200),
        maxSkewMs: 5000,
    });
    const slowRoundTrip = clockGuard({
        serverNow: new Date(base + 100),
        clientSentAt: new Date(base),
        clientReceivedAt: new Date(base + 5001),
        maxSkewMs: 5000,
        maxRoundTripMs: 5000,
    });
    const badServer = clockGuard({
        serverNow: 'not-a-date',
        clientSentAt: new Date(base),
        clientReceivedAt: new Date(base + 100),
    });
    const badClient = clockGuard({
        serverNow: new Date(base),
        clientSentAt: new Date(base + 100),
        clientReceivedAt: new Date(base),
    });
    const clockChecks = {
        trusted: trustedAnchor.trusted === true && trustedAnchor.reason === CLOCK_GUARD_REASONS.OK,
        deltaComputed: trustedAnchor.deltaMs === -750,
        roundTripComputed: trustedAnchor.roundTripMs === 200,
        edgeSkewTrusted: edgeSkew.trusted === true && edgeSkew.deltaMs === 5000,
        overSkewRejected: overSkew.trusted === false && overSkew.reason === CLOCK_GUARD_REASONS.SKEW_EXCEEDED,
        slowRoundTripRejected:
            slowRoundTrip.trusted === false && slowRoundTrip.reason === CLOCK_GUARD_REASONS.ROUND_TRIP_TOO_LARGE,
        badServerRejected:
            badServer.trusted === false && badServer.reason === CLOCK_GUARD_REASONS.INVALID_SERVER_TIME,
        badClientRejected:
            badClient.trusted === false && badClient.reason === CLOCK_GUARD_REASONS.INVALID_CLIENT_CLOCK,
    };
    assert.equal(Object.values(clockChecks).every(Boolean), true, 'pure clock guard');

    const validMapping = verifyEditMapping({
        oldBefore: { revisionId: 'rev-one', source: 'old-source' },
        oldAfter: { revisionId: 'rev-one', source: 'old-source' },
        newRecord: { revisionId: 'rev-two', source: 'new-source' },
        oldRevisionId: 'rev-one',
        newRevisionId: 'rev-two',
        activeRevisionId: 'rev-two',
        oldSource: 'old-source',
        newSource: 'new-source',
    });
    const driftedOld = verifyEditMapping({
        oldBefore: { revisionId: 'rev-one', source: 'old-source' },
        oldAfter: { revisionId: 'rev-two', source: 'old-source' },
        newRecord: { revisionId: 'rev-two', source: 'new-source' },
        oldRevisionId: 'rev-one',
        newRevisionId: 'rev-two',
        activeRevisionId: 'rev-two',
    });
    const wrongNew = verifyEditMapping({
        oldBefore: { revisionId: 'rev-one', source: 'old-source' },
        oldAfter: { revisionId: 'rev-one', source: 'old-source' },
        newRecord: { revisionId: 'rev-one', source: 'new-source' },
        oldRevisionId: 'rev-one',
        newRevisionId: 'rev-two',
        activeRevisionId: 'rev-one',
    });
    const editChecks = {
        validMappingOk: validMapping.ok === true && validMapping.violations.length === 0,
        validChecksAllTrue: Object.values(validMapping.checks).every(Boolean),
        detectsOldRevisionDrift:
            driftedOld.ok === false && driftedOld.violations.includes('oldKeptOriginalRevision'),
        detectsNewRevisionMismatch:
            wrongNew.ok === false &&
            wrongNew.violations.includes('newBoundToNewRevision') &&
            wrongNew.violations.includes('activeRevisionIsNew'),
        detectsNonDistinctRevisions:
            verifyEditMapping({
                oldBefore: { revisionId: 'same', source: 'x' },
                oldAfter: { revisionId: 'same', source: 'x' },
                newRecord: { revisionId: 'same', source: 'y' },
                oldRevisionId: 'same',
                newRevisionId: 'same',
                activeRevisionId: 'same',
            }).checks.revisionsDistinct === false,
    };
    assert.equal(Object.values(editChecks).every(Boolean), true, 'pure edit mapping');

    const cleanPayload = { board: [{ solved: true, attempts: 1 }], detail: { title: 'Contest' } };
    const leakyPayload = { board: [{ source: 'x MODEL_REFERENCE y' }], nested: [['ok', { deep: 'MODEL_HIDDEN_INPUT' }]] };
    const cleanReport = leakCheck(cleanPayload, markers);
    const leakyReport = leakCheck(leakyPayload, markers);
    const leakChecks = {
        cleanPayloadClean: cleanReport.clean === true && cleanReport.leakCount === 0,
        detectsNestedReferenceLeak: leakyReport.clean === false && leakyReport.leaks.includes('MODEL_REFERENCE'),
        detectsDeepHiddenInputLeak: leakyReport.leaks.includes('MODEL_HIDDEN_INPUT'),
        bothMarkersFound: leakyReport.leakCount === 2,
        emptyMarkerListQuiet: findForbiddenMarkers(leakyPayload, []).length === 0,
        emptyStringMarkerIgnored: findForbiddenMarkers({ a: 'x' }, ['', 'x']).length === 1,
    };
    assert.equal(Object.values(leakChecks).every(Boolean), true, 'pure leak checker');

    const modelOk =
        Object.values(phaseChecks).every(Boolean) &&
        Object.values(viewChecks).every(Boolean) &&
        Object.values(deadlineChecks).every(Boolean) &&
        Object.values(clockChecks).every(Boolean) &&
        Object.values(editChecks).every(Boolean) &&
        Object.values(leakChecks).every(Boolean);

    return {
        scopeLabel: 'pure module tests/spec-models/domain/contest-simulation-model.mjs (0 imports, 0 DOM globals) evaluated at fixed dates',
        modelOk,
        phaseChecks,
        viewChecks,
        frozenFlags,
        deadlineChecks,
        clockChecks,
        editChecks,
        leakChecks,
    };
}

export async function runAudit(options = {}) {
    const rootDir = resolve(options.rootDir || ROOT);
    const { createApp } = await import(pathToFileURL(join(rootDir, 'apps/api/src/app.ts')).href);
    const { ObjectId } = await import(pathToFileURL(join(rootDir, 'apps/api/src/platform/store.ts')).href);
    const { buildUser } = await import(pathToFileURL(join(rootDir, 'apps/api/src/domain/constants.ts')).href);

    const pureModel = runPureModelProof();
    const contestSimulation = await runContestSimulation({ rootDir, createApp, ObjectId, buildUser });

    const summary = {
        scopeLabel:
            'clean-HEAD offline local: real MemoryStore HTTP createApp (127.0.0.1 port 0, CSRF/Origin/session) + deterministic in-process fixture executor + pure contest simulation model; no Docker, no external Mongo, no Spring live',
        contestSimulation,
        pureModel,
        boundaries: {
            humanStudy: 'NOT_RUN_HUMAN_STUDY',
            ownerSignOff: 'PENDING_HUMAN',
            springLiveServer: 'NOT_RUN_SPRING_LIVE',
            externalSandboxLinux: 'NOT_RUN_EXTERNAL_SANDBOX',
            ciGithubActions: 'NOT_RUN_CI',
            g6Certification: 'NOT_RUN',
            physicalDevice: 'NOT_RUN',
            screenReader: 'NOT_RUN_SCREEN_READER',
            productionMongoUsed: false,
            dockerUsed: false,
            port8888Used: false,
            springLiveUsed: false,
            adbUsed: false,
            fixtureExecutorUsed: true,
            realSandboxUsed: false,
            productionWorkingTreeTouched: false,
        },
    };
    const doc = {
        schemaVersion: 1,
        evidenceClass: summary.scopeLabel,
        summary,
    };
    const serialized = JSON.stringify(doc);
    assert.ok(!/\u1eddI|\u1edfI/.test(serialized), 'evidence must not contain forbidden sequence');
    const evidenceLeakCount = leakCheck(doc, [
        'TC06I_P1_HIDDEN_INPUT',
        'TC06I_P1_HIDDEN_EXPECTED',
        'TC06I_P1_REF_AC',
        'TC06I_P1_MUTANT_WA',
        'TC06I_P2_HIDDEN_INPUT',
        'TC06I_P2_HIDDEN_EXPECTED',
        'TC06I_P2_REF_AC',
        'TC06I_P2_MUTANT_WA',
        'TC06I_P3_HIDDEN_INPUT',
        'TC06I_P3_HIDDEN_EXPECTED',
        'TC06I_P3_REF_AC',
        'TC06I_P3_MUTANT_WA',
        'TC06I_P3R2_HIDDEN_INPUT',
        'TC06I_P3R2_HIDDEN_EXPECTED',
        'TC06I_P3R2_REF_AC',
        'TC06I_P3R2_MUTANT_WA',
    ]).leakCount;
    assert.equal(evidenceLeakCount, 0, 'evidence must not leak private markers');
    doc.summary.contestSimulation.problemEdit.leakChecks.evidenceLeakCount = evidenceLeakCount;
    return doc;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const outIdx = process.argv.indexOf('--out');
    const outDir = outIdx >= 0 ? process.argv[outIdx + 1] : ROOT;
    const rootIdx = process.argv.indexOf('--root');
    const rootDir = rootIdx >= 0 ? process.argv[rootIdx + 1] : ROOT;
    const doc = await runAudit({ rootDir });
    const target = join(outDir, EVIDENCE_REL);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, serializeCanonical(doc), 'utf8');
    console.log(`CONTEST_SIMULATION_PHASE06_EVIDENCE_WRITTEN ${target}`);
}
