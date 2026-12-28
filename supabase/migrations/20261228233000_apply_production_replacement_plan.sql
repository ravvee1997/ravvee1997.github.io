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
          'note', 'ยังไม่มีออเดอร์ลูกค้าที่พร้อมจัดตาราง อาจมีออเดอร์รอยืนยันชำระเงินหรือมีการเปลี่ยนสถานะ'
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

CREATE OR REPLACE FUNCTION public.reconcile_canceled_production_order_followup(p_order_id bigint)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_production_order_id bigint;
  v_pending_qc integer := 0;
  v_packing_canceled integer := 0;
  v_final_qc_canceled integer := 0;
  v_alerts_resolved integer := 0;
  v_canceled_entry_ids bigint[] := ARRAY[]::bigint[];
  v_canceled_final_qc_ids bigint[] := ARRAY[]::bigint[];
BEGIN
  SELECT po.id INTO v_production_order_id
  FROM public.production_orders po
  JOIN public.orders o ON o.id = po.order_id
  WHERE po.order_id = p_order_id
    AND o.status = 'canceled'
  FOR UPDATE OF po;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('production_order_found', false);
  END IF;

  SELECT count(*)::integer INTO v_pending_qc
  FROM public.production_workpieces
  WHERE production_order_id = v_production_order_id
    AND workpiece_status IN ('pending', 'in_progress', 'completed')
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

  UPDATE public.production_orders po
  SET production_status = CASE
    WHEN NOT EXISTS (
      SELECT 1 FROM public.production_workpieces w
      WHERE w.production_order_id = po.id AND w.workpiece_status <> 'canceled'
    ) THEN 'canceled'
    WHEN NOT EXISTS (
      SELECT 1 FROM public.production_tasks t
      WHERE t.production_order_id = po.id
        AND t.task_status NOT IN ('completed','skipped')
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.production_workpieces w
      WHERE w.production_order_id = po.id
        AND w.workpiece_status <> 'canceled'
        AND (w.workpiece_status <> 'completed' OR w.qc_status <> 'passed')
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.production_schedule_entries e
      WHERE e.production_order_id = po.id
        AND e.entry_type IN ('final_qc','packing')
        AND e.entry_status IN ('planned','in_progress')
    ) THEN 'completed'
    ELSE 'in_progress'
  END,
  updated_at = now()
  WHERE po.id = v_production_order_id;

  RETURN jsonb_build_object(
    'production_order_found', true,
    'packing_entries_canceled', v_packing_canceled,
    'final_qc_entries_canceled', v_final_qc_canceled,
    'shipment_alerts_resolved', v_alerts_resolved,
    'retained_workpiece_qc_pending', v_pending_qc
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.reconcile_canceled_production_order_followup(bigint)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reconcile_canceled_production_order_followup(bigint)
  TO service_role;

CREATE OR REPLACE FUNCTION public.apply_production_order_cancellation_with_followup(p_order_id bigint)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_base_result jsonb;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'unauthorized';
  END IF;

  v_base_result := public.apply_production_order_cancellation(p_order_id);
  RETURN COALESCE(v_base_result, '{}'::jsonb);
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

  PERFORM public.reconcile_canceled_production_order_followup(p_order_id);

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

  IF p_status = 'canceled' THEN
    PERFORM public.reconcile_canceled_production_order_followup(p_order_id);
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
      count(*) FILTER (WHERE workpiece_status = 'completed')::integer,
      COALESCE(
        array_agg(id ORDER BY id) FILTER (WHERE stock_decision_status = 'pending_owner_decision' AND id IS NOT NULL),
        ARRAY[]::bigint[]
      )
    INTO NEW.completed_workpieces, NEW.pending_stock_decision_workpiece_ids
    FROM public.production_workpieces
    WHERE production_order_id = v_po_id;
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
        AND w.workpiece_status = 'completed'
    ), 0),
    pending_stock_decision_workpiece_ids = COALESCE((
      SELECT array_agg(w.id ORDER BY w.id) FILTER (WHERE w.id IS NOT NULL)
      FROM public.production_workpieces w
      JOIN public.production_orders po ON po.id = w.production_order_id
      WHERE po.order_id = rp.source_order_id
        AND w.stock_decision_status = 'pending_owner_decision'
    ), ARRAY[]::bigint[]);


-- Canceled customer orders have no customer ship-by; their rework is internal completion/QC work.
CREATE OR REPLACE FUNCTION private.calculate_production_rework_plan(p_workpiece_id bigint, p_task_id bigint, p_rework_minutes integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_workpiece public.production_workpieces%ROWTYPE;
  v_task public.production_tasks%ROWTYPE;
  v_order public.production_orders%ROWTYPE;
  v_customer_order_status text;
  v_qc public.production_workpiece_quality_checks%ROWTYPE;
  v_transit_days integer:=0;
  v_area_matches integer:=0;
  v_ship_by date;
  v_latest date;
  v_today date:=(now() AT TIME ZONE 'Asia/Bangkok')::date;
  v_final_qc_id bigint;
  v_final_qc_minutes integer;
  v_packing_id bigint;
  v_packing_minutes integer;
  v_support_start date;
  v_day record;
  v_support record;
  v_existing_used integer;
  v_local_used integer;
  v_remaining integer;
  v_work_done integer:=0;
  v_buffer_total integer;
  v_buffer_done integer:=0;
  v_low integer;
  v_high integer;
  v_mid integer;
  v_chunk integer;
  v_buffer_delta integer;
  v_candidate_buffer integer;
  v_sequence integer;
  v_db_sequence integer;
  v_plan_sequence integer;
  v_entries jsonb:='[]'::jsonb;
  v_support_moves jsonb:='[]'::jsonb;
  v_daily jsonb:='[]'::jsonb;
  v_blockers jsonb:='[]'::jsonb;
  v_usage jsonb:='{}'::jsonb;
  v_last_work_date date;
  v_found boolean;
  v_needed integer;
  v_transit_warning text;
  v_entry_index integer;
BEGIN
  IF auth.uid() IS DISTINCT FROM '3ee2f38f-0070-476f-b8fc-a15d7c20816c'::uuid THEN RAISE EXCEPTION 'unauthorized'; END IF;
  IF p_rework_minutes IS NULL OR p_rework_minutes<=0 THEN RAISE EXCEPTION 'invalid_rework_minutes'; END IF;

  SELECT * INTO v_workpiece FROM public.production_workpieces WHERE id=p_workpiece_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'workpiece_not_found'; END IF;
  SELECT * INTO v_task FROM public.production_tasks WHERE id=p_task_id AND workpiece_id=p_workpiece_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'rework_task_not_found'; END IF;
  SELECT * INTO v_order FROM public.production_orders WHERE id=v_workpiece.production_order_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'production_order_not_found'; END IF;
  IF v_order.production_kind='customer' AND v_order.order_id IS NOT NULL THEN
    SELECT status INTO v_customer_order_status
    FROM public.orders WHERE id=v_order.order_id;
  END IF;

  IF v_workpiece.qc_status NOT IN ('failed','rework') THEN RAISE EXCEPTION 'workpiece_not_qc_failed'; END IF;
  IF v_workpiece.workpiece_status<>'completed' OR v_task.task_status<>'completed' THEN
    RAISE EXCEPTION 'workpiece_or_task_not_completed';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.production_rework_cases c
    WHERE c.workpiece_id=p_workpiece_id AND c.status IN ('planned','in_progress','awaiting_recheck')
  ) THEN RAISE EXCEPTION 'rework_case_already_open'; END IF;
  IF EXISTS (
    SELECT 1 FROM public.production_work_sessions s WHERE s.production_task_id=p_task_id AND s.ended_at IS NULL
  ) OR EXISTS (
    SELECT 1 FROM public.production_schedule_entries e
    WHERE e.production_task_id=p_task_id AND e.entry_type='production' AND e.entry_status='in_progress'
  ) THEN RAISE EXCEPTION 'rework_task_has_active_timer_or_entry'; END IF;

  SELECT * INTO v_qc FROM public.production_workpiece_quality_checks
  WHERE workpiece_id=p_workpiece_id ORDER BY checked_at DESC,id DESC LIMIT 1;
  IF NOT FOUND OR v_qc.result NOT IN ('failed','rework') THEN RAISE EXCEPTION 'latest_qc_check_not_failed'; END IF;

  IF v_order.production_kind='customer' AND v_customer_order_status='canceled' THEN
    v_ship_by:=NULL;
    v_latest:=v_today+365;
    IF EXISTS (
      SELECT 1 FROM public.production_tasks t
      WHERE t.production_order_id=v_order.id AND t.id<>p_task_id AND t.task_status NOT IN ('completed','skipped')
        AND NOT EXISTS (
          SELECT 1 FROM public.production_schedule_entries e
          WHERE e.production_task_id=t.id AND e.entry_type='production'
            AND e.entry_status IN ('planned','in_progress')
        )
    ) THEN
      v_blockers:=v_blockers||jsonb_build_array('มีขั้นตอนผลิตอื่นที่ยังไม่เสร็จและยังไม่มีตารางรองรับ');
    END IF;
  ELSIF v_order.production_kind='customer' THEN
    IF v_order.order_id IS NULL OR NOT EXISTS (
      SELECT 1 FROM public.orders o WHERE o.id=v_order.order_id AND o.status IN ('confirmed','payment_confirmed','preparing')
    ) THEN RAISE EXCEPTION 'customer_order_not_active'; END IF;
    IF v_order.due_date IS NULL THEN RAISE EXCEPTION 'customer_order_due_date_missing'; END IF;

    -- Match the current transit estimate: standard 2 days, with the same destination-area warning.
    SELECT count(*)::integer INTO v_area_matches
    FROM public.shipping_area_rules r
    JOIN public.orders o ON o.id=v_order.order_id
    WHERE r.postcode=trim(coalesce(o.postcode,''))
      AND trim(r.province)=trim(coalesce(o.province,''))
      AND trim(r.district)=trim(coalesce(o.district,''))
      AND trim(r.subdistrict)=trim(coalesce(o.subdistrict,''));
    v_transit_days:=2;
    v_transit_warning:=CASE WHEN v_area_matches=1 THEN NULL ELSE 'destination_area_not_found_using_2_day_standard' END;
    v_ship_by:=v_order.due_date-v_transit_days;
    v_latest:=v_ship_by-1;

    SELECT id,planned_minutes INTO v_final_qc_id,v_final_qc_minutes
    FROM public.production_schedule_entries
    WHERE production_order_id=v_order.id AND entry_type='final_qc'
    ORDER BY id DESC LIMIT 1;
    SELECT id,planned_minutes INTO v_packing_id,v_packing_minutes
    FROM public.production_schedule_entries
    WHERE production_order_id=v_order.id AND entry_type='packing'
    ORDER BY id DESC LIMIT 1;

    IF v_final_qc_id IS NULL OR v_packing_id IS NULL THEN
      v_blockers:=v_blockers||jsonb_build_array('ไม่พบรายการ Final QC หรือ Packing ที่จองไว้');
    ELSIF EXISTS (
      SELECT 1 FROM public.production_schedule_entries
      WHERE id IN (v_final_qc_id,v_packing_id) AND entry_status<>'planned'
    ) THEN
      v_blockers:=v_blockers||jsonb_build_array('Final QC หรือ Packing เริ่มแล้ว/เสร็จแล้ว จึงเลื่อนอย่างปลอดภัยไม่ได้');
    END IF;

    IF EXISTS (
      SELECT 1 FROM public.production_tasks t
      WHERE t.production_order_id=v_order.id AND t.id<>p_task_id AND t.task_status<>'completed'
        AND NOT EXISTS (
          SELECT 1 FROM public.production_schedule_entries e
          WHERE e.production_task_id=t.id AND e.entry_type='production'
            AND e.entry_status IN ('planned','in_progress')
        )
    ) THEN
      v_blockers:=v_blockers||jsonb_build_array('มีขั้นตอนผลิตอื่นที่ยังไม่เสร็จและยังไม่มีตารางรองรับ');
    END IF;
  ELSE
    v_ship_by:=NULL;
    v_latest:=v_today+365;
  END IF;

  IF v_latest<v_today THEN
    v_blockers:=v_blockers||jsonb_build_array('เลยวัน Ship-by แล้ว ไม่สามารถจัดแผนให้ทันกำหนดส่งได้');
  END IF;
  IF jsonb_array_length(v_blockers)>0 THEN
    RETURN jsonb_build_object('ready',false,'blockers',v_blockers,'ship_by',v_ship_by,
      'latest_completion_date',v_latest,'transit_days',v_transit_days,'transit_warning',v_transit_warning,
      'entries',v_entries,'support_moves',v_support_moves,'daily_summary',v_daily);
  END IF;

  SELECT GREATEST(v_today,COALESCE(MAX(e.work_date),v_today)) INTO v_support_start
  FROM public.production_schedule_entries e
  WHERE e.production_order_id=v_order.id AND e.entry_type='production'
    AND e.production_task_id<>p_task_id AND e.entry_status<>'canceled';

  v_buffer_total:=CEIL(p_rework_minutes*0.20)::integer;

  FOR v_day IN
    SELECT c.work_date,c.capacity_minutes FROM public.production_calendar_days c
    WHERE c.work_date>=v_today AND c.work_date<=v_latest
      AND c.is_working_day=true AND c.lock_status='unlocked'
    ORDER BY c.work_date
  LOOP
    EXIT WHEN v_work_done>=p_rework_minutes;
    IF EXISTS (
      SELECT 1 FROM public.production_schedule_entries e
      WHERE e.production_task_id=p_task_id AND e.entry_type='production'
        AND e.work_date=v_day.work_date AND e.entry_status<>'canceled'
    ) THEN CONTINUE; END IF;

    SELECT COALESCE(SUM(e.planned_minutes),0)::integer INTO v_existing_used
    FROM public.production_schedule_entries e
    WHERE e.work_date=v_day.work_date AND e.entry_status<>'canceled'
      AND e.id IS DISTINCT FROM v_final_qc_id AND e.id IS DISTINCT FROM v_packing_id;
    v_local_used:=COALESCE((v_usage->>v_day.work_date::text)::integer,0);
    v_remaining:=v_day.capacity_minutes-v_existing_used-v_local_used;
    IF v_remaining<=0 THEN CONTINUE; END IF;

    v_low:=0; v_high:=p_rework_minutes-v_work_done; v_chunk:=0; v_buffer_delta:=0;
    WHILE v_low<=v_high LOOP
      v_mid:=(v_low+v_high)/2;
      v_candidate_buffer:=CASE
        WHEN v_work_done+v_mid>=p_rework_minutes THEN v_buffer_total-v_buffer_done
        ELSE FLOOR((v_work_done+v_mid)::numeric*v_buffer_total/p_rework_minutes)::integer-v_buffer_done
      END;
      IF v_mid+v_candidate_buffer<=v_remaining THEN
        v_chunk:=v_mid; v_buffer_delta:=v_candidate_buffer; v_low:=v_mid+1;
      ELSE v_high:=v_mid-1;
      END IF;
    END LOOP;
    IF v_chunk<=0 THEN CONTINUE; END IF;

    SELECT COALESCE(MAX(e.sequence_no),0) INTO v_db_sequence
    FROM public.production_schedule_entries e WHERE e.work_date=v_day.work_date;
    SELECT COALESCE(MAX((x.value->>'sequence_no')::integer),0) INTO v_plan_sequence
    FROM jsonb_array_elements(v_entries) x(value)
    WHERE x.value->>'work_date'=v_day.work_date::text;
    v_sequence:=GREATEST(v_db_sequence,v_plan_sequence)+1;
    v_entry_index:=jsonb_array_length(v_entries);
    v_entries:=v_entries||jsonb_build_array(jsonb_build_object(
      'entry_type','production','work_date',v_day.work_date,'production_task_id',p_task_id,
      'planned_minutes',v_chunk,'sequence_no',v_sequence,'safety_buffer_minutes',v_buffer_delta
    ));
    IF v_buffer_delta>0 THEN
      v_entries:=v_entries||jsonb_build_array(jsonb_build_object(
        'entry_type','safety_buffer','work_date',v_day.work_date,'production_task_id',NULL,
        'planned_minutes',v_buffer_delta,'sequence_no',v_sequence+1,'related_production_index',v_entry_index
      ));
    END IF;

    v_work_done:=v_work_done+v_chunk;
    v_buffer_done:=v_buffer_done+v_buffer_delta;
    v_usage:=jsonb_set(v_usage,ARRAY[v_day.work_date::text],to_jsonb(v_local_used+v_chunk+v_buffer_delta),true);
    v_last_work_date:=v_day.work_date;
    v_daily:=v_daily||jsonb_build_array(jsonb_build_object(
      'work_date',v_day.work_date,'capacity_minutes',v_day.capacity_minutes,
      'existing_used_minutes',v_existing_used+v_local_used,'rework_minutes',v_chunk,
      'safety_buffer_minutes',v_buffer_delta,'total_used_minutes',v_existing_used+v_local_used+v_chunk+v_buffer_delta,
      'remaining_minutes',v_remaining-v_chunk-v_buffer_delta
    ));
  END LOOP;

  IF v_work_done<p_rework_minutes OR v_buffer_done<>v_buffer_total THEN
    v_blockers:=v_blockers||jsonb_build_array('กำลังการผลิตที่ว่างไม่เพียงพอสำหรับงานแก้ไขและ Safety Buffer 20%');
  END IF;

  IF v_order.production_kind='customer'
     AND v_customer_order_status IS DISTINCT FROM 'canceled'
     AND jsonb_array_length(v_blockers)=0 THEN
    FOR v_support IN
      SELECT * FROM (
        SELECT 'final_qc'::text AS entry_type,v_final_qc_id AS entry_id,v_final_qc_minutes AS planned_minutes
        UNION ALL SELECT 'packing'::text,v_packing_id,v_packing_minutes
      ) support_rows
      ORDER BY CASE entry_type WHEN 'final_qc' THEN 1 ELSE 2 END
    LOOP
      v_needed:=COALESCE(v_support.planned_minutes,0);
      v_found:=false;
      FOR v_day IN
        SELECT c.work_date,c.capacity_minutes FROM public.production_calendar_days c
        WHERE c.work_date>=GREATEST(v_last_work_date,v_support_start)
          AND c.work_date<=v_latest AND c.is_working_day=true AND c.lock_status='unlocked'
        ORDER BY c.work_date
      LOOP
        SELECT COALESCE(SUM(e.planned_minutes),0)::integer INTO v_existing_used
        FROM public.production_schedule_entries e
        WHERE e.work_date=v_day.work_date AND e.entry_status<>'canceled'
          AND e.id IS DISTINCT FROM v_final_qc_id AND e.id IS DISTINCT FROM v_packing_id;
        v_local_used:=COALESCE((v_usage->>v_day.work_date::text)::integer,0);
        v_remaining:=v_day.capacity_minutes-v_existing_used-v_local_used;
        IF v_remaining>=v_needed THEN v_found:=true; EXIT; END IF;
      END LOOP;

      IF NOT v_found THEN
        v_blockers:=v_blockers||jsonb_build_array(
          CASE WHEN v_support.entry_type='final_qc'
            THEN 'ไม่พบกำลังการผลิตสำหรับ Final QC หลังจบงานแก้ไข'
            ELSE 'ไม่พบกำลังการผลิตสำหรับ Packing หลังจบงานแก้ไข' END
        );
        EXIT;
      END IF;

      SELECT COALESCE(MAX(e.sequence_no),0) INTO v_db_sequence
      FROM public.production_schedule_entries e WHERE e.work_date=v_day.work_date;
      SELECT COALESCE(MAX((x.value->>'sequence_no')::integer),0) INTO v_plan_sequence
      FROM jsonb_array_elements(v_entries) x(value)
      WHERE x.value->>'work_date'=v_day.work_date::text;
      SELECT GREATEST(v_db_sequence,v_plan_sequence,
        COALESCE((SELECT MAX((x.value->>'sequence_no')::integer)
          FROM jsonb_array_elements(v_support_moves) x(value)
          WHERE x.value->>'work_date'=v_day.work_date::text),0))+1
      INTO v_sequence;

      v_support_moves:=v_support_moves||jsonb_build_array(jsonb_build_object(
        'schedule_entry_id',v_support.entry_id,'entry_type',v_support.entry_type,
        'work_date',v_day.work_date,'planned_minutes',v_needed,'sequence_no',v_sequence
      ));
      v_usage:=jsonb_set(v_usage,ARRAY[v_day.work_date::text],to_jsonb(v_local_used+v_needed),true);
      v_daily:=v_daily||jsonb_build_array(jsonb_build_object(
        'work_date',v_day.work_date,'capacity_minutes',v_day.capacity_minutes,
        'existing_used_minutes',v_existing_used+v_local_used,
        CASE WHEN v_support.entry_type='final_qc' THEN 'final_qc_minutes' ELSE 'packing_minutes' END,v_needed,
        'total_used_minutes',v_existing_used+v_local_used+v_needed,
        'remaining_minutes',v_remaining-v_needed
      ));
      v_support_start:=v_day.work_date;
    END LOOP;
  END IF;

  RETURN jsonb_build_object(
    'ready',jsonb_array_length(v_blockers)=0,'blockers',v_blockers,
    'workpiece_id',p_workpiece_id,'production_task_id',p_task_id,
    'rework_minutes',p_rework_minutes,'safety_buffer_minutes',v_buffer_total,
    'ship_by',v_ship_by,'latest_completion_date',v_latest,'transit_days',v_transit_days,
    'transit_warning',v_transit_warning,'rework_end_date',v_last_work_date,
    'entries',v_entries,'support_moves',v_support_moves,'daily_summary',v_daily
  );
END;
$function$;


-- Rework entries from canceled orders remain visibly tied to cancellation follow-up.
CREATE OR REPLACE FUNCTION private.approve_production_rework(p_workpiece_id bigint, p_task_id bigint, p_rework_minutes integer, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_plan jsonb;
  v_case_id bigint;
  v_qc_id bigint;
  v_item jsonb;
  v_support jsonb;
  v_entry_id bigint;
  v_last_entry_id bigint;
  v_last_date date;
  v_expected_buffer integer:=0;
  v_minutes integer;
  v_sequence integer;
  v_actor uuid;
  v_workpiece public.production_workpieces%ROWTYPE;
  v_task public.production_tasks%ROWTYPE;
  v_customer_order_status text;
  v_cancellation_origin boolean := false;
BEGIN
  IF auth.uid() IS DISTINCT FROM '3ee2f38f-0070-476f-b8fc-a15d7c20816c'::uuid THEN RAISE EXCEPTION 'unauthorized'; END IF;
  IF NULLIF(btrim(p_reason),'') IS NULL THEN RAISE EXCEPTION 'rework_reason_required'; END IF;
  PERFORM pg_advisory_xact_lock(73192461);

  SELECT * INTO v_workpiece FROM public.production_workpieces WHERE id=p_workpiece_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'workpiece_not_found'; END IF;
  SELECT * INTO v_task FROM public.production_tasks WHERE id=p_task_id AND workpiece_id=p_workpiece_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'rework_task_not_found'; END IF;
  PERFORM 1 FROM public.production_orders WHERE id=v_workpiece.production_order_id FOR UPDATE;
  SELECT o.status INTO v_customer_order_status
  FROM public.production_orders po
  JOIN public.orders o ON o.id=po.order_id
  WHERE po.id=v_workpiece.production_order_id;
  v_cancellation_origin := v_customer_order_status='canceled';

  IF EXISTS (
    SELECT 1 FROM public.finished_goods_stock
    WHERE workpiece_id=p_workpiece_id AND stock_status IN ('reserved','sold')
  ) THEN RAISE EXCEPTION 'workpiece_stock_reserved_or_sold'; END IF;

  v_plan:=private.calculate_production_rework_plan(p_workpiece_id,p_task_id,p_rework_minutes);
  IF COALESCE((v_plan->>'ready')::boolean,false) IS NOT TRUE THEN
    RAISE EXCEPTION 'rework_schedule_not_ready: %',COALESCE(v_plan->'blockers','[]'::jsonb)::text;
  END IF;

  PERFORM c.id FROM public.production_calendar_days c
  WHERE c.work_date IN (
    SELECT (x.value->>'work_date')::date FROM jsonb_array_elements(v_plan->'entries') x(value)
    UNION
    SELECT (x.value->>'work_date')::date FROM jsonb_array_elements(v_plan->'support_moves') x(value)
  )
  ORDER BY c.work_date FOR UPDATE;

  v_plan:=private.calculate_production_rework_plan(p_workpiece_id,p_task_id,p_rework_minutes);
  IF COALESCE((v_plan->>'ready')::boolean,false) IS NOT TRUE THEN
    RAISE EXCEPTION 'rework_schedule_changed: %',COALESCE(v_plan->'blockers','[]'::jsonb)::text;
  END IF;

  SELECT id INTO v_qc_id FROM public.production_workpiece_quality_checks
  WHERE workpiece_id=p_workpiece_id ORDER BY checked_at DESC,id DESC LIMIT 1;
  v_actor:=auth.uid();

  INSERT INTO public.production_rework_cases(
    workpiece_id,production_task_id,source_qc_check_id,reason,status,
    estimated_minutes,actual_minutes,plan_snapshot,created_by,approved_by,approved_at
  ) VALUES (
    p_workpiece_id,p_task_id,v_qc_id,btrim(p_reason),'planned',
    p_rework_minutes,0,v_plan,v_actor,v_actor,now()
  ) RETURNING id INTO v_case_id;

  UPDATE public.production_tasks SET task_status='pending',completed_at=NULL,updated_at=now() WHERE id=p_task_id;
  INSERT INTO public.production_task_history(task_id,old_status,new_status,note,created_by)
  VALUES(p_task_id,'completed','pending','เปิด Rework Case #'||v_case_id||' · '||btrim(p_reason),v_actor);

  UPDATE public.production_workpieces
  SET workpiece_status='pending',
      stock_status=CASE WHEN source_kind IN ('bouquet_component','product_set_component') THEN 'not_eligible' ELSE 'rejected' END,
      updated_at=now()
  WHERE id=p_workpiece_id;
  UPDATE public.finished_goods_stock SET stock_status='removed',updated_at=now()
  WHERE workpiece_id=p_workpiece_id AND stock_status='in_stock';
  UPDATE public.production_orders SET production_status='in_progress',updated_at=now()
  WHERE id=v_workpiece.production_order_id;

  v_last_entry_id:=NULL; v_last_date:=NULL; v_expected_buffer:=0;
  FOR v_item IN
    SELECT x.value FROM jsonb_array_elements(v_plan->'entries') WITH ORDINALITY x(value,ordinality)
    ORDER BY x.ordinality
  LOOP
    IF v_item->>'entry_type'='production' THEN
      IF v_last_entry_id IS NOT NULL AND v_expected_buffer>0 THEN RAISE EXCEPTION 'rework_buffer_pair_incomplete'; END IF;
      v_minutes:=(v_item->>'planned_minutes')::integer;
      v_sequence:=(v_item->>'sequence_no')::integer;
      INSERT INTO public.production_schedule_entries(
        production_order_id,production_task_id,work_date,entry_type,planned_minutes,
        sequence_no,entry_status,is_locked,related_schedule_entry_id,cancellation_origin
      ) VALUES (
        v_workpiece.production_order_id,p_task_id,(v_item->>'work_date')::date,
        'production',v_minutes,v_sequence,'planned',false,NULL,v_cancellation_origin
      ) RETURNING id INTO v_entry_id;
      INSERT INTO public.production_rework_schedule_entries(rework_case_id,schedule_entry_id)
      VALUES(v_case_id,v_entry_id);
      v_last_entry_id:=v_entry_id;
      v_last_date:=(v_item->>'work_date')::date;
      v_expected_buffer:=COALESCE((v_item->>'safety_buffer_minutes')::integer,0);
      IF v_expected_buffer=0 THEN v_last_entry_id:=NULL; v_last_date:=NULL; END IF;
    ELSIF v_item->>'entry_type'='safety_buffer' THEN
      v_minutes:=(v_item->>'planned_minutes')::integer;
      v_sequence:=(v_item->>'sequence_no')::integer;
      IF v_last_entry_id IS NULL OR v_expected_buffer<=0 OR v_last_date IS DISTINCT FROM (v_item->>'work_date')::date
        OR v_minutes<>v_expected_buffer THEN RAISE EXCEPTION 'invalid_rework_safety_buffer'; END IF;
      INSERT INTO public.production_schedule_entries(
        production_order_id,production_task_id,work_date,entry_type,planned_minutes,
        sequence_no,entry_status,is_locked,related_schedule_entry_id,cancellation_origin
      ) VALUES (
        v_workpiece.production_order_id,NULL,(v_item->>'work_date')::date,
        'safety_buffer',v_minutes,v_sequence,'planned',false,v_last_entry_id,v_cancellation_origin
      );
      v_last_entry_id:=NULL; v_last_date:=NULL; v_expected_buffer:=0;
    ELSE
      RAISE EXCEPTION 'unsupported_rework_schedule_entry';
    END IF;
  END LOOP;
  IF v_last_entry_id IS NOT NULL OR v_expected_buffer<>0 THEN RAISE EXCEPTION 'rework_buffer_pair_incomplete'; END IF;

  FOR v_support IN SELECT x.value FROM jsonb_array_elements(v_plan->'support_moves') x(value)
  LOOP
    UPDATE public.production_schedule_entries
    SET work_date=(v_support->>'work_date')::date,
        sequence_no=(v_support->>'sequence_no')::integer,updated_at=now()
    WHERE id=(v_support->>'schedule_entry_id')::bigint
      AND entry_type=v_support->>'entry_type' AND entry_status='planned';
    IF NOT FOUND THEN RAISE EXCEPTION 'rework_support_entry_changed'; END IF;
  END LOOP;

  -- Same lock/unlock behavior as lock_full_production_days(), without its service-role-only gate.
  WITH daily_usage AS (
    SELECT d.id,d.capacity_minutes,COALESCE(SUM(e.planned_minutes),0) AS used_minutes
    FROM public.production_calendar_days d
    LEFT JOIN public.production_schedule_entries e
      ON e.work_date=d.work_date AND e.entry_status<>'canceled'
    WHERE d.is_working_day=true
    GROUP BY d.id,d.capacity_minutes
  )
  UPDATE public.production_calendar_days d
  SET lock_status='locked',lock_reason='capacity_full',locked_by=NULL,locked_at=now(),updated_at=now()
  FROM daily_usage u
  WHERE d.id=u.id AND u.used_minutes>=u.capacity_minutes
    AND (d.lock_status='unlocked' OR d.lock_reason='capacity_full');

  WITH daily_usage AS (
    SELECT d.id,d.capacity_minutes,COALESCE(SUM(e.planned_minutes),0) AS used_minutes
    FROM public.production_calendar_days d
    LEFT JOIN public.production_schedule_entries e
      ON e.work_date=d.work_date AND e.entry_status<>'canceled'
    GROUP BY d.id,d.capacity_minutes
  )
  UPDATE public.production_calendar_days d
  SET lock_status='unlocked',lock_reason=NULL,locked_by=NULL,locked_at=NULL,updated_at=now()
  FROM daily_usage u
  WHERE d.id=u.id AND d.lock_status='locked' AND d.lock_reason='capacity_full'
    AND u.used_minutes<d.capacity_minutes;

  RETURN jsonb_build_object('success',true,'rework_case_id',v_case_id,
    'workpiece_id',p_workpiece_id,'production_task_id',p_task_id,'status','planned','plan',v_plan);
END;
$function$;


-- QC of canceled customer work requires explicit owner stock approval.
CREATE OR REPLACE FUNCTION public.record_production_workpiece_qc(p_workpiece_id bigint, p_result text, p_note text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_workpiece public.production_workpieces%ROWTYPE;
  v_actor uuid;
  v_stock_id bigint;
  v_component_count integer := 0;
  v_unpassed_component_count integer := 0;
  v_is_product_set_child boolean := false;
  v_customer_order_status text;
  v_requires_owner_decision boolean := false;
  v_canceled_final_qc_ids bigint[] := ARRAY[]::bigint[];
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'unauthorized'; END IF;
  IF p_result NOT IN ('passed','failed','rework') THEN RAISE EXCEPTION 'invalid_qc_result'; END IF;
  IF p_result <> 'passed' AND EXISTS (
    SELECT 1 FROM public.finished_goods_stock
    WHERE workpiece_id=p_workpiece_id AND stock_status IN ('reserved','sold')
  ) THEN RAISE EXCEPTION 'workpiece_stock_reserved_or_sold'; END IF;

  SELECT * INTO v_workpiece FROM public.production_workpieces
  WHERE id=p_workpiece_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'workpiece_not_found'; END IF;

  IF NOT EXISTS(SELECT 1 FROM public.production_tasks WHERE workpiece_id=p_workpiece_id) THEN
    RAISE EXCEPTION 'workpiece_has_no_production_tasks';
  END IF;
  IF EXISTS(SELECT 1 FROM public.production_tasks WHERE workpiece_id=p_workpiece_id AND task_status<>'completed') THEN
    RAISE EXCEPTION 'workpiece_production_not_completed';
  END IF;
  IF v_workpiece.product_name IS NULL OR v_workpiece.product_slug IS NULL OR v_workpiece.size IS NULL THEN
    RAISE EXCEPTION 'workpiece_product_snapshot_missing';
  END IF;

  IF v_workpiece.source_kind='bouquet_component' AND NOT EXISTS(
    SELECT 1 FROM public.ready_made_bouquet_workpiece_components WHERE component_workpiece_id=p_workpiece_id
  ) THEN RAISE EXCEPTION 'bouquet_component_parent_missing'; END IF;

  IF v_workpiece.source_kind='ready_made_bouquet' THEN
    SELECT COUNT(*)::integer INTO v_component_count
    FROM public.ready_made_bouquet_workpiece_components WHERE bouquet_workpiece_id=p_workpiece_id;
    IF v_component_count=0 THEN RAISE EXCEPTION 'bouquet_components_missing'; END IF;
    SELECT COUNT(*)::integer INTO v_unpassed_component_count
    FROM public.ready_made_bouquet_workpiece_components link
    JOIN public.production_workpieces component ON component.id=link.component_workpiece_id
    WHERE link.bouquet_workpiece_id=p_workpiece_id
      AND (component.workpiece_status<>'completed' OR component.qc_status<>'passed');
    IF v_unpassed_component_count>0 THEN RAISE EXCEPTION 'bouquet_components_not_qc_passed'; END IF;
  END IF;

  IF v_workpiece.source_kind='product_set' THEN
    SELECT COUNT(*)::integer INTO v_component_count
    FROM public.product_set_workpiece_components WHERE product_set_workpiece_id=p_workpiece_id;
    IF v_component_count=0 THEN RAISE EXCEPTION 'product_set_components_missing'; END IF;
    SELECT COUNT(*)::integer INTO v_unpassed_component_count
    FROM public.product_set_workpiece_components link
    JOIN public.production_workpieces component ON component.id=link.component_workpiece_id
    WHERE link.product_set_workpiece_id=p_workpiece_id
      AND (component.workpiece_status<>'completed' OR component.qc_status<>'passed');
    IF v_unpassed_component_count>0 THEN RAISE EXCEPTION 'product_set_components_not_qc_passed'; END IF;
  END IF;

  SELECT EXISTS(
    SELECT 1 FROM public.product_set_workpiece_components
    WHERE component_workpiece_id=p_workpiece_id
  ) INTO v_is_product_set_child;
  SELECT o.status INTO v_customer_order_status
  FROM public.production_orders po
  JOIN public.orders o ON o.id=po.order_id
  WHERE po.id=v_workpiece.production_order_id;
  v_requires_owner_decision :=
    v_customer_order_status='canceled'
    AND v_workpiece.source_kind NOT IN ('bouquet_component','product_set_component')
    AND NOT v_is_product_set_child
    AND v_workpiece.stock_decision_status='not_required';

  v_actor:=COALESCE(auth.uid(),'3ee2f38f-0070-476f-b8fc-a15d7c20816c'::uuid);
  INSERT INTO public.production_workpiece_quality_checks(workpiece_id,result,note,checked_by)
  VALUES(p_workpiece_id,p_result,NULLIF(TRIM(p_note),''),v_actor);

  UPDATE public.production_workpieces
  SET qc_status=p_result,
      stock_decision_status=CASE
        WHEN v_requires_owner_decision AND p_result='passed' THEN 'pending_owner_decision'
        ELSE stock_decision_status
      END,
      stock_status=CASE
        WHEN v_workpiece.source_kind IN ('bouquet_component','product_set_component') OR v_is_product_set_child
          THEN 'not_eligible'
        WHEN v_requires_owner_decision THEN 'not_eligible'
        WHEN v_workpiece.stock_decision_status='pending_owner_decision'
          THEN CASE WHEN p_result='passed' THEN 'eligible' ELSE 'not_eligible' END
        WHEN v_workpiece.stock_decision_status='discard' THEN 'rejected'
        WHEN p_result='passed' THEN 'in_stock'
        ELSE 'rejected'
      END,
      updated_at=now()
  WHERE id=p_workpiece_id;

  IF p_result='passed'
     AND v_workpiece.source_kind NOT IN ('bouquet_component','product_set_component')
     AND NOT v_is_product_set_child
     AND v_workpiece.stock_decision_status IN ('not_required','retain')
     AND NOT v_requires_owner_decision THEN
    INSERT INTO public.finished_goods_stock(
      workpiece_id,product_name,product_slug,size,color,image_url,stock_status,source_kind
    ) VALUES (
      v_workpiece.id,v_workpiece.product_name,v_workpiece.product_slug,v_workpiece.size,
      v_workpiece.color,v_workpiece.image_url,'in_stock',
      CASE
        WHEN v_workpiece.source_kind='ready_made_bouquet' THEN 'ready_made_bouquet'
        WHEN v_workpiece.source_kind='crafted_product' THEN 'crafted_product'
        WHEN v_workpiece.source_kind='product_set' THEN 'product_set'
        ELSE 'production'
      END
    )
    ON CONFLICT(workpiece_id) DO UPDATE
      SET stock_status='in_stock',source_kind=EXCLUDED.source_kind,updated_at=now()
    RETURNING id INTO v_stock_id;
  ELSIF p_result<>'passed' THEN
    UPDATE public.finished_goods_stock SET stock_status='removed',updated_at=now()
    WHERE workpiece_id=p_workpiece_id AND stock_status IN ('in_stock','pending_owner_decision');
  END IF;

  IF v_requires_owner_decision AND p_result='passed' THEN
    UPDATE public.production_replacement_plans rp
    SET completed_workpieces = COALESCE((
          SELECT count(*)::integer FROM public.production_workpieces w
          WHERE w.production_order_id=v_workpiece.production_order_id
            AND w.workpiece_status='completed'
        ),0),
        pending_stock_decision_workpiece_ids = COALESCE((
          SELECT array_agg(w.id ORDER BY w.id) FILTER (WHERE w.id IS NOT NULL)
          FROM public.production_workpieces w
          WHERE w.production_order_id=v_workpiece.production_order_id
            AND w.stock_decision_status='pending_owner_decision'
        ),ARRAY[]::bigint[]),
        status = CASE WHEN rp.status='applied' THEN 'partially_applied' ELSE rp.status END,
        updated_at=now()
    WHERE rp.source_order_id=(
      SELECT order_id FROM public.production_orders WHERE id=v_workpiece.production_order_id
    );
  END IF;

  UPDATE public.production_rework_cases
  SET status=CASE WHEN p_result='passed' THEN 'closed' ELSE 'failed_recheck' END,
      closed_at=now(),updated_at=now()
  WHERE workpiece_id=p_workpiece_id AND status='awaiting_recheck';

  IF v_customer_order_status='canceled' THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.production_workpieces w
      WHERE w.production_order_id=v_workpiece.production_order_id
        AND w.workpiece_status<>'canceled'
        AND w.qc_status<>'passed'
    ) THEN
      WITH canceled_final_qc AS (
        UPDATE public.production_schedule_entries e
        SET entry_status='canceled', updated_at=now()
        WHERE e.production_order_id=v_workpiece.production_order_id
          AND e.entry_type='final_qc'
          AND e.entry_status='planned'
          AND NOT EXISTS (
            SELECT 1 FROM public.production_work_sessions s
            WHERE s.schedule_entry_id=e.id AND s.ended_at IS NULL
          )
        RETURNING e.id
      )
      SELECT COALESCE(array_agg(id), ARRAY[]::bigint[])
      INTO v_canceled_final_qc_ids
      FROM canceled_final_qc;

      IF cardinality(v_canceled_final_qc_ids)>0 THEN
        UPDATE public.production_schedule_entries
        SET entry_status='canceled', updated_at=now()
        WHERE entry_type='safety_buffer'
          AND entry_status='planned'
          AND related_schedule_entry_id=ANY(v_canceled_final_qc_ids);
      END IF;
    END IF;

    UPDATE public.production_orders po
    SET production_status=CASE
      WHEN NOT EXISTS (
        SELECT 1 FROM public.production_workpieces w
        WHERE w.production_order_id=po.id
          AND w.workpiece_status<>'canceled'
          AND (w.workpiece_status<>'completed' OR w.qc_status<>'passed')
      )
      AND NOT EXISTS (
        SELECT 1 FROM public.production_tasks t
        WHERE t.production_order_id=po.id AND t.task_status NOT IN ('completed','skipped')
      )
      AND NOT EXISTS (
        SELECT 1 FROM public.production_schedule_entries e
        WHERE e.production_order_id=po.id
          AND e.entry_type IN ('final_qc','packing')
          AND e.entry_status IN ('planned','in_progress')
      )
      THEN 'completed' ELSE 'in_progress' END,
      updated_at=now()
    WHERE po.id=v_workpiece.production_order_id;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.production_orders po
    WHERE po.id=v_workpiece.production_order_id AND po.production_kind='stock'
  ) THEN
    UPDATE public.production_orders po
    SET production_status=CASE
      WHEN p_result='passed'
        AND NOT EXISTS (
          SELECT 1 FROM public.production_workpieces w
          WHERE w.production_order_id=po.id
            AND (w.workpiece_status<>'completed' OR w.qc_status<>'passed')
        )
        AND NOT EXISTS (
          SELECT 1 FROM public.production_tasks t
          WHERE t.production_order_id=po.id AND t.task_status<>'completed'
        )
      THEN 'completed' ELSE 'in_progress' END,
      updated_at=now()
    WHERE po.id=v_workpiece.production_order_id;
  END IF;

  RETURN jsonb_build_object(
    'success',true,'workpiece_id',p_workpiece_id,'qc_result',p_result,
    'stock_added',p_result='passed' AND v_workpiece.source_kind NOT IN ('bouquet_component','product_set_component') AND NOT v_is_product_set_child AND v_workpiece.stock_decision_status IN ('not_required','retain') AND NOT v_requires_owner_decision,
    'stock_id',v_stock_id
  );
END;
$function$;



-- Keep canceled production orders open until retained workpieces pass QC.
CREATE OR REPLACE FUNCTION public.sync_production_workpiece_status()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
declare v_workpiece_id bigint; v_production_order_id bigint; v_kind text; v_status text; v_customer_order_status text;
begin
  v_workpiece_id:=coalesce(new.workpiece_id,old.workpiece_id);
  if v_workpiece_id is null then return null; end if;
  update public.production_workpieces w
  set workpiece_status=case
    when not exists(select 1 from public.production_tasks t where t.workpiece_id=v_workpiece_id and t.task_status not in ('completed','skipped'))
      and exists(select 1 from public.production_tasks t where t.workpiece_id=v_workpiece_id and t.task_status='skipped') then 'canceled'
    when not exists(select 1 from public.production_tasks t where t.workpiece_id=v_workpiece_id and t.task_status<>'completed') then 'completed'
    when exists(select 1 from public.production_tasks t where t.workpiece_id=v_workpiece_id and (t.task_status<>'pending' or t.started_at is not null)) then 'in_progress'
    else 'pending' end,
    started_at=(select min(t.started_at) from public.production_tasks t where t.workpiece_id=v_workpiece_id and t.started_at is not null),
    completed_at=case when not exists(select 1 from public.production_tasks t where t.workpiece_id=v_workpiece_id and t.task_status<>'completed')
      then (select max(t.completed_at) from public.production_tasks t where t.workpiece_id=v_workpiece_id) else null end,
    updated_at=now()
  where w.id=v_workpiece_id returning production_order_id into v_production_order_id;
  if v_production_order_id is null then return null; end if;
  select production_kind into v_kind from public.production_orders where id=v_production_order_id;
  select o.status into v_customer_order_status
  from public.production_orders po
  join public.orders o on o.id=po.order_id
  where po.id=v_production_order_id;
  if v_customer_order_status='canceled' then
    select case
      when not exists(select 1 from public.production_workpieces w where w.production_order_id=v_production_order_id and w.workpiece_status<>'canceled') then 'canceled'
      when not exists(select 1 from public.production_tasks t where t.production_order_id=v_production_order_id and t.task_status not in ('completed','skipped'))
       and not exists(select 1 from public.production_workpieces w where w.production_order_id=v_production_order_id and w.workpiece_status<>'canceled' and (w.workpiece_status<>'completed' or w.qc_status<>'passed'))
       and not exists(select 1 from public.production_schedule_entries e where e.production_order_id=v_production_order_id and e.entry_type in ('final_qc','packing') and e.entry_status in ('planned','in_progress')) then 'completed'
      else 'in_progress' end into v_status;
  else
  select case
    when not exists(select 1 from public.production_tasks t where t.production_order_id=v_production_order_id and t.task_status not in ('completed','skipped')) then 'completed'
    when exists(select 1 from public.production_tasks t where t.production_order_id=v_production_order_id and t.task_status='in_progress') then 'in_progress'
    else null end into v_status;
  end if;
  if v_status is not null then
    update public.production_orders set production_status=v_status,updated_at=now()
      where id=v_production_order_id
        and (production_status in ('pending','planned','in_progress') or v_customer_order_status='canceled');
    if v_kind='stock' then
      update public.production_stock_batches set status=v_status,updated_at=now()
        where id=(select stock_batch_id from public.production_orders where id=v_production_order_id);
    end if;
  end if;
  return null;
end $function$;



-- Refresh canceled-order completion when internal QC/packing schedule entries change.

CREATE OR REPLACE FUNCTION public.refresh_canceled_production_order_status()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_production_order_id bigint;
  v_order_status text;
  v_has_retained_workpieces boolean;
  v_has_unfinished_tasks boolean;
  v_has_unfinished_workpieces boolean;
  v_has_active_support boolean;
  v_status text;
BEGIN
  v_production_order_id := COALESCE(NEW.production_order_id, OLD.production_order_id);
  IF v_production_order_id IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT o.status INTO v_order_status
  FROM public.production_orders po
  JOIN public.orders o ON o.id=po.order_id
  WHERE po.id=v_production_order_id;
  IF v_order_status IS DISTINCT FROM 'canceled' THEN
    RETURN NULL;
  END IF;

  SELECT EXISTS(
    SELECT 1 FROM public.production_workpieces w
    WHERE w.production_order_id=v_production_order_id
      AND w.workpiece_status<>'canceled'
  ) INTO v_has_retained_workpieces;

  IF NOT v_has_retained_workpieces THEN
    v_status := 'canceled';
  ELSE
    SELECT EXISTS(
      SELECT 1 FROM public.production_tasks t
      WHERE t.production_order_id=v_production_order_id
        AND t.task_status NOT IN ('completed','skipped')
    ) INTO v_has_unfinished_tasks;

    SELECT EXISTS(
      SELECT 1 FROM public.production_workpieces w
      WHERE w.production_order_id=v_production_order_id
        AND w.workpiece_status<>'canceled'
        AND (w.workpiece_status<>'completed' OR w.qc_status<>'passed')
    ) INTO v_has_unfinished_workpieces;

    SELECT EXISTS(
      SELECT 1 FROM public.production_schedule_entries e
      WHERE e.production_order_id=v_production_order_id
        AND e.entry_type IN ('final_qc','packing')
        AND e.entry_status IN ('planned','in_progress')
    ) INTO v_has_active_support;

    v_status := CASE
      WHEN NOT v_has_unfinished_tasks AND NOT v_has_unfinished_workpieces AND NOT v_has_active_support
        THEN 'completed'
      ELSE 'in_progress'
    END;
  END IF;

  UPDATE public.production_orders
  SET production_status=v_status, updated_at=now()
  WHERE id=v_production_order_id
    AND production_status IS DISTINCT FROM v_status;

  RETURN NULL;
END;
$function$;

REVOKE ALL ON FUNCTION public.refresh_canceled_production_order_status()
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.refresh_canceled_production_order_status()
  TO service_role;

DROP TRIGGER IF EXISTS trg_refresh_canceled_production_order_status
  ON public.production_schedule_entries;
CREATE TRIGGER trg_refresh_canceled_production_order_status
AFTER INSERT OR UPDATE OF entry_status, cancellation_origin
ON public.production_schedule_entries
FOR EACH ROW
EXECUTE FUNCTION public.refresh_canceled_production_order_status();




-- Apply the non-destructive calendar/alert follow-up to orders canceled before this migration.
DO $backfill$
DECLARE
  v_order record;
BEGIN
  FOR v_order IN
    SELECT po.order_id
    FROM public.production_orders po
    JOIN public.orders o ON o.id = po.order_id
    WHERE o.status = 'canceled'
  LOOP
    PERFORM public.reconcile_canceled_production_order_followup(v_order.order_id);
  END LOOP;
END;
$backfill$;


-- Normalize legacy stock-decision workpiece IDs. Older plan snapshots could
-- contain NULL array elements; keep the valid IDs in deterministic order.
UPDATE public.production_replacement_plans rp
SET pending_stock_decision_workpiece_ids = COALESCE(
  (
    SELECT array_agg(id ORDER BY id) FILTER (WHERE id IS NOT NULL)
    FROM unnest(COALESCE(rp.pending_stock_decision_workpiece_ids, ARRAY[]::bigint[])) AS pending_ids(id)
  ),
  ARRAY[]::bigint[]
)
WHERE rp.pending_stock_decision_workpiece_ids IS DISTINCT FROM COALESCE(
  (
    SELECT array_agg(id ORDER BY id) FILTER (WHERE id IS NOT NULL)
    FROM unnest(COALESCE(rp.pending_stock_decision_workpiece_ids, ARRAY[]::bigint[])) AS pending_ids(id)
  ),
  ARRAY[]::bigint[]
);
