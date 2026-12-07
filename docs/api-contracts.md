# CodeNavi API contract version 1

> **Trạng thái tài liệu:** đây là tài liệu kiến trúc Hydro-era lịch sử, không còn mô tả chính xác topology standalone hiện tại. Dùng [architecture-current.md](architecture-current.md) và source hiện tại làm chuẩn; tài liệu này chỉ giữ để trace quyết định/ngoại lệ cho tới khi được rewrite hoàn chỉnh.


These routes are implemented by the CodeNavi Hydro addons. HTTP/Mongo execution has not yet been certified in this environment. An empty capability array means there is no verified executor; it is an honest unavailable state. Contract unit tests do not enable a capability.

## Sessions and authorization

Routes inherit Hydro session, domain and user. A domain route is prefixed `/d/<domainId>` when the native deployment requires that prefix. Never accept a client `uid` or domain override in a submission body.

Call `GET /codenavi/api/v1/session` to obtain:

```json
{
  "domainId": "system",
  "csrfToken": "server-generated-session-token",
  "user": { "id": 2, "name": "learner" },
  "permissions": { "author": false, "publish": false, "rejudge": false }
}
```

The token shown above is descriptive, not a valid token. An anonymous session has `user: null`. Every mutation needs an authenticated native account, `Content-Type: application/json`, `X-CodeNavi-CSRF` containing the actual token, and an Origin or Referer matching the request host. Cross-site fetch metadata is rejected. Responses have `Cache-Control: no-store`. Private artifact access requires native `PERM_READ_PROBLEM_DATA` in addition to object editing rights. Publication requires `PERM_EDIT_PROBLEM`; rejudge requires `PERM_REJUDGE`.

Successful API responses use an explicit `application/json` type and a UTF-8 Buffer through Hydro's supported response interface. The bounded DTO encoder preserves `-0.0` and converts native `Date` timestamps to ISO strings before canonical serialization; this avoids a second JSON serialization that would collapse distinct signed zero. Private author manifests and full exports follow the same response path. Clients importing or editing such manifests must also preserve negative zero when serializing requests. Unit and pinned-framework source checks cover this boundary; the prepared author GET/export HTTP regression still requires a working Mongo environment.

## Learner endpoints

| Method | Path after `/codenavi/api/v1` | Behavior |
|---|---|---|
| GET | `/session` | Session user, CSRF token, UI permission flags |
| GET | `/capabilities` | `{contractVersion:1, capabilities:[{mode,runtimeId,available,customRunAvailable,version}]}`; custom algorithm Run has a separate explicit certification gate |
| GET | `/problems` | Catalog with `q`, `tag`, `difficulty`, `mode`, `progress`, `page` filters applied before pagination |
| GET | `/problems/:pid` | Published revision through native object ACL |
| POST | `/problems/:pid/bookmark` | `{bookmarked:boolean}`; stores native problem star |
| POST | `/runs` | Run public samples, or bounded ungraded algorithm input when its capability permits; uses an idempotent native record and never marks solved |
| POST | `/submissions` | Judge published immutable revision and snapshot source |
| GET | `/submissions` | Own history; optional `problemId`, `page` |
| GET | `/submissions/:rid` | Own record/source, or staff with native source-read permission |
| POST | `/submissions/:rid/cancel` | Atomically fence active result and request real executor cleanup |
| POST | `/admin/submissions/:rid/rejudge` | Staff only; `{}` reuses original revision; optional `revisionId` explicitly selects another certified revision |
| GET | `/admin/operations` | Restricted capability, domain-scoped `activeValidations` count and recent own-record diagnostics; no raw worker log |
| GET/POST | `/contests` | List public contests / publisher creates an immutable ACM contest |
| GET | `/contests/:contestId` | Contest metadata, ACL-aware problem summaries, registration and management flags |
| POST | `/contests/:contestId/register` | Authenticated learner registration; empty body; unique and idempotent per contest/user |
| GET | `/contests/:contestId/scoreboard` | Replay-safe ACM projection; `?full=true` during freeze is restricted to creator/staff |
| GET/POST | `/contests/:contestId/clarifications` | Public contest questions/announcements; creation requires contest participation unless staff |
| POST | `/contests/:contestId/clarifications/:clarificationId/answer` | Creator/staff answers a question publicly |
| GET | `/leaderboard` | Replay-safe practice standings from finished public `submit` records; `limit` is clamped to 1–100 |
| POST | `/contests/:contestId/archive` | Creator or staff `rejudge`; empty body |

A catalog/history page is `{items:[],total,page,pageSize:20}`. The catalog uses native problem/domain visibility, active publication, search and learning state in the database before pagination. Authoring revision metadata uses the bounded cursor contract documented below; it does not silently stop after 100 revisions.

A public problem has:

```text
problemId:number, revisionId:string, title:string, statement:{vi,en?},
mode, runtimes:string[], tags:string[], difficulty:easy|medium|hard,
constraints:string, samples:[{input,expected,explanation?}], starterCode:{runtime:source},
algorithm:validated AlgorithmSpec|null, sqlSchema:string|null,
limits, provenance:{author,license,origin}, bookmarked:boolean,
progress:unattempted|attempted|solved
```

Only public samples include expected output. The projection does not include testcases, hidden expected values, references, mutants, internal package URLs or lease tokens. Statement/source/output rendering must use safe escaped text or an independently sanitized Markdown renderer.

### Submission request

```json
{
  "problemId": 1,
  "revisionId": "actual-published-revision-id",
  "runtimeId": "python",
  "source": "print(sum(map(int, input().split())))",
  "idempotencyKey": "client-operation-key"
}
```

Use a fresh key for a deliberate new operation; retry the same key and exact body after a network interruption. An existing key always returns its original record, including after another revision is published. A changed body with the same key returns `409 IDEMPOTENCY_CONFLICT`. A new operation against a no-longer-active revision returns `409 REVISION_CHANGED`. Unknown fields are rejected. The server chooses limits, verdict, revision data, worker identity and execution command.

### Custom algorithm Run

Omit `input` to run the published public samples. Add `input` only to `POST /runs` to request one ungraded algorithm execution. An empty STDIO string is a deliberate custom input; it is different from an omitted field. The request otherwise uses the same source, revision, runtime and idempotency fields above.

| Mode | Custom `input` |
|---|---|
| `stdin_stdout` | Raw input as a JSON string, including newlines when needed |
| `function` | Positional argument array matching the published parameter types |
| `class_sequence` | `{operations:[...],arguments:[...]}` matching the declared constructor and methods |
| `sql_query` | Unsupported; SQL Run continues to use the published public datasets |

The server validates the entire encoded input, typed values and problem-specific bounds before reserving a record. The whole canonical JSON input must fit 65,536 UTF-8 bytes, including framing and escaping. The normalized snapshot and its digest are persisted with server-derived `runKind:"custom"`. Caller objects are detached, signed zero is retained, and retries keep the original input even after publication or capability changes. Changing input or switching between omitted and supplied input with the same key returns an idempotency conflict.

Admission and dispatch both require `customRunVerified:true` on the verified, safely cancelable algorithm executor. The public capability reports this as `customRunAvailable`; an absent attestation is false. The native runtime evidence must separately cover custom execution, output isolation and cleanup before this flag can be enabled. Unit tests and the trusted HTTP fixture never enable production capability.

| Rejected request | Response |
|---|---|
| Any `input` on Submit | `400 INPUT_ONLY_FOR_RUN` |
| `input` on SQL Run | `400 SQL_CUSTOM_INPUT_UNSUPPORTED` |
| Input violates the published algorithm type/shape/bounds | `400 INVALID_CUSTOM_INPUT` |
| Input exceeds the shared 64 KiB encoded request limit | `400 INPUT_TOO_LARGE` |
| Custom execution has no verified capability | `503 CUSTOM_INPUT_NOT_CERTIFIED` |

A completed custom Run has `verdict:null`, `executionStatus:"completed"`, and `reasonCode:"CUSTOM_RUN_COMPLETED"`. Runtime failures use only `CE`, `RE`, `TLE`, `MLE`, `OLE`, or `SE`, with `executionStatus:"failed"`. It never returns `AC`, `WA`, `passed`, or `total`, and it does not execute a reference solution or compare a hidden expected answer. Native success uses `STATUS_IGNORED`; every Run, including checked public samples, has score zero and is excluded from solved/progress/stat increments. Submit and author reference/mutant validation retain their graded verdict contract.

### Record projection

```text
recordId, problemId, revisionId, runtimeId, mode, purpose,
lifecycle:queued|preparing|compiling|running|checking|finished|canceled,
generation, sequence, verdict:null|AC|WA|CE|RE|TLE|MLE|OLE|SE,
reasonCode, timeMs, memoryKiB, createdAt, updatedAt, cleanupPending,
source (only authorized detail/submit response),
runKind?:samples|custom (Run only),
executionStatus?:completed|failed (finished custom Run only),
customInput? (custom Run, authorized detail/owner POST response only),
runOutput? (completed custom Run, authorized detail/owner replay only),
preview? (finished SQL Run only; bounded first public sample)
```

Poll the authoritative detail endpoint. Apply only snapshots for the record being polled, with a larger generation or, within a generation, a sequence at least as large as the displayed sequence. Discard an old record's in-flight response after a new submission has been selected. HTTP disconnect does not cancel a submission. `cleanupPending:true` means the verdict is fenced but worker cleanup is not yet acknowledged. Rejudge remains blocked until cleanup is confirmed. No raw hidden diagnostics are returned.

`runOutput` is `{stdout:{text,bytes,truncated},result?:{text,bytes,truncated}}`. `stdout.text` is at most 16 KiB of UTF-8; the optional structured result text is at most 32 KiB; the entire escaped JSON output envelope is at most 64 KiB. `bytes` is the captured original text's UTF-8 size before preview truncation, at most the 1 MiB capture ceiling, and `truncated` is true exactly when displayed bytes are fewer. Typed function/class result text comes from validated result artifacts, independently from debug stdout. The finalizer reconstructs and bounds this DTO again, and failures return no partial output. Render every text field as escaped text.

Custom input/output use the same native owner or `PERM_READ_RECORD_CODE` detail authorization as source. Catalog and history carry only metadata such as `runKind` and `executionStatus`; they never include custom input, input digest or output. Staff cancel/rejudge responses do not grant code-read access and omit these values. Rejudge retains the immutable custom input, validates it against an explicitly selected new revision before changing the record/history, then clears the prior output. Recovery preserves the input digest and fences late results by the normal attempt/generation/lease rules.

For a finished SQL Run, `preview` can contain `{datasetId:"sample-1",columns:[{name,type,nullable}],rows:[[typedCell]],totalRows,truncated}`. The adapter and finalizer independently bind feedback to the immutable public samples. Only the actual first sample table is shown, with at most 20 rows, 64 columns, 512 UTF-8 bytes per text cell and 64 KiB for the table projection. Integer/decimal/float values remain tagged strings; NULL is `{type:"null"}`. Worker diagnostics and expected-table feedback are discarded. Submit and validation responses never receive this preview. This is a bounded display projection; grading still uses the full result before truncation. Real SQL-engine preview acceptance remains blocked with the corresponding engine gate.

## Authoring

Base: `/codenavi/api/v1/authoring`.

| Method | Path | Behavior |
|---|---|---|
| POST | `/problems` | `{manifest}` creates a hidden native problem and immutable draft |
| GET/POST | `/problems/:pid/revisions` | Cursor-paginated revision metadata with `pageSize`/`cursor` / create new draft `{manifest}` |
| GET | `/problems/:pid/revisions/:revisionId` | Private manifest with read-data permission and audit |
| GET | `/problems/:pid/revisions/:revisionId/preview` | Public allowlist projection only |
| POST | `/problems/:pid/revisions/:revisionId/validate` | Run every reference twice and every targeted WA mutant using registered certified executors |
| POST | `/problems/:pid/revisions/:revisionId/publish` | Verify certificate/digests and change active revision pointer |
| POST | `/problems/:pid/revisions/:revisionId/archive` | Remove active pointer if matching; retain immutable revision for old attempts |
| POST | `/problems/:pid/import` | `{manifest}` JSON or `{archiveBase64}` containing a bounded ZIP with only `manifest.json`; import creates a draft |
| GET | `/problems/:pid/revisions/:revisionId/export` | Public pack; `?full=true` requires private-data permission and audit |

### Revision metadata pagination

`GET /codenavi/api/v1/authoring/problems/:pid/revisions?pageSize=1` returns, for example:

```json
{
  "items": [
    {
      "revisionId": "00000000-0000-4000-8000-000000000042",
      "status": "draft",
      "digest": "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "createdAt": "2026-11-27T00:00:00.000Z",
      "createdBy": 3
    }
  ],
  "pageSize": 1,
  "hasMore": true,
  "nextCursor": "<opaque-token-from-the-server>"
}
```

This is an illustrative response; the cursor placeholder must be replaced with the exact returned token. The metadata allowlist is `revisionId`, `status`, `digest`, `createdAt`, `createdBy`, and optional `publishedAt`/`archivedAt`. Dates use ISO 8601 UTC JSON strings. No manifest, hidden fixtures, reference source, certificate, validation owner or cleanup metadata is returned. The collection query uses a projection and the service constructs an independent allowlist DTO.

| Query field | Contract |
|---|---|
| `pageSize` | Optional; default 20, minimum 1, maximum 100. HTTP query values must be decimal positive integers without whitespace, leading zeroes, fractions or exponent notation. Invalid values return `400 INVALID_PAGE_SIZE`; they are not silently clamped. |
| `cursor` | Optional for the first page; omit it rather than sending an empty string. Pass `nextCursor` unchanged, URL-encoded, for the next page. Tokens are bounded to 1,024 ASCII bytes and contain a versioned, domain/problem-scoped position. Malformed, unsupported or differently scoped tokens return `400 INVALID_REVISION_CURSOR`. |

Every response has `{items,pageSize,hasMore,nextCursor}`. The last page, including an empty history, has `hasMore:false` and `nextCursor:null`. The service fetches at most `pageSize + 1` metadata rows to determine continuation; it does not scan an exact total or expose offset/page numbers. A UI can keep the cursors used for earlier pages to implement Back, and should restart from the first page after creating/importing a revision.

Ordering is `createdAt DESC, _id DESC` with simple binary collation. The immutable UUID breaks timestamp ties. A continuation seeks strictly after the last returned pair instead of skipping an offset, so new revisions at the head and deletion of the already-seen cursor row do not repeat or omit existing remaining rows. This is not a transactional snapshot: metadata status changes may be visible on subsequent requests; deleted unseen revisions cannot be returned, and backdated inserts may appear later in the traversal. Refreshing without a cursor includes newly created revisions at the head.

The token is a position, not a permission grant. The same native `authorProblem()` checks run on **every page**: authenticated profile, native problem visibility, and edit-self/edit-problem authority. Domain and problem scope come from the authenticated handler and native problem, never from query parameters or the cursor. Metadata browsing does not grant `PERM_READ_PROBLEM_DATA`; private manifest/export endpoints retain their separate permission checks.

The named index `codenavi_revision_cursor_v1` covers `{domainId:1,problemId:1,createdAt:-1,_id:-1}` with simple collation. Unit tests execute the actual service and handler against collection/native-permission doubles, covering 237-revision traversal, timestamp ties, size/continuation boundaries, inter-page inserts, cursor-row deletion, invalid/scoped cursors and private-field/ACL preservation. These tests do not certify native Mongo index creation, query performance, HTTP sessions or a browser integration; those remain separate acceptance work.

Changing content always creates a new revision. A full exported `{manifest}` object can be reimported and preserves the content digest. The single-file ZIP format is intentional: references, starters and synthetic testcase payloads are embedded in the manifest, so there are no filesystem extraction targets. Import rejects absolute/traversal/Windows paths, symlinks, encrypted archives, multi-volume/ZIP64/unsupported structures, size or expansion limits, corrupt CRC and invalid JSON. The format is not a claim of compatibility with arbitrary native Hydro ZIP archives.

Validation atomically claims the draft using durable revision metadata `validationActive` and `validationAttemptId`. A concurrent request, an orphaned claim after process loss, or `validationCleanupPending:true` returns `409 VALIDATION_STILL_ACTIVE` without dispatching another executor. The owner clears the marker only after its executors have acknowledged cleanup; an executor error carrying `cleanupPending:true` preserves both active and cleanup-pending flags. Completion and cleanup updates are fenced by the owner attempt ID. These fields do not change the revision status contract or content digest. Operations drain must include active or cleanup-pending validation markers. There is no automatic lease expiry or administrative clear endpoint for this state; recovery requires a future trusted cleanup acknowledgement workflow.

### Manifest

Required fields are `contractVersion:1`, `title`, `statement.vi`, `mode`, `runtimes`, `difficulty`, `limits`, `samples`, `testcases`, `starterCode`, `referenceSolutions`, `mutantSolutions`, and `provenance`. Optional `statement.en`, `tags`, and `constraints` are public. Algorithm modes require `algorithm` conforming to `modules/codenavi-algorithm/src/types.ts`. SQL requires `sql` according to its worker contract; `sql.publicSchema` is the displayed schema.

Each testcase is `{id,input,expected,hidden:boolean}`. At least one hidden case is required; SQL requires at least three hidden datasets. SQL manifests use `sql:{publicSchema,dialects:{postgresql:SqlSpec,mysql:SqlSpec}}`, with each sample/testcase `input` and `expected` keyed by the advertised runtime. Each advertised runtime needs starter, reference source and at least one targeted wrong solution. Capability-bound certification cannot be supplied by the browser. Reference validation uses the same isolated runner and does not create learner progress or contest points. Canonical JSON snapshots preserve negative zero when the algorithm contract declares distinct signed-zero semantics.

Budgets are server-validated: `cpuMs`, `wallMs`, `memoryMb`, `pids`, `outputBytes`, `compileMs`, `maxSourceBytes`. These bounds are policy ceilings, not performance claims.

## Execution adapter

`ctx.codenavi.registerExecutor(mode,runtimeId,executor)` accepts `execute(job,AbortSignal)`, `version`, `runtimeDigest`, `verified`, `cancellationSafe`, `evidenceRef`, and optional `customRunVerified` (default unavailable). Registration rejects missing evidence, missing image digest, or no safe cancellation. Capability verification is administrative integration code, never a public request.

The flat job contains shared identity fields, `revisionId`, immutable `source`, `runtimeId`, `mode`, `purpose`, and `execution:{algorithm,sql,limits,testcases}`. The internal runner receives hidden expected data only at its trusted checker boundary; it must not copy expected data into contestant files. SQL adaptation maps its execution fixture to the Python worker's typed datasets and explicit dialect. Results use shared semantic verdicts and aggregate `timeMs`, `memoryKiB`, `passed`, `total`; raw error text and arbitrary fields are discarded.

For custom algorithm Run the execution object is exactly `{algorithm,limits,runKind:"custom",customInput}`, with `purpose:"run"`. It contains no testcase, expected answer, SQL specification, reference or mutant source. The core revalidates the stored input digest and capability immediately before dispatch. Nullable completion uses a separate context-bound result sanitizer; the generic shared verdict enum and SQL/Submit/validation result parser remain non-null.

An executor must return only after resource cleanup is confirmed. If a dispatched request loses transport or cleanup acknowledgement, it throws an error with `cleanupPending:true` and `code:"WORKER_CLEANUP_UNCONFIRMED"`. The core preserves the cleanup fence, records a terminal system error when the attempt is still active, and prevents rejudge. A canceled attempt remains canceled while its cleanup fence persists. Clearing this state without a trusted external acknowledgement is not supported.

Capabilities are currently process-local. The supported deployment co-locates Hydro HTTP/API, author validation and the trusted native-queue dispatcher with `codenavi-core.worker=true`. Contestant programs and SQL engines still execute in their separate isolated runtime services. A dedicated web process plus a separate dispatcher process is not operational until capability heartbeats and validation routing are implemented; setting up two processes alone does not provide that bridge.

## Contests

Contest standings are a pure replay of authoritative submit records. They are not a counter and they are not a Hydro `postJudge` bridge. See [ADR 0008](adr/0008-replay-safe-contest-projection.md).

The live routes are scoreboard, registration, clarification, and archive. They are listed in [contest-projection.md](contest-projection.md). This page does not describe a draft/publish contest or a `/standings` view.

`startAt` and `endAt` are UTC timestamps. Only `purpose=submit` records inside `[startAt, endAt)` affect the board. Run, cancel, compile error and system error do not. The public board hides submissions at or after the freeze instant until `endAt`.

The live contest API can return:

- `INVALID_CONTEST_TITLE`: title must be a non-empty string of at most 200 bytes.
- `INVALID_CONTEST_DESCRIPTION`: not a string or longer than 8192 bytes.
- `INVALID_CONTEST_START_AT`, `INVALID_CONTEST_END_AT`, `INVALID_CONTEST_FREEZE_AT`: timestamp is not valid UTC.
- `INVALID_CONTEST_PENALTY`: integer from 0 to 120 minutes.
- `INVALID_CONTEST_ID`: not a lowercase UUID.
- `DUPLICATE_CONTEST_PROBLEM`
- `INVALID_CLARIFICATION`: body is not a JSON object.
- `INVALID_CLARIFICATION_KIND`: must be question or announcement.

`CONTEST_REGISTRATION_UNAVAILABLE` is an internal 500 if a registration write cannot be read back. It is not a client contract. The concurrent Mongo registration drill is not-run.

## Known gates

The ACM contest projection is implemented as a replay-safe read model and documented in [contest-projection.md](contest-projection.md); it does not call native increment-based `postJudge`. Full cancellation/orphan cleanup, distributed quotas, Mongo concurrency/fault injection, fresh installation, the custom algorithm native-runtime matrix and both real SQL engines require live evidence. These are V1 requirements still blocked/not verified, not features removed from scope.
