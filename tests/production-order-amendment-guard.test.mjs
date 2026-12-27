import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const amendment = readFileSync(new URL("../supabase/functions/admin-order-amendments/index.ts", import.meta.url), "utf8");

test("legacy order amendments explicitly allow only flower and wrapping item types", () => {
  assert.match(amendment, /supportedAmendmentTypes\s*=\s*new Set\(\["flower",\s*"wrapping"\]\)/);
  assert.match(amendment, /unsupportedItems\s*=\s*\(beforeItems\s*\|\|\s*\[\]\)\.filter/);
  assert.match(amendment, /unsupported_order_item_types_for_amendment/);
});

test("unsupported catalog items are rejected before pricing or writing an amendment", () => {
  const guard = amendment.indexOf("unsupported_order_item_types_for_amendment");
  const pricing = amendment.indexOf("const proposedItems = await priceItems");
  const insert = amendment.indexOf('from("order_amendments").insert');
  assert.ok(guard >= 0);
  assert.ok(pricing > guard);
  assert.ok(insert > guard);
  assert.match(amendment, /unsupported_item_types:\s*unsupportedTypes/);
});

test("the amendment guard protects ready-made bouquets, crafted products and Product Sets", () => {
  assert.match(amendment, /supportedAmendmentTypes\.has\(String\(item\.item_type\s*\|\|\s*""\)\)/);
  assert.match(amendment, /สินค้าเซ็ตหรือสินค้ารูปแบบใหม่/);
});
