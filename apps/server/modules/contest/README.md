# Module contest

Quản lý contest, đăng ký thí sinh, clarification/answer, scoreboard/export và policy thuần cho các pha cửa sổ thi theo khoảng nửa mở `[startAt, freezeAt, endAt)`.

## Sở hữu dữ liệu

- Schema `contest` (migration `V0008`): `contest.contests`, `contest.registrations`, `contest.clarifications`; khóa ngoại nội schema (`registrations.contest_id`, `clarifications.contest_id → contests.id`).

## Hợp đồng & mã nguồn

- API: `ContestApi` (`api/ContestApi.kt`); domain `ContestWindowPolicy` (`domain/`) trả `ContestPhase` (`SCHEDULED`, `RUNNING`, `FROZEN`, `ENDED`); repository `PostgresContestRepository` (`infrastructure/postgres/`).
- Service/Controller/DTO: `ContestService` (`service/`), `ContestController` (`controller/`), `ContestDtos.kt` (`dto/`).
- Route: `GET/POST /codenavi/api/v1/contests`, `GET .../{cid}`, `POST .../{cid}/register`, `POST .../{cid}/archive`, `GET .../{cid}/scoreboard` (alias `/scoreboard/export`), `GET/POST .../{cid}/clarifications`, `POST .../{cid}/clarifications/{clarId}/answer`.
- Lớp hiện có: `api/`, `domain/`, `service/`, `dto/`, `controller/`, `infrastructure/postgres/`; test domain `ContestWindowPolicyTest.kt`, `ContestPreflightPolicyTest.kt`.

## Phụ thuộc & biên

- Gradle: `platform`, `modules:audit`, `modules:leaderboard` (mức `implementation`, gọi port của hai module cho audit/scoreboard). Bảng standings thuộc schema `leaderboard` do module `leaderboard` sở hữu.

## Kiểm chứng

Chạy `.\gradlew.bat :modules:contest:test` từ thư mục apps/server; ràng buộc cửa sổ/CHECK và HTTP kiểm thêm ở `:app:integrationTest` (`AuthoringContestAuditHttpIntegrationTest`, `Wave3ContestLearningMigrationResilienceIntegrationTest`). Danh mục: [modules/README.md](../README.md) · Kiến trúc: [docs/backend/README.md](../../../../docs/backend/README.md).
