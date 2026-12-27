import test from "node:test";
import assert from "node:assert/strict";
import performance from "../production-performance.js";

const today = "2026-12-28";
const data = {
  production_tasks: [
    { id: 1, task_status: "completed", completed_at: "2026-12-28T04:00:00.000Z", product_slug: "lotus", product_name: "ดอกบัว", size: "M", product_color: "Pink", stage_name: "ทำกลีบ", estimated_minutes: 60, actual_minutes: 45 },
    { id: 2, task_status: "completed", completed_at: "2026-12-27T04:00:00.000Z", product_slug: "lotus", product_name: "ดอกบัว", size: "M", product_color: "Pink", stage_name: "ทำกลีบ", estimated_minutes: 60, actual_minutes: 75 },
    { id: 3, task_status: "completed", completed_at: "2026-12-28T05:00:00.000Z", product_slug: "hibiscus", product_name: "ดอกชบา", size: "S", product_color: "Red", stage_name: "ประกอบดอก", estimated_minutes: 30, actual_minutes: 0 },
    { id: 4, task_status: "pending", completed_at: null, product_slug: "lotus", product_name: "ดอกบัว", size: "M", product_color: "Pink", stage_name: "ทำกลีบ", estimated_minutes: 60, actual_minutes: 0 },
    { id: 5, task_status: "completed", completed_at: "2026-11-01T04:00:00.000Z", product_slug: "lotus", product_name: "ดอกบัว", size: "M", product_color: "Pink", stage_name: "ทำกลีบ", estimated_minutes: 60, actual_minutes: 55 }
  ]
};

test("production performance compares planned and actual time only for measured completed tasks", () => {
  const result = performance.buildProductionPerformance(data, 30, today);
  assert.equal(result.completedTasks, 3);
  assert.equal(result.measuredTasks, 2);
  assert.equal(result.unmeasuredTasks, 1);
  assert.equal(result.plannedMinutes, 120);
  assert.equal(result.actualMinutes, 120);
  assert.equal(result.varianceMinutes, 0);
  assert.equal(result.actualVsPlanPercent, 100);
});

test("performance groups completed work by product, size, color and production stage", () => {
  const result = performance.buildProductionPerformance(data, 30, today);
  assert.equal(result.rows.length, 2);
  const lotus = result.rows.find(row => row.productSlug === "lotus");
  const hibiscus = result.rows.find(row => row.productSlug === "hibiscus");
  assert.equal(lotus.completedTasks, 2);
  assert.equal(lotus.measuredTasks, 2);
  assert.equal(lotus.plannedMinutes, 120);
  assert.equal(lotus.actualMinutes, 120);
  assert.equal(hibiscus.completedTasks, 1);
  assert.equal(hibiscus.measuredTasks, 0);
  assert.equal(hibiscus.actualVsPlanPercent, null);
});

test("performance date range excludes tasks outside the selected period and unfinished tasks", () => {
  const result = performance.buildProductionPerformance(data, 30, today);
  assert.equal(result.startDate, "2026-11-29");
  assert.equal(result.endDate, today);
  assert.equal(result.completedTasks, 3);
});

test("performance supports the approved 30, 90 and 365 day ranges", () => {
  assert.equal(performance.buildProductionPerformance(data, 90, today).days, 90);
  assert.equal(performance.buildProductionPerformance(data, 365, today).days, 365);
  assert.equal(performance.buildProductionPerformance(data, 14, today).days, 30);
});

test("no completed production tasks returns a safe empty report", () => {
  const result = performance.buildProductionPerformance({ production_tasks: [] }, 30, today);
  assert.equal(result.completedTasks, 0);
  assert.equal(result.measuredTasks, 0);
  assert.equal(result.plannedMinutes, 0);
  assert.equal(result.actualMinutes, 0);
  assert.equal(result.actualVsPlanPercent, null);
  assert.deepEqual(result.rows, []);
});
