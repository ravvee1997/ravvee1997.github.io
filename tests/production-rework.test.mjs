import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const rework = await import("../production-rework.js").then(module => module.default || module);

const base = () => ({
  today: "2026-12-28",
  order: { id: 10, production_kind: "customer", due_date: "2027-01-10" },
  transitDays: 3,
  workpiece: { id: 20, qc_status: "failed", workpiece_status: "completed" },
  task: { id: 30, workpiece_id: 20, task_status: "completed" },
  reworkMinutes: 240,
  calendarDays: Array.from({ length: 12 }, (_, i) => ({
    work_date: new Date(Date.UTC(2026, 11, 28 + i)).toISOString().slice(0, 10),
    capacity_minutes: 600, is_working_day: true, lock_status: "unlocked"
  })),
  scheduleEntries: [
    { id: 40, production_order_id: 10, entry_type: "final_qc", planned_minutes: 30, work_date: "2027-01-05", sequence_no: 2, entry_status: "planned" },
    { id: 41, production_order_id: 10, entry_type: "packing", planned_minutes: 45, work_date: "2027-01-06", sequence_no: 2, entry_status: "planned" }
  ],
  activeSessions: []
});

test("rework preview reserves 20% safety buffer and moves final QC and packing after rework", () => {
  const plan = rework.buildReworkPlan(base());
  assert.equal(plan.ready, true);
  assert.equal(plan.safetyBufferMinutes, 48);
  assert.equal(plan.entries.filter(entry => entry.entry_type === "production").reduce((sum, entry) => sum + entry.planned_minutes, 0), 240);
  assert.equal(plan.entries.filter(entry => entry.entry_type === "safety_buffer").reduce((sum, entry) => sum + entry.planned_minutes, 0), 48);
  assert.ok(plan.supportMoves[0].work_date >= plan.reworkEndDate);
  assert.ok(plan.supportMoves[1].work_date >= plan.supportMoves[0].work_date);
});

test("locked days and days without capacity are never scheduled", () => {
  const input = base();
  input.calendarDays[0].lock_status = "locked";
  input.calendarDays[1].capacity_minutes = 0;
  const plan = rework.buildReworkPlan(input);
  assert.equal(plan.ready, true);
  assert.ok(plan.entries.every(entry => entry.work_date !== "2026-12-28" && entry.work_date !== "2026-12-29"));
});

test("ship-by requires all work, final QC and packing to finish before ship-by", () => {
  const input = base();
  input.order.due_date = "2026-12-31";
  input.transitDays = 2;
  input.calendarDays = input.calendarDays.slice(0, 3);
  input.calendarDays[0].capacity_minutes = 300;
  const plan = rework.buildReworkPlan(input);
  assert.equal(plan.ready, false);
  assert.ok(plan.blockers.length > 0);
});

test("rework preview blocks completed or active final QC and packing entries", () => {
  const input = base();
  input.scheduleEntries[0].entry_status = "in_progress";
  const plan = rework.buildReworkPlan(input);
  assert.equal(plan.ready, false);
  assert.match(plan.blockers.join(" "), /ไม่สามารถเลื่อน Final QC/);
});

test("rework preview blocks when the task has a running timer or active entry", () => {
  const input = base();
  input.activeSessions = [{ production_task_id: 30, ended_at: null }];
  const plan = rework.buildReworkPlan(input);
  assert.equal(plan.ready, false);
  assert.match(plan.blockers.join(" "), /Timer/);
});

test("stock workpieces do not create final QC or packing moves", () => {
  const input = base();
  input.order.production_kind = "stock";
  const plan = rework.buildReworkPlan(input);
  assert.equal(plan.ready, true);
  assert.deepEqual(plan.supportMoves, []);
});

test("invalid QC state and non-completed work are blocked", () => {
  const input = base();
  input.workpiece.qc_status = "passed";
  const plan = rework.buildReworkPlan(input);
  assert.equal(plan.ready, false);
  assert.match(plan.blockers.join(" "), /QC ไม่ผ่าน/);
});

test("case summaries keep rework history readable", () => {
  const summary = rework.summarizeReworkCase({
    id: 8, status: "awaiting_recheck", reason: "กลีบเบี้ยว",
    estimated_minutes: 60, actual_minutes: 42
  });
  assert.equal(summary.statusLabel, "รอตรวจ QC ซ้ำ");
  assert.equal(summary.reason, "กลีบเบี้ยว");
  assert.equal(summary.actualMinutes, 42);
});

test("planner helper is loaded by the production page", () => {
  const planner = readFileSync(new URL("../production-planner.html", import.meta.url), "utf8");
  assert.match(planner, /production-rework\.js/);
});
