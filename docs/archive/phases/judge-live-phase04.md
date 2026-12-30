<!-- layout: historical -->

# Máy chấm thật trên container Linux cục bộ và TC-04 thiếu image (Phase 04/52)

Tài liệu này ghi bằng chứng **thực chạy** cho phần kiểm chứng Phase 04/TC-04 và Phase 52 trên các container Linux cục bộ (Docker Desktop trên Windows): một container `go-judge` v1.14.0 được khởi động từ image local đã ghim digest `codenavi-sandbox` để chạy ma trận Algorithm, ma trận Design Patterns đầy đủ và bộ golden/engine System Design; đồng thời kiểm tra fail-closed khi image/runtime tham chiếu bị thiếu.

Phạm vi: **container Linux cục bộ**, không phải dịch vụ go-judge Linux production, không phải cô lập cgroup/seccomp cấp host production, không phải chứng nhận G4/G6 hay J4/J5, không chạy SQL worker full matrix. Các phần đó giữ `NOT_RUN` / `NOT_RUN_EXTERNAL_SANDBOX` trong bằng chứng.

- Audit: `infra/release/judge-live-phase04-audit.mjs` (import an toàn, không đọc `.env*` hay `plans/`; chỉ gọi `git rev-parse HEAD` để truyền commit cho runner hiện có; không xóa/pull/tag image, không đụng container lạ, không dùng cổng 8888).
- Bằng chứng canonical: `infra/release/judge-live-phase04-evidence-v1.json` (JSON LF, có newline cuối, không chứa host path/ID container/cổng ngẫu nhiên/timestamp/thời lượng).
- Test: `tests/infra/judge-live-phase04.test.mjs` chạy lại audit thật, so khớp từng byte bằng chứng canonical, kiểm tra các bất biến ngữ nghĩa và bộ kiểm chứng âm tính (tamper detection).

## 1. Ảnh local và sandbox go-judge thật

| Vai trò | Tham chiếu ghim (repoDigest) | Image ID |
| --- | --- | --- |
| Sandbox go-judge | `codenavi-sandbox@sha256:7f5dbe947b0999af0803ecb49c597bd4d5ab7e7b694b63ed1e21066ea2bc44f1` | `sha256:7f5dbe947b0999af0803ecb49c597bd4d5ab7e7b694b63ed1e21066ea2bc44f1` |
| SQL worker | `codenavi-sql-worker@sha256:fc0875ffa6ccba0f28100352368566e61cf3dd218f8cea982f9907c2ef6b38e7` | `sha256:fc0875ffa6ccba0f28100352368566e61cf3dd218f8cea982f9907c2ef6b38e7` |
| PostgreSQL 17 | `postgres@sha256:00bac32e99d4924150fa2a55aa5ae7ef0cea493b04f9484af55219ca20152a57` | `sha256:00bac32e99d4924150fa2a55aa5ae7ef0cea493b04f9484af55219ca20152a57` |
| MySQL 8.4 | `mysql@sha256:40cbe63f35f4ebcf8261d4bf3eceabce8a7d0043fef38b36315206a0c91a60ea` | `sha256:40cbe63f35f4ebcf8261d4bf3eceabce8a7d0043fef38b36315206a0c91a60ea` |

Container dịch vụ go-judge được tạo riêng với tiền tố `codenavi-tc04live-`, nhãn theo lượt chạy, chỉ publish cổng loopback ephemeral cho HTTP `5050` và monitor `5052` (không dùng `8888`). Container chạy `--privileged --cgroupns host` và mount `/sys/fs/cgroup:/sys/fs/cgroup:rw` **chỉ** để tiến trình go-judge tạo được cgroup lồng cho khách; bản thân lệnh khách chạy dưới cấu hình go-judge đã kiểm tra: `buildVersion` = `v1.14.0`, `cgroupType` = 2, controllers `cpu`/`cpuset`/`memory`/`pids`, `seccomp` = true, `fixSymlinkEscape` = true. Bộ kiểm tra tài nguyên của Algorithm cũng xác nhận `egress` bị chặn trong khách. Đây vẫn là cô lập mức container Docker Desktop cục bộ, không phải chứng nhận host Linux production.

## 2. TC-04 · Thiếu image/runtime phải chặn đúng tổ hợp

- **Image thiếu (tham chiếu digest cố ý sai):** audit lấy repoDigest của `codenavi-sandbox` hiện có rồi đảo nibble cuối thành một tham chiếu digest không tồn tại. `docker image inspect` trả mã khác 0; `docker create --pull=never` trả mã khác 0, không in ID container, không tạo container nào, thông báo thuộc lớp `no-such-image`; tham chiếu vẫn vắng mặt sau kiểm tra; 4 image local giữ nguyên ID và repoDigest trước/sau (không pull/tag/xóa image).
- **Luồng chấm local bị chặn:** khi container chấm không khởi động được từ image thiếu, không có capability `stdin_stdout:python`. Gửi bài qua HTTP thật của `createApp` (MemoryStore, fixture đã publish) trả `503 CAPABILITY_UNAVAILABLE`, không trả record handle, 0 bản ghi ở `records`, `tasks`, `codenavi.operations`, `codenavi.admission.locks`, không sinh verdict. Đối chứng dương: chỉ thêm executor thật nối tới container go-judge sống của cùng lượt, cùng request được nhận `202` (1 record, 1 task) và chạy trực tiếp cho `AC` 1/1.
- **Runtime thiếu / không hợp lệ:** với container go-judge thật, executor Algorithm nhận `runtimeId` lạ (`rust`) trả `SE` (`EXECUTION_SYSTEM_ERROR`), không phải AC/WA/CE; executor Algorithm nối endpoint không tồn tại (tương đương dịch vụ chấm không khởi động được) cũng trả `SE` (`EXECUTION_SYSTEM_ERROR`). Executor Design Patterns với endpoint chết trả `SE` (`PATTERN_EXECUTION_ERROR`), chưa cấu hình sandbox trả `SE` (`SANDBOX_NOT_CONFIGURED`), runtime lạ bị từ chối trước khi chạy (`Invalid design_pattern job specification`). Hợp đồng `contracts` từ chối runtime lạ `UNKNOWN_RUNTIME` và cặp mode/runtime sai `RUNTIME_MODE_MISMATCH`. Tất cả verdict của các nhánh bị chặn đều là `SE` — không có WA/CE/success.
- **Luồng SQL local với image thiếu:** gọi thật `preflight`/`Slot.__enter__` của worker SQL trong `workers/sql/src` với digest PostgreSQL bị đảo nibble cuối: `preflight` trả `available=false`, `reasonCode=CONTAINER_CONTROL_ERROR`; `Slot` không vào được (`slotEntered=false`), ném `ConfigurationError` mã `CONTAINER_CONTROL_ERROR`, verdict `SE`. Đối chứng dương với digest PostgreSQL thật trả `available=true` và `imageId` khớp digest.

## 3. Ba bộ chấm thật trong container Linux

| Bộ chấm | Phạm vi chạy | Kết quả đo | Ghi chú |
| --- | --- | --- | --- |
| Algorithm | Ma trận live hiện có (`tests/algorithm/live-matrix.ts`) ở phạm vi bounded canonical: 3 bài `01-`/`08-`/`17-` × 4 runtime = 12 cặp (12 reference + 12 mutant = 24 run; 3 mode `stdin_stdout`/`function`/`class_sequence`), cộng 12 ô custom Run, 8 kiểm tra tài nguyên và hủy | `status=pass`, `executedPairs=expectedPairs=12`, `missingPairs=0`; `cpp`/`python`/`java`/`javascript` đều chạy reference + mutant; custom Run không sinh verdict/điểm; tài nguyên `case-reset`, `cpu-timeout`, `egress`, `environment`, `exception`, `memory`, `output`, `wall-timeout` đạt; hủy được xác nhận `< 5000 ms` | Toàn bộ 32 bài / 128 cặp (và bản đầy đủ 128 reference + 128 mutant) được ghi `NOT_RUN` trong bằng chứng canonical bounded này; chạy đầy đủ bằng `CODENAVI_ALGORITHM_ALL=1` trên cùng ma trận khi cần |
| Design Patterns | Ma trận đầy đủ hiện có (`tests/patterns/gojudge-matrix.ts`, dry-run để không đòi worktree sạch; mọi assertion chấm điểm vẫn chạy) trên 15 bài × 4 runtime = 60 cặp, 4 worker | `status=pass`: 60/60 reference submit AC, 60/60 reference run AC, 120/120 mutant WA; 5 ca tài nguyên (TLE/MLE/OLE/RE/CE) đạt; hủy trước/giữa lượt đạt; 0 artifact sót | Đầy đủ 60 cặp Phase 52 trên go-judge thật |
| System Design | `node --test --test-reporter=tap tests/sysdesign/golden.test.ts tests/sysdesign/engine.test.ts` | 22/22 test đạt, 0 fail; bộ golden có 20 level, 20 reference, 20 starter, 68 mutant | Simulator chạy trong tiến trình Node, không cần sandbox |

Lưu ý trung thực: ma trận Algorithm canonical chỉ là **tập con bounded** 3 bài/12 cặp (nhãn `fullMatrix=false`, có `notRun` nêu rõ 32 bài/128 cặp); Design Patterns mới chạy **đầy đủ** 60 cặp. Bằng chứng này không thay thế chứng nhận G6/G4 hay báo cáo chứng nhận sạch commit của `certify-*`.

## 4. Dọn dẹp tài nguyên

- Audit tạo đúng 1 container (container go-judge), 0 network; container bị xóa bằng ID chính xác đã theo dõi và quét theo nhãn lượt chạy trong `finally`; sau dọn còn 0 container, 0 network, thư mục tạm đã xóa.
- Không dùng cổng `8888`; không chạm container/image lạ; không `docker pull`, `tag`, `rmi`, `prune`; mọi thao tác tạo container thiếu image dùng `--pull=never`.

## 5. Ranh giới NOT_RUN và kiểm chứng âm tính

- `NOT_RUN`: dịch vụ go-judge Linux production, cô lập cgroup/seccomp/namespace cấp host production (`NOT_RUN_EXTERNAL_SANDBOX`), G4 live, chứng nhận G6, J4, đo công bằng J5, ma trận đầy đủ SQL worker 64 cặp, staging, Spring live (`NOT_RUN_SPRING_LIVE`), CI GitHub Actions (`NOT_RUN_CI`), nghiên cứu người dùng (`NOT_RUN_HUMAN_STUDY`), UI trình duyệt, MongoDB production.
- Kiểm chứng âm tính trong test: cố ý sửa bằng chứng (đổi trạng thái/cặp bài, cho verdict WA/CE/AC ở nhánh bị chặn, cho admission 200/ghi record, đổi `pullPolicy`, tạo container/để sót container, dùng cổng 8888, nâng ranh giới G6 thành PASS, chèn host path/timestamp/Bearer/mật khẩu) đều phải làm `collectInvariantFailures` trả lỗi tương ứng.

## 6. Lệnh đã chạy trong phiên này

- `node infra/release/judge-live-phase04-audit.mjs` — PASS, ghi bằng chứng canonical.
- `node --test tests/infra/judge-live-phase04.test.mjs` — PASS (audit thật + so khớp canonical + tamper detection).
- `node --test tests/infra/folder-layout.test.mjs` — PASS 13/13.
- `node infra/scripts/gates/check.mjs` — PASS (syntax, boundary, cycle, strict type).
- `node infra/scripts/gates/check-doc-links.mjs docs/judge-live-phase04.md docs/README.md` — PASS (liên kết tài liệu đích).
