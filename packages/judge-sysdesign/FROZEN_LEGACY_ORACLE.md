# Frozen Legacy Oracle — `@codenavi/judge-sysdesign`

> **Status: FROZEN_LEGACY_ORACLE (`OVL-02`)**
> Active production judging for `system_design` (`sysdesign_sim`) mode runs exclusively in `workers/go-runner/internal/sysdesign/simulator.go` (`workers/go-runner` Single Judge SSOT).

## Policy

1. **No production runtime spawning:** `workers/go-runner` MUST NOT spawn Node.js or import `packages/judge-sysdesign` during production or local-judge execution.
2. **Offline golden parity & contract tests only:** TypeScript sources under `packages/judge-sysdesign/src/index.ts` remain frozen as an offline golden reference oracle for `npm run test:sysdesign:golden` (`tests/sysdesign/golden.test.ts` and `workers/go-runner/internal/sysdesign/phase52_parity_test.go`).
3. **No new features:** Simulation physics and catalog changes belong in `workers/go-runner/internal/sysdesign/simulator.go` and `workers/go-runner/internal/sysdesign/catalog.go`.

## Amendment — 2026-12-31 (one-time `OVL-02` lift, Plan Phase 1 `C02`/`C05`)

`OVL-02` was lifted once for the coordinated Go + TypeScript security/parity fix (`C02` graph-security
invariants and `C05` simulator parity). Both oracles now enforce the durable data-tier path,
`app_server` before the data tier for synchronous HTTP, edge-layer ordering from `client_ingress`,
separately-paid fallback standby targets, and config caps `staticOffloadRatio <= 0.95`,
`botBlockRatio <= 0.95`, and `cacheHitRatio <= 0.96`; `config: null` is rejected with
`INVALID_CONFIG`. `tests/sysdesign/golden-vectors.json` was regenerated from the updated TypeScript
oracle (20/20 reference decisions unchanged at 3-star AC). The same one-time lift also synchronizes
`C25c` zero-RPS wave accounting (`deliveredRps = 0`, `tickErrorRate = 0`) in `simulation-tick.ts`
with Go; golden-vector hashes are unchanged. The TypeScript oracle is **re-frozen**
under this same policy immediately after the synchronized fix.
