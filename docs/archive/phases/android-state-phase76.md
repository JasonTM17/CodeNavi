<!-- layout: historical -->

# Phase 76 — Trạng thái màn hình Android, ViewModel và Room v3

Tài liệu này ghi bằng chứng kiểm chứng **Phase 76** cho `apps/android` sau commit `d7d66c9` (bổ sung `WorkspaceScreen.kt`, khóa nháp có cột `mode`, schema Room v3). Phạm vi chứng minh:

- **Nhãn phạm vi:** `JVM_ROBOLECTRIC_OFFLINE_SOURCE_AUDIT_PLUS_RECORDED_GRADLE_TEST_RUN`.
- **Đã chạy offline:** audit tĩnh đọc mã nguồn Android trong cây `HEAD` sạch và một lượt Gradle JVM/Robolectric thật (`testDebugUnitTest`, `--offline`, không mạng, không adb, không emulator, không thiết bị thật).
- **Không phải bằng chứng:** render Compose trên thiết bị/emulator, ảnh chụp màn hình, TalkBack, đo người dùng thật, hay CI GitHub Actions.

## 1. Bảng bằng chứng tĩnh

Audit: `infra/release/android-state-phase76-audit.mjs` (hàm `runAudit({ rootDir, gradleTestRun })`, xuất JSON chuẩn hóa khóa sắp xếp, LF, không đường dẫn máy, không timestamp/wall-clock). Bằng chứng đã ghi: `infra/release/android-state-phase76-evidence-v1.json`. Kiểm thử: `tests/infra/android-state-phase76.test.mjs` (8 test tĩnh + đối chiếu evidence, không gọi Gradle).

| Hạng mục | Nguồn kiểm tra | Kết quả đo |
| --- | --- | --- |
| Màn hình Compose workspace | `apps/android/app/src/main/java/dev/codenavi/app/feature/workspace/WorkspaceScreen.kt` | Có `@Composable fun WorkspaceScreen(viewModel: WorkspaceViewModel, ...)` (224 dòng) và overload thuần `WorkspaceScreen(state: WorkspaceUiState, ...)`. Gọi `viewModel.onTextChanged`, `viewModel::persistNow`, `viewModel::onSubmitSucceededNavigateToHistory`. Có 9 `testTag` (`workspace_title`, `workspace_mode`, `workspace_error`, `workspace_loading`, `workspace_statement`, `workspace_editor`, `workspace_save_status`, `workspace_save`, `workspace_submit`). |
| Thu trạng thái theo vòng đời | `WorkspaceScreen.kt` + `apps/android/app/build.gradle.kts` | `import androidx.lifecycle.compose.collectAsStateWithLifecycle`; `viewModel.uiState.collectAsStateWithLifecycle()`; dependency `androidx.lifecycle:lifecycle-runtime-compose` có trong `build.gradle.kts`. |
| Ánh xạ `WorkspaceUiState` | `WorkspaceScreen.kt` | 10/14 trường được màn hình dùng: `text`, `cursorPosition`, `selectionEnd`, `pendingSave`, `dirty`, `loaded`, `mode`, `problemTitle`, `problemStatement`, `errorMessage`. 4 trường chỉ là định danh/nội bộ nên không render: `accountId`, `problemId`, `revisionId`, `restoredFromRoom`. |
| Trạng thái bất biến | `apps/android/app/src/main/java/dev/codenavi/app/feature/workspace/WorkspaceViewModel.kt` | `data class WorkspaceUiState` có 14 trường, tất cả `val`, không có `var`; không chứa trường effect/Channel. |
| Luồng sự kiện một lần | `WorkspaceViewModel.kt` + `WorkspaceScreen.kt` | `sealed interface WorkspaceUiEffect` 3 biến thể (`NavigateToProblem`, `NavigateToHistory`, `ShowMessage`); `_effects = Channel<WorkspaceUiEffect>(Channel.BUFFERED)`; `effects = _effects.receiveAsFlow()` tách khỏi `uiState: StateFlow<WorkspaceUiState>`. Chỉ 1 lời gọi `_effects.trySend(` và nằm trong `onSubmitSucceededNavigateToHistory()`, không có trong `init`. `LaunchedEffect(viewModel)` thu `viewModel.effects.collect`. |
| Room v3 và khóa nháp | `apps/android/app/src/main/java/dev/codenavi/app/core/database/CodeNaviDatabase.kt`, `.../Entities.kt`, `.../Migrations.kt`, `.../Daos.kt`, `apps/android/app/schemas/dev.codenavi.app.core.database.CodeNaviDatabase/3.json` | `version = 3`, `exportSchema = true`. `DraftEntity` bảng `drafts`, khóa chính `["accountId", "mode", "problemId", "revisionId"]`, 9 cột gồm `revisionId`, `baseVersion`, `selectionEnd`, `mode`. Schema `3.json` khớp đúng version 3, khóa chính 4 cột và 9 trường. `MIGRATION_1_2` và `MIGRATION_2_3` cùng có; 2→3 tạo `drafts_new` với khóa 4 cột, chép dòng cũ với `mode = ''`, bỏ bảng cũ rồi đổi tên; `ALL_MIGRATIONS` gồm 2 migration và được đăng ký trong `AppContainer` bằng `addMigrations(*ALL_MIGRATIONS)`, không có `fallbackToDestructiveMigration`. 2/2 truy vấn `SELECT * FROM drafts` trong `DraftDao` đều lọc đủ `accountId`, `mode`, `problemId`, `revisionId`. `WorkspaceViewModel.saveNow()` ghi `baseVersion = revisionId`. |
| Máy chủ giả 09 | `apps/android/app/src/main/java/dev/codenavi/app/core/testing/FakeApiClient.kt`, `apps/android/app/src/main/java/dev/codenavi/app/core/network/ApiClient.kt` | `class FakeApiClient : ApiClient` cài đủ 4/4 phương thức của `ApiClient` (`getCatalog`, `getProblem`, `getSession`, `refreshTokens`), không thiếu, không thừa; không dùng socket/OkHttp/URL mạng. `packages/contracts/openapi/codenavi-v1.yaml` và `packages/contracts/fixtures/mobile-v1/manifest.json` tồn tại; có 4 tệp test hợp đồng `MobileV1*Test.kt` trên JVM. |
| Chuỗi vi/ en | `apps/android/app/src/main/res/values/strings.xml`, `.../values-en/strings.xml` | 15 khóa mỗi ngôn ngữ, khớp key 15/15, khớp placeholder định dạng; 6 khóa `workspace_*` có mặt ở cả hai. Test `AndroidStringsLocaleParityTest` khẳng định 15 khóa. |
| Test nguồn liên quan | `DraftRecoveryAndRotationTest.kt`, `ModeScopedDraftIsolationTest.kt`, `RoomMigrationTest.kt` | 3 + 1 + 2 = 6 test: xoay 2 lần, tái tạo tiến trình, đổi tài khoản, không replay effect; cô lập `algorithm`/`sql`/`""` cùng `accountId`/`problemId`/`revisionId`; migration 1→2 và 2→3 dùng `runMigrationsAndValidate` trên SQLite thật. |
| Ảnh chụp Compose | quét `docs/` và `infra/release/` | `committedArtifacts = []`, trạng thái `NOT_RUN`. |

## 2. Kết quả Gradle JVM/Robolectric thật

Lệnh cơ sở trong brief:

```sh
gradlew.bat --no-daemon --max-workers=1 --offline --console=plain testDebugUnitTest
```

Trên máy chạy hiện tại, lệnh cơ sở dừng ở bước khởi động Gradle/Kotlin do thiếu bộ nhớ trang (paging file): `os::commit_memory ... failed ... G1 virtual space`, mã thoát `1`. Lệnh thực tế đã chạy thành công (giữ nguyên `--no-daemon --max-workers=1 --offline --console=plain`, hạ heap Gradle và cho Kotlin biên dịch trong tiến trình):

```sh
gradlew.bat --no-daemon --max-workers=1 --offline --console=plain "-Dorg.gradle.jvmargs=-Xmx1024m -XX:MaxMetaspaceSize=512m -XX:+UseSerialGC -Dfile.encoding=UTF-8" "-Pkotlin.compiler.execution.strategy=in-process" testDebugUnitTest
```

Kết quả đo:

| Lần chạy | Mã thoát | Thời gian tường | Tác vụ | Tổng kết |
| --- | --- | --- | --- | --- |
| Có biên dịch test (`compileDebugUnitTestKotlin` + `testDebugUnitTest`) | 0 | 119007 ms | 32 tác vụ: 2 chạy, 30 up-to-date | `BUILD SUCCESSFUL` |
| Chạy lại test ấm (`testDebugUnitTest --rerun`) | 0 | 72356 ms | 32 tác vụ: 1 chạy, 31 up-to-date | `BUILD SUCCESSFUL` |
| Cây trích xuất sạch `git archive HEAD` (nguội, 32/32 tác vụ chạy) | 0 | 245554 ms | 32 tác vụ: 32 chạy | `BUILD SUCCESSFUL`; XML chuẩn hóa khớp evidence 26 bộ / 86 test |

Đếm từ XML JUnit thật (26 bộ, 86 test):

- **Tổng:** 86 test, 0 thất bại, 0 lỗi, 0 bỏ qua.
- **Nhóm trọng tâm:** `DraftRecoveryAndRotationTest` 3/3 đạt; `ModeScopedDraftIsolationTest` 1/1 đạt; `RoomMigrationTest` 2/2 đạt (gồm `migration2to3PreservesV2DraftsWithEmptyModeAndModeScopedRowsCoexist`).
- Toàn bộ 26 suite và 6 test trọng tâm nằm trong `gradleTestRun` của evidence JSON; test Node xác nhận tổng, trạng thái `PASS` và không có suite nào fail/error/skip.

Node test **không tự gọi Gradle**: một lượt biên dịch Android nguội trong cây trích xuất sạch mất 245554 ms, vượt ngân sách 120 giây của cổng Node, nên bằng chứng Gradle được ghi riêng từ XML thật và kiểm cấu trúc lại bằng `normalizeGradleTestRun` (từ chối bản ghi có fail/skip/tổng lệch/đường dẫn máy). Lượt Gradle trên cây trích xuất sạch đã được chạy thủ công và XML của nó khớp hoàn toàn khối `gradleTestRun` trong evidence.

## 3. Sai lệch còn lại và mốc xử lý

- `WorkspaceScreen` chưa được nối vào `MainActivity`/`NavHost`: `MainActivity.kt` hiện chỉ dựng `CatalogScreen`; `AppContainer` có `draftStore` nhưng chưa có factory `WorkspaceViewModel`. Trạng thái ghi trong evidence: `workspaceScreenWiredInMainActivity = false`, `appContainerExposesWorkspaceViewModelFactory = false`, `navHostStatus = NOT_IMPLEMENTED_PHASE_12`.
- `ApiClient` chưa có phương thức HTTP cho nộp/chạy/lịch sử (`apiClientSubmitRunHistoryMethods = []`, `apiClientSubmitRunHistoryMethodsImplemented = false`); `WorkspaceViewModel` chưa gọi mạng, chỉ phát `NavigateToHistory` một lần. Thuộc phạm vi Phase 12/13.
- Chưa có ảnh chụp Compose đối chiếu đặc tả 34 và chưa có test render Compose trên thiết bị.
- Các sai lệch cũ đã đóng bởi `d7d66c9`: màn hình Compose workspace đã tồn tại; khóa nháp đã có cột `mode`; `values-en` đã đủ 15 khóa; điều hướng sau submit dùng `NavigateToHistory(problemId)`.

## 4. Đối chiếu mục Phase 76

- **Mục 1 — Ánh xạ Compose/ViewModel, trạng thái bất biến, sự kiện một lần, tách nháp theo tài khoản + môn + bài + phiên bản:** đủ bằng chứng nguồn + test JVM/Robolectric để đề xuất tích (phạm vi JVM, chưa nối NavHost). Test động biến thiên tài khoản và `mode`; chiều `revisionId` được chứng minh bằng khóa chính, schema `3.json`, truy vấn `DraftDao` và migration tĩnh.
- **Mục 2 — Thu Flow theo vòng đời, tách thông báo một lần khỏi trạng thái bền, Room lưu nháp và version, máy chủ giả 09:** đủ bằng chứng nguồn + test JVM/Robolectric + hợp đồng 09 để đề xuất tích (phạm vi JVM; `FakeApiClient` cài đủ `ApiClient` 4 phương thức hiện có; các phương thức nộp/chạy/lịch sử vẫn thuộc Phase 12).
- **Mục 3 — Bàn giao bằng chứng gồm ảnh đối chiếu đặc tả 34 với Compose, test hồi phục và danh sách sai lệch:** giữ mở vì thiếu ảnh chụp Compose thật; test hồi phục và danh sách sai lệch đã có trong tài liệu này và evidence.

## 5. Ranh giới NOT_RUN

- `NOT_RUN_SCREENSHOT`: không có ảnh chụp màn hình Compose nào được tạo hay commit (không dùng emulator/adb/thiết bị).
- `NOT_RUN_PHYSICAL_DEVICE`: không chạy trên thiết bị Android thật.
- `NOT_RUN_TALKBACK`: không kiểm tra TalkBack/screen reader thật.
- `NOT_RUN_CI`: không chạy GitHub Actions; chỉ chạy Gradle cục bộ và Node test cục bộ.
- `NOT_RUN_HUMAN_STUDY`: không có người dùng/đặc tả 34 được đối chiếu trực quan.
- Không chạy test Compose instrumented; toàn bộ test Android ở tài liệu này là JVM/Robolectric.
