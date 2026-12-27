import test from "node:test";
import assert from "node:assert/strict";
import {
  calculateReadyMadeRecipeCost,
  validateReadyMadeRecipe,
  createReadyMadeRecipeSnapshot
} from "../ready-made-domain.mjs";

const catalog = [{
  slug: "lotus",
  name_th: "ดอกบัว",
  is_active: true,
  colors: ["Pink", "White"],
  sizes: [{ name: "M", standard_minutes: 30 }],
  image_url: "https://example.test/lotus.jpg"
}, {
  slug: "hibiscus",
  name_th: "ดอกชบา",
  is_active: true,
  colors: ["Red"],
  sizes: [{ name: "M", standard_minutes: 25 }]
}];

const bouquet = { slug: "soft-love", name: "Soft Love", retail_price: 890, recipe_version: 3 };
const recipe = [
  { flower_slug: "lotus", size: "M", color: "Pink", quantity: 2, unit_cost: 45.5 },
  { flower_slug: "hibiscus", size: "M", color: "Red", quantity: 1, unit_cost: 32 }
];

test("calculates component cost without using retail price", () => {
  assert.equal(calculateReadyMadeRecipeCost(recipe), 123);
});

test("accepts a complete recipe referencing active flowers, sizes and colors", () => {
  assert.deepEqual(validateReadyMadeRecipe(bouquet, recipe, catalog), { valid: true, errors: [] });
});

test("rejects unavailable flowers, sizes, colors and invalid quantities/costs", () => {
  const result = validateReadyMadeRecipe(bouquet, [
    { flower_slug: "missing", size: "M", color: "", quantity: 1, unit_cost: 0 },
    { flower_slug: "lotus", size: "XL", color: "Blue", quantity: 0, unit_cost: -1 }
  ], catalog);
  assert.equal(result.valid, false);
  assert.ok(result.errors.includes("component_1_flower_unavailable"));
  assert.ok(result.errors.includes("component_2_size_unavailable"));
  assert.ok(result.errors.includes("component_2_color_unavailable"));
  assert.ok(result.errors.includes("component_2_invalid_quantity"));
  assert.ok(result.errors.includes("component_2_invalid_unit_cost"));
});

test("rejects duplicate component rows to keep recipe quantities unambiguous", () => {
  const result = validateReadyMadeRecipe(bouquet, [recipe[0], recipe[0]], catalog);
  assert.ok(result.errors.includes("component_2_duplicate"));
});

test("snapshot freezes recipe identity, selling price and cost separately", () => {
  const snapshot = createReadyMadeRecipeSnapshot(bouquet, recipe, catalog, "2026-12-27T00:00:00.000Z");
  assert.equal(snapshot.recipe_version, 3);
  assert.equal(snapshot.retail_price, 890);
  assert.equal(snapshot.recipe_cost_per_bouquet, 123);
  assert.equal(snapshot.component_flower_count, 3);
  assert.equal(snapshot.components[0].flower_name, "ดอกบัว");
  assert.equal(snapshot.snapshot_at, "2026-12-27T00:00:00.000Z");
});

test("requires a fixed color when a component flower offers multiple colors", () => {
  const result = validateReadyMadeRecipe(bouquet, [
    { flower_slug: "lotus", size: "M", color: "", quantity: 1, unit_cost: 10 }
  ], catalog);
  assert.ok(result.errors.includes("component_1_color_required"));
});

test("does not silently treat missing costs or selling prices as zero", () => {
  assert.throws(() => calculateReadyMadeRecipeCost([
    { quantity: 1, unit_cost: null }
  ]), /invalid_component_unit_cost/);
  const result = validateReadyMadeRecipe(
    { ...bouquet, retail_price: null },
    [{ ...recipe[0], unit_cost: null }],
    catalog
  );
  assert.ok(result.errors.includes("invalid_retail_price"));
  assert.ok(result.errors.includes("component_1_invalid_unit_cost"));
});

test("scales component requirements and cost snapshots by ordered bouquet quantity", () => {
  const snapshot = createReadyMadeRecipeSnapshot(
    bouquet, recipe, catalog, "2026-12-27T00:00:00.000Z", 2
  );
  assert.equal(snapshot.order_quantity, 2);
  assert.equal(snapshot.retail_total, 1780);
  assert.equal(snapshot.recipe_cost_per_bouquet, 123);
  assert.equal(snapshot.recipe_cost_total, 246);
  assert.equal(snapshot.component_flower_count_per_bouquet, 3);
  assert.equal(snapshot.component_flower_count, 6);
});

test("uses the sole available flower color as a fixed recipe value", () => {
  const snapshot = createReadyMadeRecipeSnapshot(
    bouquet,
    [{ flower_slug: "hibiscus", size: "M", color: "", quantity: 1, unit_cost: 32 }],
    catalog
  );
  assert.equal(snapshot.components[0].color, "Red");
});

test("caps total recipe flower quantity per bouquet at 100", () => {
  const result = validateReadyMadeRecipe(bouquet, [
    { flower_slug: "lotus", size: "M", color: "Pink", quantity: 60, unit_cost: 1 },
    { flower_slug: "hibiscus", size: "M", color: "Red", quantity: 41, unit_cost: 1 }
  ], catalog);
  assert.ok(result.errors.includes("recipe_component_total_exceeds_limit"));
});


test("snapshot preserves original and customer-selected color per recipe row", () => {
  const snapshot = createReadyMadeRecipeSnapshot(
    bouquet,
    [{
      ...recipe[0],
      recipe_item_id: "recipe-row-red",
      original_color: "Pink",
      color: "White"
    }],
    catalog
  );
  assert.equal(snapshot.components[0].recipe_item_id, "recipe-row-red");
  assert.equal(snapshot.components[0].original_color, "Pink");
  assert.equal(snapshot.components[0].selected_color, "White");
  assert.equal(snapshot.components[0].color, "White");
  assert.equal(snapshot.components[0].is_color_customized, true);
});

test("separate same-flower recipe rows with different colors remain separate", () => {
  const multiColorRecipe = [
    { flower_slug: "lotus", size: "M", color: "Pink", quantity: 2, unit_cost: 45.5 },
    { flower_slug: "lotus", size: "M", color: "White", quantity: 1, unit_cost: 45.5 }
  ];
  const result = validateReadyMadeRecipe(bouquet, multiColorRecipe, catalog);
  assert.equal(result.valid, true);
  const snapshot = createReadyMadeRecipeSnapshot(bouquet, multiColorRecipe, catalog);
  assert.equal(snapshot.components.length, 2);
  assert.deepEqual(snapshot.components.map(row => [row.color,row.quantity]), [
    ["Pink",2],["White",1]
  ]);
});
