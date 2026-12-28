
CREATE OR REPLACE FUNCTION public.get_owner_notification_feed(
  p_from timestamptz,
  p_to timestamptz
)
RETURNS TABLE(
  event_key text,
  event_at timestamptz,
  category text,
  title text,
  summary text,
  order_id bigint,
  order_number text,
  status text,
  is_read boolean
)
LANGUAGE sql
STABLE
SET search_path = ''
AS $function$
WITH task_cancel_events AS (
  SELECT
    'task-cancel:' || po.order_id::text || ':' || min(h.id)::text AS event_key,
    max(h.created_at) AS event_at,
    'production'::text AS category,
    'สรุปการยกเลิกงานผลิต'::text AS title,
    'ยกเลิกงานที่ยังไม่เริ่ม ' || count(*)::text || ' ขั้นตอน · งานที่เริ่มแล้วคงไว้ให้ทำต่อ' AS summary,
    po.order_id AS order_id,
    o.order_number AS order_number,
    'canceled'::text AS status
  FROM public.production_task_history h
  JOIN public.production_tasks t ON t.id = h.task_id
  JOIN public.production_orders po ON po.id = t.production_order_id
  LEFT JOIN public.orders o ON o.id = po.order_id
  WHERE h.new_status = 'skipped'
    AND h.note = 'ยกเลิกออเดอร์ก่อนเริ่มผลิตชิ้นงาน'
    AND po.order_id IS NOT NULL
  GROUP BY po.order_id, o.order_number
),
events AS (
  SELECT 'alert:'||a.id::text||':'||a.status AS event_key,
    CASE WHEN a.status='open' THEN a.created_at ELSE coalesce(a.resolved_at,a.updated_at,a.created_at) END AS event_at,
    'alert'::text AS category,a.title AS title,a.message AS summary,a.order_id AS order_id,
    coalesce(a.order_number,o.order_number) AS order_number,a.status AS status
  FROM public.production_alerts a LEFT JOIN public.orders o ON o.id=a.order_id
  UNION ALL
  SELECT 'task:'||h.id::text,h.created_at,'production'::text,'ความคืบหน้างานผลิต'::text,
    coalesce(nullif(h.note,''),concat_ws(' → ',h.old_status,h.new_status)),
    po.order_id,o.order_number,h.new_status
  FROM public.production_task_history h
  LEFT JOIN public.production_tasks t ON t.id=h.task_id
  LEFT JOIN public.production_orders po ON po.id=t.production_order_id
  LEFT JOIN public.orders o ON o.id=po.order_id
  WHERE NOT (h.new_status='skipped' AND h.note='ยกเลิกออเดอร์ก่อนเริ่มผลิตชิ้นงาน')
  UNION ALL
  SELECT event_key,event_at,category,title,summary,order_id,order_number,status
  FROM task_cancel_events
  UNION ALL
  SELECT 'order-status:'||h.id::text,h.created_at,'order'::text,'อัปเดตสถานะออเดอร์'::text,
    concat_ws(' · ',h.status,nullif(h.note,'')),h.order_id,o.order_number,h.status
  FROM public.order_status_history h LEFT JOIN public.orders o ON o.id=h.order_id
  UNION ALL
  SELECT 'overtime:'||l.id::text,l.created_at,'calendar'::text,'เพิ่มเวลาทำงาน (OT)'::text,
    concat(to_char(l.work_date,'DD/MM/YYYY'),' · เพิ่ม ',l.minutes_added,' นาที · ความจุ ',l.new_capacity_minutes,' นาที'),
    null::bigint,null::text,'recorded'::text
  FROM public.production_calendar_overtime_log l
  UNION ALL
  SELECT 'stock-intake:'||l.id::text,l.created_at,'stock'::text,'บันทึกสินค้าสำเร็จรูปเข้าสต๊อก'::text,
    concat_ws(' · ',l.product_name,l.size,l.color,concat(l.quantity,' ชิ้น')),null::bigint,null::text,'recorded'::text
  FROM public.finished_goods_stock_intake_logs l
  UNION ALL
  SELECT 'amendment:'||a.id::text||':'||a.status,coalesce(a.reviewed_at,a.requested_at),'order'::text,'คำขอแก้ไขออเดอร์'::text,
    concat_ws(' · ',o.order_number,a.status,a.reason),a.order_id,o.order_number,a.status
  FROM public.order_amendments a LEFT JOIN public.orders o ON o.id=a.order_id
  UNION ALL
  SELECT 'payment:'||p.id::text||':'||p.review_status,coalesce(p.reviewed_at,p.submitted_at,p.created_at),'payment'::text,'แจ้งชำระเงิน'::text,
    concat_ws(' · ',o.order_number,p.review_status,case when p.amount is not null then concat(p.amount,' บาท') end),
    p.order_id,o.order_number,p.review_status
  FROM public.payment_submissions p LEFT JOIN public.orders o ON o.id=p.order_id
  UNION ALL
  SELECT 'recovery:'||r.id::text||':'||r.status,r.updated_at,'tracking'::text,'คำขอกู้คืนข้อมูลติดตามออเดอร์'::text,
    concat_ws(' · ',o.order_number,r.status),r.order_id,o.order_number,r.status
  FROM public.tracking_recovery_requests r LEFT JOIN public.orders o ON o.id=r.order_id
  UNION ALL
  SELECT 'schedule-change:'||c.id::text||':'||c.request_status,coalesce(c.reviewed_at,c.requested_at),'planning'::text,'คำขอเปลี่ยนกำหนดส่ง'::text,
    concat_ws(' · ',c.request_number,c.request_status,c.change_reason),
    CASE WHEN c.impact_summary->>'order_id' ~ '^[0-9]+$' THEN (c.impact_summary->>'order_id')::bigint ELSE null::bigint END,
    o.order_number,c.request_status
  FROM public.production_schedule_changes c
  LEFT JOIN public.orders o ON o.id=CASE WHEN c.impact_summary->>'order_id' ~ '^[0-9]+$' THEN (c.impact_summary->>'order_id')::bigint ELSE null::bigint END
  WHERE c.change_type='due_date_change'
)
SELECT e.event_key,e.event_at,e.category,e.title,e.summary,e.order_id,e.order_number,e.status,
  (r.event_key IS NOT NULL) AS is_read
FROM events e LEFT JOIN public.owner_notification_reads r ON r.event_key=e.event_key
WHERE e.event_at>=p_from AND e.event_at<p_to
ORDER BY e.event_at DESC
LIMIT 500;
$function$;

CREATE OR REPLACE FUNCTION public.get_owner_notification_unread_count(p_since timestamptz)
RETURNS bigint
LANGUAGE sql
STABLE
SET search_path = ''
AS $function$
WITH task_cancel_events AS (
  SELECT 'task-cancel:'||po.order_id::text||':'||min(h.id)::text AS event_key,max(h.created_at) AS event_at
  FROM public.production_task_history h
  JOIN public.production_tasks t ON t.id=h.task_id
  JOIN public.production_orders po ON po.id=t.production_order_id
  WHERE h.new_status='skipped' AND h.note='ยกเลิกออเดอร์ก่อนเริ่มผลิตชิ้นงาน' AND po.order_id IS NOT NULL
  GROUP BY po.order_id
),
events AS (
  SELECT 'alert:'||a.id::text||':'||a.status AS event_key,
    CASE WHEN a.status='open' THEN a.created_at ELSE coalesce(a.resolved_at,a.updated_at,a.created_at) END AS event_at
  FROM public.production_alerts a
  UNION ALL
  SELECT 'task:'||h.id::text,h.created_at
  FROM public.production_task_history h
  WHERE NOT (h.new_status='skipped' AND h.note='ยกเลิกออเดอร์ก่อนเริ่มผลิตชิ้นงาน')
  UNION ALL SELECT event_key,event_at FROM task_cancel_events
  UNION ALL SELECT 'order-status:'||h.id::text,h.created_at FROM public.order_status_history h
  UNION ALL SELECT 'overtime:'||l.id::text,l.created_at FROM public.production_calendar_overtime_log l
  UNION ALL SELECT 'stock-intake:'||l.id::text,l.created_at FROM public.finished_goods_stock_intake_logs l
  UNION ALL SELECT 'amendment:'||a.id::text||':'||a.status,coalesce(a.reviewed_at,a.requested_at) FROM public.order_amendments a
  UNION ALL SELECT 'payment:'||p.id::text||':'||p.review_status,coalesce(p.reviewed_at,p.submitted_at,p.created_at) FROM public.payment_submissions p
  UNION ALL SELECT 'recovery:'||r.id::text||':'||r.status,r.updated_at FROM public.tracking_recovery_requests r
  UNION ALL SELECT 'schedule-change:'||c.id::text||':'||c.request_status,coalesce(c.reviewed_at,c.requested_at)
    FROM public.production_schedule_changes c WHERE c.change_type='due_date_change'
)
SELECT count(*)::bigint
FROM events e LEFT JOIN public.owner_notification_reads r ON r.event_key=e.event_key
WHERE e.event_at>=p_since AND r.event_key IS NULL;
$function$;
