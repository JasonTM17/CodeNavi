<!-- layout: historical — Phase 19 baseline snapshot captured at e6e4d51 before Spring PG17 cutover -->
# Đường đi của một lượt học — Run, Submit và đọc kết quả trên bốn trụ cột

Tài liệu này là bằng chứng của Phase 19 (TC-19): mỗi cạnh của đường đi được gắn giao thức, định danh tương quan, lớp dữ liệu đi qua, quyền ghi và điểm truy vết. Số liệu route lấy trực tiếp từ cây nguồn tại thời điểm chụp, không chép lại từ báo cáo cũ.

## 1. Mốc chụp

| Mục | Giá trị |
|---|---|
| Ngày chụp | 2026-12-27 |
| `git rev-parse HEAD` | `e6e4d518012d2cc92ced931e4e6f9b6e1c259370` |
| Nhánh | `main` (nhánh làm việc hiện tại) |
| Trạng thái cây | **Có thay đổi cục bộ chưa commit**: 60 mục `git status --porcelain` lúc bắt đầu chụp, 74 mục khi kết thúc báo cáo (cùng ngày) — một phiên khác đang sửa song song; tài liệu này chỉ đọc, không hoàn nguyên hay định dạng lại bất kỳ tệp nào |
| Tệp WIP ảnh hưởng đường đi này | `apps/api/src/app.ts`, `apps/api/src/application/codenavi-service.ts`, `apps/api/src/contexts/judging/service/judging-context.ts`, `apps/api/src/contexts/submission/repository/submission-record-store.ts`, `apps/api/src/contexts/game/service/game-context.ts`, `apps/api/src/bootstrap/content/problem-seeder.ts`, `apps/web/src/features/workspace/workspace-view.mjs`, `apps/web/src/features/game/level-view.mjs`, `infra/scripts/gates/boundaries.mjs` |
| Node | `v24.12.0` (Windows 10, pwsh; không Docker, không sandbox Linux, không Mongo thật) |
| Cách đo | Đọc mã nguồn + chạy `createApp` trong tiến trình với `MemoryStore`, cổng `port: 0`, worker tắt, và một bản ghi System Design thật |

Ghi chú: các tệp WIP ở trên có thể còn đổi sau mốc này. Mọi kết luận dưới đây gắn với SHA + cây tại ngày chụp; nếu SHA đổi, phải chụp lại.

## 2. Bốn vai trò đi qua những tầng nào

Luồng phục vụ hiện tại là **Spring Boot** (`apps/server`, compose service `spring-server`) phục vụ cả API `/codenavi/api/v1/**` và SPA tĩnh của `apps/web` qua `WebStaticController`. `apps/api` (Node/Mongo) đã **sealed**: chỉ còn là oracle hành vi đọc-only, không được deploy hay import runtime — xem `apps/api/SEALED.md` và ADR 0020. `infra/docker/app/Dockerfile.web` chỉ build bundle tĩnh để kiểm tra, không chứa backend cũ và không còn entrypoint Node — xem §8.

| Vai trò | Cạnh vào | Middleware/router | Service/context | Kho dữ liệu | Sandbox/executor |
|---|---|---|---|---|---|
| Khách | `GET /codenavi/api/v1/session`, `GET /codenavi/api/v1/problems` qua Caddy → Node | `createSessionResolver` cấp phiên `guest` id 0; `view` → openapi → POST-auth → CSRF → vòng route | `identity` (session), `catalog` (đọc bài) | `codenavi.auth.sessions`, `problems` (đọc) | không |
| Học viên | `POST /codenavi/api/v1/submissions` (hoặc `/runs`, `/game/runs`), `GET /codenavi/api/v1/submissions/{rid}` | `requirePerm(submit)`, rate-limit `submit:<uid>`, `authorizeProblem` | `submission` → `judging` (hàng đợi) → `leaderboard`/`game` (đọc lại) | `records`, `codenavi.operations`, `tasks`, `record.histories` | executor theo `mode:runtimeId` |
| Tác giả | `POST /codenavi/api/v1/authoring/problems/{pid}/revisions/{rid}/validate|publish` | `requirePerm(author)`, `authorizeAuthorProblem` (sở hữu hoặc `rejudge`) | `authoring`, `judging` (chạy validate), `catalog`, `audit` | `codenavi.revisions`, `codenavi.publications`, `problems`, `codenavi.audit` | executor `validate` (cùng roster) |
| Worker | Không có HTTP listener (`apps/api/src/worker.ts`); chỉ Mongo + sandbox | không áp dụng (role `worker` từ chối phục vụ HTTP, `runtime-config.ts`) | `judging`: `reconcile()` 5 giây, `drainQueue()` nhịp nghỉ 500 ms, claim theo `capabilityKey` | `tasks`, `codenavi.executor.capabilities`, `records` (qua `JudgingRecordStore`) | go-judge `:5050`, SQL worker `:8110`, hoặc simulator trong tiến trình |

Điểm vào container: `gateway` (Caddy, `:8080` → `web:8888`) → `web` (Node, `CODENAVI_ROLE=all` mặc định) → `mongo`; profile `split` thêm `dispatcher` (role `worker`) và profile `judge` thêm `sandbox`, `sql-worker` (`infra/docker/compose.yaml`).

## 3. Mười hai tuyến chuẩn

Quy ước: 4 trụ cột × 3 thao tác. Ba thao tác dùng chung một bộ endpoint; khác biệt giữa các trụ cột nằm ở `mode`, `runtimeId`, executor và bộ lọc kết quả — không nằm ở URL. Bảng dưới là nguồn mà `tests/api/journey-baseline-19.test.ts` đọc và đối chiếu với route thật đang mount.

<!-- journey-route-table:start -->

| # | Trụ cột | Thao tác | Tuyến HTTP (đã mount) | Handler | Service method | Collection ghi/đọc | Đường worker/hàng đợi | Nơi lọc kết quả công khai |
|---|---|---|---|---|---|---|---|---|
| 1 | algorithm | run | `POST /codenavi/api/v1/runs` `POST /codenavi/api/v1/submissions/runs` | `handleSubmissionApi` (`submission-controller.ts:33`) | `service.submit(purpose='run')` | ghi `records`, `codenavi.operations`; ghi `tasks` | `enqueue` → `tasks` (`priority:-20`) → claim `capabilityKey='stdin_stdout\|function\|class_sequence:<runtime>'` → `createAlgorithmExecutor` → go-judge `ws://…/ws` | `finalize` → `sanitizeResult` → `publicRecord` (`runKind:'samples'` hoặc `'custom'`) |
| 2 | algorithm | submit | `POST /codenavi/api/v1/submissions` | `handleSubmissionApi` (`submission-controller.ts:33`) | `service.submit(purpose='submit')` | như trên, `priority:0` | cùng executor, `purpose:'submit'` | `finalize` → `sanitizeResult`; AC submit đặt `stars:3` cho mode thuật toán |
| 3 | algorithm | read | `GET /codenavi/api/v1/submissions/{rid}` | `handleSubmissionApi` (`submission-controller.ts:61`) | `service.getRecord` | đọc `records` (chỉ bản của mình, hoặc staff) | không chạm hàng đợi | `recordDetailDto` → `domain.publicRecord(record, true)` |
| 4 | sql | run | `POST /codenavi/api/v1/runs` `POST /codenavi/api/v1/submissions/runs` | `handleSubmissionApi` | `service.submit(purpose='run')` | ghi `records`, `codenavi.operations`, `tasks` | claim `sql_query:postgresql\|mysql` → `createSqlExecutor` → HTTP `POST {worker}/v1/execute` (huỷ: `/v1/cancel`) | `finalize` → `resultForCore` (đã lọc `publicFeedback` chỉ cho `purpose:'run'` + mẫu công khai) → `publicRecord` (`preview` chỉ có ở `run`, `datasetId:'sample-1'`) |
| 5 | sql | submit | `POST /codenavi/api/v1/submissions` | `handleSubmissionApi` | `service.submit(purpose='submit')` | như trên | cùng adapter SQL | `finalize` → `sanitizeResult`; preview SQL bị loại vì chỉ cho `run` |
| 6 | sql | read | `GET /codenavi/api/v1/submissions/{rid}` | `handleSubmissionApi` | `service.getRecord` | đọc `records` | không | `publicRecord`; `publicSqlRunPreview` chỉ khi `run` + `mode:'sql_query'` |
| 7 | system_design | run | `POST /codenavi/api/v1/runs` `POST /codenavi/api/v1/submissions/runs` | `handleSubmissionApi` | `service.submit(purpose='run')` | ghi `records`, `codenavi.operations`, `tasks` | claim `system_design:sysdesign_sim` → `createSysDesignExecutor` (chạy trong tiến trình, không gọi mạng) | `finalize` → `sanitizeSystemDesignPreview`; `publicRecord` chỉ phát `systemDesignPreview` khi `includeSource` |
| 8 | system_design | submit | `POST /codenavi/api/v1/submissions` `POST /codenavi/api/v1/game/runs` | `handleSubmissionApi`; game: `handleGameApi` (`game-controller.ts:33`) | `service.submit(purpose='submit')`; game bọc `gameReserveRun` → `submit` → `gameCommitRun` | `records`, `codenavi.operations`, `tasks`; game thêm `codenavi.game.runs` | cùng simulator | `finalize` tính `stars`/`monthlyCostUsd` khi AC; `publicRecord` chỉ phát `stars` cho `submit` + AC |
| 9 | system_design | read | `GET /codenavi/api/v1/submissions/{rid}` | `handleSubmissionApi` | `service.getRecord` | đọc `records` | không | `publicRecord`; `systemDesignPreview` qua `sanitizeSystemDesignPreview` |
| 10 | design_pattern | run | `POST /codenavi/api/v1/runs` `POST /codenavi/api/v1/submissions/runs` | `handleSubmissionApi` | `service.submit(purpose='run')` | ghi `records`, `codenavi.operations`, `tasks` | claim `design_pattern:<cpp\|python\|java\|javascript>` → `createPatternExecutor` → `GoJudgePatternClient` `ws://…/ws` (hoặc cổng local khi có chứng nhận local) | `finalize` → `sanitizeDesignPatternPreview`; `publicRecord` phát preview chỉ khi `includeSource` |
| 11 | design_pattern | submit | `POST /codenavi/api/v1/submissions` `POST /codenavi/api/v1/game/runs` | như tuyến 8 | như tuyến 8 | `records`, `tasks`, `codenavi.game.runs` | cùng adapter pattern | `finalize`: AC submit mặc định `stars:3` (kiểm `1..3`); `publicRecord` chỉ phát `stars` khi AC submit |
| 12 | design_pattern | read | `GET /codenavi/api/v1/submissions/{rid}` | `handleSubmissionApi` | `service.getRecord` | đọc `records` | không | `publicRecord`; `designPatternPreview` qua `sanitizeDesignPatternPreview` |

<!-- journey-route-table:end -->

Ghi chú bảng:

- Thứ tự nhánh: handler submission xử lý `GET /submissions` (`:26`), `POST /submissions|/runs|/submissions/runs` (`:33`, `purpose` suy ra ở `:38`), `POST /admin/submissions/{rid}/rejudge` (`:43`), `GET /submissions/{rid}` (`:61`), `POST /submissions/{rid}/cancel` (`:74`). Ba literal `/submissions`, `/runs`, `/submissions/runs` là **ba nhánh route riêng** trong inventory, cùng một thân xử lý.
- Trình duyệt dùng `/runs` cho Run và `/submissions` cho Submit (`apps/web/src/features/workspace/workspace-view.mjs`); màn chơi dùng `/game/runs` cho Submit và `/runs` cho Run (`apps/web/src/features/game/level-view.mjs`). `/submissions/runs` không có caller web nào tại mốc này — nó tồn tại như alias hợp đồng.
- Hàng đợi ưu tiên Run trước Submit: `priority: c.purpose === 'run' ? -20 : 0` (`judging-repository.ts:90`).
- Mọi trụ cột đi qua **cùng một** use case `submit`, cùng admission lock 2 tầng và cùng ledger idempotency; khác biệt chỉ ở manifest (`mode`) và executor được registry chọn theo `capabilityKey`.
- SQL và Design Pattern gọi worker ngoài (HTTP/WebSocket); System Design chạy mô phỏng thuần trong tiến trình; Algorithm gọi go-judge qua WebSocket, hoặc `dev-local` port khi bật cờ dev.

## 4. Năm định danh không được trộn

Không có trường nào tên `jobId` trong mã nguồn (đã grep toàn repo: 0 kết quả). Đơn vị giao worker là **khóa chính `_id` của bảng `tasks`**, sinh tất định từ `(recordId, generation)`. Các trường thật:

| Định danh | Trường thật trong nguồn | Nơi tạo | Vòng đời | Có mặt trên dây? |
|---|---|---|---|---|
| `requestId` | `requestId` (tham số `meta.requestId`, `ctx.requestId`, header `X-Request-Id`) | `resolveRequestId()` — `apps/api/src/platform/observability/routing.ts:95`; fallback `randomBytes(8).toString('hex')` tại `:101`; gọi lần đầu ở `apps/api/src/transport/router/http-pipeline.ts:44` | Một lần gọi HTTP; không lưu Mongo | Có: header phản hồi `X-Request-Id` (`security-headers.ts:17`), `error.requestId` trong envelope (`api-router.ts:134`), log `http.error` |
| `idempotencyKey` | `idempotencyKey` (chuỗi ≥ 8, `^[a-zA-Z0-9_-]+$`) | Client sinh (`workspace-view.mjs:2126`, `level-view.mjs:526`); hợp đồng kiểm ở `packages/contracts/index.cjs:165`; băm thành `keyHash = digest([domainId, uid, purpose, idempotencyKey])` tại `submission-context.ts:204` | Một ý định nộp của client; khoá duy nhất `(domainId, uid, purpose, keyHash)` trong `codenavi.operations` | Chỉ trong body gửi lên; **không** trả về trong DTO record |
| `recordId` | `_id` của `records`; phát ra DTO là `recordId` | `new ObjectId()` tại `submission-context.ts:253`; ghi kèm `pendingRecord` vào operations tại `:297` | Bền tới khi bản ghi bị xoá; dùng lại khi replay cùng key | Có: body 202 và `recordId` trong mọi lần đọc |
| `attemptId` | `records.codenavi.attemptId` (UUID) | `randomUUID()` tại `submission-context.ts:287` (lần chấm đầu, `generation:1`); tái sinh khi requeue do mất lease `submission-record-store.ts:212`; khi rejudge `submission-repository.ts:447` | Một thế hệ chấm; đổi mỗi lần `generation` tăng | Chỉ trong job gửi worker (`identity.attemptId`), **không** trong DTO công khai |
| "jobId" = `tasks._id` | `_id` của `tasks` (ObjectId tất định) | `queueId(recordId, generation)` tại `apps/api/src/platform/execution/grading-ids.ts:11`, dùng ở `judging-repository.ts:74` | Một đơn vị hàng đợi cho một `(record, generation)`; xoá khi claim xong, hoặc requeue khi route không còn hiện hành | Không ra ngoài tiến trình; job payload mang bộ `identity` `{recordId, domainId, attemptId, generation, leaseToken, sequence}` (`judging-context.ts:382`, kiểm bởi `packages/contracts/index.cjs:126`) |

Thêm hai trường đi kèm để không nhầm: `generation` (bắt đầu 1 ở `submission-context.ts:286`, tăng ở `submission-repository.ts:463` và `submission-record-store.ts:219`) và `sequence` (đếm bước trong một thế hệ; fence cuối cùng trước khi ghi verdict).

## 5. Cạnh: giao thức, tương quan, dữ liệu, quyền ghi, truy vết

Quy ước cột "Truy vết": `trace` = có trong `plans/261226-1624-codenavi-judge-roadmap/reports/phase-19-trace-redacted.json`; `src` = chỉ chứng minh bằng mã nguồn.

| # | Cạnh | Giao thức | Định danh tương quan | Lớp dữ liệu | Quyền ghi | Truy vết |
|---|---|---|---|---|---|---|
| E1 | Trình duyệt → Caddy | HTTPS (dev: HTTP `:8080`) | **`chưa biết`** — client không gửi `X-Request-Id` (`apps/web/src/core/http/api.mjs` chỉ gửi `Accept`, `Content-Type`, `X-CodeNavi-CSRF`); chủ xác minh: Frontend (Web) | JSON API + cookie phiên `codenavi_sid` | không ghi | src |
| E2 | Caddy → Node (`web:8888`) | HTTP nội bộ, `reverse_proxy` (`infra/docker/gateway/Caddyfile`) | requestId do Node sinh ở E3 (Caddy không thêm) | nguyên request/response | không ghi | src |
| E3 | Node edge → pipeline | in-process | `requestId` sinh tại `http-pipeline.ts:44` | `HttpRequestState` | không ghi | trace |
| E4 | Pipeline → session resolver | in-process | `requestId` (không đưa vào session) | cookie → `ApiSession{uid, csrfToken, permissions}` | ghi phiên mới vào `codenavi.auth.sessions` khi chưa có | trace |
| E5 | Router → controller | in-process | `ctx.requestId` | `ApiContext` (method, path, body, session) | không ghi | trace |
| E6 | Controller → `CodeNaviService` | in-process | `requestId` **không** truyền xuống service (chỉ dùng ở edge/log) | DTO đã validate | tuỳ use case | trace |
| E7 | `submission.submit` → `codenavi.operations` + `records` | Mongo/MemoryStore | `idempotencyKey` → `keyHash`; sinh `recordId`, `attemptId` | record snapshot + ledger | **ghi** `records`, `codenavi.operations`; khoá admission `codenavi.admission.locks` | trace |
| E8 | `submission` → `judging.enqueue` | in-process port (`PipelinePort.enqueue`) | `recordId` + `generation` → `tasks._id` | `{capabilityKey, executorVersion, runtimeDigest, rid, priority}` | **ghi** `tasks` | trace |
| E9 | Worker claim | Mongo `findOneAndUpdate` | `tasks._id`, `rid`, `generation` | task → claim, set `claimedAt` | **ghi** `tasks` (status), `records` (lease) | trace (claim/finalize trong tiến trình) |
| E10 | Worker → executor | in-process call `executor.execute(job, signal)` | `identity{recordId, attemptId, generation, leaseToken, sequence}` | job payload (source, execution spec) | không ghi | trace (system_design); src cho 3 trụ cột còn lại |
| E11 | Algorithm executor → go-judge | WebSocket `ws://<host>/ws` + HTTP `GET /version`, `GET /config`, `DELETE /file/{id}` (`gojudge-client.ts:68`, `:209`, `:332`) | `request.requestId` (UUID mỗi lệnh sandbox) + `cancelRequestId` | JSON lệnh `cmd[]` (source, limits, copyIn/copyOut) | không ghi | src (không có go-judge ở môi trường này) |
| E12 | SQL executor → SQL worker | HTTP `POST /v1/execute`, `POST /v1/cancel`, `GET /healthz` (`apps/api/src/executors/sql/executor.ts:252`, `:244`, `:290`) | `identity` (recordId/attemptId/generation/leaseToken/sequence) | JSON `{identity, spec, datasets, testPackageDigest, runtimeImageDigest}` | không ghi | src (không có worker) |
| E13 | Pattern executor → go-judge | WebSocket `ws://<host>/ws` (`packages/judge-patterns/src/executor.ts:340`), HTTP `GET /version|/config`, `DELETE /file/{id}` | `requestId` + `cancelRequestId` | JSON job pattern (source, phases, structural rules) | không ghi | src |
| E14 | System Design executor | không có I/O mạng: `simulateArchitecture()` trong tiến trình (`apps/api/src/executors/sysdesign/executor.ts:369`) | không cần (đồng bộ, thuần) | topology JSON + spec | không ghi | trace (AC thật, stars 3) |
| E15 | Worker → `records` finalize | Mongo fenced `findOneAndUpdate` | `generation` + `attemptId` + `leaseHash` + `sequence` | verdict, reasonCode, preview, stars | **ghi** `records`; xoá `leaseHash/leaseUntil` | trace |
| E16 | Worker → `record.histories` (rejudge) | Mongo upsert theo `queueId(rid, generation)` | `rid` + `generation` | snapshot bản ghi cũ | **ghi** `record.histories` | src |
| E17 | Trình duyệt poll kết quả | HTTP `GET /submissions/{rid}` lặp (`apps/web/src/features/workspace/submission-session.mjs`) | `recordId`; mỗi lần poll một `requestId` mới | DTO công khai | không ghi | trace |
| E18 | Node/Spring → Mongo | driver Mongo (prod) / MemoryStore (dev) | không mang requestId | document | theo chủ sở hữu collection | src |
| E19 | Worker container → Mongo | driver Mongo | không | task/record/capability | như trên | src |
| E20 | Web container → SQL worker (compose) | HTTP `:8110` | `identity` | job SQL | không ghi | **`chưa biết`** — compose đặt `CODENAVI_SQL_CERT` nhưng **không** đặt `CODENAVI_SQL_ENDPOINT`; mặc định `http://127.0.0.1:8110` chỉ đúng khi worker ở cùng network namespace. Chủ xác minh: DevOps + API |
| E21 | Web/worker container → go-judge sandbox | WebSocket `:5050` | `request.requestId` | lệnh sandbox | không ghi | **`chưa biết`** — URL do toán tử cấp qua `CODENAVI_GOJUDGE_URL`, compose không ghim host; chủ xác minh: DevOps |

Hai cạnh `chưa biết` ở trên là giới hạn thật của mốc này: không có Docker/sandbox trên máy đo, nên không thể chứng minh địa chỉ nào thực sự được dùng. Không suy đoán thêm.

## 6. Cạnh còn đi qua `CollectionLike` thô của `CodeNaviService`

`CodeNaviService` vẫn công khai **17 collection** và **2 Map** (không phải `CollectionLike`):

`gameRuns`, `gameHintUnlocks`, `revisions`, `publications`, `operations`, `admissionLocks`, `capabilityRegistrations`, `audit`, `problems`, `bookmarks`, `records`, `queue`, `histories`, `contests`, `contestRegistrations`, `contestClarifications`, `userProfiles`; và `capabilities`, `controllers` (Map trong tiến trình).

Nguồn: `apps/api/src/application/codenavi-service.ts:56-74` (khai báo), `:170-191` (gán từ repository của từng context).

Caller **production** chạm trực tiếp (không qua port/use case):

| Caller | Thuộc tính thô | Cạnh | Ghi chú |
|---|---|---|---|
| `apps/api/src/bootstrap/content/problem-seeder.ts` | `revisions` (`:193`, `:253`, `:257`), `publications` (`:255`, `:283`), `problems` (`:298`), `capabilities` (`:176`) | seed nội dung lúc boot | Đây chính là nhóm `updateOne` trực tiếp mà Phase 20 phải quy về use case `authoring`/`catalog`; seeder cũng gọi `createDraft`/`validateDraft`/`publish` (`:234-244`) nên tồn tại hai con đường ghi |
| `infra/scripts/ops/benchmark-queue.mjs` | `records` (`:137`, `:143`, `:149`) | công cụ đo tải | Chỉ đọc; không thuộc đường phục vụ |
| `apps/api/src/application/codenavi-service.ts` | tất cả | composition root | Chỉ gán, không truy vấn |

Không controller/context nào nhận collection thô: `judging` đọc `records` qua `JudgingRecordStore` (`apps/api/src/contexts/judging/repository/judging-record-store.ts`), `submission` sở hữu repository của mình. Vì vậy "cạnh thô" trong đường phục vụ còn đúng **một**: seeder lúc boot. Toàn bộ test dùng các thuộc tính này để dựng fixture — đó là cạnh kiểm thử, không phải cạnh sản phẩm.

## 7. Sơ đồ hiện tại

```mermaid
flowchart LR
  B["Browser apps/web (ESM)"] -->|"HTTPS :8080 cookie codenavi_sid"| G["Caddy gateway"]
  G -->|"reverse_proxy web:8888"| W["Node app.ts createApp"]
  W --> M["Edge middlewares: telemetry -> error -> security headers"]
  M --> P["http-pipeline: requestId = X-Request-Id or random 16 hex"]
  P --> SS["session resolver: guest/learner/admin + csrfToken"]
  P --> RT["api-router: view -> openapi -> POST-auth -> CSRF -> route loop"]
  RT --> C1["context controllers: identity catalog submission authoring contest game judging leaderboard audit"]
  C1 --> S["CodeNaviService facade"]
  S --> SB["submission context: admission locks, operations ledger, records"]
  S --> JG["judging context: tasks queue, capability registry, drain + reconcile"]
  S --> GC["game context: codenavi.game.runs reservation"]
  SB --> DB[("Mongo or MemoryStore")]
  JG --> DB
  GC --> DB
  JG -->|"claim capabilityKey"| EX{"executor by mode:runtime"}
  EX -->|"algorithm / pattern"| GJ["go-judge sandbox :5050 ws"]
  EX -->|"sql_query"| SQ["SQL worker HTTP :8110"]
  EX -->|"system_design"| SIM["simulateArchitecture in-process"]
  JG -->|"fenced finalize"| DB
  B -->|"poll GET /submissions/id"| RT
  WK["worker.ts (role worker)"] --> JG
```

Đọc sơ đồ: `requestId` sinh ở `P` và chỉ sống ở edge/log. `recordId` sinh trong `SB`, `attemptId` cùng chỗ, đơn vị hàng đợi sinh trong `JG`. Verdict chỉ vào DTO qua `finalize` (fence) rồi `publicRecord` (lọc) — hai chốt khác nhau.

## 8. Sơ đồ đích và chú giải khác biệt

Sơ đồ đích theo mục `design-flows` trong `plans/261226-1624-codenavi-judge-roadmap/plan.md` (plan cục bộ gitignored). Thư mục Spring đích đã có trong cây; Go runner thì chưa.

```mermaid
flowchart LR
  WEB["Web + Android"] -->|"HTTPS /codenavi/api/v1"| SPR["Spring Boot apps/server"]
  SPR --> MOD["modules: identity catalog authoring submission judging game contest leaderboard audit tutor"]
  MOD -->|"repository only own schema"| PG[("PostgreSQL 17 schemas per module")]
  MOD -->|"transactional outbox: event envelope v1"| EV["submission.outbox_events"]
  EV --> WRK["worker tier: go-runner (proposed) + workers/sql python"]
  WRK -->|"run job"| SAN["go-judge sandbox"]
  WRK -->|"sql job"| SQLW["PostgreSQL/MySQL slot per attempt"]
  WRK -->|"result: generation + attemptId + verdict"| SPR
  MOD -->|"hint + tutor"| TUT["tutor module (proposed)"]
```

Chú giải khác biệt (diff legend):

| # | Hiện tại | Đích | Hệ quả cho đường đi 12 tuyến |
|---|---|---|---|
| D1 | Node `node:http` + router thủ công | Spring MVC trong `apps/server/modules` | `requestId` chuyển từ middleware Node sang filter/`RequestContext` của Spring; hợp đồng header `X-Request-Id` giữ nguyên |
| D2 | 24 collection Mongo, chủ sở hữu theo context | Schema PostgreSQL theo module, mỗi module chỉ ghi schema của mình | `records`/`tasks` tách thành `submission.*` và `judging.*`; không còn collection dùng chung |
| D3 | Worker trong cùng tiến trình (role `all`) hoặc `dispatcher` Node | Tier worker riêng, Go runner cho thuật toán/pattern, Python giữ SQL | "jobId" thành id công việc bền trong hàng đợi đích; `attemptId` vẫn là đơn vị thử |
| D4 | Kết quả chấm ghi thẳng `records` bằng fence Mongo | Outbox event + consumer idempotent theo `generation` (Envelope v1) | Finalizer phải lọc lại kết quả theo `(recordId, generation)` trước khi chiếu ra DTO |
| D5 | `publicRecord` là chốt lọc duy nhất ở Node | DTO công khai tách khỏi entity; cùng một hàm chiếu sau khi lọc | Không đổi hành vi công khai: verdict chỉ hiện khi `finished`, preview chỉ khi được phép |
| D6 | Chưa có workers/go-runner (đề xuất, chưa tạo trong cây); Algorithm/Pattern gọi go-judge từ Node | Go runner sở hữu sandbox và vòng đời job | Node không còn giữ socket sandbox; huỷ/lease do worker tier quyết định |

## 9. Đường không còn dùng và sai lệch so với mốc 01

### 9.1 Đường legacy (đã kiểm tra trên cây hiện tại)

| Mục | Trạng thái tại `e6e4d51` | Bằng chứng |
|---|---|---|
| `GameContext.releaseRun()` kiểu cũ (bỏ qua `refs`/`settled`) | **Đã biến mất**. Chỉ còn `releaseReservation()` và `repository.releaseRunHold()` có kiểm `holdsRef`/`closed` | grep `releaseRun[^H]` toàn repo: 0; `apps/api/src/contexts/game/service/game-context.ts:277-281` |
| `ContestCorePort` | **Khai báo chết**: chỉ tồn tại định nghĩa, không consumer nào import | `apps/api/src/platform/contracts/ports.ts:194`; grep toàn repo chỉ thấy thêm 2 tài liệu nhắc tên |
| `contexts/*/http.ts` facade 2 dòng | **Còn**, là re-export `@deprecated` sang controller | 9 tệp, mỗi tệp 2 dòng, ví dụ `apps/api/src/contexts/submission/http.ts` |
| `/runs` vs `/submissions/runs` | **Cả hai còn mount**, cùng nhánh; `/submissions/runs` không có caller web | `submission-controller.ts:33`; inventory 66 nhánh API |
| `/healthz`, `/readyz`, `/metrics` | Còn như `legacyAlias` của `/system/health`, `/system/ready`, `/system/metrics` | `system-controller.ts`; route catalog 12 alias |
| `apps/api/src/contexts/<x>/routes.ts` lẻ | Không còn tệp route rời trong context; catalog tập trung ở `apps/api/src/transport/routes` | danh sách thư mục context |

### 9.2 Sai lệch so với mốc 01 (`reports/baseline.md`)

| Chỉ số | Mốc 01 (`24f97bf`) | Hiện tại (`e6e4d51`) | Δ | Lệnh bằng chứng |
|---|---|---|---|---|
| Nhánh route API dưới `/codenavi/api/v1` | 54 handler method | **66** | +12 | `node -e "import('./tests/api/route-inventory.ts').then(m=>{const i=m.discoverRouteInventory();console.log(i.filter(r=>r.surface==='api').length)})"` |
| Nhánh route biên | 4 | **7** | +3 | cùng lệnh, `surface==='edge'` |
| Path OpenAPI | 54 (50 API + 4 biên) | **68** | +14 | `node -e "import('./apps/api/src/transport/openapi.ts').then(o=>console.log(Object.keys(o.buildOpenApiDocument().paths).length))"` |
| Operation OpenAPI | không đo ở mốc 01 | **72** | — | đếm method trên 68 path |
| Khai báo route catalog | chưa có catalog tập trung | **60 canonical + 12 legacyAlias** | — | `node -e "import('./apps/api/src/transport/routes/index.ts').then(r=>{let c=0,a=0;for(const g of r.API_ROUTE_CATALOG)for(const e of g.endpoints){c++;a+=e.legacyAlias?1:0}console.log(c,a)})"` |
| Tệp nguồn API do boundary quét | — | **249 tệp nguồn, 664 cạnh import nội bộ, 0 chu trình, 0 orphan** | — | `node infra/scripts/gates/boundaries.mjs` (exit 0) |

12 nhánh API tăng thêm gồm: 3 alias catalog (`/catalog/problems`, `/catalog/problems/{pid}`, `/catalog/problems/{pid}/bookmark`), `/auth/session`, 2 alias judging (`/judging/capabilities`, `/admin/judging/operations`), `/submissions/runs`, `/admin/audit/logs`, `/leaderboard/practice`, `/system/routes`, `/game/weekly`, và `/openapi.json` (mốc 01 xếp nó vào bảng route biên). 3 nhánh biên tăng thêm là alias `/system/health`, `/system/ready`, `/system/metrics`.

## 10. Phạm vi đã chạy và giới hạn

| Hạng mục | Trạng thái | Ghi chú |
|---|---|---|
| Trace Run/Submit/Read cho 4 trụ cột trên Node in-process | **PASS** (admission + đọc lại) | 12 tuyến đều trả 202/200 và tạo đúng `tasks`; xem `plans/261226-1624-codenavi-judge-roadmap/reports/phase-19-trace-redacted.json` |
| Verdict thật cho System Design | **PASS** | Executor thật trong tiến trình, AC với 3 sao trên bài `01-viral-blog-launch` |
| Verdict thật cho Algorithm / SQL / Design Pattern | **NOT_RUN** | Cần go-judge Linux / `sql-worker` / cổng local có chứng nhận; môi trường đo không có. Chỉ chứng minh admission + tạo đơn vị hàng đợi |
| Trình duyệt thật, gateway Caddy, Docker compose | **NOT_RUN** | Không chạy Caddy/Docker trên máy đo |
| Mongo thật | **NOT_RUN** | Dùng `MemoryStore`; test Mongo nằm ở bộ `.integration.ts` riêng |
| `requestId` tương quan từ trình duyệt | **FAIL (thiết kế)** | Client không gửi header; chủ sửa: Frontend (Web) |
| Kiểm tra tài liệu | **PASS** | `node infra/scripts/gates/check-doc-links.mjs docs/architecture-journey-flows.md docs/README.md` |
| Ranh giới phụ thuộc | **PASS** | `node infra/scripts/gates/boundaries.mjs`: 664 cạnh import / 249 tệp, 0 chu trình, 0 orphan, 24 collection đúng một chủ, 21 rule khớp ADR 0009 (exit 0) |
