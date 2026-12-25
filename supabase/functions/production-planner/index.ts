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

    if (action === "start") {
      const scheduleEntryId = Number(body.schedule_entry_id);
      if (!Number.isSafeInteger(scheduleEntryId) || scheduleEntryId <= 0) {
        return json({ success: false, error: "invalid_schedule_entry_id" }, 400);
      }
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
      return json({ success: true, data });
    }

    if (action === "set_calendar_day") {
      const isIsoDate = (value: unknown): value is string =>
        typeof value === "string" && /^\\d{4}-\\d{2}-\\d{2}$/.test(value) &&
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
      const { data, error } = await admin.rpc("set_production_calendar_day", {
        p_work_date: workDate,
        p_day_type: dayType,
        p_capacity_minutes: capacity,
      });
      if (error) return json({ success: false, error: error.message, code: error.code }, 400);
      return json({ success: true, data });
    }

    if (action === "dashboard") {
      const isIsoDate = (value: unknown): value is string =>
        typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
        !Number.isNaN(Date.parse(value + "T00:00:00Z"));
      const fromDate = isIsoDate(body?.from_date) ? body.from_date : bangkokDate(-30);
      const toDate = isIsoDate(body?.to_date) ? body.to_date : bangkokDate(60);
      if (fromDate > toDate) {
        return json({ success: false, error: "invalid_dashboard_date_range" }, 400);
      }
      const [orders, tasks, entries, sessions, calendar] = await Promise.all([
        admin.from("production_orders").select("*").order("created_at", { ascending: false }).limit(500),
        admin.from("production_tasks").select("*").order("created_at", { ascending: false }).limit(1000),
        admin.from("production_schedule_entries").select("*").gte("work_date", fromDate).lte("work_date", toDate).order("work_date", { ascending: true }).limit(2000),
        admin.from("production_work_sessions").select("*").or("ended_at.is.null,started_at.gte." + new Date(Date.now() - 90 * 86400000).toISOString()).order("started_at", { ascending: false }).limit(2000),
        admin.from("production_calendar_days").select("*").gte("work_date", fromDate).lte("work_date", toDate).order("work_date", { ascending: true }).limit(200),
      ]);

      const errors = [orders, tasks, entries, sessions, calendar].filter((r) => r.error);
      if (errors.length) {
        return json({
          success: false,
          error: "dashboard_query_failed",
          details: errors.map((r) => r.error?.message),
        }, 500);
      }

      return json({
        success: true,
        data: {
          production_orders: orders.data || [],
          production_tasks: tasks.data || [],
          production_schedule_entries: entries.data || [],
          production_work_sessions: sessions.data || [],
          production_calendar_days: calendar.data || [],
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
