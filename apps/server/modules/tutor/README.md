# Module tutor

Hạ tầng truy hồi từ vựng tiếng Việt và điều phối gia sư AI theo chính sách chủ sở hữu **`6=A+DeepSeek`** (mặc định **TẮT** — fail-closed về static approved hints, khớp `infra/release/v1-readiness-manifest.json`): snapshot chỉ mục, chunk có `tsvector`/`pg_trgm`/`exact_tokens`, tombstone thu hồi fail-closed, sổ ngân sách/chi phí nguyên tử (`reserve`/`settle`/`release`), 3 cổng an toàn (Gate 1/2/3), kill-switch runtime (`<= 15s` cache TTL) và capability/search/ask nội bộ.

## Trạng thái mặc định (`6=A+DeepSeek`)

- Env flag mặc định **TẮT**: `CODENAVI_TUTOR_LLM_ENABLED=false` (`codenavi.tutor.deepseek.enabled=false`).
- DB runtime kill-switch mặc định **TẮT**: `tutor.runtime_flags.enabled = FALSE` (đọc fail-closed; thiếu dòng hoặc lỗi DB trả về `false`).
- Khi env flag tắt, kill-switch tắt, thiếu `DEEPSEEK_API_KEY`, vượt ngân sách ngày, hoặc Gate 1/2/3 từ chối đầu ra, hệ thống luôn fail-closed về static approved hints (`mode = "static_fallback"`, `modelCalls = 0` khi chưa gọi LLM).
- Khi được bật trên staging: Gate 1 (PDP 6 chiều, khóa contest đang chạy, chặn prompt injection, ẩn PII/secret), Gate 2 (`tools: []`, `stream: false`, citation bắt buộc), Gate 3 (xác minh citation thực + chống spoiler).

## Sở hữu dữ liệu

- Schema `tutor` (migration `V0011`, `V0017`, `V0019`): `tutor.index_snapshots`, `tutor.chunks`, `tutor.tombstones`, `tutor.daily_budgets`, `tutor.usage_ledger`, `tutor.learner_context_records`, `tutor.erasure_runs`, `tutor.runtime_flags`; khóa ngoại nội schema (`chunks.snapshot_id → index_snapshots.snapshot_id`).

## Hợp đồng & mã nguồn

- API: `TutorApi`, `TutorLlmPort`, `TutorPolicyContextProvider`, `TutorErasureTombstonePort` (`api/`); domain `TutorSearchPolicy`, `TutorContextPolicy`, `TutorSafetyGates` (`domain/`); repository `PostgresTutorRepository` (`infrastructure/postgres/`) — lọc snapshot `active`, loại chunk có tombstone, so khớp dấu/không dấu bằng `platform.immutable_unaccent` và token chính xác; reserve/settle/release budget giao dịch nguyên tử; quản lý `learner_context_records`, `erasure_runs` (`V0017`), và `runtime_flags` (`V0019`).
- Infrastructure DeepSeek: `DeepSeekClient`, `DeepSeekProperties`, `TutorKillSwitchCache` (`infrastructure/deepseek/`) — luôn gửi `tools: []`, `stream: false`, cache kill-switch `<= 15s`, ẩn secret trong `toString()`.
- Service/Controller/DTO: `TutorService` (`service/`), `TutorController` (`controller/`), `TutorDtos.kt` (`dto/`) — `GET /codenavi/api/v1/tutor/capabilities`, `POST /ask`, `POST /search` (chặn khi có contest đang chạy), `POST /policy/evaluate` (PDP 6 chiều), `GET /privacy/consent` (đọc lại trạng thái consent + `policyVersion`, `updatedAt`, `erasureInProgress`), `POST /privacy/consent`, `POST /privacy/erase` (xóa mức trường + ghi `platform.erasure_tombstones` & `tutor.erasure_runs`).
- Lớp hiện có: `api/`, `domain/`, `service/`, `dto/`, `controller/`, `infrastructure/postgres/`, `infrastructure/deepseek/`.

## Phụ thuộc & biên

- Gradle: `platform`; không phụ thuộc module nghiệp vụ nào.
- Không gọi nhà cung cấp LLM ngoài khi `CODENAVI_TUTOR_LLM_ENABLED=false` hoặc `tutor.runtime_flags.enabled = FALSE` (mặc định fail-closed về static approved hints).

## Kiểm chứng

Chạy `.\gradlew.bat :modules:tutor:test` từ thư mục `apps/server`; RAG lexical, tombstone, budget, policy PDP, consent readback, erasure và `pg_restore` `search_path=''` kiểm ở `:app:integrationTest`. Danh mục: [modules/README.md](../README.md) · Kiến trúc: [docs/backend/README.md](../../../../docs/backend/README.md) · Manifest: [v1-readiness-manifest.json](../../../../infra/release/v1-readiness-manifest.json).
