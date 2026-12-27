# Phase 26 · Bổ sung kiểm chứng điều hướng và bàn giao bằng chứng (`nav-26`)

## 1. Phạm vi, cấu hình đo và nguyên tắc trung thực

Báo cáo này bổ sung bằng chứng đo **trên cây `git archive HEAD` sạch** cho **4 mục còn mở** của checklist Phase 26 (các mục đã tick trước bởi commit `306e558` giữ nguyên trạng thái và phạm vi ghi chú của controller):

1. `Đối chiếu liên kết cũ, tìm nhanh, Back, refresh, tab mới và yêu cầu đăng nhập giữa luồng. Gắn tiêu đề và focus sau chuyển.` → đề xuất **giữ mở (`open`)**.
2. `Từ URL trực tiếp mở đúng màn, quay lại đúng bộ lọc và không đổi game đã chọn ngoài ý muốn.` → đề xuất **giữ mở (`open`)**.
3. `URL giữ bộ lọc được phép chia sẻ, lịch sử giữ vị trí cuộn theo route. Khôi phục lựa chọn khi Back, kiểm lại quyền khi mở link.` → đề xuất **giữ mở (`open`)**.
4. `Bàn giao bằng chứng — Sơ đồ route, trạng thái rỗng, đích quay về và điểm focus cho mỗi nút vào.` → đề xuất **tick (`tick`) trong phạm vi bàn giao bằng chứng offline Chromium**; các lỗ hổng sản phẩm mà bảng bàn giao ghi nhận trung thực vẫn được theo dõi ở các mục 1–3 bên trên.

Đối chiếu với báo cáo trước: [TC-26 báo cáo điều hướng](./navigation-tc26.md). Bằng chứng máy mới: `infra/release/navigation-phase26-evidence-v1.json` (JSON canonical khóa sắp xếp, LF, kèm `payloadSha256` tính trên chuỗi canonical loại trừ chính trường hash), sơ đồ route máy sinh `infra/release/navigation-phase26-route-map-v1.svg` (vẽ trực tiếp từ 10 mục mảng `routes` trong `apps/web/src/main.mjs`), bộ sinh/chạy đo `infra/release/navigation-phase26-audit.mjs`, trợ thủ domain thuần `apps/web/src/domain/navigation/route-state.mjs` và test `tests/infra/navigation-phase26.test.mjs`.

**Cấu hình topology (a) — API thật trong tiến trình, không mock mạng:**

- Khởi động `createApp` từ `apps/api/src/app.ts` của cây sạch với `devLocal: true` cho hai tiến trình (một nạp đủ **99 bài** từ kho nội dung qua đúng thao tác ghi collection trong `MemoryStore` với bản ghi publication/revision và chứng nhận capability thật; một nạp **0 bài** để đo trạng thái kho thật sự rỗng với API trả `total: 0`) và `devLocal: false` cho một tiến trình nạp **99 bài** dùng đo **guest session thật**, cookie `codenavi_sid` HttpOnly và CSRF. Cả ba đều đặt `worker: false`, `seedProblems: false`, `judgeRoster: true`, bind `127.0.0.1` cổng ephemeral `0` (không dùng, không chạm cổng `8888`).
- Tầng HTTP tĩnh là `createStaticController` thật của server (`apps/api/src/transport/controllers/static-controller.ts` với đúng **12** regex `DEFAULT_SPA_ROUTES`), nên các mã HTTP 200/302/404 khi mở trực tiếp là kết quả thật từ server, không phải giả lập.
- Thư mục build `dist` của frontend không có sẵn trong bản `git archive`. Để widget Ant Design thật chạy được, audit dựng gói Ant Design trong RAM bằng `esbuild`, ghi `antd-ui.js` vào **thư mục tạm** trong thư mục tạm hệ điều hành cùng bản sao `index.html` và junction `src` trỏ về `apps/web/src` của cây sạch, rồi truyền thư mục đó qua tùy chọn `frontendDir`. Toàn bộ thư mục tạm được dọn trong `finally` cùng `browser.close()` và `app.close()`. Không ghi file build nào vào repo.
- Trình duyệt: Google Chrome (`chrome.exe`) thật chế độ headless qua `playwright-core`. Mọi context đặt trước `localStorage['codenavi.toured'] = '1'` để bong bóng tour onboarding không che/không cướp focus khi đo quy tắc focus của router (khi không tắt tour, bubble `.cn-tour-card` có thể chiếm `document.activeElement` trên tài khoản 0 bài nộp — đây là hành vi đo được trong các lượt thăm dò). Request font Google Fonts bên ngoài bị chặn và trả CSS rỗng cục bộ (0 lượt ra Internet).
- **Nguyên tắc trung thực**: test `tests/infra/navigation-phase26.test.mjs` chạy lại toàn bộ phiên audit trên Chromium và khẳng định đối tượng bằng chứng đo trực tiếp **trùng `deepEqual` từng phần tử** với file bằng chứng đã commit, đồng thởi so khớp `specGaps` theo điều kiện thật và kiểm từng dòng bảng bàn giao với chuỗi/khóa DOM cụ thể. Không skip ca nào (`0 skipped`).
- **Quyết định không sửa file tracked (`head-edit-proposals.json` không có)**: các lỗi `main.mjs` / game view / cache đều đã bị test cũ `tests/infra/navigation-tc26.test.mjs` khóa đồng bộ hai chiều với danh sách 10 `specGaps` trong bằng chứng TC-26 (nếu sửa `main.mjs` để đóng gap thì danh sách gap sống trong phiên cũ lệch với JSON cũ và test `navigation-tc26` sẽ fail trên cây commit). Vì brief ưu tiên không sửa tracked file và ghi số đo thật, toàn bộ khoảng chưa đạt được ghi nhận nguyên trạng thái và giữ mở đúng checkbox liên quan.

---

## 2. Sơ đồ route từ `main.mjs` và tầng edge HTTP

`base` của SPA là `/codenavi` (xác định từ `pathname` trong `apps/web/src/core/http/api.mjs`). Hàm `routePathOf` trong `apps/web/src/main.mjs` cắt `base` và bỏ dấu `/` cuối (trừ gốc `/`), sau đó tìm mảng `routes` gồm **10 route** (thứ tự mảng quyết định khớp regex). Có **0 trường `redirect`** trong mảng `routes` (`hasRedirectField === false` cho cả 10 mục). Trợ thủ thuần `normalizeAppRoutePath` trong `apps/web/src/domain/navigation/route-state.mjs` được kiểm chứng trả cùng kết quả chuẩn hóa path với `routePathOf`.

| # | URL mẫu đã mở | Pattern regex | Nav cha (`aria-current`) | `route.title` (VI) | Module loader |
| --- | --- | --- | --- | --- | --- |
| 0 | `/codenavi/problems/1` | `/^\/problems\/(\d+)$/` | `practice` | CodeNavi | `./features/workspace/workspace-view.mjs` |
| 1 | `/codenavi/contests/019b1000-0000-7000-8000-000000000001` | `/^\/contests\/([a-f0-9-]{36})$/` | `contests` | Contest — CodeNavi | `./features/contests/contest-view.mjs` |
| 2 | `/codenavi/contests` | `/^\/contests$/` | `contests` | Contest — CodeNavi | `./features/contests/contest-view.mjs` |
| 3 | `/codenavi/leaderboard` | `/^\/leaderboard$/` | `leaderboard` | Xếp hạng — CodeNavi | `./features/leaderboard/leaderboard-view.mjs` |
| 4 | `/codenavi/history` | `/^\/history$/` | `history` | Lịch sử bài nộp — CodeNavi | `./features/history/history-view.mjs` |
| 5 | `/codenavi/account` | `/^\/account$/` | `null` | Tài khoản — CodeNavi | `./features/auth/auth-view.mjs` |
| 6 | `/codenavi/author` | `/^\/author$/` | `author` | Biên soạn — CodeNavi | `./features/authoring/author-view.mjs` |
| 7 | `/codenavi/game` | `/^\/game$/` | `game` | Game — CodeNavi | `./features/game/game-view.mjs` |
| 8 | `/codenavi/game/level/1` | `/^\/game\/level\/(\d+)$/` | `game` | Giữ hệ thống không sập — CodeNavi | `./features/game/level-view.mjs` |
| 9 | `/codenavi` | `/^\/?$/` | `practice` | CodeNavi | `./features/catalog/catalog-view.mjs` |

Tầng edge HTTP thật đo được:

- `GET /` → **302**, header `Location` = `/codenavi` (`system-controller.ts`).
- 9 URL chuẩn dưới `/codenavi` trong bảng `directRouteChecks` (`/codenavi`, workspace bài 1, contest, leaderboard, history, account, author, game, game level 1) trả **HTTP 200** và render SPA. Các route `/contests/:uuid` cũng nằm trong `DEFAULT_SPA_ROUTES` (tổng **12** pattern edge).
- Các đường **có dấu `/` cuối** `/codenavi/game/`, `/codenavi/history/`, `/codenavi/game/level/1/` trả **HTTP 404** với thân trang text thuần `Not found` khi tải cứng trực tiếp (`TRAILING_SLASH_DIRECT_LOAD_404`), trong khi router SPA (`routePathOf`) lại chấp nhận dấu `/` cuối khi điều hướng trong trang.
- Đường cũ thiếu tiền tố `/problems/1` và các alias giả định `/codenavi/practice`, `/codenavi/profile` khi tải cứng đều trả **HTTP 404** `Not found`. Khi điều hướng **trong SPA** tới đường lạ (`/codenavi/no-such-entry-nav26`), router vẽ view 404 có `h2` `Không tìm thấy trang`, tiêu đề `Không tìm thấy trang — CodeNavi` và link `Về kho bài tập` trỏ `/codenavi`.

### Sơ đồ SVG và lưu ý dòng kết thúc

`infra/release/navigation-phase26-route-map-v1.svg` được sinh máy từ `buildRouteMapSvg(parseMainRoutes(mainSource))` gồm 4 nút vào ngoài router (redirect gốc `/` 302, topbar shell, tìm nhanh Ctrl+K/palette và đường cũ/trailing slash trả 404 tầng edge), 10 nút route (`id="route-0"` … `id="route-9"`) kèm regex pattern, nhãn `nav`, tiêu đề VI, focus sau chuyển và module loader, cùng chú thích fallback 404 SPA. Test chuẩn hóa `\r\n` → `\n` trước khi so sánh byte với đầu ra máy sinh nên pass kể cả khi checkout trên Windows chuyển dòng CRLF.

---

## 3. Bảng bàn giao: trạng thái rỗng, đích quay về và focus cho từng route (đối chiếu DOM thật)

Bảng dưới đây chứa **17 hàng** tương ứng nguyên trạng trong trường `handoffRows` của JSON bằng chứng: **10 hàng route** (`routeIndex` 0–9 đủ bộ 10 route của `main.mjs`), **4 hàng trạng thái rỗng/lỗi SPA bổ sung trên dev**, **1 hàng HTTP 404 tải cứng** và **2 hàng trạng thái guest trên server `devLocal: false`**. Cột URL cho hàng tải trực tiếp có mã HTTP thật ghi trong `measured.httpStatus` (200 hoặc 404); hàng click SPA trong trang không phát request document mới nên `httpStatus` là `null` (mã 200 của các URL chuẩn khi tải cứng được kiểm riêng trong `directRouteChecks`). Mỗi hàng được lưu kèm `spec` (công thức mở route/click thật không chứa giá trị kỳ vọng) và `measured` (ảnh chụp DOM thật); test mở lại từng hàng bằng Chromium và so `measured` bằng `deepEqual` với lượt đo mới.

| ID hàng | Màn / kịch bản | Path + search đo được | `document.title` | Marker trạng thái rỗng / h1 | Đích quay về / điều khiển quay lại | Focus tại màn (sau click SPA hoặc tải trực tiếp) | Sau thao tác quay về / khôi phục thật (URL + title) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `route-0-workspace` | Workspace bài toán (mở trực tiếp URL chuẩn /codenavi/problems/1) | `/codenavi/problems/1` | 1. Tổng kiện hàng tại các kho — CodeNavi | (h1: 1. Tổng kiện hàng tại các kho) | quay về qua shell topbar | tải trực tiếp: `BODY` | — |
| `route-1-contest-detail-missing` | Chi tiết contest không tồn tại (route /contests/:uuid) | `/codenavi/contests/019b1000-0000-7000-8000-000000000001` | Contest — CodeNavi | Không tải được contest | 0 link trong #cn-main; đích quay về thực đo qua nút nav topbar Contest | `MAIN#cn-main` | `/codenavi/contests` (Contest — CodeNavi) |
| `route-2-contests-empty` | Danh sách contest rỗng | `/codenavi/contests` | Contest — CodeNavi | Chưa có contest nào | link `Xem bài tập luyện tập` → `/codenavi` | `MAIN#cn-main` | `/codenavi` (CodeNavi) |
| `route-3-leaderboard-empty` | Bảng xếp hạng rỗng | `/codenavi/leaderboard` | Xếp hạng — CodeNavi | Chưa có dữ liệu xếp hạng | link `Luyện tập ngay` → `/codenavi` | `MAIN#cn-main` | `/codenavi` (CodeNavi) |
| `route-4-history-empty-dev` | Lịch sử bài nộp trống (dev signed-in) | `/codenavi/history` | Lịch sử bài nộp — CodeNavi | Bạn chưa có bài nộp | link `Đi tới kho bài tập` → `/codenavi` | `MAIN#cn-main` | `/codenavi` (CodeNavi) |
| `route-5-account-dev` | Màn tài khoản (dev signed-in profile, không có empty state) | `/codenavi/account` | Tài khoản — CodeNavi | (h1: Tài khoản CodeNavi) | không áp dụng (màn profile/biên soạn có quyền; quay lại qua topbar) | `MAIN#cn-main` | giữ nguyên màn hiện tại (không click thêm) |
| `route-6-author-dev` | Màn biên soạn (dev có quyền author) | `/codenavi/author` | Biên soạn — CodeNavi | (h1: Biên soạn đề bài) | không áp dụng (màn profile/biên soạn có quyền; quay lại qua topbar) | `MAIN#cn-main` | giữ nguyên màn hiện tại (không click thêm) |
| `route-7-game-map` | Sảnh game (lọc không khớp level có trạng thái rỗng riêng) | `/codenavi/game` | Game — CodeNavi | Không tìm thấy level phù hợp. | nút `Xóa bộ lọc` (0 link trong block; quay về qua shell topbar / hành động tại chỗ) | `INPUT.cn-game-search-input` | `/codenavi/game` (Game — CodeNavi) |
| `route-8-game-level` | Màn game level (link quay lại sảnh a.cn-game-back) | `/codenavi/game/level/1` | Giữ hệ thống không sập — CodeNavi | (h1: Tổng kiện hàng tại các kho) | link `← Bản đồ` → `/codenavi/game` | `MAIN#cn-main` | `/codenavi/game` (Game — CodeNavi) |
| `route-9-catalog` | Kho bài tập (điều hướng quay về bằng brand) | `/codenavi` | CodeNavi | (h1: Kho bài tập) | link `</>CodeNavi` → `/codenavi` | `MAIN#cn-main` | `/codenavi/game` (Game — CodeNavi) |
| `extra-catalog-filter-empty` | Kho bài — bộ lọc không khớp (Chưa có bài phù hợp + nút Xóa bộ lọc) | `/codenavi?page=1&q=zzzz-no-match-nav26` | CodeNavi | Chưa có bài phù hợp | nút `Xóa bộ lọc` (0 link trong block; quay về qua shell topbar / hành động tại chỗ) | tải trực tiếp: `BODY` | `/codenavi?page=1` (CodeNavi) |
| `extra-workspace-404` | Workspace — bài không tồn tại / bị từ chối (HTTP 404 API) | `/codenavi/problems/99999` | CodeNavi | Không tải được đề bài | nút `Thử lại` (0 link trong block; quay về qua shell topbar / hành động tại chỗ) | tải trực tiếp: `BODY` | `/codenavi/game` (Game — CodeNavi) |
| `extra-game-level-404` | Game level — API lỗi 404 → renderRouteError | `/codenavi/game/level/99999` | Giữ hệ thống không sập — CodeNavi | Không mở được không gian học tập | nút `Thử lại` (0 link trong block; quay về qua shell topbar / hành động tại chỗ) | tải trực tiếp: `BODY` | `/codenavi/game` (Game — CodeNavi) |
| `extra-spa-404-view` | Route lạ trong SPA — view 404 và link Về kho bài tập | `/codenavi/no-such-entry-nav26` | Không tìm thấy trang — CodeNavi | Không tìm thấy trang | link `Về kho bài tập` → `/codenavi` | đo độc lập ở mục focus nút vào | `/codenavi` (CodeNavi) |
| `extra-hard-404` | Route lạ tải cứng (goto) — HTTP 404 text thuần từ server | `/codenavi/no-such-entry-nav26undefined` |  | Not found | quay về qua shell topbar | tải trực tiếp: — | — |
| `guest-history-empty` | Lịch sử guest — Đăng nhập để xem bài nộp | `/codenavi/history` | Lịch sử bài nộp — CodeNavi | Đăng nhập để xem bài nộp | link `Về kho bài tập` → `/codenavi` | tải trực tiếp: `BODY` | `/codenavi` (CodeNavi) |
| `guest-author-forbidden` | Biên soạn guest — Cần quyền biên soạn đề (0 link/nút trong main) | `/codenavi/author` | Biên soạn — CodeNavi | Cần quyền biên soạn đề | quay về qua shell topbar | tải trực tiếp: `BODY` | — |

Bổ sung chi tiết đã click thật từ các trạng thái rỗng:

- **Kho bộ lọc rỗng**: bấm nút `Xóa bộ lọc` quay về URL `/codenavi?page=1` (tham số `q` bị xóa sạch), ô tìm kiếm `input[aria-label="Tìm bài"]` có giá trị rỗng (`""`), danh sách 20 bài trang đầu hiện lại; focus sau bấm nút là `BODY` (do nút bị gỡ khi danh sách render lại, router không re-render nên không gọi `main.focus`).
- **Kho thật sự 0 bài** (`catalogZeroState`): app không seed bài có API trả `total: 0`; view vẫn rơi vào cùng nhánh `!data.items.length` với thông báo h2 `Chưa có bài phù hợp` và nút `Xóa bộ lọc` — tức copy thông báo chưa phân biệt "bộ lọc không khớp" với "kho chưa có bài nào" (ghi nhận quan sát sản phẩm, không chặn mục bàn giao bằng chứng).
- **Hàng không có link quay về trong block lỗi/rỗng**: `route-1-contest-detail-missing`, `extra-workspace-404`, `extra-game-level-404` và `guest-author-forbidden` có `mainLinkCount = 0` (0 thẻ `<a>` trong `#cn-main`) và hành động chính là nút `Thử lại` (hoặc 0 nút trong `guest-author-forbidden`, nơi `#cn-main` có **0 nút** và phải quay về qua **6 link topbar**). Các thao tác click topbar Game/Contest từ màn lỗi đã được click thật và điều hướng tiếp bình thường (router không sập).
- **Link quay lại sảnh game**: `a.cn-game-back` có nhãn thật `← Bản đồ`, `href` `/codenavi/game`, khi click từ màn level chuyển tại chỗ về sảnh game với tiêu đề `Game — CodeNavi` và focus `MAIN#cn-main`.
- **Lọc sảnh game không khớp**: nhập `zzzz-no-level-nav26` vào `input[aria-label="Tìm level"]` → block `.cn-game-empty-filter` hiện (`hidden=false`), đoạn văn `<p>` `Không tìm thấy level phù hợp.`, số world hiển thị thực (`visibleWorldsCount`) = **0** (12 phần tử world vẫn nằm trong DOM). Bấm `Xóa bộ lọc` (`.cn-game-filter-reset`) → block chuyển `hidden=true` (`extra` = `"hidden"`), **12** world hiện lại.

---

## 4. Điểm focus và tiêu đề cho từng nút vào (đã click thật bằng Playwright)

Quy tắc của router trong `apps/web/src/main.mjs`: sau khi `await route.load(...)` hoàn tất ở nhánh route hợp lệ và trang đã qua lần boot đầu (`booted === true`), router gọi `main.focus({ preventScroll: true })` lên `<main id="cn-main" tabindex="-1">`. Khi tải trang mới lần đầu (`goto`/refresh), focus tự nhiên của trình duyệt là `BODY` (đo đúng trên 10 URL và tab mới). Khi điều hướng bằng full-page reload (`location.href` sau đăng nhập hoặc link `.cn-plan-launch` bị React `stopPropagation`), focus cũng là `BODY`.

| ID nút vào | Điểm xuất phát và selector click | href trước click | URL sau click | `document.title` | Qua SPA router không | `document.activeElement` | Mục nav `aria-current` |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `account-link-guest-from-game` | `/codenavi/game` → `#cn-account` | `/codenavi/account` | `/codenavi/account` | Tài khoản — CodeNavi | Có | `MAIN#cn-main` | `null` |
| `brand-from-game` | `/codenavi/game` → `a.cn-brand` | `/codenavi` | `/codenavi` | CodeNavi | Có | `MAIN#cn-main` | `practice` |
| `game-level-card` | `/codenavi/game` → `.cn-game-level-card[href="/codenavi/game/level/41"]` | `/codenavi/game/level/41` | `/codenavi/game/level/41` | Giữ hệ thống không sập — CodeNavi | Có | `MAIN#cn-main` | `game` |
| `level-back-link` | `/codenavi/game/level/1` → `a.cn-game-back` | `/codenavi/game` | `/codenavi/game` | Game — CodeNavi | Có | `MAIN#cn-main` | `game` |
| `plan-launch-mpa` | `/codenavi` → `.cn-plan-launch` | `/codenavi/game` | `/codenavi/game` | Game — CodeNavi | **Không** (full MPA reload) | `BODY` | `game` |
| `topbar-account-dev-signed-in` | `/codenavi/game` → `#cn-account` | `/codenavi/history` | `/codenavi/history` | Lịch sử bài nộp — CodeNavi | Có | `MAIN#cn-main` | `history` |
| `topbar-author` | `/codenavi` → `.cn-nav a[data-nav="author"]` | `/codenavi/author` | `/codenavi/author` | Biên soạn — CodeNavi | Có | `MAIN#cn-main` | `author` |
| `topbar-contests` | `/codenavi` → `.cn-nav a[data-nav="contests"]` | `/codenavi/contests` | `/codenavi/contests` | Contest — CodeNavi | Có | `MAIN#cn-main` | `contests` |
| `topbar-game` | `/codenavi` → `.cn-nav a[data-nav="game"]` | `/codenavi/game` | `/codenavi/game` | Game — CodeNavi | Có | `MAIN#cn-main` | `game` |
| `topbar-history` | `/codenavi` → `.cn-nav a[data-nav="history"]` | `/codenavi/history` | `/codenavi/history` | Lịch sử bài nộp — CodeNavi | Có | `MAIN#cn-main` | `history` |
| `topbar-leaderboard` | `/codenavi` → `.cn-nav a[data-nav="leaderboard"]` | `/codenavi/leaderboard` | `/codenavi/leaderboard` | Xếp hạng — CodeNavi | Có | `MAIN#cn-main` | `leaderboard` |
| `topbar-practice-from-game` | `/codenavi/game` → `.cn-nav a[data-nav="practice"]` | `/codenavi` | `/codenavi` | CodeNavi | Có | `MAIN#cn-main` | `practice` |
| `topbar-practice-same-route` | `/codenavi` → `.cn-nav a[data-nav="practice"]` | `/codenavi` | `/codenavi` | CodeNavi | Có | `A` | `practice` |

Nhận xét quan trọng đo từ bảng:

- Click mục nav `Luyện tập` (`practice`) **khi đã đứng sẵn tại URL `/codenavi`** bị router bỏ qua sớm (`url.pathname === location.pathname && url.search === location.search` → return, không re-render), nên focus vẫn nằm trên thẻ `A` vừa click — đây là hành vi thật đúng code, không phải lỗi.
- Link `Chơi` trên thẻ lộ trình `.cn-plan-launch` bị full-page reload (`spaSurvived = false`), focus rơi về `BODY` thay vì `MAIN#cn-main` (`PLAN_LAUNCH_LINK_FULL_RELOAD_NO_MAIN_FOCUS`, mức low).
- Tài khoản khi đã đăng nhập dev (`Dev Engineer`): `syncAccount` gán `href` `/codenavi/history` nên nút tài khoản đi tới Lịch sử (`MAIN#cn-main`, `aria-current` nav là `history`). Với **guest**, `#cn-account` có nhãn `Đăng nhập` và `href` `/codenavi/account`; click từ `/codenavi/game` sang trang đăng nhập giữ focus `MAIN#cn-main`, `aria-current` của `.cn-nav` là `null` (`route.nav = null` của route `account`).
- View 404 trong SPA (`!route`): nhánh này không có `await route.load` nên `main.focus()` chạy đồng bộ ngay trong sự kiện click trước khi trình duyệt xử lý hậu xử lý focus của phần tử anchor vừa bị gỡ — ở một số lượt focus sau click có thể rơi về `BODY` thay vì `MAIN#cn-main`. Để không che giấu tính nhạy thởi điểm đó, hàng `extra-spa-404-view` đặt `activeFocus` là `null` trong snapshot so khớp `deepEqual`, và kiểm chứng chắc chắn ở thao tác click tiếp link `Về kho bài tập` (đi về catalog bất đồng bộ → title `CodeNavi`, pathname `/codenavi`). Tiêu đề `Không tìm thấy trang — CodeNavi` và link quay về `/codenavi` của view 404 luôn đúng.

---

## 5. Đo các tiểu mục của 3 mục hành vi còn mở

### 5.1 Liên kết cũ, tìm nhanh, Back, refresh, tab mới, đăng nhập giữa luồng, tiêu đề & focus (Mục 1 checklist / chỉ số 0)

- **Liên kết API cũ (legacy alias API)**: fixture `route-snapshot.json` có **12** operation gắn `legacyAlias: true`. Trong phiên trình duyệt thật đã gọi thành công **5** alias GET cũ (`/session`, `/capabilities`, `/problems`, `/problems/1`, `/leaderboard`) — cả **5** đều trả HTTP **200**. Web client của HEAD cũng gọi các đường dẫn tương thích này thành công.
- **Liên kết web cũ**: router không có bảng redirect alias web (`redirectFields = 0`). `/problems/1` (thiếu `/codenavi`) và `/codenavi/practice` tải cứng đều **HTTP 404** `Not found` (`LEGACY_UNPREFIXED_WEB_LINKS_404` giữ mở).
- **Tìm nhanh**: từ `/codenavi?q=paid` bấm nút topbar `#cn-cmdk` mở palette với ô input prefill đúng `paid` và focus ngay trên class `cn-palette-input`, URL search giữ nguyên `?q=paid`. Từ Kho bài bấm `Ctrl+K`, gõ `Game campaign`: lựa chọn đầu tiên đọc được là `Chiến dịch Game`; bấm `Enter` đi tại chỗ tới `/codenavi/game`, tiêu đề `Game — CodeNavi`, focus `MAIN#cn-main`. Phím tắt `g` rồi `h` từ `/game` về `/codenavi/history`, title `Lịch sử bài nộp — CodeNavi`, focus `MAIN#cn-main`.
- **Back / refresh / tab mới**: bộ lọc catalog đặt qua click thẻ SQL và gõ `paid` cho URL `?page=1&track=sql&mode=sql_query&q=paid`; click hàng bài sang workspace (`21. Đơn hàng đã thanh toán`) rồi `goBack()` trả về đúng chuỗi query cũ từng ký tự (`backUrlMatchesExact = true`), ô tìm kiếm vẫn `paid`, bảng chỉ hiện bài id **21** (`backVisibleProblemIds = [21]`), focus `MAIN#cn-main`. Refresh tại `/codenavi/game/level/21` giữ đúng URL và h1 `Đơn hàng đã thanh toán`. Mở tab thứ hai bằng `context.newPage()` với URL bộ lọc → tab 2 giữ `q=paid`, hàng bài 21, focus `BODY` ban đầu, còn tab 1 vẫn đứng nguyên ở `/codenavi/game/level/21` không bị nhiễu.
- **Yêu cầu đăng nhập giữa luồng (server `devLocal: false` thật, cookie HttpOnly + CSRF 64 ký tự, `/session` trả `user: null`)**:
  - Guest gọi API được bảo vệ bằng `fetch` same-origin: `GET /submissions` → **401**, `GET /game/profile` → **401** (ghi `gameProfileStatus` và `submissionsStatus` đều 401). Cookie phiên HttpOnly không đọc được bằng `document.cookie` (`httpOnlyCookieHidesSidFromJs = true`).
  - App dùng **guest session + chặn tại hành động/API** chứ không tự redirect mọi trang protected về màn đăng nhập: sảnh `/game` của guest vẫn render bản đồ 12 world; trang `/history` của guest hiện block `Đăng nhập để xem bài nộp` với link `Về kho bài tập` (`/codenavi`) và nút đăng nhập nằm ở `#cn-account` trên topbar; trang `/author` của guest hiện `Cần quyền biên soạn đề` (0 link, 0 nút trong main).
  - **CTA có `?next=`**: mở trực tiếp `/codenavi/account?next=%2Fgame` và đăng nhập bằng tài khoản vừa đăng ký qua form thật → sau đăng nhập full load về đúng `/codenavi/game` (title `Game — CodeNavi`, focus `BODY` do nạp lại trang), khớp kết quả hàm thuần `evaluateReturnTarget('/game')`. Với `next=https://evil.example/phish` → bị từ chối, rơi về an toàn `/codenavi/history` trên cùng origin (`sameOrigin = true`); trợ thủ `evaluateReturnTarget` cũng từ chối `//evil.example/phish` và chuỗi rỗng về `/history`.
  - **Nút Đăng nhập chung ở topbar mất đích quay lại**: đang ở luồng chung, `syncAccount()` gán href cứng `/codenavi/account` không kèm `next` (`topbarLoginStartHref = "/codenavi/account"`); sau khi đăng ký tài khoản từ nút này, `postAuthPath()` mặc định đưa về `/codenavi/history` (`topbarRegisterAfter.landedPath`) thay vì quay lại `/game` nơi bắt đầu (`TOPBAR_LOGIN_LOSES_RETURN_PATH`).
- **Tiêu đề**: các màn route tĩnh (Game, Contest, Leaderboard, History, Account, Author) đổi đúng title tiếng Việt sau chuyển; workspace bài ghi đè title thành `<id>. <tên bài> — CodeNavi` (VD `1. Tổng kiện hàng tại các kho — CodeNavi`). Tuy nhiên cả 4 màn game level thuộc 4 môn khác nhau (`levelId` 1, 21, 41, 62) đều mang cùng `document.title` `Giữ hệ thống không sập — CodeNavi` (`GAME_LEVEL_STATIC_TITLE`, mặc dù h1 vẫn riêng biệt và đúng môn).

### 5.2 URL trực tiếp, bộ lọc quay lại và game đã chọn (Mục 2 checklist / chỉ số 1)

- URL trực tiếp chuẩn đều mở đúng màn (HTTP 200 ở trên), và hành trình TC-26 mở sâu → đổi môn qua palette → `goBack()` → `reload()` chạy song song 4 context cho **4 môn** đều trả về đúng URL level và h1 riêng, giữ nguyên lớp layout (`cn-game-level-code`, `cn-game-level-studio`, `cn-game-level-pattern`):

| Môn | Level ID | h1 sau Back và reload | Lớp màn khớp | URL sau Back/reload khớp | document.title |
| --- | --- | --- | --- | --- | --- |
| algorithm | 1 | `Tổng kiện hàng tại các kho` | `true` (`cn-game-level-code`) | `true` | `Giữ hệ thống không sập — CodeNavi` |
| sql | 21 | `Đơn hàng đã thanh toán` | `true` (`cn-game-level-code`) | `true` | `Giữ hệ thống không sập — CodeNavi` |
| system_design | 41 | `Blog bùng nổ sau một đêm` | `true` (`cn-game-level-studio`) | `true` | `Giữ hệ thống không sập — CodeNavi` |
| design_pattern | 62 | `Strategy: Động cơ tính giá linh hoạt` | `true` (`cn-game-level-pattern`) | `true` | `Giữ hệ thống không sập — CodeNavi` |

- **Điểm chưa đạt giữ mở mục này**:
  - `/codenavi/game?pillar=sql` bị bỏ qua (`GAME_PILLAR_QUERY_IGNORED`): tab active `aria-pressed=true` vẫn là `all`, hiển thị **12** world thay vì 2 world SQL.
  - Bộ lọc sảnh game không ghi URL và mất khi Back (`GAME_MAP_FILTER_NOT_IN_URL_OR_BACK`): bấm `[data-mode-filter="sql"]` hiện đúng **2** world SQL nhưng `location.search` vẫn rỗng (`""`); đi vào level rồi Back quay lại sảnh thì tab active reset về `all` và hiện lại **12** world.
  - Tải cứng trực tiếp URL có dấu `/` cuối `/codenavi/game/` trả **HTTP 404** (`TRAILING_SLASH_DIRECT_LOAD_404`).

### 5.3 URL bộ lọc được phép chia sẻ, cuộn theo route, khôi phục lựa chọn và kiểm lại quyền (Mục 3 checklist / chỉ số 2)

- **URL chỉ giữ bộ lọc được phép chia sẻ**: các thao tác lọc UI của catalog chỉ ghi các khóa trong danh sách cho phép (9 khóa `track`, `mode`, `difficulty`, `q`, `page`, `progress`, `runtime`, `tag`, `saved` trong `SHAREABLE_CATALOG_KEYS` của `route-state.mjs`, khớp vòng lặp `query.set` ở `catalog-view.mjs`). URL bộ lọc thực đo `?page=1&track=sql&mode=sql_query&q=paid` chỉ chứa 4 khóa `page`, `track`, `mode`, `q` (cả 4 đều thuộc allowlist; `projectShareableKeepsAllAppliedKeys = true`). Token CSRF (64 ký tự) **không** xuất hiện trong URL (`csrfTokenInUrl = false`). Cả `history.state` trước lẫn sau Back đều là `null` (router dùng `history.pushState(null, '', url)` và catalog dùng `replaceState(null, ...)`) — không nhét token hay dữ liệu nội bộ vào `history.state`.
- **Query lạ không bị lọc (`URL_JUNK_QUERY_NOT_STRIPPED`)**: mở URL `?track=sql&junk=hello&token=secret123&track=bogus`, sau khi catalog nạp xong URL còn `?track=sql&junk=hello&token=secret123` — `track` lặp bị gộp còn một giá trị `sql` nhưng `junk=hello` và `token=secret123` vẫn nằm lại trên URL (dù `history.state` vẫn `null`). Trợ thủ thuần `projectShareableQuery` trên cùng đầu vào cho kết quả chuẩn `?track=sql` với `droppedKeys = ["junk", "token"]`, chứng tỏ khoảng lệch nằm ở việc view giữ nguyên `URLSearchParams` ban đầu thay vì chiếu qua danh sách khóa được phép chia sẻ.
- **Cuộn theo route (`ROUTE_SCROLL_RESTORATION_UNMANAGED`)**: `main.mjs` không chứa mã lưu/khôi phục `scrollY` hoặc `scrollRestoration` (`routerManagesScrollInMainSource = false`) và `history.scrollRestoration` đo được là `"auto"` (trông cậy trình duyệt). Đo cụ thể khi cuộn catalog tới `Y = 600` (đạt đúng `scrollY = 600` trước khi click mở bài) rồi Back: `catalogRestoredExact = false` (không về đúng 600). Cuộn sảnh game tới `Y = 1100` (đạt đúng `1100`) → mở level rồi Back: `gameRestoredExact = false` (không về đúng 1100). Vị trí thực sau Back biến động giữa các phiên theo lịch render bất đồng bộ của trình duyệt: các lần chạy bằng chứng ghi nhận mẫu số đo sau Back là **386** và **0** (lượt trước còn ghi **0**, và báo cáo TC-26 trước từng đo **400 → 672**), cho thấy hành vi không được router bảo đảm. Để file bằng chứng canonical bất biến giữa các lần chạy, JSON lưu `beforeY` và cờ boolean `restoredExact` còn mẫu giá trị sau Back thô được test in ra qua diagnostic mà không đưa vào `payloadSha256`.
- **Kiểm lại quyền khi mở link (`REVOKED_LINK_CACHED_LEAK` mức high)**:
  - Server thật thu hồi quyền bằng cách đặt `hidden: true` trong collection `problems` của `MemoryStore` cho bài `12`. Khi tài khoản thường (không phải admin dev) gọi trực tiếp API chi tiết bài, server trả **HTTP 404** ngay (`statusWhenFetchedDirectly = 404`, kiểm lại quyền ở server là tức thởi và không cache `pdoc`).
  - **Link lạnh (chưa có cache)**: mở bằng trang mới trong context mới dùng lại chính cookie phiên của user → trình duyệt gửi **đúng 1 request API** chi tiết bài, nhận `[404]` (`apiStatuses: [404]`), render h2 `Không tải được đề bài`, tiêu đề trang về `CodeNavi`, **không lộ** canary tên bài trong DOM hay `document.title` (`canaryInDom = false`, `canaryInTitle = false`). Bấm tiếp mục topbar `Game` từ màn lỗi vẫn sang `/codenavi/game` bình thường với focus `MAIN#cn-main`. (Bài không tồn tại `99999` cũng có cùng nhánh an toàn `Không tải được đề bài` như bảng hàng `extra-workspace-404`.)
  - **Link đã nằm trong cache 15s rồi bị thu hồi**: user mở bài 12 hợp lệ (tiêu đề lúc được phép `12. Kiểm tra ngoặc nhiệm vụ — CodeNavi`), điều hướng sang `/codenavi/leaderboard`, bị đặt `hidden=true` trên server, rồi bấm `goBack()` trong vòng TTL **15000 ms** của `fetchProblemCached` → trình duyệt thực hiện **0 request API** kiểm lại quyền (`detailApiCallsDuringBack = 0`), hiện lại nguyên h1 và tên bài bị thu hồi, canary có mặt trong DOM (`true`) lẫn `document.title` (`true`). Đây là lý do mục kiểm lại quyền khi mở link phải **giữ mở**.

---

## 6. Danh sách `specGaps` và quyết định cho 4 checkbox

Tổng cộng **10** `specGap` được phát hiện trực tiếp từ điều kiện đo trong phiên Chromium và khóa đồng bộ `deepEqual` giữa file bằng chứng và lượt chạy trực tiếp trong test. Trường `checklistItems` trong JSON dùng chỉ số **0–3** của 4 dòng `- [ ]` còn lại (0 = Đối chiếu liên kết cũ…, 1 = Từ URL trực tiếp…, 2 = URL giữ bộ lọc…, 3 = Bàn giao bằng chứng).

| # | ID specGap | Mức | Tiêu mục spec chưa đạt | Mục checklist bị chặn | Số đo thật trong evidence | Trạng thái theo spec |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | `GAME_LEVEL_STATIC_TITLE` | medium | Gắn tiêu đề đúng màn sau chuyển (phân biệt môn/level) | chỉ số 0 (dòng mở thứ 1) | `{"h1StillDistinct":["Tổng kiện hàng tại các kho","Đơn hàng đã thanh toán","Blog bùng nổ sau một đêm","Strategy: Động cơ tính giá linh hoạt"],"staticTitle":"Giữ hệ thống không sập — CodeNavi","subjectsChecked":4}` | **Chưa đạt (FAIL theo spec, giữ mở)** |
| 2 | `GAME_MAP_FILTER_NOT_IN_URL_OR_BACK` | high | URL giữ lựa chọn sảnh game và khôi phục lựa chọn khi Back | chỉ số 1 (dòng mở thứ 2), chỉ số 2 (dòng mở thứ 3) | `{"afterBackActiveTab":"all","afterBackVisibleWorlds":12,"afterSelectUrlSearch":"","afterSelectVisibleWorlds":2}` | **Chưa đạt (FAIL theo spec, giữ mở)** |
| 3 | `GAME_PILLAR_QUERY_IGNORED` | high | URL /game?pillar=... mở đúng map môn đã chọn | chỉ số 1 (dòng mở thứ 2) | `{"activeTab":"all","expectedSqlWorlds":2,"urlSearch":"?pillar=sql","visibleWorlds":12}` | **Chưa đạt (FAIL theo spec, giữ mở)** |
| 4 | `LEGACY_UNPREFIXED_WEB_LINKS_404` | low | Đối chiếu liên kết cũ / giữ alias web khi chưa chuyển đường dẫn | chỉ số 0 (dòng mở thứ 1), chỉ số 1 (dòng mở thứ 2) | `{"codenaviPracticeDirectStatus":404,"routeRedirectFieldsCount":0,"unprefixedProblemsStatus":404}` | **Chưa đạt (FAIL theo spec, giữ mở)** |
| 5 | `PLAN_LAUNCH_LINK_FULL_RELOAD_NO_MAIN_FOCUS` | low | Focus hợp lý sau chuyển cho mỗi nút vào | chỉ số 0 (dòng mở thứ 1) | `{"focusAfterClick":"BODY","landedPath":"/codenavi/game","selector":".cn-plan-launch","spaSurvived":false}` | **Chưa đạt (FAIL theo spec, giữ mở)** |
| 6 | `REVOKED_LINK_CACHED_LEAK` | high | Kiểm lại quyền khi mở link; link bị thu hồi không lộ nội dung bài | chỉ số 2 (dòng mở thứ 3) | `{"canaryInDomAfterBack":true,"canaryInTitleAfterBack":true,"coldOpenApiStatuses":[404],"coldOpenCanariesAbsent":true,"detailApiCallsDuringBack":0,"problemCacheTtlMs":15000,"serverStatusAfterRevocation":404}` | **Chưa đạt (FAIL theo spec, giữ mở)** |
| 7 | `ROUTE_SCROLL_RESTORATION_UNMANAGED` | medium | Lịch sử giữ vị trí cuộn theo route | chỉ số 2 (dòng mở thứ 3) | `{"catalogRestoredExact":false,"gameRestoredExact":false,"routerManagesScrollInMainSource":false,"scrollRestorationSetting":"auto"}` | **Chưa đạt (FAIL theo spec, giữ mở)** |
| 8 | `TOPBAR_LOGIN_LOSES_RETURN_PATH` | medium | Yêu cầu đăng nhập giữa luồng giữ đích quay lại | chỉ số 0 (dòng mở thứ 1) | `{"afterAuthPath":"/codenavi/history","expectedReturnPath":"/codenavi/game","startHref":"/codenavi/account"}` | **Chưa đạt (FAIL theo spec, giữ mở)** |
| 9 | `TRAILING_SLASH_DIRECT_LOAD_404` | medium | Từ URL trực tiếp mở đúng màn kể cả dấu / cuối | chỉ số 0 (dòng mở thứ 1), chỉ số 1 (dòng mở thứ 2) | `{"edgeSpaPatternCount":12,"failingPaths":["/codenavi/game/","/codenavi/history/","/codenavi/game/level/1/"],"httpStatus":404}` | **Chưa đạt (FAIL theo spec, giữ mở)** |
| 10 | `URL_JUNK_QUERY_NOT_STRIPPED` | medium | URL giữ bộ lọc được phép chia sẻ, loại query lạ/token | chỉ số 2 (dòng mở thứ 3) | `{"helperDroppedKeys":["junk","token"],"historyStateIsNull":true,"remainingKeys":["junk","token"]}` | **Chưa đạt (FAIL theo spec, giữ mở)** |

Quyết định đề xuất cho controller (đã ghi vào file proposals JSON, không sửa trực tiếp file phase):

| Mục | Nội dung tắt | Hành động đề xuất | Lý do |
| --- | --- | --- | --- |
| 0 (dòng đầu trong 4 mục) | Đối chiếu liên kết cũ, tìm nhanh, Back, refresh, tab mới… title & focus | **`open`** | Dính 5 gap: `LEGACY_UNPREFIXED_WEB_LINKS_404`, `TRAILING_SLASH_DIRECT_LOAD_404`, `GAME_LEVEL_STATIC_TITLE`, `TOPBAR_LOGIN_LOSES_RETURN_PATH`, `PLAN_LAUNCH_LINK_FULL_RELOAD_NO_MAIN_FOCUS` (dù tìm nhanh, phím tắt, Back/refresh/tab mới bộ lọc và login `?next=` có `next` đều PASS). |
| 1 (dòng thứ hai) | Từ URL trực tiếp mở đúng màn, quay lại đúng bộ lọc, không đổi game | **`open`** | Dính 3 gap: `GAME_PILLAR_QUERY_IGNORED`, `GAME_MAP_FILTER_NOT_IN_URL_OR_BACK`, `TRAILING_SLASH_DIRECT_LOAD_404` (dù 4 môn Back+reload giữ game và bộ lọc catalog Back đều PASS). |
| 2 (dòng thứ ba) | URL giữ bộ lọc chia sẻ, cuộn theo route, khôi phục lựa chọn, kiểm lại quyền | **`open`** | Dính 4 gap: `URL_JUNK_QUERY_NOT_STRIPPED`, `ROUTE_SCROLL_RESTORATION_UNMANAGED`, `GAME_MAP_FILTER_NOT_IN_URL_OR_BACK`, `REVOKED_LINK_CACHED_LEAK` (bộ lọc catalog chia sẻ/Back và link lạnh 404 an toàn đều PASS). |
| 3 (dòng thứ tư) | Bàn giao bằng chứng — sơ đồ route, trạng thái rỗng, đích quay về, focus mỗi nút vào | **`tick`** (phạm vi bàn giao bằng chứng offline Chromium) | Đủ 4 thành phần bàn giao máy kiểm chứng được: SVG route map từ bảng route thật, JSON canonical kèm SHA-256, bảng 17 hàng trạng thái rỗng/đích quay về/focus đối chiếu DOM thật cho cả 10 route + trạng thái lỗi/guest và 13 mục focus nút vào, kèm trợ thủ domain thuần và test pass 100% không skip. Mọi màn thiếu link quay về trong block hoặc rơi focus về `BODY` đều được ghi trung thực; lỗi sản phẩm liên quan đã giữ mở ở mục 0–2 và các giới hạn nghiên cứu người dùng / hạ tầng ở mục 7. |

---

## 7. Các phạm vi `NOT_RUN` và ranh giới chưa khẳng định

- **`NOT_RUN_HUMAN_STUDY`**: chưa có phiên nghiên cứu trải nghiệm với người dùng cuối thật đánh giá độ dễ hiểu của cây điều hướng, nhãn "Luyện tập/Bài nộp/Contest" so với tên trong spec hay copy trạng thái rỗng.
- **Trình đọc màn hình / TalkBack / thiết bị vật lý — `NOT_RUN`**: chưa chạy NVDA/JAWS/TalkBack hay máy Android thật cho luồng điều hướng này; các số đo focus chỉ dựa trên `document.activeElement` trong Chromium headless trên Windows.
- **Trình duyệt ngoài Chromium — `NOT_RUN`**: không chạy Firefox, WebKit/Safari hay WebView trên thiết bị. Hành vi khôi phục cuộn của engine khác chưa được đánh giá.
- **MongoDB / hạ tầng production — `NOT_RUN`**: không chạm production MongoDB hay replica set thật; toàn bộ dữ liệu nằm trong `MemoryStore` tạo mới trong tiến trình và được dọn khi `app.close()`.
- **Chấm bài sandbox bên ngoài — `NOT_RUN_EXTERNAL_SANDBOX`**: audit không chạy/nộp code learner nên không thực thi sandbox chấm bài nào.
- **Deploy/edge thật và GitHub Actions CI — `NOT_RUN` / `NOT_RUN_CI`**: chưa chạy trên reverse proxy/Caddy/CDN đã deploy hay phiên CI trên GitHub Actions; kết quả nói trên chỉ phản ánh server in-process trên cây `git archive HEAD` sạch với cổng ephemeral `127.0.0.1`.
- **Đồng bộ thu hồi quyền liên thiết bị qua push (SSE/WebSocket) — `NOT_RUN`**: phép thử thu hồi quyền dùng thay đổi cờ `hidden` trong `MemoryStore` rồi quan sát hành vi cache module phía client trong cùng ngữ cảnh trình duyệt, không kiểm kênh đẩy thông báo giữa hai máy khác nhau.

---

## 8. Lệnh chạy kiểm chứng trên cây sạch

```sh
node --test tests/infra/navigation-phase26.test.mjs
node --test tests/infra/folder-layout.test.mjs tests/contracts/api-evolution-tc22.test.mjs
node infra/scripts/gates/boundaries.mjs
node infra/scripts/gates/check-doc-links.mjs docs/navigation-phase26.md
```

Mọi file nguồn trong script và test đều resolve qua `import.meta.url` (gốc cây chứa chính file đó); không đọc thư mục kế hoạch, không đọc metadata git và không phụ thuộc working directory khi chạy.
