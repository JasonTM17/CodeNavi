"""TC-93 tests: pure stdlib concurrency/ledger/breaker tests + opt-in PostgreSQL 17 tests."""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from decimal import Decimal
import json
import os
from pathlib import Path
import secrets
import subprocess
import sys
import threading
import time
import unittest

_TESTS = Path(__file__).resolve().parent
_SRC = _TESTS.parent / "src"
for _p in (str(_TESTS), str(_SRC)):
    if _p not in sys.path:
        sys.path.insert(0, str(_p))

_ROOT = _TESTS.parents[2]
_SUPPORT = _ROOT / "tests" / "support"
if str(_SUPPORT) not in sys.path:
    sys.path.insert(0, str(_SUPPORT))

from codenavi_tutor_index.tutor_cost_ledger import (
    SQL_INSERT_USAGE_ON_CONFLICT,
    SQL_UPDATE_RESERVE,
    InMemoryCostLedger,
    LearningFlowRunner,
    PostgresCostLedgerRepository,
    ProviderCircuitBreaker,
    STATE_CANCELLED,
    STATE_SETTLED,
    STATE_UNKNOWN,
    TutorOperationsService,
    postgresStatements,
)

from docker_image_lock import locked_image_ref

DAY = "2026-12-28"
# The suite boots the engine the stack ships, resolved from infra/docker/images.lock.json.
PG17_IMAGE = locked_image_ref("POSTGRES_IMAGE")


def _norm_sql(sql: str) -> str:
    return " ".join(sql.split())


class TestTc93BudgetAndAtomicity(unittest.TestCase):
    def test_two_real_threads_barrier_cap100_two_est60_only_one_granted(self):
        ledger = InMemoryCostLedger(100)
        barrier = threading.Barrier(2)
        results: list[dict] = []
        lock = threading.Lock()
        active_at_barrier = 0

        def worker(req_id: str) -> None:
            nonlocal active_at_barrier
            barrier.wait(timeout=5)
            res = ledger.reserve(req_id, 60, userScope="learner-tc93", day=DAY)
            with lock:
                results.append(res)

        t1 = threading.Thread(target=worker, args=("req-cap-a",))
        t2 = threading.Thread(target=worker, args=("req-cap-b",))
        t1.start()
        t2.start()
        t1.join(timeout=10)
        t2.join(timeout=10)
        self.assertFalse(t1.is_alive() or t2.is_alive())
        self.assertEqual(len(results), 2)
        granted = [r for r in results if r["reserved"] and not r["idempotentReplay"]]
        rejected = [r for r in results if not r["reserved"]]
        self.assertEqual(len(granted), 1)
        self.assertEqual(ledger.grantedCount, 1)
        self.assertEqual(len(rejected), 1)
        self.assertEqual(rejected[0]["code"], "BUDGET_CAP_EXCEEDED")
        b = ledger.budgetSnapshot(userScope="learner-tc93", day=DAY)
        self.assertEqual(b["reservedUsd"], 60.0)
        self.assertEqual(b["spentUsd"], 0.0)
        self.assertEqual(b["headroomUsd"], 40.0)
        self.assertLessEqual(b["occupiedUsd"], b["capUsd"])

    def test_parallel_duplicate_same_request_id_barrier_only_one_hold(self):
        ledger = InMemoryCostLedger(100)
        barrier = threading.Barrier(2)
        results: list[dict] = []
        lock = threading.Lock()

        def worker() -> None:
            barrier.wait(timeout=5)
            r = ledger.reserve("req-dup", 60, userScope="u-dup", day=DAY)
            with lock:
                results.append(r)

        threads = [threading.Thread(target=worker) for _ in range(2)]
        for t in threads:
            t.start()
        for t in threads:
            t.join(timeout=10)
        self.assertEqual(len(results), 2)
        self.assertTrue(all(r["reserved"] for r in results))
        self.assertEqual(sum(1 for r in results if not r["idempotentReplay"]), 1)
        self.assertEqual(sum(1 for r in results if r["idempotentReplay"]), 1)
        self.assertEqual(ledger.grantedCount, 1)
        self.assertEqual(ledger.budgetSnapshot("u-dup", DAY)["reservedUsd"], 60.0)
        for _ in range(3):
            again = ledger.reserve("req-dup", 60, userScope="u-dup", day=DAY)
            self.assertTrue(again["idempotentReplay"])
        self.assertEqual(ledger.budgetSnapshot("u-dup", DAY)["reservedUsd"], 60.0)
        self.assertEqual(len(ledger.ledgerRows()), 1)

    def test_settle_60_to_45_frees_headroom_and_idempotent(self):
        ledger = InMemoryCostLedger(100)
        ledger.reserve("req-s", 60, userScope="u1", day=DAY)
        settled = ledger.settle("req-s", 45, usage={"promptTokens": 120, "completionTokens": 80})
        self.assertEqual(settled["state"], STATE_SETTLED)
        self.assertEqual(settled["spentUsd"], 45.0)
        self.assertEqual(settled["reservedUsd"], 0.0)
        self.assertEqual(settled["headroomUsd"], 55.0)
        self.assertEqual(settled["freedHeadroomUsd"], 15.0)
        self.assertFalse(ledger.reserve("req-too-big", 60, "u1", DAY)["reserved"])
        self.assertTrue(ledger.reserve("req-fits", 50, "u1", DAY)["reserved"])
        b_after = ledger.budgetSnapshot("u1", DAY)
        again = ledger.settle("req-s", 45)
        self.assertTrue(again["idempotentReplay"])
        b_final = ledger.budgetSnapshot("u1", DAY)
        self.assertEqual(b_final["spentUsd"], b_after["spentUsd"])
        with self.assertRaises(ValueError):
            ledger.settle("req-s", 46)

    def test_unknown_pending_reconcile_no_auto_retry_and_reconcile_once(self):
        ledger = InMemoryCostLedger(100)
        provider_calls = {"n": 0}

        def timeout_provider():
            provider_calls["n"] += 1
            raise TimeoutError("socket timeout to secret.internal password=hunter2")

        res = ledger.execute("req-u", estimatedMaxUsd=60, providerCall=timeout_provider, userScope="u-unk", day=DAY)
        self.assertEqual(res["status"], STATE_UNKNOWN)
        self.assertTrue(res["needsReconcile"])
        self.assertEqual(provider_calls["n"], 1)
        b1 = ledger.budgetSnapshot("u-unk", DAY)
        self.assertEqual(b1["reservedUsd"], 60.0, "hold must remain reserved while cost unknown")
        self.assertEqual(b1["spentUsd"], 0.0)

        # Client replay and status polling never re-call provider or re-reserve.
        for _ in range(5):
            poll = ledger.reconcileStatus("req-u")
            self.assertTrue(poll["needsReconcile"])
            self.assertEqual(poll["state"], STATE_UNKNOWN)
        replay_exec = ledger.execute("req-u", estimatedMaxUsd=60, providerCall=timeout_provider, userScope="u-unk", day=DAY)
        self.assertFalse(replay_exec["providerCalled"])
        self.assertEqual(replay_exec["state"], STATE_UNKNOWN)
        self.assertTrue(replay_exec["needsReconcile"])
        self.assertEqual(provider_calls["n"], 1)
        self.assertEqual(ledger.get("req-u")["providerCallCount"], 1)
        # Another request cannot use the hold still retained in unknown state.
        self.assertFalse(ledger.reserve("req-competitor", 45, "u-unk", DAY)["reserved"])

        rec1 = ledger.reconcile("req-u", actualUsd=42)
        self.assertEqual(rec1["state"], STATE_SETTLED)
        self.assertEqual(rec1["spentUsd"], 42.0)
        self.assertEqual(rec1["reservedUsd"], 0.0)
        rec2 = ledger.reconcile("req-u", actualUsd=42)
        self.assertTrue(rec2["idempotentReplay"])
        self.assertEqual(ledger.budgetSnapshot("u-unk", DAY)["spentUsd"], 42.0)
        self.assertEqual(provider_calls["n"], 1)

        # Error code is enum-sanitized: raw host/password strings never enter ledger.
        blob = json.dumps(ledger.observabilitySnapshot(), ensure_ascii=False)
        self.assertNotIn("hunter2", blob)
        self.assertNotIn("secret.internal", blob)
        self.assertNotIn("timeout to", blob.lower())

        # Second unknown confirmed never received by provider -> release hold.
        ledger.execute("req-u2", estimatedMaxUsd=50, providerCall=timeout_provider, userScope="u-unk", day=DAY)
        self.assertEqual(ledger.budgetSnapshot("u-unk", DAY)["reservedUsd"], 50.0)
        rel = ledger.reconcile("req-u2", failedConfirmedByProvider=True)
        self.assertEqual(rel["state"], STATE_CANCELLED)
        self.assertEqual(rel["reservedUsd"], 0.0)
        self.assertEqual(rel["spentUsd"], 42.0)
        with self.assertRaises(ValueError):
            ledger.reconcile("req-u2")  # already cancelled without explicit repeat decision is rejected

    def test_reconcile_requires_explicit_decision(self):
        ledger = InMemoryCostLedger(100)
        ledger.reserve("req-r", 30, "u", DAY)
        with self.assertRaises(ValueError):
            ledger.reconcile("req-r")

    def test_cancel_before_send_releases_hold_and_zero_provider_calls(self):
        ledger = InMemoryCostLedger(100)
        calls = {"n": 0}

        def prov():
            calls["n"] += 1
            return {"actualUsd": 10}

        res = ledger.execute("req-c1", estimatedMaxUsd=60, providerCall=prov, userScope="u-c", day=DAY, cancelBeforeSendFlag=True)
        self.assertTrue(res["cancelled"])
        self.assertFalse(res["providerCalled"])
        self.assertEqual(calls["n"], 0)
        self.assertEqual(ledger.providerCallCount, 0)
        self.assertEqual(ledger.budgetSnapshot("u-c", DAY)["reservedUsd"], 0.0)

        r2 = ledger.reserve("req-c2", 60, "u-c", DAY)
        self.assertTrue(r2["reserved"])
        c2 = ledger.cancelBeforeSend("req-c2")
        self.assertTrue(c2["cancelled"])
        self.assertEqual(ledger.budgetSnapshot("u-c", DAY)["headroomUsd"], 100.0)
        self.assertEqual(ledger.cancelBeforeSend("req-c2")["idempotentReplay"], True)

    def test_daily_budget_exhausted_next_day_and_per_user_scope(self):
        ledger = InMemoryCostLedger(100)
        ledger.reserve("d1", 100, "user-a", DAY)
        ledger.settle("d1", 100)
        exhausted = ledger.reserve("d2", 1, "user-a", DAY)
        self.assertFalse(exhausted["reserved"])
        self.assertEqual(exhausted["code"], "DAILY_BUDGET_EXHAUSTED")
        # Different day has fresh daily budget; different user has separate budget key.
        self.assertTrue(ledger.reserve("d3", 60, "user-a", "2026-12-29")["reserved"])
        self.assertTrue(ledger.reserve("d4", 60, "user-b", DAY)["reserved"])
        b_a = ledger.budgetSnapshot("user-a", DAY)
        self.assertEqual(b_a["spentUsd"], 100.0)
        self.assertEqual(b_a["reservedUsd"], 0.0)
        # Per-turn max cap independent of daily cap.
        capped_turn = InMemoryCostLedger(1000, perTurnMaxUsd=30)
        t = capped_turn.reserve("turn-too-big", 60, "u", DAY)
        self.assertEqual(t["code"], "TURN_LIMIT_EXCEEDED")
        self.assertEqual(capped_turn.budgetSnapshot("u", DAY)["reservedUsd"], 0.0)

    def test_rate_limits_user_and_global_retry_after_no_hold(self):
        ledger = InMemoryCostLedger(1000, maxRequestsPerUserPerDay=2, maxRequestsGlobalPerDay=3)
        self.assertTrue(ledger.reserve("r1", 10, "ua", DAY)["reserved"])
        self.assertTrue(ledger.reserve("r2", 10, "ua", DAY)["reserved"])
        limited_user = ledger.reserve("r3", 10, "ua", DAY)
        self.assertFalse(limited_user["reserved"])
        self.assertEqual(limited_user["code"], "RATE_LIMITED")
        self.assertIsInstance(limited_user["retryAfterSeconds"], int)
        self.assertGreater(limited_user["retryAfterSeconds"], 0)
        self.assertEqual(limited_user["holdAddedUsd"], 0.0)
        self.assertTrue(ledger.reserve("r4", 10, "ub", DAY)["reserved"])
        limited_global = ledger.reserve("r5", 10, "uc", DAY)
        self.assertEqual(limited_global["code"], "RATE_LIMITED")
        self.assertGreater(limited_global["retryAfterSeconds"], 0)
        self.assertEqual(ledger.budgetSnapshot("ua", DAY)["reservedUsd"], 20.0)
        self.assertEqual(ledger.budgetSnapshot("ub", DAY)["reservedUsd"], 10.0)
        self.assertEqual(ledger.budgetSnapshot("uc", DAY)["reservedUsd"], 0.0)

    def test_estimate_failure_never_calls_provider_and_p95_tokens_metrics(self):
        ledger = InMemoryCostLedger(100)
        calls = {"n": 0}

        def bad_est():
            raise RuntimeError("estimator down")

        def prov():
            calls["n"] += 1
            return {"actualUsd": 10}

        out = ledger.execute("est-fail", estimateFn=bad_est, providerCall=prov, userScope="u", day=DAY)
        self.assertEqual(out["code"], "ESTIMATION_FAILED")
        self.assertFalse(out["providerCalled"])
        self.assertEqual(calls["n"], 0)
        self.assertIsNone(ledger.get("est-fail"))

        for i in range(100):
            ledger.recordLatency(10.0 * (i + 1), step="model_generate")
        ledger.reserve("tok", 10, "u", DAY)
        ledger.settle("tok", 7.5, usage={"promptTokens": 200, "completionTokens": 100})
        snap = ledger.observabilitySnapshot()
        self.assertEqual(snap["p95Ms"], 950.0)
        self.assertEqual(snap["promptTokens"], 200)
        self.assertEqual(snap["completionTokens"], 100)
        self.assertIn("model_generate", snap["stepP95Ms"])
        self.assertGreaterEqual(snap["alertCount"], 0)


class TestTc93CircuitBreakerAndFlowIsolation(unittest.TestCase):
    def test_breaker_threshold_cooldown_half_open_one_probe_fake_clock(self):
        now = [1_000_000]
        br = ProviderCircuitBreaker(failureThreshold=2, cooldownMs=5_000, clockMs=lambda: now[0])
        self.assertTrue(br.allowRequest())
        br.recordFailure()
        self.assertEqual(br.state, "closed")
        br.recordFailure()
        self.assertEqual(br.state, "open")
        now[0] += 4_999
        self.assertEqual(br.try_acquire()["code"], "CIRCUIT_OPEN")
        now[0] += 1
        p1 = br.try_acquire()
        self.assertTrue(p1["allowed"] and p1["probe"] and br.state == "half_open")
        p2 = br.try_acquire()
        self.assertFalse(p2["allowed"])
        self.assertEqual(p2["code"], "CIRCUIT_HALF_OPEN_BUSY")
        br.recordFailure()
        self.assertEqual(br.state, "open")
        now[0] += 5_000
        p3 = br.try_acquire()
        self.assertTrue(p3["allowed"] and p3["probe"])
        br.recordSuccess()
        self.assertEqual(br.state, "closed")
        self.assertEqual(br.consecutiveFailures, 0)

    def test_provider_disabled_run_submit_100_percent_zero_ai_calls(self):
        ledger = InMemoryCostLedger(100)
        svc = TutorOperationsService(ledger, ProviderCircuitBreaker(failureThreshold=2), providerEnabled=False)
        ai_calls = {"n": 0}

        def real_like_provider():
            ai_calls["n"] += 1
            return {"actualUsd": 5}

        for _ in range(5):
            for p in ("algorithm", "sql", "patterns", "system-design"):
                fb = svc.askTutor(p, f"req-{p}-{_}", estimatedMaxUsd=20, providerCall=real_like_provider)
                self.assertEqual(fb["origin"], "author_fallback")
                self.assertEqual(fb["mode"], "staticHint")
                self.assertFalse(fb["providerCalled"])
        self.assertEqual(ai_calls["n"], 0)
        self.assertEqual(ledger.grantedCount, 0)

        run_ok = submit_ok = 0
        for _ in range(25):
            for p in ("algorithm", "sql", "patterns", "system-design"):
                if svc.submitLearningFlow(p, "run")["runOk"]:
                    run_ok += 1
                if svc.submitLearningFlow(p, "submit")["submitOk"]:
                    submit_ok += 1
        self.assertEqual(run_ok, 100)
        self.assertEqual(submit_ok, 100)
        self.assertEqual(ai_calls["n"], 0)

        # Now open breaker via consecutive provider failures; still static fallback + flow works.
        svc.providerEnabled = True
        svc.providerEnabled = True

        def failing():
            ai_calls["n"] += 1
            raise ConnectionError("connection refused")

        svc.askTutor("algorithm", "fail-1", estimatedMaxUsd=10, providerCall=failing)
        svc.askTutor("algorithm", "fail-2", estimatedMaxUsd=10, providerCall=failing)
        self.assertEqual(svc.breaker.state, "open")
        before = ai_calls["n"]
        fb = svc.askTutor("sql", "after-open", estimatedMaxUsd=10, providerCall=failing)
        self.assertEqual(fb["code"], "CIRCUIT_OPEN")
        self.assertEqual(ai_calls["n"], before)
        self.assertTrue(svc.submitLearningFlow("sql", "submit")["ok"])

    def test_unknown_duplicate_via_service_no_retry_and_hold_intact(self):
        ledger = InMemoryCostLedger(100)
        svc = TutorOperationsService(ledger, providerEnabled=True)
        calls = {"n": 0}

        def timeout_prov():
            calls["n"] += 1
            raise TimeoutError("timed out after send")

        first = svc.askTutor("algorithm", "same-req-id", estimatedMaxUsd=60, providerCall=timeout_prov, userScope="u-svc", day=DAY)
        self.assertEqual(first["status"], STATE_UNKNOWN)
        self.assertTrue(first["needsReconcile"])
        second = svc.askTutor("algorithm", "same-req-id", estimatedMaxUsd=60, providerCall=timeout_prov, userScope="u-svc", day=DAY)
        self.assertFalse(second["providerCalled"])
        self.assertEqual(second["state"], STATE_UNKNOWN)
        self.assertTrue(second["needsReconcile"])
        self.assertEqual(calls["n"], 1)
        self.assertEqual(ledger.budgetSnapshot("u-svc", DAY)["reservedUsd"], 60.0)

    def test_half_open_budget_rejection_releases_probe_permit(self):
        ledger = InMemoryCostLedger(50)
        ledger.reserve("fill-budget", 50, "u-h", DAY)
        now = [0]
        br = ProviderCircuitBreaker(failureThreshold=1, cooldownMs=100, clockMs=lambda: now[0])
        br.recordFailure()
        now[0] = 100
        svc = TutorOperationsService(ledger, br, providerEnabled=True)
        out = svc.askTutor("algorithm", "probe-rejected-budget", estimatedMaxUsd=20, providerCall=lambda: {"actualUsd": 5}, userScope="u-h", day=DAY)
        self.assertFalse(out.get("providerCalled", False))
        self.assertFalse(br.halfOpenInFlight)
        self.assertEqual(br.state, "half_open")


class TestTc93EvidenceFixture(unittest.TestCase):
    def test_deterministic_fixture_matches_live_pure_module_run(self):
        fx = json.loads((_TESTS.parent / "fixtures" / "tutor-ops-93-94-100-evidence.json").read_text(encoding="utf-8"))
        sec = fx["tc93"]
        self.assertEqual(sec["sequentialCap100TwoEst60"]["grantedCount"], 1)
        self.assertEqual(sec["sequentialCap100TwoEst60"]["second"]["code"], "BUDGET_CAP_EXCEEDED")
        self.assertEqual(sec["duplicateRequestId"]["reservedUsd"], 60.0)
        self.assertEqual(sec["settle60to45"]["freedHeadroomUsd"], 15.0)
        self.assertTrue(sec["settle60to45"]["nextEst50Accepted"])
        self.assertFalse(sec["settle60to45"]["nextEst60Accepted"])
        unk = sec["unknownPendingReconcile"]
        self.assertEqual(unk["providerCallsAfter5PollsAnd2Replays"], 1)
        self.assertEqual(unk["reservedUsdStillHeldBeforeReconcile"], 60.0)
        self.assertEqual(sec["circuitBreakerStates"], ["closed", "closed", "open", "half_open", "closed"])


class _DisposablePg17:
    """Owns exactly one cn-tutor93 container, removed with rm --force --volumes in finally."""

    def __init__(self) -> None:
        self.token = secrets.token_hex(8)
        self.name = "cn-tutor93-" + secrets.token_hex(4)
        self.container_id = ""
        self.port = 0
        self.startupSeconds = 0.0

    def _connect(self):
        import psycopg  # lazy: only in opt-in PG17 run
        from psycopg.rows import dict_row

        return psycopg.connect(
            host="127.0.0.1",
            port=self.port,
            dbname="postgres",
            user="postgres",
            autocommit=True,
            connect_timeout=3,
            sslmode="disable",
            row_factory=dict_row,
        )

    def __enter__(self) -> "_DisposablePg17":
        t0 = time.monotonic()
        try:
            out = subprocess.check_output(
                [
                    "docker",
                    "run",
                    "-d",
                    "--name",
                    self.name,
                    "--label",
                    f"io.codenavi.tc93={self.token}",
                    "-e",
                    "POSTGRES_USER=postgres",
                    "-e",
                    "POSTGRES_DB=postgres",
                    "-e",
                    "POSTGRES_HOST_AUTH_METHOD=trust",
                    "-p",
                    "127.0.0.1::5432",
                    PG17_IMAGE,
                ],
                text=True,
                timeout=60,
            ).strip()
            self.container_id = out
            lbl = subprocess.check_output(
                ["docker", "inspect", "--format", f'{{{{ index .Config.Labels "io.codenavi.tc93" }}}}', self.container_id],
                text=True,
                timeout=20,
            ).strip()
            if lbl != self.token:
                raise RuntimeError("container label mismatch")
            port_out = subprocess.check_output(["docker", "port", self.container_id, "5432/tcp"], text=True, timeout=20).strip().splitlines()[0]
            host, port_s = port_out.rsplit(":", 1)
            self.port = int(port_s.strip())
            if self.port == 8888 or self.port <= 0:
                raise RuntimeError(f"forbidden or invalid port: {self.port}")
            deadline = time.monotonic() + 60
            ready = False
            while time.monotonic() < deadline:
                pg_ready = subprocess.run(
                    ["docker", "exec", self.container_id, "pg_isready", "-U", "postgres", "-d", "postgres"],
                    capture_output=True,
                    timeout=10,
                ).returncode == 0
                if pg_ready:
                    try:
                        with self._connect() as conn:
                            with conn.cursor() as cur:
                                cur.execute("SELECT pg_is_in_recovery() AS rec")
                                if cur.fetchone()["rec"] is False:
                                    ready = True
                                    break
                    except Exception:
                        pass
                time.sleep(0.25)
            if not ready:
                raise RuntimeError("PostgreSQL 17 container did not become ready in time")
            self.startupSeconds = round(time.monotonic() - t0, 3)
            return self
        except Exception:
            self.stop()
            raise

    def __exit__(self, exc_type, exc, tb) -> None:
        self.stop()

    def stop(self) -> None:
        if self.container_id:
            try:
                subprocess.run(["docker", "rm", "--force", "--volumes", self.container_id], capture_output=True, timeout=60, check=True)
            finally:
                self.container_id = ""
        remaining = subprocess.check_output(
            ["docker", "ps", "-aq", "--filter", f"label=io.codenavi.tc93={self.token}"],
            text=True,
            timeout=20,
        ).strip()
        if remaining:
            raise RuntimeError("owned PG17 container was not removed")


@unittest.skipUnless(os.environ.get("CODENAVI_TUTOR_OPS_DOCKER") == "1", "opt-in PostgreSQL 17 container test (set CODENAVI_TUTOR_OPS_DOCKER=1)")
class TestTc93Postgres17AtomicLedger(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.pg = _DisposablePg17()
        cls.pg.__enter__()
        cls.repo = PostgresCostLedgerRepository(connectFactory=lambda ac=False: cls._open(ac))
        cls.repo.initializeSchema()

    @staticmethod
    def _open(autocommit: bool = False):
        import psycopg
        from psycopg.rows import dict_row

        return psycopg.connect(
            host="127.0.0.1",
            port=TestTc93Postgres17AtomicLedger.pg.port,
            dbname="postgres",
            user="postgres",
            autocommit=autocommit,
            connect_timeout=10,
            sslmode="disable",
            row_factory=dict_row,
        )

    @classmethod
    def tearDownClass(cls):
        pg = getattr(cls, "pg", None)
        if pg is not None:
            pg.stop()

    def setUp(self):
        self.repo.truncateAll()
        self.repo.ensureBudget(DAY, "scope-pg", 100)

    def test_pg17_schema_constraints_and_required_sql_shape(self):
        conn = self.repo.openConnection()
        try:
            with conn.cursor() as cur:
                cur.execute("SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conrelid IN ('tutor.daily_budgets'::regclass, 'tutor.usage_ledger'::regclass)")
                defs = [r["def"] for r in cur.fetchall()]
                cur.execute("SELECT data_type FROM information_schema.columns WHERE table_schema='tutor' AND table_name='daily_budgets' AND column_name IN ('cap_usd','spent_usd','reserved_usd')")
                types = {r["data_type"] for r in cur.fetchall()}
            conn.rollback()
        finally:
            conn.close()
        self.assertEqual(types, {"numeric"})
        self.assertTrue(any("UNIQUE (request_id)" in d for d in defs), defs)
        self.assertTrue(any("CHECK" in d and "spent_usd >=" in d and "reserved_usd >=" in d for d in defs), defs)
        self.assertTrue(any("PRIMARY KEY (budget_day, scope_key)" in d for d in defs), defs)

        u_norm = _norm_sql(SQL_UPDATE_RESERVE)
        self.assertIn("UPDATE tutor.daily_budgets SET reserved_usd = reserved_usd + %(est)s", u_norm)
        self.assertIn("WHERE budget_day = %(day)s AND scope_key = %(scope)s AND spent_usd + reserved_usd + %(est)s <= cap_usd RETURNING *", u_norm)
        i_norm = _norm_sql(SQL_INSERT_USAGE_ON_CONFLICT)
        self.assertIn("INSERT INTO tutor.usage_ledger", i_norm)
        self.assertIn("ON CONFLICT (request_id) DO NOTHING", i_norm)
        self.assertIn("daily_budgets", postgresStatements()["releaseHold"])

        import psycopg
        conn = self.repo.openConnection()
        try:
            with self.assertRaises(psycopg.errors.CheckViolation):
                with conn.cursor() as cur:
                    cur.execute("UPDATE tutor.daily_budgets SET reserved_usd = -1 WHERE scope_key = 'scope-pg'")
            conn.rollback()
        finally:
            conn.close()

    def test_pg17_two_independent_connections_barrier_60_on_cap100(self):
        c1 = self.repo.openConnection()
        c2 = self.repo.openConnection()
        self.assertFalse(c1.closed)
        self.assertFalse(c2.closed)
        self.assertIsNot(c1, c2)
        barrier = threading.Barrier(2)
        results = []
        lock = threading.Lock()

        def worker(conn, req):
            barrier.wait(timeout=10)
            r = self.repo.reserve(req, 60, DAY, "scope-pg", connection=conn)
            with lock:
                results.append(r)

        try:
            with ThreadPoolExecutor(max_workers=2) as pool:
                futs = [pool.submit(worker, c1, "pg-race-a"), pool.submit(worker, c2, "pg-race-b")]
                for f in futs:
                    f.result(timeout=20)
        finally:
            c1.close()
            c2.close()

        self.assertEqual(len(results), 2)
        ok = [r for r in results if r["reserved"] and not r["idempotentReplay"]]
        bad = [r for r in results if not r["reserved"]]
        self.assertEqual(len(ok), 1)
        self.assertEqual(len(bad), 1)
        self.assertEqual(bad[0]["code"], "BUDGET_CAP_EXCEEDED")
        b = self.repo.getBudget(DAY, "scope-pg")
        self.assertEqual(b["reserved_usd"], Decimal("60.000000"))
        self.assertEqual(b["spent_usd"], Decimal("0.000000"))
        self.assertEqual(self.repo.countLedgerRows(), 1)

    def test_pg17_parallel_duplicate_with_ample_cap_rollback_and_sequential_replay(self):
        self.repo.ensureBudget(DAY, "scope-dup", 200)
        c1 = self.repo.openConnection()
        c2 = self.repo.openConnection()
        barrier = threading.Barrier(2)
        results = []
        lock = threading.Lock()

        def worker(conn):
            barrier.wait(timeout=10)
            r = self.repo.reserve("req-pg-dup", 60, DAY, "scope-dup", connection=conn)
            with lock:
                results.append(r)

        try:
            with ThreadPoolExecutor(max_workers=2) as pool:
                futs = [pool.submit(worker, c1), pool.submit(worker, c2)]
                for f in futs:
                    f.result(timeout=20)
        finally:
            c1.close()
            c2.close()

        self.assertEqual(sum(1 for r in results if not r["idempotentReplay"]), 1)
        replays = [r for r in results if r["idempotentReplay"]]
        self.assertEqual(len(replays), 1)
        self.assertTrue(replays[0]["rollbackUndidDuplicateBudgetBump"])
        b = self.repo.getBudget(DAY, "scope-dup")
        self.assertEqual(b["reserved_usd"], Decimal("60.000000"), "ROLLBACK must undo second UPDATE even when cap=200")
        seq = self.repo.reserve("req-pg-dup", 60, DAY, "scope-dup")
        self.assertTrue(seq["idempotentReplay"])
        self.assertEqual(self.repo.getBudget(DAY, "scope-dup")["reserved_usd"], Decimal("60.000000"))
        self.assertEqual(self.repo.countLedgerRows(), 1)

    def test_pg17_settle_decimal_exact_headroom_and_idempotent_once(self):
        r = self.repo.reserve("pg-settle", Decimal("60"), DAY, "scope-pg")
        self.assertTrue(r["reserved"])
        s1 = self.repo.settle("pg-settle", Decimal("45.123456"), usageTokens=210)
        self.assertEqual(s1["actual_usd"], Decimal("45.123456"))
        b = self.repo.getBudget(DAY, "scope-pg")
        self.assertEqual(b["spent_usd"], Decimal("45.123456"))
        self.assertEqual(b["reserved_usd"], Decimal("0.000000"))
        self.assertEqual(b["headroomUsd"], round(100.0 - 45.123456, 6))
        s2 = self.repo.settle("pg-settle", Decimal("45.123456"))
        self.assertTrue(s2["idempotentReplay"])
        self.assertEqual(self.repo.getBudget(DAY, "scope-pg")["spent_usd"], Decimal("45.123456"))
        with self.assertRaises(ValueError):
            self.repo.settle("pg-settle", Decimal("46"))

        # Exact 60 -> 45 case: headroom 55, est=60 rejected, est=50 succeeds.
        self.repo.truncateAll()
        self.repo.ensureBudget(DAY, "scope-55", 100)
        self.repo.reserve("req-60", 60, DAY, "scope-55")
        self.repo.settle("req-60", 45)
        b55 = self.repo.getBudget(DAY, "scope-55")
        self.assertEqual((b55["spent_usd"], b55["reserved_usd"], b55["headroomUsd"]), (Decimal("45.000000"), Decimal("0.000000"), 55.0))
        self.assertFalse(self.repo.reserve("req-60-next", 60, DAY, "scope-55")["reserved"])
        self.assertTrue(self.repo.reserve("req-50-next", 50, DAY, "scope-55")["reserved"])

    def test_pg17_unknown_hold_blocks_new_spend_and_reconcile_idempotent(self):
        self.repo.reserve("pg-unk", 60, DAY, "scope-pg")
        self.repo.markProviderSent("pg-unk")
        u = self.repo.markUnknown("pg-unk", "PROVIDER_TIMEOUT_AFTER_SEND")
        self.assertEqual(u["state"], STATE_UNKNOWN)
        b_u = self.repo.getBudget(DAY, "scope-pg")
        self.assertEqual(b_u["reserved_usd"], Decimal("60.000000"))
        self.assertFalse(self.repo.reserve("pg-after-unk", 45, DAY, "scope-pg")["reserved"])
        u_again = self.repo.markUnknown("pg-unk")
        self.assertTrue(u_again["idempotentReplay"])
        self.repo.markProviderSent("pg-unk")  # must not increment or change unknown state
        self.assertEqual(self.repo.getLedgerRow("pg-unk")["provider_call_count"], 1)

        rec1 = self.repo.reconcile("pg-unk", actualUsd=Decimal("42.250000"))
        self.assertEqual(rec1["state"], STATE_SETTLED)
        b1 = self.repo.getBudget(DAY, "scope-pg")
        self.assertEqual(b1["spent_usd"], Decimal("42.250000"))
        self.assertEqual(b1["reserved_usd"], Decimal("0.000000"))
        rec2 = self.repo.reconcile("pg-unk", actualUsd=Decimal("42.250000"))
        self.assertTrue(rec2["idempotentReplay"])
        self.assertEqual(self.repo.getBudget(DAY, "scope-pg")["spent_usd"], Decimal("42.250000"))

    def test_pg17_reconcile_not_received_and_cancel_before_send_release(self):
        self.repo.reserve("pg-rel-a", 30, DAY, "scope-pg")
        self.repo.reserve("pg-rel-b", 20, DAY, "scope-pg")
        self.assertEqual(self.repo.getBudget(DAY, "scope-pg")["reserved_usd"], Decimal("50.000000"))
        self.repo.markProviderSent("pg-rel-a")
        self.repo.markUnknown("pg-rel-a")
        rel_a = self.repo.reconcile("pg-rel-a", failedConfirmedByProvider=True)
        self.assertEqual(rel_a["state"], STATE_CANCELLED)
        self.assertEqual(self.repo.getBudget(DAY, "scope-pg")["reserved_usd"], Decimal("20.000000"))
        rel_a2 = self.repo.reconcile("pg-rel-a", failedConfirmedByProvider=True)
        self.assertTrue(rel_a2["idempotentReplay"])

        c_b = self.repo.cancelBeforeSend("pg-rel-b")
        self.assertTrue(c_b["cancelled"])
        self.assertEqual(c_b["row"]["provider_call_count"], 0)
        b_end = self.repo.getBudget(DAY, "scope-pg")
        self.assertEqual(b_end["reserved_usd"], Decimal("0.000000"))
        self.assertEqual(b_end["spent_usd"], Decimal("0.000000"))
