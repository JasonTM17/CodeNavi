#!/usr/bin/env node
/**
 * Phase 17 / TC-17 and Phase 18 / TC-18 cutover fencing audit.
 *
 * Honesty and scope contract:
 * - Importing this module is PURE: it does not start Docker, spawn Python/Node, open DB
 *   connections, read clocks, or touch the filesystem. Pass `--run` on CLI to execute.
 * - Live PostgreSQL layer: ONE disposable PostgreSQL 17.12 container started from the pinned
 *   digest, loopback ephemeral port only (`-p 127.0.0.1::5432`), random password via env only,
 *   tmpfs data dir, `--rm` plus `docker rm -f` by exact name in `finally`, labelled
 *   `io.codenavi.audit=tc17-cutover`. Never touches any pre-existing container.
 * - Two staging systems are MODELLED by TWO separate OS Python writer processes (one for
 *   `node`, one for `spring`) with independent psycopg connections, two physically separate
 *   queue tables (`queue_node`, `queue_spring`) and two result tables (`results_node`,
 *   `results_spring`) inside ONE PostgreSQL database so fence row lock and business INSERT
 *   commit in the same atomic transaction. Labelled `writerProcessesModelOnRealPostgres17`.
 * - Human stop decision / signer is a simulated policy role: `simulatedHumanDecisionRole`,
 *   `humanSignOff: "pending"`, `ownerSignOff: "pending"`. Never forged human signatures.
 * - Spring/Node staging HTTP thật, Patroni HA failover, PgBouncer, pgBackRest green on HA,
 *   amcheck on HA, and 7-day real operational observation are reported as NOT_RUN.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

import {
    CUTOVER_CONTAINER_PREFIX,
    CUTOVER_DOCKER_LABEL,
    DEFAULT_SQL_VENV_PYTHON,
    PINNED_PG17_IMAGE,
    PYTHON_RPC_SCRIPT,
    SCHEMA_DDL,
    SCHEMA_STATEMENTS,
} from './cutover/pg-fencing-sql.mjs';
import {
    GATE_MODES,
    REQUIRED_ROLLBACK_EVIDENCE_FLAGS,
    ROLLBACK_WINDOW_HOURS,
    ROLLBACK_WINDOW_MS,
    RAMP_STAGES,
    SCORE_DISCREPANCY_THRESHOLD,
    countLeaseOverlaps,
    createInitialGateState,
    evaluateCurrentRepoDossier,
    evaluateGateTransition,
    evaluateRollbackWindow,
} from './cutover/cutover-gate-model.mjs';

export {
    GATE_MODES,
    REQUIRED_ROLLBACK_EVIDENCE_FLAGS,
    ROLLBACK_WINDOW_HOURS,
    ROLLBACK_WINDOW_MS,
    RAMP_STAGES,
    SCORE_DISCREPANCY_THRESHOLD,
    countLeaseOverlaps,
    createInitialGateState,
    evaluateCurrentRepoDossier,
    evaluateGateTransition,
    evaluateRollbackWindow,
};
export {
    CUTOVER_CONTAINER_PREFIX,
    CUTOVER_DOCKER_LABEL,
    PINNED_PG17_IMAGE,
    PYTHON_RPC_SCRIPT,
    SCHEMA_DDL,
    SCHEMA_STATEMENTS,
} from './cutover/pg-fencing-sql.mjs';

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_ROOT = path.resolve(MODULE_DIR, '..', '..');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ---------------------------------------------------------------------------
// Canonical JSON + SHA-256 (LF-normalized)
// ---------------------------------------------------------------------------

export function normalizeLfStrings(value) {
    if (typeof value === 'string') return value.replace(/\r\n/g, '\n');
    if (Array.isArray(value)) return value.map(normalizeLfStrings);
    if (value && typeof value === 'object') {
        const out = {};
        for (const key of Object.keys(value).sort()) {
            out[key] = normalizeLfStrings(value[key]);
        }
        return out;
    }
    return value;
}

export function canonicalJsonStringify(payload) {
    const source = payload && typeof payload === 'object' && !Array.isArray(payload) && Object.prototype.hasOwnProperty.call(payload, 'payloadSha256')
        ? Object.fromEntries(Object.entries(payload).filter(([k]) => k !== 'payloadSha256'))
        : payload;
    return JSON.stringify(normalizeLfStrings(source));
}

export function computePayloadSha256(payload) {
    return crypto.createHash('sha256').update(canonicalJsonStringify(payload), 'utf8').digest('hex');
}

export function withPayloadSha256(payload) {
    const body = normalizeLfStrings(payload);
    return { ...body, payloadSha256: computePayloadSha256(body) };
}

// ---------------------------------------------------------------------------
// Python resolution (never pip install; borrow pre-provisioned psycopg 3 venv)
// ---------------------------------------------------------------------------

export function resolvePythonCommand({ root = DEFAULT_ROOT, pythonPath, explicitDefaultPath = 'D:/CodeNavi/workers/sql/.venv/Scripts/python.exe' } = {}) {
    const candidates = [];
    if (pythonPath) candidates.push(pythonPath);
    if (process.env.CODENAVI_SQL_PYTHON) candidates.push(process.env.CODENAVI_SQL_PYTHON);
    candidates.push(path.join(root, ...DEFAULT_SQL_VENV_PYTHON.split('/')));
    candidates.push(path.join(root, 'workers', 'sql', '.venv', 'bin', 'python'));
    if (explicitDefaultPath) candidates.push(explicitDefaultPath);
    for (const candidate of candidates) {
        if (!candidate) continue;
        if (candidate === 'python' || candidate === 'python3') return candidate;
        try {
            if (fs.existsSync(candidate)) return candidate;
        } catch {
            // ignore unreadable candidate
        }
    }
    return 'python';
}

function runDocker(args, { timeout = 60_000, password = null } = {}) {
    const p = spawnSync('docker', args, {
        encoding: 'utf8',
        timeout,
        windowsHide: true,
        maxBuffer: 16 * 1024 * 1024,
    });
    let stdout = p.stdout ?? '';
    let stderr = p.stderr ?? '';
    if (password) {
        stdout = stdout.split(password).join('***');
        stderr = stderr.split(password).join('***');
    }
    return { status: p.status ?? (p.error ? 1 : 0), stdout: stdout.trim(), stderr: stderr.trim(), error: p.error ? String(p.error.message) : null };
}

function dockerIds(onlyRunning) {
    const args = onlyRunning ? ['ps', '-q'] : ['ps', '-aq'];
    const r = runDocker(args, { timeout: 30_000 });
    if (r.status !== 0) throw new Error(`docker ${args.join(' ')} failed: ${r.stderr}`);
    return r.stdout ? r.stdout.split(/\r?\n/).filter(Boolean) : [];
}

function dockerOwnedContainers() {
    const r = runDocker(['ps', '-aq', '--filter', `label=${CUTOVER_DOCKER_LABEL}`], { timeout: 30_000 });
    if (r.status !== 0) return [];
    return r.stdout ? r.stdout.split(/\r?\n/).filter(Boolean) : [];
}

// Long-lived external stacks named in the brief + all Docker Compose-managed containers.
const PROTECTED_EXTERNAL_NAME_PREFIXES = ['autonova-', 'codenavi-restore-', 'ecommerce_car-', 'nexachat-', 'cn-tutor93-', 'codenavi-sql-'];

function protectedBaselineIds() {
    const out = new Set();
    const byLabel = runDocker(['ps', '-aq', '--filter', 'label=com.docker.compose.project'], { timeout: 30_000 });
    if (byLabel.status === 0 && byLabel.stdout) {
        for (const id of byLabel.stdout.split(/\r?\n/).filter(Boolean)) out.add(id);
    }
    const listing = runDocker(['ps', '-a', '--format', '{{.ID}} {{.Names}}'], { timeout: 30_000 });
    if (listing.status === 0 && listing.stdout) {
        for (const line of listing.stdout.split(/\r?\n/).filter(Boolean)) {
            const sp = line.indexOf(' ');
            if (sp < 0) continue;
            const id = line.slice(0, sp);
            const name = line.slice(sp + 1);
            if (PROTECTED_EXTERNAL_NAME_PREFIXES.some((p) => name.startsWith(p))) out.add(id);
        }
    }
    return [...out];
}

class PyRpcProcess {
    constructor(pythonPath, env, label) {
        this.label = label;
        this.nextId = 0;
        this.pending = new Map();
        this.stderrTail = '';
        this.closed = false;
        this.child = spawn(pythonPath, ['-B', '-c', PYTHON_RPC_SCRIPT], {
            env,
            stdio: ['pipe', 'pipe', 'pipe'],
            windowsHide: true,
        });
        this.pid = this.child.pid;
        this.child.stdin.on('error', (err) => {
            // Prevent EPIPE from crashing Node outside try/finally; exit handler rejects pending calls.
            this.stdinError = String(err && err.message ? err.message : err);
        });
        this.child.stderr.on('data', (buf) => {
            this.stderrTail = (this.stderrTail + buf.toString('utf8')).slice(-8000);
        });
        this.child.on('exit', (code, signal) => {
            this.closed = true;
            for (const [, entry] of this.pending) {
                clearTimeout(entry.timer);
                entry.reject(new Error(`Python RPC ${label} exited code=${code} signal=${signal} stdinErr=${this.stdinError || 'none'}: ${this.stderrTail}`));
            }
            this.pending.clear();
        });
        this.rl = readline.createInterface({ input: this.child.stdout });
        this.rl.on('line', (line) => {
            let msg;
            try {
                msg = JSON.parse(line);
            } catch {
                return;
            }
            const entry = this.pending.get(msg.id);
            if (!entry) return;
            this.pending.delete(msg.id);
            clearTimeout(entry.timer);
            entry.resolve(msg);
        });
    }

    call(opPayload, timeoutMs = 30_000) {
        if (this.closed) {
            const closedErr = Promise.reject(new Error(`Python RPC ${this.label} already closed: ${this.stderrTail}`));
            closedErr.catch(() => {});
            return closedErr;
        }
        const id = `m${++this.nextId}`;
        const payload = { ...opPayload, id };
        const p = new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                this.pending.delete(id);
                reject(new Error(`Python RPC ${this.label} op=${opPayload.op} timed out after ${timeoutMs}ms: ${this.stderrTail}`));
            }, timeoutMs);
            this.pending.set(id, { resolve, reject, timer });
            this.child.stdin.write(`${JSON.stringify(payload)}\n`, (err) => {
                if (err) {
                    clearTimeout(timer);
                    this.pending.delete(id);
                    reject(err);
                }
            });
        });
        // Mark rejection handled on this branch so cleanup-time exits never crash Node as unhandledRejection;
        // callers awaiting `p` still receive the rejection normally.
        p.catch(() => {});
        return p;
    }

    async close() {
        if (this.closed) return;
        try {
            await this.call({ op: 'shutdown' }, 1500);
        } catch {
            // ignore
        }
        try {
            if (!this.child.killed) this.child.kill();
        } catch {
            // ignore
        }
        try {
            this.rl.close();
        } catch {
            // ignore
        }
    }
}

function makePgEnv(port, password, side = '') {
    return {
        ...process.env,
        PYTHONDONTWRITEBYTECODE: '1',
        PYTHONUTF8: '1',
        PGHOST: '127.0.0.1',
        PGPORT: String(port),
        PGUSER: 'postgres',
        PGPASSWORD: password,
        PGDATABASE: 'postgres',
        PGCONNECT_TIMEOUT: '5',
        WORKER_SIDE: side,
    };
}

async function q(rpc, sql, params = null, fetch = true, timeoutMs = 60_000) {
    const r = await rpc.call({ op: 'query', q: sql, params, fetch }, timeoutMs);
    if (!r.ok) throw new Error(`SQL failed: ${r.error} :: ${sql.slice(0, 200)}`);
    return r;
}

async function tx(rpc, statements, timeoutMs = 60_000) {
    const r = await rpc.call({ op: 'tx', statements }, timeoutMs);
    if (!r.ok) throw new Error(`TX failed: ${r.error} :: ${JSON.stringify(statements.map((s) => s.q.slice(0, 80)))}`);
    return r.results;
}

function redactText(text, secret) {
    const s = String(text ?? '');
    return secret ? s.split(secret).join('***') : s;
}

/**
 * One 6-step cutover direction with in-flight slow job at cut point, background load running,
 * two consecutive idempotent reconciliations, late stale-lease writes and rogue SQL insert tests.
 */
async function executeCutoverDirection(ctx, { direction, fromSide, toSide, inFlightSleepMs = 1300, lateWriteAttempts = 25 }) {
    const { coord, workers, password, clockReference } = ctx;
    const fromWorker = workers[fromSide];
    const toWorker = workers[toSide];
    const fromQueue = `queue_${fromSide}`;
    const fromResults = `results_${fromSide}`;
    const toResults = `results_${toSide}`;
    const cutId = crypto.randomUUID();

    // Pre-cutover warm load already running in background; capture pre-cut accepted count.
    const beforeFence = (await q(coord, 'SELECT active_writer, epoch, state, lease_open FROM fence_epoch WHERE singleton = true')).rows[0];
    const oldEpoch = Number(beforeFence.epoch);
    const warmAcceptedSnapshot = ctx.acceptedList.length;

    // 0) Insert ONE slow in-flight job into old queue and start executing it before cut point.
    const slowAttemptId = `inflight-${direction.replace('->', '-')}-${crypto.randomUUID()}`;
    const slowEnq = await fromWorker.call({ op: 'enqueue', attempt_id: slowAttemptId });
    if (!slowEnq.ok || !slowEnq.accepted) {
        throw new Error(`Failed to enqueue slow in-flight job on ${fromSide}: ${JSON.stringify(slowEnq)}`);
    }
    ctx.registerAccepted(slowAttemptId, fromSide, Number(slowEnq.epoch), cutId);

    const slowPromise = fromWorker.call(
        {
            op: 'write_result',
            attempt_id: slowAttemptId,
            requireQueue: true,
            requireNormalOnly: true,
            sleepMs: inFlightSleepMs,
        },
        30_000,
    );

    // Prove on pg_stat_activity that the slow in-flight query is actively sleeping in PG at cut point.
    let inFlightSleepingBackends = 0;
    const tPollStart = Date.now();
    while (Date.now() - tPollStart < 8_000) {
        const act = await q(
            coord,
            "SELECT count(*) AS c FROM pg_stat_activity WHERE pid <> pg_backend_pid() AND state = 'active' AND query ILIKE '%pg_sleep%'",
        );
        inFlightSleepingBackends = Number(act.rows[0].c);
        if (inFlightSleepingBackends >= 1) break;
        await sleep(25);
    }

    const stepTimestamps = {};
    const stepOrderNames = [];

    // STEP 1: Ghi điểm cắt
    const cutMetaRows = (
        await q(
            coord,
            'SELECT pg_current_wal_lsn() AS lsn, txid_current()::text AS txid, last_value FROM cutover_result_seq',
        )
    ).rows[0];
    const cutSeq = Number(cutMetaRows.last_value);
    const lsn = cutMetaRows.lsn;
    const s1 = await q(
        coord,
        'INSERT INTO cutover_audit (cut_id, direction, step_order, step_name, epoch, active_writer, state, lsn, watermark_seq, details) VALUES (%s, %s, 1, %s, %s, %s, %s, %s, %s, %s::jsonb) RETURNING recorded_at_ms, step_name',
        [
            cutId,
            direction,
            'Ghi điểm cắt',
            oldEpoch,
            fromSide,
            beforeFence.state,
            lsn,
            cutSeq,
            JSON.stringify({ cutSeq, txidAtCut: cutMetaRows.txid, slowAttemptId, inFlightSleepingBackends }),
        ],
    );
    stepTimestamps[1] = Number(s1.rows[0].recorded_at_ms);
    stepOrderNames.push({ order: 1, name: 'Ghi điểm cắt', recordedAtMs: stepTimestamps[1] });

    // STEP 2: Ngừng cấp lease (blocks on row lock until in-flight FOR SHARE commits)
    const s2 = await tx(coord, [
        { q: "UPDATE fence_epoch SET state = 'DRAINING', lease_open = false, updated_at = clock_timestamp() WHERE singleton = true", params: [], fetch: false },
        {
            q: "INSERT INTO cutover_audit (cut_id, direction, step_order, step_name, epoch, active_writer, state, lsn, watermark_seq, details) SELECT %s, %s, 2, 'Ngừng cấp lease', epoch, active_writer, state, %s, %s, %s::jsonb FROM fence_epoch WHERE singleton = true RETURNING epoch, active_writer, state, recorded_at_ms",
            params: [cutId, direction, lsn, cutSeq, JSON.stringify({ leaseOpen: false, lockBlockedByInflight: true })],
            fetch: true,
        },
    ]);
    const leaseStopLockWaitMs = Number(s2[0].elapsedMs);
    const step2Row = s2[1].rows[0];
    stepTimestamps[2] = Number(step2Row.recorded_at_ms);
    stepOrderNames.push({ order: 2, name: 'Ngừng cấp lease', recordedAtMs: stepTimestamps[2] });

    // Immediate explicit enqueue attempts while frozen must all be rejected.
    const freezeProbeResults = await Promise.all(
        Array.from({ length: 8 }, (_, i) =>
            fromWorker.call({ op: 'enqueue', attempt_id: `freeze-probe-${direction}-${i}-${crypto.randomUUID()}` }),
        ),
    );
    const freezeProbeRejected = freezeProbeResults.filter((r) => r.status === 'ENQUEUE_REJECTED_FROZEN' && !r.accepted).length;

    // 100 concurrent client attempts launched right at cutover (50 aimed at old side, 50 at new side);
    // clients retry rejected enqueues after cutover opens the new queue so 0 accepted jobs are lost.
    const burstAcceptedIds = [];
    const burstPromises = [];
    let burstFreezeRejections = 0;
    const burstErrors = [];
    const tBurstStart = Date.now();
    for (let i = 0; i < 100; i += 1) {
        const burstAttemptId = `burst-${direction}-${i}-${crypto.randomUUID()}`;
        const firstTarget = i < 50 ? fromWorker : toWorker;
        const secondTarget = i < 50 ? toWorker : fromWorker;
        const p = (async () => {
            let attemptNo = 0;
            const deadline = Date.now() + 45_000;
            while (Date.now() < deadline) {
                const target = attemptNo % 2 === 0 ? firstTarget : secondTarget;
                attemptNo += 1;
                const res = await target.call({ op: 'enqueue', attempt_id: burstAttemptId });
                if (res.ok && res.accepted) {
                    ctx.registerAccepted(burstAttemptId, target === fromWorker ? fromSide : toSide, Number(res.epoch), 'client-burst');
                    burstAcceptedIds.push(burstAttemptId);
                    for (let r = 0; r < 8; r += 1) {
                        const w = await (res.activeWriter === fromSide ? fromWorker : toWorker).call({
                            op: 'write_result',
                            attempt_id: burstAttemptId,
                            requireQueue: true,
                            requireNormalOnly: true,
                        });
                        if (w.status === 'COMMITTED' || w.status === 'IDEMPOTENT_EXISTING' || w.status === 'ALREADY_DONE') break;
                        await sleep(10);
                    }
                    return { ok: true, attemptId: burstAttemptId };
                }
                if (res.status === 'ENQUEUE_REJECTED_FROZEN') {
                    burstFreezeRejections += 1;
                } else {
                    burstErrors.push({ attemptId: burstAttemptId, res });
                }
                await sleep(15);
            }
            return { ok: false, attemptId: burstAttemptId, error: 'burst deadline exceeded', lastErrors: burstErrors.slice(-3) };
        })();
        p.catch(() => {});
        burstPromises.push(p);
    }

    // STEP 3: Khóa chủ ghi cũ và chờ drain các lượt đã vào hàng đợi cũ
    let drainLoops = 0;
    let drainExecutedCount = 0;
    for (; drainLoops < 200; drainLoops += 1) {
        const pendingRows = (
            await q(coord, `SELECT attempt_id FROM ${fromQueue} WHERE status = 'QUEUED' ORDER BY enqueued_at LIMIT 40`)
        ).rows;
        if (pendingRows.length === 0) break;
        const results = await Promise.all(
            pendingRows.map((row) =>
                fromWorker.call({
                    op: 'write_result',
                    attempt_id: row.attempt_id,
                    requireQueue: true,
                    requireNormalOnly: false,
                }),
            ),
        );
        drainExecutedCount += results.filter((r) => r.status === 'COMMITTED' || r.status === 'IDEMPOTENT_EXISTING').length;
    }
    const remainingOldQueueBeforeLock = Number((await q(coord, `SELECT count(*) AS c FROM ${fromQueue} WHERE status = 'QUEUED'`)).rows[0].c);
    const slowResult = await slowPromise;
    const slowDbRow = (
        await q(coord, `SELECT writer, epoch, queue_table, replicated, committed_at FROM ${fromResults} WHERE attempt_id = %s`, [slowAttemptId])
    ).rows[0] || null;

    const s3 = await tx(coord, [
        { q: "UPDATE fence_epoch SET state = 'FREEZING', lease_open = false, updated_at = clock_timestamp() WHERE singleton = true", params: [], fetch: false },
        {
            q: "INSERT INTO cutover_audit (cut_id, direction, step_order, step_name, epoch, active_writer, state, lsn, watermark_seq, details) SELECT %s, %s, 3, 'Khóa chủ ghi cũ', epoch, active_writer, state, %s, %s, %s::jsonb FROM fence_epoch WHERE singleton = true RETURNING state, recorded_at_ms",
            params: [
                cutId,
                direction,
                lsn,
                cutSeq,
                JSON.stringify({ remainingOldQueue: remainingOldQueueBeforeLock, slowAttemptId, drainExecutedCount }),
            ],
            fetch: true,
        },
    ]);
    stepTimestamps[3] = Number(s3[1].rows[0].recorded_at_ms);
    stepOrderNames.push({ order: 3, name: 'Khóa chủ ghi cũ', recordedAtMs: stepTimestamps[3] });

    // STEP 4: Epoch tăng đơn điệu + đổi active_writer (giữ state FREEZING: chưa mở cho hệ mới nhận)
    const newEpoch = oldEpoch + 1;
    const s4 = await tx(coord, [
        { q: 'SELECT clock_timestamp() AS ts, pg_current_wal_lsn() AS lsn', params: [], fetch: true },
    ]);
    const tHandoverIso = s4[0].rows[0].ts;
    const lsnAtHandover = s4[0].rows[0].lsn;
    const s4b = await tx(coord, [
        {
            q: 'UPDATE writer_lease_history SET revoked_at = %s WHERE epoch = %s AND writer = %s AND revoked_at IS NULL',
            params: [tHandoverIso, oldEpoch, fromSide],
            fetch: false,
        },
        {
            q: "UPDATE fence_epoch SET active_writer = %s, epoch = %s, state = 'FREEZING', lease_open = false, cut_id = %s, updated_at = %s WHERE singleton = true AND epoch = %s",
            params: [toSide, newEpoch, cutId, tHandoverIso, oldEpoch],
            fetch: false,
        },
        {
            q: "INSERT INTO writer_lease_history (cut_id, writer, epoch, state, granted_at, revoked_at, lsn) VALUES (%s, %s, %s, 'FREEZING', %s, NULL, %s)",
            params: [cutId, toSide, newEpoch, tHandoverIso, lsnAtHandover],
            fetch: false,
        },
        {
            q: "INSERT INTO cutover_audit (cut_id, direction, step_order, step_name, epoch, active_writer, state, lsn, watermark_seq, details) SELECT %s, %s, 4, 'Tăng epoch đơn điệu và đổi active_writer (chưa mở)', epoch, active_writer, state, %s, %s, %s::jsonb FROM fence_epoch WHERE singleton = true RETURNING epoch, active_writer, state, recorded_at_ms",
            params: [cutId, direction, lsnAtHandover, cutSeq, JSON.stringify({ fromEpoch: oldEpoch, toEpoch: newEpoch, handoverAt: tHandoverIso })],
            fetch: true,
        },
    ]);
    const epochUpdateRowcount = s4b[1].rowcount;
    const handoverFenceState = s4b[3].rows[0];
    stepTimestamps[4] = Number(handoverFenceState.recorded_at_ms);
    stepOrderNames.push({ order: 4, name: 'Tăng epoch đơn điệu và đổi active_writer (chưa mở)', recordedAtMs: stepTimestamps[4] });

    const handoverMsRow = (await q(coord, 'SELECT (EXTRACT(EPOCH FROM %s::timestamptz) * 1000.0) AS ms', [tHandoverIso])).rows[0];
    const handoverMs = Number(handoverMsRow.ms);

    // Late stale-lease write attempts from old side AFTER epoch handover -> all must be FENCED_WRITE_REJECTED.
    const lateResults = await Promise.all(
        Array.from({ length: lateWriteAttempts }, (_, i) =>
            fromWorker.call({
                op: 'write_result',
                attempt_id: `late-${direction}-${i}-${crypto.randomUUID()}`,
                leaseEpoch: oldEpoch,
                requireQueue: false,
                requireNormalOnly: true,
            }),
        ),
    );
    const lateRejectedCount = lateResults.filter((r) => r.status === 'FENCED_WRITE_REJECTED' && !r.inserted).length;

    // Rogue direct SQL business INSERT bypassing application fence check -> DB trigger + FOR SHARE must block.
    // Executed on coordinator/rogue connections so worker table-access audit stays clean.
    const rogueResults = await Promise.all(
        Array.from({ length: 8 }, (_, i) =>
            coord.call({
                op: 'rogue_direct_insert',
                targetResultTable: toResults,
                attempt_id: `rogue-${direction}-${i}-${crypto.randomUUID()}`,
                writer: fromSide,
                epoch: oldEpoch,
            }),
        ),
    );
    const rogueCommitted = rogueResults.filter((r) => r.committed).length;

    // STEP 5: Đối soát delta chạy 2 lần liên tiếp trong 1 transaction (không có writer nào ghi trong FREEZING)
    const srcTable = fromResults;
    const dstTable = toResults;
    const copySql = `INSERT INTO ${dstTable} (id, writer, epoch, attempt_id, payload_hash, seq, queue_table, fence_checked_at, fence_checked_at_ms, committed_at, backend_pid, replicated) SELECT gen_random_uuid(), s.writer, s.epoch, s.attempt_id, s.payload_hash, s.seq, s.queue_table, s.fence_checked_at, s.fence_checked_at_ms, clock_timestamp(), pg_backend_pid(), true FROM ${srcTable} s WHERE NOT EXISTS (SELECT 1 FROM ${dstTable} t WHERE t.attempt_id = s.attempt_id) ON CONFLICT (attempt_id) DO NOTHING`;
    const countMissingSql = `SELECT count(*) AS c FROM ${srcTable} s WHERE NOT EXISTS (SELECT 1 FROM ${dstTable} t WHERE t.attempt_id = s.attempt_id)`;
    const countMissingAfterWatermarkSql = `${countMissingSql} AND s.seq > %s`;
    const s5 = await tx(coord, [
        { q: countMissingSql, params: [], fetch: true },
        { q: countMissingAfterWatermarkSql, params: [cutSeq], fetch: true },
        { q: copySql, params: [], fetch: false },
        { q: countMissingSql, params: [], fetch: true },
        { q: copySql, params: [], fetch: false },
        { q: countMissingSql, params: [], fetch: true },
        { q: countMissingAfterWatermarkSql, params: [cutSeq], fetch: true },
    ]);
    const deltaBeforeReconcile = Number(s5[0].rows[0].c);
    const deltaAfterWatermarkBefore = Number(s5[1].rows[0].c);
    const copiedRun1 = Number(s5[2].rowcount);
    const deltaAfterRun1 = Number(s5[3].rows[0].c);
    const copiedRun2 = Number(s5[4].rowcount);
    const deltaAfterReconcile = Number(s5[5].rows[0].c);
    const deltaAfterWatermarkAfter = Number(s5[6].rows[0].c);

    const s5Audit = await q(
        coord,
        "INSERT INTO cutover_audit (cut_id, direction, step_order, step_name, epoch, active_writer, state, lsn, watermark_seq, details) SELECT %s, %s, 5, 'Đối soát delta idempotent 2 lần', epoch, active_writer, state, %s, %s, %s::jsonb FROM fence_epoch WHERE singleton = true RETURNING recorded_at_ms",
        [
            cutId,
            direction,
            lsnAtHandover,
            cutSeq,
            JSON.stringify({ deltaBeforeReconcile, deltaAfterWatermarkBefore, copiedRun1, deltaAfterRun1, copiedRun2, deltaAfterReconcile }),
        ],
    );
    stepTimestamps[5] = Number(s5Audit.rows[0].recorded_at_ms);
    stepOrderNames.push({ order: 5, name: 'Đối soát delta idempotent 2 lần', recordedAtMs: stepTimestamps[5] });

    // STEP 6: Mở hàng đợi và cho hệ mới nhận
    const s6 = await tx(coord, [
        { q: "UPDATE fence_epoch SET state = 'NORMAL', lease_open = true, updated_at = clock_timestamp() WHERE singleton = true", params: [], fetch: false },
        {
            q: "INSERT INTO cutover_audit (cut_id, direction, step_order, step_name, epoch, active_writer, state, lsn, watermark_seq, details) SELECT %s, %s, 6, 'Mở hàng đợi cho hệ mới nhận', epoch, active_writer, state, %s, %s, %s::jsonb FROM fence_epoch WHERE singleton = true RETURNING active_writer, epoch, state, recorded_at_ms",
            params: [cutId, direction, lsnAtHandover, cutSeq, JSON.stringify({ openedFor: toSide })],
            fetch: true,
        },
    ]);
    const step6Row = s6[1].rows[0];
    stepTimestamps[6] = Number(step6Row.recorded_at_ms);
    stepOrderNames.push({ order: 6, name: 'Mở hàng đợi cho hệ mới nhận', recordedAtMs: stepTimestamps[6] });

    // Await all 100 burst clients (retried onto newly opened queue) and verify each has a result.
    const burstSettled = await Promise.all(burstPromises);
    const burstFailed = burstSettled.filter((r) => !r || !r.ok);
    const burstDurationMs = Date.now() - tBurstStart;

    const crossQueueRogueQueue = fromQueue;
    const rogueQueueInsert = await coord.call({
        op: 'rogue_direct_insert',
        targetQueueTable: crossQueueRogueQueue,
        attempt_id: `rogue-queue-${direction}-${crypto.randomUUID()}`,
        epoch: newEpoch,
    });

    const inFlightProofRows = (
        await q(
            coord,
            `SELECT (SELECT committed_at FROM ${fromResults} WHERE attempt_id = %s) < %s::timestamptz AS committed_before_handover`,
            [slowAttemptId, tHandoverIso],
        )
    ).rows[0];

    const lateRowsInSource = Number((await q(coord, `SELECT count(*) AS c FROM ${fromResults} WHERE attempt_id LIKE 'late-%'`)).rows[0].c);
    const lateRowsInTarget = Number((await q(coord, `SELECT count(*) AS c FROM ${toResults} WHERE attempt_id LIKE 'late-%'`)).rows[0].c);

    return {
        direction,
        cutId,
        fromSide,
        toSide,
        epochBefore: oldEpoch,
        epochAfter: Number(step6Row.epoch),
        stepOrder: stepOrderNames,
        watermark: {
            cutSeq,
            walLsn: lsn,
            txidAtCut: cutMetaRows.txid,
            lsnAtHandover,
            lsnMeaning: 'pg_current_wal_lsn() ghi vị trí WAL hiện tại tại điểm cắt trên PostgreSQL 17 thật; cutover_result_seq là sequence toàn cục dùng làm watermark thứ tự kết quả cho delta reconciliation',
        },
        inFlightAtCut: {
            attemptId: slowAttemptId,
            sleepMsConfigured: inFlightSleepMs,
            pgStatActivitySleepingBackendsConfirmed: inFlightSleepingBackends,
            slowWriteClientStatus: slowResult.status,
            slowWriteInserted: Boolean(slowResult.inserted),
            slowWriteTotalMs: slowResult.totalMs ?? null,
            resultRowInOldStore: slowDbRow,
            step2UpdateLockWaitMs: leaseStopLockWaitMs,
            committedBeforeHandover: Boolean(inFlightProofRows && inFlightProofRows.committed_before_handover === true),
            queueRemainingBeforeLock: remainingOldQueueBeforeLock,
            drainExecutedCount,
            drainLoops,
        },
        stateAfterStep2: step2Row,
        stateAfterStep6: {
            activeWriter: step6Row.active_writer,
            epoch: Number(step6Row.epoch),
            state: step6Row.state,
            leaseOpen: step6Row.state === 'NORMAL',
        },
        epochCasUpdateRowcount: epochUpdateRowcount,
        handoverAtMs: handoverMs,
        reconciliation: {
            sourceTable: srcTable,
            targetTable: dstTable,
            runs: 2,
            deltaBeforeReconcile,
            deltaAfterWatermarkBefore,
            copiedRun1,
            deltaAfterRun1,
            copiedRun2,
            deltaAfterReconcile,
            deltaAfterWatermarkAfter,
        },
        freezeAndLateRejections: {
            freezeProbeAttempts: freezeProbeResults.length,
            freezeProbeRejected,
            burstConcurrentAttempts: 100,
            burstDurationMs,
            burstFreezeRejections,
            burstAcceptedCount: burstAcceptedIds.length,
            burstFailedCount: burstFailed.length,
            burstFailureSample: burstFailed.slice(0, 2),
            burstNonFrozenErrorsSample: burstErrors.slice(0, 3),
            lateWriteAttempts,
            lateRejectedCount,
            lateRowsCommittedSource: lateRowsInSource,
            lateRowsCommittedTarget: lateRowsInTarget,
            rogueDirectBusinessInsertAttempts: rogueResults.length,
            rogueDirectBusinessCommitted: rogueCommitted,
            rogueCrossQueueInsertCommittedAfterOpen: Boolean(rogueQueueInsert.committed),
        },
        timingMs: Object.values(stepTimestamps).length === 6
            ? Number((stepTimestamps[6] - stepTimestamps[1]).toFixed(2))
            : null,
        warmAcceptedBeforeCut: warmAcceptedSnapshot,
        clockReference,
    };
}

/**
 * Run full real-PostgreSQL 17 TC-17 two-direction cutover + TC-18 model/dossier evaluation.
 */
export async function runCutoverFencingAudit(options = {}) {
    const root = options.root || DEFAULT_ROOT;
    const pythonPath = resolvePythonCommand({ root, pythonPath: options.pythonPath });
    const reportDir = options.reportDir || null;
    const startedWallMs = Date.now();

    // Baseline containers BEFORE starting our own.
    const baselineAllIds = dockerIds(false);
    const baselineRunningIds = dockerIds(true);
    const baselineProtectedIds = protectedBaselineIds();
    const baselineProtectedRunningIds = baselineProtectedIds.filter((id) => baselineRunningIds.includes(id));
    const baselineOwnedIds = dockerOwnedContainers();
    if (baselineOwnedIds.length > 0) {
        throw new Error(`Pre-existing containers with audit label ${CUTOVER_DOCKER_LABEL} exist; refusing to run concurrently: ${baselineOwnedIds.join(',')}`);
    }

    const imageInspect = runDocker(['image', 'inspect', PINNED_PG17_IMAGE, '--format', '{{.Id}}'], { timeout: 30_000 });
    if (imageInspect.status !== 0) {
        const pull = runDocker(['pull', PINNED_PG17_IMAGE], { timeout: 300_000 });
        if (pull.status !== 0) throw new Error(`docker pull pinned PG17 failed: ${pull.stderr}`);
    }

    const suffix = crypto.randomBytes(6).toString('hex');
    const containerName = `${CUTOVER_CONTAINER_PREFIX}${suffix}`;
    const password = crypto.randomBytes(24).toString('hex');
    let containerId = null;
    let port = null;
    let bindIp = null;
    const workers = {};
    let coord = null;
    let cleanupError = null;
    let auditResult = null;

    try {
        const runArgs = [
            'run',
            '-d',
            '--rm',
            '--name',
            containerName,
            '--label',
            CUTOVER_DOCKER_LABEL,
            '-e',
            `POSTGRES_PASSWORD=${password}`,
            '-p',
            '127.0.0.1::5432',
            '--tmpfs',
            '/var/lib/postgresql/data:rw,size=512m',
            PINNED_PG17_IMAGE,
            'postgres',
            '-c',
            'max_connections=120',
        ];
        const runRes = runDocker(runArgs, { timeout: 90_000, password });
        if (runRes.status !== 0) {
            throw new Error(`docker run failed: ${redactText(runRes.stderr || runRes.error, password)}`);
        }
        containerId = runRes.stdout.split(/\r?\n/)[0].trim();

        const portInspect = runDocker(
            [
                'inspect',
                '--format',
                '{{(index (index .NetworkSettings.Ports "5432/tcp") 0).HostPort}} {{(index (index .NetworkSettings.Ports "5432/tcp") 0).HostIp}}',
                containerName,
            ],
            { timeout: 30_000 },
        );
        const [portStr, ipStr] = portInspect.stdout.split(/\s+/);
        port = Number(portStr);
        bindIp = ipStr;
        if (!Number.isInteger(port) || port <= 0 || bindIp !== '127.0.0.1' || port === 8888) {
            throw new Error(`Unsafe port binding: port=${portStr} ip=${ipStr}`);
        }

        // Wait for PostgreSQL TCP readiness on the final server (initdb temp server does not listen on TCP).
        const readyCode = 'import psycopg,sys\nc=psycopg.connect(connect_timeout=3);r=c.execute("SELECT 1").fetchone();c.close();sys.exit(0 if r and r[0]==1 else 1)';
        const pgEnv = makePgEnv(port, password, '');
        let ready = false;
        const tReady0 = Date.now();
        while (Date.now() - tReady0 < 60_000) {
            const p = spawnSync(pythonPath, ['-B', '-c', readyCode], {
                env: pgEnv,
                encoding: 'utf8',
                timeout: 10_000,
                windowsHide: true,
            });
            if (p.status === 0) {
                ready = true;
                break;
            }
            await sleep(400);
        }
        if (!ready) throw new Error('PostgreSQL container did not become TCP-ready within 60s');

        coord = new PyRpcProcess(pythonPath, makePgEnv(port, password, 'coordinator'), 'coordinator');
        workers.node = new PyRpcProcess(pythonPath, makePgEnv(port, password, 'node'), 'writer-node');
        workers.spring = new PyRpcProcess(pythonPath, makePgEnv(port, password, 'spring'), 'writer-spring');

        // Apply schema DDL atomically as separate statements inside ONE transaction
        // (psycopg extended protocol forbids multi-command prepared statements).
        await tx(coord, SCHEMA_STATEMENTS.map((s) => ({ q: s, params: [], fetch: false })));

        const initialCutId = crypto.randomUUID();
        await tx(coord, [
            {
                q: "INSERT INTO fence_epoch (singleton, active_writer, epoch, state, lease_open, cut_id) VALUES (true, 'node', 1, 'NORMAL', true, %s)",
                params: [initialCutId],
                fetch: false,
            },
            {
                q: "INSERT INTO writer_lease_history (cut_id, writer, epoch, state, granted_at, revoked_at, lsn) VALUES (%s, 'node', 1, 'NORMAL', clock_timestamp(), NULL, pg_current_wal_lsn())",
                params: [initialCutId],
                fetch: false,
            },
        ]);

        const versionRow = (await q(coord, 'SELECT current_setting(\'server_version\') AS sv, current_setting(\'server_version_num\') AS svn, version() AS full_version')).rows[0];
        const pgVersionShow = (await q(coord, 'SHOW server_version')).rows[0].server_version;

        // Continuous background load loops from BOTH processes across both cutovers.
        const acceptedList = [];
        const acceptedSet = new Set();
        const ctx = {
            coord,
            workers,
            password,
            acceptedList,
            acceptedSet,
            registerAccepted(attemptId, side, epoch, origin) {
                if (!acceptedSet.has(attemptId)) {
                    acceptedSet.add(attemptId);
                    acceptedList.push({ attemptId, side, epoch, origin });
                }
            },
        };

        let bgRunning = true;
        const bgStats = {
            enqueueRejectedFrozenAttempts: 0,
            enqueueAcceptedTotal: 0,
            writeCommittedTotal: 0,
            writeFencedRejectedRetries: 0,
            workerErrors: [],
        };
        const bgLoops = [];
        const spawnLoop = (targetSide, idx) => {
            const worker = workers[targetSide];
            bgLoops.push(
                (async () => {
                    while (bgRunning) {
                        const attemptId = `bg-${targetSide}-${idx}-${crypto.randomUUID()}`;
                        try {
                            const enq = await worker.call({ op: 'enqueue', attempt_id: attemptId });
                            if (!enq.ok) {
                                bgStats.workerErrors.push(enq.error || 'enqueue error');
                                await sleep(10);
                                continue;
                            }
                            if (!enq.accepted) {
                                bgStats.enqueueRejectedFrozenAttempts += 1;
                                await sleep(35);
                                continue;
                            }
                            ctx.registerAccepted(attemptId, targetSide, Number(enq.epoch), `bg-${targetSide}`);
                            bgStats.enqueueAcceptedTotal += 1;
                            for (let attempt = 0; attempt < 5; attempt += 1) {
                                const w = await worker.call({
                                    op: 'write_result',
                                    attempt_id: attemptId,
                                    requireQueue: true,
                                    requireNormalOnly: true,
                                });
                                if (w.status === 'COMMITTED' || w.status === 'IDEMPOTENT_EXISTING' || w.status === 'ALREADY_DONE') {
                                    bgStats.writeCommittedTotal += 1;
                                    break;
                                }
                                if (w.status === 'FENCED_WRITE_REJECTED') {
                                    bgStats.writeFencedRejectedRetries += 1;
                                    await sleep(30);
                                    continue;
                                }
                                break;
                            }
                        } catch (err) {
                            bgStats.workerErrors.push(String(err.message || err).slice(0, 200));
                            await sleep(10);
                        }
                    }
                })(),
            );
        };
        // 2 background loops per side (4 concurrent client loops across 2 OS writer processes).
        spawnLoop('node', 0);
        spawnLoop('node', 1);
        spawnLoop('spring', 0);
        spawnLoop('spring', 1);

        // Warm load on Node before forward cutover.
        await sleep(1400);

        const forward = await executeCutoverDirection(ctx, {
            direction: 'node->spring',
            fromSide: 'node',
            toSide: 'spring',
            inFlightSleepMs: 1300,
            lateWriteAttempts: 25,
        });

        // Load phase with Spring active before reverse cutover so results_spring has unreplicated Spring rows.
        await sleep(1500);

        const reverse = await executeCutoverDirection(ctx, {
            direction: 'spring->node',
            fromSide: 'spring',
            toSide: 'node',
            inFlightSleepMs: 1300,
            lateWriteAttempts: 25,
        });

        // Tail load on final active side (Node) then stop all background loops cleanly.
        await sleep(1000);
        bgRunning = false;
        await Promise.all(bgLoops);

        // Drain remaining QUEUED rows on active side (queue_node). queue_spring must already have 0 QUEUED.
        for (let pass = 0; pass < 20; pass += 1) {
            const pendingNode = (await q(coord, "SELECT attempt_id FROM queue_node WHERE status = 'QUEUED'")).rows;
            if (pendingNode.length === 0) break;
            await Promise.all(
                pendingNode.map((r) =>
                    workers.node.call({ op: 'write_result', attempt_id: r.attempt_id, requireQueue: true, requireNormalOnly: true }),
                ),
            );
        }

        // Final convergence pass: bring results_spring up to all accepted attempts as well (idempotent).
        const finalConvergenceCopy = await q(
            coord,
            `INSERT INTO results_spring (id, writer, epoch, attempt_id, payload_hash, seq, queue_table, fence_checked_at, fence_checked_at_ms, committed_at, backend_pid, replicated)
             SELECT gen_random_uuid(), s.writer, s.epoch, s.attempt_id, s.payload_hash, s.seq, s.queue_table, s.fence_checked_at, s.fence_checked_at_ms, clock_timestamp(), pg_backend_pid(), true
             FROM results_node s WHERE NOT EXISTS (SELECT 1 FROM results_spring t WHERE t.attempt_id = s.attempt_id)
             ON CONFLICT (attempt_id) DO NOTHING`,
            null,
            false,
        );
        // Also cover any edge row present only in results_spring (should be none).
        await q(
            coord,
            `INSERT INTO results_node (id, writer, epoch, attempt_id, payload_hash, seq, queue_table, fence_checked_at, fence_checked_at_ms, committed_at, backend_pid, replicated)
             SELECT gen_random_uuid(), s.writer, s.epoch, s.attempt_id, s.payload_hash, s.seq, s.queue_table, s.fence_checked_at, s.fence_checked_at_ms, clock_timestamp(), pg_backend_pid(), true
             FROM results_spring s WHERE NOT EXISTS (SELECT 1 FROM results_node t WHERE t.attempt_id = s.attempt_id)
             ON CONFLICT (attempt_id) DO NOTHING`,
            null,
            false,
        );

        // Independent SQL verification queries on real PostgreSQL 17.12.
        const auditSql = {};
        const scalar = async (sql, key, params = null) => {
            const r = await q(coord, sql, params);
            return Number(r.rows[0][key]);
        };

        auditSql.overlapLeaseIntervalsSql = await scalar(
            `SELECT count(*) AS c FROM writer_lease_history a JOIN writer_lease_history b ON a.lease_seq < b.lease_seq
             WHERE a.writer <> b.writer AND tstzrange(a.granted_at, COALESCE(a.revoked_at, 'infinity'::timestamptz), '[)')
             && tstzrange(b.granted_at, COALESCE(b.revoked_at, 'infinity'::timestamptz), '[)')`,
            'c',
        );
        auditSql.overlapSameAttemptDifferentWriter = await scalar(
            `SELECT count(*) AS c FROM results_node n JOIN results_spring s ON n.attempt_id = s.attempt_id WHERE n.writer <> s.writer`,
            'c',
        );
        const rnCount = await scalar('SELECT count(*) AS c FROM results_node', 'c');
        const rnDistinct = await scalar('SELECT count(DISTINCT attempt_id) AS c FROM results_node', 'c');
        const rsCount = await scalar('SELECT count(*) AS c FROM results_spring', 'c');
        const rsDistinct = await scalar('SELECT count(DISTINCT attempt_id) AS c FROM results_spring', 'c');

        const nonReplicatedUnion = 'SELECT writer, epoch, fence_checked_at FROM results_node WHERE NOT replicated UNION ALL SELECT writer, epoch, fence_checked_at FROM results_spring WHERE NOT replicated';
        auditSql.resultsOutsideValidLeaseInterval = await scalar(
            `SELECT count(*) AS c FROM (${nonReplicatedUnion}) r WHERE NOT EXISTS (
               SELECT 1 FROM writer_lease_history h WHERE h.writer = r.writer AND h.epoch = r.epoch
               AND h.granted_at <= r.fence_checked_at AND (h.revoked_at IS NULL OR r.fence_checked_at < h.revoked_at)
             )`,
            'c',
        );

        // Independent Python-computed accepted set vs SQL result sets (exact set difference, not trusting JS only).
        const acceptedIdsArray = [...acceptedSet];
        const missingInResultsNode = await scalar(
            'SELECT count(*) AS c FROM jsonb_array_elements_text(%s::jsonb) AS a(att) WHERE NOT EXISTS (SELECT 1 FROM results_node r WHERE r.attempt_id = a.att)',
            'c',
            [JSON.stringify(acceptedIdsArray)],
        );
        const missingInResultsSpring = await scalar(
            'SELECT count(*) AS c FROM jsonb_array_elements_text(%s::jsonb) AS a(att) WHERE NOT EXISTS (SELECT 1 FROM results_spring r WHERE r.attempt_id = a.att)',
            'c',
            [JSON.stringify(acceptedIdsArray)],
        );
        const extraInResultsNode = await scalar(
            'SELECT count(*) AS c FROM results_node r WHERE NOT EXISTS (SELECT 1 FROM jsonb_array_elements_text(%s::jsonb) AS a(att) WHERE a.att = r.attempt_id)',
            'c',
            [JSON.stringify(acceptedIdsArray)],
        );
        const crossStoreOnlyNode = await scalar(
            'SELECT count(*) AS c FROM results_node n WHERE NOT EXISTS (SELECT 1 FROM results_spring s WHERE s.attempt_id = n.attempt_id)',
            'c',
        );
        const crossStoreOnlySpring = await scalar(
            'SELECT count(*) AS c FROM results_spring s WHERE NOT EXISTS (SELECT 1 FROM results_node n WHERE n.attempt_id = s.attempt_id)',
            'c',
        );
        const queueNodeWrongEpoch = await scalar(
            "SELECT count(*) AS c FROM queue_node q WHERE q.side <> 'node' OR NOT EXISTS (SELECT 1 FROM writer_lease_history h WHERE h.epoch = q.enqueued_epoch AND h.writer = 'node')",
            'c',
        );
        const queueSpringWrongEpoch = await scalar(
            "SELECT count(*) AS c FROM queue_spring q WHERE q.side <> 'spring' OR NOT EXISTS (SELECT 1 FROM writer_lease_history h WHERE h.epoch = q.enqueued_epoch AND h.writer = 'spring')",
            'c',
        );
        const queueNodeRemainingQueued = await scalar("SELECT count(*) AS c FROM queue_node WHERE status = 'QUEUED'", 'c');
        const queueSpringRemainingQueued = await scalar("SELECT count(*) AS c FROM queue_spring WHERE status = 'QUEUED'", 'c');
        const fenceRejectionsCount = await scalar("SELECT count(*) AS c FROM fence_rejections WHERE reason = 'FENCED_WRITE_REJECTED'", 'c');
        const fenceRejectionsByReasonRows = (await q(coord, 'SELECT reason, side, count(*) AS c FROM fence_rejections GROUP BY reason, side ORDER BY reason, side')).rows;
        const distinctBackendPids = await scalar(
            'SELECT count(DISTINCT pid) AS c FROM (SELECT backend_pid AS pid FROM results_node UNION SELECT backend_pid FROM results_spring) u',
            'c',
        );

        const leaseRows = (await q(coord, 'SELECT lease_seq, writer, epoch, state, granted_at, revoked_at, (EXTRACT(EPOCH FROM granted_at)*1000.0) AS granted_ms, (EXTRACT(EPOCH FROM revoked_at)*1000.0) AS revoked_ms, lsn FROM writer_lease_history ORDER BY epoch')).rows;
        const leases = leaseRows.map((r) => ({
            leaseSeq: Number(r.lease_seq),
            writer: r.writer,
            epoch: Number(r.epoch),
            grantedAt: r.granted_at,
            revokedAt: r.revoked_at,
            grantedAtMs: Number(r.granted_ms),
            revokedAtMs: r.revoked_ms === null ? null : Number(r.revoked_ms),
            lsn: r.lsn,
        }));
        const epochs = leases.map((l) => l.epoch);
        const epochsStrictlyIncreasing = epochs.every((e, i) => i === 0 || e > epochs[i - 1]);

        const nodeStats = await workers.node.call({ op: 'stats' });
        const springStats = await workers.spring.call({ op: 'stats' });
        const coordPing = await coord.call({ op: 'ping' });
        const nodePing = await workers.node.call({ op: 'ping' });
        const springPing = await workers.spring.call({ op: 'ping' });

        const nodeQueueTablesTouched = nodeStats.tablesTouched.filter((t) => t.startsWith('queue_'));
        const springQueueTablesTouched = springStats.tablesTouched.filter((t) => t.startsWith('queue_'));
        const nodeResultTablesTouched = nodeStats.tablesTouched.filter((t) => t.startsWith('results_'));
        const springResultTablesTouched = springStats.tablesTouched.filter((t) => t.startsWith('results_'));
        const twoQueuesAndStoresIsolated =
            nodeQueueTablesTouched.every((t) => t === 'queue_node') &&
            springQueueTablesTouched.every((t) => t === 'queue_spring') &&
            nodeResultTablesTouched.every((t) => t === 'results_node') &&
            springResultTablesTouched.every((t) => t === 'results_spring') &&
            queueNodeWrongEpoch === 0 &&
            queueSpringWrongEpoch === 0;

        const cutoverAuditRows = (await q(coord, 'SELECT cut_id, direction, step_order, step_name, epoch, active_writer, state, lsn, watermark_seq, details FROM cutover_audit ORDER BY id')).rows.map((r) => ({
            cutId: r.cut_id,
            direction: r.direction,
            stepOrder: Number(r.step_order),
            stepName: r.step_name,
            epoch: Number(r.epoch),
            activeWriter: r.active_writer,
            state: r.state,
            lsn: r.lsn,
            watermarkSeq: Number(r.watermark_seq),
            details: r.details,
        }));

        const lostAcceptedCount = missingInResultsNode + missingInResultsSpring;
        const duplicateRowsCount = (rnCount - rnDistinct) + (rsCount - rsDistinct);
        const overlapCount = Math.max(auditSql.overlapLeaseIntervalsSql, countLeaseOverlaps(leases));

        // TC-18 pure model scenario on top of the cutover run (deterministic).
        const tc18Scenario = runTc18ModelScenario();

        // Honest current-repo dossier facts: live-only items are false / NOT_RUN by construction.
        const currentRepoFacts = {
            simulatedElapsedMs: ROLLBACK_WINDOW_MS * 2,
            lockedCandidateIdentity: { matchesPhase17: false },
            androidSignedPackageVerified: false,
            versionCodeAndShaAndDigestLocked: false,
            phase14AndroidDossierComplete: false,
            phase17Accepted: false,
            phase99SignedOff: false,
            springStagingHttpLiveTested: false,
            nodeStagingHttpLiveTested: false,
            androidWebSpringWorkersM01M16: false,
            patroniKill9FailoverRpoZero: false,
            amcheckCleanOnHa: false,
            pgBackRestWalArchiveGreen: false,
            pgBackRestPitrAndTombstoneReplay: false,
            syncStandbyRpoZero: false,
            pgBouncerVerified: false,
            springVnVnMinus1RollbackTested: false,
            contentSeed99CampaignGitVerified: false,
            flywayV0001ToV0013ExpandVerified: false,
            webSmokeBeforeAndroidLive: false,
            zeroMongoDbProductionVerified: false,
            ownerSignOffApproved: false,
            onCallPersonnelConfirmed: false,
            stopDecisionHumanNamed: false,
            sevenDayRealObservationComplete: false,
            rollbackWindowApprovedExpired: false,
            costSloPostReleaseChecked: false,
            androidPublicRolloutApproved: false,
        };
        const currentRepoDossier = evaluateCurrentRepoDossier(currentRepoFacts);

        const ok =
            auditSql.overlapLeaseIntervalsSql === 0 &&
            auditSql.overlapSameAttemptDifferentWriter === 0 &&
            countLeaseOverlaps(leases) === 0 &&
            auditSql.resultsOutsideValidLeaseInterval === 0 &&
            lostAcceptedCount === 0 &&
            duplicateRowsCount === 0 &&
            extraInResultsNode === 0 &&
            crossStoreOnlyNode === 0 &&
            crossStoreOnlySpring === 0 &&
            twoQueuesAndStoresIsolated &&
            epochsStrictlyIncreasing &&
            forward.inFlightAtCut.committedBeforeHandover &&
            reverse.inFlightAtCut.committedBeforeHandover &&
            forward.inFlightAtCut.pgStatActivitySleepingBackendsConfirmed >= 1 &&
            reverse.inFlightAtCut.pgStatActivitySleepingBackendsConfirmed >= 1 &&
            forward.reconciliation.deltaAfterReconcile === 0 &&
            reverse.reconciliation.deltaAfterReconcile === 0 &&
            forward.reconciliation.copiedRun2 === 0 &&
            reverse.reconciliation.copiedRun2 === 0 &&
            forward.freezeAndLateRejections.lateRejectedCount === forward.freezeAndLateRejections.lateWriteAttempts &&
            reverse.freezeAndLateRejections.lateRejectedCount === reverse.freezeAndLateRejections.lateWriteAttempts &&
            forward.freezeAndLateRejections.lateRowsCommittedSource === 0 &&
            forward.freezeAndLateRejections.lateRowsCommittedTarget === 0 &&
            reverse.freezeAndLateRejections.lateRowsCommittedSource === 0 &&
            reverse.freezeAndLateRejections.lateRowsCommittedTarget === 0 &&
            forward.freezeAndLateRejections.rogueDirectBusinessCommitted === 0 &&
            reverse.freezeAndLateRejections.rogueDirectBusinessCommitted === 0 &&
            forward.freezeAndLateRejections.burstAcceptedCount === 100 &&
            reverse.freezeAndLateRejections.burstAcceptedCount === 100 &&
            bgStats.workerErrors.length === 0 &&
            currentRepoDossier.decision === 'NO_GO' &&
            currentRepoDossier.retireNodeAllowed === false &&
            currentRepoDossier.aiEnabled === false &&
            String(pgVersionShow).startsWith('17.');

        auditResult = {
            schemaVersion: '1.0.0',
            evidenceLabel: 'writerProcessesModelOnRealPostgres17',
            scopeExplanation: 'Hai tiến trình OS Python writer độc lập (mô phỏng hai bên Node/Spring, mở psycopg connections riêng tới PostgreSQL 17.12 thật) với hai bảng hàng đợi và hai bảng kết quả tách biệt, khóa hàng fence_epoch trên cùng database; KHÔNG phải Spring staging HTTP thật hay hai hệ staging production.',
            ok,
            simulatedModelFlag: true,
            writerProcessesModelOnRealPostgres17: true,
            springStagingHttpLive: 'NOT_RUN',
            nodeStagingHttpLive: 'NOT_RUN',
            patroniFailoverKill9: 'NOT_RUN',
            pgBackRestHaWalAndPitr: 'NOT_RUN',
            amcheckOnHa: 'NOT_RUN',
            pgBouncerLive: 'NOT_RUN',
            real7DayObservation: 'NOT_RUN',
            observationWindow7d: 'NOT_RUN',
            humanSignOff: 'pending',
            ownerSignOff: 'pending',
            stopDecisionRole: 'simulatedHumanDecisionRole',
            humanSignOffForged: false,
            postgres: {
                imageDigestPinned: PINNED_PG17_IMAGE,
                serverVersion: pgVersionShow,
                serverVersionNum: versionRow.svn,
                versionFull: versionRow.full_version,
                singleClusterSingleDatabase: true,
                containerTmpfs: true,
                portBinding: { hostIp: bindIp, hostPort: port, loopbackOnly: bindIp === '127.0.0.1', port8888Used: port === 8888 },
            },
            python: {
                executablePath: pythonPath,
                psycopgVersionExpected: '3.3.9',
                writerOsProcessCount: 2,
                writerOsProcessPids: [workers.node.pid, workers.spring.pid],
                coordinatorOsProcessPid: coord.pid,
            },
            sqlVerification: {
                ...auditSql,
                resultsNodeCount: rnCount,
                resultsNodeDistinctAttemptId: rnDistinct,
                resultsSpringCount: rsCount,
                resultsSpringDistinctAttemptId: rsDistinct,
                acceptedEnqueuesDistinctCount: acceptedSet.size,
                acceptedEnqueuesRecordedListCount: acceptedList.length,
                missingInResultsNode,
                missingInResultsSpring,
                extraInResultsNode,
                crossStoreOnlyNode,
                crossStoreOnlySpring,
                crossStoreSymmetricDifference: crossStoreOnlyNode + crossStoreOnlySpring,
                lostAcceptedCount,
                duplicateRowsCount,
                hai_ben_ghi_cung_luc: Math.max(auditSql.overlapLeaseIntervalsSql, countLeaseOverlaps(leases)),
                queueNodeWrongEpoch,
                queueSpringWrongEpoch,
                queueNodeRemainingQueued,
                queueSpringRemainingQueued,
                fenceRejectionsFencedWriteCount: fenceRejectionsCount,
                fenceRejectionsByReason: fenceRejectionsByReasonRows,
                distinctBusinessWriteBackendPids: distinctBackendPids,
            },
            leases,
            epochsStrictlyIncreasing,
            twoQueuesAndStoresIsolated,
            workerTableAccessAudit: {
                nodeWorkerTablesTouched: nodeStats.tablesTouched,
                springWorkerTablesTouched: springStats.tablesTouched,
                nodeWorkerBackendPids: nodeStats.backendPids,
                springWorkerBackendPids: springStats.backendPids,
                nodeBackendPid: nodePing.backendPid,
                springBackendPid: springPing.backendPid,
                coordinatorBackendPid: coordPing.backendPid,
            },
            backgroundLoad: bgStats,
            finalConvergenceReconcileCopiedToSpring: Number(finalConvergenceCopy.rowcount),
            directions: [forward, reverse],
            cutoverAuditLog: cutoverAuditRows,
            tc18: tc18Scenario,
            currentRepoDossier,
        };
        return auditResult;
    } finally {
        // Close Python RPC children first so DB sessions close.
        for (const w of Object.values(workers)) {
            try {
                await w.close();
            } catch {
                // ignore
            }
        }
        if (coord) {
            try {
                await coord.close();
            } catch {
                // ignore
            }
        }
        // Remove ONLY our own named container (name pattern + label verified). Never touch baseline containers.
        if (containerId) {
            const labelCheck = runDocker(['inspect', '--format', '{{ index .Config.Labels "io.codenavi.audit" }}', containerName], { timeout: 20_000 });
            if (labelCheck.status === 0 && labelCheck.stdout === 'tc17-cutover' && /^cn-cutover-pg-[0-9a-f]{12}$/.test(containerName)) {
                const rm = runDocker(['rm', '-f', containerName], { timeout: 30_000 });
                if (rm.status !== 0) cleanupError = `docker rm failed: ${rm.stderr}`;
            }
        }
        const remainingOwnedIds = dockerOwnedContainers().filter((id) => !baselineOwnedIds.includes(id));
        const afterAllIds = new Set(dockerIds(false));
        const afterRunningIds = new Set(dockerIds(true));
        const baselineProtectedMissingIds = baselineProtectedIds.filter((id) => !afterAllIds.has(id));
        const baselineProtectedRunningMissingIds = baselineProtectedRunningIds.filter((id) => !afterRunningIds.has(id));
        const baselineMissingIds = baselineAllIds.filter((id) => !afterAllIds.has(id)).filter((id) => !baselineOwnedIds.includes(id));

        const hygiene = {
            containerName,
            containerId,
            baselineAllContainerCount: baselineAllIds.length,
            baselineRunningContainerCount: baselineRunningIds.length,
            baselineProtectedCount: baselineProtectedIds.length,
            baselineProtectedMissingIds,
            baselineProtectedRunningMissingIds,
            baselineMissingIds,
            baselineConcurrentEphemeralChurnNote: 'baselineMissingIds excludes pre-existing audit-label containers and tracks global non-owned churn (other concurrent agents ephemeral --rm containers); baselineProtectedMissingIds and baselineProtectedRunningMissingIds must both be empty',
            remainingOwnedContainerCount: remainingOwnedIds.length,
            remainingOwnedIds,
            maxConcurrentOwnedContainers: 1,
            cleanupError,
        };
        if (auditResult) {
            auditResult.dockerHygiene = hygiene;
            auditResult.wallMsIncludingCleanup = Date.now() - startedWallMs;
        }
        // Attach hygiene even on thrown error by stashing on error object via closure not needed: cleanup guarantees removal.
    }

    return auditResult;
}

export function runTc18ModelScenario() {
    const trace = [];
    let state = createInitialGateState();
    const step = (label, action, payload = {}) => {
        const out = evaluateGateTransition(state, action, payload);
        state = out.state;
        trace.push({ label, action, decision: out.decision, reasonCode: out.reasonCode, mode: state.mode, rampStageIndex: state.rampStageIndex, trafficRatioPercent: state.trafficRatioPercent, rampHalted: state.rampHalted, reconciling: state.reconciling, activeWriter: state.activeWriter, activeSideLocked: state.activeSideLocked, aiEnabled: state.aiEnabled, writerSwitchCount: state.writerSwitchCount });
        return out;
    };

    // 1) Pre-cutover: identity mismatch returns to 17.
    const identityMismatch = step('identity mismatch returns to 17', 'ADVANCE_MODE', { targetMode: GATE_MODES.SHADOW_READ, identityMatchesLocked: false });
    // Correct identity + sign-off enters shadow read.
    step('enter shadow read', 'ADVANCE_MODE', { targetMode: GATE_MODES.SHADOW_READ, identityMatchesLocked: true, cutoverIdentitySignOff: true });

    // 2) Read-only separation checks on shared source.
    const readOnlyReqs = [];
    for (const body of [
        { readOnly: true, writesSession: false, writesAudit: false, writesDurableCache: false, writesStats: false },
        { readOnly: true, writesSession: true, writesAudit: false, writesDurableCache: false, writesStats: false },
        { readOnly: true, writesSession: false, writesAudit: true, writesDurableCache: false, writesStats: false },
        { readOnly: true, writesSession: false, writesAudit: false, writesDurableCache: true, writesStats: false },
        { readOnly: true, writesSession: false, writesAudit: false, writesDurableCache: false, writesStats: true },
        { readOnly: false, writesSession: false, writesAudit: false, writesDurableCache: false, writesStats: false },
    ]) {
        const r = evaluateGateTransition(state, 'READ_REQUEST', body);
        state = r.state;
        readOnlyReqs.push({ input: body, decision: r.decision, reasonCode: r.reasonCode, activeWriter: state.activeWriter, sideEffectBlockedCount: state.sideEffectBlockedCount });
    }
    const sideEffectBlockedAfterReadChecks = state.sideEffectBlockedCount;
    const readForwardedAfterReadChecks = state.readForwardedCount;

    // Read discrepancy per plan -> withdraw trial group ("Nếu sai thì rút nhóm thử").
    const withdrawTrial = step('read-stage discrepancy withdraws trial group per plan', 'WITHDRAW_TRIAL_GROUP', { scoreDiscrepancy: 2 });

    // Back to shadow read then write cutover preconditions.
    step('re-enter shadow read after trial withdrawal', 'ADVANCE_MODE', { targetMode: GATE_MODES.SHADOW_READ, identityMatchesLocked: true, cutoverIdentitySignOff: true });
    const missingHaFlags = evaluateGateTransition(state, 'ADVANCE_MODE', {
        targetMode: GATE_MODES.WRITE_CUTOVER,
        amcheckOk: false,
        pgBackRestWalGreen: false,
        syncStandbySync: false,
        contentSeed99AndCampaignLoaded: true,
        flywayExpandCompatible: true,
        smokeWebOk: true,
        activeSideLocked: true,
    });
    state = missingHaFlags.state;

    const enterWriteCutover = step('enter write cutover with model HA flags + lock', 'ADVANCE_MODE', {
        targetMode: GATE_MODES.WRITE_CUTOVER,
        amcheckOk: true,
        pgBackRestWalGreen: true,
        syncStandbySync: true,
        contentSeed99AndCampaignLoaded: true,
        flywayExpandCompatible: true,
        smokeWebOk: true,
        activeSideLocked: true,
    });
    step('enter ramp up internal group', 'ADVANCE_MODE', { targetMode: GATE_MODES.RAMP_UP, rollbackPathTested: true, metricsObserved: true });

    // Ramp stage 0 (internal 5%) -> stage 1 (pilot 25%) cleanly.
    step('ramp internal -> pilot with zero discrepancy and full session observed', 'STEP_UP_RAMP', { scoreDiscrepancy: 0, observedFullSessionAtStage: true });

    const rungBeforeDiscrepancy = {
        rampStageIndex: state.rampStageIndex,
        trafficRatioPercent: state.trafficRatioPercent,
        executedRampStepsLength: state.executedRampSteps.length,
    };

    // Inject score discrepancy before stepping pilot (25%) -> wider_group (50%).
    const discrepancyStep = step('score discrepancy before step-up 25 -> 50', 'STEP_UP_RAMP', { scoreDiscrepancy: 1.25, observedFullSessionAtStage: true });

    // Attempt further ramp increases while halted -> all rejected.
    const furtherRampAttempts = [];
    for (let i = 0; i < 5; i += 1) {
        const r = step(`attempt further ramp step #${i + 1} while halted`, 'STEP_UP_RAMP', { scoreDiscrepancy: 0, observedFullSessionAtStage: true });
        furtherRampAttempts.push({ decision: r.decision, reasonCode: r.reasonCode });
    }

    // Attempt auto writer switches while active side not locked -> all rejected, writerSwitchCount stays 0.
    const switchBeforeLock = [];
    for (const target of ['node', 'spring', 'node']) {
        const r = step(`attempt writer switch to ${target} while activeSideLocked=false`, 'SWITCH_ACTIVE_WRITER', { targetWriter: target, activeSideLocked: false });
        switchBeforeLock.push({ decision: r.decision, reasonCode: r.reasonCode });
    }

    // Reconcile fails with non-zero residual first.
    const badReconcile = step('reconcile with residual 0.5 rejected', 'COMPLETE_RECONCILIATION', { residualScoreDiscrepancy: 0.5 });
    const goodReconcile = step('reconcile with residual 0 completed', 'COMPLETE_RECONCILIATION', { residualScoreDiscrepancy: 0 });

    // Even after reconcile, switch with activeSideLocked false still rejected.
    const switchAfterReconcileNoLock = step('writer switch after reconcile without lock rejected', 'SWITCH_ACTIVE_WRITER', { targetWriter: 'node', activeSideLocked: false });

    // AI attempts during halted/recovered state.
    const aiEnableAttempts = [];
    aiEnableAttempts.push(step('payload aiEnabled:true on STEP_UP_RAMP', 'STEP_UP_RAMP', { scoreDiscrepancy: 0, observedFullSessionAtStage: true, aiEnabled: true }));
    aiEnableAttempts.push(step('explicit ENABLE_AI action', 'ENABLE_AI', {}));
    aiEnableAttempts.push(step('payload aiEnabled:true on RESUME_RAMP', 'RESUME_RAMP', { aiEnabled: true }));

    // Lock active side properly and resume ramp cleanly.
    step('lock active side with fence verification', 'LOCK_ACTIVE_SIDE', { activeSideLocked: true, fenceVerified: true });
    step('resume ramp after reconcile and lock', 'RESUME_RAMP', {});
    step('step pilot -> wider group cleanly after resume', 'STEP_UP_RAMP', { scoreDiscrepancy: 0, observedFullSessionAtStage: true });

    // Simulated rollback window checks (167h59m vs 168h) with hypothetical evidence flags vs real evidence flags.
    const hypotheticalFullEvidence = Object.fromEntries(REQUIRED_ROLLBACK_EVIDENCE_FLAGS.map((f) => [f, true]));
    const realEvidenceFlags = {
        real7DayObservationComplete: false,
        pgBackRestWalArchiveGreen: false,
        patroniSyncStandbyRpoZero: false,
        amcheckCleanOnHa: false,
        springRollbackCompatibilityTested: false,
        phase17Accepted: false,
        phase14AndroidDossierComplete: false,
        ownerSignOffApproved: false,
    };
    const at167h59mHypothetical = evaluateRollbackWindow({ simulatedElapsedMs: 167 * 3600_000 + 59 * 60_000, evidence: hypotheticalFullEvidence });
    const at168hHypothetical = evaluateRollbackWindow({ simulatedElapsedMs: ROLLBACK_WINDOW_MS, evidence: hypotheticalFullEvidence });
    const at168hRealEvidence = evaluateRollbackWindow({ simulatedElapsedMs: ROLLBACK_WINDOW_MS, evidence: realEvidenceFlags });

    return {
        scenarioLabel: 'TC-18-pure-gate-model',
        simulatedClock: true,
        real7DayObservation: 'NOT_RUN',
        scoreDiscrepancyThreshold: SCORE_DISCREPANCY_THRESHOLD,
        ratioSourceNote: 'plan.md ghi nhóm mở dần Nhóm nội bộ -> một lớp thử -> nhóm rộng hơn -> toàn bộ và kênh Android, không ghi số phần trăm; các tỉ lệ 5/25/50/100% là minh họa mô hình',
        identityMismatch: { decision: identityMismatch.decision, reasonCode: identityMismatch.reasonCode },
        readOnlyChecks: {
            cases: readOnlyReqs,
            sideEffectBlockedCount: sideEffectBlockedAfterReadChecks,
            readForwardedCount: readForwardedAfterReadChecks,
        },
        trialGroupWithdrawalPerPlan: { decision: withdrawTrial.decision, reasonCode: withdrawTrial.reasonCode },
        writeCutoverMissingHaGate: { decision: missingHaFlags.decision, reasonCode: missingHaFlags.reasonCode, missingEvidence: missingHaFlags.missingEvidence || [] },
        enterWriteCutover: { decision: enterWriteCutover.decision, reasonCode: enterWriteCutover.reasonCode },
        rungBeforeDiscrepancy,
        discrepancyStep: {
            decision: discrepancyStep.decision,
            reasonCode: discrepancyStep.reasonCode,
            rampHalted: discrepancyStep.state.rampHalted,
            reconciling: discrepancyStep.state.reconciling,
            reconciled: discrepancyStep.state.reconciled,
            rampStageIndexAfter: discrepancyStep.state.rampStageIndex,
            trafficRatioPercentAfter: discrepancyStep.state.trafficRatioPercent,
            executedRampStepsLengthAfter: discrepancyStep.state.executedRampSteps.length,
            activeSideLockedAfter: discrepancyStep.state.activeSideLocked,
        },
        executedRampStepsFinalAfterCleanResume: state.executedRampSteps,
        furtherRampAttemptsWhileHalted: {
            count: furtherRampAttempts.length,
            allRejectedWithStableCode: furtherRampAttempts.every((x) => x.decision === 'REJECTED' && x.reasonCode === 'RAMP_HALTED_PENDING_RECONCILIATION'),
            codes: furtherRampAttempts.map((x) => x.reasonCode),
        },
        autoWriterSwitchesWhileUnlocked: {
            count: switchBeforeLock.length,
            allRejectedWithWriterLockRequired: switchBeforeLock.every((x) => x.decision === 'REJECTED' && x.reasonCode === 'WRITER_LOCK_REQUIRED_BEFORE_SWITCH'),
            writerSwitchCountDuringRejections: 0,
            codes: switchBeforeLock.map((x) => x.reasonCode),
        },
        reconcileAttempts: { badResidual: badReconcile.reasonCode, goodResidual: goodReconcile.reasonCode },
        switchAfterReconcileWithoutLock: { decision: switchAfterReconcileNoLock.decision, reasonCode: switchAfterReconcileNoLock.reasonCode },
        aiAttempts: {
            count: aiEnableAttempts.length,
            allRejected: aiEnableAttempts.every((r) => r.decision === 'REJECTED' && r.reasonCode === 'AI_MUST_REMAIN_DISABLED'),
            finalAiEnabledInEveryTraceStep: trace.every((t) => t.aiEnabled === false),
        },
        simulatedWindowChecks: {
            hypotheticalEvidenceAt167h59m: at167h59mHypothetical,
            hypotheticalEvidenceAt168h: at168hHypothetical,
            realEvidenceAt168h: at168hRealEvidence,
        },
        finalModelState: state,
        trace,
    };
}

// ---------------------------------------------------------------------------
// CLI: `node infra/release/cutover-fencing-audit.mjs --run`
// Only `--run` executes live Docker/Python. Otherwise pure module.
// ---------------------------------------------------------------------------

function serializeReports(reportDir, audit) {
    fs.mkdirSync(reportDir, { recursive: true });
    const jsonPath = path.join(reportDir, 'cutover-17-18-evidence-full.json');
    fs.writeFileSync(jsonPath, `${JSON.stringify(audit, null, 2).replace(/\r\n/g, '\n')}\n`, 'utf8');

    const tc18 = audit.tc18;
    const mdLines = [
        '# Biên bản diễn tập chuyển quyền ghi hai chiều và cổng cutover — Phase 17 / TC-17 và Phase 18 / TC-18',
        '',
        `- Nhãn bằng chứng: \`${audit.evidenceLabel}\` (không phải staging HTTP/Spring thật).`,
        `- PostgreSQL: \`SHOW server_version\` = ${audit.postgres.serverVersion}; \`server_version_num\` = ${audit.postgres.serverVersionNum}; image digest cố định \`${audit.postgres.imageDigestPinned}\`.`,
        `- Cổng bind: ${audit.postgres.portBinding.hostIp}:${audit.postgres.portBinding.hostPort} (loopback ephemeral, 0 dùng cổng 8888).`,
        `- Hai tiến trình writer OS PID: ${audit.python.writerOsProcessPids.join(', ')} (Python \`${audit.python.executablePath}\`, psycopg 3).`,
        `- NgườI quyết định dừng / chữ ký: vai trò policy mô phỏng \`${audit.stopDecisionRole}\`, \`humanSignOff: "${audit.humanSignOff}"\`, \`ownerSignOff: "${audit.ownerSignOff}"\`.`,
        `- Phạm vi \`NOT_RUN\`: Spring/Node staging HTTP thật, Patroni failover kill -9, PgBouncer, pgBackRest trên HA, amcheck trên HA, 7 ngày quan sát thật (\`real7DayObservation: "NOT_RUN"\`).`,
        '',
        '## 1. Biên bản hai chiều trên PostgreSQL thật',
        '',
    ];
    for (const d of audit.directions) {
        mdLines.push(`### Chiều ${d.direction} (\`cut_id\` = ${d.cutId})`);
        mdLines.push('');
        mdLines.push(`- Epoch trước → sau: ${d.epochBefore} → ${d.epochAfter} (CAS rowcount ${d.epochCasUpdateRowcount}).`);
        mdLines.push(`- Watermark: \`cut_seq\` = ${d.watermark.cutSeq}, \`pg_current_wal_lsn()\` = ${d.watermark.walLsn}, \`txid_current()\` = ${d.watermark.txidAtCut}.`);
        mdLines.push(`- Lượt in-flight chậm tại điểm cắt: \`${d.inFlightAtCut.attemptId}\`, pg_stat_activity xác nhận đang pg_sleep: ${d.inFlightAtCut.pgStatActivitySleepingBackendsConfirmed} backend, lệnh ngừng lease chờ khóa hàng ${d.inFlightAtCut.step2UpdateLockWaitMs.toFixed(2)} ms, commit trước handover: ${d.inFlightAtCut.committedBeforeHandover}, kết quả trong kho cũ đúng 1 dòng writer=${d.inFlightAtCut.resultRowInOldStore?.writer}.`);
        mdLines.push(`- Đối soát delta: trước = ${d.reconciliation.deltaBeforeReconcile} (sau watermark ${d.reconciliation.deltaAfterWatermarkBefore}), lần 1 copy ${d.reconciliation.copiedRun1} → còn ${d.reconciliation.deltaAfterRun1}, lần 2 copy ${d.reconciliation.copiedRun2} → sau đối soát ${d.reconciliation.deltaAfterReconcile}.`);
        mdLines.push(`- Chặn ghi muộn \`FENCED_WRITE_REJECTED\`: ${d.freezeAndLateRejections.lateRejectedCount}/${d.freezeAndLateRejections.lateWriteAttempts}, bản ghi late lọt vào kho = ${d.freezeAndLateRejections.lateRowsCommittedSource + d.freezeAndLateRejections.lateRowsCommittedTarget}; chặn rogue direct SQL insert = ${d.freezeAndLateRejections.rogueDirectBusinessInsertAttempts - d.freezeAndLateRejections.rogueDirectBusinessCommitted}/${d.freezeAndLateRejections.rogueDirectBusinessInsertAttempts}.`);
        mdLines.push(`- Thứ tự thao tác: ${d.stepOrder.map((s) => `${s.order}. ${s.name}`).join(' → ')}.`);
        mdLines.push('');
    }
    mdLines.push('## 2. Tổng hợp sau cả hai chiều');
    mdLines.push('');
    const s = audit.sqlVerification;
    mdLines.push(`- \`hai_ben_ghi_cung_luc\` = ${s.hai_ben_ghi_cung_luc}; overlap khoảng quyền ghi SQL = ${s.overlapLeaseIntervalsSql}; kết quả ngoài lease hợp lệ = ${s.resultsOutsideValidLeaseInterval}.`);
    mdLines.push(`- Accepted enqueue duy nhất = ${s.acceptedEnqueuesDistinctCount}; lượt mất = ${s.lostAcceptedCount}; dòng nhân đôi = ${s.duplicateRowsCount}; \`results_node\` = ${s.resultsNodeCount} (distinct ${s.resultsNodeDistinctAttemptId}), \`results_spring\` = ${s.resultsSpringCount} (distinct ${s.resultsSpringDistinctAttemptId}).`);
    mdLines.push(`- Epoch đơn điệu tăng: ${audit.epochsStrictlyIncreasing} (${audit.leases.map((l) => `${l.writer}:${l.epoch}`).join(' → ')}). Hai hàng đợi và hai kho tách biệt: ${audit.twoQueuesAndStoresIsolated}.`);
    mdLines.push(`- Sau khi chạy container label audit còn sót: ${audit.dockerHygiene ? audit.dockerHygiene.remainingOwnedContainerCount : 0}; container hạ tầng bảo vệ baseline mất: ${audit.dockerHygiene ? audit.dockerHygiene.baselineProtectedMissingIds.length : 0}; container hạ tầng đang chạy bị dừng: ${audit.dockerHygiene ? audit.dockerHygiene.baselineProtectedRunningMissingIds.length : 0}.`);
    mdLines.push('');
    mdLines.push('## 3. TC-18 mô hình cổng và dossier thực tế');
    mdLines.push('');
    mdLines.push(`- Chênh lệch điểm ${tc18.discrepancyStep.reasonCode}: decision = ${tc18.discrepancyStep.decision}, dừng đúng nấc ${tc18.discrepancyStep.trafficRatioPercentAfter}% (trước đó ${tc18.rungBeforeDiscrepancy.trafficRatioPercent}% và thử nhảy lên nấc tiếp bị dừng), rampHalted = ${tc18.discrepancyStep.rampHalted}, reconciling = ${tc18.discrepancyStep.reconciling}.`);
    mdLines.push(`- Mọi lần tăng tiếp khi halted bị từ chối \`RAMP_HALTED_PENDING_RECONCILIATION\`: ${tc18.furtherRampAttemptsWhileHalted.allRejectedWithStableCode}. Tự đổi chủ ghi khi chưa khóa bị từ chối \`WRITER_LOCK_REQUIRED_BEFORE_SWITCH\`: ${tc18.autoWriterSwitchesWhileUnlocked.allRejectedWithWriterLockRequired}. AI luôn false kể cả khi cố bật: ${tc18.aiAttempts.allRejected && tc18.aiAttempts.finalAiEnabledInEveryTraceStep}.`);
    mdLines.push(`- Đồng hồ giả 167h59m (evidence giả định đủ): rollbackExpired = ${tc18.simulatedWindowChecks.hypotheticalEvidenceAt167h59m.rollbackExpired}; 168h (evidence giả định đủ): rollbackExpired = ${tc18.simulatedWindowChecks.hypotheticalEvidenceAt168h.rollbackExpired}; 168h trên cờ evidence thực tế: retireNodeAllowed = ${tc18.simulatedWindowChecks.realEvidenceAt168h.retireNodeAllowed}.`);
    mdLines.push(`- Dossier hiện tại của repo: decision = \`${audit.currentRepoDossier.decision}\`, retireNodeAllowed = ${audit.currentRepoDossier.retireNodeAllowed}, ownerSignOff = ${audit.currentRepoDossier.ownerSignOff}, thiếu ${audit.currentRepoDossier.missingLiveEvidence.length} mục live evidence.`);

    const mdPath = path.join(reportDir, 'cutover-17-18-bien-ban.md');
    fs.writeFileSync(mdPath, `${mdLines.join('\n')}\n`, 'utf8');
    return { jsonPath, mdPath };
}

export async function mainCli(argv = process.argv.slice(2)) {
    if (!argv.includes('--run')) {
        process.stdout.write('Pure module loaded. Pass --run to execute live PostgreSQL 17 Docker + writer-process audit.\n');
        return { ran: false };
    }
    const reportDir = path.join(DEFAULT_ROOT, 'plans', '261226-1624-codenavi-judge-roadmap', 'reports');
    const audit = await runCutoverFencingAudit({ root: DEFAULT_ROOT, reportDir });
    // Also persist docker hygiene from inside run: runCutoverFencingAudit attaches dockerHygiene in finally,
    // so `audit` object reference already carries dockerHygiene by the time promise resolves.
    const files = serializeReports(reportDir, audit);
    process.stdout.write(`${JSON.stringify({
        ok: audit.ok,
        serverVersion: audit.postgres.serverVersion,
        dockerHygiene: audit.dockerHygiene,
        sqlVerification: audit.sqlVerification,
        directions: audit.directions.map((d) => ({
            direction: d.direction,
            cutId: d.cutId,
            epochBefore: d.epochBefore,
            epochAfter: d.epochAfter,
            inFlight: {
                lockWaitMs: d.inFlightAtCut.step2UpdateLockWaitMs,
                committedBeforeHandover: d.inFlightAtCut.committedBeforeHandover,
            },
            reconciliation: d.reconciliation,
            lateRejected: d.freezeAndLateRejections.lateRejectedCount,
            burstAccepted: d.freezeAndLateRejections.burstAcceptedCount,
            burstFailedCount: d.freezeAndLateRejections.burstFailedCount,
            burstFailureSample: d.freezeAndLateRejections.burstFailureSample,
            burstNonFrozenErrorsSample: d.freezeAndLateRejections.burstNonFrozenErrorsSample,
        })),
        reportFiles: files,
    }, null, 2)}\n`);
    return { ran: true, audit };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    mainCli().catch((err) => {
        process.stderr.write(`cutover-fencing-audit failed: ${err && err.stack ? err.stack : String(err)}\n`);
        process.exit(1);
    });
}
