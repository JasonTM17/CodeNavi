# Module catalog

Phục vụ catalog bài tập công khai: danh sách keyset pagination, chi tiết bài (cache theo `domainId|visibilityScope|docId`), bookmark theo người dùng và upsert dữ liệu seed.

## Sở hữu dữ liệu

- Schema `catalog` (migration `V0003`): `catalog.problems`, `catalog.bookmarks`; khóa ngoại/khóa chính nội schema.

## Hợp đồng & mã nguồn

- API: `ProblemReadPort` trong `api/ProblemReadPort.kt`; repository `PostgresCatalogRepository` trong `infrastructure/postgres/`.
- Service/Controller: `CatalogService` (`service/CatalogService.kt`) và `CatalogController` (`controller/CatalogController.kt`) — `GET /codenavi/api/v1/catalog/problems` (alias `/codenavi/api/v1/problems`), `GET .../problems/{problemId}`, `POST .../problems/{problemId}/bookmark`.
- Lớp hiện có: `api/`, `service/`, `dto/` (`SetBookmarkRequest`), `controller/`, `infrastructure/postgres/`.

## Phụ thuộc & biên

- Gradle: `platform`; dùng `Principal`/`UnauthorizedError`/`NotFoundError` và Spring WebMVC.
- `game` và `submission` đọc qua `ProblemReadPort`; `app` seed qua `ProblemReadPort.upsertFromSeed`; controller lấy principal do `SessionAndCsrfFilter` gắn vào request attribute. Không phụ thuộc module nghiệp vụ nào khác.

## Kiểm chứng

Chạy `.\gradlew.bat :modules:catalog:test` từ thư mục apps/server; hợp đồng HTTP kiểm ở `:contract-tests:test` (`HttpContractTest`) và tích hợp ở `:app:integrationTest` (`CatalogIdentityContractIntegrationTest`). Danh mục: [modules/README.md](../README.md) · Kiến trúc: [docs/backend/README.md](../../../../docs/backend/README.md).
