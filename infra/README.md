# Infrastructure (`infra/`)

Runtime composition and repository operations for CodeNavi. The full layer map lives in
[`docs/infrastructure-map.md`](../docs/infrastructure-map.md) and the decision record in
[`docs/adr/0012-leetcode-inspired-infrastructure-and-folder-topology.md`](../docs/adr/0012-leetcode-inspired-infrastructure-and-folder-topology.md).

## Zones

| Path | Owns |
| --- | --- |
| `infra/docker/` | Compose topology (`gateway`, `web`, `dispatcher`, `mongo`, `sandbox`, `sql-worker`) in `compose.yaml` and pinned image lock `images.lock.json` |
| `infra/docker/app/` | Static Web bundle image for preview/verification: `Dockerfile.web` + `web-static-nginx.conf`; production SPA is served by `apps/server`. `dispatcher-health.mjs` remains only as a legacy audit fixture. |
| `infra/docker/gateway/` | Reverse-proxy configuration `Caddyfile` |
| `infra/docker/mongo/` | `mongo-entrypoint.sh` and `mongo-init.js` |
| `infra/docker/sandbox/` | `Dockerfile.sandbox` and `sandbox-mount.yaml` |
| `infra/docker/sql/` | `sql-entrypoint.py` for the SQL worker container |
| `infra/scripts/gates/` | Repository gates: syntax/manifest check, ADR 0009 boundaries, doc-link verification, read-only duplication baseline (`duplication-baseline.mjs`), unit test runner |
| `infra/scripts/certify/` | Judge certification drivers, shared sandbox flow (`certify-common.mjs`), SQL evidence merge, System Design golden vectors and independent oracle |
| `infra/scripts/content/` | Content authoring and certification pipeline, including per-track catalog builders and pattern packs |
| `infra/scripts/ops/` | Backup, restore, restore acceptance, operational data inspection, read-only data reconciliation (`reconcile-data.mjs`) with pure checks/report helpers (`reconcile-checks.mjs`), Mongo integration harness, queue benchmark, capability probe |
| `infra/scripts/local/` | Local environment preparation and Compose wrapper |
| `infra/scripts/lib/` | Shared helpers for argv command execution (`command-runner.mjs`), local certificate fragments and restore fixtures |

No script may sit directly under `infra/scripts/`, and `infra/docker/` holds only `compose.yaml`,
`images.lock.json` and the service folders above. Both layouts, every `package.json` script target
and all compose/Dockerfile path references are checked by `tests/infra/folder-layout.test.mjs`
(`npm test`) and the doc-link gate (`npm run check`). The SQL worker Python package uses the same
layer discipline (`contracts/`, `grading/`, `execution/`, `transport/`, `certification/`, `cli.py`);
see [`workers/sql/README.md`](../workers/sql/README.md).

## Common commands

Run from the repository root:

```sh
npm run check                 # syntax, JSON, ADR 0009 boundaries, doc links
npm test                      # unit/API/contract tests, including topology gates
npm run test:sql              # Python SQL worker tests
npm run test:mongo            # Mongo lifecycle and cross-process integration
npm run test:e2e              # Chromium E2E
npm run content:certify       # content campaign + per-level gates
npm run test:sysdesign:golden # golden vectors + deterministic engine regression
```

Local runtime preparation and operations:

```sh
node infra/scripts/local/prepare-local.mjs
infra/scripts/local/compose.sh config
infra/scripts/ops/backup.sh /absolute/private-backups/codenavi-YYYYMMDD-HHMMSS   # PG17 pg_dump -Fc snapshot, no service stop
infra/scripts/ops/restore.sh /absolute/private-backups/codenavi-YYYYMMDD-HHMMSS codenavi-restore-drill 18080
infra/scripts/ops/pg-backup.sh postgres codenavi codenavi_app /absolute/private-backups/manual-YYYYMMDDT-HHMMSSZ
infra/scripts/ops/pg-restore.sh postgres codenavi codenavi_app /absolute/private-backups/manual-.../<db>-<ts>.dump
node infra/scripts/ops/reconcile-data.mjs --snapshot <export.json>  # read-only D6 reconciliation; --mongo needs MONGODB_URI
```

Backup/restore now target the PostgreSQL 17 `postgres` service: `backup.sh` writes `postgres.dump`
(custom format), `counts.json`, `source-commit.txt`, `images.lock.json` and `SHA256SUMS`; `restore.sh`
restores into a new `codenavi-restore-*` project through `pg-restore.sh`. The legacy Mongo lane
(`web`/`mongo` services, `mongodump`, drain-then-stop) is gone. Details and limits (live drill `NOT_RUN`)
in `docs/backup-restore.md`.

Authoring the content bank:

```sh
npm run content:build:algorithms   # infra/scripts/content/algorithms/build_catalog.py
npm run content:build:sql          # infra/scripts/content/sql/generate_catalog.py
npm run content:build:patterns     # infra/scripts/content/design-patterns/build_catalog.mjs
npm run content:campaign           # regenerates content/game/campaign.json
```

CI (`.github/workflows/ci.yml`) runs three read-only, SHA-pinned jobs on `ubuntu-24.04`: `checks`,
`browser` and `mongo`. Live Linux/GoJudge certification and production deployment stay outside CI
and remain fail-closed.
