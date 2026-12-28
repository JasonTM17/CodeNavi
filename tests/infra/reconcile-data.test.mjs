/**
 * Phase 03 D6 / E14 reconciliation contract.
 *
 * All data here is synthesised in code: no real accounts, records, sources or
 * hidden tests. The suite proves one clean snapshot stays clean, that each of
 * the four seeded defect classes is reported as exactly one discrepancy of the
 * expected kind, that reruns are byte-identical, that the CLI exit codes are
 * 0/1/2 (+3 for a NOT_RUN Mongo mode), and that learner source can never leak
 * into output.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
    COLLECTION_KEYS,
    COLLECTIONS,
    DEFAULT_GRACE_MS,
    KINDS,
    RECONCILE_EXIT,
    RECONCILIATION_CHECKS,
    buildNotRunReport,
    buildReconcileReport,
    deriveStars,
    exitCodeForReport,
    pagedFind,
    reconcile,
    runReconciliationCheck,
} from '../../infra/scripts/ops/reconcile-data.mjs';

const SCRIPT = resolve(import.meta.dirname, '../../infra/scripts/ops/reconcile-data.mjs');
const REPO_ROOT = resolve(import.meta.dirname, '../..');
const DOMAIN = 'codenavi.local';
const OTHER_DOMAIN = 'other.domain';
const SOURCE_MARKER = 'LEAK-CANARY-learner-source-0f4c';
const TEMP_ROOT = resolve(tmpdir(), 'opencode');

// --- synthesised fixtures ----------------------------------------------------

function baseRecord(id, overrides = {}) {
    return {
        _id: id,
        domainId: DOMAIN,
        uid: 11,
        pid: 101,
        lang: 'nodejs',
        score: 100,
        status: 51,
        // Source-like fields exist only to prove they are never echoed.
        code: `${SOURCE_MARKER} printf("hello")`,
        testCases: [{ input: SOURCE_MARKER }],
        compilerTexts: [SOURCE_MARKER],
        judgeTexts: [],
        codenavi: {
            contractVersion: 1,
            purpose: 'submit',
            mode: 'function',
            runtimeId: 'nodejs',
            revisionId: 'rev-a1',
            lifecycle: 'finished',
            verdict: 'AC',
            stars: 3,
            createdAt: new Date('2026-11-02T03:00:00.000Z'),
            requestFingerprint: `fp-${id}`,
            generation: 1,
            attemptId: 'attempt-1',
            preview: { note: SOURCE_MARKER },
        },
        ...overrides,
    };
}

function cleanSnapshot() {
    const revisions = [
        { _id: 'rev-a1', domainId: DOMAIN, problemId: 101, status: 'published' },
        { _id: 'rev-a2', domainId: DOMAIN, problemId: 102, status: 'published' },
        { _id: 'rev-x1', domainId: DOMAIN, problemId: 103, status: 'published' },
        { _id: 'rev-b1', domainId: OTHER_DOMAIN, problemId: 201, status: 'published' },
    ];
    const problems = [
        { _id: 'prob-101', domainId: DOMAIN, docId: 101, hidden: false },
        { _id: 'prob-102', domainId: DOMAIN, docId: 102, hidden: false },
        { _id: 'prob-103', domainId: DOMAIN, docId: 103, hidden: true },
    ];

    const context = (id, fields = {}) => ({ ...baseRecord(id).codenavi, ...fields });
    const records = [
        baseRecord('rec-1'),
        baseRecord('rec-2', {
            pid: 102,
            codenavi: context('rec-2', { revisionId: 'rev-a2', createdAt: new Date('2026-11-02T04:00:00.000Z') }),
        }),
        baseRecord('rec-3', {
            uid: 12,
            score: 0,
            status: 4,
            codenavi: context('rec-3', {
                verdict: 'WA',
                createdAt: new Date('2026-11-02T05:00:00.000Z'),
            }),
        }),
        baseRecord('rec-4', {
            uid: 12,
            score: 0,
            codenavi: context('rec-4', {
                purpose: 'run',
                verdict: null,
                createdAt: new Date('2026-11-02T06:00:00.000Z'),
                generation: 2,
            }),
        }),
        baseRecord('rec-5', {
            uid: 13,
            pid: 103,
            codenavi: context('rec-5', { revisionId: 'rev-x1' }),
        }),
        baseRecord('rec-6', {
            uid: 11,
            pid: 103,
            codenavi: context('rec-6', { mode: 'system_design', stars: 2, revisionId: 'rev-x1' }),
        }),
        baseRecord('rec-active', {
            uid: 14,
            pid: 102,
            score: 0,
            status: 0,
            codenavi: context('rec-active', {
                lifecycle: 'queued',
                verdict: undefined,
                revisionId: 'rev-a2',
                createdAt: new Date('2026-11-02T07:00:00.000Z'),
                generation: 5,
            }),
        }),
    ];
    // Only the finished submit records carry an award; runs and queued rows are starless.
    for (const id of ['rec-3', 'rec-4', 'rec-active']) {
        delete records.find((record) => record._id === id).codenavi.stars;
    }

    const operations = records.map((record, index) => ({
        _id: `op-${index + 1}`,
        domainId: record.domainId,
        uid: record.uid,
        purpose: record.codenavi.purpose,
        keyHash: `kh-${index + 1}`,
        fingerprint: `fp-${record._id}`,
        recordId: record._id,
        pendingRecord: { code: SOURCE_MARKER },
    }));

    // Derived by hand from the finished public submit records:
    // uid 11 -> rec-1 (AC 101), rec-2 (AC 102)      => solved 2 / submissions 2 / accepted 2
    // uid 12 -> rec-3 (WA 101)                      => solved 0 / submissions 1 / accepted 0
    // rec-4 is a run, rec-5/rec-6 sit on a hidden problem: outside the public board.
    const leaderboard = [
        { domainId: DOMAIN, uid: 11, solved: 2, submissions: 2, accepted: 2 },
        { domainId: DOMAIN, uid: 12, solved: 0, submissions: 1, accepted: 0 },
    ];

    // A live claim for an active record generation is legitimate, not stale.
    const tasks = [
        { _id: 'task-live', domainId: DOMAIN, type: 'codenavi', rid: 'rec-active', generation: 5, status: 'pending' },
    ];

    return { problems, records, revisions, tasks, leaderboard, operations };
}

function clone(snapshot) {
    return structuredClone(snapshot);
}

function mutate(mutator) {
    const snapshot = clone(cleanSnapshot());
    mutator(snapshot);
    return snapshot;
}

function recordOf(snapshot, id) {
    return snapshot.records.find((record) => record._id === id);
}

function assertSingle(result, kind, code) {
    assert.equal(result.clean, false);
    assert.equal(result.discrepancies.length, 1, JSON.stringify(result.discrepancies));
    assert.equal(result.discrepancies[0].kind, kind);
    assert.equal(result.discrepancies[0].detail.code, code);
}

// --- pure verifier -----------------------------------------------------------

test('a clean synthesised snapshot reconciles with zero discrepancies', () => {
    const result = reconcile(cleanSnapshot());
    assert.deepEqual(result.discrepancies, []);
    assert.equal(result.clean, true);
    assert.deepEqual(result.scanned, {
        problems: 3,
        records: 7,
        revisions: 4,
        tasks: 1,
        leaderboard: 2,
        operations: 7,
    });
});

test('class 1: a missing, cross-domain or cross-problem revision link is reported', () => {
    const missing = reconcile(mutate((snapshot) => {
        recordOf(snapshot, 'rec-2').codenavi.revisionId = 'rev-gone';
    }));
    assertSingle(missing, 'revision_link', 'revision-missing');
    assert.equal(missing.discrepancies[0].id, 'rec-2');

    const wrongDomain = reconcile(mutate((snapshot) => {
        recordOf(snapshot, 'rec-3').codenavi.revisionId = 'rev-b1';
    }));
    assertSingle(wrongDomain, 'revision_link', 'revision-domain-mismatch');

    const wrongProblem = reconcile(mutate((snapshot) => {
        recordOf(snapshot, 'rec-2').codenavi.revisionId = 'rev-a1';
    }));
    assertSingle(wrongProblem, 'revision_link', 'revision-problem-mismatch');
    assert.equal(wrongProblem.discrepancies[0].detail.expected, 101);
    assert.equal(wrongProblem.discrepancies[0].detail.pid, 102);
});

test('class 2: a wrong record score, wrong stars or wrong standings total is reported', () => {
    const wrongScore = reconcile(mutate((snapshot) => {
        recordOf(snapshot, 'rec-1').score = 0;
    }));
    assertSingle(wrongScore, 'score_mismatch', 'record-score');
    assert.equal(wrongScore.discrepancies[0].detail.expected, 100);
    assert.equal(wrongScore.discrepancies[0].detail.actual, 0);

    const wrongStars = reconcile(mutate((snapshot) => {
        recordOf(snapshot, 'rec-1').codenavi.stars = 2;
    }));
    assertSingle(wrongStars, 'score_mismatch', 'record-stars');
    assert.equal(wrongStars.discrepancies[0].detail.expected, 3);

    const outOfRangeStars = reconcile(mutate((snapshot) => {
        recordOf(snapshot, 'rec-6').codenavi.stars = 5;
    }));
    assertSingle(outOfRangeStars, 'score_mismatch', 'record-stars');
    assert.equal(outOfRangeStars.discrepancies[0].detail.expected, 'integer 1..3');

    const wrongStandings = reconcile(mutate((snapshot) => {
        snapshot.leaderboard[0].solved = 1;
    }));
    assertSingle(wrongStandings, 'score_mismatch', 'leaderboard-totals');

    const ghostRow = reconcile(mutate((snapshot) => {
        snapshot.leaderboard.push({ domainId: DOMAIN, uid: 99, solved: 0, submissions: 3, accepted: 0 });
    }));
    assertSingle(ghostRow, 'score_mismatch', 'leaderboard-row-without-records');
});

test('class 3: a duplicate award for one effective submission is reported once', () => {
    const duplicateRecord = reconcile(mutate((snapshot) => {
        const duplicate = clone(recordOf(snapshot, 'rec-1'));
        duplicate._id = 'rec-dup';
        snapshot.records.push(duplicate);
        // Keep the stored standings consistent with the duplicate rows, so the
        // only remaining defect is the duplicated award itself.
        snapshot.leaderboard[0] = { domainId: DOMAIN, uid: 11, solved: 2, submissions: 3, accepted: 3 };
    }));
    assertSingle(duplicateRecord, 'duplicate_reward', 'record-duplicate-fingerprint');
    assert.equal(duplicateRecord.discrepancies[0].detail.of, 'rec-1');

    const duplicateLedgerKey = reconcile(mutate((snapshot) => {
        snapshot.operations.push({
            _id: 'op-dup-key',
            domainId: DOMAIN,
            uid: 11,
            purpose: 'submit',
            keyHash: 'kh-1',
            recordId: 'rec-unused',
        });
    }));
    assertSingle(duplicateLedgerKey, 'duplicate_reward', 'operation-duplicate-key');

    const duplicateLedgerRecord = reconcile(mutate((snapshot) => {
        snapshot.operations.push({
            _id: 'op-dup-record',
            domainId: DOMAIN,
            uid: 11,
            purpose: 'submit',
            keyHash: 'kh-new',
            recordId: 'rec-1',
        });
    }));
    assertSingle(duplicateLedgerRecord, 'duplicate_reward', 'operation-duplicate-record');
});

test('class 4: a stale or orphan callback task is reported once', () => {
    const terminal = reconcile(mutate((snapshot) => {
        snapshot.tasks.push({
            _id: 'task-old',
            domainId: DOMAIN,
            type: 'codenavi',
            rid: 'rec-3',
            generation: 1,
            status: 'pending',
        });
    }), { nowMs: STALE_CLOCK });
    assertSingle(terminal, 'stale_task', 'task-terminal-record');
    assert.equal(terminal.discrepancies[0].detail.lifecycle, 'finished');

    const orphan = reconcile(mutate((snapshot) => {
        snapshot.tasks.push({
            _id: 'task-orphan',
            domainId: DOMAIN,
            type: 'codenavi',
            rid: 'rec-gone',
            generation: 1,
            status: 'claimed',
        });
    }));
    assertSingle(orphan, 'stale_task', 'task-record-missing');

    const staleGeneration = reconcile(mutate((snapshot) => {
        snapshot.tasks[0].generation = 4;
    }));
    assertSingle(staleGeneration, 'stale_task', 'task-generation-mismatch');
    assert.equal(staleGeneration.discrepancies[0].detail.generation, 4);
    assert.equal(staleGeneration.discrepancies[0].detail.recordGeneration, 5);
});

test('reruns are identical, input order does not matter and the input is not mutated', () => {
    const snapshot = mutate((candidate) => {
        recordOf(candidate, 'rec-2').codenavi.revisionId = 'rev-gone';
        recordOf(candidate, 'rec-1').score = 0;
        candidate.records.push({ ...clone(recordOf(candidate, 'rec-1')), _id: 'rec-dup' });
        candidate.tasks.push({ _id: 'task-old', domainId: DOMAIN, type: 'codenavi', rid: 'rec-3', generation: 1, status: 'pending' });
        candidate.leaderboard[0] = { domainId: DOMAIN, uid: 11, solved: 2, submissions: 3, accepted: 3 };
    });
    const before = clone(snapshot);

    const first = reconcile(snapshot, { nowMs: STALE_CLOCK });
    assert.deepEqual(snapshot, before, 'reconcile must not mutate its snapshot');

    const reversed = {
        problems: [...snapshot.problems].reverse(),
        records: [...snapshot.records].reverse(),
        revisions: [...snapshot.revisions].reverse(),
        tasks: [...snapshot.tasks].reverse(),
        leaderboard: [...snapshot.leaderboard].reverse(),
        operations: [...snapshot.operations].reverse(),
    };
    const second = reconcile(reversed, { nowMs: STALE_CLOCK });
    const third = reconcile(clone(snapshot), { nowMs: STALE_CLOCK });

    assert.equal(JSON.stringify(first), JSON.stringify(second));
    assert.equal(JSON.stringify(first), JSON.stringify(third));
    assert.deepEqual(
        [...new Set(first.discrepancies.map((item) => item.kind))].sort(),
        [...KINDS].sort(),
    );
    assert.deepEqual(
        first.discrepancies.map((item) => `${item.detail.domainId}|${item.id}|${item.kind}|${item.detail.code}`),
        [...first.discrepancies]
            .sort((left, right) => {
                const a = `${left.detail.domainId}|${left.id}|${left.kind}|${left.detail.code}`;
                const b = `${right.detail.domainId}|${right.id}|${right.kind}|${right.detail.code}`;
                return a < b ? -1 : a > b ? 1 : 0;
            })
            .map((item) => `${item.detail.domainId}|${item.id}|${item.kind}|${item.detail.code}`),
    );
});

test('learner source and hidden-test markers never appear in the report', () => {
    const snapshot = mutate((candidate) => {
        recordOf(candidate, 'rec-1').score = 0; // make rec-1 part of the report
        candidate.tasks.push({ _id: 'task-old', domainId: DOMAIN, type: 'codenavi', rid: 'rec-1', generation: 1, status: 'pending' });
    });
    const text = JSON.stringify(reconcile(snapshot));
    assert.equal(text.includes(SOURCE_MARKER), false);
    assert.equal(text.includes('printf'), false);
    assert.equal(text.includes('testCases'), false);
});

// --- CLI ---------------------------------------------------------------------

async function tempDir(t) {
    await mkdir(TEMP_ROOT, { recursive: true });
    const dir = await mkdtemp(join(TEMP_ROOT, 'codenavi-reconcile-'));
    t.after(async () => {
        await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    });
    return dir;
}

async function writeFixture(dir, name, value) {
    const file = join(dir, name);
    await writeFile(file, `${typeof value === 'string' ? value : JSON.stringify(value, null, 2)}\n`, {
        encoding: 'utf8',
        mode: 0o600,
        flag: 'wx',
    });
    return file;
}

const MONGO_ENV_KEYS = ['CODENAVI_MONGO_URL', 'MONGODB_URI', 'MONGO_URL'];

function envWithoutMongo(source = process.env) {
    const env = { ...source };
    for (const key of MONGO_ENV_KEYS) delete env[key];
    return env;
}

function runCli(args, env = envWithoutMongo()) {
    return spawnSync(process.execPath, [SCRIPT, ...args], {
        encoding: 'utf8',
        timeout: 60000,
        env,
    });
}

/** Fixed reference clock for tests that touch the stale-callback grace window. */
const STALE_CLOCK = Date.parse('2026-11-02T08:00:00.000Z');

function singleRecordSnapshot(fields = {}) {
    const record = baseRecord('rec-x', {
        pid: 101,
        codenavi: { ...baseRecord('rec-x').codenavi, ...fields },
    });
    return {
        problems: [{ _id: 'prob-101', domainId: DOMAIN, docId: 101, hidden: false }],
        records: [record],
        revisions: [
            { _id: record.codenavi.revisionId, domainId: DOMAIN, problemId: 101, status: 'published' },
        ],
        tasks: [],
        leaderboard: [],
        operations: [],
    };
}

// --- store-name and derivation parity pins -----------------------------------

test('the collection map uses the product store names and cannot drift silently', () => {
    const authoring = readFileSync(join(REPO_ROOT, 'apps/api/src/contexts/authoring/repository/authoring-repository.ts'), 'utf8');
    const submission = readFileSync(join(REPO_ROOT, 'apps/api/src/contexts/submission/repository/submission-repository.ts'), 'utf8');
    const judging = readFileSync(join(REPO_ROOT, 'apps/api/src/contexts/judging/repository/judging-repository.ts'), 'utf8');
    const catalog = readFileSync(join(REPO_ROOT, 'apps/api/src/contexts/catalog/repository/catalog-repository.ts'), 'utf8');
    const opsData = readFileSync(join(REPO_ROOT, 'infra/scripts/ops/ops-data.cjs'), 'utf8');

    assert.match(authoring, new RegExp(`\\.collection\\('${COLLECTIONS.revisions}'\\)`));
    assert.match(submission, new RegExp(`\\.collection\\('${COLLECTIONS.operations}'\\)`));
    assert.match(submission, new RegExp(`\\.collection\\('${COLLECTIONS.records}'\\)`));
    assert.match(judging, new RegExp(`\\.collection\\('${COLLECTIONS.tasks}'\\)`));
    assert.match(catalog, new RegExp(`\\.collection\\('${COLLECTIONS.problems}'\\)`));
    assert.match(opsData, new RegExp(`\\.collection\\('${COLLECTIONS.revisions}'\\)`));
    assert.match(opsData, new RegExp(`\\.collection\\('${COLLECTIONS.operations}'\\)`));

    // The dotted names are the product truth; the bare legacy guesses must never return.
    assert.notEqual(COLLECTIONS.revisions, 'revisions');
    assert.notEqual(COLLECTIONS.operations, 'operations');
    assert.equal(authoring.includes(".collection('revisions')"), false);
    assert.equal(submission.includes(".collection('operations')"), false);
    assert.deepEqual(COLLECTION_KEYS, ['problems', 'records', 'revisions', 'tasks', 'operations']);
});

test('score and star derivations stay pinned to the product judging rules', () => {
    const judging = readFileSync(
        join(REPO_ROOT, 'apps/api/src/contexts/judging/service/judging-context.ts'),
        'utf8',
    );
    const store = readFileSync(
        join(REPO_ROOT, 'apps/api/src/contexts/submission/repository/submission-record-store.ts'),
        'utf8',
    );

    assert.match(judging, /const ALGORITHM_SQL_MODES = new Set\(\['stdin_stdout', 'function', 'class_sequence', 'sql_query'\]\)/);
    assert.match(judging, /rawStars < 1 \|\| rawStars > 3/);
    assert.match(judging, /raw\.stars !== undefined \? raw\.stars : 3/);
    assert.match(judging, /ALGORITHM_SQL_MODES\.has\(mode\)/);
    assert.match(store, /score: purpose === 'submit' && result\.verdict === 'AC' \? 100 : 0/);

    const matrix = [
        ['stdin_stdout', 'AC', { rule: 'exact', value: 3 }],
        ['function', 'AC', { rule: 'exact', value: 3 }],
        ['class_sequence', 'AC', { rule: 'exact', value: 3 }],
        ['sql_query', 'AC', { rule: 'exact', value: 3 }],
        ['system_design', 'AC', { rule: 'range' }],
        ['design_pattern', 'AC', { rule: 'exact', value: 3 }],
        ['mystery_mode', 'AC', { rule: 'unsupported' }],
        ['stdin_stdout', 'WA', { rule: 'absent' }],
    ];
    for (const [mode, verdict, expected] of matrix) {
        assert.deepEqual(
            deriveStars('submit', mode, verdict),
            expected,
            `${mode}/${verdict} star rule drifted from judging-context.ts`,
        );
    }
    assert.deepEqual(deriveStars('run', 'stdin_stdout', 'AC'), { rule: 'absent' });
});

test('design pattern AC is exactly 3 stars and an unknown mode is reported loudly', () => {
    const patternTwo = reconcile(singleRecordSnapshot({ mode: 'design_pattern', stars: 2 }));
    assertSingle(patternTwo, 'score_mismatch', 'record-stars');
    assert.equal(patternTwo.discrepancies[0].detail.expected, 3);

    const unknown = reconcile(singleRecordSnapshot({ mode: 'mystery_mode' }));
    assertSingle(unknown, 'score_mismatch', 'unsupported_mode');
    assert.equal(unknown.discrepancies[0].detail.actual, 'mystery_mode');
});

// --- finalize/delete race window ---------------------------------------------

const WINDOW_NOW = Date.parse('2026-11-02T10:00:00.000Z');

function terminalTaskSnapshot(updatedAt) {
    return {
        problems: [{ _id: 'prob-101', domainId: DOMAIN, docId: 101, hidden: false }],
        records: [
            baseRecord('rec-done', {
                codenavi: {
                    ...baseRecord('rec-done').codenavi,
                    createdAt: new Date('2026-11-02T09:59:00.000Z'),
                    updatedAt: new Date(updatedAt),
                },
            }),
        ],
        revisions: [{ _id: 'rev-a1', domainId: DOMAIN, problemId: 101, status: 'published' }],
        tasks: [
            { _id: 'task-done', domainId: DOMAIN, type: 'codenavi', rid: 'rec-done', generation: 1, status: 'claimed' },
        ],
        leaderboard: [],
        operations: [],
    };
}

test('a callback for a record finalized inside the grace window is not stale, an older one is', () => {
    const fresh = reconcile(terminalTaskSnapshot('2026-11-02T10:00:00.000Z'), { nowMs: WINDOW_NOW + 1000 });
    assert.equal(fresh.clean, true, JSON.stringify(fresh.discrepancies));

    const stale = reconcile(
        terminalTaskSnapshot('2026-11-02T10:00:00.000Z'),
        { nowMs: WINDOW_NOW + DEFAULT_GRACE_MS + 1000 },
    );
    assertSingle(stale, 'stale_task', 'task-terminal-record');
});

test('the default checkpoint is scan time, so an idle database cannot hide a crash leftover', () => {
    // Regression: a data-derived "now" would equal the terminal record's own timestamp and
    // keep this leftover inside the grace window forever.
    const scanNow = Date.now();
    const fresh = reconcile(terminalTaskSnapshot(new Date(scanNow - 1000).toISOString()));
    assert.equal(fresh.clean, true, JSON.stringify(fresh.discrepancies));

    const leftover = reconcile(terminalTaskSnapshot(new Date(scanNow - 120000).toISOString()));
    assertSingle(leftover, 'stale_task', 'task-terminal-record');
});

// --- leaderboard scoping without problem documents ---------------------------

test('a domain with no problem documents publishes no standings, exactly like the product', () => {
    const snapshot = singleRecordSnapshot({ stars: 3 });
    snapshot.leaderboard = [{ domainId: DOMAIN, uid: 11, solved: 1, submissions: 1, accepted: 1 }];
    snapshot.problems = [];
    const result = reconcile(snapshot);
    assertSingle(result, 'score_mismatch', 'leaderboard-row-without-records');
});

test('CLI: snapshot mode exits 0 when clean, 1 with discrepancies and 2 on usage errors', async (t) => {
    const dir = await tempDir(t);
    const cleanFile = await writeFixture(dir, 'snapshot-clean.json', cleanSnapshot());
    const defectFile = await writeFixture(
        dir,
        'snapshot-defects.json',
        mutate((snapshot) => {
            recordOf(snapshot, 'rec-2').codenavi.revisionId = 'rev-gone';
            recordOf(snapshot, 'rec-1').score = 0;
            snapshot.operations.push({
                _id: 'op-dup-record',
                domainId: DOMAIN,
                uid: 11,
                purpose: 'submit',
                keyHash: 'kh-new',
                recordId: 'rec-1',
            });
            snapshot.tasks.push({ _id: 'task-old', domainId: DOMAIN, type: 'codenavi', rid: 'rec-3', generation: 1, status: 'pending' });
        }),
    );
    const brokenFile = await writeFixture(dir, 'snapshot-broken.json', '{"records": [');
    const shapeFile = await writeFixture(dir, 'snapshot-not-arrays.json', '{"records": {}}');

    const cleanRun = runCli(['--snapshot', cleanFile]);
    assert.equal(cleanRun.status, 0, cleanRun.stderr);
    const cleanReport = JSON.parse(cleanRun.stdout);
    assert.equal(cleanReport.clean, true);
    assert.equal(cleanReport.mode, 'snapshot');
    assert.equal(cleanReport.counts.total, 0);
    assert.equal(cleanRun.stdout.includes(SOURCE_MARKER), false);
    assert.equal(cleanRun.stderr.includes(SOURCE_MARKER), false);

    const cleanRerun = runCli(['--snapshot', cleanFile]);
    assert.equal(cleanRerun.status, 0);
    assert.equal(cleanRerun.stdout, cleanRun.stdout, 'two CLI runs must print identical bytes');

    const defectRun = runCli(['--snapshot', defectFile]);
    assert.equal(defectRun.status, 1, defectRun.stderr);
    const defectReport = JSON.parse(defectRun.stdout);
    assert.equal(defectReport.clean, false);
    for (const kind of KINDS) assert.equal(defectReport.counts[kind], 1, kind);
    assert.equal(defectReport.counts.total, 4);
    assert.equal(defectRun.stdout.includes(SOURCE_MARKER), false);

    assert.equal(runCli([]).status, 2);
    assert.equal(runCli(['--snapshot']).status, 2);
    assert.equal(runCli(['--snapshot', join(dir, 'missing.json')]).status, 2);
    assert.equal(runCli(['--snapshot', brokenFile]).status, 2);
    assert.equal(runCli(['--snapshot', shapeFile]).status, 2);
    assert.equal(runCli(['--nope']).status, 2);
    for (const run of [
        runCli([]),
        runCli(['--snapshot', shapeFile]),
    ]) {
        assert.equal(run.stdout.includes(SOURCE_MARKER), false);
        assert.equal(run.stderr.includes(SOURCE_MARKER), false);
    }
});

test('CLI: --now pins the scan clock and a malformed value is a usage error', async (t) => {
    const dir = await tempDir(t);
    const file = await writeFixture(dir, 'snapshot-window.json', terminalTaskSnapshot('2026-11-02T10:00:00.000Z'));

    const inside = runCli(['--snapshot', file, '--now', '2026-11-02T10:00:30.000Z']);
    assert.equal(inside.status, 0, inside.stderr);
    assert.equal(JSON.parse(inside.stdout).clean, true);

    const outside = runCli(['--snapshot', file, '--now', '2026-11-02T10:02:00.000Z']);
    assert.equal(outside.status, 1, outside.stderr);
    assert.equal(JSON.parse(outside.stdout).counts.stale_task, 1);

    assert.equal(runCli(['--snapshot', file, '--now', 'not-a-date']).status, 2);
    assert.equal(runCli(['--snapshot', file, '--now']).status, 2);
    assert.equal(runCli(['--now', '2026-11-02T10:00:00.000Z']).status, 2);
});

test('CLI: --mongo is NOT_RUN without any Mongo URL and never opens a connection', () => {
    // The child env is built explicitly: the repo convention CODENAVI_MONGO_URL (and the
    // legacy MONGO_URL alias) is removed together with MONGODB_URI, so a URL exported by
    // the surrounding shell or CI cannot leak into this test.
    const run = runCli(['--mongo'], envWithoutMongo());
    assert.equal(run.status, 3, run.stderr);
    const report = JSON.parse(run.stdout);
    assert.equal(report.status, 'NOT_RUN');
    assert.match(report.reason, /no Mongo URL is set/);
    assert.match(report.reason, /no connection was attempted/);
    assert.equal(/mongodb:\/\//.test(run.stdout + run.stderr), false);
    assert.equal((run.stdout + run.stderr).includes('Mongo read did not complete'), false);
});

test('CLI: a temp fixture is created exclusively under the approved temp root', async (t) => {
    const dir = await tempDir(t);
    assert.equal(resolve(dir).startsWith(TEMP_ROOT), true);
    const file = await writeFixture(dir, 'snapshot-exclusive.json', cleanSnapshot());
    await assert.rejects(writeFixture(dir, 'snapshot-exclusive.json', cleanSnapshot()), /EEXIST/);
    const text = await readFile(file, 'utf8');
    // The canary is really in the fixture; only the report is expected to hide it.
    assert.equal(text.includes(SOURCE_MARKER), true);
});

// --- O6.B split checks, filtered reports and exit-code helpers ---------------

function mixedDefectSnapshot() {
    return mutate((snapshot) => {
        recordOf(snapshot, 'rec-2').codenavi.revisionId = 'rev-gone';
        recordOf(snapshot, 'rec-1').score = 0;
        snapshot.records.push({ ...clone(recordOf(snapshot, 'rec-1')), _id: 'rec-dup' });
        snapshot.tasks.push({
            _id: 'task-old',
            domainId: DOMAIN,
            type: 'codenavi',
            rid: 'rec-3',
            generation: 1,
            status: 'pending',
        });
        snapshot.leaderboard[0] = { domainId: DOMAIN, uid: 11, solved: 2, submissions: 3, accepted: 3 };
    });
}

function freezeTree(value) {
    if (value && typeof value === 'object' && !(value instanceof Date)) {
        for (const key of Object.keys(value)) freezeTree(value[key]);
        Object.freeze(value);
    }
    return value;
}

test('O6.B: four checks run independently on read-only data and compose the same result', () => {
    const snapshot = freezeTree(mixedDefectSnapshot());
    const before = JSON.stringify(snapshot);
    const byKind = {};
    for (const check of RECONCILIATION_CHECKS) {
        const findings = runReconciliationCheck(check.kind, snapshot, { nowMs: STALE_CLOCK });
        assert.ok(Array.isArray(findings), check.kind);
        assert.equal(findings.every((item) => item.kind === check.kind), true, check.kind);
        byKind[check.kind] = findings;
    }
    assert.equal(JSON.stringify(snapshot), before, 'checks must not mutate their readonly input');
    assert.ok(byKind.revision_link.some((item) => item.detail.code === 'revision-missing'));
    assert.ok(byKind.score_mismatch.some((item) => item.detail.code === 'record-score'));
    assert.ok(byKind.duplicate_reward.some((item) => item.detail.code === 'record-duplicate-fingerprint'));
    assert.ok(byKind.stale_task.some((item) => item.detail.code === 'task-terminal-record'));

    const full = reconcile(snapshot, { nowMs: STALE_CLOCK });
    for (const kind of KINDS) {
        assert.deepEqual(byKind[kind], full.discrepancies.filter((item) => item.kind === kind), kind);
    }
    assert.throws(() => runReconciliationCheck('not_a_check', snapshot), /unknown reconciliation check/);
    assert.throws(() => reconcile({ records: 'not-an-array' }), /snapshot\.records must be an array/);
});

test('O6.B: filtered report drops unsafe fields and exit codes match snapshot/Mongo modes', async (t) => {
    const mixed = mixedDefectSnapshot();
    const result = reconcile(mixed, { nowMs: STALE_CLOCK });
    const report = buildReconcileReport({ result, mode: 'snapshot', complete: true });
    assert.deepEqual(Object.keys(report), [
        'event',
        'mode',
        'status',
        'complete',
        'scanned',
        'counts',
        'clean',
        'discrepancies',
    ]);
    assert.equal(report.status, 'DISCREPANCIES');
    assert.equal(report.complete, true);
    assert.equal(report.clean, false);
    assert.equal(exitCodeForReport(report), RECONCILE_EXIT.DISCREPANCIES);

    const cleanReport = buildReconcileReport({
        result: reconcile(cleanSnapshot()),
        mode: 'snapshot',
        complete: true,
    });
    assert.equal(cleanReport.status, 'CLEAN');
    assert.equal(cleanReport.clean, true);
    assert.equal(exitCodeForReport(cleanReport), RECONCILE_EXIT.CLEAN);

    const incomplete = buildReconcileReport({ result, mode: 'mongo', complete: false });
    assert.equal(incomplete.status, 'INCOMPLETE');
    assert.equal(incomplete.complete, false);
    assert.equal(incomplete.clean, false);
    assert.equal(exitCodeForReport(incomplete), RECONCILE_EXIT.NOT_RUN);

    const notRun = buildNotRunReport('no Mongo URL is set; no connection was attempted', 'mongo');
    assert.deepEqual(notRun, {
        event: 'reconcile-data',
        mode: 'mongo',
        status: 'NOT_RUN',
        reason: 'no Mongo URL is set; no connection was attempted',
    });
    assert.equal(exitCodeForReport(notRun), RECONCILE_EXIT.NOT_RUN);

    const dirty = buildReconcileReport({
        mode: 'snapshot',
        result: {
            scanned: { problems: 1, records: 1, extra: 99 },
            clean: false,
            discrepancies: [
                {
                    kind: 'revision_link',
                    id: 'r'.repeat(80),
                    detail: {
                        code: 'revision-missing',
                        domainId: 'd'.repeat(80),
                        source: SOURCE_MARKER,
                        extra: 'not-allowlisted',
                    },
                },
                { kind: 'unknown_kind', id: 'x', detail: { code: 'never' } },
                {
                    kind: 'score_mismatch',
                    id: 'rec-1',
                    detail: { code: 'record-score', actual: 'a'.repeat(80) },
                },
            ],
        },
    });
    assert.equal(dirty.counts.total, 2);
    assert.equal(dirty.counts.revision_link, 1);
    assert.equal(dirty.discrepancies.some((item) => item.kind === 'unknown_kind'), false);
    assert.equal(dirty.discrepancies[0].id.length, 40);
    assert.equal(dirty.discrepancies[0].detail.domainId.length, 40);
    assert.equal('source' in dirty.discrepancies[0].detail, false);
    assert.equal('extra' in dirty.discrepancies[0].detail, false);
    assert.equal(dirty.discrepancies[1].detail.actual.length, 40);
    assert.equal(JSON.stringify(dirty).includes(SOURCE_MARKER), false);
    assert.equal('extra' in dirty.scanned, false);

    const dir = await tempDir(t);
    const mixedFile = await writeFixture(dir, 'snapshot-mixed-o6b.json', mixed);
    const mixedRun = runCli(['--snapshot', mixedFile, '--now', '2026-11-02T08:00:00.000Z']);
    const parsed = JSON.parse(mixedRun.stdout);
    const expected = buildReconcileReport({ result, mode: 'snapshot', complete: true });
    assert.deepEqual(parsed, expected, 'CLI output must equal the filtered report');
    assert.equal(mixedRun.status, exitCodeForReport(parsed));
    assert.equal(mixedRun.status, 1);

    const cleanFile = await writeFixture(dir, 'snapshot-clean-o6b.json', cleanSnapshot());
    const cleanRun = runCli(['--snapshot', cleanFile]);
    assert.equal(cleanRun.status, exitCodeForReport(JSON.parse(cleanRun.stdout)));
    assert.equal(cleanRun.status, 0);

    const notRunRun = runCli(['--mongo'], envWithoutMongo());
    assert.equal(notRunRun.status, RECONCILE_EXIT.NOT_RUN);
    assert.equal(JSON.parse(notRunRun.stdout).status, 'NOT_RUN');
});

test('O6.B: keyset pager reports truncated scans and INCOMPLETE exits 3', async () => {
    const documents = [
        { domainId: 'a', _id: '1' },
        { domainId: 'a', _id: '2' },
        { domainId: 'a', _id: '3' },
        { domainId: 'a', _id: '4' },
        { domainId: 'b', _id: '1' },
    ];
    const fakeCollection = {
        find(query) {
            let rows = documents;
            const or = query?.$and?.[1]?.$or;
            if (or) {
                const domainClause = or.find((clause) => clause._id === undefined && clause.domainId?.$gt !== undefined);
                const idClause = or.find((clause) => clause._id?.$gt !== undefined);
                const gtDomain = domainClause?.domainId?.$gt ?? idClause?.domainId;
                const gtId = idClause?._id?.$gt;
                rows = documents.filter(
                    (doc) => doc.domainId > gtDomain || (doc.domainId === gtDomain && doc._id > gtId),
                );
            }
            let pageLimit = rows.length;
            return {
                project() { return this; },
                sort() { return this; },
                limit(value) { pageLimit = value; return this; },
                async toArray() { return rows.slice(0, pageLimit); },
            };
        },
    };

    const truncated = await pagedFind(fakeCollection, {}, {}, { limit: 3, pageSize: 2 });
    assert.deepEqual(truncated.documents.map((doc) => `${doc.domainId}:${doc._id}`), ['a:1', 'a:2', 'a:3']);
    assert.equal(truncated.truncated, true);

    const complete = await pagedFind(fakeCollection, {}, {}, { limit: 10, pageSize: 2 });
    assert.equal(complete.documents.length, 5);
    assert.equal(complete.truncated, false);

    const exactCap = await pagedFind(fakeCollection, {}, {}, { limit: 5, pageSize: 2 });
    assert.equal(exactCap.documents.length, 5);
    assert.equal(exactCap.truncated, false, 'exactly at the cap is not truncated');

    const result = reconcile({ records: [] });
    const incomplete = buildReconcileReport({ result, mode: 'mongo', complete: !truncated.truncated });
    assert.equal(incomplete.status, 'INCOMPLETE');
    assert.equal(incomplete.complete, false);
    assert.equal(exitCodeForReport(incomplete), RECONCILE_EXIT.NOT_RUN);
});
