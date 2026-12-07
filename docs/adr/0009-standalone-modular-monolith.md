# ADR 0009 Standalone modular monolith thay thế tích hợp Hydro

Trạng thái: chấp thuận.

## Bối cảnh

Các ADR 0001–0008 được viết cho kiến trúc cũ trong đó CodeNavi là tập addon/plugin chạy trong Hydro. Source hiện tại không còn tổ chức như vậy: repository là standalone monorepo với backend/frontend riêng, MongoDB authoritative store, SQL worker riêng và các bounded contexts trong `backend/src/modules`.

Việc giữ tài liệu Hydro như mô tả hiện hành gây sai lệch vận hành: identity, session, routes, collections, deployment và plugin lifecycle không còn giống tài liệu cũ.

## Quyết định

1. Kiến trúc canonical hiện hành là **standalone modular monolith**, tài liệu tại `docs/architecture-current.md` và `docs/architecture.md`.
2. Kiến trúc microservices-ready mục tiêu là `docs/architecture-target.md`.
3. ADR 0001–0008 được xem là tài liệu lịch sử/thiết kế nguồn cho các invariant cũ, không phải source of truth cho topology hiện tại. Mọi chi tiết xung đột với source hiện tại đều vô hiệu.
4. Không rewrite framework/frontend; phát triển bằng bounded-context extraction và characterization tests.
5. Không tách microservice process cho tới khi capability registry, distributed rate limiting, cleanup reconciliation và migration/event contracts hoàn tất.

## Hệ quả

- Identity/session/permissions do CodeNavi backend sở hữu, không phải Hydro.
- `records`, `tasks`, `problems` là collections của CodeNavi standalone, không phải native Hydro model adapters.
- Deployment dùng `infra/docker` hiện tại, không dùng scripts/cấu hình Hydro cũ.
- Các invariant judge/revision/privacy từ ADR cũ vẫn được giữ khi source/test hiện tại chứng minh chúng.
