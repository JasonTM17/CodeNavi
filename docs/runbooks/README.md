# CodeNavi Operational Runbooks

Thư mục này tập trung các quy trình vận hành & ứng cứu sự cố (SSOT), tách khỏi tài liệu thiết kế và báo cáo kế hoạch lịch sử.

- **Kế hoạch triển khai đang hoạt động:** [`../../plans/261229-2204-codenavi-anti-overlap-ultra-master/plan.md`](../../plans/261229-2204-codenavi-anti-overlap-ultra-master/plan.md)
- **Tài liệu triển khai hiện hành:** [`../deployment.md`](../deployment.md) · [`../backup-restore.md`](../backup-restore.md)

## Danh mục Runbooks (hoàn thiện tại Phase 14)

| Runbook | Phạm vi | Trạng thái |
| --- | --- | --- |
| `deepseek-killswitch.md` | Tắt khẩn cấp `CODENAVI_TUTOR_LLM_ENABLED` / `tutor_runtime_flags` (`<60s` SLA) và fallback về gợi ý tĩnh | Planned (P14) |
| `pg17-backup-restore.md` | Sao lưu, khôi phục & kiểm chứng tính toàn vẹn PG17 (`V0001..V0019`) | Planned (P14) |
| `judge-worker-recovery.md` | Khởi động lại `go-runner` / `workers/sql`, thu hồi lease treo & kiểm slot | Planned (P14) |
| `incident-rollback.md` | Rollback phát hành v1.0 & đối soát cờ tính năng | Planned (P14) |
