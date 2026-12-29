(function (root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.RavveeProductionDashboard = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  function text(value) { return String(value == null ? "" : value).trim(); }
  function addDays(date, days) {
    const result = new Date(date.getTime());
    result.setUTCDate(result.getUTCDate() + days);
    return result;
  }
  function iso(date) {
    return date.getUTCFullYear() + "-" + String(date.getUTCMonth() + 1).padStart(2, "0") + "-" + String(date.getUTCDate()).padStart(2, "0");
  }
  function dateAt(value) {
    const parts = text(value).slice(0, 10).split("-").map(Number);
    return parts.length === 3 && parts.every(Number.isFinite) ? new Date(Date.UTC(parts[0], parts[1] - 1, parts[2])) : null;
  }
  function monthKey(value) { return text(value).slice(0, 7); }
  function pieceIsComplete(piece) {
    return piece?.workpiece_status === "completed";
  }
  function countPieces(data, fromDate, toDate) {
    const source = data || {};
    const tasks = source.production_tasks || [];
    const pieces = source.production_workpieces || [];
    const entries = source.production_schedule_entries || [];
    const taskById = new Map(tasks.map(task => [String(task.id), task]));
    const pieceById = new Map(pieces.map(piece => [String(piece.id), piece]));
    const ids = new Set();
    for (const entry of entries) {
      if ((entry.entry_type || "production") !== "production" || entry.entry_status === "canceled") continue;
      const day = text(entry.work_date).slice(0, 10);
      if (!day || day < fromDate || day > toDate) continue;
      const task = taskById.get(String(entry.production_task_id));
      if (!task || task.workpiece_id == null) continue;
      const piece = pieceById.get(String(task.workpiece_id));
      if (!piece || piece.workpiece_status === "canceled") continue;
      ids.add(String(piece.id));
    }
    let completed = 0;
    for (const id of ids) {
      const piece = pieceById.get(id);
      if (pieceIsComplete(piece)) completed += 1;
    }
    return { completed, total: ids.size };
  }
  function buildDashboard(data, today) {
    const source = data || {};
    const current = dateAt(today) || new Date();
    const todayKey = iso(current);
    const weekday = current.getUTCDay();
    const mondayOffset = (weekday + 6) % 7;
    const weekStart = iso(addDays(current, -mondayOffset));
    const weekEnd = iso(addDays(current, 6 - mondayOffset));
    const monthStart = todayKey.slice(0, 7) + "-01";
    const nextMonth = new Date(Date.UTC(current.getUTCFullYear(), current.getUTCMonth() + 1, 1));
    const monthEnd = iso(addDays(nextMonth, -1));
    const orders = source.production_orders || [];
    const customerOrders = orders.filter(order => order.production_kind !== "stock");
    const terminalStatuses = new Set(["completed", "canceled", "cancelled", "shipped", "delivered", "closed"]);
    const isActiveCustomerStatus = value => {
      const status = text(value).toLowerCase();
      return !!status && !terminalStatuses.has(status);
    };
    const activeCustomerOrderIds = new Set(
      (source.customer_orders || [])
        .filter(order => isActiveCustomerStatus(order.status))
        .map(order => String(order.id))
    );
    const activeProductionOrders = orders.filter(order =>
      !terminalStatuses.has(text(order.production_status).toLowerCase()) &&
      (order.production_kind === "stock" ||
        (order.order_id != null &&
          (activeCustomerOrderIds.size
            ? activeCustomerOrderIds.has(String(order.order_id))
            : isActiveCustomerStatus(order.customer_order_status))))
    );
    const activeCustomerOrders = source.customer_orders
      ? (source.customer_orders || []).filter(order => isActiveCustomerStatus(order.status))
      : customerOrders.filter(order =>
          !terminalStatuses.has(text(order.production_status).toLowerCase()) &&
          isActiveCustomerStatus(order.customer_order_status)
        );
    const plans = source.production_replacement_plans || [];
    const pieces = source.production_workpieces || [];
    const alerts = (source.production_alerts || []).filter(alert => !alert.status || alert.status === "open");
    return {
      today: countPieces(source, todayKey, todayKey),
      week: countPieces(source, weekStart, weekEnd),
      month: countPieces(source, monthStart, monthEnd),
      activeQueue: activeProductionOrders.length,
      totalOrders: new Set(activeCustomerOrders.map(order => String(order.id || order.order_id))).size,
      pendingReplacement: plans.filter(plan =>
        plan.status === "pending_review" ||
        (plan.status === "partially_applied" &&
          (plan.customer_replan_status === "pending" || plan.stock_recommendations_status === "pending" ||
            (Array.isArray(plan.stock_recommendations) && plan.stock_recommendations.some(item =>
              ["proposed", "manual_review", "pending"].includes(item.status)
            ))))
      ).length,
      openAlerts: alerts.length,
      pendingStockDecisions: pieces.filter(piece => piece.stock_decision_status === "pending_owner_decision").length,
      finishedStock: (source.finished_goods_stock || []).filter(item => item.stock_status === "in_stock").length
    };
  }
  function buildMonthlyCounts(data) {
    const source = data || {};
    const entries = source.production_schedule_entries || [];
    const keys = new Set();
    for (const entry of entries) {
      if ((entry.entry_type || "production") !== "production" || entry.entry_status === "canceled") continue;
      const key = monthKey(entry.work_date);
      if (key) keys.add(key);
    }
    return Array.from(keys).sort().map(key => {
      const [year, month] = key.split("-").map(Number);
      const start = key + "-01";
      const end = iso(new Date(Date.UTC(year, month, 0)));
      return { month: key, completed: countPieces(source, start, end).completed, total: countPieces(source, start, end).total };
    });
  }
  return { buildDashboard, buildMonthlyCounts, countPieces };
});
