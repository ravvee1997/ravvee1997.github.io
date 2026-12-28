import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = path => readFileSync(new URL(path, import.meta.url), "utf8");
const checkout = read("../supabase/functions/create-order/index.ts");
const planner = read("../supabase/functions/production-planner/index.ts");
const archive = read("../supabase/functions/admin-order-archive/index.ts");
const customerStatus = read("../supabase/functions/get-order-status/index.ts");
const customerStatusPage = read("../status.html");
const adminOrderDetail = read("../supabase/functions/admin-order-detail/index.ts");
const migration = read("../database/ready-made-bouquet-schema.draft.sql");
const pricingMigration = read("../supabase/migrations/20261227074546_ready_made_pricing_and_wrapping_availability.sql");
const adminPage = read("../admin.html");
const appCore = read("../app-core.js");
const domainHelper = read("../ready-made-domain.mjs");
const edgeDomainHelper = read("../supabase/functions/_shared/ready-made-domain.mjs");
const storefront = read("../index.html");
const plannerPage = read("../production-planner.html");
const productSetOrderMigration = read("../supabase/migrations/20261227150000_product_set_order_transaction.sql");

test("checkout uses database-owned bouquet price and recipe, not browser-supplied cost", () => {
  assert.match(checkout, /from\('ready_made_bouquets'\)/);
  assert.match(checkout, /from\('ready_made_bouquet_recipe_items'\)/);
  assert.match(checkout, /createReadyMadeRecipeSnapshot/);
  assert.match(checkout, /p_bouquet_snapshots:\s*bouquetSnapshots/);
  assert.match(checkout, /ready_made_bouquet_subtotal/);
  assert.match(checkout, /expected_unit_price/);
  assert.match(checkout, /expected_recipe_version/);
});

test("private recipe snapshots are inserted atomically with order items", () => {
  assert.match(migration, /create_order_transaction\(p_order jsonb, p_items jsonb, p_history jsonb, p_bouquet_snapshots jsonb\)/);
  assert.match(migration, /INSERT INTO public\.ready_made_bouquet_order_snapshots/);
  assert.match(migration, /GRANT EXECUTE ON FUNCTION public\.create_order_transaction\(jsonb, jsonb, jsonb, jsonb\)\s+TO service_role/);
});

test("component QC cannot add individual flower stock and bouquet QC requires all components", () => {
  assert.match(migration, /v_workpiece\.source_kind = 'bouquet_component'/);
  assert.match(migration, /bouquet_components_not_qc_passed/);
  assert.match(migration, /bouquet_component_production_settings_incomplete/);
  assert.match(migration, /v_workpiece\.source_kind <> 'bouquet_component'/);
  assert.match(migration, /ready_made_bouquet/);
});

test("assembly start is blocked until every linked component is completed and QC-passed", () => {
  assert.match(planner, /bouquet_components_not_ready/);
  assert.match(planner, /workpiece_status === "completed" && piece\.qc_status === "passed"/);
});

test("order archive retains private recipe snapshots and workpiece links", () => {
  assert.match(archive, /ready_made_bouquet_order_snapshots\.csv/);
  assert.match(archive, /ready_made_bouquet_workpiece_components\.csv/);
  assert.match(archive, /productionStillActive/);
  assert.match(archive, /workpieceStillActive/);
  assert.match(migration, /still has production or QC work to complete/);
});

test("owner admin can view historical bouquet costs while customer tracking cannot", () => {
  assert.match(adminOrderDetail, /ready_made_bouquet_order_snapshots/);
  assert.match(adminOrderDetail, /readyMadeBouquetSnapshots/);
  assert.doesNotMatch(customerStatus, /ready_made_bouquet_order_snapshots/);
});

test("admin archive workflow remains available and excludes production/QC-incomplete orders", () => {
  assert.match(appCore, /async function initOrderArchive\(\)/);
  assert.match(appCore, /data\.blocked_orders/);
  assert.doesNotMatch(storefront, /async function initOrderArchive\(\)/);
});

test("browser and Edge Function recipe helpers stay in sync", () => {
  assert.equal(edgeDomainHelper, domainHelper);
});


test("ready-made admin loads the existing flower catalog before recipe selection", () => {
  assert.ok(appCore.includes("if (sectionId === 'ready-made-admin')"));
  assert.ok(appCore.includes("await loadReadyMadeBouquetAdmin();"));
  assert.ok(appCore.includes("readyMadeFlowerCatalog = flowerResult.data || [];"));
  assert.ok(appCore.includes("readyMadeFlowerCatalog.filter(item => item.is_active !== false)"));
});

test("bouquet retail price and component time reuse existing flower records", () => {
  assert.ok(appCore.includes("readyMadeGetFlowerSize"));
  assert.ok(appCore.includes("Number(size.price)"));
  assert.ok(appCore.includes("readyMadeProductionCatalog"));
  assert.ok(appCore.includes("standard_minutes"));
  assert.ok(adminPage.includes('id="ready-made-price" type="number" min="0" step="0.01" oninput="markReadyMadePriceManual()" required'));
  assert.ok(pricingMigration.includes("SUM(r.quantity * (sz.value->>'price')::numeric)"));
  assert.ok(pricingMigration.includes("sync_ready_made_bouquet_prices_from_flower"));
});

test("ready-made bouquet admin supports a cover, multiple detail images and shared crop flow", () => {
  assert.ok(adminPage.includes('id="ready-made-image-role"'));
  assert.ok(adminPage.includes('id="ready-made-image-list"'));
  assert.ok(adminPage.includes('id="bouquet-managed-crop-canvas"'));
  assert.ok(appCore.includes("async function loadReadyMadeBouquetImages()"));
  assert.ok(appCore.includes("openManagedImageCrop('bouquet'"));
  assert.ok(storefront.includes('id="ready-made-selected-gallery"'));
  assert.ok(storefront.includes("หากไม่ปรับสีดอกไม้หรือวัสดุห่อ ช่อที่ได้รับจะเป็นไปตามภาพตัวอย่าง"));
});

test("flowers and wrapping materials can be hidden from storefront without deleting records", () => {
  assert.ok(appCore.includes("async function toggleFlowerAvailability"));
  assert.ok(appCore.includes("async function toggleWrappingAvailability"));
  assert.ok(checkout.includes(".from('wrapping_materials')"));
  assert.ok(checkout.includes(".eq('is_active', true)"));
  assert.ok(appCore.includes(".from('wrapping_materials')"));
  assert.ok(appCore.includes(".eq('is_active', true)"));
  assert.ok(pricingMigration.includes("ADD COLUMN IF NOT EXISTS is_active boolean NOT NULL DEFAULT true"));
  assert.ok(pricingMigration.includes("SET is_active = false"));
});

test("planner shows parent bouquet, per-component identity, and component QC state", () => {
  assert.match(plannerPage, /ส่วนประกอบของช่อนี้/);
  assert.match(plannerPage, /ชิ้นส่วนที่/);
  assert.match(plannerPage, /ผ่าน QC · พร้อมประกอบช่อ/);
});


test("customer color choices are loaded from the shared source catalog and exposed without private costs", () => {
  const colorOptionsMigration = read("../supabase/migrations/20261227080000_ready_made_customer_color_options.sql");
  assert.match(colorOptionsMigration, /get_ready_made_bouquet_options/);
  assert.match(colorOptionsMigration, /available_colors/);
  assert.doesNotMatch(colorOptionsMigration, /'unit_cost'\s*[,)]/);
  assert.match(storefront, /get_ready_made_bouquet_options/);
  assert.match(storefront, /selectedReadyMadeComponentColors/);
  assert.match(checkout, /component_colors/);
  assert.match(checkout, /original_color/);
  assert.match(domainHelper, /is_color_customized/);
  assert.match(domainHelper, /selected_color/);
});

test("customer and owner bills retain original and selected bouquet colors", () => {
  assert.match(checkout, /customization_label/);
  assert.match(checkout, /selected_color/);
  assert.match(appCore, /ปรับแต่งสีดอกไม้/);
  assert.match(appCore, /originalColor.*selectedColor/s);
  const statusPage = read("../status.html");
  assert.match(statusPage, /item\.item_details\?\.components/);
  assert.match(statusPage, /customization_label/);
});


test("bouquet-specific wrapping options reuse the existing wrapping catalog and are validated at checkout", () => {
  const wrappingMigration = read("../supabase/migrations/20261227081000_ready_made_bouquet_wrapping_options.sql");
  assert.match(wrappingMigration, /ready_made_bouquet_wrapping_slots/);
  assert.match(wrappingMigration, /ready_made_bouquet_wrapping_choices/);
  assert.match(wrappingMigration, /wrapping_materials/);
  assert.match(wrappingMigration, /save_ready_made_bouquet_with_wrapping/);
  assert.match(wrappingMigration, /get_ready_made_bouquet_options/);
  assert.match(wrappingMigration, /disable_bouquets_when_wrapping_unavailable/);
  assert.match(wrappingMigration, /disable_bouquets_when_fixed_wrapping_color_unavailable/);
  assert.match(checkout, /requestedWrapping/);
  assert.match(checkout, /expectedMaterialPrice/);
  assert.match(checkout, /wrapping_components/);
  assert.match(storefront, /ready-made-selected-wrapping/);
  assert.match(storefront, /wrapping_choices/);
  assert.match(appCore, /bouquetWrappingItems/);
});


test("owner admin can configure original and allowed wrapping materials per bouquet", () => {
  assert.match(adminPage, /ready-made-wrapping-slots/);
  assert.match(adminPage, /ตัวเลือกวัสดุห่อของช่อนี้/);
  assert.match(appCore, /function addReadyMadeWrappingSlot/);
  assert.match(appCore, /save_ready_made_bouquet_with_wrapping/);
  assert.match(appCore, /readyMadeWrappingCatalog/);
});

test("cart and customer bill calculate bouquet wrapping separately and label custom changes", () => {
  assert.match(storefront, /selectedReadyMadeWrappingChoices/);
  assert.match(storefront, /bouquetWrappingSum/);
  assert.match(storefront, /wrapping_choices/);
  assert.match(appCore, /bouquetWrappingItems/);
  assert.match(appCore, /ปรับแต่งวัสดุห่อ/);
  assert.match(customerStatusPage, /wrapping_choices/);
  assert.match(customerStatusPage, /bouquet_wrapping_slot/);
});

test("checkout validates each bouquet wrapping slot, active material, color, and current price", () => {
  assert.match(checkout, /ready_made_bouquet_wrapping_slots/);
  assert.match(checkout, /ready_made_bouquet_wrapping_choices/);
  assert.match(checkout, /expectedMaterialPrice/);
  assert.match(checkout, /includeServerItemDetails = false/);
  assert.match(checkout, /wrappingSnapshot/);
});


test("public bouquet options run as invoker and expose no private recipe costs", () => {
  const hardening = read("../supabase/migrations/20261227090000_harden_bouquet_public_options.sql");
  assert.match(hardening, /SECURITY INVOKER/);
  assert.match(hardening, /GRANT SELECT \(id,bouquet_id,flower_id,size,color,quantity,display_order\)/);
  assert.match(hardening, /get_ready_made_bouquet_admin_costs/);
  assert.match(hardening, /owner_only/);
  assert.match(hardening, /REVOKE ALL ON FUNCTION public.sync_ready_made_bouquet_prices_from_flower\(\)/);
  assert.match(appCore, /get_ready_made_bouquet_admin_costs/);
  assert.match(appCore, /recipeRowsWithCosts/);
});


test("bouquet catalog RLS uses one read policy per role/action", () => {
  const rlsMigration = read("../supabase/migrations/20261227091000_optimize_bouquet_catalog_rls.sql");
  assert.match(rlsMigration, /ready_made_bouquets_authenticated_read/);
  assert.match(rlsMigration, /ready_made_bouquets_anon_active_read/);
  assert.match(rlsMigration, /ready_made_bouquets_owner_insert/);
  assert.match(rlsMigration, /ready_made_bouquets_owner_update/);
  assert.match(rlsMigration, /ready_made_bouquets_owner_delete/);
  assert.match(rlsMigration, /idx_ready_made_bouquet_recipe_items_flower_id/);
  assert.match(rlsMigration, /idx_ready_made_bouquet_wrapping_slots_default_material_id/);
  assert.doesNotMatch(rlsMigration, /CREATE POLICY ready_made_bouquets_owner_manage/);
});


test("Product Set foundation reuses canonical catalogs and stays unavailable to checkout until integration is complete", () => {
  const productSetMigration = read("../supabase/migrations/20261227100000_product_set_catalog_foundation.sql");
  assert.match(productSetMigration, /CREATE TABLE IF NOT EXISTS public\.crafted_products/);
  assert.match(productSetMigration, /CREATE TABLE IF NOT EXISTS public\.product_sets/);
  assert.match(productSetMigration, /CREATE TABLE IF NOT EXISTS public\.product_set_components/);
  assert.match(productSetMigration, /REFERENCES public\.flowers\(id\) ON DELETE RESTRICT/);
  assert.match(productSetMigration, /REFERENCES public\.ready_made_bouquets\(id\) ON DELETE RESTRICT/);
  assert.match(productSetMigration, /REFERENCES public\.wrapping_materials\(id\) ON DELETE RESTRICT/);
  assert.match(productSetMigration, /REFERENCES public\.crafted_products\(id\) ON DELETE RESTRICT/);
  assert.match(productSetMigration, /product_set_component_source_matches_type/);
  assert.match(productSetMigration, /product_set_component_workpiece_used_once/);
  assert.match(productSetMigration, /ALTER TABLE public\.product_set_order_snapshots ENABLE ROW LEVEL SECURITY/);
  assert.match(productSetMigration, /REVOKE ALL ON public\.crafted_products/);
  assert.match(productSetMigration, /GRANT SELECT \(id, slug, name, description, image_url, retail_price, is_active, display_order\)/);
  assert.doesNotMatch(productSetMigration, /ALTER TABLE public\.order_items/);
  assert.doesNotMatch(productSetMigration, /INSERT INTO public\.product_sets/);
});

test("Product Set architecture explicitly gates checkout on complete production and archive integration", () => {
  const architecture = read("../docs/product-set-architecture.md");
  assert.match(architecture, /Phase 1 — catalog foundation/);
  assert.match(architecture, /does not expand `order_items\.item_type`, change checkout.*enable customer sales/);
  assert.match(architecture, /Production generation/);
  assert.match(architecture, /QC gates/);
  assert.match(architecture, /historical snapshot/);
});

test("Product Set public catalog keeps one read policy and no direct owner table DML policy", () => {
  const rlsCleanup = read("../supabase/migrations/20261227120000_product_set_catalog_rls_cleanup.sql");
  assert.match(rlsCleanup, /DROP POLICY IF EXISTS crafted_products_owner_manage/);
  assert.match(rlsCleanup, /DROP POLICY IF EXISTS product_sets_owner_manage/);
  assert.match(rlsCleanup, /Future owner writes must go through explicitly owner-checked RPCs/);
});


const productSetAdminMigration = read("../supabase/migrations/20261227130000_product_set_admin_rpcs.sql");

test("Product Set admin writes are owner-only RPCs with server-calculated component prices", () => {
  assert.match(productSetAdminMigration, /get_product_set_admin_catalog\(\)/);
  assert.match(productSetAdminMigration, /save_crafted_product\(p_payload jsonb\)/);
  assert.match(productSetAdminMigration, /save_product_set\(p_payload jsonb\)/);
  assert.match(productSetAdminMigration, /auth\.uid\(\) IS DISTINCT FROM '3ee2f38f-0070-476f-b8fc-a15d7c20816c'/);
  assert.match(productSetAdminMigration, /v_total := v_total \+ \(v_price \* c\.quantity\)/);
  assert.match(productSetAdminMigration, /REVOKE ALL ON FUNCTION public\.save_product_set\(jsonb\) FROM PUBLIC, anon, authenticated/);
  assert.match(productSetAdminMigration, /GRANT EXECUTE ON FUNCTION public\.save_product_set\(jsonb\) TO authenticated/);
});

test("source deactivation disables only dependent sets and never auto-reactivates them", () => {
  assert.match(productSetAdminMigration, /deactivate_dependent_product_sets/);
  assert.match(productSetAdminMigration, /UPDATE public\.product_sets s SET is_active=false/);
  assert.match(productSetAdminMigration, /OLD\.is_active IS NOT TRUE OR NEW\.is_active IS NOT FALSE/);
  assert.match(productSetAdminMigration, /Reactivating a source never reactivates a set/);
});

test("owner admin catalog forms use the canonical product catalogs and do not enable checkout", () => {
  assert.match(adminPage, /id="product-set-admin"/);
  assert.match(adminPage, /id="crafted-product-form"/);
  assert.match(adminPage, /id="product-set-form"/);
  assert.match(appCore, /get_product_set_admin_catalog/);
  assert.match(appCore, /save_crafted_product/);
  assert.match(appCore, /save_product_set/);
  assert.match(appCore, /'product-set-admin'/);
  assert.match(adminPage, /ยังไม่เปิดให้ลูกค้าสั่งซื้อ/);
});


test("Product Set dependency trigger cannot be invoked as a public RPC", () => {
  const triggerAcl = read("../supabase/migrations/20261227133000_revoke_product_set_trigger_rpc.sql");
  assert.match(triggerAcl, /REVOKE ALL ON FUNCTION public\.deactivate_dependent_product_sets\(\) FROM PUBLIC, anon, authenticated/);
});


const productSetLivePricingMigration = read("../supabase/migrations/20261227140000_product_set_live_pricing_and_assembly.sql");

test("Product Set price follows canonical source prices and keeps manual closures closed", () => {
  assert.match(productSetLivePricingMigration, /refresh_dependent_product_sets/);
  assert.match(productSetLivePricingMigration, /retail_price = s\.skill_fee \+ COALESCE/);
  assert.match(productSetLivePricingMigration, /component_version=s\.component_version\+1/);
  assert.match(productSetLivePricingMigration, /is_active = s\.is_active AND NOT EXISTS/);
  assert.match(productSetLivePricingMigration, /AFTER UPDATE OF is_active, colors, sizes ON public\.flowers/);
  assert.match(productSetLivePricingMigration, /AFTER UPDATE OF is_active, retail_price, recipe_version ON public\.ready_made_bouquets/);
});

test("Product Set has a separately configured assembly stage and production readiness gate", () => {
  assert.match(productSetLivePricingMigration, /assembly_standard_minutes integer NOT NULL DEFAULT 1/);
  assert.match(productSetLivePricingMigration, /assembly_stage_name text NOT NULL DEFAULT 'ประกอบชุดสินค้า'/);
  assert.match(productSetLivePricingMigration, /v_requested_active AND NOT v_production_ready/);
  assert.match(productSetLivePricingMigration, /ready_made_bouquet_production_settings/);
  assert.match(adminPage, /id="product-set-assembly-minutes"/);
  assert.match(appCore, /assembly_standard_minutes:Number\(document\.getElementById\('product-set-assembly-minutes'\)\.value\)/);
});


test("active crafted products cannot be published without valid production stages", () => {
  assert.match(productSetLivePricingMigration, /validate_active_crafted_product_production/);
  assert.match(productSetLivePricingMigration, /active crafted product requires valid production stages totaling 100 percent/);
  assert.match(productSetLivePricingMigration, /BEFORE INSERT OR UPDATE OF is_active, production_stages ON public\.crafted_products/);
});


test("crafted products and Product Sets are persisted atomically with private production snapshots", () => {
  assert.match(productSetOrderMigration, /'crafted_product'::text,'product_set'::text/);
  assert.match(productSetOrderMigration, /crafted_product_subtotal numeric NOT NULL DEFAULT 0/);
  assert.match(productSetOrderMigration, /product_set_subtotal numeric NOT NULL DEFAULT 0/);
  assert.match(productSetOrderMigration, /create_order_transaction\([\s\S]*p_product_set_snapshots jsonb[\s\S]*p_crafted_product_snapshots jsonb/);
  assert.match(productSetOrderMigration, /INSERT INTO public\.product_set_order_snapshots/);
  assert.match(productSetOrderMigration, /INSERT INTO public\.crafted_product_order_snapshots/);
  assert.match(productSetOrderMigration, /GRANT EXECUTE ON FUNCTION public\.create_order_transaction\(jsonb,jsonb,jsonb,jsonb,jsonb,jsonb\)\s+TO service_role/);
});

test("checkout validates current source data and freezes nested production recipes", () => {
  assert.match(checkout, /async function validateCraftedProducts/);
  assert.match(checkout, /async function validateProductSets/);
  assert.match(checkout, /buildNestedBouquetProductionSnapshot/);
  assert.match(checkout, /expected_component_version/);
  assert.match(checkout, /component_flower_count/);
  assert.match(checkout, /p_product_set_snapshots:\s*productSetSnapshots/);
  assert.match(checkout, /p_crafted_product_snapshots:\s*craftedProductSnapshots/);
});

test("new catalog checkout remains disabled until the Production Planner integration is complete", () => {
  assert.match(checkout, /const CRAFTED_PRODUCT_CHECKOUT_ENABLED = false/);
  assert.match(checkout, /const PRODUCT_SET_CHECKOUT_ENABLED = false/);
  assert.match(checkout, /ระบบสั่งซื้อชุดสินค้ายังอยู่ระหว่างเชื่อมระบบผลิต/);
});

test("customer tracking receives the new catalog subtotal fields without private snapshots", () => {
  assert.match(customerStatus, /crafted_product_subtotal/);
  assert.match(customerStatus, /product_set_subtotal/);
  assert.doesNotMatch(customerStatus, /product_set_order_snapshots/);
  assert.doesNotMatch(customerStatus, /crafted_product_order_snapshots/);
});

test("customer and owner bills display crafted products and Product Set lines", () => {
  assert.match(customerStatusPage, /savedBillProductSetItems/);
  assert.match(customerStatusPage, /savedBillCraftedProductItems/);
  assert.match(customerStatusPage, /order\.product_set_subtotal/);
  assert.match(customerStatusPage, /order\.crafted_product_subtotal/);
  assert.match(appCore, /adminSavedBillProductSetItems/);
  assert.match(appCore, /adminSavedBillCraftedProductItems/);
  assert.match(adminOrderDetail, /productSetSnapshots/);
  assert.match(adminOrderDetail, /craftedProductSnapshots/);
});

test("monthly order archive includes immutable crafted and Product Set snapshots", () => {
  assert.match(archive, /product_set_order_snapshots\.csv/);
  assert.match(archive, /crafted_product_order_snapshots\.csv/);
  assert.match(archive, /productSetSnapshots/);
  assert.match(archive, /craftedProductSnapshots/);
});
