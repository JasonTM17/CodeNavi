# ADR 0016 - Go runner, isolation profiles and judge protocol boundary

- Status: accepted
- Date: 2026-12-27
- Owner: Judge + Infra lead
- Approved-by (owner sign-off): pending product owner confirmation where public behavior changes; moving untrusted code off `privileged: true` / host Docker socket is a security-boundary requirement of the master plan (`plan.md` lines 2656, 3436–3437), not an unapproved product change. Optional C17 enablement and any public runtime-matrix change remain subject to owner sign-off.
- Extends: [ADR 0003](0003-execution-and-capability-gates.md) (sandbox capability gates), [ADR 0006](0006-deterministic-sysdesign-simulation.md) (deterministic simulation), [ADR 0007](0007-structural-and-ocp-pattern-judging.md) (Design Patterns OCP judging), [ADR 0009](0009-modular-monolith-service-boundaries.md) (module boundaries), [ADR 0011](0011-sysdesign-engine-capability-envelope.md) (System Design envelope), [ADR 0015](0015-spring-pure-postgresql-modular-monolith.md) (PostgreSQL 17 HA modular monolith and single-owner `judging.tasks` lease)

## Context

CodeNavi currently certifies code through a Node control plane (`apps/api`) plus go-judge in a Docker sandbox and a Python SQL worker (`workers/sql`) orchestrating temporary PostgreSQL/MySQL containers. The master plan sets the target execution architecture for milestone 16 (`plan.md` lines 2626–2664, 3430–3458): **Go worker + go-judge for Algorithm and Patterns**, **Go simulator for System Design**, **Python worker for SQL**, and **Spring Boot Kotlin owning PostgreSQL 17 HA `judging.tasks`** (`FOR UPDATE SKIP LOCKED`, priorities `1` live contest, `5` practice/game, `10` run, `50` rejudge with rejudge `≤ 30%` of worker slots while live contest work exists). Workers pull jobs through authenticated internal service APIs and **never connect directly to the business PostgreSQL 17 HA database**.

The current security posture is explicitly not production-certified (security-matrix.md S4-1..S4-3 and residual risk table at lines 127–129):

1. **`JUDGE-001` HIGH:** `sandbox` in `infra/docker/compose.yaml` runs `privileged: true` (line 130), `cgroup: host` (line 131) and mounts `/sys/fs/cgroup:rw` (line 132). Namespace/cgroup/seccomp isolation on a dedicated Linux host is not yet certified.
2. **`SQL-001` HIGH:** `sql-worker` holds `/var/run/docker.sock` (line 156) plus the Docker socket group via `group_add` (line 143). Anyone able to talk to the Docker daemon as root-equivalent can escape container isolation or read/mount business volumes. Escape/no-network/cleanup drills on Linux are `NOT_RUN`.
3. **`JUDGE-003` MEDIUM:** Design Patterns harness `nonce` checking proves frame integrity, not process isolation, because the learner's code and the driver run in the same process. A nonce is never a security boundary.

Three contract facts are equally load-bearing:

- `packages/contracts/judging/job-v1.schema.json` (`schemaVersion: "job-v1"`, `additionalProperties: false`) is the frozen wire contract for Phase 46 / TC-46: `priority` enum is `[1,5,10,50]`; `infraErrorCode` is required and nullable (allowed strings `SANDBOX_TIMEOUT`, `CLEANUP_FAILED`, `IMAGE_MISSING`, `GOJUDGE_UNAVAILABLE`, `SQL_WORKER_UNAVAILABLE`, `CAPABILITY_UNAVAILABLE`, plus `null`); when `infraErrorCode` is a string (non-null), the schema `allOf` rule forces `verdict` to **`"SE"`** (not merely forbidding `WA`/`CE`, and not allowing `RE`/`TLE`/`MLE` to mask an infrastructure failure). Verdict enum is the 8 literals `AC, WA, CE, RE, TLE, MLE, OLE, SE` — `IE` does **not** exist. `phaseTimingsMs` requires `total` and allows `compile`, `run`, `check`, `cleanup`. Its `runtime` enum has **7 values** (`cpp`, `python`, `java`, `javascript`, `postgresql`, `mysql`, `sysdesign_sim`) — no `c` and no Rust.
- Content is currently **99 problems** (`version: "99/128"` from `readContent` in `infra/release/candidate-dossier.mjs`): 32 algorithms × 4 runtimes = **128 algorithm problem/runtime pairs**, plus SQL `32 × 2 = 64` pairs, System Design `20 × 1 = 20` pairs, Design Patterns `15 × 4 = 60` pairs → **272 cross-pillar problem/runtime pairs**. The plan's `128` (or `132` with C17) is **algorithm problem/runtime pairs only**, not base problem count (`plan.md` lines 4876, 2294). Live shipped content has **0** C17 pairs today; `132` only exists if pilot manifests `01`–`04` actually declare `c`.
- `plan.md` line 2352 fixes ownership: "04 khóa fixture, hành vi từng môn, ranh giới adapter và mốc đo. 16 sở hữu mã Go, dùng lại worker Python và test SQL hiện có. C17 chỉ tính một lần ở J3 nếu chọn, không nhân đôi sang 16." Rust is explicitly deferred to Phase 50 only if `go tool pprof` proves a pure Go component takes `>25%` of total non-sandbox CPU and beats Go by `≥15%` p95 with `≤5%` RAM increase (`plan.md` lines 3555–3575).

## Context & options considered

Comparison axes: **support cost** (toolchains, image maintenance, incident load), **isolation** (containment of hostile compile/run/SQL code from host, other learners, hidden testcases, and business PostgreSQL 17 HA), **operability** (cold-start, throughput, draining, observability, recovery on host failure), and **rollback** (returning to a certified previous execution path without corrupting verdicts or double-charging quota).

### Option A — Go worker + go-judge process sandbox on a dedicated Linux host/VM, seccomp + cgroups v2 + `no-new-privileges`; Python SQL via restricted socket-proxy or rootless containerd (CHOSEN)

- Shape: Spring writes `judging.tasks` in PostgreSQL 17 HA. A **Go worker (`workers/go-runner`)** authenticates with service HMAC/JWT tokens scoped to worker identity and capability, claims jobs from Spring's internal API, executes Algorithm and Patterns through a hardened **go-judge** daemon running **without `privileged: true`, without `cgroup: host`, without `/sys/fs/cgroup` rw mount**, and runs System Design's pure deterministic simulator inside Go with bounded CPU/memory and no network. A **Python SQL worker (`workers/sql`)** orchestrates ephemeral PostgreSQL/MySQL containers via a **restricted socket-proxy (allowlisted Docker API endpoints, no container create with privileged/host mounts/network, or rootless containerd/CNI namespace)** on an isolated SQL host — 100% separated from business PostgreSQL 17 HA by host/VM, network segment, volume root, and credentials (`plan.md` line 2374).
- Every execution profile binds **8 hard parameters** (`plan.md` line 3456): `cpuQuotaMs`, `wallMs`, `memoryLimitBytes`, `pidsLimit`, `fsizeBytes`, `nofile`, `network: none`, `readonlyRootfs` + `tmpfsSize` (counted as the filesystem bound within the profile). Capability registration refuses to serve a profile until it is attested on that exact host image/digest (`plan.md` line 3445).
- Support cost: two worker runtimes (Go and Python) that already exist in repo (`go.mod` and `workers/sql`), reusing `packages/judge-algorithm` golden fixtures, `workers/sql` comparator tests, and J6.0 `evidence-identity.ts` semantics. No Kubernetes required at v1; one Go binary plus go-judge on a Linux VM and Python plus restricted Docker/containerd on a separate SQL host is operable by a small team. Reuses the existing Python SQL comparator rather than rewriting SQL grading in Go (avoids duplicating decimal/bag/tie rules).
- Isolation: closes `JUDGE-001` (unprivileged container, seccomp allowlist, cgroups v2 CPU/memory/pids ceilings, `no-new-privileges`, read-only rootfs, bounded tmpfs, no external network) and `SQL-001` (no raw `docker.sock` or socket group in worker). Addresses `JUDGE-003` structurally by running learner binaries under go-judge in separate sandboxed processes from trusted harness parsing where applicable, while honestly documenting in product copy that OCP structural heuristics are a grading signal, not an anti-cheat proof.
- Operability: slot leasing via Spring (`FOR UPDATE SKIP LOCKED` at Spring, lease heartbeats and generations at worker); weighted priority queue `1/5/10/50` with rejudge capped `≤ 30%` slots during live contests; cancel/drain acknowledged only **after** sandbox cleanup succeeds (unconfirmed cleanup → slot quarantined, never marked idle, `TC-16`). `infraErrorCode` maps cleanly onto Spring retries for bounded infrastructure errors (`SANDBOX_TIMEOUT`, `CLEANUP_FAILED`, `IMAGE_MISSING`, etc.) while learner code bugs remain `WA`/`CE`/`RE`/`TLE`/`MLE`/`OLE`.
- Rollback: disable worker pool via capability/registration flag in Spring and route new jobs back to the last certified runner build (`Go runner v(N-1)` image digest) on the same `judging.tasks` queue. Before cutover to 16 (and if host certification fails), keep Node Phase 04 adapter path read/serve-capable for already certified runtimes with capability fail-closed (`503 CAPABILITY_UNAVAILABLE`) — never run untrusted code on a host without certified sandbox evidence.

### Option B — Keep current privileged go-judge container and direct `/var/run/docker.sock` mount, only wrapping them in a Go HTTP client (REJECTED)

- Shape: replace Node callers with Go callers but leave `privileged: true`, `cgroup: host`, `/sys/fs/cgroup:rw`, and direct `docker.sock` mount unchanged for convenience and speed.
- Rejected reasons:
  - Isolation: fails `JUDGE-001` and `SQL-001` outright. A container running `privileged: true` with host cgroups and writable cgroup fs is root-equivalent on the host kernel; raw Docker socket access lets a compromised SQL worker spawn privileged sibling containers, mount host `/`, or read `submission.record_payloads` secrets/database volumes. `no-new-privileges` inside a `privileged` container does not undo CAP_SYS_ADMIN / device cgroup access.
  - Support cost / operability: short-term setup effort looks small (`0` host redesign), but any escape incident on a shared host compromises the business database and all tenants simultaneously — an unrecoverable reputational and data-isolation event.
  - Rollback: there is nothing safe to roll back *to* because the starting state itself is insecure; keeping it "as fallback" preserves an open exploit path.

### Option C — Firecracker microVM (or Kata Containers) per submission/job from day one (REJECTED as v1 default; kept as a targeted escalation tier)

- Shape: boot a dedicated microVM (Firecracker with jailer, or Kata VM-isolated pods) for each learner compile/run job or each SQL job container.
- Rejected reasons:
  - Cold-start and RAM cost: adds guest-kernel boot overhead (tens to hundreds of ms depending on snapshotting and host tuning) and per-VM kernel memory footprint compared with go-judge's already-hardened `clone`/namespace + cgroup process sandbox. On an OJ handling bursts of `1` priority contest submissions plus `10` practice runs, per-job VM spawn cost multiplies host count and queue latency; Firecracker on Windows dev hosts is not native (requires Linux KVM host), worsening local DX parity.
  - Support cost & operability: requires KVM-enabled bare-metal or nested-virt hosts, jailer/seccomp/socket lifecycle management, guest kernel/image patching pipeline, vsock networking, snapshot invalidation on content image updates, and extra runbooks for stale VM cleanup (`CLEANUP_FAILED`). Plan line 2374 explicitly warns: "Không giả định có máy ảo phần cứng cho mỗi lượt. Nếu yêu cầu VM riêng, phải chốt mô hình cô lập host, chi phí và kiểm thử Linux tại 16."
  - Isolation is stronger against kernel zero-days than a shared-kernel process sandbox, which is why microVMs are retained as a **revisit escalation option** for an untrusted-tenant public cloud tier — not as the default assumption before Linux host capacity and benchmarks exist.

### Option D — Introduce a standalone message broker (Kafka / RabbitMQ / Redis Streams) between Spring and workers, or let workers connect directly to PostgreSQL 17 HA with `SKIP LOCKED` (BOTH REJECTED for v1)

- Shape: (D1) push jobs onto Kafka/RabbitMQ/Redis Streams for worker consumption; (D2) give Go and Python workers direct JDBC/psycopg credentials to business PostgreSQL 17 HA so they run `SELECT ... FOR UPDATE SKIP LOCKED` themselves.
- Rejected reasons:
  - D1 (broker): adds a second durable queue source of truth next to `judging.tasks` unless outbox + consumer offsets are kept strictly one-way; creates dual-ack ambiguity (broker acked vs PostgreSQL task committed), consumer-group rebalance stalls during contest windows, and extra broker ops cost. Plan line 2656 states "Chưa cần broker mới." ADR 0015 already forbids `LISTEN`/`NOTIFY` reliance over PgBouncer transaction pooling.
  - D2 (direct DB from workers): violates the trust boundary in `plan.md` line 2656 ("worker tuyệt đối không kết nối trực tiếp tới PostgreSQL 17 HA nghiệp vụ") — a compromised worker with DB credentials could bypass Spring's lease fencing, read `submission.record_payloads` for other domains, or mutate `records`/`operations`. Pulling through Spring's authenticated internal API preserves single-writer fencing and narrow service DTOs.
- Rollback of broker/direct-DB topology: removing a broker after producers/consumers depend on its offsets requires draining two systems; rejecting it now avoids that migration entirely.

### Rejected alternatives summary

| Option | Support cost | Isolation | Operability | Rollback verdict |
|---|---|---|---|---|
| B: Keep `privileged` + raw `docker.sock` under Go | Low setup, catastrophic incident blast radius | Fails JUDGE-001 (root-equivalent host) and SQL-001 (Docker daemon root) | Host compromise takes down business PG 17 HA | Rejected: insecure baseline is not a valid rollback target |
| C: Per-job Firecracker / Kata microVM default | Guest kernel patching, jailer/vsock ops, Linux KVM only | Strongest kernel separation, but unneeded cost at v1 classroom scale | Higher cold-start latency and RAM per concurrent submission | Defer to post-measurement escalation, not default rollback path |
| D1: External broker queue | Broker cluster + schema registry + lag on-call | Extra network ACL surface; dual queue state | Rebalance lag during contest bursts | Rejected while PG `judging.tasks` meets throughput |
| D2: Workers connect directly to PG 17 HA | Fewer HTTP handlers, but DB grant sprawl | Worker holds business DB credentials — unacceptable | Pool pressure on business cluster from workers | Rejected by `plan.md:2656` hard rule |

## Decision

1. **Target execution split and trust boundaries (16).** Spring (apps/server) owns job state in `judging.tasks` (sole lease source: `lease_owner`, `lease_hash`, `lease_until`, `attempt`, `status`) on PostgreSQL 17 HA. **Go worker** executes Algorithm (`stdin_stdout`, `function`, `class_sequence`) and Design Patterns through **go-judge** on a dedicated, attested Linux host/VM, and executes System Design via the bounded deterministic simulator. **Python worker** executes SQL and owns SQL parsing, environment lifecycle, and result comparison (`workers/sql/src/codenavi_sql/grading/comparator.py` stays the single comparator — never re-implement bag/tie/decimal comparison in TypeScript, Go, or Kotlin). Workers authenticate to Spring's internal API with service tokens (`workers/go-runner/internal/contract/auth.go` pattern) and **never connect directly to business PostgreSQL 17 HA**.
2. **Remove privileged/host escape primitives.** Replace `infra/docker/compose.yaml` line 130 `privileged: true`, line 131 `cgroup: host`, and line 132 `/sys/fs/cgroup:rw` mount on `sandbox` with unprivileged go-judge on a dedicated Linux sandbox host/VM using kernel namespaces, **seccomp** syscall filtering, **cgroups v2** limits, and **`no-new-privileges`**. Replace line 156 `/var/run/docker.sock:/var/run/docker.sock` mount and line 143 `group_add` Docker socket group on `sql-worker` with a **restricted socket-proxy** (endpoint/method allowlist denying privileged flags, host bind mounts outside slot root, host network, and container inspect/exec into non-owned containers) **or rootless containerd** on a dedicated SQL host. Until these Linux attestations pass (`S4` re-test, TC-45, `OJ` drills), `judge` profiles remain disabled/fail-closed (`CAPABILITY_UNAVAILABLE`) — never enabled by optimistic config default.
3. **Eight hard isolation profile parameters and attested profiles.** Every profile (compile and run separately, per mode/runtime) defines and verifies `cpuQuotaMs`, `wallMs`, `memoryLimitBytes`, `pidsLimit`, `fsizeBytes`, `nofile`, `network: none`, `readonlyRootfs` + `tmpfsSize`. Worker registration (`Register`/`heartbeat` per `plan.md` lines 2660–2664) advertises `workerId`, build version, image digest, mode, runtime, **certified profile ID + digest**, and free slots; Spring refuses to dispatch a job whose profile or image digest is not certified on that host (`TC-45`). Learner-controlled strings never enter `argv` — only fixed approved compiler/runner templates with fixed literal file names (plan J3 specifies fixed `gcc -std=c17 -O2 submission.c -o program -lm` with `-lm` after source/output ordering verified at compile test). SQL execution databases (`postgresql`, `mysql` temporary containers) are 100% isolated from business PostgreSQL 17 HA in **host/VM, network, volume, and credential** dimensions (`plan.md` line 2374); business DB credentials never enter worker environments.
4. **`job-v1` wire contract is authoritative over prose summaries.** All three runtimes (Kotlin producer, Go worker, Python SQL bridge) validate `packages/contracts/judging/job-v1.schema.json` with identical canonical decision codes (matching `workers/go-runner/internal/contract/contract.go` constants):
   - `schemaVersion: "job-v1"`, `additionalProperties: false`; required fields rejected before execution if missing (`ERR_MISSING_FIELD`, `ERR_UNSUPPORTED_VERSION`, `ERR_INVALID_GENERATION`, `ERR_UNKNOWN_MODE`, `ERR_INVALID_FIELD`, `ERR_DEADLINE_EXPIRED`, `ERR_PAYLOAD_TOO_LARGE`).
   - `priority` accepts **only `[1, 5, 10, 50]`** on target (`1` live contest, `5` practice/game, `10` run, `50` rejudge capped `≤30%` slots under live load). Node legacy priorities `-20` and `0` are translated by Spring's bridge policy (never stored raw in target `priority`).
   - `infraErrorCode` key is **always present** and explicitly `null` when there is no infrastructure failure. Non-null `infraErrorCode` (`SANDBOX_TIMEOUT`, `CLEANUP_FAILED`, `IMAGE_MISSING`, `GOJUDGE_UNAVAILABLE`, `SQL_WORKER_UNAVAILABLE`, `CAPABILITY_UNAVAILABLE`) forces **`verdict: "SE"`** per `job-v1` `allOf` — never `WA` or `CE` (learner-penalizing) and never `IE` (nonexistent literal). Bounded retries apply only to eligible `infraErrorCode` values with backoff and attempt cap; exhausted or non-retryable infra failure stays `SE` and routes to an operator-visible list, never blaming the learner's answer (`plan.md` line 2664).
   - Verdicts are exactly `AC`, `WA`, `CE`, `RE`, `TLE`, `MLE`, `OLE`, `SE`. `phaseTimingsMs` always carries `total` plus measured `compile`/`run`/`check`/`cleanup` phases where applicable (`total >= max(present phases)`). Cleanly separate learner-visible filtered fields from internal evidence (`evidenceDigest`, internal logs, hidden testcase expectations stay server-side per ADR 0003 and `sanitizeResult` allowlist).
5. **Lease fencing, cancel/late-result rules and single-writer verdict authority (TC-16).** Workers report `jobId`, `attempt`, `generation`, `leaseToken` (and monotonic `sequence` per job-v1 result schema) on heartbeat, result, and cancel-ack. Spring finalizes in the single short transaction specified by ADR 0015 rule 5: update `judging.tasks` from `leased` to `completed` matching lease hash/attempt, then update `submission.records` matching `generation` and allowed lifecycle. A late result after cancel, lease loss, or newer generation is rejected (`0` rows updated) and **never** flips a cancelled/expired record, **never** changes stars or quota (`judge-algorithm`/`scoreboard` authority stays in Spring domain services, ADR 0009 / ADR 0010). Workers confirm cancel only after stopping the process group, killing descendants (`pidsLimit` cgroup `cgroup.kill` or equivalent), and reclaiming tmpfs/artifacts; unconfirmed cleanup marks the slot `quarantined` until host probe clears it. Exactly one code path claims a job (`plan.md` line 2656: no dual Node + Spring consumers on the same queue after cutover).
6. **Cross-relation with ADR 0009 boundaries and Phase 21 narrow ports.**
   - ADR 0009's **21** gate rules and 4 TC-21 boundary rules (`docs/dependency-rules-spring-map.md`) apply to Spring's `judging` module and to worker packages: controllers/transport never import DB drivers, domain never imports Spring/web/JDBC (`domain` layer in worker = pure codec/policy/checker logic with injected clock), adapters register in `registration`/`transport` composition, and modules never import another module's internal implementation files (`J6.0` gate already forbids cross-subject internal imports on Node — ported to Go package `internal/` visibility and Python package boundaries).
   - Phase 21's narrow HTTP read ports (`ContestRecordReadPort`, `GameRecordReadPort`, `LeaderboardRecordReadPort` proposed via `Pick` over `SubmissionRecordReadPort`, plus `SubmissionAdmissionReadPort` and `ProblemReadPort` already in `apps/api/src/platform/contracts/ports.ts`) belong to Spring business modules serving Web/Android HTTP — **workers never call them and never receive user session cookies or OAuth tokens**. Workers use only a narrow, capability-scoped `WorkerJobPort` on Spring's internal service API (`claim`, `heartbeat`, `fetchAllowedInput`, `reportResult`, `ackCancel`) with service-to-service auth and schema-version checks. Public `ResultEnvelope` → HTTP JSON projection goes through Spring's result-filter layer (`publicRecord` / `sanitizeResult`), preserving Run (`purpose='run'`) vs Submit separation and `int64` decimal-string serialization (`docs/api-compatibility-policy.md` §3.2).
7. **J6 ownership mapped to target milestones once (J6 and C17 ledgers).** Per `plan.md` line 2352, Phase 04 locks fixtures, per-subject behavior, adapter boundaries, and measurement baselines; milestone 16 budgets the **target Go/Python boundary implementation and parity checks** (`J6` remaining target items J6.1 `1–2`, J6.2 `2–3`, J6.3 `2–3`, J6.4 `3–5` = **`8–13` days** in `effortItems`, one milestone `"16"`, one owner `"Judge + Infra lead"`, tagged `program: "J6"`). J6.0 (`1–2` days) is **already done** on Node (`apps/api/src/platform/execution/evidence-identity.ts` + commit `85e35de` / ADR 0009 amendment) and is **reused at 0 re-charge**. Purely cosmetic Node file moves that do not fix a live correctness/testability defect are **not** re-budgeted (`plan.md` lines 2351, 2356); we explicitly do **not** mark them completed here, only record them as deferred by owner transition policy. J6 must complete before final J5 measurement and J4 re-certification on the moved adapter (`plan.md` line 808).
8. **C17 (`J3`) and Rust (`Phase 50`) are optional and budgeted at most once — never in Rust core and never double-counted.**
   - **C17** is an optional beginner-track pilot on 4 `stdin_stdout` problems (`01-warehouse-totals`, `02-delivery-windows`, `03-station-route`, `04-budget-selection`; problemIds `1–4`), independent of the core runtime set (`plan.md` line 4864: "Trước J3, có thể hoãn độc lập"). Its **`4–6` day** budget is recorded **once** as a single item (`program: "C17"`, `milestone: "04"`, `optional: true`, `4–6` days per `plan.md` line 295) in this ADR's ledger and **never** added to Phase 16's `38–62` days or to `J6`'s `8–13` days. Default until product owner sign-off: **defer C17** (C17 flag off; `JUDGE_RUNTIMES` and `job-v1` `runtime` enum stay at 7 runtimes). If approved: add GCC with pinned image version+digest to `infra/docker/sandbox/Dockerfile.sandbox`, add `'c'` to `packages/contracts` `RUNTIMES`/`MODE_RUNTIMES` `stdin_stdout`, `job-v1` runtime enum, `apps/api/src/platform/observability/judge-metrics.ts` `JUDGE_RUNTIMES` (otherwise C metrics collapse into `runtime="other"`), and the 4 real web editor/syntax mapping locations (`workspace-view.mjs` lines 767–774 and 2004 — note line 1934 from an old plan note is now `toggleDrawer` — plus `code-editor-gutter.mjs` `commentPrefixForRuntime`, `level-view.mjs`, and server client-state language map), then update only manifests `01`–`04` and fix `infra/release/candidate-dossier.mjs` counting. Live fact verified: `candidate-dossier.mjs` `readContent` now **already reads each manifest's `manifest.runtimes`** and checks them against `runtimesForMode(mode, modeRuntimes)` — so widening `MODE_RUNTIMES` alone leaves pairs at `128`, and pairs become **`132` only after manifests `01`–`04` include `c`** (`readContent` raises `manifest-runtime-not-approved` until `MODE_RUNTIMES` also allows `c`). Plan line 794's description of `PILLARS` using `pairMode: 'function'` is stale relative to live `readContent` code; TC-24 verifies live `readContent` behavior directly.
   - **Rust** is **not** part of the v1 judge architecture (`rustRuntimeCount === 0` core runtimes). Phase 50 allows at most a bounded experiment for a pure Go codec/checker/simulator hotspot **only if** `go tool pprof` flamegraphs prove that pure non-sandbox component exceeds **25% of total non-sandbox CPU**, and the trial achieves **100% output parity**, **≥15% end-to-end p95 reduction**, and **≤5% peak RAM increase** while accounting for CGO/IPC serialization cost and CI/toolchain maintenance (`plan.md` lines 3560–3575). Otherwise Phase 50 closes as an ADR keeping Go + Python.

## One-owner effort ledger

Phase 24 itself is inside milestone 09 and adds **0 days**. All `effortItems` below are disjoint allocations of existing plan budgets to **one milestone and one owner**; `rollupReferences` carry `rollupOnly: true` and are excluded from item sums.

- **J6** (`program: "J6"`, milestone `"16"`, owner `"Judge + Infra lead"`): 4 items summing to `8–13` days (recomputed in TC-24: `1–2` + `2–3` + `2–3` + `3–5` = `8–13`), carved once out of existing budget. Reuses: J6.0 `evidence-identity.ts` (done), Phase 04 golden fixtures and `tests/algorithm/*` / `tests/sql/*` oracles, Python `workers/sql` comparator. New: target Go/Python adapter package boundaries and Spring `job-v1` conformance. Not budgeted again in Phase 03, Phase 04 remaining line, or Phase 15.
- **C17** (`program: "C17"`, milestone `"04"`, owner `"Judge + Infra lead"`): **one single item** `4–6` days (`plan.md:295` optional J3 row; `plan.md:2352` says budget C17 once at J3, never in 16). Marked `optional: true` so TC-24 can remove C17 cleanly and verify the `4–6` day delta is counted **once**, never twice.
- `rollupReferences` below hold overlapping plan-level rollups only (Phase 16 `38–62` total phase envelope which contains J6's target Go/Python implementation work — **never added on top of** J6 items — and whole-plan totals `420–673` with C17 vs `416–667` without C17, whose difference is exactly `4` min / `6` max = the single C17 item). Live shipped tree has `128` algorithm pairs and `0` C17 effort spent; with-C17 `420–673` is a planning scenario including future C17.

```json
{
  "ledgerVersion": 1,
  "adr": "0016",
  "owner": "Judge + Infra lead",
  "milestone": "16",
  "sumMin": 12,
  "sumMax": 19,
  "budgetNote": "J6 items (8-13d) budget the target milestone-16 Go/Python boundary work once; J6.0 (1-2d) is already landed and reused at 0 cost. C17 is a single optional 4-6d item at milestone 04 (J3), never added to Phase 16. rollupReferences are overlapping plan-level envelopes excluded from all item sums.",
  "reusedArtifacts": [
    "apps/api/src/platform/execution/evidence-identity.ts",
    "workers/go-runner/internal/contract/contract.go",
    "workers/go-runner/internal/contract/auth.go",
    "workers/sql/src/codenavi_sql/grading/comparator.py",
    "workers/sql/src/codenavi_sql/transport/server.py",
    "packages/contracts/judging/job-v1.schema.json",
    "packages/judge-algorithm/src/generator.ts",
    "tests/infra/certification-scripts.test.mjs"
  ],
  "effortItems": [
    {
      "id": "J6-M16-J61-algorithm-boundary-port",
      "label": "J6.1 Algorithm target boundary: typed case-plan encoding, runtime registration, and single-owner compile-run-cleanup artifact lifecycle in Go",
      "program": "J6",
      "scopeTag": "j6.go-algorithm-caseplan-registration-cleanup",
      "owner": "Judge + Infra lead",
      "milestone": "16",
      "minDays": 1,
      "maxDays": 2,
      "sourcePlanRef": "plan.md:824-830,2638",
      "reuses": "packages/judge-algorithm codec/generator/checker goldens, J6.0 evidence-identity.ts, Phase 04 sandbox-contract cancellation cases"
    },
    {
      "id": "J6-M16-J62-sql-boundary-port",
      "label": "J6.2 SQL target boundary: job-v1 protocol adapter/certificate checks on bridge and Python transport/parse/policy/slots/comparator separation parity",
      "program": "J6",
      "scopeTag": "j6.python-sql-protocol-certificate-comparator-boundary",
      "owner": "Judge + Infra lead",
      "milestone": "16",
      "minDays": 2,
      "maxDays": 3,
      "sourcePlanRef": "plan.md:832-838,2638",
      "reuses": "workers/sql contracts/execution/grading/comparator.py existing ownership, SQL 32x2 fixture sets, certificate test vectors"
    },
    {
      "id": "J6-M16-J63-sysdesign-boundary-port",
      "label": "J6.3 System Design target boundary: pure tick/cost/failure separation, startup attestation boundary, and hidden-wave-safe public preview in Go",
      "program": "J6",
      "scopeTag": "j6.go-sysdesign-tick-preview-attestation-boundary",
      "owner": "Judge + Infra lead",
      "milestone": "16",
      "minDays": 2,
      "maxDays": 3,
      "sourcePlanRef": "plan.md:840-847,2638",
      "reuses": "ADR 0006 deterministic seed/tick semantics, ADR 0011 envelope, 20 frozen System Design scenarios and independent oracle"
    },
    {
      "id": "J6-M16-J64-patterns-boundary-port",
      "label": "J6.4 Design Patterns target boundary: structural lexer/symbol/rules, per-language driver generator, GoJudge/local port adapter and sanitized preview split",
      "program": "J6",
      "scopeTag": "j6.go-patterns-structural-driver-port-preview",
      "owner": "Judge + Infra lead",
      "milestone": "16",
      "minDays": 3,
      "maxDays": 5,
      "sourcePlanRef": "plan.md:849-857,2638",
      "reuses": "ADR 0007 structural/OCP rules, 15x4=60 pattern problem/runtime fixtures, existing phase A/B/C golden cases"
    },
    {
      "id": "J3-C17-pilot-optional-once",
      "label": "C17 optional pilot (J3) on problems 01-04 only: pinned GCC image, c runtime contract+metrics+4 web editor spots, manifest c pair and 128->132 dossier tests",
      "program": "C17",
      "optional": true,
      "scopeTag": "j3.c17-pilot-four-problem-runtime-once",
      "owner": "Judge + Infra lead",
      "milestone": "04",
      "minDays": 4,
      "maxDays": 6,
      "sourcePlanRef": "plan.md:295,785-803,2352",
      "reuses": "Existing stdin_stdout harness, go-judge client artifact cleanup, readContent manifest-based pair counting, JUDGE_RUNTIMES label sanitizer"
    }
  ],
  "rollupReferences": [
    {
      "id": "PHASE16-ENVELOPE-38-62-ROLLUP",
      "label": "Phase 16 whole envelope (protocol/lifecycle 6-10, Algorithm 6-10, Patterns 9-15, SysDesign 8-13, Python SQL 5-8, cert integration 4-6); J6 items above are a disjoint slice of boundary alignment inside it, never added on top",
      "minDays": 38,
      "maxDays": 62,
      "rollupOnly": true,
      "sourcePlanRef": "plan.md:2638,273"
    },
    {
      "id": "PLAN-REMAINING-DELTA-C17-PROOF",
      "label": "Whole-plan remaining delta proof: with C17 420-673 minus without C17 416-667 equals exactly the single J3 C17 item 4-6d (never counted in both Phase 04 and Phase 16)",
      "minDays": 4,
      "maxDays": 6,
      "rollupOnly": true,
      "sourcePlanRef": "plan.md:252,279-280,295"
    }
  ],
  "plannedArtifacts": [
    "plans/261226-1624-codenavi-judge-roadmap/reports/security-matrix.md"
  ]
}
```

## Reversible trigger

**Trigger decision owner:** `Judge + Infra lead` together with `Vận hành on-call (incident commander)` for sandbox/queue incidents; product owner consulted for any change to publicly supported language matrix (C17 or runtime removal).

**Measurable trigger conditions (any one):**
- **Sandbox containment failure (`> 0` tolerance, immediate trigger within 60s):** any escape from seccomp/cgroup/namespace sandbox (host process visible, write outside job tmpfs/rootfs succeeds, network packet reaches an external/business subnet from a `network: none` job), any unauthorized Docker API call accepted through the SQL socket-proxy, or any worker attempt to open a socket to business PostgreSQL 17 HA succeeds.
- **Queue correctness / fairness breach:** `> 0` confirmed cases of (a) late or cancelled result mutating a finalized/cancelled record, stars, or quota, (b) job executed twice with two different accepted final verdicts for one generation, or (c) rejudge consuming `> 30%` of worker slots over any **10-minute window** while `1`-priority live contest jobs are queued.
- **Latency / capacity / cleanup error budget:** during contest or load certification, p95 queue wait time for priority `1` live contest jobs exceeds the locked Phase 09/37 threshold for **15 consecutive minutes** with ≥50 jobs in window; OR `infraErrorCode != null` (`SE`) rate exceeds **2%** of completed jobs over a rolling **15-minute window** (minimum 100 jobs); OR `CLEANUP_FAILED` / unconfirmed cleanup rate exceeds **0.5%** over **30 minutes**; OR compile/run timeout drift exceeds 20% against J5 frozen baseline on ≥3 benchmark profiles.
- **C17 pilot specific:** if C17 is enabled after sign-off, rollback of C17 triggers on `> 0` C submissions accepted for non-allowlisted problems (anything outside problemIds `1–4`, e.g. problem 27 or Patterns), `> 1%` unexplained C compile infra errors (`SE`) over 30 minutes, or C metrics falling into `runtime="other"` in `JUDGE_RUNTIMES` checks.

**Exact rollback action:**
1. Flip Spring capability / profile registry state for the failing profile or worker pool to `disabled` / un-certified (fail-closed `503 CAPABILITY_UNAVAILABLE` or route to surviving certified pool); stop issuing new leases to the unhealthy worker build. Never disable seccomp/quota checks to "keep throughput up".
2. For general runner regressions: drain or cancel in-flight leases (heartbeat lease expiry `lease_until` reclaimed by Spring via bounded `SKIP LOCKED` sweeper — never double-finalize), redeploy/roll traffic back to **`Go runner v(N-1)`** (previous certified image digest and attested profile digest) and Python worker `v(N-1)` against the **same Spring + PostgreSQL 17 HA `judging.tasks`** queue. Jobs already accepted post-`T0` stay on `judging.tasks`; no Mongo write fallback.
3. If host-level containment is suspected compromised: cordon the Linux sandbox host from network (allow only SSH from bastion and Spring internal API health/admin path), power off or snapshot-isolate suspect VM for forensics, and keep that profile read-only/unavailable until a clean host with re-verified image digest passes TC-45 synthetic limit tests and escape drills. SQL slots with unconfirmed container teardown are destroyed via the isolated container runtime from an admin host — never by giving `sql-worker` back raw `docker.sock` or `privileged: true` (`plan.md` line 3460: "Thiếu host hoặc bằng chứng chặn thực thi bên ngoài, giữ chế độ đọc và bài mẫu").
4. For C17 rollback (`plan.md` line 803): turn **off** the C17 admission flag (`C17_ENABLED=false`) so new C submissions are rejected at API while **preserving historical C records, verdicts, and local drafts**; remove `c` from `01`–`04` active manifests or package scope per versioned content release (never silently delete history), and keep the `c` mapping in `JUDGE_RUNTIMES` harmless or revert cleanly. Publicize "C pilot paused", never claim full-catalog C support.

## Condition to revisit

- **Before Phase 16 starts (and re-checked at Phase 45 / G6 / S4):** verify dedicated Linux host(s) exist with KVM/cgroup v2 support, named rollback owner, and host budget (`plan.md` line 4863, 4869). Re-run the Option A vs Option C comparison with real cold-start/RAM measurements on the target Linux host: revisit **Kata or Firecracker** per-VM isolation if threat model changes to multi-tenant public untrusted code hosting or if measured shared-kernel escape risk/escape drill failures exceed accepted risk while RAM overhead stays within budget (`plan.md` line 3453 requires separating VM vs process-sandbox cost and not passing container results off as microVM proof).
- **At J5 measurement and Phase 50 gate:** revisit Rust only when the strict `pprof > 25%` non-sandbox CPU hotspot precondition and TC-50 `≥15%` p95 / `≤5%` RAM thresholds are evidenced; never revisit Rust for sandbox/compiler spawn bottlenecks (`plan.md` line 3571 says stop immediately at ADR keeping Go if bottleneck is compile/sandbox/container spawn).
- **Before J3 (C17) and Phase 86 equivalence:** product owner decision on C17 before J3 (`plan.md` line 4864), re-locked with `420–673` vs `416–667` total delta. Revisit broker/queue transport only if measured `judging.tasks` `SKIP LOCKED` claim latency or connection load violates Phase 97 SLO after PgBouncer/index tuning — with a fresh ADR superseding this decision.

## Reconciliation with Node current facts

Verified directly on the 2026-12-27 working tree (read-only inspection; a parallel session is actively modifying untracked files, so snapshot timestamps and scope are stated explicitly):

- **`infra/docker/compose.yaml` still has the privileged/socket lines:** `sandbox` at line 130 `privileged: true`, line 131 `cgroup: host`, line 132 `"/sys/fs/cgroup:/sys/fs/cgroup:rw"`; `sql-worker` at line 143 `group_add` socket group and line 156 `/var/run/docker.sock:/var/run/docker.sock` mount. `sql-worker` also already has `read_only: true` (`:162`), `cap_drop: [ALL]` (`:165`), `no-new-privileges:true` (`:166`), `pids_limit: 128` (`:167`), `mem_limit: 1g` (`:168`) — partial hardening exists on `sql-worker` itself, but its Docker socket mount bypasses container-level restrictions. None of these lines were edited by Phase 24.
- **`job-v1.schema.json` and contracts:** `packages/contracts/judging/job-v1.schema.json` exists with `schemaVersion: "job-v1"`, `priority` enum `[1,5,10,50]` (description explicitly says legacy `-20`/`0` not valid), `verdict` 8 literals (`AC,WA,CE,RE,TLE,MLE,OLE,SE`), `infraErrorCode` required in `ResultEnvelopeV1.required` and nullable with `allOf` forcing `verdict` enum `["SE"]` when `infraErrorCode` is a string (both `not WA/CE` and `enum SE` clauses exist — so non-null forces `SE`, verified by reading raw JSON). `phaseTimingsMs` requires `total`. `packages/contracts/index.cjs` `RUNTIMES` = 7 runtimes (`cpp, python, java, javascript, postgresql, mysql, sysdesign_sim`) and `MODE_RUNTIMES` gives 4 languages for `stdin_stdout`/`function`/`class_sequence`/`design_pattern`, 2 (`postgresql`,`mysql`) for `sql_query`, 1 (`sysdesign_sim`) for `system_design`. `apps/api/src/platform/observability/judge-metrics.ts:29-37` `JUDGE_RUNTIMES` has the same 7 runtimes (no `c`). `packages/contracts/judging/job-v1.schema.json` `runtime` enum also has those exact 7.
- **Content pairs via `readContent` (live import, executed by Phase 24):** `readContent(process.cwd())` returns `version: "99/128"`, `problems: 99`, `algorithmPairs: 128`, pillars: `algorithms {problems:32, runtimes:4, pairs:128}`, `sql {problems:32, runtimes:2, pairs:64}`, `systemDesign {problems:20, runtimes:1, pairs:20}`, `designPatterns {problems:15, runtimes:4, pairs:60}` (sum of pillar pairs = `272`). Inspection of live `readContent` source confirms it reads `manifest.runtimes` from each problem's manifest (not a `pairMode` multiplier) and rejects runtimes outside `contracts.runtimesForMode(mode, modeRuntimes)` — therefore `plan.md:794`'s warning about `pairMode: 'function'` multiplying by 4 is outdated on live code, though the conclusion stands that manifest `runtimes` for `01`–`04` plus `MODE_RUNTIMES` must both change for `132` to appear.
- **Go worker concurrent WIP (`workers/go-runner/`, untracked, not written by Phase 24):** present on disk at inspection: `go.mod` (`module codenavi.dev/workers/go-runner`), `cmd/contract-codec/main.go`, `internal/contract/{contract.go, auth.go, wire.go, contract_test.go, testutil_test.go}`, `internal/runner/{scheduler.go, weighted.go, runner_test.go}`, `internal/sandbox/{attempt.go, profiles.go, sandbox.go, workspace.go, sandbox_test.go}`, `tools/python_codec.py`. Phase 24 ran `go test ./...` in `workers/go-runner` earlier during inspection and observed `ok codenavi.dev/workers/go-runner/internal/contract` (exit 0, go1.26.5 windows/amd64); later parallel-session files may have changed since. `cmd/runner` (the target daemon entrypoint in `plan.md:2643`) is **not** present at last check, and `internal/sandbox/gojudge` is **not** present at last check (sandbox code is at `internal/sandbox/`). Notably, concurrent untracked `internal/sandbox/profiles.go` already lists a `"c"` `RuntimeProfile` (`gcc`, `-std=c17`, `-O2`, `-lm`, `main.c`) in its local compile table — **a WIP Go profile entry is not a certified C17 capability**: contracts `RUNTIMES`, `JUDGE_RUNTIMES`, `job-v1` runtime enum, and problem manifests all still exclude `c`. Also note `-lm` inside `CompileBase` before the source filename may be dropped by GNU `ld` as-needed ordering on some C math symbols — J3 must verify the exact link order (`gcc -std=c17 -O2 main.c -o main -lm`) under the `01`–`04` math cases before certifying C17. Host Linux go-judge escape/no-network drills remain **`NOT_RUN` / `BLOCKED_CAPABILITY`** from this Windows environment.
- **Node J6 current state:** `J6.0` is landed (`apps/api/src/platform/execution/evidence-identity.ts` exists and is imported instead of cross-subject attestation imports; ADR 0009 records it). Node `apps/api/src/executors/` still serves production judging today via legacy adapters, and `apps/api/src/executors/algorithm/executor-attestation.ts` still exists. Concurrent untracked WIP files from a parallel session exist for J6.1–J6.4 on Node/packages (`case-plan.ts`, `registration.ts`, `certificate.ts`, `protocol-adapter.ts`, `startup-attestation.ts`, `simulation-primitives.ts`, `gojudge-client.ts`, `local-port.ts`, `preview.ts`, `sandbox-errors.ts`). Phase 24 did **not** modify or certify them, and does not count them as accepted target-Go work; ledger budgets only the target boundary port at milestone 16 once.
- **Phase 21 narrow ports:** `SubmissionRecordReadPort` in `apps/api/src/platform/contracts/ports.ts:43-57` still has 7 methods and `ContestCorePort` is absent; Spring's `WorkerJobPort` is internal service API and separate from Phase 21 HTTP read ports.

## Open decisions (owner sign-off required)

Safe default until signed: **giữ hợp đồng hiện hành cho tới khi chủ dự án ký** — Node Phase 04 capability fail-closed behavior and current HTTP error/status contracts remain unchanged until cutover; on target workers stay disabled for any profile lacking Linux host attestation.

1. **Linux sandbox host provisioning and placement (before S4/16, `plan.md` lines 4863, 4869):** dedicated physical/bare-metal host vs dedicated VM with nested virtualization for go-judge; separate SQL host/VM budget; owner of rollback command and 24×7 on-call rotation (`Judge + Infra lead` recommends dedicated Linux VM per sandbox class with isolated networks, but owner must approve hosting cost and confirm `RPO`/`RTO` impact on contest SLO). Sign-off owner: product owner + `Vận hành lead`.
2. **Isolation escalation tier — default Option A vs Option C:** approve Option A (unprivileged go-judge on dedicated VM + seccomp/cgroups v2, socket-proxy or rootless containerd for SQL) as the Phase 16 default, with Kata/Firecracker only triggered by measured isolation/escape or multi-tenant threat-model requirement (`Kiến trúc + Judge + Infra lead` recommend Option A; sign-off required before buying/provisioning microVM host capacity). Until signed, production never treats container execution as microVM evidence (`plan.md:3458`).
3. **Socket-proxy technology and exact Docker API allowlist for SQL (`SQL-001`):** choose maintained socket-proxy image pinned by digest vs rootless Podman/Docker or rootless containerd with namespace-aware snapshotter; verify `certify-local-sql.mjs` (`npm run certify:sql:local` flow) passes escape/no-network/cleanup drills on Linux with `0` direct socket mount in worker. Until drill evidence is green, SQL worker remains `NOT_RUN` for production S4 certification.
4. **C17 keep / defer — MUST DECIDE BEFORE J3 (`plan.md` lines 2393/4864 — listed in index under 09 lock tracking):** default **defer C17** (`C17_ENABLED=false`, keep 7 certified runtimes, `128` algorithm pairs, `416–667` without-C17 plan scenario, C17 `4–6`d removed from active budget). If owner elects C17, sign off scope strictly on `01`–`04` `stdin_stdout` only (`132` algorithm pairs when packaged/flag-enabled), explicit `-lm` link order verification, and the 4 web/metric mapping updates — budgeted **once** as `J3-C17-pilot-optional-once` at milestone `04`. No public promise of C across the whole catalog.
5. **`job-v1` cross-language TC-46 gate before cutover:** Kotlin, Go, and Python codecs must produce identical **18/18** canonical decisions on the frozen 1 valid + 5 invalid fixture families and additional edge vectors (int64 bounds, float `-0.0`/zero, Unicode codepoints, max byte payload, `infraErrorCode` non-null forcing `SE`), and wire any minimal Phase 96 `reasonCode`/timing additions only via backward-compatible additive `job-v1` schema update reviewed at Phase 09 (`plan.md:3436,3469`). Public HTTP error/status changes (if any are proposed to surface `SE` support codes to learners) are **pending sign-off** and default to existing documented error envelope.
