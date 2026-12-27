# TC-46 Cross-Language Codec Fixtures (Kotlin / Go / Python + JS reference)

Files:
- `KotlinCodec.kt` — single-file, stdlib-only strict Kotlin codec. Contains its own RFC 8259 JSON parser preserving number lexemes in `JsonNumber(raw)` (so `2` vs `2.0` vs `"2"` vs `true` stay exact), strict envelope/result validation matching `job-v1.schema.json`, and `--self-test` wire codec probes. Compiled offline via cached `K2JVMCompiler` into an OS temp directory; main class `KotlinCodecKt`.
- `fixtures/cases.json` — the 6 canonical TC-46 cases derived from `packages/contracts/fixtures/judging/valid-submit-job.json` with `deadlineAt: "2027-01-01T00:05:00.000Z"`.

Fixed reference clock: `NOW = 2027-01-01T00:00:00.000Z`.

| caseId | Mutation | Expected | Canonical code |
| --- | --- | --- | --- |
| `valid` | Base valid payload (deadline +5m) | `accept` | `OK` |
| `bad-version` | `schemaVersion: "job-v2"` | `reject` | `ERR_UNSUPPORTED_VERSION` |
| `bad-deadline` | `deadlineAt: "2026-12-31T23:59:00.000Z"` | `reject` | `ERR_DEADLINE_EXPIRED` |
| `bad-generation` | `generation: 0` | `reject` | `ERR_INVALID_GENERATION` |
| `bad-mode` | `mode: "distributed_batch"` | `reject` | `ERR_UNKNOWN_MODE` |
| `missing-attemptId` | `attemptId` key deleted | `reject` | `ERR_MISSING_FIELD` |

Canonical rejection table and validation priority order are documented in `workers/go-runner/README.md`.
Full parity assertions (18/18 Go+Python+Kotlin decisions, 24/24 with JS reference, 100 extra manifest/boundary decisions, `$int64` / `-0.0` / astral Unicode / `maxBytes` parity) live in `tests/contracts/tc46-cross-language.test.mjs` (imports pure helper `tests/contracts/job-v1-reference.mjs` — never imports `.test.mjs`).
