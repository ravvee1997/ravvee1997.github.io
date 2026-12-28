(() => {
  let pmMaterials = [];
  let pmProducts = [];
  let pmProductColors = new Map();
  let pmRecipeVersions = [];
  let pmRecipeItems = [];

  function pmEscape(value) {
    return String(value ?? "").replace(/[&<>"']/g, ch => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    }[ch]));
  }
  function pmNumber(value, digits = 3) {
    const n = Number(value);
    return Number.isFinite(n) ? n.toLocaleString("th-TH", { maximumFractionDigits: digits }) : "—";
  }
  function pmMessage(id, message, isError = false) {
    const el = document.getElementById(id);
    if (!el) return;
    el.textContent = message || "";
    el.style.color = isError ? "#a4473f" : "";
  }
  function pmErrorMessage(error) {
    const raw = String(error?.message || error || "เกิดข้อผิดพลาด");
    if (raw.includes("material_unit_locked_after_bom_use")) return "วัตถุดิบนี้ถูกใช้ในสูตรแล้ว จึงเปลี่ยนหน่วยไม่ได้ หากต้องการใช้หน่วยใหม่ให้สร้างวัตถุดิบรายการใหม่";
    if (raw.includes("material_used_in_current_recipe")) return "วัตถุดิบนี้ยังอยู่ในสูตรที่ใช้งานอยู่ กรุณาปรับสูตรก่อนปิดใช้งาน";
    if (raw.includes("duplicate key")) return "มีชื่อวัตถุดิบและหน่วยนี้อยู่แล้ว";
    if (raw.includes("unauthorized")) return "ไม่มีสิทธิ์ดำเนินการ";
    if (raw.includes("recipe_items_required")) return "กรุณาเพิ่มวัตถุดิบอย่างน้อย 1 รายการในสูตร";
    if (raw.includes("invalid_or_inactive_recipe_material")) return "มีวัตถุดิบที่ปิดใช้งานหรือปริมาณไม่ถูกต้อง";
    return raw;
  }
  async function pmInvokeDashboard() {
    const { data, error } = await supabaseClient.functions.invoke("production-planner", { body: { action: "dashboard" } });
    if (error) throw error;
    if (!data?.success) throw new Error(data?.error || data?.message || "โหลดรายการสินค้าไม่สำเร็จ");
    return data.data || {};
  }

  async function loadInventoryQuestSummary() {
    const ids = ["admin-material-ready-count", "admin-material-pending-count", "admin-material-blocked-count", "admin-material-buy-count"];
    if (!document.getElementById(ids[0])) return;
    try {
      const { data, error } = await supabaseClient.rpc("get_inventory_quest_summary");
      if (error) throw error;
      const values = [data?.ready_orders ?? 0, data?.pending_orders ?? 0, data?.blocked_orders ?? 0, data?.buy_lines ?? 0];
      ids.forEach((id, i) => {
        const el = document.getElementById(id);
        if (el) el.textContent = Number(values[i]).toLocaleString("th-TH");
      });
      const note = document.getElementById("admin-inventory-quest-note");
      if (note) {
        note.textContent = Number(data?.blocked_orders || 0) > 0
          ? "มีงานติดวัสดุ " + data.blocked_orders + " งาน · ตรวจรายการที่ขาดก่อนเริ่ม Timer"
          : Number(data?.pending_orders || 0) > 0
            ? "มีงานรอตรวจวัสดุ " + data.pending_orders + " งาน · ภารกิจเสริม ไม่เปลี่ยนคิวผลิต"
            : "วัสดุของงานที่กำลังผลิตพร้อมแล้ว · ภารกิจเสริม ไม่เปลี่ยนคิวผลิต";
      }
    } catch (error) {
      ids.forEach(id => {
        const el = document.getElementById(id);
        if (el) el.textContent = "—";
      });
      const note = document.getElementById("admin-inventory-quest-note");
      if (note) note.textContent = "ยังโหลดข้อมูล Inventory Quest ไม่ได้ · ลองเปิดใหม่อีกครั้ง";
      console.error("Inventory Quest summary:", error);
    }
  }

  async function loadProductionMaterialsAdmin() {
    const list = document.getElementById("pm-material-list");
    if (!list) return;
    list.innerHTML = '<p class="note">กำลังโหลดวัตถุดิบ…</p>';
    try {
      const { data, error } = await supabaseClient.from("production_materials").select("*")
        .order("is_active", { ascending: false }).order("material_name", { ascending: true });
      if (error) throw error;
      pmMaterials = data || [];
      renderProductionMaterialsAdmin();
    } catch (error) {
      list.innerHTML = '<p class="note">' + pmEscape(pmErrorMessage(error)) + '</p>';
    }
  }
  function renderProductionMaterialsAdmin() {
    const list = document.getElementById("pm-material-list");
    if (!list) return;
    if (!pmMaterials.length) {
      list.innerHTML = '<div class="admin-material-card"><p>ยังไม่มีวัตถุดิบในทะเบียน · เพิ่มรายการแรกได้จากแบบฟอร์มด้านบน</p></div>';
      return;
    }
    list.innerHTML = pmMaterials.map(m =>
      '<article class="admin-material-card">' +
        '<div class="admin-material-card-header"><div><strong>' + pmEscape(m.material_name) + '</strong><div class="note">' +
        pmEscape(m.unit) + ' · ' + pmEscape(m.category || "other") + '</div></div>' +
        '<span class="status-pill ' + (m.is_active ? "status-active" : "status-inactive") + '">' + (m.is_active ? "ใช้งาน" : "ปิดใช้งาน") + '</span></div>' +
        '<div class="note">ต้นทุนต่อหน่วย: ' + (m.unit_cost == null ? "ยังไม่ระบุ" : pmNumber(m.unit_cost, 4) + " บาท") + '</div>' +
        (m.notes ? '<div class="note">' + pmEscape(m.notes) + '</div>' : '') +
        '<div class="admin-material-card-actions"><button type="button" onclick="editProductionMaterialAdmin(' + Number(m.id) + ')">แก้ไข</button>' +
        '<button type="button" class="secondary" onclick="toggleProductionMaterialAdmin(' + Number(m.id) + ',' + (m.is_active ? "false" : "true") + ')">' +
        (m.is_active ? "ปิดใช้งาน" : "เปิดใช้งาน") + '</button></div></article>'
    ).join("");
  }
  function resetProductionMaterialForm() {
    ["pm-material-id", "pm-material-name", "pm-material-unit", "pm-material-unit-cost", "pm-material-notes"].forEach(id => {
      const el = document.getElementById(id);
      if (el) el.value = "";
    });
    const category = document.getElementById("pm-material-category");
    if (category) category.value = "other";
    const active = document.getElementById("pm-material-active");
    if (active) active.checked = true;
    pmMessage("pm-material-status", "");
  }
  function editProductionMaterialAdmin(id) {
    const m = pmMaterials.find(x => Number(x.id) === Number(id));
    if (!m) return;
    document.getElementById("pm-material-id").value = m.id;
    document.getElementById("pm-material-name").value = m.material_name || "";
    document.getElementById("pm-material-unit").value = m.unit || "";
    document.getElementById("pm-material-category").value = m.category || "other";
    document.getElementById("pm-material-unit-cost").value = m.unit_cost ?? "";
    document.getElementById("pm-material-notes").value = m.notes || "";
    document.getElementById("pm-material-active").checked = !!m.is_active;
    document.getElementById("pm-material-name").scrollIntoView({ behavior: "smooth", block: "center" });
  }
  async function saveProductionMaterialAdmin() {
    const id = document.getElementById("pm-material-id")?.value;
    const material_name = document.getElementById("pm-material-name")?.value.trim();
    const unit = document.getElementById("pm-material-unit")?.value.trim();
    const category = document.getElementById("pm-material-category")?.value || "other";
    const costText = document.getElementById("pm-material-unit-cost")?.value;
    const unit_cost = costText === "" ? null : Number(costText);
    const notes = document.getElementById("pm-material-notes")?.value.trim() || null;
    const is_active = !!document.getElementById("pm-material-active")?.checked;
    if (!material_name || !unit) return pmMessage("pm-material-status", "กรุณากรอกชื่อวัตถุดิบและหน่วยนับ", true);
    if (unit_cost !== null && (!Number.isFinite(unit_cost) || unit_cost < 0)) return pmMessage("pm-material-status", "ต้นทุนต่อหน่วยไม่ถูกต้อง", true);
    pmMessage("pm-material-status", "กำลังบันทึก…");
    try {
      const { error } = await supabaseClient.rpc("save_production_material", {
        p_material_id: id ? Number(id) : null, p_material_name: material_name, p_unit: unit,
        p_category: category, p_unit_cost: unit_cost, p_notes: notes, p_is_active: is_active
      });
      if (error) throw error;
      resetProductionMaterialForm();
      pmMessage("pm-material-status", "บันทึกวัตถุดิบแล้ว");
      await loadProductionMaterialsAdmin();
    } catch (error) {
      pmMessage("pm-material-status", pmErrorMessage(error), true);
    }
  }
  async function toggleProductionMaterialAdmin(id, active) {
    const m = pmMaterials.find(x => Number(x.id) === Number(id));
    if (!m) return;
    const action = active ? "เปิดใช้งาน" : "ปิดใช้งาน";
    if (!confirm(action + 'วัตถุดิบ "' + m.material_name + '" ใช่หรือไม่?')) return;
    try {
      const { error } = await supabaseClient.rpc("save_production_material", {
        p_material_id: Number(m.id), p_material_name: m.material_name, p_unit: m.unit,
        p_category: m.category || "other", p_unit_cost: m.unit_cost == null ? null : Number(m.unit_cost),
        p_notes: m.notes || null, p_is_active: !!active
      });
      if (error) throw error;
      await loadProductionMaterialsAdmin();
    } catch (error) {
      alert(pmErrorMessage(error));
    }
  }

  function buildRecipeProductOptions(data) {
    const map = new Map();
    const sources = [...(data.production_settings || []), ...(data.production_workpieces || [])];
    for (const row of sources) {
      const slug = row.product_slug || row.slug;
      const size = row.size;
      if (!slug || !size) continue;
      const key = slug + "|" + size;
      if (!map.has(key)) map.set(key, { product_slug: slug, product_name: row.product_name || row.name || slug, size: String(size) });
    }
    return [...map.values()].sort((a,b) => a.product_name.localeCompare(b.product_name, "th") || a.size.localeCompare(b.size, "th"));
  }
  async function loadProductionMaterialRecipesAdmin() {
    const productSelect = document.getElementById("pm-recipe-product");
    if (!productSelect) return;
    pmMessage("pm-recipe-status", "กำลังโหลดสินค้าและวัตถุดิบ…");
    try {
      const results = await Promise.all([
        pmInvokeDashboard(),
        supabaseClient.from("production_materials").select("*").eq("is_active", true).order("material_name"),
        supabaseClient.from("flowers").select("slug, name_th, colors, is_active").eq("is_active", true).order("display_order")
      ]);
      const dashboard = results[0];
      if (results[1].error) throw results[1].error;
      if (results[2].error) throw results[2].error;
      pmMaterials = results[1].data || [];
      pmProductColors = new Map((results[2].data || []).map(flower => [
        flower.slug,
        Array.isArray(flower.colors) ? flower.colors.map(color => String(color).trim()).filter(Boolean) : []
      ]));
      pmProducts = buildRecipeProductOptions(dashboard);
      const productMap = new Map();
      for (const p of pmProducts) if (!productMap.has(p.product_slug)) productMap.set(p.product_slug, p.product_name);
      productSelect.innerHTML = [...productMap.entries()].map(([slug,name]) =>
        '<option value="' + pmEscape(slug) + '">' + pmEscape(name) + ' · ' + pmEscape(slug) + '</option>'
      ).join("") || '<option value="">ยังไม่พบสินค้าใน Production Settings</option>';
      onProductionRecipeProductChange();
      pmMessage("pm-recipe-status", pmMaterials.length ? "" : "กรุณาเพิ่มวัตถุดิบในเมนู Raw Materials ก่อนสร้างสูตร");
    } catch (error) {
      pmMessage("pm-recipe-status", pmErrorMessage(error), true);
    }
  }
  function onProductionRecipeProductChange() {
    const product = document.getElementById("pm-recipe-product")?.value;
    const sizeSelect = document.getElementById("pm-recipe-size");
    if (!sizeSelect) return;
    const sizes = [...new Set(pmProducts.filter(p => p.product_slug === product).map(p => p.size))];
    sizeSelect.innerHTML = sizes.map(size => '<option value="' + pmEscape(size) + '">' + pmEscape(size) + '</option>').join("")
      || '<option value="">ไม่พบขนาด</option>';
    const colorSelect = document.getElementById("pm-recipe-color");
    if (colorSelect) {
      const colors = pmProductColors.get(product) || [];
      colorSelect.innerHTML = '<option value="*">ทุกสี (สูตรกลาง)</option>' +
        colors.map(color => '<option value="' + pmEscape(color) + '">' + pmEscape(color) + '</option>').join("");
    }
    loadProductionMaterialRecipeHistory();
  }
  function addProductionRecipeItemRow(materialId = "", quantity = "") {
    const container = document.getElementById("pm-recipe-items");
    if (!container) return;
    const row = document.createElement("div");
    row.className = "admin-material-recipe-row";
    const options = pmMaterials.map(m =>
      '<option value="' + Number(m.id) + '"' + (Number(materialId) === Number(m.id) ? " selected" : "") + '>' +
      pmEscape(m.material_name) + ' · ' + pmEscape(m.unit) + '</option>'
    ).join("");
    row.innerHTML = '<select class="pm-recipe-material" aria-label="วัตถุดิบ"><option value="">เลือกวัตถุดิบ</option>' + options + '</select>' +
      '<input class="pm-recipe-quantity" type="number" min="0.001" step="0.001" value="' + (quantity === "" ? "" : Number(quantity)) +
      '" placeholder="ปริมาณ" aria-label="ปริมาณต่อชิ้น"><button type="button" class="secondary">ลบ</button>';
    row.querySelector("button").addEventListener("click", () => row.remove());
    container.appendChild(row);
  }
  function setRecipeEditor(items) {
    const container = document.getElementById("pm-recipe-items");
    if (!container) return;
    container.innerHTML = "";
    if (items?.length) items.forEach(item => addProductionRecipeItemRow(item.material_id, item.quantity_per_unit));
    else addProductionRecipeItemRow();
  }
  async function loadProductionMaterialRecipeHistory() {
    const product_slug = document.getElementById("pm-recipe-product")?.value;
    const size = document.getElementById("pm-recipe-size")?.value;
    const color = document.getElementById("pm-recipe-color")?.value.trim() || "*";
    const currentEl = document.getElementById("pm-recipe-current");
    const historyEl = document.getElementById("pm-recipe-history");
    if (!product_slug || !size || !currentEl || !historyEl) return;
    currentEl.innerHTML = '<p class="note">กำลังโหลดสูตร…</p>';
    historyEl.innerHTML = "";
    try {
      const { data: versions, error } = await supabaseClient.from("production_material_recipe_versions")
        .select("*").eq("product_slug", product_slug).eq("size", size).eq("color", color)
        .order("version_no", { ascending: false });
      if (error) throw error;
      pmRecipeVersions = versions || [];
      const ids = pmRecipeVersions.map(v => v.id);
      if (ids.length) {
        const { data: items, error: itemError } = await supabaseClient.from("production_material_recipe_items")
          .select("*").in("recipe_version_id", ids).order("id", { ascending: true });
        if (itemError) throw itemError;
        pmRecipeItems = items || [];
      } else pmRecipeItems = [];
      const current = pmRecipeVersions.find(v => v.is_current);
      currentEl.innerHTML = current
        ? '<article class="admin-material-recipe-card"><strong>สูตรปัจจุบัน · v' + current.version_no + '</strong><p class="note">' +
          pmEscape(current.change_reason) + ' · ' + new Date(current.created_at).toLocaleString("th-TH") + '</p>' +
          renderRecipeVersionItems(current.id) + '</article>'
        : '<article class="admin-material-recipe-card"><strong>ยังไม่มีสูตรสำหรับสินค้านี้</strong><p class="note">เพิ่มวัตถุดิบมาตรฐานด้านบน แล้วบันทึกเป็นเวอร์ชันแรก</p></article>';
      historyEl.innerHTML = pmRecipeVersions.length > 1
        ? '<h3>ประวัติเวอร์ชัน</h3>' + pmRecipeVersions.filter(v => !v.is_current).map(v =>
          '<article class="admin-material-recipe-card"><div class="admin-material-card-header"><strong>v' + v.version_no +
          '</strong><span class="note">' + new Date(v.created_at).toLocaleString("th-TH") + '</span></div><p class="note">' +
          pmEscape(v.change_reason) + '</p>' + renderRecipeVersionItems(v.id) +
          '<button type="button" class="secondary" onclick="loadProductionMaterialRecipeVersion(' + Number(v.id) + ')">คัดลอกสูตรนี้เพื่อสร้างเวอร์ชันใหม่</button></article>'
        ).join("") : "";
      if (current) setRecipeEditor(pmRecipeItems.filter(i => Number(i.recipe_version_id) === Number(current.id)));
      else setRecipeEditor([]);
    } catch (error) {
      currentEl.innerHTML = '<p class="note">' + pmEscape(pmErrorMessage(error)) + '</p>';
    }
  }
  function renderRecipeVersionItems(versionId) {
    const items = pmRecipeItems.filter(i => Number(i.recipe_version_id) === Number(versionId));
    return '<ul>' + items.map(i => '<li>' + pmEscape(i.material_name_snapshot) + ' · ' + pmNumber(i.quantity_per_unit) +
      ' ' + pmEscape(i.unit_snapshot) + ' / ชิ้น</li>').join("") + '</ul>';
  }
  function loadProductionMaterialRecipeVersion(versionId) {
    const version = pmRecipeVersions.find(v => Number(v.id) === Number(versionId));
    if (!version) return;
    const items = pmRecipeItems.filter(i => Number(i.recipe_version_id) === Number(versionId));
    setRecipeEditor(items);
    document.getElementById("pm-recipe-reason").value = "คัดลอกจาก v" + version.version_no + " · ปรับสูตร";
    pmMessage("pm-recipe-status", "กำลังคัดลอกสูตร v" + version.version_no + " · บันทึกแล้วจะสร้างเวอร์ชันใหม่");
    document.getElementById("pm-recipe-items").scrollIntoView({ behavior: "smooth", block: "center" });
  }
  async function saveProductionMaterialRecipeAdmin() {
    const product_slug = document.getElementById("pm-recipe-product")?.value;
    const size = document.getElementById("pm-recipe-size")?.value;
    const color = document.getElementById("pm-recipe-color")?.value.trim() || "*";
    const reason = document.getElementById("pm-recipe-reason")?.value.trim();
    const product = pmProducts.find(p => p.product_slug === product_slug && p.size === size);
    const rows = [...document.querySelectorAll("#pm-recipe-items .admin-material-recipe-row")];
    const items = rows.map(row => ({
      material_id: Number(row.querySelector(".pm-recipe-material")?.value),
      quantity_per_unit: Number(row.querySelector(".pm-recipe-quantity")?.value)
    }));
    if (!product_slug || !size || !product) return pmMessage("pm-recipe-status", "กรุณาเลือกสินค้าและขนาด", true);
    if (!reason) return pmMessage("pm-recipe-status", "กรุณาระบุเหตุผลการสร้างเวอร์ชัน", true);
    if (!items.length || items.some(i => !Number.isInteger(i.material_id) || !Number.isFinite(i.quantity_per_unit) || i.quantity_per_unit <= 0)) {
      return pmMessage("pm-recipe-status", "กรุณาเลือกวัตถุดิบและปริมาณต่อชิ้นให้ครบทุกแถว", true);
    }
    if (new Set(items.map(i => i.material_id)).size !== items.length) {
      return pmMessage("pm-recipe-status", "วัตถุดิบแต่ละรายการใส่ได้ครั้งเดียวในสูตรเดียว", true);
    }
    pmMessage("pm-recipe-status", "กำลังบันทึกเวอร์ชันสูตร…");
    try {
      const { data, error } = await supabaseClient.rpc("save_production_material_recipe", {
        p_product_slug: product_slug, p_product_name: product.product_name, p_size: size,
        p_color: color || "*", p_change_reason: reason, p_items: items
      });
      if (error) throw error;
      document.getElementById("pm-recipe-reason").value = "";
      pmMessage("pm-recipe-status", "บันทึกสูตร v" + (data?.version_no || "ใหม่") + " แล้ว · งานที่ยังไม่เริ่มจะต้องตรวจวัสดุใหม่");
      await loadProductionMaterialRecipeHistory();
      if (typeof loadInventoryQuestSummary === "function") void loadInventoryQuestSummary();
    } catch (error) {
      pmMessage("pm-recipe-status", pmErrorMessage(error), true);
    }
  }


  let pmCostAnalysisData = null;

  function pmCostMoney(value) {
    return Number(value || 0).toLocaleString("th-TH", { style: "currency", currency: "THB", maximumFractionDigits: 2 });
  }
  function renderProductionMaterialCostAnalysis(data) {
    const summary = document.getElementById("cost-analysis-summary");
    const byProduct = document.getElementById("cost-analysis-by-product");
    const byMaterial = document.getElementById("cost-analysis-by-material");
    if (summary) {
      const cards = [
        ["Standard BOM Cost", data.standard_cost],
        ["Actual Cost · รวม Rework", data.actual_cost],
        ["Production Actual", data.production_actual_cost],
        ["Rework Cost", data.rework_cost],
        ["Waste Cost", data.waste_cost],
        ["Variance · รวม Rework", data.variance_cost]
      ];
      summary.innerHTML = cards.map(([label,value]) =>
        '<div class="admin-cost-analysis-card"><small>' + pmEscape(label) +
        '</small><strong>' + pmCostMoney(value) + '</strong></div>'
      ).join("") + '<div class="admin-cost-analysis-card"><small>ชิ้นงาน / ออเดอร์</small><strong>' +
        pmNumber(data.workpiece_count,0) + ' / ' + pmNumber(data.order_count,0) +
        '</strong></div><div class="admin-cost-analysis-card"><small>รายการที่ยังไม่มีต้นทุน</small><strong>' +
        pmNumber(data.uncosted_lines,0) + '</strong></div>';
    }
    if (byProduct) {
      const rows = data.by_product || [];
      byProduct.innerHTML = rows.length ? '<table class="admin-cost-analysis-table"><thead><tr>' +
        '<th>สินค้า</th><th>ขนาด / สี</th><th>ประเภทงาน</th><th>ชิ้นงาน</th><th>Standard</th><th>Actual</th><th>Waste</th><th>Variance</th>' +
        '</tr></thead><tbody>' + rows.map(row =>
          '<tr><td>' + pmEscape(row.product_name || row.product_slug) + '</td><td>' +
          pmEscape([row.size,row.color].filter(Boolean).join(" / ")) + '</td><td>' +
          (row.work_type === "rework" ? "Rework" : "Production") + '</td><td>' +
          pmNumber(row.workpiece_count,0) + '</td><td>' + pmCostMoney(row.standard_cost) + '</td><td>' +
          pmCostMoney(row.actual_cost) + '</td><td>' + pmCostMoney(row.waste_cost) + '</td><td>' +
          pmCostMoney(row.variance_cost) + '</td></tr>'
        ).join("") + '</tbody></table>' : '<div class="admin-cost-analysis-empty">ยังไม่มีข้อมูล Actual Usage</div>';
    }
    if (byMaterial) {
      const rows = data.by_material || [];
      byMaterial.innerHTML = rows.length ? '<table class="admin-cost-analysis-table"><thead><tr>' +
        '<th>วัตถุดิบ</th><th>ประเภทงาน</th><th>ใช้จริง</th><th>ของเสีย</th><th>หน่วย</th><th>ต้นทุนจริง</th><th>ต้นทุนของเสีย</th><th>ไม่มีต้นทุน</th>' +
        '</tr></thead><tbody>' + rows.map(row =>
          '<tr><td>' + pmEscape(row.material_name) + '</td><td>' +
          (row.work_type === "rework" ? "Rework" : "Production") + '</td><td>' +
          pmNumber(row.actual_quantity) + '</td><td>' + pmNumber(row.waste_quantity) + '</td><td>' +
          pmEscape(row.unit) + '</td><td>' + pmCostMoney(row.actual_cost) + '</td><td>' +
          pmCostMoney(row.waste_cost) + '</td><td>' + pmNumber(row.uncosted_lines,0) + '</td></tr>'
        ).join("") + '</tbody></table>' : '<div class="admin-cost-analysis-empty">ยังไม่มีข้อมูล Actual Usage</div>';
    }
  }

  async function loadProductionMaterialCostAnalysis() {
    const status = document.getElementById("cost-analysis-status");
    const from = document.getElementById("cost-analysis-from")?.value || null;
    const to = document.getElementById("cost-analysis-to")?.value || null;
    if (status) status.textContent = "กำลังโหลดข้อมูลต้นทุน…";
    try {
      const { data, error } = await supabaseClient.rpc("get_production_material_usage_summary", {
        p_from_date: from, p_to_date: to
      });
      if (error) throw error;
      pmCostAnalysisData = data || {};
      renderProductionMaterialCostAnalysis(pmCostAnalysisData);
      if (status) status.textContent = "ข้อมูลจาก Actual Usage ล่าสุด · " +
        pmNumber(pmCostAnalysisData.workpiece_count,0) + " ชิ้นงาน · " +
        pmNumber(pmCostAnalysisData.order_count,0) + " ออเดอร์";
    } catch (error) {
      if (status) status.textContent = pmErrorMessage(error);
      const summary = document.getElementById("cost-analysis-summary");
      if (summary) summary.innerHTML = "";
    }
  }

  function exportProductionMaterialCostAnalysis() {
    if (!pmCostAnalysisData) return alert("กรุณาโหลดรายงานก่อน Export");
    const rows = [[
      "Record Type","Product","Size","Color","Material","Unit","Work Type",
      "Workpieces","Standard Quantity","Actual Quantity","Waste Quantity",
      "Standard Cost","Actual Cost","Waste Cost","Variance Cost","Uncosted Lines"
    ]];
    (pmCostAnalysisData.by_product || []).forEach(row => rows.push([
      "PRODUCT",row.product_name || row.product_slug,row.size,row.color,"","",row.work_type,
      row.workpiece_count,row.standard_quantity,row.actual_quantity,row.waste_quantity,
      row.standard_cost,row.actual_cost,row.waste_cost,row.variance_cost,""
    ]));
    (pmCostAnalysisData.by_material || []).forEach(row => rows.push([
      "MATERIAL","","","",row.material_name,row.unit,row.work_type,"","",row.actual_quantity,
      row.waste_quantity,"",row.actual_cost,row.waste_cost,"",row.uncosted_lines
    ]));
    const csv = "\ufeff" + rows.map(row => row.map(value =>
      '"' + String(value ?? "").replace(/"/g,'""') + '"'
    ).join(",")).join("\r\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "production-material-cost-analysis.csv";
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }

  window.loadInventoryQuestSummary = loadInventoryQuestSummary;
  window.loadProductionMaterialsAdmin = loadProductionMaterialsAdmin;
  window.loadProductionMaterialRecipesAdmin = loadProductionMaterialRecipesAdmin;
  window.saveProductionMaterialAdmin = saveProductionMaterialAdmin;
  window.resetProductionMaterialForm = resetProductionMaterialForm;
  window.editProductionMaterialAdmin = editProductionMaterialAdmin;
  window.toggleProductionMaterialAdmin = toggleProductionMaterialAdmin;
  window.onProductionRecipeProductChange = onProductionRecipeProductChange;
  window.addProductionRecipeItemRow = addProductionRecipeItemRow;
  window.loadProductionMaterialRecipeHistory = loadProductionMaterialRecipeHistory;
  window.loadProductionMaterialRecipeVersion = loadProductionMaterialRecipeVersion;
  window.loadProductionMaterialCostAnalysis = loadProductionMaterialCostAnalysis;
  window.exportProductionMaterialCostAnalysis = exportProductionMaterialCostAnalysis;
  window.saveProductionMaterialRecipeAdmin = saveProductionMaterialRecipeAdmin;
})();