# CodeNavi Plans & Historical Archive Index

Tài liệu này giúp định vị duy nhất kế hoạch đang hoạt động sau khi gom gọn **`37` thư mục kế hoạch lịch sử** vào `plans/archive/` (`OVL-15`; ba kế hoạch `261229-2128`, `261229-2147`, `261229-2204` được lưu trữ sau khi `261229-2204` hoàn tất qua PR #32 `8ed9fa0fb` và PR #33 `3891d061a`).

## Kế hoạch Duy nhất Đang Hoạt động (Active Plan)

- **`plans/261230-0832-codenavi-v1-post-freeze-ultra/plan.md`** — *CodeNavi v1 Post-Freeze Ultra Plan (`6` phase, `status: in-progress`, `blockedBy: []`)*
  - Sổ thực thi: `plans/261230-0832-codenavi-v1-post-freeze-ultra/reports/execution-ledger.md`
  - Phạm vi: xác minh baseline freeze, canary DeepSeek `RAG-08`, cgroups v2 & PG17 failover, SMTP relay & CI từ xa, parity Android (`SpringCompatCodec`), bản nháp offline/Tutor UX/APK release. Các hạng mục `RAG-08`, `CGROUPS-V2`, `PG17-FAILOVER`, `SMTP-RELAY` giữ `BLOCKED_EXTERNAL`; `ANDROID-PARITY` giữ `NOT_RUN` (xem `infra/release/v1-readiness-manifest.json`).

## Lưu trữ Lịch sử (`plans/archive/` — `37` thư mục)

Các kế hoạch từ `20261207-codenavi-master` đến `261229-2204-codenavi-anti-overlap-ultra-master` được giữ nguyên vẹn trong `plans/archive/` (không xóa bằng chứng cũ). Các thư mục hỗ trợ giữ tại gốc `plans/`: `archive/`, `journals/`, `reports/`, `templates/`.

| Plan | Trạng thái | Ghi chú |
| --- | --- | --- |
| `plans/archive/261229-2204-codenavi-anti-overlap-ultra-master/` | Completed (`2026-12-30`) | Anti-Overlap Ultra Master (`c3`, `14` phase P01–P14); hoàn tất qua PR #32 `8ed9fa0fb` & PR #33 `3891d061a`; giữ kiểm toán chồng chéo, biên bản Red-Team `RT2-01..RT2-09` & biên lai `ak.ultra/v1` |
| `plans/archive/261229-2147-web-fullstack-and-deepseek-rag-master/` | Completed / superseded bởi `261229-2204` | Giữ hợp đồng `ak:rag` & biên lai `.env` DeepSeek |
| `plans/archive/261229-2128-web-ultra-bug-remediation/` | Completed / superseded bởi `261229-2204` | Giữ danh mục `117` lỗi cục bộ & `RT-01..15` gốc |
| `plans/archive/261226-1624-codenavi-judge-roadmap/` | Archived | Có thêm `regenerated-261230/` (12 tệp bằng chứng sinh lại ngày `2026-12-30`, không ghi đè bản cũ) |
| `plans/archive/` (các thư mục còn lại) | Archived | `34` kế hoạch lịch sử gốc, từ `20261207-codenavi-master` đến `261229-2106-web-complete-first` |
