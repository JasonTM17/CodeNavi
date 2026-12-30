# CodeNavi Plans & Historical Archive Index

Tài liệu này giúp định vị duy nhất kế hoạch đang hoạt động sau khi gom gọn **`38` thư mục kế hoạch lịch sử** vào `plans/archive/` (`OVL-15`; gồm cả `261229-2128`, `261229-2147`, `261229-2204`, và `261230-0832-codenavi-v1-post-freeze-ultra`).

## Kế hoạch Duy nhất Đang Hoạt động (Active Plan)

- **`plans/261230-1230-codenavi-v2-clean-domain-redesign-ultra/plan.md`** — *CodeNavi v2 Clean-Core, Business Clarity, Bug Remediation & Redesign Ultra Plan (`ak.ultra/v1`)*
  - Sổ thực thi: `plans/261230-1230-codenavi-v2-clean-domain-redesign-ultra/reports/execution-ledger.md`
  - Ma trận nghiệp vụ (`ak:business-analysis`): `plans/261230-1230-codenavi-v2-clean-domain-redesign-ultra/reports/business-analysis-domain-matrix.md`
  - Kiểm toán chồng chéo & lỗi: `plans/261230-1230-codenavi-v2-clean-domain-redesign-ultra/reports/code-overlap-and-bug-audit.md`
  - Biên lai xác minh `ak.ultra/v1`: `plans/261230-1230-codenavi-v2-clean-domain-redesign-ultra/reports/ultra-verifier-envelope.json`
  - Phạm vi: tiếp quản toàn bộ `OVL2-01..08`, `BIZ-01..07`, `BUG-01..06`, `RD-01..06` và 5 hạng mục ngoài/Android (`RAG-08`, `CGROUPS-V2`, `PG17-FAILOVER`, `SMTP-RELAY`, `ANDROID-PARITY`). Các hạng mục cần hạ tầng ngoài giữ `BLOCKED_EXTERNAL`; Android parity giữ `NOT_RUN` (xem `infra/release/v1-readiness-manifest.json`).

## Lưu trữ Lịch sử (`plans/archive/` — `38` thư mục)

Các kế hoạch từ `20261207-codenavi-master` đến `261230-0832-codenavi-v1-post-freeze-ultra` được giữ nguyên vẹn trong `plans/archive/` (không xóa bằng chứng cũ). Các thư mục hỗ trợ giữ tại gốc `plans/`: `archive/`, `journals/`, `reports/`, `templates/`.

| Plan | Trạng thái | Ghi chú |
| --- | --- | --- |
| `plans/archive/261230-0832-codenavi-v1-post-freeze-ultra/` | Superseded bởi `261230-1230` | Track A của Phase 4 (Remote GHA CI) đã **PASS 10/10** trên `main @ 1ffba3218` (run `52680431892`); 5 hạng mục ngoài/Android chuyển tiếp sang kế hoạch v2 `--ultra` |
| `plans/archive/261229-2204-codenavi-anti-overlap-ultra-master/` | Completed (`2026-12-30`) | Anti-Overlap Ultra Master (`c3`, `14` phase P01–P14); hoàn tất qua PR #32 `8ed9fa0fb`, PR #33 `3891d061a` & PR #34 `1ffba3218` |
| `plans/archive/261229-2147-web-fullstack-and-deepseek-rag-master/` | Completed / superseded bởi `261229-2204` | Giữ hợp đồng `ak:rag` & biên lai `.env` DeepSeek |
| `plans/archive/261229-2128-web-ultra-bug-remediation/` | Completed / superseded bởi `261229-2204` | Giữ danh mục `117` lỗi cục bộ & `RT-01..15` gốc |
| `plans/archive/261226-1624-codenavi-judge-roadmap/` | Archived | Có thêm `regenerated-261230/` (12 tệp bằng chứng sinh lại ngày `2026-12-30`, không ghi đè bản cũ) |
| `plans/archive/` (các thư mục còn lại) | Archived | `33` kế hoạch lịch sử gốc khác, từ `20261207-codenavi-master` đến `261229-2106-web-complete-first` |

## Báo cáo Phase & TC Lịch sử (`docs/archive/phases/` — `68` tài liệu)

`68` báo cáo phase/TC/pilot lịch sử không còn được tham chiếu từ mã nguồn, kiểm thử hoặc README ngoại tuyến đã được chuyển từ gốc `docs/` vào `docs/archive/phases/` (gắn `<!-- layout: historical -->` và cập nhật liên kết tương đối; danh mục chi tiết xem [docs/README.md](../README.md)). `12` báo cáo phase/TC còn được tham chiếu trực tiếp từ code/test/README cùng các tài liệu kiến trúc, ADR, hợp đồng và vận hành hiện hành vẫn giữ nguyên tại gốc `docs/`.
