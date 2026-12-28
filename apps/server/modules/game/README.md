# Module game

Quản lý lớp campaign: map/profile/weekly, giữ chỗ lượt chạy theo ngày (timezone Việt Nam), commit/sweep run hold, mở khóa hint theo bậc và dựng lại tiến độ (sao/level đã qua) từ lịch sử submission.

## Sở hữu dữ liệu

- Schema `game` (migration `V0007`): `game.runs`, `game.hint_unlocks`; khóa chính tự nhiên theo domain/người dùng/ngày/level.

## Hợp đồng & mã nguồn

- API: `GameApi` (`api/GameApi.kt`); domain `CampaignManifest`, `CampaignProgression` (`domain/`); repository `PostgresGameRepository` (`infrastructure/postgres/`), dùng advisory lock transaction-scoped cho hạn mức ngày và `VietnamTime.isoWeekWindowOf`.
- Service/Controller/DTO: `GameService`, `CampaignManifestProvider` (`service/`), `GameController` (`controller/`), `GameDtos.kt` (`dto/`).
- Route prefix `/codenavi/api/v1/game`: `GET /profile`, `GET /map`, `GET /weekly`, `POST /runs` (`202`), `POST /hints`.
- Lớp hiện có: `api/`, `domain/`, `service/`, `dto/`, `controller/`, `infrastructure/postgres/`.

## Phụ thuộc & biên

- Gradle: `platform`, `modules:catalog` (`ProblemReadPort`), `modules:submission` (`SubmissionApi`).
- Nợ ranh giới đã biết: repository hiện truy vấn trực tiếp `submission.records`, `identity.users`, `leaderboard.user_profiles` cho projection; đích ADR 0015 là đọc qua read port hẹp của module sở hữu.

## Kiểm chứng

Chạy `.\gradlew.bat :modules:game:test` từ thư mục apps/server; các bất biến quota/lease/hint kiểm ở `:app:integrationTest`. Danh mục: [modules/README.md](../README.md) · Kiến trúc: [docs/backend/README.md](../../../../docs/backend/README.md).
