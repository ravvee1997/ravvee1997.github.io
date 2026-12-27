(() => {
  function mrEscape(value) {
    return String(value ?? "").replace(/[&<>"']/g, ch => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    }[ch]));
  }
  function mrNumber(value) {
    const n = Number(value);
    return Number.isFinite(n) ? n.toLocaleString("th-TH", { maximumFractionDigits: 3 }) : "—";
  }
  function mrToday() {
    return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Bangkok" }).format(new Date());
  }
  function mrOrderLabel(order) {
    if (order.production_kind === "stock") return "งานสต็อก · Batch #" + (order.stock_batch_id || order.id);
    return "ออเดอร์ #" + (order.order_id || order.id);
  }
  function mrRiskLabel(order) {
    const entries = (productionPlannerData?.production_schedule_entries || []).filter(e =>
      Number(e.production_order_id) === Number(order.id) &&
      e.entry_type === "production" && !["completed","canceled"].includes(e.entry_status)
    ).sort((a,b) => String(a.work_date).localeCompare(String(b.work_date)));
    if (!entries.length) return "ยังไม่มีวันเริ่มงานในตาราง";
    const first = String(entries[0].work_date || "").slice(0,10);
    if (first && first <= mrToday()) return "เสี่ยงคิว · วันเริ่มงานตามแผนมาถึงแล้ว";
    return "วันเริ่มงานตามแผน · " + first;
  }
  function mrStatus(status) {
    if (status === "ready") return { label: "พร้อมวัสดุ", cls: "ready" };
    if (status === "blocked") return { label: "ติดวัสดุ", cls: "blocked" };
    return { label: "รอตรวจวัสดุ", cls: "pending" };
  }
  async function loadProductionMaterialReadinessData() {
    try {
      const [checksResult, itemsResult] = await Promise.all([
        supabaseClient.from("production_material_readiness_checks").select("*").order("updated_at", { ascending: false }).limit(1000),
        supabaseClient.from("production_material_readiness_items").select("*").order("id", { ascending: true }).limit(5000)
      ]);
      if (checksResult.error) throw checksResult.error;
      if (itemsResult.error) throw itemsResult.error;
      productionMaterialReadinessChecks = checksResult.data || [];
      productionMaterialReadinessItems = itemsResult.data || [];
      renderProductionMaterialReadiness();
    } catch (error) {
      console.error("Material Readiness load:", error);
      const ordersBox = document.getElementById("pp-material-readiness-orders");
      if (ordersBox) ordersBox.innerHTML = '<div class="pp-material-empty">โหลดข้อมูลตรวจวัสดุไม่สำเร็จ · รีเฟรชหน้าเพื่อลองอีกครั้ง</div>';
      const buyBox = document.getElementById("pp-material-buy-list");
      if (buyBox) buyBox.innerHTML = '<div class="pp-material-empty">ยังโหลดรายการซื้อไม่ได้</div>';
    }
  }
  function renderProductionMaterialReadiness() {
    const ordersBox = document.getElementById("pp-material-readiness-orders");
    const buyBox = document.getElementById("pp-material-buy-list");
    if (!ordersBox || !buyBox) return;
    const allOrders = productionPlannerData?.production_orders || [];
    const checks = productionMaterialReadinessChecks || [];
    const items = productionMaterialReadinessItems || [];
    const checkByOrder = new Map(checks.map(c => [String(c.production_order_id), c]));
    const activeOrders = allOrders.filter(o =>
      ["planned","in_progress"].includes(o.production_status) &&
      (o.material_readiness_status !== "ready" || checkByOrder.has(String(o.id)))
    );
    const counts = { ready: 0, pending: 0, blocked: 0 };
    for (const order of activeOrders) {
      const check = checkByOrder.get(String(order.id));
      const status = check?.status || order.material_readiness_status || "pending";
      counts[status] = (counts[status] || 0) + 1;
    }
    const setCount = (id, value) => {
      const el = document.getElementById(id);
      if (el) el.textContent = String(value);
    };
    setCount("pp-material-ready-count", counts.ready || 0);
    setCount("pp-material-pending-count", counts.pending || 0);
    setCount("pp-material-blocked-count", counts.blocked || 0);

    if (!activeOrders.length) {
      ordersBox.innerHTML = '<div class="pp-material-empty">ไม่มีงานที่ต้องตรวจวัสดุในขณะนี้</div>';
    } else {
      ordersBox.innerHTML = activeOrders.map(order => {
        const check = checkByOrder.get(String(order.id));
        const status = mrStatus(check?.status || order.material_readiness_status || "pending");
        const orderItems = check ? items.filter(i => Number(i.readiness_check_id) === Number(check.id)) : [];
        const blockers = check?.blockers || [];
        const shortage = orderItems.some(i => Number(i.shortage_quantity) > 0);
        const risk = (status.cls === "blocked" || status.cls === "pending") ? mrRiskLabel(order) : "ยืนยันความพร้อมแล้ว";
        const itemRows = orderItems.map(item =>
          '<div class="pp-material-item-row" data-material-item-id="' + Number(item.id) + '" data-required="' + Number(item.required_quantity) + '">' +
            '<div class="pp-material-item-name"><strong>' + mrEscape(item.material_name_snapshot) + '</strong><small>ต้องใช้ ' +
              mrNumber(item.required_quantity) + ' ' + mrEscape(item.unit_snapshot) + '</small></div>' +
            '<label>มีอยู่<input type="number" min="0" step="0.001" class="pp-material-available" data-original-available="' + Number(item.available_quantity) + '" value="' + Number(item.available_quantity) + '" oninput="updateMaterialReadinessShortage(this)"></label>' +
            '<div class="pp-material-shortage">ขาด <strong>' + mrNumber(item.shortage_quantity) + '</strong> ' + mrEscape(item.unit_snapshot) + '</div>' +
            '<label>สถานะซื้อ<select class="pp-material-purchase" data-original-purchase="' + mrEscape(item.purchase_status) + '" onchange="updateMaterialReadinessShortage(this)">' +
              '<option value="to_buy"' + (item.purchase_status === "to_buy" ? " selected" : "") + '>ต้องซื้อ</option>' +
              '<option value="ordered"' + (item.purchase_status === "ordered" ? " selected" : "") + '>สั่งแล้ว</option>' +
              '<option value="received"' + (item.purchase_status === "received" ? " selected" : "") + '>ได้รับแล้ว</option>' +
            '</select></label>' +
            '<label class="pp-material-note">หมายเหตุ<input type="text" class="pp-material-notes" value="' + mrEscape(item.notes || "") + '" placeholder="หมายเหตุ (ถ้ามี)"></label>' +
          '</div>'
        ).join("");
        const blockerHtml = blockers.length
          ? '<ul class="pp-material-blockers">' + blockers.map(b => '<li>' + mrEscape(b) + '</li>').join("") + '</ul>'
          : "";
        const checkHtml = check
          ? '<div class="pp-material-check-body">' + blockerHtml +
            (itemRows ? '<div class="pp-material-items">' + itemRows + '</div>' : '<p class="pp-material-empty">ยังไม่มีรายการวัสดุ · ตรวจสอบ BOM ของสินค้านี้ก่อน</p>') +
            '<div class="pp-material-actions">' +
              '<button type="button" class="secondary" onclick="refreshProductionMaterialReadiness(' + Number(order.id) + ')">ตรวจวัสดุใหม่</button>' +
              (status.cls !== "ready" ? '<button type="button" class="secondary" onclick="previewProductionSchedule(' + Number(order.id) + ')">ประเมินผลกระทบ Ship-by</button>' : '') +
              (itemRows ? '<button type="button" onclick="saveProductionMaterialReadiness(' + Number(check.id) + ')">บันทึกจำนวนที่มี</button>' : '') +
              '<button type="button" class="pp-material-confirm" data-server-disabled="' + (check.status !== "pending" || blockers.length || shortage ? "true" : "false") + '" ' + (check.status !== "pending" || blockers.length || shortage ? "disabled" : "") +
                ' onclick="confirmProductionMaterialReadiness(' + Number(check.id) + ')">ยืนยันพร้อมผลิต</button>' +
            '</div></div>'
          : '<div class="pp-material-check-body"><p class="pp-material-empty">ยังไม่ได้ตรวจวัสดุ · กดตรวจเพื่อคำนวณจาก BOM ปัจจุบัน</p>' +
            '<div class="pp-material-actions"><button type="button" onclick="refreshProductionMaterialReadiness(' + Number(order.id) + ')">เริ่มตรวจวัสดุ</button>' +
            '<button type="button" class="secondary" onclick="previewProductionSchedule(' + Number(order.id) + ')">ประเมินผลกระทบ Ship-by</button></div></div>';
        return '<article class="pp-material-order-card" data-check-id="' + (check ? Number(check.id) : "") + '">' +
          '<header><div><strong>' + mrEscape(mrOrderLabel(order)) + '</strong><small>Production Order #' + Number(order.id) + '</small></div>' +
          '<span class="pp-material-badge ' + status.cls + '">' + status.label + '</span></header>' +
          '<p class="pp-material-risk ' + ((status.cls !== "ready" && risk.includes("เสี่ยง")) ? "risk" : "") + '">' + mrEscape(risk) + '</p>' +
          checkHtml + '</article>';
      }).join("");
    }

    const orderLabels = new Map(activeOrders.map(o => [String(o.id), mrOrderLabel(o)]));
    const grouped = new Map();
    for (const item of items) {
      if (Number(item.shortage_quantity) <= 0 || !["to_buy","ordered"].includes(item.purchase_status)) continue;
      const check = checks.find(c => Number(c.id) === Number(item.readiness_check_id));
      if (!check || !orderLabels.has(String(check.production_order_id))) continue;
      const key = String(item.material_id);
      if (!grouped.has(key)) grouped.set(key, {
        name: item.material_name_snapshot, unit: item.unit_snapshot, shortage: 0, orders: new Set()
      });
      const g = grouped.get(key);
      g.shortage += Number(item.shortage_quantity);
      g.orders.add(orderLabels.get(String(check.production_order_id)));
    }
    const buyRows = [...grouped.values()].sort((a,b) => a.name.localeCompare(b.name, "th"));
    buyBox.innerHTML = buyRows.length
      ? buyRows.map(g => '<article class="pp-material-buy-row"><div><strong>' + mrEscape(g.name) + '</strong><small>' +
          mrEscape([...g.orders].join(" · ")) + '</small></div><strong>ขาด ' + mrNumber(g.shortage) + ' ' + mrEscape(g.unit) + '</strong></article>'
        ).join("")
      : '<div class="pp-material-empty">ยังไม่มีรายการวัตถุดิบที่ต้องซื้อ</div>';
  }

  async function refreshProductionMaterialReadiness(orderId) {
    const status = document.getElementById("production-planner-status");
    if (status) status.textContent = "กำลังตรวจวัสดุ…";
    try {
      const { data, error } = await supabaseClient.rpc("refresh_production_material_readiness", {
        p_production_order_id: Number(orderId)
      });
      if (error) throw error;
      if (data?.legacy_started) alert(data.message || "งานเริ่มผลิตแล้ว ไม่ต้องตรวจย้อนหลัง");
      await loadProductionMaterialReadinessData();
      if (status) status.textContent = data?.legacy_started ? data.message : "ตรวจวัสดุแล้ว";
    } catch (error) {
      alert(String(error?.message || error));
      if (status) status.textContent = "ตรวจวัสดุไม่สำเร็จ";
    }
  }
  function updateMaterialReadinessShortage(input) {
    const row = input?.closest(".pp-material-item-row");
    if (!row) return;
    const card = row.closest(".pp-material-order-card");
    const required = Number(row.dataset.required || 0);
    const availableInput = row.querySelector(".pp-material-available");
    const available = Math.max(0, Number(availableInput?.value || 0));
    const shortage = Math.max(required - available, 0);
    const value = row.querySelector(".pp-material-shortage strong");
    if (value) value.textContent = mrNumber(shortage);
    const confirmButton = card?.querySelector(".pp-material-confirm");
    if (confirmButton) {
      const rows = [...card.querySelectorAll(".pp-material-item-row")];
      const dirty = rows.some(r => {
        const a = r.querySelector(".pp-material-available");
        const p = r.querySelector(".pp-material-purchase");
        return a?.value !== a?.dataset.originalAvailable || p?.value !== p?.dataset.originalPurchase;
      });
      const hasShortage = rows.some(r => {
        const a = Math.max(0, Number(r.querySelector(".pp-material-available")?.value || 0));
        return Math.max(Number(r.dataset.required || 0) - a, 0) > 0;
      });
      confirmButton.disabled = confirmButton.dataset.serverDisabled === "true" || dirty || hasShortage;
    }
  }
  async function saveProductionMaterialReadiness(checkId) {
    const card = document.querySelector('.pp-material-order-card[data-check-id="' + Number(checkId) + '"]');
    if (!card) return;
    const targetRows = [...card.querySelectorAll(".pp-material-item-row")];
    const items = targetRows.map(row => ({
      id: Number(row.dataset.materialItemId),
      available_quantity: Number(row.querySelector(".pp-material-available")?.value || 0),
      purchase_status: row.querySelector(".pp-material-purchase")?.value || "to_buy",
      notes: row.querySelector(".pp-material-notes")?.value || null
    }));
    if (!items.length) return;
    try {
      const { error } = await supabaseClient.rpc("save_production_material_readiness_items", {
        p_check_id: Number(checkId), p_items: items
      });
      if (error) throw error;
      await loadProductionMaterialReadinessData();
      if (typeof loadInventoryQuestSummary === "function") void loadInventoryQuestSummary();
    } catch (error) {
      alert(String(error?.message || error));
    }
  }
  async function confirmProductionMaterialReadiness(checkId) {
    if (!confirm("ยืนยันว่ามีวัสดุครบตามสูตร และปลดล็อกการเริ่ม Timer ใช่หรือไม่?")) return;
    try {
      const { error } = await supabaseClient.rpc("confirm_production_material_readiness", { p_check_id: Number(checkId) });
      if (error) throw error;
      await loadProductionMaterialReadinessData();
      if (typeof loadInventoryQuestSummary === "function") void loadInventoryQuestSummary();
      alert("ยืนยันความพร้อมวัสดุแล้ว · เริ่ม Timer ได้");
    } catch (error) {
      alert(String(error?.message || error));
    }
  }

  window.loadProductionMaterialReadinessData = loadProductionMaterialReadinessData;
  window.renderProductionMaterialReadiness = renderProductionMaterialReadiness;
  window.refreshProductionMaterialReadiness = refreshProductionMaterialReadiness;
  window.saveProductionMaterialReadiness = saveProductionMaterialReadiness;
  window.confirmProductionMaterialReadiness = confirmProductionMaterialReadiness;
  window.updateMaterialReadinessShortage = updateMaterialReadinessShortage;
})();