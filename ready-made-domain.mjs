export function calculateReadyMadeRecipeCost(recipeItems) {
  if (!Array.isArray(recipeItems)) throw new TypeError("recipe_items_must_be_array");

  return Number(recipeItems.reduce((sum, item) => {
    const quantity = Number(item?.quantity);
    const rawUnitCost = item?.unit_cost;
    const unitCost = Number(rawUnitCost);

    if (!Number.isSafeInteger(quantity) || quantity <= 0) {
      throw new Error("invalid_recipe_quantity");
    }
    if (
      rawUnitCost === null ||
      rawUnitCost === undefined ||
      String(rawUnitCost).trim() === "" ||
      !Number.isFinite(unitCost) ||
      unitCost < 0
    ) {
      throw new Error("invalid_component_unit_cost");
    }
    return sum + quantity * unitCost;
  }, 0).toFixed(2));
}

export function validateReadyMadeRecipe(bouquet, recipeItems, flowerCatalog) {
  const errors = [];
  const flowers = Array.isArray(flowerCatalog) ? flowerCatalog : [];

  if (!bouquet || !String(bouquet.name || "").trim()) errors.push("bouquet_name_required");
  if (!bouquet || !String(bouquet.slug || "").trim()) errors.push("bouquet_slug_required");

  const rawRetailPrice = bouquet?.retail_price;
  const retailPrice = Number(rawRetailPrice);
  if (
    rawRetailPrice === null ||
    rawRetailPrice === undefined ||
    String(rawRetailPrice).trim() === "" ||
    !Number.isFinite(retailPrice) ||
    retailPrice < 0
  ) {
    errors.push("invalid_retail_price");
  }

  const recipeVersion = Number(bouquet?.recipe_version ?? 1);
  if (!Number.isSafeInteger(recipeVersion) || recipeVersion <= 0) {
    errors.push("invalid_recipe_version");
  }

  if (!Array.isArray(recipeItems) || recipeItems.length === 0 || recipeItems.length > 50) {
    errors.push("recipe_requires_components");
    return { valid: false, errors };
  }

  const seen = new Set();
  let totalComponentQuantity = 0;
  for (const [index, item] of recipeItems.entries()) {
    const slug = String(item?.flower_slug || "").trim();
    const size = String(item?.size || "").trim();
    const color = String(item?.color || "").trim();
    const quantity = Number(item?.quantity);
    const rawUnitCost = item?.unit_cost;
    const unitCost = Number(rawUnitCost);
    const key = [slug, size, color].join("|");

    if (!slug || !size) errors.push(`component_${index + 1}_product_required`);
    if (!Number.isSafeInteger(quantity) || quantity <= 0 || quantity > 100) {
      errors.push(`component_${index + 1}_invalid_quantity`);
    } else {
      totalComponentQuantity += quantity;
    }
    if (
      rawUnitCost === null ||
      rawUnitCost === undefined ||
      String(rawUnitCost).trim() === "" ||
      !Number.isFinite(unitCost) ||
      unitCost < 0
    ) {
      errors.push(`component_${index + 1}_invalid_unit_cost`);
    }
    if (seen.has(key)) errors.push(`component_${index + 1}_duplicate`);
    seen.add(key);

    const flower = flowers.find(row => row?.slug === slug);
    if (!flower || flower.is_active === false) {
      errors.push(`component_${index + 1}_flower_unavailable`);
      continue;
    }

    const sizes = Array.isArray(flower.sizes) ? flower.sizes : [];
    if (!sizes.some(row => String(row?.name || "") === size)) {
      errors.push(`component_${index + 1}_size_unavailable`);
    }

    const colors = Array.isArray(flower.colors) ? flower.colors : [];
    if (colors.length > 1 && !color) errors.push(`component_${index + 1}_color_required`);
    if (color && !colors.includes(color)) {
      errors.push(`component_${index + 1}_color_unavailable`);
    }
  }

  if (totalComponentQuantity > 100) errors.push('recipe_component_total_exceeds_limit');

  return { valid: errors.length === 0, errors };
}

export function createReadyMadeRecipeSnapshot(
  bouquet,
  recipeItems,
  flowerCatalog,
  createdAt = new Date().toISOString(),
  orderQuantity = 1
) {
  const validation = validateReadyMadeRecipe(bouquet, recipeItems, flowerCatalog);
  if (!validation.valid) {
    const error = new Error("invalid_ready_made_recipe");
    error.details = validation.errors;
    throw error;
  }

  if (!Number.isSafeInteger(orderQuantity) || orderQuantity <= 0 || orderQuantity > 100) {
    throw new Error("invalid_bouquet_order_quantity");
  }

  const components = recipeItems.map(item => {
    const flower = flowerCatalog.find(row => row.slug === item.flower_slug);
    const quantity = Number(item.quantity);
    const unitCost = Number(item.unit_cost);
    const color = String(
      item.color ||
      (Array.isArray(flower.colors) && flower.colors.length === 1 ? flower.colors[0] : "")
    );

    const originalColor = String(
      item.original_color ??
      item.recipe_color ??
      color
    );
    return {
      recipe_item_id: item.recipe_item_id ?? null,
      flower_slug: flower.slug,
      flower_name: flower.name_th || flower.name_en || flower.slug,
      size: String(item.size),
      original_color: originalColor,
      color,
      selected_color: color,
      is_color_customized: originalColor !== color,
      quantity,
      unit_cost: unitCost,
      line_cost: Number((quantity * unitCost).toFixed(2))
    };
  });

  const recipeCostPerBouquet = calculateReadyMadeRecipeCost(recipeItems);
  const componentFlowerCountPerBouquet = components.reduce(
    (sum, item) => sum + item.quantity,
    0
  );
  if (componentFlowerCountPerBouquet > 100) throw new Error('bouquet_component_total_exceeds_limit');

  return {
    bouquet_slug: String(bouquet.slug),
    bouquet_name: String(bouquet.name).trim(),
    recipe_version: Number(bouquet.recipe_version || 1),
    order_quantity: orderQuantity,
    retail_price: Number(bouquet.retail_price),
    retail_total: Number((Number(bouquet.retail_price) * orderQuantity).toFixed(2)),
    recipe_cost_per_bouquet: recipeCostPerBouquet,
    recipe_cost_total: Number((recipeCostPerBouquet * orderQuantity).toFixed(2)),
    component_flower_count_per_bouquet: componentFlowerCountPerBouquet,
    component_flower_count: componentFlowerCountPerBouquet * orderQuantity,
    components,
    snapshot_at: createdAt
  };
}
