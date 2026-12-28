import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");

test("Storefront keeps internal wrapping rules off the customer page", () => {
  const html = read("index.html");
  assert.match(html, /<h2>วัสดุห่อของช่อนี้<\/h2>/);
  assert.doesNotMatch(html, /เลือกเปลี่ยนวัสดุได้เฉพาะส่วนที่ร้านกำหนดไว้ในแต่ละแบบ/);
  assert.match(html, /ravvee-accessible-store-theme/);
});

test("Admin uses readable dark surfaces and preserves a paper-like printable bill", () => {
  const html = read("admin.html");
  assert.match(html, /ravvee-admin-readable-theme/);
  assert.match(html, /color-scheme:dark/);
  assert.match(html, /#upload-area \.ready-made-recipe-row/);\n  assert.match(html, /--admin-surface:#20272e/);
  assert.match(html, /#upload-area input:not\(\[type="checkbox"\]\)/);\n  assert.match(html, /--admin-input:#171e24/);
  assert.match(html, /\.order-bill,[\s\S]*?background:#fffdf8!important;color:#303744!important/);
});

test("Ready-made bouquet pricing distinguishes source retail price from manually entered cost", () => {
  const html = read("admin.html");
  const js = read("app-core.js");
  assert.match(html, /ราคาขายอ้างอิงจากดอกไม้ต้นทาง/);
  assert.match(js, /ต้นทุนจริงต่อดอก \(บาท\)/);
  assert.match(html, /ส่วนต่างนี้ยังไม่ใช่กำไรสุทธิ/);
  assert.match(js, /priceInput\.value = priceComplete/);
  assert.match(js, /costInput\.placeholder = 'ต้นทุนซื้อ\/ดอก'/);
});

test("Production Planner uses readable dark surfaces with distinct blue and green status accents", () => {
  const html = read("production-planner.html");
  assert.match(html, /ravvee-production-readable-theme/);
  assert.match(html, /color-scheme:dark/);
  assert.match(html, /--pp-blue:#78bde8/);
  assert.match(html, /--pp-green:#82c99a/);
  assert.match(html, /\.pp-order-card/);\n  assert.match(html, /background:var\(--pp-surface\)!important/);
  assert.match(html, /\.pp-day\{background:var\(--pp-surface\)!important;border-color:var\(--pp-line\)!important;color:var\(--pp-ink\)!important/);
});
