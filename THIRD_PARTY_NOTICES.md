# Third-Party Notices & Content Licensing

CodeNavi is licensed under **GNU Affero General Public License v3.0 only (`AGPL-3.0-only`)** — see [LICENSE](LICENSE).

This document records the project's upstream lineage, problem-bank licenses verified from repository manifests, and direct software dependencies declared in the repository. It does **not** alter the license of any upstream project or replace the full corresponding-source obligations of `AGPL-3.0-only`.

## 1. Upstream Lineage & Provenance

As recorded in [ADR 0001](docs/adr/0001-platform-foundation.md) and [README.md](README.md):

| Component | Pinned Reference / Commit | Note |
|---|---|---|
| Hydro OJ lineage | `b615eaaa70fdaadf075d11973d20bc61c0d0e3b4` | Historical design lineage and data-model provenance; CodeNavi runs standalone and does not vendor `packages/hydrooj`, `packages/hydrojudge`, or `packages/ui-default`. |
| `testlib` lineage | `2d20123984e9479b8a56ebe0d6a51e23ad7c35b3` | Historical checker provenance retained in repository documentation. |

Public redistributions of CodeNavi must preserve applicable copyright notices and provide corresponding source under [LICENSE](LICENSE) (`AGPL-3.0-only`).

## 2. Practice Problem Bank (`content/problems/`)

Exact counts verified from `provenance.license` fields across all 99 published manifests:

| Pillar | Directory | Count | Declared License |
|---|---|---:|---|
| Algorithm OJ | `content/problems/algorithms/*/problem.json` | 32 | `CC0-1.0` |
| System Design Crash Lab | `content/problems/system-design/*/problem.json` | 20 | `CC0-1.0` |
| Design Pattern Studio | `content/problems/design-patterns/*/problem.json` | 15 | `CC0-1.0` |
| SQL Sandbox | `content/problems/sql/*/manifest.json` | 32 | `AGPL-3.0-only` |
| **Total** | | **99** | **67 `CC0-1.0` / 32 `AGPL-3.0-only`** |

The difference between the 67 `CC0-1.0` problems and the 32 `AGPL-3.0-only` SQL problems reflects the current manifest declarations. Unifying SQL under `CC0-1.0` would require an explicit licensing decision from the copyright holder before editing those manifests.

## 3. Direct Declared Dependencies

Direct dependencies declared in repository build manifests (transitive licenses remain governed by each ecosystem's lockfile and upstream repository):

### JavaScript / TypeScript (`package.json`, `apps/api/package.json`, `apps/web/package.json`)

- **Runtime:** `antd`, `@ant-design/icons`, `react`, `react-dom`, `mongodb`
- **Development / Build / Test:** `@types/node`, `esbuild`, `mongodb-memory-server`, `playwright-core`, `typescript`

### Spring Boot Backend (`apps/server/build.gradle.kts`, `apps/server/app/build.gradle.kts`)

- **Toolchain / Plugins:** Kotlin (`2.1.21`), Spring Boot (`3.4.5`), Spring Dependency Management (`1.1.7`)
- **Runtime:** Spring Boot Starters (`web`, `security`, `jdbc`, `actuator`, `validation`), Flyway (`flyway-core`, `flyway-database-postgresql`), PostgreSQL JDBC Driver (`org.postgresql:postgresql`), Kotlin Reflect
- **Test:** Spring Boot Starter Test, JUnit Jupiter / Platform Launcher, AssertJ, ArchUnit (`1.4.0`), Testcontainers (`junit-jupiter`, `postgresql`)

### Python SQL Worker (`workers/sql/pyproject.toml`)

- **Runtime:** `sqlglot`, `psycopg[binary]`, `PyMySQL`
- **Build:** `setuptools`

### Go Runner (`workers/go-runner/go.mod`)

- Uses Go standard library only (`go 1.26`; no external module dependencies in `go.mod`).

### Android Client (`apps/android/`)

- Built with Android Gradle Plugin, Kotlin Compose, Kotlin Serialization, KSP, Jetpack Compose, Room, and Robolectric / JUnit for unit tests (exact resolved coordinates governed by `apps/android/gradle/`).

## 4. Container & External Runtime Images

External runtime/judge images (pinned by digest in `infra/docker/images.lock.json` and referenced in `infra/docker/compose*.yaml`) — such as `postgres`, `mysql`, `node`, `caddy`, and `go-judge` — are separate upstream distributions governed by their own licenses and copyright notices.
