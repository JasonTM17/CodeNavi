"""Disposable, networkless database sandboxes with manifest-scoped cleanup.

Two backends are supported and never mix:

* ``docker`` (offline certification tool only): a single-use database container
  started through the trusted worker's Docker socket.
* ``ephemeral`` (default deployment): a per-attempt database plus two
  ``NOSUPERUSER NOCREATEDB`` roles created inside a dedicated internal database
  container (``sql-sandbox-pg`` / ``sql-sandbox-mysql``). No host socket, no
  privileged container, and every attempt is dropped ``CASCADE`` afterwards.

SQL always goes through database drivers, never a host CLI.
"""
from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import socket
import subprocess
import tempfile
import time
import uuid

from ..contracts.errors import ConfigurationError, JudgeError

PINNED_IMAGE = re.compile(r"[a-zA-Z0-9./:_-]+@sha256:[a-f0-9]{64}\Z")
SLOT_NAME = re.compile(r"[a-f0-9]{32}\Z")
MANAGED_LABEL = "io.codenavi.managed"

DOCKER_MODE = "docker"
EPHEMERAL_MODE = "ephemeral"


@dataclass(frozen=True)
class SandboxTarget:
    """Admin connection to a shared internal database sandbox container."""

    host: str
    port: int
    admin_user: str
    admin_password: str


@dataclass(frozen=True)
class SlotConfig:
    root: Path
    images: dict[str, str]
    docker: str = "docker"
    memory_bytes: int = 512*1024*1024
    disk_bytes: int = 256*1024*1024
    pids: int = 128
    tmpfs_bytes: int = 64*1024*1024
    mode: str = DOCKER_MODE
    targets: dict[str, SandboxTarget] = field(default_factory=dict)

    @classmethod
    def from_env(cls) -> "SlotConfig":
        default_root = str(Path(tempfile.gettempdir()) / "codenavi-sql" / "slots") if os.name == "nt" else "/var/lib/codenavi-sql/slots"
        mode = os.environ.get("CODENAVI_SQL_SANDBOX_MODE", DOCKER_MODE)
        targets = {
            dialect: target
            for dialect, target in (
                ("postgresql", _target_from_env("PG", "postgresql", 5432, "codenavi_sandbox_admin")),
                ("mysql", _target_from_env("MYSQL", "mysql", 3306, "root")),
            )
            if target is not None
        }
        return cls(
            Path(os.environ.get("CODENAVI_SQL_SLOT_ROOT", default_root)),
            {
                "postgresql": os.environ.get("CODENAVI_POSTGRES_IMAGE", ""),
                "mysql": os.environ.get("CODENAVI_MYSQL_IMAGE", ""),
            },
            mode=mode,
            targets=targets,
        )


def _target_from_env(prefix: str, dialect: str, default_port: int, default_user: str) -> SandboxTarget | None:
    host = os.environ.get(f"CODENAVI_{prefix}_SANDBOX_HOST", "").strip()
    if not host:
        return None
    raw_port = os.environ.get(f"CODENAVI_{prefix}_SANDBOX_PORT", str(default_port))
    try:
        port = int(raw_port)
    except ValueError:
        raise ConfigurationError("INVALID_SANDBOX_TARGET") from None
    if not 1 <= port <= 65535:
        raise ConfigurationError("INVALID_SANDBOX_TARGET")
    return SandboxTarget(
        host=host,
        port=port,
        admin_user=os.environ.get(f"CODENAVI_{prefix}_SANDBOX_USER", default_user).strip() or default_user,
        admin_password=os.environ.get(f"CODENAVI_{prefix}_SANDBOX_PASSWORD", ""),
    )


def _docker(config: SlotConfig, args: list[str], *, env: dict | None = None, timeout: float = 30, check: bool = True) -> subprocess.CompletedProcess:
    command_env = {"PATH": os.environ.get("PATH", os.defpath)}
    if env:
        command_env.update(env)
    try:
        result = subprocess.run([config.docker, *args], text=True, capture_output=True, timeout=timeout, check=False, env=command_env)
    except (FileNotFoundError, PermissionError):
        raise ConfigurationError("DOCKER_UNAVAILABLE") from None
    except subprocess.TimeoutExpired:
        raise JudgeError("CONTAINER_CONTROL_TIMEOUT") from None
    if check and result.returncode:
        raise JudgeError("CONTAINER_CONTROL_ERROR")
    return result


def preflight(config: SlotConfig, dialect: str) -> dict:
    if config.mode == EPHEMERAL_MODE:
        return _preflight_ephemeral(config, dialect)
    image = config.images.get(dialect, "")
    if not PINNED_IMAGE.fullmatch(image):
        return {"available": False, "reasonCode": "ENGINE_DIGEST_REQUIRED"}
    try:
        # Independent read-only probes. Always recheck both before each slot.
        with ThreadPoolExecutor(max_workers=1) as pool:
            inspection = pool.submit(_docker, config, ["image", "inspect", image], timeout=5)
            info = json.loads(_docker(config, ["info", "--format", "{{json .}}"], timeout=5).stdout)
        if info.get("OSType") != "linux" or not info.get("MemoryLimit") or not info.get("PidsLimit") or not (info.get("CPUCfsQuota") or info.get("CpuCfsQuota")):
            raise ConfigurationError("LINUX_RESOURCE_ISOLATION_REQUIRED")
        sec_opts = [str(o).lower() for o in info.get("SecurityOptions", [])]
        if not any("seccomp" in option and "unconfined" not in option for option in sec_opts):
            raise ConfigurationError("SECCOMP_REQUIRED")
        image_info = json.loads(inspection.result().stdout)[0]
        digest = image.split("@", 1)[1]
        if not any(ref.endswith("@"+digest) for ref in image_info.get("RepoDigests", [])):
            raise ConfigurationError("ENGINE_DIGEST_MISMATCH")
        return {"available": True, "image": image, "imageId": image_info["Id"], "nativeVerified": False, "mode": DOCKER_MODE}
    except (JudgeError, ValueError, KeyError, IndexError) as exc:
        return {"available": False, "reasonCode": exc.code if isinstance(exc, JudgeError) else "INVALID_DOCKER_RESPONSE"}


def _preflight_ephemeral(config: SlotConfig, dialect: str) -> dict:
    target = config.targets.get(dialect)
    if target is None or not target.admin_password:
        return {"available": False, "reasonCode": "SANDBOX_TARGET_REQUIRED"}
    try:
        with socket.create_connection((target.host, target.port), timeout=3):
            pass
    except OSError:
        return {"available": False, "reasonCode": "SANDBOX_UNAVAILABLE"}
    return {
        "available": True,
        "mode": EPHEMERAL_MODE,
        "host": target.host,
        "port": target.port,
        "nativeVerified": False,
    }


def _base_create_args(config: SlotConfig, dialect: str, slot_id: str, socket_mount: str, initdb_mount: str) -> list[str]:
    win_tcp = os.name == "nt"
    container_port = 5432 if dialect == "postgresql" else 3306
    # The manifest already tracks the unique name if detached startup fails
    # before Docker returns the id. Keep the socket path on Linux unchanged.
    return [*(["run", "--detach"] if win_tcp else ["create"]), "--pull=never",
            "--name", "codenavi-sql-"+slot_id,
            "--label", MANAGED_LABEL+"=sql-slot", "--label", "io.codenavi.slot="+slot_id,
            *(["--publish", f"127.0.0.1::{container_port}"] if win_tcp else ["--network", "none"]),
            "--read-only", "--cap-drop", "ALL",
            "--security-opt", "no-new-privileges", "--pids-limit", str(config.pids),
            "--memory", str(config.memory_bytes), "--memory-swap", str(config.memory_bytes),
            "--cpus", "1", "--user", "999:999", "--log-driver", "none",
            "--tmpfs", f"/tmp:rw,noexec,nosuid,size={config.tmpfs_bytes},mode=1777",
            *([] if win_tcp else ["--mount", socket_mount, "--mount", initdb_mount]),
            "--ulimit", "nofile=256:256"]


class Slot:
    def __init__(self, config: SlotConfig, dialect: str, attempt_id: str) -> None:
        self.config, self.dialect = config, dialect
        self.id = uuid.uuid4().hex
        self.path = config.root / self.id
        self.socket_path = self.path / "sockets"
        self.initdb_path = self.path / "initdb"
        self.password = secrets.token_urlsafe(32)
        self.author_password = secrets.token_urlsafe(32)
        self.candidate_password = secrets.token_urlsafe(32)
        self.container_id: str | None = None
        self.tcp_port: int | None = None
        self.attempt_id = attempt_id
        self.runtime: dict = {}
        self.preflight_ms = self.ready_ms = self.seed_ms = 0.0
        self.backend = EPHEMERAL_MODE if config.mode == EPHEMERAL_MODE else DOCKER_MODE
        target = config.targets.get(dialect) if self.backend == EPHEMERAL_MODE else None
        # Identifier budget: 32 hex digits keep every name well under 63 bytes.
        # Role names must ALSO fit MySQL 8's hard 32-character user limit
        # (ERROR 1470), so the role prefix carries only 24 of those hex digits
        # (`cna_`/`cnc_` + 24 = 28 characters) while the database keeps the
        # full 32-hex id in its manifest-verified `codenavi_<hex32>` form.
        self.database = "codenavi_" + self.id if target else "codenavi"
        self.author_role = f"cna_{self.id[:24]}" if target else "codenavi_author"
        self.candidate_role = f"cnc_{self.id[:24]}" if target else "codenavi_candidate"
        self.host = target.host if target else "127.0.0.1"
        self.port = target.port if target else None
        self.admin_user = (
            target.admin_user if target else ("codenavi_bootstrap" if dialect == "postgresql" else "root")
        )
        self.admin_password = target.admin_password if target else self.password

    def __enter__(self) -> "Slot":
        start = time.perf_counter()
        capability = preflight(self.config, self.dialect)
        self.preflight_ms = (time.perf_counter() - start) * 1000
        if not capability["available"]:
            raise ConfigurationError(capability["reasonCode"])
        self.runtime = capability
        if not self.config.root.is_absolute() or self.config.root.is_symlink():
            raise ConfigurationError("INVALID_SLOT_ROOT")
        self.config.root.mkdir(parents=True, exist_ok=True, mode=0o700)
        if self.config.root.is_symlink():
            raise ConfigurationError("INVALID_SLOT_ROOT")
        self.path.mkdir(mode=0o700)
        self.socket_path.mkdir(mode=0o777)
        self.socket_path.chmod(0o777)  # only this private parent is mounted in guest
        self._write_ready_hook()
        manifest = {"version": 1, "slotId": self.id, "attemptId": self.attempt_id, "dialect": self.dialect,
                    "image": self.config.images.get(self.dialect, ""), "backend": self.backend,
                    "database": self.database, "authorRole": self.author_role,
                    "candidateRole": self.candidate_role, "expiresAt": time.time()+300,
                    "containerId": None, "state": "creating"}
        self.manifest = manifest
        self._write_manifest()
        if self.backend == EPHEMERAL_MODE:
            try:
                self._create_ephemeral()
                self.manifest["state"] = "ready"
                self._write_manifest()
                return self
            except Exception:
                self.cleanup()
                raise
        win_tcp = os.name == "nt"
        container_port = 5432 if self.dialect == "postgresql" else 3306
        common = _base_create_args(self.config, self.dialect, self.id, self._socket_mount(), self._initdb_mount())
        env: dict = {}
        if self.dialect == "postgresql":
            # Only initdb on the single-use tmpfs can skip the final sync.
            env = {"POSTGRES_PASSWORD": self.password, "POSTGRES_USER": "codenavi_bootstrap", "POSTGRES_DB": "codenavi", "POSTGRES_INITDB_ARGS": "--auth-local=scram-sha-256 --auth-host=scram-sha-256 --no-sync", "PGDATA": "/var/lib/postgresql/data"}
            common += ["--tmpfs", f"/var/lib/postgresql/data:rw,noexec,nosuid,size={self.config.disk_bytes},uid=999,gid=999,mode=0700",
                       "--tmpfs", "/var/run/postgresql:rw,noexec,nosuid,size=1048576,uid=999,gid=999,mode=0755"]
            listen_args = ["-c", "listen_addresses=*", "-c", "port=5432"] if win_tcp else ["-c", "unix_socket_directories=/run/codenavi,/var/run/postgresql", "-c", "listen_addresses="]
            command = ["postgres", *listen_args, "-c", "max_parallel_workers_per_gather=0", "-c", "shared_buffers=64MB", "-c", "work_mem=4MB", "-c", "temp_file_limit=65536", "-c", "max_connections=12", "-c", "log_statement=none", "-c", "log_min_error_statement=panic", "-c", "log_min_messages=panic", "-c", "log_connections=off", "-c", "log_disconnections=off"]
        else:
            # The query policy excludes named zones. Both server and learner
            # sessions use the numeric UTC offset, independent of timezone tables.
            env = {"MYSQL_ROOT_PASSWORD": self.password, "MYSQL_DATABASE": "codenavi",
                   "MYSQL_INITDB_SKIP_TZINFO": "1"}
            common += ["--tmpfs", f"/var/lib/mysql:rw,noexec,nosuid,size={self.config.disk_bytes},uid=999,gid=999,mode=0750",
                       "--tmpfs", "/var/run/mysqld:rw,noexec,nosuid,size=1048576,uid=999,gid=999,mode=0755"]
            net_args = ["--port=3306", "--bind-address=0.0.0.0"] if win_tcp else ["--skip-networking", "--socket=/run/codenavi/mysql.sock"]
            command = ["mysqld", *net_args, "--mysqlx=0", "--skip-log-bin", "--local-infile=0", "--secure-file-priv=NULL", "--max-allowed-packet=16M", "--max-connections=12", "--innodb-buffer-pool-size=64M", "--performance-schema=OFF", "--tmp-table-size=16M", "--max-heap-table-size=16M", "--character-set-server=utf8mb4", "--collation-server=utf8mb4_0900_bin", "--default-time-zone=+00:00", "--sql-mode=STRICT_TRANS_TABLES,ONLY_FULL_GROUP_BY,NO_ZERO_DATE,NO_ZERO_IN_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION", "--log-error-verbosity=1"]
        for key in env:
            common += ["--env", key]
        try:
            created = _docker(self.config, common+[self.config.images[self.dialect], *command], env=env)
            cid = created.stdout.strip()
            if not re.fullmatch(r"[a-f0-9]{64}", cid):
                raise JudgeError("INVALID_CONTAINER_ID")
            self.container_id = cid
            self.manifest.update(containerId=cid, state="starting")
            self._write_manifest()
            if not win_tcp:
                _docker(self.config, ["start", cid])
            if win_tcp:
                port_out = _docker(self.config, ["port", cid, f"{container_port}/tcp"], timeout=5).stdout.strip().splitlines()[0]
                self.tcp_port = int(port_out.rsplit(":", 1)[-1])
            return self
        except Exception:
            self.cleanup()
            raise

    # ------------------------------------------------------------------ ephemeral
    def _admin_connection(self, database: str | None = None):
        """Trusted admin connection to the shared sandbox container (never the learner)."""
        if self.dialect == "postgresql":
            import psycopg
            return psycopg.connect(
                host=self.host, port=self.port, dbname=database or "postgres",
                user=self.admin_user, password=self.admin_password,
                autocommit=True, connect_timeout=5,
            )
        import pymysql
        return pymysql.connect(
            host=self.host, port=self.port, user=self.admin_user, password=self.admin_password,
            database=database, charset="utf8mb4", autocommit=True, connect_timeout=5,
        )

    def _create_ephemeral(self) -> None:
        """Create the per-attempt database. Roles are created by driver.provision."""
        if not re.fullmatch(r"codenavi_[a-f0-9]{32}", self.database):
            raise JudgeError("INVALID_SLOT_DATABASE")
        with self._admin_connection() as admin:
            if self.dialect == "postgresql":
                from psycopg import sql
                admin.execute(
                    sql.SQL("CREATE DATABASE {} OWNER {}").format(
                        sql.Identifier(self.database), sql.Identifier(self.admin_user),
                    ),
                )
                admin.execute(
                    sql.SQL("REVOKE ALL ON DATABASE {} FROM PUBLIC").format(sql.Identifier(self.database)),
                )
                admin.execute(
                    sql.SQL("GRANT CONNECT ON DATABASE {} TO {}").format(
                        sql.Identifier(self.database), sql.Identifier(self.admin_user),
                    ),
                )
            else:
                admin.cursor().execute(
                    f"CREATE DATABASE `{self.database}` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin"
                )

    def _drop_ephemeral(self) -> None:
        with self._admin_connection() as admin:
            if self.dialect == "postgresql":
                from psycopg import sql
                admin.execute(
                    sql.SQL(
                        "SELECT pg_terminate_backend(pid) FROM pg_stat_activity "
                        "WHERE datname = %s AND pid <> pg_backend_pid()"
                    ),
                    (self.database,),
                )
                admin.execute(
                    sql.SQL("DROP DATABASE IF EXISTS {} WITH (FORCE)").format(sql.Identifier(self.database)),
                )
                for role in (self.author_role, self.candidate_role):
                    self._drop_owned_by(admin, role)
                    admin.execute(sql.SQL("DROP ROLE IF EXISTS {}").format(sql.Identifier(role)))
            else:
                with admin.cursor() as cursor:
                    cursor.execute(f"DROP DATABASE IF EXISTS `{self.database}`")
                    for role in (self.author_role, self.candidate_role):
                        cursor.execute(f"DROP USER IF EXISTS '{role}'@'%'")
                        cursor.execute(f"DROP USER IF EXISTS '{role}'@'localhost'")

    def _pg_role_exists(self, admin, role: str) -> bool:
        """Report whether PostgreSQL still knows `role` (no implicit failure)."""
        row = admin.execute("SELECT 1 FROM pg_roles WHERE rolname = %s", (role,)).fetchone()
        return row is not None

    def _drop_owned_by(self, admin, role: str) -> None:
        """Drop a role's owned objects only when the role still exists.

        PostgreSQL raises UndefinedObject for `DROP OWNED BY` on a role that a
        prior attempt, early unwind or standby reaper already removed, which
        would otherwise quarantine a healthy slot and overwrite a WA/CANCELED
        verdict with SE/SLOT_CLEANUP_FAILED.
        """
        if not self._pg_role_exists(admin, role):
            return
        import psycopg
        from psycopg import sql
        try:
            admin.execute(sql.SQL("DROP OWNED BY {}").format(sql.Identifier(role)))
        except psycopg.errors.UndefinedObject:
            # Lost the race with another cleanup between check and DROP.
            return

    def _terminate_ephemeral(self) -> None:
        try:
            with self._admin_connection() as admin:
                if self.dialect == "postgresql":
                    admin.execute(
                        "SELECT pg_terminate_backend(pid) FROM pg_stat_activity "
                        "WHERE datname = %s AND usename = ANY(%s) AND pid <> pg_backend_pid()",
                        (self.database, [self.author_role, self.candidate_role]),
                    )
                else:
                    import pymysql
                    with admin.cursor() as cursor:
                        cursor.execute(
                            "SELECT id FROM information_schema.processlist WHERE db = %s AND user IN (%s, %s)",
                            (self.database, self.author_role, self.candidate_role),
                        )
                        for (thread_id,) in cursor.fetchall():
                            if not isinstance(thread_id, int):
                                continue
                            try:
                                cursor.execute(f"KILL {thread_id}")
                            except pymysql.MySQLError as exc:
                                # MySQL 1094: the session already ended between
                                # processlist and KILL; termination succeeded.
                                if exc.args and exc.args[0] == 1094:
                                    continue
                                raise
        except Exception:
            raise JudgeError("SLOT_TERMINATION_FAILED") from None

    # ----------------------------------------------------------------- container
    def _socket_mount(self) -> str:
        return f"type=bind,src={self.socket_path},dst=/run/codenavi"

    def _initdb_mount(self) -> str:
        return f"type=bind,src={self.initdb_path},dst=/docker-entrypoint-initdb.d,readonly"

    def _write_ready_hook(self) -> None:
        self.initdb_path.mkdir(parents=True, exist_ok=True, mode=0o755)
        self.initdb_path.chmod(0o755)
        ready_hook = self.initdb_path / "99-codenavi-ready.sh"
        ready_hook.write_text("touch /run/codenavi/init-complete\n", encoding="utf-8")
        ready_hook.chmod(0o644)

    def _write_manifest(self) -> None:
        path = self.path / "manifest.json"
        path.write_text(json.dumps(self.manifest), encoding="utf-8")
        path.chmod(0o600)

    def was_oom_killed(self) -> bool:
        if self.backend == EPHEMERAL_MODE or not self.container_id:
            return False
        try:
            inspected = json.loads(_docker(self.config, ["inspect", self.container_id], timeout=5).stdout)
            return inspected[0].get("State", {}).get("OOMKilled") is True
        except (JudgeError, ValueError, IndexError):
            return False

    def isolation_evidence(self) -> dict:
        if self.backend == EPHEMERAL_MODE:
            return {
                "backend": EPHEMERAL_MODE,
                "containerNetwork": "internal-dedicated",
                "database": self.database,
                "authorRole": self.author_role,
                "candidateRole": self.candidate_role,
                "productionIsolationEvidence": False,
                "note": "per-attempt database + NOSUPERUSER roles inside an internal-only sandbox container",
            }
        if not self.container_id:
            raise JudgeError("CONTAINER_ID_REQUIRED")
        inspected = json.loads(_docker(self.config, ["inspect", self.container_id], timeout=5).stdout)[0]
        host_config = inspected.get("HostConfig", {})
        network_mode = host_config.get("NetworkMode") or "unknown"
        transport = "loopback-tcp" if self.tcp_port is not None else "unix-socket"
        socket_mounted = any(
            mount.get("Type") == "bind" and mount.get("Destination") == "/run/codenavi"
            for mount in inspected.get("Mounts", [])
        )
        return {
            "backend": DOCKER_MODE,
            "containerNetwork": network_mode,
            "databaseTransport": transport,
            "socketMountPresent": socket_mounted,
            "productionIsolationEvidence": network_mode == "none" and transport == "unix-socket" and socket_mounted,
        }

    def usage(self) -> dict | None:
        """Read counters in the private cgroup before removing this SQL slot."""
        if self.backend == EPHEMERAL_MODE or not self.container_id:
            return None
        try:
            lines = _docker(self.config, ["exec", self.container_id, "cat",
                          "/sys/fs/cgroup/memory.peak", "/sys/fs/cgroup/cpu.stat"], timeout=3).stdout.splitlines()
            counters = dict(line.split() for line in lines[1:])
            return {"peakBytes": int(lines[0]), "cpuUs": int(counters["usage_usec"]),
                    "throttledUs": int(counters["throttled_usec"])}
        except (JudgeError, ValueError, IndexError, KeyError):
            return None

    def terminate(self) -> None:
        if self.backend == EPHEMERAL_MODE:
            self._terminate_ephemeral()
            return
        if self.container_id:
            _docker(self.config, ["kill", self.container_id], check=False, timeout=10)

    def cleanup(self) -> None:
        if self.backend == EPHEMERAL_MODE:
            try:
                self._drop_ephemeral()
                actual = self._database_exists()
            except JudgeError:
                raise
            except Exception:
                actual = True
            if actual:
                if self.path.exists():
                    self.manifest["state"] = "quarantined"
                    self._write_manifest()
                raise JudgeError("SLOT_CLEANUP_FAILED")
            if self.path.exists():
                shutil.rmtree(self.path)
            return
        target = self.container_id or "codenavi-sql-"+self.id
        try:
            _docker(self.config, ["rm", "--force", "--volumes", target], check=False, timeout=15)
            remaining = _docker(self.config, ["ps", "-aq", "--filter", "name=^/codenavi-sql-"+self.id+"$"], timeout=5)
            if remaining.stdout.strip():
                raise JudgeError("SLOT_CLEANUP_FAILED")
        except JudgeError:
            if self.path.exists():
                self.manifest["state"] = "quarantined"
                self._write_manifest()
            raise JudgeError("SLOT_CLEANUP_FAILED") from None
        if self.path.exists():
            shutil.rmtree(self.path)

    def _database_exists(self) -> bool:
        try:
            with self._admin_connection() as admin:
                if self.dialect == "postgresql":
                    row = admin.execute("SELECT 1 FROM pg_database WHERE datname = %s", (self.database,)).fetchone()
                    return row is not None
                with admin.cursor() as cursor:
                    cursor.execute("SELECT 1 FROM information_schema.schemata WHERE schema_name = %s", (self.database,))
                    return cursor.fetchone() is not None
        except Exception:
            return True

    def __exit__(self, *_args) -> None:
        self.cleanup()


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
    """Drop the per-attempt database and roles recorded in the manifest."""
    dialect = manifest.get("dialect")
    database = manifest.get("database", "")
    roles = [manifest.get("authorRole", ""), manifest.get("candidateRole", "")]
    target = config.targets.get(dialect) if dialect else None
    if target is None or not re.fullmatch(r"codenavi_[a-f0-9]{32}", database) or not target.admin_password:
        return False
    try:
        if dialect == "postgresql":
            import psycopg
            from psycopg import sql
            with psycopg.connect(host=target.host, port=target.port, dbname="postgres", user=target.admin_user,
                                 password=target.admin_password, autocommit=True, connect_timeout=5) as admin:
                admin.execute(
                    sql.SQL("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = %s AND pid <> pg_backend_pid()"),
                    (database,),
                )
                admin.execute(sql.SQL("DROP DATABASE IF EXISTS {} WITH (FORCE)").format(sql.Identifier(database)))
                for role in roles:
                    if re.fullmatch(r"cn[ac]_[a-f0-9]{24}|cn[ac]_[a-f0-9]{32}", role):
                        admin.execute(sql.SQL("DROP ROLE IF EXISTS {}").format(sql.Identifier(role)))
            return True
        import pymysql
        with pymysql.connect(host=target.host, port=target.port, user=target.admin_user,
                             password=target.admin_password, autocommit=True, connect_timeout=5) as admin:
            with admin.cursor() as cursor:
                cursor.execute(f"DROP DATABASE IF EXISTS `{database}`")
                for role in roles:
                    if re.fullmatch(r"cn[ac]_[a-f0-9]{24}|cn[ac]_[a-f0-9]{32}", role):
                        cursor.execute(f"DROP USER IF EXISTS '{role}'@'%'")
        return True
    except Exception:
        return False
