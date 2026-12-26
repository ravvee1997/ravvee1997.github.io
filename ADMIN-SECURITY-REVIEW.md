# Supabase Security Review — Admin Dashboard Separation

Date: 2026-12-27  
Scope: review accompanying the GitHub branch `refactor/admin-dashboard-safe-start`.

## Changes made in Supabase

### Restricted direct execution of the RLS auto-enable event-trigger function

Security Advisor reported `public.rls_auto_enable()` as a public `SECURITY DEFINER` function. Inspection confirmed:

- It is owned by `postgres`, uses `SECURITY DEFINER`, and pins `search_path` to `pg_catalog`.
- It is attached to the enabled `ensure_rls` event trigger for `ddl_command_end`.
- Its body only enables RLS on newly created tables in the `public` schema.
- Direct execution was revoked from `PUBLIC`, `anon`, `authenticated`, and `service_role`; the owner retains execute permission.
- A post-change transactional DDL probe confirmed that the event trigger still enables RLS on a newly created public table. The probe table was rolled back and was not retained.
- A follow-up Security Advisor check no longer reports either the anonymous or authenticated SECURITY DEFINER execution finding.

No RLS policies, table grants, schema, or Edge Function behavior were changed.

## Edge Function authorization patterns reviewed

The four deployed functions configured with `verify_jwt=false` were inspected:

- `admin-order-amendments`: manually extracts the bearer token, calls Auth `getUser(token)`, and checks the returned UID against the fixed owner UID before creating the service-role client. This manual owner authorization is retained.
- `get-order-status`: uses the intended customer lookup combination of normalized phone number and tracking token. Do not force owner/customer JWT login without redesigning the customer tracking flow.
- `create-tracking-recovery-request`: uses customer-supplied identity details and server-side phone/IP rate-limit checks. Keep this public flow and its rate limits intact.
- `create-order`: public checkout endpoint; it validates address, product/size/color/quantity, database prices, discount and shipping on the server and writes through the transaction RPC. This public behavior is intentional for guest checkout. Abuse/rate-limit hardening is a separate follow-up.

The owner endpoints observed in the deployed function list (orders, order detail, status update, archive, tracking recovery, payment QR upload, production calendar and production planner) are configured with `verify_jwt=true`. The existing function-level owner checks remain unchanged.

## Remaining security findings / follow-up

- Supabase Auth leaked-password protection remains disabled. It was not changed as part of this UI migration because no Auth configuration action was available in the connected tools. Enable it in Supabase Auth settings after confirming the effect on password update/reset flows.
- Security Advisor still reports 14 tables with RLS enabled and no policies. Do not add broad policies. Review each table's intended access path and keep internal order/production tables inaccessible to client roles unless a narrowly scoped server-side design requires otherwise.
- Storage policies and all SQL functions were not exhaustively audited in this pass. Continue with a table-by-table and bucket-by-bucket review before claiming the database security audit is complete.
- The UI owner check is only a visibility guard. Server-side Edge Function/JWT authorization and database policies remain the actual security boundary.
