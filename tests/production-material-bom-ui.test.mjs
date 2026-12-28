import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");

test("BOM color choices come from the active source flower catalog", () => {
  const admin = read("admin.html");
  const script = read("production-materials-admin.js");
  assert.match(admin, /<select id="pm-recipe-color"/);
  assert.doesNotMatch(admin, /<input id="pm-recipe-color"/);
  assert.match(script, /from\("flowers"\)\.select\("slug, name_th, colors, is_active"\)/);
  assert.match(script, /pmProductColors = new Map/);
  assert.match(script, /pmProductColors\.get\(product\)/);
  assert.match(script, /colors\.map\(color => '<option value="/);
});

test("BOM editor appears once in the Admin navigation", () => {
  const admin = read("admin.html");
  const matches = admin.match(/data-admin-section="production-bom-admin"/g) || [];
  assert.equal(matches.length, 1);
});

test("Raw material master data and material receiving are not confused", () => {
  const admin = read("admin.html");
  const script = read("production-materials-admin.js");
  assert.match(admin, /Raw Materials/);
  assert.match(script, /from\("production_materials"\)\.select\("\*"\)/);
  assert.doesNotMatch(admin, /บันทึกรับเข้าวัตถุดิบ/);
  assert.doesNotMatch(script, /receive_production_material|production_material_receipts/);
});
