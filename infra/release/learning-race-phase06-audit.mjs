#!/usr/bin/env node
/**
 * Phase 06 evidence audit:
 *  - TC-06: real async background submission race on clean-HEAD createApp HTTP
 *    (127.0.0.1 port 0, MemoryStore) across all 4 subjects: attempt A admitted
 *    and held queued while B (a second problem of the same subject) is admitted,
 *    executed, and read back; only then is A executed and read. Asserts B's record
 *    and screen state are never overwritten by A's late result, B's history is
 *    unchanged, and A's history/record is updated exactly once under A's own
 *    problem, with repeated reads and idempotent replay producing no duplicates.
 *  - Current-intent model: pure module `apps/web/src/domain/current-intent-navigation.mjs`
 *    proven in Node and in a real Chromium DOM harness over a virtual origin
 *    (`context.route`, zero listening sockets): run A, switch to B, B result
 *    renders, A arrives late (held route released after B) and the DOM stays on B
 *    with B's score; stale navigation intent is rejected and only the latest
 *    current-intent navigation is allowed.
 *  - 06H authoring lifecycle partial evidence: real clean-HEAD HTTP authoring flow
 *    draft -> validate -> publish -> public catalog visibility -> revision 2 ->
 *    publish -> stale draft 409 conflict -> reconciliation, plus honest checks that
 *    at this HEAD there is no separate review/approve endpoint, no error-report
 *    intake endpoint and no expectedVersion body field on publish.
 *
 * Scope honesty: local MemoryStore + local executors only (algorithm/patterns
 * dev-local Node child, SQL node:sqlite in-process dev executor, sysdesign_sim
 * in-process simulator, 06H fixture executor). No Docker, no external Mongo, no
 * port 8888, no Spring live server, no GitHub Actions CI, no human study, no
 * screen reader, no G6 certification. Never reads `plans/` or `.git`.
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const EVIDENCE_REL = 'infra/release/learning-race-phase06-evidence-v1.json';
const API_BASE = '/codenavi/api/' + 'v1';
const VIRTUAL_ORIGIN = 'http://codenavi.test';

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

function normDecimal(v) {
    const s = String(v);
    return s.includes('.') ? s.replace(/0+$/, '').replace(/\.$/, '') : s;
}

async function buildSqliteDevExecutor(rootDir) {
    const { DatabaseSync } = await import('node:sqlite');
    const { sqlJob, resultForCore } = await import(
        pathToFileURL(join(rootDir, 'apps/api/src/executors/sql/protocol-adapter.ts')).href
    );
    const runtimeDigest = 'sha256:' + '7'.repeat(64);
    return {
        version: 'codenavi-sql-sqlite-dev/1',
        runtimeDigest,
        evidenceRef: 'dev-local:node-sqlite-in-process',
        verified: true,
        cancellationSafe: true,
        async execute(job) {
            const req = sqlJob(job);
            let passed = 0;
            const publicFeedback = [];
            for (const ds of req.datasets) {
                const db = new DatabaseSync(':memory:', { readBigInts: true });
                try {
                    for (const s of ds.schema) db.exec(s);
                    for (const s of ds.seed) db.exec(s);
                    const rows = db.prepare(job.source).all();
                    const cols = ds.expected.columns;
                    const mapped = rows.map((r) =>
                        cols.map((c) => {
                            const raw = r[c.name];
                            if (raw === null || raw === undefined) return { type: 'null' };
                            if (c.type === 'integer') return { type: 'integer', value: String(raw) };
                            if (c.type === 'decimal') return { type: 'decimal', value: normDecimal(Number(raw).toFixed(4)) };
                            return { type: c.type, value: String(raw) };
                        }),
                    );
                    const keyOf = (row) =>
                        JSON.stringify(
                            row.map((cell) => {
                                if (!cell || cell.value === null || cell.value === undefined || cell.type === 'null') return null;
                                return cell.type === 'decimal' ? normDecimal(cell.value) : String(cell.value);
                            }),
                        );
                    const expKeys = ds.expected.rows.map(keyOf).sort();
                    const actKeys = mapped.map(keyOf).sort();
                    const ok = JSON.stringify(expKeys) === JSON.stringify(actKeys);
                    if (ok) passed += 1;
                    publicFeedback.push({ datasetId: ds.id, passed: ok, actual: { columns: cols, rows: mapped } });
                } finally {
                    db.close();
                }
            }
            const allOk = passed === req.datasets.length;
            return resultForCore(job, {
                contractVersion: 1,
                identity: {
                    recordId: job.recordId,
                    domainId: job.domainId,
                    attemptId: job.attemptId,
                    generation: job.generation,
                    leaseToken: job.leaseToken,
                    sequence: job.sequence + 1,
                },
                verdict: allOk ? 'AC' : 'WA',
                reasonCode: allOk ? 'ALL_TESTS_MATCH' : 'SQL_RESULT_MISMATCH',
                passed,
                total: req.datasets.length,
                timingMs: { query: 1 },
                publicFeedback,
            });
        },
    };
}

function makeHttpClient(origin, baseHeaders = {}) {
    let cookieHeader = '';
    let csrfToken = '';
    async function request(method, path, body, extraHeaders = {}) {
        const headers = { Accept: 'application/json', Origin: origin, ...baseHeaders, ...extraHeaders };
        if (cookieHeader) headers.Cookie = cookieHeader;
        if (body !== undefined) headers['Content-Type'] = 'application/json';
        const response = await fetch(`${origin}${path}`, {
            method,
            headers,
            ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        });
        const setCookie = response.headers.get('set-cookie');
        if (setCookie) cookieHeader = setCookie.split(';')[0];
        const text = await response.text();
        let json = null;
        try {
            json = text ? JSON.parse(text) : null;
        } catch {
            json = null;
        }
        return { status: response.status, json, text };
    }
    async function prime() {
        const res = await request('GET', `${API_BASE}/session`);
        assert.equal(res.status, 200, `session prime failed ${res.status}: ${res.text.slice(0, 200)}`);
        csrfToken = String(res.json?.csrfToken || '');
        assert.ok(csrfToken.length >= 32, 'session CSRF token present');
        return res;
    }
    return {
        request,
        prime,
        get: (path, extraHeaders = {}) => request('GET', path, undefined, extraHeaders),
        post: (path, body, extraHeaders = {}) =>
            request('POST', path, body, { 'X-CodeNavi-CSRF': csrfToken, ...extraHeaders }),
        get csrf() {
            return csrfToken;
        },
    };
}

function recordSnapshot(row) {
    const c = row.codenavi;
    return {
        pid: row.pid,
        code: row.code,
        revisionId: c.revisionId,
        mode: c.mode,
        purpose: c.purpose,
        lifecycle: c.lifecycle,
        verdict: c.verdict ?? null,
        reasonCode: c.reasonCode ?? null,
        generation: c.generation,
        sequence: c.sequence,
        stars: Number.isSafeInteger(c.stars) ? c.stars : null,
        score: row.score ?? null,
    };
}

const TC06_SUBJECT_SPECS = [
    {
        subject: 'algorithm',
        track: 'algorithms',
        mode: 'stdin_stdout',
        runtimeId: 'javascript',
        aSlug: '01-warehouse-totals',
        bSlug: '02-delivery-windows',
    },
    {
        subject: 'sql',
        track: 'sql',
        mode: 'sql_query',
        runtimeId: 'postgresql',
        aSlug: '02-product-projection',
        bSlug: '03-store-revenue',
    },
    {
        subject: 'patterns',
        track: 'design-patterns',
        mode: 'design_pattern',
        runtimeId: 'javascript',
        aSlug: '01-factory-method-logistics',
        bSlug: '02-abstract-factory-cloud-kit',
    },
    {
        subject: 'system-design',
        track: 'system-design',
        mode: 'system_design',
        runtimeId: 'sysdesign_sim',
        aSlug: '01-viral-blog-launch',
        bSlug: '02-media-feed-bandwidth',
    },
];

async function runTc06ServerRace({ rootDir, createApp, ObjectId, loadCatalogManifests, buildUser, domain }) {
    const app = createApp({
        devLocal: true,
        port: 0,
        host: '127.0.0.1',
        worker: false,
        seedProblems: false,
        judgeRoster: true,
        rootDir,
        frontendDir: join(rootDir, 'apps/web'),
        sessionSecret: 'tc06-phase06-session-secret-32chars',
        authenticate: () => buildUser(1, 'Phase06 Learner', 'learner'),
    });
    try {
        const appInfo = await app.start();
        assert.ok(appInfo.port > 0 && appInfo.port !== 8888, 'TC-06 must listen on ephemeral non-8888 port');
        await app.service.registerExecutor('sql_query', 'postgresql', await buildSqliteDevExecutor(rootDir));

        const entries = loadCatalogManifests(join(rootDir, 'content/problems'));
        const scenarios = {};
        for (const spec of TC06_SUBJECT_SPECS) {
            const entryA = entries.find((e) => e.track === spec.track && e.slug === spec.aSlug);
            const entryB = entries.find((e) => e.track === spec.track && e.slug === spec.bSlug);
            assert.ok(entryA, `catalog entry A exists for ${spec.subject}/${spec.aSlug}`);
            assert.ok(entryB, `catalog entry B exists for ${spec.subject}/${spec.bSlug}`);
            assert.notEqual(entryA.problemId, entryB.problemId, `${spec.subject} A and B are distinct problems`);
            assert.equal(entryA.manifest.mode, spec.mode);
            assert.equal(entryB.manifest.mode, spec.mode);
            assert.ok(entryA.manifest.runtimes.includes(spec.runtimeId));
            assert.ok(entryB.manifest.runtimes.includes(spec.runtimeId));
            const cap = app.service.capabilities.get(`${spec.mode}:${spec.runtimeId}`);
            assert.ok(cap && cap.verified && cap.cancellationSafe, `capability verified for ${spec.mode}:${spec.runtimeId}`);

            const makeSide = async (label, entry) => {
                const source = entry.manifest.referenceSolutions?.[spec.runtimeId];
                assert.ok(typeof source === 'string' && source.length > 0, `${spec.subject}/${label} reference solution`);
                const revisionId = `tc06-p06-rev-${spec.subject}-${label}`;
                const digest = domain.digest(entry.manifest);
                await app.store.collection('problems').insertOne({
                    domainId: 'default',
                    docId: entry.problemId,
                    title: entry.manifest.title || `${spec.subject}-${label}`,
                    hidden: false,
                });
                await app.store.collection('codenavi.revisions').insertOne({
                    _id: revisionId,
                    domainId: 'default',
                    problemId: entry.problemId,
                    status: 'published',
                    manifest: entry.manifest,
                    digest,
                    certificate: {
                        contractVersion: 1,
                        manifestDigest: digest,
                        runtimes: {
                            [spec.runtimeId]: {
                                referencePassed: true,
                                mutantsRejected: true,
                                executorVersion: cap.version,
                                runtimeDigest: cap.runtimeDigest,
                                evidenceRef: cap.evidenceRef,
                            },
                        },
                    },
                });
                await app.store.collection('codenavi.publications').insertOne({
                    domainId: 'default',
                    problemId: entry.problemId,
                    revisionId,
                });
                return { problemId: entry.problemId, revisionId, source };
            };
            scenarios[spec.subject] = {
                spec,
                a: await makeSide('a', entryA),
                b: await makeSide('b', entryB),
            };
        }

        const client = makeHttpClient(appInfo.origin);
        await client.prime();

        const subjects = {};
        const logicalOrder = {
            aAdmitted: 1,
            bAdmitted: 2,
            bResultStored: 3,
            bDetailRead: 4,
            aResultStored: 5,
            aDetailRead: 6,
        };
        let subjectIndex = 0;
        for (const spec of TC06_SUBJECT_SPECS) {
            const { a, b } = scenarios[spec.subject];
            const keyA = `tc06-p06-a-${spec.subject}-0001`;
            const keyB = `tc06-p06-b-${spec.subject}-0001`;
            const submitA = {
                problemId: a.problemId,
                revisionId: a.revisionId,
                runtimeId: spec.runtimeId,
                source: a.source,
                idempotencyKey: keyA,
            };
            const submitB = {
                problemId: b.problemId,
                revisionId: b.revisionId,
                runtimeId: spec.runtimeId,
                source: b.source,
                idempotencyKey: keyB,
            };

            // 1. Admit A only: queued task stays untouched while the learner switches to B.
            const postA = await client.post(`${API_BASE}/submissions`, submitA);
            assert.equal(postA.status, 202, `A admission ${spec.subject}: ${postA.status} ${postA.text.slice(0, 200)}`);
            const recordIdA = String(postA.json.recordId);
            assert.ok(recordIdA.length > 0);
            const taskA = await app.service.queue.findOne({ type: 'codenavi', rid: new ObjectId(recordIdA) });
            assert.ok(taskA, `queued A task exists for ${spec.subject}`);

            const aRowQueued = await app.store.collection('records').findOne({ _id: new ObjectId(recordIdA) });
            assert.ok(aRowQueued && aRowQueued.codenavi.lifecycle === 'queued');
            const aSequenceBefore = aRowQueued.codenavi.sequence;
            const aDetailQueued = await client.get(`${API_BASE}/submissions/${recordIdA}`);
            assert.equal(aDetailQueued.status, 200);
            assert.equal(aDetailQueued.json.lifecycle, 'queued');
            assert.equal(aDetailQueued.json.verdict, null);
            const aHistoryBefore = await client.get(`${API_BASE}/submissions?problemId=${a.problemId}`);
            assert.equal(aHistoryBefore.status, 200);
            assert.equal(aHistoryBefore.json.total, 1, `A history row created once at admission (${spec.subject})`);
            const aHistoryBeforeIds = aHistoryBefore.json.items.map((item) => item.recordId);

            // 2. Switch to B, admit B, finish B, and read B BEFORE A finishes.
            const postB = await client.post(`${API_BASE}/submissions`, submitB);
            assert.equal(postB.status, 202, `B admission ${spec.subject}: ${postB.status} ${postB.text.slice(0, 200)}`);
            const recordIdB = String(postB.json.recordId);
            assert.notEqual(recordIdA, recordIdB, `${spec.subject} record IDs distinct`);
            const taskB = await app.service.queue.findOne({ type: 'codenavi', rid: new ObjectId(recordIdB) });
            assert.ok(taskB, `queued B task exists for ${spec.subject}`);
            await app.service.executeTask(taskB);
            const bDetailBeforeA = await client.get(`${API_BASE}/submissions/${recordIdB}`);
            assert.equal(bDetailBeforeA.status, 200);
            assert.equal(bDetailBeforeA.json.lifecycle, 'finished', `B finished ${spec.subject}`);
            assert.equal(bDetailBeforeA.json.verdict, 'AC', `B AC ${spec.subject}`);
            assert.equal(bDetailBeforeA.json.problemId, b.problemId);
            assert.equal(bDetailBeforeA.json.revisionId, b.revisionId);
            assert.equal(bDetailBeforeA.json.source, b.source, `B detail source is B source ${spec.subject}`);
            const bRowBeforeA = await app.store.collection('records').findOne({ _id: new ObjectId(recordIdB) });
            assert.ok(bRowBeforeA);
            const bSnapshotBeforeA = recordSnapshot(bRowBeforeA);
            const bHistoryBeforeA = await client.get(`${API_BASE}/submissions?problemId=${b.problemId}`);
            assert.equal(bHistoryBeforeA.status, 200);
            assert.equal(bHistoryBeforeA.json.total, 1, `B history has B once ${spec.subject}`);
            assert.equal(bHistoryBeforeA.json.items[0].recordId, recordIdB);
            assert.equal(bHistoryBeforeA.json.items[0].problemId, b.problemId);

            // A is still queued while B is finished and rendered.
            const aStillQueued = await client.get(`${API_BASE}/submissions/${recordIdA}`);
            assert.equal(aStillQueued.json.lifecycle, 'queued');

            // 3. Now release A: execute A's background task and read A's late result.
            await app.service.executeTask(taskA);
            const aDetailAfter = await client.get(`${API_BASE}/submissions/${recordIdA}`);
            assert.equal(aDetailAfter.status, 200);
            assert.equal(aDetailAfter.json.lifecycle, 'finished', `A finished ${spec.subject}`);
            assert.equal(aDetailAfter.json.verdict, 'AC', `A AC ${spec.subject}`);
            assert.equal(aDetailAfter.json.problemId, a.problemId);
            assert.equal(aDetailAfter.json.revisionId, a.revisionId);
            assert.equal(aDetailAfter.json.source, a.source);

            // 4. B record + detail must be untouched by A's late result.
            const bDetailAfterA = await client.get(`${API_BASE}/submissions/${recordIdB}`);
            assert.equal(bDetailAfterA.status, 200);
            assert.equal(bDetailAfterA.json.recordId, recordIdB);
            assert.equal(bDetailAfterA.json.problemId, b.problemId);
            assert.equal(bDetailAfterA.json.revisionId, b.revisionId);
            assert.equal(bDetailAfterA.json.source, b.source);
            assert.equal(bDetailAfterA.json.verdict, 'AC');
            assert.equal(bDetailAfterA.json.lifecycle, 'finished');
            const bRowAfterA = await app.store.collection('records').findOne({ _id: new ObjectId(recordIdB) });
            assert.ok(bRowAfterA);
            const bSnapshotAfterA = recordSnapshot(bRowAfterA);
            assert.deepEqual(bSnapshotAfterA, bSnapshotBeforeA, `B record unchanged after A late result (${spec.subject})`);

            // 5. A updated once under A's own history; B history unchanged.
            const aRowAfter = await app.store.collection('records').findOne({ _id: new ObjectId(recordIdA) });
            assert.ok(aRowAfter);
            const aSequenceAfter = aRowAfter.codenavi.sequence;
            // Queued row starts at sequence 0; claim (sequence 1), running fence (2)
            // and finalize write the terminal fence once (measured 0 -> 3, never repeated).
            assert.equal(aSequenceBefore, 0, `A queued sequence ${spec.subject}`);
            assert.equal(aSequenceAfter, 3, `A finalized exactly once (${spec.subject})`);
            assert.equal(aRowAfter.codenavi.generation, 1);
            const aHistorySnapshotRows = await app.store
                .collection('record.histories')
                .countDocuments({ rid: new ObjectId(recordIdA) });
            assert.equal(aHistorySnapshotRows, 0, `no rejudge history snapshots for A (${spec.subject})`);
            const aHistoryAfter = await client.get(`${API_BASE}/submissions?problemId=${a.problemId}`);
            assert.equal(aHistoryAfter.status, 200);
            assert.equal(aHistoryAfter.json.total, 1, `A history still one row (${spec.subject})`);
            assert.deepEqual(aHistoryAfter.json.items.map((item) => item.recordId), aHistoryBeforeIds);
            const aHistoryItem = aHistoryAfter.json.items[0];
            assert.equal(aHistoryItem.recordId, recordIdA);
            assert.equal(aHistoryItem.problemId, a.problemId);
            assert.equal(aHistoryItem.revisionId, a.revisionId);
            assert.equal(aHistoryItem.lifecycle, 'finished');
            assert.equal(aHistoryItem.verdict, 'AC');

            const bHistoryAfterA = await client.get(`${API_BASE}/submissions?problemId=${b.problemId}`);
            assert.equal(bHistoryAfterA.status, 200);
            assert.equal(bHistoryAfterA.json.total, 1, `B history unchanged after A (${spec.subject})`);
            assert.equal(bHistoryAfterA.json.items[0].recordId, recordIdB);
            assert.equal(bHistoryAfterA.json.items[0].verdict, 'AC');
            assert.equal(bHistoryBeforeA.json.items[0].recordId, recordIdB);

            // Repeated reads of A's late result are stable and never duplicate history.
            const repeatedA = [];
            for (let i = 0; i < 3; i += 1) {
                const detail = await client.get(`${API_BASE}/submissions/${recordIdA}`);
                const history = await client.get(`${API_BASE}/submissions?problemId=${a.problemId}`);
                repeatedA.push({
                    detailRecordId: detail.json.recordId,
                    lifecycle: detail.json.lifecycle,
                    verdict: detail.json.verdict,
                    historyTotal: history.json.total,
                    historyIds: history.json.items.map((item) => item.recordId),
                });
            }
            const repeatedStable = repeatedA.every(
                (entry) =>
                    entry.detailRecordId === recordIdA &&
                    entry.lifecycle === 'finished' &&
                    entry.verdict === 'AC' &&
                    entry.historyTotal === 1 &&
                    entry.historyIds.length === 1 &&
                    entry.historyIds[0] === recordIdA,
            );
            assert.equal(repeatedStable, true, `repeated A reads stable (${spec.subject})`);

            // Idempotent replay of A after late completion creates no extra row/history.
            const replayA = await client.post(`${API_BASE}/submissions`, submitA);
            assert.equal(replayA.status, 202, `idempotent replay status ${spec.subject}`);
            assert.equal(String(replayA.json.recordId), recordIdA, `idempotent replay same recordId ${spec.subject}`);
            const aHistoryAfterReplay = await client.get(`${API_BASE}/submissions?problemId=${a.problemId}`);
            assert.equal(aHistoryAfterReplay.json.total, 1);
            assert.equal(aHistoryAfterReplay.json.items[0].recordId, recordIdA);
            const bHistoryAfterReplay = await client.get(`${API_BASE}/submissions?problemId=${b.problemId}`);
            assert.equal(bHistoryAfterReplay.json.total, 1);

            const recordsA = await app.store.collection('records').countDocuments({ pid: a.problemId, uid: 1 });
            const recordsB = await app.store.collection('records').countDocuments({ pid: b.problemId, uid: 1 });
            assert.equal(recordsA, 1);
            assert.equal(recordsB, 1);

            // Combined unfiltered history contains both records exactly once.
            subjectIndex += 1;
            const combined = await client.get(`${API_BASE}/submissions`);
            assert.equal(combined.status, 200);
            assert.equal(combined.json.total, subjectIndex * 2, `combined history total ${spec.subject}`);
            const combinedIds = combined.json.items.map((item) => item.recordId);
            assert.equal(new Set(combinedIds).size, combinedIds.length, `combined history IDs distinct ${spec.subject}`);
            assert.ok(combinedIds.includes(recordIdA));
            assert.ok(combinedIds.includes(recordIdB));

            const aStars = Number.isSafeInteger(aDetailAfter.json.stars) ? aDetailAfter.json.stars : null;
            const bStars = Number.isSafeInteger(bDetailAfterA.json.stars) ? bDetailAfterA.json.stars : null;

            subjects[spec.subject] = {
                subject: spec.subject,
                mode: spec.mode,
                runtimeId: spec.runtimeId,
                problemA: a.problemId,
                problemB: b.problemId,
                revisionA: a.revisionId,
                revisionB: b.revisionId,
                logicalOrder: { ...logicalOrder },
                bFinishedBeforeALateResult: logicalOrder.bResultStored < logicalOrder.aResultStored,
                admissionStatusA: postA.status,
                admissionStatusB: postB.status,
                recordIdsDistinct: recordIdA !== recordIdB,
                aRecordIds: {
                    historyBeforeFinish: aHistoryBeforeIds.length === 1 && aHistoryBeforeIds[0] === recordIdA,
                    historyAfterFinish: aHistoryAfter.json.items[0].recordId === recordIdA,
                    bHistoryNeverContainsA: !bHistoryAfterA.json.items.some((item) => item.recordId === recordIdA),
                },
                aBeforeFinish: {
                    lifecycle: aDetailQueued.json.lifecycle,
                    verdict: aDetailQueued.json.verdict,
                    historyTotal: aHistoryBefore.json.total,
                    sequence: aSequenceBefore,
                },
                bDetailBeforeA: {
                    recordIdMatchesB: bDetailBeforeA.json.recordId === recordIdB,
                    problemId: bDetailBeforeA.json.problemId,
                    revisionMatchesB: bDetailBeforeA.json.revisionId === b.revisionId,
                    sourceMatchesB: bDetailBeforeA.json.source === b.source,
                    lifecycle: bDetailBeforeA.json.lifecycle,
                    verdict: bDetailBeforeA.json.verdict,
                    reasonCode: bDetailBeforeA.json.reasonCode ?? null,
                    stars: bStars,
                },
                aAfterFinish: {
                    recordIdMatchesA: aDetailAfter.json.recordId === recordIdA,
                    problemId: aDetailAfter.json.problemId,
                    revisionMatchesA: aDetailAfter.json.revisionId === a.revisionId,
                    sourceMatchesA: aDetailAfter.json.source === a.source,
                    lifecycle: aDetailAfter.json.lifecycle,
                    verdict: aDetailAfter.json.verdict,
                    reasonCode: aDetailAfter.json.reasonCode ?? null,
                    stars: aStars,
                    sequenceAfter: aSequenceAfter,
                    sequenceDelta: aSequenceAfter - aSequenceBefore,
                    generation: aRowAfter.codenavi.generation,
                },
                bDetailAfterA: {
                    recordIdMatchesB: bDetailAfterA.json.recordId === recordIdB,
                    problemId: bDetailAfterA.json.problemId,
                    revisionMatchesB: bDetailAfterA.json.revisionId === b.revisionId,
                    sourceMatchesB: bDetailAfterA.json.source === b.source,
                    lifecycle: bDetailAfterA.json.lifecycle,
                    verdict: bDetailAfterA.json.verdict,
                    stars: bStars,
                },
                bRecordUnchangedAfterALate: JSON.stringify(bSnapshotAfterA) === JSON.stringify(bSnapshotBeforeA),
                bHistoryUnchangedAfterALate: bHistoryAfterA.json.total === bHistoryBeforeA.json.total,
                aHistory: {
                    countBeforeFinish: aHistoryBefore.json.total,
                    countAfterFinish: aHistoryAfter.json.total,
                    countAfterRepeatedReads: repeatedA[repeatedA.length - 1].historyTotal,
                    countAfterIdempotentReplay: aHistoryAfterReplay.json.total,
                    singleRecordIdAfterFinish: aHistoryAfter.json.items.length === 1,
                    itemMatchesA: aHistoryItem.problemId === a.problemId && aHistoryItem.revisionId === a.revisionId,
                    lifecycleAfter: aHistoryItem.lifecycle,
                    verdictAfter: aHistoryItem.verdict,
                    finalizedOnce:
                        aSequenceBefore === 0 &&
                        aSequenceAfter === 3 &&
                        aRowAfter.codenavi.generation === 1 &&
                        aHistorySnapshotRows === 0,
                },
                bHistory: {
                    countBeforeA: bHistoryBeforeA.json.total,
                    countAfterA: bHistoryAfterA.json.total,
                    countAfterReplay: bHistoryAfterReplay.json.total,
                    singleRecordIdAfterA: bHistoryAfterA.json.items.length === 1 && bHistoryAfterA.json.items[0].recordId === recordIdB,
                    verdictAfter: bHistoryAfterA.json.items[0].verdict,
                },
                recordRowCounts: { a: recordsA, b: recordsB },
                combinedHistory: {
                    totalAfterSubject: combined.json.total,
                    expectedTotalAfterSubject: subjectIndex * 2,
                    distinctRecordIds: new Set(combinedIds).size === combinedIds.length,
                    containsA: combinedIds.includes(recordIdA),
                    containsB: combinedIds.includes(recordIdB),
                },
                repeatedReadsStable: repeatedStable,
                idempotentReplay: {
                    status: replayA.status,
                    sameRecordId: String(replayA.json.recordId) === recordIdA,
                    aHistoryCountUnchanged: aHistoryAfterReplay.json.total === 1,
                    bHistoryCountUnchanged: bHistoryAfterReplay.json.total === 1,
                },
                aUpdatedOwnHistoryOnce:
                    aHistoryAfter.json.total === 1 &&
                    aSequenceBefore === 0 &&
                    aSequenceAfter === 3 &&
                    aRowAfter.codenavi.generation === 1 &&
                    aHistorySnapshotRows === 0,
                bNotOverwrittenByALateResult: JSON.stringify(bSnapshotAfterA) === JSON.stringify(bSnapshotBeforeA),
            };
        }

        const allSubjectsPassed = Object.values(subjects).every(
            (entry) =>
                entry.bFinishedBeforeALateResult === true &&
                entry.recordIdsDistinct === true &&
                entry.bRecordUnchangedAfterALate === true &&
                entry.bHistoryUnchangedAfterALate === true &&
                entry.aHistory.finalizedOnce === true &&
                entry.aHistory.countAfterFinish === 1 &&
                entry.aHistory.countAfterRepeatedReads === 1 &&
                entry.aHistory.countAfterIdempotentReplay === 1 &&
                entry.bHistory.countAfterA === 1 &&
                entry.repeatedReadsStable === true &&
                entry.idempotentReplay.sameRecordId === true &&
                entry.aUpdatedOwnHistoryOnce === true &&
                entry.bNotOverwrittenByALateResult === true,
        );
        assert.equal(allSubjectsPassed, true, 'all four TC-06 subject races pass');

        return {
            method: 'real HTTP admission + background queue ordering: A admitted+queued, B admitted+executed+read, then A executed+read (no sleeps)',
            subjects,
            subjectsRun: Object.keys(subjects).length,
            allSubjectsPassed,
        };
    } finally {
        await app.close().catch(() => {});
    }
}

const PHASE06H_REFERENCE_MARKER = 'PHASE06H_REFERENCE_AC';
const PHASE06H_MUTANT_MARKER = 'PHASE06H_MUTANT_WA';
const PHASE06H_TITLE1 = 'Phase 06H draft revision 1';
const PHASE06H_TITLE2 = 'Phase 06H revised revision 2';
const PHASE06H_TITLE3 = 'Phase 06H stale draft revision 3';

function phase06hManifest(n, title) {
    return {
        contractVersion: 1,
        title,
        statement: { vi: `Đề Phase 06H bản ${n}`, en: `Phase 06H statement ${n}` },
        mode: 'stdin_stdout',
        runtimes: ['python'],
        difficulty: 'easy',
        tags: ['phase06h', `rev-${n}`],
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
        samples: [{ input: `PHASE06H_SAMPLE_INPUT_${n}`, expected: `PHASE06H_SAMPLE_EXPECTED_${n}` }],
        testcases: [{ id: `hidden-${n}`, input: `PHASE06H_HIDDEN_INPUT_${n}`, expected: `PHASE06H_HIDDEN_EXPECTED_${n}`, hidden: true }],
        starterCode: { python: `print(${n})` },
        referenceSolutions: { python: `print("${PHASE06H_REFERENCE_MARKER}_${n}")` },
        mutantSolutions: { python: [`print("${PHASE06H_MUTANT_MARKER}_${n}")`] },
        provenance: { author: 'phase06h audit', license: 'CC0-1.0', origin: 'local-clean-head-test' },
    };
}

function phase06hIdentityFor(req) {
    const role = String(req.headers['x-test-role'] || '');
    const uid = Number(req.headers['x-test-uid'] || '');
    if (!role || !Number.isSafeInteger(uid) || uid < 1) return null;
    if (role === 'author') return buildUserFor06h(uid, 'Author', 'author');
    if (role === 'admin') return buildUserFor06h(uid, 'Administrator', 'admin');
    if (role === 'learner') return buildUserFor06h(uid, 'Learner', 'learner');
    return null;
}

let buildUserFor06h = null;

async function runAuthoringLifecycle06h({ rootDir, createApp, ObjectId, buildUser }) {
    buildUserFor06h = buildUser;
    const AUTHOR = { 'x-test-role': 'author', 'x-test-uid': '501' };
    const ADMIN = { 'x-test-role': 'admin', 'x-test-uid': '900' };
    const LEARNER = { 'x-test-role': 'learner', 'x-test-uid': '701' };

    const app = createApp({
        domainId: 'phase06h',
        devLocal: false,
        port: 0,
        host: '127.0.0.1',
        worker: false,
        seedProblems: false,
        judgeRoster: false,
        rootDir,
        frontendDir: join(rootDir, 'apps/web'),
        authenticate: phase06hIdentityFor,
        sessionSecret: 'tc06-phase06-06h-session-secret-32',
    });
    try {
        const appInfo = await app.start();
        assert.ok(appInfo.port > 0 && appInfo.port !== 8888, '06H app listens on ephemeral non-8888 port');
        const fixtureExecutor = {
            version: 'phase06h-fixture-v1',
            runtimeDigest: 'sha256:' + 'b'.repeat(64),
            evidenceRef: 'unit:phase06h-authoring-lifecycle',
            verified: true,
            cancellationSafe: true,
            async execute(job) {
                const source = String(job.source || '');
                const mutant = source.includes(PHASE06H_MUTANT_MARKER);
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
        await app.service.registerExecutor('stdin_stdout', 'python', fixtureExecutor);

        const guest = makeHttpClient(appInfo.origin);
        const author = makeHttpClient(appInfo.origin, AUTHOR);
        const admin = makeHttpClient(appInfo.origin, ADMIN);
        const learner = makeHttpClient(appInfo.origin, LEARNER);
        await guest.prime();
        await author.prime();
        await admin.prime();
        await learner.prime();

        // Route catalog inventory at this HEAD.
        const routes = await guest.get(`${API_BASE}/system/routes`);
        assert.equal(routes.status, 200, `route catalog ${routes.status} ${routes.text.slice(0, 200)}`);
        const endpoints = (routes.json.groups || []).flatMap((group) => group.endpoints || []);
        const authoringGroup = (routes.json.groups || []).find((group) => group.domain === 'authoring');
        assert.ok(authoringGroup);
        const endpointPaths = endpoints.map((entry) => String(entry.path || ''));
        const reviewOrApproveRoutePresent = endpointPaths.some((path) =>
            /(^|\/)(review|reviews|approve|approval)(\/|$)/i.test(path),
        );
        const reportOrIssueRoutePresent = endpointPaths.some((path) =>
            /(^|\/)(report|reports|complaint|complaints|ticket|tickets|issue|issues)(\/|$)/i.test(path),
        );
        assert.equal(reviewOrApproveRoutePresent, false, 'no separate review/approve route at HEAD');
        assert.equal(reportOrIssueRoutePresent, false, 'no report/issue route at HEAD');

        // 1. Draft creation: hidden from public catalog.
        const manifest1 = phase06hManifest(1, PHASE06H_TITLE1);
        const created = await author.post(`${API_BASE}/authoring/problems`, { manifest: manifest1 });
        assert.equal(created.status, 201, `create draft ${created.status} ${created.text.slice(0, 200)}`);
        const problemId = Number(created.json.problemId);
        const rev1 = String(created.json.revisionId);
        assert.equal(created.json.status, 'draft');

        const guestCatalogBefore = await guest.get(`${API_BASE}/catalog/problems`);
        assert.equal(guestCatalogBefore.status, 200);
        assert.equal(guestCatalogBefore.json.total, 0, 'draft not listed in guest catalog');
        assert.equal(guestCatalogBefore.json.items.length, 0);
        const guestDetailBefore = await guest.get(`${API_BASE}/catalog/problems/${problemId}`);
        assert.equal(guestDetailBefore.status, 404);
        assert.equal(guestDetailBefore.json?.error?.code, 'PROBLEM_NOT_FOUND');

        // Separate review/approve step is absent at HEAD.
        const reviewProbe = await admin.post(
            `${API_BASE}/authoring/problems/${problemId}/revisions/${rev1}/review`,
            {},
        );
        assert.equal(reviewProbe.status, 404);
        assert.equal(reviewProbe.json?.error?.code, 'ROUTE_NOT_FOUND');

        // 2. Machine validation (not a human review/approval step).
        const validate1 = await author.post(`${API_BASE}/authoring/problems/${problemId}/revisions/${rev1}/validate`, {});
        assert.equal(validate1.status, 200, `validate rev1 ${validate1.status} ${validate1.text.slice(0, 200)}`);
        assert.equal(validate1.json.status, 'validated');
        assert.deepEqual(validate1.json.runtimes, ['python']);

        // 3. Publication by staff role.
        const publish1 = await admin.post(`${API_BASE}/authoring/problems/${problemId}/revisions/${rev1}/publish`, {});
        assert.equal(publish1.status, 200, `publish rev1 ${publish1.status} ${publish1.text.slice(0, 200)}`);
        assert.equal(publish1.json.status, 'published');

        const guestCatalogAfterPublish = await guest.get(`${API_BASE}/catalog/problems`);
        assert.equal(guestCatalogAfterPublish.status, 200);
        assert.equal(guestCatalogAfterPublish.json.total, 1);
        const catalogItem1 = guestCatalogAfterPublish.json.items[0];
        assert.equal(catalogItem1.problemId, problemId);
        assert.equal(catalogItem1.revisionId, rev1);
        assert.equal(catalogItem1.title, PHASE06H_TITLE1);
        const guestDetailAfterPublish = await guest.get(`${API_BASE}/catalog/problems/${problemId}`);
        assert.equal(guestDetailAfterPublish.status, 200);
        assert.equal(guestDetailAfterPublish.json.revisionId, rev1);
        assert.equal(guestDetailAfterPublish.json.title, PHASE06H_TITLE1);

        // 4. Old learner submission on revision 1 (stays bound to revision 1 later).
        const manifest2 = phase06hManifest(2, PHASE06H_TITLE2);
        const oldSubmission = await learner.post(`${API_BASE}/submissions`, {
            problemId,
            revisionId: rev1,
            runtimeId: 'python',
            source: manifest1.referenceSolutions.python,
            idempotencyKey: 'tc06-p06-06h-sub-0001',
        });
        assert.equal(oldSubmission.status, 202, `old submission ${oldSubmission.status} ${oldSubmission.text.slice(0, 200)}`);
        const oldRecordId = String(oldSubmission.json.recordId);
        const oldTask = await app.service.queue.findOne({ type: 'codenavi', rid: new ObjectId(oldRecordId) });
        assert.ok(oldTask);
        await app.service.executeTask(oldTask);
        const oldDetailBeforeRev2 = await learner.get(`${API_BASE}/submissions/${oldRecordId}`);
        assert.equal(oldDetailBeforeRev2.status, 200);
        assert.equal(oldDetailBeforeRev2.json.verdict, 'AC');
        assert.equal(oldDetailBeforeRev2.json.lifecycle, 'finished');
        assert.equal(oldDetailBeforeRev2.json.revisionId, rev1);

        // 5. Error-report intake endpoint does not exist at HEAD.
        const reportProbe = await author.post(
            `${API_BASE}/authoring/problems/${problemId}/revisions/${rev1}/report`,
            { message: 'Phase 06H report receipt probe' },
        );
        assert.equal(reportProbe.status, 404);
        assert.equal(reportProbe.json?.error?.code, 'ROUTE_NOT_FOUND');

        // 6. Revised revision 2: draft -> validate -> publish; catalog switches to revision 2.
        const draft2 = await author.post(`${API_BASE}/authoring/problems/${problemId}/revisions`, { manifest: manifest2 });
        assert.equal(draft2.status, 201, `create rev2 draft ${draft2.status} ${draft2.text.slice(0, 200)}`);
        const rev2 = String(draft2.json.revisionId);
        assert.notEqual(rev1, rev2);
        assert.equal(draft2.json.status, 'draft');
        const catalogWhileRev2Draft = await guest.get(`${API_BASE}/catalog/problems`);
        assert.equal(catalogWhileRev2Draft.json.total, 1);
        assert.equal(catalogWhileRev2Draft.json.items[0].revisionId, rev1, 'draft rev2 does not replace published rev1');

        const validate2 = await author.post(`${API_BASE}/authoring/problems/${problemId}/revisions/${rev2}/validate`, {});
        assert.equal(validate2.status, 200);
        assert.equal(validate2.json.status, 'validated');
        const publish2 = await admin.post(`${API_BASE}/authoring/problems/${problemId}/revisions/${rev2}/publish`, {});
        assert.equal(publish2.status, 200);
        assert.equal(publish2.json.status, 'published');

        const guestCatalogAfterRev2 = await guest.get(`${API_BASE}/catalog/problems`);
        assert.equal(guestCatalogAfterRev2.status, 200);
        assert.equal(guestCatalogAfterRev2.json.total, 1);
        assert.equal(guestCatalogAfterRev2.json.items.length, 1);
        const catalogItem2 = guestCatalogAfterRev2.json.items[0];
        assert.equal(catalogItem2.problemId, problemId);
        assert.equal(catalogItem2.revisionId, rev2);
        assert.equal(catalogItem2.title, PHASE06H_TITLE2);
        const guestDetailAfterRev2 = await guest.get(`${API_BASE}/catalog/problems/${problemId}`);
        assert.equal(guestDetailAfterRev2.status, 200);
        assert.equal(guestDetailAfterRev2.json.revisionId, rev2);
        assert.equal(guestDetailAfterRev2.json.title, PHASE06H_TITLE2);

        const oldDetailAfterRev2 = await learner.get(`${API_BASE}/submissions/${oldRecordId}`);
        assert.equal(oldDetailAfterRev2.status, 200);
        assert.equal(oldDetailAfterRev2.json.revisionId, rev1, 'old submission still bound to revision 1');
        assert.equal(oldDetailAfterRev2.json.verdict, 'AC');
        const learnerHistory = await learner.get(`${API_BASE}/submissions?problemId=${problemId}`);
        assert.equal(learnerHistory.status, 200);
        assert.equal(learnerHistory.json.total, 1);
        assert.equal(learnerHistory.json.items[0].recordId, oldRecordId);
        assert.equal(learnerHistory.json.items[0].revisionId, rev1);

        const revisionList2 = await author.get(`${API_BASE}/authoring/problems/${problemId}/revisions`);
        assert.equal(revisionList2.status, 200);
        assert.equal(revisionList2.json.items.length, 2);
        const rev1Item = revisionList2.json.items.find((item) => item.revisionId === rev1);
        const rev2Item = revisionList2.json.items.find((item) => item.revisionId === rev2);
        assert.equal(rev1Item?.status, 'published', 'superseded revision keeps published status for history');
        assert.equal(rev2Item?.status, 'published');

        // 7. Stale/unvalidated draft publish conflict (HEAD fence, no expectedVersion body field).
        const manifest3 = phase06hManifest(3, PHASE06H_TITLE3);
        const draft3 = await author.post(`${API_BASE}/authoring/problems/${problemId}/revisions`, { manifest: manifest3 });
        assert.equal(draft3.status, 201);
        const rev3 = String(draft3.json.revisionId);
        assert.equal(draft3.json.status, 'draft');
        const stalePublish = await admin.post(`${API_BASE}/authoring/problems/${problemId}/revisions/${rev3}/publish`, {
            expectedVersion: 1,
        });
        assert.equal(stalePublish.status, 409, `stale publish ${stalePublish.status} ${stalePublish.text.slice(0, 200)}`);
        assert.equal(stalePublish.json?.error?.code, 'VALIDATED_REVISION_REQUIRED');

        const publicationAfterStale = await app.store
            .collection('codenavi.publications')
            .findOne({ domainId: 'phase06h', problemId });
        assert.ok(publicationAfterStale);
        assert.equal(publicationAfterStale.revisionId, rev2, 'active pointer unchanged after rejected stale publish');
        const catalogAfterStale = await guest.get(`${API_BASE}/catalog/problems`);
        assert.equal(catalogAfterStale.json.total, 1);
        assert.equal(catalogAfterStale.json.items[0].revisionId, rev2);
        assert.equal(catalogAfterStale.json.items[0].title, PHASE06H_TITLE2);

        // 8. Reconciliation: store rows vs public catalog vs revision API vs old submission.
        const revisionRows = await app.store
            .collection('codenavi.revisions')
            .find({ domainId: 'phase06h', problemId })
            .toArray();
        assert.equal(revisionRows.length, 3);
        const revisionList3 = await author.get(`${API_BASE}/authoring/problems/${problemId}/revisions`);
        assert.equal(revisionList3.status, 200);
        assert.equal(revisionList3.json.items.length, 3);
        const revisionStatusesSorted = revisionRows.map((row) => row.status).sort();
        assert.deepEqual(revisionStatusesSorted, ['draft', 'published', 'published']);
        const publicationRows = await app.store
            .collection('codenavi.publications')
            .find({ domainId: 'phase06h', problemId })
            .toArray();
        assert.equal(publicationRows.length, 1);
        const activeRow = publicationRows[0];
        const rev2Row = revisionRows.find((row) => row._id === rev2);
        const rev1Row = revisionRows.find((row) => row._id === rev1);
        assert.ok(rev2Row && rev1Row);
        const activeMatchesRev2 = activeRow.revisionId === rev2;
        const activeDigestMatchesRev2 = activeRow.digest === rev2Row.digest;
        const problemRows = await app.store
            .collection('problems')
            .find({ domainId: 'phase06h', docId: problemId })
            .toArray();
        assert.equal(problemRows.length, 1);
        const catalogFinal = await guest.get(`${API_BASE}/catalog/problems`);
        assert.equal(catalogFinal.status, 200);
        assert.equal(catalogFinal.json.total, 1);
        assert.equal(catalogFinal.json.items.length, 1);
        const catalogFinalItem = catalogFinal.json.items[0];
        const oldRows = await app.store
            .collection('records')
            .find({ domainId: 'phase06h', pid: problemId, uid: 701 })
            .toArray();
        assert.equal(oldRows.length, 1);
        const oldRow = oldRows[0];
        const oldDetailFinal = await learner.get(`${API_BASE}/submissions/${oldRecordId}`);
        assert.equal(oldDetailFinal.status, 200);
        assert.equal(oldDetailFinal.json.revisionId, rev1);
        const auditRows = await app.store
            .collection('codenavi.audit')
            .find({ domainId: 'phase06h' })
            .toArray();
        const auditCount = (action) => auditRows.filter((row) => row.action === action).length;
        const auditCounts = {
            revisionCreate: auditCount('revision.create'),
            revisionValidate: auditCount('revision.validate'),
            revisionPublish: auditCount('revision.publish'),
            revisionArchive: auditCount('revision.archive'),
        };
        assert.deepEqual(auditCounts, {
            revisionCreate: 3,
            revisionValidate: 2,
            revisionPublish: 2,
            revisionArchive: 0,
        });

        const reconcileChecks = {
            revisionRowsInStore: revisionRows.length === 3,
            revisionListTotal: revisionList3.json.items.length === 3,
            revisionStatusesMatch: JSON.stringify(revisionStatusesSorted) === JSON.stringify(['draft', 'published', 'published']),
            publicationRowsForProblem: publicationRows.length === 1,
            activeRevisionMatchesRev2: activeMatchesRev2,
            activeDigestMatchesRev2Digest: activeDigestMatchesRev2,
            problemRowsInDomain: problemRows.length === 1,
            catalogProblemTotal: catalogFinal.json.total === 1,
            catalogActiveRevisionMatchesRev2: catalogFinalItem.revisionId === rev2,
            catalogTitleIsRev2Title: catalogFinalItem.title === PHASE06H_TITLE2,
            oldSubmissionRowsForProblem: oldRows.length === 1,
            oldSubmissionRevisionMatchesRev1: oldRow.codenavi.revisionId === rev1,
            oldSubmissionStaysOffActiveRev2: oldRow.codenavi.revisionId !== rev2,
            oldSubmissionDetailMatchesRev1: oldDetailFinal.json.revisionId === rev1,
            oldSubmissionDigestMatchesRev1Digest: oldRow.codenavi.revisionDigest === rev1Row.digest,
            auditCountCreate: auditCounts.revisionCreate === 3,
            auditCountValidate: auditCounts.revisionValidate === 2,
            auditCountPublish: auditCounts.revisionPublish === 2,
            auditCountArchive: auditCounts.revisionArchive === 0,
        };
        const mismatchCount = Object.values(reconcileChecks).filter((value) => value !== true).length;
        assert.equal(mismatchCount, 0, '06H reconciliation has zero mismatches');

        return {
            scopeLabel: 'clean-HEAD local HTTP authoring lifecycle (partial: draft->validate->publish->revise->publish->reconcile)',
            lifecycleSupport: {
                totalRouteCatalogEndpoints: endpoints.length,
                authoringRouteCount: (authoringGroup.endpoints || []).length,
                reviewOrApproveRoutePresent,
                reportOrIssueRoutePresent,
                expectedVersionBodySupported: false,
                publishConflictMechanism: 'revision status/digest + publication epoch fence (409); no expectedVersion contract field at HEAD',
            },
            draft: {
                createStatus: created.status,
                initialStatus: created.json.status,
                guestCatalogTotalBeforePublish: guestCatalogBefore.json.total,
                guestCatalogContainsDraft: guestCatalogBefore.json.items.some(
                    (item) => item.problemId === problemId || item.title === PHASE06H_TITLE1,
                ),
                guestDetailBeforePublishStatus: guestDetailBefore.status,
                guestDetailBeforePublishCode: guestDetailBefore.json?.error?.code ?? null,
            },
            reviewApprove: {
                supported: false,
                probeStatus: reviewProbe.status,
                probeCode: reviewProbe.json?.error?.code ?? null,
                machineValidationIsNotHumanReview: true,
            },
            validation: {
                status: validate1.status,
                resultingStatus: validate1.json.status,
                runtimes: validate1.json.runtimes,
            },
            publish: {
                status: publish1.status,
                resultingStatus: publish1.json.status,
                guestCatalogTotalAfterPublish: guestCatalogAfterPublish.json.total,
                guestCatalogRevisionMatchesRev1: catalogItem1.revisionId === rev1,
                guestCatalogTitleIsRev1Title: catalogItem1.title === PHASE06H_TITLE1,
                guestDetailStatus: guestDetailAfterPublish.status,
                guestDetailRevisionMatchesRev1: guestDetailAfterPublish.json.revisionId === rev1,
            },
            errorReportReceipt: {
                supported: false,
                reportRoutePresent: false,
                probeStatus: reportProbe.status,
                probeCode: reportProbe.json?.error?.code ?? null,
            },
            oldSubmission: {
                admissionStatus: oldSubmission.status,
                verdict: oldDetailBeforeRev2.json.verdict,
                lifecycle: oldDetailBeforeRev2.json.lifecycle,
                boundToRev1BeforeRev2: oldDetailBeforeRev2.json.revisionId === rev1,
                stillBoundToRev1AfterRepublish: oldDetailAfterRev2.json.revisionId === rev1,
                boundToActiveRev2AfterRepublish: oldDetailAfterRev2.json.revisionId === rev2,
                historyTotalAfterRepublish: learnerHistory.json.total,
            },
            revision2: {
                draftCreateStatus: draft2.status,
                draftStatus: draft2.json.status,
                catalogKeptRev1WhileRev2Draft: catalogWhileRev2Draft.json.items[0].revisionId === rev1,
                validateStatus: validate2.status,
                validateResultingStatus: validate2.json.status,
                publishStatus: publish2.status,
                publishResultingStatus: publish2.json.status,
                catalogActiveRevisionMatchesRev2: catalogItem2.revisionId === rev2,
                catalogTitleIsRev2Title: catalogItem2.title === PHASE06H_TITLE2,
                catalogOldTitleAbsent: !guestCatalogAfterRev2.json.items.some((item) => item.title === PHASE06H_TITLE1),
                guestDetailRevisionMatchesRev2: guestDetailAfterRev2.json.revisionId === rev2,
                revision1StatusAfterSupersede: rev1Item?.status ?? null,
                revision2StatusAfterPublish: rev2Item?.status ?? null,
            },
            stalePublishConflict: {
                staleDraftCreateStatus: draft3.status,
                publishWithoutValidationStatus: stalePublish.status,
                publishWithoutValidationCode: stalePublish.json?.error?.code ?? null,
                activeRevisionPointerUnchanged: publicationAfterStale.revisionId === rev2,
                catalogUnchanged: catalogAfterStale.json.items[0].revisionId === rev2 && catalogAfterStale.json.items[0].title === PHASE06H_TITLE2,
            },
            reconcile: {
                revisionRowsInStore: revisionRows.length,
                revisionListTotal: revisionList3.json.items.length,
                revisionStatusesSorted,
                publicationRowsForProblem: publicationRows.length,
                activeRevisionMatchesRev2: activeMatchesRev2,
                activeDigestMatchesRev2Digest: activeDigestMatchesRev2,
                problemRowsInDomain: problemRows.length,
                problemHiddenFlag: problemRows[0].hidden === true,
                catalogProblemTotal: catalogFinal.json.total,
                catalogActiveRevisionMatchesRev2: catalogFinalItem.revisionId === rev2,
                catalogTitleIsRev2Title: catalogFinalItem.title === PHASE06H_TITLE2,
                oldSubmissionRowsForProblem: oldRows.length,
                oldSubmissionRevisionMatchesRev1: oldRow.codenavi.revisionId === rev1,
                oldSubmissionRevisionMatchesActiveRev2: oldRow.codenavi.revisionId === rev2,
                oldSubmissionDigestMatchesRev1Digest: oldRow.codenavi.revisionDigest === rev1Row.digest,
                auditRevisionCreateCount: auditCounts.revisionCreate,
                auditRevisionValidateCount: auditCounts.revisionValidate,
                auditRevisionPublishCount: auditCounts.revisionPublish,
                auditRevisionArchiveCount: auditCounts.revisionArchive,
                reconcileCheckCount: Object.keys(reconcileChecks).length,
                failedCheckCount: mismatchCount,
                mismatchCount,
            },
            fullLifecycleProvenAtHead: false,
            openReason: 'No separate review/approve endpoint and no error-report intake endpoint exist in the clean-HEAD route catalog; both probes return 404 ROUTE_NOT_FOUND.',
        };
    } finally {
        await app.close().catch(() => {});
    }
}

function runCurrentIntentModelProof(modelModule) {
    const { createCurrentIntentModel } = modelModule;
    const model = createCurrentIntentModel();
    const contextA = { problemId: 101, mode: 'stdin_stdout', revisionId: 'tc06-model-rev-a' };
    const contextB = { problemId: 202, mode: 'sql_query', revisionId: 'tc06-model-rev-b' };
    const bindA = model.bindIntent(contextA);
    const bindB = model.bindIntent(contextB);
    const visibleAfterBindB = model.getVisibleScore();
    const bResult = model.applyServerResult({
        source: 'server',
        ...contextB,
        recordId: 'tc06-model-rec-b',
        intentSeq: bindB.intentSeq,
        stars: 2,
        score: 2,
    });
    const aLate = model.applyServerResult({
        source: 'server',
        ...contextA,
        recordId: 'tc06-model-rec-a',
        intentSeq: bindA.intentSeq,
        stars: 3,
        score: 3,
    });
    const visibleAfterALate = model.getVisibleScore();
    const aDuplicate = model.applyServerResult({
        source: 'server',
        ...contextA,
        recordId: 'tc06-model-rec-a',
        intentSeq: bindA.intentSeq,
        stars: 1,
        score: 1,
    });
    const aStoreAfterDuplicate = model.getScore(contextA.problemId, contextA.mode, contextA.revisionId);
    const staleNavigation = model.requestNavigate({ to: '/codenavi/problems/101', intentSeq: bindA.intentSeq });
    const currentNavigation = model.requestNavigate({ to: '/codenavi/problems/101', intentSeq: bindB.intentSeq });
    const currentAfterNavigation = model.getCurrentIntent();
    const backToA = model.bindIntent(contextA);
    const snapshot = model.snapshot();
    const storedA = snapshot.storedScores.find((entry) => entry.problemId === contextA.problemId);
    const storedB = snapshot.storedScores.find((entry) => entry.problemId === contextB.problemId);

    assert.equal(bindA.intentSeq, 1);
    assert.equal(bindB.intentSeq, 2);
    assert.equal(visibleAfterBindB, null);
    assert.equal(bResult.status, 'APPLIED_CURRENT');
    assert.equal(bResult.visibleScoreUpdated, true);
    assert.equal(aLate.status, 'STORED_ONLY');
    assert.equal(aLate.appliedToStore, true);
    assert.equal(aLate.matchedCurrentIntent, false);
    assert.equal(aLate.visibleScoreUpdated, false);
    assert.equal(aLate.storeEntry.stars, 3);
    assert.equal(aLate.storeEntry.appliedCount, 1);
    assert.equal(visibleAfterALate.problemId, contextB.problemId);
    assert.equal(visibleAfterALate.stars, 2);
    assert.equal(aDuplicate.status, 'DUPLICATE_RESULT');
    assert.equal(aDuplicate.appliedToStore, false);
    assert.equal(aStoreAfterDuplicate.appliedCount, 1);
    assert.equal(aStoreAfterDuplicate.stars, 3);
    assert.equal(staleNavigation.allowed, false);
    assert.equal(staleNavigation.reason, 'STALE_INTENT');
    assert.equal(currentNavigation.allowed, true);
    assert.equal(currentNavigation.reason, 'NAVIGATED');
    assert.equal(currentAfterNavigation.intentSeq, 2);
    assert.equal(currentAfterNavigation.problemId, contextB.problemId);
    assert.equal(backToA.intentSeq, 3);
    assert.equal(backToA.scoreHydratedFromStore, true);
    assert.equal(backToA.visibleScore.problemId, contextA.problemId);
    assert.equal(backToA.visibleScore.stars, 3);
    assert.equal(snapshot.storedScores.length, 2);

    return {
        bindSequence: { a: bindA.intentSeq, b: bindB.intentSeq, backToA: backToA.intentSeq },
        visibleScoreAfterBindBIsNull: visibleAfterBindB === null,
        bResult: {
            status: bResult.status,
            appliedToStore: bResult.appliedToStore,
            matchedCurrentIntent: bResult.matchedCurrentIntent,
            visibleScoreUpdated: bResult.visibleScoreUpdated,
            visibleProblemId: visibleAfterALate.problemId,
            visibleStars: visibleAfterALate.stars,
        },
        aLateResult: {
            status: aLate.status,
            appliedToStore: aLate.appliedToStore,
            duplicate: aLate.duplicate,
            stale: aLate.stale,
            matchedCurrentIntent: aLate.matchedCurrentIntent,
            intentSeqMatchesCurrent: aLate.intentSeqMatchesCurrent,
            visibleScoreUpdated: aLate.visibleScoreUpdated,
            storeProblemId: aLate.storeEntry.problemId,
            storeStars: aLate.storeEntry.stars,
            storeAppliedCount: aLate.storeEntry.appliedCount,
            visibleProblemId: visibleAfterALate.problemId,
            visibleStars: visibleAfterALate.stars,
        },
        aLateDuplicate: {
            status: aDuplicate.status,
            appliedToStore: aDuplicate.appliedToStore,
            duplicate: aDuplicate.duplicate,
            storeAppliedCountAfter: aStoreAfterDuplicate.appliedCount,
            storeStarsAfter: aStoreAfterDuplicate.stars,
        },
        staleNavigation: { allowed: staleNavigation.allowed, reason: staleNavigation.reason },
        currentIntentNavigation: {
            allowed: currentNavigation.allowed,
            reason: currentNavigation.reason,
            navigationCount: currentNavigation.navigationCount,
        },
        currentIntentAfterNavigation: {
            problemId: currentAfterNavigation.problemId,
            intentSeq: currentAfterNavigation.intentSeq,
        },
        backToAHydratesStore: {
            scoreHydratedFromStore: backToA.scoreHydratedFromStore,
            visibleProblemId: backToA.visibleScore.problemId,
            visibleStars: backToA.visibleScore.stars,
        },
        storedScoreCount: snapshot.storedScores.length,
        storedScoreAppliedCounts: { a: storedA?.appliedCount ?? null, b: storedB?.appliedCount ?? null },
        aLateNeverOverwroteVisibleB:
            aLate.visibleScoreUpdated === false &&
            visibleAfterALate.problemId === contextB.problemId &&
            visibleAfterALate.stars === 2,
        staleNavigationRejected: staleNavigation.allowed === false && staleNavigation.reason === 'STALE_INTENT',
        duplicateLateResultNotReapplied: aDuplicate.appliedToStore === false && aStoreAfterDuplicate.appliedCount === 1,
    };
}

async function resolvePlaywright(rootDir) {
    const require = createRequire(join(rootDir, 'package.json'));
    const candidates = [];
    if (process.env.CODENAVI_PLAYWRIGHT_MODULE) candidates.push(process.env.CODENAVI_PLAYWRIGHT_MODULE);
    for (const pkg of ['playwright-core', 'playwright']) {
        candidates.push(pkg);
        try {
            candidates.push(pathToFileURL(require.resolve(pkg)).href);
        } catch {
            // package not installed under this name
        }
    }
    for (const candidate of candidates) {
        try {
            const mod = await import(candidate);
            const pw = mod?.chromium ? mod : mod?.default?.chromium ? mod.default : null;
            if (pw) return pw;
        } catch {
            // try next candidate
        }
    }
    throw new Error('Playwright module not found. Set CODENAVI_PLAYWRIGHT_MODULE.');
}

function detectBrowserExecutable() {
    if (process.env.CODENAVI_CHROMIUM) return process.env.CODENAVI_CHROMIUM;
    const pf = process.env.PROGRAMFILES || 'C:\\Program Files';
    const pf86 = process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)';
    const local = process.env.LOCALAPPDATA || '';
    return [
        join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
        join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
        join(local, 'Google', 'Chrome', 'Application', 'chrome.exe'),
        join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    ].find((candidate) => candidate && existsSync(candidate));
}

const HARNESS_HTML = `<!doctype html>
<html lang="vi">
<head>
<meta charset="utf-8">
<title>Phase 06 current-intent harness</title>
</head>
<body>
<main id="screen" data-problem-id="" data-mode="" data-revision-id="">
  <h1 id="screen-problem"></h1>
  <p id="screen-mode"></p>
  <p id="screen-rev"></p>
  <p id="score" data-problem-id=""></p>
  <p id="intent-seq"></p>
</main>
<button id="go-a" type="button">Go A</button>
<p id="nav-log" data-count="0"></p>
<script type="module">
import { createCurrentIntentModel } from '/src/domain/current-intent-navigation.mjs';
const model = createCurrentIntentModel();
const screen = document.getElementById('screen');
const scoreEl = document.getElementById('score');
const problemEl = document.getElementById('screen-problem');
const modeEl = document.getElementById('screen-mode');
const revEl = document.getElementById('screen-rev');
const seqEl = document.getElementById('intent-seq');
const navLog = document.getElementById('nav-log');

function render() {
  const current = model.getCurrentIntent();
  const visible = model.getVisibleScore();
  if (current) {
    screen.dataset.problemId = String(current.problemId);
    screen.dataset.mode = current.mode;
    screen.dataset.revisionId = current.revisionId;
    problemEl.textContent = 'Problem ' + current.problemId;
    modeEl.textContent = current.mode;
    revEl.textContent = current.revisionId;
    seqEl.textContent = String(current.intentSeq);
  }
  const matchesCurrent = Boolean(
    current &&
    visible &&
    visible.problemId === current.problemId &&
    visible.mode === current.mode &&
    visible.revisionId === current.revisionId
  );
  if (matchesCurrent) {
    scoreEl.textContent = String(visible.stars) + '★ / ' + String(visible.score);
    scoreEl.dataset.problemId = String(visible.problemId);
  } else {
    scoreEl.textContent = '—';
    scoreEl.dataset.problemId = '';
  }
}

function readDom() {
  return {
    problemId: Number(screen.dataset.problemId),
    mode: screen.dataset.mode,
    revisionId: screen.dataset.revisionId,
    problemText: problemEl.textContent,
    modeText: modeEl.textContent,
    revisionText: revEl.textContent,
    scoreText: scoreEl.textContent,
    scoreProblemId: scoreEl.dataset.problemId,
    intentSeqText: seqEl.textContent,
    navLogText: navLog.textContent,
    navLogCount: Number(navLog.dataset.count || '0'),
    pathname: location.pathname,
  };
}

async function loadResult(url) {
  const response = await fetch(url, { headers: { Accept: 'application/json' } });
  const payload = await response.json();
  const applied = model.applyServerResult(payload.result);
  render();
  return applied;
}

let pendingA = null;
window.__intentRace = {
  startA() {
    model.bindIntent({ problemId: 101, mode: 'stdin_stdout', revisionId: 'tc06-intent-rev-a' });
    render();
    pendingA = loadResult('/api/v1/result?problem=101');
    return { current: model.getCurrentIntent(), dom: readDom() };
  },
  async switchToB() {
    model.bindIntent({ problemId: 202, mode: 'sql_query', revisionId: 'tc06-intent-rev-b' });
    render();
    const appliedB = await loadResult('/api/v1/result?problem=202');
    return { current: model.getCurrentIntent(), appliedB, dom: readDom() };
  },
  async waitA() {
    return pendingA;
  },
  staleNavigate() {
    return model.requestNavigate({ to: '/codenavi/problems/101', intentSeq: 1 });
  },
  explicitNavigate() {
    const current = model.getCurrentIntent();
    const outcome = model.requestNavigate({ to: '/codenavi/problems/101', intentSeq: current.intentSeq });
    if (outcome.allowed) {
      const count = Number(navLog.dataset.count || '0') + 1;
      navLog.dataset.count = String(count);
      navLog.textContent = navLog.textContent ? navLog.textContent + ',' + outcome.to : outcome.to;
    }
    return outcome;
  },
  snapshot() {
    return model.snapshot();
  },
  dom() {
    return readDom();
  }
};
document.getElementById('go-a').addEventListener('click', () => {
  window.__lastExplicitNav = window.__intentRace.explicitNavigate();
});
</script>
</body>
</html>`;

const DOM_CHILD_SCRIPT = String.raw`
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { existsSync } from 'node:fs';

const payload = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const rootDir = payload.rootDir;
const resultFile = payload.resultFile;
const htmlFile = payload.htmlFile;
let result = null;
let failure = null;
let browser = null;
try {
  const require = createRequire(join(rootDir, 'package.json'));
  const candidates = [];
  if (process.env.CODENAVI_PLAYWRIGHT_MODULE) candidates.push(process.env.CODENAVI_PLAYWRIGHT_MODULE);
  for (const pkg of ['playwright-core', 'playwright']) {
    candidates.push(pkg);
    try { candidates.push(pathToFileURL(require.resolve(pkg)).href); } catch {}
  }
  let pw = null;
  for (const candidate of candidates) {
    try {
      const mod = await import(candidate);
      const found = mod && mod.chromium ? mod : mod && mod.default && mod.default.chromium ? mod.default : null;
      if (found) { pw = found; break; }
    } catch {}
  }
  if (!pw) throw new Error('Playwright module not found');
  const pf = process.env.PROGRAMFILES || 'C:\\Program Files';
  const pf86 = process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)';
  const local = process.env.LOCALAPPDATA || '';
  const executablePath = process.env.CODENAVI_CHROMIUM || process.env.CODENAVI_CHROME_PATH || [
    join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    join(local, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
  ].find((candidate) => candidate && existsSync(candidate));
  browser = await pw.chromium.launch({
    ...(executablePath ? { executablePath } : {}),
    headless: true,
    args: ['--no-sandbox'],
  });
  const context = await browser.newContext({ viewport: { width: 1024, height: 768 } });
  let releaseA = null;
  let resolveHeld = null;
  const aHeld = new Promise((resolve) => { resolveHeld = resolve; });
  let aRequestCount = 0;
  let bRequestCount = 0;
  let blockedExternalRequests = 0;
  let moduleServed = false;
  const ORIGIN = 'http://codenavi.test';
  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== ORIGIN) {
      blockedExternalRequests += 1;
      return route.abort('blockedbyclient').catch(() => {});
    }
    try {
      if (url.pathname === '/harness.html') {
        const body = readFileSync(htmlFile, 'utf8');
        return await route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body });
      }
      if (url.pathname === '/src/domain/current-intent-navigation.mjs') {
        moduleServed = true;
        const body = readFileSync(join(rootDir, 'apps/web/src/domain/current-intent-navigation.mjs'), 'utf8');
        return await route.fulfill({ status: 200, contentType: 'text/javascript; charset=utf-8', body });
      }
      if (url.pathname === '/api/v1/result') {
        const problem = url.searchParams.get('problem');
        if (problem === '101') {
          aRequestCount += 1;
          resolveHeld();
          await new Promise((resolve) => { releaseA = resolve; });
          return await route.fulfill({
            status: 200,
            contentType: 'application/json; charset=utf-8',
            body: JSON.stringify({
              result: {
                source: 'server',
                problemId: 101,
                mode: 'stdin_stdout',
                revisionId: 'tc06-intent-rev-a',
                recordId: 'tc06-intent-rec-a',
                intentSeq: 1,
                stars: 3,
                score: 3,
              },
            }),
          });
        }
        if (problem === '202') {
          bRequestCount += 1;
          return await route.fulfill({
            status: 200,
            contentType: 'application/json; charset=utf-8',
            body: JSON.stringify({
              result: {
                source: 'server',
                problemId: 202,
                mode: 'sql_query',
                revisionId: 'tc06-intent-rev-b',
                recordId: 'tc06-intent-rec-b',
                intentSeq: 2,
                stars: 2,
                score: 2,
              },
            }),
          });
        }
      }
      return await route.fulfill({
        status: 404,
        contentType: 'application/json; charset=utf-8',
        body: JSON.stringify({ error: { code: 'NOT_FOUND' } }),
      });
    } catch {
      try { await route.fulfill({ status: 500, contentType: 'application/json', body: '{}' }); } catch {}
      return undefined;
    }
  });
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(String(error && error.message ? error.message : error)));
  await page.goto(ORIGIN + '/harness.html', { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForFunction(() => Boolean(window.__intentRace), undefined, { timeout: 15000 });
  const started = await page.evaluate(() => window.__intentRace.startA());
  await Promise.race([
    aHeld,
    new Promise((_, reject) => setTimeout(() => reject(new Error('A result request was not held')), 15000).unref()),
  ]);
  const switched = await page.evaluate(() => window.__intentRace.switchToB());
  const domBeforeALate = await page.evaluate(() => window.__intentRace.dom());
  releaseA();
  const aLateOutcome = await page.evaluate(() => window.__intentRace.waitA());
  const domAfterALate = await page.evaluate(() => window.__intentRace.dom());
  const staleNav = await page.evaluate(() => window.__intentRace.staleNavigate());
  const domAfterStaleNav = await page.evaluate(() => window.__intentRace.dom());
  await page.click('#go-a');
  const explicitNav = await page.evaluate(() => window.__lastExplicitNav);
  const domAfterExplicitNav = await page.evaluate(() => window.__intentRace.dom());
  const snapshot = await page.evaluate(() => window.__intentRace.snapshot());
  result = {
    started,
    switched,
    domBeforeALate,
    aLateOutcome,
    domAfterALate,
    staleNav,
    domAfterStaleNav,
    explicitNav,
    domAfterExplicitNav,
    snapshot,
    pageErrors,
    aRequestCount,
    bRequestCount,
    blockedExternalRequests,
    moduleServed,
  };
} catch (error) {
  failure = String(error && error.stack ? error.stack : error);
}
try {
  writeFileSync(resultFile, JSON.stringify(result !== null ? result : { error: failure }), 'utf8');
} catch {}
process.exit(failure ? 1 : 0);
`;

async function runCurrentIntentDomHarness(rootDir) {
    const childDir = mkdtempSync(join(tmpdir(), 'tc06-phase06-dom-'));
    try {
        const htmlFile = join(childDir, 'harness.html');
        const resultFile = join(childDir, 'result.json');
        const childScript = join(childDir, 'run-dom.mjs');
        const payloadFile = join(childDir, 'payload.json');
        writeFileSync(htmlFile, HARNESS_HTML, 'utf8');
        writeFileSync(childScript, DOM_CHILD_SCRIPT, 'utf8');
        writeFileSync(payloadFile, JSON.stringify({ rootDir, resultFile, htmlFile }), 'utf8');

        const env = { ...process.env };
        delete env.NODE_TEST_CONTEXT;
        env.PYTHONDONTWRITEBYTECODE = '1';
        const child = spawnSync(process.execPath, [childScript, payloadFile], {
            cwd: rootDir,
            encoding: 'utf8',
            env,
            timeout: 30000,
            maxBuffer: 16 * 1024 * 1024,
        });
        assert.equal(
            child.status,
            0,
            `DOM harness child failed exit=${child.status} signal=${child.signal}: ${(child.stderr || '').slice(-600)}`,
        );
        assert.ok(existsSync(resultFile), 'DOM harness result file was written');
        const observed = JSON.parse(readFileSync(resultFile, 'utf8'));
        assert.equal(observed.error, undefined, `DOM harness child error: ${String(observed.error || '').slice(-600)}`);

        const {
            started,
            switched,
            domBeforeALate,
            aLateOutcome,
            domAfterALate,
            staleNav,
            domAfterStaleNav,
            explicitNav,
            domAfterExplicitNav,
            snapshot,
            pageErrors,
            aRequestCount,
            bRequestCount,
            blockedExternalRequests,
            moduleServed,
        } = observed;

        assert.equal(started.current.intentSeq, 1);
        assert.equal(started.dom.problemId, 101);
        assert.equal(aRequestCount, 1, 'A request held in route before B switch');
        assert.equal(switched.current.intentSeq, 2);
        assert.equal(switched.current.problemId, 202);
        assert.equal(switched.appliedB.status, 'APPLIED_CURRENT');
        assert.equal(switched.appliedB.visibleScoreUpdated, true);
        assert.equal(switched.appliedB.visibleScore.problemId, 202);
        assert.equal(switched.appliedB.visibleScore.stars, 2);
        assert.equal(switched.dom.problemId, 202);
        assert.equal(switched.dom.mode, 'sql_query');
        assert.equal(switched.dom.revisionId, 'tc06-intent-rev-b');
        assert.equal(switched.dom.scoreText, '2★ / 2');
        assert.equal(switched.dom.scoreProblemId, '202');
        assert.equal(switched.dom.intentSeqText, '2');
        assert.equal(switched.dom.pathname, '/harness.html');
        assert.equal(bRequestCount, 1);

        assert.equal(aLateOutcome.status, 'STORED_ONLY');
        assert.equal(aLateOutcome.appliedToStore, true);
        assert.equal(aLateOutcome.duplicate, false);
        assert.equal(aLateOutcome.stale, false);
        assert.equal(aLateOutcome.matchedCurrentIntent, false);
        assert.equal(aLateOutcome.intentSeqMatchesCurrent, false);
        assert.equal(aLateOutcome.visibleScoreUpdated, false);
        assert.equal(aLateOutcome.visibleScore.problemId, 202);
        assert.equal(aLateOutcome.visibleScore.stars, 2);
        assert.equal(aLateOutcome.storeEntry.problemId, 101);
        assert.equal(aLateOutcome.storeEntry.stars, 3);
        assert.equal(aLateOutcome.storeEntry.appliedCount, 1);
        assert.equal(aLateOutcome.currentIntent.problemId, 202);
        assert.equal(aLateOutcome.currentIntent.intentSeq, 2);
        assert.deepEqual(domAfterALate, domBeforeALate, 'DOM stays on B after late A result');

        assert.equal(staleNav.allowed, false);
        assert.equal(staleNav.reason, 'STALE_INTENT');
        assert.deepEqual(domAfterStaleNav, domBeforeALate, 'stale navigation does not change DOM');

        assert.equal(explicitNav.allowed, true);
        assert.equal(explicitNav.reason, 'NAVIGATED');
        assert.equal(explicitNav.navigationCount, 1);
        assert.equal(domAfterExplicitNav.navLogCount, 1);
        assert.equal(domAfterExplicitNav.navLogText, '/codenavi/problems/101');
        assert.equal(domAfterExplicitNav.pathname, '/harness.html');

        const storedA = snapshot.storedScores.find((entry) => entry.problemId === 101);
        const storedB = snapshot.storedScores.find((entry) => entry.problemId === 202);
        assert.equal(snapshot.storedScores.length, 2);
        assert.equal(storedA?.appliedCount, 1);
        assert.equal(storedA?.stars, 3);
        assert.equal(storedB?.appliedCount, 1);
        assert.equal(storedB?.stars, 2);
        assert.equal(snapshot.visibleScore.problemId, 202);
        assert.equal(snapshot.visibleScore.stars, 2);
        assert.equal(snapshot.currentIntent.problemId, 202);
        assert.equal(snapshot.currentIntent.intentSeq, 2);
        assert.ok(snapshot.navigationLog.some((entry) => entry.allowed === false && entry.reason === 'STALE_INTENT'));
        assert.ok(snapshot.navigationLog.some((entry) => entry.allowed === true && entry.reason === 'NAVIGATED'));
        assert.equal(pageErrors.length, 0, `page errors: ${pageErrors.join(' | ')}`);
        assert.equal(blockedExternalRequests, 0);
        assert.equal(moduleServed, true);

        return {
            virtualOrigin: VIRTUAL_ORIGIN,
            listenedSocketCount: 0,
            moduleServedFromVirtualOrigin: moduleServed,
            blockedExternalRequestCount: blockedExternalRequests,
            pageErrorCount: pageErrors.length,
            aIntentSeq: 1,
            bIntentSeq: 2,
            aRequestHeldWhileBSwitched: aRequestCount === 1,
            bFinishedBeforeALateResult: bRequestCount === 1,
            bResultStatus: switched.appliedB.status,
            bScoreDom: {
                problemId: domBeforeALate.problemId,
                mode: domBeforeALate.mode,
                revisionId: domBeforeALate.revisionId,
                scoreText: domBeforeALate.scoreText,
                scoreProblemId: domBeforeALate.scoreProblemId,
                intentSeqText: domBeforeALate.intentSeqText,
                pathname: domBeforeALate.pathname,
            },
            aLateOutcome: {
                status: aLateOutcome.status,
                appliedToStore: aLateOutcome.appliedToStore,
                duplicate: aLateOutcome.duplicate,
                stale: aLateOutcome.stale,
                matchedCurrentIntent: aLateOutcome.matchedCurrentIntent,
                intentSeqMatchesCurrent: aLateOutcome.intentSeqMatchesCurrent,
                visibleScoreUpdated: aLateOutcome.visibleScoreUpdated,
                visibleScoreProblemId: aLateOutcome.visibleScore.problemId,
                visibleScoreStars: aLateOutcome.visibleScore.stars,
                storeEntryProblemId: aLateOutcome.storeEntry.problemId,
                storeEntryStars: aLateOutcome.storeEntry.stars,
                storeEntryAppliedCount: aLateOutcome.storeEntry.appliedCount,
                currentIntentProblemId: aLateOutcome.currentIntent.problemId,
                currentIntentSeq: aLateOutcome.currentIntent.intentSeq,
            },
            domAfterALate: {
                problemId: domAfterALate.problemId,
                mode: domAfterALate.mode,
                revisionId: domAfterALate.revisionId,
                scoreText: domAfterALate.scoreText,
                scoreProblemId: domAfterALate.scoreProblemId,
                intentSeqText: domAfterALate.intentSeqText,
                pathname: domAfterALate.pathname,
            },
            domUnchangedAfterALate: JSON.stringify(domAfterALate) === JSON.stringify(domBeforeALate),
            staleNavigation: {
                allowed: staleNav.allowed,
                reason: staleNav.reason,
                domUnchanged: JSON.stringify(domAfterStaleNav) === JSON.stringify(domBeforeALate),
            },
            explicitCurrentIntentNavigation: {
                allowed: explicitNav.allowed,
                reason: explicitNav.reason,
                navigationCount: explicitNav.navigationCount,
                domNavLogCount: domAfterExplicitNav.navLogCount,
                domNavLogText: domAfterExplicitNav.navLogText,
                domPathnameUnchanged: domAfterExplicitNav.pathname === '/harness.html',
            },
            storedScoreCount: snapshot.storedScores.length,
            storedScoreAppliedCounts: { a: storedA?.appliedCount ?? null, b: storedB?.appliedCount ?? null },
            storedScoreStars: { a: storedA?.stars ?? null, b: storedB?.stars ?? null },
            visibleScoreProblemIdAfterAll: snapshot.visibleScore.problemId,
            visibleScoreStarsAfterAll: snapshot.visibleScore.stars,
            currentIntentProblemIdAfterAll: snapshot.currentIntent.problemId,
            currentIntentSeqAfterAll: snapshot.currentIntent.intentSeq,
            staleNavigationRejected: staleNav.allowed === false && staleNav.reason === 'STALE_INTENT',
            aLateNeverOverwroteBDisplayedScore:
                aLateOutcome.visibleScoreUpdated === false &&
                domAfterALate.scoreText === domBeforeALate.scoreText &&
                domAfterALate.scoreProblemId === '202',
            aLateNeverNavigatedAwayFromB: domAfterALate.pathname === '/harness.html',
        };
    } finally {
        rmSync(childDir, { recursive: true, force: true });
    }
}
export async function runAudit(options = {}) {
    const rootDir = resolve(options.rootDir || ROOT);
    const prevDevLocal = process.env.CODENAVI_DEV_LOCAL;
    process.env.CODENAVI_DEV_LOCAL = '1';
    try {
        const { createApp } = await import(pathToFileURL(join(rootDir, 'apps/api/src/app.ts')).href);
        const { ObjectId } = await import(pathToFileURL(join(rootDir, 'apps/api/src/platform/store.ts')).href);
        const { loadCatalogManifests } = await import(
            pathToFileURL(join(rootDir, 'apps/api/src/bootstrap/content/problem-seeder.ts')).href
        );
        const { buildUser } = await import(pathToFileURL(join(rootDir, 'apps/api/src/domain/constants.ts')).href);
        const domain = (await import(pathToFileURL(join(rootDir, 'apps/api/src/domain/bridge.ts')).href)).default;
        const modelModule = await import(
            pathToFileURL(join(rootDir, 'apps/web/src/domain/current-intent-navigation.mjs')).href
        );

        const tc06 = await runTc06ServerRace({
            rootDir,
            createApp,
            ObjectId,
            loadCatalogManifests,
            buildUser,
            domain,
        });
        const authoring06h = await runAuthoringLifecycle06h({ rootDir, createApp, ObjectId, buildUser });
        const currentIntentModel = runCurrentIntentModelProof(modelModule);
        const currentIntentDomHarness = await runCurrentIntentDomHarness(rootDir);

        const summary = {
            scopeLabel:
                'clean-HEAD offline local: real MemoryStore HTTP createApp (127.0.0.1 port 0) + pure module + real Chromium virtual-origin DOM + local executors (algorithm/patterns dev-local Node, SQL node:sqlite, sysdesign_sim) + 06H fixture executor',
            tc06ServerRace: tc06,
            currentIntentModel,
            currentIntentDomHarness,
            authoringLifecycle06h: authoring06h,
            boundaries: {
                humanStudy: 'NOT_RUN_HUMAN_STUDY',
                ownerSignOff: 'PENDING_HUMAN',
                springLiveServer: 'NOT_RUN',
                g6Certification: 'NOT_RUN',
                ciGithubActions: 'NOT_RUN_CI',
                externalSandboxLinux: 'NOT_RUN_EXTERNAL_SANDBOX',
                screenReader: 'NOT_RUN_SCREEN_READER',
                productionWorkingTreeTouched: false,
                productionMongoUsed: false,
                dockerUsed: false,
                port8888Used: false,
                goJudgeSandboxUsed: false,
                nativePostgresSqlWorker: 'NOT_RUN',
                reviewApproveEndpointAtHead: false,
                errorReportEndpointAtHead: false,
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
    console.log(`LEARNING_RACE_PHASE06_EVIDENCE_WRITTEN ${target}`);
}
