# ADR 0006 — Deterministic System Design Simulation and Privacy Separation

<!-- layout: historical — ADR là hồ sơ quyết định, không viết lại; tên thành phần cũ được chú thích
     thêm chứ không thay. -->

Status: accepted for engine, plugin, 12-level campaign, and unit/catalog verification. Date: 2026-11-28.

## Context

Evaluating system design topologies cannot rely on subjective LLM grading or non-deterministic cloud provisioning. Learners need repeatable, explainable failure modes (connection pool exhaustion, retry storms, cache stampedes, single points of failure, shard skew, and AI token blowouts) while hidden chaos waves and fault schedules must remain strictly invisible during ungraded `Run` probes.

## Decision

1. **Pure Deterministic Discrete-Tick Graph Simulator**: `@codenavi/sysdesign` implements a zero-PRNG, fixed-step discrete-tick graph flow simulator (`simulateArchitecture`) using typed component tiers, convex queueing latency (`L = L0 * (1 + rho^2 / (2 * (1 - min(rho, 0.995))))`), and canonical JSON hashing (`@codenavi/contracts`). Identical inputs always yield bit-identical `systemDesignPreview` and `crashReport.digest`.
2. **Strict Topology Bounds**: `validateTopologySource` bounds graphs to `<= 40` nodes, `<= 80` edges, DAG-only edges, scenario-allowed components, and required `client_ingress -> service` reachability before simulation runs.
3. **Startup Self-Attestation**: the sysdesign executor (`apps/api/src/executors/sysdesign-executor.ts`, formerly the `plugins/codenavi-sysdesign` addon) does not hardcode `verified: true` blindly; on registration it executes `runStartupAttestation()` against known AC, over-budget, SPOF, conn-pool, replay-determinism, and run-privacy invariants, deriving `runtimeDigest` from the catalog and self-test digest before registering `system_design:sysdesign_sim`.
4. **Hard Run/Submit Privacy Boundary**: On `purpose === 'run'`, the simulator receives `publicSystemDesignSpec` and evaluates only `publicWaves`. On `purpose === 'submit' | 'validate'`, it evaluates `publicWaves + hiddenWaves`, restricts `systemDesignPreview.waves` to public waves, caps `timeline` to `<= 120` public ticks, and enforces `sanitizeSystemDesignPreview(preview, purpose)` from `@codenavi/contracts`.

## Consequences

- Every failure mode is reproducible across local dev, CI, and production workers without external container sandboxes.
- Hidden chaos waves (`az_outage`, `cache_flush`, `bot_flood`, `hot_tenant_spike`, `token_flood`) cannot be leaked through `Run` telemetry or oversized timelines.
- See [system-design-engine.md](../system-design-engine.md) and [tests/sysdesign/engine.test.ts](../../tests/sysdesign/engine.test.ts).
