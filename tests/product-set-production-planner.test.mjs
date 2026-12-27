import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = path => readFileSync(new URL(path, import.meta.url), "utf8");
const migration = read("../supabase/migrations/20261227200000_product_set_production_planner.sql");
const checkout = read("../supabase/functions/create-order/index.ts");
const planner = read("../supabase/functions/production-planner/index.ts");
const plannerPage = read("../production-planner.html");
const archive = read("../supabase/functions/admin-order-archive/index.ts");
const stockMigration = read("../supabase/migrations/20261227210000_product_set_finished_stock_source.sql");

test("Product Set checkout freezes assembly settings with the immutable order snapshot", () => {
  assert.match(checkout, /assembly_standard_minutes:Number\(set\.assembly_standard_minutes\)/);
  assert.match(checkout, /assembly_stage_name:clean\(set\.assembly_stage_name\)/);
  assert.match(migration, /ADD COLUMN IF NOT EXISTS assembly_standard_minutes integer/);
  assert.match(migration, /ADD COLUMN IF NOT EXISTS assembly_stage_name text/);
  assert.match(migration, /create_order_transaction\(jsonb,jsonb,jsonb,jsonb,jsonb\)/);
  assert.match(migration, /assembly_standard_minutes,assembly_stage_name,component_snapshot/);
});

test("production generation keeps legacy flower and bouquet work while adding crafted and Product Set units", () => {
  assert.match(migration, /RENAME TO generate_production_order_legacy/);
  assert.match(migration, /generate_production_order_legacy\(p_order_id\)/);
  assert.match(migration, /item_type='crafted_product'/);
  assert.match(migration, /item_type='product_set'/);
  assert.match(migration, /source_kind,stock_status/);
  assert.match(migration, /'crafted_product','not_eligible'/);
  assert.match(migration, /'product_set','not_eligible'/);
  assert.match(migration, /'product_set_component','not_eligible'/);
  assert.match(migration, /production_workpiece_source_check/);
  assert.match(migration, /source_kind='product_set_component' AND order_item_id IS NULL/);
  assert.match(migration, /product_set_workpiece_components/);
  assert.match(migration, /ready_made_bouquet_workpiece_components/);
  assert.match(migration, /product_set_task_count_mismatch/);
});

test("nested ready-made bouquets retain flower workpieces, their own assembly, and Product Set parent links", () => {
  assert.match(migration, /recipe_snapshot'->'components'/);
  assert.match(migration, /'bouquet_component','not_eligible'/);
  assert.match(migration, /'ready_made_bouquet','not_eligible'/);
  assert.match(migration, /assembly_stage_name/);
  assert.match(migration, /product_set_workpiece_id,component_workpiece_id,component_snapshot/);
});

test("QC requires all Product Set components to be completed and passed, and prevents component stock duplication", () => {
  assert.match(migration, /product_set_components_not_qc_passed/);
  assert.match(migration, /v_workpiece\.source_kind='product_set'/);
  assert.match(migration, /v_is_product_set_child/);
  assert.match(migration, /'product_set_component'/);
  assert.match(migration, /WHEN v_workpiece\.source_kind='product_set' THEN 'product_set'/);
  assert.match(migration, /finished_goods_stock/);
});

test("cancellation preserves the entire Product Set unit if a component or parent assembly has started", () => {
  assert.match(migration, /WITH RECURSIVE product_set_tree/);
  assert.match(migration, /started_set_roots/);
  assert.match(migration, /parent_piece\.workpiece_status IN \('in_progress','completed'\)/);
  assert.match(migration, /SELECT tree\.piece_id FROM product_set_tree/);
});

test("planner gates Product Set assembly and exposes the component hierarchy", () => {
  assert.match(planner, /product_set_components_not_ready/);
  assert.match(planner, /product_set_workpiece_components/);
  assert.match(planner, /product_set_components:/);
  assert.match(plannerPage, /ส่วนประกอบของชุดนี้/);
  assert.match(plannerPage, /productSetComponentsReady/);
  assert.match(plannerPage, /พร้อมประกอบชุดสินค้า/);
});

test("monthly order archive preserves Product Set snapshots and physical component relationships", () => {
  assert.match(archive, /assembly_standard_minutes/);
  assert.match(archive, /product_set_workpiece_components/);
  assert.match(archive, /product_set_workpiece_components\.csv/);
  assert.match(archive, /component_snapshot/);
});


test("finished goods stock accepts only top-level crafted products and Product Sets in addition to existing sources", () => {
  assert.match(stockMigration, /finished_goods_stock_source_kind_check/);
  assert.match(stockMigration, /'crafted_product'::text/);
  assert.match(stockMigration, /'product_set'::text/);
  assert.doesNotMatch(stockMigration, /'product_set_component'::text/);
  assert.doesNotMatch(stockMigration, /'bouquet_component'::text/);
});
