import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = path => readFileSync(new URL(path, import.meta.url), "utf8");
const adminHtml = read("../admin.html");
const appCore = read("../app-core.js");
const migration = read("../supabase/migrations/20261227220000_crafted_product_activation_stage_guard.sql");

test("owner admin menu opens the crafted product and Product Set catalog", () => {
  assert.match(adminHtml, /data-admin-section="product-set-admin"/);
  assert.match(adminHtml, /id="product-set-admin"/);
  assert.match(adminHtml, /id="crafted-product-form"/);
  assert.match(adminHtml, /id="product-set-form"/);
  assert.match(appCore, /sectionId === 'product-set-admin'[\s\S]*?loadProductSetAdminCatalog\(\)/);
  assert.match(appCore, /rpc\('get_product_set_admin_catalog'\)/);
});

test("crafted product activation requires at least one production stage in both UI and database", () => {
  assert.match(appCore, /if \(isActive && stages\.length === 0\)/);
  assert.match(appCore, /is_active:isActive/);
  assert.match(migration, /active crafted product requires at least one production stage/);
  assert.match(migration, /jsonb_array_length\(v_stages\)=0/);
});

test("Product Set admin composes from canonical catalog sources and saves through owner RPC", () => {
  assert.match(appCore, /function productSetComponentSourceRows/);
  assert.match(appCore, /source\.flowers/);
  assert.match(appCore, /source\.ready_made_bouquets/);
  assert.match(appCore, /source\.crafted_products/);
  assert.match(appCore, /source\.wrapping_materials/);
  assert.match(appCore, /rpc\('save_product_set'/);
  assert.match(appCore, /assembly_standard_minutes/);
});
