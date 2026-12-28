# Phase 07 · O6 — Kiểm soát mã trùng và dùng lại công cụ/kiểm thử

Ngày ghi: 2026-12-28 · Phạm vi: O6.A, O6.B, O6.C (offline) · Bằng chứng máy đọc: [`infra/release/phase07-o6-reuse-evidence-v1.json`](../infra/release/phase07-o6-reuse-evidence-v1.json)

> Trạng thái: **đạt phần offline đã nêu dưới đây**, chưa đóng Phase 07. Mọi bước staging, host E2E, CI, Prometheus/Alertmanager và khóa bản ứng viên đều **NOT_RUN** trong lượt này.

## 1. Kết luận theo hạng mục

| Hạng mục | Kết quả offline | Phần chưa chạy |
| --- | --- | --- |
| O6.A · công cụ đo mã trùng, bộ chạy lệnh chung, điều kiện từng môn | Có công cụ chỉ đọc `infra/scripts/gates/duplication-baseline.mjs`; bộ chạy argv chung `infra/scripts/lib/command-runner.mjs`; luồng chứng nhận sandbox dùng chung `infra/scripts/certify/certify-common.mjs`; Algorithm/Pattern giữ điều kiện riêng, SQL giữ luồng async/mount/nội dung riêng; thử bằng fake runner, không chạy Compose | Chứng nhận thật trên Linux/Docker/GoJudge (G6); dự án có khoảng trắng thật trong môi trường Compose; CI |
| O6.B · bốn phép kiểm tra đối soát, mã thoát, báo cáo đã lọc | Tách `infra/scripts/ops/reconcile-checks.mjs`: bốn phép kiểm tra chỉ đọc, lập chỉ mục dùng chung, một mốc thời gian, báo cáo lọc theo allowlist và ánh xạ mã thoát; giữ nguyên CLI và export cũ của `reconcile-data.mjs` | E14 với MongoDB thật; `--mongo` không có URL chỉ chứng minh nhánh NOT_RUN mã 3 |
| O6.C · dùng lại fixture và trình duyệt, giữ kỳ vọng độc lập | Factory chung `tests/api/fixtures/app-fixtures.ts` được `admin-operations.test.ts` và `authorization-matrix.test.ts` dùng; `tests/e2e/browser-setup.mjs` được `catalog-browser.mjs`, `studio-browser.mjs`, `pages-contrast.mjs` dùng; khẳng định quyền/trường cấm/vị trí bằng chứng vẫn ở từng suite | Chạy Chromium thật trên host cho các bộ browser (host E2E NOT_RUN); các bộ browser khác chưa chuyển |

## 2. O6.A — đo mã trùng, bộ chạy lệnh chung và điều kiện từng môn

### 2.1. Đo mã trùng (chỉ đọc)

- Công cụ: [`infra/scripts/gates/duplication-baseline.mjs`](../infra/scripts/gates/duplication-baseline.mjs). Công cụ bỏ qua `.env*` trước khi đọc, chỉ quét các đuôi mã trong `apps/`, `packages/`, `workers/`, `infra/`, `tests/`, `content/` và tệp Docker; đầu ra chỉ gồm đường dẫn tương đối, khoảng dòng, mã nhóm băm và số đếm, không chứa mã nguồn thô.
- Hai lớp đo tách riêng, không cộng thành một “tỷ lệ trùng”: cửa sổ văn bản 6 dòng sau khi lọc chú thích/import/dòng rỗng (tối thiểu 150 ký tự, khối dài nhất mỗi cặp tệp); thân hàm JS/TS từ 6 dòng qua TypeScript parser, giữ loại nút, tên định danh và chữ literal chuỗi/số.
- Hỗ trợ `--baseline <json>` để chỉ báo nhóm mới so với mốc; mục mốc có thể mang `decision`, `owner`, `reason`, `testCase`. Mẫu thử: khối trùng, hai hàm cùng thân khác tên/chính sách, hai đoạn không liên quan, literal khác bị tách, quét cắt cụt và lọc mốc.
- Số đo hiện tại của cây làm việc này (nhãn `offline-local-unit-and-contract`): **777 tệp**, **597 cặp văn bản** (240 cặp không có tệp trong `tests/`), **661 tệp JS/TS được parse**, **82 nhóm thân hàm**. Đây là ảnh chụp cây hiện tại, không so trực tiếp với mốc lịch sử `e61330c` (237 cặp/36 nhóm) vì kho mã đã thay đổi; không suy ra tỷ lệ trùng toàn bộ từ các số này.

### 2.2. Quyết định gộp/giữ cho các nhóm ưu tiên

| Nhóm | Quyết định | Chủ | Lý do | Ca kiểm chứng |
| --- | --- | --- | --- | --- |
| Luồng chứng nhận sandbox Algorithm/Pattern (kiểm Git sạch, xác định project, kiểm tra image, ghép lệnh `docker run`, ghi fragment) | Gộp vào `certify-common.mjs` | QA + vận hành | Cùng chủ sở hữu, cùng quy trình chứng nhận; khác biệt chỉ là entrypoint, biến môi trường và khoá chứng nhận từng môn | `tests/infra/certification-scripts.test.mjs` (fake runner, tham số thật, lỗi Git/image/lệnh con/thiếu kết quả/ghi bằng chứng) |
| Chứng nhận SQL (async, mount `sqlSlotRoot`, danh sách runtime, nội dung evidence, dọn/merge riêng) | Giữ riêng trong `certify-local-sql.mjs` | QA SQL | Khác cơ chế chạy, ràng buộc mount Linux và nội dung chứng nhận; gộp sẽ che điều kiện riêng | Các test SQL hiện có trong `certification-scripts.test.mjs` |
| Khoá/cập nhật chứng nhận từng môn (`GOJUDGE_*` so với `PATTERN_*`, `--all` của Algorithm) | Giữ trong subject của từng script | QA + vận hành | Điều kiện từng môn phải độc lập, không gộp nhầm khoá | `certification-scripts.test.mjs` kiểm env/argv riêng |
| Manifest/revision/record/problem giả của `admin-operations` và `authorization-matrix` | Gộp vào `tests/api/fixtures/app-fixtures.ts` | API QA | Hai suite dùng cùng cấu trúc đã xác nhận tương đương; marker và khẳng định riêng vẫn ở từng suite | `tests/api/fixtures/app-fixtures.test.ts`; hai suite 6 + 6 test |
| Tìm Playwright/executable trong `catalog-browser`, `studio-browser`, `pages-contrast` | Gộp phần tìm thư viện/executable/launch vào `tests/e2e/browser-setup.mjs` | Web QA | Cùng lý do thay đổi; viewport, phạm vi đo, ngưỡng tương phản, nơi lưu ảnh/báo cáo giữ riêng | `tests/infra/o6-browser-setup.test.mjs` |
| Bốn phép đối soát, lập chỉ mục, lọc báo cáo, mã thoát của `reconcile-data` | Gộp vào `infra/scripts/ops/reconcile-checks.mjs` | Vận hành dữ liệu | Cùng logic đối soát chỉ đọc; bốn phép vẫn tách riêng để báo lỗi theo loại | `tests/infra/reconcile-data.test.mjs` |
| Tham chiếu lời giải/mutant trong `content/problems/`, golden vector, token giao diện, adapter hủy sandbox, dữ liệu dự báo/luật chấm | Giữ riêng có chủ đích | Chủ nội dung/chấm/UI | Không cùng chủ sở hữu hoặc khác lý do thay đổi; gộp sẽ làm mất kỳ vọng độc lập | Ghi nhận ở mục 2.1; không gộp trong lượt này |
| Phép đo tương phản trong `catalog-browser`, `studio-browser`, `pages-contrast` | Giữ riêng | Web QA | Mỗi suite chọn selector, ngưỡng và nơi lưu bằng chứng riêng; chỉ chia sẻ phần tìm trình duyệt | `tests/infra/o6-browser-setup.test.mjs` kiểm artifact/kỳ vọng riêng còn nguyên |
| Năm bộ browser khác (`browser-check`, `contest-browser`, `design-system-page-browser`, `game-appearance`, `game-browser`) còn đoạn tìm Playwright/executable trùng | Chưa gộp (ứng viên tiếp theo) | Web QA | Ngoài ba bộ được nêu trong O6.C; ghi nhận để không che số liệu đo | `duplication-baseline.mjs` báo cặp văn bản tương ứng |
| Các suite API khác còn copy manifest/revision | Chưa gộp (ứng viên tiếp theo) | API QA | Ngoài hai suite O6.C; factory chung đã sẵn sàng để chuyển dần | `duplication-baseline.mjs` báo cặp với `app-fixtures.ts` |

### 2.3. Bộ chạy lệnh và luồng chứng nhận dùng chung

- `infra/scripts/lib/command-runner.mjs`: chạy theo mảng argv (không qua shell), nhận `cwd`/`env`/`inherit`, trả mã thoát/signal trong `CommandError`, chỉ in stdout/stderr của lệnh lỗi khi không inherit và lọc các giá trị bí mật được cấu hình (`redact`) trước khi in/gắn vào lỗi. Không dùng shell nên đường dẫn có khoảng trắng vẫn là một phần tử argv.
- `infra/scripts/certify/certify-common.mjs`: tách `resolveExactCommit`, `assertCleanWorktree`, kiểm tra project/image theo `parseComposeProject`/`verifySandboxImage`, ghép `docker run` bằng `buildSandboxRunArgs`, ghi evidence/fragment bằng helper hiện hành `writeCertificateFragment` (không ghi `.env`), và orchestrator `certifySandboxSubject` nhận runner/fake để kiểm thử.
- `certify-local-algorithm.mjs` và `certify-local-pattern.mjs` chỉ còn subject định nghĩa entrypoint, tên evidence, biến môi trường, khoá fragment và danh sách dịch vụ kích hoạt; `certify-local-sql.mjs` giữ nguyên cách chạy async/mount/runtime/nội dung riêng; `certify-local-judges.mjs` giữ nguyên thứ tự SQL → Pattern → Algorithm và kiểm tra capability.
- Thử nghiệm xác nhận: project/path có khoảng trắng đi vào argv dưới dạng một phần tử; `--all` của Algorithm truyền `CODENAVI_ALGORITHM_ALL=1` trước tên image; Pattern không nhận biến của Algorithm; Git bẩn mã 2, image lệch, lệnh con lỗi, thiếu kết quả hoặc ghi chứng nhận lỗi đều không ghi chứng nhận mới và giữ nguyên fragment của môn khác; `--skip-build`/`--defer-web` giữ đúng điều kiện.

## 3. O6.B — tách bốn phép kiểm tra đối soát, mã thoát và báo cáo đã lọc

- Module thuần: [`infra/scripts/ops/reconcile-checks.mjs`](../infra/scripts/ops/reconcile-checks.mjs). `reconcile-data.mjs` giữ CLI, đọc snapshot, phân trang Mongo theo keyset và tái xuất đầy đủ các export cũ (`COLLECTIONS`, `COLLECTION_KEYS`, `DEFAULT_GRACE_MS`, `KINDS`, `deriveStars`, `reconcile`).
- Bốn phép nhận dữ liệu đã chuẩn hoá/sắp xếp và chỉ đọc, dùng chung chỉ mục `buildReconcileIndexes` và cùng mốc quét `checkpointMs`/`quietBefore`, trả phát hiện riêng: `checkRevisionLinks`, `checkScoreMismatches`, `checkDuplicateRewards`, `checkStaleTasks`. Không có phép nào ghi/sửa dữ liệu hay tự sửa lỗi; logic suy ra điểm/sao vẫn độc lập với mã production và được pin bằng test.
- Báo cáo đã lọc: `buildReconcileReport` chỉ giữ `kind`, `id` cắt tối đa 40 ký tự, `detail` theo allowlist trường và cắt chuỗi tối đa 40 ký tự; bỏ `kind` lạ/trường lạ như `source`, `extra`; `countsOf` đếm theo bốn loại cố định; `buildNotRunReport` cho nhánh không có URL Mongo.
- Mã thoát: `RECONCILE_EXIT` = `CLEAN 0`, `DISCREPANCIES 1`, `USAGE 2`, `NOT_RUN 3`; `exitCodeForReport` trả 3 cho `NOT_RUN`/`INCOMPLETE`/`complete=false`, nếu không trả 0/1 theo `clean`. CLI snapshot sạch/lỗi/usage và Mongo không URL/thiếu dữ liệu bị cắt đều so khớp helper.
- Kiểm thử mới: bốn phép chạy độc lập trên dữ liệu đóng băng, không đột biến, ghép lại bằng kết quả `reconcile`; báo cáo lọc loại bỏ trường nguồn/canh báo; so khớp byte JSON CLI với báo cáo helper; phân trang giả `limit/pageSize` xác nhận `truncated` đúng (kể cả đúng bằng giới hạn là không cắt) và nhánh `INCOMPLETE` mã 3.

## 4. O6.C — dùng lại thiết lập, giữ kỳ vọng độc lập

- `tests/api/fixtures/app-fixtures.ts`: `createManifest`, `createRevision`, `seedProblem`, `createRecord`, `ClientJar`, `createMemoryFixture`, `createFixtureKit`; mỗi lần gọi trả object/array/Mongo ObjectId/`MemoryStore` mới, digest manifest gắn nội dung, và mỗi suite truyền marker/giá trị riêng (`HIDDEN_CASE_MARKER_F4` so với `HIDDEN_CASE_MARKER_NEVER_PUBLIC`, runtime digest `b` so với `a`, `time/memory` 12/1024 so với 0/0). Khẳng định quyền, trường cấm, người nhận, phạm vi domain vẫn ở nguyên từng suite; test fixture độc lập xác nhận hai fixture không thấy dữ liệu của nhau và sửa manifest làm lệch digest bị bắt.
- `tests/e2e/browser-setup.mjs`: `resolvePlaywright` (ưu tiên `CODENAVI_PLAYWRIGHT_MODULE`, rồi package và đường dẫn resolve), `detectBrowserExecutable` (ưu tiên `CODENAVI_CHROMIUM`, danh sách theo nền tảng), `launchBrowser`; lỗi thiếu Playwright/không khởi động được trình duyệt mang `code = BROWSER_SETUP_NOT_RUN`. Ba bộ `catalog-browser.mjs`, `studio-browser.mjs`, `pages-contrast.mjs` in JSON trạng thái `NOT_RUN` và mã thoát 2 khi thiếu trình duyệt thay vì báo đạt; ba bộ vẫn giữ viewport, locale, timeout, phép đo tương phản, tên file báo cáo/ảnh riêng.
- Không chạy Chromium thật trong lượt này; test helper dùng module/trình duyệt giả. Các bộ browser khác giữ nguyên (ứng viên tiếp theo).

## 5. Lệnh và kết quả đã chạy

| Lệnh | Kết quả |
| --- | --- |
| `node --test tests/api/admin-operations.test.ts tests/api/authorization-matrix.test.ts` | **PASS** 12 test (12 pass, 0 fail, 0 skipped), thời gian ~1,8 s |
| `node --test tests/infra/certification-scripts.test.mjs tests/infra/service-boundaries.test.mjs` | **PASS** 34 test (34 pass, 0 fail, 0 skipped) — gồm 14 test chứng nhận O6.A và 20 test biên/khoá dịch vụ |
| `node --test tests/infra/reconcile-data.test.mjs tests/infra/folder-layout.test.mjs` | **PASS** 33 test (33 pass, 0 fail, 0 skipped) |
| `node --test tests/infra/o6-browser-setup.test.mjs tests/infra/o6-duplication-baseline.test.mjs tests/api/fixtures/app-fixtures.test.ts` | **PASS** 10 test (10 pass, 0 fail, 0 skipped) |
| `node infra/scripts/gates/check.mjs` | **PASS** — 389 JS, 261 TS, 215 JSON; boundary/cycle/reachability/data-ownership/inventory/rule/strict-type đều đạt |
| `node infra/scripts/gates/check-doc-links.mjs docs/README.md docs/infrastructure-map.md infra/README.md docs/o6-ops-reuse-phase07.md` | **PASS** các tài liệu đã đổi/thêm (ghi chú: lệnh này không quét toàn bộ `docs/`) |
| `npm run check` | **FAIL** ở bước `check-doc-links.mjs --self-test`: `check.mjs` PASS, nhưng lượt quét toàn bộ `docs/` trong worktree cô lập báo các tham chiếu chưa phân giải — 2 liên kết tới thư mục plans không có trong nhánh này (không được stage), 1 đường dẫn build web dist/antd-ui.js chưa build, và trước khi tạo tài liệu này là liên kết mới. Sau khi tạo tài liệu, các tài liệu đã đổi/thêm đều qua kiểm tra đích danh; các lỗi còn lại là tồn tại sẵn của worktree cô lập, không phải lỗi mã O6. |
| `node infra/scripts/gates/duplication-baseline.mjs --out <temp>` | **PASS** ghi báo cáo vào thư mục tạm ngoài workspace; số liệu ở mục 2.1 |

Ghi chú môi trường: Windows `win32`, Node `v24.12.0`, không dùng mạng, không chạy Compose, không mở trình duyệt, không đọc/ghi `.env*` trong worktree; fixture tạm tạo dưới thư mục tạm được phê duyệt với tên khác `.env` (`compose-settings.fixture`, `*.fixture`).

## 6. NOT_RUN và điều kiện còn thiếu trước khi đóng Phase 07

- **NOT_RUN** đo tải/chi phí/độ trễ/cảnh báo staging E01–E11 và E13–E21; E12/E22 để Phase 08.
- **NOT_RUN** E2E Chromium thật trên host cho `catalog-browser.mjs`, `studio-browser.mjs`, `pages-contrast.mjs` (và các bộ browser khác); helper mới chỉ được kiểm bằng hàm giả.
- **NOT_RUN** E14 với MongoDB thật (`reconcile-data.mjs --mongo` không có URL chỉ chứng minh mã 3/NOT_RUN); không mở kết nối Mongo.
- **NOT_RUN** chứng nhận runtime thật bằng Docker Compose/GoJudge/Spring/Python worker (G6) và mọi lệnh `docker` thật; test chỉ dùng fake runner/fake spawn, không kéo image, không chạy Compose.
- **NOT_RUN** GitHub Actions CI; bằng chứng chỉ là chạy cục bộ trong worktree.
- **NOT_RUN** Prometheus scrape, Grafana, Alertmanager, quy tắc O1 production hai cửa sổ 5 phút ≥100 mẫu/cửa sổ; phê duyệt SLO O1 vẫn PENDING_HUMAN.
- **NOT_RUN** G1–G6 trên hệ đích, khóa bản ứng viên web/Spring/worker, đối chiếu đầu ra G4/G6/D6/E14/G3 trên bản ứng viên.
- Công cụ đo mã trùng hiện là bản cài đặt giới hạn theo mô tả O6 (cửa sổ văn bản + thân hàm TS); chưa có mốc baseline đã chú thích đầy đủ `decision/owner/reason/testCase` cho toàn bộ 597 cặp/82 nhóm — các nhóm ngoài bảng mục 2.2 vẫn ở trạng thái `pending`.
