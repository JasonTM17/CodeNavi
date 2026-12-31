"""Standby reaper for expired ephemeral SQL slots (A08/OPS hygiene).

Split out of :mod:`codenavi_sql.execution.slots` so that production module stays
inside the 600-LOC gate. The reaper only ever touches resources it can prove
belong to this worker: a locally manifested, name-matched slot directory whose
recorded database/roles match the published identifier shapes.
"""
from __future__ import annotations

import json
import re
import shutil
import time

from .slots import EPHEMERAL_MODE, MANAGED_LABEL, SLOT_NAME, JudgeError, SlotConfig, _docker


def reap_expired(config: SlotConfig) -> dict:
    """Only expired, locally manifested and Docker-label-matched resources."""
    count = 0
    quarantined = 0
    if not config.root.exists():
        return {"removed": 0, "quarantined": 0}
    for path in config.root.iterdir():
        if path.is_symlink() or not path.is_dir() or not SLOT_NAME.fullmatch(path.name):
            continue
        manifest_file = path / "manifest.json"
        if manifest_file.is_symlink():
            continue
        try:
            manifest = json.loads(manifest_file.read_text(encoding="utf-8"))
            if manifest.get("slotId") != path.name or manifest.get("expiresAt", float("inf")) > time.time():
                continue
            if manifest.get("backend") == EPHEMERAL_MODE:
                if _reap_ephemeral(config, manifest):
                    shutil.rmtree(path)
                    count += 1
                else:
                    quarantined += 1
                continue
            target = manifest.get("containerId") or "codenavi-sql-"+path.name
            inspection = _docker(config, ["inspect", target], check=False, timeout=5)
            if inspection.returncode == 0:
                labels = json.loads(inspection.stdout)[0]["Config"]["Labels"]
                if labels.get(MANAGED_LABEL) != "sql-slot" or labels.get("io.codenavi.slot") != path.name:
                    quarantined += 1
                    continue
                _docker(config, ["rm", "--force", "--volumes", target], timeout=15)
            remaining = _docker(config, ["ps", "-aq", "--filter", "name=^/codenavi-sql-"+path.name+"$"], timeout=5)
            if remaining.stdout.strip():
                quarantined += 1
                continue
            shutil.rmtree(path)
            count += 1
        except (OSError, ValueError, KeyError, JudgeError):
            quarantined += 1
    return {"removed": count, "quarantined": quarantined}


def _reap_ephemeral(config: SlotConfig, manifest: dict) -> bool:
    """Drop the per-attempt database and roles via the shared teardown helper."""
    dialect = manifest.get("dialect")
    database = manifest.get("database", "")
    roles = [role for role in (manifest.get("authorRole", ""), manifest.get("candidateRole", ""))
             if isinstance(role, str) and re.fullmatch(r"cn[ac]_(?:[a-f0-9]{24}|[a-f0-9]{32})", role)]
    target = config.targets.get(dialect) if dialect else None
    if target is None or not re.fullmatch(r"codenavi_[a-f0-9]{32}", database) or not target.admin_password:
        return False
    from .readonly_dialect_provisioner import (
        cleanup_mysql_ephemeral,
        cleanup_postgresql_ephemeral,
    )

    try:
        if dialect == "postgresql":
            import psycopg
            with psycopg.connect(host=target.host, port=target.port, dbname="postgres", user=target.admin_user,
                                 password=target.admin_password, autocommit=True, connect_timeout=5) as admin:
                cleanup_postgresql_ephemeral(admin, database, roles)
            return True
        import pymysql
        with pymysql.connect(host=target.host, port=target.port, user=target.admin_user,
                             password=target.admin_password, autocommit=True, connect_timeout=5) as admin:
            with admin.cursor() as cursor:
                cleanup_mysql_ephemeral(cursor, database, roles)
        return True
    except Exception:
        return False
