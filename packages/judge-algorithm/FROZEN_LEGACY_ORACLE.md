# Frozen Legacy Oracle — `@codenavi/judge-algorithm`

> **Status: FROZEN_LEGACY_ORACLE (`OVL-02`)**
> Active production judging for `stdin_stdout` / Algorithm mode runs exclusively in `workers/go-runner/internal/algorithm/runner.go` (`workers/go-runner` Single Judge SSOT).

## Policy

1. **No production runtime spawning:** `workers/go-runner` MUST NOT spawn Node.js or import `packages/judge-algorithm` during production or local-judge execution.
2. **Offline golden parity & contract tests only:** TypeScript sources under `packages/judge-algorithm/src/index.ts` remain frozen as an offline golden reference oracle for parity verification in `tests/algorithm/` and `infra/release/` certification scripts.
3. **No new features:** Bug fixes or behavioral changes must target `workers/go-runner/internal/algorithm/runner.go` first; this package is read-only reference material except for explicit contract lock maintenance.
