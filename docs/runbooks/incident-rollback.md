# Runbook: Incident Rollback (`v1.0.0-web-rag-freeze`)

## Mục đích
Quy trình quay lui nhanh khi phát hiện lỗi nghiêm trọng sau phát hành v1.0 mà không làm hỏng dữ liệu hoặc vi phạm tính tương thích ngược của Flyway.

## Thứ tự xử lý ưu tiên
1. **Chặn thiệt hại AI Tutor (nếu liên quan):** thực hiện [`deepseek-killswitch.md`](./deepseek-killswitch.md) (`<60s` SLA).
2. **Đóng băng ghi / bảo vệ hàng đợi chấm:** tắt worker hoặc `CODENAVI_REQUEUE_SCHEDULER_ENABLED=false` để tránh nhân đôi kết quả.
3. **Quay lui ứng dụng:**
   - Triển khai lại tag image/commit ổn định trước đó (`apps/server`, `apps/web`, `workers/*`).
   - **Không** chạy rollback phá hủy schema Flyway (`V0001..V0019` đều là expand-only / additive nên bản ứng dụng cũ vẫn chạy an toàn trên schema mới).
4. **Kiểm tra sau quay lui:**
   - `GET /actuator/health` trả `UP`.
   - `GET /codenavi/api/v1/capabilities` và `GET /codenavi/api/v1/tutor/capabilities` phản hồi `200 OK`.
   - Kiểm tra `tutor.runtime_flags` (`tutor_llm_enabled = FALSE`).
5. **Báo cáo sự cố:** ghi nhận timeline, nguyên nhân gốc, số lượng job/ledger bị ảnh hưởng (tuyệt đối không đính kèm secret hoặc nội dung `.env`).
