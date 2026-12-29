# Module authoring

Quản lý vòng đời revision nội dung bài thi: tạo draft/import, xem/validate/publish có kiểm soát `control_epoch`, archive/restore và phát audit khi publish.

## Sở hữu dữ liệu

- Schema `authoring` (migration `V0004`): `authoring.revisions`, `authoring.publications`; khóa ngoại nội schema (`publications.active_revision_id → revisions.id`). Không ghi schema khác ngoài audit qua port.

## Hợp đồng & mã nguồn

- API: `AuthoringApi` trong `api/AuthoringApi.kt`; repository `PostgresAuthoringRepository` (`infrastructure/postgres/`) — publish dùng `FOR UPDATE NOWAIT` trên `publications` (`PUBLICATION_BUSY`) và kiểm `expectedEpoch` (`PUBLICATION_EPOCH_CONFLICT`); service/controller gọi thêm `AuditPort` cho vòng đời revision.
- Service/Controller/DTO: `AuthoringService` (`service/`), `AuthoringController` (`controller/`), `AuthoringDtos.kt` (`dto/`).
- Route: `/codenavi/api/v1/authoring/problems` (`POST` tạo bài; `GET/POST .../{pid}/revisions`; `POST .../{pid}/import`) và `.../{pid}/revisions/{rid}` (`GET`, `reviewer`, `preview`, `export`, `validate`, `review`, `publish`, `archive`, `restore`). `GET .../reviewer` trả `ReviewerRevisionResponse` (lược manifest/field ẩn); `POST .../review` thực thi separation of duties (`reviewer`/`admin`/`staff`, chặn self-review bằng `403 SELF_REVIEW_FORBIDDEN`, ghi audit `revision.approve` / `revision.review_reject`).
- Lớp hiện có: `api/`, `service/`, `dto/`, `controller/`, `infrastructure/postgres/`.

## Phụ thuộc & biên

- Gradle: `platform`, `modules:audit` (`api(project(":modules:audit"))`); ghi audit qua `AuditPort.append` trong transaction publish (`problem.publish`).
- `app` seed nội dung từ Git qua `AuthoringApi`; HTTP đi qua `AuthoringService` với phân quyền author/staff.

## Kiểm chứng

Chạy `.\gradlew.bat :modules:authoring:test` từ thư mục apps/server; luồng HTTP/seed kiểm ở `:app:integrationTest` (`AuthoringContestAuditHttpIntegrationTest`, `ContentSeedAndExplainIntegrationTest`). Danh mục: [modules/README.md](../README.md) · Kiến trúc: [docs/backend/README.md](../../../../docs/backend/README.md).
