# Product catalog, ready-made bouquets, and special sets

## Agreed product model

One canonical source record may be sold directly, reused in a ready-made bouquet recipe, or reused as a component of a special product set. Reuse the existing catalog rows; never clone flower, color, size, or wrapping price records for a bundle.

### Sellable types

- Existing flower: standalone flower order line or a component of a bouquet/set.
- Existing wrapping material: standalone add-on or an explicitly allowed per-bouquet/per-set option.
- Ready-made bouquet: a sellable composed product with a fixed recipe, row-level customer color options, and permitted wrapping options.
- Crafted product: a future catalog type for items that are not a flower or wrapping material (for example, a groom boutonniere). It can be sold alone and reused in a set.
- Special product set: a sellable parent containing ordered component rows and a separate skill/complexity fee.

## Special set pricing

The new set price is calculated from current component selling prices multiplied by component quantities, plus the set's explicit skill fee. The skill fee is a selling-price component, not a material cost. The fee is stored separately so the owner can see the distinction.

No automatic bundle discount is applied. Discounts, if desired, continue to use the shop's existing discount system.

## Component availability

Disabling a source item must prevent new orders of every dependent product that requires it. Disable only the affected options/products where safe; do not delete records or rewrite old orders. Re-enabling a source item does not automatically reopen previously disabled bouquets or sets. The owner must review and deliberately reopen them.

For bouquet recipe flower rows, a customer chooses one available color per recipe row. The selected color applies to the entire quantity of that row. To define multiple colors for the same flower and size, the owner creates separate recipe rows. Never merge intentionally separate rows.

## Immutable order snapshots

At checkout, snapshot the set/bouquet name, recipe/version, component identifiers and names, sizes, colors, quantities, source prices, wrapping selections, skill fee, and totals. Later catalog, price, recipe, or fee changes affect new orders only. Customer bills/tracking and owner order details must read the saved snapshot/order-item details, never reconstruct old orders from today's catalog.

## Production Planner model

A set is one customer-facing parent order line. Every physical component needed for each set unit has its own workpiece and history. The parent set assembly is blocked until all required child components are completed and QC-passed. Parent QC is separate. A set is ready only when every required component and the parent set have passed their required checks.

A set may reuse a ready-made bouquet as a component, in which case the existing bouquet's own child flower workpieces and QC remain intact; the set assembly waits for the bouquet parent workpiece to pass QC. Avoid generating duplicate workpieces for the same physical component.

## Scope and safety boundaries

- Keep the current custom flower checkout flow unchanged.
- Do not alter historical orders or their snapshots.
- Do not use retail prices as production costs.
- Defer the real-cost ledger, material issuing, and deeper stock accounting to the later inventory phase.
- Do not expand the order_items item_type check or deploy set checkout until checkout, order display, archive, cancellation, and production planner support are implemented and tested together.
- No paid Supabase branches, new paid services, or duplicate flower/wrapping catalogs.
