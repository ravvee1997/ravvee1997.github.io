ALTER TABLE public.order_status_history
  ADD COLUMN IF NOT EXISTS cancellation_actor text;

ALTER TABLE public.order_status_history
  DROP CONSTRAINT IF EXISTS order_status_history_cancellation_actor_check;
ALTER TABLE public.order_status_history
  ADD CONSTRAINT order_status_history_cancellation_actor_check
  CHECK (cancellation_actor IS NULL OR cancellation_actor IN ('customer','store'));

UPDATE public.order_status_history
SET cancellation_actor = CASE
  WHEN note ILIKE 'ลูกค้าขอยกเลิกคำสั่งซื้อ:%' THEN 'customer'
  ELSE 'store'
END
WHERE status = 'canceled' AND cancellation_actor IS NULL;

ALTER TABLE public.production_schedule_entries
  ADD COLUMN IF NOT EXISTS cancellation_origin boolean NOT NULL DEFAULT false;

CREATE INDEX IF NOT EXISTS production_schedule_cancellation_origin_idx
  ON public.production_schedule_entries (production_order_id, work_date)
  WHERE cancellation_origin = true;

CREATE OR REPLACE FUNCTION public.set_order_cancellation_actor()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF NEW.status = 'canceled' AND NEW.cancellation_actor IS NULL THEN
    NEW.cancellation_actor := CASE
      WHEN COALESCE(NEW.note, '') ILIKE 'ลูกค้าขอยกเลิกคำสั่งซื้อ:%' THEN 'customer'
      ELSE 'store'
    END;
  ELSIF NEW.status <> 'canceled' THEN
    NEW.cancellation_actor := NULL;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS order_status_history_cancellation_actor ON public.order_status_history;
CREATE TRIGGER order_status_history_cancellation_actor
BEFORE INSERT OR UPDATE OF status, note ON public.order_status_history
FOR EACH ROW EXECUTE FUNCTION public.set_order_cancellation_actor();

CREATE OR REPLACE FUNCTION public.annotate_canceled_production_schedule()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_production_order_id bigint;
BEGIN
  IF NEW.status = 'canceled' AND OLD.status IS DISTINCT FROM 'canceled' THEN
    SELECT po.id INTO v_production_order_id
    FROM public.production_orders po
    WHERE po.order_id = NEW.id
    FOR UPDATE;

    IF v_production_order_id IS NOT NULL THEN
      UPDATE public.production_schedule_entries e
      SET cancellation_origin = true, updated_at = now()
      FROM public.production_tasks t
      JOIN public.production_workpieces w ON w.id = t.workpiece_id
      WHERE e.production_task_id = t.id
        AND w.production_order_id = v_production_order_id
        AND w.workpiece_status IN ('in_progress','completed')
        AND e.entry_status IN ('planned','in_progress','completed');

      UPDATE public.production_schedule_entries b
      SET cancellation_origin = true, updated_at = now()
      WHERE b.production_order_id = v_production_order_id
        AND b.entry_type = 'safety_buffer'
        AND b.entry_status IN ('planned','in_progress','completed')
        AND EXISTS (
          SELECT 1 FROM public.production_schedule_entries parent
          WHERE parent.id = b.related_schedule_entry_id
            AND parent.cancellation_origin = true
        );

      UPDATE public.production_schedule_entries
      SET cancellation_origin = true, updated_at = now()
      WHERE production_order_id = v_production_order_id
        AND entry_type = 'final_qc'
        AND entry_status IN ('planned','in_progress','completed');

      UPDATE public.production_schedule_entries
      SET entry_status = 'canceled', updated_at = now()
      WHERE production_order_id = v_production_order_id
        AND entry_type = 'packing'
        AND entry_status = 'planned';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS orders_annotate_canceled_production_schedule ON public.orders;
CREATE TRIGGER orders_annotate_canceled_production_schedule
AFTER UPDATE OF status ON public.orders
FOR EACH ROW EXECUTE FUNCTION public.annotate_canceled_production_schedule();

CREATE OR REPLACE FUNCTION public.customer_cancel_order_transaction(
  p_order_id bigint,
  p_reason text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_order_id bigint;
  v_current_status text;
  v_reason text;
BEGIN
  v_reason := NULLIF(TRIM(p_reason), '');
  IF v_reason IS NULL THEN RAISE EXCEPTION 'กรุณาระบุเหตุผลในการยกเลิก'; END IF;
  IF LENGTH(v_reason) > 1000 THEN RAISE EXCEPTION 'เหตุผลในการยกเลิกยาวเกินกำหนด'; END IF;

  SELECT status INTO v_current_status
  FROM public.orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'ไม่พบคำสั่งซื้อ'; END IF;

  IF v_current_status NOT IN ('pending','confirmed','awaiting_payment') THEN
    RAISE EXCEPTION 'คำสั่งซื้อนี้ไม่สามารถยกเลิกได้แล้ว';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.payment_submissions
    WHERE order_id = p_order_id AND review_status = 'pending'
  ) THEN
    RAISE EXCEPTION 'ส่งหลักฐานการชำระเงินแล้ว กรุณารอร้านตรวจสอบก่อน หากต้องการยกเลิกโปรดติดต่อร้าน';
  END IF;

  PERFORM public.apply_production_order_cancellation(p_order_id);

  UPDATE public.orders SET status = 'canceled', updated_at = now()
  WHERE id = p_order_id RETURNING id INTO v_order_id;

  INSERT INTO public.order_status_history(order_id,status,note,is_customer_visible)
  VALUES (p_order_id,'canceled','ลูกค้าขอยกเลิกคำสั่งซื้อ: ' || v_reason,true);

  RETURN jsonb_build_object('success',true,'order_id',v_order_id,
    'previous_status',v_current_status,'status','canceled','cancellation_actor','customer');
END;
$$;

REVOKE ALL ON FUNCTION public.customer_cancel_order_transaction(bigint,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.customer_cancel_order_transaction(bigint,text) TO service_role;

CREATE OR REPLACE FUNCTION public.customer_submit_payment_transaction(
  p_order_id bigint,
  p_slip_path text,
  p_customer_note text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_status text;
  v_submission_id bigint;
  v_submitted_at timestamptz;
BEGIN
  IF NULLIF(TRIM(p_slip_path), '') IS NULL
     OR length(p_slip_path) > 500
     OR p_slip_path !~ ('^' || p_order_id::text || '/[^/]+$') THEN
    RAISE EXCEPTION 'invalid_payment_slip_path';
  END IF;

  SELECT status INTO v_status
  FROM public.orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'ไม่พบคำสั่งซื้อ'; END IF;
  IF v_status <> 'awaiting_payment' THEN
    RAISE EXCEPTION 'คำสั่งซื้อนี้ยังไม่อยู่ในสถานะรอชำระเงิน';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.payment_submissions
    WHERE order_id = p_order_id AND review_status = 'pending'
  ) THEN
    RAISE EXCEPTION 'คุณส่งสลิปแล้ว กรุณารอร้านตรวจสอบก่อนค่ะ';
  END IF;

  INSERT INTO public.payment_submissions(order_id,slip_path,review_status,customer_note)
  VALUES (p_order_id,p_slip_path,'pending',NULLIF(TRIM(p_customer_note),''))
  RETURNING id,submitted_at INTO v_submission_id,v_submitted_at;

  RETURN jsonb_build_object('success',true,'submission_id',v_submission_id,
    'submitted_at',v_submitted_at,'review_status','pending');
END;
$$;

REVOKE ALL ON FUNCTION public.customer_submit_payment_transaction(bigint,text,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.customer_submit_payment_transaction(bigint,text,text) TO service_role;
