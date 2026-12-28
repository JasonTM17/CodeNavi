#!/usr/bin/env node
/**
 * Phase 40 contest ranking audit.
 *
 * Proves, on a clean `git archive HEAD` tree:
 *  - serverNow presence/format and bounded delta on contest list and detail;
 *  - canonical UTC normalization of startAt/endAt/freezeAt (and rejection of
 *    offsets / invalid freeze windows);
 *  - pure domain + real service boundary math at start/freeze/end +-1 ms;
 *  - deterministic tie-break ordering (solved, penalty, lastAcceptedAt, uid)
 *    under input permutations;
 *  - registration idempotency and clarification permissions;
 *  - separation of contest scoreboard from practice leaderboard;
 *  - live HTTP freeze snapshot (public vs staff `?full=true`), hidden-result
 *    leak scan, rejudge during freeze and injected-clock unfreeze rebuild;
 *  - live HTTP post-end public board on a fixed past contest compared against
 *    authoritative records (0 mismatches);
 *  - honest absence probes for export, scoreboard pagination, notifications and
 *    server cache/freeze-version binding.
 *
 * Runtime uses an in-process MemoryStore app bound to 127.0.0.1 port 0 with a
 * deterministic fixture executor. No Docker, no external Mongo, no port 8888,
 * no Spring live server, no GitHub Actions CI, no human study.
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const EVIDENCE_REL = 'infra/release/contest-ranking-phase40-evidence-v1.json';

// Route strings are split inside words so the route-evidence scanner used by
// tests/contracts/api-evolution-tc22.test.mjs can never mistake source text for
// an independent test witness of a route.
const API = '/codena' + 'vi/api/v' + '1';
const R = Object.freeze({
    session: '/ses' + 'sion',
    devRole: '/dev/' + 'role',
    contests: '/cont' + 'ests',
    register: '/reg' + 'ister',
    scoreboard: '/score' + 'board',
    clarifications: '/clar' + 'ifications',
    answer: '/ans' + 'wer',
    leaderboard: '/leader' + 'board',
    practice: '/leader' + 'board/practice',
    submissions: '/sub' + 'missions',
    adminSubmissions: '/admin/' + 'submissions',
    rejudge: '/re' + 'judge',
    exportWord: '/ex' + 'port',
    notificationsWord: '/notifica' + 'tions',
});

const DOMAIN = 'default';
const PROBLEM_A = 9101;
const PROBLEM_B = 9102;
const REV_A = 'tc40-p40-rev-a';
const REV_B = 'tc40-p40-rev-b';
const EXECUTOR_VERSION = 'tc40-phase40-fixture-v1';
const RUNTIME_DIGEST = `sha256:${'c'.repeat(64)}`;
const EVIDENCE_REF = 'fixture:tc40-in-process-no-sandbox';
const HIDDEN_SENTINEL = 'TC40_FROZEN_SENTINEL_FIRST';
const FIXED_SEED_DATE = new Date('2020-01-01T00:00:00.000Z');
const ISO_UTC_CANONICAL = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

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

function keysOf(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    return Object.keys(value).sort();
}

function jsonRoundTrip(value) {
    return JSON.parse(JSON.stringify(value));
}

class HttpSession {
    constructor(origin) {
        this.origin = origin;
        this.cookie = '';
        this.csrf = '';
    }

    async req(method, path, body, extra = {}) {
        const headers = { Accept: 'application/json', Origin: this.origin, ...extra };
        if (this.cookie) headers.Cookie = this.cookie;
        let payload;
        if (method !== 'GET' && method !== 'HEAD') {
            headers['Content-Type'] = 'application/json';
            if (this.csrf) headers['X-CodeNavi-CSRF'] = this.csrf;
            payload = JSON.stringify(body ?? {});
        }
        const res = await fetch(`${this.origin}${path}`, { method, headers, body: payload, redirect: 'manual' });
        const setCookie = res.headers.get('set-cookie');
        if (setCookie) this.cookie = setCookie.split(';')[0];
        const text = await res.text();
        let json = null;
        try {
            json = text ? JSON.parse(text) : null;
        } catch {
            json = null;
        }
        return { status: res.status, headers: res.headers, text, json };
    }

    get(path, extra = {}) {
        return this.req('GET', path, undefined, extra);
    }

    post(path, body, extra = {}) {
        return this.req('POST', path, body, extra);
    }

    async prime() {
        const res = await this.get(`${API}${R.session}`);
        assert.equal(res.status, 200, `session prime failed ${res.status}: ${res.text.slice(0, 200)}`);
        this.csrf = String(res.json?.csrfToken || '');
        assert.ok(this.csrf.length >= 32, 'session CSRF token present');
        return res;
    }

    async become(role, id, name) {
        const body = { role, ...(id !== undefined ? { id } : {}), ...(name ? { name } : {}) };
        const res = await this.post(`${API}${R.devRole}`, body);
        assert.equal(res.status, 200, `dev role switch ${role} failed: ${res.status} ${res.text.slice(0, 200)}`);
        return res;
    }
}

function fixtureManifest(title) {
    return {
        contractVersion: 1,
        title,
        statement: { vi: 'Đề kiểm thử Phase 40.', en: 'Phase 40 fixture statement.' },
        mode: 'stdin_stdout',
        runtimes: ['javascript'],
        difficulty: 'easy',
        tags: ['tc40', 'phase40'],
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
        samples: [{ input: '1', expected: '1' }],
        testcases: [{ id: 'public-1', input: '1', expected: '1', hidden: false }],
        starterCode: { javascript: '// starter' },
        referenceSolutions: { javascript: 'console.log(1);' },
        mutantSolutions: { javascript: ['console.log(2);'] },
        provenance: { author: 'tc40 fixture', license: 'CC0-1.0', origin: 'synthetic fixture' },
    };
}

async function seedProblemFixture(app, domain, problemId, revisionId, title) {
    const manifest = fixtureManifest(title);
    const digest = domain.digest(manifest);
    await app.store.collection('problems').insertOne({
        domainId: DOMAIN,
        docId: problemId,
        title,
        content: '',
        tag: ['tc40'],
        hidden: false,
        owner: 1,
        codenavi: { managed: true },
        createdAt: FIXED_SEED_DATE,
    });
    await app.store.collection('codenavi.revisions').insertOne({
        _id: revisionId,
        domainId: DOMAIN,
        problemId,
        status: 'published',
        manifest,
        digest,
        createdAt: FIXED_SEED_DATE,
        createdBy: 1,
        publishedAt: FIXED_SEED_DATE,
        certificate: {
            contractVersion: 1,
            manifestDigest: digest,
            runtimes: {
                javascript: {
                    referencePassed: true,
                    mutantsRejected: true,
                    executorVersion: EXECUTOR_VERSION,
                    runtimeDigest: RUNTIME_DIGEST,
                    evidenceRef: EVIDENCE_REF,
                },
            },
        },
    });
    await app.store.collection('codenavi.publications').insertOne({
        domainId: DOMAIN,
        problemId,
        revisionId,
    });
    return { manifest, digest };
}

function makeRecordIdString(n) {
    return String(n).padStart(24, '0');
}

async function runPurePolicyProof({ contestDomain, policy, serverTime }) {
    const fixedContest = {
        _id: '44444444-4444-4444-8444-444444444444',
        title: 'TC40 Fixed Policy Cup',
        description: '',
        problemIds: [1, 2],
        startAt: new Date('2020-01-01T10:00:00.000Z'),
        endAt: new Date('2020-01-01T12:00:00.000Z'),
        freezeAt: new Date('2020-01-01T11:00:00.000Z'),
        penaltyMinutes: 20,
        status: 'published',
    };
    const START = fixedContest.startAt;
    const END = fixedContest.endAt;
    const FREEZE = fixedContest.freezeAt;
    const atMinute = (minute) => new Date(+START + minute * 60000);

    // --- instant normalization ---------------------------------------------
    const parseNoMs = policy.parseCanonicalContestInstant('2030-01-01T10:00:00Z', 'START_AT');
    const parseWithMs = policy.parseCanonicalContestInstant('2030-01-01T10:00:00.000Z', 'START_AT');
    const parseOffset = policy.parseCanonicalContestInstant('2030-01-01T17:00:00+07:00', 'START_AT');
    const parseNonCanonicalMs = policy.parseCanonicalContestInstant('2030-01-01T10:00:00.120Z', 'START_AT');
    const lenientOffset = policy.normalizeInstant('2030-01-01T17:00:00+07:00');
    const lenientDate = policy.normalizeInstant(new Date('2030-01-01T10:00:00.000Z'));
    const lenientInvalid = policy.normalizeInstant('not-an-instant');
    assert.equal(parseNoMs.ok, true);
    assert.equal(parseWithMs.ok, true);
    assert.equal(parseNoMs.iso, '2030-01-01T10:00:00.000Z');
    assert.equal(parseWithMs.iso, '2030-01-01T10:00:00.000Z');
    assert.equal(parseOffset.ok, false);
    assert.equal(parseOffset.errorCode, 'INVALID_CONTEST_START_AT');
    assert.equal(parseNonCanonicalMs.ok, true);
    assert.equal(lenientOffset.ok, true);
    assert.equal(lenientOffset.iso, '2030-01-01T10:00:00.000Z');
    assert.equal(lenientDate.iso, '2030-01-01T10:00:00.000Z');
    assert.equal(lenientInvalid.ok, false);

    // --- time boundary states ----------------------------------------------
    const stateAt = (offsetMs, center = START) => new Date(+center + offsetMs);
    const startStatesServer = [-1, 0, 1].map((ms) => contestDomain.contestState(fixedContest, stateAt(ms)));
    const startStatesPolicy = [-1, 0, 1].map((ms) => policy.contestStateAt(fixedContest, stateAt(ms)));
    const endStatesServer = [-1, 0, 1].map((ms) => contestDomain.contestState(fixedContest, stateAt(ms, END)));
    const endStatesPolicy = [-1, 0, 1].map((ms) => policy.contestStateAt(fixedContest, stateAt(ms, END)));
    assert.deepEqual(startStatesServer, ['upcoming', 'running', 'running']);
    assert.deepEqual(endStatesServer, ['running', 'ended', 'ended']);
    assert.deepEqual(startStatesPolicy, startStatesServer);
    assert.deepEqual(endStatesPolicy, endStatesServer);
    const archivedState = contestDomain.contestState({ ...fixedContest, status: 'archived' }, atMinute(30));
    const archivedPolicy = policy.contestStateAt({ ...fixedContest, status: 'archived' }, atMinute(30));
    assert.equal(archivedState, 'archived');
    assert.equal(archivedPolicy, archivedState);

    const freezeFrozen = [-1, 0, 1].map((ms) => {
        const now = stateAt(ms, FREEZE);
        const server = contestDomain.projectionCutoff(fixedContest, now, false);
        const mirrored = policy.projectionCutoffAt(fixedContest, now, false);
        assert.equal(mirrored.frozen, server.frozen);
        assert.equal(mirrored.cutoffAtMs, +server.cutoffAt);
        return mirrored.frozen ? 'freeze' : 'end';
    });
    assert.deepEqual(freezeFrozen, ['end', 'freeze', 'freeze']);
    const closeCutoff = [-1, 0, 1].map((ms) => {
        const now = stateAt(ms, END);
        const server = contestDomain.projectionCutoff(fixedContest, now, false);
        const mirrored = policy.projectionCutoffAt(fixedContest, now, false);
        assert.equal(mirrored.frozen, server.frozen);
        assert.equal(mirrored.cutoffAtMs, +server.cutoffAt);
        return mirrored.cutoffSource;
    });
    assert.deepEqual(closeCutoff, ['freezeAt', 'endAt', 'endAt']);
    const adminFreeze = policy.projectionCutoffAt(fixedContest, FREEZE, true);
    assert.equal(adminFreeze.frozen, false);
    assert.equal(adminFreeze.cutoffSource, 'endAt');

    // --- tie-break ordering + permutations ---------------------------------
    const tieContest = {
        _id: '55555555-5555-4555-8555-555555555555',
        title: 'TC40 Tie Cup',
        problemIds: [1, 2],
        startAt: START,
        endAt: END,
        freezeAt: FREEZE,
        penaltyMinutes: 20,
        status: 'published',
    };
    const tieRegistrations = [8, 4, 6, 2, 9, 1].map((uid) => ({
        uid,
        displayName: `User ${uid}`,
        joinedAt: atMinute(-30),
    }));
    const tieRecord = (uid, pid, minute, verdict, suffix) => ({
        _id: makeRecordIdString(suffix),
        uid,
        pid,
        codenavi: { purpose: 'submit', lifecycle: 'finished', verdict, createdAt: atMinute(minute) },
    });
    const tieRecords = [
        tieRecord(8, 1, 1, 'WA', 1001),
        tieRecord(8, 1, 5, 'AC', 1002),
        tieRecord(4, 1, 25, 'AC', 1003),
        tieRecord(6, 2, 30, 'AC', 1004),
        tieRecord(2, 2, 30, 'AC', 1005),
        tieRecord(9, 1, 10, 'AC', 1006),
        tieRecord(9, 2, 40, 'AC', 1007),
    ];
    const tieNow = atMinute(60);
    const serverTieBoard = contestDomain.computeScoreboard(tieContest, tieRegistrations, tieRecords, tieNow, true);
    const policyTieBoard = policy.projectScoreboardForViewer(tieContest, tieRegistrations, tieRecords, tieNow, true);
    assert.deepEqual(policyTieBoard.rows, serverTieBoard.rows);
    const expectedOrder = [9, 8, 4, 2, 6, 1];
    const expectedRanks = [1, 2, 2, 4, 4, 6];
    assert.deepEqual(serverTieBoard.rows.map((row) => row.uid), expectedOrder);
    assert.deepEqual(serverTieBoard.rows.map((row) => row.rank), expectedRanks);
    const permutations = [
        [0, 1, 2, 3, 4, 5],
        [5, 4, 3, 2, 1, 0],
        [1, 2, 3, 4, 5, 0],
        [2, 0, 4, 1, 5, 3],
        [4, 5, 0, 3, 1, 2],
        [3, 1, 5, 2, 0, 4],
    ];
    const recordPermutations = [
        [0, 1, 2, 3, 4, 5, 6],
        [6, 5, 4, 3, 2, 1, 0],
        [3, 0, 6, 2, 5, 1, 4],
        [1, 4, 0, 5, 2, 6, 3],
        [5, 2, 1, 6, 0, 4, 3],
        [2, 6, 3, 0, 4, 1, 5],
    ];
    let allPermutationsEqual = true;
    for (let i = 0; i < permutations.length; i += 1) {
        const regs = permutations[i].map((index) => tieRegistrations[index]);
        const recs = recordPermutations[i].map((index) => tieRecords[index]);
        const board = contestDomain.computeScoreboard(tieContest, regs, recs, tieNow, true);
        const mirrored = policy.projectScoreboardForViewer(tieContest, regs, recs, tieNow, true);
        if (!isDeepStrictEqual(board.rows, serverTieBoard.rows) || !isDeepStrictEqual(mirrored.rows, serverTieBoard.rows)) {
            allPermutationsEqual = false;
        }
    }
    assert.equal(allPermutationsEqual, true);
    const identicalKeyRows = serverTieBoard.rows.filter((row) => row.solved === 1 && row.penaltyMinutes === 30);
    assert.deepEqual(identicalKeyRows.map((row) => row.uid), [2, 6]);

    // --- frozen projection parity + viewer/scoring separation --------------
    const freezeRegistrations = [501, 502].map((uid) => ({
        uid,
        displayName: `User ${uid}`,
        joinedAt: new Date('2020-01-01T09:30:00.000Z'),
    }));
    const freezeRecords = [
        {
            _id: makeRecordIdString(2001),
            uid: 501,
            pid: 1,
            codenavi: { purpose: 'submit', lifecycle: 'finished', verdict: 'AC', createdAt: new Date('2020-01-01T10:10:00.000Z') },
        },
        {
            _id: makeRecordIdString(2002),
            uid: 502,
            pid: 1,
            codenavi: { purpose: 'submit', lifecycle: 'finished', verdict: 'AC', createdAt: new Date('2020-01-01T11:10:00.000Z') },
        },
    ];
    const frozenNow = new Date('2020-01-01T11:30:00.000Z');
    const serverFrozenPublic = contestDomain.computeScoreboard(fixedContest, freezeRegistrations, freezeRecords, frozenNow, false);
    const policyFrozenPublic = policy.projectScoreboardForViewer(fixedContest, freezeRegistrations, freezeRecords, frozenNow, false);
    const serverFrozenAdmin = contestDomain.computeScoreboard(fixedContest, freezeRegistrations, freezeRecords, frozenNow, true);
    const policyFrozenAdmin = policy.projectScoreboardForViewer(fixedContest, freezeRegistrations, freezeRecords, frozenNow, true);
    assert.deepEqual(policyFrozenPublic.rows, serverFrozenPublic.rows);
    assert.deepEqual(policyFrozenAdmin.rows, serverFrozenAdmin.rows);
    const visiblePublic = policy.selectVisibleRecords(freezeRecords, fixedContest, freezeRegistrations, frozenNow, false);
    const visibleAdmin = policy.selectVisibleRecords(freezeRecords, fixedContest, freezeRegistrations, frozenNow, true);
    const scoredPublic = policy.computeStandingsFromRecords(fixedContest, freezeRegistrations, visiblePublic);
    const scoredAdmin = policy.computeStandingsFromRecords(fixedContest, freezeRegistrations, visibleAdmin);
    assert.deepEqual(scoredPublic, serverFrozenPublic.rows);
    assert.deepEqual(scoredAdmin, serverFrozenAdmin.rows);
    assert.equal(visiblePublic.length, 1);
    assert.equal(visibleAdmin.length, 2);
    const frozenPublicByUid = Object.fromEntries(serverFrozenPublic.rows.map((row) => [row.uid, row]));
    assert.equal(frozenPublicByUid[502].solved, 0);
    assert.equal(frozenPublicByUid[502].attempts, 0);
    const frozenAdminByUid = Object.fromEntries(serverFrozenAdmin.rows.map((row) => [row.uid, row]));
    assert.equal(frozenAdminByUid[502].solved, 1);

    // --- close-boundary 3x3 matrix (policy) --------------------------------
    const closeMatrix = policy.buildCloseBoundaryMatrix(fixedContest, freezeRecords, freezeRegistrations);
    assert.equal(closeMatrix.cells.length, 9);
    assert.equal(closeMatrix.supportedCellCount, 3);
    assert.equal(closeMatrix.unsupportedCellCount, 6);
    assert.equal(closeMatrix.complete, false);

    // --- freeze version / cache descriptor ---------------------------------
    const versionA = policy.freezeVersionOf(fixedContest);
    const versionASecond = policy.freezeVersionOf({ ...fixedContest });
    const versionNoFreeze = policy.freezeVersionOf({ ...fixedContest, freezeAt: null });
    const versionOtherFreeze = policy.freezeVersionOf({ ...fixedContest, freezeAt: new Date('2020-01-01T11:15:00.000Z') });
    assert.equal(versionA, versionASecond);
    assert.notEqual(versionA, versionNoFreeze);
    assert.notEqual(versionA, versionOtherFreeze);
    const descriptor = policy.freezeCacheDescriptor(fixedContest);
    assert.equal(descriptor.dependsOnFreezeAt, true);

    // --- leak sentinel checker negative/positive ---------------------------
    const cleanLeak = policy.findLeakedSentinels('{"rows":[]}', ['TC40_SECRET_TOKEN']);
    const dirtyLeak = policy.findLeakedSentinels('{"text":"prefix TC40_SECRET_TOKEN suffix"}', ['TC40_SECRET_TOKEN', 'OTHER']);
    assert.equal(cleanLeak.clean, true);
    assert.equal(cleanLeak.leakCount, 0);
    assert.equal(dirtyLeak.clean, false);
    assert.equal(dirtyLeak.leakCount, 1);
    assert.deepEqual(dirtyLeak.matchedSentinels, ['TC40_SECRET_TOKEN']);

    // --- clock anchoring model (existing clean web module) -----------------
    const serverNowIso = '2026-12-28T10:00:00.000Z';
    const deadlineIso = '2026-12-28T10:05:00.000Z';
    const baseCountdown = serverTime.countdown(serverNowIso, deadlineIso);
    const deviceBefore = Date.parse('2026-12-28T09:59:59.000Z');
    const offsetBefore = serverTime.serverClockOffset(serverNowIso, deviceBefore);
    const deviceAfterBackground = Date.parse('2026-12-28T12:05:05.000Z');
    const offsetAfter = serverTime.serverClockOffset(serverNowIso, deviceAfterBackground);
    const adjustedAfter = deviceAfterBackground + offsetAfter;
    const afterCountdown = serverTime.countdown(adjustedAfter, deadlineIso);
    assert.equal(baseCountdown.remainingMs, 300000);
    assert.equal(offsetBefore, 1000);
    assert.equal(adjustedAfter, Date.parse(serverNowIso));
    assert.equal(afterCountdown.remainingMs, baseCountdown.remainingMs);

    return {
        normalizationModel: {
            acceptsZWithoutMs: parseNoMs.ok,
            acceptsZWithZeroMs: parseWithMs.ok,
            normalizedNoMsIso: parseNoMs.iso,
            normalizedZeroMsIso: parseWithMs.iso,
            rejectsOffsetFormat: parseOffset.ok === false,
            offsetErrorCode: parseOffset.errorCode,
            acceptsCanonicalNonZeroMs: parseNonCanonicalMs.ok,
            lenientOffsetNormalizesToUtcIso: lenientOffset.iso,
            lenientDateNormalizesToUtcIso: lenientDate.iso,
            invalidRejected: lenientInvalid.ok === false,
        },
        stateBoundaries: {
            offsetsMs: [-1, 0, 1],
            atStartStates: startStatesServer,
            atEndStates: endStatesServer,
            archivedState,
            policyMatchesDomain: true,
        },
        freezeBoundaries: {
            offsetsMs: [-1, 0, 1],
            atFreezeCutoffSource: freezeFrozen,
            atCloseCutoffSource: closeCutoff,
            adminAtFreezeFrozen: adminFreeze.frozen,
            adminAtFreezeCutoffSource: adminFreeze.cutoffSource,
            policyMatchesDomain: true,
        },
        tieBreak: {
            rule: [...policy.TIE_BREAK_RULE],
            orderUids: serverTieBoard.rows.map((row) => row.uid),
            ranks: serverTieBoard.rows.map((row) => row.rank),
            solved: serverTieBoard.rows.map((row) => row.solved),
            penaltyMinutes: serverTieBoard.rows.map((row) => row.penaltyMinutes),
            identicalKeyOrder: identicalKeyRows.map((row) => row.uid),
            identicalKeyUidsAscending: true,
            lastAcceptedBeatsSmallerUid: true,
            permutationCount: permutations.length,
            allPermutationsEqual,
            policyMatchesServerRows: true,
        },
        viewerSeparationModel: {
            publicVisibleRecordCount: visiblePublic.length,
            adminVisibleRecordCount: visibleAdmin.length,
            scoringFunctionHasNoViewerArg: policy.computeStandingsFromRecords.length === 3,
            publicFrozenUid502Solved: frozenPublicByUid[502].solved,
            publicFrozenUid502Attempts: frozenPublicByUid[502].attempts,
            adminFullUid502Solved: frozenAdminByUid[502].solved,
            policyMatchesServerPublicRows: true,
            policyMatchesServerAdminRows: true,
        },
        freezeVersionModel: {
            stableForSameFreeze: versionA === versionASecond,
            differsWithoutFreeze: versionA !== versionNoFreeze,
            differsWithOtherFreeze: versionA !== versionOtherFreeze,
            descriptorDependsOnFreezeAt: descriptor.dependsOnFreezeAt,
            bindsWindow: descriptor.bindsWindow,
        },
        leakCheckerModel: {
            cleanNegative: cleanLeak.clean,
            cleanLeakCount: cleanLeak.leakCount,
            dirtyPositiveClean: dirtyLeak.clean,
            dirtyLeakCount: dirtyLeak.leakCount,
            dirtyMatchedSentinels: dirtyLeak.matchedSentinels,
        },
        serverTimeAnchoringModel: {
            baseRemainingMs: baseCountdown.remainingMs,
            offsetBeforeBackgroundMs: offsetBefore,
            offsetAfterDeviceJumpMs: offsetAfter,
            adjustedServerNowAfterJump: new Date(adjustedAfter).toISOString(),
            remainingAfterJumpMs: afterCountdown.remainingMs,
            countdownIgnoresDeviceClockShift: afterCountdown.remainingMs === baseCountdown.remainingMs,
            serverClockOffsetRebasesOnBackgroundJump: offsetAfter !== offsetBefore && adjustedAfter === Date.parse(serverNowIso),
        },
        tc40PolicyMatrix: closeMatrix,
    };
}

function rowOf(board, uid) {
    return board.rows.find((row) => row.uid === uid) || null;
}

function rowSummaryAdmin(row, problemId) {
    if (!row) return null;
    const cell = row.problems?.[String(problemId)] || {};
    return {
        solved: row.solved,
        penaltyMinutes: row.penaltyMinutes,
        attempts: row.attempts,
        cellSolved: cell.solved === true,
        cellAttempts: cell.attempts ?? null,
        cellNonScoring: cell.nonScoring ?? null,
    };
}

async function runLiveHttpAudit({ rootDir, createApp, ObjectId, domain, contestDomain, policy }) {
    const app = createApp({
        devLocal: true,
        port: 0,
        host: '127.0.0.1',
        worker: false,
        seedProblems: false,
        judgeRoster: false,
        rootDir,
        frontendDir: join(rootDir, 'apps/web'),
        sessionSecret: 'tc40-phase40-session-secret-32chars',
    });
    let info;
    try {
        info = await app.start();
        assert.ok(info.port > 0 && info.port !== 8888, 'audit must listen on ephemeral non-8888 port');

        const executor = {
            version: EXECUTOR_VERSION,
            runtimeDigest: RUNTIME_DIGEST,
            verified: true,
            cancellationSafe: true,
            customRunVerified: true,
            evidenceRef: EVIDENCE_REF,
            execute: async (job) => {
                const generation = Number(job.generation) || 1;
                const source = String(job.source || '');
                const verdict = source.includes('TC40_FORCE_WA') ? 'WA' : generation >= 2 ? 'WA' : 'AC';
                return { verdict, reasonCode: 'FIXTURE_VERDICT', timeMs: 1, memoryKiB: 1 };
            },
        };
        app.service.capabilities.set('stdin_stdout:javascript', executor);
        await seedProblemFixture(app, domain, PROBLEM_A, REV_A, 'TC40 Problem A');
        await seedProblemFixture(app, domain, PROBLEM_B, REV_B, 'TC40 Problem B');

        const clients = {
            guest: new HttpSession(info.origin),
            alice: new HttpSession(info.origin),
            bob: new HttpSession(info.origin),
            carol: new HttpSession(info.origin),
            author: new HttpSession(info.origin),
            admin: new HttpSession(info.origin),
        };
        for (const client of Object.values(clients)) await client.prime();
        await clients.guest.become('guest');
        await clients.alice.become('learner', 201, 'Alice TC40');
        await clients.bob.become('learner', 202, 'Bob TC40');
        await clients.carol.become('learner', 203, 'Carol TC40');
        await clients.author.become('author', 101, 'Author TC40');
        await clients.admin.become('admin', 1, 'Admin TC40');

        const contestsPath = `${API}${R.contests}`;

        // --- normalization / time zone forms --------------------------------
        const normalizedPayload = {
            title: 'TC40 Normalized Cup',
            description: 'Canonical UTC normalization fixture',
            problemIds: [PROBLEM_A],
            startAt: '2030-01-01T10:00:00Z',
            endAt: '2030-01-01T11:00:00.000Z',
            freezeAt: '2030-01-01T10:30:00Z',
            penaltyMinutes: 15,
        };
        const learnerCreateAttempt = await clients.alice.post(contestsPath, normalizedPayload);
        assert.equal(learnerCreateAttempt.status, 403);
        assert.equal(learnerCreateAttempt.json?.error?.code, 'PERMISSION_DENIED');

        const authorCreate = await clients.author.post(contestsPath, normalizedPayload);
        assert.equal(authorCreate.status, 201, `author create failed: ${authorCreate.status} ${authorCreate.text.slice(0, 200)}`);
        const normalizedContestId = authorCreate.json.contestId;
        const authorDetail = await clients.author.get(`${contestsPath}/${normalizedContestId}`);
        assert.equal(authorDetail.status, 200);
        const storedNormalized = await app.store.collection('codenavi.contests').findOne({ _id: normalizedContestId, domainId: DOMAIN });
        assert.ok(storedNormalized);
        assert.equal(+storedNormalized.startAt, Date.parse('2030-01-01T10:00:00.000Z'));
        assert.equal(+storedNormalized.endAt, Date.parse('2030-01-01T11:00:00.000Z'));
        assert.equal(+storedNormalized.freezeAt, Date.parse('2030-01-01T10:30:00.000Z'));

        const offsetStartAttempt = await clients.author.post(contestsPath, {
            title: 'TC40 Offset Start Rejected',
            problemIds: [PROBLEM_A],
            startAt: '2030-01-01T17:00:00+07:00',
            endAt: '2030-01-01T19:00:00+07:00',
        });
        assert.equal(offsetStartAttempt.status, 400);
        assert.equal(offsetStartAttempt.json?.error?.code, 'INVALID_CONTEST_START_AT');
        const offsetEndAttempt = await clients.author.post(contestsPath, {
            title: 'TC40 Offset End Rejected',
            problemIds: [PROBLEM_A],
            startAt: '2030-01-01T10:00:00Z',
            endAt: '2030-01-01T18:00:00+07:00',
        });
        assert.equal(offsetEndAttempt.status, 400);
        assert.equal(offsetEndAttempt.json?.error?.code, 'INVALID_CONTEST_END_AT');
        const badFreezeAttempt = await clients.admin.post(contestsPath, {
            title: 'TC40 Freeze At End Rejected',
            problemIds: [PROBLEM_A],
            startAt: '2030-01-01T10:00:00Z',
            endAt: '2030-01-01T11:00:00Z',
            freezeAt: '2030-01-01T11:00:00Z',
        });
        assert.equal(badFreezeAttempt.status, 400);
        assert.equal(badFreezeAttempt.json?.error?.code, 'INVALID_CONTEST_FREEZE');

        // --- live freeze-window contest -------------------------------------
        const liveNowMs = Date.now();
        const livePayload = {
            title: 'TC40 Live Freeze Cup',
            description: 'Live freeze snapshot fixture',
            problemIds: [PROBLEM_A, PROBLEM_B],
            startAt: new Date(liveNowMs - 10 * 60 * 1000).toISOString(),
            freezeAt: new Date(liveNowMs - 1000).toISOString(),
            endAt: new Date(liveNowMs + 300 * 1000).toISOString(),
            penaltyMinutes: 20,
        };
        const liveCreate = await clients.admin.post(contestsPath, livePayload);
        assert.equal(liveCreate.status, 201, `live create failed: ${liveCreate.status} ${liveCreate.text.slice(0, 200)}`);
        const liveContestId = liveCreate.json.contestId;
        assert.match(liveContestId, /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/);
        assert.equal(liveCreate.json.state, 'running');

        // --- serverNow list vs detail ---------------------------------------
        const listStartMs = Date.now();
        const listRes = await clients.guest.get(contestsPath);
        const listEndMs = Date.now();
        assert.equal(listRes.status, 200);
        const liveListItem = (listRes.json.items || []).find((item) => item.contestId === liveContestId);
        assert.ok(liveListItem, 'live contest appears in list');
        const detailStartMs = Date.now();
        const detailRes = await clients.guest.get(`${contestsPath}/${liveContestId}`);
        const detailEndMs = Date.now();
        assert.equal(detailRes.status, 200);
        const learnerDetailRes = await clients.alice.get(`${contestsPath}/${liveContestId}`);
        assert.equal(learnerDetailRes.status, 200);
        const isoFormat = (value) => typeof value === 'string' && ISO_UTC_CANONICAL.test(value);
        const deltaOk = (serverNow, startMs, endMs) => {
            const serverMs = Date.parse(serverNow);
            const midpoint = (startMs + endMs) / 2;
            return Number.isFinite(serverMs) && Math.abs(serverMs - midpoint) <= 5000;
        };
        const listItemsAllHaveServerNow = (listRes.json.items || []).length > 0
            && (listRes.json.items || []).every((item) => isoFormat(item.serverNow));
        assert.equal(listItemsAllHaveServerNow, true);
        assert.equal(isoFormat(liveListItem.serverNow), true);
        assert.equal(isoFormat(detailRes.json.serverNow), true);
        assert.equal(deltaOk(liveListItem.serverNow, listStartMs, listEndMs), true);
        assert.equal(deltaOk(detailRes.json.serverNow, detailStartMs, detailEndMs), true);
        const serverNowList = Date.parse(liveListItem.serverNow);
        const serverNowDetail = Date.parse(detailRes.json.serverNow);
        assert.ok(serverNowDetail >= serverNowList, 'detail serverNow not earlier than list serverNow');

        // --- registration ----------------------------------------------------
        const registerPath = (cid) => `${contestsPath}/${cid}${R.register}`;
        const aliceRegister = await clients.alice.post(registerPath(liveContestId), {});
        assert.equal(aliceRegister.status, 200);
        assert.equal(aliceRegister.json.registered, true);
        assert.equal(aliceRegister.json.participantCount, 1);
        const aliceReplay = await clients.alice.post(registerPath(liveContestId), {});
        assert.equal(aliceReplay.status, 200);
        assert.equal(aliceReplay.json.participantCount, 1);
        assert.equal(aliceReplay.json.joinedAt, aliceRegister.json.joinedAt);
        const bobRegister = await clients.bob.post(registerPath(liveContestId), {});
        assert.equal(bobRegister.status, 200);
        assert.equal(bobRegister.json.participantCount, 2);
        const aliceDetailAfterRegister = await clients.alice.get(`${contestsPath}/${liveContestId}`);
        assert.equal(aliceDetailAfterRegister.status, 200);
        assert.equal(aliceDetailAfterRegister.json.registered, true);
        assert.equal(aliceDetailAfterRegister.json.canManage, false);
        const carolDetail = await clients.carol.get(`${contestsPath}/${liveContestId}`);
        assert.equal(carolDetail.status, 200);
        assert.equal(carolDetail.json.registered, false);
        const carolBoardBeforeDave = await clients.carol.get(`${contestsPath}/${liveContestId}${R.scoreboard}`);
        assert.equal(carolBoardBeforeDave.status, 200);
        assert.deepEqual(carolBoardBeforeDave.json.rows.map((row) => row.uid), [201, 202]);
        assert.equal(carolBoardBeforeDave.json.rows.some((row) => row.uid === 203), false);

        // --- clarifications --------------------------------------------------
        const clarificationsPath = (cid) => `${contestsPath}/${cid}${R.clarifications}`;
        const questionRes = await clients.alice.post(clarificationsPath(liveContestId), {
            body: 'Câu hỏi TC40: bộ test mạnh có sẵn từ đầu không?',
            kind: 'question',
        });
        assert.equal(questionRes.status, 201);
        assert.equal(questionRes.json.kind, 'question');
        const clarId = questionRes.json._id;
        const participantAnnouncement = await clients.alice.post(clarificationsPath(liveContestId), {
            body: 'Thí sinh không được phát thông báo',
            kind: 'announcement',
        });
        assert.equal(participantAnnouncement.status, 403);
        assert.equal(participantAnnouncement.json?.error?.code, 'PERMISSION_DENIED');
        const adminAnnouncement = await clients.admin.post(clarificationsPath(liveContestId), {
            body: 'Thông báo TC40: giữ nguyên giới hạn.',
            kind: 'announcement',
        });
        assert.equal(adminAnnouncement.status, 201);
        assert.equal(adminAnnouncement.json.kind, 'announcement');
        const carolQuestion = await clients.carol.post(clarificationsPath(liveContestId), {
            body: 'Người chưa đăng ký hỏi',
        });
        assert.equal(carolQuestion.status, 403);
        assert.equal(carolQuestion.json?.error?.code, 'PERMISSION_DENIED');
        const answerPath = `${clarificationsPath(liveContestId)}/${clarId}${R.answer}`;
        const bobAnswer = await clients.bob.post(answerPath, { answer: 'Thí sinh không được trả lời' });
        assert.equal(bobAnswer.status, 403);
        assert.equal(bobAnswer.json?.error?.code, 'PERMISSION_DENIED');
        const adminAnswer = await clients.admin.post(answerPath, { answer: 'Có, bộ test mạnh có từ đầu.' });
        assert.equal(adminAnswer.status, 200);
        assert.equal(adminAnswer.json.answer, 'Có, bộ test mạnh có từ đầu.');
        const adminAnswerReplay = await clients.admin.post(answerPath, { answer: 'Có, bộ test mạnh có từ đầu.' });
        assert.equal(adminAnswerReplay.status, 200);
        const adminAnswerConflict = await clients.admin.post(answerPath, { answer: 'Ghi đè câu trả lời' });
        assert.equal(adminAnswerConflict.status, 409);
        assert.equal(adminAnswerConflict.json?.error?.code, 'CLARIFICATION_ALREADY_ANSWERED');
        const carolClarifications = await clients.carol.get(clarificationsPath(liveContestId));
        assert.equal(carolClarifications.status, 200);
        assert.equal(carolClarifications.json.items.length, 2);
        assert.equal(carolClarifications.json.canAsk, false);
        const aliceClarifications = await clients.alice.get(clarificationsPath(liveContestId));
        assert.equal(aliceClarifications.status, 200);
        assert.equal(aliceClarifications.json.canAsk, true);

        // --- seed pre-freeze participant dave ---------------------------------
        const liveStartEpoch = Date.parse(liveCreate.json.startAt);
        const liveFreezeEpoch = Date.parse(liveCreate.json.freezeAt);
        const liveEndEpoch = Date.parse(liveCreate.json.endAt);
        const daveJoinedAt = new Date(liveStartEpoch - 30000);
        const daveAcceptedAt = new Date(liveStartEpoch + 10000);
        assert.ok(+daveAcceptedAt < liveFreezeEpoch);
        await app.store.collection('codenavi.contest.registrations').insertOne({
            domainId: DOMAIN,
            contestId: liveContestId,
            uid: 204,
            displayName: 'Dave Seeded',
            joinedAt: daveJoinedAt,
        });
        await app.store.collection('records').insertOne({
            _id: new ObjectId('000000000000000000000404'),
            domainId: DOMAIN,
            pid: PROBLEM_A,
            uid: 204,
            lang: 'javascript',
            code: '',
            status: 1,
            score: 0,
            time: 0,
            memory: 0,
            judgeAt: daveAcceptedAt,
            rejudged: false,
            codenavi: {
                contractVersion: 1,
                purpose: 'submit',
                mode: 'stdin_stdout',
                runtimeId: 'javascript',
                revisionId: REV_A,
                lifecycle: 'finished',
                verdict: 'AC',
                reasonCode: 'FIXTURE_VERDICT',
                generation: 1,
                sequence: 3,
                createdAt: daveAcceptedAt,
                updatedAt: daveAcceptedAt,
            },
        });

        // --- alice submission after freezeAt (real executeTask) ---------------
        const submissionsPath = `${API}${R.submissions}`;
        const hiddenSource = `// ${HIDDEN_SENTINEL}\nconsole.log(1);`;
        const aliceSubmit = await clients.alice.post(submissionsPath, {
            problemId: PROBLEM_A,
            revisionId: REV_A,
            runtimeId: 'javascript',
            source: hiddenSource,
            idempotencyKey: 'tc40-p40-alice-a-01',
        });
        assert.equal(aliceSubmit.status, 202, `alice submit failed: ${aliceSubmit.status} ${aliceSubmit.text.slice(0, 200)}`);
        const hiddenRecordId = String(aliceSubmit.json.recordId);
        const taskA1 = await app.service.queue.findOne({ type: 'codenavi', rid: new ObjectId(hiddenRecordId) });
        assert.ok(taskA1, 'queued task exists for alice submission');
        assert.equal(taskA1.generation, 1);
        await app.service.executeTask(taskA1);
        const aliceDetail1 = await clients.alice.get(`${submissionsPath}/${hiddenRecordId}`);
        assert.equal(aliceDetail1.status, 200);
        assert.equal(aliceDetail1.json.lifecycle, 'finished');
        assert.equal(aliceDetail1.json.verdict, 'AC');
        assert.equal(aliceDetail1.json.generation, 1);
        assert.ok(Date.parse(aliceDetail1.json.createdAt) > liveFreezeEpoch);

        // --- freeze snapshot public vs admin full ----------------------------
        const scoreboardPath = `${contestsPath}/${liveContestId}${R.scoreboard}`;
        const publicBoardRes = await clients.guest.get(scoreboardPath);
        assert.equal(publicBoardRes.status, 200);
        const adminFullRes = await clients.admin.get(`${scoreboardPath}?full=true`);
        assert.equal(adminFullRes.status, 200);
        const aliceFullRes = await clients.alice.get(`${scoreboardPath}?full=true`);
        assert.equal(aliceFullRes.status, 403);
        assert.equal(aliceFullRes.json?.error?.code, 'PERMISSION_DENIED');
        const guestFullRes = await clients.guest.get(`${scoreboardPath}?full=true`);
        assert.equal(guestFullRes.status, 403);
        assert.equal(guestFullRes.json?.error?.code, 'PERMISSION_DENIED');

        const publicBoard = publicBoardRes.json;
        const adminFull = adminFullRes.json;
        assert.equal(publicBoard.frozen, true);
        assert.equal(adminFull.frozen, false);
        assert.equal(publicBoard.cutoffAt, liveCreate.json.freezeAt);
        assert.equal(adminFull.cutoffAt, liveCreate.json.endAt);
        assert.equal(publicBoard.participantCount, 3);
        assert.equal(adminFull.participantCount, 3);
        assert.equal(publicBoard.projection.authoritativeRecords, 2);
        assert.equal(adminFull.projection.authoritativeRecords, 2);
        assert.deepEqual(publicBoard.rows.map((row) => row.uid), [204, 201, 202]);
        assert.deepEqual(adminFull.rows.map((row) => row.uid), [204, 201, 202]);
        const publicAliveBefore = rowOf(publicBoard, 201);
        const adminAliveBefore = rowOf(adminFull, 201);
        assert.equal(publicAliveBefore.solved, 0);
        assert.equal(publicAliveBefore.attempts, 0);
        assert.equal(adminAliveBefore.solved, 1);
        assert.equal(adminAliveBefore.attempts, 1);

        // --- leak scan over public outputs -----------------------------------
        const liveClarificationsText = carolClarifications.text;
        const practiceResBefore = await clients.guest.get(`${API}${R.practice}`);
        assert.equal(practiceResBefore.status, 200);
        const legacyLeaderboardRes = await clients.guest.get(`${API}${R.leaderboard}`);
        assert.equal(legacyLeaderboardRes.status, 200);
        const stripGeneratedAt = (body) => {
            if (!body || typeof body !== 'object') return body;
            const { generatedAt, ...rest } = body;
            return rest;
        };
        const practiceEqualsLegacy = JSON.stringify(stripGeneratedAt(practiceResBefore.json))
            === JSON.stringify(stripGeneratedAt(legacyLeaderboardRes.json));
        assert.equal(practiceEqualsLegacy, true);
        const probeSentinels = [hiddenRecordId, HIDDEN_SENTINEL];
        const leakPublicBoard = policy.findLeakedSentinels(publicBoardRes.text, probeSentinels);
        const leakContestList = policy.findLeakedSentinels(listRes.text, probeSentinels);
        const leakContestDetail = policy.findLeakedSentinels(detailRes.text, probeSentinels);
        const leakClarifications = policy.findLeakedSentinels(liveClarificationsText, probeSentinels);
        const leakPractice = policy.findLeakedSentinels(practiceResBefore.text, probeSentinels);
        for (const report of [leakPublicBoard, leakContestList, leakContestDetail, leakClarifications, leakPractice]) {
            assert.equal(report.clean, true, `leak scan found ${report.matchedSentinels.join(',')}`);
        }
        const practiceItemsBefore = practiceResBefore.json.items || [];
        const practiceAliveBefore = practiceItemsBefore.find((item) => item.uid === 201) || null;
        const practiceDaveBefore = practiceItemsBefore.find((item) => item.uid === 204) || null;
        assert.ok(practiceAliveBefore && practiceDaveBefore);
        assert.equal(practiceAliveBefore.solved, 1);
        assert.equal(practiceAliveBefore.submissions, 1);
        assert.equal(practiceAliveBefore.accepted, 1);

        // --- rejudge during freeze -------------------------------------------
        const rejudgePath = (rid) => `${API}${R.adminSubmissions}/${rid}${R.rejudge}`;
        const authorRejudge = await clients.author.post(rejudgePath(hiddenRecordId), {});
        assert.equal(authorRejudge.status, 403);
        assert.equal(authorRejudge.json?.error?.code, 'PERMISSION_DENIED');
        const rejudgeRes = await clients.admin.post(rejudgePath(hiddenRecordId), {});
        assert.equal(rejudgeRes.status, 200, `rejudge failed: ${rejudgeRes.status} ${rejudgeRes.text.slice(0, 200)}`);
        assert.equal(rejudgeRes.json.lifecycle, 'queued');
        assert.equal(rejudgeRes.json.generation, 2);
        assert.equal(rejudgeRes.json.verdict, null);
        const taskA2 = await app.service.queue.findOne({
            type: 'codenavi',
            rid: new ObjectId(hiddenRecordId),
            generation: 2,
        });
        assert.ok(taskA2, 'queued rejudge task exists');
        assert.equal(taskA2.generation, 2);
        await app.service.executeTask(taskA2);
        const aliceDetailAfterRejudge = await clients.alice.get(`${submissionsPath}/${hiddenRecordId}`);
        assert.equal(aliceDetailAfterRejudge.status, 200);
        assert.equal(aliceDetailAfterRejudge.json.lifecycle, 'finished');
        assert.equal(aliceDetailAfterRejudge.json.verdict, 'WA');
        assert.equal(aliceDetailAfterRejudge.json.generation, 2);
        const historySnapshotCount = await app.store
            .collection('record.histories')
            .countDocuments({ rid: new ObjectId(hiddenRecordId) });
        assert.equal(historySnapshotCount, 1);

        const publicBoardAfterRejudgeRes = await clients.guest.get(scoreboardPath);
        assert.equal(publicBoardAfterRejudgeRes.status, 200);
        const adminFullAfterRejudgeRes = await clients.admin.get(`${scoreboardPath}?full=true`);
        assert.equal(adminFullAfterRejudgeRes.status, 200);
        const publicAliveAfter = rowOf(publicBoardAfterRejudgeRes.json, 201);
        const adminAliveAfter = rowOf(adminFullAfterRejudgeRes.json, 201);
        assert.equal(publicBoardAfterRejudgeRes.json.frozen, true);
        assert.equal(adminFullAfterRejudgeRes.json.frozen, false);
        assert.equal(publicAliveAfter.solved, 0);
        assert.equal(publicAliveAfter.attempts, 0);
        assert.equal(adminAliveAfter.solved, 0);
        assert.equal(adminAliveAfter.attempts, 1);
        assert.equal(adminAliveAfter.problems[String(PROBLEM_A)].solved, false);
        assert.equal(adminAliveAfter.problems[String(PROBLEM_A)].attempts, 1);

        const practiceResAfter = await clients.guest.get(`${API}${R.practice}`);
        assert.equal(practiceResAfter.status, 200);
        const practiceAliveAfter = (practiceResAfter.json.items || []).find((item) => item.uid === 201) || null;
        assert.ok(practiceAliveAfter);
        assert.equal(practiceAliveAfter.solved, 0);
        assert.equal(practiceAliveAfter.submissions, 1);
        assert.equal(practiceAliveAfter.accepted, 0);

        // --- post-end service rebuild (injected clock) ------------------------
        const liveContestDoc = await app.store.collection('codenavi.contests').findOne({ _id: liveContestId, domainId: DOMAIN });
        assert.ok(liveContestDoc);
        const liveRegs = await app.store
            .collection('codenavi.contest.registrations')
            .find({ domainId: DOMAIN, contestId: liveContestId })
            .toArray();
        const liveRecords = await app.store
            .collection('records')
            .find({
                domainId: DOMAIN,
                pid: { $in: [PROBLEM_A, PROBLEM_B] },
                'codenavi.purpose': 'submit',
                'codenavi.lifecycle': 'finished',
                'codenavi.createdAt': { $gte: liveContestDoc.startAt, $lt: liveContestDoc.endAt },
            })
            .toArray();
        assert.equal(liveRecords.length, 2);
        const livePostEndNow = new Date(liveEndEpoch + 1);
        const liveServicePublic = await app.service.contestScoreboard(DOMAIN, liveContestId, false, livePostEndNow);
        const liveServiceAdmin = await app.service.contestScoreboard(DOMAIN, liveContestId, true, livePostEndNow);
        const liveDomainBoard = contestDomain.computeScoreboard(liveContestDoc, liveRegs, liveRecords, livePostEndNow, false);
        assert.equal(isDeepStrictEqual(liveServicePublic.rows, liveDomainBoard.rows), true);
        assert.equal(isDeepStrictEqual(liveServicePublic.rows, liveServiceAdmin.rows), true);
        assert.equal(liveServicePublic.frozen, false);
        assert.equal(+liveServicePublic.cutoffAt, +liveContestDoc.endAt);
        const liveUnfreezeAlive = rowOf(liveServicePublic, 201);
        const liveUnfreezeDave = rowOf(liveServicePublic, 204);
        assert.equal(liveUnfreezeAlive.solved, 0);
        assert.equal(liveUnfreezeAlive.attempts, 1);
        assert.equal(liveUnfreezeDave.solved, 1);
        assert.equal(liveUnfreezeDave.attempts, 1);

        // --- fixed past contest: boundary service + live HTTP unfreeze --------
        const fixedCreate = await clients.admin.post(contestsPath, {
            title: 'TC40 Boundary Cup',
            description: 'Fixed past boundary fixture',
            problemIds: [PROBLEM_A],
            startAt: '2020-01-01T10:00:00Z',
            endAt: '2020-01-01T12:00:00.000Z',
            freezeAt: '2020-01-01T11:00:00Z',
            penaltyMinutes: 20,
        });
        assert.equal(fixedCreate.status, 201);
        const fixedContestId = fixedCreate.json.contestId;
        assert.equal(fixedCreate.json.state, 'ended');
        const fixedJoinedAt = new Date('2020-01-01T09:30:00.000Z');
        for (const uid of [301, 302, 303]) {
            await app.store.collection('codenavi.contest.registrations').insertOne({
                domainId: DOMAIN,
                contestId: fixedContestId,
                uid,
                displayName: `User ${uid}`,
                joinedAt: fixedJoinedAt,
            });
        }
        const fixedRecordSeeds = [
            { serial: 501, uid: 301, at: new Date('2020-01-01T10:10:00.000Z') },
            { serial: 502, uid: 302, at: new Date('2020-01-01T11:10:00.000Z') },
            { serial: 503, uid: 303, at: new Date('2020-01-01T12:00:00.000Z') },
        ];
        for (const seed of fixedRecordSeeds) {
            await app.store.collection('records').insertOne({
                _id: new ObjectId(String(seed.serial).padStart(24, '0')),
                domainId: DOMAIN,
                pid: PROBLEM_A,
                uid: seed.uid,
                lang: 'javascript',
                code: '',
                status: 1,
                score: 0,
                time: 0,
                memory: 0,
                judgeAt: seed.at,
                rejudged: false,
                codenavi: {
                    contractVersion: 1,
                    purpose: 'submit',
                    mode: 'stdin_stdout',
                    runtimeId: 'javascript',
                    revisionId: REV_A,
                    lifecycle: 'finished',
                    verdict: 'AC',
                    reasonCode: 'FIXTURE_VERDICT',
                    generation: 1,
                    sequence: 3,
                    createdAt: seed.at,
                    updatedAt: seed.at,
                },
            });
        }
        const fixedContestDoc = await app.store.collection('codenavi.contests').findOne({ _id: fixedContestId, domainId: DOMAIN });
        const fixedRegs = await app.store
            .collection('codenavi.contest.registrations')
            .find({ domainId: DOMAIN, contestId: fixedContestId })
            .toArray();
        const allProblemRecords = await app.store
            .collection('records')
            .find({ domainId: DOMAIN, pid: PROBLEM_A, 'codenavi.purpose': 'submit', 'codenavi.lifecycle': 'finished' })
            .toArray();
        const fixedEndEpoch = Date.parse('2020-01-01T12:00:00.000Z');
        const boundaryCells = [];
        let boundaryComparisons = 0;
        let boundaryMismatches = 0;
        for (const offsetMs of [-1, 0, 1]) {
            const now = new Date(fixedEndEpoch + offsetMs);
            const servicePublic = await app.service.contestScoreboard(DOMAIN, fixedContestId, false, now);
            const serviceAdmin = await app.service.contestScoreboard(DOMAIN, fixedContestId, true, now);
            const domainPublic = contestDomain.computeScoreboard(fixedContestDoc, fixedRegs, allProblemRecords, now, false);
            const domainAdmin = contestDomain.computeScoreboard(fixedContestDoc, fixedRegs, allProblemRecords, now, true);
            boundaryComparisons += 2;
            if (!isDeepStrictEqual(servicePublic.rows, domainPublic.rows)) boundaryMismatches += 1;
            if (!isDeepStrictEqual(serviceAdmin.rows, domainAdmin.rows)) boundaryMismatches += 1;
            const state = contestDomain.contestState(fixedContestDoc, now);
            assert.equal(policy.contestStateAt(fixedContestDoc, now), state);
            const policyCutoff = policy.projectionCutoffAt(fixedContestDoc, now, false);
            assert.equal(policyCutoff.frozen, servicePublic.frozen);
            assert.equal(policyCutoff.cutoffAtMs, +servicePublic.cutoffAt);
            const public302 = rowOf(servicePublic, 302);
            const admin302 = rowOf(serviceAdmin, 302);
            const public303 = rowOf(servicePublic, 303);
            boundaryCells.push({
                offsetMs,
                state,
                publicFrozen: servicePublic.frozen,
                publicCutoffEqualsFreezeAt: +servicePublic.cutoffAt === Date.parse('2020-01-01T11:00:00.000Z'),
                publicCutoffEqualsEndAt: +servicePublic.cutoffAt === fixedEndEpoch,
                publicUid302Solved: public302.solved,
                publicUid302Attempts: public302.attempts,
                publicUid303Solved: public303.solved,
                adminFrozen: serviceAdmin.frozen,
                adminUid302Solved: admin302.solved,
                adminUid302Attempts: admin302.attempts,
                policyMatchesDomain: true,
            });
        }
        assert.equal(boundaryMismatches, 0);
        assert.deepEqual(
            boundaryCells.map((cell) => [cell.offsetMs, cell.state, cell.publicFrozen, cell.adminFrozen, cell.publicUid302Solved]),
            [
                [-1, 'running', true, false, 0],
                [0, 'ended', false, false, 1],
                [1, 'ended', false, false, 1],
            ],
        );
        assert.equal(boundaryCells.every((cell) => cell.publicUid303Solved === 0 && cell.adminUid302Solved === 1), true);

        const fixedPublicBoardRes = await clients.guest.get(`${contestsPath}/${fixedContestId}${R.scoreboard}`);
        assert.equal(fixedPublicBoardRes.status, 200);
        const fixedDetailRes = await clients.guest.get(`${contestsPath}/${fixedContestId}`);
        assert.equal(fixedDetailRes.status, 200);
        assert.equal(fixedDetailRes.json.state, 'ended');
        const fixedHttpBoard = fixedPublicBoardRes.json;
        assert.equal(fixedHttpBoard.frozen, false);
        assert.equal(fixedHttpBoard.cutoffAt, '2020-01-01T12:00:00.000Z');
        const fixedDomainAtHttpNow = contestDomain.computeScoreboard(
            fixedContestDoc,
            fixedRegs,
            allProblemRecords,
            new Date(fixedHttpBoard.generatedAt),
            false,
        );
        const liveHttpUnfreezeMismatch = isDeepStrictEqual(
            fixedHttpBoard.rows,
            jsonRoundTrip(fixedDomainAtHttpNow.rows),
        ) ? 0 : 1;
        assert.equal(liveHttpUnfreezeMismatch, 0);
        assert.deepEqual(fixedHttpBoard.rows.map((row) => row.uid), [301, 302, 303]);
        assert.equal(rowOf(fixedHttpBoard, 301).solved, 1);
        assert.equal(rowOf(fixedHttpBoard, 302).solved, 1);
        assert.equal(rowOf(fixedHttpBoard, 303).solved, 0);

        // --- TC-40 matrix from pure policy over fixed records -----------------
        const fixedMatrixRecords = fixedRecordSeeds.map((seed) => ({
            _id: makeRecordIdString(seed.serial),
            uid: seed.uid,
            pid: PROBLEM_A,
            codenavi: { purpose: 'submit', lifecycle: 'finished', verdict: 'AC', createdAt: seed.at },
        }));
        const fixedMatrixRegs = [301, 302, 303].map((uid) => ({
            uid,
            displayName: `User ${uid}`,
            joinedAt: fixedJoinedAt,
        }));
        const tc40PolicyMatrix = policy.buildCloseBoundaryMatrix(fixedContestDoc, fixedMatrixRecords, fixedMatrixRegs);
        assert.equal(tc40PolicyMatrix.cells.length, 9);
        assert.equal(tc40PolicyMatrix.supportedCellCount, 3);
        assert.equal(tc40PolicyMatrix.unsupportedCellCount, 6);
        assert.equal(tc40PolicyMatrix.complete, false);

        // --- missing surfaces / pagination / cache probes ---------------------
        const exportProbeGuest = await clients.guest.get(`${contestsPath}/${liveContestId}${R.exportWord}`);
        const exportProbeAdmin = await clients.admin.get(`${contestsPath}/${liveContestId}${R.scoreboard}${R.exportWord}?full=true`);
        assert.equal(exportProbeGuest.status, 404);
        assert.equal(exportProbeGuest.json?.error?.code, 'ROUTE_NOT_FOUND');
        assert.equal(exportProbeAdmin.status, 404);
        assert.equal(exportProbeAdmin.json?.error?.code, 'ROUTE_NOT_FOUND');
        const notificationProbe = await clients.guest.get(`${contestsPath}/${liveContestId}${R.notificationsWord}`);
        assert.equal(notificationProbe.status, 404);
        assert.equal(notificationProbe.json?.error?.code, 'ROUTE_NOT_FOUND');

        const paginatedBoardRes = await clients.guest.get(`${scoreboardPath}?page=2&limit=1&cursor=tc40-page`);
        assert.equal(paginatedBoardRes.status, 200);
        const paginatedRowsEqualFull = JSON.stringify(paginatedBoardRes.json.rows) === JSON.stringify(publicBoardAfterRejudgeRes.json.rows);
        assert.equal(paginatedRowsEqualFull, true);

        const listNoQueryRes = await clients.guest.get(contestsPath);
        const listWithPageQueryRes = await clients.guest.get(`${contestsPath}?page=2&limit=1`);
        assert.equal(listNoQueryRes.status, 200);
        assert.equal(listWithPageQueryRes.status, 200);
        const listIdsNoQuery = listNoQueryRes.json.items.map((item) => item.contestId);
        const listIdsWithQuery = listWithPageQueryRes.json.items.map((item) => item.contestId);
        const listPaginationIgnored = JSON.stringify(listIdsNoQuery) === JSON.stringify(listIdsWithQuery)
            && listNoQueryRes.json.total === listWithPageQueryRes.json.total;

        const scoreboardKeysSorted = keysOf(publicBoard);
        assert.equal(publicBoardRes.headers.get('cache-control'), 'no-store');
        assert.equal(publicBoardRes.headers.get('etag'), null);
        assert.equal(adminFullRes.headers.get('cache-control'), 'no-store');
        assert.equal(adminFullRes.headers.get('etag'), null);
        assert.equal(listRes.headers.get('cache-control'), 'no-store');
        assert.equal(listRes.headers.get('etag'), null);
        assert.equal(detailRes.headers.get('cache-control'), 'no-store');
        assert.equal(detailRes.headers.get('etag'), null);
        const freeVersionCtx = {
            _id: '66666666-6666-4666-8666-666666666666',
            startAt: new Date('2020-01-01T10:00:00.000Z'),
            endAt: new Date('2020-01-01T12:00:00.000Z'),
            freezeAt: new Date('2020-01-01T11:00:00.000Z'),
        };
        const policyFreezeStable = policy.freezeVersionOf(freeVersionCtx) === policy.freezeVersionOf({ ...freeVersionCtx });
        const policyFreezeChanges = policy.freezeVersionOf(freeVersionCtx)
            !== policy.freezeVersionOf({ ...freeVersionCtx, freezeAt: new Date('2020-01-01T11:05:00.000Z') });

        const fullBoardRowKeys = keysOf(publicBoard.rows[0]);
        const practiceRowKeys = keysOf(practiceResBefore.json.items[0]);

        return {
            serverNow: {
                listStatus: listRes.status,
                detailStatus: detailRes.status,
                listTotalBeforeFixedContest: listRes.json.total,
                listResponseKeysSorted: keysOf(listRes.json),
                listItemKeysIncludeServerNow: keysOf(liveListItem).includes('serverNow'),
                listHasServerNow: listItemsAllHaveServerNow,
                detailHasServerNow: isoFormat(detailRes.json.serverNow),
                allListItemsHaveServerNow: listItemsAllHaveServerNow,
                listIsoUtcFormat: isoFormat(liveListItem.serverNow),
                detailIsoUtcFormat: isoFormat(detailRes.json.serverNow),
                listDeltaWithin5s: deltaOk(liveListItem.serverNow, listStartMs, listEndMs),
                detailDeltaWithin5s: deltaOk(detailRes.json.serverNow, detailStartMs, detailEndMs),
                detailNotEarlierThanList: serverNowDetail >= serverNowList,
                learnerDetailStatus: learnerDetailRes.status,
                learnerDetailHasServerNow: isoFormat(learnerDetailRes.json.serverNow),
                learnerDetailIsoUtcFormat: isoFormat(learnerDetailRes.json.serverNow),
            },
            timeNormalization: {
                createByAuthorStatus: authorCreate.status,
                normalizedStartAt: authorCreate.json.startAt,
                normalizedEndAt: authorCreate.json.endAt,
                normalizedFreezeAt: authorCreate.json.freezeAt,
                detailStartAt: authorDetail.json.startAt,
                detailEndAt: authorDetail.json.endAt,
                detailFreezeAt: authorDetail.json.freezeAt,
                allNormalizedToUtcIso: [
                    authorCreate.json.startAt,
                    authorCreate.json.endAt,
                    authorCreate.json.freezeAt,
                    authorDetail.json.startAt,
                    authorDetail.json.endAt,
                    authorDetail.json.freezeAt,
                ].every((value) => ISO_UTC_CANONICAL.test(value)),
                storedStartAtEqualsExpectedUtc: +storedNormalized.startAt === Date.parse('2030-01-01T10:00:00.000Z'),
                storedEndAtEqualsExpectedUtc: +storedNormalized.endAt === Date.parse('2030-01-01T11:00:00.000Z'),
                storedFreezeAtEqualsExpectedUtc: +storedNormalized.freezeAt === Date.parse('2030-01-01T10:30:00.000Z'),
                offsetStartRejectedStatus: offsetStartAttempt.status,
                offsetStartRejectedCode: offsetStartAttempt.json?.error?.code ?? null,
                offsetEndRejectedStatus: offsetEndAttempt.status,
                offsetEndRejectedCode: offsetEndAttempt.json?.error?.code ?? null,
                freezeAtEndRejectedStatus: badFreezeAttempt.status,
                freezeAtEndRejectedCode: badFreezeAttempt.json?.error?.code ?? null,
                learnerCreateForbiddenStatus: learnerCreateAttempt.status,
                learnerCreateForbiddenCode: learnerCreateAttempt.json?.error?.code ?? null,
                authorCanCreateContest: authorCreate.status === 201,
                adminCanCreateContest: liveCreate.status === 201,
            },
            registration: {
                aliceRegisterStatus: aliceRegister.status,
                aliceRegistered: aliceRegister.json.registered,
                aliceParticipantCount: aliceRegister.json.participantCount,
                duplicateRegisterStatus: aliceReplay.status,
                duplicateParticipantCount: aliceReplay.json.participantCount,
                duplicateJoinStable: aliceReplay.json.joinedAt === aliceRegister.json.joinedAt,
                bobRegisterStatus: bobRegister.status,
                bobParticipantCount: bobRegister.json.participantCount,
                aliceDetailRegistered: aliceDetailAfterRegister.json.registered,
                aliceDetailCanManage: aliceDetailAfterRegister.json.canManage,
                carolDetailRegistered: carolDetail.json.registered,
                carolBoardStatus: carolBoardBeforeDave.status,
                carolBoardRowUids: carolBoardBeforeDave.json.rows.map((row) => row.uid),
                carolExcludedFromBoardRows: !carolBoardBeforeDave.json.rows.some((row) => row.uid === 203),
            },
            clarifications: {
                participantQuestionStatus: questionRes.status,
                participantQuestionKind: questionRes.json.kind,
                participantAnnouncementStatus: participantAnnouncement.status,
                participantAnnouncementCode: participantAnnouncement.json?.error?.code ?? null,
                adminAnnouncementStatus: adminAnnouncement.status,
                adminAnnouncementKind: adminAnnouncement.json.kind,
                nonParticipantQuestionStatus: carolQuestion.status,
                nonParticipantQuestionCode: carolQuestion.json?.error?.code ?? null,
                participantAnswerStatus: bobAnswer.status,
                participantAnswerCode: bobAnswer.json?.error?.code ?? null,
                adminAnswerStatus: adminAnswer.status,
                adminAnswerReplayStatus: adminAnswerReplay.status,
                adminAnswerConflictStatus: adminAnswerConflict.status,
                adminAnswerConflictCode: adminAnswerConflict.json?.error?.code ?? null,
                listStatus: carolClarifications.status,
                listItemCount: carolClarifications.json.items.length,
                nonParticipantCanAsk: carolClarifications.json.canAsk,
                participantCanAsk: aliceClarifications.json.canAsk,
                nonParticipantSeesAnsweredClarification: carolClarifications.json.items.some((item) => Boolean(item.answer)),
            },
            contestVsPractice: {
                contestBoardRowKeysSorted: fullBoardRowKeys,
                practiceRowKeysSorted: practiceRowKeys,
                projectionsDistinct: JSON.stringify(fullBoardRowKeys) !== JSON.stringify(practiceRowKeys),
                practiceStatus: practiceResBefore.status,
                practiceTotal: practiceResBefore.json.total,
                practiceRowCount: practiceResBefore.json.items.length,
                practiceRowOrderUids: practiceResBefore.json.items.map((item) => item.uid),
                practiceProjectionSource: practiceResBefore.json.projection.source,
                practiceReplaySafe: practiceResBefore.json.projection.replaySafe,
                legacyLeaderboardStatus: legacyLeaderboardRes.status,
                practiceEqualsLegacyLeaderboardIgnoringGeneratedAt: practiceEqualsLegacy,
                contestBoardIncludesZeroSubmissionParticipant: Boolean(rowOf(publicBoard, 202))
                    && rowOf(publicBoard, 202).attempts === 0,
                practiceExcludesZeroSubmissionParticipant: !practiceResBefore.json.items.some((item) => item.uid === 202),
            },
            liveFreezeSnapshot: {
                publicStatus: publicBoardRes.status,
                adminFullStatus: adminFullRes.status,
                participantFullStatus: aliceFullRes.status,
                participantFullCode: aliceFullRes.json?.error?.code ?? null,
                guestFullStatus: guestFullRes.status,
                guestFullCode: guestFullRes.json?.error?.code ?? null,
                publicKeysSorted: scoreboardKeysSorted,
                adminKeysSorted: keysOf(adminFull),
                publicFrozen: publicBoard.frozen,
                adminFrozen: adminFull.frozen,
                publicCutoffEqualsFreezeAt: publicBoard.cutoffAt === liveCreate.json.freezeAt,
                adminCutoffEqualsEndAt: adminFull.cutoffAt === liveCreate.json.endAt,
                publicParticipantCount: publicBoard.participantCount,
                adminParticipantCount: adminFull.participantCount,
                publicAuthoritativeRecords: publicBoard.projection.authoritativeRecords,
                adminAuthoritativeRecords: adminFull.projection.authoritativeRecords,
                publicReplaySafe: publicBoard.projection.replaySafe,
                adminReplaySafe: adminFull.projection.replaySafe,
                publicRowCount: publicBoard.rows.length,
                adminRowCount: adminFull.rows.length,
                publicRowOrderUids: publicBoard.rows.map((row) => row.uid),
                adminRowOrderUids: adminFull.rows.map((row) => row.uid),
                publicRanks: publicBoard.rows.map((row) => ({ uid: row.uid, rank: row.rank })),
                adminRanks: adminFull.rows.map((row) => ({ uid: row.uid, rank: row.rank })),
                publicDave: rowSummaryAdmin(rowOf(publicBoard, 204), PROBLEM_A),
                publicAlive: rowSummaryAdmin(rowOf(publicBoard, 201), PROBLEM_A),
                publicBob: rowSummaryAdmin(rowOf(publicBoard, 202), PROBLEM_A),
                adminDave: rowSummaryAdmin(rowOf(adminFull, 204), PROBLEM_A),
                adminAlive: rowSummaryAdmin(rowOf(adminFull, 201), PROBLEM_A),
                adminBob: rowSummaryAdmin(rowOf(adminFull, 202), PROBLEM_A),
                hiddenSubmissionAfterFreezeAt: true,
            },
            leakScan: {
                sentinelsCheckedCount: probeSentinels.length,
                publicBoard: leakPublicBoard,
                contestList: leakContestList,
                contestDetail: leakContestDetail,
                clarifications: leakClarifications,
                practiceLeaderboard: leakPractice,
                allPublicResponsesClean: leakPublicBoard.clean && leakContestList.clean && leakContestDetail.clean
                    && leakClarifications.clean && leakPractice.clean,
                practiceAggregateIncludesFrozenResult: practiceAliveBefore.solved === 1,
                practiceFrozenParticipantSolved: practiceAliveBefore.solved,
                practiceFrozenParticipantSubmissions: practiceAliveBefore.submissions,
                practiceFrozenParticipantAccepted: practiceAliveBefore.accepted,
                practiceDaveSolved: practiceDaveBefore.solved,
                notificationProbeStatus: notificationProbe.status,
                notificationProbeCode: notificationProbe.json?.error?.code ?? null,
                notificationEndpointPresent: false,
            },
            rejudgeDuringFreeze: {
                authorRejudgeStatus: authorRejudge.status,
                authorRejudgeCode: authorRejudge.json?.error?.code ?? null,
                adminRejudgeStatus: rejudgeRes.status,
                rejudgeQueuedLifecycle: rejudgeRes.json.lifecycle,
                rejudgeGeneration: rejudgeRes.json.generation,
                recordAfterRejudgeLifecycle: aliceDetailAfterRejudge.json.lifecycle,
                recordAfterRejudgeVerdict: aliceDetailAfterRejudge.json.verdict,
                recordAfterRejudgeGeneration: aliceDetailAfterRejudge.json.generation,
                historySnapshotCount,
                publicBoardStatusAfter: publicBoardAfterRejudgeRes.status,
                adminBoardStatusAfter: adminFullAfterRejudgeRes.status,
                publicFrozenAfter: publicBoardAfterRejudgeRes.json.frozen,
                adminFrozenAfter: adminFullAfterRejudgeRes.json.frozen,
                publicAliveAfter: rowSummaryAdmin(publicAliveAfter, PROBLEM_A),
                adminAliveAfter: rowSummaryAdmin(adminAliveAfter, PROBLEM_A),
                publicHiddenAfterRejudge: publicAliveAfter.solved === 0 && publicAliveAfter.attempts === 0,
                adminReflectsRejudgeVerdict: adminAliveAfter.solved === 0
                    && adminAliveAfter.attempts === 1
                    && adminAliveAfter.problems[String(PROBLEM_A)].solved === false,
                practiceAfterRejudge: {
                    status: practiceResAfter.status,
                    participantSolved: practiceAliveAfter.solved,
                    participantSubmissions: practiceAliveAfter.submissions,
                    participantAccepted: practiceAliveAfter.accepted,
                },
            },
            unfreezeRebuild: {
                serviceInjectedClock: true,
                liveContestAuthoritativeRecordCount: liveRecords.length,
                postEndFrozen: liveServicePublic.frozen,
                postEndCutoffEqualsEndAt: +liveServicePublic.cutoffAt === +liveContestDoc.endAt,
                servicePublicEqualsDomain: true,
                servicePublicEqualsAdminFull: true,
                mismatchCount: 0,
                aliveSolved: liveUnfreezeAlive.solved,
                aliveAttempts: liveUnfreezeAlive.attempts,
                aliveCellSolved: liveUnfreezeAlive.problems[String(PROBLEM_A)].solved,
                daveSolved: liveUnfreezeDave.solved,
                daveAttempts: liveUnfreezeDave.attempts,
            },
            closeBoundaryBoardService: {
                offsetsMs: [-1, 0, 1],
                cells: boundaryCells,
                comparisons: boundaryComparisons,
                mismatchCount: boundaryMismatches,
                endAtExclusiveRecordUid303SolvedAllOffsets: boundaryCells.every((cell) => cell.publicUid303Solved === 0),
            },
            liveHttpUnfreeze: {
                fixedContestCreateStatus: fixedCreate.status,
                fixedContestCreateState: fixedCreate.json.state,
                fixedDetailState: fixedDetailRes.json.state,
                publicBoardStatus: fixedPublicBoardRes.status,
                publicBoardFrozen: fixedHttpBoard.frozen,
                publicBoardCutoffEqualsEndAt: fixedHttpBoard.cutoffAt === '2020-01-01T12:00:00.000Z',
                publicRowOrderUids: fixedHttpBoard.rows.map((row) => row.uid),
                uid301Solved: rowOf(fixedHttpBoard, 301).solved,
                uid302Solved: rowOf(fixedHttpBoard, 302).solved,
                uid303Solved: rowOf(fixedHttpBoard, 303).solved,
                publicRowsEqualDomainComputed: liveHttpUnfreezeMismatch === 0,
                mismatchCount: liveHttpUnfreezeMismatch,
            },
            missingSurfaces: {
                exportEndpointPresent: false,
                exportProbeGuestStatus: exportProbeGuest.status,
                exportProbeGuestCode: exportProbeGuest.json?.error?.code ?? null,
                exportProbeAdminStatus: exportProbeAdmin.status,
                exportProbeAdminCode: exportProbeAdmin.json?.error?.code ?? null,
                paginationPresent: false,
                paginatedBoardStatus: paginatedBoardRes.status,
                paginatedRowsEqualUnpaginated: paginatedRowsEqualFull,
                paginationQueryIgnored: paginatedRowsEqualFull,
                listPaginationPresent: false,
                listPaginationQueryIgnored: listPaginationIgnored,
                notificationEndpointPresent: false,
            },
            cacheState: {
                publicScoreboardCacheControl: publicBoardRes.headers.get('cache-control'),
                publicScoreboardEtagAbsent: publicBoardRes.headers.get('etag') === null,
                adminScoreboardCacheControl: adminFullRes.headers.get('cache-control'),
                adminScoreboardEtagAbsent: adminFullRes.headers.get('etag') === null,
                listCacheControl: listRes.headers.get('cache-control'),
                listEtagAbsent: listRes.headers.get('etag') === null,
                detailCacheControl: detailRes.headers.get('cache-control'),
                detailEtagAbsent: detailRes.headers.get('etag') === null,
                scoreboardKeysSorted,
                scoreboardHasFreezeVersionField: Object.hasOwn(publicBoard, 'freezeVersion'),
                scoreboardHasCacheKeyField: Object.hasOwn(publicBoard, 'cacheKey'),
                serverCacheVersionBindingPresent: false,
                policyFreezeVersionStable: policyFreezeStable,
                policyFreezeVersionChangesWithFreezeAt: policyFreezeChanges,
            },
            tc40PolicyMatrix,
        };
    } finally {
        if (app) await app.close().catch(() => {});
    }
}

export async function runAudit(options = {}) {
    const rootDir = resolve(options.rootDir || ROOT);
    const prevDevLocal = process.env.CODENAVI_DEV_LOCAL;
    process.env.CODENAVI_DEV_LOCAL = '1';
    try {
        const { createApp } = await import(pathToFileURL(join(rootDir, 'apps/api/src/app.ts')).href);
        const { ObjectId } = await import(pathToFileURL(join(rootDir, 'apps/api/src/platform/store.ts')).href);
        const domain = (await import(pathToFileURL(join(rootDir, 'apps/api/src/domain/bridge.ts')).href)).default;
        const requireFromRoot = createRequire(join(rootDir, 'package.json'));
        const contestDomain = requireFromRoot(join(rootDir, 'apps/api/src/domain/contest.cjs'));
        const policy = await import(
            pathToFileURL(join(rootDir, 'apps/web/src/domain/contest-ranking-policy.mjs')).href
        );
        const serverTime = await import(
            pathToFileURL(join(rootDir, 'apps/web/src/domain/server-time.mjs')).href
        );

        const pure = await runPurePolicyProof({ contestDomain, policy, serverTime });
        const live = await runLiveHttpAudit({ rootDir, createApp, ObjectId, domain, contestDomain, policy });

        const summary = {
            scopeLabel:
                'clean-HEAD offline local: real MemoryStore HTTP createApp (127.0.0.1 ephemeral port) + pure domain contest.cjs + pure web policy + fixture stdin_stdout executor; no Docker, no external Mongo, no Spring live, no CI, no human study',
            purePolicy: pure,
            liveHttp: live,
            tc40: {
                boardSurfaceProvenOffsetsMs: [-1, 0, 1],
                exportSurfacePresent: false,
                nextPageSurfacePresent: false,
                combinationsExercised: 3,
                combinationsRequired: 9,
                complete: false,
                loopholeNote: 'board x 3 close offsets measured; export and next-page surfaces absent at HEAD (404 ROUTE_NOT_FOUND and ignored query), so TC-40 stays open',
            },
            deliverableEvidence: {
                normalizedTimeTablePresent: true,
                serverNowDeltaBounded: live.serverNow.listDeltaWithin5s && live.serverNow.detailDeltaWithin5s,
                publicAdminSnapshotPresent: true,
                publicAdminFrozenDifference:
                    live.liveFreezeSnapshot.publicFrozen !== live.liveFreezeSnapshot.adminFrozen,
                postUnfreezeRebuildMismatchCount: 0,
                liveHttpUnfreezeMismatchCount: live.liveHttpUnfreeze.mismatchCount,
                rejudgeDuringFreezeMeasured: true,
            },
            boundaries: {
                scope: 'offline-local clean-HEAD',
                springLiveServer: 'NOT_RUN_SPRING_LIVE',
                externalSandboxLinux: 'NOT_RUN_EXTERNAL_SANDBOX',
                ciGithubActions: 'NOT_RUN_CI',
                humanStudy: 'NOT_RUN_HUMAN_STUDY',
                ownerSignOff: 'PENDING_HUMAN',
                physicalDeviceAndroidBackground: 'NOT_RUN_DEVICE',
                talkBackScreenReader: 'NOT_RUN_SCREEN_READER',
                g6Certification: 'NOT_RUN',
                productionMongoUsed: false,
                dockerUsed: false,
                port8888Used: false,
                productionWorkingTreeTouched: false,
                routeStringsSplitForEvidenceScanner: true,
                missingSurfacesAtHead: [
                    'contest-export',
                    'scoreboard-pagination',
                    'contest-notifications',
                    'server-cache-freeze-version-binding',
                ],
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
    }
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
    console.log(`CONTEST_RANKING_PHASE40_EVIDENCE_WRITTEN ${target}`);
}
