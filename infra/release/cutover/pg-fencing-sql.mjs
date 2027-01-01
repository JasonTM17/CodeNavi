/**
 * Pure SQL DDL and embedded Python (psycopg 3) client/worker scripts for Phase 17 / TC-17.
 *
 * Pure module: exporting strings and constants only. Importing it reads the local
 * `infra/docker/images.lock.json` (the pinned image SSOT) and nothing else: no process,
 * no network, no repository metadata.
 * Python scripts are piped via `python -B -` over stdin (never written to disk on the repo),
 * and each script starts with `sys.dont_write_bytecode = True` so no `.pyc` is produced.
 */

import { lockedImageRef } from '../lib/image-pins.mjs';

export const PINNED_PG17_IMAGE = lockedImageRef('CODENAVI_POSTGRES_IMAGE');
export const CUTOVER_DOCKER_LABEL = 'io.codenavi.audit=tc17-cutover';
export const CUTOVER_CONTAINER_PREFIX = 'cn-cutover-pg-';
export const DEFAULT_SQL_VENV_PYTHON = 'workers/sql/.venv/Scripts/python.exe';

export const TABLE_NAMES = Object.freeze([
    'fence_epoch',
    'writer_lease_history',
    'cutover_audit',
    'queue_node',
    'queue_spring',
    'results_node',
    'results_spring',
    'fence_rejections',
]);

export const SCHEMA_STATEMENTS = Object.freeze([
  "CREATE SEQUENCE IF NOT EXISTS cutover_result_seq START 1",
  "CREATE TABLE IF NOT EXISTS fence_epoch (\n  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),\n  active_writer text NOT NULL CHECK (active_writer IN ('node','spring')),\n  epoch bigint NOT NULL CHECK (epoch >= 1),\n  state text NOT NULL CHECK (state IN ('NORMAL','FREEZING','DRAINING')),\n  lease_open boolean NOT NULL DEFAULT true,\n  cut_id uuid NOT NULL,\n  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()\n)",
  "CREATE TABLE IF NOT EXISTS writer_lease_history (\n  lease_seq bigserial PRIMARY KEY,\n  cut_id uuid NOT NULL,\n  writer text NOT NULL CHECK (writer IN ('node','spring')),\n  epoch bigint NOT NULL UNIQUE,\n  state text NOT NULL CHECK (state IN ('NORMAL','FREEZING','DRAINING')),\n  granted_at timestamptz NOT NULL,\n  revoked_at timestamptz,\n  lsn text NOT NULL\n)",
  "CREATE TABLE IF NOT EXISTS cutover_audit (\n  id bigserial PRIMARY KEY,\n  cut_id uuid NOT NULL,\n  direction text NOT NULL,\n  step_order integer NOT NULL,\n  step_name text NOT NULL,\n  epoch bigint NOT NULL,\n  active_writer text NOT NULL,\n  state text NOT NULL,\n  lsn text NOT NULL,\n  watermark_seq bigint NOT NULL,\n  details jsonb NOT NULL DEFAULT '{}'::jsonb,\n  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),\n  recorded_at_ms double precision NOT NULL DEFAULT (EXTRACT(EPOCH FROM clock_timestamp()) * 1000.0)\n)",
  "CREATE TABLE IF NOT EXISTS queue_node (\n  attempt_id text PRIMARY KEY,\n  side text NOT NULL DEFAULT 'node' CHECK (side = 'node'),\n  enqueued_epoch bigint NOT NULL,\n  payload_hash text NOT NULL,\n  status text NOT NULL DEFAULT 'QUEUED' CHECK (status IN ('QUEUED','DONE')),\n  enqueued_at timestamptz NOT NULL DEFAULT clock_timestamp(),\n  completed_at timestamptz\n)",
  "CREATE TABLE IF NOT EXISTS queue_spring (\n  attempt_id text PRIMARY KEY,\n  side text NOT NULL DEFAULT 'spring' CHECK (side = 'spring'),\n  enqueued_epoch bigint NOT NULL,\n  payload_hash text NOT NULL,\n  status text NOT NULL DEFAULT 'QUEUED' CHECK (status IN ('QUEUED','DONE')),\n  enqueued_at timestamptz NOT NULL DEFAULT clock_timestamp(),\n  completed_at timestamptz\n)",
  "CREATE TABLE IF NOT EXISTS results_node (\n  id uuid PRIMARY KEY,\n  writer text NOT NULL CHECK (writer IN ('node','spring')),\n  epoch bigint NOT NULL,\n  attempt_id text UNIQUE NOT NULL,\n  payload_hash text NOT NULL,\n  seq bigint NOT NULL DEFAULT nextval('cutover_result_seq'),\n  queue_table text NOT NULL,\n  fence_checked_at timestamptz NOT NULL,\n  fence_checked_at_ms double precision NOT NULL DEFAULT (EXTRACT(EPOCH FROM clock_timestamp()) * 1000.0),\n  committed_at timestamptz NOT NULL DEFAULT clock_timestamp(),\n  backend_pid integer NOT NULL DEFAULT pg_backend_pid(),\n  replicated boolean NOT NULL DEFAULT false\n)",
  "CREATE TABLE IF NOT EXISTS results_spring (\n  id uuid PRIMARY KEY,\n  writer text NOT NULL CHECK (writer IN ('node','spring')),\n  epoch bigint NOT NULL,\n  attempt_id text UNIQUE NOT NULL,\n  payload_hash text NOT NULL,\n  seq bigint NOT NULL DEFAULT nextval('cutover_result_seq'),\n  queue_table text NOT NULL,\n  fence_checked_at timestamptz NOT NULL,\n  fence_checked_at_ms double precision NOT NULL DEFAULT (EXTRACT(EPOCH FROM clock_timestamp()) * 1000.0),\n  committed_at timestamptz NOT NULL DEFAULT clock_timestamp(),\n  backend_pid integer NOT NULL DEFAULT pg_backend_pid(),\n  replicated boolean NOT NULL DEFAULT false\n)",
  "CREATE INDEX IF NOT EXISTS idx_results_node_seq ON results_node(seq)",
  "CREATE INDEX IF NOT EXISTS idx_results_spring_seq ON results_spring(seq)",
  "CREATE TABLE IF NOT EXISTS fence_rejections (\n  id bigserial PRIMARY KEY,\n  side text NOT NULL,\n  attempt_id text NOT NULL,\n  attempted_epoch bigint NOT NULL,\n  observed_active_writer text NOT NULL,\n  observed_epoch bigint NOT NULL,\n  observed_state text NOT NULL,\n  reason text NOT NULL,\n  created_at timestamptz NOT NULL DEFAULT clock_timestamp()\n)",
  "CREATE OR REPLACE FUNCTION enforce_node_enqueue_fence() RETURNS trigger LANGUAGE plpgsql AS $body$\nBEGIN\n  PERFORM 1 FROM fence_epoch\n    WHERE singleton = true AND active_writer = 'node' AND state = 'NORMAL' AND lease_open = true\n    FOR SHARE;\n  IF NOT FOUND THEN\n    RAISE EXCEPTION 'ENQUEUE_FENCED_NODE' USING ERRCODE = '55000';\n  END IF;\n  RETURN NEW;\nEND\n$body$",
  "CREATE OR REPLACE FUNCTION enforce_spring_enqueue_fence() RETURNS trigger LANGUAGE plpgsql AS $body$\nBEGIN\n  PERFORM 1 FROM fence_epoch\n    WHERE singleton = true AND active_writer = 'spring' AND state = 'NORMAL' AND lease_open = true\n    FOR SHARE;\n  IF NOT FOUND THEN\n    RAISE EXCEPTION 'ENQUEUE_FENCED_SPRING' USING ERRCODE = '55000';\n  END IF;\n  RETURN NEW;\nEND\n$body$",
  "DROP TRIGGER IF EXISTS trg_queue_node_fence ON queue_node",
  "CREATE TRIGGER trg_queue_node_fence BEFORE INSERT ON queue_node\n  FOR EACH ROW EXECUTE FUNCTION enforce_node_enqueue_fence()",
  "DROP TRIGGER IF EXISTS trg_queue_spring_fence ON queue_spring",
  "CREATE TRIGGER trg_queue_spring_fence BEFORE INSERT ON queue_spring\n  FOR EACH ROW EXECUTE FUNCTION enforce_spring_enqueue_fence()",
  "CREATE OR REPLACE FUNCTION enforce_results_write_fence() RETURNS trigger LANGUAGE plpgsql AS $body$\nBEGIN\n  IF NEW.replicated THEN\n    RETURN NEW;\n  END IF;\n  PERFORM 1 FROM fence_epoch\n    WHERE singleton = true\n      AND active_writer = NEW.writer\n      AND epoch = NEW.epoch\n      AND state IN ('NORMAL','DRAINING')\n    FOR SHARE;\n  IF NOT FOUND THEN\n    RAISE EXCEPTION 'RESULT_WRITE_FENCED writer=% epoch=%', NEW.writer, NEW.epoch USING ERRCODE = '55000';\n  END IF;\n  RETURN NEW;\nEND\n$body$",
  "DROP TRIGGER IF EXISTS trg_results_node_fence ON results_node",
  "CREATE TRIGGER trg_results_node_fence BEFORE INSERT ON results_node\n  FOR EACH ROW EXECUTE FUNCTION enforce_results_write_fence()",
  "DROP TRIGGER IF EXISTS trg_results_spring_fence ON results_spring",
  "CREATE TRIGGER trg_results_spring_fence BEFORE INSERT ON results_spring\n  FOR EACH ROW EXECUTE FUNCTION enforce_results_write_fence()",
]);

/**
 * Python JSON-lines RPC server over stdin/stdout.
 * Protocol per line: {"id": "...", "op": "...", ...}
 * Each line produces one JSON response line: {"id": "...", ...}
 * Connection pool: thread-local psycopg connections so concurrent threads use distinct
 * PostgreSQL backend sessions (distinct pg_backend_pid()).
 */
export const SCHEMA_DDL = SCHEMA_STATEMENTS.join(';\n');

export const PYTHON_RPC_SCRIPT = String.raw`
import sys
sys.dont_write_bytecode = True
import datetime
import decimal
import json
import os
import re
import threading
import time
import uuid
from concurrent.futures import ThreadPoolExecutor

import psycopg

sys.dont_write_bytecode = True

SIDE = os.environ.get("WORKER_SIDE", "")
PG_PASSWORD = os.environ.get("PGPASSWORD", "")

_tls = threading.local()
_tables_lock = threading.Lock()
_tables_touched = set()
_pids_lock = threading.Lock()
_backend_pids = set()
_table_re = re.compile(r"\b(queue_node|queue_spring|results_node|results_spring)\b")


def redact(text):
    s = str(text)
    if PG_PASSWORD:
        s = s.replace(PG_PASSWORD, "***")
    return s[:500]


def track_sql(sql):
    found = _table_re.findall(sql or "")
    if found:
        with _tables_lock:
            _tables_touched.update(found)


def ser(v):
    if isinstance(v, (datetime.datetime, datetime.date)):
        return v.isoformat()
    if isinstance(v, uuid.UUID):
        return str(v)
    if isinstance(v, decimal.Decimal):
        return float(v)
    return v


def get_conn():
    c = getattr(_tls, "conn", None)
    if c is None or c.closed:
        c = psycopg.connect(connect_timeout=5)
        _tls.conn = c
        try:
            pid = c.execute("SELECT pg_backend_pid()").fetchone()[0]
            c.commit()
            with _pids_lock:
                _backend_pids.add(int(pid))
        except Exception:
            try:
                c.rollback()
            except Exception:
                pass
    return c


def exec_on(conn, q, params=None, fetch=False):
    track_sql(q)
    t0 = time.perf_counter()
    cur = conn.execute(q, params if params else None)
    elapsed_ms = (time.perf_counter() - t0) * 1000.0
    cols = [d.name for d in cur.description] if cur.description else []
    out_rows = []
    if fetch and cur.description:
        for row in cur.fetchall():
            out_rows.append({cols[i]: ser(row[i]) for i in range(len(cols))})
    return out_rows, cur.rowcount, elapsed_ms


def record_rejection(side_name, attempt_id, attempted_epoch, obs_aw, obs_epoch, obs_state, reason):
    conn = get_conn()
    try:
        exec_on(
            conn,
            "INSERT INTO fence_rejections (side, attempt_id, attempted_epoch, observed_active_writer, observed_epoch, observed_state, reason) "
            "VALUES (%s, %s, %s, %s, %s, %s, %s)",
            [side_name, attempt_id, int(attempted_epoch), str(obs_aw), int(obs_epoch), str(obs_state), reason],
            False,
        )
        conn.commit()
    except Exception:
        conn.rollback()


def side_tables(side_name):
    if side_name not in ("node", "spring"):
        raise ValueError("worker side must be node or spring")
    qt = "queue_node" if side_name == "node" else "queue_spring"
    rt = "results_node" if side_name == "node" else "results_spring"
    return qt, rt


def handle_op(msg):
    op = msg.get("op")
    if op == "ping":
        conn = get_conn()
        sv = exec_on(conn, "SHOW server_version", None, True)[0][0]["server_version"]
        svn = exec_on(conn, "SHOW server_version_num", None, True)[0][0]["server_version_num"]
        pid = exec_on(conn, "SELECT pg_backend_pid() AS pid", None, True)[0][0]["pid"]
        conn.commit()
        return {"ok": True, "serverVersion": sv, "serverVersionNum": svn, "backendPid": int(pid), "side": SIDE}

    if op == "query":
        conn = get_conn()
        try:
            rows, rc, elapsed = exec_on(conn, msg["q"], msg.get("params"), bool(msg.get("fetch")))
            conn.commit()
            return {"ok": True, "rows": rows, "rowcount": rc, "elapsedMs": elapsed}
        except Exception as e:
            conn.rollback()
            return {"ok": False, "error": redact(e), "sqlstate": getattr(e, "sqlstate", None)}

    if op == "tx":
        conn = get_conn()
        results = []
        try:
            for st in msg.get("statements", []):
                rows, rc, elapsed = exec_on(conn, st["q"], st.get("params"), bool(st.get("fetch", True)))
                results.append({"rows": rows, "rowcount": rc, "elapsedMs": elapsed})
            conn.commit()
            return {"ok": True, "results": results}
        except Exception as e:
            conn.rollback()
            return {"ok": False, "error": redact(e), "sqlstate": getattr(e, "sqlstate", None), "results": results}

    if op == "enqueue":
        qt, rt = side_tables(SIDE)
        attempt_id = msg["attempt_id"]
        payload_hash = msg.get("payload_hash", attempt_id)
        conn = get_conn()
        try:
            rows, _, _ = exec_on(
                conn,
                "SELECT active_writer, epoch, state, lease_open FROM fence_epoch WHERE singleton = true FOR SHARE",
                None,
                True,
            )
            r = rows[0]
            aw, ep, st_name, lo = r["active_writer"], int(r["epoch"]), r["state"], bool(r["lease_open"])
            if not (aw == SIDE and st_name == "NORMAL" and lo):
                conn.rollback()
                return {"ok": True, "status": "ENQUEUE_REJECTED_FROZEN", "accepted": False, "activeWriter": aw, "epoch": ep, "state": st_name}
            _, rc, _ = exec_on(
                conn,
                "INSERT INTO " + qt + " (attempt_id, enqueued_epoch, payload_hash) VALUES (%s, %s, %s) ON CONFLICT (attempt_id) DO NOTHING",
                [attempt_id, ep, payload_hash],
                False,
            )
            conn.commit()
            return {
                "ok": True,
                "status": "ACCEPTED" if rc == 1 else "DUPLICATE_ENQUEUE",
                "accepted": bool(rc == 1),
                "queueTable": qt,
                "epoch": ep,
                "activeWriter": aw,
            }
        except Exception as e:
            conn.rollback()
            if "ENQUEUE_FENCED_" in str(e):
                return {"ok": True, "status": "ENQUEUE_REJECTED_FROZEN", "accepted": False, "triggerBlocked": True}
            return {"ok": False, "error": redact(e)}

    if op == "write_result":
        qt, rt = side_tables(SIDE)
        attempt_id = msg["attempt_id"]
        payload_hash = msg.get("payload_hash", attempt_id)
        require_queue = bool(msg.get("requireQueue", True))
        require_normal_only = bool(msg.get("requireNormalOnly", True))
        sleep_ms = float(msg.get("sleepMs", 0))
        lease_epoch = msg.get("leaseEpoch", None)
        if lease_epoch is None:
            conn0 = get_conn()
            lease_epoch = int(exec_on(conn0, "SELECT epoch FROM fence_epoch WHERE singleton = true", None, True)[0][0]["epoch"])
            conn0.commit()
        lease_epoch = int(lease_epoch)

        conn = get_conn()
        t_start = time.perf_counter()
        try:
            rows, _, lock_wait_ms = exec_on(
                conn,
                "SELECT active_writer, epoch, state, lease_open FROM fence_epoch WHERE singleton = true FOR SHARE",
                None,
                True,
            )
            r = rows[0]
            aw, ep, st_name = r["active_writer"], int(r["epoch"]), r["state"]
            fc_ms_rows, _, _ = exec_on(conn, "SELECT (EXTRACT(EPOCH FROM clock_timestamp()) * 1000.0) AS ms", None, True)
            fence_checked_ms = float(fc_ms_rows[0]["ms"])
            state_ok = (st_name == "NORMAL") if require_normal_only else (st_name in ("NORMAL", "DRAINING"))
            if not (aw == SIDE and ep == lease_epoch and state_ok):
                conn.rollback()
                record_rejection(SIDE, attempt_id, lease_epoch, aw, ep, st_name, "FENCED_WRITE_REJECTED")
                return {
                    "ok": True,
                    "status": "FENCED_WRITE_REJECTED",
                    "inserted": False,
                    "attemptId": attempt_id,
                    "observedActiveWriter": aw,
                    "observedEpoch": ep,
                    "observedState": st_name,
                    "lockWaitMs": lock_wait_ms,
                    "totalMs": (time.perf_counter() - t_start) * 1000.0,
                }

            if require_queue:
                qrows, _, _ = exec_on(conn, "SELECT status FROM " + qt + " WHERE attempt_id = %s FOR UPDATE", [attempt_id], True)
                if len(qrows) == 0:
                    conn.rollback()
                    return {"ok": True, "status": "NOT_IN_OWN_QUEUE", "inserted": False, "attemptId": attempt_id}
                if qrows[0]["status"] == "DONE":
                    conn.rollback()
                    return {"ok": True, "status": "ALREADY_DONE", "inserted": False, "attemptId": attempt_id, "lockWaitMs": lock_wait_ms}

            if sleep_ms > 0:
                exec_on(conn, "SELECT pg_sleep(%s)", [sleep_ms / 1000.0], False)

            _, rc, _ = exec_on(
                conn,
                "INSERT INTO " + rt + " (id, writer, epoch, attempt_id, payload_hash, queue_table, fence_checked_at, fence_checked_at_ms, replicated) "
                "VALUES (gen_random_uuid(), %s, %s, %s, %s, %s, clock_timestamp(), (EXTRACT(EPOCH FROM clock_timestamp()) * 1000.0), false) ON CONFLICT (attempt_id) DO NOTHING",
                [SIDE, ep, attempt_id, payload_hash, qt],
                False,
            )
            if require_queue:
                exec_on(conn, "UPDATE " + qt + " SET status = 'DONE', completed_at = clock_timestamp() WHERE attempt_id = %s", [attempt_id], False)
            conn.commit()
            return {
                "ok": True,
                "status": "COMMITTED" if rc == 1 else "IDEMPOTENT_EXISTING",
                "inserted": bool(rc == 1),
                "attemptId": attempt_id,
                "writer": SIDE,
                "epoch": ep,
                "resultTable": rt,
                "queueTable": qt if require_queue else None,
                "lockWaitMs": lock_wait_ms,
                "fenceCheckedMs": fence_checked_ms,
                "totalMs": (time.perf_counter() - t_start) * 1000.0,
            }
        except Exception as e:
            conn.rollback()
            if "RESULT_WRITE_FENCED" in str(e):
                return {"ok": True, "status": "FENCED_WRITE_REJECTED", "inserted": False, "triggerBlocked": True, "attemptId": attempt_id}
            return {"ok": False, "error": redact(e), "sqlstate": getattr(e, "sqlstate", None)}

    if op == "rogue_direct_insert":
        rt = msg.get("targetResultTable", "results_spring")
        qt = msg.get("targetQueueTable", None)
        conn = get_conn()
        try:
            if qt:
                exec_on(
                    conn,
                    "INSERT INTO " + qt + " (attempt_id, enqueued_epoch, payload_hash) VALUES (%s, %s, %s)",
                    [msg["attempt_id"], int(msg.get("epoch", 1)), "rogue"],
                    False,
                )
            else:
                exec_on(
                    conn,
                    "INSERT INTO " + rt + " (id, writer, epoch, attempt_id, payload_hash, queue_table, fence_checked_at, fence_checked_at_ms, replicated) "
                    "VALUES (gen_random_uuid(), %s, %s, %s, %s, %s, clock_timestamp(), 0, false)",
                    [msg.get("writer", "node"), int(msg.get("epoch", 1)), msg["attempt_id"], "rogue", "queue_node"],
                    False,
                )
            conn.commit()
            return {"ok": True, "committed": True}
        except Exception as e:
            conn.rollback()
            return {"ok": True, "committed": False, "error": redact(e)}

    if op == "stats":
        with _tables_lock:
            t = sorted(_tables_touched)
        with _pids_lock:
            p = sorted(_backend_pids)
        return {"ok": True, "tablesTouched": t, "backendPids": p, "side": SIDE}

    return {"ok": False, "error": "unknown op " + str(op)}


def _worker_main():
    pool = ThreadPoolExecutor(max_workers=32)
    write_lock = threading.Lock()

    def run_one(m):
        mid = m.get("id")
        try:
            res = handle_op(m)
        except Exception as e:
            res = {"ok": False, "error": redact(e)}
        out = {"id": mid}
        out.update(res)
        line = json.dumps(out, ensure_ascii=False)
        with write_lock:
            sys.stdout.write(line + "\n")
            sys.stdout.flush()

    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            msg = json.loads(line)
        except Exception:
            continue
        if msg.get("op") == "shutdown":
            with write_lock:
                sys.stdout.write(json.dumps({"id": msg.get("id"), "ok": True}) + "\n")
                sys.stdout.flush()
            break
        pool.submit(run_one, msg)
    pool.shutdown(wait=True)


if __name__ == "__main__":
    _worker_main()
`;
