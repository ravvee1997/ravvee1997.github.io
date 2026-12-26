# Admin Dashboard Separation — Safe Migration Plan

Status: implementation in progress / draft pull request open; not merged to main. The `main` branch remains unchanged. One separately documented Supabase function-ACL hardening change has been applied to the live project; no RLS policies, Storage policies, schema, or Edge Function source were changed.

## Approved target

- `index.html`: customer storefront remains intact; existing owner-login entry remains available and links into the dedicated admin page.
- `admin.html`: one page with two guarded states: owner login when unauthenticated, and the existing admin dashboard after owner verification.
- `production-planner.html`: remains a separate application. It is linked from the admin page but its production workflow, data loading, and notification subscriptions are not merged into the dashboard.
- All pages continue using the same Supabase project and Auth session. The owner UID remains the existing owner identity; no new account or parallel auth system.

## Baseline inspected

- Latest inspected `main` commit: `a0c026aaa28997851f3c7454a0df03df8628e243`.
- `index.html` blob: `3b02c893abb64eee430894873a8c29e42cc40d2f` (326,021 characters).
- `production-planner.html` blob: `9e866fcd422ade0463775107ee8503eec44a5995` (145,276 characters).
- Existing admin sections in `index.html`: flower administration, flower upload, flower image manager, wrapping materials, wrapping images, shipping, discount, orders, tracking recovery, and order archive.
- Existing storefront startup also loads customer-facing flowers, wrapping materials, shipping and discount settings. These customer loaders must stay on `index.html`; moving the entire inline script would break storefront DOM dependencies.
- Admin navigation currently calls section-specific loaders. Archive initialization appears in more than one path and should be checked for duplicate work before changing it.
- Owner-session restoration and notification startup are currently embedded in the large storefront script. The migration must avoid duplicate subscriptions when a session is present on multiple open tabs/pages.
- Planner already has its own owner guard and uses the same Supabase project. Preserve its independent application lifecycle.

## Non-negotiable safety rules

1. Never edit `main` during the migration. Work on this isolated branch and use a pull request for review.
2. Before every write, fetch the current target file and use its latest blob SHA. After every write, fetch it again and inspect the result.
3. Do not replace the storefront's full script with an admin-only script. Split only after tracing every referenced DOM element, global variable, event handler, and helper.
4. Do not expose service-role keys, secrets, tracking tokens, payment slips, customer addresses, or private order data in client code or logs.
5. Client-side hiding and checking a user ID are usability guards, not authorization boundaries. Every privileged Edge Function and database/storage policy must enforce owner authorization server-side.
6. Do not change RLS policies, table grants, SECURITY DEFINER functions, triggers, or Edge Function JWT settings as part of the page move. Any separate security fix must be independently reviewed, documented, verified for compatibility, and have a rollback plan.
7. Keep public storefront reads, checkout, tracking, payment submission, customer cancellation, image delivery, and address lookup behavior unchanged.
8. Do not load dashboard datasets or start dashboard realtime channels before a valid owner session has been verified. Stop subscriptions on logout and avoid duplicate subscriptions.
9. Lazy-load one admin section at a time; cache only where safe and refresh data after writes. Do not load all image folders or order history on dashboard entry.
10. Keep Production Planner scripts, queries, realtime channels, and production rules separate. Navigation must not cause the planner and dashboard to initialize each other's data.

## Migration sequence

### Phase 0 — inventory and baseline
- Map all admin section markup, element IDs, event handlers, global variables, function dependencies, script order, Supabase calls, storage buckets, Edge Function invocations, and realtime channels.
- Map every storefront function that shares helpers or globals with admin functions.
- Record the existing auth/session behavior and verify the exact sign-in, sign-out, refresh, and cross-page flows.
- Capture a functional regression checklist for customer and owner workflows.

### Phase 1 — isolated login/dashboard shell
- Add `admin.html` on this branch only.
- Keep the login form and dashboard states on the same URL.
- Reuse the existing Supabase project configuration and session storage behavior; do not create a second client/session mechanism.
- On initial load, keep dashboard content hidden, resolve the session, verify owner identity, then reveal the dashboard.
- Handle expired sessions, failed refresh, non-owner sessions, and explicit logout without flashing protected data.
- Add links to storefront and Production Planner.

### Phase 2 — move admin modules in dependency groups
- Move existing admin markup and required code without rewriting business logic.
- Extract shared helpers only after dependency mapping; keep customer-facing loaders and checkout code in `index.html`.
- Preserve all existing IDs and handlers unless a dependency-safe replacement is verified.
- Lazy-load the active module and avoid repeated archive/order initialization.
- Preserve image upload constraints, file naming, storage buckets, order status rules, archive export/delete confirmation, and existing notifications.

### Phase 3 — navigation and compatibility
- Keep the storefront owner-login entry working and route successful owner login to `admin.html`.
- Provide clear links among storefront, admin dashboard, and planner.
- Preserve the existing owner session across refresh and page navigation.
- Do not automatically sign out a valid owner simply because a different page has a delayed or transient session read.

### Phase 4 — security and regression review
- Review each privileged Edge Function for server-side JWT and owner UID checks.
- Review table and storage policies by actual required operation; do not infer security from RLS being enabled alone.
- Review SECURITY DEFINER functions and execute grants, including the reported `rls_auto_enable` finding, before any change.
- Verify customer workflows using anon access and owner workflows using the owner session.
- Verify unauthorized users cannot read or mutate owner-only data through direct API calls.
- Verify realtime channels are unique, owner-only, and removed on logout/page teardown.
- Test desktop and mobile layout, navigation, keyboard access, and login error states.

### Phase 5 — release
- Open a draft pull request with a file-by-file summary and known risks.
- Do not merge to `main` until the complete regression checklist passes.
- Keep the previous `index.html` admin entry available during the transition; remove old embedded admin code only after the new page is verified in production.
- Maintain a rollback commit/plan and monitor customer ordering and owner admin operations after release.

## Regression checklist

### Customer storefront
- Flower and wrapping galleries load; selection, colors, sizes, cart quantity, removal, and totals work.
- Discount calculation and display remain correct.
- Shipping provider/rates, Thai address autocomplete, surcharge calculation, and checkout validation work.
- Order creation succeeds; customer tracking lookup, payment QR, slip submission, cancellation eligibility, and saved bill remain functional.

### Owner dashboard
- Owner login, refresh persistence, logout, and non-owner rejection work.
- Every existing admin module opens and loads only when selected.
- Flower and wrapping image upload/edit/delete work with existing file limits and naming.
- Shipping and discount settings load/save correctly.
- Active/history orders, order detail, payment submissions, status updates, and customer-visible notes work.
- Tracking recovery requests and order archive preview/download/verify/delete work.
- Realtime alerts appear only for a logged-in owner and do not duplicate.

### Production Planner
- Direct navigation, owner guard, refresh persistence, planner data, production actions, notifications, and return navigation all work unchanged.

## Known investigation items (not yet changed)

- The large storefront script contains both customer and admin behavior; it cannot safely be moved wholesale.
- Check duplicate declarations/call paths for owner session restoration and archive initialization during the code split.
- Review the Supabase Security Advisor findings separately. RLS-enabled tables with no policies are not automatically a defect; public grants plus permissive policies also need operation-by-operation review.
- Some customer-facing Edge Functions intentionally use token/phone-based authorization rather than a logged-in customer session. Do not force JWT auth onto them without redesigning the customer flow.


## Implementation log — current branch

- Added `admin.html` with the existing owner login and all ten dashboard categories, including a separate flower upload category and a separate image manager.
- Extracted the shared Supabase/client-side application script into `app-core.js`. The same Supabase project, publishable key, and `OWNER_UID` are preserved.
- `index.html` keeps the storefront and its existing owner-login entry. Successful owner login hands off to `admin.html`; an existing owner session on the storefront does not reveal the legacy dashboard.
- Storefront data initialization is skipped on the dedicated admin page. Admin category loaders remain selected-section driven; flower catalog data is loaded only when entering flower upload or image management.
- Consolidated duplicate `restoreOwnerAdminSession()` definitions and removed the duplicate archive initializer call.
- Added a shared logout/realtime cleanup path for sign-out and page exit.
- Added navigation between storefront, admin dashboard, and the standalone production planner.
- The old dashboard markup has now been removed from `index.html`; that page retains only the owner login entry and link to `admin.html`. Admin event bindings in the shared runtime are null-safe when those elements are absent.

## Verification performed

- JavaScript syntax compilation passed for the extracted shared script and inline scripts in `index.html`, `admin.html`, and `production-planner.html`.
- Admin HTML contains all ten expected dashboard sections and all inline event-handler names resolve to functions in the shared script.
- No duplicate element IDs were found in `admin.html`; no missing IDs were found for its direct event-listener bindings.
- No live browser interaction test or GitHub Pages deployment test has been performed. Do not merge to `main` until that test is completed.


## Additional auth hardening — 2026-12-27

- On Admin page refresh, the saved session is no longer trusted by itself to reveal the dashboard. `restoreOwnerAdminSession()` now calls Supabase Auth `getUser()` to validate the current user with the Auth server before checking the owner UID and revealing admin content. If the server check fails, the dashboard remains hidden and the login panel remains available; the code does not silently sign out a valid owner on a transient verification error.


## Automated browser smoke tests — 2026-12-27

- Added `.github/workflows/browser-smoke.yml` and `tests/browser-smoke.mjs` using Playwright Chromium.
- The browser suite opens `index.html`, `admin.html`, `production-planner.html`, and `status.html` at desktop and mobile viewport sizes.
- It verifies that the unauthenticated owner login is visible, the Admin Dashboard and Planner remain hidden before owner authentication, and the unauthenticated Admin page does not call owner-only Edge Functions.
- It also verifies successful anonymous Supabase reads for `flowers`, `wrapping_materials`, and the `flower-images` Storage listing from the storefront.
- Latest application-code smoke run passed on commit `657c3ac6216d9355777d61e0abaef3a111f89f57` (GitHub Actions run `52004745470`).
- This is a browser smoke test, not the complete release regression: owner-authenticated dashboard mutations, guest checkout/order creation, customer payment upload, order tracking with a real order, archive deletion, and live GitHub Pages deployment still require a controlled end-to-end test. No test orders or database writes were created by this suite.
