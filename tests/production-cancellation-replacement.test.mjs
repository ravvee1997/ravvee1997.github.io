import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const plannerPage = read("production-planner.html");
const plannerEdge = read("supabase/functions/production-planner/index.ts");
const migration = read("supabase/migrations/20261228233000_apply_production_replacement_plan.sql");

test("canceled schedule entries are visibly canceled and excluded from active calendar workload", () => {
  assert.match(plannerPage, /cancellation_origin\?["']?[^\n]*งานคงค้างจากออเดอร์ที่ยกเลิก/);
  assert.match(plannerPage, /canceledEntry\?"is-canceled"/);
  assert.match(plannerPage, /entry_status!==["']canceled["'].*production_task_id/);
  assert.match(plannerPage, /activeList=list\.filter\(entry=>entry\.entry_status!==["']canceled["']\)/);
  assert.match(plannerPage, /ประวัติที่ยกเลิก/);
  assert.match(plannerPage, /option value="canceled"/);
});

test("replacement plans are displayed as two separately approved workflows", () => {
  assert.match(plannerEdge, /production_replacement_plans/);
  assert.match(plannerPage, /แผนทดแทนจากออเดอร์ที่ยกเลิก/);
  assert.match(plannerPage, /อนุมัติจัดตารางออเดอร์ลูกค้า/);
  assert.match(plannerPage, /อนุมัติผลิตทดแทนเพื่อสต็อก/);
  assert.match(plannerPage, /ppApplyReplacementPlan\(planId,applyCustomer,applyStock\)/);
  assert.match(plannerEdge, /action === "apply_replacement_plan"/);
  assert.match(migration, /p_apply_customer boolean DEFAULT false/);
  assert.match(migration, /p_apply_stock boolean DEFAULT false/);
});

test("customer re-planning preflights schedules and books eligible customer orders before stock batches", () => {
  assert.match(migration, /preview_production_schedule\(v_po\.id\)/);
  assert.match(migration, /book_production_schedule\(v_customer_id\)/);
  assert.match(migration, /o\.status IN \('confirmed', 'payment_confirmed', 'preparing'\)/);
  assert.match(migration, /public\.create_production_stock_batch\(/);
  assert.ok(
    migration.indexOf("book_production_schedule(v_customer_id)") <
    migration.indexOf("public.create_production_stock_batch("),
    "customer schedules must be applied before stock replacement batches"
  );
});

test("stock replacement is owner-approved, serialized per plan, and does not auto-create stock on cancellation", () => {
  assert.match(migration, /WHERE id = p_plan_id\s+FOR UPDATE/);
  assert.match(migration, /status NOT IN \('pending_review', 'partially_applied'\)/);
  assert.match(migration, /auth\.jwt\(\)->>'role'.*service_role/);
  assert.match(plannerEdge, /p_apply_stock: applyStock/);
  assert.match(migration, /GRANT EXECUTE ON FUNCTION public\.apply_production_replacement_plan/);
});

test("completed workpieces require explicit retain/discard decisions and legacy null IDs are cleaned", () => {
  assert.match(plannerPage, /ppDecideCanceledWorkpieceStock/);
  assert.match(plannerEdge, /action === "decide_canceled_workpiece_stock"/);
  assert.match(plannerEdge, /decide_production_workpiece_stock/);
  assert.match(migration, /stock_decision_status = 'pending_owner_decision'/);
  assert.match(migration, /array_remove\(\s*array_remove\(pending_stock_decision_workpiece_ids, p_workpiece_id\), NULL\s*\)/);
  assert.match(migration, /array_agg\(w\.id ORDER BY w\.id\).*pending_owner_decision/s);
});

test("started workpieces from canceled orders remain explicitly labeled as work that must finish", () => {
  assert.match(plannerPage, /งานคงค้างจากออเดอร์ที่ยกเลิก · ต้องทำให้เสร็จ/);
  assert.match(plannerPage, /sourceProductionOrder\?\.customer_order_status === "canceled"/);
  assert.match(plannerPage, /canceledEntry\?'<span class="note">ยกเลิกตามออเดอร์ · ไม่อยู่ในคิวผลิต<\/span>'/);
});
