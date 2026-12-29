# Module tutor

Hạ tầng truy hồi từ vựng tiếng Việt cho AI Tutor (mặc định tắt theo ADR 0018): snapshot chỉ mục, chunk có `tsvector`/`pg_trgm`/`exact_tokens`, tombstone thu hồi fail-closed, sổ ngân sách/chi phí nguyên tử và capability/search nội bộ.

## Sở hữu dữ liệu

- Schema `tutor` (migration `V0011`, `V0017`): `tutor.index_snapshots`, `tutor.chunks`, `tutor.tombstones`, `tutor.daily_budgets`, `tutor.usage_ledger`, `tutor.learner_context_records`, `tutor.erasure_runs`; khóa ngoại nội schema (`chunks.snapshot_id → index_snapshots.snapshot_id`).

## Hợp đồng & mã nguồn

- API: `TutorApi`, `TutorPolicyContextProvider`, `TutorErasureTombstonePort` (`api/`); domain `TutorSearchPolicy`, `TutorContextPolicy` (`domain/`); repository `PostgresTutorRepository` (`infrastructure/postgres/`) — lọc snapshot `active`, loại chunk có tombstone, so khớp dấu/không dấu bằng `platform.immutable_unaccent` và token chính xác; reserve budget dùng giao dịch tuần tự; quản lý `learner_context_records` và `erasure_runs` (`V0017`).
- Service/Controller/DTO: `TutorService` (`service/`), `TutorController` (`controller/`), `TutorDtos.kt` (`dto/`) — `GET /codenavi/api/v1/tutor/capabilities`, `POST /search` (chặn khi có contest đang chạy), `POST /policy/evaluate` (PDP 6 chiều, khóa `llmDispatchAllowed=false` theo sign-off `6=B`), `POST /privacy/consent`, `POST /privacy/erase` (xóa mức trường + ghi `platform.erasure_tombstones` & `tutor.erasure_runs`).
- Lớp hiện có: `api/`, `domain/`, `service/`, `dto/`, `controller/`, `infrastructure/postgres/`.

## Phụ thuộc & biên

- Gradle: `platform`; không phụ thuộc module nghiệp vụ nào.
- Chỉ cung cấp capability/lexical search nền qua `TutorApi`/HTTP nội bộ; không gọi nhà cung cấp model ngoài khi AI chưa được bật theo ADR 0018.

## Kiểm chứng

Chạy `.\gradlew.bat :modules:tutor:test` từ thư mục apps/server; RAG lexical, tombstone, budget và `pg_restore` `search_path=''` kiểm ở `:app:integrationTest`. Danh mục: [modules/README.md](../README.md) · Kiến trúc: [docs/backend/README.md](../../../../docs/backend/README.md).
