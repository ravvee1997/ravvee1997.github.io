CREATE OR REPLACE FUNCTION public.customer_cancel_order_transaction(p_order_id bigint, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_order_id bigint;
  v_current_status text;
  v_reason text;
BEGIN
  v_reason := NULLIF(TRIM(p_reason), '');

  IF v_reason IS NULL THEN
    RAISE EXCEPTION 'กรุณาระบุเหตุผลในการยกเลิก';
  END IF;

  IF LENGTH(v_reason) > 1000 THEN
    RAISE EXCEPTION 'เหตุผลในการยกเลิกยาวเกินกำหนด';
  END IF;

  SELECT status
    INTO v_current_status
  FROM public.orders
  WHERE id = p_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'ไม่พบคำสั่งซื้อ';
  END IF;

  IF v_current_status NOT IN ('pending','confirmed','awaiting_payment') THEN
    RAISE EXCEPTION 'คำสั่งซื้อนี้ไม่สามารถยกเลิกได้แล้ว';
  END IF;

  -- Locking the order row serializes this check with payment-proof submission.
  IF EXISTS (
    SELECT 1
    FROM public.payment_submissions
    WHERE order_id = p_order_id
      AND review_status IN ('pending','approved')
  ) THEN
    RAISE EXCEPTION 'ส่งหลักฐานการชำระเงินแล้ว กรุณารอร้านตรวจสอบก่อน หากต้องการยกเลิกโปรดติดต่อร้าน';
  END IF;

  PERFORM public.apply_production_order_cancellation(p_order_id);

  UPDATE public.orders
  SET status = 'canceled', updated_at = now()
  WHERE id = p_order_id
  RETURNING id INTO v_order_id;

  INSERT INTO public.order_status_history (
    order_id, status, note, is_customer_visible
  ) VALUES (
    p_order_id,
    'canceled',
    'ลูกค้าขอยกเลิกคำสั่งซื้อ: ' || v_reason,
    true
  );

  RETURN jsonb_build_object(
    'success', true,
    'order_id', v_order_id,
    'previous_status', v_current_status,
    'status', 'canceled',
    'cancellation_actor', 'customer'
  );
END;
$function$
;

CREATE OR REPLACE FUNCTION public.customer_submit_payment_transaction(p_order_id bigint, p_slip_path text, p_customer_note text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
  FROM public.orders
  WHERE id = p_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'ไม่พบคำสั่งซื้อ';
  END IF;

  IF v_status <> 'awaiting_payment' THEN
    RAISE EXCEPTION 'คำสั่งซื้อนี้ยังไม่อยู่ในสถานะรอชำระเงิน';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.payment_submissions
    WHERE order_id = p_order_id AND review_status IN ('pending','approved')
  ) THEN
    RAISE EXCEPTION 'คุณส่งสลิปแล้ว กรุณารอร้านตรวจสอบก่อนค่ะ';
  END IF;

  INSERT INTO public.payment_submissions (
    order_id, slip_path, review_status, customer_note
  ) VALUES (
    p_order_id, p_slip_path, 'pending', NULLIF(TRIM(p_customer_note), '')
  )
  RETURNING id, submitted_at INTO v_submission_id, v_submitted_at;

  RETURN jsonb_build_object(
    'success', true,
    'submission_id', v_submission_id,
    'submitted_at', v_submitted_at,
    'review_status', 'pending'
  );
END;
$function$
;
