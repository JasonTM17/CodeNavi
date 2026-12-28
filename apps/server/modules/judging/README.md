# Module judging

Hàng đợi chấm bài bền vững trên PostgreSQL với lease đơn chủ: claim `FOR UPDATE SKIP LOCKED`, renew/reclaim lease, heartbeat năng lực worker, finalize kết quả có fencing theo `attempt` + `lease_hash` và tra cứu capability/operations cho vận hành.

## Sở hữu dữ liệu

- Schema `judging` (migration `V0006`): `judging.tasks`, `judging.task_attempts`, `judging.executor_capabilities`; khóa ngoại nội schema (`task_attempts.task_id → tasks.id`).
- `judging.tasks` là nguồn duy nhất của lease (`lease_owner`, `lease_hash`, `lease_until`, `attempt`, `status` ∈ `pending|leased|completed|cancelled|dead_letter`); `task_attempts` append-only.

## Hợp đồng & mã nguồn

- API: `JudgingApi` (`api/JudgingApi.kt`); domain `CapabilityProjection` (`domain/`); repository `PostgresJudgingRepository` (`infrastructure/postgres/`).
- Service/Controller/DTO: `JudgingService` (`service/`), `JudgingController` (`controller/`), `JudgingDtos.kt` (`dto/`) — `GET /codenavi/api/v1/judging/capabilities` (alias `/codenavi/api/v1/capabilities`), `GET /codenavi/api/v1/admin/judging/operations` (alias `/codenavi/api/v1/admin/operations`).
- HTTP worker bridge nằm ở `app`: `InternalJudgingWorkerController` phơi `POST /internal/judging/{heartbeat,claim,renew,result}` với header `X-CodeNavi-Worker-Token`.
- Lớp hiện có: `api/`, `domain/`, `service/`, `dto/`, `controller/`, `infrastructure/postgres/`.

## Phụ thuộc & biên

- Gradle: `platform`, `modules:submission` (`SubmissionApi`); finalize khóa task, gọi `SubmissionApi.finalizeRecord` (fence theo `generation`) rồi chuyển task sang `completed`/`cancelled`; cancel gọi `SubmissionApi.cancelRecord`.
- Nợ ranh giới đã biết: repository đọc trực tiếp `submission.records` cho operations listing; đích ADR 0015 là read port hẹp trong `submission.api`.

## Kiểm chứng

Chạy `.\gradlew.bat :modules:judging:test` từ thư mục apps/server; lease/skip-locked/worker bridge kiểm ở `:app:integrationTest` (`OjCoreInvariantsIntegrationTest`, `WorkerHttpBridgeIntegrationTest`, `Wave2AdmissionLeaseGameIntegrationTest`). Danh mục: [modules/README.md](../README.md) · Kiến trúc: [docs/backend/README.md](../../../../docs/backend/README.md).
