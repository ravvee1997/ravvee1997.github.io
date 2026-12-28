-- Owner-approved application of customer re-planning and stock replacement work.
-- This function is called only by the owner-authenticated production-planner Edge Function.

CREATE OR REPLACE FUNCTION public.apply_production_replacement_plan(
  p_plan_id bigint,
  p_apply_customer boolean DEFAULT false,
  p_apply_stock boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_plan public.production_replacement_plans%ROWTYPE;
  v_po record;
  v_customer_id bigint;
  v_preview jsonb;
  v_booking jsonb;
  v_customer_ids bigint[] := ARRAY[]::bigint[];
  v_customer_results jsonb := '[]'::jsonb;
  v_recommendation jsonb;
  v_updated_recommendations jsonb := '[]'::jsonb;
  v_stock_result jsonb;
  v_stock_booking jsonb;
  v_stock_batches jsonb := '[]'::jsonb;
  v_pending_ids bigint[] := ARRAY[]::bigint[];
  v_completed_count integer := 0;
  v_created_stock_count integer := 0;
  v_has_manual_review boolean := false;
  v_customer_status text;
  v_stock_status text;
BEGIN
  IF COALESCE(auth.jwt()->>'role', '') <> 'service_role' THEN
    RAISE EXCEPTION 'unauthorized';
  END IF;

  IF NOT COALESCE(p_apply_customer, false)
     AND NOT COALESCE(p_apply_stock, false) THEN
    RAISE EXCEPTION 'replacement_plan_action_required';
  END IF;

  SELECT *
    INTO v_plan
  FROM public.production_replacement_plans
  WHERE id = p_plan_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'replacement_plan_not_found';
  END IF;

  IF v_plan.status NOT IN ('pending_review', 'partially_applied') THEN
    RETURN jsonb_build_object(
      'success', false,
      'reason', 'replacement_plan_not_reviewable',
      'status', v_plan.status
    );
  END IF;

  v_customer_status := v_plan.customer_replan_status;
  v_stock_status := v_plan.stock_recommendations_status;

  -- Customer orders are scheduled first. Only paid/confirmed orders are eligible;
  -- orders awaiting payment remain untouched until the payment workflow advances them.
  IF p_apply_customer AND v_customer_status IN ('pending', 'failed') THEN
    FOR v_po IN
      SELECT po.id, po.due_date, po.created_at, o.status AS order_status
      FROM public.production_orders po
      JOIN public.orders o ON o.id = po.order_id
      WHERE po.id = ANY(COALESCE(v_plan.customer_replan_order_ids, ARRAY[]::bigint[]))
        AND po.production_kind = 'customer'
        AND o.status IN ('payment_confirmed', 'preparing')
        AND po.production_status IN ('pending', 'planned', 'in_progress')
        AND NOT EXISTS (
          SELECT 1
          FROM public.production_schedule_entries e
          WHERE e.production_order_id = po.id
            AND e.entry_status IN ('planned', 'in_progress', 'completed')
        )
        AND NOT EXISTS (
          SELECT 1 FROM public.production_tasks t
          WHERE t.production_order_id = po.id AND t.task_status <> 'pending'
        )
        AND NOT EXISTS (
          SELECT 1 FROM public.production_workpieces w
          WHERE w.production_order_id = po.id AND w.workpiece_status <> 'pending'
        )
      ORDER BY po.due_date NULLS LAST, po.created_at, po.id
    LOOP
      v_preview := public.preview_production_schedule(v_po.id);
      IF COALESCE((v_preview->>'ready')::boolean, false) IS NOT TRUE THEN
        UPDATE public.production_replacement_plans
        SET customer_replan_status = 'failed',
            customer_replan_result = jsonb_build_object(
              'reason', 'schedule_not_ready',
              'production_order_id', v_po.id,
              'order_status', v_po.order_status,
              'preview', v_preview
            ),
            updated_at = now()
        WHERE id = p_plan_id;

        RETURN jsonb_build_object(
          'success', false,
          'reason', 'customer_schedule_not_ready',
          'production_order_id', v_po.id,
          'preview', v_preview
        );
      END IF;

      v_customer_ids := array_append(v_customer_ids, v_po.id);
    END LOOP;

    IF cardinality(v_customer_ids) = 0
       AND cardinality(COALESCE(v_plan.customer_replan_order_ids, ARRAY[]::bigint[])) > 0 THEN
      IF EXISTS (
        SELECT 1
        FROM public.production_orders po
        JOIN public.orders o ON o.id = po.order_id
        WHERE po.id = ANY(COALESCE(v_plan.customer_replan_order_ids, ARRAY[]::bigint[]))
          AND o.status IN ('payment_confirmed', 'preparing')
          AND (
            EXISTS (
              SELECT 1 FROM public.production_schedule_entries e
              WHERE e.production_order_id = po.id
                AND e.entry_status IN ('planned', 'in_progress', 'completed')
            )
            OR EXISTS (
              SELECT 1 FROM public.production_tasks t
              WHERE t.production_order_id = po.id AND t.task_status <> 'pending'
            )
            OR EXISTS (
              SELECT 1 FROM public.production_workpieces w
              WHERE w.production_order_id = po.id AND w.workpiece_status <> 'pending'
            )
          )
      ) THEN
        v_customer_status := 'completed';
        v_customer_results := jsonb_build_object(
          'reason', 'already_scheduled_or_started',
          'note', 'ออเดอร์ที่ยังต้องผลิตมีตารางหรือเริ่มทำงานแล้ว จึงไม่สร้างงานซ้ำ'
        );
      ELSE
        v_customer_status := 'failed';
        v_customer_results := jsonb_build_object(
          'reason', 'no_eligible_customer_orders',
          'note', 'ออเดอร์ที่รอจัดตารางอาจยังไม่ยืนยันการชำระเงิน'
        );
      END IF;
    ELSE
      FOREACH v_customer_id IN ARRAY v_customer_ids LOOP
        v_booking := public.book_production_schedule(v_customer_id);
        IF COALESCE((v_booking->>'success')::boolean, false) IS NOT TRUE THEN
          RAISE EXCEPTION 'customer_schedule_booking_failed:%', v_booking::text;
        END IF;
        v_customer_results := v_customer_results || jsonb_build_array(v_booking);
      END LOOP;
      v_customer_status := CASE
        WHEN cardinality(COALESCE(v_plan.customer_replan_order_ids, ARRAY[]::bigint[])) = 0
          THEN 'no_work'
        ELSE 'completed'
      END;
    END IF;

    UPDATE public.production_replacement_plans
    SET customer_replan_status = v_customer_status,
        customer_replan_result = v_customer_results,
        updated_at = now()
    WHERE id = p_plan_id;
  END IF;

  -- Stock replacements are separate from customer demand and are only created
  -- after explicit owner approval. Each plan row is locked, preventing duplicate
  -- batch creation from concurrent clicks.
  IF p_apply_stock AND v_stock_status = 'pending' THEN
    FOR v_recommendation IN
      SELECT value
      FROM jsonb_array_elements(COALESCE(v_plan.stock_recommendations, '[]'::jsonb))
    LOOP
      IF v_recommendation->>'status' = 'proposed'
         AND COALESCE(v_recommendation->>'source_kind', 'customer') = 'customer'
         AND COALESCE((v_recommendation->>'quantity_to_produce')::integer, 0) > 0 THEN
        IF NOT EXISTS (
          SELECT 1
          FROM public.flowers f
          WHERE f.slug = v_recommendation->>'product_slug'
            AND f.is_active = true
            AND f.colors ? (v_recommendation->>'color')
            AND EXISTS (
              SELECT 1
              FROM jsonb_array_elements(COALESCE(f.sizes, '[]'::jsonb)) AS size_options(size_option)
              WHERE size_option->>'name' = v_recommendation->>'size'
            )
        ) OR NOT EXISTS (
          SELECT 1
          FROM public.production_settings ps
          WHERE ps.product_slug = v_recommendation->>'product_slug'
            AND ps.size = v_recommendation->>'size'
            AND ps.is_active = true
        ) THEN
          RAISE EXCEPTION 'replacement_product_configuration_changed';
        END IF;

        v_stock_result := public.create_production_stock_batch(
          v_recommendation->>'product_slug',
          v_recommendation->>'size',
          COALESCE(v_recommendation->>'color', ''),
          (v_recommendation->>'quantity_to_produce')::integer,
          'ผลิตทดแทนจากออเดอร์ที่ยกเลิก ' || v_plan.source_order_number ||
            ' · Replacement Plan #' || v_plan.id
        );

        IF COALESCE((v_stock_result->>'success')::boolean, false) IS NOT TRUE THEN
          RAISE EXCEPTION 'replacement_stock_batch_creation_failed:%', v_stock_result::text;
        END IF;

        v_stock_booking := public.book_production_schedule(
          (v_stock_result->>'production_order_id')::bigint
        );

        v_recommendation := v_recommendation || jsonb_build_object(
          'status', 'created',
          'stock_batch_id', (v_stock_result->>'stock_batch_id')::bigint,
          'production_order_id', (v_stock_result->>'production_order_id')::bigint,
          'schedule_result', v_stock_booking
        );

        v_created_stock_count := v_created_stock_count + 1;
        v_stock_batches := v_stock_batches || jsonb_build_array(v_stock_result);
      ELSIF v_recommendation->>'status' IN ('manual_review', 'proposed') THEN
        v_recommendation := v_recommendation || jsonb_build_object('status', 'manual_review');
        v_has_manual_review := true;
      END IF;

      v_updated_recommendations := v_updated_recommendations || jsonb_build_array(v_recommendation);
    END LOOP;

    v_stock_status := CASE
      WHEN v_has_manual_review THEN 'pending'
      WHEN v_created_stock_count > 0 THEN 'created'
      ELSE 'no_work'
    END;

    UPDATE public.production_replacement_plans
    SET stock_recommendations = v_updated_recommendations,
        stock_recommendations_status = v_stock_status,
        updated_at = now()
    WHERE id = p_plan_id;
  END IF;

  -- Recompute the owner-decision list from the source order instead of trusting
  -- an older array snapshot; this also removes legacy NULL array elements.
  SELECT
    COALESCE(
      array_agg(w.id ORDER BY w.id) FILTER (WHERE w.stock_decision_status = 'pending_owner_decision'),
      ARRAY[]::bigint[]
    ),
    count(*) FILTER (WHERE w.workpiece_status = 'completed')::integer
  INTO v_pending_ids, v_completed_count
  FROM public.production_workpieces w
  JOIN public.production_orders po ON po.id = w.production_order_id
  WHERE po.order_id = v_plan.source_order_id;

  UPDATE public.production_replacement_plans
  SET pending_stock_decision_workpiece_ids = v_pending_ids,
      completed_workpieces = v_completed_count,
      approved_by = COALESCE(approved_by, '3ee2f38f-0070-476f-b8fc-a15d7c20816c'::uuid),
      approved_at = COALESCE(approved_at, now()),
      status = CASE
        WHEN v_customer_status IN ('completed', 'no_work')
         AND v_stock_status IN ('created', 'dismissed', 'no_work')
         AND cardinality(v_pending_ids) = 0
          THEN 'applied'
        ELSE 'partially_applied'
      END,
      applied_at = CASE
        WHEN v_customer_status IN ('completed', 'no_work')
         AND v_stock_status IN ('created', 'dismissed', 'no_work')
         AND cardinality(v_pending_ids) = 0
          THEN COALESCE(applied_at, now())
        ELSE applied_at
      END,
      updated_at = now()
  WHERE id = p_plan_id;

  RETURN jsonb_build_object(
    'success', true,
    'plan_id', p_plan_id,
    'customer_replan_status', v_customer_status,
    'customer_results', v_customer_results,
    'stock_recommendations_status', v_stock_status,
    'stock_batches', v_stock_batches,
    'pending_stock_decision_workpiece_ids', to_jsonb(v_pending_ids)
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.apply_production_replacement_plan(bigint, boolean, boolean)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.apply_production_replacement_plan(bigint, boolean, boolean)
  TO service_role;

-- The owner-only Edge Function is the only public entry point for this decision RPC.
REVOKE ALL ON FUNCTION public.decide_production_workpiece_stock(bigint, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.decide_production_workpiece_stock(bigint, text, text)
  TO service_role;


-- Remove legacy NULL elements from the owner-decision array when a decision is recorded.
CREATE OR REPLACE FUNCTION public.decide_production_workpiece_stock(
  p_workpiece_id bigint,
  p_decision text,
  p_note text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_workpiece public.production_workpieces%ROWTYPE;
  v_order_status text;
  v_actor uuid;
  v_stock_id bigint;
BEGIN
  IF p_decision NOT IN ('retain', 'discard') THEN
    RAISE EXCEPTION 'invalid_stock_decision';
  END IF;

  SELECT w.* INTO v_workpiece
  FROM public.production_workpieces w
  JOIN public.production_orders po ON po.id = w.production_order_id
  JOIN public.orders o ON o.id = po.order_id
  WHERE w.id = p_workpiece_id
  FOR UPDATE OF w;

  IF NOT FOUND THEN RAISE EXCEPTION 'workpiece_not_found'; END IF;

  SELECT o.status INTO v_order_status
  FROM public.production_orders po
  JOIN public.orders o ON o.id = po.order_id
  WHERE po.id = v_workpiece.production_order_id;

  IF v_order_status <> 'canceled'
     OR v_workpiece.workpiece_status <> 'completed'
     OR v_workpiece.stock_decision_status <> 'pending_owner_decision' THEN
    RAISE EXCEPTION 'workpiece_stock_decision_not_pending';
  END IF;

  IF v_workpiece.source_kind IN ('bouquet_component', 'product_set_component')
     OR EXISTS (
       SELECT 1 FROM public.product_set_workpiece_components
       WHERE component_workpiece_id = p_workpiece_id
     ) THEN
    RAISE EXCEPTION 'component_workpiece_not_stock_eligible';
  END IF;

  v_actor := COALESCE(auth.uid(), '3ee2f38f-0070-476f-b8fc-a15d7c20816c'::uuid);

  UPDATE public.production_workpieces
  SET stock_decision_status = p_decision,
      stock_status = CASE
        WHEN p_decision = 'discard' THEN 'rejected'
        WHEN qc_status = 'passed' THEN 'in_stock'
        ELSE 'not_eligible'
      END,
      updated_at = now()
  WHERE id = p_workpiece_id;

  IF p_decision = 'discard' THEN
    UPDATE public.finished_goods_stock
    SET stock_status = 'removed', updated_at = now()
    WHERE workpiece_id = p_workpiece_id
      AND stock_status IN ('pending_owner_decision', 'in_stock');
  ELSIF v_workpiece.qc_status = 'passed' THEN
    INSERT INTO public.finished_goods_stock (
      workpiece_id, product_name, product_slug, size, color, image_url, stock_status, source_kind
    ) VALUES (
      v_workpiece.id, v_workpiece.product_name, v_workpiece.product_slug,
      v_workpiece.size, v_workpiece.color, v_workpiece.image_url, 'in_stock',
      CASE
        WHEN v_workpiece.source_kind = 'ready_made_bouquet' THEN 'ready_made_bouquet'
        WHEN v_workpiece.source_kind = 'crafted_product' THEN 'crafted_product'
        WHEN v_workpiece.source_kind = 'product_set' THEN 'product_set'
        ELSE 'production'
      END
    )
    ON CONFLICT (workpiece_id) DO UPDATE
      SET stock_status = 'in_stock', source_kind = EXCLUDED.source_kind, updated_at = now()
    RETURNING id INTO v_stock_id;
  END IF;

  INSERT INTO public.production_workpiece_stock_decisions (
    workpiece_id, decision, note, decided_by
  ) VALUES (
    p_workpiece_id, p_decision, NULLIF(TRIM(p_note), ''), v_actor
  );

  UPDATE public.production_replacement_plans
  SET pending_stock_decision_workpiece_ids = array_remove(
        array_remove(pending_stock_decision_workpiece_ids, p_workpiece_id), NULL
      ),
      updated_at = now()
  WHERE source_order_id = (
    SELECT po.order_id
    FROM public.production_orders po
    WHERE po.id = v_workpiece.production_order_id
  );

  RETURN jsonb_build_object(
    'success', true,
    'workpiece_id', p_workpiece_id,
    'decision', p_decision,
    'stock_added', p_decision = 'retain' AND v_workpiece.qc_status = 'passed',
    'stock_id', v_stock_id
  );
END;
$function$;


-- Convert shipment-only work into internal stock/QC follow-up after cancellation.
CREATE OR REPLACE FUNCTION public.apply_production_order_cancellation_with_followup(p_order_id bigint)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_base_result jsonb;
  v_production_order_id bigint;
  v_pending_qc integer := 0;
  v_packing_canceled integer := 0;
  v_final_qc_canceled integer := 0;
  v_alerts_resolved integer := 0;
  v_canceled_entry_ids bigint[] := ARRAY[]::bigint[];
  v_canceled_final_qc_ids bigint[] := ARRAY[]::bigint[];
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'unauthorized';
  END IF;

  v_base_result := public.apply_production_order_cancellation(p_order_id);

  SELECT id INTO v_production_order_id
  FROM public.production_orders
  WHERE order_id = p_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN v_base_result;
  END IF;

  SELECT count(*)::integer INTO v_pending_qc
  FROM public.production_workpieces
  WHERE production_order_id = v_production_order_id
    AND workpiece_status IN ('in_progress', 'completed')
    AND qc_status IS DISTINCT FROM 'passed';

  IF v_pending_qc = 0 THEN
    WITH canceled_final_qc AS (
      UPDATE public.production_schedule_entries
      SET entry_status = 'canceled', updated_at = now()
      WHERE production_order_id = v_production_order_id
        AND entry_type = 'final_qc'
        AND entry_status = 'planned'
        AND NOT EXISTS (
          SELECT 1 FROM public.production_work_sessions s
          WHERE s.schedule_entry_id = production_schedule_entries.id
            AND s.ended_at IS NULL
        )
      RETURNING id
    )
    SELECT COALESCE(array_agg(id), ARRAY[]::bigint[]), count(*)::integer
      INTO v_canceled_final_qc_ids, v_final_qc_canceled
    FROM canceled_final_qc;
  END IF;

  WITH canceled_packing AS (
    UPDATE public.production_schedule_entries
    SET entry_status = 'canceled', updated_at = now()
    WHERE production_order_id = v_production_order_id
      AND entry_type = 'packing'
      AND entry_status = 'planned'
      AND NOT EXISTS (
        SELECT 1 FROM public.production_work_sessions s
        WHERE s.schedule_entry_id = production_schedule_entries.id
          AND s.ended_at IS NULL
      )
    RETURNING id
  )
  SELECT COALESCE(array_agg(id), ARRAY[]::bigint[]), count(*)::integer
    INTO v_canceled_entry_ids, v_packing_canceled
  FROM canceled_packing;

  v_canceled_entry_ids := v_canceled_entry_ids || v_canceled_final_qc_ids;

  IF cardinality(v_canceled_entry_ids) > 0 THEN
    UPDATE public.production_schedule_entries
    SET entry_status = 'canceled', updated_at = now()
    WHERE entry_type = 'safety_buffer'
      AND entry_status = 'planned'
      AND related_schedule_entry_id = ANY(v_canceled_entry_ids);
  END IF;

  UPDATE public.production_schedule_entries
  SET cancellation_origin = true, updated_at = now()
  WHERE production_order_id = v_production_order_id
    AND entry_status IN ('planned', 'in_progress', 'completed')
    AND entry_type IN ('production', 'final_qc', 'packing');

  UPDATE public.production_alerts
  SET status = 'resolved',
      resolved_at = now(),
      resolved_by = auth.uid(),
      title = 'ออเดอร์ถูกยกเลิก · ปิดแผนส่งลูกค้า',
      message = 'ไม่ต้องจัดส่งลูกค้าแล้ว งานที่เริ่มผลิตจะทำต่อและผ่าน QC ก่อนพิจารณาสต็อก',
      details = COALESCE(details, '{}'::jsonb) || jsonb_build_object(
        'resolved_reason', 'customer_order_canceled',
        'resolved_at', now()
      ),
      updated_at = now()
  WHERE production_order_id = v_production_order_id
    AND status = 'open'
    AND alert_key LIKE 'schedule_decision:%';

  GET DIAGNOSTICS v_alerts_resolved = ROW_COUNT;

  RETURN COALESCE(v_base_result, '{}'::jsonb) || jsonb_build_object(
    'packing_entries_canceled', v_packing_canceled,
    'final_qc_entries_canceled', v_final_qc_canceled,
    'shipment_alerts_resolved', v_alerts_resolved,
    'retained_workpiece_qc_pending', v_pending_qc
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.apply_production_order_cancellation_with_followup(bigint)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.apply_production_order_cancellation_with_followup(bigint)
  TO service_role;

-- Keep the customer self-cancel payment-proof guard in the tracked migration history.
CREATE OR REPLACE FUNCTION public.customer_cancel_order_transaction(
  p_order_id bigint,
  p_reason text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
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

  PERFORM public.apply_production_order_cancellation_with_followup(p_order_id);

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
$function$;

REVOKE ALL ON FUNCTION public.customer_cancel_order_transaction(bigint, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.customer_cancel_order_transaction(bigint, text)
  TO service_role;


-- A payment-confirmed order must have an explicitly approved latest payment proof.
CREATE OR REPLACE FUNCTION public.admin_update_order_status_transaction(
  p_order_id bigint,
  p_status text,
  p_note text DEFAULT NULL,
  p_image_url text DEFAULT NULL,
  p_is_customer_visible boolean DEFAULT true,
  p_image_urls text[]
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_order_id bigint;
  v_history_id bigint;
  v_note text;
  v_current_status text;
  v_latest_payment_review_status text;
BEGIN
  IF p_status NOT IN (
    'confirmed','awaiting_payment','payment_confirmed','preparing',
    'quality_check','packed','shipped','delivered','canceled'
  ) THEN
    RAISE EXCEPTION 'สถานะคำสั่งซื้อไม่ถูกต้อง';
  END IF;

  IF p_status = 'canceled' AND NULLIF(TRIM(p_note), '') IS NULL THEN
    RAISE EXCEPTION 'กรุณาระบุเหตุผลในการยกเลิกคำสั่งซื้อ';
  END IF;

  IF COALESCE(array_length(p_image_urls, 1), 0) > 5 THEN
    RAISE EXCEPTION 'แนบรูปภาพได้สูงสุด 5 รูป';
  END IF;

  v_note := NULLIF(TRIM(p_note), '');

  SELECT status INTO v_current_status
  FROM public.orders
  WHERE id = p_order_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'ไม่พบคำสั่งซื้อ';
  END IF;

  IF p_status = 'payment_confirmed' THEN
    SELECT ps.review_status
      INTO v_latest_payment_review_status
    FROM public.payment_submissions ps
    WHERE ps.order_id = p_order_id
    ORDER BY ps.submitted_at DESC, ps.id DESC
    LIMIT 1;

    IF v_latest_payment_review_status IS DISTINCT FROM 'approved' THEN
      RAISE EXCEPTION 'กรุณาตรวจสอบและยืนยันหลักฐานการชำระเงินก่อน';
    END IF;
  END IF;

  IF p_status = 'canceled' THEN
    PERFORM public.apply_production_order_cancellation_with_followup(p_order_id);
  END IF;

  UPDATE public.orders
  SET status = p_status, updated_at = now()
  WHERE id = p_order_id
  RETURNING id INTO v_order_id;

  IF v_order_id IS NULL THEN
    RAISE EXCEPTION 'ไม่พบคำสั่งซื้อ';
  END IF;

  INSERT INTO public.order_status_history (
    order_id, status, note, image_url, is_customer_visible
  ) VALUES (
    p_order_id, p_status, v_note, NULLIF(TRIM(p_image_url), ''), p_is_customer_visible
  )
  RETURNING id INTO v_history_id;

  INSERT INTO public.order_status_images (history_id, image_url, display_order)
  SELECT v_history_id, image_path, image_order::integer
  FROM unnest(COALESCE(p_image_urls, ARRAY[]::text[]))
       WITH ORDINALITY AS images(image_path, image_order);

  RETURN jsonb_build_object(
    'success', true, 'order_id', v_order_id, 'history_id', v_history_id, 'status', p_status
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.admin_review_payment_submission_transaction(
  p_submission_id bigint,
  p_decision text,
  p_admin_note text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_submission public.payment_submissions%ROWTYPE;
  v_order_status text;
  v_note text;
  v_result jsonb;
BEGIN
  IF p_decision NOT IN ('approve', 'reject') THEN
    RAISE EXCEPTION 'invalid_payment_review_decision';
  END IF;

  v_note := NULLIF(TRIM(p_admin_note), '');
  IF p_decision = 'reject' AND v_note IS NULL THEN
    RAISE EXCEPTION 'กรุณาระบุเหตุผลในการปฏิเสธหลักฐาน';
  END IF;

  SELECT ps, o.status
    INTO v_submission, v_order_status
  FROM public.payment_submissions ps
  JOIN public.orders o ON o.id = ps.order_id
  WHERE ps.id = p_submission_id
  FOR UPDATE OF ps, o;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'ไม่พบหลักฐานการชำระเงิน';
  END IF;

  IF v_order_status <> 'awaiting_payment'
     OR v_submission.review_status <> 'pending' THEN
    RAISE EXCEPTION 'หลักฐานนี้ไม่อยู่ในสถานะรอตรวจสอบ';
  END IF;

  IF v_submission.amendment_id IS NOT NULL THEN
    RAISE EXCEPTION 'หลักฐานนี้เป็นของคำขอแก้ไข กรุณาตรวจสอบในส่วนคำขอแก้ไข';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.payment_submissions newer
    WHERE newer.order_id = v_submission.order_id
      AND (newer.submitted_at, newer.id) > (v_submission.submitted_at, v_submission.id)
  ) THEN
    RAISE EXCEPTION 'มีหลักฐานฉบับใหม่กว่า กรุณาตรวจสอบรายการล่าสุด';
  END IF;

  UPDATE public.payment_submissions
  SET review_status = CASE WHEN p_decision = 'approve' THEN 'approved' ELSE 'rejected' END,
      admin_note = v_note,
      reviewed_at = now()
  WHERE id = p_submission_id;

  IF p_decision = 'approve' THEN
    v_result := public.admin_update_order_status_transaction(
      v_submission.order_id,
      'payment_confirmed',
      'ร้านตรวจสอบและยืนยันหลักฐานการชำระเงินแล้ว' ||
        CASE WHEN v_note IS NOT NULL THEN ' · ' || v_note ELSE '' END,
      NULL,
      true,
      ARRAY[]::text[]
    );
  ELSE
    INSERT INTO public.order_status_history (
      order_id, status, note, is_customer_visible
    ) VALUES (
      v_submission.order_id,
      'awaiting_payment',
      'ร้านไม่สามารถยืนยันหลักฐานการชำระเงินได้: ' || v_note,
      true
    );
    v_result := jsonb_build_object(
      'success', true,
      'order_id', v_submission.order_id,
      'submission_id', p_submission_id,
      'status', 'awaiting_payment'
    );
  END IF;

  RETURN v_result || jsonb_build_object(
    'submission_id', p_submission_id,
    'review_status', CASE WHEN p_decision = 'approve' THEN 'approved' ELSE 'rejected' END
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.admin_update_order_status_transaction(bigint, text, text, text, boolean, text[])
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_update_order_status_transaction(bigint, text, text, text, boolean, text[])
  TO service_role;

REVOKE ALL ON FUNCTION public.admin_review_payment_submission_transaction(bigint, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_review_payment_submission_transaction(bigint, text, text)
  TO service_role;


-- Preserve the older five-argument RPC signature as a guarded wrapper.
CREATE OR REPLACE FUNCTION public.admin_update_order_status_transaction(
  p_order_id bigint,
  p_status text,
  p_note text,
  p_image_url text,
  p_is_customer_visible boolean
)
RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT public.admin_update_order_status_transaction(
    p_order_id, p_status, p_note, p_image_url, p_is_customer_visible, ARRAY[]::text[]
  );
$function$;

REVOKE ALL ON FUNCTION public.admin_update_order_status_transaction(bigint, text, text, text, boolean)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_update_order_status_transaction(bigint, text, text, text, boolean)
  TO service_role;


-- Serialize customer payment-proof submissions with cancellation on the order row.
CREATE OR REPLACE FUNCTION public.customer_submit_payment_transaction(
  p_order_id bigint,
  p_slip_path text,
  p_customer_note text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_status text;
  v_submission_id bigint;
  v_submitted_at timestamptz;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'unauthorized';
  END IF;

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
    WHERE order_id = p_order_id
      AND review_status IN ('pending','approved')
      AND amendment_id IS NULL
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
$function$;

REVOKE ALL ON FUNCTION public.customer_submit_payment_transaction(bigint, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.customer_submit_payment_transaction(bigint, text, text)
  TO service_role;


-- Keep replacement-plan decision arrays free of NULL placeholders.
CREATE OR REPLACE FUNCTION public.populate_production_replacement_plan_stock_decisions()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $function$
DECLARE
  v_po_id bigint;
BEGIN
  SELECT id INTO v_po_id
  FROM public.production_orders
  WHERE order_id = NEW.source_order_id;

  IF v_po_id IS NOT NULL THEN
    SELECT
      count(*) FILTER (WHERE id IS NOT NULL)::integer,
      COALESCE(
        array_agg(id ORDER BY id) FILTER (WHERE id IS NOT NULL),
        ARRAY[]::bigint[]
      )
    INTO NEW.completed_workpieces, NEW.pending_stock_decision_workpiece_ids
    FROM public.production_workpieces
    WHERE production_order_id = v_po_id
      AND stock_decision_status = 'pending_owner_decision';
  END IF;

  RETURN NEW;
END;
$function$;

-- Repair previously created plans that contain a NULL placeholder in the decision array.
UPDATE public.production_replacement_plans rp
SET completed_workpieces = COALESCE((
      SELECT count(*)::integer
      FROM public.production_workpieces w
      JOIN public.production_orders po ON po.id = w.production_order_id
      WHERE po.order_id = rp.source_order_id
        AND w.stock_decision_status = 'pending_owner_decision'
    ), 0),
    pending_stock_decision_workpiece_ids = COALESCE((
      SELECT array_agg(w.id ORDER BY w.id) FILTER (WHERE w.id IS NOT NULL)
      FROM public.production_workpieces w
      JOIN public.production_orders po ON po.id = w.production_order_id
      WHERE po.order_id = rp.source_order_id
        AND w.stock_decision_status = 'pending_owner_decision'
    ), ARRAY[]::bigint[]);
