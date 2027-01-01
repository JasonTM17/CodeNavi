"""Test support for throwaway PostgreSQL 17 containers and evidence JSON files.

Not matched by test_*.py discovery. Only manages containers named cn-tutor85-<8hex>
created by this helper and cleans them by exact container ID via docker rm -f -v.
"""

from __future__ import annotations

import atexit
import json
from pathlib import Path
import secrets
import subprocess
import sys
import time

ROOT = Path(__file__).resolve().parents[3]
SRC = ROOT / "workers" / "tutor-index" / "src"
if str(SRC) not in sys.path:
    sys.path.insert(0, str(SRC))

from codenavi_tutor_index.indexing import connect_psycopg, psql_exec_docker

_SUPPORT = ROOT / "tests" / "support"
if str(_SUPPORT) not in sys.path:
    sys.path.insert(0, str(_SUPPORT))

from docker_image_lock import locked_image_ref

# The suite boots the engine the stack ships, resolved from infra/docker/images.lock.json.
PG17_IMAGE = locked_image_ref("POSTGRES_IMAGE")
REPORTS_DIR = ROOT / "artifacts" / "reports"
RAG_REPORTS_DIR = REPORTS_DIR / "rag"

_OWNED_CONTAINER_IDS: set[str] = set()


def _atexit_cleanup() -> None:
    for cid in list(_OWNED_CONTAINER_IDS):
        try:
            subprocess.run(["docker", "rm", "-f", "-v", cid], capture_output=True, timeout=30)
        except Exception:
            pass
        _OWNED_CONTAINER_IDS.discard(cid)


atexit.register(_atexit_cleanup)


class ThrowawayPostgres17:
    def __init__(self) -> None:
        self.name = "cn-tutor85-" + secrets.token_hex(4)
        self.password = secrets.token_hex(16)  # generated per run, never written to logs/files
        self.container_id = ""
        self.port = 0
        self.startup_seconds = 0.0
        self._started = False

    def start(self) -> "ThrowawayPostgres17":
        t0 = time.time()
        cid = subprocess.check_output(
            [
                "docker", "run", "-d",
                "--name", self.name,
                "--label", "codenavi.test=tutor-index-82-86",
                "-e", f"POSTGRES_PASSWORD={self.password}",
                "-p", "127.0.0.1:0:5432",
                PG17_IMAGE,
            ],
            text=True,
        ).strip()
        self.container_id = cid
        _OWNED_CONTAINER_IDS.add(cid)
        try:
            out = subprocess.check_output(["docker", "port", cid, "5432/tcp"], text=True).strip().splitlines()[0]
            self.port = int(out.rsplit(":", 1)[1])
            assert self.port != 8888, "forbidden port 8888"
            deadline = time.time() + 45
            last_err = None
            while time.time() < deadline:
                try:
                    with self.connect() as conn:
                        with conn.cursor() as cur:
                            cur.execute("SELECT pg_is_in_recovery()")
                            if cur.fetchone()[0] is False:
                                self.startup_seconds = round(time.time() - t0, 3)
                                self._started = True
                                return self
                except Exception as exc:
                    last_err = type(exc).__name__
                    time.sleep(0.3)
            raise RuntimeError(f"Postgres did not become ready: {last_err}")
        except Exception:
            self.stop()
            raise

    def connect(self, autocommit: bool = True, connect_timeout: int = 5):
        return connect_psycopg("127.0.0.1", self.port, "postgres", "postgres", self.password, autocommit=autocommit, connect_timeout=connect_timeout)

    def conn_factory(self, autocommit: bool = True):
        return self.connect(autocommit=autocommit)

    def docker_restart(self) -> float:
        assert self.name.startswith("cn-tutor85-") and self.container_id in _OWNED_CONTAINER_IDS
        t0 = time.time()
        subprocess.run(["docker", "restart", self.container_id], capture_output=True, check=True, timeout=60)
        # Ephemeral -p 127.0.0.1:0:5432 host binding may be reallocated by Docker Desktop on restart.
        out = subprocess.check_output(["docker", "port", self.container_id, "5432/tcp"], text=True).strip().splitlines()[0]
        new_port = int(out.rsplit(":", 1)[1])
        assert new_port != 8888
        self.port = new_port
        deadline = time.time() + 45
        while time.time() < deadline:
            try:
                with self.connect(connect_timeout=2) as conn:
                    with conn.cursor() as cur:
                        cur.execute("SELECT count(*) FROM tutor.index_snapshots")
                        cur.fetchone()
                return round(time.time() - t0, 3)
            except Exception:
                time.sleep(0.3)
        raise RuntimeError("Postgres did not recover after docker restart")

    def psql(self, sql: str) -> str:
        return psql_exec_docker(self.container_id, sql)

    def stop(self) -> None:
        if self.container_id:
            subprocess.run(["docker", "rm", "-f", "-v", self.container_id], capture_output=True, timeout=60)
            _OWNED_CONTAINER_IDS.discard(self.container_id)


def read_fixture(name: str):
    return json.loads((ROOT / "workers" / "tutor-index" / "fixtures" / name).read_text(encoding="utf-8"))


def read_json(path: Path):
    return json.loads(path.read_text(encoding="utf-8"))


def write_evidence(filename: str, payload: dict) -> None:
    RAG_REPORTS_DIR.mkdir(parents=True, exist_ok=True)
    out = RAG_REPORTS_DIR / filename
    merged = {}
    if out.exists():
        try:
            merged = json.loads(out.read_text(encoding="utf-8"))
        except Exception:
            merged = {}
    merged.update(payload)
    out.write_text(json.dumps(merged, ensure_ascii=False, indent=2), encoding="utf-8")


def record_section(filename: str, section: str, data) -> None:
    write_evidence(filename, {section: data})
