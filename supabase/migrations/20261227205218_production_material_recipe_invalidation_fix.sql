CREATE OR REPLACE FUNCTION private.save_production_material_recipe(p_product_slug text, p_product_name text, p_size text, p_color text, p_change_reason text, p_items jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_version_no integer;
  v_recipe_id bigint;
  v_item jsonb;
  v_order record;
  v_invalidated integer:=0;
BEGIN
  IF auth.uid() IS DISTINCT FROM '3ee2f38f-0070-476f-b8fc-a15d7c20816c'::uuid THEN RAISE EXCEPTION 'unauthorized'; END IF;
  IF NULLIF(btrim(p_product_slug),'') IS NULL OR NULLIF(btrim(p_product_name),'') IS NULL
    OR NULLIF(btrim(p_size),'') IS NULL OR NULLIF(btrim(p_color),'') IS NULL
    OR NULLIF(btrim(p_change_reason),'') IS NULL THEN RAISE EXCEPTION 'recipe_fields_required'; END IF;
  IF jsonb_typeof(p_items)<>'array' OR jsonb_array_length(p_items)=0 THEN RAISE EXCEPTION 'recipe_items_required'; END IF;
  IF (SELECT count(*) FROM jsonb_array_elements(p_items)) <>
     (SELECT count(DISTINCT (value->>'material_id')::bigint) FROM jsonb_array_elements(p_items)) THEN
    RAISE EXCEPTION 'duplicate_recipe_material';
  END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_items) x(value)
    WHERE COALESCE((x.value->>'quantity_per_unit')::numeric,0)<=0
      OR NOT EXISTS (
        SELECT 1 FROM public.production_materials m
        WHERE m.id=(x.value->>'material_id')::bigint AND m.is_active=true
      )
  ) THEN RAISE EXCEPTION 'invalid_or_inactive_recipe_material'; END IF;

  PERFORM pg_advisory_xact_lock(73192461);
  SELECT COALESCE(MAX(version_no),0)+1 INTO v_version_no
  FROM public.production_material_recipe_versions
  WHERE product_slug=btrim(p_product_slug) AND size=btrim(p_size) AND color=btrim(p_color);
  UPDATE public.production_material_recipe_versions
  SET is_current=false
  WHERE product_slug=btrim(p_product_slug) AND size=btrim(p_size)
    AND color=btrim(p_color) AND is_current=true;

  INSERT INTO public.production_material_recipe_versions(
    product_slug,product_name,size,color,version_no,change_reason,is_current,created_by
  ) VALUES(
    btrim(p_product_slug),btrim(p_product_name),btrim(p_size),btrim(p_color),
    v_version_no,btrim(p_change_reason),true,auth.uid()
  ) RETURNING id INTO v_recipe_id;

  FOR v_item IN SELECT value FROM jsonb_array_elements(p_items)
  LOOP
    INSERT INTO public.production_material_recipe_items(
      recipe_version_id,material_id,material_name_snapshot,unit_snapshot,
      quantity_per_unit,unit_cost_snapshot
    )
    SELECT v_recipe_id,m.id,m.material_name,m.unit,
      (v_item->>'quantity_per_unit')::numeric,m.unit_cost
    FROM public.production_materials m
    WHERE m.id=(v_item->>'material_id')::bigint AND m.is_active=true;
  END LOOP;

  FOR v_order IN
    SELECT po.id
    FROM public.production_orders po
    WHERE po.production_status IN ('planned','in_progress')
      AND EXISTS (
        SELECT 1 FROM public.production_workpieces w
        WHERE w.production_order_id=po.id
          AND w.product_slug=btrim(p_product_slug) AND w.size=btrim(p_size)
          AND (btrim(p_color)='*' OR COALESCE(NULLIF(w.color,''),'*')=btrim(p_color))
      )
      AND NOT EXISTS (
        SELECT 1 FROM public.production_tasks t
        WHERE t.production_order_id=po.id AND t.task_status IN ('in_progress','completed')
      )
      AND NOT EXISTS (
        SELECT 1 FROM public.production_work_sessions s WHERE s.production_order_id=po.id
      )
    FOR UPDATE OF po
  LOOP
    UPDATE public.production_orders SET material_readiness_status='pending',updated_at=now() WHERE id=v_order.id;
    UPDATE public.production_material_readiness_checks
    SET status='pending',
        blockers=jsonb_build_array('สูตรวัสดุเปลี่ยนแล้ว · กรุณาตรวจวัสดุใหม่'),
        confirmed_at=NULL,confirmed_by=NULL,updated_at=now()
    WHERE production_order_id=v_order.id;
    v_invalidated:=v_invalidated+1;
  END LOOP;

  RETURN jsonb_build_object('success',true,'recipe_version_id',v_recipe_id,
    'version_no',v_version_no,'invalidated_orders',v_invalidated);
END;
$function$
;
