CREATE TABLE IF NOT EXISTS public.production_replacement_plans (
  id bigserial PRIMARY KEY,
  source_order_id bigint NOT NULL UNIQUE REFERENCES public.orders(id) ON DELETE CASCADE,
  source_order_number text NOT NULL,
  status text NOT NULL DEFAULT 'pending_review'
    CHECK (status IN ('pending_review','partially_applied','applied','dismissed')),
  released_production_minutes integer NOT NULL DEFAULT 0 CHECK (released_production_minutes >= 0),
  released_buffer_minutes integer NOT NULL DEFAULT 0 CHECK (released_buffer_minutes >= 0),
  retained_workpieces integer NOT NULL DEFAULT 0 CHECK (retained_workpieces >= 0),
  customer_replan_order_ids bigint[] NOT NULL DEFAULT ARRAY[]::bigint[],
  customer_replan_summary jsonb NOT NULL DEFAULT '{}'::jsonb,
  customer_replan_status text NOT NULL DEFAULT 'pending'
    CHECK (customer_replan_status IN ('pending','completed','no_work','failed')),
  customer_replan_result jsonb NOT NULL DEFAULT '{}'::jsonb,
  stock_recommendations jsonb NOT NULL DEFAULT '[]'::jsonb,
  stock_recommendations_status text NOT NULL DEFAULT 'pending'
    CHECK (stock_recommendations_status IN ('pending','created','dismissed','no_work')),
  created_by uuid,
  approved_by uuid,
  approved_at timestamptz,
  applied_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS production_replacement_plans_status_created_idx
  ON public.production_replacement_plans(status, created_at DESC);

ALTER TABLE public.production_replacement_plans ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.refresh_production_replacement_plan(p_order_id bigint)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_po_id bigint;
  v_order_number text;
  v_released_production integer := 0;
  v_released_buffer integer := 0;
  v_retained integer := 0;
  v_customer_ids bigint[] := ARRAY[]::bigint[];
  v_customer_summary jsonb := '{}'::jsonb;
  v_stock_items jsonb := '[]'::jsonb;
  v_plan_id bigint;
BEGIN
  SELECT po.id, o.order_number
    INTO v_po_id, v_order_number
  FROM public.production_orders po
  JOIN public.orders o ON o.id = po.order_id
  WHERE po.order_id = p_order_id
    AND po.production_kind = 'customer';

  IF v_po_id IS NULL THEN RETURN NULL; END IF;

  SELECT COALESCE(sum(planned_minutes),0)::integer INTO v_released_production
  FROM public.production_schedule_entries
  WHERE production_order_id = v_po_id AND entry_type = 'production' AND entry_status = 'canceled';

  SELECT COALESCE(sum(planned_minutes),0)::integer INTO v_released_buffer
  FROM public.production_schedule_entries
  WHERE production_order_id = v_po_id AND entry_type = 'safety_buffer' AND entry_status = 'canceled';

  SELECT count(*)::integer INTO v_retained
  FROM public.production_workpieces
  WHERE production_order_id = v_po_id AND workpiece_status IN ('in_progress','completed');

  SELECT COALESCE(array_agg(po.id ORDER BY o.created_at), ARRAY[]::bigint[])
    INTO v_customer_ids
  FROM public.production_orders po
  JOIN public.orders o ON o.id = po.order_id
  WHERE po.production_kind = 'customer'
    AND po.production_status IN ('pending','planned','in_progress')
    AND o.status IN ('pending','confirmed','awaiting_payment','payment_confirmed','preparing','quality_check','packed')
    AND NOT EXISTS (
      SELECT 1 FROM public.production_schedule_entries e
      WHERE e.production_order_id = po.id AND e.entry_status IN ('planned','in_progress','completed')
    );

  SELECT jsonb_build_object(
    'active_customer_orders', count(DISTINCT po.id),
    'pending_tasks', count(t.id),
    'pending_task_minutes', COALESCE(sum(t.estimated_minutes),0),
    'unscheduled_production_order_ids', to_jsonb(COALESCE(array_agg(DISTINCT po.id) FILTER (WHERE po.id IS NOT NULL), ARRAY[]::bigint[]))
  )
  INTO v_customer_summary
  FROM public.production_orders po
  JOIN public.orders o ON o.id = po.order_id
  LEFT JOIN public.production_tasks t
    ON t.production_order_id = po.id AND t.task_status IN ('pending','in_progress')
  WHERE po.production_kind = 'customer'
    AND po.production_status IN ('pending','planned','in_progress')
    AND o.status IN ('pending','confirmed','awaiting_payment','payment_confirmed','preparing','quality_check','packed');

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'product_slug', q.product_slug, 'size', q.size, 'color', q.color,
    'canceled_quantity', q.canceled_quantity, 'stock_available', q.stock_available,
    'stock_already_planned', q.stock_already_planned,
    'quantity_to_produce', q.quantity_to_produce, 'standard_minutes', q.standard_minutes,
    'estimated_minutes', q.quantity_to_produce * q.standard_minutes, 'status', 'proposed'
  ) ORDER BY q.product_slug, q.size, q.color), '[]'::jsonb)
  INTO v_stock_items
  FROM (
    SELECT w.product_slug, w.size, w.color, count(*)::integer AS canceled_quantity,
      COALESCE((SELECT count(*)::integer FROM public.finished_goods_stock f
        WHERE f.product_slug=w.product_slug AND f.size=w.size AND f.color IS NOT DISTINCT FROM w.color
          AND f.stock_status='in_stock'),0) AS stock_available,
      COALESCE((SELECT sum(b.quantity)::integer FROM public.production_stock_batches b
        WHERE b.product_slug=w.product_slug AND b.size=w.size AND b.color IS NOT DISTINCT FROM w.color
          AND b.status IN ('pending','planned','in_progress')),0) AS stock_already_planned,
      COALESCE(max(ps.standard_minutes),0)::integer AS standard_minutes,
      GREATEST(count(*)::integer
        - COALESCE((SELECT count(*)::integer FROM public.finished_goods_stock f
          WHERE f.product_slug=w.product_slug AND f.size=w.size AND f.color IS NOT DISTINCT FROM w.color
            AND f.stock_status='in_stock'),0)
        - COALESCE((SELECT sum(b.quantity)::integer FROM public.production_stock_batches b
          WHERE b.product_slug=w.product_slug AND b.size=w.size AND b.color IS NOT DISTINCT FROM w.color
            AND b.status IN ('pending','planned','in_progress')),0),0) AS quantity_to_produce
    FROM public.production_workpieces w
    LEFT JOIN public.production_settings ps
      ON ps.product_slug=w.product_slug AND ps.size=w.size AND ps.is_active=true
    WHERE w.production_order_id=v_po_id AND w.workpiece_status='canceled'
      AND w.source_kind='customer'
      AND NULLIF(trim(w.product_slug),'') IS NOT NULL
      AND NULLIF(trim(w.size),'') IS NOT NULL
    GROUP BY w.product_slug,w.size,w.color
  ) q
  WHERE q.quantity_to_produce>0 AND q.standard_minutes>0;

  INSERT INTO public.production_replacement_plans (
    source_order_id,source_order_number,status,released_production_minutes,released_buffer_minutes,
    retained_workpieces,customer_replan_order_ids,customer_replan_summary,stock_recommendations,created_by
  ) VALUES (
    p_order_id,v_order_number,'pending_review',v_released_production,v_released_buffer,v_retained,
    v_customer_ids,COALESCE(v_customer_summary,'{}'::jsonb),COALESCE(v_stock_items,'[]'::jsonb),
    COALESCE(auth.uid(),'3ee2f38f-0070-476f-b8fc-a15d7c20816c'::uuid)
  )
  ON CONFLICT (source_order_id) DO NOTHING
  RETURNING id INTO v_plan_id;

  IF v_plan_id IS NULL THEN
    SELECT id INTO v_plan_id FROM public.production_replacement_plans WHERE source_order_id=p_order_id;
  END IF;
  RETURN v_plan_id;
END;
$$;

REVOKE ALL ON FUNCTION public.refresh_production_replacement_plan(bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.refresh_production_replacement_plan(bigint) TO service_role;

CREATE OR REPLACE FUNCTION public.create_production_replacement_plan_after_cancel()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF NEW.status='canceled' AND OLD.status IS DISTINCT FROM 'canceled' THEN
    PERFORM public.refresh_production_replacement_plan(NEW.id);
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS orders_create_production_replacement_plan ON public.orders;
CREATE TRIGGER orders_create_production_replacement_plan
AFTER UPDATE OF status ON public.orders
FOR EACH ROW EXECUTE FUNCTION public.create_production_replacement_plan_after_cancel();

-- Review-only proposals for already canceled test orders. No stock batch is created.
SELECT public.refresh_production_replacement_plan(id)
FROM public.orders WHERE status='canceled';
