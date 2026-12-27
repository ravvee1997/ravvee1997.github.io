(function (root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.RavveeProductionPerformance = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  function bangkokDate(value) {
    if (!value) return "";
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "";
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Bangkok",
      year: "numeric",
      month: "2-digit",
      day: "2-digit"
    }).format(date);
  }

  function buildProductionPerformance(data, days, today) {
    const source = data || {};
    const period = [30, 90, 365].includes(Number(days)) ? Number(days) : 30;
    const endDate = String(today || "");
    const end = new Date(endDate + "T00:00:00Z");
    if (Number.isNaN(end.getTime())) throw new Error("invalid_performance_date");
    const start = new Date(end);
    start.setUTCDate(start.getUTCDate() - period + 1);
    const startDate = start.toISOString().slice(0, 10);

    const completed = (source.production_tasks || []).filter(task => {
      if (task.task_status !== "completed" || !task.completed_at) return false;
      const date = bangkokDate(task.completed_at);
      return date >= startDate && date <= endDate;
    });

    const groups = new Map();
    let measuredTasks = 0;
    let plannedMinutes = 0;
    let actualMinutes = 0;
    let unmeasuredTasks = 0;

    for (const task of completed) {
      const key = JSON.stringify([
        task.product_slug || "",
        task.product_name || "",
        task.size || "",
        task.product_color || "",
        task.stage_name || ""
      ]);
      if (!groups.has(key)) {
        groups.set(key, {
          key,
          productSlug: String(task.product_slug || ""),
          productName: String(task.product_name || "งานผลิต"),
          size: String(task.size || ""),
          color: String(task.product_color || ""),
          stageName: String(task.stage_name || "ขั้นตอนผลิต"),
          completedTasks: 0,
          measuredTasks: 0,
          unmeasuredTasks: 0,
          plannedMinutes: 0,
          actualMinutes: 0
        });
      }
      const group = groups.get(key);
      group.completedTasks += 1;
      const actual = Math.max(0, Math.round(Number(task.actual_minutes || 0)));
      const planned = Math.max(0, Math.round(Number(task.estimated_minutes || 0)));
      if (actual > 0 && planned > 0) {
        group.measuredTasks += 1;
        group.plannedMinutes += planned;
        group.actualMinutes += actual;
        measuredTasks += 1;
        plannedMinutes += planned;
        actualMinutes += actual;
      } else {
        group.unmeasuredTasks += 1;
        unmeasuredTasks += 1;
      }
    }

    const rows = Array.from(groups.values()).map(group => ({
      ...group,
      varianceMinutes: group.actualMinutes - group.plannedMinutes,
      actualVsPlanPercent: group.plannedMinutes > 0
        ? Math.round(group.actualMinutes / group.plannedMinutes * 100)
        : null
    })).sort((a, b) =>
      a.productName.localeCompare(b.productName, "th") ||
      a.size.localeCompare(b.size, "th") ||
      a.stageName.localeCompare(b.stageName, "th")
    );

    return {
      startDate,
      endDate,
      days: period,
      completedTasks: completed.length,
      measuredTasks,
      unmeasuredTasks,
      plannedMinutes,
      actualMinutes,
      varianceMinutes: actualMinutes - plannedMinutes,
      actualVsPlanPercent: plannedMinutes > 0 ? Math.round(actualMinutes / plannedMinutes * 100) : null,
      rows
    };
  }

  return { buildProductionPerformance };
});
