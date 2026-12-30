<!-- layout: historical -->

# Phase 75 / TC-75 — Duyệt 20 màn System Design trên engine thật (offline)

## 1. Phạm vi và nhãn bằng chứng

- Nhãn phạm vi: `measured-local-engine` — chạy trực tiếp engine TypeScript thật (`simulateArchitecture` từ `packages/judge-sysdesign/src/index.ts`), attestation thật (`runStartupAttestation` trong `apps/api/src/executors/sysdesign/startup-attestation.ts`), executor thật (`createSysDesignExecutor` trong `apps/api/src/executors/sysdesign/executor.ts`) và domain projection thật (`apps/api/src/domain/validation.cjs` cùng `apps/api/src/domain/validation/projection.cjs`) trên 20 manifest thật trong thư mục `content/problems/system-design`.
- Base commit khi audit: `44324550f2684b09fa18d445db5a4b30cd1402a4`. Không sửa `golden-vectors.json`, manifest, `campaign.json` hay bất kỳ file nguồn nào.
- Kết quả tổng của module audit: `PASS`; dung sai determinism đã khóa = `0`.
- Các file mới do bước này tạo (ghi bằng fence text vì trên clean git archive trước khi commit các đường dẫn này chưa tồn tại ở HEAD):

```text
infra/release/system-curriculum-audit.mjs
tests/infra/system-curriculum-tc75.test.mjs
docs/system-curriculum-tc75.md
plans/261226-1624-codenavi-judge-roadmap/reports/phase-75-evidence.json  (gitignored)
plans/261226-1624-codenavi-judge-roadmap/reports/phase-75-report.md    (gitignored)
```

Tài liệu tham chiếu liên quan: [ADR 0006](../../adr/0006-deterministic-sysdesign-simulation.md) và [ADR 0011](../../adr/0011-sysdesign-engine-capability-envelope.md).

## 2. Lệnh chạy lại đầy đủ

Chạy từ thư mục gốc repo trên Node v24.12.0 (type-stripping trực tiếp file .ts):

```sh
node infra/release/system-curriculum-audit.mjs --write-evidence
node --test tests/infra/system-curriculum-tc75.test.mjs tests/sysdesign/golden.test.ts tests/sysdesign/catalog.test.ts
node --test tests/infra/folder-layout.test.mjs
node infra/scripts/gates/boundaries.mjs
node infra/scripts/gates/check-doc-links.mjs docs/system-curriculum-tc75.md
git status --short
```

- Lệnh CLI đầu tiên chạy toàn bộ audit (khoảng 10 giây), in `summary` và chỉ ghi evidence JSON khi có cờ `--write-evidence` (đường dẫn cố định trong thư mục reports của plan 75, gitignored). Import module bằng `import()` không ghi file và không tạo side-effect.
- Test của TC-75 không spawn nested `node --test`, không mở cổng mạng, không đọc file cấu hình môi trường bí mật.

## 3. Kết quả tổng quan (số đo thật từ lần chạy audit)

| Chỉ tiêu | Kết quả thực đo |
| --- | --- |
| Golden parity với file vector đóng băng (`tests/sysdesign/golden-vectors.json`) | 20/20 bài; 108 cấu hình (20 reference + 20 starter + 68 mutant) khớp `freeze` 100% |
| Determinism (mỗi cấu hình chạy 2 lần) | 20/20 bài; 216 lượt `simulateArchitecture` ở phép so golden; JSON full result giống nhau byte-for-byte; dung sai = 0 |
| Cặp đối chứng hợp lệ / gần đạt vi phạm đúng 1 nhóm điều kiện SLA | 20/20 cặp (reference AC/3 sao; near-miss WA/0 sao, `violatedGroups.length === 1`) |
| Nguồn near-miss được chọn | 19 bài `derived-minimal` (đổi đúng 1 trường), 1 bài từ `manifest-mutant[2]` của màn 08 (đổi 2 trường config, 0 node/cạnh bị xóa) |
| Phân bố nhóm điều kiện bị vi phạm của 20 near-miss | latency: 9, budget: 10, error_availability: 1 |
| Topology thay thế khác reference cùng thỏa ràng buộc (AC) | 20/20 màn có topology thay thế AC; cả 20 màn còn tìm được ít nhất 1 topology thay thế AC thứ hai |
| Ngưỡng sao sát biên gold/silver/hard (probe bằng nhau + lệch 0.001 USD trên engine thật) | 20/20 bài đạt cả 6 probe; sai lệch quy tắc sao trên mẫu chi phí rời rạc = 0 |
| Sai đơn vị bị chặn trước tính sao | Engine + lớp audit đều PASS (`true`); lớp audit chặn trước khi gọi `simulateArchitecture` (số lần gọi engine sau khi bị chặn = 0) |
| Startup attestation thật | 11/11 checks pass |
| `runtimeDigest` của startup attestation | `sha256:801fb33fe3eeff7ada498fdcddb0e409b30123eb6dce398876b23a3bebc0eaac` |
| Lộ `hiddenWaves` / ID / tiêu đề wave riêng | 0 rò trên 20/20 bài (publicProblem, preview run/submit/validate, output executor); số ID bị lộ trong publicProblem/preview = 0 |
| Ánh xạ 4 world trong campaign.json | PASS (4 world, mỗi world 5 màn, 1 boss, maxStars = 15, khớp plan và catalog 20 slug không trùng thiếu) |

## 4. Bảng 20 màn: đối chứng reference / near-miss đúng 1 điều kiện SLA

Quy ước đọc bảng:
- Cột campaignId / world gồm `levelId` của `content/game/campaign.json` (bằng `problemId` của `content/problems/system-design/catalog.json`) và world thật.
- Số trường topology thay đổi được tính trên topology đã chuẩn hóa bằng `validateTopologySource` (so từng lá của `tier`, `replicas`, `type`, từng key trong `config`, số node/cạnh thêm/bớt). Near-miss `derived-minimal` đổi đúng **1 trường** và giữ nguyên toàn bộ node/cạnh.
- Nhóm điều kiện SLA được định nghĩa theo 4 trục của `SlaTargets` (`packages/judge-sysdesign/src/types.ts`): `latency` (gồm `maxP95Ms` và `maxP99Ms`), `error_availability` (gồm `maxErrorRate` và `minAvailability` vì engine tính `availability = 1 - errorRate` và cả 20 manifest có `minAvailability = 1 - maxErrorRate`), `throughput` (`minThroughputRps` — cả 20 bài đều không đặt trường này) và `budget` (`hardBudgetUsd`). Ngưỡng gold/silver chỉ quyết định số sao khi AC, không phải ngưỡng WA/AC.
- Nhóm bị vượt được xác định từ `reasonCode` (khớp mã SLA của đúng nhóm), `crashReport.crashes` / `firstCrash` (không có non-budget crash ngoài budget crash) và chỉ số đo so với `sla`. Cột chỉ số trước → sau ghi giá trị của reference và near-miss: p95/err tổng hợp là cực trị qua tất cả wave (gồm wave riêng, kiểm cục bộ bằng probe có đối chiếu tính bất biến vật lý `probeInvariantOk`); giá trị `public-only groups` cho biết số nhóm vi phạm nhìn thấy được từ chỉ các wave công khai trong preview.

| slug | campaignId / world | reference (verdict/sao/cost) | near-miss nguồn | số trường đổi (chi tiết thay đổi) | verdict near-miss | reasonCode | điều kiện vi phạm (độ dài = 1) | chỉ số thực đo trước → sau so với ngưỡng SLA |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 01-viral-blog-launch | 41 / world-1-surge | AC / 3★ / $253 | `derived-minimal` | 1 (cdn.config.staticOffloadRatio: 0.9 → 0.78) | WA / 0★ | SLA_LATENCY_EXCEEDED | [latency] (**1**) | p95 max: 79.298 → **121.962 ms** (SLA ≤ 120); p99 max: 108.668 → 167.134 ms (≤ 240); err 0 (≤ 0.01); cost $253 (≤ hard $350); public-only groups: 0 |
| 02-media-feed-bandwidth | 42 / world-1-surge | AC / 3★ / $420 | `derived-minimal` | 1 (blob.replicas: 1 → 13) | WA / 0★ | BUDGET_EXCEEDED | [budget] (**1**) | monthlyCost: $420 → **$564** (hard ≤ $560, vượt 0.70%; gold ≤ $440); p95 max 80.822 → 80.822 ms (≤ 110); err 0 (≤ 0.01) |
| 03-cache-stampede-midnight | 43 / world-1-surge | AC / 3★ / $490 | `derived-minimal` | 1 (rr.config.readReplicaRatio: 0.85 → 0.9) | WA / 0★ | SLA_LATENCY_EXCEEDED | [latency] (**1**) | p95 max: 120.414 → **148.07 ms** (SLA ≤ 135); p99 max: 165.011 → 202.911 ms (≤ 260); err 0 (≤ 0.01); cost $490 (≤ hard $640); public-only groups: 0 |
| 04-flash-sale-tsunami | 44 / world-2-bottleneck | AC / 3★ / $453 | `derived-minimal` | 1 (cache.config.cacheHitRatio: "(unset)" → 0.52) | WA / 0★ | SLA_LATENCY_EXCEEDED | [latency] (**1**) | p95 max: 82.507 → **136.64 ms** (SLA ≤ 130); p99 max: 113.065 → 187.247 ms (≤ 260); err 0 (≤ 0.03); cost $453 (≤ hard $600); public-only groups: 0 |
| 05-connection-pool-apocalypse | 45 / world-2-bottleneck | AC / 3★ / $468 | `derived-minimal` | 1 (lb.replicas: 1 → 10) | WA / 0★ | BUDGET_EXCEEDED | [budget] (**1**) | monthlyCost: $468 → **$630** (hard ≤ $620, vượt 1.60%; gold ≤ $490); p95 max 65.948 → 60.333 ms (≤ 110); err 0 (≤ 0.01) |
| 06-order-outbox-reliability | 46 / world-2-bottleneck | AC / 3★ / $293 | `derived-minimal` | 1 (lb.replicas: 1 → 7) | WA / 0★ | BUDGET_EXCEEDED | [budget] (**1**) | monthlyCost: $293 → **$401** (hard ≤ $400, vượt 0.30%; gold ≤ $310); p95 max 105.01 → 104.839 ms (≤ 120); err 0 (≤ 0.01) |
| 07-friday-primary-failover | 47 / world-3-chaos | AC / 3★ / $535 | `derived-minimal` | 1 (cache.config.cacheHitRatio: "(unset)" → 0.48) | WA / 0★ | SLA_LATENCY_EXCEEDED | [latency] (**1**) | p95 max: 70.57 → **147.312 ms** (SLA ≤ 140); p99 max: 96.708 → 201.872 ms (≤ 280); err 0 (≤ 0.01); cost $535 (≤ hard $720); public-only groups: 0 |
| 08-hot-tenant-sharding | 48 / world-3-chaos | AC / 3★ / $595.5 | `manifest-mutant[2]` | 2 (app.config.retryPolicy: "exponential_backoff" → "(unset)"; sdb.config.shardCount: 4 → 12) | WA / 0★ | BUDGET_EXCEEDED | [budget] (**1**) | monthlyCost: $595.5 → **$1035.5** (hard ≤ $900, vượt 15.10%; gold ≤ $680); p95 max 49.481 → 46.14 ms (≤ 140); err 0 (≤ 0.01) |
| 09-global-realtime-leaderboard | 49 / world-3-chaos | AC / 3★ / $1006 | `derived-minimal` | 1 (rr.config.readReplicaRatio: 0.85 → 0.88) | WA / 0★ | SLA_LATENCY_EXCEEDED | [latency] (**1**) | p95 max: 114.678 → **121.38 ms** (SLA ≤ 120); p99 max: 157.151 → 166.336 ms (≤ 240); err 0 (≤ 0.01); cost $1006 (≤ hard $1350); public-only groups: 0 |
| 10-rag-support-copilot | 50 / world-4-ai | AC / 3★ / $529.072 | `derived-minimal` | 1 (cache.replicas: 1 → 8) | WA / 0★ | TOKEN_BUDGET_BLOWOUT | [budget] (**1**) | monthlyCost: $529.072 → **$704.072** (hard ≤ $700, vượt 0.60%; gold ≤ $550); p95 max 148.865 → 148.865 ms (≤ 180); err 0 (≤ 0.01) |
| 11-prompt-flood-defense | 51 / world-4-ai | AC / 3★ / $672.062 | `derived-minimal` | 1 (cache.replicas: 1 → 10) | WA / 0★ | TOKEN_BUDGET_BLOWOUT | [budget] (**1**) | monthlyCost: $672.062 → **$897.062** (hard ≤ $880, vượt 1.90%; gold ≤ $680); p95 max 155.348 → 155.348 ms (≤ 170); err 0 (≤ 0.02) |
| 12-autonomous-agent-harness | 52 / world-4-ai | AC / 3★ / $1628.005 | `derived-minimal` | 1 (gw.config.rateLimitRps: 2600 → 1884) | WA / 0★ | SLA_ERROR_RATE_EXCEEDED | [error_availability] (**1**) | errorRate max: 0 → **0.031** (SLA ≤ 0.02); avail min 0.969 (≥ 0.98); p95 max 145.109 → 144.128 ms (≤ 210); cost $1608.005 (≤ hard $2150); public-only groups: 0 |
| 13-global-static-download-hub | 92 / world-1-surge | AC / 3★ / $335 | `derived-minimal` | 1 (cache.config.cacheHitRatio: "(unset)" → 0.38) | WA / 0★ | SLA_LATENCY_EXCEEDED | [latency] (**1**) | p95 max: 49.45 → **151.097 ms** (SLA ≤ 115); p99 max: 67.765 → 207.058 ms (≤ 240); err 0 (≤ 0.01); cost $335 (≤ hard $520); public-only groups: 0 |
| 14-search-autocomplete-burst | 93 / world-1-surge | AC / 3★ / $423 | `derived-minimal` | 1 (cdn.replicas: 1 → 12) | WA / 0★ | BUDGET_EXCEEDED | [budget] (**1**) | monthlyCost: $423 → **$643** (hard ≤ $640, vượt 0.50%; gold ≤ $480); p95 max 100.053 → 100.051 ms (≤ 130); err 0 (≤ 0.015) |
| 15-notification-fanout-burst | 94 / world-2-bottleneck | AC / 3★ / $383 | `derived-minimal` | 1 (app.tier: "t2_standard" → "t1_starter") | WA / 0★ | SLA_LATENCY_EXCEEDED | [latency] (**1**) | p95 max: 54.074 → **147.226 ms** (SLA ≤ 120); p99 max: 74.101 → 201.754 ms (≤ 250); err 0 (≤ 0.01); cost $293 (≤ hard $540); public-only groups: 0 |
| 16-payment-webhook-storm | 95 / world-2-bottleneck | AC / 3★ / $648 | `derived-minimal` | 1 (db.config.standbyMultiAz: "(unset)" → true) | WA / 0★ | BUDGET_EXCEEDED | [budget] (**1**) | monthlyCost: $648 → **$882** (hard ≤ $880, vượt 0.20%; gold ≤ $660); p95 max 52.748 → 52.748 ms (≤ 145); err 0 (≤ 0.015) |
| 17-rolling-deploy-zero-downtime | 96 / world-3-chaos | AC / 3★ / $535 | `derived-minimal` | 1 (pgb.replicas: 1 → 14) | WA / 0★ | BUDGET_EXCEEDED | [budget] (**1**) | monthlyCost: $535 → **$730** (hard ≤ $720, vượt 1.40%; gold ≤ $540); p95 max 74.36 → 74.327 ms (≤ 120); err 0 (≤ 0.01) |
| 18-multitenant-sharded-analytics | 97 / world-3-chaos | AC / 3★ / $850.5 | `derived-minimal` | 1 (cache.config.cacheHitRatio: "(unset)" → 0.78) | WA / 0★ | SLA_LATENCY_EXCEEDED | [latency] (**1**) | p95 max: 113.709 → **188.465 ms** (SLA ≤ 165); p99 max: 155.823 → 258.267 ms (≤ 320); err 0 (≤ 0.015); cost $850.5 (≤ hard $1280); public-only groups: 0 |
| 19-enterprise-vector-rag-scale | 98 / world-4-ai | AC / 3★ / $1133.665 | `derived-minimal` | 1 (cache.config.cacheHitRatio: "(unset)" → 0.6) | WA / 0★ | SLA_LATENCY_EXCEEDED | [latency] (**1**) | p95 max: 111.085 → **266.297 ms** (SLA ≤ 210); p99 max: 152.228 → 364.926 ms (≤ 380); err 0 (≤ 0.02); cost $1133.665 (≤ hard $1480); public-only groups: 0 |
| 20-codereview-agent-fleet | 99 / world-4-ai | AC / 3★ / $1857.708 | `derived-minimal` | 1 (llm.replicas: 5 → 25) | WA / 0★ | TOKEN_BUDGET_BLOWOUT | [budget] (**1**) | monthlyCost: $1857.708 → **$2657.708** (hard ≤ $2650, vượt 0.30%; gold ≤ $2050); p95 max 122.8 → 116.674 ms (≤ 215); err 0 (≤ 0.02) |

### 4.1 Cách chọn near-miss và log thử nghiệm đầy đủ

- Đã chạy thật toàn bộ **68 mutant** trong manifest (`mutantSolutions.sysdesign_sim` — 12 bài có 3 mutant, 8 bài có 4 mutant, tổng 68): **19/68** mutant vi phạm đúng 1 nhóm chỉ số SLA, nhưng chỉ **1/68** thỏa đồng thời tiêu chí gần giống reference tối thiểu (≤ 2 trường lá thay đổi và reasonCode sạch không kèm crash ngoài ngân sách) — đó là `manifest-mutant[2]` của màn 08 (đổi `app.config.retryPolicy` và `sdb.config.shardCount`, 0 node/cạnh bị xóa).
- Các mutant 1-nhóm còn lại đổi từ 7 đến 24 trường (bỏ nhiều node/cạnh kèm đổi nhiều tham số, hoặc chi phí vượt ngân sách rất xa) — không đúng tinh thần "gần đạt, gần giống reference". Chi tiết `changes` và số trường của từng mutant nằm trong mảng `mutantTrials` của evidence JSON.
- Sau khi kiểm mutant, module dựng và chạy thật **6015 biến thể 1 trường** từ reference (đều pass `validateTopologySource` với `allowedComponents` của bài), lọc các biến thể WA/0 sao có đúng 1 nhóm SLA bị vượt, `probeInvariantOk = true` và không crash ngoài ngân sách (`cleanSingleGroupReason = true`), rồi chọn theo thứ tự ưu tiên nhóm xoay vòng theo số màn (`latency` / `budget` / `error_availability`) và overshoot tỉ lệ nhỏ nhất. Toàn bộ log 6015 candidate nằm trong `nearMissDiagnostics.candidateLog` của evidence JSON — không bỏ sót candidate nào đã chạy.
- `problem.json` không có mảng nhãn/mô tả mutant riêng ngoài mảng `mutantSolutions.sysdesign_sim` và editorial chung; vì vậy nguồn mutant được ghi chính xác bằng chỉ số `manifest-mutant[i]`.

## 5. Nhiều cấu hình cùng thỏa ràng buộc và golden parity theo từng màn

| slug | golden cases khớp (đã chạy ×2) | near-miss được chọn | topology thay thế AC (khác reference) | thay đổi so với reference | verdict / sao / cost thay thế | số phương án thay thế AC tìm thấy |
| --- | --- | --- | --- | --- | --- | --- |
| 01-viral-blog-launch | 5/5 PASS | `derived-minimal` | cdn.replicas +1 (public peakUtilization 0.029) | cdn.replicas: 1 → 2 | AC / 2★ / $273 | 9 |
| 02-media-feed-bandwidth | 5/5 PASS | `derived-minimal` | blob.replicas +1 (public peakUtilization 0.034) | blob.replicas: 1 → 2 | AC / 3★ / $432 | 13 |
| 03-cache-stampede-midnight | 5/5 PASS | `derived-minimal` | cache.replicas +1 (public peakUtilization 0.08) | cache.replicas: 1 → 2 | AC / 2★ / $560 | 9 |
| 04-flash-sale-tsunami | 5/5 PASS | `derived-minimal` | pgb.replicas +1 (public peakUtilization 0.119) | pgb.replicas: 1 → 2 | AC / 3★ / $468 | 12 |
| 05-connection-pool-apocalypse | 5/5 PASS | `derived-minimal` | pgb.replicas +1 (public peakUtilization 0.105) | pgb.replicas: 1 → 2 | AC / 3★ / $483 | 9 |
| 06-order-outbox-reliability | 5/5 PASS | `derived-minimal` | mq.replicas +1 (public peakUtilization 0.117) | mq.replicas: 1 → 2 | AC / 2★ / $318 | 8 |
| 07-friday-primary-failover | 5/5 PASS | `derived-minimal` | cache.replicas +1 (public peakUtilization 0.072) | cache.replicas: 2 → 3 | AC / 3★ / $560 | 7 |
| 08-hot-tenant-sharding | 5/5 PASS | `manifest-mutant[2]` | cache.replicas +1 (public peakUtilization 0.048) | cache.replicas: 2 → 3 | AC / 3★ / $620.5 | 8 |
| 09-global-realtime-leaderboard | 5/5 PASS | `derived-minimal` | search.replicas +1 (public peakUtilization 0.016) | search.replicas: 1 → 2 | AC / 3★ / $1041 | 17 |
| 10-rag-support-copilot | 5/5 PASS | `derived-minimal` | cache.replicas +1 (public peakUtilization 0.006) | cache.replicas: 1 → 2 | AC / 2★ / $554.072 | 12 |
| 11-prompt-flood-defense | 5/5 PASS | `derived-minimal` | cache.replicas +1 (public peakUtilization 0.009) | cache.replicas: 1 → 2 | AC / 2★ / $697.062 | 14 |
| 12-autonomous-agent-harness | 5/5 PASS | `derived-minimal` | cache.replicas +1 (public peakUtilization 0.024) | cache.replicas: 2 → 3 | AC / 2★ / $1653.005 | 22 |
| 13-global-static-download-hub | 6/6 PASS | `derived-minimal` | obj.replicas +1 (public peakUtilization 0.015) | obj.replicas: 1 → 2 | AC / 3★ / $347 | 11 |
| 14-search-autocomplete-burst | 6/6 PASS | `derived-minimal` | idx.replicas +1 (public peakUtilization 0.008) | idx.replicas: 1 → 2 | AC / 3★ / $458 | 15 |
| 15-notification-fanout-burst | 6/6 PASS | `derived-minimal` | mq.replicas +1 (public peakUtilization 0.1) | mq.replicas: 1 → 2 | AC / 2★ / $408 | 11 |
| 16-payment-webhook-storm | 6/6 PASS | `derived-minimal` | cache.replicas +1 (public peakUtilization 0.039) | cache.replicas: 1 → 2 | AC / 2★ / $673 | 16 |
| 17-rolling-deploy-zero-downtime | 6/6 PASS | `derived-minimal` | cache.replicas +1 (public peakUtilization 0.045) | cache.replicas: 2 → 3 | AC / 2★ / $560 | 7 |
| 18-multitenant-sharded-analytics | 6/6 PASS | `derived-minimal` | cache.replicas +1 (public peakUtilization 0.043) | cache.replicas: 2 → 3 | AC / 3★ / $875.5 | 14 |
| 19-enterprise-vector-rag-scale | 6/6 PASS | `derived-minimal` | cache.replicas +1 (public peakUtilization 0.045) | cache.replicas: 1 → 2 | AC / 3★ / $1158.665 | 14 |
| 20-codereview-agent-fleet | 6/6 PASS | `derived-minimal` | cache.replicas +1 (public peakUtilization 0.024) | cache.replicas: 2 → 3 | AC / 3★ / $1882.708 | 22 |

- Mọi topology thay thế đều qua `validateTopologySource` và được chạy thật bằng `simulateArchitecture` với `purpose: "submit"` và có `verdict === "AC"`, đồng thời cấu trúc khác reference (ít nhất `replicas` hoặc `tier` của 1 node thay đổi). Bộ test chạy lại `simulateArchitecture` lần nữa từ topology thay thế lưu trong evidence để kiểm độc lập (20/20 vẫn AC, trùng cost và số sao đã ghi). Node được thử tăng replica trước được chọn theo `publicPeakUtilization` thấp nhất (node không phải bottleneck chính).
- Số sao của phương án thay thế có thể là 2 hoặc 3 tùy chi phí mới so với `goldBudgetUsd`/`silverBudgetUsd`; ràng buộc bắt buộc theo brief là `AC` (SLO đạt và cost ≤ hard budget).

## 6. Golden parity và determinism (dung sai = 0)

- Đã đối chiếu `freeze(result, "submit")` (cùng công thức của `tests/sysdesign/golden.test.ts`: verdict, reasonCode, stars, monthlyCostUsd, sloMet, previewDigest bằng `contracts.sha256`, crashDigest, nodeCount, overloadedCount, firstCrash và purpose) với `tests/sysdesign/golden-vectors.json` (contractVersion = 1, generator = `infra/scripts/certify/golden-vectors.mjs`): **108/108 cấu hình khớp hoàn toàn** (20 reference AC/3 sao, 20 starter WA, 68 mutant WA), không drift field nào.
- Mỗi cấu hình chạy tối thiểu 2 lần liên tiếp (tổng 216 lượt gọi engine trong bước golden của audit, ngoài các lượt kiểm độc lập trong bộ test): chuỗi `JSON.stringify(result)` của cả kết quả `SimulationResult` (kể cả `timeMs` và `memoryKiB` vốn là hằng số tất định theo số wave/node trong engine) và `freeze` giống nhau tuyệt đối giữa hai lần chạy.
- Dung sai đã khóa = **0**. Các trường float xuất hiện trong golden freeze: `monthlyCostUsd` (26/108 vector có giá trị USD lẻ không nguyên, tối đa 3 chữ số thập phân), và `firstCrash.metric` / `firstCrash.threshold` (ở các case crash có metric). Tất cả đều được engine làm tròn bằng `round3` (3 chữ số thập phân) và so bằng bằng `deepStrictEqual` với dung sai 0 — không dùng epsilon nới lỏng.
- Đã kiểm trong toàn bộ mã nguồn `packages/judge-sysdesign/src`: không có `Math.random` hay đầu vào `seed` PRNG. Chữ "seed" trong mô tả plan tương ứng với bộ tham số tình huống cố định của từng manifest (RPS, ratio, fault schedule, durationTicks của các wave). Ngoài ra `problem.json` thô **không có** trường `id` hay `revision` ở tầng gốc: mã định danh thực tế là `problemId` (number) trong catalog và `levelId` (string) trong campaign, còn trường revision của nội dung là `contractVersion` (= 1, đúng quy ước TC-52 trong `infra/release/key-set-parity.mjs`); bản audit lưu thêm `contentDigestLf` = SHA-256 của file `problem.json` sau khi chuẩn hóa CRLF → LF.

## 7. Sai đơn vị đo bị phát hiện trước khi tính sao

### 7.1 Cơ chế sẵn có của engine (đo bằng chạy thật)

`packages/judge-sysdesign/src/contract.ts` kiểm biên và miền giá trị tại `validateTopologySource` / `normalizeNodeConfig` / `validateSystemDesignSpec`:

| Đại lượng | Đơn vị và biên engine công bố | Vị trí kiểm |
| --- | --- | --- |
| Tỉ lệ (`cacheHitRatio`, `botBlockRatio`, `staticOffloadRatio`, `readReplicaRatio`) | phần 0–1 (không phải 0–100), biên [0, 1] | `validateTopologySource` ném `SysDesignValidationError` (`INVALID_CONFIG`) |
| `ttlSeconds` | giây, [0, 2.592.000] (30 ngày) | `validateTopologySource` |
| `replicaLagMs` | ms, [0, 10.000] (`MAX_REPLICA_LAG_MS`) | `validateTopologySource` |
| `rateLimitRps` | RPS, [0, 10^8] | `validateTopologySource` |
| `dbPoolSize` | số kết nối [1, 10.000]; `replicas` là số nguyên [1, 100] | `validateTopologySource` |
| `maxTokensPerReq` | tokens/request [1, 10^6] | `validateTopologySource` |
| `sla.maxP95Ms` | ms, [1, 10^6] | `validateSystemDesignSpec` |
| `sla.maxErrorRate` | phần 0–1, [0, 1] | `validateSystemDesignSpec` |
| `sla.hardBudgetUsd` (hoặc `maxMonthlyCostUsd`) | USD/tháng, [0, 10^9] | `validateSystemDesignSpec` |

Kết quả chạy thật từ hàm kiểm đơn vị của module (dùng topology màn 01 có node `cache`):

| Ca thử (đổi đơn vị sai nghĩa) | Hành vi thật của engine | Kết quả tính sao |
| --- | --- | --- |
| `config.cacheHitRatio` = 75 (nghĩa 75%, lẽ ra 0.75; control 0.75 pass validator: true) | `validateTopologySource` ném `SysDesignValidationError` code `INVALID_CONFIG` tại `topology.nodes[4].config.cacheHitRatio`; `simulateArchitecture` bắt lỗi topology trong try/catch và trả `CE` (không ném) | verdict = `CE`, stars = **0**, reasonCode = `INVALID_CONFIG`, sloMet = false |
| `config.staticOffloadRatio` = 85 thay vì 0.85 | Ném `SysDesignValidationError` `INVALID_CONFIG` tại `topology.nodes[4].config.staticOffloadRatio`; `simulateArchitecture` trả CE | stars = **0**, verdict CE |
| `sla.maxErrorRate` = 5 (nghĩa 5% thay vì 0.05) | Cả `validateSystemDesignSpec` lẫn `simulateArchitecture` đều **ném** `SysDesignValidationError` (kiểm spec nằm ngoài try/catch topology ở simulator.ts dòng 62) | Không chạy vào vòng tick/sao; ném tại field `systemDesign.sla.maxErrorRate` |
| `sla.minAvailability` = 99 (nghĩa 99% thay vì 0.99) — phần engine | Engine `validateSystemDesignSpec` **không** kiểm biên `minAvailability` (`engineSpecValidatorThrew = false`); simulation chạy và từ chối vì `availability < 99` | Trả `WA`, stars = **0** (`reasonCode = SLA_ERROR_RATE_EXCEEDED`) — engine vẫn không cấp sao, nhưng sau khi đã chạy mô phỏng |

Lưu ý quan trọng về hành vi thật:
- `validateTopologySource` ném lỗi, nhưng `simulateArchitecture` **không ném** khi topology sai schema: nó bắt lỗi và trả `verdict: "CE"`, `stars: 0`, `sloMet: false` (`packages/judge-sysdesign/src/simulator.ts` dòng 65–111), tức vẫn bị chặn trước vòng chấm và không bao giờ được sao. Ngược lại, spec sai thì `simulateArchitecture` ném lỗi validation ra ngoài.

### 7.2 Lớp bổ sung của audit module (không phải cơ chế gốc của engine)

- Hàm `assertUnitBoundaries(spec)` trong module audit kiểm trước các bounds đơn vị công bố ở tầng spec mà `validateSystemDesignSpec` **bỏ sót**: `maxP99Ms` trong [1, 10^6] ms, `minAvailability` trong [0, 1], `silverBudgetUsd`/`goldBudgetUsd` trong [0, 10^9] USD, các tỉ lệ wave (`readRatio`, `writeRatio`, `staticRatio`, `botRatio`, `aiRatio`, `hotKeySkew`) trong [0, 1], `rps` wave trong [0, 10^9] và `avgTokensPerReq` trong [1, 10^6]. Hàm ném chính class `SysDesignValidationError` với code `AUDIT_UNIT_BOUNDS` và field cụ thể.
- Hàm `simulateWithUnitGuard(spec, topology, options, simulateFn)` gọi `assertUnitBoundaries` **trước**, chỉ gọi `simulateFn` (thật là `simulateArchitecture`) sau khi guard thông qua.
- Bằng chứng chặn trước khi gọi engine: với `minAvailability = 99`, audit ném tại `systemDesign.sla.minAvailability` và số lần hàm simulate thật được gọi = **0**. Với `publicWaves[0].readRatio = 85` (tỉ lệ đọc 85% viết nhầm thang 85 — engine `validateSystemDesignSpec` cũng không ném: `false`), audit chặn tại `systemDesign.publicWaves[0].readRatio` với số lần gọi engine = **0**. Với `maxP99Ms = 0`, audit chặn thành công. Control hợp lệ qua guard và gọi engine đúng 1 lần (trả AC).

## 8. `hiddenWaves` không lộ và bắt đầu kết nối engine

### 8.1 Startup attestation thật: 11/11 checks PASS

- Version executor: `codenavi-sysdesign/3`; `runtimeDigest`: `sha256:801fb33fe3eeff7ada498fdcddb0e409b30123eb6dce398876b23a3bebc0eaac`; `evidenceRef`: `sysdesign:self-attestation:801fb33fe3eeff7a`.
- Cả 11 check đều có giá trị `true`: `referenceAc`, `overBudgetWa`, `spofWa`, `connPoolWa`, `replayDigestMatch`, `runPrivacyIsolated`, `replicaLagBites`, `fallbackFailoverSurvives`, `tokenCapacityCaps`, `nodeUnhealthyWa`, `deployRolloutWa`.

### 8.2 Kiểm rò dữ liệu wave riêng trên 20/20 màn (0 leak)

| Lớp kiểm tra (chạy thật trên 20/20 màn) | Cách kiểm | Kết quả |
| --- | --- | --- |
| `publicProblem` (domain validation thật qua `domain.validateManifest` và `domain.publicProblem`) | `pub.systemDesign` không có key `hiddenWaves`, JSON cả `pub` không chứa chuỗi `hw.id` nào, `pub.systemDesign` không chứa `hw.title` hay `hiddenFaultSchedules` | 20/20 PASS (0 leak) |
| Preview `purpose: "run"` (`simulateArchitecture`) | `total === publicWaves.length` (không chạy wave riêng), mọi phần tử `waves` và `timeline` đều `visibility: "public"`, JSON preview không chứa `hw.id`, `hw.title` hay chuỗi `hiddenWaves`, qua `sanitizeSystemDesignPreview` | 20/20 PASS (0 leak) |
| Preview `purpose: "submit"` trên reference AC và trên near-miss WA | `total` gồm cả wave công khai + wave riêng (wave riêng có chấm thật để quyết định điểm), nhưng preview chỉ chứa `waves`/`timeline` public, không `hw.id`/`hw.title`/`hiddenWaves` | 40 lượt (2×20) PASS (0 leak) |
| Executor thật `createSysDesignExecutor` purpose `submit` trên reference AC và near-miss WA | JSON kết quả executor không chứa `hw.id`/`hw.title`, không chứa `crashReport` | 40 lượt (2×20) PASS (0 leak) |

Các trường cố ý public so với trường bí mật (theo `packages/judge-sysdesign/src/simulator.ts`, `packages/contracts/index.cjs` và `apps/api/src/executors/sysdesign/executor.ts`):

- Trong `systemDesignPreview`, các trường cố ý public cho người chơi là: `stars`, `monthlyCostUsd`, `sloMet`, `bottleneckNodeId` (chọn từ public peak utilization), `summary` (các cực trị trên public ticks), `waves` (chỉ push khi wave public), `timeline` (chỉ push tick public, downsample tối đa 120 tick) và `nodeLoad` (chỉ tổng hợp publicPeakRps/publicPeakUtilization của topology của chính người chơi). Đó là những trường công khai hợp lệ, không phải rò rỉ.
- Wave riêng vẫn được chấm ở `purpose: "submit"` và `"validate"` để quyết `verdict`/`stars`/`sloMet`, nhưng không vào `waves`, `timeline`, `summary` hay `nodeLoad`.
- Hàm sanitize `contracts.sanitizeSystemDesignPreview` có rào cứng: nếu gặp `visibility === "hidden"` ở `purpose === "run"` sẽ ném `HIDDEN_DATA_FORBIDDEN` (còn `submit` thì bỏ qua wave/timeline hidden). Các `purpose` hợp lệ là `run`, `submit`, `validate`; không tồn tại `purpose` tên là `preview` — truyền `{ purpose: "preview" }` bị ném lỗi contract `UNKNOWN_PURPOSE` (đã chạy thử và assert trên 20/20 bài).
- **Phân biệt lớp dữ liệu thô và lớp public API:** `SimulationResult` thô từ `simulateArchitecture` có `crashReport.crashes` chứa `waveId` và thông báo chi tiết — khi hidden wave crash, mảng `crashReport` thô có thể chứa `hw.id`. Tuy nhiên executor thật (`apps/api/src/executors/sysdesign/executor.ts` dòng 67–76) **không trả `crashReport` ra ngoài**, chỉ trả `verdict`, `reasonCode`, `timeMs`, `memoryKiB`, `passed`, `total`, `systemDesignPreview` và chỉ thêm `stars`/`monthlyCostUsd` khi `AC` (khi WA không trả `stars`/`monthlyCostUsd` ở top-level executor — audit đã kiểm đúng hành vi này). Vì vậy phải luôn đi qua executor/sanitizer, không trả thẳng object thô của `simulateArchitecture` cho client.
- **Hiện tượng quan trọng cho phản hồi người học:** trong 20 near-miss được chọn có **10 màn** mà `publicWaveViolatedGroups` rỗng (nhóm lỗi chỉ xuất hiện ở hidden wave, hoặc cách tính trung bình wave khác cực trị tick public) trong khi `reasonCode` là lý do chung (`SLA_LATENCY_EXCEEDED` / `SLA_ERROR_RATE_EXCEEDED`). Điều này xác nhận `systemDesignPreview` public không lộ chi tiết wave riêng ngay cả khi chính hidden wave quyết định WA; phản hồi cho người mới chỉ nên dựa vào reasonCode tổng quát, số liệu public và quy tắc SLA công khai, không hứa hiển thị p95 của hidden wave trong preview.
- Ở `publicProblem`, tham số revision object truyền vào là `{ _id: "rev-" + slug, manifest }` và `{ docId: problemId }` (cùng mẫu với `tests/sysdesign/catalog.test.ts`): `revisionId` trong `pub` là ID giả lập cục bộ của bản audit cho mục đích projection, không phải `_id` trong MongoDB.

## 9. Bản đồ campaign 4 thế giới và ngưỡng sao sát biên

### 9.1 Bốn world System Design theo `campaign.json` thật

File `content/game/campaign.json` có tổng 12 world (trộn nhiều pillar); lọc `pillar === "system_design"` được đúng 4 world sau (khớp 100% mô tả trong plan — không có chênh lệch số liệu so với plan):

| World ID | title trong campaign.json | maxStars | levelIds (theo thứ tự trong campaign) | Boss (`isBoss: true`) | slug tương ứng |
| --- | --- | --- | --- | --- | --- |
| world-1-surge | Nền tảng | 15 | 41, 42, 43, 92, 93 | 93 | 41→01-viral-blog-launch, 42→02-media-feed-bandwidth, 43→03-cache-stampede-midnight, 92→13-global-static-download-hub, 93→14-search-autocomplete-burst |
| world-2-bottleneck | Hệ thống tải cao | 15 | 44, 45, 46, 94, 95 | 95 | 44→04-flash-sale-tsunami, 45→05-connection-pool-apocalypse, 46→06-order-outbox-reliability, 94→15-notification-fanout-burst, 95→16-payment-webhook-storm |
| world-3-chaos | World 3: Chaos & Multi-AZ Resilience | 15 | 47, 48, 49, 96, 97 | 97 | 47→07-friday-primary-failover, 48→08-hot-tenant-sharding, 49→09-global-realtime-leaderboard, 96→17-rolling-deploy-zero-downtime, 97→18-multitenant-sharded-analytics |
| world-4-ai | World 4: AI / RAG & Token Governance | 15 | 50, 51, 52, 98, 99 | 99 | 50→10-rag-support-copilot, 51→11-prompt-flood-defense, 52→12-autonomous-agent-harness, 98→19-enterprise-vector-rag-scale, 99→20-codereview-agent-fleet |

- Đối chiếu với plan: `world-1-surge` (`41..43, 92, 93`, boss `93`), `world-2-bottleneck` (`44..46, 94, 95`, boss `95`), `world-3-chaos` (`47..49, 96, 97`, boss `97`), `world-4-ai` (`50..52, 98, 99`, boss `99`) — **khớp từng levelId, đúng boss từng world, đủ 20 bài không trùng không thiếu, khớp cả 20 slug trong catalog lẫn 20 thư mục manifest**.
- `maxStars` mỗi world là 15 (= 5 màn × 3 sao tối đa). Mỗi world có đúng 1 boss `isBoss === true` và là level cuối trong danh sách của world đó. `level.budget` (`hard`/`silver`/`gold`), `catalog` (`hardBudgetUsd`/`goldBudgetUsd`) và `problem.systemDesign.sla` trùng nhau 20/20; `difficulty` và world cũng trùng nhau 20/20; cả 20 manifest đều có `statement.vi`, `statement.en` và `scenarioBrief` (tình huống vận dụng).
- Quan sát nhỏ (không lỗi logic): `title` của 2 world đầu trong campaign là tiếng Việt (`Nền tảng`, `Hệ thống tải cao`) còn world 3–4 là tiếng Anh dài (`World 3: Chaos & Multi-AZ Resilience`, `World 4: AI / RAG & Token Governance`); `worldTitle` trong từng spec lại là tên kịch bản tiếng Anh khác. Tài liệu ghi nguyên giá trị file thật, không sửa dữ liệu.

### 9.2 Ngưỡng sao và cách kiểm sát biên

- Nguồn ngưỡng: engine đọc từ `spec.sla` (`hardBudgetUsd`, `silverBudgetUsd`, `goldBudgetUsd`, fallback mặc định nếu thiếu là hard×0.85 và hard×0.65 — trong 20 manifest thật các trường này đều tồn tại trực tiếp). `simulator.ts` (dòng 1152–1156) chỉ tính sao khi `verdict === "AC"`: `monthlyCostUsd <= goldBudgetUsd` → 3 sao, else `<= silverBudgetUsd` → 2 sao, else → 1 sao. `budgetOk = monthlyCostUsd <= hardBudgetUsd` quyết định `sloMet`/`AC` cùng các wave SLA.
- Cách kiểm 1 — **cấu hình rời rạc thật dưới SLA gốc không đổi**: mỗi bài chạy hàng chục biến thể 1 trường (thay `replicas`, `tier`, `standbyMultiAz`); mọi kết quả AC đều tuân thủ đúng quy tắc sao trên (tổng `starRuleMismatches = 0` trên toàn bộ mẫu AC). Vì chi phí của engine rời rạc theo đơn giá tier và số replica/shard, ta ghi chi phí thật gần ngưỡng thay vì giả vờ điều chỉnh liên tục. Đã có topology thật trùng khít đúng ngưỡng công bố ở **3/20 bài cho gold** (`02-media-feed-bandwidth` cost $440 = gold $440, `07-friday-primary-failover`, `13-global-static-download-hub`) và **3/20 bài cho silver** (`02-media-feed-bandwidth` cost $500 = silver $500, `03-cache-stampede-midnight`, `18-multitenant-sharded-analytics`), đều trả đúng 3 và 2 sao tương ứng.
- Cách kiểm 2 — **probe đẳng thức tại đúng ngưỡng bằng `simulateArchitecture` thật trên bản sao spec trong bộ nhớ**: pin ngưỡng budget của bản sao `sla` vào đúng `monthlyCostUsd` đã đo của topology reference (không sửa file spec trên đĩa) rồi gọi `simulateArchitecture` thật tại 6 điểm. Kết quả 20/20 bài × 6 điểm đều đúng:

| Probe (cùng một topology thật, cost = C được đo từ engine) | Override SLA trong bản sao | Kết quả thực tế trên cả 20 bài |
| --- | --- | --- |
| Ngay đúng gold | `goldBudgetUsd = C` (C ≤ silver/hard gốc) | `AC`, **3 sao** |
| Ngay dưới chi phí (ngưỡng thấp hơn C 0.001 USD) | `goldBudgetUsd = C - 0.001` | `AC`, **2 sao** (rơi xuống mức silver) |
| Ngay đúng silver | `goldBudgetUsd = C - 1`, `silverBudgetUsd = C` | `AC`, **2 sao** |
| Ngay dưới ngưỡng silver | `goldBudgetUsd = C - 1`, `silverBudgetUsd = C - 0.001` | `AC`, **1 sao** |
| Ngay đúng hard budget | `hardBudgetUsd = C` | `AC` |
| Vượt hard budget 0.001 USD (ngưỡng hard = C - 0.001) | `hardBudgetUsd = C - 0.001` | `WA`, **0 sao**; reasonCode thực tế: BUDGET_EXCEEDED (15 bài), TOKEN_BUDGET_BLOWOUT (5 bài) (tùy tỉ trọng chi phí inference so với hạ tầng ở simulator.ts dòng 1133) |

Chi phí rời rạc gần ngưỡng trên SLA gốc cho từng màn:

| slug | gold (ngưỡng) | AC cost ngay ≤ gold (sao, khoảng cách) | AC cost ngay > gold (sao, khoảng cách) | silver (ngưỡng) | AC cost ≤ silver trong nhóm 2 sao | AC cost ngay > silver (sao) |
| --- | --- | --- | --- | --- | --- | --- |
| 01-viral-blog-launch | $270 | $269.25 (3★, lệch -0.75 USD) | $271 (2★, lệch +1 USD) | $310 | $307 (2★) | $313 (1★, lệch +3 USD) |
| 02-media-feed-bandwidth | $440 | $440 (3★, lệch -0 USD) | $442.75 (2★, lệch +2.75 USD) | $500 | $500 (2★) | $520 (1★, lệch +20 USD) |
| 03-cache-stampede-midnight | $510 | $490 (3★, lệch -20 USD) | $512.75 (2★, lệch +2.75 USD) | $570 | $570 (2★) | $580 (1★, lệch +10 USD) |
| 04-flash-sale-tsunami | $470 | $469.25 (3★, lệch -0.75 USD) | $471 (2★, lệch +1 USD) | $530 | $528 (2★) | $543 (1★, lệch +13 USD) |
| 05-connection-pool-apocalypse | $490 | $488 (3★, lệch -2 USD) | $493 (2★, lệch +3 USD) | $550 | $543 (2★) | $558 (1★, lệch +8 USD) |
| 06-order-outbox-reliability | $310 | $309.25 (3★, lệch -0.75 USD) | $311 (2★, lệch +1 USD) | $350 | $347 (2★) | $353 (1★, lệch +3 USD) |
| 07-friday-primary-failover | $560 | $560 (3★, lệch -0 USD) | $565 (2★, lệch +5 USD) | $640 | $635 (2★) | $643 (1★, lệch +3 USD) |
| 08-hot-tenant-sharding | $680 | $670.5 (3★, lệch -9.5 USD) | $685.5 (2★, lệch +5.5 USD) | $780 | $775.5 (2★) | $820.5 (1★, lệch +40.5 USD) |
| 09-global-realtime-leaderboard | $1050 | $1046 (3★, lệch -4 USD) | $1051 (2★, lệch +1 USD) | $1200 | $1186 (2★) | $1206 (1★, lệch +6 USD) |
| 10-rag-support-copilot | $550 | $548.572 (3★, lệch -1.428 USD) | $554.072 (2★, lệch +4.072 USD) | $620 | $619.072 (2★) | $629.072 (1★, lệch +9.072 USD) |
| 11-prompt-flood-defense | $680 | $672.062 (3★, lệch -7.938 USD) | $688.312 (2★, lệch +8.312 USD) | $760 | $752.062 (2★) | $762.062 (1★, lệch +2.062 USD) |
| 12-autonomous-agent-harness | $1650 | $1648.005 (3★, lệch -1.995 USD) | $1651.405 (2★, lệch +1.405 USD) | $1880 | $1878.005 (2★) | $1898.005 (1★, lệch +18.005 USD) |
| 13-global-static-download-hub | $380 | $380 (3★, lệch -0 USD) | $383 (2★, lệch +3 USD) | $450 | $445 (2★) | $455 (1★, lệch +5 USD) |
| 14-search-autocomplete-burst | $480 | $478 (3★, lệch -2 USD) | $483 (2★, lệch +3 USD) | $560 | $543 (2★) | $563 (1★, lệch +3 USD) |
| 15-notification-fanout-burst | $400 | $399.25 (3★, lệch -0.75 USD) | $401 (2★, lệch +1 USD) | $470 | $468 (2★) | $473 (1★, lệch +3 USD) |
| 16-payment-webhook-storm | $660 | $659.7 (3★, lệch -0.3 USD) | $663 (2★, lệch +3 USD) | $760 | $756 (2★) | $778 (1★, lệch +18 USD) |
| 17-rolling-deploy-zero-downtime | $540 | $535 (3★, lệch -5 USD) | $544.75 (2★, lệch +4.75 USD) | $620 | $610 (2★) | $625 (1★, lệch +5 USD) |
| 18-multitenant-sharded-analytics | $960 | $958.5 (3★, lệch -1.5 USD) | $980.5 (2★, lệch +20.5 USD) | $1120 | $1120 (2★) | $1150.5 (1★, lệch +30.5 USD) |
| 19-enterprise-vector-rag-scale | $1180 | $1178.665 (3★, lệch -1.335 USD) | $1183.665 (2★, lệch +3.665 USD) | $1320 | $1313.665 (2★) | $1343.665 (1★, lệch +23.665 USD) |
| 20-codereview-agent-fleet | $2050 | $2037.708 (3★, lệch -12.292 USD) | $2066.708 (2★, lệch +16.708 USD) | $2350 | $2307.708 (2★) | $2484.708 (1★, lệch +134.708 USD) |

## 10. Đề xuất mục checklist Phase 75 cho controller (không tự sửa checklist/plan)

File checklist tham chiếu là phase-75-system-curriculum.md (gitignored trong thư mục plan). Theo luật trung thực bằng chứng, bằng chứng ở đây là `measured-local-engine`, **chưa phải** chạy qua worker Go/sandbox Spring hay G6 certifier của Phase 52. Các mục đòi gắn bằng chứng engine 52/G6 hoặc kết quả người học/UI thật phải giữ mở:

| Mục checklist trong phase-75-system-curriculum.md | Đề xuất | Lý do và ghi chú ngắn gửi controller |
| --- | --- | --- |
| 1. "Đối chiếu ID, world, tiêu chí SLA, chi phí, bản dịch và tình huống vận dụng. Gắn bằng chứng engine 52 với từng revision." | **GIỮ MỞ** | Nửa đầu (ID, world, SLA, chi phí, bản dịch vi/en, scenarioBrief) đã PASS 20/20 trên manifest thật cục bộ. Nửa sau **chưa đủ để tick**: chưa gắn được bằng chứng engine 52/G6 theo từng revision — chỉ có `contractVersion = 1` + `contentDigestLf` cục bộ. Ghi chú gửi controller: cần G6/Phase 52 revision evidence trước khi tick. |
| 2. "Kiểm tra ngưỡng sao sát biên và dữ liệu công khai trước sau Submit. Thử một sơ đồ khác vẫn thỏa điều kiện và bài chuyển giao." | **ĐỦ ĐIỀU KIỆN TICK ở phạm vi local engine** (hoặc đợi G6 nếu controller siết chung cả phase) | Ngưỡng sao gold/silver/hard đã kiểm sát biên 20/20 (rời rạc + đúng bằng ±0.001 USD); dữ liệu công khai run/submit/validate/executor 0 lộ hidden wave; 20/20 topology thay thế khác reference đều AC (có thêm phương án thay thế AC thứ hai ở 20/20). Ghi chú: chưa chạy qua Spring/worker ngoài. |
| 3. "Đủ 20 màn, kết quả nhất quán, người học giải thích được đánh đổi và không xem được wave riêng." | **GIỮ MỞ** | Đủ 20 màn, kết quả tất định nhất quán 100% và 0 leak wave riêng đã chứng minh. Tuy nhiên điều kiện "người học giải thích được đánh đổi" thuộc kiểm thử người học / UI tương tác — chưa chạy (`NOT_RUN`), nên giữ mở. |
| Bàn giao 1 (Kiểm tra bàn giao): "Mỗi màn có một phương án hợp lệ và một phương án gần đạt vi phạm đúng một điều kiện. Chấp nhận nhiều cấu hình nếu cùng thỏa ràng buộc." | **ĐỦ ĐIỀU KIỆN TICK ở phạm vi local engine** | 20/20 reference hợp lệ AC/3★, 20/20 near-miss WA/0★ vi phạm đúng 1 nhóm SLA (`violatedGroups.length === 1`, reasonCode khớp; 19/20 đổi đúng 1 trường topology, 1 màn dùng manifest-mutant đổi 2 trường config và 0 node/cạnh thay đổi); 20/20 nhiều cấu hình AC. |
| Bàn giao 2: "TC-75 · Đủ 20 cặp đối chứng, 0 sai khác ngoài dung sai đã khóa. Đổi một đơn vị đo sai phải bị phát hiện trước tính sao." | **ĐỦ ĐIỀU KIỆN TICK ở phạm vi local engine** | 20/20 cặp đối chứng, golden parity 108/108 dung sai 0 và determinism byte-for-byte 2 lượt, sai đơn vị bị engine chặn (CE/0 sao hoặc ném validation) và lớp audit `assertUnitBoundaries` chặn rõ trước khi gọi engine. |
| Bàn giao 3: "Bàn giao bằng chứng — Bảng 20 màn liên kết golden độc lập, phản hồi cho người mới và biến thể không gợi ý." | **GIỮ MỞ** (chờ controller xác nhận phạm vi "độc lập") | Bảng 20 màn và đối chiếu golden bằng file vector đã đóng băng (không tự sinh golden mới) đã có. Nếu "liên kết golden độc lập" nghĩa là liên kết bằng chứng certifier độc lập G6/Phase 52 theo revision thì chưa có bằng chứng đó; ngoài ra phản hồi hiển thị thực tế trên UI cho người mới chưa kiểm tương tác. |

## 11. Phát hiện bất thường / lệch spec (ghi nhận trung thực, không sửa code nguồn)

1. **Lỗi topology trả `CE` chứ không ném từ `simulateArchitecture`:** `validateTopologySource` ném `SysDesignValidationError`, còn `simulateArchitecture` bắt lỗi topology và trả `verdict: "CE"`, `stars: 0` (còn lỗi spec ném ra ngoài). Đây là hành vi thiết kế trong simulator.ts; caller cần phân biệt khi assert.
2. **`validateSystemDesignSpec` bỏ sót kiểm biên một số trường SLA/wave:** `minAvailability`, `maxP99Ms`, `silverBudgetUsd`, `goldBudgetUsd` và các ratio trong `waves` không được kiểm biên trong `contract.ts`. Ví dụ thực nghiệm: `minAvailability: 99` pass spec validator và sinh `WA`/`0 sao` (`SLA_ERROR_RATE_EXCEEDED`) sau khi chạy mô phỏng; `readRatio: 85` trong wave cũng pass spec validator (simulator có clamp nội bộ khi tính). Lớp `assertUnitBoundaries` của audit chỉ chạy trong audit/test của bước này, chưa được nối vào luồng chấm production của engine — không tuyên bố production engine đã có lớp chặn bổ sung này.
3. **WA do fatal crash chẩn đoán mà 0 nhóm chỉ số SLA bị vượt:** một số mutant bị `WA` nhưng 4 nhóm chỉ số SLA (latency, error/availability, throughput, budget) đều không vượt — ví dụ màn 15 `mutantSolutions[0]` (`QUEUE_BACKLOG_OVERFLOW` do hàng đợi còn tồn ở tick cuối gây crash severity fatal dù tỉ lệ drop không vượt ngưỡng) và màn 19 `mutantSolutions[1]` (`CONTEXT_BUDGET_TRUNCATED` là fatal crash khiến wave fail ngay theo nhánh `waveFatal` ở simulator.ts dòng 1087–1089 trước khi xét p95/errorRate). Vì vậy `violatedGroups` thuần chỉ số có thể có độ dài 0 cho các topology WA kiểu này; module đã lọc bỏ chúng khỏi lựa chọn near-miss để mọi near-miss được chọn đều có **đúng 1** nhóm chỉ số bị vượt và `reasonCode` nhất quán.
4. **Ưu tiên `reasonCode` che lấp budget khi có fatal crash khác:** trong simulator.ts dòng 1129–1145, nếu đã tồn tại `fatalCrash` từ mô phỏng thì `finalReasonCode` là mã của crash đó ngay cả khi `monthlyCostUsd` cũng vượt `hardBudgetUsd`. Nhóm điều kiện của audit vẫn đo độc lập từng ngưỡng chỉ số để không bỏ sót nhóm chi phí bị vượt; nhờ vậy các near-miss chọn ra đều chỉ vượt đúng 1 nhóm cả khi nhìn bằng chỉ số lẫn reasonCode.
5. **Thông tin `problem.json` thô không có `id` và `revision` ở gốc**, và topology giải pháp trong `referenceSolutions`/`starterCode`/`mutantSolutions` của runtime `sysdesign_sim` được lưu dưới dạng **chuỗi JSON** (string) chứ không phải object — phải qua `validateTopologySource` hoặc `JSON.parse` đúng cách (không `JSON.stringify` hai lần chuỗi JSON). Bản audit chuẩn hóa bằng `validateTopologySource` trước khi đếm diff.
6. **`crashReport` thô chứa chi tiết wave riêng khi hidden wave fail:** đây là dữ liệu nội bộ có chủ đích cho chẩn đoán; executor thật đã lược bỏ hoàn toàn khỏi kết quả trả về. Nếu tương lai ai trả thẳng output `simulateArchitecture` cho client sẽ rò `waveId` của hidden wave trong `crashReport` — cần giữ nguyên luồng qua executor/sanitizer.
7. **Chữ "seed" trong plan vs engine thật:** engine không có PRNG seed (0 `Math.random` trong package sysdesign) — tính tất định đến từ đầu vào wave/fault cố định và hàm làm tròn `round3`.

## 12. Phạm vi `NOT_RUN` (chưa chạy — không được ghi là PASS)

- `NOT_RUN`: chấm 20 màn qua worker Go thật và sandbox Spring `:modules:...` / server Spring thật. Toàn bộ số liệu ở đây là chạy cục bộ engine TS (`measured-local-engine`).
- `NOT_RUN` / chưa đủ bằng chứng: G6 certifier độc lập và việc gắn bằng chứng engine Phase 52 theo từng revision (chỉ có startup attestation 11 checks + `runtimeDigest` cục bộ và golden vectors đã đóng băng).
- `NOT_RUN`: UI tương tác 20 màn trong trình duyệt, thao tác kéo thả studio trên UI, chấm qua HTTP API thật / cơ sở dữ liệu MongoDB thật / Redis thật, và kiểm thử với người học thật ("người học giải thích được đánh đổi").
- `NOT_RUN`: các mục Phase 70–74 (TC-70…TC-74) và gate tổng G6/G7 của chương trình — nằm ngoài phạm vi brief TC-75.

