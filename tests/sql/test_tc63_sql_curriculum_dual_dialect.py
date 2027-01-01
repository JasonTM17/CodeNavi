"""Phase 63 / TC-63: dual-dialect SQL curriculum verification (32 problems x 2 engines).

Default discovery runs pure catalog, gate, draft-state-model and read-only
metadata tests only and skips the Docker class. Opt-in live run:

    $env:CODENAVI_SQL_TC63_DOCKER='1'

The live suite creates exactly 64 dedicated ``Slot`` containers for the 64
``(levelId, dialect)`` pairs (never reusing a slot across problems or dialects),
runs the real native drivers + AST policy + comparator, and cross-checks one
problem on each dialect through the unmodified ``execute_job`` pipeline.

Draft tests here verify a client-side state model only; the real web UI is
NOT_RUN by this file.
"""
from __future__ import annotations

from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
import hashlib
import importlib
import json
import math
import os
from pathlib import Path
import re
import statistics
import subprocess
import sys
import tempfile
import threading
import time
import unittest

ROOT = Path(__file__).resolve().parents[2]
SQL_SRC = ROOT / "workers" / "sql" / "src"
if str(SQL_SRC) not in sys.path:
    sys.path.insert(0, str(SQL_SRC))

from codenavi_sql.certification.integration import manifest_job
from codenavi_sql.contracts.codec import parse_table
from codenavi_sql.contracts.errors import ConfigurationError, JudgeError
from codenavi_sql.contracts.payload import SqlSpec
from codenavi_sql.contracts.protocol import VERDICTS
from codenavi_sql.execution.executor import execute_job
from codenavi_sql.execution.drivers.common import wait_ready
from codenavi_sql.execution.policy import validate_sql, warm_parser
from codenavi_sql.execution.slots import Slot, SlotConfig, preflight
from codenavi_sql.grading.comparator import compare

_SUPPORT = ROOT / "tests" / "support"
if str(_SUPPORT) not in sys.path:
    sys.path.insert(0, str(_SUPPORT))

from docker_image_lock import locked_image_ref

DIALECTS = ("postgresql", "mysql")
SQL_ROOT = ROOT / "content" / "problems" / "sql"
CAMPAIGN_FILE = ROOT / "content" / "game" / "campaign.json"
REPORTS_DIR = ROOT / "artifacts" / "reports"
EVIDENCE_JSON = REPORTS_DIR / "tc-63-sql-curriculum-results.json"

# Derived from infra/docker/images.lock.json (never re-typed here) so the suite boots the images
# the stack ships.
PINNED_IMAGES = {
    "postgresql": locked_image_ref("CODENAVI_SQL_SANDBOX_PG_IMAGE"),
    "mysql": locked_image_ref("CODENAVI_SQL_SANDBOX_MYSQL_IMAGE"),
}
DOCKER_ENV = "CODENAVI_SQL_TC63_DOCKER"
DDL_TABLE_RE = re.compile(
    r"\bCREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?[\"`]?([a-zA-Z_][a-zA-Z0-9_]*)",
    re.IGNORECASE,
)


def _lf_bytes(path: Path) -> bytes:
    return path.read_bytes().replace(b"\r\n", b"\n")


def _lf_text(path: Path) -> str:
    return _lf_bytes(path).decode("utf-8")


def _sha256_lf(path: Path) -> str:
    return hashlib.sha256(_lf_bytes(path)).hexdigest()


def _load_manifests() -> list[dict]:
    entries = []
    for path in sorted(SQL_ROOT.glob("*/manifest.json")):
        manifest = json.loads(_lf_text(path))
        entries.append({
            "slug": path.parent.name,
            "dir": path.parent,
            "path": path,
            "manifest": manifest,
            "sha256": _sha256_lf(path),
        })
    return entries


def _campaign_sql_levels() -> tuple[list[dict], list[dict]]:
    campaign = json.loads(_lf_text(CAMPAIGN_FILE))
    sql_levels = [level for level in campaign["levels"] if level.get("pillar") == "sql"]
    sql_worlds = [world for world in campaign["worlds"] if world.get("pillar") == "sql"]
    return sql_levels, sql_worlds


def _to_dataset(testcase: dict, dialect: str) -> dict:
    return {
        "id": testcase["id"],
        "visibility": "hidden" if testcase["hidden"] else "public",
        "schema": list(testcase["input"][dialect]["schema"]),
        "seed": list(testcase["input"][dialect]["seed"]),
        "expected": testcase["expected"][dialect],
    }


def evaluate_pair_certification(
    oracle_verdicts: list[str],
    mutant_verdicts: list[str],
    mutant_expected_verdict: str = "WA",
) -> dict:
    """Pure certification gate for one ``(levelId, dialect)`` pair.

    Certified iff oracle verdicts are non-empty and all ``AC``, no mutant verdict
    is ``AC`` (a wrong variant leaked as correct), and at least one mutant verdict
    equals ``mutant_expected_verdict`` (``WA`` by default). Inputs are never mutated.
    """
    oracle = list(oracle_verdicts) if oracle_verdicts is not None else []
    mutants = list(mutant_verdicts) if mutant_verdicts is not None else []
    oracle_ok = bool(oracle) and all(v == "AC" for v in oracle)
    mutant_counts = dict(sorted(Counter(mutants).items()))
    has_passed_mutant = any(v == "AC" for v in mutants)
    has_expected_mutant = any(v == mutant_expected_verdict for v in mutants)
    rejection_note = None

    if has_passed_mutant:
        certified, block_reason = False, "WRONG_VARIANT_PASSED"
    elif not oracle_ok:
        certified, block_reason = False, "ORACLE_NOT_ACCEPTED"
    elif not has_expected_mutant:
        certified, block_reason = False, "NO_EXPECTED_MUTANT_REJECTION"
        if not mutants:
            rejection_note = (
                "No mutant verdicts recorded; at least one mutant rejected with the expected "
                "verdict is required (none leaked as AC)."
            )
        else:
            rejection_note = (
                f"All {len(mutants)} mutant(s) were rejected without verdict "
                f"{mutant_expected_verdict!r} (verdict distribution {mutant_counts}); non-WA "
                "rejection codes such as RE/CE show execution/policy failure rather than result "
                "mismatch, so they do not satisfy the WA requirement (though no mutant leaked as AC)."
            )
    else:
        certified, block_reason = True, None

    return {
        "certified": certified,
        "blockReason": block_reason,
        "oracleOk": oracle_ok,
        "oracleCount": len(oracle),
        "oracleVerdictCounts": dict(sorted(Counter(oracle).items())),
        "mutantsRun": len(mutants),
        "mutantVerdictCounts": mutant_counts,
        "mutantExpectedVerdict": mutant_expected_verdict,
        "rejectionNote": rejection_note,
    }


class DialectDraftModel:
    """Client-side draft state model keyed by ``(levelId, dialect)``.

    Draft retention only: switching dialect or level never invokes a SQL engine
    and never overwrites another key's draft (``implicit_runs`` remains 0).
    """

    def __init__(self, initial: dict[tuple[str, str], str] | None = None) -> None:
        self.drafts: dict[tuple[str, str], str] = {}
        for (level_id, dialect), text in (initial or {}).items():
            self.drafts[(str(level_id), dialect)] = text
        self.active_level: str | None = None
        self.active_dialect: str = "postgresql"
        self.implicit_runs: int = 0

    def open_level(self, level_id: str) -> str:
        self.active_level = str(level_id)
        key = (self.active_level, self.active_dialect)
        self.drafts.setdefault(key, "")
        return self.drafts[key]

    def switch_dialect(self, dialect: str) -> str:
        if dialect not in DIALECTS:
            raise ValueError("UNSUPPORTED_DIALECT")
        self.active_dialect = dialect
        if self.active_level is None:
            return ""
        key = (self.active_level, self.active_dialect)
        self.drafts.setdefault(key, "")
        return self.drafts[key]

    def write_draft(self, text: str) -> None:
        if self.active_level is None:
            raise ValueError("NO_ACTIVE_LEVEL")
        self.drafts[(self.active_level, self.active_dialect)] = str(text)

    def current_draft(self) -> str:
        if self.active_level is None:
            return ""
        return self.drafts.get((self.active_level, self.active_dialect), "")


class Tc63CurriculumPureTests(unittest.TestCase):
    """Pure tests: no Docker daemon access, no writes to repository files."""

    @classmethod
    def setUpClass(cls):
        cls.entries = _load_manifests()
        cls.by_slug = {entry["slug"]: entry for entry in cls.entries}
        cls.sql_levels, cls.sql_worlds = _campaign_sql_levels()

    def test_catalog_32_manifests_and_campaign_32_levels(self):
        self.assertEqual(len(self.entries), 32)
        self.assertEqual(len(self.by_slug), 32)
        self.assertEqual(len(list(SQL_ROOT.glob("*/problem.json"))), 0)
        expected_slugs = [f"{index:02d}-" for index in range(1, 33)]
        for prefix, entry in zip(expected_slugs, self.entries):
            self.assertTrue(entry["slug"].startswith(prefix), entry["slug"])

        self.assertEqual(len(self.sql_levels), 32)
        self.assertEqual(len({level["levelId"] for level in self.sql_levels}), 32)
        self.assertEqual(len({level["slug"] for level in self.sql_levels}), 32)
        self.assertEqual({level["slug"] for level in self.sql_levels}, set(self.by_slug))
        self.assertTrue(all(level["track"] == "sql" for level in self.sql_levels))
        self.assertTrue(all(level["status"] == "published" for level in self.sql_levels))

        worlds_by_id = {world["id"]: world for world in self.sql_worlds}
        self.assertEqual(set(worlds_by_id), {"sql-1-analytics", "sql-2-advanced"})
        world1_levels = sorted(
            (level for level in self.sql_levels if level["worldId"] == "sql-1-analytics"),
            key=lambda level: int(level["levelId"]),
        )
        world2_levels = sorted(
            (level for level in self.sql_levels if level["worldId"] == "sql-2-advanced"),
            key=lambda level: int(level["levelId"]),
        )
        self.assertEqual(len(world1_levels), 20)
        self.assertEqual(len(world2_levels), 12)
        self.assertEqual([level["levelId"] for level in world1_levels], [str(i) for i in range(21, 41)])
        self.assertEqual([level["levelId"] for level in world2_levels], [str(i) for i in range(80, 92)])
        # maxStars lives on campaign world objects (levels carry budget, not maxStars).
        self.assertEqual(worlds_by_id["sql-1-analytics"]["maxStars"], 60)
        self.assertEqual(worlds_by_id["sql-2-advanced"]["maxStars"], 36)
        self.assertEqual(20 * 3, worlds_by_id["sql-1-analytics"]["maxStars"])
        self.assertEqual(12 * 3, worlds_by_id["sql-2-advanced"]["maxStars"])
        self.assertEqual(
            sorted((level["levelId"] for level in world1_levels if level.get("isBoss")), key=int),
            ["30", "40"],
        )
        self.assertEqual(
            [level["levelId"] for level in world2_levels if level.get("isBoss")],
            ["91"],
        )

        for entry in self.entries:
            manifest = entry["manifest"]
            self.assertEqual(manifest["mode"], "sql_query")
            self.assertEqual(manifest["runtimes"], ["postgresql", "mysql"])
            self.assertIsInstance(manifest["contractVersion"], int)
            self.assertIsInstance(manifest.get("tags"), list)
            self.assertTrue(manifest["tags"])
            self.assertIsInstance(manifest["starterCode"], dict)
            for dialect in DIALECTS:
                self.assertIsInstance(manifest["referenceSolutions"][dialect], str)
                self.assertTrue(manifest["referenceSolutions"][dialect].strip())
                mutants = manifest["mutantSolutions"][dialect]
                self.assertIsInstance(mutants, list)
                self.assertTrue(mutants)
                self.assertTrue(all(isinstance(m, str) and m.strip() for m in mutants))
                self.assertIsInstance(manifest["starterCode"][dialect], str)
                self.assertEqual(manifest["sql"]["dialects"][dialect]["dialect"], dialect)
                self.assertIsInstance(manifest["sql"]["publicSchema"], str)
                self.assertTrue(manifest["sql"]["publicSchema"].strip())
                SqlSpec.parse(manifest["sql"]["dialects"][dialect])
            self.assertTrue(manifest["testcases"])
            self.assertTrue(any(not t["hidden"] for t in manifest["testcases"]))

    def test_64_pair_keys_are_unique_and_bijective(self):
        pair_map = {}
        for level in self.sql_levels:
            for dialect in DIALECTS:
                key = (level["levelId"], dialect)
                self.assertNotIn(key, pair_map)
                pair_map[key] = (level["slug"], dialect)
        self.assertEqual(len(pair_map), 64)
        self.assertEqual(len({(slug, dialect) for slug, dialect in pair_map.values()}), 64)
        for (level_id, dialect), (slug, mapped_dialect) in pair_map.items():
            self.assertIn(dialect, {"postgresql", "mysql"})
            self.assertEqual(mapped_dialect, dialect)
            self.assertIn(slug, self.by_slug)
            # Reverse direction: level maps to exactly this slug.
            matches = [lv["slug"] for lv in self.sql_levels if lv["levelId"] == level_id]
            self.assertEqual(matches, [slug])

    def test_certification_gate_blocks_wrong_variant_without_sibling_contagion(self):
        pg_oracle = ["AC", "AC", "AC", "AC"]
        pg_mutants = ["WA", "AC"]
        my_oracle = ["AC", "AC", "AC", "AC"]
        my_mutants = ["WA", "WA"]
        snapshots = (list(pg_oracle), list(pg_mutants), list(my_oracle), list(my_mutants))

        pg_gate = evaluate_pair_certification(pg_oracle, pg_mutants)
        my_gate = evaluate_pair_certification(my_oracle, my_mutants)

        self.assertFalse(pg_gate["certified"])
        self.assertEqual(pg_gate["blockReason"], "WRONG_VARIANT_PASSED")
        self.assertTrue(pg_gate["oracleOk"])
        self.assertTrue(my_gate["certified"])
        self.assertIsNone(my_gate["blockReason"])
        # Original oracle inputs are never rewritten to match the engine.
        self.assertEqual((pg_oracle, pg_mutants, my_oracle, my_mutants), snapshots)

    def test_certification_gate_traps_and_rejection_notes(self):
        for bad_oracle in ([], ["WA"], ["SE"], ["AC", "WA"], ["AC", "SE"]):
            with self.subTest(bad_oracle=bad_oracle):
                gate = evaluate_pair_certification(bad_oracle, ["WA", "WA"])
                self.assertFalse(gate["certified"])
                self.assertFalse(gate["oracleOk"])
        self.assertFalse(evaluate_pair_certification(["AC"], ["AC"])["certified"])
        self.assertEqual(
            evaluate_pair_certification(["WA"], ["AC"])["blockReason"],
            "WRONG_VARIANT_PASSED",
        )
        no_mutants = evaluate_pair_certification(["AC"], [])
        self.assertFalse(no_mutants["certified"])
        self.assertTrue(no_mutants["rejectionNote"])
        non_wa = evaluate_pair_certification(["AC"], ["RE", "CE"])
        self.assertFalse(non_wa["certified"])
        self.assertNotEqual(non_wa["blockReason"], "WRONG_VARIANT_PASSED")
        self.assertIn("RE/CE", non_wa["rejectionNote"])
        # WA present, no mutant AC: certified even if another mutant was RE.
        self.assertTrue(evaluate_pair_certification(["AC"], ["WA", "RE"])["certified"])

    def test_draft_state_model_survives_dialect_and_level_switch(self):
        entries = self.entries
        starters = {
            (lv["levelId"], d): self.by_slug[lv["slug"]]["manifest"]["starterCode"][d]
            for lv in self.sql_levels
            for d in DIALECTS
        }
        model = DialectDraftModel(starters)
        lv_a, lv_b = self.sql_levels[0]["levelId"], self.sql_levels[1]["levelId"]
        self.assertEqual(model.open_level(lv_a), starters[(lv_a, "postgresql")])
        draft_a_pg = "SELECT id FROM orders WHERE status = 'paid' -- draft PG level " + lv_a
        draft_a_my = "SELECT id FROM orders WHERE status = 'paid' LIMIT 10 -- draft MySQL " + lv_a
        draft_b_pg = "SELECT customer_id FROM orders GROUP BY customer_id -- level B PG"

        model.write_draft(draft_a_pg)
        switched = model.switch_dialect("mysql")
        self.assertEqual(switched, starters[(lv_a, "mysql")])
        model.write_draft(draft_a_my)
        self.assertEqual(model.switch_dialect("postgresql"), draft_a_pg)
        self.assertEqual(model.switch_dialect("mysql"), draft_a_my)

        # Different level, same dialects: drafts must not bleed across levels.
        self.assertEqual(model.switch_dialect("postgresql"), draft_a_pg)
        model.open_level(lv_b)
        model.write_draft(draft_b_pg)
        self.assertEqual(model.current_draft(), draft_b_pg)
        model.open_level(lv_a)
        self.assertEqual(model.current_draft(), draft_a_pg)
        self.assertEqual(model.switch_dialect("mysql"), draft_a_my)
        self.assertEqual(model.switch_dialect("postgresql"), draft_a_pg)
        self.assertEqual(model.implicit_runs, 0)

    def test_readme_draft_and_license_status_untouched(self):
        manifests_before = {e["slug"]: _sha256_lf(e["path"]) for e in self.entries}
        readmes = [e["dir"] / "README.md" for e in self.entries]
        self.assertTrue(all(p.is_file() for p in readmes))
        readme_hashes_before = {str(p): _sha256_lf(p) for p in readmes}

        draft_count = sum(
            1 for p in readmes if "draft" in _lf_text(p).lower()
        )
        self.assertEqual(len(readmes), 32)
        self.assertEqual(draft_count, 32)

        licenses = Counter(e["manifest"]["provenance"]["license"] for e in self.entries)
        self.assertEqual(dict(licenses), {"AGPL-3.0-only": 32})

        other_samples = {}
        for pillar in ("algorithms", "system-design"):
            base = ROOT / "content" / "problems" / pillar
            candidates = sorted(
                p for p in base.iterdir() if p.is_dir() and (p / "problem.json").is_file()
            )[:2]
            self.assertEqual(len(candidates), 2)
            other_samples[pillar] = []
            for candidate in candidates:
                data = json.loads(_lf_text(candidate / "problem.json"))
                license_value = data["provenance"]["license"]
                self.assertEqual(license_value, "CC0-1.0")
                other_samples[pillar].append({"slug": candidate.name, "license": license_value})

        self.assertEqual(manifests_before, {e["slug"]: _sha256_lf(e["path"]) for e in self.entries})
        self.assertEqual(readme_hashes_before, {str(p): _sha256_lf(p) for p in readmes})


def _docker_cli(args: list[str], timeout: float = 30) -> subprocess.CompletedProcess:
    return subprocess.run(
        ["docker", *args],
        text=True,
        capture_output=True,
        timeout=timeout,
        check=False,
    )


def _all_containers_no_trunc() -> dict[str, str]:
    proc = _docker_cli(["ps", "-a", "--no-trunc", "--format", "{{.ID}}\t{{.Names}}"], timeout=20)
    if proc.returncode != 0:
        raise JudgeError("DOCKER_PS_FAILED")
    mapping = {}
    for line in proc.stdout.splitlines():
        if "\t" in line:
            cid, name = line.split("\t", 1)
            mapping[cid] = name
    return mapping


def _driver_for(dialect: str):
    return importlib.import_module("codenavi_sql.execution.drivers." + dialect)


def _admin_user(dialect: str) -> str:
    return "codenavi_bootstrap" if dialect == "postgresql" else "root"


def _mysql_grant_host(slot: Slot) -> str:
    return "%" if slot.tcp_port is not None else "localhost"


def _user_table_names(driver, slot: Slot, dialect: str, cancel: threading.Event, spec: SqlSpec) -> tuple[list[str], int]:
    deadline = time.monotonic() + spec.limits.prepare_ms / 1000
    conn = wait_ready(
        lambda: driver._connect(slot, _admin_user(dialect), slot.password),
        slot,
        deadline,
        cancel,
    )
    with closing(conn):
        if dialect == "postgresql":
            with closing(conn.cursor()) as cur:
                cur.execute("SELECT tablename FROM pg_tables WHERE schemaname = 'exercise' ORDER BY tablename")
                tables = [row[0] for row in cur.fetchall()]
                cur.execute("SELECT count(*) FROM pg_tables WHERE schemaname NOT IN ('pg_catalog', 'information_schema')")
                non_system = int(cur.fetchone()[0])
            return tables, non_system
        with closing(conn.cursor()) as cur:
            cur.execute("SELECT table_name FROM information_schema.tables WHERE table_schema = 'codenavi' AND table_type = 'BASE TABLE' ORDER BY table_name")
            tables = [row[0] for row in cur.fetchall()]
            cur.execute("SELECT count(*) FROM information_schema.tables WHERE table_schema = 'codenavi'")
            all_db_objects = int(cur.fetchone()[0])
        return tables, all_db_objects


def _reset_and_load_dataset(slot: Slot, dialect: str, spec: SqlSpec, dataset: dict, cancel: threading.Event, driver) -> tuple[float, int]:
    started = time.perf_counter()
    if dialect == "postgresql":
        with closing(driver._connect(slot, "codenavi_bootstrap", slot.password)) as admin:
            admin.execute("DROP SCHEMA IF EXISTS exercise CASCADE")
            admin.execute("CREATE SCHEMA exercise AUTHORIZATION codenavi_author")
            admin.execute("GRANT USAGE ON SCHEMA exercise TO codenavi_candidate")
            for role in ("codenavi_author", "codenavi_candidate"):
                admin.execute(f"ALTER ROLE {role} SET statement_timeout = '{int(spec.limits.query_ms)}ms'")
                admin.execute(f"ALTER ROLE {role} SET lock_timeout = '{int(spec.limits.lock_ms)}ms'")
            with closing(admin.cursor()) as cur:
                cur.execute("SELECT count(*) FROM pg_tables WHERE schemaname = 'exercise'")
                clean_count = int(cur.fetchone()[0])
        if clean_count != 0:
            raise RuntimeError("PG_SCHEMA_NOT_EMPTY_AFTER_RESET")
        with closing(driver._connect(slot, "codenavi_author", slot.author_password)) as author:
            author.execute("SET search_path = exercise, pg_catalog")
            for statement in dataset["schema"] + dataset["seed"]:
                if cancel.is_set():
                    raise JudgeError("CANCELED")
                author.execute(statement, prepare=True)
        with closing(driver._connect(slot, "codenavi_bootstrap", slot.password)) as admin:
            admin.execute("GRANT SELECT ON ALL TABLES IN SCHEMA exercise TO codenavi_candidate")
            admin.execute("REVOKE ALL ON ALL SEQUENCES IN SCHEMA exercise FROM PUBLIC, codenavi_candidate")
    else:
        with closing(driver._connect(slot, "root", slot.password)) as root:
            with closing(root.cursor()) as cur:
                cur.execute("SET SESSION FOREIGN_KEY_CHECKS = 0")
                cur.execute("SELECT table_name, table_type FROM information_schema.tables WHERE table_schema = 'codenavi'")
                for name, table_type in cur.fetchall():
                    quoted = "`" + str(name).replace("`", "``") + "`"
                    drop_kind = "VIEW" if table_type == "VIEW" else "TABLE"
                    cur.execute(f"DROP {drop_kind} IF EXISTS {quoted}")
                cur.execute("SET SESSION FOREIGN_KEY_CHECKS = 1")
                cur.execute("SELECT count(*) FROM information_schema.tables WHERE table_schema = 'codenavi'")
                clean_count = int(cur.fetchone()[0])
        if clean_count != 0:
            raise RuntimeError("MYSQL_DB_NOT_EMPTY_AFTER_RESET")
        with closing(driver._connect(slot, "codenavi_author", slot.author_password)) as author:
            with closing(author.cursor()) as cur:
                cur.execute("SET SESSION FOREIGN_KEY_CHECKS = 0")
                cur.execute("SET SESSION max_execution_time = %s", (spec.limits.query_ms,))
                cur.execute("SET SESSION innodb_lock_wait_timeout = 1")
                for statement in dataset["schema"] + dataset["seed"]:
                    if cancel.is_set():
                        raise JudgeError("CANCELED")
                    cur.execute(statement)
                cur.execute("SET SESSION FOREIGN_KEY_CHECKS = 1")
        with closing(driver._connect(slot, "root", slot.password)) as root:
            with closing(root.cursor()) as cur:
                cur.execute(f"GRANT SELECT ON codenavi.* TO 'codenavi_candidate'@'{_mysql_grant_host(slot)}'")
    elapsed_ms = round((time.perf_counter() - started) * 1000, 3)
    return elapsed_ms, clean_count


def _engine_metadata(slot: Slot, dialect: str, driver) -> dict:
    meta = {}
    if dialect == "postgresql":
        with closing(driver._connect(slot, "codenavi_bootstrap", slot.password)) as admin:
            with closing(admin.cursor()) as cur:
                cur.execute("SELECT datcollate, datctype FROM pg_database WHERE datname = current_database()")
                collate, ctype = cur.fetchone()
                cur.execute("SHOW timezone")
                admin_tz = cur.fetchone()[0]
                cur.execute("SHOW server_version")
                version_guc = cur.fetchone()[0]
                cur.execute("SELECT version()")
                version_banner = cur.fetchone()[0]
        with closing(driver._connect(slot, "codenavi_candidate", slot.candidate_password)) as cand:
            with closing(cand.cursor()) as cur:
                cur.execute("SHOW timezone")
                cand_tz = cur.fetchone()[0]
                cur.execute("SHOW search_path")
                cand_sp = cur.fetchone()[0]
        meta.update({
            "collationSummary": collate,
            "collationDatabase": collate,
            "collationCType": ctype,
            "serverTimeZone": admin_tz,
            "candidateTimeZone": cand_tz,
            "candidateSearchPath": cand_sp,
            "serverVersionSql": version_guc,
            "versionBanner": version_banner,
        })
        return meta

    with closing(driver._connect(slot, "root", slot.password)) as root:
        with closing(root.cursor()) as cur:
            cur.execute("SELECT @@collation_database, @@character_set_server, @@collation_server, @@time_zone, VERSION()")
            coll_db, char_server, coll_server, tz_root, version_banner = cur.fetchone()
    with closing(driver._connect(slot, "codenavi_candidate", slot.candidate_password)) as cand:
        with closing(cand.cursor()) as cur:
            cur.execute("SELECT @@collation_connection, @@character_set_connection, @@time_zone")
            coll_conn, char_conn, cand_tz = cur.fetchone()
            cur.execute("SET SESSION time_zone = '+00:00'")
            cur.execute("SELECT @@time_zone")
            cand_exec_tz = cur.fetchone()[0]
    meta.update({
        "collationSummary": coll_db,
        "collationDatabase": coll_db,
        "collationServer": coll_server,
        "characterSetServer": char_server,
        "collationConnectionCandidate": coll_conn,
        "characterSetConnectionCandidate": char_conn,
        "serverTimeZone": tz_root,
        "candidateTimeZone": cand_tz,
        "candidateExecuteTimeZone": cand_exec_tz,
        "serverVersionSql": version_banner,
        "versionBanner": version_banner,
    })
    return meta


def _grade_source(source: str, dataset: dict, spec: SqlSpec, driver, slot: Slot, cancel: threading.Event) -> dict:
    out = {
        "verdict": "SE",
        "reasonCode": "WORKER_INTERNAL_ERROR",
        "comparisonReasonCode": None,
        "parseMs": 0.0,
        "expectedParseMs": 0.0,
        "queryMs": 0.0,
        "compareMs": 0.0,
        "rowCount": None,
        "errorClass": None,
    }
    try:
        step = time.perf_counter()
        validate_sql(source, spec.dialect, spec.tables, spec.limits)
        out["parseMs"] = round((time.perf_counter() - step) * 1000, 3)

        step = time.perf_counter()
        expected = parse_table(dataset["expected"], spec.limits, oracle=True)
        if expected.columns != spec.columns:
            raise ConfigurationError("ORACLE_COLUMN_CONTRACT_MISMATCH")
        out["expectedParseMs"] = round((time.perf_counter() - step) * 1000, 3)

        step = time.perf_counter()
        actual = driver.execute(slot, spec, source, cancel)
        out["queryMs"] = round((time.perf_counter() - step) * 1000, 3)
        out["rowCount"] = len(actual.rows)

        step = time.perf_counter()
        comparison = compare(expected, actual, spec.comparison, spec.limits)
        out["compareMs"] = round((time.perf_counter() - step) * 1000, 3)
        out["verdict"] = "AC" if comparison.equal else "WA"
        out["comparisonReasonCode"] = comparison.reason_code
        # Match executor.py verdict/reasonCode contract (AC/ACCEPTED, WA/RESULT_MISMATCH);
        # comparison.reason_code is preserved separately for root-cause diagnosis.
        out["reasonCode"] = "ACCEPTED" if comparison.equal else "RESULT_MISMATCH"
    except JudgeError as exc:
        out["verdict"] = exc.verdict if exc.verdict in VERDICTS else "SE"
        out["reasonCode"] = exc.code
    except Exception as exc:
        # Never stringify driver errors: they can contain hidden cells.
        out["verdict"] = "SE"
        out["reasonCode"] = "WORKER_INTERNAL_ERROR"
        out["errorClass"] = type(exc).__name__
    return out


def _percentile(values: list[float], pct: float) -> float:
    vals = sorted(values)
    if not vals:
        return 0.0
    if len(vals) == 1:
        return round(vals[0], 3)
    pos = (len(vals) - 1) * (pct / 100.0)
    lo, hi = math.floor(pos), math.ceil(pos)
    if lo == hi:
        return round(vals[lo], 3)
    return round(vals[lo] + (vals[hi] - vals[lo]) * (pos - lo), 3)


def _summary_stats(values: list[float]) -> dict:
    if not values:
        return {"count": 0, "meanMs": 0.0, "p50Ms": 0.0, "p95Ms": 0.0, "maxMs": 0.0}
    return {
        "count": len(values),
        "meanMs": round(statistics.fmean(values), 3),
        "p50Ms": _percentile(values, 50),
        "p95Ms": _percentile(values, 95),
        "maxMs": round(max(values), 3),
    }


@unittest.skipUnless(os.environ.get(DOCKER_ENV) == "1", "TC-63 real PG17/MySQL 8.4 curriculum opt-in")
class Tc63CurriculumDockerLiveTests(unittest.TestCase):
    """One test method executes all 64 pairs, cross-check, hygiene and evidence."""

    @classmethod
    def setUpClass(cls):
        if os.environ.get(DOCKER_ENV) != "1":
            raise unittest.SkipTest("TC-63 real PG17/MySQL 8.4 curriculum opt-in")
        cls.lock = threading.Lock()
        cls.observed_pair_container_ids: list[str] = []
        cls.monitor_ids: set[str] = set()
        cls.tear_down_safety_net_removals = 0
        cls.evidence: dict = {
            "testCase": "TC-63",
            "phase": 63,
            "mode": "real-docker-opt-in",
            "hostPlatform": sys.platform,
            "osName": os.name,
            "startedAtEpoch": time.time(),
            "images": dict(PINNED_IMAGES),
            "status": "RUNNING",
        }
        cls.baseline_containers = _all_containers_no_trunc()
        cls.baseline_ids = set(cls.baseline_containers)
        cls.baseline_running = set(
            line.strip() for line in _docker_cli(["ps", "--no-trunc", "-q"], timeout=20).stdout.splitlines() if line.strip()
        )
        cls.tmp = tempfile.TemporaryDirectory(prefix="codenavi-tc63-slot-root-")
        cls.slot_root = (Path(cls.tmp.name) / "slots").resolve()
        cls.config = SlotConfig(root=cls.slot_root, images=dict(PINNED_IMAGES))

        for dialect in DIALECTS:
            capability = preflight(cls.config, dialect)
            cls.evidence.setdefault("preflight", {})[dialect] = {
                "available": capability.get("available"),
                "imageDigest": capability.get("image", "").split("@")[-1],
                "imageId": capability.get("imageId"),
                "nativeVerified": capability.get("nativeVerified"),
                "reasonCode": capability.get("reasonCode"),
            }
            if not capability.get("available"):
                raise AssertionError(f"Preflight unavailable for {dialect}: {capability.get('reasonCode')}")
        warm_parser()

        cls._monitor_stop = threading.Event()
        cls._monitor_thread = threading.Thread(target=cls._monitor_loop, daemon=True)
        cls._monitor_thread.start()

    @classmethod
    def _monitor_loop(cls):
        while not cls._monitor_stop.is_set():
            try:
                proc = _docker_cli([
                    "ps", "-a", "--no-trunc",
                    "--filter", "label=io.codenavi.managed=sql-slot",
                    "--format", "{{.ID}} {{.Names}}",
                ], timeout=8)
                if proc.returncode == 0:
                    found = []
                    for line in proc.stdout.splitlines():
                        parts = line.split(None, 1)
                        if len(parts) == 2 and parts[0] not in cls.baseline_ids and parts[1].startswith("codenavi-sql-"):
                            found.append(parts[0])
                    with cls.lock:
                        cls.monitor_ids.update(found)
            except Exception:
                pass
            cls._monitor_stop.wait(0.2)

    @classmethod
    def _stop_monitor(cls):
        if hasattr(cls, "_monitor_stop") and cls._monitor_thread.is_alive():
            cls._monitor_stop.set()
            cls._monitor_thread.join(timeout=10)

    @classmethod
    def _write_evidence(cls):
        if os.environ.get(DOCKER_ENV) != "1" or not hasattr(cls, "evidence"):
            return
        cls.evidence["updatedAtEpoch"] = time.time()
        text = json.dumps(cls.evidence, ensure_ascii=False, indent=2).replace("\r\n", "\n")
        REPORTS_DIR.mkdir(parents=True, exist_ok=True)
        with EVIDENCE_JSON.open("w", encoding="utf-8", newline="\n") as handle:
            handle.write(text + "\n")

    @classmethod
    def tearDownClass(cls):
        cls._stop_monitor()
        if not hasattr(cls, "tmp"):
            return
        # Only exact owned leftover container IDs (if any) could ever be removed here.
        try:
            now_containers = _all_containers_no_trunc()
            leaked = [
                cid for cid in cls.evidence.get("hygiene", {}).get("allObservedOwnedIds", [])
                if cid in now_containers and cid not in cls.baseline_ids
            ]
            for cid in leaked:
                proc = _docker_cli(["rm", "--force", "--volumes", cid], timeout=20)
                if proc.returncode == 0:
                    cls.tear_down_safety_net_removals += 1
        except Exception:
            pass

        if "hygiene" in cls.evidence:
            try:
                all_now = _all_containers_no_trunc()
                cls.evidence["hygiene"]["afterTearDownOwnedRemaining"] = [
                    cid for cid in cls.evidence["hygiene"].get("allObservedOwnedIds", []) if cid in all_now
                ]
                cls.evidence["hygiene"]["afterTearDownBaselineMissing"] = [
                    cid for cid in cls.baseline_ids if cid not in all_now
                ]
            except Exception:
                pass
        tmp_name = cls.tmp.name
        cls.tmp.cleanup()
        cls.evidence["hygieneAfterTempCleanup"] = {
            "tearDownSafetyNetRemovals": cls.tear_down_safety_net_removals,
            "slotTempParentRemoved": not Path(tmp_name).exists(),
            "slotRootRemoved": not (Path(tmp_name) / "slots").exists(),
        }
        cls._write_evidence()

    def _run_one_pair(self, task: tuple[dict, str]) -> dict:
        level, dialect = task
        manifest = level["manifest"]
        pair_key = f"{level['levelId']}:{dialect}"
        base = {
            "pairKey": pair_key,
            "levelId": level["levelId"],
            "slug": level["slug"],
            "worldId": level["worldId"],
            "isBoss": bool(level.get("isBoss")),
            "difficulty": manifest["difficulty"],
            "tags": list(manifest["tags"]),
            "dialect": dialect,
            "image": PINNED_IMAGES[dialect],
            "imageDigest": PINNED_IMAGES[dialect].split("@")[-1],
            "datasetsTotal": len(manifest["testcases"]),
        }
        wall_start = time.perf_counter()
        cancel = threading.Event()
        driver = _driver_for(dialect)
        spec = SqlSpec.parse(manifest["sql"]["dialects"][dialect])
        datasets = [_to_dataset(t, dialect) for t in manifest["testcases"]]
        attempt_id = hashlib.sha256(f"tc63:{pair_key}".encode("utf-8")).hexdigest()[:32]
        cid_holder: dict[str, str | None] = {"containerId": None, "slotId": None, "tcpPort": None}

        try:
            with Slot(self.config, dialect, attempt_id) as slot:
                cid_holder["containerId"] = slot.container_id
                cid_holder["slotId"] = slot.id
                cid_holder["tcpPort"] = slot.tcp_port
                with self.lock:
                    self.observed_pair_container_ids.append(slot.container_id)
                self.assertIsNotNone(slot.tcp_port)
                self.assertNotEqual(slot.tcp_port, 8888)

                initial_tables, initial_non_system = _user_table_names(driver, slot, dialect, cancel, spec)
                base["initialUserTables"] = len(initial_tables)
                base["initialNonSystemTables"] = initial_non_system
                base["initialSchemaEmpty"] = (len(initial_tables) == 0 and initial_non_system == 0)

                oracle_verdicts: list[str] = []
                oracle_details = []
                oracle_samples = {"prepare": [], "parse": [], "query": [], "compare": []}
                oracle_all_ac = True
                fixture_isolation_verified = True
                clean_table_checks = 0
                last_loaded_expected_tables: set[str] = set()

                runtime = None
                meta = None
                isolation = None
                slot_total_wall_ms = 0.0

                for idx, (testcase, dataset) in enumerate(zip(manifest["testcases"], datasets)):
                    t_prep = time.perf_counter()
                    if idx == 0:
                        runtime = driver.provision(slot, spec, dataset, cancel)
                        fixture_ms = round((time.perf_counter() - t_prep) * 1000, 3)
                        clean_count = None
                        meta = _engine_metadata(slot, dialect, driver)
                        isolation = slot.isolation_evidence()
                    else:
                        fixture_ms, clean_count = _reset_and_load_dataset(slot, dialect, spec, dataset, cancel, driver)
                    if clean_count is not None:
                        clean_table_checks += 1
                    actual_tables, non_system_tables = _user_table_names(driver, slot, dialect, cancel, spec)
                    expected_tables = set(DDL_TABLE_RE.findall(" ".join(dataset["schema"])))
                    last_loaded_expected_tables = set(expected_tables)
                    exact_tables = (set(actual_tables) == expected_tables)
                    if dialect == "postgresql":
                        exact_tables = exact_tables and non_system_tables == len(actual_tables)
                    else:
                        exact_tables = exact_tables and non_system_tables == len(actual_tables)
                    fixture_isolation_verified = fixture_isolation_verified and exact_tables

                    graded = _grade_source(manifest["referenceSolutions"][dialect], dataset, spec, driver, slot, cancel)
                    oracle_verdicts.append(graded["verdict"])
                    oracle_all_ac = oracle_all_ac and graded["verdict"] == "AC"
                    prep_sample = round(fixture_ms + graded["expectedParseMs"], 3)
                    oracle_samples["prepare"].append(prep_sample)
                    oracle_samples["parse"].append(graded["parseMs"])
                    oracle_samples["query"].append(graded["queryMs"])
                    oracle_samples["compare"].append(graded["compareMs"])
                    oracle_details.append({
                        "datasetId": dataset["id"],
                        "visibility": dataset["visibility"],
                        "verdict": graded["verdict"],
                        "reasonCode": graded["reasonCode"],
                        "comparisonReasonCode": graded["comparisonReasonCode"],
                        "rowCount": graded["rowCount"],
                        "fixturePrepareMs": fixture_ms,
                        "parseMs": graded["parseMs"],
                        "queryMs": graded["queryMs"],
                        "compareMs": graded["compareMs"],
                        "tableSetExact": exact_tables,
                    })

                # Mutants: all manifest mutants (1 per dialect in current content).
                # Each mutant is evaluated like execute_job (submit): datasets in order,
                # stop at first non-AC verdict. Every mutant dataset run gets a freshly
                # loaded clean fixture so no mutant can be contaminated by an earlier one.
                all_mutants = list(manifest["mutantSolutions"][dialect])
                selected_mutants = all_mutants
                mutant_verdicts: list[str] = []
                mutant_details = []
                mutant_fixture_resets = 0
                for m_index, mutant_sql in enumerate(selected_mutants):
                    m_verdict = "AC"
                    m_reason = "ACCEPTED"
                    m_datasets_eval = 0
                    m_failed_dataset = None
                    m_reasons = []
                    for d_index, dataset in enumerate(datasets):
                        fixture_ms, clean_count = _reset_and_load_dataset(slot, dialect, spec, dataset, cancel, driver)
                        mutant_fixture_resets += 1
                        clean_table_checks += 1 if clean_count is not None else 0
                        last_loaded_expected_tables = set(DDL_TABLE_RE.findall(" ".join(dataset["schema"])))
                        if clean_count != 0:
                            fixture_isolation_verified = False
                        graded = _grade_source(mutant_sql, dataset, spec, driver, slot, cancel)
                        m_datasets_eval += 1
                        m_verdict = graded["verdict"]
                        m_reason = graded["reasonCode"]
                        m_reasons.append({"datasetId": dataset["id"], "verdict": m_verdict, "reasonCode": m_reason, "comparisonReasonCode": graded["comparisonReasonCode"]})
                        if m_verdict != "AC":
                            m_failed_dataset = dataset["id"]
                            break
                    mutant_verdicts.append(m_verdict)
                    mutant_details.append({
                        "mutantIndex": m_index,
                        "verdict": m_verdict,
                        "reasonCode": m_reason,
                        "datasetsEvaluated": m_datasets_eval,
                        "datasetsTotal": len(datasets),
                        "mismatchDatasetId": m_failed_dataset,
                        "datasetOutcomes": m_reasons,
                    })

                # Check fixture tables unchanged after read-only candidate runs (best effort
                # if a watchdog-terminated mutant query already stopped the container).
                post_run_table_set_exact = None
                try:
                    final_tables, final_non_system = _user_table_names(driver, slot, dialect, cancel, spec)
                    post_run_table_set_exact = (
                        set(final_tables) == last_loaded_expected_tables
                        and final_non_system == len(final_tables)
                    )
                except Exception:
                    post_run_table_set_exact = None
                slot_total_wall_ms = round((time.perf_counter() - wall_start) * 1000, 3)

            # Slot context exited cleanly here (container removed + slot dir removed).
            gate = evaluate_pair_certification(oracle_verdicts, mutant_verdicts)
            base.update({
                "executed": True,
                "slotContextExitClean": True,
                "containerId": cid_holder["containerId"],
                "slotId": cid_holder["slotId"],
                "tcpPort": cid_holder["tcpPort"],
                "randomLoopbackPortNot8888": cid_holder["tcpPort"] != 8888,
                "serverVersion": runtime["serverVersion"] if runtime else None,
                "serverVersionShort": (re.match(r"\d+\.\d+(?:\.\d+)?", runtime["serverVersion"]).group(0) if runtime and re.match(r"\d+\.\d+(?:\.\d+)?", runtime["serverVersion"]) else runtime["serverVersion"]) if runtime else None,
                "driverVersion": runtime["driverVersion"] if runtime else None,
                "runtimeFromProvision": runtime,
                "metadata": meta,
                "isolationEvidence": isolation,
                "oracleVerdicts": oracle_verdicts,
                "oracleAllAccepted": oracle_all_ac,
                "oracleDatasetsRun": len(oracle_verdicts),
                "oracleDatasetsTotal": len(datasets),
                "oraclePublicRun": sum(1 for d in datasets if d["visibility"] == "public"),
                "oracleHiddenRun": sum(1 for d in datasets if d["visibility"] == "hidden"),
                "oracleDetails": oracle_details,
                "oracleTimingSamplesMs": oracle_samples,
                "mutantsTotal": len(all_mutants),
                "mutantsRun": len(selected_mutants),
                "mutantVerdicts": mutant_verdicts,
                "mutantDetails": mutant_details,
                "mutantFixtureCleanLoads": mutant_fixture_resets,
                "mutantsWaCount": sum(1 for v in mutant_verdicts if v == "WA"),
                "mutantsAcPassedCount": sum(1 for v in mutant_verdicts if v == "AC"),
                "mutantsOtherCount": sum(1 for v in mutant_verdicts if v not in ("WA", "AC")),
                "certified": gate["certified"],
                "blockReason": gate["blockReason"],
                "gateResult": gate,
                "fixtureIsolationVerified": fixture_isolation_verified,
                "postRunLastDatasetTablesExact": post_run_table_set_exact,
                "cleanTableChecksZeroCount": clean_table_checks,
                "pairWallMs": slot_total_wall_ms,
            })
            return base
        except Exception as exc:
            code = exc.code if isinstance(exc, JudgeError) else type(exc).__name__
            base.update({
                "executed": False,
                "containerId": cid_holder["containerId"],
                "slotId": cid_holder["slotId"],
                "tcpPort": cid_holder["tcpPort"],
                "fatalErrorCode": code,
                "certified": False,
                "blockReason": "PAIR_EXECUTION_ERROR",
                "oracleVerdicts": [],
                "mutantVerdicts": [],
                "mutantsRun": 0,
                "mutantsTotal": len(manifest["mutantSolutions"][dialect]),
            })
            return base

    def test_tc63_live_64_pairs_cross_check_and_hygiene(self):
        cls = self.__class__
        suite_start = time.perf_counter()

        # Curriculum + baseline read-only metadata snapshot.
        entries = _load_manifests()
        by_slug = {e["slug"]: e for e in entries}
        sql_levels, sql_worlds = _campaign_sql_levels()
        ordered_levels = sorted(sql_levels, key=lambda lv: int(lv["levelId"]))
        curriculum_meta = []
        readme_draft_count = 0
        manifest_hashes_start = {}
        readme_hashes_start = {}
        for entry in entries:
            manifest = entry["manifest"]
            readme = entry["dir"] / "README.md"
            has_draft = "draft" in _lf_text(readme).lower()
            readme_draft_count += 1 if has_draft else 0
            manifest_hashes_start[entry["slug"]] = entry["sha256"]
            readme_hashes_start[entry["slug"]] = _sha256_lf(readme)
            public_count = sum(1 for t in manifest["testcases"] if not t["hidden"])
            hidden_count = sum(1 for t in manifest["testcases"] if t["hidden"])
            curriculum_meta.append({
                "slug": entry["slug"],
                "contractVersion": manifest["contractVersion"],
                "manifestSha256Lf": entry["sha256"],
                "readmeHasDraft": has_draft,
                "difficulty": manifest["difficulty"],
                "tags": list(manifest["tags"]),
                "topicsFromCampaign": next(l for l in sql_levels if l["slug"] == entry["slug"])["topics"],
                "testcasesTotal": len(manifest["testcases"]),
                "publicCount": public_count,
                "hiddenCount": hidden_count,
                "mutantsPerDialect": {d: len(manifest["mutantSolutions"][d]) for d in DIALECTS},
                "referenceTextDiffersByDialect": manifest["referenceSolutions"]["postgresql"].strip() != manifest["referenceSolutions"]["mysql"].strip(),
            })

        other_license_samples = {}
        for pillar in ("algorithms", "system-design"):
            base = ROOT / "content" / "problems" / pillar
            candidates = sorted(p for p in base.iterdir() if p.is_dir() and (p / "problem.json").is_file())[:2]
            other_license_samples[pillar] = [
                {"slug": p.name, "license": json.loads(_lf_text(p / "problem.json"))["provenance"]["license"]}
                for p in candidates
            ]

        worlds_meta = {
            w["id"]: {"maxStars": w["maxStars"], "title": w["title"]}
            for w in sql_worlds
        }
        worlds_meta["sql-1-analytics"]["levelCount"] = sum(1 for l in sql_levels if l["worldId"] == "sql-1-analytics")
        worlds_meta["sql-2-advanced"]["levelCount"] = sum(1 for l in sql_levels if l["worldId"] == "sql-2-advanced")
        worlds_meta["sql-1-analytics"]["bossLevelIds"] = sorted([l["levelId"] for l in sql_levels if l["worldId"] == "sql-1-analytics" and l.get("isBoss")], key=int)
        worlds_meta["sql-2-advanced"]["bossLevelIds"] = sorted([l["levelId"] for l in sql_levels if l["worldId"] == "sql-2-advanced" and l.get("isBoss")], key=int)

        # Build fresh task dicts so campaign level objects are never mutated.
        tasks = [({"levelId": lv["levelId"], "slug": lv["slug"], "worldId": lv["worldId"], "isBoss": lv.get("isBoss", False), "manifest": by_slug[lv["slug"]]["manifest"]}, d) for d in DIALECTS for lv in ordered_levels]

        pair_results = []
        with ThreadPoolExecutor(max_workers=4, thread_name_prefix="tc63-pair") as pool:
            for result in pool.map(self._run_one_pair, tasks):
                pair_results.append(result)

        # Cross-check execute_job end-to-end on 01-paid-orders on both engines.
        sample_entry = by_slug["01-paid-orders"]
        def _run_cross_check(dialect: str) -> tuple[str, dict]:
            job = manifest_job(sample_entry["manifest"], dialect, sample_entry["manifest"]["referenceSolutions"][dialect], purpose="submit")
            t0 = time.perf_counter()
            res = execute_job(job, cls.config)
            wall_ms = round((time.perf_counter() - t0) * 1000, 3)
            return dialect, {
                "verdict": res["verdict"],
                "reasonCode": res["reasonCode"],
                "passed": res["passed"],
                "total": res["total"],
                "completedDatasets": res["completedDatasets"],
                "totalDatasets": res["totalDatasets"],
                "lifecycle": res["lifecycle"],
                "timingMs": res["timingMs"],
                "runtime": res.get("runtime"),
                "wallMs": wall_ms,
            }

        cross_check = {}
        with ThreadPoolExecutor(max_workers=2, thread_name_prefix="tc63-cross-check") as cross_pool:
            for dialect, payload in cross_pool.map(_run_cross_check, DIALECTS):
                cross_check[dialect] = payload
        cross_loop_agreement = {}
        for dialect in DIALECTS:
            res = cross_check[dialect]
            loop_pair = next(p for p in pair_results if p["slug"] == "01-paid-orders" and p["dialect"] == dialect)
            cross_loop_agreement[dialect] = (
                loop_pair.get("oracleAllAccepted") is True and res["verdict"] == "AC"
            ) or (
                loop_pair.get("oracleAllAccepted") is False and res["verdict"] != "AC"
            )

        cls._stop_monitor()
        # Hygiene checks after all Slot contexts and execute_job slots have exited.
        all_now = _all_containers_no_trunc()
        running_now = set(line.strip() for line in _docker_cli(["ps", "--no-trunc", "-q"], timeout=20).stdout.splitlines() if line.strip())
        with cls.lock:
            unique_pair_cids = set(cls.observed_pair_container_ids)
            monitor_cids = set(cls.monitor_ids)
        pair_cid_list = [p.get("containerId") for p in pair_results if p.get("containerId")]
        all_observed_owned = sorted(set(pair_cid_list) | unique_pair_cids | monitor_cids)

        # Explicit docker container inspect on owned IDs: expect non-zero / empty existing list.
        inspect_existing = []
        inspect_returncode = None
        if pair_cid_list:
            insp = _docker_cli(["container", "inspect", *pair_cid_list], timeout=30)
            inspect_returncode = insp.returncode
            try:
                parsed = json.loads(insp.stdout) if insp.stdout.strip() else []
                if isinstance(parsed, list):
                    inspect_existing = [item.get("Id") for item in parsed]
            except ValueError:
                inspect_existing = ["UNPARSEABLE_INSPECT_OUTPUT"]
        # Every non-baseline sql-slot labeled container, independent of monitor polling observations:
        full_filter = _docker_cli(["ps", "-aq", "--no-trunc", "--filter", "label=io.codenavi.managed=sql-slot"], timeout=20).stdout.split()
        non_baseline_sql_slot_labels = [cid for cid in full_filter if cid not in cls.baseline_ids]

        sql_named_now = _docker_cli(["ps", "-a", "--no-trunc", "--filter", "name=codenavi-sql-", "--format", "{{.ID}}\t{{.Names}}"], timeout=20).stdout.splitlines()
        non_baseline_sql_named = [line for line in sql_named_now if line and line.split("\t", 1)[0] not in cls.baseline_ids]

        slot_root_entries = list(cls.slot_root.iterdir()) if cls.slot_root.exists() else []
        baseline_missing = [cid for cid in cls.baseline_ids if cid not in all_now]
        baseline_renamed = [cid for cid, name in cls.baseline_containers.items() if cid in all_now and all_now[cid] != name]
        baseline_running_stopped = [cid for cid in cls.baseline_running if cid not in running_now]
        owned_remaining_in_ps = [cid for cid in all_observed_owned if cid in all_now]

        hygiene = {
            "baselineContainerCount": len(cls.baseline_containers),
            "finalContainerCount": len(all_now),
            "uniquePairContainerIds": len(set(pair_cid_list)),
            "observedUniquePairSlotIdsFromLiveSlots": len(unique_pair_cids),
            "pairContainerIdDuplicatesInSlotCalls": len(pair_cid_list) - len(set(pair_cid_list)),
            "allObservedOwnedIds": all_observed_owned,
            "allObservedOwnedCountIncludingCrossCheck": len(all_observed_owned),
            "ownedRemainingInDockerPs": owned_remaining_in_ps,
            "ownedRemainingInDockerPsCount": len(owned_remaining_in_ps),
            "dockerContainerInspectReturnCode": inspect_returncode,
            "dockerContainerInspectExistingIds": inspect_existing,
            "nonBaselineSqlSlotLabelContainers": non_baseline_sql_slot_labels,
            "nonBaselineCodenameContainers": non_baseline_sql_named,
            "baselineMissingIds": baseline_missing,
            "baselineMissingCount": len(baseline_missing),
            "baselineRenamedCount": len(baseline_renamed),
            "baselineRunningStoppedIds": baseline_running_stopped,
            "slotRootExists": cls.slot_root.exists(),
            "slotRootEntriesRemaining": len(slot_root_entries),
            "slotRootLeftoverNames": [p.name for p in slot_root_entries],
            "tearDownSafetyNetRecoveriesBeforeHygiene": cls.tear_down_safety_net_removals,
        }

        # Aggregations.
        pair_keys = [p["pairKey"] for p in pair_results]
        executed_count = sum(1 for p in pair_results if p.get("executed"))
        oracle_all_ac_count = sum(1 for p in pair_results if p.get("oracleAllAccepted"))
        oracle_verdict_dist = Counter(v for p in pair_results for v in p.get("oracleVerdicts", []))
        oracle_dataset_runs = sum(p.get("oracleDatasetsRun", 0) for p in pair_results)
        oracle_dataset_total = sum(p.get("oracleDatasetsTotal", 0) for p in pair_results)
        mutants_run_total = sum(p.get("mutantsRun", 0) for p in pair_results)
        mutants_total_available = sum(p.get("mutantsTotal", 0) for p in pair_results)
        mutant_verdict_dist = Counter(v for p in pair_results for v in p.get("mutantVerdicts", []))
        certified_count = sum(1 for p in pair_results if p.get("certified") is True)

        uncertified = []
        for p in pair_results:
            if p.get("certified") is not True:
                reasons = []
                if p.get("blockReason"):
                    reasons.append(p["blockReason"])
                if not p.get("oracleAllAccepted"):
                    bad = [f"{d['datasetId']}:{d['verdict']}/{d.get('comparisonReasonCode') or d['reasonCode']}" for d in p.get("oracleDetails", []) if d["verdict"] != "AC"]
                    reasons.append("oracle non-AC: " + ", ".join(bad[:6]))
                if p.get("mutantsAcPassedCount", 0):
                    reasons.append(f"{p['mutantsAcPassedCount']} mutant(s) leaked as AC (wrong variant scored correct)")
                if p.get("mutantsRun", 0) and p.get("mutantsWaCount", 0) == 0 and not p.get("mutantsAcPassedCount", 0):
                    reasons.append("no mutant produced WA (other rejection verdicts: " + str(dict(Counter(p.get("mutantVerdicts", [])))) + ")")
                uncertified.append({
                    "pairKey": p["pairKey"],
                    "levelId": p["levelId"],
                    "slug": p["slug"],
                    "dialect": p["dialect"],
                    "blockReason": p.get("blockReason"),
                    "oracleVerdicts": p.get("oracleVerdicts"),
                    "mutantVerdicts": p.get("mutantVerdicts"),
                    "reasons": reasons,
                    "rejectionNote": p.get("gateResult", {}).get("rejectionNote") if p.get("gateResult") else None,
                    "fatalErrorCode": p.get("fatalErrorCode"),
                })

        dialect_summaries = {}
        for dialect in DIALECTS:
            sub = [p for p in pair_results if p["dialect"] == dialect]
            ok_sub = [p for p in sub if p.get("executed")]
            oracle_samples_by_kind = {
                kind: [v for p in ok_sub for v in p.get("oracleTimingSamplesMs", {}).get(kind, [])]
                for kind in ("prepare", "query", "compare", "parse")
            }
            servers = sorted({p.get("serverVersion") for p in ok_sub if p.get("serverVersion") is not None})
            drivers = sorted({p.get("driverVersion") for p in ok_sub if p.get("driverVersion") is not None})
            collations = sorted({p.get("metadata", {}).get("collationSummary") for p in ok_sub if p.get("metadata")})
            tz_sets = sorted({
                (p.get("metadata", {}).get("serverTimeZone"), p.get("metadata", {}).get("candidateTimeZone"))
                for p in ok_sub if p.get("metadata")
            })
            prod_iso_true = sum(1 for p in ok_sub if p.get("isolationEvidence", {}).get("productionIsolationEvidence") is True)
            dialect_summaries[dialect] = {
                "pairCount": len(sub),
                "executedPairs": len(ok_sub),
                "certifiedCount": sum(1 for p in sub if p.get("certified") is True),
                "oracleAllAcceptedPairs": sum(1 for p in sub if p.get("oracleAllAccepted")),
                "oracleDatasetRuns": sum(p.get("oracleDatasetsRun", 0) for p in sub),
                "oracleDatasetTotal": sum(p.get("oracleDatasetsTotal", 0) for p in sub),
                "oracleDatasetVerdictDistribution": dict(sorted(Counter(v for p in sub for v in p.get("oracleVerdicts", [])).items())),
                "mutantsRun": sum(p.get("mutantsRun", 0) for p in sub),
                "mutantsTotalAvailable": sum(p.get("mutantsTotal", 0) for p in sub),
                "mutantVerdictDistribution": dict(sorted(Counter(v for p in sub for v in p.get("mutantVerdicts", [])).items())),
                "serverVersionsFromProvision": servers,
                "serverVersionsShort": sorted({p.get("serverVersionShort") for p in ok_sub if p.get("serverVersionShort")}),
                "serverVersionsSql": sorted({p.get("metadata", {}).get("serverVersionSql") for p in ok_sub if p.get("metadata")}),
                "versionBanners": sorted({p.get("metadata", {}).get("versionBanner") for p in ok_sub if p.get("metadata")}),
                "driverVersions": drivers,
                "collations": collations,
                "collationDetailsSample": ok_sub[0].get("metadata") if ok_sub else None,
                "timeZonesServerCandidate": tz_sets,
                "productionIsolationEvidenceTrueCount": prod_iso_true,
                "productionIsolationEvidenceFalseCount": len(ok_sub) - prod_iso_true,
                "isolationShapes": sorted({(p.get("isolationEvidence") or {}).get("containerNetwork", "") + "|" + (p.get("isolationEvidence") or {}).get("databaseTransport", "") for p in ok_sub}),
                "timingPerOracleDatasetExecutionMs": {k: _summary_stats(v) for k, v in oracle_samples_by_kind.items()},
                "timingPerPairWallMs": _summary_stats([p.get("pairWallMs", 0.0) for p in ok_sub]),
                "containerIdsUniqueInDialect": len({p.get("containerId") for p in ok_sub}),
            }

        # Verify content read-only after run.
        hashes_unchanged = all(
            _sha256_lf(by_slug[slug]["path"]) == digest and _sha256_lf(by_slug[slug]["dir"] / "README.md") == readme_hashes_start[slug]
            for slug, digest in manifest_hashes_start.items()
        )

        summary = {
            "pairsTotal": 64,
            "executedPairs": executed_count,
            "pairKeysUnique": len(set(pair_keys)),
            "pairContainerIdsUnique": len(set(pair_cid_list)),
            "observedPairSlotContainerIdsUnique": len(unique_pair_cids),
            "certifiedCount": certified_count,
            "oracleAC": oracle_all_ac_count,
            "oracleDatasetVerdictDistribution": dict(sorted(oracle_verdict_dist.items())),
            "oracleDatasetsRun": oracle_dataset_runs,
            "oracleDatasetsTotal": oracle_dataset_total,
            "mutantsRunTotal": mutants_run_total,
            "mutantsTotalAvailable": mutants_total_available,
            "mutantVerdictDistribution": dict(sorted(mutant_verdict_dist.items())),
            "mutantVerdictDistributionByDialect": {d: dialect_summaries[d]["mutantVerdictDistribution"] for d in DIALECTS},
            "livePairGateCertification": {
                "certifiedCount": certified_count,
                "uncertifiedCount": 64 - certified_count,
                "uncertifiedPairs": uncertified,
            },
            "certifiedCountNotForced": True,
            "contentHashesUnchangedAfterRun": hashes_unchanged,
            "readmeDraftCount": readme_draft_count,
            "readmeTotal": len(entries),
            "sqlLicenses": dict(sorted(Counter(e["manifest"]["provenance"]["license"] for e in entries).items())),
            "otherPillarLicenseSamples": other_license_samples,
            "worlds": worlds_meta,
            "levelMaxStarsFieldPresentCount": sum(1 for l in sql_levels if "maxStars" in l),
        }
        cls.evidence["summary"] = summary
        cls.evidence["dialects"] = dialect_summaries
        cls.evidence["crossCheckExecuteJob"] = {
            "problemSlug": "01-paid-orders",
            "purpose": "submit",
            "results": cross_check,
            "loopOracleAgreementWithExecuteJob": cross_loop_agreement,
        }
        cls.evidence["hygiene"] = hygiene
        cls.evidence["curriculum"] = curriculum_meta
        cls.evidence["pairs"] = pair_results
        cls.evidence["suiteWallMsBeforeFinalAsserts"] = round((time.perf_counter() - suite_start) * 1000, 3)

        try:
            # Structural completeness & isolation assertions.
            self.assertEqual(executed_count, 64, f"executed pairs {executed_count}/64: {[p['pairKey'] + ':' + str(p.get('fatalErrorCode')) for p in pair_results if not p.get('executed')]}")
            self.assertEqual(len(pair_keys), 64)
            self.assertEqual(len(set(pair_keys)), 64)
            self.assertEqual(len(pair_cid_list), 64)
            self.assertEqual(len(set(pair_cid_list)), 64)
            self.assertEqual(len(unique_pair_cids), 64)
            self.assertTrue(all(p.get("randomLoopbackPortNot8888") for p in pair_results if p.get("executed")))
            self.assertTrue(all(p.get("initialSchemaEmpty") for p in pair_results if p.get("executed")), "initial schema was not empty in every slot")
            self.assertTrue(all(p.get("fixtureIsolationVerified") for p in pair_results if p.get("executed")), "fixture table-set isolation check failed")
            self.assertTrue(all(p.get("slotContextExitClean") for p in pair_results if p.get("executed")))

            # Certification gate correctness on every real pair (never force count==64 blindly).
            for p in pair_results:
                oracle_all = bool(p.get("oracleVerdicts")) and all(v == "AC" for v in p.get("oracleVerdicts", []))
                has_ac_mutant = "AC" in p.get("mutantVerdicts", [])
                has_wa_mutant = "WA" in p.get("mutantVerdicts", [])
                expected_cert = oracle_all and not has_ac_mutant and has_wa_mutant
                if has_ac_mutant or not oracle_all:
                    self.assertFalse(p.get("certified"), f"gate failed to block {p['pairKey']}")
                if has_ac_mutant:
                    self.assertEqual(p.get("blockReason"), "WRONG_VARIANT_PASSED")
                self.assertEqual(p.get("certified"), expected_cert, f"gate mismatch on {p['pairKey']}")

            # Cross-check agreement with unmodified execute_job.
            self.assertTrue(all(cross_loop_agreement.values()), f"execute_job cross-check disagreed with loop: {cross_check}")
            self.assertEqual({d: r["verdict"] for d, r in cross_check.items()}, {"postgresql": "AC", "mysql": "AC"})

            # Container and baseline hygiene assertions.
            self.assertEqual(hygiene["ownedRemainingInDockerPsCount"], 0, f"owned slot containers still exist: {hygiene['ownedRemainingInDockerPs']}")
            self.assertEqual(hygiene["dockerContainerInspectExistingIds"], [])
            self.assertNotEqual(hygiene["dockerContainerInspectReturnCode"], 0)
            self.assertEqual(hygiene["nonBaselineSqlSlotLabelContainers"], [])
            self.assertEqual(hygiene["nonBaselineCodenameContainers"], [])
            self.assertEqual(hygiene["baselineMissingCount"], 0, f"baseline containers disappeared: {hygiene['baselineMissingIds']}")
            self.assertEqual(hygiene["baselineRenamedCount"], 0)
            self.assertEqual(hygiene["baselineRunningStoppedIds"], [], f"baseline running containers stopped: {hygiene['baselineRunningStoppedIds']}")
            self.assertEqual(hygiene["slotRootEntriesRemaining"], 0, f"slot root not empty: {hygiene['slotRootLeftoverNames']}")
            self.assertEqual(hygiene["tearDownSafetyNetRecoveriesBeforeHygiene"], 0)
            self.assertTrue(hashes_unchanged, "content manifests/READMEs changed during run")

            cls.evidence["status"] = "PASS"
            cls._write_evidence()
        except Exception as exc:
            cls.evidence["status"] = "FAIL"
            cls.evidence["failureSummary"] = {
                "errorClass": type(exc).__name__,
                "assertionMessage": str(exc).replace("\r\n", "\n")[:1500],
            }
            cls._write_evidence()
            raise


if __name__ == "__main__":
    unittest.main()
