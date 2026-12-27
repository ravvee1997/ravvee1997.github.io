(() => {
  function muEscape(value) {
    return String(value ?? "").replace(/[&<>"']/g, ch => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    }[ch]));
  }
  function muNumber(value) {
    const n = Number(value);
    return Number.isFinite(n) ? n.toLocaleString("th-TH", { maximumFractionDigits: 3 }) : "—";
  }
  function muMoney(value) {
    const n = Number(value || 0);
    return n.toLocaleString("th-TH", { style: "currency", currency: "THB", maximumFractionDigits: 2 });
  }
  function muDate(value) {
    if (!value) return "—";
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? "—" : d.toLocaleString("th-TH", { timeZone: "Asia/Bangkok" });
  }
  function muOrderLabel(order) {
    if (!order) return "Production Order";
    if (order.production_kind === "stock") return "Stock Batch #" + (order.stock_batch_id || order.id);
    return "Order #" + (order.order_id || order.id);
  }
  function muCurrentRows(workpieceId, workType, reworkCaseId) {
    return (productionMaterialUsageCurrent || []).filter(row =>
      Number(row.workpiece_id) === Number(workpieceId) &&
      row.work_type === workType &&
      (row.rework_case_id == null ? reworkCaseId == null : Number(row.rework_case_id) === Number(reworkCaseId))
    );
  }
  function muCost(rows) {
    return rows.reduce((out, row) => {
      const unitCost = Number(row.unit_cost_snapshot || 0);
      out.standard += Number(row.standard_quantity || 0) * unitCost;
      out.actual += Number(row.actual_quantity || 0) * unitCost;
      out.waste += Number(row.waste_quantity || 0) * unitCost;
      if (row.unit_cost_snapshot == null) out.uncosted += 1;
      return out;
    }, { standard: 0, actual: 0, waste: 0, uncosted: 0 });
  }
  async function loadProductionMaterialUsageData() {
    try {
      const { data, error } = await supabaseClient.from("production_material_usage_entries")
        .select("*").eq("is_current", true).order("recorded_at", { ascending: false }).limit(5000);
      if (error) throw error;
      productionMaterialUsageCurrent = data || [];
      renderProductionMaterialUsage();
    } catch (error) {
      console.error("Actual Usage load:", error);
      const box = document.getElementById("pp-material-usage-list");
      if (box) box.innerHTML = '<div class="pp-material-empty">โหลด Actual Usage ไม่สำเร็จ · รีเฟรชหน้าเพื่อลองอีกครั้ง</div>';
    }
  }
  function renderProductionMaterialUsage() {
    const box = document.getElementById("pp-material-usage-list");
    if (!box) return;
    const workpieces = productionPlannerData?.production_workpieces || [];
    const orders = productionPlannerData?.production_orders || [];
    const tasks = productionPlannerData?.production_tasks || [];
    const cases = productionPlannerData?.production_rework_cases || [];
    const completed = workpieces.filter(w =>
      w.workpiece_status === "completed" && w.product_slug && w.size &&
      tasks.filter(t => Number(t.workpiece_id) === Number(w.id)).every(t => t.task_status === "completed")
    ).sort((a,b) => Number(b.id)-Number(a.id));

    const setCount = (id, value) => {
      const el = document.getElementById(id);
      if (el) el.textContent = String(value);
    };
    const productionRecorded = completed.filter(w => muCurrentRows(w.id,"production",null).length).length;
    const reworkAvailable = cases.filter(c => ["awaiting_recheck","closed","failed_recheck"].includes(c.status)).length;
    setCount("pp-material-usage-workpiece-count", completed.length);
    setCount("pp-material-usage-recorded-count", productionRecorded);
    setCount("pp-material-usage-rework-count", reworkAvailable);

    if (!completed.length) {
      box.innerHTML = '<div class="pp-material-empty">ยังไม่มีชิ้นงานที่ผลิตครบทุกขั้นตอนสำหรับบันทึก Actual Usage</div>';
      return;
    }
    box.innerHTML = completed.map(w => {
      const order = orders.find(o => Number(o.id) === Number(w.production_order_id));
      const rows = muCurrentRows(w.id,"production",null);
      const cost = muCost(rows);
      const qcLabels = { passed: "ผ่าน QC", failed: "ไม่ผ่าน QC", rework: "รอแก้ไข", not_checked: "ยังไม่ตรวจ" };
      const qcClass = w.qc_status === "passed" ? "ready" : (w.qc_status === "failed" || w.qc_status === "rework" ? "blocked" : "pending");
      const casesForWorkpiece = cases.filter(c =>
        Number(c.workpiece_id) === Number(w.id) &&
        ["awaiting_recheck","closed","failed_recheck"].includes(c.status)
      ).sort((a,b) => Number(b.id)-Number(a.id));
      const reworkButtons = casesForWorkpiece.map(c => {
        const reworkRows = muCurrentRows(w.id,"rework",c.id);
        const reworkCost = muCost(reworkRows);
        const label = c.status === "closed" ? "ผ่าน QC แล้ว" : (c.status === "failed_recheck" ? "QC ซ้ำไม่ผ่าน" : "รอตรวจ QC ซ้ำ");
        return '<div class="pp-material-usage-rework-row"><div><strong>Rework Case #' + Number(c.id) + '</strong><small>' +
          muEscape(label) + (reworkRows.length ? ' · ใช้จริง ' + muMoney(reworkCost.actual) : ' · ยังไม่บันทึกวัสดุ') +
          '</small></div><button type="button" class="secondary" onclick="openProductionMaterialUsageEditor(' +
          Number(w.id) + ',\\'rework\\',' + Number(c.id) + ')">บันทึกวัสดุ Rework</button></div>';
      }).join("");
      return '<article class="pp-material-usage-card">' +
        '<header><div><strong>' + muEscape(w.product_name || w.product_slug) + '</strong><small>' +
          muEscape(muOrderLabel(order)) + ' · ' + muEscape(w.size) + ' · ' + muEscape(w.color || "ไม่ระบุสี") +
          '</small></div><span class="pp-material-badge ' + qcClass + '">' + muEscape(qcLabels[w.qc_status] || w.qc_status || "—") + '</span></header>' +
        '<div class="pp-material-usage-summary">' +
          '<span>Standard <strong>' + muMoney(cost.standard) + '</strong></span>' +
          '<span>Actual <strong>' + muMoney(cost.actual) + '</strong></span>' +
          '<span>ของเสีย <strong>' + muMoney(cost.waste) + '</strong></span>' +
          '<span>Variance <strong>' + muMoney(cost.actual-cost.standard) + '</strong></span>' +
        '</div>' +
        '<div class="pp-material-usage-actions"><span>' + (rows.length ? 'บันทึกแล้ว · ' + rows.length + ' วัตถุดิบ' : 'ยังไม่ได้บันทึก Actual Usage') +
          (cost.uncosted ? ' · ยังไม่มีต้นทุน ' + cost.uncosted + ' รายการ' : '') + '</span>' +
          '<button type="button" onclick="openProductionMaterialUsageEditor(' + Number(w.id) + ',\\'production\\',null)">บันทึก Actual Usage</button></div>' +
        (reworkButtons ? '<div class="pp-material-usage-rework-list">' + reworkButtons + '</div>' : '') +
      '</article>';
    }).join("");
  }
  function updateProductionMaterialUsageTotals() {
    const dialog = document.getElementById("pp-material-usage-dialog");
    if (!dialog) return;
    let standard = 0, actual = 0, waste = 0, uncosted = 0, invalid = false;
    [...dialog.querySelectorAll(".pp-material-usage-row")].forEach(row => {
      const unitCostRaw = row.dataset.unitCost;
      const unitCost = unitCostRaw === "" ? 0 : Number(unitCostRaw || 0);
      const standardQty = Number(row.dataset.standard || 0);
      const actualInput = row.querySelector(".pp-material-usage-actual");
      const wasteInput = row.querySelector(".pp-material-usage-waste");
      const actualQty = Math.max(0, Number(actualInput?.value || 0));
      const wasteQty = Math.max(0, Number(wasteInput?.value || 0));
      if (Number(actualInput?.value || 0) < 0 || Number(wasteInput?.value || 0) < 0 || wasteQty > actualQty) invalid = true;
      standard += standardQty * unitCost;
      actual += actualQty * unitCost;
      waste += wasteQty * unitCost;
      if (unitCostRaw === "") uncosted += 1;
      const costCell = row.querySelector(".pp-material-usage-line-cost");
      if (costCell) costCell.textContent = unitCostRaw === "" ? "ยังไม่กำหนดต้นทุน" : muMoney(actualQty*unitCost);
      const usableCell = row.querySelector(".pp-material-usage-usable");
      if (usableCell) usableCell.textContent = muNumber(Math.max(actualQty-wasteQty,0));
    });
    const set = (id,value) => { const el=dialog.querySelector("#"+id); if(el) el.textContent=value; };
    set("pp-mu-standard-cost",muMoney(standard));
    set("pp-mu-actual-cost",muMoney(actual));
    set("pp-mu-waste-cost",muMoney(waste));
    set("pp-mu-variance-cost",muMoney(actual-standard));
    set("pp-mu-uncosted",uncosted ? "ยังไม่กำหนดต้นทุน " + uncosted + " รายการ" : "ต้นทุนครบตามสูตร");
    const save = dialog.querySelector("#pp-mu-save");
    if (save) save.disabled = invalid || !dialog.querySelector(".pp-material-usage-row");
  }
  async function openProductionMaterialUsageEditor(workpieceId, workType, reworkCaseId) {
    const dialog = document.getElementById("pp-material-usage-dialog");
    if (!dialog) return;
    try {
      const { data, error } = await supabaseClient.rpc("get_production_material_usage_context", {
        p_workpiece_id: Number(workpieceId), p_work_type: workType, p_rework_case_id: reworkCaseId == null ? null : Number(reworkCaseId)
      });
      if (error) throw error;
      if (!data?.recipe_available) {
        alert(data?.message || "ยังไม่มี BOM สำหรับชิ้นงานนี้");
        return;
      }
      productionMaterialUsageEditorContext = data;
      const title = document.getElementById("pp-material-usage-title");
      const subtitle = document.getElementById("pp-material-usage-subtitle");
      const itemsBox = document.getElementById("pp-material-usage-editor-items");
      const historyBox = document.getElementById("pp-material-usage-history");
      if (title) title.textContent = workType === "rework" ? "Actual Usage · Rework" : "Actual Usage · Production";
      if (subtitle) subtitle.textContent = (data.order_number || "Production") + " · " +
        (data.product_name || data.product_slug) + " · " + data.size + " · " + (data.color || "ไม่ระบุสี") +
        " · BOM v" + data.recipe_version_no + (workType === "rework" ? " · บันทึกแยกจากการผลิตปกติ" : "");
      itemsBox.innerHTML = (data.items || []).map(item =>
        '<div class="pp-material-usage-row" data-material-id="' + Number(item.material_id) +
          '" data-standard="' + Number(item.standard_quantity || 0) + '" data-unit-cost="' +
          (item.unit_cost == null ? "" : Number(item.unit_cost)) + '">' +
          '<div class="pp-material-usage-material"><strong>' + muEscape(item.material_name) + '</strong><small>' +
            (workType === "production" ? 'Standard ' + muNumber(item.standard_quantity) + ' ' + muEscape(item.unit) : 'Rework · ไม่มี Standard เพิ่มเติม') +
            (item.unit_cost == null ? ' · ยังไม่กำหนดต้นทุน/หน่วย' : ' · ' + muMoney(item.unit_cost) + ' / ' + muEscape(item.unit)) +
          '</small></div>' +
          '<label>ใช้จริงรวม (รวมของเสีย)<input type="number" min="0" step="0.001" class="pp-material-usage-actual" value="' +
            Number(item.actual_quantity || 0) + '" oninput="updateProductionMaterialUsageTotals()"></label>' +
          '<label>ของเสีย (อยู่ในยอดใช้จริง)<input type="number" min="0" step="0.001" class="pp-material-usage-waste" value="' +
            Number(item.waste_quantity || 0) + '" oninput="updateProductionMaterialUsageTotals()"></label>' +
          '<div class="pp-material-usage-calculated"><span>ใช้ได้สุทธิ <strong class="pp-material-usage-usable">' +
            muNumber(Number(item.actual_quantity || 0)-Number(item.waste_quantity || 0)) + '</strong> ' + muEscape(item.unit) +
            '</span><span>ต้นทุนจริง <strong class="pp-material-usage-line-cost">' +
            (item.unit_cost == null ? 'ยังไม่กำหนดต้นทุน' : muMoney(Number(item.actual_quantity || 0)*Number(item.unit_cost))) +
            '</strong></span></div>' +
          '<label class="pp-material-usage-note">หมายเหตุ<input type="text" class="pp-material-usage-note-input" value="' +
            muEscape(item.note || "") + '" placeholder="หมายเหตุ (ถ้ามี)"></label>' +
        '</div>'
      ).join("");
      historyBox.innerHTML = (data.history || []).length
        ? '<div class="pp-material-usage-history-list">' + data.history.map(h =>
            '<div><strong>' + muEscape(h.material_name) + ' · Revision ' + Number(h.revision_no) +
            (h.is_current ? ' · ล่าสุด' : '') + '</strong><small>ใช้จริง ' + muNumber(h.actual_quantity) + ' ' +
            muEscape(h.unit) + ' · ของเสีย ' + muNumber(h.waste_quantity) + ' · ' + muDate(h.recorded_at) +
            (h.note ? ' · ' + muEscape(h.note) : '') + '</small></div>'
          ).join("") + '</div>'
        : '<div class="pp-material-empty">ยังไม่มีประวัติการบันทึก</div>';
      dialog.showModal();
      updateProductionMaterialUsageTotals();
    } catch (error) {
      alert(String(error?.message || error));
    }
  }
  async function saveProductionMaterialUsage() {
    const dialog = document.getElementById("pp-material-usage-dialog");
    const ctx = productionMaterialUsageEditorContext;
    if (!dialog || !ctx) return;
    const rows = [...dialog.querySelectorAll(".pp-material-usage-row")];
    const items = rows.map(row => ({
      material_id: Number(row.dataset.materialId),
      actual_quantity: Number(row.querySelector(".pp-material-usage-actual")?.value || 0),
      waste_quantity: Number(row.querySelector(".pp-material-usage-waste")?.value || 0),
      note: row.querySelector(".pp-material-usage-note-input")?.value || null
    }));
    if (items.some(i => i.actual_quantity < 0 || i.waste_quantity < 0 || i.waste_quantity > i.actual_quantity)) {
      alert("ตรวจสอบปริมาณใช้จริงและของเสีย · ของเสียต้องไม่มากกว่าปริมาณใช้จริง");
      return;
    }
    const save = dialog.querySelector("#pp-mu-save");
    if (save) { save.disabled = true; save.textContent = "กำลังบันทึก…"; }
    try {
      const { data, error } = await supabaseClient.rpc("save_production_material_usage", {
        p_workpiece_id: Number(ctx.workpiece_id),
        p_work_type: ctx.work_type,
        p_rework_case_id: ctx.rework_case_id == null ? null : Number(ctx.rework_case_id),
        p_items: items,
        p_note: null
      });
      if (error) throw error;
      if (dialog.open) dialog.close();
      await loadProductionMaterialUsageData();
      alert("บันทึก Actual Usage แล้ว · ต้นทุนจริง " + muMoney(data?.actual_cost) +
        " · ของเสีย " + muMoney(data?.waste_cost) + " · ส่วนต่าง " + muMoney(data?.variance_cost));
    } catch (error) {
      alert(String(error?.message || error));
    } finally {
      if (save) { save.disabled = false; save.textContent = "บันทึก Actual Usage"; }
    }
  }
  function closeProductionMaterialUsageEditor() {
    const dialog = document.getElementById("pp-material-usage-dialog");
    if (dialog?.open) dialog.close();
  }

  window.loadProductionMaterialUsageData = loadProductionMaterialUsageData;
  window.renderProductionMaterialUsage = renderProductionMaterialUsage;
  window.openProductionMaterialUsageEditor = openProductionMaterialUsageEditor;
  window.updateProductionMaterialUsageTotals = updateProductionMaterialUsageTotals;
  window.saveProductionMaterialUsage = saveProductionMaterialUsage;
  window.closeProductionMaterialUsageEditor = closeProductionMaterialUsageEditor;
})();