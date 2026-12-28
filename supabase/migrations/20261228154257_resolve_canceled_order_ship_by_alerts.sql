CREATE OR REPLACE FUNCTION public.annotate_canceled_production_schedule()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_production_order_id bigint;
  v_has_retained_work boolean := false;
BEGIN
  IF NEW.status='canceled' AND OLD.status IS DISTINCT FROM 'canceled' THEN
    SELECT po.id INTO v_production_order_id FROM public.production_orders po
    WHERE po.order_id=NEW.id FOR UPDATE;

    IF v_production_order_id IS NOT NULL THEN
      SELECT EXISTS (SELECT 1 FROM public.production_workpieces w
        WHERE w.production_order_id=v_production_order_id
          AND w.workpiece_status IN ('in_progress','completed')) INTO v_has_retained_work;

      UPDATE public.production_schedule_entries e
      SET cancellation_origin=true,updated_at=now()
      FROM public.production_tasks t JOIN public.production_workpieces w ON w.id=t.workpiece_id
      WHERE e.production_task_id=t.id AND w.production_order_id=v_production_order_id
        AND w.workpiece_status IN ('in_progress','completed')
        AND e.entry_status IN ('planned','in_progress','completed');

      UPDATE public.production_schedule_entries b
      SET cancellation_origin=true,updated_at=now()
      WHERE b.production_order_id=v_production_order_id AND b.entry_type='safety_buffer'
        AND b.entry_status IN ('planned','in_progress','completed')
        AND EXISTS (SELECT 1 FROM public.production_schedule_entries parent
          WHERE parent.id=b.related_schedule_entry_id AND parent.cancellation_origin=true);

      IF v_has_retained_work THEN
        UPDATE public.production_schedule_entries
        SET cancellation_origin=true,updated_at=now()
        WHERE production_order_id=v_production_order_id
          AND entry_type IN ('final_qc','packing')
          AND entry_status IN ('planned','in_progress','completed');
      ELSE
        UPDATE public.production_schedule_entries
        SET entry_status='canceled',cancellation_origin=false,updated_at=now()
        WHERE production_order_id=v_production_order_id
          AND entry_type IN ('final_qc','packing') AND entry_status='planned';
      END IF;

      UPDATE public.production_alerts
      SET status='resolved',title='แผนส่งสินค้าถูกยกเลิก',
          message='ปิดแจ้งเตือนกำหนดส่งอัตโนมัติ เนื่องจากออเดอร์ถูกยกเลิกแล้ว',
          resolved_at=now(),updated_at=now()
      WHERE alert_key='schedule_decision:'||v_production_order_id::text AND status='open';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

UPDATE public.production_alerts a
SET status='resolved',title='แผนส่งสินค้าถูกยกเลิก',
    message='ปิดแจ้งเตือนกำหนดส่งอัตโนมัติ เนื่องจากออเดอร์ถูกยกเลิกแล้ว',
    resolved_at=now(),updated_at=now()
FROM public.production_orders po JOIN public.orders o ON o.id=po.order_id
WHERE a.alert_key='schedule_decision:'||po.id::text
  AND o.status='canceled' AND a.status='open';
