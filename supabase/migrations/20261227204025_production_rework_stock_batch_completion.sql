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

  v_actor:=COALESCE(auth.uid(),'3ee2f38f-0070-476f-b8fc-a15d7c20816c'::uuid);
  INSERT INTO public.production_workpiece_quality_checks(workpiece_id,result,note,checked_by)
  VALUES(p_workpiece_id,p_result,NULLIF(TRIM(p_note),''),v_actor);

  UPDATE public.production_workpieces
  SET qc_status=p_result,
      stock_status=CASE
        WHEN v_workpiece.source_kind IN ('bouquet_component','product_set_component') OR v_is_product_set_child
          THEN 'not_eligible'
        WHEN p_result='passed' THEN 'in_stock'
        ELSE 'rejected'
      END,
      updated_at=now()
  WHERE id=p_workpiece_id;

  IF p_result='passed'
     AND v_workpiece.source_kind NOT IN ('bouquet_component','product_set_component')
     AND NOT v_is_product_set_child THEN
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
    WHERE workpiece_id=p_workpiece_id AND stock_status='in_stock';
  END IF;

  UPDATE public.production_rework_cases
  SET status=CASE WHEN p_result='passed' THEN 'closed' ELSE 'failed_recheck' END,
      closed_at=now(),updated_at=now()
  WHERE workpiece_id=p_workpiece_id AND status='awaiting_recheck';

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
    'stock_added',p_result='passed' AND v_workpiece.source_kind NOT IN ('bouquet_component','product_set_component') AND NOT v_is_product_set_child,
    'stock_id',v_stock_id
  );
END;
$function$
;
