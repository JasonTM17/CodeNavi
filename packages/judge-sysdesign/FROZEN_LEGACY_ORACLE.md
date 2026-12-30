# Frozen Legacy Oracle — `@codenavi/judge-sysdesign`

> **Status: FROZEN_LEGACY_ORACLE (`OVL-02`)**
> Active production judging for `system_design` (`sysdesign_sim`) mode runs exclusively in `workers/go-runner/internal/sysdesign/simulator.go` (`workers/go-runner` Single Judge SSOT).

## Policy

1. **No production runtime spawning:** `workers/go-runner` MUST NOT spawn Node.js or import `packages/judge-sysdesign` during production or local-judge execution.
2. **Offline golden parity & contract tests only:** TypeScript sources under `packages/judge-sysdesign/src/index.ts` remain frozen as an offline golden reference oracle for `npm run test:sysdesign:golden` (`tests/sysdesign/golden.test.ts` and `workers/go-runner/internal/sysdesign/phase52_parity_test.go`).
3. **No new features:** Simulation physics and catalog changes belong in `workers/go-runner/internal/sysdesign/simulator.go` and `workers/go-runner/internal/sysdesign/catalog.go`.
