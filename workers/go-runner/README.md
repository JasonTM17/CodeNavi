# `workers/go-runner` — Go judge worker codecs, slot scheduler & sandbox lifecycle

Module: `codenavi.dev/workers/go-runner` (`go 1.26`, **stdlib only**, zero external Go modules — builds offline with `GOPROXY=off`).

Layout:
- `internal/contract/` — `JobEnvelopeV1`, `ResultEnvelopeV1` structs + strict codec, canonical rejection codes, tagged `$int64` wire helper, canonical wire serializer, HMAC-SHA256 short-lived service tokens (`auth.go`).
- `internal/runner/` — slot scheduler (`TC-47`), weighted compile/run semaphores, mode-fair weighted pull, lease-loss cancellation, SIGTERM/drain, slot introspection (`InUse()`, `Quarantined()`, `PeakInUse()`, `FreeSlots()`).
- `internal/sandbox/` — per-attempt workspaces, fixed approved argv profiles, cleanup-before-slot-release enforcement, quarantine + `codenavi_judge_cleanup_unconfirmed` metric (`TC-48`).
- `cmd/contract-codec/` — CLI evaluator for cross-language TC-46 runs.
- `tools/python_codec.py` — stdlib-only Python reference codec implementing the exact same rules and code table.

## Spring local judge smoke

`cmd/go-runner` owns the Spring heartbeat, claim, renewal and result delivery. Use one capability per process, or declare a whole capability set with `-capabilities` / `CODENAVI_CAPABILITIES` (comma-separated `<mode>:<runtimeId>`). A multi-capability process registers a heartbeat and claims work for every declared capability while admitting tasks through one shared slot/RAM/run-budget gate (`internal/springclient/capability_fleet.go`), so the process never admits more concurrent tasks than `-slots`. Every declared engine is probed at startup; a capability whose toolchain or content track is missing fails the process closed instead of silently leaving the roll short. The local adapter invokes go-judge for Algorithm and Design Patterns, the Python SQL worker for PostgreSQL, and the existing System Design simulator. It runs only repository reference and mutant fixtures whose manifest digest matches the claimed revision.

Run `go build ./cmd/go-runner` from this module in a dedicated test checkout. Start a seeded Spring instance with profile `local-judge`, an explicit worker token and a port on `127.0.0.1`. Start the required judge services on their own loopback ports. Set `CODENAVI_SPRING_URL`, `CODENAVI_WORKER_TOKEN` and the relevant adapter settings in the test process environment. Algorithm and Patterns use `GO_JUDGE_URL`. PostgreSQL uses `CODENAVI_SQL_URL`, `CODENAVI_SQL_TOKEN` and `CODENAVI_SQL_IMAGE_DIGEST`.

Use `-local-engine` with the absolute path to `infra/scripts/local/spring-judge-engine.mjs` and `-capability` with one of `stdin_stdout:javascript`, `stdin_stdout:python`, `design_pattern:javascript`, `sql_query:postgresql` or `system_design:sysdesign_sim`. Preflight verifies the selected service before the worker advertises slots. The runner sends one JSON task to the adapter via stdin and keeps the Spring worker token out of the child environment.

For a seeded instance and a fresh native test account, run `node infra/scripts/local/spring-judge-smoke.mjs` with `CN_LOCAL_GO_RUNNER` pointing to the built binary and `CN_LOCAL_AUTH_TOKEN` set to the native test account token. The smoke asserts AC for Run and Submit, WA for a wrong Submit, repeat-read consistency, replay and submission history across all four subjects. The local profile remains scoped to the fixture smoke. Production rollout has separate isolation and G6 gates.

## TC-46 Canonical Rejection Code Table (Go / Python / Kotlin / JS reference)

All 4 evaluators emit `{ caseId, accepted, code }`. `accepted == true` iff `code == "OK"`.

| `code` | Meaning | Trigger |
| --- | --- | --- |
| `OK` | Accepted | Valid envelope/result and (for jobs) not expired |
| `ERR_PAYLOAD_TOO_LARGE` | Pre-decode size cap exceeded | `len(utf8(raw)) > maxBytes` (checked BEFORE parsing, when `maxBytes > 0`) |
| `ERR_MISSING_FIELD` | Missing required key | Any key in schema `required` absent (own-property / map presence; explicit `null` is NOT "missing") |
| `ERR_UNSUPPORTED_VERSION` | Unknown / wrong `schemaVersion` | `schemaVersion` present but not string `"job-v1"` (fail-closed, never default branch) |
| `ERR_INVALID_GENERATION` | Bad `generation` value/type | Present `generation` that is string (`"2"`), boolean, null, fractional, `< 1` or `> 9007199254740991` |
| `ERR_UNKNOWN_MODE` | Unknown `mode` | Present `mode` not string or not in the 6 schema enum modes |
| `ERR_DEADLINE_EXPIRED` | Deadline elapsed | `deadlineAt` present, schema format/calendar-valid, and `now >= deadlineAt` (`!now.Before(dl)`) |
| `ERR_INFRA_VERDICT_CONFLICT` | Infra fault blames learner / non-SE | Result `infraErrorCode` non-null and `verdict != "SE"` (covers WA, CE, RE, TLE, MLE, OLE, AC) |
| `ERR_INVALID_FIELD` | Other schema or behavioral rule failure | Invalid JSON / non-object root, unknown additional property (`additionalProperties: false`), field pattern/length/bound failures, invalid `deadlineAt` format, unknown `infraErrorCode` enum, missing `phaseTimingsMs.total`, negative timing, or `phaseTimingsMs.total < max(present phase)` |

### Exact priority order (identical in all 4 codecs)

1. `maxBytes` pre-decode UTF-8 byte-length check (`> maxBytes` → `ERR_PAYLOAD_TOO_LARGE`).
2. Strict JSON parse + root must be object → else `ERR_INVALID_FIELD`. Python passes `parse_constant` that rejects `NaN`/`Infinity`.
3. Missing required keys → `ERR_MISSING_FIELD`.
   - Job required (12): `schemaVersion`, `jobId`, `recordId`, `domainId`, `attemptId`, `generation`, `leaseToken`, `sequence`, `mode`, `purpose`, `runtimeId`, `revisionId`.
   - Result required (11): `schemaVersion`, `jobId`, `recordId`, `attemptId`, `generation`, `leaseToken`, `sequence`, `verdict`, `reasonCode`, `infraErrorCode`, `phaseTimingsMs`.
4. `schemaVersion != "job-v1"` → `ERR_UNSUPPORTED_VERSION`.
5. `generation` integer in `[1, 9007199254740991]` → else `ERR_INVALID_GENERATION`.
6. **Job**: `mode` in 6-mode enum → else `ERR_UNKNOWN_MODE`.
   **Result**: `infraErrorCode != null` with `verdict != "SE"` → `ERR_INFRA_VERDICT_CONFLICT`.
7. **Job**: `deadlineAt` present → must match `^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z$` and be a real calendar instant (else `ERR_INVALID_FIELD`); `now >= deadlineAt` → `ERR_DEADLINE_EXPIRED`.
8. `additionalProperties: false` check + all remaining `$defs` field constraints (patterns, code-point minLength/maxLength, safe-integer bounds, enums, `limits` completeness + `network: "none"`, `pillar`-`mode` `const` consistency when `pillar` present, result `infraErrorCode` enum, non-negative `phaseTimingsMs`, and `total >= max(present compile/run/check/cleanup)`) → `ERR_INVALID_FIELD`.
9. Otherwise `OK`.

### Documented semantic rules

- **Integer rule (`2.0` vs `"2"`)**: Draft 2020-12 `type: integer` and `Number.isInteger` treat `2.0` (and `1e0`) as integer. All 4 codecs accept an integral numeric lexeme (`2.0` → `BigInteger`/`big.Rat`/`is_integer` check) and reject `"2"` (string) and `true` (boolean). Bounds always include `maximum: 9007199254740991` (JS safe integer).
- **Where `$int64` applies**: `job-v1.schema.json` intentionally keeps envelope integer fields (`generation`, `sequence`, `priority`, `limits.*`, `passed`, `total`) as bounded JSON safe integers and sets `additionalProperties: false`, so `$int64` is **not** a valid substitute inside those envelope fields. Tagged `{"$int64": "<decimal>"}` is implemented and tested as a generic wire-payload codec helper for true signed 64-bit BIGINT payloads exceeding 2^53−1 (Phase 22 decimal-string rule: `^-?(?:0|[1-9][0-9]*)$`, range `[-9223372036854775808, 9223372036854775807]`, `strconv.ParseInt` / `int` / `toLong` — never `float64`). Leading zeros (`"01"`), `+1`, whitespace, floats, non-string values, extra keys, and overflow/underflow are rejected.
- **`-0.0` sign preservation**: Canonical wire serializers emit `-0.0` (JS `JSON.stringify(-0)` would emit `"0"`, Go `json.Marshal(-0.0)` would emit `"-0"`), matching `packages/contracts/index.cjs` `canonicalJson`. Verification checks signbit (`math.Signbit` in Go, `math.copysign(1.0, v) < 0` in Python, `java.lang.Double.doubleToRawLongBits(v) < 0` in Kotlin, `Object.is(v, -0)` in JS) after decode AND after serialize→re-decode round-trip, and confirms `-0.0` is distinct from `+0.0`.
- **Astral Unicode**: `CodeNavi 😀🚀` round-trips unchanged with 11 code points vs 13 UTF-16 code units, 17 UTF-8 bytes, first astral code point `128512` (`U+1F600`). String lengths in schema checks count Unicode code points in all 4 languages.
- **Clock vs static schema**: `deadlineAt` expiry is behavioral (`--now` flag supplies a shared deterministic reference instant, default `2027-01-01T00:00:00.000Z`). Valid fixture deadline `2027-01-01T00:05:00.000Z` (must include `.sss` milliseconds to match schema pattern); expired fixture `2026-12-31T23:59:00.000Z`.
- **Mode/runtime capability pairing**: `packages/contracts/index.cjs` `assertModeRuntimePair` is dispatcher/bridge capability policy; pure `job-v1` schema + clock deadline validation here checks `runtimeId` against `$defs/runtime` enum and `mode` against `$defs/mode` enum.
- **Difference vs legacy test `rejectionCodeFor`**: `tests/contracts/job-v1-contract.test.mjs` exports its own historical codes (`INVALID_GENERATION` for missing generation, `EXPIRED_DEADLINE`, etc.). The TC-46 cross-language codecs above intentionally use the canonical table in this README; the cross-language suite asserts agreement within this table, while `job-v1-contract.test.mjs` still passes unchanged on its own contract.

## Service authentication (`internal/contract/auth.go`)

Short-lived HMAC-SHA256 service tokens (`base64url(payload).base64url(HMAC-SHA256)`) bound to `workerId` + `profileAllowlist`:
- Signature verified with constant-time `hmac.Equal`.
- TTL enforced positive and `<= 5m` (`MaxServiceTokenTTL`); `exp` checked (`now >= exp` is expired), `iat` future skew bounded (`30s`).
- `workerId` must equal expected worker; `requiredProfile` must be in token `profileAllowlist` AND in host's certified profiles list (uncertified host profile rejected with `ErrAuthProfileNotCertified`).
- Workers never hold business DB credentials.

## TC-47 Slot scheduler (`internal/runner`)

- Slot limit enforced before dispatch; slot released exactly once after run + cleanup via idempotent `SlotLease`.
- Separate `WeightedSemaphore` pools for `compile` vs `run` budgets.
- Mode-fair weighted round-robin pull with per-mode quantum: every active non-empty mode gets its quantum turn before refill, so `system_design` is pulled within `numModes` picks under heavy Java/C++ / Patterns floods.
- `context.WithCancelCause` per running job; lease renewal goroutine cancels with cause `ErrLeaseLost` and emits `lease_lost` (`leaseLostCount`) **once** per job via `sync.Once` + atomic counter; monitor goroutine is joined before slot release.
- SIGTERM (`HandleSignals` or `Shutdown(ctx)`): sets draining flag immediately (new `Submit` rejected with `ErrSchedulerDraining`), cancels waiting jobs without ever starting them, waits bounded time for running jobs, on timeout cancels running with `ErrDrainTimeout`, deregisters heartbeat once (`OnDeregister`), and returns.

## TC-48 Workspace & sandbox lifecycle (`internal/sandbox`)

- Workspace path `Root/attempt-<safeId>` where `<safeId>` matches `^[A-Za-z0-9_-]{1,128}$` (and rejects `..`), with `filepath.Rel` containment check. Traversal IDs (`../`, `\`, `/`, drive letters, shell chars) return `ErrUnsafeAttemptID` (`code = ERR_INVALID_FIELD`) BEFORE any slot is acquired.
- `BuildArgv(runtimeID, phase)` accepts NO learner strings and returns fresh slice copies from approved fixed profiles:
  - `python` run: `python3 -I main.py`
  - `javascript` run: `node main.js`
  - `cpp` compile: `g++ -std=c++17 -O2 main.cpp -o main`; run: `./main`
  - `java` compile: `javac Main.java`; run: `java -XX:+UseSerialGC -Xmx256m Main`
  - `c` compile: `gcc -std=c17 -O2 main.c -o main -lm`
- Fault mapping (all infra faults produce schema-valid `ResultEnvelopeV1` with `verdict: "SE"` and non-null `infraErrorCode`):
  - create failure → `IMAGE_MISSING` (slot released only after cleanup confirmed; if cleanup also fails → `CLEANUP_FAILED` + quarantine).
  - run context deadline / timeout → `SANDBOX_TIMEOUT` (non-blaming `SE`; slot released after verified cleanup).
  - cleanup error, timeout, or filesystem residue still present after cleanup → `CLEANUP_FAILED` + `SE`, slot **QUARANTINED** (never returned to free pool), `codenavi_judge_cleanup_unconfirmed` counter incremented.
- **Scope note (`NOT_RUN_EXTERNAL_SANDBOX`)**: host tests run benign Go test-helper subprocesses on `t.TempDir()` real filesystems only. Real sandboxed execution of untrusted learner code requires Linux go-judge (cgroups v2, seccomp, no-new-privileges, isolated VM/host), which is NOT exercised on Windows.

## Commands

```powershell
# Unit tests (stdlib only, offline)
go -C workers/go-runner vet ./...
go -C workers/go-runner test -count=1 -v ./...
go -C workers/go-runner test -race -count=1 ./...

# Cross-language TC-46 matrix
node --test tests/contracts/tc46-cross-language.test.mjs
```
