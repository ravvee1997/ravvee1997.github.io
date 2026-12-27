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

## Implementation completed in the feature branch

- Customer storefront has a third Ready-made Bouquet category, catalog cards, quantity selection, and cart subtotal. Wrapping remains a separate add-on.
- Owner admin has recipe, retail-price, per-component cost, assembly-time, active/display-order management, plus cover upload into the existing `flower-images` bucket (no new bucket). Each fixed recipe is capped at 100 component flowers per bouquet and activation requires valid active production-time settings and stage allocation totaling 100% for every component.
- Checkout revalidates catalog price, fixed recipe, component variants, cost, and production stage settings from Supabase. A concurrent recipe/price edit is detected before the order is accepted.
- The four-argument order transaction is a backward-compatible overload. It writes the bouquet order line and private recipe/cost snapshot atomically; the original three-argument transaction remains available to existing callers.
- Customer order bill and tracking bill display the bouquet line and subtotal, without exposing recipe or cost.
- Owner order detail shows the historical recipe version, recipe cost, and margin before other expenses. Cost snapshots are not returned by the customer tracking endpoint.
- Production generation creates a parent bouquet workpiece and individually tracked component workpieces for each actual bouquet unit. The recipe snapshot also freezes component production times/stages and bouquet assembly time.
- Assembly cannot start until every component is completed and QC-passed. Component QC never creates individual flower stock; bouquet stock is created only after assembly and bouquet QC pass.
- Cancellation preserves all components and assembly for any bouquet unit where one component has started. Unstarted units can be released.
- Monthly archive exports private recipe snapshots and parent/component workpiece links. Preview and final deletion both block orders that still have production or QC work.
- The legacy amendment editor is deliberately disabled for orders containing ready-made bouquets until a snapshot-aware amendment transaction exists; the server also rejects those amendment requests. This prevents the old flower/wrapping editor from silently dropping bouquet lines.
- The existing custom flower + wrapping flow, owner Auth identity, shipping rules, discount rules, and customer tracking authorization remain unchanged.

## Verification completed in GitHub

- Deno type-check for the changed checkout, tracking, archive, amendment, admin detail, and production planner Edge Functions.
- Node regression tests for recipe validation, costs, snapshot scaling, checkout wiring, private-cost visibility, production/QC gates, archive protections, and helper parity.
- Playwright browser smoke tests for storefront, admin, production planner, and customer tracking pages.
- GitHub Actions run #117 passed on the final code revision: all six Edge Function type checks, ready-made domain/integration tests, and Playwright browser smoke tests succeeded.

## Release boundary and remaining live verification

No production database schema, customer/order data, RLS policies, Storage objects, or deployed Edge Functions have been changed by this branch. The SQL migration remains a reviewable draft and the feature branch is not merged or deployed.

A paid Supabase branch or other paid service is not part of this implementation. Because there is no isolated free Supabase database available, static and browser tests cannot prove database integration.

### Controlled release order

1. Review and apply the additive SQL migration as one transaction in the existing Supabase project.
2. Deploy the matching Edge Functions: `create-order`, `get-order-status`, `admin-order-detail`, `admin-order-amendments`, `admin-order-archive`, and `production-planner`.
3. Merge this PR so GitHub Pages publishes the storefront and admin UI last.
4. Verify one owner-created bouquet, one test checkout, production generation, component QC, assembly QC, stock creation, cancellation behavior, archive preview, and archive deletion.
5. Keep the bouquet catalog inactive until those checks pass.

The existing three-argument order transaction remains in place. If the migration fails, its explicit transaction prevents a partial schema rollout. No production data cleanup or destructive table operation is part of this migration.
