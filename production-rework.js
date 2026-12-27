(function (root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.RavveeProductionRework = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  const DAY_MS = 86400000;

  function dateOnly(value) {
    if (!value) return null;
    const text = String(value).slice(0, 10);
    return /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(text) ? text : null;
  }

  function addDays(value, days) {
    const date = new Date(value + "T00:00:00Z");
    date.setTime(date.getTime() + days * DAY_MS);
    return date.toISOString().slice(0, 10);
  }

  function buildReworkPlan(input) {
    const blockers = [];
    const workpiece = input?.workpiece || {};
    const task = input?.task || {};
    const order = input?.order || {};
    const minutes = Math.ceil(Number(input?.reworkMinutes) || 0);
    const bufferPercent = 20;
    const calendar = (input?.calendarDays || []).map(day => ({
      date: dateOnly(day.work_date),
      capacity: Math.max(0, Number(day.capacity_minutes) || 0),
      working: day.is_working_day === true,
      unlocked: (day.lock_status || "unlocked") === "unlocked"
    })).filter(day => day.date).sort((a, b) => a.date.localeCompare(b.date));
    const entries = (input?.scheduleEntries || []).filter(entry => entry.entry_status !== "canceled");
    const today = dateOnly(input?.today);
    const dueDate = dateOnly(order.due_date);
    const transitDays = Math.max(0, Number(input?.transitDays) || 0);
    const shipBy = dueDate ? addDays(dueDate, -transitDays) : null;
    const latestCompletionDate = shipBy ? addDays(shipBy, -1) : null;
    const stockOrder = order.production_kind === "stock";

    if (!workpiece.id || !task.id || String(task.workpiece_id) !== String(workpiece.id)) {
      blockers.push("ไม่พบ Task ที่ตรงกับชิ้นงาน");
    }
    if (!["failed", "rework"].includes(workpiece.qc_status)) {
      blockers.push("ชิ้นงานต้องมีผล QC ไม่ผ่านหรือส่งแก้ไขก่อน");
    }
    if (workpiece.workpiece_status !== "completed" || task.task_status !== "completed") {
      blockers.push("ชิ้นงานและขั้นตอนที่เลือกต้องผลิตเสร็จแล้ว");
    }
    if (!Number.isSafeInteger(minutes) || minutes <= 0) {
      blockers.push("กรุณาระบุเวลาแก้ไขเป็นจำนวนนาทีมากกว่า 0");
    }
    if (!today) blockers.push("ไม่พบวันที่ปัจจุบัน");
    if (!stockOrder && (!dueDate || !shipBy)) blockers.push("ไม่พบกำหนดส่งหรือวัน Ship-by");
    if (entries.some(entry => String(entry.production_task_id) === String(task.id) &&
        entry.entry_type === "production" && entry.entry_status === "in_progress")) {
      blockers.push("Task นี้มีรายการผลิตที่กำลังดำเนินการอยู่");
    }
    if ((input?.activeSessions || []).some(session =>
      String(session.production_task_id) === String(task.id) && !session.ended_at)) {
      blockers.push("Task นี้มี Timer ที่ยังทำงานอยู่");
    }
    if (blockers.length) return { ready: false, blockers, shipBy, latestCompletionDate, entries: [], supportMoves: [], dailySummary: [] };

    const finalQc = entries.find(entry => Number(entry.production_order_id) === Number(order.id) && entry.entry_type === "final_qc");
    const packing = entries.find(entry => Number(entry.production_order_id) === Number(order.id) && entry.entry_type === "packing");
    const movableSupport = [];
    if (!stockOrder) {
      for (const [type, entry] of [["final_qc", finalQc], ["packing", packing]]) {
        if (!entry) blockers.push("ไม่พบรายการ " + (type === "final_qc" ? "Final QC" : "Packing") + " ที่จองไว้");
        else if (entry.entry_status !== "planned") blockers.push("ไม่สามารถเลื่อน " + (type === "final_qc" ? "Final QC" : "Packing") + " ที่เริ่มหรือเสร็จแล้ว");
        else movableSupport.push(entry);
      }
    }
    if (blockers.length) return { ready: false, blockers, shipBy, latestCompletionDate, entries: [], supportMoves: [], dailySummary: [] };

    const movableIds = new Set(movableSupport.map(entry => String(entry.id)));
    const usage = new Map();
    const maxSequence = new Map();
    const taskDates = new Set();
    for (const entry of entries) {
      const date = dateOnly(entry.work_date);
      if (!date) continue;
      maxSequence.set(date, Math.max(maxSequence.get(date) || 0, Number(entry.sequence_no) || 0));
      if (String(entry.production_task_id) === String(task.id) && entry.entry_type === "production") taskDates.add(date);
      if (!movableIds.has(String(entry.id))) {
        usage.set(date, (usage.get(date) || 0) + Math.max(0, Number(entry.planned_minutes) || 0));
      }
    }

    const otherOrderProductionDates = entries
      .filter(entry => Number(entry.production_order_id) === Number(order.id) &&
        entry.entry_type === "production" && String(entry.production_task_id) !== String(task.id))
      .map(entry => dateOnly(entry.work_date)).filter(Boolean);
    const minimumSupportDate = otherOrderProductionDates.sort().at(-1) || today;

    const workDays = calendar.filter(day => day.working && day.unlocked &&
      day.date >= today && (!latestCompletionDate || day.date <= latestCompletionDate));
    const planned = [];
    const dailySummary = [];
    const totalBuffer = Math.ceil(minutes * bufferPercent / 100);
    let workDone = 0;
    let bufferDone = 0;
    let lastWorkDate = null;

    for (const day of workDays) {
      if (workDone >= minutes) break;
      if (taskDates.has(day.date)) continue;
      const alreadyUsed = usage.get(day.date) || 0;
      let remaining = day.capacity - alreadyUsed;
      if (remaining <= 0) continue;
      const beforeWork = workDone;
      const beforeBuffer = bufferDone;
      let low = 0, high = minutes - workDone, chunk = 0, chunkBuffer = 0;
      while (low <= high) {
        const mid = Math.floor((low + high) / 2);
        const cumulative = workDone + mid;
        const nextBuffer = cumulative >= minutes
          ? totalBuffer
          : Math.floor(cumulative * totalBuffer / minutes);
        const delta = nextBuffer - bufferDone;
        if (mid + delta <= remaining) {
          chunk = mid;
          chunkBuffer = delta;
          low = mid + 1;
        } else high = mid - 1;
      }
      if (chunk <= 0) continue;
      let sequence = (maxSequence.get(day.date) || 0) + 1;
      const productionEntry = {
        work_date: day.date, entry_type: "production",
        production_task_id: task.id, planned_minutes: chunk,
        sequence_no: sequence
      };
      planned.push(productionEntry);
      maxSequence.set(day.date, sequence);
      if (chunkBuffer > 0) {
        planned.push({
          work_date: day.date, entry_type: "safety_buffer",
          production_task_id: null, planned_minutes: chunkBuffer,
          sequence_no: sequence + 1, related_production_index: planned.length - 1
        });
        maxSequence.set(day.date, sequence + 1);
      }
      workDone += chunk;
      bufferDone += chunkBuffer;
      remaining -= chunk + chunkBuffer;
      usage.set(day.date, alreadyUsed + chunk + chunkBuffer);
      lastWorkDate = day.date;
      dailySummary.push({
        work_date: day.date, capacity_minutes: day.capacity,
        existing_used_minutes: alreadyUsed, rework_minutes: chunk,
        safety_buffer_minutes: chunkBuffer,
        total_used_minutes: alreadyUsed + chunk + chunkBuffer,
        remaining_minutes: remaining
      });
      if (workDone === beforeWork && bufferDone === beforeBuffer) break;
    }

    if (workDone < minutes || bufferDone !== totalBuffer) {
      blockers.push("กำลังการผลิตที่ว่างไม่เพียงพอสำหรับงานแก้ไขและ Safety Buffer 20%");
      return { ready: false, blockers, shipBy, latestCompletionDate, entries: planned, supportMoves: [], dailySummary, reworkMinutes: minutes, safetyBufferMinutes: totalBuffer };
    }

    const supportMoves = [];
    if (!stockOrder) {
      const supportItems = [
        { type: "final_qc", entry: finalQc },
        { type: "packing", entry: packing }
      ];
      let supportStart = [lastWorkDate, minimumSupportDate].filter(Boolean).sort().at(-1) || today;
      for (const item of supportItems) {
        const needed = Math.max(0, Number(item.entry.planned_minutes) || 0);
        if (needed === 0) {
          supportMoves.push({ schedule_entry_id: item.entry.id, entry_type: item.type, work_date: supportStart, planned_minutes: 0 });
          continue;
        }
        const day = calendar.find(candidate => candidate.working && candidate.unlocked &&
          candidate.date >= supportStart && (!latestCompletionDate || candidate.date <= latestCompletionDate) &&
          candidate.capacity - (usage.get(candidate.date) || 0) >= needed);
        if (!day) {
          blockers.push("ไม่พบกำลังการผลิตสำหรับ " + (item.type === "final_qc" ? "Final QC" : "Packing") + " หลังจบงานแก้ไข");
          break;
        }
        const sequence = (maxSequence.get(day.date) || 0) + 1;
        supportMoves.push({
          schedule_entry_id: item.entry.id, entry_type: item.type,
          work_date: day.date, planned_minutes: needed, sequence_no: sequence
        });
        usage.set(day.date, (usage.get(day.date) || 0) + needed);
        maxSequence.set(day.date, sequence);
        supportStart = day.date;
        dailySummary.push({
          work_date: day.date, capacity_minutes: day.capacity,
          existing_used_minutes: usage.get(day.date) - needed,
          [item.type === "final_qc" ? "final_qc_minutes" : "packing_minutes"]: needed,
          total_used_minutes: usage.get(day.date),
          remaining_minutes: day.capacity - usage.get(day.date)
        });
      }
    }

    return {
      ready: blockers.length === 0, blockers, shipBy, latestCompletionDate,
      reworkMinutes: minutes, safetyBufferMinutes: totalBuffer,
      workpieceId: workpiece.id, productionTaskId: task.id,
      entries: planned, supportMoves, dailySummary,
      reworkEndDate: lastWorkDate,
      risk: !stockOrder && lastWorkDate && lastWorkDate > latestCompletionDate ? "late" : "within_ship_by"
    };
  }

  function summarizeReworkCase(item) {
    const labels = {
      planned: "รอเริ่มแก้ไข", in_progress: "กำลังแก้ไข",
      awaiting_recheck: "รอตรวจ QC ซ้ำ", closed: "แก้ไขผ่าน QC แล้ว",
      failed_recheck: "ตรวจซ้ำแล้วยังไม่ผ่าน", canceled: "ยกเลิก"
    };
    return {
      id: item?.id ?? null,
      status: String(item?.status || "unknown"),
      statusLabel: labels[item?.status] || "ไม่ทราบสถานะ",
      reason: String(item?.reason || "").trim(),
      estimatedMinutes: Math.max(0, Number(item?.estimated_minutes) || 0),
      actualMinutes: Math.max(0, Number(item?.actual_minutes) || 0),
      createdAt: item?.created_at || null,
      closedAt: item?.closed_at || null
    };
  }

  return { buildReworkPlan, summarizeReworkCase };
});
