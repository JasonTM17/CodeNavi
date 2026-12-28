# Module submission

Cổng nhận bài nộp có idempotency và hạn mức: tạo record/payload/operation/outbox trong một transaction, quản lý lifecycle và `generation` fence, cancel/rejudge, lịch sử công khai và xóa payload theo S5.

## Sở hữu dữ liệu

- Schema `submission` (migration `V0005`): `submission.records` (`fillfactor=80`), `record_payloads` (ghi một lần), `record_results` (công khai), `record_private_results` (khóa DB bằng `REVOKE` ở `V0013`), `record_histories` (`BIGINT IDENTITY`), `rejudge_batches`, `operations`, `outbox_events`.
- `eraseUserPayloads` đồng thời ghi `platform.erasure_tombstones` (bảng vận hành dùng chung schema `platform`).

## Hợp đồng & mã nguồn

- API: `SubmissionApi` (`api/SubmissionApi.kt`) cùng command/view; repository `PostgresSubmissionRepository` (`infrastructure/postgres/`) — admission khóa advisory theo người dùng, kiểm idempotency trước quota, chặn trần active user/domain; replay trả record hiện tại; rejudge xóa verdict/score/stars cũ.
- Service/Controller/DTO: `SubmissionService` (`service/`), `SubmissionController` (`controller/`), `SubmissionDtos.kt` (`dto/`).
- Route: `GET /codenavi/api/v1/submissions`, `GET .../submissions/{rid}`, `POST .../submissions` (`202`), `POST .../submissions/runs` (alias `/codenavi/api/v1/runs`, `202`), `POST .../submissions/{rid}/cancel`, `POST .../admin/submissions/{rid}/rejudge`.
- Lớp hiện có: `api/`, `service/`, `dto/`, `controller/`, `infrastructure/postgres/`.

## Phụ thuộc & biên

- Gradle: `platform`, `modules:catalog` (`implementation`, dùng `ProblemReadPort` trong service để kiểm đề/revision).
- Được `judging` gọi `finalizeRecord`/`cancelRecord`, `game` gọi qua `SubmissionApi`; đích ADR 0015 bổ sung các read port hẹp cho contest/game/leaderboard thay cho truy vấn chéo.

## Kiểm chứng

Chạy `.\gradlew.bat :modules:submission:test` từ thư mục apps/server; admission/idempotency/erasure/lease/HTTP kiểm ở `:app:integrationTest` (`SubmissionHttpIntegrationTest`, `Wave2AdmissionLeaseGameIntegrationTest`). Danh mục: [modules/README.md](../README.md) · Kiến trúc: [docs/backend/README.md](../../../../docs/backend/README.md).
