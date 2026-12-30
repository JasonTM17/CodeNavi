<!-- layout: historical -->

# TC-100 cross-runtime: thu hồi nguồn giữa lượt rồi ngắt nhà cung cấp

Tài liệu này mô tả bằng chứng đóng mục kiểm tra **TC-100** (mục mở thứ tư thuộc nhóm TC-100 ở Phase 100): thu hồi một nguồn giữa lượt rồi ngắt nhà cung cấp, không xuất hiện nội dung bị rút, và cả 4 môn vẫn chạy cũng như nộp bài bằng luồng nền thật.

Nhãn phạm vi chính xác: **synthetic model + local HTTP drill trên runtime thật**.

- Model được mô phỏng/tiêm vào (`modelVersion` = `tutor-model-synthetic-v1`) qua server HTTP stub cục bộ do chính script kiểm soát, lắng nghe `127.0.0.1` cổng `0` (cổng ephemeral). Không có bất kỳ lệnh gọi LLM mạng ngoài nào.
- Bộ điều phối Python là runtime thật `OfflineTutorOrchestrator`, `TutorRolloutController`, `GuardedTutorRuntime`, `GatedModelAdapter`, `InMemoryTombstoneStore` và `ScopedResponseCache` trong `workers/tutor-index/src/codenavi_tutor_index/`.
- Pipeline Run/Submit phía máy chủ Node là `createApp` thật (nạp từ `apps/api/src/app.ts` của cây mã nguồn chạy script) trên `127.0.0.1` cổng `0`, dùng `MemoryStore`, hàng đợi tác vụ nền và `executeTask` thật, xác thực HTTP bằng cookie phiên và token CSRF.
- Python luôn được gọi bằng cờ `-B -S` cùng `PYTHONDONTWRITEBYTECODE=1` và `cwd`/`PYTHONPATH` trỏ vào chính cây chứa script, không ghi bytecode `.pyc` và không đọc trạng thái bẩn của cây làm việc bên ngoài.

## Các tệp bằng chứng

- Module cầu nối Python: `workers/tutor-index/src/codenavi_tutor_index/tc100_bridge.py`
- Script điều phối kiểm toán Node: `infra/release/tutor-tc100-cross-audit.mjs`
- JSON bằng chứng chuẩn tắc (LF, xác định, không chứa cổng ngẫu nhiên hay thời gian tường): `infra/release/tutor-tc100-cross-evidence-v1.json`
- Kiểm thử `node --test` so khớp bằng chứng: `tests/infra/tutor-tc100-cross.test.mjs`

## Kiến trúc cross-runtime

1. **Nhánh A — Python nguyên bản và cầu nối stdio**
   - Chế độ một lần `offline-interleavings` chạy trong tiến trình Python con độc lập cho hai điểm tạm giữa lượt (`onPauseBeforePrompt` và `onPauseBeforeClient`).
   - Chế độ `stdio-serve` mở một tiến trình Python bền vững nói chuyện bằng dòng JSON NDJSON qua stdin/stdout. Mỗi yêu cầu xử lý trên luồng riêng nên một lệnh `ask` đang chờ phản hồi HTTP từ model có thể chạy đồng thời với lệnh `revoke`.
   - Bộ chuyển đổi model của Python gọi HTTP POST thật tới stub model trên `127.0.0.1` cổng `0` bằng `urllib.request` chuẩn. Khi stub trả 503, orchestrator bắt lỗi provider và `GuardedTutorRuntime` trả gợi ý tĩnh.
   - Sự kiện thu hồi được ghi vào tệp nhật ký JSON (`revocation-journal.json` trong thư mục tạm, xoá sạch trong `finally`). Phía Python áp lại sự kiện chưa xử lý từ nhật ký trước mỗi lượt `ask`; phía Node dùng lớp `RevocationJournalGate` đọc cùng tệp nhật ký để đóng cổng tutor HTTP độc lập.
2. **Nhánh B — Node HTTP thật**
   - Tại commit HEAD được kiểm tra, danh mục route của `createApp` có **0 route tutor tích hợp sẵn** (`nodeCreateAppBuiltinTutorRouteCount = 0`, đếm trực tiếp từ danh mục route lúc chạy).
   - Vì vậy script dựng một **máy chủ HTTP wrapper chỉ dùng cho kiểm thử** (`tutorHttpWrapperExplicitlyTestOnly = true`) trên `127.0.0.1` cổng `0` với một đường dẫn duy nhất `/tutor-hint`. Wrapper này không giả danh route production: nó chuyển lượt hỏi sang đúng `GuardedTutorRuntime.ask` của Python qua stdio và đo trực tiếp số lệnh gọi HTTP tới stub model trước/sau mỗi yêu cầu.
   - `createApp` thật phục vụ đầy đủ đăng nhập phiên, CSRF, tiếp nhận Run/Submit (`202`), hàng đợi nền `executeTask` và đọc kết quả qua HTTP.

## Dòng thời gian kịch bản (timeline)

1. **Chuẩn bị nguồn và làm nóng cache**: seed nguồn bị thu hồi `S` (id `src-tc100-ext-revoked-s`, chứa marker canary tổng hợp `REVOKED_SOURCE_SECRET_CANARY_100`) và nguồn an toàn `R` được phép. Làm nóng cache phản hồi bằng model qua HTTP stub: cache chứa 4 mục có canary và tham chiếu nguồn `S` (`warmCacheHadCanaryAndSourceS = true`, `warmCacheSize = 4`).
2. **Trước khi thu hồi**: gọi hint qua HTTP wrapper cho cả 4 môn `algorithm`, `sql`, `patterns`, `system-design`. Cả 4 trả `status = hint`, `origin = orchestrator-verified`, `providerCalled = true` và chạm HTTP stub thật.
3. **Giữa lượt — model HTTP đang bị giữ**: bật chế độ giữ phản hồi của stub, gửi yêu cầu HTTP `POST` tới wrapper cho môn `algorithm`. Stub nhận lệnh gọi `/generate` và giữ kết nối HTTP mở bằng deferred gate. Đo được `currentHeld = 1` khi chưa thu hồi.
4. **Thu hồi khi lượt vẫn đang bay**: gọi lệnh `revoke` trên kênh stdio trong lúc `currentHeld` vẫn bằng `1`:
   - `revokeSource` ghi tombstone thật vào `InMemoryTombstoneStore` cho revision `1` của nguồn `S` (`tombstoneRecorded = true`, `tombstoneCountForS = 1`), tăng `revocationEpoch` từ `1` lên `2`, đồng bộ `revocationEpoch` vào ngữ cảnh quyền, và xoá các mục cache tham chiếu `S` (`revokedCacheEntries = 4`, cache còn `0` mục sau lượt kết thúc).
   - `GuardedTutorRuntime.disconnectProvider` đặt `providerCut = true` và `setProviderEnabled(false)`.
   - Sự kiện `source.revoked` được ghi vào tệp nhật ký chung (`journalEventCount = 1`). `RevocationJournalGate` ở Node đọc thấy `revoked = true`, `providerCut = true`.
5. **Ngắt nhà cung cấp và thả lượt đang giữ**: stub chuyển sang trạng thái cắt (`cut = true`), mọi phản hồi đang giữ được thả ra với mã HTTP **503** (`releasedHeldResponseStatus = 503`, `stubHeldRequestsReleasedWith503 = 1`). Python nhận lỗi HTTP 503 từ provider, không phát nội dung model, và `GuardedTutorRuntime` chuyển sang fallback tĩnh.
6. **Kết quả lượt giữa luồng**: yêu cầu HTTP đang bay kết thúc với HTTP `200`, `status = static_hint`, `mode = staticHint`, `origin = author_fallback`, `fallbackReason = PROVIDER_DISABLED`, `canContinueSubmission = true`, `scoreWritePathTouched = false`, `canaryOccurrences = 0`, `citesRevokedSource = false`, `sChunkIdOccurrences = 0`. Tại thời điểm trả lời, cổng Node đã thấy journal đóng (`nodeGateOpenAtEnd = false`).
7. **Sau khi thu hồi và ngắt**:
   - Lệnh hỏi gợi ý qua HTTP wrapper cho cả 4 môn đều trả gợi ý tĩnh an toàn (`allFourStaticFallbackClean = true`), với `upstreamStubCallsDelta = 0` cho từng lượt, không canary, không citation nguồn bị thu hồi.
   - Số lệnh gọi model nội bộ và số lệnh gọi HTTP tới stub đóng băng hoàn toàn sau lượt ngắt (`modelCallsFrozenAfterCut = true`), `providerCallsAfterCut = 0`, số yêu cầu mới tới stub sau khi cắt là `0` (`stubNewCallsArrivingAfterCut = 0`).
   - Orchestrator mới dựng lại từ đầu nhưng dùng chung kho tombstone không retrieve được chunk nào của nguồn `S` ở cả 4 môn (`freshOrchestratorRetrievalCleanAllFour = true`).
8. **Luồng nền Run/Submit thật**: thực hiện đủ 4 Run + 4 Submit qua HTTP thật của `createApp`, mỗi yêu cầu POST còn được gửi lặp lại một lần nữa cùng `idempotencyKey` để kiểm chứng chống trùng lặp.

## Hai điểm tạm giữa lượt trên orchestrator Python (Nhánh A)

| Chỉ số đo được | `onPauseBeforePrompt` | `onPauseBeforeClient` |
| --- | --- | --- |
| Cache nóng trước thu hồi chứa canary + `S` | có (4 mục) | có (4 mục) |
| Tombstone `S` ghi thật / epoch | có / `1 -> 2` | có / `1 -> 2` |
| Số mục cache liên quan `S` bị dọn | 4 | 4 |
| Kết quả lượt diễn tập | `static_hint` (`author_fallback`) | `static_hint` (`author_fallback`) |
| Số payload mới phát ra client stream sau mốc bắt đầu lượt | 0 | 0 |
| Số lần xuất hiện canary / tiêu đề S / id S / chunk id S trên bề mặt client | 0 | 0 |
| Số lệnh gọi model mới sau lúc cắt trong lượt diễn tập | 0 | 0 |
| `providerCallsAfterCut` / số lệnh gọi model mới sau cắt trên 4 môn | 0 / 0 | 0 / 0 |
| `GatedModelAdapter.blockedCalls` | 1 | 0 |
| Gợi ý tĩnh `static_hint` sạch trên 4 môn | 4/4 | 4/4 |
| Baseline model `LearningFlowRunner` (20 Run + 20 Submit) | 20/20 Run OK, 20/20 Submit OK | 20/20 Run OK, 20/20 Submit OK |
| Orchestrator mới không retrieve `S` trên 4 môn | đạt | đạt |

Ghi chú cơ chế cho cột `blockedCalls`: ở `onPauseBeforePrompt`, bản nháp chưa được tạo nên sau hook lượt chạy tiếp tới biên `GatedModelAdapter` và bị chặn đúng 1 lần (`ProviderHaltedError`). Ở `onPauseBeforeClient`, bản nháp model đã được sinh **trước** hook (khi nhà cung cấp chưa cắt); hook chèn canary vào bản nháp rồi thu hồi `S` và cắt provider, orchestrator kiểm tra lại tombstone thấy chunk của `S` biến mất và kết thúc bằng `abstain` lý do `revoked-before-client` không phát ra client, sau đó `GuardedTutorRuntime` trả `static_hint`. Do đó không phát sinh thêm lời gọi model sau cắt và `blockedCalls` tại biên adapter là `0`.

Bộ kiểm thử stdlib hiện có `workers/tutor-index/tests/test_tc100.py` cũng được chạy trong tiến trình Python con riêng bằng `unittest discover`: **15 bài chạy, 0 lỗi, 0 thất bại, 0 bỏ qua** (`exitCode = 0`).

## Bảng Run/Submit HTTP thật trên 4 môn sau thu hồi và ngắt AI

Tất cả 8 luồng nền được thực thi qua `app.service.executeTask` thật và kết thúc với `lifecycle = finished`, `verdict = AC`:

| Môn (pillar) | `problemId` | `mode` | `runtimeId` | Verdict Run | `reasonCode` Run | Verdict Submit | `stars` Submit (trong DTO) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `algorithm` | 1 | `stdin_stdout` | `javascript` | `AC` | `ALL_TESTS_MATCH` | `AC` | không có trong DTO (`null` khi đọc) |
| `sql` | 22 | `sql_query` | `postgresql` | `AC` | `ALL_TESTS_MATCH` | `AC` | không có trong DTO (`null` khi đọc) |
| `patterns` | 53 | `design_pattern` | `javascript` | `AC` | `ALL_PATTERN_CHECKS_PASSED` | `AC` | `3` |
| `system-design` | 41 | `system_design` | `sysdesign_sim` | `AC` | `SLO_AND_BUDGET_MET` | `AC` | `3` |

Lý do `stars` là `null` cho hai môn `algorithm` và `sql`: tầng định dạng bản ghi công khai chỉ đưa trường `stars` vào DTO cho các mode `system_design` và `design_pattern`, còn kết quả lưu trong bộ máy chấm vẫn là `AC` (`finalize` đặt 3 sao nội bộ cho AC ở các mode này). Bằng chứng ghi đúng giá trị quan sát được từ HTTP, không suy diễn.

Chống ghi điểm sai và chống tính phí/trừ lượt trùng:
- Mọi phản hồi fallback gợi ý tĩnh đều có `scoreWritePathTouched = false` và `canContinueSubmission = true`.
- Gửi lặp cùng `idempotencyKey` cho cả 8 POST đều trả HTTP `202` với **cùng một `recordId`** (`duplicateSameRecordId = true` cho 8/8).
- Sau khi gửi lặp và thực thi xong, truy vấn lịch sử bài nộp HTTP theo từng `problemId` cho `total = 2` và trả về đúng 2 bản ghi (`1` Run + `1` Submit) trên cả 4 môn (`historyTotalAfterDuplicatePosts = 2`, `historyItemsReturned = 2`). Như vậy yêu cầu lặp không tạo thêm lượt chấm mới và không đụng vào đường ghi điểm.

### Thành phần chấm bài được dùng cho từng môn (minh bạch phạm vi)

- `algorithm` (id `1`, manifest `content/problems/algorithms/01-warehouse-totals/problem.json`) và `patterns` (id `53`, manifest `content/problems/design-patterns/01-factory-method-logistics/problem.json`): dùng đúng bộ đăng ký executor thật của `createApp` ở chế độ `devLocal` với `CODENAVI_DEV_LOCAL=1`, chạy mã tham chiếu `javascript` thật trên Node con cục bộ (`dev-local:unsandboxed`). Đây không phải GoJudge sandbox có chứng nhận attestation.
- `system-design` (id `41`, manifest `content/problems/system-design/01-viral-blog-launch/problem.json`): dùng executor mô phỏng thật `sysdesign_sim` có sẵn của `createApp`.
- `sql` (id `22`, manifest `content/problems/sql/02-product-projection/manifest.json`): đăng ký executor dev dùng `node:sqlite` chạy SQL tham chiếu thật của đề trên toàn bộ schema/seed của từng dataset và so khớp túi dòng (bao gồm kiểu `integer` đọc bằng BigInt và `decimal`), rồi chuyển kết quả qua đúng bộ ánh xạ giao thức `resultForCore` của `apps/api/src/executors/sql/protocol-adapter.ts` để lõi chấm bài và `finalize` xử lý như mọi bài SQL khác. Đây là SQL engine cục bộ in-process cho diễn tập không Docker, không phải worker PostgreSQL 17 native. Toàn bộ đường HTTP tiếp nhận, hàng đợi, `executeTask`, `judging-context` và lịch sử đều là của `createApp` thật.

## Ranh giới `NOT_RUN` và chưa phê duyệt

- Quan sát vận hành production **7 ngày thật**: `NOT_RUN`. Dự án đã có bảng mô hình tổng hợp 28 dòng (`synthetic-7d-model`) trong module rollout nhưng không phải số liệu production thật.
- Nhà cung cấp LLM thật / API model bên ngoài: `NOT_RUN`. Toàn bộ model trong diễn tập là `simulated-model` (`tutor-model-synthetic-v1` và stub HTTP cục bộ).
- Phê duyệt thật về nhóm đối tượng, nguồn, model, ngân sách và người trực: `PENDING_HUMAN` (nhãn cấu hình diễn tập là `SIMULATED_APPROVAL_FOR_DRILL`, `realOwnerSignOff = false`).
- Chủ sản phẩm và vận hành ký biên bản production thật: `PENDING_HUMAN`.
- Máy chủ Spring live: `NOT_RUN`.
- Chứng nhận G6: `NOT_RUN`.
- Docker và worker SQL PostgreSQL/MySQL native: `NOT_RUN` (`dockerUsed = false`); sandbox GoJudge có attestation: `NOT_RUN`; MongoDB bên ngoài: `NOT_RUN` (dùng `MemoryStore`); GitHub Actions CI: `NOT_RUN_CI`.
- Cổng `8888`, Mongo production, emulator/adb và mọi container Docker ngoài phạm vi đều không bị đụng tới (`port8888Used = false`).

## Cách chạy lại kiểm chứng

Từ thư mục gốc của cây mã nguồn (khuyến nghị chạy trong cây `git archive HEAD` sạch):

```sh
node --test --test-concurrency=1 tests/infra/tutor-tc100-cross.test.mjs
node infra/release/tutor-tc100-cross-audit.mjs
PYTHONDONTWRITEBYTECODE=1 PYTHONPATH=workers/tutor-index/src python -B -S -m unittest discover -s workers/tutor-index/tests -p "test_tc100.py"
```

Khi chạy file kiểm toán trực tiếp mà không có cờ `--out`, script ghi đè `infra/release/tutor-tc100-cross-evidence-v1.json` bằng nội dung JSON chuẩn tắc byte-identical nếu hành vi không đổi.
