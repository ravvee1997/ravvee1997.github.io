import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const admin = read("admin.html");
const core = read("app-core.js");
const planner = read("production-planner.html");
const readiness = read("production-material-readiness.js");
const materialsAdmin = read("production-materials-admin.js");
const migration = read("supabase/migrations/20261227205152_production_material_readiness_bom.sql");
const timerGuard = migration.slice(migration.indexOf("CREATE OR REPLACE FUNCTION public.start_production_work_session"));

test("admin navigation places Dashboard before Production and Inventory & Purchasing", () => {
  const dashboard = admin.indexOf("<h3>📊 Dashboard</h3>");
  const production = admin.indexOf("<h3>🗓️ Production</h3>");
  const inventory = admin.indexOf("<h3>🧰 Inventory &amp; Purchasing</h3>");
  const settings = admin.indexOf("<h3>⚙️ Settings &amp; Export</h3>");
  assert.ok(dashboard >= 0 && production > dashboard && inventory > production && settings > inventory);
  assert.match(admin, /production-materials-admin/);
  assert.match(admin, /production-bom-admin/);
});

test("owner admin includes raw material catalog, versioned BOM and Inventory Quest", () => {
  assert.match(admin, /id="production-materials-admin"/);
  assert.match(admin, /id="production-bom-admin"/);
  assert.match(admin, /id="admin-material-ready-count"/);
  assert.match(admin, /production-materials-admin\.js/);
  assert.match(core, /loadProductionMaterialsAdmin/);
  assert.match(core, /loadProductionMaterialRecipesAdmin/);
  assert.match(materialsAdmin, /save_production_material/);
  assert.match(materialsAdmin, /save_production_material_recipe/);
  assert.match(materialsAdmin, /version_no/);
});

test("Material Readiness is in the stock workspace and previews Ship-by without moving the schedule", () => {
  assert.match(planner, /id="material-readiness"/);
  assert.match(planner, /await loadProductionMaterialReadinessData\(\)/);
  assert.match(planner, /material_readiness_status==="ready"/);
  assert.match(readiness, /refresh_production_material_readiness/);
  assert.match(readiness, /save_production_material_readiness_items/);
  assert.match(readiness, /confirm_production_material_readiness/);
  assert.match(readiness, /previewProductionSchedule/);
});

test("new production Timer starts are gated by confirmed material readiness", () => {
  assert.match(timerGuard, /material_readiness_status/);
  assert.match(timerGuard, /material_readiness_not_confirmed/);
  assert.match(planner, /ตรวจวัสดุและยืนยันก่อนเริ่ม Timer/);
});

test("BOM versions preserve snapshots and do not rewrite started work", () => {
  assert.match(migration, /production_material_recipe_versions/);
  assert.match(migration, /recipe_snapshot/);
  assert.match(migration, /work_sessions/);
  assert.match(migration, /production_material_readiness_status/);
  assert.doesNotMatch(migration, /CREATE\s+TRIGGER/i);
});
