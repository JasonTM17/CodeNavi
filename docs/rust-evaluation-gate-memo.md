# Decision memo (ADR format, Phase 50 / TC-50): Keep Go for non-sandbox codec/validation — stop Rust evaluation at pre-gate

- **Status:** `accepted` (engineering decision: keep Go, defer Rust — within Judge + Infra lead scope; complements [ADR 0016](adr/0016-go-runner-isolation-profiles-and-judge-protocol.md) which fixes `rustRuntimeCount = 0`. Placed under `docs/` rather than `docs/adr/` because Phase 24 TC-24.01 pins `docs/adr/` to exactly 18 numbered ADR files 0001–0018.)
- **Date:** 2026-12-27
- **Owner:** Judge + Infra lead
- **Decision:** **KEEP GO. Stop Rust evaluation at ADR (`adoptRust: false`).** Mandatory experiment pre-gate **NOT eligible** (`pureCpuSharePct` far below `> 25%` threshold). **Rust candidate benchmark: `NOT_RUN`.**

## 1. Context and pre-registered bars

Plan Phase 50 (lines 3560–3575) pre-registers the bars **before measuring**:
1. **Mandatory experiment gate (hard pre-condition):** flamegraph / `go tool pprof` must prove a pure component (parser/checker/simulator — here `internal/contract` pure codec & validation) accounts for **strictly `> 25%` of total CPU outside sandbox**. If the bottleneck lies in compile / sandbox / container spawn, **stop immediately at ADR keeping Go**.
2. **Adoption bars (all must hold):**
   - `outputMatchPct === 100` (exact 100% output equivalence);
   - **≥ 15% full-pipeline p95 latency reduction** over ≥ 5 interleaved A/B, B/A run pairs after warmup, **including CGO/IPC serialization and framing cost** (a micro-kernel-only speedup is insufficient);
   - **≤ 5% peak RAM increase**;
   - CI compile cost and multi-language toolchain maintenance burden accounted for; never auto-introduce Rust into production.

## 2. Methodology and measured evidence (real Go benchmark + real `go tool pprof`)

### 2.1 Scope and denominator (stated transparently)
- **Pure component profiled:** `RunBatch(n)` in `workers/go-runner/internal/perf/workload.go` executes `n` realistic cycles using real `internal/contract` functions: `JobEnvelopeV1` encode → `DecodeAndValidateJob` → `ResultEnvelopeV1` encode → `ValidateResult` → `DecodeWireJSON` → `MarshalWireCanonical` + canonical comparison digest + `FormatInt64Tagged`/`ParseInt64Tagged`. Small wire payloads (~0.5–1 KB JSON job and ~0.4 KB result envelopes, 6 runtimes including Python/C++/Java/JS/PostgreSQL/MySQL).
- **Non-pure outside-sandbox overhead:** `NonSandboxDispatch(n)` explicitly models scheduler map/slot bookkeeping (map + mutex), goroutine/channel handoff, and length-prefixed IPC-style framing (`NonSandboxDispatch`). Benchmarked separately as `BenchmarkNonSandboxDispatch`.
- **External sandbox boundary:** **real learner compile, sandbox execution and container spawn are external to the Go process and are NOT included in this CPU profile.** Plan's rule says if compile/sandbox/container spawn dominates end-to-end judge time, stop at ADR keeping Go — our pure-only profile is already the **most generous case for Rust** because it measures 100% pure Go codec/validation loop with zero sandbox noise.
- **Exact formula & denominator:**
  ```
  pureCpuSharePct = 100 * ( sum(flatNs for all symbols containing "internal/contract.") )
                          / ( sum(flatNs for ALL flat symbols in the full profile) )
  ```
  Denominator = **ALL CPU samples of the measured Go test process outside sandbox** (`encoding/json`, `regexp`, `math/big`, GC, runtime locks, scheduler, test harness loop included — nothing excluded). Symbol match rule: exact substring `"internal/contract."` on parsed `go tool pprof` symbol names. To prevent `-nodecount=500` display truncation from biasing the denominator, we run `go tool pprof -top -nodecount=500 -flat -unit=ns` for the report table AND an unbounded `go tool pprof -top -nodecount=1000000 -flat -unit=ns` listing to sum exact full-profile flat nanoseconds (plus cross-check via `pureBench` / benchmark binary `-test.cpuprofile` profile).

### 2.2 Measured `pureCpuSharePct` (final verification run, recorded in `logs/phase50-bench.log`)

- Pure-only profile (`RunBatch` only): **`pureCpuSharePct = 1.7937%`** (`pureFlatNs = 120,000,000` ns = 120ms out of `totalFlatNs = 6,690,000,000` ns = 6.69s).
- Mixed outside-sandbox profile (`RunBatch` + `NonSandboxDispatch`): **`mixedCpuSharePct = 2.7933%`**.
- Most generous value fed into the gate evaluator (`max(pureOnly, mixed)` so Rust gets the best possible number): **`maxObservedSharePct = 2.7933%`**.
- **Comparison against `> 25%` gate:** `2.7933% <= 25%` — **misses the threshold by more than 8.9×** (`eligibleForExperiment = false`). Earlier runs during tuning also produced ~1.2%–2.8% — consistently an order of magnitude below 25%.

Top `internal/contract.*` pure functions in the final pure-only profile:

| Symbol (`internal/contract.…`) | Flat | Flat % | Cum % (context) |
|---|---:|---:|---:|
| `appendWireCanonical` | 30ms | 0.35% | 7.51% |
| `asJSONString` | 20ms | 0.23% | 14.34% |
| `validateResultMap` | 20ms | 0.23% | 14.10% |
| `DecodeAndValidateJobMaxBytes` | 10ms | 0.12% | 26.24% |
| `DecodeWireJSON` | 10ms | 0.12% | 8.32% |
| `buildJobStruct` | 10ms | 0.12% | 5.20% |
| `rawInt64` | 10ms | 0.12% | 1.16% |
| `validateJobMap` | 10ms | 0.12% | 11.56% |

Note on cumulative share: even though `ValidateResultMaxBytes` / `DecodeAndValidateJobMaxBytes` cumulative stacks reach ~14–26%, that time is predominantly spent inside stdlib **`encoding/json` parsing and `regexp` matching** (see flat leaders below), which a Rust rewrite must still do via its own JSON parser and regex engine plus cross-language boundary cost — flat `contract.*` logic itself is only ~1.2–1.8% of process CPU.

### 2.3 Exact `go tool pprof` commands and raw top rows

Full-profile command (emitted programmatically):
```
go tool pprof -top -nodecount=500 -flat -unit=ns <os.Executable() test binary> <pure_cpu.prof>
```
Benchmark-binary CPU profile command run directly by Node (`go test -c` binary + `-test.cpuprofile` + `-test.benchtime=2s`):
```
go tool pprof -top -nodecount=25 -flat <tmp>/perf.test.exe <tmp>/go_bench_cpu.prof
```
Header: `Type: cpu`, `Duration: 3.40s, Total samples = 4.12s (121.13%)`. Top-25 flat rows from that real benchmark profile (dominated by runtime locks, GC, JSON and regexp — zero `internal/contract.*` functions in top-25 flat):

```text
      flat  flat%   sum%        cum   cum%
     0.22s  5.34%  5.34%      0.32s  7.77%  runtime.lock2
     0.22s  5.34% 10.68%      0.24s  5.83%  runtime.unlock2
     0.12s  2.91% 13.59%      0.30s  7.28%  regexp.(*Regexp).doOnePass
     0.11s  2.67% 16.26%      0.26s  6.31%  encoding/json.(*Decoder).readValue
     0.11s  2.67% 18.93%      0.11s  2.67%  regexp/syntax.(*Inst).MatchRunePos
     0.10s  2.43% 21.36%      0.10s  2.43%  runtime.preemptM
     0.09s  2.18% 23.54%      0.09s  2.18%  encoding/json.stateInString
     0.09s  2.18% 25.73%      0.63s 15.29%  runtime.mallocgc
     0.08s  1.94% 27.67%      0.16s  3.88%  encoding/json.checkValid
     0.08s  1.94% 29.61%      0.10s  2.43%  runtime.(*mspan).writeHeapBitsSmall
     0.07s  1.70% 31.31%      0.08s  1.94%  encoding/json.appendString[go.shape.string]
     0.07s  1.70% 33.01%      0.09s  2.18%  encoding/json.unquoteBytes
     0.07s  1.70% 34.71%      0.07s  1.70%  runtime.memclrNoHeapPointers
     0.07s  1.70% 36.41%      0.07s  1.70%  runtime.nextFreeFast (inline)
     0.06s  1.46% 37.86%      0.06s  1.46%  encoding/json.(*decodeState).rescanLiteral
     0.06s  1.46% 39.32%      0.31s  7.52%  runtime.mallocgcSmallScanNoHeader
     0.06s  1.46% 40.78%      0.06s  1.46%  runtime.semasleep
     0.05s  1.21% 41.99%      0.05s  1.21%  aeshashbody
     0.05s  1.21% 43.20%      0.18s  4.37%  runtime.freeDeadSpanSPMCs
     0.04s  0.97% 44.17%      0.38s  9.22%  encoding/json.(*decodeState).literalStore
     0.04s  0.97% 45.15%      0.15s  3.64%  encoding/json.indirect
     0.04s  0.97% 46.12%      0.06s  1.46%  encoding/json.stateBeginValue
     0.04s  0.97% 47.09%      0.07s  1.70%  regexp.onePassNext
     0.04s  0.97% 48.06%      0.06s  1.46%  runtime.resolveTypeOff
     0.04s  0.97% 49.03%      0.11s  2.67%  runtime.scanObject
```

### 2.4 Benchmark ns/op and allocs/op (`-benchmem`)

Official `go test -c` binary runs with `-test.benchmem -test.benchtime=200x -test.count=5` (16-core Windows host):

- `BenchmarkPureContractBatch` (1 full job+result codec/validate/canonical cycle per op):
  - 5 reps ns/op: **156439, 146844, 135812, 118582, 113593 ns/op**;
  - **471 allocs/op**, **25,577–25,989 B/op**.
- `BenchmarkNonSandboxDispatch` (64 slot-map/goroutine-channel/framing dispatches per op):
  - 5 reps ns/op: **414676, 427351, 433756, 444048, 412422 ns/op** (≈ 6.45–6.94 µs per dispatch), **650–651 allocs/op**, **63,233–63,351 B/op** per 64-dispatch op.

5-repetition timing export (`measurePhaseNs`, warmup 3 reps, mean & nearest-rank p95 `ceil(0.95*N)` over full 5-rep distributions):
- Pure batch: mean **106,600.6 ns/op**, p95 **138,145.3 ns/op** (`nsPerOpReps` ns: 91406, 105771, 94071, 103607, 138145), allocs/op **471**, bytes/op **25,695**.
- Non-sandbox dispatch (2048 dispatches/rep to avoid Windows timer quantization): mean **7,060.4 ns/dispatch**, p95 **7,841.1 ns/dispatch**, ~**10.16 allocs/dispatch**, ~**988 B/dispatch**.
- Output determinism / match on Go baseline `RunBatch` repeat check: **100%**. Peak RSS of a Rust candidate: **not measured (`NOT_RUN`)**.

### 2.5 Rust toolchain & candidate benchmark status

- Probed `rustc --version` and `cargo --version` via `spawnSync`: both returned **`ENOENT`** (neither installed on host). `toolchainAvailable = false`.
- **`Rust candidate benchmark: NOT_RUN`** — exact reason: (1) mandatory experiment pre-gate failed (`pureCpuSharePct` max `2.7933%` is nowhere near `> 25%`), and (2) Rust toolchain is absent on the host. **No Rust binary was built, benchmarked, or measured for p95/RSS.** `adoptRust` is `false` (never hardcoded `true`).

## 3. Pre-gate evaluator rules and negative trap verification

Pure `evaluateRustGate` lives directly in `tests/infra/rust-gate-tc50.test.mjs` (never imported from another `.test.mjs`):
- `eligibleForExperiment = pureCpuSharePct > 25` (strict).
- `adoptRust` requires `eligibleForExperiment` AND `outputMatchPct === 100` AND full-run p95 reduction ≥ 15% AND peak RAM increase ≤ 5% AND `interleavedOk` (if run arrays given: ≥ 5 pairs of equal length, nearest-rank p95 `v[ceil(0.95*n)-1]` computed over each full run distribution) AND `toolchainAvailable === true`.
- Exact rational integer comparisons used for the 15% and 5% boundaries (`(base-cand)*100 >= base*15` and `(candRam-baseRam)*100 <= baseRam*5`) so IEEE-754 float rounding cannot flip exact 15.0% / 5.0% cases.

Unit tests verified (all passing):
1. **Exact 15.0% boundary passes** positive control; **14.9%** reduction rejected (`candidateP95Ns: 851` vs `1000` -> 14.90%).
2. **RAM +5.1% rejected** even with p95 reduced by 30%; RAM **+5.0%** exact passes and **+5.000001%** fails.
3. **`outputMatchPct = 99.9` rejected** (must be exact `100`).
4. **`pureCpuShare = 24.9%` and `25.0%` -> `eligibleForExperiment: false`** and `adoptRust: false`; `25.01%` -> eligible.
5. **KEY TRAP (micro-gain vs full-run IPC-adjusted gain):** micro-kernel speedup of **40%** paired with 10 interleaved A/B, B/A full-pipeline runs including IPC framing overhead (`baselineRunsNs` p95 ≈ 1008–1010 ns, `candidateRunsNs` p95 ≈ 910–915 ns -> full-run p95 gain ~9%) yields `eligibleForExperiment: true` (if CPU share > 25%) but **`adoptRust: false`** with reason `full-run p95 reduction ... < 15% (micro-kernel gain alone does NOT count)`. Fewer than 5 interleaved pairs also fails closed.
6. `toolchainAvailable: false` blocks adoption even when all numeric bars pass in synthetic fixtures.

## 4. Options and cost analysis (why Rust now is rejected)

| Option | Pure CPU fit | Latency / IPC / CGO cost | CI compile & infra cost | Maintenance burden | Verdict |
|---|---|---|---|---|---|
| **A. Keep Go (chosen)** | Pure `contract.*` flat CPU is only ~1.2–2.8% of non-sandbox Go CPU; dominant work is `encoding/json`, `regexp`, GC/runtime and external sandbox/compile. | Zero new boundary; existing single Go process model (`contract` → `sandbox` → `runner`). | Existing single-toolchain `go build`/`go test`; stdlib-only `contract` & `perf` build in ~1–2s with warm cache. | One language for worker hot path; canonical codec parity stays inside established Go `internal/contract`. | **Adopt** |
| **B. Add Rust micro-kernel via CGO (`cgo` staticlib + FFI)** | Only optimizes a ~1–2% flat slice; even a hypothetical 40% micro-kernel win moves total CPU by ~0.4–0.8%. | Per-call FFI + serialization/copy of envelopes or buffers, CGO pointer-pinning rules, plus Go scheduler / lock-OSThread costs can easily erase gains (already proven by the 40%-micro vs <15%-full-run trap). | Requires Rust toolchain in CI (`rustup`/MSVC or GNU target, `cargo` cache, `cargo build --release` on every build before `go build`), CGO enabled cross-compile complications on Windows/Linux, longer cold CI. | Two toolchains + two CVE ecosystems (`cargo audit`/`govulncheck`), unsafe FFI boundary, lifetime/panic-FFI safety (`catch_unwind`), golden corpus sync with Go/Kotlin/Python/JS codecs. | **Rejected** |
| **C. Separate Rust worker / sidecar process over IPC** | Same tiny pure CPU share; bottlenecks remain sandbox/container spawn and external compilers. | Adds IPC serialization + framing round-trips per job (our modeled `NonSandboxDispatch` framing/handoff alone costs ~6–7 µs CPU per dispatch, ~400+ ns–µs tail jitter), plus process supervision/restart complexity. | Ships an extra runtime binary/container image, extra deployment health checks and capacity profile. | New service lifecycle + protocol contract + independent failure/quarantine semantics to certify. | **Rejected** |

## 5. Decision

**Keep Go** for `internal/contract` and the Go runner. Do **not** introduce Rust as a default runtime or optional production component in this milestone. Stop Phase 50 at this ADR per plan line 3571 ("Không có điểm nghẽn thì dừng ở ADR" / "dừng ngay ở ADR giữ Go").

## 6. Reversible trigger to re-open the experiment

Re-open a Rust **experiment only** (still NOT production adoption) when **all** hold with new evidence:
1. A fresh production-representative `go tool pprof` flamegraph/profile proves pure non-sandbox component CPU share is **strictly > 25% of total non-sandbox process CPU** using the exact denominator in §2.1, and profiling shows compile/sandbox/container spawn is **not** the real bottleneck;
2. CI and dev hosts have a pinned, cached Rust toolchain (`rustc`/`cargo` available);
3. A disposable Rust candidate runs **≥ 5 interleaved A/B, B/A full-pipeline pairs after warmup including IPC/CGO serialization** with **100% output equivalence** (`outputMatchPct === 100`), **≥ 15% full-run p95 reduction**, and **≤ 5% peak RSS increase**, and CI compile-time/maintenance impact is reported alongside.

## 7. Verification evidence and exit codes

| Command | Exit code | Result |
|---|---:|---|
| `go -C workers/go-runner vet ./...` | **0** | PASS |
| `go -C workers/go-runner test -race -count=1 ./...` | **0** | PASS (all existing + `recovery` + `perf` packages) |
| `node --test tests/infra/rust-gate-tc50.test.mjs` | **0** | 2 tests, 2 pass, **0 skipped** (evaluator traps + real benchmark & `go tool pprof`) |
| `node --test tests/infra/worker-recovery-tc51.test.mjs tests/infra/rust-gate-tc50.test.mjs` | **0** | 4 tests, 4 pass, 0 fail, **0 skipped** |
| `node --test tests/infra/folder-layout.test.mjs` | **0** | 13 pass, 0 skipped |
| `node infra/scripts/gates/boundaries.mjs` | **0** | All boundary/cycle/reachability/ownership/doc gates pass |

Raw logs: `logs/phase50-bench.log` (contains `TC50_MEASUREMENT_JSON` with benchmark lines, exact pprof commands, raw top-25 rows, CPU shares and evaluator output) and `logs/phase50-51-combined-gates.log`. All temp profile/test-binary directories (`cn-tc50-*`) are deleted in `t.after` and verified absent after runs; 0 leftover test processes.
