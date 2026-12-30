<!-- layout: historical -->

# SQL 64 cặp dialect và System Design 20 bài trên container thật (Phase 52 / Phase 04)

Trạng thái: **đã chạy thật local, SQL đạt 64/64 chứng nhận sau sửa 4 manifest (`3afcde5`)** — 64/64 cặp SQL được thực thi trên PostgreSQL 17.12 + MySQL 8.4.13 thật, **64/64 cặp đạt cổng chứng nhận TC-63** (`uncertifiedPairs = []`, oracle `AC` `282/282`, mutant `WA` `64/64`). Trước đó mốc lịch sử `c7a9a6a` ghi nhận `58/64` với 6 lỗi nội dung/dialect (đã sửa ở `3afcde5`). System Design đạt **20/20** trên Node golden vector và **20/20** trên Go simulator chạy trong container Linux.

- Phạm vi: `LOCAL_DOCKER_DESKTOP_WINDOWS_LOOPBACK_PG17_MYSQL84_SYSDESIGN_GO_CONTAINER_AND_NODE`.
- Audit: `infra/release/sql-sysdesign-live-phase52-audit.mjs` (import an toàn, không đọc `plans/` hay `.git`, không dùng cổng `8888`).
- Bằng chứng canonical: `infra/release/sql-sysdesign-live-phase52-evidence-v1.json` (LF, newline cuối, không đường dẫn host/mật khẩu/container ID/cổng ngẫu nhiên/timestamp/thời gian đo).
- Test tái lập + kiểm soát âm/tamper: `tests/infra/sql-sysdesign-live-phase52.test.mjs` (chạy lại audit thật, so byte-for-byte với bằng chứng đã commit, 0 test bỏ qua).
- Test Go bổ sung: `workers/go-runner/internal/sysdesign/phase52_parity_test.go` (chạy đủ 20 bài published, đối chiếu golden vector, xuất tóm tắt cho container).

## 1. Ảnh local và container

| Vai trò | Ảnh ghim | Ghi chú |
| --- | --- | --- |
| PostgreSQL 17 | `postgres@sha256:00bac32e99d4924150fa2a55aa5ae7ef0cea493b04f9484af55219ca20152a57` | server `17.12 (Debian 17.12-1.pgdg13+1)`, psycopg `3.3.9` |
| MySQL 8.4 | `mysql@sha256:40cbe63f35f4ebcf8261d4bf3eceabce8a7d0043fef38b36315206a0c91a60ea` | server `8.4.13`, PyMySQL `1.2.4` |
| Sandbox Go | `codenavi-sandbox@sha256:7f5dbe947b0999af0803ecb49c597bd4d5ab7e7b694b63ed1e21066ea2bc44f1` | container Linux `--network none --read-only --cap-drop ALL --security-opt no-new-privileges --pids-limit 128 --memory 512m --cpus 1` |

- Hai container DB riêng (một PostgreSQL, một MySQL) tên tiền tố `codenavi-tc52live-`, chỉ publish `127.0.0.1` cổng ephemeral, từ chối nếu cổng là `8888`. Dọn bằng đúng container ID trong `finally`; 3 container do audit tạo (2 DB + 1 sandbox Go) bị xóa đúng ID, còn lại 0 container cùng prefix/nhãn run.
- Không chạm container/ảnh có sẵn: ID tạo mới được kiểm khác baseline; audit chỉ xóa ID của chính mình (và các slot `execute_job` tự dọn; kiểm `slotContainersLeftAfterRun = 0`).
- Thư mục tạm bị xóa, 0 file `.pyc` mới, không dùng cổng `8888`.

## 2. SQL: 32 bài x 2 dialect = 64 cặp

Mã Python thật `codenavi_sql` (policy sqlglot 30.35.0, driver psycopg/PyMySQL, comparator, `execute_job`) chạy trên Python 3.12.13 với đúng gói trong venv của worker; mỗi cặp dùng manifest thật (`content/problems/sql`), nạp lại schema/database sạch trước từng dataset và kiểm tập bảng DDL khớp tuyệt đối. Cổng chứng nhận giống `evaluate_pair_certification` của TC-63: oracle phải AC toàn bộ dataset; mutant không được AC và phải có ít nhất một WA (`RESULT_MISMATCH`).

Kết quả thực đo (64/64 cặp chạy, 282/282 lượt dataset oracle, 64/64 mutant):

| Chỉ số | PostgreSQL | MySQL | Tổng |
| --- | --- | --- | --- |
| Cặp thực thi | 32 | 32 | 64 |
| Cặp được chứng nhận | 32 | 32 | **64/64** |
| Oracle AC toàn bộ | 32 | 32 | 64 |
| Mutant WA (bị bắt đúng) | 32 | 32 | 64 |
| Mutant bị từ chối không-AC (gồm RE) | 32 | 32 | 64 |
| Lượt dataset oracle | 141 | 141 | 282 |

Phân bố verdict: oracle `AC=282`; mutant `WA=64` (`uncertifiedPairs=[]`).

Cross-check `execute_job` thật trên bài `01-paid-orders` (mục `submit`, 4 dataset, slot container thật do `Slot` tạo/dọn): cả hai dialect đều `AC/ACCEPTED`, `passed 4/4`, `lifecycle=finished`, `slotContainersLeftAfterRun=0`.

### Lịch sử 6 cặp từng bị chặn tại mốc `c7a9a6a` (đã sửa ở commit `3afcde5`)

| Cặp | Bài | Lý do chặn trước sửa | Cách sửa đã kiểm chứng live |
| --- | --- | --- | --- |
| `81:mysql` | `22-session-segmentation` | `ORACLE_NOT_ACCEPTED` (`COLUMN_TYPE_MISMATCH`) | Bọc `CAST(SUM(...) AS SIGNED)` cho `referenceSolutions.mysql` và `mutantSolutions.mysql` → `AC` 5/5, mutant `WA`. |
| `91:mysql` | `32-sla-breach-minutes` | `ORACLE_NOT_ACCEPTED` (`COLUMN_TYPE_MISMATCH`) | Bọc `CAST(SUM(...) AS SIGNED) AS breached` cho `referenceSolutions.mysql` và `mutantSolutions.mysql` → `AC` 5/5, mutant `WA`. |
| `84:postgresql` | `25-yoy-growth-rate` | `NO_EXPECTED_MUTANT_REJECTION` (`RE` chia 0) | Đổi mutant bỏ điều kiện năm liền kề (`year_num - LAG(year_num) = 1`) và giữ guard chia 0 → `AC` 5/5, mutant `WA`. |
| `84:mysql` | `25-yoy-growth-rate` | `WRONG_VARIANT_PASSED` (MySQL `/0 → NULL`) | Cùng mutant khoảng trống năm như trên → `AC` 5/5, mutant `WA`. |
| `87:postgresql` | `28-bom-cost-rollup` | `WRONG_VARIANT_PASSED` (`UNION` không gặp tuple trùng) | Thêm testcase ẩn `edge-5` hình thoi đối xứng (`(4, 6, 2)` × 2: `64.00` vs `34.00`) → `AC` 6/6, mutant `WA`. |
| `87:mysql` | `28-bom-cost-rollup` | `WRONG_VARIANT_PASSED` | Cùng `edge-5` hình thoi đối xứng → `AC` 6/6, mutant `WA`. |

Ghi chú phạm vi SQL: audit dùng một container thật riêng cho mỗi dialect và reset schema/database sạch trước từng dataset (kiểm tập bảng khớp DDL), không tạo 64 container riêng cho 64 cặp như mô hình opt-in của TC-63; cross-check `execute_job` dùng slot container riêng thật cho từng dataset. Chứng nhận production Linux / G6 / Spring live vẫn `NOT_RUN`.

## 3. System Design: 20/20 bài

- Node `packages/judge-sysdesign/src/index.ts` chạy lại 20/20 bài published: reference `AC` 20/20, starter `WA` 20/20, 68/68 mutant `WA`, 20/20 reference purpose `run` khớp `tests/sysdesign/golden-vectors.json` (gồm cả `previewDigest`/`crashDigest`); chạy lặp cho cùng kết quả.
- Go simulator (`workers/go-runner/internal/sysdesign`) build `linux/amd64` và chạy **tất cả 20 bài** trong container `codenavi-sandbox` (quan sát `uname -s = Linux`, exit 0). So từng quyết định với Node: 20/20 bài, 20/20 reference, 20/20 starter, 20/20 reference purpose `run`, 68/68 mutant khớp (các trường quyết định: `verdict`, `reasonCode`, `stars`, `monthlyCostUsd`, `sloMet`, `nodeCount`, `overloadedCount`, `firstCrash`, `purpose`). Go không tính lại `previewDigest`/`crashDigest` của Node; đó là ranh giới so sánh.

## 4. Kiểm soát âm, tamper và ranh giới chưa chạy

- Test kiểm cổng chứng nhận: mutant AC bị chặn `WRONG_VARIANT_PASSED`; oracle rỗng/WA/SE bị chặn; không có mutant bị chặn; chỉ RE/CE không thỏa WA; đầu vào không bị đột biến.
- Test tamper: sửa verdict oracle/mutant, xóa/trùng cặp, đổi tổng `pairsCertified`, xóa mục uncertified, sửa `comparisonReasonCode`, sửa cờ certified của cặp lỗi, sửa cross-check, sửa verdict/reference hoặc `goMatchesNode`/`problemsMatched` System Design, sửa cleanup/boundaries — tất cả bị `validateParityEvidence` từ chối.
- `NOT_RUN`: dịch vụ go-judge Linux production; cô lập cgroup/seccomp/namespace cấp host production (`NOT_RUN_EXTERNAL_SANDBOX`, `productionIsolationEvidence=false`); Spring live; chứng nhận G6; GitHub Actions CI; nghiên cứu người dùng; UI trình duyệt; parity runtime Algorithm/Patterns.
- Không dùng container `codenavi-sql-worker` làm runtime cho audit này (đã kiểm ảnh local nhưng mã SQL chạy trên Python host với đúng gói venv); muốn chạy trong container worker cần bổ sung biến thể harness riêng.
- Go container chỉ là cô lập mức Docker Desktop, không phải host Linux production.

## 5. Lệnh kiểm chứng

```sh
node infra/release/sql-sysdesign-live-phase52-audit.mjs
node --test tests/infra/sql-sysdesign-live-phase52.test.mjs
```

Đặt `CODENAVI_SQL_PYTHON` trỏ tới Python có `psycopg`, `PyMySQL`, `sqlglot` nếu không dùng `.venv` sẵn có của repo. Bằng chứng sinh lại phải khớp byte-for-byte với `infra/release/sql-sysdesign-live-phase52-evidence-v1.json`.
