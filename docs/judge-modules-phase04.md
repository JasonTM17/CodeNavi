# Tách máy chấm J6 và hợp đồng TC-04 offline (Phase 04)

Tài liệu này ghi phần kiểm chứng **offline** cho Phase 04: ranh giới tách bốn máy chấm J6.0–J6.5, hợp đồng giao diện dùng chung giữa Algorithm/SQL/System Design/Design Patterns, dùng lại fixture chuẩn, chống hồi quy kỳ vọng đúng/sai/biến thể, và các cổng fail-closed của TC-04 khi thiếu capability/image/runtime.

Đây **không phải** chứng nhận G4/G6, không chạy Docker, không dựng dịch vụ go-judge Linux production, không chạy staging/Spring/Mongo live và không đo J5/J4. Các phần đó được ghi rõ `NOT_RUN` trong bằng chứng.

- Audit: `infra/release/judge-modules-phase04-audit.mjs` (import an toàn; không đọc tệp môi trường, không gọi Docker).
- Bằng chứng canonical: `infra/release/judge-modules-phase04-evidence-v1.json` (JSON LF, có newline cuối, không host path/thời gian/secret).
- Test: `tests/infra/judge-modules-phase04.test.mjs` chạy lại audit trên cây hiện tại, so khớp từng byte với bằng chứng, và có bộ kiểm chứng âm tính cho từng invariant.

## 1. Trạng thái J6 theo mã nguồn hiện tại

| Mục | Trạng thái offline | Đã kiểm chứng | Còn mở / chưa làm |
| --- | --- | --- | --- |
| J6.0 | `VERIFIED_OFFLINE` | `evidence-identity.ts` dùng chung cho kiểm tra commit/digest; không còn import chéo giữa bốn track kể cả qua facade tái xuất; 0 chu trình import trong `apps/api/src/executors/`; bốn facade gốc mỏng và cùng tham chiếu API với module track; đủ tệp tách của bốn track và Python SQL. | Không có phần offline bị thiếu; chứng nhận runtime thật thuộc G6. |
| J6.1 | `VERIFIED_OFFLINE` | `case-plan.ts` và `registration.ts` đã tách khỏi `executor.ts`; ba mode `stdin_stdout`/`function`/`class_sequence` + custom run pass kiểm tra kiểu trước khi dùng tài nguyên; lỗi compile giữ `CE` không chạy/dọn artifact; hủy sau compile dọn đúng một lần; lỗi giữa hai ca giữ verdict + số ca đã chạy; mất xác nhận dọn ném `WORKER_CLEANUP_UNCONFIRMED`; custom run sai vẫn không có AC/điểm. | Chạy thật trên go-judge Linux vẫn thuộc G6. |
| J6.2 | `VERIFIED_OFFLINE_NODE_AND_PYTHON_CONTRACT` | Node tách `certificate.ts` + `protocol-adapter.ts`; từ chối danh tính worker lệch trước khi ghi kết quả; hợp đồng hủy gửi đủ danh tính; lỗi vận chuyển báo dọn chưa xác nhận; chứng nhận SQL kiểm digest/commit/source tree/gate/cổng native và môi trường Linux unix-socket. Python có `parse_job` tách khỏi vòng thực thi, nhận đúng job do Node tạo, cùng digest bộ dữ liệu, từ chối tập ẩn ở purpose `run`, từ chối digest lệch; 14/14 fixture comparator Python đạt. | Chưa chạy PostgreSQL/MySQL thật trong audit này (đã có bằng chứng Docker Phase 16 riêng, không thay thế bằng chứng G6). |
| J6.3 | `PARTIAL_OPEN_SIMULATOR_TICK_GROUPS` | Tách `startup-attestation.ts` (11/11 kiểm tra khởi động) và `simulation-primitives.ts` (chi phí, fault, timeline, pricing AI); 20 golden vector khớp đủ 20 reference + 20 starter + 68 biến thể; hai kịch bản cùng wave công khai nhưng khác wave ẩn cho kết quả chấm khác mà preview công khai (`summary`, `nodeLoad`, `bottleneckNodeId`) giống nhau và không lộ id ẩn; executor trả `SE INVALID_RUNTIME_MODE` khi sai runtime và `ABORTED` khi hủy trước khi chạy. | `packages/judge-sysdesign/src/simulator.ts` vẫn là một tệp lớn (1255 dòng); chưa tách vòng tính theo tick/nhóm lưu lượng/AI thành module riêng. |
| J6.4 | `PARTIAL_OPEN_ANALYZER_AND_HARNESS_INTERNAL_SPLIT` | Tách `local-port.ts`, `gojudge-client.ts`, `preview.ts`, `sandbox-errors.ts` khỏi `executor.ts`; facade/coordinator giữ tương thích. Duyệt 15 bài × 4 runtime = 60 tổ hợp: 60/60 reference đạt cấu trúc, 60/60 starter sai cấu trúc, 120 biến thể (67 biến thể trượt cấu trúc, 53 biến thể vẫn qua cấu trúc để chấm hành vi); sinh 120 harness run/submit không nhúng nonce vào tệp; parser từ chối nonce lạ, thiếu DONE, khung trùng, phase C trong `run`, JSON lỗi. Executor đúng AC/WA/CE, hủy trước/dừng giữa chạy, ưu tiên lỗi dọn, sandbox chưa cấu hình trả `SE SANDBOX_NOT_CONFIGURED`, preview `run` ẩn phase C. | `structural-analyzer.ts` (1239 dòng) và `harness.ts` (575 dòng) chưa tách nội bộ theo nhóm ngữ pháp/sinh driver như kế hoạch J6.4; chưa chạy live harness trong sandbox. |
| J6.5 | `OFFLINE_SUITES_PRESENT_LIVE_BEFORE_AFTER_NOT_RUN` | Đủ bộ test theo bảng J6.5 (dùng chung, Algorithm, SQL, System Design, Patterns) và đã chạy các nhóm offline liên quan trong phiên này. | So sánh trước/sau trên cùng fixture/phiên bản đề khi đổi mã, G4/G6/E05/E16 live: `NOT_RUN`. |

## 2. Hợp đồng dùng chung và ma trận chứng nhận

- Bảng `MODE_RUNTIMES` hiện có 6 mode, 19 cặp mode/runtime: Algorithm 12 (`stdin_stdout`/`function`/`class_sequence` × 4 runtime), SQL 2 (`postgresql`/`mysql`), System Design 1 (`sysdesign_sim`), Design Patterns 4.
- Danh mục nội dung có đúng 272 khóa duy nhất theo manifest: Algorithm 128 cặp / 32 bài, SQL 64 cặp / 32 bài, System Design 20 cặp / 20 bài, Design Patterns 60 cặp / 15 bài. Runtime `c` không bật.
- Mô phỏng C17 chỉ trong bộ nhớ thêm đúng 4 cặp trên 4 bài thí điểm (Algorithm 132 cặp, tổng 276); không sửa manifest, không bật cờ C trong bảng runtime.
- Đăng ký thử bằng chứng tổng hợp (không phải chứng nhận thật) cho đủ 19 khóa; mọi descriptor đều có đủ trường chung `version`, `runtimeDigest`, `verified`, `cancellationSafe`, `evidenceRef`, `execute`; gọi dispose gỡ hết đăng ký. Các ca thiếu cấu hình/chứng nhận đều fail-closed và đăng ký 0 khóa.
- Kết quả bốn track được kiểm tra cùng một bộ luật hình dạng: verdict hợp lệ, reason code hợp lệ, `timeMs`/`memoryKiB` hữu hạn không âm (`memoryKiB` được phép vắng khi adapter SQL chưa có số đo tin cậy), `passed`/`total` trong trần và `passed <= total`; custom run không sinh điểm/AC và không lẫn trường của bài chấm thường.

## 3. TC-04 phần kiểm chứng được offline

- **Thiếu image không biến thành lỗi học viên:** với fixture `job-v1` và 6 mã hạ tầng (`SANDBOX_TIMEOUT`, `CLEANUP_FAILED`, `IMAGE_MISSING`, `GOJUDGE_UNAVAILABLE`, `SQL_WORKER_UNAVAILABLE`, `CAPABILITY_UNAVAILABLE`), verdict `SE` được nhận 6/6; toàn bộ 42 tổ hợp mã hạ tầng × verdict không phải `SE` (gồm `WA`, `CE`) bị từ chối.
- **Thiếu capability đúng tổ hợp:** trên cả 19 cặp mode/runtime, bỏ đúng một capability khỏi bản đồ thì cặp đó bị chặn 19/19; 50/50 cặp runtime anh em khác trong cùng mode vẫn hợp lệ; revision có nhiều runtime bị chặn nếu thiếu bất kỳ runtime nào; lệch digest runtime cũng bị chặn.
- **Fail-closed khi chưa đủ hạ tầng:** Algorithm/Pattern thiếu cấu hình khi bật sẽ ném lỗi lúc đăng ký và đăng ký 0 khóa; SQL thiếu chứng nhận đăng ký 0 khóa; System Design lỗi self-attestation từ chối đăng ký; port sandbox chưa xác minh bị từ chối trước khi compile; SQL sai dialect bị từ chối trước khi gọi worker; Pattern chưa cấu hình sandbox trả `SE`; System Design sai runtime trả `SE`.
- **Lớp HTTP admission:** test hiện có `tests/api/degradation.test.ts` (chạy trong phiên này: 7/7 pass) xác nhận revision thiếu capability sống bị trả 503 `CAPABILITY_UNAVAILABLE` và không ghi record/task/operation nào; đây là bằng chứng offline tại MemoryStore, không phải Docker staging.
- **Chưa chạy thật:** xóa image Docker khỏi máy và kiểm tra job bị chặn trên container là `NOT_RUN` (`dockerMissingImageLive: "NOT_RUN"`).

## 4. Ranh giới NOT_RUN

`g4Live`, `g6Certification`, `j4Certification`, `j5FairnessMeasurements`, `liveMultiRuntimeCertification`, `dockerMissingImageLive`, `linuxGoJudgeService`, `staging`, `springLive`, `javaRuntimeAlgorithmPatterns`, `browserUi`, `githubActionsCi` đều là `NOT_RUN`/`NOT_RUN_SPRING_LIVE`/`NOT_RUN_CI` trong bằng chứng. Chứng nhận sandbox Linux Docker cục bộ trước đây nằm ở [đối chiếu Phase 16](linux-judge-parity-phase16.md), không được dùng để tick G6 hoặc thay bằng chứng production.

## 5. Kiểm chứng âm tính

`tests/infra/judge-modules-phase04.test.mjs` cố ý làm hỏng các invariant để chắc chắn bộ kiểm tra thực sự đỏ khi hợp đồng bị phá:

- Import chéo track/facade hoặc package nhập ngược vào app phải bị phát hiện.
- Kết quả executor sai verdict/reason, thời gian/bộ nhớ âm, `passed > total`, custom run có điểm hoặc thiếu `runOutput` phải bị từ chối.
- Bằng chứng bị sửa thành `G6=PASS`, `Docker=PASS`, có import chéo, mất cleanup-unconfirmed, lệch digest Node↔Python, lộ dữ liệu ẩn, nhúng nonce vào harness, núp trạng thái hoàn tất J6.3/J6.4 khi tệp lớn còn nguyên, thiếu đăng ký, bật C17 âm thầm, cho `WA` khi thiếu image, hoặc không chặn cặp thiếu capability đều phải làm `collectInvariantFailures` trả lỗi tương ứng.

## 6. Lệnh đã chạy trong phiên offline

- `node infra/release/judge-modules-phase04-audit.mjs` — PASS, ghi lại bằng chứng canonical.
- `node --test tests/infra/judge-modules-phase04.test.mjs` — PASS 10/10.
- `node --test tests/infra/folder-layout.test.mjs tests/infra/service-boundaries.test.mjs` — PASS 33/33.
- `node --test tests/algorithm/worker-boundaries.test.ts tests/algorithm/algorithm.test.ts tests/algorithm/custom-run.test.ts tests/algorithm/mode-runtime-registry.test.ts` — PASS 95/95.
- `node --test tests/algorithm/catalog.test.ts` — PASS 33/33.
- `node --test tests/infra/sql-adapter.test.ts` — PASS 10/10.
- `node --test tests/sysdesign/engine.test.ts tests/sysdesign/oracle.test.ts tests/sysdesign/golden.test.ts` — PASS 24/24.
- `node --test tests/patterns/catalog.test.ts` — PASS 16/16.
- `node --test tests/patterns/patterns.test.ts` — PASS 11/11 khi liên kết gói `@codenavi/*` trỏ về chính worktree (với `node_modules` dùng chung trỏ checkout chính, so sánh tham chiếu giữa hai bản module sẽ báo lỗi môi trường).
- `node --test tests/infra/judge-key-parity-tc52.test.mjs tests/infra/certification-scripts.test.mjs` — PASS 16/16.
- `node --test tests/api/degradation.test.ts` — PASS 7/7.
- Bộ Python SQL (`python -B -m unittest discover -s tests/sql`) với virtualenv chính read-only — OK, 109 test, 8 bỏ qua theo điều kiện driver/Docker.

Ghi chú môi trường: `npm run check` phần `check.mjs` (syntax, boundary, chu trình, strict type) đạt; phần quét toàn bộ liên kết tài liệu trong worktree báo 3 tham chiếu có sẵn do worktree không mang thư mục kế hoạch và bản dựng web, không do tệp Phase 04 này gây ra; quét trực tiếp hai tệp tài liệu mới/cập nhật đều đạt.
