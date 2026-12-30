<!-- layout: historical -->

# Android Phases 78–81 (TC-78..TC-81): mô hình domain và state machine thuần Kotlin

Tài liệu này ghi nhận phần triển khai và kiểm chứng Phases 78–81 trên Android ở **tầng domain/state machine thuần Kotlin + JUnit4 chạy trên JVM** trong mô-đun `apps/android/app`. Mọi lớp mới đều nằm trong package `dev.codenavi.app.feature.learning`, không phụ thuộc Compose, không sửa ViewModel cũ và không đọc đồng hồ máy trực tiếp: thời gian được tiêm qua `LearningClock` tách biệt `wallClockMs()` và `elapsedMonotonicMs()`.

## 1. Phạm vi đã chứng minh ở model JVM và phạm vi NOT_RUN

### Đã chứng minh trên JVM (pure Kotlin domain)

- **TC-78**: `TouchEditorModel` trong `apps/android/app/src/main/java/dev/codenavi/app/feature/learning/TouchEditorModel.kt`. Kiểm thử bởi `apps/android/app/src/test/java/dev/codenavi/app/feature/learning/TouchEditorModelTest.kt`.
- **TC-79**: `OfflineIntentLedger` và hợp đồng `fake-transport-contract` trong `apps/android/app/src/main/java/dev/codenavi/app/feature/learning/OfflineIntentLedger.kt`. Kiểm thử bởi `apps/android/app/src/test/java/dev/codenavi/app/feature/learning/OfflineIntentLedgerTest.kt`.
- **TC-80**: `FourGameEntryClient` và `CampaignCatalog` trong `apps/android/app/src/main/java/dev/codenavi/app/feature/learning/FourGameEntryModel.kt`. Kiểm thử bởi `apps/android/app/src/test/java/dev/codenavi/app/feature/learning/FourGameEntryModelTest.kt` với dữ liệu thật từ `content/game/campaign.json`.
- **TC-81**: `ContestSessionClock` và `ContestResultGate` trong `apps/android/app/src/main/java/dev/codenavi/app/feature/learning/ContestSessionClock.kt` và `apps/android/app/src/main/java/dev/codenavi/app/feature/learning/ContestResultGate.kt`. Kiểm thử bởi `apps/android/app/src/test/java/dev/codenavi/app/feature/learning/ContestSessionClockTest.kt` và `apps/android/app/src/test/java/dev/codenavi/app/feature/learning/ContestResultGateTest.kt`.
- Cấu hình và canary dùng chung cho kiểm thử nằm tại `infra/release/android-learning-78-81-evidence.json` (file dữ liệu kiểm chứng, nằm ngoài thư mục kế hoạch cục bộ để tồn tại trên cây `git archive HEAD`).

### Chưa chạy (NOT_RUN) — không tính là đã nghiệm thu trên thiết bị hay server thật

- **Màn Compose render thật và bàn phím Android thật**: chưa render `BasicTextField`/`TextFieldState` thật, chưa chạy `WindowInsets.ime` trên màn hình thiết bị/emulator, chưa nối IME Telex/VNI của hệ điều hành (Gboard, bàn phím tiếng Việt ngoài) vào model. Test dùng máy trạng thái composing mô phỏng và chính sách layout số (`imeInsetBottomPx`, `primaryActionBottomPx`).
- **TalkBack trên thiết bị**: chưa bật dịch vụ TalkBack thật của Android. Phần đã kiểm chỉ là mô hình chuỗi mô tả truy cập (`accessibilityDescription`), điều hướng tương đương và semantic command; chưa gắn `Modifier.semantics` trên Compose UI thật.
- **Video/ảnh thiết bị và người học thật**: chưa quay video màn hình thiết bị, chưa chụp ảnh thiết bị, chưa có học viên thật chơi thử bốn môn. (Trong tài liệu này phần kiểm chứng đều ghi rõ là mô hình thuần JVM.)
- **Nghiệp vụ Spring/server thật ở Phase 13**: TC-79 mới chạy trên hợp đồng giả `fake-transport-contract` (`InMemoryDiskIntentStore` giả lập ghi bền và kill process; `FakeSubmitTransport` giữ trạng thái server độc lập). Room `PendingIntentEntity` thật trên thiết bị, HTTP thật, idempotency ở dịch vụ submission Spring và chạy lại nghiệp vụ thật ở Phase 13 đều `NOT_RUN`.
- **Thiết bị thứ hai và đồng bộ 2 chiều được duyệt**: mới chỉ kiểm hai kho lưu cục bộ độc lập và từ chối ghi nháp từ xa trong chế độ chỉ lưu máy; chưa chạy UI so sánh/chọn/giữ cả hai nháp trên hai thiết bị thật (theo spec chỉ bật khi S5 duyệt đồng bộ từ xa).

## 2. TC-78 — Editor cảm ứng, IME tiếng Việt, snapshot và nhãn kết quả cũ

- Vùng composing là `[composingStart, composingEnd)` trong state bất biến. `setComposingText` thay đúng đoạn đang tổ hợp nên chuỗi `t` → `ti` → `tie` → `tiế` không append thêm ký tự; `commitText` chốt chữ vào đúng vùng đó rồi xóa cờ composing (`null`). Telex `tiees` ra `tiế`, `tieengs` ra `tiếng`; VNI `tie61` ra `tiế`, `tie6ng1` ra `tiếng`. `render()` gọi lặp nhiều lần giữ nguyên code, con trỏ và vùng composing.
- Phím `Enter` (cả mềm và vật lý) chốt composing đang dở rồi chèn xuống dòng `\n`, trả `triggeredSubmit = false`, `triggeredRun = false`. Tách hẳn `actionRunTrial()` (`RUN`, không tạo bản ghi submit) và `actionSubmit()` (`SUBMIT`, tạo đúng 1 `SubmitRecord`).
- Mỗi Run/Submit chụp `CodeSnapshot(codeSnapshot, versionSeq, digest SHA-256, capturedMonotonicMs)` bất biến tại thời điểm bấm. Khi user đã sửa tiếp và kết quả cũ về (kể cả callback lặp 2 lần và `render()` 6 lần), model gắn kết quả vào đúng phiên bản cũ và giữ đúng **1 nhãn kết quả cũ** (`staleBadges.size == 1`, nhãn có chữ `bản trước`), không ghi đè code mới và không tự dịch con trỏ.
- `jumpToErrorLine` khi `imeVisible = true` giữ `primaryActionVisible = true`, `toolbarCoveredByIme = false`, `scrollTargetLine` đúng dòng lỗi và `lastRunTriggeredSubmit = false`. Chế độ `verifyVersion = true` kiểm cả `versionSeq` lẫn `digest`: nếu là kết quả của bản cũ thì ghi `basedOnVersion`, không nhảy con trỏ ghi đè và không làm mất nháp mới (`codePreserved = true`).
- Xoay máy qua `toBundle()`/`fromBundle()` tạo instance mới giữ nguyên `code`, `selectionStart`, `selectionEnd`, `composingStart`, `composingEnd` và `bufferVersion`. Dán nhiều dòng (`\r\n` và `\n`) chuẩn hóa xuống dòng LF và thay đúng đoạn chọn không lặp ký tự. Ca quay lại nháp được kiểm bằng cách tạo lại model từ bundle đã lưu.

### Biên bản theo loại bàn phím và cỡ chữ (model JVM)

Toàn bộ 3 loại bàn phím × 3 cỡ chữ (1.0, 1.3, 2.0) × 2 hướng (portrait, landscape) = 18 tổ hợp đều PASS trong `TouchEditorModelTest`. Bảng dưới tổng hợp theo loại bàn phím và cỡ chữ (cả hai hướng đều đạt các cột 3–6):

| `keyboardType` | Cỡ chữ `fontScale` | Giữ code/con trỏ/vùng composing khi xoay (portrait ↔ landscape) | Dán nhiều dòng thay đúng vùng chọn | Xoay không lặp ký tự khi commit | Ca quay lại nháp |
| --- | --- | --- | --- | --- | --- |
| `ime-telex-model` | 1.0 | PASS | PASS | PASS | PASS |
| `ime-telex-model` | 1.3 | PASS | PASS | PASS | PASS |
| `ime-telex-model` | 2.0 | PASS | PASS | PASS | PASS |
| `ime-vni-model` | 1.0 | PASS | PASS | PASS | PASS |
| `ime-vni-model` | 1.3 | PASS | PASS | PASS | PASS |
| `ime-vni-model` | 2.0 | PASS | PASS | PASS | PASS |
| `hardware-keyboard` | 1.0 | PASS | PASS | PASS | PASS |
| `hardware-keyboard` | 1.3 | PASS | PASS | PASS | PASS |
| `hardware-keyboard` | 2.0 | PASS | PASS | PASS | PASS |

Lưu ý phạm vi: `hardware-keyboard` trong model dùng thao tác con trỏ/chèn và `Enter` vật lý mô phỏng; chưa gắn sự kiện phím cứng Android (`KeyEvent`) trên thiết bị thật.

## 3. TC-79 — Đối soát mất mạng trên hợp đồng giả `fake-transport-contract`

Thứ tự sự kiện bắt buộc được kiểm bằng vị trí index trong `eventLog` chung xuyên suốt cả lần kill/mở lại store:

- `persist_intent` luôn trước `network_send` đầu tiên; bản intent được ghi vào `IntentStore` trước khi gọi transport.
- Khi nhận response: `persist_receipt` sau khi nhận phản hồi và trước `ui_mark_confirmed`. Nếu đã confirmed, response lặp không đổi trạng thái và không tăng `uiConfirmedCount`.
- Trước mọi retry sau mất kết nối/mất phản hồi: luôn `query_receipt_before_retry` (tra biên nhận theo `idempotencyKey`) và kiểm quyền nộp cùng hạn `endAt` theo giờ máy chủ trước khi cho phép `network_send` mới. `performNetworkSend` có chốt kiểm tra `query_receipt_before_retry` phải nằm sau `network_send` gần nhất đối với lần retry.
- Store đóng được kiểm chứng bằng việc thao tác đọc trên handle cũ ném `IllegalStateException`, sau đó mở instance mới trên cùng vùng lưu bền (mô phỏng mất process thật).

### Bảng phục hồi 3 điểm lỗi (đã chạy PASS trên hợp đồng giả)

| Điểm ngắt | Trạng thái sau ngắt (trước restart) | Sau kill + mở lại store + có mạng | Số `network_send` phía client | Số lần server nhận & trừ lượt tối đa | Nháp và xác nhận UI |
| --- | --- | --- | --- | --- | --- |
| `failBeforeSend` (ngắt trước gửi) | `unknown_pending_reconcile`, server trừ 0, giữ nháp | `query_receipt_before_retry` → chưa có receipt → gửi lại cùng key cũ → `persist_receipt` → `ui_mark_confirmed`; bấm lại 3 lần sau đó không gửi thêm | 2 (lần 1 rơi trước server, lần 2 reconcile gửi) | Server nhận 1 lần, trừ lượt **1** | Giữ nguyên văn nháp; `uiConfirmedCount == 1` |
| `failAfterReceive` (mất phản hồi sau nhận) | `unknown_pending_reconcile` (không báo thành công giả), server đã trừ 1 | Tra ID thấy receipt cũ → nhận lại đúng `receiptId` cũ, 0 gửi lại | 1 (không gửi lần 2) | Trừ lượt giữ nguyên **1** | Giữ nguyên nháp; `uiConfirmedCount == 1` |
| `failAfterFinalize` (ngắt sau finalize) | Store `intent:` vẫn `unknown_pending_reconcile`, server đã có receipt `finalized = true` và trừ 1 | Restart đọc store pending → reconcile tra ID thấy receipt finalized → chuyển `terminal` và xác nhận 1 lần | 1 (không gửi lại) | Trừ lượt giữ nguyên **1** | Giữ nguyên nháp; `uiConfirmedCount == 1` kể cả reconcile lặp |

### Quá hạn, xung đột biên nhận và quyền

- Mất mạng lúc còn hạn, có mạng lại sau khi `serverNow >= endAt`: intent chưa có biên nhận chuyển `expired_not_submitted`, **0 lần `network_send` mới** (`retriedSends = 0`), kể cả gọi `retryByUser` thủ công sau quá hạn cũng không gửi. Nháp giữ nguyên vẹn trong bộ nhớ và store. Bản đã có receipt xác nhận trước hạn vẫn giữ biên nhận cũ, không bị chuyển sang quá hạn.
- Một biên nhận cho một ý định: nếu `receiptId` mới khác `receiptId` đã lưu bền cho cùng `idempotencyKey`, ledger từ chối bằng kết quả `Rejected("RECEIPT_CONFLICT")`, không ghi đè biên nhận trên store, không chuyển confirmed và log `receipt_conflict`.
- Kiểm quyền: khi transport báo mất quyền nộp (`submitPermissionGranted = false`), reconcile không gọi `network_send`, đánh dấu `permissionBlocked` và giữ nháp.
- Hai bản nháp cục bộ trên hai kho độc lập giữ riêng nội dung; trong chế độ `localOnlyMode`, `applyRemoteDraftWrite` từ chối ghi từ xa (trả `false` và log `remote_draft_write_rejected`).

## 4. TC-80 — Đường vào chung bốn game, ánh xạ thao tác tương đương và đồng bộ

- Một điểm vào `Game` (`FourGameEntryModel.singleEntryName`) dẫn tới 4 thẻ ngang quyền (`rankWeight = 1` cho mọi thẻ): Algorithm, SQL, Design Patterns, System Design.
- `CampaignCatalog` đọc trực tiếp `content/game/campaign.json` bằng `kotlinx.serialization.json` (không dùng `org.json` để chạy được trên JVM thuần). Nếu không tìm thấy file trên `HEAD` sạch thì test `fail` ngay chứ không skip. Bốn màn mục tiêu đầu mỗi môn lấy từ campaign là `1` (algorithm), `21` (sql), `62` (design_pattern), `41` (system_design).
- Quy tắc mở khóa thế giới (`worldUnlocked`/`isWorldUnlocked`) bám `apps/api/src/domain/progression.cjs`: cửa sổ mở lại theo cùng pillar, không lấy sao môn khác để mở thế giới của môn này, ngưỡng `ceil(maxStars * worldUnlockStarRatio)` với `worldUnlockStarRatio = 0.7` (ví dụ thế giới đầu algorithm có `maxStars = 60` cần đủ 42 sao: 39 sao chưa mở, 42 sao mở), giữ tập đã mở không khóa lại. `solutionHintStarCap = 1` giới hạn sao hiệu dụng khi mở gợi ý mức `solution`; cấp gợi ý (`hintTiers`) đồng bộ qua projection server.

### Bốn ánh xạ kéo → thao tác tương đương

| Môn | Kéo thả gốc | Thao tác chọn-rồi-đặt / nút thay thế | Cùng semantic command | Hủy (`undo`) |
| --- | --- | --- | --- | --- |
| Algorithm / Array | Kéo phần tử từ chỉ số `a` sang `b` | `selectArrayElement(a)` + `moveSelectedArrayItemBy(delta)` | `move_item(a, b)` (kiểm đẳng thức object `SemanticCommand` và kết quả mảng) | Khôi phục đúng thứ tự mảng trước đó |
| SQL | Kéo bảng tới vị trí cột/hàng | `scrollTableToColumn(col)` + `selectSqlRowColumn(row, col)` (nhãn cột và hàng không rỗng) | `select_cell(row, col)` | Khôi phục vùng chọn và vị trí cuộn trước đó |
| Design Patterns | Kéo thả sắp xếp danh sách lời gọi | Nút lên/xuống trên danh sách (`movePatternCallUp` / `movePatternCallDown`) | `reorder_call(from, to)` | Khôi phục thứ tự gọi trước đó |
| System Design | Kéo cạnh từ nguồn tới đích | `selectSource` rồi `selectTarget` | `add_edge(a, b)` tạo 1 cạnh; lặp lại cặp cạnh đã có trả `DUPLICATE_EDGE`, không thêm cạnh, không đẩy vào undo stack | Xóa cạnh vừa thêm khỏi danh sách cạnh |

Mỗi ánh xạ có `accessibilityDescription` tiếng Việt không rỗng, mô tả rõ cách chọn, nút điều khiển và nút Hoàn tác. Nhắc lại: chuỗi mô tả này mới kiểm ở model JVM, chưa gắn vào semantics của Compose trên thiết bị có TalkBack thật.

### Kịch bản chuyển Android → Web → Android ngoại tuyến và nháp đang dở

- Server mô phỏng giữ projection phiên bản hóa (`version`, `completedLevelIds`, `completionIds`, `rewardIds`, `bestStarsByLevel`, `hintTiersByLevel`, `badges`, `rankProgressStars`, `positionLevelId`), đồng thời chiếu đủ ba dữ liệu tương ứng các endpoint `game/map`, `game/profile` (có `badges` và `rankProgress`), `game/weekly`. Hai client `android` và `web` dùng chung một server projection.
- Với từng môn trong 4 môn, 4 quan sát `levelId` liên tiếp (Android online nộp thao tác đại diện → Web thao tác trên cùng màn → Android bản cache cũ chạy nháp offline khi chưa nộp → Android về online đồng bộ lại) đều bằng đúng `levelId` mục tiêu của màn đó (`1`, `21`, `62`, `41`), không bị lệch sang màn kế tiếp.
- Android bản cache cũ offline thực hiện thao tác nháp **chưa nộp** (không tạo completion trên server), rồi đổi sang môn khác và quay lại: nháp mảng/danh sách/cạnh giữ nguyên. Khi online và tải projection mới (đồng bộ lặp 3 lần liên tiếp và thêm 3 lần cuối kịch bản), nháp chưa nộp vẫn được giữ nguyên.
- Sau toàn bộ kịch bản: `completedLevelIds.size == 4`, `completionIds.size == 4`, `rewardIds.size == 4` (0 nhân đôi tiến độ, 0 nhân đôi thưởng, số thưởng không vượt số màn thực tế hoàn thành trên server).

### Phần phải hỗ trợ thay thế theo thiết bị (nêu rõ phạm vi thiết kế, chưa bật trên UI thật)

- Thiết bị/màn hình hẹp (điện thoại cỡ Compact) không thuận lợi cho kéo dài hoặc kéo ngang bảng: dùng nút tiến/lùi có vùng chạm lớn, danh sách bảng cuộn dọc ngang kèm nút cuộn và nút chọn hàng/cột, danh sách lời gọi có nút lên/xuống thay vì bắt buộc kéo thả.
- Tablet cỡ Medium/Expanded: bảng SQL cuộn ngang giữ nhãn cột/hàng rõ ràng và vùng chọn hai đầu của System Design giữ cùng thứ tự thao tác trên bàn phím phần cứng lẫn trình đọc màn hình.
- Người dùng không dùng được kéo thả vì hạn chế vận động: toàn bộ 4 môn đều có đường chọn-rồi-đặt tương đương phát sinh cùng semantic command; khi một môn gặp lỗi tương tác trên UI thật thì tắt riêng thao tác lỗi của môn đó, giữ nháp và mở đường bài tương ứng trên web. Các thay đổi bố cục Compact/Medium/Expanded và fallback mở web này mới được mô tả ở thiết kế, chưa chạy trên `WindowSizeClass` thật (`NOT_RUN`).

## 5. TC-81 — Đồng hồ phiên thi, điểm tạm/chốt, bảng điểm và điểm ẩn

### Công thức giờ server và nền qua giờ đóng

- Neo `(serverNowAtSyncMs, monotonicAtSyncMs)` khi đồng bộ `serverNow`: `serverNowEstimate(monotonicNowMs) = serverNowAtSyncMs + (monotonicNowMs - monotonicAtSyncMs)`, tương đương công thức monotonic của web (trên Android thật đối tượng monotonic là `SystemClock.elapsedRealtime()`, được tiêm qua `LearningClock.elapsedMonotonicMs()` để test JVM kiểm soát tuyệt đối).
- Đổi `wallClockMs` các mức `+3.600.000`, `-3.600.000` (±1 giờ) và `+86.400.000`, `-86.400.000` (±24 giờ) không làm đổi `serverNowEstimate`, không làm đổi `remainingMs` và không mở lại cổng nộp. Khi giờ monotonic đã vượt `closesAt`, chỉnh giờ đồng hồ máy lùi 1 giờ vẫn `remainingMs == 0`, trạng thái `closed`, `canSubmitByClientTime = false`.
- `remainingMs = maxOf(0, closesAtServerMs - serverNowEstimate(...))`. App nền qua giờ đóng rồi `onResume`: trả `phase = "closed"`, `remainingMs = 0`, `canSubmitByClientTime = false`, `requiresServerResync = true`. Đổi mạng (`onNetworkChanged`) cũng buộc phải `resync` lại `serverNow` từ server trước khi cho nộp. `resync` bắt buộc nhận `serverNow` từ server; nếu server trả `serverNow > closesAt` thì vẫn `closed`, không tự gia hạn.

### Chế độ luyện/thi, điểm tạm/chốt và lượt nộp muộn

- `PRACTICE` cho phép gợi ý theo luật môn (`hintAllowed` phụ thuộc luật môn truyền vào); `CONTEST` luôn khóa gợi ý (`hintAllowed = false`).
- Điểm tạm (`ScoreFinality.PROVISIONAL`, nhãn `"Điểm tạm"`) chỉ đổi sang điểm chốt (`FINALIZED`, nhãn `"Điểm chốt"`) khi payload từ server ghi rõ `scoreStatus = "finalized"`. Để thời gian trôi hoặc contest đóng cửa không làm nhãn tạm biến thành nhãn chốt.
- Lượt nộp có timestamp sau giờ đóng (`submittedAtServerMs >= closesAtServerMs`) hoặc response đến sau giờ đóng (`responseArrivedAtServerMs > closesAtServerMs`) đều được đánh `isLateByServerClock = true` và `acceptedLateSubmission = false` theo giờ server.

### Bảng đối chiếu web và Android ở ba mốc trên cùng `contestId`

Nguồn đối chiếu (đều tồn tại trên `HEAD` và được đọc kiểm trong test): nhãn trạng thái `STATE_LABELS` (`running` = `Đang diễn ra`, `ended` = `Đã kết thúc`) và `freezeNotice` trong `apps/web/src/features/contests/contest-view.mjs`; hàm `countdown` và `durationText` trong `apps/web/src/domain/server-time.mjs`; `contestState` và `projectionCutoff` trong `apps/api/src/domain/contest.cjs` cùng quy tắc tài liệu `docs/contest-projection.md` và `docs/adr/0008-replay-safe-contest-projection.md`.

**Luật freeze thực tế của repo**: `freezeAt` là tuỳ chọn nằm trong `[startAt, endAt)`. Public scoreboard bị đóng băng chỉ trong khoảng `[freezeAt, endAt)` (`frozen = true`, cutoff cố định tại `freezeAt`, public chỉ thấy bài nộp có `createdAt` trước `freezeAt`); creator/staff có quyền xem full projection qua tham số `full=true`. **Sau `endAt` (`closed`)**, public scoreboard của repo quay lại **full projection** (`frozen = false`, cutoff `endAt`) vì kết quả thi không còn thay đổi — trạng thái phiên thi vẫn là `closed` (web `ended` / `Đã kết thúc`). Cả hai phía cùng phản ánh luật này, không gán nhầm trạng thái freeze kéo dài vĩnh viễn sau giờ đóng.

| Mốc trên cùng `contestId` | Android `phaseWire` | Web lifecycle (`contestState`) | Nhãn web/Android (`labelVi`) | Bảng điểm công khai đóng băng (`publicScoreboardFrozen`) | Phạm vi projection công khai | Đếm ngược Android (`remainingMs` clamp ≥ 0 / `textVi`) | Kết quả chạy `countdown()` thật của web |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `open` (đang chạy trước freeze) | `open` | `running` | `Đang diễn ra` | `false` | Toàn bộ bài nộp tính điểm hiện tại | `remainingMs` dương, `expired = false`, vd `Còn 45m` | `textVi = "Còn 45m"`, `expired = false` (khớp) |
| `freeze` (trong `[freezeAt, endAt)`) | `freeze` | `running` | `Đang diễn ra` | `true` (cutoff `freezeAt`) | Đông băng tại `freezeAt` (`createdAt` trước `freezeAt`), không cache bảng đóng băng | `remainingMs` dương, `expired = false`, vd `Còn 30m` | `textVi = "Còn 30m"`, `expired = false` (khớp) |
| `closed` (tại hoặc sau `endAt`) | `closed` | `ended` | `Đã kết thúc` | `false` (theo `projectionCutoff` của repo) | Full projection sau `endAt` | `remainingMs = 0`, `expired = true`, `textVi = "Đã kết thúc"` | `textVi = "Đã kết thúc"`, `expired = true` (khớp; web giữ `remainingMs` âm trong object trả về còn Android clamp về 0 theo spec TC-81) |

### Chính sách không lộ điểm ẩn và mất quyền 403

- Payload giả lập từ server chứa chuỗi canary độc nhất `SECRET_HIDDEN_SCORE_9f3c2e` trong các trường nội bộ (`internal.hiddenScoreDetail`, `internal.hiddenBreakdown` và trường riêng `privateNote` cạnh dòng điểm). `ContestResultGate` chỉ trích xuất whitelist các trường công khai (`contestId`, `scoreStatus`, danh sách `publicEntries` với `displayName`, `solved`, `penaltyMinutes`).
- Kiểm quét trên mọi `cacheSnapshot()` JSON, chuỗi notification đã phát và `publicStateDump()` tại cả ba mốc `open`, `freeze`, `closed` cho kết quả **0 lần xuất hiện canary** (`canaryHitsInCacheNotificationsOrPublicState == 0`). Ở `freeze` áp dụng zero-cache cho bảng điểm đóng băng (`cacheSnapshot() == null`) và tắt thông báo đẩy trong khung giờ freeze. Ngoài freeze, thông báo cũng chỉ chứa câu thông báo cập nhật chung, không chứa điểm số hay thứ hạng.
- Sau khi đã mở và cache bảng điểm công khai, khi server trả 403 thì gọi `onScoreboardForbidden()`: `cachedPublicBoard = null`, `cacheSnapshot() == null`, trạng thái UI chuyển `hasPermission = false` (`isForbidden = true`), `entries` rỗng và chuỗi state công khai không còn tên thí sinh của bảng điểm cũ.

## 6. Các lệnh kiểm chứng JVM và cây sạch

Các lệnh Gradle chạy với JDK 24 và biến `GRADLE_USER_HOME` được chỉ định trong môi trường chạy; chi tiết mã exit, số test và lint được ghi trong báo cáo bàn giao kèm theo đợt kiểm chứng:

- Chạy nhanh nhóm test mới: `:app:testDebugUnitTest` với bộ lọc package `dev.codenavi.app.feature.learning.*`.
- Cổng đầy đủ trên cây `git archive HEAD` sạch: `:app:checkDebugAarMetadata :app:assembleDebug :app:testDebugUnitTest :app:lintDebug`.
- Các cổng Node: `node --test tests/infra/folder-layout.test.mjs`, `node infra/scripts/gates/boundaries.mjs` và `node infra/scripts/gates/check-doc-links.mjs` (trên tệp tài liệu này).
