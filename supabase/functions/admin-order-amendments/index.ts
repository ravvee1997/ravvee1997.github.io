import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const URL = Deno.env.get("SUPABASE_URL")!;
const ANON = Deno.env.get("SUPABASE_ANON_KEY")!;
const SERVICE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const OWNER_UID = "3ee2f38f-0070-476f-b8fc-a15d7c20816c";
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const reply = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { ...cors, "Content-Type": "application/json" } });
const clean = (v: unknown) => String(v ?? "").trim();
const num = (v: unknown) => Number.isFinite(Number(v)) ? Number(v) : 0;
const norm = (v: unknown) => clean(v).toLowerCase();
const roundMoney = (v: number) => Math.round(v);

function discountFor(subtotal: number, setting: any) {
  if (!setting?.is_enabled || subtotal <= 0) return 0;
  const value = num(setting.discount_value);
  if (value <= 0) return 0;
  const raw = setting.discount_type === "percentage"
    ? subtotal * value / 100
    : setting.discount_type === "fixed" ? value : 0;
  return roundMoney(Math.min(subtotal, Math.max(0, raw)));
}

async function priceItems(db: any, input: any, orderId: number) {
  const flowers = Array.isArray(input.flowers) ? input.flowers : [];
  const wrapping = Array.isArray(input.wrapping) ? input.wrapping : [];
  if (!flowers.length) throw new Error("ต้องมีดอกไม้อย่างน้อย 1 รายการ");
  if (flowers.length + wrapping.length > 100) throw new Error("จำนวนรายการสินค้าเกินกำหนด");

  const result: any[] = [];
  for (const item of flowers) {
    const slug = clean(item.product_slug), size = clean(item.size), color = clean(item.color);
    const qty = Number(item.quantity);
    if (!slug || !size || !color || !Number.isInteger(qty) || qty < 1 || qty > 1000) throw new Error("ข้อมูลดอกไม้ไม่ถูกต้อง");
    const { data: f, error } = await db.from("flowers").select("*").eq("slug", slug).eq("is_active", true).maybeSingle();
    if (error || !f) throw new Error("ไม่พบสินค้าดอกไม้ที่เลือก");
    const sizes = Array.isArray(f.sizes) ? f.sizes : [];
    const selected = sizes.find((s: any) => clean(s.name) === size);
    if (!selected || !(Array.isArray(f.colors) ? f.colors : []).includes(color)) throw new Error("ขนาดหรือสีดอกไม้ไม่ถูกต้อง");
    const price = num(selected.price);
    if (price < 0) throw new Error("ราคาดอกไม้ไม่ถูกต้อง");
    const { data: oldImage } = await db.from("order_items").select("image_url").eq("order_id", orderId).eq("item_type", "flower").eq("product_slug", slug).eq("color", color).limit(1);
    result.push({
      item_type: "flower", product_name: clean(f.name_th) || clean(f.name_en), product_slug: slug,
      image_url: oldImage?.[0]?.image_url || null, size, color, quantity: qty, unit: "ชิ้น",
      unit_price: price, line_total: price * qty,
      item_details: { measurement_type: selected.measurement_type || "", value: selected.value || "", measurement_unit: selected.unit || "" },
    });
  }
  for (const item of wrapping) {
    const slug = clean(item.product_slug), color = clean(item.color), qty = Number(item.quantity);
    if (!slug || !Number.isInteger(qty) || qty < 1 || qty > 1000) throw new Error("ข้อมูลวัสดุห่อไม่ถูกต้อง");
    const { data: m, error } = await db.from("wrapping_materials").select("*").eq("slug", slug).maybeSingle();
    if (error || !m) throw new Error("ไม่พบวัสดุห่อที่เลือก");
    const colors = Array.isArray(m.colors) ? m.colors : [];
    if (colors.length && !colors.includes(color)) throw new Error("สีวัสดุห่อไม่ถูกต้อง");
    const price = num(m.price);
    if (price < 0) throw new Error("ราคาวัสดุห่อไม่ถูกต้อง");
    result.push({
      item_type: "wrapping", product_name: clean(m.name), product_slug: slug,
      image_url: m.image_url || null, size: "", color, quantity: qty,
      unit: clean(item.unit) || "ชิ้น", unit_price: price, line_total: price * qty,
      item_details: { material_id: m.id, description: m.description || "" },
    });
  }
  return result;
}

async function shipping(db: any, order: any, provider: string, flowerCount: number) {
  const p = norm(provider);
  if (p !== "flash" && p !== "ems") throw new Error("บริษัทขนส่งไม่ถูกต้อง");
  const box = flowerCount <= 3 ? "S" : flowerCount <= 6 ? "M" : flowerCount <= 10 ? "L" : "XL";
  const { data: setting, error } = await db.from("shipping_settings").select("*").eq("provider", p).maybeSingle();
  if (error || !setting?.is_enabled) throw new Error("บริษัทขนส่งนี้ยังไม่เปิดให้บริการ");
  const rate = setting["rate_" + box.toLowerCase()];
  if (rate === null || rate === undefined || num(rate) < 0) throw new Error("ยังไม่ได้กำหนดค่าจัดส่ง");
  let surcharge = 0;
  if (p === "flash") {
    const { data: rules, error: areaError } = await db.from("shipping_area_rules").select("*").eq("postcode", clean(order.postcode));
    if (areaError) throw new Error("ตรวจสอบพื้นที่จัดส่งไม่สำเร็จ");
    const matches = (rules || []).filter((r: any) =>
      (norm(r.subdistrict) === norm(order.subdistrict) || norm(r.subdistrict_en) === norm(order.subdistrict)) &&
      (norm(r.district) === norm(order.district) || norm(r.district_en) === norm(order.district)) &&
      (norm(r.province) === norm(order.province) || norm(r.province_en) === norm(order.province))
    );
    if (matches.length !== 1) throw new Error("ไม่สามารถตรวจสอบพื้นที่จัดส่งได้ กรุณาตรวจสอบที่อยู่อีกครั้ง");
    const area = matches[0];
    if (area.area_type === "remote") surcharge += 50;
    if (area.area_type === "tourist") {
      const kg = (flowerCount * 100 + 200) / 1000;
      surcharge += kg <= 7 ? 30 : kg <= 20 ? 100 : 200;
    }
    if (area.is_island === true) surcharge += 30;
  }
  return { provider: p, box_size: box, shipping_fee: num(rate), shipping_surcharge: surcharge };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return reply({ success: false, error: "method_not_allowed" }, 405);
  try {
    const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "").trim();
    if (!token) return reply({ success: false, error: "unauthorized" }, 401);
    const auth = createClient(URL, ANON, { auth: { persistSession: false, autoRefreshToken: false } });
    const { data: authData, error: authError } = await auth.auth.getUser(token);
    if (authError || authData.user?.id !== OWNER_UID) return reply({ success: false, error: "owner_only" }, 403);
    const db = createClient(URL, SERVICE, { auth: { persistSession: false, autoRefreshToken: false } });
    const body = await req.json();
    const action = clean(body.action);
    const orderId = Number(body.order_id);
    if (!Number.isSafeInteger(orderId) || orderId <= 0) return reply({ success: false, error: "invalid_order_id" }, 400);

    if (action === "approve") {
      const amendmentId = Number(body.amendment_id);
      if (!Number.isSafeInteger(amendmentId) || amendmentId <= 0) {
        return reply({ success: false, error: "invalid_amendment_id" }, 400);
      }
      const { data, error } = await db.rpc("approve_order_amendment", {
        p_amendment_id: amendmentId,
        p_owner_id: OWNER_UID,
      });
      if (error) {
        console.error("APPROVE ORDER AMENDMENT ERROR", error);
        return reply({ success: false, error: error.message || "amendment_approval_failed" }, 409);
      }
      return reply({ success: true, result: data, message: data?.message || "อนุมัติคำขอแก้ไขแล้ว" });
    }

    if (action === "list") {
      const { data, error } = await db.from("order_amendments").select("*").eq("order_id", orderId).order("requested_at", { ascending: false });
      if (error) throw error;
      return reply({ success: true, amendments: data || [] });
    }

    const { data: order, error: orderError } = await db.from("orders").select("*").eq("id", orderId).maybeSingle();
    if (orderError || !order) return reply({ success: false, error: "order_not_found" }, 404);
    if (["shipped", "delivered", "canceled"].includes(order.status)) return reply({ success: false, error: "order_not_amendable", status: order.status }, 409);
    const { data: beforeItems, error: itemError } = await db.from("order_items").select("*").eq("order_id", orderId).order("id", { ascending: true });
    if (itemError) throw itemError;

    // This legacy amendment flow can safely update only flower/wrapping rows.
    // Never let it recalculate totals while silently omitting a newer catalog item.
    const supportedAmendmentTypes = new Set(["flower", "wrapping"]);
    const unsupportedItems = (beforeItems || []).filter((item: any) =>
      !supportedAmendmentTypes.has(String(item.item_type || ""))
    );
    if (unsupportedItems.length) {
      const unsupportedTypes = [...new Set(unsupportedItems.map((item: any) => String(item.item_type || "unknown")))];
      return reply({
        success: false,
        error: "unsupported_order_item_types_for_amendment",
        unsupported_item_types: unsupportedTypes,
        message: "คำสั่งซื้อนี้มีสินค้าเซ็ตหรือสินค้ารูปแบบใหม่ที่ยังไม่รองรับการแก้ไขรายการ เพื่อป้องกันยอดเงินและงานผลิตคลาดเคลื่อน กรุณาคงรายการเดิมไว้ก่อน"
      }, 409);
    }

    const input = body.items || {};
    const proposedItems = await priceItems(db, input, orderId);
    const flowers = proposedItems.filter((x: any) => x.item_type === "flower");
    const wraps = proposedItems.filter((x: any) => x.item_type === "wrapping");
    const flowerSubtotal = flowers.reduce((s: number, x: any) => s + x.line_total, 0);
    const wrappingSubtotal = wraps.reduce((s: number, x: any) => s + x.line_total, 0);
    const productSubtotal = flowerSubtotal + wrappingSubtotal;
    const { data: discount, error: discountError } = await db.from("discount_settings").select("*").eq("id", 1).maybeSingle();
    if (discountError) throw discountError;
    const discountAmount = discountFor(productSubtotal, discount);
    const ship = await shipping(db, order, clean(body.shipping_provider || order.shipping_provider), flowers.reduce((s: number, x: any) => s + x.quantity, 0));
    const grandTotal = productSubtotal - discountAmount + ship.shipping_fee + ship.shipping_surcharge;
    const proposedOrder = {
      shipping_provider: ship.provider, box_size: ship.box_size,
      shipping_fee: ship.shipping_fee, shipping_surcharge: ship.shipping_surcharge,
      flower_subtotal: flowerSubtotal, wrapping_subtotal: wrappingSubtotal,
      discount_type: discount?.is_enabled ? discount.discount_type : null,
      discount_value: discount?.is_enabled ? num(discount.discount_value) : 0,
      discount_amount: discountAmount, product_subtotal: productSubtotal, grand_total: grandTotal,
    };
    const delta = Number((grandTotal - num(order.grand_total)).toFixed(2));

    const { data: productionOrder } = await db.from("production_orders").select("id,production_status,planned_minutes,buffer_minutes,due_date").eq("order_id", orderId).maybeSingle();
    let productionImpact: any = { exists: !!productionOrder, production_status: productionOrder?.production_status || null, tasks: [], schedule: [], active_sessions: [], completed_minutes: 0 };
    if (productionOrder) {
      const [{ data: tasks, error: taskError }, { data: schedule, error: scheduleError }, { data: sessions, error: sessionError }] = await Promise.all([
        db.from("production_tasks").select("id,order_item_id,product_name,product_slug,size,quantity,stage_name,stage_order,estimated_minutes,actual_minutes,task_status").eq("production_order_id", productionOrder.id).order("id"),
        db.from("production_schedule_entries").select("id,production_task_id,work_date,entry_type,planned_minutes,entry_status,is_locked").eq("production_order_id", productionOrder.id).order("work_date"),
        db.from("production_work_sessions").select("id,production_task_id,work_type,started_at,ended_at,duration_seconds").eq("production_order_id", productionOrder.id).order("started_at"),
      ]);
      if (taskError || scheduleError || sessionError) throw new Error("โหลดผลกระทบต่องานผลิตไม่สำเร็จ");
      productionImpact.tasks = tasks || [];
      productionImpact.schedule = schedule || [];
      productionImpact.active_sessions = (sessions || []).filter((s: any) => !s.ended_at);
      productionImpact.completed_minutes = Math.round((sessions || []).reduce((sum: number, s: any) => sum + num(s.duration_seconds), 0) / 60);
      productionImpact.completed_tasks = (tasks || []).filter((t: any) => t.task_status === "completed").length;
      productionImpact.pending_tasks = (tasks || []).filter((t: any) => t.task_status === "pending").length;
      productionImpact.in_progress_tasks = (tasks || []).filter((t: any) => t.task_status === "in_progress").length;
      productionImpact.locked_schedule_entries = (schedule || []).filter((s: any) => s.is_locked || s.entry_status === "in_progress" || s.entry_status === "completed").length;
    }

    if (action === "preview") {
      return reply({ success: true, before: { order, items: beforeItems || [] }, proposed: { order: proposedOrder, items: proposedItems }, before_total: num(order.grand_total), proposed_total: grandTotal, total_delta: delta, production_impact: productionImpact });
    }
    if (action !== "request") return reply({ success: false, error: "unknown_action" }, 400);
    if (!clean(body.reason)) return reply({ success: false, error: "reason_required" }, 400);
    if (productionImpact.active_sessions.length) return reply({ success: false, error: "active_timer_must_be_stopped_first", production_impact: productionImpact }, 409);
    const { data: pending, error: pendingError } = await db.from("order_amendments").select("id").eq("order_id", orderId).eq("status", "pending").limit(1);
    if (pendingError) throw pendingError;
    if (pending?.length) return reply({ success: false, error: "pending_amendment_exists", amendment_id: pending[0].id }, 409);
    const { data: amendment, error: insertError } = await db.from("order_amendments").insert({
      order_id: orderId, amendment_kind: "order_change", status: "pending",
      reason: clean(body.reason).slice(0, 1000),
      before_order: order, before_items: beforeItems || [],
      proposed_order: proposedOrder, proposed_items: proposedItems,
      before_total: num(order.grand_total), proposed_total: grandTotal, total_delta: delta,
      requested_by: OWNER_UID,
    }).select("*").single();
    if (insertError) throw insertError;
    return reply({ success: true, amendment, production_impact: productionImpact, message: "บันทึกคำขอแก้ไขแล้ว ยังไม่มีการเปลี่ยนแปลงออเดอร์จริง" });
  } catch (error) {
    console.error("ADMIN ORDER AMENDMENTS ERROR", error);
    return reply({ success: false, error: error instanceof Error ? error.message : "internal_error" }, 400);
  }
});