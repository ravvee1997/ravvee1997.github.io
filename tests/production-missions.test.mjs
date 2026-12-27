import test from "node:test";
import assert from "node:assert/strict";
import missions from "../production-missions.js";

const today = "2026-12-28";
const baseData = {
  production_orders: [
    { id: 1, order_id: 1001, production_kind: "customer", due_date: "2026-12-30" },
    { id: 2, stock_batch_id: 7, production_kind: "stock" }
  ],
  production_tasks: [
    { id: 11, production_order_id: 1, workpiece_id: 101, product_name: "ดอกบัว", product_slug: "lotus", size: "M", product_color: "Pink", stage_name: "ทำกลีบ", task_status: "completed" },
    { id: 12, production_order_id: 1, workpiece_id: 102, product_name: "ดอกบัว", product_slug: "lotus", size: "M", product_color: "Pink", stage_name: "ทำกลีบ", task_status: "pending" }
  ],
  production_workpieces: [
    { id: 101, production_order_id: 1, unit_no: 1, product_name: "ดอกบัว", product_slug: "lotus", size: "M", color: "Pink", source_kind: "flower" },
    { id: 102, production_order_id: 1, unit_no: 2, product_name: "ดอกบัว", product_slug: "lotus", size: "M", color: "Pink", source_kind: "flower" }
  ],
  production_schedule_entries: [
    { id: 1, production_order_id: 1, production_task_id: 11, work_date: today, entry_type: "production", entry_status: "completed" },
    { id: 2, production_order_id: 1, production_task_id: 12, work_date: today, entry_type: "production", entry_status: "planned" },
    { id: 3, production_order_id: 1, production_task_id: null, work_date: today, entry_type: "final_qc", entry_status: "completed" },
    { id: 4, production_order_id: 1, production_task_id: null, work_date: today, entry_type: "packing", entry_status: "planned" },
    { id: 5, production_order_id: 1, production_task_id: null, work_date: today, entry_type: "safety_buffer", entry_status: "planned" },
    { id: 6, production_order_id: 1, production_task_id: 12, work_date: today, entry_type: "production", entry_status: "canceled" },
    { id: 7, production_order_id: 1, production_task_id: null, work_date: "2026-12-27", entry_type: "production", entry_status: "completed" },
    { id: 8, production_order_id: 1, production_task_id: null, work_date: "2026-12-26", entry_type: "final_qc", entry_status: "completed" },
    { id: 9, production_order_id: 1, production_task_id: null, work_date: "2026-12-25", entry_type: "packing", entry_status: "planned" }
  ]
};

test("daily missions aggregate unique flower workpieces by product, size, color and stage", () => {
  const result = missions.buildDailyMissions(baseData, today);
  assert.equal(result.products.length, 1);
  assert.equal(result.products[0].productName, "ดอกบัว");
  assert.equal(result.products[0].size, "M");
  assert.equal(result.products[0].color, "Pink");
  assert.equal(result.products[0].stageName, "ทำกลีบ");
  assert.equal(result.products[0].total, 2);
  assert.equal(result.products[0].completed, 1);
});

test("per-order checklist includes production, final QC and packing but excludes buffers and canceled entries", () => {
  const result = missions.buildDailyMissions(baseData, today);
  assert.equal(result.total, 4);
  assert.equal(result.completed, 2);
  assert.equal(result.orders.length, 1);
  assert.equal(result.orders[0].orderLabel, "Order #1001");
  assert.equal(result.orders[0].total, 4);
  assert.equal(result.orders[0].completed, 2);
  assert.deepEqual(result.orders[0].missions.map(item => item.type).sort(), ["final_qc", "packing", "production", "production"]);
});

test("a workpiece scheduled in multiple segments is counted once and stays incomplete until every segment is done", () => {
  const data = structuredClone(baseData);
  data.production_schedule_entries.push({
    id: 10, production_order_id: 1, production_task_id: 11,
    work_date: today, entry_type: "production", entry_status: "planned"
  });
  const result = missions.buildDailyMissions(data, today);
  assert.equal(result.products[0].total, 2);
  assert.equal(result.products[0].completed, 0);
  assert.equal(result.total, 4);
});

test("Daily Streak counts completed mission days and does not break while today's checklist is still in progress", () => {
  const result = missions.buildDailyMissions(baseData, today);
  assert.equal(result.todayState, "in_progress");
  assert.equal(result.streak, 2);
  assert.equal(result.streakLastDate, "2026-12-27");

  const completedToday = structuredClone(baseData);
  completedToday.production_schedule_entries.find(x => x.id === 2).entry_status = "completed";
  completedToday.production_schedule_entries.find(x => x.id === 4).entry_status = "completed";
  const completed = missions.buildDailyMissions(completedToday, today);
  assert.equal(completed.todayState, "complete");
  assert.equal(completed.streak, 3);
  assert.equal(completed.streakLastDate, today);
});

test("no scheduled work produces an empty checklist without inventing missions", () => {
  const result = missions.buildDailyMissions({ production_orders: [], production_tasks: [], production_workpieces: [], production_schedule_entries: [] }, today);
  assert.equal(result.total, 0);
  assert.equal(result.completed, 0);
  assert.equal(result.todayState, "no_missions");
  assert.equal(result.streak, 0);
});

test("rework schedule entries appear as a separate daily mission and stage group", () => {
  const data = structuredClone(baseData);
  data.production_rework_cases = [{
    id: 91,
    status: "planned",
    plan_snapshot: {
      entries: [{
        entry_type: "production",
        production_task_id: 12,
        work_date: today,
        planned_minutes: 45
      }]
    }
  }];
  const result = missions.buildDailyMissions(data, today);
  const reworkMission = result.missions.find(item => item.type === "rework");
  assert.ok(reworkMission);
  assert.equal(reworkMission.stageName, "แก้ไขงาน · ทำกลีบ");
  assert.equal(result.products.some(item => item.stageName === "แก้ไขงาน · ทำกลีบ"), true);
});
