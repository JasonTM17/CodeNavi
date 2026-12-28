# Module identity

Quản lý người dùng, đăng ký/đăng nhập, session (cookie web hoặc Bearer cho app), trạng thái OIDC và thu hồi session; cung cấp principal đã xác thực cho toàn bộ request.

## Sở hữu dữ liệu

- Schema `identity` (migration `V0002`): `identity.users`, `identity.uid_counters`, `identity.sessions`, `identity.password_resets`, `identity.email_tokens`, `identity.external_identities`, `identity.oidc_states`; khóa ngoại nội schema (`user_id → users.id`).
- Repository hiện dùng `users`, `uid_counters`, `sessions`, `oidc_states`; ba bảng `password_resets`, `email_tokens`, `external_identities` có trong migration nhưng chưa có luồng đọc/ghi tại thời điểm biên soạn.

## Hợp đồng & mã nguồn

- API: `IdentityApi` (`api/IdentityApi.kt`); repository `PostgresIdentityRepository` (`infrastructure/postgres/`) — băm HMAC session/OIDC state, cấp `uid` nguyên tử qua `uid_counters`.
- Service/Controller/DTO: `AuthService` (`service/`), `AuthController` (`controller/`), `AuthDtos.kt` (`dto/`).
- Route: `GET /codenavi/api/v1/auth/session` (alias `/codenavi/api/v1/session`), `POST /codenavi/api/v1/auth/register`, `POST /codenavi/api/v1/auth/login`, `POST /codenavi/api/v1/auth/logout`.
- Lớp hiện có: `api/`, `service/`, `dto/`, `controller/`, `infrastructure/postgres/`.

## Phụ thuộc & biên

- Gradle: `platform` (`Principal`, `CryptoDigest`, `DomainError`); không phụ thuộc module khác.
- `SecurityConfig` trong `app` gọi `IdentityApi.findValidBearerPrincipal` (audience `codenavi-api`) và `findValidSessionPrincipal` (cookie `codenavi_sid`) để gắn `codenavi.principal`.

## Kiểm chứng

Chạy `.\gradlew.bat :modules:identity:test` từ thư mục apps/server; luồng cookie/CSRF, Bearer, register/login và thu hồi session kiểm ở `:contract-tests:test` và `:app:integrationTest`. Danh mục: [modules/README.md](../README.md) · Kiến trúc: [docs/backend/README.md](../../../../docs/backend/README.md).
