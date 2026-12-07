# Kiến trúc mục tiêu microservices-ready

Mục tiêu không phải tách service ngay lập tức. Mục tiêu là giữ modular monolith an toàn hiện tại nhưng làm cho ownership, contracts và failure boundaries đủ rõ để tách dần mà không rewrite.

## 1. Nguyên tắc tách service

1. Một bounded context sở hữu writes của aggregate của nó.
2. Context khác chỉ đọc qua contract/read model hoặc narrow port, không import nội bộ.
3. Mọi side-effect phải idempotent hoặc có operation key/lease/fence.
4. API compatibility được giữ hoặc có migration version rõ ràng.
5. Không tách process khi consistency/fencing chưa được mô hình hóa.
6. MongoDB vẫn authoritative; MemoryStore chỉ là test/dev double.
7. Hidden judge data không đi qua public read model.

## 2. Service boundaries mục tiêu

| Service mục tiêu | Owns | External contracts | Tách khả thi khi |
|---|---|---|---|
| Identity Service | users, credential hashes, sessions, reset/verification tokens, roles | register/login/session/reset/user administration API; principal snapshots | session rotation/revocation đã durable; role migration test đủ |
| Problem Service | problem documents, visibility, catalog projection, bookmarks | problem catalog/detail/bookmark read/write | không còn direct collection access từ contest/authoring |
| Revision Service | immutable revision records, revision lookup, active publication pointer read model | revision metadata/digest queries, cursor pagination | publication invariants có integration tests Mongo |
| Authoring Service | drafts, validation certificates, import/export, publish/archive commands | authoring commands/events; executor evidence requirements | validation routing không phụ thuộc process-local capability map |
| Submission Service | admission operations, record projection, cancel/rejudge intent, learner history/progress | submit/run/record/history/cancel/rejudge API; operation keys | queue protocol versioned và consumer ownership rõ |
| Judge Orchestrator | tasks, leases, generation/attempt/sequence fences, retries, worker recovery | execution jobs, finalization commands, worker heartbeats | shared capability registry + durable worker identity/cleanup evidence |
| Contest Service | contests, registrations, clarifications, lifecycle | contest APIs/events, replayable scoring input | scoreboard projection độc lập khỏi process web |
| Leaderboard Service | practice leaderboard projection/rating nếu có | read-only projections | event/projection rebuild tested |
| Audit Service | append-only audit events | audit command bus/event sink, query API | audit schema và retention policy chuẩn hóa |

## 3. Shared kernel tối thiểu

Chỉ giữ trong shared kernel:

- `packages/contracts`: contract versions, canonical JSON, digest, verdicts, execution modes, DTO sanitizers.
- Error envelope và request ID conventions.
- Time/ID primitives nếu cần.
- Database inventory/schema migration contracts.

Không đưa business rules của Problem/Submission/Contest vào shared kernel.

## 4. Event/integration target

Giai đoạn đầu vẫn dùng Mongo collections làm integration tables. Khi tách process:

1. Submission accepted → operation reservation/record event.
2. Judge claimed/finished/canceled/failed → orchestrator state events.
3. Submission finalized → projection rebuild trigger cho progress/leaderboard/contest.
4. Revision published/archived → problem catalog và submission admission invalidate/fence.
5. User suspended/role changed → session revocation or principal refresh event.
6. Audit service consume tất cả security/operations events.

Mọi event phải có `eventId`, `aggregateId`, `domainId`, `occurredAt`, `producer`, `contractVersion`; consumers idempotent bằng processed-event keys.

## 5. Distributed judge target

Contract job cần đầy đủ:

- `contractVersion`
- `submissionId/recordId`, `problemId`, `revisionId`, `revisionDigest`
- `runtimeId`, `runtimeVersion`, `runtimeImageDigest`
- `executionMode`, `purpose`, `attemptId`, `generation`
- `leaseToken` không được trả public; durable record chỉ lưu verifier/hash
- `sequence`, `resourceLimits`, `executionStatus`, `verdict`, `metrics`, `cleanupStatus`

State machine mục tiêu:

`queued → claimed → preparing → compiling → running → judging → finished`

Nhánh vận hành:

- `canceling → canceled`
- `failed`
- `cleanup_pending` cho physical cleanup chưa xác nhận

Nguyên tắc:

- Verdict học viên (AC/WA/CE/RE/TLE/MLE/OLE) khác execution failure hạ tầng (SE/failed/cleanup uncertainty).
- Worker mất kết nối không được suy ra guest process đã dừng.
- Rejudge snapshot generation cũ và không phá hủy lịch sử.
- Contest score rebuild được từ authoritative submission records.

## 6. Security target

- OIDC/OAuth optional nhưng password auth vẫn reviewed.
- Email verification qua provider interface có retry/outbox.
- Rate limiting distributed nếu nhiều replica.
- Session cookie Secure mặc định production; HTTP loopback chỉ là private install mode có cảnh báo.
- Secrets qua secret manager/files mounted mode 0600; không đặt trong image/repo/log.
- Hidden testcase storage tách public content và có provenance/audit.
- Sandbox isolation không degrade để demo.

## 7. Thứ tự migration đề xuất

1. Hoàn tất documentation và characterization tests hiện có.
2. Chuẩn hóa execution state machine và durable cleanup reconciliation.
3. Tách capability registry khỏi memory process (Mongo heartbeat trước; Redis/service registry nếu benchmark cần).
4. Thêm projection rebuilders cho leaderboard/contest/progress.
5. Thêm audit query/admin observability.
6. Tách Judge Orchestrator process đầu tiên vì boundary rõ nhất.
7. Tách Identity sau khi account/session migration tests đủ.
8. Tách read-heavy Leaderboard/Problem sau cùng.

Không tách Authoring/Revision trước khi validation routing độc lập với process-local executors.

## 8. Deployment target

- `web` stateless replicas sau khi session/store/rate limit/capability distributed.
- `judge-orchestrator` replicas với partitioning/lease ownership.
- Executor pools riêng theo runtime/security class.
- Mongo replica set + backup/restore drill.
- Observability: structured logs, request IDs, metrics queue age/lease expiry/retry/cleanup uncertainty, traces nếu cần.
- Gateway TLS termination và secure cookies bắt buộc ở public ingress.
