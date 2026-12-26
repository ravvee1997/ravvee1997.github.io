# Admin Dashboard Dependency Map

Status: implementation dependency map for `refactor/admin-dashboard-safe-start`. The `main` branch remains unchanged. A separately documented Supabase function-ACL hardening change was applied to the live project: direct EXECUTE on `public.rls_auto_enable()` was revoked from PUBLIC, anon, authenticated, and service_role; no RLS policies, Storage policies, schema, or Edge Function source were changed.

## Source boundaries observed

- Admin login markup: `index.html` lines 3427–3440 (`#owner-panel`).
- Dashboard wrapper and navigation: lines 3442–3463 (`#upload-area`, `#admin-navigation`).
- Admin sections: lines 3465–4121.
- First inline script: lines 4123–5810. This contains the storefront/cart/order-checkout flow and must remain in `index.html`.
- Supabase SDK is loaded at line 5812; the second inline script starts at line 5814 and runs through line 12153. It mixes owner/admin functions with customer-facing data loaders and shared image/material functions.

## Existing dashboard sections and shared IDs

- `flower-admin`: flower data form, overview image upload, product list.
- `flower-upload-admin`: flower gallery/detail image upload and crop editor.
- `flower-image-manager`: manage existing flower images, crop, replace, and delete.
- `wrapping-admin`: wrapping material CRUD and overview image upload.
- `wrapping-image-admin`: wrapping image upload and management.
- `shipping-admin`: Flash and EMS rates/settings.
- `discount-admin`: discount settings.
- `order-admin`: active orders, order history, order detail, saved order bill.
- `tracking-recovery-admin`: private tracking-link recovery requests.
- `order-archive-admin`: archive preview, ZIP download, verification, deletion.
- Planner is linked as a separate page and must remain separate.

## Important coupling

- `OWNER_UID` and `supabaseClient` are declared in the second script.
- `restoreOwnerAdminSession()`, `ownerLogin()`, `showAdminSection()`, and realtime notifications currently live in that same mixed script.
- Flower/wrapping management shares loaders and image helpers with storefront display. Moving only the visible admin markup without its required functions will break image/product management.
- Order detail is dynamically constructed and calls shared formatting, amendment, payment, storage, and status functions.
- The order archive handlers are wired dynamically by `initOrderArchive()`.
- Customer checkout, bill generation, customer shipping, discount display, and address autocomplete remain storefront responsibilities and must not be pulled into the new dashboard.

## Source issues to resolve deliberately during extraction

1. `restoreOwnerAdminSession()` is declared twice (around lines 8682 and 8741). The latter declaration overrides the former. Before moving it, consolidate to one authoritative implementation and add an explicit auth-state lifecycle.
2. `showAdminSection()` calls `initOrderArchive()` twice for the archive section (one awaited call and one additional call). Consolidate to one call when extracting.
3. The navigation's section list includes `flower-upload-admin`, but the current visible menu/markup needs reconciliation before migration; do not create a dead menu entry.
4. The dashboard markup has an existing malformed comment opener immediately before `#flower-admin` (`< <!-- OWNER PRODUCT MANAGEMENT -->`). Correct only as part of the relevant markup move.
5. Existing page startup calls `restoreOwnerAdminSession()` from the storefront's DOMContentLoaded handler. Keep that path working until the dedicated page has passed regression checks.

## Safe extraction order

1. Extract the common Supabase bootstrap/auth guard into a small shared script without changing the owner UID or storage/session behavior.
2. Create `admin.html` with the existing login and dashboard markup, initially behind an owner-only guard.
3. Move dashboard-specific handlers and dependencies in groups: flower/images; wrapping/images; shipping/discount; orders/recovery/archive.
4. Keep customer loaders and checkout/bill functions in `index.html`; introduce narrowly scoped shared utilities only where both pages genuinely need them.
5. Add navigation between storefront, dashboard, and the standalone planner.
6. After parity is verified, make the old storefront admin area a compatibility entry point that routes to `admin.html`; only then remove duplicated dashboard markup/handlers from `index.html`.

## Guardrails

- No schema, RLS, Storage policy, Edge Function, or secret changes are part of this UI extraction.
- Client-side owner checks are only a UI guard; privileged Edge Functions must continue enforcing owner authorization server-side.
- Do not change customer endpoints that intentionally authorize through tracking token/phone flows.
- Do not load dashboard data or subscribe to Realtime before verifying the owner session.
- Stop dashboard Realtime subscriptions on logout and page teardown.
- Do not merge this branch into `main` until login/session refresh, all dashboard categories, checkout, tracking, payments, order archive, and Planner have been regression-tested.


## Implemented extraction state

- The dedicated `admin.html` now contains the existing login and dashboard UI, split into ten menu categories. Flower upload and flower image management are separate sections.
- Shared JavaScript is now loaded from `app-core.js` on both the storefront and admin page. This is an interim shared runtime: it preserves existing interdependent functions while the customer/admin logic is further separated.
- Customer-only startup data requests are gated off on `admin.html`. Admin data loading remains in `showAdminSection()` and is triggered only for the selected section, with flower product dropdown data loaded only for flower upload/image management.
- The original admin markup has been removed from `index.html`. The shared runtime keeps admin functions available, but all top-level admin DOM event bindings are guarded so the storefront can load without dashboard markup.
- `production-planner.html` remains its own app and only received navigation links to `admin.html` and `index.html`.


## Auth restoration verification update — 2026-12-27

- `restoreOwnerAdminSession()` now requires a successful Supabase Auth `getUser()` server check before showing the Admin Dashboard on a restored session. A locally stored session alone is not treated as sufficient to reveal owner-only UI. A failed server verification leaves the dashboard hidden and allows the owner to retry; it does not automatically sign out the session.
