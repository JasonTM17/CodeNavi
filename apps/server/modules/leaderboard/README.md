# Module leaderboard

Lưu và truy vấn projection bảng xếp hạng contest theo phạm vi nhìn (`public_frozen`, `staff_live`) cùng practice leaderboard; sắp hạng xác định theo điểm, số bài giải, penalty và thời điểm AC.

## Sở hữu dữ liệu

- Schema `leaderboard` (migration `V0008`): `leaderboard.user_profiles`, `leaderboard.contest_standings`; chỉ số phục vụ truy vấn hạng.
- Repository hiện dùng cả `contest_standings` và `user_profiles`.

## Hợp đồng & mã nguồn

- API: `LeaderboardApi` (`api/LeaderboardApi.kt`); domain `PracticeLeaderboard` (`domain/`); repository `PostgresLeaderboardRepository` (`infrastructure/postgres/`) — upsert idempotent theo `(domain_id, contest_id, view_scope, uid)`.
- Service/Controller/DTO: `LeaderboardService` (`service/`), `LeaderboardController` (`controller/`), `LeaderboardDtos.kt` (`dto/`) — `GET /codenavi/api/v1/leaderboard` (alias `/codenavi/api/v1/leaderboard/practice`).
- Lớp hiện có: `api/`, `domain/`, `service/`, `dto/`, `controller/`, `infrastructure/postgres/`.

## Phụ thuộc & biên

- Gradle: `platform`; không khai báo phụ thuộc project module khác.
- Nợ ranh giới đã biết: repository truy vấn trực tiếp `catalog.problems`, `identity.users`, `submission.records` và `leaderboard.user_profiles` để dựng practice board; đích ADR 0015 là đọc qua read port hẹp của module sở hữu.

## Kiểm chứng

Chạy `.\gradlew.bat :modules:leaderboard:test` từ thư mục apps/server; cô lập standings giữa các `view_scope` và tính hạng kiểm ở `:app:integrationTest`. Danh mục: [modules/README.md](../README.md) · Kiến trúc: [docs/backend/README.md](../../../../docs/backend/README.md).
