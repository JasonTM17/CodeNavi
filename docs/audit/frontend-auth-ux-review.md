# Frontend Auth UX Review — `/account` (auth-view.mjs)

Scope: read-only review of `apps/web/src/features/auth/auth-view.mjs`, `apps/web/src/main.mjs`,
`apps/web/index.html`, `apps/web/src/styles/layout.css`, `tests/e2e/browser-check.mjs`.
No code was changed.

## Correctness

- **Toggle button type risk (HIGH).** The login/register `toggle` is created via `button('', fn)`
  with no visible `type` in this file. If `dom.mjs`'s `button()` does not set `type="button"`,
  the toggle sits inside `<form>` and defaults to `type="submit"`, triggering a login attempt on
  every mode switch. Verify `dom.mjs`.
- **No client-side password policy.** Labels promise "minimum 12 characters" but the new-password
  input has no `minLength` / pattern; short passwords round-trip to the server and fail late.
  Same for username (maxLength 32 is set; no pattern for allowed characters).
- **Password-change inputs are not in a `<form>`.** The signed-in card's fields are loose
  siblings of the Change button, so pressing Enter in a field does nothing — a classic UX trap.
- **Dead code.** `sessionPayload()` is defined but never called in this module.
- **`refreshAndGo` uses `location.href`**, causing a full page reload instead of the in-place
  router used elsewhere (`navigate()`/`onClickNavigate`). Works (and refreshes the topbar
  account label via boot), but inconsistent and slower; a router-level re-render plus
  `syncAccount()` would match app conventions.
- Positive: `disposed` guard on the async `/session` fetch is correct — this is the first view
  honoring the L1 dispose contract in `main.mjs`.

## Accessibility

- Labels wrap inputs (implicit association) — good; `required` is set where appropriate.
- Errors/success go through the `#cn-notice` `role="status" aria-live="polite"` region — good,
  but errors are not associated with the offending field (`aria-describedby`/`aria-invalid`
  absent), and focus is not moved to the first invalid field.
- After `location.href` navigation the notice is lost anyway; before navigation the success
  message is briefly announced then discarded — consider persisting a flash message.
- Heading structure is sane (h1 → h2 → h3). Vietnamese/English strings are complete.
- No `inputmode`/`autocapitalize="none"` on the username field (mobile keyboards may
  auto-capitalize). `autocomplete` values (`username`, `current-password`, `new-password`)
  are correct per-mode.

## Responsive & visual polish

- `.cn-auth-shell` (max-width 680, centered) and `.cn-auth-card` are clean; inputs get a
  comfortable 2.75rem min-height. The `.cn-auth-card .cn-form-actions { display: grid }`
  override stacks submit + toggle full-width — good on mobile, but on desktop the toggle
  renders as a same-weight full-width button; visually it should be a secondary/ghost
  variant to establish hierarchy.
- The auth block has no dedicated small-screen rules; it inherits the generic 740px
  `.cn-form` padding — acceptable, but the card's `var(--space-6)` padding plus shell margin
  is untested below 390px (the e2e sweep does not cover `/account`).
- Long usernames render in `h2` unclamped; `#cn-account` in the topbar ellipsizes at 140px — fine.

## CSP compatibility

- The view builds DOM via `el()` (programmatic, no `innerHTML` from user data) — CSP-safe.
- Page-level constraints to carry into any CSP header: `style-src` must allow
  `fonts.googleapis.com`, `font-src` `fonts.gstatic.com` (Google Fonts), and the theme-boot
  script is an external same-origin file (no inline script needed). `auth-view.mjs` itself adds
  no inline styles, handlers, or eval — nothing blocks a strict `script-src 'self'` policy.
- E2E stubs the fonts hosts, so a strict CSP breaking fonts would not be caught by tests.

## Integration risks

- **No e2e coverage for `/account`**: `browser-check.mjs` never visits it, never exercises
  login/register/logout/change-password, and the 768px overflow sweep omits it. The auth
  surface was unverified end-to-end at the time of the original review.
- `main.mjs` notes every other view lacks `dispose()`; auth-view is the only one that has it —
  the router's guard is correct, but future copy-paste from other views will regress.
- Post-login redirect is hardcoded to `/history`; users arriving from a guarded route (e.g.
  `/author` deny state) lose their original destination — consider a `?next=` parameter.
- Logout redirects to `/account` (signed-out state) — reasonable, but consider the catalog as
  a friendlier landing for anonymous visitors.

## Stitch-informed design recommendations (MCP Stitch: NOT_VERIFIED)

No Stitch MCP server or API key is configured in this environment; the following are
pattern-informed suggestions and were **not** validated against Stitch output.

- Make the login/register toggle a segmented control or ghost link instead of a second
  full-width primary-looking button.
- Constrain the auth card to a narrower column (~420–480px) on desktop for a calmer form
  rhythm; center vertically within the viewport with generous top spacing.
- Add inline field-level validation states (accent ring + message under each input) instead
  of a single top-level notice; reserve the notice for transport/server errors.
- Add a subtle success transition on sign-in (toast or shell morph) rather than an abrupt
  `location.href` jump.
- Consider exposing password rules as live checklist feedback while typing (length ≥ 12),
  which also fixes the missing client-side gate.

## Verdict

Solid, CSP-friendly, accessible-by-default foundation with correct autocomplete semantics and
the app's first proper dispose contract. Priority fixes: confirm the toggle button's `type`,
add `minLength` + field-level error association, wrap the change-password fields in a form,
and add `/account` scenarios (desktop + 390px) to `browser-check.mjs`.

## Resolution addendum — current working tree

- Toggle risk resolved: `apps/web/src/core/ui/dom.mjs` `button()` explicitly emits `type="button"`.
- `minLength` is now set for new-password fields; change-password fields are wrapped in a real form.
- Dead `sessionPayload()` is absent from the current implementation.
- `/account` desktop and 390px coverage has been added to `tests/e2e/browser-check.mjs` against a real
  non-devLocal backend.
- Router-level navigation/`?next=` is implemented (`main.mjs` intercepts same-origin links with
  `pushState`; `auth-view.mjs` validates internal `?next=` targets) and covered by E2E.
- Field-level error association is implemented for login/register/forgot, password change, reset and
  recovery-email forms: server errors map to the offending control with `aria-invalid`, an
  `aria-describedby` link to a localized `.cn-field-error` message, and focus moved to that control;
  editing the field clears its error state while the global notice remains for transport failures.
  The failed-login E2E scenario pins the association and focus behaviour. Remaining polish is visual
  hierarchy only.
