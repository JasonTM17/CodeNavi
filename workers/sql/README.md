# CodeNavi SQL worker

This Python service executes SQL for a trusted Hydro addon. Hydro remains the authority for accounts, domains, permissions, native records, the task queue and finalization. This worker owns no application database and makes no MongoDB writes.

The implementation contains native PostgreSQL and MySQL adapters, an isolated AST parser, typed full-result comparison, networkless disposable database containers, bounded execution/cancellation, scoped cleanup, a private authenticated HTTP interface, and original fixtures. **Pure logic tests and Windows Docker Desktop native functional gates have been run. Production networkless/Unix-socket isolation and end-to-end platform gates still require a Docker-capable Linux deployment target.** The service's health endpoint does not claim native verification.

## Layout

| Path | Responsibility |
| --- | --- |
| `src/codenavi_sql/cli.py` | Process CLI entrypoint (`health`, `serve`, `integration`, `janitor`) |
| `src/codenavi_sql/contracts/` | Strict payload (`payload.py`), shared protocol (`protocol.py`), errors (`errors.py`) and lossless tagged cells (`codec.py`) |
| `src/codenavi_sql/grading/` | Full bag, ordered, tie-group and bounded tolerant matching (`comparator.py`) |
| `src/codenavi_sql/execution/` | Policy (`policy.py`), orchestration (`executor.py`), Docker slots (`slots.py`) |
| `src/codenavi_sql/execution/drivers/` | Native PostgreSQL/MySQL drivers, restricted fixture provisioning and streaming |
| `src/codenavi_sql/transport/` | Private RPC, authentication, active-attempt cancellation and backpressure (`server.py`) |
| `src/codenavi_sql/certification/` | Explicit native engine gates and 20-problem validation (`integration.py`) |
| `schema/sql-job-v1.schema.json` | SQL schema proposal referencing canonical shared identity |

The package is layered: `contracts/` is the shared leaf (imports only `contracts/`); `grading/`
depends on `contracts/`; `execution/` (including `drivers/`) depends on `contracts/` and `grading/`;
`transport/` and `certification/` depend on `contracts/` and `execution/`; `cli.py` is the only
composition entrypoint. `tests/infra/folder-layout.test.mjs` pins the exact files, forbids new flat
modules and verifies every relative/dynamic `codenavi_sql.*` import resolves inside the package.

## Install and run unit tests

Run from the repository root on **Linux x86_64, CPython 3.12**. The lock records the wheel hashes for that execution target.

```bash
python3.12 -m venv workers/sql/.venv
workers/sql/.venv/bin/python -m pip install --require-hashes -r workers/sql/requirements.lock
PYTHONPATH=workers/sql/src workers/sql/.venv/bin/python -m unittest discover -s tests/sql -p 'test_*.py' -v
```

These tests deliberately distinguish unit/transport checks from native engine gates. They cover exact values beyond JavaScript's safe integer range, decimals, duplicate rows, empty metadata, ties, non-greedy tolerance matching, output beyond preview, parser limits and forbidden nested syntax, shared protocol versions, fixture digests, hidden feedback, private transport, and all 20 content package AST/typed structures.

## Runtime configuration

Set `CODENAVI_POSTGRES_IMAGE` and `CODENAVI_MYSQL_IMAGE` to the real repository-and-digest references from the runtime lock. The source is designed for PostgreSQL 17 and MySQL 8.4; actual server version is read from the native connection on execution. Missing digests or missing Linux memory/PID/CPU/seccomp capability fail preflight. Pull images deliberately before starting the worker; health checks do not install them.

Set `CODENAVI_SQL_TOKEN` to a generated secret of at least 32 bytes and give the same secret only to the trusted adapter. Bind the service to loopback or a private worker network. Do not publish its port to learners. Container deployment may bind `0.0.0.0` only on that private network. Provide TLS/mTLS at the transport boundary if the private worker link crosses hosts.

`CODENAVI_SQL_SLOT_ROOT` is a private, writable absolute directory (default `/var/lib/codenavi-sql/slots`). When the worker itself is in a container, bind this directory at **the exact same absolute path on the host and worker** because the host Docker daemon resolves the socket bind-mount source. Give Docker access only to the trusted worker. The web application and database guests must not receive the Docker socket. Every database guest has network `none`, a read-only root filesystem, a private bounded data tmpfs, capability drop, no-new-privileges, default seccomp and fixed CPU/memory/PID ceilings.

```bash
PYTHONPATH=workers/sql/src workers/sql/.venv/bin/python -m codenavi_sql.cli health
PYTHONPATH=workers/sql/src workers/sql/.venv/bin/python -m codenavi_sql.cli serve --host 127.0.0.1 --port 8110 --slots 2
```

The worker Dockerfile requires both `PYTHON_IMAGE` and `DOCKER_CLI_IMAGE` build arguments with digest-pinned image references. It copies the shared schema from the repository into the image; it does not maintain a second protocol enum definition.

## Native gates

These commands exit nonzero when the engine/isolation capability is unavailable. They never convert missing Docker, missing image digests or missing real engines into passing skipped tests.

```bash
PYTHONPATH=workers/sql/src workers/sql/.venv/bin/python -m codenavi_sql.cli integration --dialect postgresql
PYTHONPATH=workers/sql/src workers/sql/.venv/bin/python -m codenavi_sql.cli integration --dialect mysql
PYTHONPATH=workers/sql/src workers/sql/.venv/bin/python -m codenavi_sql.cli integration --dialect postgresql --catalog content/problems/sql
PYTHONPATH=workers/sql/src workers/sql/.venv/bin/python -m codenavi_sql.cli integration --dialect mysql --catalog content/problems/sql
```

Pass `--report path/to/sql-native-postgresql.json --evidence-ref path/to/sql-native-postgresql.json` to persist a native certificate. Source SHA comes from `--source-commit`, the actual CI `GITHUB_SHA`, `CODENAVI_SOURCE_COMMIT`, or `git rev-parse HEAD`; an unknown SHA fails certification. A successful native report has `contractVersion: 1`, `gate: "sql-native"`, `passed: true`, `sourceCommit`, and `dialects[dialect]` with observed `imageId`, `runtimeDigest`, `cancellationSafe: true` and `evidenceRef`. It also records an explicit `environment`; production certificate validation accepts only Linux/posix reports with Docker-inspected container network `none`, Unix-socket database transport, `/run/codenavi` socket mount and `productionIsolationEvidence: true`. Windows loopback-TCP reports are functional evidence only. The catalog report uses a distinct `sql-content-native` gate and cannot independently certify cancellation.

The first two require native AC/WA, exact decimal/bigint/null/multiplicity, empty-column metadata, errors beyond preview, output overflow, independent driver/role enforcement, physical timeout/cancel, concurrent clean slots and expired manifest cleanup. The latter two validate each reference on all four datasets and require the intentionally wrong query to receive WA. A worker-only pass does not certify Hydro UI → record → task → worker → fenced finalizer integration; that is a separate platform gate.

Run the manifest-scoped janitor periodically and at restart:

```bash
PYTHONPATH=workers/sql/src workers/sql/.venv/bin/python -m codenavi_sql.cli janitor
```

A cleanup failure preserves the manifest in quarantine and returns a system error. The janitor removes only expired resources whose local manifest and Docker labels match. It never uses a broad wildcard to delete host containers or volumes.

## Internal API

All routes require `Authorization: Bearer <worker secret>`.

| Route | Result |
| --- | --- |
| `GET /healthz` | Contract version and actual preflight availability; `nativeVerified` stays false until external evidence certifies the deployment |
| `POST /v1/execute` | Synchronous execution of one server-created attempt; capacity exhaustion is HTTP 429 |
| `POST /v1/cancel` | `{identity}` with the exact active original identity; records cancellation even before execute registration, then requests physical cancellation of that attempt |

The execution payload is strict: `contractVersion`, `identity`, `purpose`, `source`, `spec`, `datasets`, and `testPackageDigest`; optional `problemRevisionId` and `runtimeImageDigest`. Identity uses the canonical record/domain/attempt/generation/lease/sequence schema. The worker increments `sequence` in its final response; the native finalizer must still authenticate and fence it.

`testPackageDigest` here is `sha256:` plus the digest of **canonical JSON of the selected dialect's dataset array** (sorted object keys, compact separators, UTF-8, finite numeric values). The platform must separately verify the immutable published manifest digest before constructing this projection. Fixtures and expected data are internal-only. Never accept this payload from a browser.

Map a canonical SQL exercise by selecting `manifest.sql.dialects[runtimeId]` as `spec`. Select each testcase's `input[runtimeId].schema/seed` and `expected[runtimeId]`; map its `hidden` flag to `visibility`. For Run, include only public cases. `integration.manifest_job` is an executable reference for this mapping. Execution limits within `spec` are snake_case SQL stage budgets; do not pass the generic algorithm limit object unchanged.

Responses contain semantic verdicts, sanitized reason codes, authoritative identity, stage timings, aggregate progress and runtime identities. `timeMs` is measured query/stream wall time, not database CPU time. Memory is omitted until a trustworthy peak is measured. The detailed query stage currently includes stream decoding; decode-only timing is not yet reported independently. Only public datasets can contribute `publicFeedback`, and even that is not automatically authorized for a learner: the platform needs its own public-sample projector. Each table preview is capped to 64 KiB, and the combined public feedback envelope to 256 KiB. Hidden rows, seeds, error text and oracle SQL never appear in this envelope.

## Current limits

DDL/DML answers, arbitrary author routines, custom SQL types, extensions, schema-qualified relations and uncontrolled functions are outside the query policy and remain rejected. Fixture authoring accepts declared CREATE TABLE statements and literal INSERT VALUES under a restricted nonadmin identity. MySQL uses `utf8mb4_0900_bin` to preserve case and avoid the trailing-space PAD SPACE behavior of older collations. MySQL integer physical values map to semantic boolean only when the column contract explicitly declares boolean and the value is 0 or 1.

The 20 exercises remain draft. Their expected rows are independently derived Python fixtures; running both native references and mutants is mandatory before publication. No engine image or SQL capability is marked verified merely because its adapter code exists. Engine restore/start failures, parser infrastructure failures, oracle invalidity, comparator budget overruns and cleanup failures remain system/configuration errors.
