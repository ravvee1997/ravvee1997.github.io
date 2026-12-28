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
  v_pending_count integer := 0;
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
        AND o.status IN ('confirmed', 'payment_confirmed', 'preparing')
        AND NOT EXISTS (
          SELECT 1
          FROM public.production_schedule_entries e
          WHERE e.production_order_id = po.id
            AND e.entry_status IN ('planned', 'in_progress', 'completed')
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
      v_customer_status := 'failed';
      v_customer_results := jsonb_build_object(
        'reason', 'no_eligible_customer_orders',
        'note', 'ออเดอร์ที่รอจัดตารางอาจยังไม่ยืนยันหรือมีตารางแล้ว'
      );
    ELSE
      FOREACH v_po.id IN ARRAY v_customer_ids LOOP
        v_booking := public.book_production_schedule(v_po.id);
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
         AND COALESCE((v_recommendation->>'quantity_to_produce')::integer, 0) > 0 THEN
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
      ELSIF v_recommendation->>'status' = 'manual_review' THEN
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
    COALESCE(array_agg(w.id ORDER BY w.id), ARRAY[]::bigint[]),
    count(*)::integer
  INTO v_pending_ids, v_pending_count
  FROM public.production_workpieces w
  JOIN public.production_orders po ON po.id = w.production_order_id
  WHERE po.order_id = v_plan.source_order_id
    AND w.stock_decision_status = 'pending_owner_decision';

  UPDATE public.production_replacement_plans
  SET pending_stock_decision_workpiece_ids = v_pending_ids,
      completed_workpieces = v_pending_count,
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
