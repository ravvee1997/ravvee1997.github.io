(function (root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.RavveeProductionMissions = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  const MISSION_ENTRY_TYPES = new Set(["production", "final_qc", "packing"]);

  function text(value) {
    return String(value == null ? "" : value).trim();
  }

  function buildDailyMissions(data, today) {
    const source = data || {};
    const date = text(today);
    const orders = source.production_orders || [];
    const tasks = source.production_tasks || [];
    const entries = source.production_schedule_entries || [];
    const workpieces = source.production_workpieces || [];
    const reworkEntryKeys = new Set();
    for (const reworkCase of source.production_rework_cases || []) {
      for (const entry of reworkCase.plan_snapshot?.entries || []) {
        if (entry.entry_type === "production" && entry.production_task_id != null && text(entry.work_date)) {
          reworkEntryKeys.add(String(entry.production_task_id) + "|" + text(entry.work_date).slice(0, 10));
        }
      }
    }

    const orderById = new Map(orders.map(order => [String(order.id), order]));
    const taskById = new Map(tasks.map(task => [String(task.id), task]));
    const pieceById = new Map(workpieces.map(piece => [String(piece.id), piece]));

    const validEntries = entries.filter(entry =>
      MISSION_ENTRY_TYPES.has(entry.entry_type) &&
      entry.entry_status !== "canceled" &&
      text(entry.work_date)
    );
    const todayEntries = validEntries.filter(entry => text(entry.work_date).slice(0, 10) === date);

    const taskEntries = new Map();
    const supportEntries = new Map();
    const dayEntries = new Map();

    for (const entry of validEntries) {
      const day = text(entry.work_date).slice(0, 10);
      if (!dayEntries.has(day)) dayEntries.set(day, []);
      dayEntries.get(day).push(entry);

      if (entry.entry_type === "production") {
        const taskId = String(entry.production_task_id || "");
        if (!taskId || !taskById.has(taskId)) continue;
        if (!taskEntries.has(taskId)) taskEntries.set(taskId, []);
        taskEntries.get(taskId).push(entry);
      } else {
        const key = String(entry.production_order_id) + ":" + entry.entry_type;
        if (!supportEntries.has(key)) supportEntries.set(key, []);
        supportEntries.get(key).push(entry);
      }
    }

    const todayTaskEntries = new Map();
    const todaySupportEntries = new Map();
    for (const entry of todayEntries) {
      if (entry.entry_type === "production") {
        const taskId = String(entry.production_task_id || "");
        if (!taskId || !taskById.has(taskId)) continue;
        if (!todayTaskEntries.has(taskId)) todayTaskEntries.set(taskId, []);
        todayTaskEntries.get(taskId).push(entry);
      } else {
        const key = String(entry.production_order_id) + ":" + entry.entry_type;
        if (!todaySupportEntries.has(key)) todaySupportEntries.set(key, []);
        todaySupportEntries.get(key).push(entry);
      }
    }

    const missions = [];
    const productMap = new Map();

    for (const [taskId, taskDayEntries] of todayTaskEntries) {
      const task = taskById.get(taskId);
      const orderId = String(task.production_order_id);
      const order = orderById.get(orderId) || {};
      const piece = task.workpiece_id == null ? null : pieceById.get(String(task.workpiece_id));
      const pieceIdentity = piece ? "piece:" + piece.id : "task:" + taskId;
      const isRework = reworkEntryKeys.has(taskId + "|" + text(taskDayEntries[0]?.work_date).slice(0, 10));
      const done = taskDayEntries.every(entry => entry.entry_status === "completed");
      const mission = {
        id: "task:" + taskId,
        type: isRework ? "rework" : "production",
        productionOrderId: orderId,
        orderLabel: order.production_kind === "stock"
          ? "งานสต๊อก · Batch #" + text(order.stock_batch_id || order.id)
          : "Order #" + text(order.order_id || order.id),
        productionLabel: "Production #" + text(order.id),
        dueDate: text(order.due_date),
        productName: text(task.product_name || piece?.product_name || "งานผลิต"),
        productSlug: text(task.product_slug || piece?.product_slug),
        size: text(task.size || piece?.size),
        color: text(task.product_color || piece?.color),
        stageName: (isRework ? "แก้ไขงาน · " : "") + text(task.stage_name || "ขั้นตอนผลิต"),
        workpieceNo: piece?.unit_no == null ? "" : String(piece.unit_no),
        sourceKind: text(piece?.source_kind || task.workpiece_source_kind),
        pieceIdentity,
        totalEntries: taskDayEntries.length,
        completedEntries: taskDayEntries.filter(entry => entry.entry_status === "completed").length,
        completed: done,
        taskStatus: text(task.task_status),
      };
      missions.push(mission);

      const aggregateKey = JSON.stringify([
        mission.productSlug, mission.productName, mission.size, mission.color, mission.stageName
      ]);
      if (!productMap.has(aggregateKey)) {
        productMap.set(aggregateKey, {
          key: aggregateKey,
          productName: mission.productName,
          productSlug: mission.productSlug,
          size: mission.size,
          color: mission.color,
          stageName: mission.stageName,
          pieces: new Map(),
          orderIds: new Set(),
        });
      }
      const aggregate = productMap.get(aggregateKey);
      aggregate.pieces.set(pieceIdentity, mission.completed);
      aggregate.orderIds.add(orderId);
    }

    for (const [key, supportDayEntries] of todaySupportEntries) {
      const [orderId, entryType] = key.split(":");
      const order = orderById.get(orderId) || {};
      const done = supportDayEntries.every(entry => entry.entry_status === "completed");
      missions.push({
        id: "support:" + key,
        type: entryType,
        productionOrderId: orderId,
        orderLabel: order.production_kind === "stock"
          ? "งานสต๊อก · Batch #" + text(order.stock_batch_id || order.id)
          : "Order #" + text(order.order_id || order.id),
        productionLabel: "Production #" + text(order.id || orderId),
        dueDate: text(order.due_date),
        productName: entryType === "final_qc" ? "ตรวจ QC ขั้นสุดท้าย" : "แพ็กสินค้า",
        productSlug: "",
        size: "",
        color: "",
        stageName: entryType === "final_qc" ? "Final QC" : "Packing",
        totalEntries: supportDayEntries.length,
        completedEntries: supportDayEntries.filter(entry => entry.entry_status === "completed").length,
        completed: done,
        taskStatus: done ? "completed" : "pending",
      });
    }

    missions.sort((a, b) =>
      a.orderLabel.localeCompare(b.orderLabel, "th") ||
      a.productName.localeCompare(b.productName, "th") ||
      a.stageName.localeCompare(b.stageName, "th")
    );

    const byOrder = new Map();
    for (const mission of missions) {
      if (!byOrder.has(mission.productionOrderId)) {
        byOrder.set(mission.productionOrderId, {
          productionOrderId: mission.productionOrderId,
          orderLabel: mission.orderLabel,
          productionLabel: mission.productionLabel,
          dueDate: mission.dueDate,
          missions: [],
          completed: 0,
          total: 0,
        });
      }
      const group = byOrder.get(mission.productionOrderId);
      group.missions.push(mission);
      group.total += 1;
      if (mission.completed) group.completed += 1;
    }

    const productMissions = Array.from(productMap.values()).map(group => {
      const states = Array.from(group.pieces.values());
      return {
        key: group.key,
        productName: group.productName,
        productSlug: group.productSlug,
        size: group.size,
        color: group.color,
        stageName: group.stageName,
        total: states.length,
        completed: states.filter(Boolean).length,
        orderCount: group.orderIds.size,
      };
    }).sort((a, b) =>
      a.productName.localeCompare(b.productName, "th") ||
      a.size.localeCompare(b.size, "th") ||
      a.stageName.localeCompare(b.stageName, "th")
    );

    const completed = missions.filter(mission => mission.completed).length;
    const total = missions.length;
    const todayState = total === 0 ? "no_missions" : completed === total ? "complete" : "in_progress";

    const missionDays = Array.from(dayEntries.entries())
      .map(([day, dayList]) => ({
        date: day,
        total: dayList.length,
        completed: dayList.filter(entry => entry.entry_status === "completed").length,
      }))
      .filter(day => day.date <= date)
      .sort((a, b) => b.date.localeCompare(a.date));

    let streak = 0;
    let streakLastDate = null;
    for (const day of missionDays) {
      if (day.date === date && day.completed !== day.total) continue;
      if (day.completed !== day.total) break;
      streak += 1;
      if (!streakLastDate) streakLastDate = day.date;
    }

    return {
      date,
      missions,
      orders: Array.from(byOrder.values()).sort((a, b) => a.orderLabel.localeCompare(b.orderLabel, "th")),
      products: productMissions,
      completed,
      total,
      todayState,
      streak,
      streakLastDate,
      missionDays,
    };
  }

  return { buildDailyMissions };
});
