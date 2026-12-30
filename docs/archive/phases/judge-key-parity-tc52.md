<!-- layout: historical -->

# Tập khóa chứng nhận máy chấm và so đồng đẳng (Phase 52 / TC-52 — phạm vi offline)

Trạng thái: **phần kiểm tập khóa và bộ lọc bằng chứng chứng nhận đã chứng minh offline (`PASS`)**; chạy thực thi 272 cặp trên Go + go-judge Linux thật vẫn **`NOT_RUN_EXTERNAL_SANDBOX`**. Mốc 16 / Phase 52 chưa đóng.

## 1. Phát hiện đối chiếu mã nguồn về `pairMode` (plan line 3617)

Kế hoạch nhắc lỗi `candidate-dossier.mjs` dùng `pairMode: 'function'` nhân đều số runtime theo số bài. Kiểm tra trực tiếp mã hiện hành cho thấy cảnh báo đó đã lỗi thờI:

- `infra/release/candidate-dossier.mjs` (`readContent`) đọc `manifest.runtimes` của từng manifest, kiểm từng runtime bằng `contracts.runtimesForMode(mode, modeRuntimes)`, loại trùng bằng `Set` và cộng `pairCount += seenRuntimes.size` cho từng manifest — **không còn `pairMode`**.
- [ADR 0016](../../adr/0016-go-runner-isolation-profiles-and-judge-protocol.md) cũng đã ghi nhận kiểm chứng này và chỉ ra hệ quả: chỉ nới `MODE_RUNTIMES` mà không thêm `'c'` vào `manifest.runtimes` của bài `01`–`04` thì số cặp vẫn là `128`, không phải `132`.
- Bằng chứng sống: `readContent(repoRoot, MODE_RUNTIMES)` trả `version: "99/128"`, `problems: 99`, `algorithmPairs: 128`, bốn trụ cột `algorithms=128`, `sql=64`, `designPatterns=60`, `systemDesign=20` (tổng `272`).

Vì vậy Phase 52 không sửa thừa vào `candidate-dossier.mjs`, mà bổ sung bộ so đồng đẳng theo **tập khóa định danh đầy đủ** và bộ lọc điều kiện chứng nhận tại `infra/release/key-set-parity.mjs` (module thuần ESM, không side effect khi import).

## 2. Cấu trúc khóa chứng nhận

Mỗi cặp `(bài, runtime)` được định danh bằng chuỗi duy nhất:

```text
<pillar>:<problemId>:<contractVersion>:<runtime>:sha256:<LF-normalized-manifest-sha256>
```

- `pillar` là một trong 4 khóa của `PILLARS` (`algorithms`, `sql`, `systemDesign`, `designPatterns`).
- `contractVersion` lấy từ manifest (manifest nội dung hiện không có trường `revision` riêng); `digest` là SHA-256 của nội dung manifest đã chuẩn hóa `CRLF -> LF` nên checkout Windows và Linux CI băm ra **cùng một hash**.
- `revisionId` của bản publish trong DB (khi chạy thực thi) được kiểm ở tầng bản ghi thực thi qua `expectedRevisionId` trong `expectedCases` — nếu publish đổi revision giữa chừng, bản ghi cũ bị từ chối bằng lý do `revision-mismatch`.

### Phép so symmetric set difference (`symmetricDifferenceKeys`)

Tính `(Expected \ Actual) ∪ (Actual \ Expected)` đồng thờI đếm phần tử trùng (`duplicateActual`):

- **Bẫy đổi ID giữ nguyên tổng**: 272 khóa thực tế, đổi 1 khóa sang ID giả → `expectedCount === actualCount === 272` nhưng `ok=false`, nêu đúng 1 `missing` và 1 `unexpected`.
- **Bẫy độn bản trùng**: 272 phần tử nhưng chỉ 271 khóa duy nhất → `actualUniqueCount=271`, `ok=false`, nêu đúng khóa thiếu và khóa trùng.
- Cơ sở mặc định đạt **272/272** khóa duy nhất; mô phỏng thêm `'c'` **chỉ trong bộ nhớ** vào `problemId` 1–4 (`01-warehouse-totals`..`04-budget-selection`) cho đúng **276** khóa và đối chiếu chéo đảo chiều: khi kỳ vọng 272 thì 4 khóa `'c'` là `unexpected`; khi kỳ vọng 276 thì 4 khóa `'c'` là `missing`. Không file nào trên đĩa bị sửa để mô phỏng C17.

## 3. Quy tắc tách nhóm bằng chứng và loại bằng chứng không đủ điều kiện

`evaluateCertificationParity` nhận `expectedCases` (`{ key, category, expectedVerdict?, expectedRevisionId? }`) từ **đặc tả độc lập** (không suy `expectedVerdict` từ bản ghi đang kiểm) và `profileAttestations` (bản đồ attestation bên ngoài theo `profileId`):

- **Ba nhóm chức năng tách biệt, cộng nhóm hiệu năng riêng**:
  - `positive`: phải trả `AC`.
  - `negative`: phải trả đúng `expectedVerdict` nếu đặc tả chỉ định (mặc định một trong `WA,CE,RE,TLE,MLE,OLE`, tuyệt đối không nhận `AC` hay `SE`).
  - `leak-guard`: phải có `leakDetected === false` tường minh (nếu `true` hoặc thiếu thì từ chối với `data-leak-or-unproven`).
  - `performance`: tách hẳn khỏi tập bằng chứng chức năng — nếu một slot chỉ có bản ghi hiệu năng thì slot đó **thiếu** và key được liệt kê trong `performanceOnlySlots`.
- **Một key chỉ được tính certified khi MỌI category đặc tả cho key đó đều đạt.** Thiếu hoặc lỗi một category làm cả key chưa chứng nhận và nằm trong `missing` cùng `missingSlots` chi tiết từng lý do.
- **Các ca bị từ chối chứng nhận** (dù lệnh chạy bên ngoài trả exit 0): `skipped=true` hoặc `status='NOT_RUN'` (`skipped-not-certified`); `verdict='SE'` hoặc `infraErrorCode != null` (`infra-error-se` — lỗi hạ tầng không bao giờ quy thành ca bài đạt hay bài sai); verdict thiếu hoặc ngoài 7 verdict không-SE (`invalid-or-incomplete-verdict`); profile chưa được bên ngoài chứng thực (`unattested-profile` — cờ tự khai `record.profileAttested: true` trong bản ghi **bị bỏ qua hoàn toàn**); lệch `expectedRevisionId` (`revision-mismatch`); nhiều bản ghi cho cùng một slot (`duplicate-certification-record`); bản ghi thuộc slot ngoài đặc tả (`unexpectedRecords` cũng làm `ok=false`).

## 4. Neo đồng nhất runtime và bằng chứng SysDesign thật

- Schema `packages/contracts/judging/job-v1.schema.json` có `runtime` enum đúng 7 runtime (`cpp, java, javascript, mysql, postgresql, python, sysdesign_sim` khi sắp xếp) — không chứa `'c'` (C17 đang defer theo ADR 0016) và không chứa runtime Rust.
- Test chạy thật `runStartupAttestation()` từ `apps/api/src/executors/sysdesign/startup-attestation.ts`: `passed === true`, **11/11** `checks` là `true`, có `runtimeDigest` dạng `sha256:<64hex>`.
- `tests/sysdesign/golden-vectors.json` có **20** vector cho 20 màn SysDesign đã xuất bản; lệnh kiểm `node infra/scripts/certify/golden-vectors.mjs` và `node --test tests/sysdesign/golden.test.ts` đều xanh trên checkout sạch.

## 5. Lệnh kiểm chứng

```sh
node --test tests/infra/judge-key-parity-tc52.test.mjs tests/infra/candidate-dossier.test.mjs tests/sysdesign/golden.test.ts
node infra/scripts/certify/golden-vectors.mjs
```

## 6. Phạm vi chưa chạy (`NOT_RUN`)

- Chạy thực thi cả 272 cặp qua Go runner + go-judge trên máy chủ Linux chuyên dụng (có seccomp/cgroups v2 và attestation profile thật) và so golden với hệ độc lập — `NOT_RUN_EXTERNAL_SANDBOX`.
- C17 runtime `c` thật (GCC trong sandbox): đang **defer**; 4 khóa C17 ở trên chỉ là mô phỏng tập hợp trong bộ nhớ để chứng minh bộ so hiệu phát hiện đúng thành phần thêm/bớt, không phải chứng nhận chạy C.
- Dossier ký chứng nhận C17 hoặc G6 production đầy đủ (chờ Phase 16, Phase 52 trên hạ tầng thật và chữ ký `operations` + `product-owner`).
