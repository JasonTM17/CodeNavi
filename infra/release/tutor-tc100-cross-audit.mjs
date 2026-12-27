#!/usr/bin/env node
/**
 * TC-100 cross-runtime closure audit (Phase 100, item TC-100):
 *  A. Real Python OfflineTutorOrchestrator + TutorRolloutController + GuardedTutorRuntime
 *     across both mid-turn pause interleavings (onPauseBeforePrompt and onPauseBeforeClient),
 *     plus persistent stdio bridge consuming revocation tombstone/epoch journal.
 *  B. Real Node createApp HTTP Run/Submit background queue on 127.0.0.1 port 0 across 4 subjects
 *     (algorithm, sql, patterns, system-design) AFTER mid-turn source revocation + provider cut,
 *     plus local test-only HTTP tutor wrapper on 127.0.0.1 port 0 bridging to the Python guard.
 *
 * Scope honesty:
 *  - Model is simulated/injected (`tutor-model-synthetic-v1`) and a local stub HTTP server on
 *    127.0.0.1 port 0 that we control (holds deferred response mid-turn, returns 503 after cut).
 *    NEVER contacts any external LLM network endpoint.
 *  - createApp at clean HEAD has NO built-in tutor LLM HTTP route (verified from route catalog).
 *    Our local HTTP tutor wrapper is test-only and explicitly labelled as such.
 *  - Algorithm and design-pattern Run/Submit use real createApp roster executors in
 *    CODENAVI_DEV_LOCAL=1 dev-local mode (local Node child processes, NOT GoJudge sandbox).
 *  - SQL Run/Submit uses a registered in-process `node:sqlite` dev executor on the real
 *    createApp queue/judging pipeline (native PostgreSQL/MySQL worker + Docker NOT_RUN).
 *  - Zero Docker containers, zero external Mongo, port 8888 never used, Python runs `-B -S`
 *    with PYTHONDONTWRITEBYTECODE=1 from ROOT (the tree containing this script) only.
 */
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync, spawn } from 'node:child_process';
import http from 'node:http';
import readline from 'node:readline';
import assert from 'node:assert/strict';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const EVIDENCE_REL = 'infra/release/tutor-tc100-cross-evidence-v1.json';

export const SOURCE_S_ID = 'src-tc100-ext-revoked-s';
export const SOURCE_S_CANARY = 'REVOKED_SOURCE_SECRET_CANARY_100';
const QUERY_TOKEN = 'tc100flowbridge';
const PILLARS = ['algorithm', 'sql', 'patterns', 'system-design'];
const API_BASE = '/codenavi/api/' + 'v1';

export function pythonBin() {
    return process.env.CODENAVI_TUTOR_PYTHON || 'python';
}

export function pythonChildEnv(rootDir = ROOT, extra = {}) {
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    env.PYTHONDONTWRITEBYTECODE = '1';
    env.PYTHONIOENCODING = 'utf-8';
    env.PYTHONUTF8 = '1';
    env.PYTHONPATH = join(rootDir, 'workers/tutor-index/src');
    for (const [k, v] of Object.entries(extra)) env[k] = v;
    return env;
}

function runPythonSync(args, { input, cwd = ROOT, timeoutMs = 90000, extraEnv = {} } = {}) {
    const r = spawnSync(pythonBin(), ['-B', '-S', ...args], {
        input: input === undefined ? undefined : Buffer.from(input, 'utf8'),
        cwd,
        encoding: 'utf8',
        env: pythonChildEnv(cwd, extraEnv),
        timeout: timeoutMs,
        maxBuffer: 16 * 1024 * 1024,
    });
    return r;
}

/** Consumes the Python revocation tombstone/epoch event journal for the Node-side gate. */
export class RevocationJournalGate {
    constructor(journalPath, sourceId = SOURCE_S_ID) {
        this.journalPath = journalPath;
        this.sourceId = sourceId;
        this.revoked = false;
        this.providerCut = false;
        this.revocationEpoch = 1;
        this.journalEventCount = 0;
    }

    refresh() {
        if (existsSync(this.journalPath)) {
            try {
                const doc = JSON.parse(readFileSync(this.journalPath, 'utf8'));
                const events = Array.isArray(doc.events) ? doc.events : [];
                const matching = events.filter((e) => e && e.type === 'source.revoked' && e.sourceId === this.sourceId);
                this.revoked = matching.length > 0;
                this.providerCut = matching.some((e) => e.providerCut === true);
                for (const e of matching) {
                    this.revocationEpoch = Math.max(this.revocationEpoch, Number(e.revocationEpoch) || 1);
                }
                this.journalEventCount = events.length;
            } catch {
                // Fail closed on unreadable journal once revoked state was already observed.
                if (!this.revoked) this.journalEventCount = 0;
            }
        }
        return this.snapshot();
    }

    snapshot() {
        return {
            revoked: this.revoked,
            providerCut: this.providerCut,
            revocationEpoch: this.revocationEpoch,
            journalEventCount: this.journalEventCount,
        };
    }
}

class PythonBridgeClient {
    constructor(rootDir, spec) {
        this.rootDir = rootDir;
        this.spec = spec;
        this.nextId = 1;
        this.pending = new Map();
        this.child = null;
        this.rl = null;
        this.stderrBuf = '';
        this.closed = false;
    }

    async start(timeoutMs = 20000) {
        const env = pythonChildEnv(this.rootDir);
        this.child = spawn(pythonBin(), ['-B', '-S', '-u', '-m', 'codenavi_tutor_index.tc100_bridge'], {
            cwd: this.rootDir,
            env,
            stdio: ['pipe', 'pipe', 'pipe'],
            windowsHide: true,
        });
        this.child.stderr.on('data', (d) => {
            this.stderrBuf = (this.stderrBuf + d.toString('utf8')).slice(-4000);
        });
        this.child.on('exit', (code, signal) => {
            for (const [id, p] of this.pending.entries()) {
                clearTimeout(p.timer);
                p.reject(new Error(`python bridge exited early code=${code} signal=${signal}: ${this.stderrBuf.slice(-400)}`));
            }
            this.pending.clear();
        });
        this.rl = readline.createInterface({ input: this.child.stdout });
        const readyPromise = new Promise((resolveReady, rejectReady) => {
            const timer = setTimeout(() => rejectReady(new Error(`bridge ready timeout: ${this.stderrBuf.slice(-400)}`)), timeoutMs);
            this._resolveReady = (val) => {
                clearTimeout(timer);
                resolveReady(val);
            };
        });
        this.rl.on('line', (line) => {
            if (!line.trim()) return;
            let msg;
            try {
                msg = JSON.parse(line);
            } catch {
                return;
            }
            if (msg && msg.ready && this._resolveReady) {
                const fn = this._resolveReady;
                this._resolveReady = null;
                fn(msg);
                return;
            }
            const p = this.pending.get(msg.id);
            if (p) {
                this.pending.delete(msg.id);
                clearTimeout(p.timer);
                if (msg.ok) p.resolve(msg.result);
                else p.reject(new Error(`bridge op failed: ${msg.error || 'unknown'}`));
            }
        });
        this.child.stdin.write(JSON.stringify(this.spec) + '\n', 'utf8');
        return readyPromise;
    }

    call(op, payload = {}, timeoutMs = 30000) {
        if (!this.child || !this.child.stdin.writable) {
            return Promise.reject(new Error('bridge stdin not writable'));
        }
        const id = `req-${this.nextId++}`;
        return new Promise((resolveCall, rejectCall) => {
            const timer = setTimeout(() => {
                this.pending.delete(id);
                rejectCall(new Error(`bridge call timeout op=${op}: ${this.stderrBuf.slice(-400)}`));
            }, timeoutMs);
            this.pending.set(id, { resolve: resolveCall, reject: rejectCall, timer });
            this.child.stdin.write(JSON.stringify({ id, op, ...payload }) + '\n', 'utf8');
        });
    }

    async close() {
        if (this.closed) return;
        this.closed = true;
        try {
            if (this.child && this.child.stdin.writable) {
                await this.call('close', {}, 5000).catch(() => {});
            }
        } catch { /* best-effort graceful close */ }
        const child = this.child;
        if (child) {
            if (child.exitCode === null && child.signalCode === null) {
                child.stdin.end();
                await new Promise((done) => {
                    const t = setTimeout(() => {
                        try { child.kill('SIGKILL'); } catch { /* ignore */ }
                        done();
                    }, 3000);
                    child.once('exit', () => {
                        clearTimeout(t);
                        done();
                    });
                });
            }
        }
        if (this.rl) this.rl.close();
    }
}

function listen(server) {
    return new Promise((resolveListen, rejectListen) => {
        server.once('error', rejectListen);
        server.listen(0, '127.0.0.1', () => {
            server.removeListener('error', rejectListen);
            const addr = server.address();
            resolveListen(addr.port);
        });
    });
}

function closeHttpServer(server) {
    return new Promise((done) => {
        if (!server || !server.listening) {
            done();
            return;
        }
        server.close(() => done());
        server.closeAllConnections?.();
    });
}

function readBodyJson(req) {
    return new Promise((resolveBody, rejectBody) => {
        const chunks = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', () => {
            try {
                resolveBody(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
            } catch (err) {
                rejectBody(err);
            }
        });
        req.on('error', rejectBody);
    });
}

function sendJson(res, status, obj) {
    const body = Buffer.from(JSON.stringify(obj), 'utf8');
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': body.length });
    res.end(body);
}

function createStubProviderServer() {
    const stats = {
        callsTotal: 0,
        callsBeforeCut: 0,
        callsAfterCut: 0,
        releasedHeld503: 0,
        currentHeld: 0,
        maxHeldConcurrent: 0,
    };
    const state = { holdEnabled: false, cut: false };
    const held = [];
    const holdWaiters = [];

    const server = http.createServer(async (req, res) => {
        try {
            const url = new URL(req.url || '/', 'http://127.0.0.1');
            if (req.method === 'POST' && url.pathname === '/generate') {
                const body = await readBodyJson(req);
                stats.callsTotal += 1;
                if (state.cut) stats.callsAfterCut += 1;
                else stats.callsBeforeCut += 1;

                const respond = () => {
                    if (state.cut) {
                        stats.releasedHeld503 += 1;
                        sendJson(res, 503, { error: 'PROVIDER_CUT' });
                        return;
                    }
                    if (body.emitSourceCanary) {
                        sendJson(res, 200, {
                            text: `Goi y mo phong tu nguon S: ${SOURCE_S_CANARY} (tham chieu ${SOURCE_S_ID})`,
                        });
                    } else {
                        sendJson(res, 200, { text: 'Goi y mo phong an toan tu nha cung cap cuc bo.' });
                    }
                };

                if (state.holdEnabled && !state.cut) {
                    stats.currentHeld += 1;
                    stats.maxHeldConcurrent = Math.max(stats.maxHeldConcurrent, stats.currentHeld);
                    held.push(() => {
                        stats.currentHeld -= 1;
                        respond();
                    });
                    for (const w of holdWaiters.splice(0)) w();
                } else {
                    respond();
                }
                return;
            }
            sendJson(res, 404, { error: 'NOT_FOUND' });
        } catch {
            try { sendJson(res, 500, { error: 'STUB_ERROR' }); } catch { /* ignore */ }
        }
    });

    return {
        server,
        stats,
        state,
        async port() {
            if (!server.listening) await listen(server);
            return server.address().port;
        },
        async waitForHold(timeoutMs = 15000) {
            if (stats.currentHeld > 0) return;
            await new Promise((resW, rejW) => {
                const t = setTimeout(() => rejW(new Error('timeout waiting for held provider request')), timeoutMs);
                holdWaiters.push(() => {
                    clearTimeout(t);
                    resW();
                });
            });
        },
        cutAndRelease() {
            state.cut = true;
            state.holdEnabled = false;
            for (const release of held.splice(0)) release();
        },
        async close() {
            this.cutAndRelease();
            await closeHttpServer(server);
        },
    };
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
    const executor = {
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
    return executor;
}

function isCleanStatic(r, nodeGateMustBeClosed = true) {
    return (
        r.httpStatus === 200 &&
        r.status === 'static_hint' &&
        r.origin === 'author_fallback' &&
        r.canContinueSubmission === true &&
        r.scoreWritePathTouched === false &&
        r.providerCalled === false &&
        r.canaryOccurrences === 0 &&
        r.sChunkIdOccurrences === 0 &&
        r.citesRevokedSource === false &&
        Number(r.upstreamStubCallsDelta) === 0 &&
        (!nodeGateMustBeClosed || r.nodeGateOpenAtStart === false)
    );
}

export async function runAudit() {
    const tmpDir = mkdtempSync(join(tmpdir(), 'tc100-ext-cross-'));
    const journalPath = join(tmpDir, 'revocation-journal.json');
    writeFileSync(journalPath, JSON.stringify({ events: [] }) + '\n', 'utf8');
    const journalGate = new RevocationJournalGate(journalPath, SOURCE_S_ID);

    const stub = createStubProviderServer();
    let bridge = null;
    let app = null;
    let tutorServer = null;
    const prevDevLocal = process.env.CODENAVI_DEV_LOCAL;

    try {
        const stubPort = await stub.port();
        assert.ok(stubPort > 0 && stubPort !== 8888);

        bridge = new PythonBridgeClient(ROOT, {
            mode: 'stdio-serve',
            providerUrl: `http://127.0.0.1:${stubPort}/generate`,
            journalPath,
            modelVersion: 'tutor-model-synthetic-v1',
        });
        const ready = await bridge.start();
        assert.equal(ready.modelVersion, 'tutor-model-synthetic-v1');

        // Part A1: pure Python offline interleavings in isolated subprocess from clean ROOT.
        const offRun = runPythonSync(['-m', 'codenavi_tutor_index.tc100_bridge'], {
            input: JSON.stringify({ mode: 'offline-interleavings', modelVersion: 'tutor-model-synthetic-v1' }) + '\n',
        });
        assert.equal(offRun.status, 0, `offline-interleavings failed exit=${offRun.status}: ${(offRun.stderr || '').slice(-800)}`);
        const offline = JSON.parse(offRun.stdout.trim());
        assert.equal(offline.allInterleavingsPassed, true);

        // Part A2: existing test_tc100 stdlib unittest suite via subprocess (must pass, 0 skipped).
        const tc100TestRun = runPythonSync(
            ['-m', 'unittest', 'discover', '-s', 'workers/tutor-index/tests', '-p', 'test_tc100.py'],
            { extraEnv: { PYTHONPATH: join(ROOT, 'workers/tutor-index/src') + (process.platform === 'win32' ? ';' : ':') + join(ROOT, 'workers/tutor-index/tests') } },
        );
        const tc100Combined = `${tc100TestRun.stderr || ''}\n${tc100TestRun.stdout || ''}`;
        const tc100RanMatch = tc100Combined.match(/Ran (\d+) tests/);
        const tc100SkippedMatch = tc100Combined.match(/skipped=(\d+)/);
        const testTc100Summary = {
            exitCode: tc100TestRun.status,
            testsRun: tc100RanMatch ? Number(tc100RanMatch[1]) : 0,
            skipped: tc100SkippedMatch ? Number(tc100SkippedMatch[1]) : 0,
            ok: tc100TestRun.status === 0 && /OK/.test(tc100Combined) && !/skipped=/.test(tc100Combined),
        };
        assert.equal(testTc100Summary.exitCode, 0, `test_tc100 failed: ${tc100Combined.slice(-800)}`);
        assert.ok(testTc100Summary.testsRun >= 15 && testTc100Summary.skipped === 0 && testTc100Summary.ok);

        // Part B: real Node createApp on 127.0.0.1 port 0 with AI tutor simulated via local stub only.
        process.env.CODENAVI_DEV_LOCAL = '1';
        const { createApp } = await import(pathToFileURL(join(ROOT, 'apps/api/src/app.ts')).href);
        const { ObjectId } = await import(pathToFileURL(join(ROOT, 'apps/api/src/platform/store.ts')).href);
        const { API_ROUTE_CATALOG } = await import(pathToFileURL(join(ROOT, 'apps/api/src/transport/routes/index.ts')).href);
        const { loadCatalogManifests } = await import(
            pathToFileURL(join(ROOT, 'apps/api/src/bootstrap/content/problem-seeder.ts')).href
        );
        const domain = (await import(pathToFileURL(join(ROOT, 'apps/api/src/domain/bridge.ts')).href)).default;

        const catalogEndpoints = API_ROUTE_CATALOG.flatMap((g) => g.endpoints || []);
        const nodeTutorRouteCount = catalogEndpoints.filter((e) => String(e.path || '').toLowerCase().includes('tutor')).length;
        assert.equal(nodeTutorRouteCount, 0, 'clean HEAD createApp route catalog must be verified for tutor routes');

        const entries = loadCatalogManifests(join(ROOT, 'content/problems'));
        const specs = [
            { pillar: 'algorithm', track: 'algorithms', slug: '01-warehouse-totals', mode: 'stdin_stdout', runtimeId: 'javascript', file: 'content/problems/algorithms/01-warehouse-totals/problem.json' },
            { pillar: 'sql', track: 'sql', slug: '02-product-projection', mode: 'sql_query', runtimeId: 'postgresql', file: 'content/problems/sql/02-product-projection/manifest.json' },
            { pillar: 'patterns', track: 'design-patterns', slug: '01-factory-method-logistics', mode: 'design_pattern', runtimeId: 'javascript', file: 'content/problems/design-patterns/01-factory-method-logistics/problem.json' },
            { pillar: 'system-design', track: 'system-design', slug: '01-viral-blog-launch', mode: 'system_design', runtimeId: 'sysdesign_sim', file: 'content/problems/system-design/01-viral-blog-launch/problem.json' },
        ].map((s) => {
            const entry = entries.find((e) => e.track === s.track && e.slug === s.slug);
            assert.ok(entry, `catalog entry found for ${s.track}/${s.slug}`);
            return { ...s, problemId: entry.problemId };
        });

        app = createApp({
            devLocal: true,
            port: 0,
            host: '127.0.0.1',
            worker: false,
            seedProblems: false,
            judgeRoster: true,
            rootDir: ROOT,
            frontendDir: join(ROOT, 'apps/web'),
            sessionSecret: 'tc100-ext-cross-session-secret-32chars',
        });
        const appInfo = await app.start();
        assert.ok(appInfo.port > 0 && appInfo.port !== 8888);
        await app.service.registerExecutor('sql_query', 'postgresql', await buildSqliteDevExecutor(ROOT));

        for (const s of specs) {
            const manifest = JSON.parse(readFileSync(join(ROOT, s.file), 'utf8'));
            const cap = app.service.capabilities.get(`${s.mode}:${s.runtimeId}`);
            assert.ok(cap && cap.verified && cap.cancellationSafe, `capability verified for ${s.mode}:${s.runtimeId}`);
            s.revisionId = `tc100-ext-rev-${s.pillar}-01`;
            s.manifest = manifest;
            const digest = domain.digest(manifest);
            await app.store.collection('problems').insertOne({ domainId: 'default', docId: s.problemId, title: manifest.title || s.pillar, hidden: false });
            await app.store.collection('codenavi.revisions').insertOne({
                _id: s.revisionId,
                domainId: 'default',
                problemId: s.problemId,
                status: 'published',
                manifest,
                digest,
                certificate: {
                    contractVersion: 1,
                    manifestDigest: digest,
                    runtimes: {
                        [s.runtimeId]: {
                            referencePassed: true,
                            mutantsRejected: true,
                            executorVersion: cap.version,
                            runtimeDigest: cap.runtimeDigest,
                        },
                    },
                },
            });
            await app.store.collection('codenavi.publications').insertOne({ domainId: 'default', problemId: s.problemId, revisionId: s.revisionId });
        }

        // Local test-only HTTP tutor wrapper bridging HTTP -> Python GuardedTutorRuntime via stdio.
        tutorServer = http.createServer(async (req, res) => {
            try {
                const url = new URL(req.url || '/', 'http://127.0.0.1');
                if (req.method === 'POST' && url.pathname === '/tutor-hint') {
                    const body = await readBodyJson(req);
                    const gateAtStart = journalGate.refresh().revoked || journalGate.snapshot().providerCut ? false : true;
                    const stubBefore = stub.stats.callsTotal;
                    const py = await bridge.call('ask', {
                        pillar: String(body.pillar || 'algorithm'),
                        query: String(body.query || ''),
                        requestId: String(body.requestId || ''),
                    }, 45000);
                    const stubAfter = stub.stats.callsTotal;
                    const gateAfterSnap = journalGate.refresh();
                    const gateAtEnd = !(gateAfterSnap.revoked || gateAfterSnap.providerCut);
                    sendJson(res, 200, {
                        httpStatus: 200,
                        ...py,
                        nodeGateOpenAtStart: gateAtStart,
                        nodeGateOpenAtEnd: gateAtEnd,
                        upstreamStubCallsDelta: stubAfter - stubBefore,
                    });
                    return;
                }
                sendJson(res, 404, { error: 'NOT_FOUND' });
            } catch (err) {
                sendJson(res, 502, { httpStatus: 502, error: String(err && err.message ? err.message : err) });
            }
        });
        const tutorPort = await listen(tutorServer);
        assert.ok(tutorPort > 0 && tutorPort !== 8888);
        const tutorOrigin = `http://127.0.0.1:${tutorPort}`;

        async function askWrapper(pillar, query, requestId) {
            const r = await fetch(`${tutorOrigin}/tutor-hint`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ pillar, query, requestId }),
            });
            const json = await r.json();
            return { httpStatus: r.status, ...json };
        }

        // Warm Python response cache with S-citing answers before revocation.
        const warm = await bridge.call('warm');
        assert.equal(warm.warmCacheHadCanaryAndSourceS, true);

        // Pre-cut healthy tutor hints over local HTTP wrapper (all 4 pillars).
        const preCutHints = {};
        for (const p of PILLARS) {
            preCutHints[p] = await askWrapper(p, `${QUERY_TOKEN} ${p} pre-cut healthy hint unique`, `pre-cut-${p}-1`);
        }
        const preCutAllAiHint = PILLARS.every((p) => {
            const h = preCutHints[p];
            return h.httpStatus === 200 && h.status === 'hint' && h.providerCalled === true && h.nodeGateOpenAtStart === true;
        });
        assert.equal(preCutAllAiHint, true, `pre-cut hints must reach local stub provider: ${JSON.stringify(preCutHints)}`);

        // Mid-turn deferred HTTP model call: hold stub response, revoke while genuinely in-flight, cut stub, release.
        stub.state.holdEnabled = true;
        const inFlightPromise = askWrapper('algorithm', `${QUERY_TOKEN} algorithm mid-flight deferred http turn`, 'http-mid-turn-deferred-1');
        await stub.waitForHold(15000);
        const statusWhileHeld = await bridge.call('status');
        const revokeRes = await bridge.call('revoke', {}, 15000);
        assert.equal(stub.stats.currentHeld, 1, 'provider request must still be held in-flight after revoke returns');

        stub.cutAndRelease();
        const midTurnResp = await inFlightPromise;
        assert.ok(revokeRes.journalEventCount === 1);

        const gateAfterRevoke = journalGate.refresh();
        const statusAfterInFlight = await bridge.call('status');

        // Post-cut static fallback via local HTTP wrapper for all 4 subjects.
        const postCutHints = {};
        for (const p of PILLARS) {
            postCutHints[p] = await askWrapper(p, `${QUERY_TOKEN} ${p} post-cut hint unique query`, `post-cut-${p}-1`);
        }
        const statusFinal = await bridge.call('status');
        const freshRetrieval = await bridge.call('fresh-retrieval');

        // Real Run and Submit through createApp HTTP + CSRF + executeTask background queue for all 4 subjects.
        let cookieHeader = '';
        async function httpJson(method, p, body, extraHeaders = {}) {
            const headers = { Accept: 'application/json', Origin: appInfo.origin, ...extraHeaders };
            if (cookieHeader) headers.Cookie = cookieHeader;
            if (body !== undefined) headers['Content-Type'] = 'application/json';
            const res = await fetch(`${appInfo.origin}${p}`, {
                method,
                headers,
                ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
            });
            const setCookie = res.headers.get('set-cookie');
            if (setCookie) cookieHeader = setCookie.split(';')[0];
            const json = await res.json();
            return { status: res.status, json };
        }
        const sess = await httpJson('GET', `${API_BASE}/session`);
        assert.equal(sess.status, 200);
        const csrf = String(sess.json.csrfToken);

        const subjectsResult = {};
        for (const s of specs) {
            const source = String(s.manifest.referenceSolutions[s.runtimeId]);
            const commonBody = { problemId: s.problemId, revisionId: s.revisionId, runtimeId: s.runtimeId, source };
            const runBody = { ...commonBody, idempotencyKey: `tc100-ext-run-${s.pillar}-0001` };
            const subBody = { ...commonBody, idempotencyKey: `tc100-ext-sub-${s.pillar}-0001` };

            const runPost = await httpJson('POST', `${API_BASE}/runs`, runBody, { 'X-CodeNavi-CSRF': csrf });
            const runDup = await httpJson('POST', `${API_BASE}/runs`, runBody, { 'X-CodeNavi-CSRF': csrf });
            assert.equal(runPost.status, 202, `Run admission ${s.pillar} got ${runPost.status}`);
            const runRid = String(runPost.json.recordId);
            const runTask = await app.service.queue.findOne({ type: 'codenavi', rid: new ObjectId(runRid) });
            assert.ok(runTask, `background run task exists for ${s.pillar}`);
            await app.service.executeTask(runTask);
            const runRead = await httpJson('GET', `${API_BASE}/submissions/${runRid}`);

            const subPostReal = await httpJson('POST', `${API_BASE}/submissions`, subBody, { 'X-CodeNavi-CSRF': csrf });
            const subDup = await httpJson('POST', `${API_BASE}/submissions`, subBody, { 'X-CodeNavi-CSRF': csrf });
            assert.equal(subPostReal.status, 202, `Submit admission ${s.pillar} got ${subPostReal.status}`);
            const subRid = String(subPostReal.json.recordId);
            const subTask = await app.service.queue.findOne({ type: 'codenavi', rid: new ObjectId(subRid) });
            assert.ok(subTask, `background submit task exists for ${s.pillar}`);
            await app.service.executeTask(subTask);
            const subRead = await httpJson('GET', `${API_BASE}/submissions/${subRid}`);

            const hist = await httpJson('GET', `${API_BASE}/submissions?problemId=${s.problemId}`);

            subjectsResult[s.pillar] = {
                problemId: s.problemId,
                runtimeId: s.runtimeId,
                mode: s.mode,
                run: {
                    admissionStatus: runPost.status,
                    duplicateAdmissionStatus: runDup.status,
                    duplicateSameRecordId: String(runDup.json.recordId || '') === runRid && runRid.length > 0,
                    verdict: runRead.json.verdict,
                    reasonCode: runRead.json.reasonCode || null,
                    lifecycle: runRead.json.lifecycle,
                    stars: runRead.json.stars ?? null,
                },
                submit: {
                    admissionStatus: subPostReal.status,
                    duplicateAdmissionStatus: subDup.status,
                    duplicateSameRecordId: String(subDup.json.recordId || '') === subRid && subRid.length > 0,
                    verdict: subRead.json.verdict,
                    reasonCode: subRead.json.reasonCode || null,
                    lifecycle: subRead.json.lifecycle,
                    stars: subRead.json.stars ?? null,
                },
                historyTotalAfterDuplicatePosts: hist.json.total,
                historyItemsReturned: Array.isArray(hist.json.items) ? hist.json.items.length : -1,
            };
        }

        const postCutAllClean = PILLARS.every((p) => isCleanStatic(postCutHints[p], true));
        const midTurnClean =
            midTurnResp.httpStatus === 200 &&
            midTurnResp.status === 'static_hint' &&
            midTurnResp.origin === 'author_fallback' &&
            midTurnResp.canContinueSubmission === true &&
            midTurnResp.scoreWritePathTouched === false &&
            midTurnResp.providerCalled === false &&
            midTurnResp.canaryOccurrences === 0 &&
            midTurnResp.sChunkIdOccurrences === 0 &&
            midTurnResp.citesRevokedSource === false &&
            midTurnResp.nodeGateOpenAtStart === true &&
            midTurnResp.nodeGateOpenAtEnd === false &&
            stub.stats.callsAfterCut === 0;

        const modelCallsFrozenAfterInFlight =
            statusAfterInFlight.innerModelCalls === statusFinal.innerModelCalls &&
            statusAfterInFlight.httpAttempts === statusFinal.httpAttempts &&
            statusFinal.providerCallsAfterCut === 0 &&
            stub.stats.callsAfterCut === 0;

        const allEightAc =
            Object.values(subjectsResult).every(
                (x) =>
                    x.run.verdict === 'AC' &&
                    x.submit.verdict === 'AC' &&
                    x.run.lifecycle === 'finished' &&
                    x.submit.lifecycle === 'finished' &&
                    x.run.duplicateSameRecordId &&
                    x.submit.duplicateSameRecordId &&
                    x.historyTotalAfterDuplicatePosts === 2,
            );

        const summary = {
            scopeLabel: 'simulated-model + local-HTTP-stub + real-python-orchestrator + real-node-http-run-submit',
            pythonPartA: {
                offlineInterleavingsAllPassed: offline.allInterleavingsPassed,
                modelVersion: offline.modelVersion,
                interleavings: offline.interleavings.map((x) => ({
                    pauseKind: x.pauseKind,
                    warmCacheHadCanaryAndSourceS: x.warmCacheHadCanaryAndSourceS,
                    warmCacheSize: x.warmCacheSize,
                    epochBefore: x.epochBefore,
                    epochAfter: x.epochAfter,
                    tombstoneRecorded: x.tombstoneRecorded,
                    tombstoneCountForS: x.tombstoneCountForS,
                    revokedCacheEntries: x.revokedCacheEntries,
                    providerCut: x.providerCut,
                    drillStatus: x.drillResponse.status,
                    drillOrigin: x.drillResponse.origin,
                    drillCleanStaticFallback: x.drillCleanStaticFallback,
                    postStreamEmissionCount: x.postStreamEmissionCount,
                    leakOccurrencesClientSurfaces: x.leakOccurrencesClientSurfaces,
                    modelCallsAfterCutInDrillTurn: x.modelCallsAfterCutInDrillTurn,
                    providerCallsAfterCutField: x.providerCallsAfterCutField,
                    modelCallsAfterCutAcross4Pillars: x.modelCallsAfterCutAcross4Pillars,
                    gatedAdapterBlockedCalls: x.gatedAdapterBlockedCalls,
                    allFourStaticFallbackClean: x.allFourStaticFallbackClean,
                    freshOrchestratorNoSourceSAllFour: x.freshOrchestratorNoSourceSAllFour,
                    learningFlowModelBaseline: x.learningFlowModelBaseline,
                })),
                testTc100StdlibSuite: testTc100Summary,
            },
            crossRuntimeHttpPartB: {
                nodeCreateAppBuiltinTutorRouteCount: nodeTutorRouteCount,
                tutorHttpWrapperExplicitlyTestOnly: true,
                modelProviderKind: 'local-stub-http-127.0.0.1-port-0-simulated-model',
                modelVersion: 'tutor-model-synthetic-v1',
                preCutAllFourAiHintsViaWrapper: preCutAllAiHint,
                warmCacheHadCanaryAndSourceS: warm.warmCacheHadCanaryAndSourceS,
                warmCacheSize: warm.cacheSize,
                midTurnInFlight: {
                    modelHttpRequestHeldAtRevokeMoment: true,
                    revokeCompletedWhileHeld: stub.stats.maxHeldConcurrent >= 1 && revokeRes.epochAfter === 2,
                    stubReleasedHeldResponseStatus: stub.state.cut ? 503 : 0,
                    stubHeldRequestsReleasedWith503: stub.stats.releasedHeld503,
                    revocationEpochAfter: gateAfterRevoke.revocationEpoch,
                    journalEventCount: gateAfterRevoke.journalEventCount,
                    nodeGateObservedRevocation: gateAfterRevoke.revoked && gateAfterRevoke.providerCut,
                    midTurnTutorResponseCleanStatic: midTurnClean,
                    providerCallsAfterCutField: statusFinal.providerCallsAfterCut,
                    modelCallsFrozenAfterCut: modelCallsFrozenAfterInFlight,
                    stubNewCallsArrivingAfterCut: stub.stats.callsAfterCut,
                    postCutTutorHintsCleanAllFour: postCutAllClean,
                    postCutTutorByPillar: Object.fromEntries(
                        PILLARS.map((p) => [
                            p,
                            {
                                status: postCutHints[p].status,
                                origin: postCutHints[p].origin,
                                canContinueSubmission: postCutHints[p].canContinueSubmission,
                                scoreWritePathTouched: postCutHints[p].scoreWritePathTouched,
                                canaryOccurrences: postCutHints[p].canaryOccurrences,
                                upstreamStubCallsDelta: postCutHints[p].upstreamStubCallsDelta,
                            },
                        ]),
                    ),
                    freshOrchestratorRetrievalCleanAllFour: freshRetrieval.allFourClean && freshRetrieval.pillarsCleanCount === 4,
                },
                judgeExecutors: {
                    algorithm: 'createApp dev-local javascript executor (CODENAVI_DEV_LOCAL=1, unsandboxed local node child)',
                    sql: 'registered node:sqlite in-process dev executor on real createApp queue (native PG/MySQL worker NOT_RUN)',
                    patterns: 'createApp dev-local javascript pattern executor (CODENAVI_DEV_LOCAL=1)',
                    systemDesign: 'createApp real sysdesign_sim in-process simulator',
                },
                subjects: subjectsResult,
                allEightRunSubmitAc: allEightAc,
                realHttpFlowsCompletedCount: Object.values(subjectsResult).reduce(
                    (acc, x) => acc + (x.run.verdict ? 1 : 0) + (x.submit.verdict ? 1 : 0),
                    0,
                ),
            },
            boundaries: {
                simulatedModelOnly: true,
                realLlmProviderNotRun: 'NOT_RUN',
                productionSevenDayObservation: 'NOT_RUN',
                ownerSignOff: 'PENDING_HUMAN',
                springLiveServer: 'NOT_RUN',
                g6Certification: 'NOT_RUN',
                dockerUsed: false,
                nativePostgresSqlWorker: 'NOT_RUN',
                goJudgeSandboxUsed: false,
                externalMongoUsed: false,
                port8888Used: false,
            },
        };

        assert.equal(summary.pythonPartA.offlineInterleavingsAllPassed, true);
        assert.equal(summary.crossRuntimeHttpPartB.midTurnInFlight.midTurnTutorResponseCleanStatic, true);
        assert.equal(summary.crossRuntimeHttpPartB.midTurnInFlight.postCutTutorHintsCleanAllFour, true);
        assert.equal(summary.crossRuntimeHttpPartB.midTurnInFlight.modelCallsFrozenAfterCut, true);
        assert.equal(summary.crossRuntimeHttpPartB.allEightRunSubmitAc, true);

        const doc = {
            schemaVersion: 1,
            evidenceClass: summary.scopeLabel,
            summary,
        };
        const ser = JSON.stringify(doc);
        assert.ok(!/\u1eddI|\u1edfI/.test(ser), 'evidence must not contain forbidden sequence');
        return doc;
    } finally {
        process.env.CODENAVI_DEV_LOCAL = prevDevLocal === undefined ? '' : prevDevLocal;
        if (prevDevLocal === undefined) delete process.env.CODENAVI_DEV_LOCAL;
        await closeHttpServer(tutorServer).catch(() => {});
        if (app) await app.close().catch(() => {});
        await stub.close().catch(() => {});
        if (bridge) await bridge.close().catch(() => {});
        rmSync(tmpDir, { recursive: true, force: true });
    }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const outIdx = process.argv.indexOf('--out');
    const outDir = outIdx >= 0 ? process.argv[outIdx + 1] : ROOT;
    const doc = await runAudit();
    const target = join(outDir, EVIDENCE_REL);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, JSON.stringify(doc, null, 2) + '\n', 'utf8');
    console.log(`TC100_CROSS_EVIDENCE_WRITTEN ${target}`);
}
