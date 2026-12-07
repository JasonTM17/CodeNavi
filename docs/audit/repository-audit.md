# Repository Audit — CodeNavi

Date of audit: baseline taken at HEAD `33abcd5`. The post-baseline auth slice is **not** part of this baseline.

## 1. Repository shape

CodeNavi is a **standalone full-stack monorepo** (npm workspaces: `frontend`, `backend`, `packages/*`), confirmed from the root `package.json` and `README.md`:

- `packages/contracts/` — shared v1 contracts (`@codenavi/contracts`)
- `packages/judge-algorithm/`, `packages/judge-sysdesign/`, `packages/judge-patterns/` — judge engines
- `backend/` — standalone HTTP server (`node:http`), `CodeNaviService`, `MemoryStore` / `MongoStore`, judge adapters
- `frontend/` — modular ESM web UI, 4 pillars
- `services/sql-worker/` — Python SQL worker (`sqlglot` allowlist, PostgreSQL/MySQL drivers)
- `problems/` — 67 problems: 20 algorithms + 20 SQL + 12 system-design + 15 design-patterns
- `infra/` — Docker Compose, Caddyfile, digest locks; `infra/scripts/` holds `check.mjs`, `test.mjs`, `mongo-integration.mjs`, `ops-data.cjs`
- `tests/` — unit, contract, backend HTTP/Mongo integration, SQL, Chromium E2E (`tests/e2e/browser-check.mjs`)

License: root `AGPL-3.0-only`; `problems/` content `CC0-1.0`.

## 2. Baseline verification results (HEAD `33abcd5`)

| Command | Result |
|---|---|
| `npm ci` | PASS — 0 vulnerabilities |
| `npm run build` (`tsc -b --verbose`) | PASS |
| `npm run check` | PASS — 57 JS + 52 TS + 85 JSON |
| `npm test` | PASS — 293/293 |
| `npm run test:sql` | PASS — 63/63 (Python unittest via SQL venv) |
| `npm run test:mongo` | PASS — lifecycle 8/8, HTTP 16/16 |
| `npm run test:e2e` | PASS — 50/50 (Chromium, real backend + frontend) |
| `npm run test:patterns:live` | **NOT_RUN / BLOCKED** — deliberate fail-closed gate (`CODENAVI_LOCAL_PATTERN_CERT=1` required) |

The patterns live gate is a designed fail-closed state, not a defect: production requires `GO_JUDGE_URL` and `P04_PATTERN_MATRIX` attestation, and the local corpus mode is only enabled via `CODENAVI_LOCAL_PATTERN_CERT=1` (see `docs/architecture.md`, ADR 0007).

## 3. Toolchain observed

- Node.js 24.12.0, npm 11.6.2 (matches README's verified requirement of Node 24.x / npm 11+)
- Python: system 3.14.2; SQL worker venv 3.12.13
- Docker 29.9.1, Go 1.26.5, WSL present
- **`go-judge` is absent from PATH.** This corroborates the blocked/not-certified status of GoJudge-backed execution (algorithm matrix sandbox isolation, GoJudge-backed pattern harness execution per `P04_PATTERN_MATRIX`).

## 4. Documentation consistency — stale Hydro references

The **source of truth is the standalone codebase** (root `README.md`, `package.json`, `infra/`). Several docs still describe the earlier **Hydro-based addon architecture** and are stale on these points:

- `docs/architecture.md` describes CodeNavi as "an addon/module extension inside the full Hydro repository", with `packages/hydrooj` owning identity/session/domain, Hydro `RecordModel`/`TaskModel`/`ProblemModel`, a Hydro trusted dispatcher, and plugins (`codenavi-method`, `codenavi-sql`, `codenavi-ui`, etc.). The standalone reality is a self-hosted `node:http` backend with `MemoryStore`/`MongoStore` and `@codenavi/*` workspace packages.
- `docs/api-contracts.md` states routes "are implemented by the CodeNavi Hydro addons" and that responses go "through Hydro's supported response interface"; sessions/CSRF are described as inherited from the Hydro session. In the standalone backend these are implemented directly by `@codenavi/backend`.
- Stale path references: `modules/codenavi-algorithm`, `modules/codenavi-sysdesign`, `modules/codenavi-patterns`, `services/codenavi-sql-worker`, `plugins/codenavi-*`, `scripts/codenavi/test-algorithm-matrix.sh` — none of these exist in the standalone tree.

Judgment: domain rules, trust boundaries, contracts (v1 schema, idempotency, cleanup fences, replay-safe contest projection) remain conceptually valid, but **any deployment/upgrade procedure that assumes Hydro must be treated as superseded** until the docs are rewritten against the standalone backend.

## 5. Current work

The post-baseline auth slice is excluded from this baseline. Baseline evidence above describes HEAD `33abcd5` only.

## 6. Open items

1. Rewrite `docs/architecture.md` and `docs/api-contracts.md` to match the standalone monorepo (or add an explicit "historical Hydro" banner).
2. Certify GoJudge-backed execution on a Linux judge host (blocked here: go-judge absent from PATH).
3. Decide whether to run `test:patterns:live` locally with the deliberate `CODENAVI_LOCAL_PATTERN_CERT=1` opt-in, or keep it documented as fail-closed.
4. Re-baseline after the auth slice lands.
