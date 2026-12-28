# Bản đồ vòng đời giao diện và quyền sở hữu tài nguyên UI (U16.A)

Tài liệu này khóa hiện trạng phân tách, điểm vào, yêu cầu HTTP, tài nguyên cần dọn, luồng phản hồi muộn `A → B → A` và ranh giới cầu nối Ant Design v5 cho `apps/web/src/`.

## 1. Quy tắc sở hữu theo tầng

| Điểm vào / thư mục | Quyền sở hữu | Chặn hồi quy |
| --- | --- | --- |
| `apps/web/src/main.mjs` | Router SPA, `renderSeq`, `activeRenderController`, `scrollPositions`, gọi `dispose()` của view cũ trước khi mount view mới, gọi `refresh()` khi đổi ngôn ngữ. | Không lưu trạng thái riêng của từng bài trong biến toàn cục; view cũ không được ghi đè view mới. |
| `apps/web/src/core/` | `http/api.mjs`, `http/catalog-cache.mjs`, `http/poll.mjs`, `state/state.mjs`, `i18n/i18n.mjs`, `ui/{dom,icons,overlay,skin,theme}.mjs`, `interactions/{palette,shortcuts,tour}.mjs`. | Không thêm file ngoài danh mục `folder-layout.test.mjs`; không tạo listener đổi ngôn ngữ toàn cục ngoài registry theo view (`createLocaleBinder`). |
| `apps/web/src/features/<tên>/` | Ghép dữ liệu, điều phối HTTP, quản lý nháp/phiên, và trả `{ dispose, refresh? }`. | Không import chéo giữa feature anh em (ví dụ Game không lấy helper từ Workspace). |
| `apps/web/src/components/` | Widget dùng lại (`code-editor-gutter.mjs`, `diff-view.mjs`, `problem-drawer.mjs`, `pattern-studio/`, `system-design/`, `antd-bridge.mjs`). Nhận dữ liệu, phát callback và trả `dispose()`. | Không tự đọc phiên để cộng sao/nộp bài; không tự mount overlay trực tiếp lên `document.body` (ngoại lệ duy nhất: textarea ẩn sao chép `.cn-hidden-copy` trong `workspace-view.mjs`). |
| `apps/web/src/domain/` | Logic thuần, không phụ thuộc DOM/fetch/localStorage (`primitives.mjs`, `tracks.mjs`, `lcs.mjs`, `graph-traversal.mjs`, `recommendations.mjs`, `drawer-keyboard-model.mjs`, `ui-tokens/`). | Không import simulator server hay quyết định verdict chính thức trên trình duyệt. |

## 2. Bản đồ Route → View → HTTP → Tài nguyên cần dọn

| Route | View & điểm vào | HTTP / cache chính | Tài nguyên cần dọn | `dispose()` |
| --- | --- | --- | --- | --- |
| `/` | `features/catalog/catalog-view.mjs` (`renderCatalogView`) | `core/http/catalog-cache.mjs` (session-scoped, TTL 30s, dedupe in-flight, 4 trang song song), `/bookmarks` | 4 handle AntD (`studyPlansWidget`, `trackWidget`, `quickWidget`, `sidebarWidget`), listener lọc/tìm kiếm/resize/bookmark, `AbortController` từ router | Hủy cả 4 widget AntD qua `?.dispose()`, vô hiệu `routeActive()`. |
| `/problems/:id` | `features/workspace/workspace-view.mjs` (`renderWorkspaceView`) | `/catalog/problems/:id`, `/runs`, `/submissions`, `/submissions/:id`, `/drafts` | `submissionSession` (1 poll timer + `AbortController`), `draftSession` (debounce timer, flush guard theo chủ phiên), `layout` (`layout-controller.mjs`: split drag/resize/tabs/focus), `editorGutter`, `monacoRef`, `problemDrawer`, `sdWorkbench`, `createLocaleBinder` | Hủy theo thứ tự: `submissionSession.dispose()`, `draftSession.dispose()`, `layout.dispose()`, `editorGutter.dispose()`, `monacoRef.instance.dispose()`, `problemDrawer.dispose()`, gỡ registry i18n. |
| `/game` | `features/game/game-view.mjs` (`renderGameMapView`) | `/game/campaign`, `/game/profile`, `/catalog` | Listener tab/filter/search, profile strip handle, `AbortController` | Hủy timer/listener/strip handle và chặn ghi sau khi rời route. |
| `/game/level/:id` | `features/game/level-view.mjs` (`renderGameLevelView`) | `/game/levels/:id`, `/game/runs`, `/game/submissions`, `/submissions/:id`, `/game/hints` | `levelSession` (`operationKey`, poll timer, `cancelPollWaits` — chỉ hủy chờ UI, không gọi `/cancel`), `levelDrafts` (nháp code/Pattern/SysDesign), `hintPanel`, `hintSheet`, `codeEditorGutter`, `patternEditorGutter`, `sdWorkbench` | Dọn `levelSession`, `hintSheet`, `hintPanel`, các editor gutter/workbench đúng 1 lần; không phát thưởng lặp lại khi kết quả cũ về muộn. |
| `/contests` | `features/contests/contest-view.mjs` (`renderContestListView`) | `/contests` | `creationModal` (overlay/backdrop/focus trap/Escape) | Đóng modal và giải phóng lớp phủ `inert` + `body.cn-modal-open`. |
| `/contests/:id` | `features/contests/contest-view.mjs` (`renderContestDetailView`) | `/contests/:id`, `/contests/:id/standings` | Timer đồng hồ theo `serverClockOffset`, polling riêng của view chi tiết, listener tab, `AbortController` | `stopOwn()` dừng timer/polling, hủy tín hiệu và bỏ phản hồi của cuộc thi trước. |
| `/leaderboard` | `features/leaderboard/leaderboard-view.mjs` (`renderLeaderboardView`) | `/leaderboard`, profile strip | `podiumHandle` (AntD `LeaderboardPodiumWidget`), `stripHandle` (AntD `ProfileStripWidget`), bộ đếm request last-wins | Hủy `stripHandle` và `podiumHandle`, bỏ phản hồi cũ khi rời trang. |
| `/history` | `features/history/history-view.mjs` (`renderHistoryView`) | `/submissions`, `/submissions/:id` | `sidebarWidget` (AntD `HistorySidebarPanel`), `stripHandle` (AntD `ProfileStripWidget`), `monacoEditor` (read-only), request sequence + `AbortController` | Hủy `monacoEditor`, `sidebarWidget`, `stripHandle` và bỏ qua phản hồi chi tiết/diff cũ. |
| `/account` | `features/auth/auth-view.mjs` (`renderAuthView`) | `/auth/session`, `/auth/login`, `/auth/register`, `/auth/logout` | Form listeners, toggle mật khẩu, `AbortController` | Gỡ listener và bỏ phản hồi muộn khi rời route. |
| `/author` | `features/authoring/author-view.mjs` (`renderAuthorView`) | `/author/problems`, `/author/revisions`, preview | `statementSplit`, preview debounce timer, `beforeunload` (chỉ khi dirty), `createLocaleBinder`, `author-import.mjs` (thuần) | Dọn `statementSplit`, timer preview, `beforeunload`, gỡ registry i18n; tải revision cũ về muộn không ghi đè bản đang sửa. |
| Trang mẫu độc lập | `features/design-system/sample-gallery.mjs` + `apps/web/spring-local.html` (`features/spring-local/practice.mjs`) | Không dùng trong SPA chính (`spring-local.html` chỉ chạy loopback với profile `local-judge`) | `spring-local` giữ `activeWatch` (`AbortController`) + `drafts` `Map` | `activeWatch?.abort()` khi đổi phiên hoặc logout; không import judge manifest vào trình duyệt. |

## 3. Luồng chống đua `A → B → A` khi phản hồi API muộn

1. Khi người dùng rời route `A` sang `B`: `main.mjs` tăng `renderSeq`, abort `activeRenderController` (signal của route `A`), rồi gọi `disposeViewInstance(currentView)` trước khi gọi loader của `B`.
2. Khi quay lại `A` lần hai (`A2`): `renderSeq` mới được cấp; mọi closure thuộc `A1` đều thất bại ở kiểm tra `routeActive()` / `live()` / `signal.aborted`.
3. Với `workspace-view.mjs` và `level-view.mjs`, `submission-session.mjs` và `level-session.mjs` giữ thêm generation/recordId guard và `disposed` flag: phản hồi poll hoặc submit đến sau `dispose()` hoặc thuộc `recordId`/phiên cũ đều bị bỏ qua im lặng.
4. Khi đổi tài khoản: `draft-session.mjs` chặn `flushDraft()` nếu chủ phiên đổi (`sessionInvalid` / `suppressDraftWrite`) để không ghi nháp của tài khoản cũ sang tài khoản mới.

## 4. Cầu nối Ant Design v5 (`components/antd-bridge.mjs` ↔ `components/antd/index.tsx`)

- **Điểm nhập duy nhất:** `apps/web/src/components/antd-bridge.mjs` (lazy `import('/codenavi/assets/antd-ui.js')` — không kéo React/AntD vào luồng Node test hay khi chưa mount widget).
- **Quản lý React root:** `components/antd/index.tsx` gọi `createRoot(container)` đúng một lần mỗi `mountWidget(container, widgetName, initialProps)`, trả `{ update, unmount }`. Trong `mountAntdWidget`:
  - `update(nextProps)` cập nhật `pendingProps` nếu bundle đang tải chậm, hoặc gọi `handle.update(nextProps)` nếu đã mount.
  - `dispose()` đặt `disposed = true` idempotent; nếu bundle tải xong sau `dispose()`, callback thoát sớm và không gọi `createRoot`. Nếu đã mount thì gọi `handle.unmount()` đúng một lần.
- **Dự phòng khi bundle lỗi:** `loadAntdBundle()` bắt lỗi, đặt lại `bundlePromise = null` để lần sau thử lại, và trả `null` — trang vẫn giữ thao tác cơ bản (catalog native table, form, editor fallback).

## 5. Bằng chứng kiểm thử vòng đời đã có

- `tests/e2e/view-lifecycle.test.mjs` (**5/5 PASS**, đã mở rộng trong `aefeea6` cho Workspace & Game): đổi tài khoản không flush nháp cũ, lỗi lưu `'unavailable'`, double-click chỉ tạo 1 POST, tái dùng `idempotencyKey`, chỉ 1 poll timer, double `dispose()` và phản hồi muộn bị chặn, resume không tự Submit, hủy chờ poll UI không gọi `/cancel`, remount 3× an toàn.
- `infra/release/drawer-keyboard-phase05-evidence-v1.json` + `tests/infra/drawer-keyboard-phase05.test.mjs` (**9/9 PASS**): TC-05 đo mở/resize/đóng drawer, focus trả đúng 1 lần, không lớp phủ tồn dư, delta listener/timer bằng 0.
- `infra/release/design-handoff-33-evidence-v1.json` + `tests/infra/design-handoff-33.test.mjs` (**7/7 PASS**): đối chiếu đồ thị module U16/U17.

## 6. Giới hạn chưa kiểm chứng

- Chưa chạy kiểm thử trình duyệt G3/E17 tổng thể trên stack Spring production đầy đủ (`NOT_RUN_U15_G3_E03_E17`, `NOT_RUN_CI`).
- Chưa đo với trình đọc màn hình thật (NVDA/VoiceOver/TalkBack) hoặc thiết bị di động vật lý (`NOT_RUN_SCREEN_READER`, `NOT_RUN_PHYSICAL_DEVICE`).
