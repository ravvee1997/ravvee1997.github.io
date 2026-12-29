import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const plannerPage = read("production-planner.html");
const plannerEdge = read("supabase/functions/production-planner/index.ts");
const migration = read("supabase/migrations/20261228233000_apply_production_replacement_plan.sql");
const customerCancel = read("supabase/functions/customer-cancel-order/index.ts");

test("canceled schedule entries are visibly canceled and excluded from active calendar workload", () => {
  assert.match(plannerPage, /e\.cancellation_origin===true/);
  assert.match(plannerPage, /cancellationOrigin\?'<span class="pp-cancellation-origin-label">งานคงค้างจากออเดอร์ที่ยกเลิก<\/span>'/);
  assert.match(plannerPage, /canceledEntry\?"is-canceled"/);
  assert.match(plannerPage, /entry_status!==["']canceled["'].*production_task_id/);
  assert.match(plannerPage, /activeList=list\.filter\(entry=>\(entry\.entry_type\|\|"production"\)==="production"&&entry\.entry_status!==["']canceled["']\)/);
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
  assert.doesNotMatch(plannerEdge, /action === "(?:approve_customer_replan|approve_stock_replacement|dismiss_stock_replacement)"/, "legacy non-transactional replacement handlers must not remain reachable");
  assert.match(migration, /p_apply_customer boolean DEFAULT false/);
  assert.match(migration, /p_apply_stock boolean DEFAULT false/);
});

test("customer re-planning preflights schedules and books eligible customer orders before stock batches", () => {
  assert.match(migration, /preview_production_schedule\(v_po\.id\)/);
  assert.match(migration, /book_production_schedule\(v_customer_id\)/);
  assert.match(migration, /o\.status IN \('payment_confirmed', 'preparing'\)/);
  assert.match(migration, /public\.create_production_stock_batch\(/);
  assert.match(migration, /replacement_stock_schedule_booking_failed/);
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
  assert.match(plannerEdge, /action === "set_workpiece_stock_decision"/);
  assert.match(plannerEdge, /decide_production_workpiece_stock/);
  assert.match(migration, /stock_decision_status = 'pending_owner_decision'/);
  assert.match(migration, /array_remove\(\s*array_remove\(pending_stock_decision_workpiece_ids, p_workpiece_id\), NULL\s*\)/);
  assert.match(migration, /array_agg\(w\.id ORDER BY w\.id\).*pending_owner_decision/s);
});

test("started workpieces from canceled orders remain explicitly labeled as work that must finish", () => {
  assert.match(plannerPage, /งานคงค้างจากออเดอร์ที่ยกเลิกโดย.*· ต้องทำให้เสร็จ/);
  assert.match(plannerPage, /sourceProductionOrder\?\.customer_order_status === "canceled"/);
  assert.match(plannerPage, /canceledEntry\?'<span class="note">ยกเลิกตามออเดอร์ · ไม่อยู่ในคิวผลิต<\/span>'/);
});

test("payment proof immediately replaces the QR and blocks customer self-cancellation in UI and server transaction", () => {
  const tracking = read("status.html");
  const statusFunction = read("supabase/functions/get-order-status/index.ts");
  assert.match(tracking, /paymentSlipPreview\.hidden = false/);
  assert.match(tracking, /payment_submission\?\.slip_url/);
  assert.match(tracking, /hasSubmittedProof = \['pending', 'approved'\]\.includes\(proofStatus\)/);
  assert.match(tracking, /await loadOrderStatus\(\{ preserveView: true \}\)/);
  assert.match(statusFunction, /paymentQrUrl = null/);
  assert.match(statusFunction, /slip_url/);
  assert.match(migration, /review_status IN \('pending','approved'\)/);
  assert.match(migration, /FOR UPDATE/);
  assert.match(migration, /customer_cancel_order_transaction/);
});

test("canceled customer tracking preserves completed steps, strikes unfinished steps, and offers shared LINE/email support", () => {
  const tracking = read("status.html");
  assert.match(tracking, /canceled-future/);
  assert.match(tracking, /canceled-completed/);
  assert.match(tracking, /cancelIcon\.textContent = '🌸'/);
  assert.match(tracking, /สอบถามเพิ่มเติม/);
  assert.match(tracking, /TRACKING_CONTACT_CONFIG\.lineUrl/);
  assert.match(tracking, /TRACKING_CONTACT_CONFIG\.email/);
  assert.match(tracking, /status-cancel-actor/);
});

test("admin dashboard uses real production and storefront queues with server-side order filters", () => {
  const adminPage = read("admin.html");
  const adminScript = read("app-core.js");
  const adminOrders = read("supabase/functions/admin-orders/index.ts");
  const productionFunction = read("supabase/functions/production-planner/index.ts");
  assert.match(adminPage, /PRODUCTION SYSTEM/);
  assert.match(adminPage, /STOREFRONT &amp; CUSTOMER/);
  assert.match(adminScript, /action: 'dashboard_counts'/);
  assert.match(adminScript, /action: 'dashboard_counts'/);
  assert.match(adminScript, /status_filter: statusFilter/);
  assert.match(adminScript, /openAdminOrderQueue/);
  assert.match(adminScript, /openAdminRecoveryQueue/);
  assert.match(adminOrders, /status_filter/);
  assert.match(adminOrders, /payment_review_count/);
  assert.match(productionFunction, /pending_replacement_plans: value\(10\)/);
  assert.match(productionFunction, /pending_stock_decisions/);
  assert.match(productionFunction, /production_alerts: productionAlerts\.data/);
  assert.match(plannerPage, /pp-production-alerts-panel/);
  assert.match(plannerPage, /function ppRenderProductionAlerts/);
});

test("cancellation actor, reason, and timestamp are available in tracking, admin detail, order list, and production alerts", () => {
  const tracking = read("status.html");
  const adminScript = read("app-core.js");
  const orderStatus = read("supabase/functions/get-order-status/index.ts");
  const adminDetail = read("supabase/functions/admin-order-detail/index.ts");
  const adminOrders = read("supabase/functions/admin-orders/index.ts");
  const productionFunction = read("supabase/functions/production-planner/index.ts");
  assert.match(orderStatus, /cancellation_actor/);
  assert.match(adminDetail, /cancellation_actor/);
  assert.match(adminOrders, /cancellation_reason/);
  assert.match(adminScript, /ยกเลิกโดย \$\{actorLabel\}/);
  assert.match(tracking, /ยกเลิกโดยลูกค้า/);
  assert.match(productionFunction, /cancellation_reason: cancellation\?\.note/);
});

test("payment is approved only through an explicit owner review action, and amendment proofs stay separate", () => {
  const adminUpdate = read("supabase/functions/admin-update-order-status/index.ts");
  const adminDetail = read("supabase/functions/admin-order-detail/index.ts");
  const adminOrders = read("supabase/functions/admin-orders/index.ts");
  const adminScript = read("app-core.js");
  assert.match(adminUpdate, /action === 'review_payment_submission'/);
  assert.match(adminUpdate, /admin_review_payment_submission_transaction/);
  assert.match(adminScript, /ยืนยันการชำระเงิน/);
  assert.match(adminScript, /ปฏิเสธหลักฐาน/);
  assert.match(adminScript, /review_payment_submission/);
  assert.match(adminDetail, /amendment_id/);
  assert.match(adminOrders, /is\('amendment_id', null\)/);
  assert.match(migration, /admin_review_payment_submission_transaction/);
  assert.match(migration, /THEN 'approved' ELSE 'rejected' END/);
  assert.match(migration, /p_decision = 'reject'/);
  assert.match(migration, /v_latest_payment_review_status IS DISTINCT FROM 'approved'/);
  assert.match(migration, /หลักฐานนี้เป็นของคำขอแก้ไข/);
  assert.ok(migration.includes("DROP FUNCTION IF EXISTS public.admin_update_order_status_transaction(bigint, text, text, text, boolean);"));
  assert.ok(migration.includes("DROP FUNCTION IF EXISTS public.admin_update_order_status_transaction(bigint, text, text, text, boolean, text[]);"));
  assert.ok(migration.includes("p_image_urls text[]\n)"));
});

test("canceled customer orders stop shipment packing while retaining only necessary internal QC", () => {
  assert.match(migration, /apply_production_order_cancellation_with_followup/);
  assert.match(migration, /reconcile_canceled_production_order_followup/);
  assert.match(migration, /WHERE po\.order_id = p_order_id\s+AND o\.status = 'canceled'/);
  assert.match(migration, /entry_type = 'packing'[\s\S]*entry_status = 'planned'/);
  assert.match(migration, /entry_type = 'final_qc'/);
  assert.match(migration, /status = 'resolved'[\s\S]*schedule_decision:%/);
  assert.match(migration, /retained_workpiece_qc_pending/);
  assert.match(plannerPage, /ตรวจ QC งานคงค้างเพื่อพิจารณาสต็อก/);
  assert.match(plannerPage, /ยกเลิกการแพ็กเพื่อจัดส่ง/);
  assert.match(plannerPage, /ยกเลิกแล้ว · ไม่มีวันส่งลูกค้า/);
});

test("replacement plans avoid NULL stock-decision IDs without broad live-data backfills", () => {
  assert.match(migration, /array_agg\(w\.id ORDER BY w\.id\) FILTER \(WHERE w\.id IS NOT NULL\)/);
  assert.match(migration, /pending_stock_decision_workpiece_ids = COALESCE/);
  assert.doesNotMatch(migration, /DO \$backfill\$/);
  assert.doesNotMatch(migration, /-- Repair previously created plans[\s\S]*?UPDATE public\.production_replacement_plans rp/);
  assert.doesNotMatch(migration, /-- Normalize legacy stock-decision workpiece IDs[\s\S]*?UPDATE public\.production_replacement_plans rp/);
});

test("canceled-order workpieces require owner stock approval after QC and can be reworked without customer ship-by", () => {
  assert.match(migration, /v_requires_owner_decision/);
  assert.match(migration, /stock_decision_status=CASE[\s\S]*pending_owner_decision/);
  assert.match(migration, /AND NOT v_requires_owner_decision/);
  assert.match(migration, /pending_stock_decision_workpiece_ids = COALESCE/);
  assert.match(migration, /private\.calculate_production_rework_plan/);
  assert.match(migration, /v_customer_order_status='canceled'[\s\S]*v_ship_by:=NULL/);
  assert.match(migration, /cancellation_origin[\s\S]*v_cancellation_origin/);
  assert.match(migration, /refresh_canceled_production_order_status/);
  assert.match(migration, /w\.qc_status<>'passed'/);
  assert.match(plannerPage, /รอเจ้าของร้านตัดสินใจสต็อก/);
  assert.match(plannerPage, /กำลังแก้ไขงานคงค้าง/);
});

test("customer cancellation explains the payment-proof guard", () => {
  assert.match(customerCancel, /ส่งหลักฐานการชำระเงินแล้ว/);
});
