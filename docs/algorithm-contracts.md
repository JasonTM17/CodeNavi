# Algorithm contracts and execution

CodeNavi keeps Hydro's native records and task ownership. `@codenavi/algorithm` implements the versioned invocation contract, deterministic guest files, bounded wire codecs and an external checker. The algorithm executor in `apps/api/src/executors/` connects an evidence-certified worker to the same go-judge sandbox engine used by Hydro. Neither the package nor the executor owns accounts, a second submission queue, scoreboards or MongoDB result finalization.

## Current verification boundary

The codec, generator and orchestration unit tests are runnable with Node 24. Twenty original exercise packages exist, covering four stdin problems, twelve function problems and four stateful classes. Every package supplies all four runtimes' starter, reference and deliberately wrong implementation, statements, explanations, samples and synthetic hidden development cases.

These are draft packages until reference and mutant runs pass on the intended runtime image. Generated source and static validation do not prove compilation or sandbox execution. The live gate exits with code 2 when no sandbox endpoint is supplied. Do not enable a runtime selector or publish a revision from unit-test results alone.

## Ownership and source map

| Component | Location | Responsibility |
| --- | --- | --- |
| Contract and semantic validation | `packages/judge-algorithm/src/contract.ts` | Version, mode, identifiers, signature, mutation and type rules |
| Bounded wire codecs | `packages/judge-algorithm/src/codec.ts` | Exact int64, finite floats, UTF-8, structural limits, duplicate-key rejection, signed zero |
| External comparison | `packages/judge-algorithm/src/checker.ts` | Typed answer, token/numeric or property comparison; safe reason codes |
| Custom Run boundary | `packages/judge-algorithm/src/custom-run.ts` | Bounded typed input and actual-output projection without a correctness verdict |
| Source generation | `packages/judge-algorithm/src/generator.ts` | Fixed filenames/argv and reproducible wrappers; no execution |
| Guest support code | `packages/judge-algorithm/templates/` | `runner.py`, `runner.cjs`, `codenavi.hpp`, `CN.java` — the codecs inside the sandbox |
| Case preparation | `apps/api/src/executors/algorithm/case-plan.ts` (`prepareCasePlan`) | Validated typed cases/custom inputs and bounded wire encoding before sandbox resources are used |
| Attempt execution | `apps/api/src/executors/algorithm/executor.ts` (`createAlgorithmExecutor`; root `apps/api/src/executors/algorithm-executor.ts` is a compatibility facade) | Compile once, fresh run per case, bounded results, cleanup |
| go-judge transport | `apps/api/src/executors/algorithm/gojudge-client.ts` (`GoJudgeClient`) | Isolated command requests, acknowledged cancel, owned cache cleanup |
| Capability activation | `apps/api/src/executors/algorithm/executor-attestation.ts` (`validateRuntimeAttestation`) and `apps/api/src/executors/algorithm/registration.ts` (`registerAlgorithmExecutors`, re-exported by `executor.ts`) | Exact source/runtime/evidence identities, readiness, registration through `ExecutorRegistryPort` |
| Sandbox seam | `apps/api/src/executors/algorithm/sandbox-contract.ts` (`NativeSandboxPort`) | The only interface the executor runs against: `compileIsolation`, `runIsolation`, `cancellationSafe`, `completeLimits`, `customRunVerified` |

`NativeSandboxPort` is what makes this pillar liftable: swapping the in-process call for a remote worker changes the adapter, not the judging logic. The production port is `GoJudgeClient`; `createDevLocalAlgorithmPort` is an unsandboxed development port that asserts the same capability flags and is reachable only under an explicit `CODENAVI_DEV_LOCAL=1` — it is never enabled in production and its flags are self-assertions, not certification evidence. The production path uses the go-judge WebSocket batch protocol and the native CodeNavi task consumer; it does not add a scheduler.

## Contract version 1

An algorithm declaration has `version: 1`, a `mode`, a comparator and an optional bounded codec policy. Unknown fields, versions, types, mode-specific fields, unsafe identifiers and unsupported property checkers are rejected. The public request does not choose process commands, image identities, hidden fixture locations or maximum resource limits.

```json
{
  "version": 1,
  "mode": "function",
  "invocation": {"kind": "method", "className": "Solution", "methodName": "firstAtLeast"},
  "parameters": [
    {"name": "values", "type": {"kind": "array", "items": "int64"}},
    {"name": "target", "type": "int64"}
  ],
  "returns": "int32",
  "comparison": {"kind": "exact"}
}
```

`function` supports an exported free function or a declared instance/static method. In Java, free functions follow the declared `Solution` static-method convention. JavaScript uses CommonJS exports; asynchronous/Promise results are rejected. A method's class must have a no-argument constructor. `class_sequence` supplies its own declared constructor arguments, class name, method list and return types.

`stdin_stdout` receives raw input and compares raw stdout. `exact` preserves whitespace exactly; `tokens` ignores only token-separating whitespace; `numeric` requires complete finite numeric tokens and explicit tolerances. The checker never silently sorts, lowercases or trims an exact-text answer.

## Types and language representation

| Wire type | Wire representation | C++17 | Python | Java | JavaScript |
| --- | --- | --- | --- | --- | --- |
| `boolean` | JSON boolean | `bool` | `bool` | `boolean` | `boolean` |
| `int32` | Integral JSON number, signed 32-bit range | `int` | `int` | `int` | `Number` |
| `int64` | `{"$int64":"9007199254740993"}` | `long long` | `int` | `long` | `BigInt` |
| `float64` | Finite JSON number | `double` | `float` | `double` | `Number` |
| `string` | Valid UTF-8 JSON string | `std::string` | `str` | `String` | `string` |
| `null` / return `void` | JSON null | `nullptr_t` / `void` | `None` | `Object` / `void` | `null` / ignored return |
| `array` | Ordered array preserving duplicates | `vector<T>` | `list` | `List<T>` | `Array` |
| `nullable` | null or the declared value | `optional<T>` | value/None | boxed/reference type | value/null |
| `record` | Exact declared keys | `map<string,cn::Json>` | `dict` | `Map<String,Object>` | plain object |
| `linked_list` | Value array, `[]` for empty | `ListNode<T>*` | `ListNode` | `ListNode<T>` | `ListNode` |
| `binary_tree` | Level-order array, interior nulls, `[]` for empty | `TreeNode<T>*` | `TreeNode` | `TreeNode<T>` | `TreeNode` |

Record fields are typed and checked externally. The C++ map values use the bounded `cn::Json` wire value API (`integer`, `number`, `str`, `array`, `object`, `at`); int64 record fields retain the tagged representation. Other runtimes decode record fields recursively into their native types. Node types expose `val`, `next`, `left` and `right`. Complex pointer identity, graphs and cyclic lists are outside version 1.

Int64 never crosses JSON as a number. Its tag must contain exactly one canonical decimal string, with no leading zeros, whitespace, exponent or `-0`. Values range from −9223372036854775808 to 9223372036854775807. The validator keeps 2^53−1, 2^53 and 2^53+1 distinct. Floating-point NaN and infinity are rejected. Numeric tolerance is `abs(a-b) <= max(absolute, relative * max(abs(a),abs(b)))`; signed zero defaults to equal and can be explicitly distinct. `stringifyWire` preserves negative zero as `-0.0`, including the submission input path and JavaScript result path.

Default wire bounds are 1 MiB, depth 64, 100,000 values/nodes, 256 KiB per string, and 10,000 class operations. Authors can tighten these bounds. Type declarations themselves are limited to nesting depth 16. The trusted parser rejects duplicate JSON keys, trailing frames, malformed UTF-8, sparse arrays, unexpected keys and non-finite numbers. Guest codecs also reject excessive/cyclic structures, but guest-side checks do not establish trust.

## Function and stateful protocols

Function input is the exact ordered argument array. Class input contains exactly `operations` and `arguments`, with the constructor first and all other methods in the declaration. Constructor and void method results occupy a null slot. A new object and sandbox execution are used per testcase, while operations within that testcase share one instance.

```json
{
  "operations": ["MinQueue", "push", "push", "minimum", "pop"],
  "arguments": [[], [5], [2], [], []]
}
```

The guest writes one result artifact, `result.json`, separate from debug stdout/stderr:

```json
{"protocol":1,"value":[null,null,null,2,5]}
```

This artifact is untrusted even though a generated harness writes it. It carries no authoritative verdict, score or `passed` flag. A forged artifact is still checked against private expected values or a registered property checker. Expected values and reference source are never included in the contestant file map. Missing/extra frames, malformed types and fabricated verdict fields cannot cause AC.

The `mutation` policy selects which outputs are graded: `none` means the return value, `arguments` means only selected post-call arguments, and `both` means both. It does not promise that a contestant cannot modify an input object inside its own process. Mutation results use `arguments` in the order of the declared indexes. Example problem 10 checks both the island count and the grid changed to zero.

The registered `pair-indices-v1` property checker verifies two distinct in-range indexes with the requested sum, allowing alternative valid pairs. Additional property checkers require trusted code, a new registered ID and negative tests. A string from a browser or imported draft cannot select arbitrary code to execute as a checker.

## Custom Run without an expected answer

An ordinary sample Run checks the revision's public examples and retains its AC/WA semantics. A custom Run executes exactly one user-supplied input and reports what the program produced. The server accepts this path only for `purpose: 'run'`, for algorithm modes, and when the selected runtime has a separate `customRunVerified` capability. Submit and revision validation continue to use checked cases.

The worker execution payload contains exactly these fields:

```typescript
{
  algorithm: AlgorithmSpec,
  limits: ExecutionLimits,       // server-granted revision limits
  runKind: 'custom',
  customInput: unknown           // normalized by validateCustomInput
}
```

There is no `testcases` or `expected` field. The worker rejects either field even when it contains an empty list or null. It never runs a reference implementation to fabricate an answer. Standard input is a string; function input is the declared argument array; class input is the declared operations/arguments object. All int64 tags, finite floats, signed zero, arity, allowlists, sparse-array rejection, node normalization and contract limits apply. The entire input is additionally bounded to **64 KiB after JSON encoding**, including quotes, escaping, all parameters and class framing. A tighter codec bound still wins. Admission and dispatch must both call the same pure validator.

`decodeStructuredResult` checks the result protocol and declared types without comparing a value or invoking a property checker. A well-typed but semantically wrong return value is therefore a successfully completed custom execution. A malformed or missing structured artifact is RE. Sandbox CPU/memory/output/runtime failures retain TLE/MLE/OLE/RE, and compile/infrastructure failures retain CE/SE. Custom execution never returns AC or WA.

```typescript
// Completed custom execution, not a correctness judgment:
{
  verdict: null,
  executionStatus: 'completed',
  reasonCode: 'CUSTOM_RUN_COMPLETED',
  timeMs: number,
  memoryKiB: number,
  runOutput: {
    stdout: { text: string, bytes: number, truncated: boolean },
    result?: { text: string, bytes: number, truncated: boolean }
  }
}
```

The `result` text is the normalized structured result envelope without the `protocol` field: for example `{"value":{"$int64":"9007199254740993"}}`, or an envelope containing the selected post-call `arguments`. Debug stdout remains separate. Its `bytes` value counts the full UTF-8 text before display truncation; for `result`, it counts the normalized JSON text, not the raw artifact. Neither success nor failure includes `passed` or `total`. Failure returns `executionStatus: 'failed'`, a runtime verdict and a safe reason code, without a preview.

Display budgets are **16 KiB stdout**, **32 KiB structured result**, and **64 KiB for the JSON-escaped complete `runOutput` object**. The projector cuts only at UTF-8 boundaries and reports the full byte count with `truncated: true`. If escaping would exceed the whole-object bound, debug stdout is shortened before the structured result. A shortened result is display text and need not remain parseable JSON. The finalizer independently calls `sanitizeCustomRunOutput`, which reconstructs only these fields and rejects false size/truncation metadata or excessive escaped output. The UI must render preview strings as text.

The pure helper module is `packages/judge-algorithm/src/custom-run.ts`; `validateCustomInput`, `projectCustomRunOutput` and `sanitizeCustomRunOutput` are also exported by `@codenavi/algorithm`. `decodeStructuredResult` is exported from the checker. These helpers grant no authorization: core persists the custom run kind/input identity, fences attempts, restricts previews to owner/staff record details, and maps completed ungraded runs to native ignored status with zero score. Such runs must never update solved state, accepted counts or rankings. List views and ordinary checked results do not expose the preview.

## Isolation and cancellation

The worker sends fixed argv, an explicit minimal environment, source/harness files, CPU/wall/memory/process/output limits and only the current testcase input to go-judge. Compiling a reference or author import follows the same isolated path. The web process never imports contestant Python/JavaScript or compiles C++/Java.

The selected go-judge v1.14.0 source is `ad9339e537d3336fb9daf62342d6a73ce27d15c6`. In its [`ws_executor/websocket.go`](https://github.com/criyle/go-judge/blob/ad9339e537d3336fb9daf62342d6a73ce27d15c6/cmd/go-judge/ws_executor/websocket.go), `cancelRequestId` cancels the request context and a started request waits for the worker result. [`worker/worker.go`](https://github.com/criyle/go-judge/blob/ad9339e537d3336fb9daf62342d6a73ce27d15c6/worker/worker.go) passes the context into execution, and [`envexec/run_single.go`](https://github.com/criyle/go-judge/blob/ad9339e537d3336fb9daf62342d6a73ce27d15c6/envexec/run_single.go) forwards it to the container process.

CodeNavi's client uses `/ws` batch requests so native sandbox concurrency remains active. On abort it sends `cancelRequestId`, waits for the matching terminal response, records and removes any returned cached artifacts, and then returns cancellation to the fenced task owner. A dispatched request without terminal acknowledgment, or an unconfirmed artifact deletion, throws `WORKER_CLEANUP_UNCONFIRMED` with `cleanupPending: true`, including when the original abort signal is already set. The native task owner therefore keeps retries fenced. The client also invalidates existing ports and unregisters its runtime capabilities until an operator reconciles and restarts it. An infrastructure failure is SE; it is never silently converted to WA or AC.

A process/host crash can lose a response before cached artifact IDs are observed. Production still needs an ownership-aware orphan cleanup/reconciliation drill; the client never deletes arbitrary shared sandbox files. A source review of cancellation is not its acceptance proof: the live gate observes a dedicated worker's running count change 0→1→0 after abort, before the guest sleep deadline.

## Worker activation

`@codenavi/method` is disabled by default. An enabled instance must run beside `codenavi-core` configured as a worker. It requires an operator-mounted evidence file plus:

- `endpoint`: internal go-judge URL, without credentials/query/fragment.
- `attestationFile`: read-only path to the successful gate report.
- `evidenceSha256`: SHA-256 of those exact report bytes.
- `sourceCommit`: exact release commit tested in a clean checkout.
- `runtimeImageDigest`: actual sandbox runtime image digest recorded by the gate.

The report must contain every language/mode reference and mutant cell, successful resource and cancellation checks, the expected harness/contract versions, and matching release/runtime identities. Startup also checks go-judge version, seccomp, memory/PID cgroup controllers and the symlink-escape fix. No runtime is registered from a hand-written placeholder digest or a unit-test report.

Custom Run requires an additional `customRun` evidence section with version `codenavi-custom-run/1`, status `pass`, and exactly twelve unique runtime/mode cells. Each cell records at least two executions, `completedWithoutOracle: true` and `wrongAnswerUngraded: true`: both the reference and a deliberately wrong implementation must complete through the actual custom executor without a correctness verdict. The test oracle is used only by the trusted acceptance script after execution. The report must also contain a matching cancellation acknowledgment and observed cleanup within the same five-second deadline. The current native gate runs its resource/environment/reset/cancellation probes through the custom executor as well.

An older successful report without that section retains `customRunVerified: false`; an incomplete or malformed explicit custom section rejects the attestation. A top-level boolean cannot bypass these checks. The legacy adapter and uncertified ports also default to false. Core publishes `customRunAvailable` only when the underlying runtime is available and this separate certification is true. Quarantining a sandbox revokes both ordinary and custom capabilities.

Deployment must keep the sandbox endpoint on a private worker network, use a curated filesystem with the declared `/usr/bin` toolchain paths, block egress, set global workspace/open-file limits and reserve sufficient compilation memory. The full operational isolation and crash-recovery gates remain separate from contract unit tests.

## Reproduce verification

After installing the pinned root Yarn workspaces:

```bash
node --test tests/algorithm/*.test.ts
```

On a dedicated disposable Linux sandbox with g++/Python/JDK/Node and go-judge v1.14.0:

```bash
export GO_JUDGE_URL=http://127.0.0.1:5050
export GO_JUDGE_METRICS_URL=http://127.0.0.1:5052/metrics
export CODENAVI_RUNTIME_IMAGE_DIGEST=sha256:<actual-image-digest>
export CODENAVI_ALGORITHM_EVIDENCE=/tmp/codenavi-algorithm-evidence.json
node tests/algorithm/live-matrix.ts --all
```

Omit `--all` for the twelve mode/runtime cells using representative stdin, int64 function and stateful cache tasks. The custom Run matrix always covers those same twelve cells through the custom executor; `--all` additionally checks references and mutants for all twenty packages. Full content certification requires `--all`. The report records the actual Git HEAD, dirty state, sandbox identity, observed cells and failures; it never stores source or hidden input/output. An integration environment must inject a real image digest; the placeholder above is documentation only and cannot certify a worker.

The gate currently tests CPU/wall timeout, memory/output flood, runtime exception, environment filtering, network egress, fresh testcase files and physical cancellation. Native record/attempt tracing, cross-domain authorization, forced worker-host crash, compiler filesystem attacks, exhaustive PID/open-file/workspace limit verification and privacy across HTTP/WS/downloads require the platform/operations acceptance suite as well. A successful algorithm gate alone is not a V1 release claim.

## Original exercise inventory

`content/problems/algorithms/catalog.json` indexes all twenty packages. Their content/reference fixtures are CC0-1.0 and contain synthetic examples only. The `hidden` flag represents the application's intended visibility after import; these development files are public in Git and are unsuitable as a private contest's secret data. `build_catalog.py` regenerates exactly these packages without running any submitted/reference source. Per-package READMEs explain the solution and failure modes.
