# Module audit

Nhật ký kiểm toán append-only có hash-chain theo domain, chống sửa/xóa bằng SHA-256 và phân quyền DB. Mọi module khác chỉ ghi qua `AuditPort`; đọc chỉ mở cho role `admin`.

## Sở hữu dữ liệu

- Schema `audit` (migration `V0009`): `audit.events` (partition tháng, kèm `events_default`); khóa ngoại chỉ nội schema.
- `V0013` thu hồi `UPDATE, DELETE, TRUNCATE` trên `audit.events` với `PUBLIC` và `role_audit_rw`; chỉ cấp `INSERT, SELECT`.

## Hợp đồng & mã nguồn

- API: `AuditPort` trong `api/AuditPort.kt`; domain thuần `AuditHashChain`; repository `PostgresAuditRepository` trong `infrastructure/postgres/` (advisory lock theo domain để nối chuỗi an toàn PgBouncer `transaction` pool).
- Service/Controller/DTO: `AuditService` (`service/`), `AuditController` (`controller/`), `AuditDtos.kt` (`dto/`) — `GET /codenavi/api/v1/admin/audit` (alias `/codenavi/api/v1/admin/audit/logs`), response lược bỏ metadata thô để tránh rò rỉ dữ liệu riêng tư.
- Lớp hiện có: `api/`, `domain/`, `service/`, `dto/`, `controller/`, `infrastructure/postgres/`; unit test `src/test/kotlin/vn/codenavi/audit/domain/AuditHashChainTest.kt`.

## Phụ thuộc & biên

- Gradle: `platform` (và Spring WebMVC cho controller). Được `authoring` gọi qua `AuditPort`; không module nào khác đọc/ghi trực tiếp `audit.events`.

## Kiểm chứng

Chạy `.\gradlew.bat :modules:audit:test` từ thư mục apps/server; lệnh chung ở [apps/server/README.md](../../README.md). Danh mục: [modules/README.md](../README.md) · Kiến trúc: [docs/backend/README.md](../../../../docs/backend/README.md).
