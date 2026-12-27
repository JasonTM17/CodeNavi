# TC-26 — Điều hướng và cấu trúc thông tin (Phase 26)

## 1. Phạm vi và phương pháp kiểm chứng

Báo cáo này ghi lại bằng chứng kiểm chứng thật trên **Google Chrome (Chromium) thật** do Playwright điều khiển ở chế độ headless, chạy trên cây `git archive HEAD` **sạch** (tách riêng trong thư mục tạm của hệ điều hành, không lấy các file dirty đang có trên working tree của các session khác). Không sửa bất kỳ file mã nguồn sản phẩm hay file tracked nào.

Cách dựng phiên chạy (nằm gọn trong `tests/infra/navigation-tc26.test.mjs`):

- **Tìm root bằng `import.meta.url`**: test luôn đọc mã nguồn nằm trong chính cây chứa nó, không phụ thuộc thư mục làm việc hiện hành, không đọc thư mục Git metadata và không đọc thư mục kế hoạch nội bộ.
- **HTTP tĩnh local**: server `node:http` bind `127.0.0.1` trên cổng ephemeral do hệ điều hành cấp (không dùng cổng cố định). Bảng SPA được đọc trực tiếp từ `DEFAULT_SPA_ROUTES` trong `apps/api/src/transport/controllers/static-controller.ts`, `STATIC_PAGES` trỏ tới `apps/web/design-system.html`, và redirect gốc `/` trả 302 về `/codenavi` theo đúng `apps/api/src/transport/controllers/system-controller.ts`.
- **Widget Ant Design thật**: dựng bundle từ `apps/web/src/components/antd/index.tsx` bằng `esbuild` vào bộ nhớ (không ghi file build vào repo), phục vụ tại URL `/codenavi/assets/antd-ui.js` đúng như `apps/web/src/components/antd-bridge.mjs` import. Nhờ đó 4 thẻ lộ trình `.cn-plan-card` và nút lọc độ khó Segmented là DOM/React/Ant Design thật, không phải bản stub.
- **Mock API ở tầng mạng**: chặn các request `/api/v1/` bằng `context.route`. Danh mục và chi tiết 99 bài được dựng từ `content/problems/` và chiếu DTO bằng đúng hàm `publicProblem` của `apps/api/src/domain/validation/projection.cjs`; bản đồ campaign lấy từ `content/game/campaign.json`; cấu trúc session, hồ sơ game và các phản hồi mẫu lấy từ `packages/contracts/fixtures/mobile-v1/route-samples.json`.
- **Bằng chứng máy kèm checksum**: `infra/release/navigation-route-audit-v1.json` chứa sơ đồ route đọc từ `apps/web/src/main.mjs`, kết quả từng bước đo được, danh sách `specGaps` và trường `payloadSha256` (SHA-256 trên JSON chuẩn hóa khóa sắp xếp và xuống dòng LF). Test kiểm lại checksum này và đối chiếu danh sách `specGaps` trong file với chính danh sách gap đo được trong phiên Chromium đang chạy.
- **Quy tắc trung thực**: mọi assertion của test đều khẳng định đúng hành vi thực đo trên `HEAD` và không skip ca nào. Những tiểu mục spec mà code `HEAD` chưa đạt được ghi rõ **FAIL (chưa đạt trên HEAD)** ở mục 6 và được đưa vào `specGaps` để giữ mở đúng checkbox; tuyệt đối không viết PASS cho hành vi thật đang fail.

Lệnh chạy kiểm chứng (được thực hiện với thư mục làm việc là gốc của cây sạch):

```sh
node --test tests/infra/navigation-tc26.test.mjs
node --test tests/infra/folder-layout.test.mjs
node infra/scripts/gates/boundaries.mjs
node infra/scripts/gates/check-doc-links.mjs docs/navigation-tc26.md
```

Kết quả phiên kiểm chứng chuẩn trên cây sạch (`HEAD` lúc tạo bằng chứng: `9a0f2243740ee31fb78d7c33fe522eac6d55acc3`):

- Test TC-26: **exit 0 — 13 test pass, 0 fail, 0 skipped** (thời gian khoảng 64 giây, dưới ngưỡng 180 giây).
- Toàn bộ các phiên trình duyệt đều **0 `pageerror`** và **0 `console.error`** ngoài dòng log mạng chuẩn của trình duyệt khi API cố tình trả 401/403/404 (dòng này được tách riêng đúng mức 401/403/404 và không phải lỗi JS). Các request font ngoài (`fonts.googleapis.com`, `fonts.gstatic.com`) được chặn phục vụ CSS rỗng để không phụ thuộc Internet.

---

## 2. Sơ đồ route và cây mục tiêu

### 2.1 Cây mục tiêu so với nhãn thật trong `HEAD`

Topbar sau khi `applyShellStrings` chạy trong `apps/web/src/main.mjs` và `index.html` gắn 6 mục `.cn-nav a[data-nav]`; nhãn hiển thị thật khác một phần so với tên gọi trong đặc tả:

| Mục trong cây mục tiêu | Nhãn thật đo được trong DOM | Selector / phần tử | Đích href | Tiêu đề màn đích (VI) | Focus sau click từ màn khác |
| --- | --- | --- | --- | --- | --- |
| Trang chủ | `CodeNavi` (brand logo) | `a.cn-brand` | `/codenavi` | `CodeNavi` | `MAIN#cn-main` |
| Kho bài | `Luyện tập` (nav) · h1 `Kho bài tập` | `.cn-nav a[data-nav="practice"]` | `/codenavi` | `CodeNavi` | `MAIN#cn-main` (nếu đang đứng sẵn tại `/codenavi` thì router bỏ qua và focus nằm trên thẻ `A` được click) |
| Game | `Game` (đúng 1 mục trong `.cn-nav`) | `.cn-nav a[data-nav="game"]` | `/codenavi/game` | `Game — CodeNavi` | `MAIN#cn-main` |
| Thi | `Contest` | `.cn-nav a[data-nav="contests"]` | `/codenavi/contests` | `Contest — CodeNavi` | `MAIN#cn-main` |
| Hồ sơ (tài khoản / lịch sử cá nhân) | `Đăng nhập` (`#cn-account` khi guest), tên user khi đã đăng nhập; nav lịch sử gắn nhãn `Bài nộp` | `#cn-account` (`/codenavi/account`); `.cn-nav a[data-nav="history"]` (`/codenavi/history`) | `/codenavi/account` và `/codenavi/history` | `Tài khoản — CodeNavi` và `Lịch sử bài nộp — CodeNavi` | `MAIN#cn-main` (trên `/account` mục `aria-current` của `.cn-nav` là `null` vì `route.nav` là `null`) |

Các mục còn lại trên topbar: `Xếp hạng` (`data-nav="leaderboard"`, `/codenavi/leaderboard`) và `Biên soạn đề` (`data-nav="author"`, `/codenavi/author`).

**Đánh giá 1 mục Game và 4 thẻ có giá trị riêng** — đạt trong phạm vi Chromium:

- `.cn-nav a[data-nav="game"]` có đúng **1 phần tử**, nhãn `Game` (không phải chuỗi mặc định `Game SysDesign` trong HTML thô vì đã được chuỗi i18n ghi đè).
- Kho bài có **4 thẻ lộ trình** `.cn-plan-card` với `data-plan` và giá trị riêng biệt, render bằng widget React thật:

| `data-plan` | Tiêu đề thẻ | Tagline riêng | Badge (solved/count) | Hành vi khi bấm |
| --- | --- | --- | --- | --- |
| `algorithm` | `Algorithms` | `DP · Graph · Tree` | `0/32` | Chọn track `algorithm`, push URL có `track=algorithm` |
| `sql` | `SQL Lab` | `Window · CTE · Cohort` | `0/32` | Chọn track `sql` (kèm `mode=sql_query`), đẩy URL |
| `system_design` | `SysDesign Game` | `SLO · Chaos · RAG` | `0/20` | Chọn track khi bấm thân thẻ; có link riêng `Chơi →` (`.cn-plan-launch`, href `/codenavi/game`) |
| `design_pattern` | `Design Patterns` | `GoF · SOLID · AST` | `0/15` | Chọn track `design_pattern`, đẩy URL |

- Sảnh game `/codenavi/game` hiển thị **12 world** thuộc **4 nhóm `data-world-pillar` riêng**: `system_design` (4 world / 20 level), `design_pattern` (4 world / 15 level), `algorithm` (2 world / 32 level), `sql` (2 world / 32 level), cùng thanh 5 nút lọc `.cn-game-mode-tab` gồm `all`, `sysdesign`, `patterns`, `algorithm`, `sql` (4 nút môn + nút tất cả). Lưu ý: lựa chọn nút lọc này chỉ giữ trong bộ nhớ view (xem `specGaps` `GAME_MAP_FILTER_NOT_IN_URL_OR_BACK`).

### 2.2 Bảng sơ đồ route từ `routes` trong `apps/web/src/main.mjs`

`base` của ứng dụng là `/codenavi` (suy ra trong `apps/web/src/core/http/api.mjs`). Hàm `routePathOf` cắt `base` và bỏ dấu `/` cuối (trừ gốc `/`), sau đó khớp 10 mục `routes` theo thứ tự mảng:

| # | URL công khai (ví dụ đã mở thật) | Pattern trong `main.mjs` | Nav cha (`data-nav` sáng `aria-current="page"`) | `route.title` (VI) | Tiêu đề thực tế sau load | Trang mẫu / loader |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | `/codenavi/problems/1` | `/^\/problems\/(\d+)$/` | `practice` | `CodeNavi` | `<id>. <tên bài> — CodeNavi` (VD `1. Tổng kiện hàng tại các kho — CodeNavi`) | `apps/web/src/features/workspace/workspace-view.mjs` |
| 2 | `/codenavi/contests/<uuid>` | `/^\/contests\/([a-f0-9-]{36})$/` | `contests` | `Contest — CodeNavi` | `<tên contest> — CodeNavi` (view ghi đè sau khi tải chi tiết) | `apps/web/src/features/contests/contest-view.mjs` |
| 3 | `/codenavi/contests` | `/^\/contests$/` | `contests` | `Contest — CodeNavi` | `Contest — CodeNavi` | `apps/web/src/features/contests/contest-view.mjs` |
| 4 | `/codenavi/leaderboard` | `/^\/leaderboard$/` | `leaderboard` | `Xếp hạng — CodeNavi` | `Xếp hạng — CodeNavi` | `apps/web/src/features/leaderboard/leaderboard-view.mjs` |
| 5 | `/codenavi/history` | `/^\/history$/` | `history` | `Lịch sử bài nộp — CodeNavi` | `Lịch sử bài nộp — CodeNavi` | `apps/web/src/features/history/history-view.mjs` |
| 6 | `/codenavi/account` | `/^\/account$/` | `null` (không sáng mục `.cn-nav`) | `Tài khoản — CodeNavi` | `Tài khoản — CodeNavi` | `apps/web/src/features/auth/auth-view.mjs` |
| 7 | `/codenavi/author` | `/^\/author$/` | `author` | `Biên soạn — CodeNavi` | `Biên soạn — CodeNavi` (nhãn nav là `Biên soạn đề`) | `apps/web/src/features/authoring/author-view.mjs` |
| 8 | `/codenavi/game` | `/^\/game$/` | `game` | `Game — CodeNavi` | `Game — CodeNavi` | `apps/web/src/features/game/game-view.mjs` |
| 9 | `/codenavi/game/level/1` | `/^\/game\/level\/(\d+)$/` | `game` | `Giữ hệ thống không sập — CodeNavi` | Luôn là `Giữ hệ thống không sập — CodeNavi` cho **cả 4 môn** (xem gap) | `apps/web/src/features/game/level-view.mjs` |
| 10 | `/codenavi` (và `/`) | `/^\/?$/` | `practice` | `CodeNavi` | `CodeNavi` | `apps/web/src/features/catalog/catalog-view.mjs` |

Cơ chế đi kèm đã kiểm chứng trên code và trình duyệt:

- `main.mjs` dùng `history.pushState` + render tại chỗ, nghe `popstate` để render lại khi Back/Forward; chống race bằng `renderSeq`, `AbortController` và Proxy `guardRoot` kiểm `isCurrent()` trước khi ghi DOM.
- **Trạng thái 404 phân biệt 2 tầng**: điều hướng trong SPA tới đường không khớp route → router vẽ view 404 `Không tìm thấy trang` (title `Không tìm thấy trang — CodeNavi`), có link `Về kho bài tập` trỏ `/codenavi`, focus chuyển vào `#cn-main`. Nhưng **mở trực tiếp / refresh** một đường không nằm trong `DEFAULT_SPA_ROUTES` của server thì tầng HTTP trả **404 text thuần `Not found`** (không có vỏ SPA).
- **Trang `design-system` giữ standalone có ghi chú**: cả `/codenavi/design-system` và `/codenavi/design-system.html` trả HTTP 200, `title` là `CodeNavi · Design System sample (internal)` (đã ghi chú rõ là trang nội bộ ngay trong title), h1 `Bộ thành phần Design System 2.0`, không nằm trong mảng `routes` của `main.mjs`. Hạn chế đo được: trang không có thẻ `<a>` nào trỏ về `/codenavi` (0 link quay lại SPA).

---

## 3. Kết quả TC-26 chi tiết cho cả 4 môn

Kịch bản lặp độc lập cho từng môn (mỗi môn một browser context sạch):

1. Mở sâu bằng `page.goto` URL đầy đủ tới màn `/game/level/<id>` của môn đó.
2. Đổi sang môn khác qua tìm nhanh thật (`Ctrl+K` → nhập `#<id bài môn khác>` → `Enter`), router `pushState` tới `/codenavi/problems/<id bài môn khác>`.
3. `page.goBack()` về màn ban đầu.
4. `page.reload()` lại màn đó và kiểm URL, h1, lớp màn studio và kicker môn.

| Môn | URL mở sâu (`levelId`) | h1 màn ban đầu (và kicker/class xác nhận môn) | Màn môn khác sau khi đổi môn | Sau `goBack()` (URL + h1 + focus) | Sau `reload()` (URL + h1, giữ game đã chọn) | Kết quả tiểu mục mở sâu → đổi môn → Back → reload |
| --- | --- | --- | --- | --- | --- | --- |
| Algorithm | `/codenavi/game/level/1` | `Tổng kiện hàng tại các kho` (kicker `Algorithm Arena`, `.cn-game-level-code`) | `/codenavi/problems/21` (SQL) | `/codenavi/game/level/1` · đúng h1 ban đầu · focus `#cn-main` | `/codenavi/game/level/1` · đúng h1 `Tổng kiện hàng tại các kho` · lớp `cn-game-level-code` | **PASS** |
| SQL | `/codenavi/game/level/21` | `Đơn hàng đã thanh toán` (kicker `SQL Lab Arena`, `.cn-game-level-code`) | `/codenavi/problems/41` (System Design) | `/codenavi/game/level/21` · đúng h1 ban đầu · focus `#cn-main` | `/codenavi/game/level/21` · đúng h1 `Đơn hàng đã thanh toán` · lớp `cn-game-level-code` | **PASS** |
| Design Patterns | `/codenavi/game/level/62` | `Strategy: Động cơ tính giá linh hoạt` (kicker `Phòng thực hành Design Pattern`, `.cn-game-level-pattern`) | `/codenavi/problems/1` (Algorithm) | `/codenavi/game/level/62` · đúng h1 ban đầu · focus `#cn-main` | `/codenavi/game/level/62` · đúng h1 ban đầu · lớp `cn-game-level-pattern` | **PASS** |
| System Design | `/codenavi/game/level/41` | `Blog bùng nổ sau một đêm` (`.cn-game-level-studio`; màn studio này không render thẻ kicker) | `/codenavi/problems/21` (SQL) | `/codenavi/game/level/41` · đúng h1 ban đầu · focus `#cn-main` | `/codenavi/game/level/41` · đúng h1 `Blog bùng nổ sau một đêm` · lớp `cn-game-level-studio` | **PASS** |

Bổ sung trên Kho bài theo 4 môn: mở trực tiếp `/codenavi?track=algorithm`, `?track=sql`, `?track=system_design`, `?track=design_pattern` đều render bảng bài của đúng môn (100% các hàng hiển thị có `data-pillar` khớp môn tương ứng).

**Tiêu đề màn game level**: cả 4 URL trên đều có `document.title` = `Giữ hệ thống không sập — CodeNavi` (tiêu đề tĩnh của `route.title`, `level-view.mjs` không cập nhật `document.title`). Vì vậy tiêu đề không phân biệt được môn hoặc tên level (ghi vào `specGaps` mục 6, FAIL cho yêu cầu tiêu đề gắn đúng màn ở `/game/level/:id`).

### 3.2 Link bị thu hồi: kiểm lại quyền và canary không lộ tên bài riêng

Sử dụng 2 canary bí mật chỉ tồn tại trong payload mock: canary tiêu đề riêng gắn vào tiêu đề bài và canary thông báo lỗi `CANARY_PRIVATE_ERROR_MESSAGE_TC26_5B2D8E` gắn vào trường `error.message` / `title` của phản hồi lỗi.

| Kịch bản | Phản hồi API khi mở | Số request kiểm lại tới API chi tiết bài | Kết quả DOM / tiêu đề | Canary trong `innerText`, `document.title`, URL? | Đánh giá theo spec |
| --- | --- | --- | --- | --- | --- |
| Mở lạnh bài bị thu hồi (id 5, chưa từng cache) | HTTP `403` `PERMISSION_DENIED` | 1 (request mới thất bại) | h2 `Không tải được đề bài`, mô tả `Bạn không có quyền thực hiện thao tác này.`, nút `Thử lại`; click topbar `Game` vẫn mở sảnh game bình thường | **Không** (không lộ cả canary tiêu đề lẫn canary lỗi) | **PASS** (mở lạnh an toàn, router không crash, điều hướng tiếp được) |
| Mở lạnh bài bị thu hồi (id 6, chưa từng cache) | HTTP `404` `PROBLEM_NOT_FOUND` | 1 | h2 `Không tải được đề bài`, mô tả `Không tìm thấy bài tập.`, nút `Thử lại` | **Không** | **PASS** |
| Mở lạnh level game bị thu hồi (`/codenavi/game/level/22`) | HTTP `403` | 1 | `level-view` ném lỗi → router `renderRouteError` vẽ `Không mở được không gian học tập` + nút `Thử lại`, title `Giữ hệ thống không sập — CodeNavi`, `aria-current` nav bị null | **Không** | **PASS** (không lộ, điều hướng topbar tiếp tục dùng được) |
| Đã mở hợp lệ (id 7) → đi sang Game → quyền bị thu hồi → `goBack()` trong vòng 15 giây | Mock đã bật chặn `404` cho id 7, **nhưng không có request nào tới API** | **0** (đếm chênh lệch số call tới `/problems/7` là 0) | Bài hiện lại nguyên vẹn; `document.title` là `<7. + canary tiêu đề riêng> — CodeNavi` | **CÓ LỘ** trong cả nội dung bài lẫn `document.title` | **FAIL — chưa đạt trên `HEAD`** (`REVOKED_LINK_CACHED_LEAK`) |

Nguyên nhân gốc đã đối chiếu mã nguồn `apps/web/src/core/http/catalog-cache.mjs`: `fetchProblemCached` cache promise của `/problems/<id>` trong bộ đệm LRU 24 mục với `PROBLEM_TTL_MS = 15_000` (15 giây). `apps/web/src/features/workspace/workspace-view.mjs` gọi `fetchProblemCached(pid)` mà không bắt buộc kiểm lại server trong khoảng TTL này; ngoài ra hover/focus vào link bài trong danh mục cũng kích hoạt `prefetchProblem` nạp sẵn vào cache. Đây là lý do trực tiếp checkbox TC-26 (`phase-26-navigation.md` dòng TC-26) phải **giữ mở** dù nửa đầu (4 môn về đúng màn) đạt 4/4.

---

## 4. Bộ lọc URL, lịch sử cuộn, Back, refresh, tab mới, alias và đăng nhập giữa luồng

| Hạng mục | Thao tác chạy thật trên Chromium | Kết quả đo được | Đánh giá |
| --- | --- | --- | --- |
| URL giữ bộ lọc được phép chia sẻ (Kho bài) | Từ `/codenavi` bấm thẻ `sql` → bấm Segmented `Cơ bản` → gõ `paid` vào ô `input[aria-label="Tìm bài"]` | URL `/codenavi?page=1&track=sql&mode=sql_query&difficulty=easy&q=paid`; chỉ bài `21` trong bảng; CSRF token của session **không** xuất hiện trong URL | **PASS** cho thao tác UI thông thường |
| Back khôi phục lựa chọn + bộ lọc (Kho bài) | Từ bộ lọc trên bấm link hàng bài `a.cn-problem-title` sang workspace (`/codenavi/problems/21`), rồi `goBack()` | URL quay lại y hệt chuỗi bộ lọc trên, ô tìm kiếm vẫn có giá trị `paid`, bảng lại chỉ hiện hàng `21`, focus `#cn-main` | **PASS** |
| Tab mới giữ bộ lọc | Mở `context.newPage()` và `goto` chính URL bộ lọc đã lưu | URL search giữ nguyên, ô `Tìm bài` có giá trị `paid`, bảng hiện hàng `21`; focus ban đầu là `BODY` (đúng quy ước tải mới) | **PASS** |
| Chặn URL query rác / lặp | Mở URL có query `?track=sql&junk=hello&token=secret123&track=bogus` | `track` lặp bị `URLSearchParams.set` gộp còn 1 giá trị `['sql']`; nhưng URL sau khi load vẫn giữ `junk=hello` và `token=secret123` | **FAIL** tiểu mục chặn query rác (`URL_JUNK_QUERY_NOT_STRIPPED`) |
| URL contract `/game?pillar=...` (Phase 26 chiều sâu kỹ thuật) | Mở trực tiếp `/codenavi/game?pillar=sql` | Nút đang `aria-pressed="true"` là `all`, cả 12 world đều hiện thay vì chỉ 2 world SQL | **FAIL** (`GAME_PILLAR_QUERY_IGNORED`) |
| URL lưu bộ lọc sảnh game & khôi phục khi Back | Ở `/codenavi/game` bấm nút `[data-mode-filter="sql"]` (hiện còn đúng 2 world SQL) → bấm vào một level SQL → Back | Sau khi chọn tab `sql`, URL vẫn là `/codenavi/game` (không có `?pillar=sql`); sau khi vào level rồi Back, nút active reset về `all` và hiện lại đủ 12 world | **FAIL** (`GAME_MAP_FILTER_NOT_IN_URL_OR_BACK`) |
| Lịch sử giữ vị trí cuộn theo route | Cuộn Kho bài tới `y=400` → mở workspace bằng click → Back; và cuộn sảnh game tới `y=1100` → mở level thẻ thứ 30 → Back | `main.mjs` không lưu trạng thái cuộn theo route (không dùng `history.scrollRestoration`, không bảng lưu `scrollY`). Số đo phiên chuẩn: Kho bài `400 → 672` sau Back (`restored=false`); sảnh game `1100 → màn level 0 → Back về 0` (`restored=false`). Các lần đo trước thậm chí có lần browser tự khôi phục được và có lần không | **FAIL — không ổn định / không được router đảm bảo** (`ROUTE_SCROLL_RESTORATION_UNMANAGED`) |
| URL trực tiếp cho 10 màn chuẩn & refresh | `page.goto` 10 URL chuẩn (`/` redirect 302 sang `/codenavi`, `/codenavi`, `/problems/1`, `/game`, `/contests`, `/leaderboard`, `/history`, `/account`, `/author` dưới tiền tố `/codenavi`) và `reload` trên màn bộ lọc / màn level | Tất cả trả HTTP 200 (sau redirect 302 cho `/`), đúng h1/tiêu đề như bảng 2.2; focus khi tải mới là `BODY` (đúng comment A18 của router: chỉ focus `#cn-main` sau render trong SPA khi đã boot xong) | **PASS** cho URL chuẩn |
| Trailing slash | Mở `/codenavi/` và `/codenavi/contests/` trực tiếp; mở `/codenavi/game/`, `/codenavi/history/`, `/codenavi/game/level/1/` trực tiếp và bấm link nội bộ tới `/codenavi/game/` | `/codenavi/` được catalog `replaceState` chuẩn hóa thành `/codenavi`; `/codenavi/contests/` mở đúng contest và giữ dấu `/` cuối. Ba URL `/game/`, `/history/`, `/game/level/1/` mở trực tiếp (tương đương refresh hard-load) đều trả **HTTP 404 `Not found`**, trong khi click link nội bộ tới `/codenavi/game/` render đúng sảnh game (`routePathOf` đã cắt `/` cuối nhưng `DEFAULT_SPA_ROUTES` thiếu) | **FAIL** (`TRAILING_SLASH_DIRECT_LOAD_404`) |
| Liên kết cũ / alias web & API | Kiểm redirect `/`, rà bảng `routes` (0 trường `redirect`), thử `/problems/1` và `/codenavi/practice` mở trực tiếp, click nội bộ `/codenavi/practice` và `/codenavi/profile`; đọc 12 alias API trong `packages/contracts/fixtures/compat/route-snapshot.json` và kiểm request thật của web app | API legacy alias: có 12 cặp alias trong route-snapshot; web client đang gọi và nhận 200 thành công qua **5 alias cũ**: `/session`, `/capabilities`, `/problems`, `/problems/1`, `/leaderboard` (nhánh `/problems` và `/problems/:id` cũng là alias hợp đồng của `/catalog/problems`). Web route: **không có bảng redirect alias nào** trong `main.mjs`; `/` có 302 sang `/codenavi`; các path cũ giả định `/problems/1` (thiếu `/codenavi`), `/codenavi/practice` trả 404 server khi mở trực tiếp, còn khi click trong SPA thì vẽ view `Không tìm thấy trang` có link quay về `/codenavi` | **Đạt phần API alias và view 404 có lối thoát; FAIL nếu yêu cầu giữ alias web cũ cho path chưa chuyển** (`LEGACY_UNPREFIXED_WEB_LINKS_404`) |
| Tìm nhanh (Ctrl+K và nút `#cn-cmdk`) | Bấm `#cn-cmdk` từ `/codenavi?q=paid`; rồi từ Kho bài bấm `Ctrl+K` gõ `Game campaign` + `Enter` | Nút topbar mở palette với ô input prefill đúng `q` là `paid` và focus ngay vào `.cn-palette-input`. Tìm `Game campaign` + `Enter` điều hướng đúng `/codenavi/game`, `title` `Game — CodeNavi`, `activeNav` `game`, focus chuyển về `#cn-main` | **PASS** |
| Phím tắt điều hướng | Từ màn `/game` gõ `g` rồi `h` | Về đúng `/codenavi/history`, title `Lịch sử bài nộp — CodeNavi`, focus `#cn-main` | **PASS** |
| Yêu cầu đăng nhập giữa luồng — CTA có `?next=` | Guest mở chi tiết contest `/codenavi/contests/<uuid>` → bấm CTA `Đăng nhập để đăng ký` (href `/codenavi/account?next=%2Fcontests%2F<uuid>`) → điền form `form.cn-auth-form` và submit | Sang `/codenavi/account?next=...` (title `Tài khoản — CodeNavi`, focus `#cn-main`); đăng nhập thành công xong về đúng `/codenavi/contests/<uuid>` (điều hướng full-load bằng `location.href` nên focus sau tải là `BODY`), hiện nút `Đăng ký thi`, `#cn-account` hiện tên user | **PASS** |
| Chống open-redirect của tham số `next` | Thử `next=https://evil.example/phish`, `next=//evil.example/phish`, `next=/leaderboard` và bỏ trống `next` | Các giá trị bên ngoài/protocol-relative đều bị từ chối và về an toàn `/codenavi/history` trên đúng origin local; `next=/leaderboard` về đúng `/codenavi/leaderboard`; bỏ trống về `/codenavi/history` | **PASS** |
| Yêu cầu đăng nhập giữa luồng — nút `Đăng nhập` chung ở topbar | Đang ở `/codenavi/game` bấm `#cn-account` rồi đăng nhập | `syncAccount()` trong `main.mjs` gán `href` cứng `/codenavi/account` (không có `?next`); sau đăng nhập `postAuthPath()` mặc định đưa về `/codenavi/history`, không về `/codenavi/game` nơi người dùng bắt đầu | **FAIL** tiểu mục giữ đích quay lại qua nút đăng nhập chung (`TOPBAR_LOGIN_LOSES_RETURN_PATH`) |

---

## 5. Trạng thái rỗng, đích quay về và điểm focus cho mỗi nút vào

### 5.1 Trạng thái rỗng và đích quay về (đo trực tiếp trên DOM, đã click thử các đích quay lại)

| Màn / trạng thái | Tiêu đề trạng thái rỗng (`h2` trong `.cn-empty` trừ khi ghi khác) | Nội dung phụ / hành động đo được | Đích quay về thực tế | Kết quả khi click đích quay về / hành động khôi phục |
| --- | --- | --- | --- | --- |
| Kho bài — bộ lọc không khớp (`?page=1&q=zzzz-no-match-tc26`) | `Chưa có bài phù hợp` | Nút `Xóa bộ lọc` (nằm trong `<p>` ngay sau `.cn-empty`) | Bấm `Xóa bộ lọc` để ở lại Kho bài với bộ lọc sạch | Về URL `/codenavi?page=1` (tham số `q` bị xóa hẳn), ô tìm kiếm rỗng, 20 hàng đầu hiện lại — **hoạt động** |
| Kho bài — danh mục rỗng hoàn toàn (API trả `items: [], total: 0`) | `Chưa có bài phù hợp` | Vẫn chỉ có nút `Xóa bộ lọc` (cùng chung nhánh `!data.items.length` với lọc không khớp) | Bấm `Xóa bộ lọc` (khi kho thật sự 0 bài thì bấm không sinh thêm bài) | Không crash; lưu ý copy mô tả hiện vẫn nhắc "thử đổi bộ lọc" ngay cả khi kho không có bài nào |
| Lịch sử — đã đăng nhập, 0 bài nộp | `Bạn chưa có bài nộp` | Link `.cn-empty a` chữ `Đi tới kho bài tập` | href `/codenavi` | Bấm thật về `/codenavi`, catalog render bảng bài, focus `#cn-main`, title `CodeNavi` — **hoạt động** |
| Lịch sử — guest chưa đăng nhập | `Đăng nhập để xem bài nộp` | Mô tả `Lịch sử và mã nguồn chỉ hiển thị theo quyền tài khoản.`; **không có nút đăng nhập bên trong `#cn-main`**, chỉ có link `Về kho bài tập` ở `<p class="cn-empty-cta">` ngay sau block | Link `Về kho bài tập` → `/codenavi`; đăng nhập qua `#cn-account` trên topbar | Link về kho bài tồn tại và đi được; muốn đăng nhập phải bấm `#cn-account` trên topbar |
| Contest — danh sách rỗng | `Chưa có contest nào` | Link `.cn-empty a` chữ `Xem bài tập luyện tập` | href `/codenavi` | Liên kết hợp lệ trong SPA (`onClickNavigate` chặn và render catalog) |
| Leaderboard — bảng xếp hạng rỗng | `Chưa có dữ liệu xếp hạng` | Link `.cn-empty a` chữ `Luyện tập ngay` | href `/codenavi` | Liên kết hợp lệ về kho bài |
| Biên soạn — guest thiếu quyền `author` | `Cần quyền biên soạn đề` | Chỉ có h2 + đoạn mô tả; **0 thẻ `<a>` và 0 `<button>` trong toàn bộ `#cn-main`** | Không có đích quay về trong thân trang; phải dùng topbar (6 link `.cn-nav` vẫn hiện) | Router không crash; lối quay lại hoàn toàn phụ thuộc vào shell topbar |
| Sảnh game — tìm kiếm không khớp level | Block `.cn-game-empty-filter` với `role="status"` (không dùng h2 `.cn-empty`) | Text `Không tìm thấy level phù hợp.` và nút `.cn-game-filter-reset` chữ `Xóa bộ lọc` | Nút `Xóa bộ lọc` ngay trong block (ở lại sảnh game) | Bấm thật: block empty ẩn (`hidden=true`), `12` world hiện lại, ô search rỗng — **hoạt động** |
| Workspace — mở lạnh bài 404/403 | `Không tải được đề bài` | Nút `Thử lại` nằm ngoài `.cn-empty` (sibling trong `#cn-main`) | Không có link về kho trong block lỗi; quay về qua topbar `Luyện tập` (`/codenavi`) hoặc bấm `Thử lại` | Đã kiểm chứng click topbar `Game` từ màn lỗi vẫn điều hướng bình thường, router không hỏng |
| Game level — API chi tiết level lỗi 404/403 | `Không mở được không gian học tập` | Nút `Thử lại` (Retry) của `renderRouteError` trong `main.mjs` | Không có link quay về sảnh trong block lỗi; dùng topbar `Game` hoặc `Thử lại`; `aria-current` nav bị xóa | Điều hướng topbar tiếp tục dùng được |
| Route lạ khi đi trong SPA (`/codenavi/practice`, `/codenavi/profile`, `/codenavi/no-such-entry`) | `Không tìm thấy trang` | Link `Về kho bài tập` class `.cn-button` (nằm trong `<p>` ngay sau `.cn-empty`) | href `/codenavi` | Bấm thật về `/codenavi`, title `CodeNavi`, focus `#cn-main`, `aria-current` quay về mục `practice` |
| Route lạ khi `goto` / refresh trực tiếp (ngoài `DEFAULT_SPA_ROUTES`) | Không có vỏ SPA (trang text trắng `Not found`) | Server HTTP 404 text thuần | Không có link quay về (chỉ còn nút Back của trình duyệt) | Đây là hành vi thật của `http-pipeline.ts` khi static controller trả `false` |

### 5.2 Điểm focus và tiêu đề đo được cho từng nút vào

Quy tắc chung của router trong `main.mjs`: sau khi render tại chỗ hoàn tất (`await route.load`), nếu đã qua lần boot đầu (`booted === true`) thì gọi `main.focus({ preventScroll: true })` lên `<main id="cn-main" tabindex="-1">`. Với tải trang mới (boot lần đầu) hoặc điều hướng full-page bằng `location.href`, focus tự nhiên của trình duyệt là `BODY`.

| Nút vào (đã click thật bằng Playwright) | URL sau click | `document.title` đo được | Điểm focus (`document.activeElement`) | Có qua router SPA không (`window` marker còn nguyên?) |
| --- | --- | --- | --- | --- |
| Topbar brand `CodeNavi` (`a.cn-brand`) từ `/game` | `/codenavi` | `CodeNavi` | `MAIN#cn-main` | Có |
| Topbar `Luyện tập` khi đang đứng sẵn ở `/codenavi` | `/codenavi` (không đổi) | `CodeNavi` | `A` (nút nav được bấm, vì `onClickNavigate` thấy trùng pathname+search nên return sớm, không re-render) | Có |
| Topbar `Game` (`[data-nav=game]`) | `/codenavi/game` | `Game — CodeNavi` | `MAIN#cn-main` | Có |
| Topbar `Contest` (`[data-nav=contests]`) | `/codenavi/contests` | `Contest — CodeNavi` | `MAIN#cn-main` | Có |
| Topbar `Xếp hạng` (`[data-nav=leaderboard]`) | `/codenavi/leaderboard` | `Xếp hạng — CodeNavi` | `MAIN#cn-main` | Có |
| Topbar `Bài nộp` (`[data-nav=history]`) | `/codenavi/history` | `Lịch sử bài nộp — CodeNavi` | `MAIN#cn-main` | Có |
| Topbar `Biên soạn đề` (`[data-nav=author]`) | `/codenavi/author` | `Biên soạn — CodeNavi` | `MAIN#cn-main` | Có |
| Nút tài khoản `#cn-account` (`Đăng nhập`) | `/codenavi/account` | `Tài khoản — CodeNavi` | `MAIN#cn-main` (không mục nav nào có `aria-current`) | Có |
| Nút `Chơi →` trên thẻ SysDesign Game (`.cn-plan-launch`) | `/codenavi/game` | `Game — CodeNavi` | `BODY` | **Không — full MPA load** (marker `window` mất) |
| Thẻ level trên sảnh game (`a.cn-game-level-card`) | `/codenavi/game/level/41` | `Giữ hệ thống không sập — CodeNavi` | `MAIN#cn-main` | Có |
| Link quay lại sảnh ở màn level (`a.cn-game-back`) | `/codenavi/game` | `Game — CodeNavi` | `MAIN#cn-main` | Có |
| Nút `Về kho bài tập` trên view 404 nội bộ | `/codenavi` | `CodeNavi` | `MAIN#cn-main` | Có |
| Link `Đi tới kho bài tập` ở trạng thái rỗng Lịch sử | `/codenavi` | `CodeNavi` | `MAIN#cn-main` | Có |
| Palette mở bằng nút `#cn-cmdk` hoặc phím `Ctrl+K` | Không đổi URL khi mở overlay | Giữ nguyên title màn hiện tại | Input `.cn-palette-input` (sau khi chọn lệnh chuyển trang thì focus đi tới `#cn-main`) | Có |
| Sau đăng nhập thành công (cả `?next=` lẫn topbar) | Đích `postAuthPath()` | Theo route đích (`Tài khoản` biến mất) | `BODY` (vì `auth-view` dùng `location.href` nạp lại trang) | Không (full load có chủ đích để đổi cookie/session) |

Nguyên nhân của riêng nút `.cn-plan-launch` bị full load: trong `CatalogWidgets.tsx` thẻ ngoài là `div[role="button"]` có `onClick` chọn track còn link con `a.cn-plan-launch` có `onClick={(e) => e.stopPropagation()}`. Lệnh `stopPropagation()` của React chặn sự kiện nổi bọt tới `document`, nơi `onClickNavigate` của `main.mjs` đang lắng nghe — kết quả browser tự điều hướng full page tới `/codenavi/game` và focus mất về `BODY` thay vì `#cn-main`. Đã ghi thành `specGaps` (`PLAN_LAUNCH_LINK_FULL_RELOAD_NO_MAIN_FOCUS`, mức low).

---

## 6. Danh sách lỗi / khoảng chưa đạt thật trên `HEAD` (`specGaps`)

Tổng cộng **10 `specGap`** dưới đây được test kiểm chứng hành vi thực tế và khóa đồng bộ với `infra/release/navigation-route-audit-v1.json`. Trạng thái chung của các dòng này theo yêu cầu sản phẩm là **NOT_MET trên `HEAD`** (test pass vì assert đúng số đo thực tế và ghi gap, không skip, không giấu lỗi).

| ID `specGap` | Mức | Yêu cầu spec chưa đạt | Số đo / bằng chứng thực tế trên `HEAD` | Mục checklist liên quan |
| --- | --- | --- | --- | --- |
| `REVOKED_LINK_CACHED_LEAK` | **high** | Kiểm lại quyền khi mở link; link bị thu hồi không lộ tên bài riêng | Bài đã mở trong cache 15 giây (`PROBLEM_TTL_MS = 15000`), khi thu hồi quyền rồi Back: **0 lượt gọi lại API**, canary tên riêng lộ cả trong `body` (`true`) lẫn `document.title` (`true`, dạng `<id>. <canary> — CodeNavi`). Trong khi mở lạnh 403/404 không lộ | Mục 4 và Mục 5 (TC-26) |
| `GAME_PILLAR_QUERY_IGNORED` | **high** | URL contract `/game?pillar=algorithm\|sql\|system_design\|design_pattern` mở đúng map môn | Mở `/codenavi/game?pillar=sql` → nút filter active là `all`, hiện `12` world (thay vì 2 world SQL) | Mục 3 |
| `GAME_MAP_FILTER_NOT_IN_URL_OR_BACK` | **high** | URL giữ lựa chọn bộ lọc và khôi phục lựa chọn khi Back | Bấm `[data-mode-filter="sql"]` → hiện đúng 2 world SQL nhưng `url.search` = `""`; đi vào level rồi Back → filter active reset về `all`, hiện lại `12` world | Mục 3 và Mục 4 |
| `URL_JUNK_QUERY_NOT_STRIPPED` | medium | URL giữ bộ lọc được phép chia sẻ (chặn query rác hoặc lặp) | Vào `?track=sql&junk=hello&token=secret123&track=bogus` → ra `/codenavi?track=sql&junk=hello&token=secret123`: `track` lặp gộp còn 1, nhưng `junk` và tham số tên `token` vẫn còn nguyên trên URL | Mục 4 |
| `ROUTE_SCROLL_RESTORATION_UNMANAGED` | medium | Lịch sử giữ vị trí cuộn theo route | `main.mjs` không có kho lưu vị trí cuộn hay đặt `history.scrollRestoration` (trông cậy browser `auto`). Đo thực: Kho bài Back `yBefore=400` → `yAfter=672` (không khớp); sảnh game Back `yBefore=1100` → `yAfter=0` (mất hẳn vị trí) | Mục 4 |
| `TOPBAR_LOGIN_LOSES_RETURN_PATH` | medium | Yêu cầu đăng nhập giữa luồng giữ được đích để quay lại | Bắt đầu ở `/codenavi/game` → bấm `#cn-account` (href `/codenavi/account`, không `next`) → sau đăng nhập rơi về `/codenavi/history` thay vì quay lại `/game` | Mục 2 |
| `TRAILING_SLASH_DIRECT_LOAD_404` | medium | Từ URL trực tiếp mở đúng màn và refresh ổn định | `/codenavi/game/`, `/codenavi/history/`, `/codenavi/game/level/1/` hard-load đều HTTP `404` (text `Not found`), trong khi click nội bộ `/codenavi/game/` mở đúng map. Nguyên nhân: `routePathOf` bỏ `/` cuối còn `DEFAULT_SPA_ROUTES` chỉ cho phép dấu `/` ở `/codenavi/` và `/contests/` | Mục 2 và Mục 3 |
| `GAME_LEVEL_STATIC_TITLE` | medium | Gắn tiêu đề đúng màn sau chuyển | Cả 4 màn `/game/level/:id` thuộc 4 môn khác nhau đều mang cùng `document.title` `Giữ hệ thống không sập — CodeNavi` (tên tagline System Design) | Mục 2 |
| `PLAN_LAUNCH_LINK_FULL_RELOAD_NO_MAIN_FOCUS` | low | Điểm focus hợp lý sau chuyển cho mỗi nút vào | Link `Chơi` `.cn-plan-launch` làm full page reload (`spaMarkerSurvived: false`) và focus rơi về `BODY` thay vì `#cn-main` do `stopPropagation` trong React | Mục 2 |
| `LEGACY_UNPREFIXED_WEB_LINKS_404` | low | Đối chiếu liên kết cũ / giữ alias điều hướng cũ khi chưa chuyển được đường dẫn | `/problems/1` và `/codenavi/practice` mở trực tiếp đều HTTP `404` text `Not found` (`main.mjs` không có redirect alias cho web route; chỉ API có 12 alias và `/` có 302) | Mục 2 |

---

## 7. Đề xuất quyết định cho 6 checkbox của Phase 26

Dưới đây là đề xuất cho controller quyết định khi cập nhật checklist Phase 26 (bản thân subagent **không sửa** file checklist hay file kế hoạch). Nguyên tắc tuân thủ: chỉ đề xuất tick ở phạm vi offline Chromium khi mục đó **không dính `specGap`** và đã có đủ bằng chứng máy trực tiếp; mọi mục có `specGap` hoặc hành vi chưa đạt đều đề xuất **Giữ mở**.

| # | Nguyên văn dòng `- [ ]` trong `phase-26-navigation.md` | Đề xuất | Câu `Ghi chú phạm vi` đề xuất kèm theo |
| --- | --- | --- | --- |
| 1 | `- [ ] Lập cây mục tiêu từ Trang chủ tới Kho bài, Game, Thi, Hồ sơ. Giữ một mục Game và bốn thẻ có giá trị riêng.` | **Tick** (phạm vi offline Chromium) | `Phạm vi Chromium trên cây HEAD sạch: đo thật đúng 1 mục Game trên topbar (nhãn Game, /codenavi/game) và 4 thẻ lộ trình .cn-plan-card với data-plan/title/tagline riêng (algorithm, sql, system_design, design_pattern), sảnh game có 4 nhóm world pillar; ánh xạ nhãn thật Trang chủ = brand /codenavi, Kho bài = Luyện tập (/codenavi, h1 Kho bài tập), Thi = Contest (/codenavi/contests), Hồ sơ = Tài khoản #cn-account (/codenavi/account) và nav Bài nộp (/history). Lựa chọn bộ lọc môn trong sảnh game chưa giữ URL/Back được theo dõi riêng ở mục 3–4; chưa đánh giá bởi người dùng thật.` |
| 2 | `- [ ] Đối chiếu liên kết cũ, tìm nhanh, Back, refresh, tab mới và yêu cầu đăng nhập giữa luồng. Gắn tiêu đề và focus sau chuyển.` | **Giữ mở** | `Đã kiểm chứng Chromium: Ctrl+K/#cn-cmdk prefill q và tìm nhanh đạt, phím G+H đạt, Back/tab mới bộ lọc catalog đạt, contest ?next= quay đúng sau login và chặn open-redirect đạt, focus #cn-main sau render in-place đạt cho phần lớn nút vào. Còn 5 specGaps giữ mở: title game level tĩnh cho cả 4 môn, path cũ/trailing slash hard-load 404 (/codenavi/game/), link Chơi .cn-plan-launch bị full reload với focus BODY, nút Đăng nhập topbar không giữ next để quay về đích cũ.` |
| 3 | `- [ ] Từ URL trực tiếp mở đúng màn, quay lại đúng bộ lọc và không đổi game đã chọn ngoài ý muốn.` | **Giữ mở** | `10 URL chuẩn mở trực tiếp HTTP 200, quay lại đúng bộ lọc catalog và không đổi màn level của 4 môn sau Back+reload đều đạt trên Chromium. Giữ mở do: /game?pillar=sql bị bỏ qua (hiện all 12 world), bộ lọc môn đang chọn ở sảnh game mất khi Back và URL /codenavi/game/ với dấu / cuối hard-load/refresh trả server 404 dù mở trong SPA được.` |
| 4 | `- [ ] URL giữ bộ lọc được phép chia sẻ, lịch sử giữ vị trí cuộn theo route. Khôi phục lựa chọn khi Back, kiểm lại quyền khi mở link.` | **Giữ mở** | `Bộ lọc catalog (?track/mode/difficulty/q/page) chia sẻ, Back và mở tab mới giữ đúng và không lộ CSRF. Chưa đạt: router không quản lý vị trí cuộn theo route (đo Back 1100→0), query lạ tên token/junk vẫn nằm lại trong URL, lựa chọn môn ở sảnh game không khôi phục sau Back, và link bài bị thu hồi quyền vẫn được fetchProblemCached phục vụ lại trong TTL 15s (0 request kiểm lại quyền, lộ tên riêng trong DOM và document.title).` |
| 5 | `- [ ] TC-26 · Mở sâu một màn, đổi môn, quay lại rồi tải lại. Cả 4 môn về đúng màn, link bị thu hồi không lộ tên bài riêng.` | **Giữ mở** | `Mở sâu → đổi môn → Back → reload về đúng màn đạt 4/4 môn (Algorithm level 1, SQL level 21, Design Patterns level 62, System Design level 41); link bị thu hồi mở lạnh 403/404 không lộ canary và router vẫn điều hướng tiếp. Giữ mở vì link bị thu hồi sau khi đã nằm trong cache 15s vẫn lộ tên bài riêng (canary test xác nhận 0 network recheck và canary xuất hiện trong body lẫn document.title).` |
| 6 | `- [ ] Bàn giao bằng chứng — Sơ đồ route, trạng thái rỗng, đích quay về và điểm focus cho mỗi nút vào.` | **Tick** (phạm vi bàn giao bằng chứng offline Chromium) | `Bàn giao đủ 4 phần bằng chứng tại docs/navigation-tc26.md, infra/release/navigation-route-audit-v1.json (checksum LF payloadSha256) và tests/infra/navigation-tc26.test.mjs chạy 13/13 pass, 0 skip trên Chromium thật với cây git archive HEAD sạch. Bằng chứng ghi trung thực cả các màn thiếu link quay về trong block rỗng/lỗi và nút vào rơi focus về BODY; các khoảng hở sản phẩm này đã được theo dõi giữ mở ở các mục 2–5.` |

---

## 8. Phạm vi `NOT_RUN` (chưa chạy, không tuyên bố kết quả)

- **Backend thật và hạ tầng lưu trữ/chấm bài — `NOT_RUN`**: không khởi động server API thật của `apps/api` với MongoDB, không chạy worker chấm SQL/Thuật toán, không dùng cookie HttpOnly hay pipeline CSRF thật của server trong phiên trình duyệt này. Tầng API được mock bằng network route với DTO chiếu qua hàm `publicProblem` thật và fixture JSON tracked. Các thay đổi `apps/api` đang dirty của session khác hoàn toàn bị loại trừ khỏi phép đo.
- **Thiết bị/trình duyệt ngoài Chromium — `NOT_RUN`**: chưa chạy Firefox, WebKit/Safari hay WebView trên máy Android; không chạy kiểm thử khung nhìn di động cảm ứng thật (các khẳng định layout phone ngoài phạm vi TC-26 này).
- **NgườI dùng thật / phiên usability đánh giá cây thông tin — `NOT_RUN`**: các bảng nhãn, đích quay về, focus và trạng thái rỗng mới là số đo máy; chưa có phiên quan sát người dùng thật thực hiện nhiệm vụ điều hướng.
- **Đồng bộ thu hồi quyền liên tab/thiết bị qua server push — `NOT_RUN`**: chỉ kiểm 2 trường hợp trong cùng ngữ cảnh trình duyệt (cache lạnh và cache nóng 15 giây), chưa kiểm thông báo thu hồi đẩy tức thời giữa hai máy khác nhau.
- **Danh mục URL cũ ngoài lịch sử repo — `NOT_RUN`**: đã đo các alias API có trong `route-snapshot.json`, redirect gốc `/`, đường dẫn thiếu tiền tố và các alias dự đoán thông thường, nhưng chưa có nguồn danh mục link cũ từ bên ngoài để duyệt hết.
