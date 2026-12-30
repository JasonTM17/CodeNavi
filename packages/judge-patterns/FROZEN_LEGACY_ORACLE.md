# Frozen Legacy Oracle — `@codenavi/judge-patterns`

> **Status: FROZEN_LEGACY_ORACLE (`OVL-02`)**
> Active production judging for `design_pattern` mode runs exclusively in `workers/go-runner/internal/patterns/runner.go` (`workers/go-runner` Single Judge SSOT).

## Policy

1. **No production runtime spawning:** `workers/go-runner` MUST NOT spawn Node.js or import `packages/judge-patterns` during production or local-judge execution.
2. **Offline golden parity & contract tests only:** TypeScript sources under `packages/judge-patterns/src/index.ts` remain frozen as an offline golden reference oracle for structural and harness parity verification in `tests/patterns/` and `tests/infra/`.
3. **No new features:** Behavioral changes must target `workers/go-runner/internal/patterns/runner.go` and `workers/go-runner/internal/patterns/structure.go`; this package is frozen as a legacy oracle.
