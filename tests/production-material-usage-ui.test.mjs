import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");

test("Actual Usage is linked to completed production workpieces and separate rework cases", () => {
  const planner = read("production-planner.html");
  const usage = read("production-material-usage.js");
  assert.match(planner, /id="material-usage"/);
  assert.match(planner, /id="pp-material-usage-dialog"/);
  assert.match(planner, /production-material-usage\.js/);
  assert.match(planner, /loadProductionMaterialUsageData\(\)/);
  assert.match(usage, /get_production_material_usage_context/);
  assert.match(usage, /save_production_material_usage/);
  assert.match(usage, /workpiece_status === "completed"/);
  assert.match(usage, /openProductionMaterialUsageEditor/);
  assert.match(usage, /"rework"/);
});

test("Actual Usage distinguishes total use, waste subset and cost variance", () => {
  const usage = read("production-material-usage.js");
  const migration = read("supabase/migrations/20261227211334_production_material_actual_usage.sql");
  assert.match(usage, /ใช้จริงรวม \(รวมของเสีย\)/);
  assert.match(usage, /ของเสีย \(อยู่ในยอดใช้จริง\)/);
  assert.match(usage, /wasteQty > actualQty/);
  assert.match(usage, /pp-mu-variance-cost/);
  assert.match(migration, /waste_quantity<=actual_quantity/);
  assert.match(migration, /standard_quantity/);
  assert.match(migration, /unit_cost_snapshot/);
  assert.match(migration, /variance_cost/);
});

test("Actual Usage keeps immutable cost snapshots and revision history after order archive", () => {
  const migration = read("supabase/migrations/20261227211334_production_material_actual_usage.sql");
  assert.match(migration, /order_number_snapshot/);
  assert.match(migration, /product_name_snapshot/);
  assert.match(migration, /recipe_version_id/);
  assert.match(migration, /revision_no/);
  assert.match(migration, /is_current/);
  assert.match(migration, /production_material_usage_owner_read/);
  assert.doesNotMatch(migration, /REFERENCES public\.production_orders/);
  assert.doesNotMatch(migration, /REFERENCES public\.production_workpieces/);
  assert.doesNotMatch(migration, /REFERENCES public\.production_rework_cases/);
  assert.doesNotMatch(migration, /CREATE\s+TRIGGER/i);
});

test("Cost Analysis is reachable from admin and reports Standard, Actual, Rework and Waste", () => {
  const admin = read("admin.html");
  const core = read("app-core.js");
  const materialsAdmin = read("production-materials-admin.js");
  assert.match(admin, /cost-analysis-admin/);
  assert.match(admin, /Actual Usage/);
  assert.match(core, /'cost-analysis-admin'/);
  assert.match(core, /loadProductionMaterialCostAnalysis/);
  assert.match(materialsAdmin, /get_production_material_usage_summary/);
  assert.match(materialsAdmin, /exportProductionMaterialCostAnalysis/);
  assert.match(materialsAdmin, /production_actual_cost/);
  assert.match(materialsAdmin, /rework_cost/);
  assert.match(materialsAdmin, /waste_cost/);
});

test("Actual Usage records do not automatically deduct raw-material stock", () => {
  const planner = read("production-planner.html");
  const usage = read("production-material-usage.js");
  assert.match(planner, /ยังไม่หักยอดวัตถุดิบคงเหลืออัตโนมัติ/);
  assert.doesNotMatch(usage, /\.update\([^)]*available_quantity/);
  assert.doesNotMatch(usage, /stock_quantity\s*[-+]=/);
});
