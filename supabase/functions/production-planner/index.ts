// Supabase Edge Function: production-planner
// Secure owner-only bridge for Production Planner UI.
// Required secrets: SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SUPABASE_ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY")!;
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const OWNER_UID = "3ee2f38f-0070-476f-b8fc-a15d7c20816c";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function bangkokDate(offsetDays = 0) {
  const now = new Date(Date.now() + offsetDays * 86400000);
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Bangkok",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

async function validateScheduleEntryStart(admin: any, scheduleEntryId: number) {
  const { data: entry, error: entryError } = await admin
    .from("production_schedule_entries")
    .select("id,production_order_id,production_task_id,work_date,entry_type,entry_status")
    .eq("id", scheduleEntryId)
    .maybeSingle();
  if (entryError) return { ok: false, status: 400, error: entryError.message };
  if (!entry) return { ok: false, status: 404, error: "schedule_entry_not_found" };

  if (entry.work_date !== bangkokDate()) {
    return { ok: false, status: 409, error: "work_date_not_today" };
  }

  const { data: calendar, error: calendarError } = await admin
    .from("production_calendar_days")
    .select("work_date,is_working_day,lock_status,lock_reason")
    .eq("work_date", entry.work_date)
    .maybeSingle();
  if (calendarError) return { ok: false, status: 400, error: calendarError.message };
  if (!calendar) return { ok: false, status: 409, error: "calendar_day_not_found" };
  if (calendar.is_working_day !== true) {
    return { ok: false, status: 409, error: "calendar_day_not_working" };
  }

  const mayWorkOnLockedDay =
    calendar.lock_status === "locked" && calendar.lock_reason === "capacity_full";
  if (calendar.lock_status !== "unlocked" && !mayWorkOnLockedDay) {
    return { ok: false, status: 409, error: "calendar_day_locked" };
  }

  if (entry.production_task_id) {
    const { data: task, error: taskError } = await admin
      .from("production_tasks")
      .select("id,workpiece_id")
      .eq("id", entry.production_task_id)
      .maybeSingle();
    if (taskError) return { ok: false, status: 400, error: taskError.message };

    if (task?.workpiece_id) {
      const { data: workpiece, error: workpieceError } = await admin
        .from("production_workpieces")
        .select("id,source_kind")
        .eq("id", task.workpiece_id)
        .maybeSingle();
      if (workpieceError) return { ok: false, status: 400, error: workpieceError.message };

      if (workpiece?.source_kind === "ready_made_bouquet") {
        const { data: links, error: linksError } = await admin
          .from("ready_made_bouquet_workpiece_components")
          .select("component_workpiece_id")
          .eq("bouquet_workpiece_id", workpiece.id);
        if (linksError) return { ok: false, status: 400, error: linksError.message };

        const componentIds = (links || []).map((row: any) => Number(row.component_workpiece_id));
        if (!componentIds.length) {
          return { ok: false, status: 409, error: "bouquet_components_not_ready" };
        }

        const { data: components, error: componentsError } = await admin
          .from("production_workpieces")
          .select("id,workpiece_status,qc_status")
          .in("id", componentIds);
        if (componentsError) return { ok: false, status: 400, error: componentsError.message };

        const allComponentsPassed = (components || []).length === componentIds.length &&
          (components || []).every((piece: any) =>
            piece.workpiece_status === "completed" && piece.qc_status === "passed"
          );

        if (!allComponentsPassed) {
          return { ok: false, status: 409, error: "bouquet_components_not_ready" };
        }
      }

      if (workpiece?.source_kind === "product_set") {
        const { data: links, error: linksError } = await admin
          .from("product_set_workpiece_components")
          .select("component_workpiece_id")
          .eq("product_set_workpiece_id", workpiece.id);
        if (linksError) return { ok: false, status: 400, error: linksError.message };
        const componentIds = (links || []).map((row: any) => Number(row.component_workpiece_id));
        if (!componentIds.length) {
          return { ok: false, status: 409, error: "product_set_components_not_ready" };
        }
        const { data: components, error: componentsError } = await admin
          .from("production_workpieces")
          .select("id,workpiece_status,qc_status")
          .in("id", componentIds);
        if (componentsError) return { ok: false, status: 400, error: componentsError.message };
        const allComponentsPassed = (components || []).length === componentIds.length &&
          (components || []).every((piece: any) =>
            piece.workpiece_status === "completed" && piece.qc_status === "passed"
          );
        if (!allComponentsPassed) {
          return { ok: false, status: 409, error: "product_set_components_not_ready" };
        }
      }
    }
  }

  return { ok: true, entry };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ success: false, error: "method_not_allowed" }, 405);

  try {
    const authHeader = req.headers.get("Authorization") || "";
    const token = authHeader.replace(/^Bearer\s+/i, "").trim();
    if (!token) return json({ success: false, error: "unauthorized" }, 401);

    // Verify the caller's JWT using the public key, then enforce the single owner account.
    const authClient = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: authData, error: authError } = await authClient.auth.getUser(token);
    if (authError || !authData.user || authData.user.id !== OWNER_UID) {
      return json({ success: false, error: "owner_only" }, 403);
    }

    const admin = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const body = await req.json().catch(() => ({}));
    const action = String(body?.action || "");

    if (action === "dashboard_counts") {
      const queries = await Promise.all([
        admin.from("production_tasks").select("id", { count: "exact", head: true }).in("task_status", ["pending", "in_progress"]),
        admin.from("production_work_sessions").select("id", { count: "exact", head: true }).is("ended_at", null),
        admin.from("production_workpieces").select("id", { count: "exact", head: true }).eq("workpiece_status", "completed").eq("qc_status", "not_checked"),
        admin.from("production_material_readiness_checks").select("id", { count: "exact", head: true }).eq("status", "pending"),
        admin.from("production_material_readiness_checks").select("id", { count: "exact", head: true }).eq("status", "blocked"),
        admin.from("production_stock_batches").select("id", { count: "exact", head: true }).in("status", ["pending", "planned", "in_progress"]),
        admin.from("production_alerts").select("id", { count: "exact", head: true }).eq("status", "open"),
        admin.from("production_rework_cases").select("id", { count: "exact", head: true }).in("status", ["planned", "in_progress", "awaiting_recheck", "failed_recheck"]),
        admin.from("production_workpieces").select("id", { count: "exact", head: true }).eq("stock_decision_status", "pending_owner_decision"),
        admin.from("production_schedule_changes").select("id", { count: "exact", head: true }).eq("request_status", "pending").eq("change_type", "due_date_change"),
      ]);
      const failed = queries.find((result: any) => result.error);
      if (failed?.error) return json({ success: false, error: failed.error.message }, 400);
      const value = (index: number) => Number(queries[index].count || 0);
      return json({
        success: true,
        data: {
          active_tasks: value(0),
          active_timers: value(1),
          pending_quality_checks: value(2),
          material_checks_pending: value(3),
          material_checks_blocked: value(4),
          stock_batches_active: value(5),
          open_production_alerts: value(6),
          open_rework_cases: value(7),
          pending_stock_decisions: value(8),
          pending_schedule_changes: value(9),
        },
      });
    }

    if (action === "set_workpiece_stock_decision") {
      const workpieceId = Number(body?.workpiece_id);
      const decision = String(body?.decision || "");
      const note = String(body?.note || "").trim();
      if (!Number.isSafeInteger(workpieceId) || workpieceId <= 0 || !["retain","discard"].includes(decision)) {
        return json({ success: false, error: "invalid_workpiece_stock_decision" }, 400);
      }
      const { data, error } = await admin.rpc("decide_production_workpiece_stock", {
        p_workpiece_id: workpieceId,
        p_decision: decision,
        p_note: note || null,
      });
      if (error) return json({ success: false, error: error.message }, 400);
      return json({ success: true, data });
    }

    if (action === "list_replacement_plans") {
      const { data, error } = await admin
        .from("production_replacement_plans")
        .select("*")
        .in("status", ["pending_review", "partially_applied"])
        .order("created_at", { ascending: false })
        .limit(100);
      if (error) return json({ success: false, error: error.message }, 400);
      return json({ success: true, data: data || [] });
    }

    if (action === "approve_customer_replan") {
      const planId = Number(body?.plan_id);
      if (!Number.isSafeInteger(planId) || planId <= 0) return json({ success: false, error: "invalid_plan_id" }, 400);
      const { data: plan, error: planError } = await admin.from("production_replacement_plans").select("*").eq("id", planId).maybeSingle();
      if (planError) return json({ success: false, error: planError.message }, 400);
      if (!plan || ["applied", "dismissed"].includes(plan.status)) return json({ success: false, error: "replacement_plan_not_actionable" }, 409);

      const results: any[] = [];
      const orderIds: number[] = Array.isArray(plan.customer_replan_order_ids) ? plan.customer_replan_order_ids.map(Number) : [];
      for (const productionOrderId of orderIds) {
        const { data: po, error: poError } = await admin.from("production_orders")
          .select("id,order_id,production_kind,production_status")
          .eq("id", productionOrderId).maybeSingle();
        if (poError) return json({ success: false, error: poError.message }, 400);
        if (!po || po.production_kind !== "customer" || !["pending","planned","in_progress"].includes(po.production_status)) {
          results.push({ production_order_id: productionOrderId, status: "skipped", reason: "production_order_not_active" });
          continue;
        }
        const { data: customerOrder, error: customerError } = await admin.from("orders")
          .select("id,status").eq("id", po.order_id).maybeSingle();
        if (customerError) return json({ success: false, error: customerError.message }, 400);
        if (!customerOrder || !["pending","confirmed","awaiting_payment","payment_confirmed","preparing","quality_check","packed"].includes(customerOrder.status)) {
          results.push({ production_order_id: productionOrderId, status: "skipped", reason: "customer_order_not_active" });
          continue;
        }
        const { data: existingEntries, error: entriesError } = await admin.from("production_schedule_entries")
          .select("id").eq("production_order_id", productionOrderId)
          .in("entry_status", ["planned","in_progress","completed"]).limit(1);
        if (entriesError) return json({ success: false, error: entriesError.message }, 400);
        if (existingEntries?.length) {
          results.push({ production_order_id: productionOrderId, status: "skipped", reason: "schedule_already_exists" });
          continue;
        }
        const { data: nonPendingTasks, error: taskStatusError } = await admin.from("production_tasks")
          .select("id").eq("production_order_id", productionOrderId).neq("task_status", "pending").limit(1);
        if (taskStatusError) return json({ success: false, error: taskStatusError.message }, 400);
        const { data: nonPendingPieces, error: pieceStatusError } = await admin.from("production_workpieces")
          .select("id").eq("production_order_id", productionOrderId).neq("workpiece_status", "pending").limit(1);
        if (pieceStatusError) return json({ success: false, error: pieceStatusError.message }, 400);
        if (nonPendingTasks?.length || nonPendingPieces?.length) {
          results.push({ production_order_id: productionOrderId, status: "skipped", reason: "work_already_started_or_completed" });
          continue;
        }
        const { data: booking, error: bookingError } = await admin.rpc("book_production_schedule", {
          p_production_order_id: productionOrderId,
        });
        if (bookingError || booking?.success !== true) {
          results.push({ production_order_id: productionOrderId, status: "failed", reason: bookingError?.message || booking?.reason || "schedule_not_ready" });
        } else {
          results.push({ production_order_id: productionOrderId, status: "scheduled", result: booking });
        }
      }

      const failed = results.some(item => item.status === "failed");
      const scheduledCount = results.filter(item => item.status === "scheduled").length;
      const customerStatus = orderIds.length === 0 || (!failed && scheduledCount === 0)
        ? "no_work" : failed ? "failed" : "completed";
      const stockDone = ["created","dismissed","no_work"].includes(plan.stock_recommendations_status);
      const decisionsDone = !Array.isArray(plan.pending_stock_decision_workpiece_ids) || plan.pending_stock_decision_workpiece_ids.length === 0;
      const overallStatus = stockDone && decisionsDone && ["completed","no_work"].includes(customerStatus)
        ? "applied" : "partially_applied";
      const { data: updated, error: updateError } = await admin.from("production_replacement_plans")
        .update({
          customer_replan_status: customerStatus,
          customer_replan_result: { results, approved_at: new Date().toISOString() },
          approved_by: OWNER_UID,
          approved_at: new Date().toISOString(),
          status: overallStatus,
          updated_at: new Date().toISOString(),
        })
        .eq("id", planId).select("*").single();
      if (updateError) return json({ success: false, error: updateError.message }, 400);
      return json({ success: !failed, data: updated, results });
    }

    if (action === "approve_stock_replacement") {
      const planId = Number(body?.plan_id);
      if (!Number.isSafeInteger(planId) || planId <= 0) return json({ success: false, error: "invalid_plan_id" }, 400);
      const { data: plan, error: planError } = await admin.from("production_replacement_plans").select("*").eq("id", planId).maybeSingle();
      if (planError) return json({ success: false, error: planError.message }, 400);
      if (!plan || ["applied", "dismissed"].includes(plan.status)) return json({ success: false, error: "replacement_plan_not_actionable" }, 409);

      const recommendations: any[] = Array.isArray(plan.stock_recommendations) ? [...plan.stock_recommendations] : [];
      if (!recommendations.length) {
        const customerDone = ["completed","no_work"].includes(plan.customer_replan_status);
        const decisionsDone = !Array.isArray(plan.pending_stock_decision_workpiece_ids) || plan.pending_stock_decision_workpiece_ids.length === 0;
        const { data: updated, error: updateError } = await admin.from("production_replacement_plans")
          .update({
            stock_recommendations_status: "no_work",
            status: customerDone && decisionsDone ? "applied" : "partially_applied",
            applied_at: customerDone && decisionsDone ? new Date().toISOString() : null,
            approved_by: OWNER_UID,
            approved_at: new Date().toISOString(),
            updated_at: new Date().toISOString()
          })
          .eq("id", planId).select("*").single();
        if (updateError) return json({ success: false, error: updateError.message }, 400);
        return json({ success: true, data: updated, results: [] });
      }

      const results: any[] = [];
      for (let index = 0; index < recommendations.length; index++) {
        const item = recommendations[index];
        if (item.status === "created") {
          results.push({ index, status: "already_created", production_order_id: item.production_order_id });
          continue;
        }
        if (item.status === "manual_review" || item.source_kind !== "customer") {
          results.push({ index, status: "manual_review", reason: "manual_stock_planning_required" });
          continue;
        }
        if (item.status === "dismissed") {
          results.push({ index, status: "already_dismissed" });
          continue;
        }
        const productSlug = String(item.product_slug || "").trim();
        const size = String(item.size || "").trim();
        const color = String(item.color || "").trim();
        const quantity = Number(item.quantity_to_produce);
        if (!productSlug || !size || !color || !Number.isSafeInteger(quantity) || quantity < 1 || quantity > 100) {
          recommendations[index] = { ...item, status: "blocked", error: "invalid_recommendation" };
          results.push({ index, status: "failed", reason: "invalid_recommendation" });
          continue;
        }
        const [flowerResult, settingResult] = await Promise.all([
          admin.from("flowers").select("slug,colors,sizes").eq("slug", productSlug).eq("is_active", true).maybeSingle(),
          admin.from("production_settings").select("id").eq("product_slug", productSlug).eq("size", size).eq("is_active", true).limit(1),
        ]);
        if (flowerResult.error || settingResult.error) {
          return json({ success: false, error: flowerResult.error?.message || settingResult.error?.message }, 400);
        }
        const flower = flowerResult.data;
        const validColors = Array.isArray(flower?.colors) ? flower.colors : [];
        const validSizes = Array.isArray(flower?.sizes) ? flower.sizes.map((value: any) => String(value?.name || "")) : [];
        if (!flower || !validColors.includes(color) || !validSizes.includes(size) || !settingResult.data?.length) {
          recommendations[index] = { ...item, status: "blocked", error: "product_configuration_changed" };
          results.push({ index, status: "failed", reason: "product_configuration_changed" });
          continue;
        }
        const { data: batch, error: batchError } = await admin.rpc("create_production_stock_batch", {
          p_product_slug: productSlug,
          p_size: size,
          p_color: color,
          p_quantity: quantity,
          p_note: "ผลิตทดแทนจากออเดอร์ที่ยกเลิก " + plan.source_order_number + " · แผน #" + planId,
        });
        if (batchError || batch?.success !== true) {
          recommendations[index] = { ...item, status: "blocked", error: batchError?.message || batch?.reason || "stock_batch_creation_failed" };
          results.push({ index, status: "failed", reason: batchError?.message || batch?.reason || "stock_batch_creation_failed" });
          continue;
        }
        let scheduleResult: any = null;
        const { data: booked, error: bookError } = await admin.rpc("book_production_schedule", {
          p_production_order_id: batch.production_order_id,
        });
        scheduleResult = bookError ? { success: false, reason: bookError.message } : booked;
        recommendations[index] = {
          ...item,
          status: "created",
          production_stock_batch_id: batch.stock_batch_id,
          production_order_id: batch.production_order_id,
          schedule_result: scheduleResult,
          created_at: new Date().toISOString(),
        };
        results.push({ index, status: "created", stock_batch_id: batch.stock_batch_id, production_order_id: batch.production_order_id, schedule_result: scheduleResult });
      }

      const allCreated = recommendations.every(item => item.status === "created");
      const anyCreated = recommendations.some(item => item.status === "created");
      const stockStatus = allCreated ? "created" : anyCreated ? "pending" : "pending";
      const customerDone = ["completed","no_work"].includes(plan.customer_replan_status);
      const decisionsDone = !Array.isArray(plan.pending_stock_decision_workpiece_ids) || plan.pending_stock_decision_workpiece_ids.length === 0;
      const overallStatus = customerDone && decisionsDone && ["created","dismissed","no_work"].includes(stockStatus)
        ? "applied" : anyCreated || customerDone ? "partially_applied" : "pending_review";
      const { data: updated, error: updateError } = await admin.from("production_replacement_plans")
        .update({
          stock_recommendations: recommendations,
          stock_recommendations_status: stockStatus,
          approved_by: OWNER_UID,
          approved_at: new Date().toISOString(),
          status: overallStatus,
          updated_at: new Date().toISOString(),
        })
        .eq("id", planId).select("*").single();
      if (updateError) return json({ success: false, error: updateError.message }, 400);
      return json({ success: !recommendations.some(item => item.status === "blocked"), data: updated, results });
    }

    if (action === "dismiss_stock_replacement") {
      const planId = Number(body?.plan_id);
      if (!Number.isSafeInteger(planId) || planId <= 0) return json({ success: false, error: "invalid_plan_id" }, 400);
      const { data: plan, error: planError } = await admin.from("production_replacement_plans").select("*").eq("id", planId).maybeSingle();
      if (planError) return json({ success: false, error: planError.message }, 400);
      if (!plan) return json({ success: false, error: "replacement_plan_not_found" }, 404);
      const customerDone = ["completed","no_work"].includes(plan.customer_replan_status);
      const decisionsDone = !Array.isArray(plan.pending_stock_decision_workpiece_ids) || plan.pending_stock_decision_workpiece_ids.length === 0;
      const overallStatus = customerDone && decisionsDone ? "applied" : "partially_applied";
      const { data: updated, error: updateError } = await admin.from("production_replacement_plans")
        .update({
          stock_recommendations_status: "dismissed",
          stock_recommendations: (plan.stock_recommendations || []).map((item: any) => item.status === "proposed" ? { ...item, status: "dismissed" } : item),
          approved_by: OWNER_UID,
          approved_at: new Date().toISOString(),
          status: overallStatus,
          updated_at: new Date().toISOString(),
        })
        .eq("id", planId).select("*").single();
      if (updateError) return json({ success: false, error: updateError.message }, 400);
      return json({ success: true, data: updated });
    }

    if (action === "resume_entry") {
      const scheduleEntryId = Number(body.schedule_entry_id);
      if (!Number.isSafeInteger(scheduleEntryId) || scheduleEntryId <= 0) {
        return json({ success: false, error: "invalid_schedule_entry_id" }, 400);
      }
      const gate = await validateScheduleEntryStart(admin, scheduleEntryId);
      if (!gate.ok) return json({ success: false, error: gate.error }, gate.status);
      const entry = gate.entry;
      if (entry.entry_type !== "production" || entry.entry_status !== "completed" || !entry.production_task_id) {
        return json({ success: false, error: "entry_not_resumable" }, 400);
      }
      const { data: task, error: taskError } = await admin
        .from("production_tasks")
        .select("id,production_order_id,order_item_id,stage_order,task_status")
        .eq("id", entry.production_task_id)
        .maybeSingle();
      if (taskError) return json({ success: false, error: taskError.message }, 400);
      if (!task || task.production_order_id !== entry.production_order_id || task.task_status !== "in_progress") {
        return json({ success: false, error: "task_not_resumable" }, 400);
      }
      const { data: previous, error: previousError } = await admin
        .from("production_tasks")
        .select("id")
        .eq("production_order_id", task.production_order_id)
        .eq("order_item_id", task.order_item_id)
        .lt("stage_order", task.stage_order)
        .neq("task_status", "completed")
        .limit(1);
      if (previousError) return json({ success: false, error: previousError.message }, 400);
      if (previous?.length) return json({ success: false, error: "previous_stage_not_completed" }, 400);
      const { data: activeSessions, error: activeError } = await admin
        .from("production_work_sessions")
        .select("id")
        .eq("production_task_id", task.id)
        .is("ended_at", null)
        .limit(1);
      if (activeError) return json({ success: false, error: activeError.message }, 400);
      if (activeSessions?.length) return json({ success: false, error: "task_timer_already_running" }, 400);
      const { data: updated, error: updateError } = await admin
        .from("production_schedule_entries")
        .update({ entry_status: "in_progress", updated_at: new Date().toISOString() })
        .eq("id", scheduleEntryId)
        .eq("entry_status", "completed")
        .select("id")
        .maybeSingle();
      if (updateError) return json({ success: false, error: updateError.message }, 400);
      if (!updated) return json({ success: false, error: "entry_resume_conflict" }, 409);
      return json({ success: true, data: { schedule_entry_id: updated.id, status: "resumed" } });
    }

    if (action === "start") {
      const scheduleEntryId = Number(body.schedule_entry_id);
      if (!Number.isSafeInteger(scheduleEntryId) || scheduleEntryId <= 0) {
        return json({ success: false, error: "invalid_schedule_entry_id" }, 400);
      }
      const gate = await validateScheduleEntryStart(admin, scheduleEntryId);
      if (!gate.ok) return json({ success: false, error: gate.error }, gate.status);
      const { data, error } = await admin.rpc("start_production_work_session", {
        p_schedule_entry_id: scheduleEntryId,
        p_note: body.note == null ? null : String(body.note).slice(0, 1000),
      });
      if (error) return json({ success: false, error: error.message, code: error.code }, 400);
      return json({ success: true, data });
    }

    if (action === "stop") {
      const sessionId = Number(body.session_id);
      if (!Number.isSafeInteger(sessionId) || sessionId <= 0) {
        return json({ success: false, error: "invalid_session_id" }, 400);
      }
      const finishEntry = body.finish_entry === true;
      const completeTask = body.complete_task === true;
      if (completeTask && !finishEntry) {
        return json({ success: false, error: "complete_task_requires_finish_entry" }, 400);
      }
      const { data, error } = await admin.rpc("stop_production_work_session", {
        p_session_id: sessionId,
        p_finish_entry: finishEntry,
        p_complete_task: completeTask,
        p_note: body.note == null ? null : String(body.note).slice(0, 1000),
      });
      if (error) return json({ success: false, error: error.message, code: error.code }, 400);
      return json({ success: true, data });
    }

    if (action === "generate") {
      const orderId = Number(body.order_id);
      if (!Number.isSafeInteger(orderId) || orderId <= 0) {
        return json({ success: false, error: "invalid_order_id" }, 400);
      }
      const { data, error } = await admin.rpc("generate_production_order", {
        p_order_id: orderId,
      });
      if (error) return json({ success: false, error: error.message, code: error.code }, 400);
      return json({ success: data?.success === true, data });
    }

    if (action === "book_schedule") {
      const productionOrderId = Number(body.production_order_id);
      if (!Number.isSafeInteger(productionOrderId) || productionOrderId <= 0) {
        return json({ success: false, error: "invalid_production_order_id" }, 400);
      }
      const { data, error } = await admin.rpc("book_production_schedule", {
        p_production_order_id: productionOrderId,
      });
      if (error) return json({ success: false, error: error.message, code: error.code }, 400);
      return json({ success: data?.success === true, data });
    }

    if (action === "readiness" || action === "preview") {
      const productionOrderId = Number(body.production_order_id);
      if (!Number.isSafeInteger(productionOrderId) || productionOrderId <= 0) {
        return json({ success: false, error: "invalid_production_order_id" }, 400);
      }
      const rpcName = action === "readiness"
        ? "check_production_schedule_readiness"
        : "preview_production_schedule";
      const { data, error } = await admin.rpc(rpcName, {
        p_production_order_id: productionOrderId,
      });
      if (error) return json({ success: false, error: error.message, code: error.code }, 400);

      let responseData: any = data || {};
      if (action === "preview" && responseData.ready === false &&
          ["insufficient_capacity", "insufficient_time_before_ship_date"].includes(String(responseData.reason || ""))) {
        const { data: po, error: poError } = await admin
          .from("production_orders").select("id, order_id, due_date")
          .eq("id", productionOrderId).maybeSingle();
        if (poError) return json({ success: false, error: poError.message }, 400);

        const shipBy = po?.due_date
          ? new Date(new Date(po.due_date + "T00:00:00Z").getTime() - 2 * 86400000).toISOString().slice(0, 10)
          : null;
        const today = bangkokDate();
        let overtimeDates: string[] = [];
        if (shipBy) {
          const { data: days, error: daysError } = await admin
            .from("production_calendar_days")
            .select("work_date, day_type, is_working_day, capacity_minutes, lock_status")
            .gte("work_date", today).lte("work_date", shipBy)
            .eq("is_working_day", false).eq("lock_status", "unlocked")
            .order("work_date", { ascending: true });
          if (daysError) return json({ success: false, error: daysError.message }, 400);
          overtimeDates = (days || []).map((d: any) => d.work_date);
        }

        const decision = {
          required: true, due_date: po?.due_date ?? null, ship_by: shipBy, transit_days: 2,
          overtime_dates: overtimeDates,
          options: ["approve_overtime", "change_due_date"],
          message: "กำลังการผลิตไม่พอภายในวันส่งขนส่ง ร้านต้องพิจารณาอนุมัติ OT หรือเปลี่ยนกำหนดส่ง"
        };
        responseData = { ...responseData, decision };

        const alertKey = "schedule_decision:" + productionOrderId;
        const alertPayload = {
          order_id: po?.order_id ?? null, production_order_id: productionOrderId,
          alert_key: alertKey, alert_type: "schedule_decision", severity: "warning",
          title: "ต้องพิจารณาแผนส่งสินค้า", message: decision.message,
          details: { due_date: po?.due_date ?? null, ship_by: shipBy, transit_days: 2, overtime_dates: overtimeDates, options: decision.options },
          status: "open", last_seen: new Date().toISOString(), updated_at: new Date().toISOString()
        };
        const { data: existingAlert, error: alertLookupError } = await admin
          .from("production_alerts").select("id").eq("alert_key", alertKey).eq("status", "open").maybeSingle();
        if (alertLookupError) return json({ success: false, error: alertLookupError.message }, 400);
        const alertWrite = existingAlert
          ? await admin.from("production_alerts").update(alertPayload).eq("id", existingAlert.id)
          : await admin.from("production_alerts").insert(alertPayload);
        if (alertWrite.error) return json({ success: false, error: alertWrite.error.message }, 400);
      }
      return json({ success: true, data: responseData });
    }

    if (action === "set_due_date") {
      const productionOrderId = Number(body.production_order_id);
      const dueDate = body.due_date;
      const isIsoDate = (value: unknown): value is string => {
        if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
        const parsed = new Date(value + "T00:00:00Z");
        return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
      };
      if (!Number.isSafeInteger(productionOrderId) || productionOrderId <= 0 || !isIsoDate(dueDate)) {
        return json({ success: false, error: "invalid_production_due_date" }, 400);
      }

      // Lock due-date edits to the pre-booking phase. Once a schedule exists,
      // changing the deadline must go through an explicit impact/review workflow.
      const { data: productionOrder, error: orderError } = await admin
        .from("production_orders")
        .select("id, due_date")
        .eq("id", productionOrderId)
        .maybeSingle();
      if (orderError) return json({ success: false, error: orderError.message }, 400);
      if (!productionOrder) return json({ success: false, error: "production_order_not_found" }, 404);

      const { data: scheduledEntries, error: scheduleError } = await admin
        .from("production_schedule_entries")
        .select("id")
        .eq("production_order_id", productionOrderId)
        .limit(1);
      if (scheduleError) return json({ success: false, error: scheduleError.message }, 400);
      if (scheduledEntries?.length) {
        return json({
          success: false,
          error: "due_date_change_requires_schedule_review",
          message: "คำสั่งผลิตถูกจองตารางแล้ว ไม่สามารถเปลี่ยนกำหนดส่งโดยตรงได้ ต้องตรวจผลกระทบและอนุมัติแผนก่อน",
        }, 409);
      }

      const { data: startedTasks, error: taskError } = await admin
        .from("production_tasks")
        .select("id")
        .eq("production_order_id", productionOrderId)
        .neq("task_status", "pending")
        .limit(1);
      if (taskError) return json({ success: false, error: taskError.message }, 400);
      if (startedTasks?.length) {
        return json({
          success: false,
          error: "production_already_started",
          message: "เริ่มผลิตแล้ว ไม่สามารถเปลี่ยนกำหนดส่งโดยตรงได้ ต้องตรวจผลกระทบก่อน",
        }, 409);
      }

      const { data, error } = await admin.from("production_orders")
        .update({ due_date: dueDate, updated_at: new Date().toISOString() })
        .eq("id", productionOrderId)
        .eq("due_date", productionOrder.due_date)
        .select("id, due_date")
        .maybeSingle();
      if (error) return json({ success: false, error: error.message }, 400);
      if (!data) return json({ success: false, error: "due_date_update_conflict" }, 409);
      return json({ success: true, data });
    }

    if (action === "add_today_overtime") {
      const additionalMinutes = Number(body?.additional_minutes);
      if (!Number.isSafeInteger(additionalMinutes) || additionalMinutes <= 0 || additionalMinutes > 1440) {
        return json({ success: false, error: "invalid_additional_overtime_minutes" }, 400);
      }
      const { data, error } = await admin.rpc("add_production_today_overtime", {
        p_additional_minutes: additionalMinutes,
      });
      if (error) return json({ success: false, error: error.message, code: error.code }, 400);
      return json({ success: true, data });
    }

    if (action === "preview_due_date_change") {
      const productionOrderId = Number(body?.production_order_id);
      const dueDate = body?.due_date;
      const isIsoDate = (value: unknown): value is string =>
        typeof value === "string" && value.length === 10 &&
        !Number.isNaN(Date.parse(value + "T00:00:00Z")) &&
        new Date(value + "T00:00:00Z").toISOString().slice(0, 10) === value;
      if (!Number.isSafeInteger(productionOrderId) || productionOrderId <= 0 || !isIsoDate(dueDate)) {
        return json({ success: false, error: "invalid_due_date_preview" }, 400);
      }
      const { data, error } = await admin.rpc("preview_production_due_date_change", {
        p_production_order_id: productionOrderId,
        p_new_due_date: dueDate,
      });
      if (error) return json({ success: false, error: error.message, code: error.code }, 400);
      return json({ success: true, data });
    }

    if (action === "request_due_date_change") {
      const productionOrderId = Number(body?.production_order_id);
      const dueDate = body?.due_date;
      const reason = String(body?.reason || "").trim();
      const isIsoDate = (value: unknown): value is string =>
        typeof value === "string" && value.length === 10 &&
        !Number.isNaN(Date.parse(value + "T00:00:00Z")) &&
        new Date(value + "T00:00:00Z").toISOString().slice(0, 10) === value;
      if (!Number.isSafeInteger(productionOrderId) || productionOrderId <= 0 || !isIsoDate(dueDate) || !reason) {
        return json({ success: false, error: "invalid_due_date_change_request" }, 400);
      }
      const { data, error } = await admin.rpc("request_production_due_date_change", {
        p_production_order_id: productionOrderId,
        p_new_due_date: dueDate,
        p_change_reason: reason.slice(0, 1000),
      });
      if (error) return json({ success: false, error: error.message, code: error.code }, 400);
      return json({ success: true, data });
    }

    if (action === "list_due_date_change_requests") {
      const { data, error } = await admin
        .from("production_schedule_changes")
        .select("id,request_number,change_reason,request_status,impact_summary,requested_at,reviewed_at,review_note")
        .eq("change_type", "due_date_change")
        .order("requested_at", { ascending: false })
        .limit(30);
      if (error) return json({ success: false, error: error.message }, 400);
      return json({ success: true, data: data || [] });
    }

    if (action === "review_due_date_change") {
      const changeId = Number(body?.change_id);
      const decision = String(body?.decision || "");
      if (!Number.isSafeInteger(changeId) || changeId <= 0 || !["approve", "reject"].includes(decision)) {
        return json({ success: false, error: "invalid_due_date_review" }, 400);
      }
      const { data, error } = await admin.rpc("review_production_due_date_change", {
        p_change_id: changeId,
        p_decision: decision,
        p_review_note: body?.review_note == null ? null : String(body.review_note).slice(0, 1000),
      });
      if (error) return json({ success: false, error: error.message, code: error.code }, 409);
      return json({ success: true, data });
    }

    if (action === "set_calendar_day") {
      const isIsoDate = (value: unknown): value is string =>
        typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
        !Number.isNaN(Date.parse(value + "T00:00:00Z"));
      const workDate = body?.work_date;
      const dayType = String(body?.day_type || "");
      const capacity = body?.capacity_minutes == null || body.capacity_minutes === ""
        ? null
        : Number(body.capacity_minutes);
      if (!isIsoDate(workDate)) {
        return json({ success: false, error: "invalid_work_date" }, 400);
      }
      if (!["regular", "holiday", "overtime"].includes(dayType)) {
        return json({ success: false, error: "invalid_day_type" }, 400);
      }
      if (capacity !== null && (!Number.isSafeInteger(capacity) || capacity < 1 || capacity > 1440)) {
        return json({ success: false, error: "invalid_capacity_minutes" }, 400);
      }
      if (workDate === bangkokDate()) {
        return json({ success: false, error: "today_capacity_changes_must_use_incremental_overtime" }, 409);
      }
      const { data, error } = await admin.rpc("set_production_calendar_day", {
        p_work_date: workDate,
        p_day_type: dayType,
        p_capacity_minutes: capacity,
      });
      if (error) return json({ success: false, error: error.message, code: error.code }, 400);
      return json({ success: true, data });
    }

    if (action === "create_stock_batch") {
      const productSlug = String(body?.product_slug || "").trim();
      const size = String(body?.size || "").trim();
      const quantity = Number(body?.quantity);
      if (!productSlug || !size || !Number.isSafeInteger(quantity) || quantity < 1 || quantity > 100) {
        return json({ success: false, error: "invalid_stock_batch_request" }, 400);
      }
      const color = String(body?.color || "").trim();
      if (!color) return json({ success: false, error: "stock_color_required" }, 400);
      const [flowerResult, settingResult] = await Promise.all([
        admin.from("flowers").select("slug,colors,sizes").eq("slug", productSlug).eq("is_active", true).maybeSingle(),
        admin.from("production_settings").select("id").eq("product_slug", productSlug).eq("size", size).eq("is_active", true).limit(1),
      ]);
      if (flowerResult.error || settingResult.error) {
        return json({ success: false, error: flowerResult.error?.message || settingResult.error?.message }, 400);
      }
      const flower = flowerResult.data;
      const validColors = Array.isArray(flower?.colors) ? flower.colors : [];
      const validSizes = Array.isArray(flower?.sizes) ? flower.sizes.map((item: any) => String(item?.name || "")) : [];
      if (!flower || !validColors.includes(color) || !validSizes.includes(size) || !settingResult.data?.length) {
        return json({ success: false, error: "invalid_stock_product_size_or_color" }, 400);
      }
      const { data, error } = await admin.rpc("create_production_stock_batch", {
        p_product_slug: productSlug,
        p_size: size,
        p_color: color,
        p_quantity: quantity,
        p_note: body?.note == null ? null : String(body.note).slice(0, 1000),
      });
      if (error) return json({ success: false, error: error.message, code: error.code }, 400);
      return json({ success: data?.success === true, data });
    }

    if (action === "skip_stock_workpiece") {
      const workpieceId = Number(body?.workpiece_id);
      if (!Number.isSafeInteger(workpieceId) || workpieceId <= 0) {
        return json({ success: false, error: "invalid_workpiece_id" }, 400);
      }
      const { data, error } = await admin.rpc("skip_production_stock_workpiece", {
        p_workpiece_id: workpieceId,
        p_note: body?.note == null ? null : String(body.note).slice(0, 700),
      });
      if (error) return json({ success: false, error: error.message, code: error.code }, 400);
      return json({ success: data?.success === true, data });
    }


    if (action === "cancel_stock_batch") {
      const stockBatchId = Number(body?.stock_batch_id);
      if (!Number.isSafeInteger(stockBatchId) || stockBatchId <= 0) {
        return json({ success: false, error: "invalid_stock_batch_id" }, 400);
      }
      const { data, error } = await admin.rpc("cancel_production_stock_batch", {
        p_stock_batch_id: stockBatchId,
      });
      if (error) return json({ success: false, error: error.message, code: error.code }, 409);
      return json({ success: data?.success === true, data });
    }

    if (action === "record_offsystem_stock") {
      const productSlug = String(body?.product_slug || "").trim();
      const size = String(body?.size || "").trim();
      const color = String(body?.color || "").trim();
      const quantity = Number(body?.quantity);
      if (!productSlug || !size || !color || !Number.isSafeInteger(quantity) || quantity < 1 || quantity > 100) {
        return json({ success: false, error: "invalid_offsystem_stock_request" }, 400);
      }
      const { data: flower, error: flowerError } = await admin
        .from("flowers").select("slug,colors,sizes").eq("slug", productSlug).eq("is_active", true).maybeSingle();
      if (flowerError) return json({ success: false, error: flowerError.message }, 400);
      const validColors = Array.isArray(flower?.colors) ? flower.colors : [];
      const validSizes = Array.isArray(flower?.sizes) ? flower.sizes.map((item: any) => String(item?.name || "")) : [];
      if (!flower || !validColors.includes(color) || !validSizes.includes(size)) {
        return json({ success: false, error: "invalid_stock_product_size_or_color" }, 400);
      }
      const { data, error } = await admin.rpc("record_finished_goods_stock_offsystem", {
        p_product_slug: productSlug,
        p_size: size,
        p_color: color,
        p_quantity: quantity,
        p_note: body?.note == null ? null : String(body.note).slice(0, 1000),
      });
      if (error) return json({ success: false, error: error.message, code: error.code }, 400);
      return json({ success: data?.success === true, data });
    }

    if (action === "record_workpiece_qc") {
      const workpieceId = Number(body?.workpiece_id);
      const result = String(body?.result || "");
      if (!Number.isSafeInteger(workpieceId) || workpieceId <= 0 ||
          !["passed", "failed", "rework"].includes(result)) {
        return json({ success: false, error: "invalid_workpiece_qc_request" }, 400);
      }
      const { data, error } = await admin.rpc("record_production_workpiece_qc", {
        p_workpiece_id: workpieceId,
        p_result: result,
        p_note: body?.note == null ? null : String(body.note).slice(0, 1000),
      });
      if (error) return json({ success: false, error: error.message, code: error.code }, 400);
      return json({ success: data?.success === true, data });
    }

    if (action === "apply_replacement_plan") {
      const planId = Number(body?.plan_id);
      const applyCustomer = body?.apply_customer === true;
      const applyStock = body?.apply_stock === true;
      if (!Number.isSafeInteger(planId) || planId <= 0 || (!applyCustomer && !applyStock)) {
        return json({ success: false, error: "invalid_replacement_plan_request" }, 400);
      }
      const { data, error } = await admin.rpc("apply_production_replacement_plan", {
        p_plan_id: planId,
        p_apply_customer: applyCustomer,
        p_apply_stock: applyStock,
      });
      if (error) return json({ success: false, error: error.message, code: error.code }, 409);
      return json({ success: data?.success === true, data });
    }

    if (action === "decide_canceled_workpiece_stock") {
      const workpieceId = Number(body?.workpiece_id);
      const decision = String(body?.decision || "");
      const note = body?.note == null ? null : String(body.note).slice(0, 1000);
      if (!Number.isSafeInteger(workpieceId) || workpieceId <= 0 ||
          !["retain", "discard"].includes(decision)) {
        return json({ success: false, error: "invalid_canceled_workpiece_stock_decision" }, 400);
      }
      const { data, error } = await admin.rpc("decide_production_workpiece_stock", {
        p_workpiece_id: workpieceId,
        p_decision: decision,
        p_note: note,
      });
      if (error) return json({ success: false, error: error.message, code: error.code }, 409);
      return json({ success: data?.success === true, data });
    }

    if (action === "actionable_counts") {
      const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Bangkok" });
      const results = await Promise.all([
        admin.from("production_schedule_entries")
          .select("id", { count: "exact", head: true })
          .eq("entry_type", "production")
          .in("entry_status", ["planned", "in_progress"])
          .lte("work_date", today),
        admin.from("production_work_sessions")
          .select("id", { count: "exact", head: true })
          .is("ended_at", null),
        admin.from("production_workpieces")
          .select("id", { count: "exact", head: true })
          .eq("workpiece_status", "completed")
          .in("qc_status", ["not_checked", "rework"]),
        admin.from("production_material_readiness_checks")
          .select("id", { count: "exact", head: true })
          .in("status", ["pending", "blocked"]),
        admin.from("production_workpieces")
          .select("id", { count: "exact", head: true })
          .eq("stock_decision_status", "pending_owner_decision"),
        admin.from("production_stock_batches")
          .select("id", { count: "exact", head: true })
          .in("status", ["pending", "planned", "in_progress"]),
        admin.from("production_alerts")
          .select("id", { count: "exact", head: true })
          .eq("status", "open"),
        admin.from("production_replacement_plans")
          .select("id", { count: "exact", head: true })
          .in("status", ["pending_review", "partially_applied"]),
        admin.from("production_rework_cases")
          .select("id", { count: "exact", head: true })
          .in("status", ["planned", "in_progress", "awaiting_recheck"]),
      ]);
      const failed = results.find((result) => result.error);
      if (failed?.error) throw failed.error;
      const [dueTasks, activeTimers, qcWaiting, materialChecks, stockDecisions,
        stockBatches, openAlerts, replacementPlans, openRework] = results;
      return json({
        success: true,
        counts: {
          due_tasks: Number(dueTasks.count || 0),
          active_timers: Number(activeTimers.count || 0),
          qc_waiting: Number(qcWaiting.count || 0),
          material_checks: Number(materialChecks.count || 0),
          stock_decisions: Number(stockDecisions.count || 0),
          stock_batches: Number(stockBatches.count || 0),
          open_alerts: Number(openAlerts.count || 0),
          replacement_plans: Number(replacementPlans.count || 0),
          open_rework: Number(openRework.count || 0),
        },
      });
    }

    if (action === "notification_badge") {
      const since = new Date(Date.now() - 90 * 86400000).toISOString();
      const { data, error } = await admin.rpc("get_owner_notification_unread_count", { p_since: since });
      if (error) return json({ success: false, error: error.message }, 400);
      return json({ success: true, data: Number(data || 0) });
    }

    if (action === "notification_feed") {
      const isIsoDate = (value: unknown): value is string =>
        typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
        !Number.isNaN(Date.parse(value + "T00:00:00Z")) &&
        new Date(value + "T00:00:00Z").toISOString().slice(0, 10) === value;
      const fromDate = body?.from_date;
      const toDate = body?.to_date;
      if (!isIsoDate(fromDate) || !isIsoDate(toDate) || fromDate >= toDate) {
        return json({ success: false, error: "invalid_notification_date_range" }, 400);
      }
      const spanDays = (Date.parse(toDate + "T00:00:00Z") - Date.parse(fromDate + "T00:00:00Z")) / 86400000;
      if (spanDays > 31) return json({ success: false, error: "notification_range_too_large" }, 400);
      const fromTs = new Date(fromDate + "T00:00:00+07:00").toISOString();
      const toTs = new Date(toDate + "T00:00:00+07:00").toISOString();
      const { data, error } = await admin.rpc("get_owner_notification_feed", {
        p_from: fromTs, p_to: toTs
      });
      if (error) return json({ success: false, error: error.message }, 400);
      return json({ success: true, data: data || [] });
    }

    if (action === "mark_notifications_read") {
      const keys: string[] = (Array.isArray(body?.event_keys)
        ? [...new Set(body.event_keys.filter((key: any) => typeof key === "string" && key.length > 0 && key.length <= 200))].slice(0, 500)
        : []) as string[];
      if (!keys.length) return json({ success: true, data: { marked: 0 } });
      const rows = keys.map((event_key: string) => ({
        event_key, read_by: OWNER_UID
      }));
      const { error } = await admin.from("owner_notification_reads")
        .upsert(rows, { onConflict: "event_key", ignoreDuplicates: true });
      if (error) return json({ success: false, error: error.message }, 400);
      return json({ success: true, data: { marked: rows.length } });
    }

    if (action === "dashboard") {
      const calendarSeed = await admin.rpc("generate_production_calendar", {
        p_from_date: bangkokDate(),
        p_to_date: bangkokDate(365),
      });
      if (calendarSeed.error) {
        return json({ success: false, error: "calendar_horizon_generation_failed", message: calendarSeed.error.message }, 500);
      }
      const isIsoDate = (value: unknown): value is string =>
        typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
        !Number.isNaN(Date.parse(value + "T00:00:00Z"));
      const fromDate = isIsoDate(body?.from_date) ? body.from_date : bangkokDate(-30);
      const toDate = isIsoDate(body?.to_date) ? body.to_date : bangkokDate(60);
      if (fromDate > toDate) {
        return json({ success: false, error: "invalid_dashboard_date_range" }, 400);
      }
      const [orders, tasks, entries, sessions, calendar, overtimeLogs, workpieces, qualityChecks, stockBatches, productionSettings, finishedStock, flowerCatalog, flowerImages, stockIntakeLogs, replacementPlans] = await Promise.all([
        admin.from("production_orders").select("*").order("created_at", { ascending: false }).limit(500),
        admin.from("production_tasks").select("*").order("created_at", { ascending: false }).limit(1000),
        admin.from("production_schedule_entries").select("*").gte("work_date", fromDate).lte("work_date", toDate).order("work_date", { ascending: true }).limit(2000),
        admin.from("production_work_sessions").select("*").or("ended_at.is.null,started_at.gte." + new Date(Date.now() - 90 * 86400000).toISOString()).order("started_at", { ascending: false }).limit(2000),
        admin.from("production_calendar_days").select("*").gte("work_date", fromDate).lte("work_date", toDate).order("work_date", { ascending: true }).limit(200),
        admin.from("production_calendar_overtime_log").select("*").gte("work_date", fromDate).lte("work_date", toDate).order("created_at", { ascending: false }).limit(1000),
        admin.from("production_workpieces").select("id,production_order_id,order_item_id,stock_batch_id,unit_no,workpiece_status,qc_status,stock_status,stock_decision_status,source_kind,product_name,product_slug,size,color,image_url").order("id", { ascending: true }).limit(3000),
        admin.from("production_workpiece_quality_checks").select("*").order("checked_at", { ascending: false }).limit(5000),
        admin.from("production_stock_batches").select("*").order("created_at", { ascending: false }).limit(100),
        admin.from("production_settings").select("*").eq("is_active", true).order("product_name", { ascending: true }).order("size", { ascending: true }),
        admin.from("finished_goods_stock").select("*").order("added_at", { ascending: false }).limit(3000),
        admin.from("flowers").select("slug,name_th,colors,sizes").eq("is_active", true).order("display_order", { ascending: true }),
        admin.from("flower_image_settings").select("flower_slug,color_slug,image_filename,image_role,item_type").eq("item_type", "flower").eq("image_role", "main"),
        admin.from("finished_goods_stock_intake_logs").select("id,note,source_kind,quantity,created_at").order("created_at", { ascending: false }).limit(1000),
        admin.from("production_replacement_plans").select("*").in("status", ["pending_review","partially_applied"]).order("created_at", { ascending: false }).limit(100),
      ]);

      const errors = [orders, tasks, entries, sessions, calendar, overtimeLogs, workpieces, qualityChecks, stockBatches, productionSettings, finishedStock, flowerCatalog, flowerImages, stockIntakeLogs, replacementPlans].filter((r) => r.error);
      if (errors.length) {
        return json({
          success: false,
          error: "dashboard_query_failed",
          details: errors.map((r) => r.error?.message),
        }, 500);
      }

      const customerOrderIds = [...new Set((orders.data || [])
        .map((order: any) => Number(order.order_id))
        .filter((id: number) => Number.isSafeInteger(id) && id > 0))];
      let customerOrderById = new Map<number, any>();
      if (customerOrderIds.length) {
        const { data: customerRows, error: customerRowsError } = await admin
          .from("orders")
          .select("id,status,order_number")
          .in("id", customerOrderIds);
        if (customerRowsError) {
          return json({ success: false, error: "dashboard_customer_order_status_query_failed", details: customerRowsError.message }, 500);
        }
        customerOrderById = new Map((customerRows || []).map((row: any) => [Number(row.id), row]));
      }
      const enrichedProductionOrders = (orders.data || []).map((order: any) => {
        const customerOrder = customerOrderById.get(Number(order.order_id));
        return {
          ...order,
          customer_order_status: customerOrder?.status || null,
          customer_order_number: customerOrder?.order_number || null,
        };
      });

      const stockProductionOrderIds = (orders.data || [])
        .filter((order: any) => order.production_kind === "stock" && order.stock_batch_id != null)
        .map((order: any) => Number(order.id));
      let stockScheduledOrderIds: number[] = [];
      let stockTimerOrderIds: number[] = [];
      if (stockProductionOrderIds.length) {
        const [stockSchedules, stockSessions] = await Promise.all([
          admin.from("production_schedule_entries").select("production_order_id")
            .in("production_order_id", stockProductionOrderIds).limit(10000),
          admin.from("production_work_sessions").select("production_order_id")
            .in("production_order_id", stockProductionOrderIds).limit(10000),
        ]);
        if (stockSchedules.error || stockSessions.error) {
          return json({
            success: false,
            error: "stock_cancel_eligibility_query_failed",
            details: [stockSchedules.error?.message, stockSessions.error?.message].filter(Boolean),
          }, 500);
        }
        stockScheduledOrderIds = [...new Set((stockSchedules.data || []).map((row: any) => Number(row.production_order_id)))];
        stockTimerOrderIds = [...new Set((stockSessions.data || []).map((row: any) => Number(row.production_order_id)))];
      }

      const orderItemIds = [...new Set((tasks.data || [])
        .map((task: any) => task.order_item_id)
        .filter((id: any) => id !== null && id !== undefined))];
      let orderItems: any[] = [];
      if (orderItemIds.length) {
        const { data: itemRows, error: itemError } = await admin
          .from("order_items").select("id, color").in("id", orderItemIds);
        if (itemError) {
          return json({ success: false, error: "dashboard_order_item_query_failed", details: itemError.message }, 500);
        }
        orderItems = itemRows || [];
      }
      const colorByOrderItemId = new Map(orderItems.map((item: any) => [String(item.id), item.color]));

      const bouquetParentIds = (workpieces.data || [])
        .filter((piece: any) => piece.source_kind === "ready_made_bouquet")
        .map((piece: any) => Number(piece.id));
      let bouquetComponentLinks: any[] = [];
      for (let i = 0; i < bouquetParentIds.length; i += 100) {
        const parentBatch = bouquetParentIds.slice(i, i + 100);
        const { data: linkRows, error: linkError } = await admin
          .from("ready_made_bouquet_workpiece_components")
          .select("bouquet_workpiece_id,component_workpiece_id,recipe_component_snapshot")
          .in("bouquet_workpiece_id", parentBatch);
        if (linkError) {
          return json({ success: false, error: "dashboard_bouquet_component_query_failed", details: linkError.message }, 500);
        }
        bouquetComponentLinks.push(...(linkRows || []));
      }

      const productSetParentIds = (workpieces.data || [])
        .filter((piece: any) => piece.source_kind === "product_set")
        .map((piece: any) => Number(piece.id));
      let productSetLinksForOrders: any[] = [];
      for (let i = 0; i < productSetParentIds.length; i += 100) {
        const parentBatch = productSetParentIds.slice(i, i + 100);
        const { data: linkRows, error: linkError } = await admin
          .from("product_set_workpiece_components")
          .select("product_set_workpiece_id,component_workpiece_id,component_snapshot")
          .in("product_set_workpiece_id", parentBatch);
        if (linkError) {
          return json({ success: false, error: "dashboard_product_set_component_query_failed", details: linkError.message }, 500);
        }
        productSetLinksForOrders.push(...(linkRows || []));
      }
      const rawWorkpieceById = new Map((workpieces.data || []).map((piece: any) => [String(piece.id), piece]));
      const parentByComponentId = new Map(
        bouquetComponentLinks.map((link: any) => [String(link.component_workpiece_id), link])
      );
      const productSetParentByComponentId = new Map(
        productSetLinksForOrders.map((link: any) => [String(link.component_workpiece_id), link])
      );
      const productSetLinksByParentId = new Map<string, any[]>();
      productSetLinksForOrders.forEach((link: any) => {
        const key = String(link.product_set_workpiece_id);
        if (!productSetLinksByParentId.has(key)) productSetLinksByParentId.set(key, []);
        productSetLinksByParentId.get(key)!.push(link);
      });
      const linksByParentId = new Map<string, any[]>();
      bouquetComponentLinks.forEach((link: any) => {
        const key = String(link.bouquet_workpiece_id);
        if (!linksByParentId.has(key)) linksByParentId.set(key, []);
        linksByParentId.get(key)!.push(link);
      });

      const enrichedWorkpieces = (workpieces.data || []).map((piece: any) => {
        if (piece.source_kind === "product_set") {
          const links = productSetLinksByParentId.get(String(piece.id)) || [];
          return {
            ...piece,
            product_set_components: links.map((link: any) => ({
              ...rawWorkpieceById.get(String(link.component_workpiece_id)),
              component_snapshot: link.component_snapshot
            }))
          };
        }
        if (piece.source_kind === "product_set_component") {
          const link = productSetParentByComponentId.get(String(piece.id));
          const parent = link ? rawWorkpieceById.get(String(link.product_set_workpiece_id)) : null;
          return {
            ...piece,
            product_set_parent_id: parent?.id || null,
            product_set_parent_name: parent?.product_name || null,
            product_set_unit_no: parent?.unit_no || null,
            component_snapshot: link?.component_snapshot || null
          };
        }
        if (piece.source_kind === "ready_made_bouquet") {
          const links = linksByParentId.get(String(piece.id)) || [];
          const setParentLink = productSetParentByComponentId.get(String(piece.id));
          const setParent = setParentLink
            ? rawWorkpieceById.get(String(setParentLink.product_set_workpiece_id))
            : null;
          return {
            ...piece,
            product_set_parent_id: setParent?.id || null,
            product_set_parent_name: setParent?.product_name || null,
            product_set_unit_no: setParent?.unit_no || null,
            bouquet_components: links.map((link: any) => ({
              ...rawWorkpieceById.get(String(link.component_workpiece_id)),
              recipe_component_snapshot: link.recipe_component_snapshot
            }))
          };
        }
        if (piece.source_kind === "bouquet_component") {
          const link = parentByComponentId.get(String(piece.id));
          const parent = link ? rawWorkpieceById.get(String(link.bouquet_workpiece_id)) : null;
          return {
            ...piece,
            bouquet_parent_id: parent?.id || null,
            bouquet_parent_name: parent?.product_name || null,
            bouquet_unit_no: parent?.unit_no || null,
            recipe_component_snapshot: link?.recipe_component_snapshot || null
          };
        }
        return piece;
      });

      const workpieceById = new Map(enrichedWorkpieces.map((piece: any) => [String(piece.id), piece]));
      const tasksWithColor = (tasks.data || []).map((task: any) => {
        const piece = workpieceById.get(String(task.workpiece_id));
        return {
          ...task,
          product_color: piece?.color || colorByOrderItemId.get(String(task.order_item_id)) || null,
          workpiece_no: piece?.unit_no || null,
          workpiece_status: piece?.workpiece_status || null,
          qc_status: piece?.qc_status || null,
          stock_status: piece?.stock_status || null,
          workpiece_source_kind: piece?.source_kind || null,
          bouquet_parent_name: piece?.bouquet_parent_name || null,
          bouquet_unit_no: piece?.bouquet_unit_no || null,
        };
      });

      return json({
        success: true,
        data: {
          production_orders: enrichedProductionOrders,
          production_tasks: tasksWithColor,
          production_workpieces: enrichedWorkpieces,
          ready_made_bouquet_workpiece_components: bouquetComponentLinks,
          production_workpiece_quality_checks: qualityChecks.data || [],
          production_stock_batches: stockBatches.data || [],
          production_settings: productionSettings.data || [],
          flower_catalog: flowerCatalog.data || [],
          flower_image_settings: flowerImages.data || [],
          finished_goods_stock_intake_logs: stockIntakeLogs.data || [],
          production_replacement_plans: replacementPlans.data || [],
          finished_goods_stock: finishedStock.data || [],
          stock_scheduled_order_ids: stockScheduledOrderIds,
          stock_timer_order_ids: stockTimerOrderIds,
          production_schedule_entries: entries.data || [],
          production_work_sessions: sessions.data || [],
          production_calendar_days: calendar.data || [],
          production_calendar_overtime_log: overtimeLogs.data || [],
          range: { from: fromDate, to: toDate },
        },
      });
    }

    return json({ success: false, error: "unknown_action" }, 400);
  } catch (error) {
    return json({
      success: false,
      error: "internal_error",
      message: error instanceof Error ? error.message : String(error),
    }, 500);
  }
});
