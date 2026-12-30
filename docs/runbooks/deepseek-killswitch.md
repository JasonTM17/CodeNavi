# Runbook: DeepSeek Tutor Kill-Switch (`<60s` SLA)

## Mục đích
Tắt khẩn cấp mọi lời gọi ra DeepSeek API (`api.deepseek.com`) trong vòng **dưới 60 giây** (cache TTL `<= 15s`) và chuyển toàn bộ `POST /codenavi/api/v1/tutor/ask` về gợi ý Socratic tĩnh an toàn (`mode: static_fallback`, `modelCalls: 0`).

## Quy trình tắt khẩn cấp (< 15 giây, không cần restart)
1. Kết nối tới PostgreSQL 17 primary và chạy:
   ```sql
   UPDATE tutor.runtime_flags
   SET enabled = FALSE,
       reason = 'incident-killswitch:<ticket-id>',
       updated_by = '<operator>',
       updated_at = NOW()
   WHERE flag_key = 'tutor_llm_enabled';
   ```
2. Xác nhận giá trị cờ:
   ```sql
   SELECT flag_key, enabled, reason, updated_by, updated_at
   FROM tutor.runtime_flags
   WHERE flag_key = 'tutor_llm_enabled';
   ```
3. Kiểm chứng API (trong vòng 15–20 giây sau khi cập nhật):
   - `GET /codenavi/api/v1/tutor/capabilities` trả `llmDispatchAllowed: false`, `productionStaticHintsOnly: true`.
   - `POST /codenavi/api/v1/tutor/ask` trả `mode: "static_fallback"`, `modelCalls: 0`.

## Tắt cứng tầng cấu hình (nếu DB gặp sự cố)
Đặt `CODENAVI_TUTOR_LLM_ENABLED=false` trên môi trường triển khai và khởi động lại `codenavi-server`. (Lưu ý: mặc định trong `application.yml` luôn là `false`.)

## Đối soát chi phí & mở lại
1. Kiểm tra bản ghi treo trong `tutor.usage_ledger WHERE status = 'unknown_pending_reconcile'`.
2. Đảm bảo `DEEPSEEK_API_KEY` chưa từng xuất hiện trong log.
3. Chỉ bật lại `tutor_llm_enabled = TRUE` sau khi xác nhận nguyên nhân gốc đã được khắc phục và có phê duyệt từ chủ dự án.
