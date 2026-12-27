# Ready-made Bouquet — Implementation Design

## Scope and invariants

This feature adds a fixed-recipe ready-made bouquet category. Customers choose the bouquet and may add wrapping materials separately. The shop controls the bouquet retail price. Recipe cost is owner-only and must never be sent to customer-facing pages, bills, tracking APIs, or public catalog responses.

The existing custom flower + wrapping checkout remains unchanged. Existing order rows, tracking credentials, order statuses, shipping rules, discount rules, and existing Production Planner history must remain valid.

## Data model direction

1. Public catalog: bouquet name, description, display image, active flag, display order, and retail price only.
2. Owner-only recipe: one or more fixed flower components (flower slug, size, optional color, quantity, and a separate unit cost). The recipe is versioned.
3. Private order snapshot: immutable recipe version, component names/variants/quantities, unit costs, total recipe cost, and retail price captured at checkout. This is stored separately from customer-readable order item details.
4. Production linkage: each ordered bouquet unit has its own parent workpiece. Component workpieces are linked to that unit, tracked individually, and never become individual finished-flower stock when their purpose is to assemble the bouquet.
5. Finished bouquet stock is created only after all component workpieces are completed and passed QC, assembly is completed, and the bouquet parent workpiece passes its own QC.

## Production rules

- Component workpieces use the existing per-unit task/timer/history model.
- Component QC must pass before its parent bouquet assembly task can start.
- Component workpieces are not eligible for standalone flower stock.
- Bouquet parent workpieces are eligible for ready-made bouquet stock only after assembly and bouquet QC pass.
- A failed/rework component blocks assembly; no incomplete component or failed bouquet can enter good stock.
- Cancellation must preserve the existing started-work rules: started components are completed and QC'd; if they belong to a started bouquet unit, assembly and bouquet QC must also finish before the unit can enter finished stock. Unstarted units may be released. No synthetic timer/history or per-stage skip action is introduced.
- Existing flower-only orders continue through the current generation/QC path without changed outcomes.

## Checkout and accounting

- Server validates the active bouquet and current recipe from the database; browser-supplied price, recipe, cost, or component data are never trusted.
- The order line exposes only bouquet name, quantity, image, and retail price.
- Private recipe/cost snapshot is written atomically with the order.
- Discount eligibility remains consistent with the shop's existing product-subtotal rule. Wrapping remains a separate add-on and is not folded into bouquet retail price.
- Shipping box sizing/weight must count the bouquet's component flowers using the same source-of-truth recipe snapshot, so bouquet quantity cannot bypass current packing thresholds.

## Security

- Recipe and cost records are owner-only under RLS.
- Public catalog access exposes only active catalog rows and public columns.
- All writes are server-validated. No service-role key or private cost data is sent to the browser.
- Reuse the existing owner Auth identity and existing Edge Function owner checks.
- No new public SECURITY DEFINER function with default PUBLIC execute. Any privileged RPC must have a fixed search_path, explicit service-role authorization, and narrow grants.

## Delivery gates

1. Implement and review additive schema + constraints + RLS + indexes.
2. Update checkout Edge Function and transaction RPC with backward-compatible behavior.
3. Add admin recipe/cost management and customer catalog/cart display.
4. Extend production generation, dependency gating, QC, cancellation and stock handling.
5. Add regression tests for legacy custom orders, mixed carts, recipe snapshots, private cost visibility, multi-unit production, QC blocking, and cancellation.
6. Run static/browser tests and inspect Supabase security/performance advisors.
7. Apply the reviewed migration and deploy Edge Functions as a controlled release. Do not enable the storefront feature before database and function versions are compatible.

## Current verification limitation

The production Supabase project is being inspected read-only. No database schema, data, policies, Edge Functions, or production order flows are changed by this design artifact. A free isolated Supabase database test environment is not available, and a paid Supabase branch is explicitly out of scope. Therefore a production-readiness claim requires a final migration review and a controlled live verification window; static tests alone are not a substitute for database integration tests.
