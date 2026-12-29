import test from "node:test";
import assert from "node:assert/strict";
import dashboard from "../production-dashboard.js";

const data = {
  production_orders: [
    { id: 1, order_id: 101, production_kind: "customer", production_status: "in_progress" },
    { id: 2, order_id: 102, production_kind: "customer", production_status: "completed" },
    { id: 3, stock_batch_id: 9, production_kind: "stock", production_status: "planned" },
    { id: 4, order_id: 104, production_kind: "customer", production_status: "canceled", customer_order_status: "canceled" }
  ],
  production_workpieces: [
    { id: 11, workpiece_status: "in_progress" },
    { id: 12, workpiece_status: "completed" },
    { id: 13, workpiece_status: "canceled" }
  ],
  production_tasks: [
    { id: 21, workpiece_id: 11, task_status: "pending" },
    { id: 22, workpiece_id: 11, task_status: "pending" },
    { id: 23, workpiece_id: 12, task_status: "completed" },
    { id: 24, workpiece_id: 13, task_status: "pending" }
  ],
  production_schedule_entries: [
    { id: 1, production_task_id: 21, work_date: "2026-12-29", entry_type: "production", entry_status: "planned" },
    { id: 2, production_task_id: 22, work_date: "2026-12-30", entry_type: "production", entry_status: "planned" },
    { id: 3, production_task_id: 23, work_date: "2026-12-29", entry_type: "production", entry_status: "completed" },
    { id: 4, production_task_id: 24, work_date: "2026-12-29", entry_type: "production", entry_status: "canceled" },
    { id: 5, production_task_id: 21, work_date: "2026-12-29", entry_type: "safety_buffer", entry_status: "planned" }
  ],
  production_replacement_plans: [
    { id: 1, status: "pending_review", customer_replan_status: "no_work", stock_recommendations_status: "pending" },
    { id: 2, status: "applied", customer_replan_status: "no_work", stock_recommendations_status: "created" }
  ],
  production_alerts: [{ id: 1, status: "open" }, { id: 2, status: "resolved" }],
  finished_goods_stock: [{ stock_status: "in_stock" }, { stock_status: "reserved" }]
};

test("period counts count unique scheduled workpieces, not task rows or buffers", () => {
  const result = dashboard.buildDashboard(data, "2026-12-29");
  assert.deepEqual(result.today, { completed: 1, total: 2 });
  assert.deepEqual(result.week, { completed: 1, total: 2 });
  assert.deepEqual(result.month, { completed: 1, total: 2 });
});

test("completed task rows do not mark a piece finished until its workpiece status is completed", () => {
  const source = structuredClone(data);
  source.production_workpieces[0].workpiece_status = "in_progress";
  source.production_tasks[0].task_status = "completed";
  source.production_tasks[1].task_status = "completed";
  const result = dashboard.buildDashboard(source, "2026-12-29");
  assert.equal(result.today.completed, 1);
});

test("active queue excludes completed and canceled orders and order total counts active customer orders only", () => {
  const result = dashboard.buildDashboard(data, "2026-12-29");
  assert.equal(result.activeQueue, 2);
  assert.equal(result.totalOrders, 1);
});

test("approval widgets count pending plans, open alerts, pending stock decisions and finished stock", () => {
  const source = structuredClone(data);
  source.production_workpieces[0].stock_decision_status = "pending_owner_decision";
  source.production_workpieces[1].stock_decision_status = "decided";
  source.production_replacement_plans.push({
    id: 3, status: "partially_applied", customer_replan_status: "completed",
    stock_recommendations_status: "created", stock_recommendations: [{ status: "manual_review" }]
  });
  const result = dashboard.buildDashboard(source, "2026-12-29");
  assert.equal(result.pendingReplacement, 2);
  assert.equal(result.openAlerts, 1);
  assert.equal(result.pendingStockDecisions, 1);
  assert.equal(result.finishedStock, 1);
});

test("monthly breakdown counts pieces once across multiple days", () => {
  const result = dashboard.buildMonthlyCounts(data);
  assert.deepEqual(result, [{ month: "2026-12", completed: 1, total: 2 }]);
});
