# CodeNavi Design System

Design System của `apps/web` được tổ chức theo ownership, không theo một file CSS nguyên khối. Đợt tách thư mục chỉ thay đổi nơi chứa rule; màu, spacing, typography, breakpoint và visual design giữ nguyên.

## Cascade contract

`apps/web/index.html` vẫn tải đúng bốn URL legacy theo thứ tự sau. Mỗi URL là một façade chỉ chứa comment và `@import`; không được viết rule trực tiếp trong façade.

1. `styles/tokens.css`
   1. `design-system/tokens/primitives.css`
   2. `design-system/tokens/themes.css`
   3. `design-system/tokens/skins.css`
   4. `design-system/tokens/base.css`
2. `styles/layout.css`
   1. `design-system/components/shell.css`
   2. `design-system/components/catalog.css`
   3. `design-system/components/workspace.css`
   4. `design-system/responsive/layout.css`
   5. `design-system/components/overlays.css`
   6. `design-system/components/command-palette.css`
   7. `design-system/components/shortcuts.css`
   8. `design-system/components/command-deck.css`
   9. `design-system/components/onboarding.css`
   10. `design-system/components/feedback.css`
   11. `design-system/responsive/overlays.css`
   12. `design-system/components/auth.css`
3. `styles/studios.css`
   1. `design-system/features/system-design.css`
   2. `design-system/features/pattern-studio.css`
   3. `design-system/responsive/studios.css`
4. `styles/contests.css`
   1. `design-system/features/contests.css`
   2. `design-system/features/leaderboard.css`
   3. `design-system/features/game.css`
   4. `design-system/responsive/contests.css`
   5. `design-system/responsive/game.css`

Thứ tự trên là một phần của public behavior. Không được dồn toàn bộ responsive rule xuống cuối hoặc sắp xếp lại import theo tên file: `responsive/layout.css` hiện đứng trước overlay, `responsive/overlays.css` đứng trước auth, và các responsive studio/contest đứng sau feature rule tương ứng.

## Ownership

| Thư mục | Owner và phạm vi |
| --- | --- |
| `design-system/tokens/primitives.css` | Primitive scale trên `:root`: radius, spacing, type, weight, motion, layout/z, focus ring, data-viz và UML token mặc định (light). |
| `design-system/tokens/themes.css` | Ownership của theme: `:root` giữ page backdrop light `--bg-page` (dark override trên `html[data-theme='dark'] body` / `body:has(.cn-app[data-theme='dark'])`), light/dark semantic palette của `.cn-app`, `--backdrop`, shadow theme tokens và dark data-viz/UML override. |
| `design-system/tokens/skins.css` | Semantic skin aliases cho trục `data-skin` (Soft/Sketch), orthogonal với light/dark theme; Soft là bộ mặc định trên `.cn-app`, Sketch override đủ cùng tập key, không có block Soft trùng lặp và không đổi primitive palette. |
| `design-system/tokens/base.css` | Base/reset/accessibility dùng chung: body reset (`margin: 0; min-height: 100vh`), box sizing, font inheritance, disabled cho button/input/select/textarea/`aria-disabled`, skip link, focus-visible, hidden, tabular numerals và reduced-motion. Đây là nơi duy nhất được phép dùng `!important` (disabled override và reduced-motion). |
| `design-system/components/` | Rule dùng chung cho shell, catalog, workspace, overlay/modal, command palette, shortcut map, command deck (search/meta/section/highlight của hai overlay lệnh), onboarding, loading feedback và auth. |
| `design-system/components/command-deck.css` | Refinement cho command palette và shortcut map: input tìm kiếm, metadata kết quả, section headings, match highlight, kbd hints, filter chips, empty/error/loading state; phụ thuộc token của `tokens/`, load sau `command-palette.css` và `shortcuts.css`. |
| `design-system/features/` | Rule thuộc một feature: System Design Crash Lab, Design Pattern Studio, contest, leaderboard và game campaign. |
| `design-system/responsive/` | Media query theo đúng vị trí cascade ban đầu của layout, overlay, studio, contest/leaderboard và game. |

Primitive token không được import component/feature rule. Component dùng token hiện có thay vì tạo một palette riêng; feature rule chỉ nên phụ thuộc token và shared component contract, không tạo một Design System song song.

## Token và accessibility invariants

- `index.html` không chứa `<style>` inline; body reset nằm trong `tokens/base.css`. Skip link `.cn-skip` nằm trong `.cn-app` để dùng token scope, ẩn trước khi nhận focus, hiện rõ với target tối thiểu 44px và focus ring khi focus/focus-visible; `href="#cn-main"` trỏ tới `<main id="cn-main" tabindex="-1">`.
- `--danger` chỉ dùng cho border/fill; mọi text lỗi dùng `--danger-ink` để đạt WCAG AA trên `--danger-soft` ở cả light và dark. `--backdrop` là token duy nhất cho `.cn-backdrop`.
- Semantic palette light/dark phải có cùng tập key; dark có thể override thêm các key data-viz/UML vốn có default trong `primitives.css`. Soft dùng default `.cn-app`, Sketch override đủ cùng tập key.
- Không dùng `outline: none` / `outline: 0`; `:focus-visible` giữ ring chung. `!important` chỉ được phép trong `tokens/base.css`. SVG UML node có focus-visible stroke riêng trong `pattern-studio.css`.
- Static tests trong `tests/e2e/design-system.test.mjs` kiểm tra cascade/import khớp tài liệu, token reference ownership, parity light/dark và Soft/Sketch, contrast các cặp semantic chính ở cả hai theme, cùng các invariant trên. `tests/e2e/appearance.test.mjs` kiểm tra `theme-boot.js` với storage bị chặn hoặc giá trị không hợp lệ, và kiểm tra parity giữa pre-paint boot với `core/ui/theme.mjs` (module dùng chung cho `main.mjs`).
- Rule JS/CSS: static presentation style phải nằm trong module Design System, JS chỉ được set geometry/state động (`left`/`top`/`width`/`height`/`transform`/`gridTemplateColumns`/`fontSize`/zen flex/theme `colorScheme`). Các class dùng chung như `.cn-skeleton-row`, `.cn-field-error`, `.cn-diff-line`, `.cn-sample-chip`, `.cn-split-separator`, `.cn-profile-*` sống trong `components/feedback.css`; riêng `.cn-auth-field` (cặp control + `.cn-field-error` có `aria-describedby`) thuộc `apps/web/src/styles/design-system/components/auth.css`; JS không dùng `style.cssText`, static `style:` literal, `var(--danger)` cho text hoặc tự tạo skeleton/diff inline. Test hygiene trong `design-system.test.mjs` chặn hồi quy.

## LeetCode-inspired IDE và điều hướng học tập

- Workspace dùng shell full-viewport (`.cn-app:has(.cn-workspace)`) với header compact, drawer danh sách bài (`components/problem-drawer.mjs`, focus-trapped, cache catalog bounded 4 trang), điều hướng bài trước/sau/ngẫu nhiên, stopwatch, copy sample, custom testcase và console splitter có persist (`codenavi.consoleSplit`).
- Fallback editor dùng `components/code-editor-gutter.mjs`: gutter số dòng đồng bộ scroll, `Tab`/`Shift+Tab` indent 4 space, trạng thái `Ln/Col` và runtime; khi Monaco mount thì wrapper được giữ đồng bộ và dispose đúng vòng đời view.
- Catalog có progress bar Easy/Medium/Hard theo track, filter chips có thể xoá, sort cột có `aria-sort`, bookmark toggle optimistic có rollback, topic tag clickable và Pick-one; History có cột Runtime/Memory, Copy code, line-numbered diff; Contest list có KPI tổng quan; Leaderboard có podium top 3, highlight người dùng hiện tại và progress AC; Auth dùng layout split intro/form.
- Bộ icon SVG đồng nhất (`core/ui/icons.mjs`, nét 1.8px, `currentColor`, `aria-hidden`) dùng cho search/clock/copy/play/list/theme/layers… thay cho glyph rời rạc; pagination có numbered page pills (`aria-current="page"`) bên cạnh prev/next.
- Accessibility/interaction invariants: mọi overlay/modal mount trong `#cn-overlay-root` để kế thừa token scope; focus trap lọc `[hidden]`, `[inert]`, `[aria-hidden="true"]`, phần tử CSS-hidden và thêm roving keyboard cho tablist; notice/toast lỗi dùng assertive semantics, toast tạm dừng auto-dismiss khi hover/focus; `.cn-sr-only` là utility duy nhất cho nhãn chỉ đọc bằng screen reader; editor fallback giữ gutter/Ln-Col và `Tab` indent kể cả khi Monaco lỗi; các luồng lỗi/empty có Retry và trạng thái `aria-busy` được dọn đúng.
- WCAG 1.4.11: `--line-strong` (light `#7c8aa0`, dark `#64748b`) là border token cho control `.cn-input`/`.cn-select`, đạt ≥3:1 trên bg/panel/code cả hai theme. Authoring dùng file-picker kéo-thả có label/focus/error wiring, card sections và sticky action bar; static guards chặn orphan CSS, icon name không tồn tại, overlay append trực tiếp vào `body`, và outline reset biến thể (`outline-style:none`, `outline-width:0`, `outline-color:transparent`).
- Shared data layer (round 4): `core/http/catalog-cache.mjs` là nguồn duy nhất cho toàn bộ catalog (catalog view, problem drawer, prev/next/random, command palette) — cache theo session (domain+user), TTL 30s, dedupe in-flight, tối đa 4 trang song song, reject toàn bộ nếu một trang lỗi (không cache danh sách bị cắt), và `updateCatalogItem()` cập nhật bookmark tại chỗ. Profile strip cache engagement theo user (dedupe + TTL 30s, xoá cache khi submit) và có fallback Retry thay vì ẩn im lặng; `invalidateCatalog()`/`invalidateProfileStrip()` được gọi sau mutation.
- Modal/overlay invariants (round 4): `setBackgroundInert()` + `lockBackgroundScroll()` trong `core/ui/overlay.mjs` được dùng chung cho palette/shortcut map (drawer/contest giữ cơ chế tương đương), khôi phục idempotent `inert` và `body.cn-modal-open`; palette/shortcuts/drawer/contest dialog đều có `aria-labelledby` trỏ tới heading thật; shortcut map đọc được tổ hợp phím bằng screen reader; tour nhận focus vào card và trả focus khi đóng. Tablist (workspace left/console/mobile, catalog track, drawer track, contest lobby, author VI/EN) có `aria-controls`/`tabpanel`/`aria-labelledby`, roving `tabindex` và Arrow/Home/End. Kết quả workspace chỉ announce verdict/lifecycle qua live region ngắn (`#cn-result-status`), hint `#cn-run-submit-hint` không bị replace khi polling.
- Timezone & error semantics: contest `datetime-local` được hiểu cố định là giờ Việt Nam (UTC+7), có hint và validate khớp server (5 phút–30 ngày, freeze trong `[start, end)`); lỗi backend/frontend đều map sang thông điệp VI/EN đã bản địa hoá, fallback chung không lộ mã nội bộ. Lịch sử chi tiết/so sánh có request sequence + AbortController chống race; game chấp nhận lifecycle `canceled`, retry poll có backoff và giữ idempotency key tới khi terminal.
- AI/RAG & game UX (round 5): System Design workbench có panel **Sẵn sàng AI/RAG** (metrics theo đợt công khai, checklist vector_db/llm_router/semanticCache/tieredRouting/context cap/token throughput, quick-add nút AI còn thiếu), inspector có help captions + tokenCapacityPerSec, verdict có panel **AI/RAG & Token** (chi phí hạ tầng vs suy luận AI, tải nút AI, cấu hình, bước tiếp theo theo reason code), crash banner/wave table dùng nhãn lý do bản địa hoá (mã gốc chỉ ở metadata). Game hiển thị đúng world 3 Chaos & Multi-AZ / world 4 AI & RAG & Token Governance, mô tả world, topic bản địa hoá, hint tiers mở nội dung markdown thật (nudge/diagram/solution), và pattern levels có màn practice sạch thay vì workbench topology. Catalog dùng tên world bản địa hoá thay slug.
- Recommendation layer (round 6): `domain/recommendations.mjs` là pure engine giải thích được (deterministic, không bịa lịch sử): ưu tiên bài đang làm dở → bookmark → cùng track/chủ đề với bài hiện tại → track yếu nhất → thử thách kế tiếp → starter cho người mới; đa dạng track và fallback polish sao cho System Design đã giải. Catalog có panel **Đề xuất cho bạn** (3 card kèm lý do, cập nhật theo bookmark/snapshot), workspace chèn **Bài tiếp theo được đề xuất** sau khi AC, palette có lệnh **Mở bài tập được đề xuất**, game map có banner **Level tiếp theo** (ưu tiên vị trí hiện tại chưa hoàn thành), và RAG verdict có **Đề xuất tối ưu** theo cấu hình thực tế cho cả lỗi lẫn trường hợp đạt 1★/2★ (khoảng cách Gold, cache/tiered/replica cụ thể); quick-add AI tự nối dây từ `app_server` và bật sẵn `semanticCache` cho Redis.
- Game pattern playable + tác giả & RAG honesty (round 7): Level Design Pattern (53–67) chơi trực tiếp trong game bằng editor mã nguồn (runtime lọc theo capability, starter theo runtime, gutter, Ctrl/Cmd+Enter chạy, Ctrl/Cmd+Shift+Enter nộp), blueprint pattern, chạy/nộp thật qua `/game/runs` và render verdict 3 phase; backend cấp 3 sao cho submit AC (WA/run không sao) và chiếu `stars` cho cả `design_pattern`; editorial chỉ xuất hiện trong bậc gợi ý **Lời giải** kèm cảnh báo giới hạn 1 sao. Authoring lưu bản nháp theo target/user/domain vào localStorage (debounce, khôi phục sau reload, banner trạng thái, nút xoá bản nháp/tải lại bản máy chủ, `beforeunload` chỉ khi dirty, giữ bản nháp khi conflict với revision fetch, không ghi đè khi lưu lỗi quota). System Design inspector chỉ hiện `standbyMultiAz` cho các loại node engine thực sự đọc và mô tả đúng `circuitBreaker` (chỉ reset hệ số retry); quick-add/repair AI nối dây node hiện có, bật `semanticCache` + `singleflightLock`, checklist có `singleflight_lock`; RAG advice không khuyên hạ replica/tier dựa trên dữ liệu public-only cho submit và cảnh báo context cap công khai có thể thấp hơn wave ẩn. Contest lobby ẩn `tabpanel` không hoạt động khỏi a11y tree và giữ tab đang chọn qua rerender; login giữ deep link `/game` & `/game/level/N`; Pattern Studio/catalog bản địa hoá pattern family và hỗ trợ nội dung `{vi,en}` cho anti-pattern/tradeoffs.
- Pattern content VI + draft recency + game preview semantics (round 8): toàn bộ 15 pack Design Pattern có metadata hiển thị song ngữ `{vi,en}` (anti-pattern name/smell/symptoms, trade-offs whenToUse/pros/cons, tiêu đề & mô tả Phase A/B/C) sinh từ `packs/localized-display.mjs` và hiển thị qua blueprint/hints; blueprint hiển thị thêm danh sách triệu chứng anti-pattern. Draft workspace dùng `writeDraft`/`touchDraft` ghi chỉ mục recency (`codenavi:draft:index`) và `pruneDrafts` giữ tối đa 8 biến thể mới nhất mỗi (domain, user, problem), bảo vệ key đang ghi nên không xoá nhầm draft runtime; lỗi quota giữ bản nháp cũ. Level thuộc world chưa mở trên game map được đánh dấu `data-preview="true"` cùng nhãn trợ năng/CTA “Xem trước” thay vì “Vào level”.
- Auth & Account surface (round 9): `/account` dùng layout split với panel giá trị (mark, 4 pillar cards có icon, proof cookie HttpOnly) + card form tập trung; form đăng nhập/đăng ký/quên mật khẩu có segmented hierarchy (primary full-width, secondary ghost links), nút hiện/ẩn mật khẩu (`aria-pressed`, `aria-label` đổi theo trạng thái), hint username và checklist mật khẩu trực tiếp (Tối thiểu 12 ký tự → Cần thêm N → Đã đủ 12 ký tự). Khi đăng nhập, account dashboard có avatar initials, hai section card Xác minh email / Bảo mật mật khẩu, status pill theo trạng thái email (empty/warn/ok/error), sign-out nhẹ; toàn bộ dùng token, focus-visible rõ, layout 390 không tràn và được `pages-contrast` kiểm tra ở light/dark/390.
- Command palette & shortcut map (round 10): `core/interactions/command-search.mjs` là pure engine dùng chung cho tìm kiếm không phân biệt dấu tiếng Việt (`foldText`, `fuzzyMatch` trả index trên chuỗi gốc), grammar scope của palette (`>` lệnh, `#` bài tập, `@` gần đây), `scoreCommandQuery`, `highlightSegments` và `filterShortcutRows`. Palette có section headings khi ô tìm kiếm trống (Gần đây / Thao tác / Điều hướng), highlight ký tự khớp, kbd hints cho điều hướng `G P`… và tab workspace `1..4`, đếm kết quả live, loading/error có Retry, empty state có nút Xoá tìm kiếm / Xem mọi lệnh, phím Home/End/PageUp/PageDown ngoài ↑↓/Enter/Esc, lệnh Tài khoản và lệnh mở bảng phím tắt. Shortcut map có ô tìm kiếm không dấu, filter chips theo nhóm, đếm kết quả, đếm số phím theo nhóm, highlight match, nhãn modifier theo nền tảng (⌘ trên macOS), empty state xoá bộ lọc và footer `?`/`Esc`; focus vào ô tìm kiếm khi mở. CSS mới nằm trong `design-system/components/command-deck.css` (owner `layout.css`).
- Aurora visual refresh (round 11): tokens nâng cấp radius/type/shadow, palette teal–azure cho light (`#f6f8fb` canvas, `#0f766e`/`#0369a1` accent) và deep-navy cho dark (`#0b1220` canvas, `#5eead4`/`#7dd3fc` accent), giữ nguyên parity light/dark, skin Soft/Sketch và toàn bộ cặp contrast AA. Shell dùng topbar sticky glass, brand mark gradient, nav pill active, account pill và footer sticky đáy; catalog có hero band + mark, KPI card hover, segmented track tabs, `/` focus search, filter toolbar, table sticky header/hover bar, difficulty dot và empty-state motif; workspace/author/history/leaderboard/contests/game/system-design/pattern-studio dùng chung ngôn ngữ card gradient nhẹ, border accent-mix, pill/status và hero `.cn-page-hero`; overlays/tour/toast/skeleton/split-grip được tinh chỉnh cùng bộ token. Mobile ≤740px gom topbar thành 1 hàng brand + actions gọn và nav cuộn riêng; mọi trang 390px không tràn ngang.
- Tất cả component mới chỉ dùng token hiện có, hỗ trợ VI/EN, reduced-motion, keyboard/focus-visible và các invariant static test ở trên; không thêm inline static style hoặc palette riêng.

## Thêm hoặc sửa component

1. Chọn owner nhỏ nhất: token dùng chung → `tokens/`; rule tái sử dụng → `components/`; rule riêng của một feature → `features/`; media query → `responsive/` tại vị trí cascade phù hợp.
2. Tái sử dụng token hiện có. Không đổi màu, spacing hoặc breakpoint như một phần của refactor thuần cấu trúc.
3. Thêm module vào façade tương ứng tại vị trí cascade có chủ đích. Giữ façade mỏng và giữ bốn URL trong `index.html` ổn định trừ khi có thay đổi contract được phê duyệt riêng.
4. Cập nhật `tests/e2e/design-system.test.mjs` và tài liệu này trong cùng diff với thay đổi import.
5. Chạy tối thiểu:

```bash
node --test tests/e2e/design-system.test.mjs
npm run check
npm run test:e2e
```

Với thay đổi ảnh hưởng studio, catalog hoặc contest/leaderboard, chạy thêm suite tương ứng: `node tests/e2e/studio-browser.mjs`, `node tests/e2e/catalog-browser.mjs`, `node tests/e2e/pages-contrast.mjs`.
