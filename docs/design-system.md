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
   8. `design-system/components/onboarding.css`
   9. `design-system/components/feedback.css`
   10. `design-system/responsive/overlays.css`
   11. `design-system/components/auth.css`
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
| `design-system/tokens/primitives.css` | Primitive scale trên `:root`: radius, spacing, type, weight, motion, layout/z, focus ring, data-viz và UML token. |
| `design-system/tokens/themes.css` | Page backdrop, light/dark semantic palette và các token theme của `.cn-app`. |
| `design-system/tokens/skins.css` | Semantic skin aliases cho trục `data-skin` (Soft/Sketch), orthogonal với light/dark theme; chỉ override alias ngữ nghĩa, không đổi primitive palette. |
| `design-system/tokens/base.css` | Base/reset/accessibility dùng chung: box sizing, font inheritance, disabled, focus-visible, hidden, tabular numerals và reduced-motion. |
| `design-system/components/` | Rule dùng chung cho shell, catalog, workspace, overlay/modal, command palette, shortcut map, onboarding, loading feedback và auth. |
| `design-system/features/` | Rule thuộc một feature: System Design Crash Lab, Design Pattern Studio, contest, leaderboard và game campaign. |
| `design-system/responsive/` | Media query theo đúng vị trí cascade ban đầu của layout, overlay, studio, contest/leaderboard và game. |

Primitive token không được import component/feature rule. Component dùng token hiện có thay vì tạo một palette riêng; feature rule chỉ nên phụ thuộc token và shared component contract, không tạo một Design System song song.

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
