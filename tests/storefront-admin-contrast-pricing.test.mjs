import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");

test("Storefront keeps internal wrapping rules off the customer page", () => {
  const html = read("index.html");
  assert.match(html, /<h2>ตัวเลือกวัสดุห่อ<\/h2>/);
  assert.doesNotMatch(html, /เลือกเปลี่ยนวัสดุได้เฉพาะส่วนที่ร้านกำหนดไว้ในแต่ละแบบ/);
  assert.match(html, /ravvee-accessible-store-theme/);
});

test("Admin uses one dark backend theme source with readable foreground text", () => {
  const html = read("admin.html");
  assert.match(html, /ravvee-admin-readable-theme/);
  assert.match(html, /color-scheme:dark/);
  assert.match(html, /--admin-surface:#20272e/);
  assert.match(html, /#upload-area \.ready-made-recipe-row/);
  assert.doesNotMatch(html, /DARK ADMIN DASHBOARD|ADMIN: READABLE DARK FRAME/);
});

test("Admin order status badges use distinct waiting, in-progress, QC, completed and canceled colors", () => {
  const html = read("admin.html");
  const js = read("app-core.js");
  assert.match(js, /admin-status-/);
  assert.match(html, /\.admin-status-pending[\s\S]*?var\(--admin-brown\)/);
  assert.match(html, /\.admin-status-preparing[\s\S]*?var\(--admin-pink\)/);
  assert.match(html, /\.admin-status-quality_check[\s\S]*?var\(--admin-orange\)/);
  assert.match(html, /\.admin-status-delivered[\s\S]*?var\(--admin-green\)/);
  assert.match(html, /\.admin-status-canceled[\s\S]*?var\(--admin-red\)/);
});

test("Ready-made bouquet pricing distinguishes source retail price from manually entered cost", () => {
  const html = read("admin.html");
  const js = read("app-core.js");
  assert.match(html, /ราคาขายอ้างอิงจากดอกไม้ต้นทาง/);
  assert.match(html, /ต้นทุนจริงต่อดอก \(บาท\)/);
  assert.match(html, /ส่วนต่างนี้ยังไม่ใช่กำไรสุทธิ/);
  assert.match(js, /priceInput\.value = priceComplete/);
  assert.match(js, /costInput\.placeholder = 'ต้นทุนซื้อ\/ดอก'/);
});

test("Production Planner uses a unified dark theme and distinct status colors with yellow EXP", () => {
  const html = read("production-planner.html");
  assert.match(html, /ravvee-production-readable-theme/);
  assert.match(html, /--pp-blue:#78bde8/);
  assert.match(html, /--pp-green:#82c99a/);
  assert.match(html, /--pp-exp:#f2c94c/);
  assert.match(html, /\.pp-state-active[\s\S]*?border-color:var\(--pp-pink\)/);
  assert.match(html, /\.pp-state-passed[\s\S]*?border-color:var\(--pp-green\)/);
  assert.match(html, /\.pp-state-pending[\s\S]*?background:#493a2d/);
  assert.doesNotMatch(html, /DARK THEME: DEEP BROWN|PRODUCTION PLANNER: READABLE SURFACES/);
});

test("Storefront removes the redundant bouquet explanation and duplicate mobile category navigation", () => {
  const html = read("index.html");
  assert.doesNotMatch(html, /ช่อดอกไม้ที่ร้านออกแบบและจัดสูตรไว้ให้เรียบร้อย สามารถเลือกวัสดุห่อเพิ่มเติมได้/);
  assert.doesNotMatch(html, /#handmade-page \.shop-page-switch\{display:grid!important\}/);
  assert.match(html, /<nav class="mobile-bottom-nav"/);
});

test("Storefront handmade category label is intentionally split into two lines", () => {
  const html = read("index.html");
  assert.match(html, /<span>เลือกเซ็ตและ<br>สินค้าเพิ่มเติม<\/span>/);
});

test("Ready-made selling price input appears after recipe and wrapping details", () => {
  const html = read("admin.html");
  const form = html.slice(html.indexOf('<form id="ready-made-bouquet-form"'), html.indexOf('</form>', html.indexOf('<form id="ready-made-bouquet-form"')));
  assert.ok(form.indexOf('id="ready-made-wrapping-slots"') < form.indexOf('id="ready-made-price"'));
  assert.ok(form.indexOf('id="ready-made-price"') < form.indexOf('class="ready-made-cost-preview"'));
});
