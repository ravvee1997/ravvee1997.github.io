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

test("Admin no longer forces light cards into dark surfaces", () => {
  const html = read("admin.html");
  assert.match(html, /\[style\*="background: #fff"\][\s\S]*?background:#fffdfb!important;color:#332a25!important/);
  assert.match(html, /ready-made-recipe-row[\s\S]*?background:#fffdfb!important;color:#332a25!important/);
  assert.match(html, /ravvee-admin-readable-theme/);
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

test("Production Planner uses light content surfaces with distinct blue and green status accents", () => {
  const html = read("production-planner.html");
  assert.match(html, /ravvee-production-readable-theme/);
  assert.match(html, /--pp-blue:#397ca8/);
  assert.match(html, /--pp-green:#397b58/);
  assert.match(html, /pp-order-card,[\s\S]*?background:#fffdfb!important;color:#332a25!important/);
});
