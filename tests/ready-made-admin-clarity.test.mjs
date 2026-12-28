import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// Regression coverage for the revised customer/admin wording and pricing workflow.
const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");

test("Storefront removes internal wrapping rules and uses a clear wrapping heading", () => {
  const page = read("index.html");
  assert.match(page, /<h2>วัสดุห่อของช่อนี้<\/h2>/);
  assert.doesNotMatch(page, /เลือกเปลี่ยนวัสดุได้เฉพาะส่วนที่ร้านกำหนดไว้/);
  assert.doesNotMatch(page, /ราคาแสดงแยกตามวัสดุที่เลือกก่อนเพิ่มลงตะกร้า/);
});

test("Ready-made bouquet price defaults to component retail value but owner can override it", () => {
  const admin = read("admin.html");
  const core = read("app-core.js");
  assert.match(admin, /ราคาขายช่อ \(บาท\) · ราคาอ้างอิงจากดอกไม้ต้นทาง/);
  assert.ok(admin.indexOf('id="ready-made-wrapping-slots"') < admin.indexOf('class="ready-made-price-setting"'));
  assert.ok(admin.indexOf('class="ready-made-price-setting"') < admin.indexOf('class="ready-made-cost-preview"'));
  assert.doesNotMatch(admin, /id="ready-made-price"[^>]*readonly/i);
  assert.match(admin, /resetReadyMadePriceToReference/);
  assert.match(admin, /ready-made-price-difference-preview/);
  assert.match(core, /readyMadePriceManuallyEdited/);
  assert.match(core, /markReadyMadePriceManual/);
  assert.match(core, /const diff = bouquetPrice - retailPrice/);
  assert.match(core, /bouquetPrice - cost/);
  assert.match(core, /document\.getElementById\('ready-made-price'\)\.readOnly = false/);
});

test("Admin explains that component selling price and actual flower cost are different data", () => {
  const admin = read("admin.html");
  const core = read("app-core.js");
  assert.match(admin, /แค็ตตาล็อกดอกไม้เก็บราคาขายเดี่ยว/);
  assert.match(core, /ต้นทุนจริงต่อดอก \(บาท\)/);
  assert.match(core, /costInput\.placeholder = 'ต้นทุนซื้อ\/ดอก'/);
});

test("All shop and operations pages retain accessible focus while admin operations use dark surfaces", () => {
  const shop = read("index.html");
  const admin = read("admin.html");
  const planner = read("production-planner.html");
  const tracking = read("status.html");
  assert.match(shop, /ravvee-accessible-store-theme/);
  assert.match(admin, /ravvee-admin-readable-theme/);
  assert.match(admin, /color-scheme:dark/);
  assert.match(admin, /--admin-surface:#20272e/);
  assert.match(planner, /ravvee-production-readable-theme/);
  assert.match(planner, /color-scheme:dark/);
  assert.match(planner, /--pp-bg:#11161b/);
  assert.match(planner, /--pp-exp:#f2c94c/);
  assert.match(tracking, /ravvee-tracking-readable-theme/);
  assert.match(shop, /outline:3px solid #79bce8/);
  assert.match(admin, /outline:3px solid var\(--admin-blue\)/);
  assert.match(planner, /outline:3px solid var\(--pp-blue\)/);
  assert.match(tracking, /outline:3px solid #79bce8/);
});

test("Admin order cards set explicit high-contrast text and backgrounds", () => {
  const core = read("app-core.js");
  assert.match(core, /background: #fffdfb;\s*color: #332a25;/);
  assert.match(core, /number\.style\.cssText = 'display:block;color:#332a25/);
});
