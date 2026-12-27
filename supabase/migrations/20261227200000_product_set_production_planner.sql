-- Freeze Product Set assembly settings at checkout. Production must never
-- read today's catalog settings to decide how an already-paid order is built.
ALTER TABLE public.product_set_order_snapshots
  ADD COLUMN IF NOT EXISTS assembly_standard_minutes integer,
  ADD COLUMN IF NOT EXISTS assembly_stage_name text;

UPDATE public.product_set_order_snapshots snapshot
SET assembly_standard_minutes=COALESCE(set_row.assembly_standard_minutes,1),
    assembly_stage_name=COALESCE(NULLIF(BTRIM(set_row.assembly_stage_name),''),'ประกอบชุดสินค้า')
FROM public.product_sets set_row
WHERE set_row.id=snapshot.product_set_id
  AND (snapshot.assembly_standard_minutes IS NULL OR snapshot.assembly_stage_name IS NULL);

UPDATE public.product_set_order_snapshots
SET assembly_standard_minutes=COALESCE(assembly_standard_minutes,1),
    assembly_stage_name=COALESCE(NULLIF(BTRIM(assembly_stage_name),''),'ประกอบชุดสินค้า')
WHERE assembly_standard_minutes IS NULL OR assembly_stage_name IS NULL;

ALTER TABLE public.product_set_order_snapshots
  ALTER COLUMN assembly_standard_minutes SET NOT NULL,
  ALTER COLUMN assembly_stage_name SET NOT NULL,
  ADD CONSTRAINT product_set_snapshot_assembly_minutes_positive
    CHECK (assembly_standard_minutes > 0),
  ADD CONSTRAINT product_set_snapshot_assembly_stage_name_nonempty
    CHECK (BTRIM(assembly_stage_name) <> '');

DO $$
DECLARE
  v_definition text;
  v_old_columns text := 'set_unit_price,set_total,skill_fee,component_flower_count,component_snapshot';
  v_new_columns text := 'set_unit_price,set_total,skill_fee,component_flower_count,assembly_standard_minutes,assembly_stage_name,component_snapshot';
  v_old_values text := '      (v_snapshot->>''skill_fee'')::numeric,' || chr(10) ||
                       '      (v_snapshot->>''component_flower_count'')::integer,' || chr(10) ||
                       '      v_snapshot->''component_snapshot''';
  v_new_values text := '      (v_snapshot->>''skill_fee'')::numeric,' || chr(10) ||
                       '      (v_snapshot->>''component_flower_count'')::integer,' || chr(10) ||
                       '      (v_snapshot->>''assembly_standard_minutes'')::integer,' || chr(10) ||
                       '      v_snapshot->>''assembly_stage_name'',' || chr(10) ||
                       '      v_snapshot->''component_snapshot''';
BEGIN
  SELECT pg_get_functiondef(
    'public.create_order_transaction(jsonb,jsonb,jsonb,jsonb,jsonb)'::regprocedure
  ) INTO v_definition;
  IF position(v_old_columns IN v_definition)=0 OR position(v_old_values IN v_definition)=0 THEN
    RAISE EXCEPTION 'product_set_snapshot_assembly_patch_target_not_found';
  END IF;
  v_definition:=replace(v_definition,v_old_columns,v_new_columns);
  v_definition:=replace(v_definition,v_old_values,v_new_values);
  EXECUTE v_definition;
END;
$$;

-- Extend the workpiece source guard while preserving the original ownership
-- rules: only top-level sale items carry order_item_id; component pieces do not.
ALTER TABLE public.production_workpieces
  DROP CONSTRAINT IF EXISTS production_workpiece_source_check;
ALTER TABLE public.production_workpieces
  ADD CONSTRAINT production_workpiece_source_check CHECK (
    (source_kind='customer' AND stock_batch_id IS NULL)
    OR (source_kind='stock' AND order_item_id IS NULL AND stock_batch_id IS NOT NULL)
    OR (source_kind='bouquet_component' AND order_item_id IS NULL AND stock_batch_id IS NULL)
    OR (source_kind='ready_made_bouquet' AND stock_batch_id IS NULL)
    OR (source_kind='crafted_product' AND order_item_id IS NOT NULL AND stock_batch_id IS NULL)
    OR (source_kind='product_set' AND order_item_id IS NOT NULL AND stock_batch_id IS NULL)
    OR (source_kind='product_set_component' AND order_item_id IS NULL AND stock_batch_id IS NULL)
  );

-- Product Set + crafted-product production lifecycle.
-- Keeps existing flower and ready-made bouquet generation intact, then appends
-- immutable-snapshot workpieces for crafted products and Product Set units.

CREATE OR REPLACE FUNCTION public._insert_production_snapshot_stages(
  p_production_order_id bigint,
  p_order_item_id bigint,
  p_workpiece_id bigint,
  p_product_name text,
  p_product_slug text,
  p_size text,
  p_standard_minutes integer,
  p_stages jsonb
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_count integer;
  v_total numeric;
BEGIN
  IF p_standard_minutes IS NULL OR p_standard_minutes <= 0
     OR jsonb_typeof(p_stages) IS DISTINCT FROM 'array'
     OR jsonb_array_length(p_stages) = 0 THEN
    RAISE EXCEPTION 'invalid_snapshot_production_stages';
  END IF;

  SELECT COALESCE(SUM(NULLIF(value->>'allocation_percent','')::numeric),0)
  INTO v_total
  FROM jsonb_array_elements(p_stages);

  IF v_total <> 100 OR EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_stages) AS stage(value)
    WHERE NULLIF(BTRIM(stage.value->>'stage_name'),'') IS NULL
       OR COALESCE((stage.value->>'stage_order')::integer,0) < 1
       OR COALESCE((stage.value->>'allocation_percent')::numeric,0) <= 0
  ) THEN
    RAISE EXCEPTION 'invalid_snapshot_stage_allocation';
  END IF;

  INSERT INTO public.production_tasks(
    production_order_id,order_item_id,workpiece_id,stage_template_id,
    product_name,product_slug,size,quantity,stage_name,stage_order,
    standard_unit_minutes,estimated_minutes,task_status
  )
  WITH stage_base AS (
    SELECT
      value->>'stage_name' AS stage_name,
      (value->>'stage_order')::integer AS stage_order,
      FLOOR(p_standard_minutes * (value->>'allocation_percent')::numeric / 100)::integer AS base_minutes,
      (p_standard_minutes * (value->>'allocation_percent')::numeric / 100)
        - FLOOR(p_standard_minutes * (value->>'allocation_percent')::numeric / 100) AS fractional_minutes
    FROM jsonb_array_elements(p_stages)
  ),
  stage_ranked AS (
    SELECT *,
      ROW_NUMBER() OVER (ORDER BY fractional_minutes DESC,stage_order ASC) AS remainder_rank,
      p_standard_minutes - SUM(base_minutes) OVER () AS remaining_minutes
    FROM stage_base
  )
  SELECT
    p_production_order_id,p_order_item_id,p_workpiece_id,NULL,
    p_product_name,p_product_slug,p_size,1,stage_name,stage_order,
    base_minutes + CASE WHEN remainder_rank <= remaining_minutes THEN 1 ELSE 0 END,
    base_minutes + CASE WHEN remainder_rank <= remaining_minutes THEN 1 ELSE 0 END,
    'pending'
  FROM stage_ranked
  ORDER BY stage_order;

  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

REVOKE ALL ON FUNCTION public._insert_production_snapshot_stages(bigint,bigint,bigint,text,text,text,integer,jsonb)
  FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public._insert_production_snapshot_stages(bigint,bigint,bigint,text,text,text,integer,jsonb)
  TO service_role;

ALTER FUNCTION public.generate_production_order(bigint)
  RENAME TO generate_production_order_legacy;

CREATE OR REPLACE FUNCTION public.generate_production_order(p_order_id bigint)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_order public.orders%ROWTYPE;
  v_item public.order_items%ROWTYPE;
  v_snapshot public.crafted_product_order_snapshots%ROWTYPE;
  v_set_snapshot public.product_set_order_snapshots%ROWTYPE;
  v_component jsonb;
  v_recipe_component jsonb;
  v_po_id bigint;
  v_legacy_result jsonb;
  v_initial_task_count integer := 0;
  v_actual_task_count integer := 0;
  v_expected_task_count integer := 0;
  v_added_minutes integer := 0;
  v_buffer integer := 0;
  v_unit integer;
  v_component_unit integer;
  v_bouquet_unit integer;
  v_parent_id bigint;
  v_child_id bigint;
  v_bouquet_id bigint;
  v_bouquet_component_id bigint;
  v_component_count integer := 0;
  v_has_base boolean := false;
  v_has_new boolean := false;
  v_standard integer;
  v_stage_count integer;
  v_total integer;
  v_total_planned_minutes integer := 0;
  v_total_buffer_minutes integer := 0;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RETURN jsonb_build_object('success',false,'code','unauthorized');
  END IF;

  SELECT * INTO v_order
  FROM public.orders
  WHERE id=p_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success',false,'code','order_not_found');
  END IF;

  IF v_order.status IS NULL OR v_order.status NOT IN ('confirmed','payment_confirmed','preparing') THEN
    RETURN jsonb_build_object('success',false,'code','not_eligible','current_status',v_order.status);
  END IF;

  IF EXISTS (SELECT 1 FROM public.production_orders WHERE order_id=p_order_id) THEN
    SELECT id INTO v_po_id FROM public.production_orders WHERE order_id=p_order_id;
    RETURN jsonb_build_object('success',true,'code','already_exists','production_order_id',v_po_id);
  END IF;

  SELECT
    COALESCE(bool_or(item_type IN ('flower','ready_made_bouquet')),false),
    COALESCE(bool_or(item_type IN ('crafted_product','product_set')),false)
  INTO v_has_base,v_has_new
  FROM public.order_items
  WHERE order_id=p_order_id;

  IF NOT v_has_base AND NOT v_has_new THEN
    RETURN jsonb_build_object('success',false,'code','no_manufactured_items');
  END IF;

  -- Preserve the established flower/bouquet generation path without duplicating it.
  IF v_has_base THEN
    v_legacy_result := public.generate_production_order_legacy(p_order_id);
    IF COALESCE((v_legacy_result->>'success')::boolean,false) IS NOT TRUE THEN
      RETURN v_legacy_result;
    END IF;
    v_po_id := (v_legacy_result->>'production_order_id')::bigint;
    IF v_legacy_result->>'code' = 'already_exists' THEN
      RETURN v_legacy_result;
    END IF;
  ELSE
    INSERT INTO public.production_orders(
      order_id,priority_level,production_status,planned_minutes,buffer_minutes,created_by
    ) VALUES (
      p_order_id,3,'pending',0,0,'3ee2f38f-0070-476f-b8fc-a15d7c20816c'::uuid
    )
    RETURNING id INTO v_po_id;
  END IF;

  SELECT COUNT(*)::integer INTO v_initial_task_count
  FROM public.production_tasks WHERE production_order_id=v_po_id;

  -- Standalone crafted products: one physical workpiece per ordered unit.
  FOR v_item IN
    SELECT * FROM public.order_items
    WHERE order_id=p_order_id AND item_type='crafted_product'
    ORDER BY id FOR UPDATE
  LOOP
    SELECT * INTO v_snapshot
    FROM public.crafted_product_order_snapshots
    WHERE order_item_id=v_item.id
    FOR UPDATE;

    IF NOT FOUND OR v_item.quantity IS NULL OR v_item.quantity < 1
       OR jsonb_typeof(v_snapshot.production_stages) IS DISTINCT FROM 'array'
       OR jsonb_array_length(v_snapshot.production_stages)=0
       OR v_snapshot.production_standard_minutes <= 0 THEN
      RAISE EXCEPTION 'crafted_product_snapshot_invalid:%',v_item.id;
    END IF;

    SELECT COUNT(*)::integer INTO v_stage_count
    FROM jsonb_array_elements(v_snapshot.production_stages);
    v_expected_task_count := v_expected_task_count + (v_stage_count * v_item.quantity);
    v_added_minutes := v_added_minutes + (v_snapshot.production_standard_minutes * v_item.quantity);

    FOR v_unit IN 1..v_item.quantity LOOP
      INSERT INTO public.production_workpieces(
        production_order_id,order_item_id,unit_no,product_name,product_slug,size,color,
        image_url,source_kind,stock_status
      ) VALUES (
        v_po_id,v_item.id,v_unit,v_item.product_name,v_item.product_slug,
        COALESCE(v_item.size,'ชิ้น'),v_item.color,v_item.image_url,
        'crafted_product','not_eligible'
      ) RETURNING id INTO v_child_id;

      PERFORM public._insert_production_snapshot_stages(
        v_po_id,v_item.id,v_child_id,v_item.product_name,v_item.product_slug,
        COALESCE(v_item.size,'ชิ้น'),v_snapshot.production_standard_minutes,
        v_snapshot.production_stages
      );
    END LOOP;
  END LOOP;

  -- Product Set: each ordered set is a parent workpiece. Every manufactured
  -- component is a unique child workpiece; nested bouquets keep their own
  -- bouquet-component tree and assembly task.
  FOR v_item IN
    SELECT * FROM public.order_items
    WHERE order_id=p_order_id AND item_type='product_set'
    ORDER BY id FOR UPDATE
  LOOP
    SELECT * INTO v_set_snapshot
    FROM public.product_set_order_snapshots
    WHERE order_item_id=v_item.id
    FOR UPDATE;

    IF NOT FOUND OR v_item.quantity IS NULL OR v_item.quantity < 1
       OR v_set_snapshot.order_quantity IS DISTINCT FROM v_item.quantity
       OR jsonb_typeof(v_set_snapshot.component_snapshot) IS DISTINCT FROM 'array'
       OR jsonb_array_length(v_set_snapshot.component_snapshot)=0 THEN
      RAISE EXCEPTION 'product_set_snapshot_invalid:%',v_item.id;
    END IF;

    IF NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements(v_set_snapshot.component_snapshot) AS c(value)
      WHERE c.value->>'component_type' IN ('flower','crafted_product','ready_made_bouquet')
    ) THEN
      RAISE EXCEPTION 'product_set_has_no_manufactured_component:%',v_item.id;
    END IF;

    FOR v_unit IN 1..v_item.quantity LOOP
      INSERT INTO public.production_workpieces(
        production_order_id,order_item_id,unit_no,product_name,product_slug,size,color,
        image_url,source_kind,stock_status
      ) VALUES (
        v_po_id,v_item.id,v_unit,v_item.product_name,
        'product-set:'||v_item.product_slug,'ชุดสินค้า',NULL,v_item.image_url,
        'product_set','not_eligible'
      ) RETURNING id INTO v_parent_id;

      FOR v_component IN
        SELECT value FROM jsonb_array_elements(v_set_snapshot.component_snapshot)
      LOOP
        IF v_component->>'component_type' IN ('flower','crafted_product') THEN
          v_component_count := COALESCE((v_component->>'quantity')::integer,0);
          v_standard := COALESCE((v_component->>'standard_minutes')::integer,0);
          IF v_component_count < 1 OR v_standard < 1
             OR jsonb_typeof(v_component->'stages') IS DISTINCT FROM 'array'
             OR jsonb_array_length(v_component->'stages')=0 THEN
            RAISE EXCEPTION 'product_set_component_snapshot_invalid:%',v_item.id;
          END IF;
          SELECT COUNT(*)::integer INTO v_stage_count
          FROM jsonb_array_elements(v_component->'stages');
          v_expected_task_count := v_expected_task_count + (v_stage_count * v_component_count);
          v_added_minutes := v_added_minutes + (v_standard * v_component_count);

          FOR v_component_unit IN 1..v_component_count LOOP
            INSERT INTO public.production_workpieces(
              production_order_id,order_item_id,unit_no,product_name,product_slug,size,color,
              image_url,source_kind,stock_status
            ) VALUES (
              v_po_id,NULL,v_component_unit,
              v_component->>'product_name',v_component->>'product_slug',
              COALESCE(NULLIF(v_component->>'size',''),'ชิ้น'),
              NULLIF(v_component->>'color',''),NULLIF(v_component->>'image_url',''),
              'product_set_component','not_eligible'
            ) RETURNING id INTO v_child_id;

            INSERT INTO public.product_set_workpiece_components(
              product_set_workpiece_id,component_workpiece_id,component_snapshot
            ) VALUES (v_parent_id,v_child_id,
              v_component || jsonb_build_object('component_instance_no',v_component_unit));

            PERFORM public._insert_production_snapshot_stages(
              v_po_id,v_item.id,v_child_id,v_component->>'product_name',
              v_component->>'product_slug',COALESCE(NULLIF(v_component->>'size',''),'ชิ้น'),
              v_standard,v_component->'stages'
            );
          END LOOP;

        ELSIF v_component->>'component_type'='ready_made_bouquet' THEN
          v_component_count := COALESCE((v_component->>'quantity')::integer,0);
          IF v_component_count < 1
             OR jsonb_typeof(v_component->'recipe_snapshot'->'components') IS DISTINCT FROM 'array'
             OR jsonb_array_length(v_component->'recipe_snapshot'->'components')=0
             OR COALESCE((v_component->'recipe_snapshot'->>'assembly_standard_minutes')::integer,0)<1
             OR NULLIF(BTRIM(v_component->'recipe_snapshot'->>'assembly_stage_name'),'') IS NULL THEN
            RAISE EXCEPTION 'product_set_nested_bouquet_snapshot_invalid:%',v_item.id;
          END IF;

          FOR v_bouquet_unit IN 1..v_component_count LOOP
            INSERT INTO public.production_workpieces(
              production_order_id,order_item_id,unit_no,product_name,product_slug,size,color,
              image_url,source_kind,stock_status
            ) VALUES (
              v_po_id,NULL,v_bouquet_unit,v_component->>'product_name',
              'ready-made-bouquet:'||(v_component->>'product_slug'),
              'ช่อสำเร็จรูป',NULL,NULLIF(v_component->>'image_url',''),'ready_made_bouquet','not_eligible'
            ) RETURNING id INTO v_bouquet_id;

            INSERT INTO public.product_set_workpiece_components(
              product_set_workpiece_id,component_workpiece_id,component_snapshot
            ) VALUES (v_parent_id,v_bouquet_id,
              v_component || jsonb_build_object('bouquet_unit_no',v_bouquet_unit));

            FOR v_recipe_component IN
              SELECT value FROM jsonb_array_elements(v_component->'recipe_snapshot'->'components')
            LOOP
              v_component_count := COALESCE((v_recipe_component->>'quantity')::integer,0);
              v_standard := COALESCE((v_recipe_component->>'standard_minutes')::integer,0);
              IF v_component_count < 1 OR v_standard < 1
                 OR jsonb_typeof(v_recipe_component->'stages') IS DISTINCT FROM 'array'
                 OR jsonb_array_length(v_recipe_component->'stages')=0 THEN
                RAISE EXCEPTION 'nested_bouquet_flower_snapshot_invalid:%',v_item.id;
              END IF;
              SELECT COUNT(*)::integer INTO v_stage_count
              FROM jsonb_array_elements(v_recipe_component->'stages');
              v_expected_task_count := v_expected_task_count + (v_stage_count * v_component_count);
              v_added_minutes := v_added_minutes + (v_standard * v_component_count);

              FOR v_component_unit IN 1..v_component_count LOOP
                INSERT INTO public.production_workpieces(
                  production_order_id,order_item_id,unit_no,product_name,product_slug,size,color,
                  image_url,source_kind,stock_status
                ) VALUES (
                  v_po_id,NULL,v_component_unit,
                  v_recipe_component->>'flower_name',v_recipe_component->>'flower_slug',
                  v_recipe_component->>'size',NULLIF(v_recipe_component->>'color',''),
                  NULL,'bouquet_component','not_eligible'
                ) RETURNING id INTO v_bouquet_component_id;

                INSERT INTO public.ready_made_bouquet_workpiece_components(
                  bouquet_workpiece_id,component_workpiece_id,recipe_component_snapshot
                ) VALUES (
                  v_bouquet_id,v_bouquet_component_id,
                  v_recipe_component || jsonb_build_object(
                    'bouquet_unit_no',v_bouquet_unit,
                    'component_instance_no',v_component_unit
                  )
                );

                PERFORM public._insert_production_snapshot_stages(
                  v_po_id,v_item.id,v_bouquet_component_id,
                  v_recipe_component->>'flower_name',v_recipe_component->>'flower_slug',
                  v_recipe_component->>'size',v_standard,v_recipe_component->'stages'
                );
              END LOOP;
            END LOOP;

            v_standard := (v_component->'recipe_snapshot'->>'assembly_standard_minutes')::integer;
            v_expected_task_count := v_expected_task_count + 1;
            v_added_minutes := v_added_minutes + v_standard;
            INSERT INTO public.production_tasks(
              production_order_id,order_item_id,workpiece_id,stage_template_id,
              product_name,product_slug,size,quantity,stage_name,stage_order,
              standard_unit_minutes,estimated_minutes,task_status
            ) VALUES (
              v_po_id,v_item.id,v_bouquet_id,NULL,
              v_component->>'product_name','ready-made-bouquet:'||(v_component->>'product_slug'),
              'ช่อสำเร็จรูป',1,v_component->'recipe_snapshot'->>'assembly_stage_name',
              999999,v_standard,v_standard,'pending'
            );
          END LOOP;

        ELSIF v_component->>'component_type' <> 'wrapping_material' THEN
          RAISE EXCEPTION 'unsupported_product_set_component_type:%',v_component->>'component_type';
        END IF;
      END LOOP;

      v_standard := v_set_snapshot.assembly_standard_minutes;
      IF v_standard < 1 THEN RAISE EXCEPTION 'product_set_assembly_settings_missing:%',v_item.id; END IF;
      v_expected_task_count := v_expected_task_count + 1;
      v_added_minutes := v_added_minutes + v_standard;

      INSERT INTO public.production_tasks(
        production_order_id,order_item_id,workpiece_id,stage_template_id,
        product_name,product_slug,size,quantity,stage_name,stage_order,
        standard_unit_minutes,estimated_minutes,task_status
      )
      VALUES (
        v_po_id,v_item.id,v_parent_id,NULL,
        v_item.product_name,'product-set:'||v_item.product_slug,'ชุดสินค้า',1,
        v_set_snapshot.assembly_stage_name,999999,v_set_snapshot.assembly_standard_minutes,
        v_set_snapshot.assembly_standard_minutes,'pending'
      );
    END LOOP;
  END LOOP;

  SELECT COUNT(*)::integer INTO v_actual_task_count
  FROM public.production_tasks WHERE production_order_id=v_po_id;

  IF v_actual_task_count - v_initial_task_count <> v_expected_task_count THEN
    RAISE EXCEPTION 'product_set_task_count_mismatch: expected %, created %',
      v_expected_task_count,v_actual_task_count-v_initial_task_count;
  END IF;

  UPDATE public.production_orders
  SET planned_minutes=planned_minutes+v_added_minutes,
      buffer_minutes=CEIL((planned_minutes+v_added_minutes)*0.20)::integer,
      updated_at=now()
  WHERE id=v_po_id;

  SELECT planned_minutes,buffer_minutes
  INTO v_total_planned_minutes,v_total_buffer_minutes
  FROM public.production_orders WHERE id=v_po_id;

  UPDATE public.production_alerts
  SET status='resolved',resolved_at=now(),
      resolved_by='3ee2f38f-0070-476f-b8fc-a15d7c20816c'::uuid,updated_at=now()
  WHERE order_id=p_order_id AND status='open'
    AND alert_type IN ('generation_failed','invalid_product_data');

  RETURN jsonb_build_object(
    'success',true,
    'code','created',
    'order_id',p_order_id,
    'production_order_id',v_po_id,
    'flower_item_count',(SELECT COUNT(*) FROM public.order_items WHERE order_id=p_order_id AND item_type='flower'),
    'ready_made_bouquet_item_count',(SELECT COUNT(*) FROM public.order_items WHERE order_id=p_order_id AND item_type='ready_made_bouquet'),
    'bouquet_component_workpiece_count',COALESCE((v_legacy_result->>'bouquet_component_workpiece_count')::integer,0),
    'crafted_product_item_count',(SELECT COUNT(*) FROM public.order_items WHERE order_id=p_order_id AND item_type='crafted_product'),
    'product_set_item_count',(SELECT COUNT(*) FROM public.order_items WHERE order_id=p_order_id AND item_type='product_set'),
    'planned_minutes',v_total_planned_minutes,
    'buffer_minutes',v_total_buffer_minutes,
    'expected_task_count',v_initial_task_count+v_expected_task_count,
    'added_task_count',v_expected_task_count,
    'created_task_count',v_actual_task_count,
    'added_planned_minutes',v_added_minutes
  );
END;
$$;

REVOKE ALL ON FUNCTION public.generate_production_order(bigint) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.generate_production_order(bigint) TO service_role;
REVOKE ALL ON FUNCTION public.generate_production_order_legacy(bigint) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.generate_production_order_legacy(bigint) TO service_role;

CREATE OR REPLACE FUNCTION public.record_production_workpiece_qc(
  p_workpiece_id bigint,p_result text,p_note text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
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
  ELSIF p_result<>'passed' AND v_workpiece.source_kind IN ('ready_made_bouquet','product_set') THEN
    UPDATE public.finished_goods_stock SET stock_status='removed',updated_at=now()
    WHERE workpiece_id=p_workpiece_id;
  END IF;

  RETURN jsonb_build_object(
    'success',true,'workpiece_id',p_workpiece_id,'qc_result',p_result,
    'stock_added',p_result='passed' AND v_workpiece.source_kind NOT IN ('bouquet_component','product_set_component') AND NOT v_is_product_set_child,
    'stock_id',v_stock_id
  );
END;
$$;

REVOKE ALL ON FUNCTION public.record_production_workpiece_qc(bigint,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.record_production_workpiece_qc(bigint,text,text) TO service_role;

-- Extend the existing cancellation preservation set: if any descendant of a
-- Product Set unit has started, preserve the parent, all sibling components,
-- and nested bouquet flowers so the entire physical set unit can be finished.
DO $$
DECLARE
  v_definition text;
  v_old text := $old$
  SELECT COALESCE(array_agg(DISTINCT preserved.id), ARRAY[]::bigint[])
  INTO v_preserved_bouquet_workpiece_ids
  FROM (
    SELECT link.bouquet_workpiece_id AS id
    FROM public.ready_made_bouquet_workpiece_components link
    JOIN public.production_workpieces component
      ON component.id = link.component_workpiece_id
    WHERE component.production_order_id = v_po.id
      AND component.workpiece_status IN ('in_progress','completed')

    UNION

    SELECT link.component_workpiece_id AS id
    FROM public.ready_made_bouquet_workpiece_components link
    WHERE link.bouquet_workpiece_id IN (
      SELECT started_link.bouquet_workpiece_id
      FROM public.ready_made_bouquet_workpiece_components started_link
      JOIN public.production_workpieces started_component
        ON started_component.id = started_link.component_workpiece_id
      WHERE started_component.production_order_id = v_po.id
        AND started_component.workpiece_status IN ('in_progress','completed')
    )
  ) preserved;
$old$;
  v_new text := $new$
  WITH RECURSIVE product_set_tree AS (
    SELECT link.product_set_workpiece_id AS root_id,
           link.component_workpiece_id AS piece_id
    FROM public.product_set_workpiece_components link
    UNION ALL
    SELECT tree.root_id, bouquet_link.component_workpiece_id
    FROM product_set_tree tree
    JOIN public.ready_made_bouquet_workpiece_components bouquet_link
      ON bouquet_link.bouquet_workpiece_id=tree.piece_id
  ),
  started_set_roots AS (
    SELECT DISTINCT tree.root_id
    FROM product_set_tree tree
    JOIN public.production_workpieces piece ON piece.id=tree.piece_id
    WHERE piece.production_order_id=v_po.id
      AND piece.workpiece_status IN ('in_progress','completed')
    UNION
    SELECT link.product_set_workpiece_id
    FROM public.product_set_workpiece_components link
    JOIN public.production_workpieces parent_piece
      ON parent_piece.id=link.product_set_workpiece_id
    WHERE parent_piece.production_order_id=v_po.id
      AND parent_piece.workpiece_status IN ('in_progress','completed')
  )
  SELECT COALESCE(array_agg(DISTINCT preserved.id),ARRAY[]::bigint[])
  INTO v_preserved_bouquet_workpiece_ids
  FROM (
    SELECT link.bouquet_workpiece_id AS id
    FROM public.ready_made_bouquet_workpiece_components link
    JOIN public.production_workpieces component ON component.id=link.component_workpiece_id
    WHERE component.production_order_id=v_po.id
      AND component.workpiece_status IN ('in_progress','completed')
    UNION
    SELECT link.component_workpiece_id AS id
    FROM public.ready_made_bouquet_workpiece_components link
    WHERE link.bouquet_workpiece_id IN (
      SELECT started_link.bouquet_workpiece_id
      FROM public.ready_made_bouquet_workpiece_components started_link
      JOIN public.production_workpieces started_component ON started_component.id=started_link.component_workpiece_id
      WHERE started_component.production_order_id=v_po.id
        AND started_component.workpiece_status IN ('in_progress','completed')
    )
    UNION
    SELECT root_id FROM started_set_roots
    UNION
    SELECT tree.piece_id FROM product_set_tree tree
    JOIN started_set_roots roots ON roots.root_id=tree.root_id
  ) preserved;
$new$;
BEGIN
  SELECT pg_get_functiondef('public.apply_production_order_cancellation(bigint)'::regprocedure)
  INTO v_definition;
  IF position(v_old IN v_definition)=0 THEN
    RAISE EXCEPTION 'cancellation_preservation_patch_target_not_found';
  END IF;
  v_definition:=replace(v_definition,v_old,v_new);
  EXECUTE v_definition;
END;
$$;

COMMENT ON FUNCTION public.generate_production_order(bigint) IS
  'Generates existing flower/bouquet production plus immutable crafted-product and Product Set workpiece trees.';
