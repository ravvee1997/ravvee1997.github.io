
ALTER TABLE public.production_orders
ADD COLUMN material_readiness_status text NOT NULL DEFAULT 'ready'
CHECK (material_readiness_status IN ('pending','blocked','ready'));
ALTER TABLE public.production_orders
ALTER COLUMN material_readiness_status SET DEFAULT 'pending';
CREATE INDEX production_orders_material_readiness_idx
ON public.production_orders(material_readiness_status,production_status);

CREATE TABLE public.production_materials (
  id bigserial PRIMARY KEY,
  material_name text NOT NULL CHECK (length(btrim(material_name))>0),
  unit text NOT NULL CHECK (length(btrim(unit))>0),
  category text NOT NULL DEFAULT 'other',
  unit_cost numeric(12,4) CHECK (unit_cost IS NULL OR unit_cost>=0),
  notes text,
  is_active boolean NOT NULL DEFAULT true,
  created_by uuid NOT NULL DEFAULT auth.uid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX production_materials_name_unit_unique
ON public.production_materials(lower(material_name),lower(unit));

CREATE TABLE public.production_material_recipe_versions (
  id bigserial PRIMARY KEY,
  product_slug text NOT NULL,
  product_name text NOT NULL,
  size text NOT NULL,
  color text NOT NULL DEFAULT '*',
  version_no integer NOT NULL CHECK (version_no>0),
  change_reason text NOT NULL CHECK (length(btrim(change_reason))>0),
  is_current boolean NOT NULL DEFAULT true,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(product_slug,size,color,version_no)
);
CREATE UNIQUE INDEX production_material_recipe_current_unique
ON public.production_material_recipe_versions(product_slug,size,color)
WHERE is_current=true;
CREATE INDEX production_material_recipe_lookup_idx
ON public.production_material_recipe_versions(product_slug,size,color,is_current);

CREATE TABLE public.production_material_recipe_items (
  id bigserial PRIMARY KEY,
  recipe_version_id bigint NOT NULL REFERENCES public.production_material_recipe_versions(id) ON DELETE RESTRICT,
  material_id bigint NOT NULL REFERENCES public.production_materials(id) ON DELETE RESTRICT,
  material_name_snapshot text NOT NULL,
  unit_snapshot text NOT NULL,
  quantity_per_unit numeric(12,3) NOT NULL CHECK (quantity_per_unit>0),
  unit_cost_snapshot numeric(12,4),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(recipe_version_id,material_id)
);
CREATE INDEX production_material_recipe_items_material_idx
ON public.production_material_recipe_items(material_id);

CREATE TABLE public.production_material_readiness_checks (
  id bigserial PRIMARY KEY,
  production_order_id bigint NOT NULL UNIQUE REFERENCES public.production_orders(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','blocked','ready')),
  blockers jsonb NOT NULL DEFAULT '[]'::jsonb,
  recipe_snapshot jsonb NOT NULL DEFAULT '[]'::jsonb,
  checked_at timestamptz NOT NULL DEFAULT now(),
  confirmed_at timestamptz,
  confirmed_by uuid,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX production_material_readiness_status_idx
ON public.production_material_readiness_checks(status,updated_at DESC);

CREATE TABLE public.production_material_readiness_items (
  id bigserial PRIMARY KEY,
  readiness_check_id bigint NOT NULL REFERENCES public.production_material_readiness_checks(id) ON DELETE CASCADE,
  material_id bigint NOT NULL REFERENCES public.production_materials(id) ON DELETE RESTRICT,
  material_name_snapshot text NOT NULL,
  unit_snapshot text NOT NULL,
  required_quantity numeric(12,3) NOT NULL CHECK (required_quantity>=0),
  available_quantity numeric(12,3) NOT NULL DEFAULT 0 CHECK (available_quantity>=0),
  shortage_quantity numeric(12,3) NOT NULL DEFAULT 0 CHECK (shortage_quantity>=0),
  purchase_status text NOT NULL DEFAULT 'to_buy'
    CHECK (purchase_status IN ('to_buy','ordered','received','not_needed')),
  source_products jsonb NOT NULL DEFAULT '[]'::jsonb,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(readiness_check_id,material_id)
);
CREATE INDEX production_material_readiness_items_material_idx
ON public.production_material_readiness_items(material_id);
CREATE INDEX production_material_readiness_items_shortage_idx
ON public.production_material_readiness_items(readiness_check_id,material_id)
WHERE shortage_quantity>0;

ALTER TABLE public.production_materials ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.production_materials FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.production_materials TO authenticated;
CREATE POLICY production_materials_owner_read
ON public.production_materials FOR SELECT TO authenticated
USING ((SELECT auth.uid())='3ee2f38f-0070-476f-b8fc-a15d7c20816c'::uuid);

ALTER TABLE public.production_material_recipe_versions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.production_material_recipe_versions FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.production_material_recipe_versions TO authenticated;
CREATE POLICY production_material_recipe_versions_owner_read
ON public.production_material_recipe_versions FOR SELECT TO authenticated
USING ((SELECT auth.uid())='3ee2f38f-0070-476f-b8fc-a15d7c20816c'::uuid);

ALTER TABLE public.production_material_recipe_items ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.production_material_recipe_items FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.production_material_recipe_items TO authenticated;
CREATE POLICY production_material_recipe_items_owner_read
ON public.production_material_recipe_items FOR SELECT TO authenticated
USING ((SELECT auth.uid())='3ee2f38f-0070-476f-b8fc-a15d7c20816c'::uuid);

ALTER TABLE public.production_material_readiness_checks ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.production_material_readiness_checks FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.production_material_readiness_checks TO authenticated;
CREATE POLICY production_material_readiness_checks_owner_read
ON public.production_material_readiness_checks FOR SELECT TO authenticated
USING ((SELECT auth.uid())='3ee2f38f-0070-476f-b8fc-a15d7c20816c'::uuid);

ALTER TABLE public.production_material_readiness_items ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.production_material_readiness_items FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.production_material_readiness_items TO authenticated;
CREATE POLICY production_material_readiness_items_owner_read
ON public.production_material_readiness_items FOR SELECT TO authenticated
USING ((SELECT auth.uid())='3ee2f38f-0070-476f-b8fc-a15d7c20816c'::uuid);

CREATE OR REPLACE FUNCTION private.calculate_production_material_readiness(p_production_order_id bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_group record;
  v_recipe public.production_material_recipe_versions%ROWTYPE;
  v_item record;
  v_item_count integer;
  v_leaf_count integer:=0;
  v_blockers jsonb:='[]'::jsonb;
  v_recipe_snapshot jsonb:='[]'::jsonb;
  v_material_totals jsonb:='{}'::jsonb;
  v_materials jsonb:='[]'::jsonb;
  v_existing jsonb;
  v_key text;
  v_required numeric;
  v_sources jsonb;
BEGIN
  IF auth.uid() IS DISTINCT FROM '3ee2f38f-0070-476f-b8fc-a15d7c20816c'::uuid THEN RAISE EXCEPTION 'unauthorized'; END IF;

  IF EXISTS (
    SELECT 1 FROM public.production_workpieces w
    WHERE w.production_order_id=p_production_order_id
      AND w.workpiece_status<>'canceled'
      AND w.product_slug IS NULL
      AND w.source_kind<>'product_set_component'
  ) THEN
    v_blockers:=v_blockers||jsonb_build_array('มีชิ้นงานที่ยังไม่ระบุสินค้า จึงคำนวณสูตรวัสดุไม่ได้');
  END IF;

  FOR v_group IN
    SELECT w.product_slug,MAX(w.product_name) AS product_name,w.size,
      COALESCE(NULLIF(w.color,''),'*') AS color_key,COUNT(*)::integer AS unit_count
    FROM public.production_workpieces w
    WHERE w.production_order_id=p_production_order_id
      AND w.workpiece_status<>'canceled'
      AND w.product_slug IS NOT NULL
      AND w.size IS NOT NULL
      AND NOT (
        w.source_kind='product_set'
        AND EXISTS (SELECT 1 FROM public.product_set_workpiece_components c WHERE c.product_set_workpiece_id=w.id)
      )
      AND NOT (
        w.source_kind='ready_made_bouquet'
        AND EXISTS (SELECT 1 FROM public.ready_made_bouquet_workpiece_components c WHERE c.bouquet_workpiece_id=w.id)
      )
    GROUP BY w.product_slug,w.size,COALESCE(NULLIF(w.color,''),'*')
    ORDER BY w.product_slug,w.size,color_key
  LOOP
    v_leaf_count:=v_leaf_count+v_group.unit_count;
    SELECT * INTO v_recipe
    FROM public.production_material_recipe_versions
    WHERE product_slug=v_group.product_slug AND size=v_group.size
      AND color=v_group.color_key AND is_current=true
    LIMIT 1;
    IF NOT FOUND AND v_group.color_key<>'*' THEN
      SELECT * INTO v_recipe
      FROM public.production_material_recipe_versions
      WHERE product_slug=v_group.product_slug AND size=v_group.size
        AND color='*' AND is_current=true
      LIMIT 1;
    END IF;
    IF NOT FOUND THEN
      v_blockers:=v_blockers||jsonb_build_array(
        'ยังไม่มีสูตรวัสดุ: '||COALESCE(v_group.product_name,v_group.product_slug)||' · '||v_group.size||' · '||v_group.color_key
      );
      CONTINUE;
    END IF;

    SELECT count(*)::integer INTO v_item_count
    FROM public.production_material_recipe_items
    WHERE recipe_version_id=v_recipe.id;
    IF v_item_count=0 THEN
      v_blockers:=v_blockers||jsonb_build_array('สูตรวัสดุไม่มีรายการ: '||v_group.product_name||' · v'||v_recipe.version_no);
      CONTINUE;
    END IF;

    v_recipe_snapshot:=v_recipe_snapshot||jsonb_build_array(jsonb_build_object(
      'product_slug',v_group.product_slug,'product_name',v_group.product_name,
      'size',v_group.size,'color',v_group.color_key,'unit_count',v_group.unit_count,
      'recipe_version_id',v_recipe.id,'version_no',v_recipe.version_no
    ));

    FOR v_item IN
      SELECT i.material_id,i.material_name_snapshot,i.unit_snapshot,i.quantity_per_unit,i.unit_cost_snapshot
      FROM public.production_material_recipe_items i
      WHERE i.recipe_version_id=v_recipe.id
      ORDER BY i.material_id
    LOOP
      v_key:=v_item.material_id::text;
      v_existing:=v_material_totals->v_key;
      v_required:=COALESCE((v_existing->>'required_quantity')::numeric,0)
        +(v_item.quantity_per_unit*v_group.unit_count);
      v_sources:=COALESCE(v_existing->'source_products','[]'::jsonb)||jsonb_build_array(jsonb_build_object(
        'product_slug',v_group.product_slug,'product_name',v_group.product_name,
        'size',v_group.size,'color',v_group.color_key,'unit_count',v_group.unit_count,
        'recipe_version_id',v_recipe.id,'version_no',v_recipe.version_no
      ));
      v_material_totals:=jsonb_set(v_material_totals,ARRAY[v_key],jsonb_build_object(
        'material_id',v_item.material_id,'material_name',v_item.material_name_snapshot,
        'unit',v_item.unit_snapshot,'required_quantity',v_required,
        'unit_cost_snapshot',v_item.unit_cost_snapshot,'source_products',v_sources
      ),true);
    END LOOP;
  END LOOP;

  IF v_leaf_count=0 THEN v_blockers:=v_blockers||jsonb_build_array('ไม่พบชิ้นงานที่ใช้คำนวณสูตรวัสดุ'); END IF;
  SELECT COALESCE(jsonb_agg(value ORDER BY key),'[]'::jsonb)
  INTO v_materials FROM jsonb_each(v_material_totals);

  RETURN jsonb_build_object(
    'ready',jsonb_array_length(v_blockers)=0 AND jsonb_array_length(v_materials)>0,
    'blockers',v_blockers,'recipe_snapshot',v_recipe_snapshot,'materials',v_materials,
    'workpiece_count',v_leaf_count
  );
END;
$function$


CREATE OR REPLACE FUNCTION private.confirm_production_material_readiness(p_check_id bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE v_check public.production_material_readiness_checks%ROWTYPE;
BEGIN
  IF auth.uid() IS DISTINCT FROM '3ee2f38f-0070-476f-b8fc-a15d7c20816c'::uuid THEN RAISE EXCEPTION 'unauthorized'; END IF;
  PERFORM pg_advisory_xact_lock(73192461);
  SELECT * INTO v_check FROM public.production_material_readiness_checks WHERE id=p_check_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'material_readiness_check_not_found'; END IF;
  PERFORM 1 FROM public.production_orders WHERE id=v_check.production_order_id FOR UPDATE;
  IF jsonb_array_length(v_check.blockers)>0 THEN RAISE EXCEPTION 'material_recipe_missing'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.production_material_readiness_items WHERE readiness_check_id=p_check_id)
    OR EXISTS (SELECT 1 FROM public.production_material_readiness_items WHERE readiness_check_id=p_check_id AND shortage_quantity>0)
  THEN RAISE EXCEPTION 'material_shortage_remaining'; END IF;
  IF EXISTS (
    SELECT 1 FROM public.production_tasks t
    WHERE t.production_order_id=v_check.production_order_id AND t.task_status IN ('in_progress','completed')
  ) THEN RAISE EXCEPTION 'material_readiness_locked_after_production_started'; END IF;

  UPDATE public.production_material_readiness_checks
  SET status='ready',confirmed_at=now(),confirmed_by=auth.uid(),updated_at=now()
  WHERE id=p_check_id;
  UPDATE public.production_orders SET material_readiness_status='ready',updated_at=now()
  WHERE id=v_check.production_order_id;
  RETURN jsonb_build_object('success',true,'check_id',p_check_id,'production_order_id',v_check.production_order_id,'status','ready');
END;
$function$


CREATE OR REPLACE FUNCTION private.get_inventory_quest_summary()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE v_ready integer; v_pending integer; v_blocked integer; v_buy_lines integer; v_shortage_materials integer;
BEGIN
  IF auth.uid() IS DISTINCT FROM '3ee2f38f-0070-476f-b8fc-a15d7c20816c'::uuid THEN RAISE EXCEPTION 'unauthorized'; END IF;
  SELECT
    count(*) FILTER (WHERE material_readiness_status='ready')::integer,
    count(*) FILTER (WHERE material_readiness_status='pending')::integer,
    count(*) FILTER (WHERE material_readiness_status='blocked')::integer
  INTO v_ready,v_pending,v_blocked
  FROM public.production_orders
  WHERE production_status IN ('planned','in_progress');

  SELECT count(*)::integer,count(DISTINCT i.material_id)::integer
  INTO v_buy_lines,v_shortage_materials
  FROM public.production_material_readiness_items i
  JOIN public.production_material_readiness_checks c ON c.id=i.readiness_check_id
  JOIN public.production_orders po ON po.id=c.production_order_id
  WHERE po.production_status IN ('planned','in_progress')
    AND c.status='blocked' AND i.shortage_quantity>0
    AND i.purchase_status IN ('to_buy','ordered');

  RETURN jsonb_build_object('ready_orders',COALESCE(v_ready,0),'pending_orders',COALESCE(v_pending,0),
    'blocked_orders',COALESCE(v_blocked,0),'buy_lines',COALESCE(v_buy_lines,0),
    'shortage_materials',COALESCE(v_shortage_materials,0));
END;
$function$


CREATE OR REPLACE FUNCTION private.refresh_production_material_readiness(p_production_order_id bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_order public.production_orders%ROWTYPE;
  v_check public.production_material_readiness_checks%ROWTYPE;
  v_calc jsonb;
  v_material jsonb;
  v_check_id bigint;
  v_status text;
  v_started boolean;
  v_items jsonb;
BEGIN
  IF auth.uid() IS DISTINCT FROM '3ee2f38f-0070-476f-b8fc-a15d7c20816c'::uuid THEN RAISE EXCEPTION 'unauthorized'; END IF;
  PERFORM pg_advisory_xact_lock(73192461);
  SELECT * INTO v_order FROM public.production_orders WHERE id=p_production_order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'production_order_not_found'; END IF;
  IF v_order.production_status NOT IN ('planned','in_progress') THEN RAISE EXCEPTION 'production_order_not_active'; END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.production_tasks t
    WHERE t.production_order_id=p_production_order_id AND t.task_status IN ('in_progress','completed')
  ) OR EXISTS (
    SELECT 1 FROM public.production_work_sessions s WHERE s.production_order_id=p_production_order_id
  ) INTO v_started;

  SELECT * INTO v_check FROM public.production_material_readiness_checks
  WHERE production_order_id=p_production_order_id;

  IF v_started THEN
    IF FOUND THEN
      SELECT COALESCE(jsonb_agg(to_jsonb(i) ORDER BY i.material_name_snapshot),'[]'::jsonb)
      INTO v_items FROM public.production_material_readiness_items i WHERE i.readiness_check_id=v_check.id;
      RETURN jsonb_build_object('success',true,'legacy_started',false,'check_id',v_check.id,
        'status',v_check.status,'blockers',v_check.blockers,'recipe_snapshot',v_check.recipe_snapshot,'items',v_items,
        'message','งานเริ่มผลิตแล้ว · ใช้สูตรวัสดุฉบับเดิม ไม่เปลี่ยนย้อนหลัง');
    END IF;
    RETURN jsonb_build_object('success',true,'legacy_started',true,'status','ready',
      'message','งานนี้เริ่มผลิตแล้วก่อนเปิดระบบตรวจวัสดุ จึงไม่บังคับตรวจย้อนหลัง');
  END IF;

  v_calc:=private.calculate_production_material_readiness(p_production_order_id);
  INSERT INTO public.production_material_readiness_checks(
    production_order_id,status,blockers,recipe_snapshot,checked_at,confirmed_at,confirmed_by,created_by
  ) VALUES(
    p_production_order_id,'pending',COALESCE(v_calc->'blockers','[]'::jsonb),
    COALESCE(v_calc->'recipe_snapshot','[]'::jsonb),now(),NULL,NULL,auth.uid()
  )
  ON CONFLICT(production_order_id) DO UPDATE SET
    status='pending',blockers=EXCLUDED.blockers,recipe_snapshot=EXCLUDED.recipe_snapshot,
    checked_at=now(),confirmed_at=NULL,confirmed_by=NULL,updated_at=now()
  RETURNING id INTO v_check_id;

  DELETE FROM public.production_material_readiness_items
  WHERE readiness_check_id=v_check_id
    AND material_id NOT IN (
      SELECT (x.value->>'material_id')::bigint
      FROM jsonb_array_elements(COALESCE(v_calc->'materials','[]'::jsonb)) x(value)
    );

  FOR v_material IN SELECT value FROM jsonb_array_elements(COALESCE(v_calc->'materials','[]'::jsonb))
  LOOP
    INSERT INTO public.production_material_readiness_items(
      readiness_check_id,material_id,material_name_snapshot,unit_snapshot,
      required_quantity,available_quantity,shortage_quantity,purchase_status,source_products
    ) VALUES(
      v_check_id,(v_material->>'material_id')::bigint,v_material->>'material_name',v_material->>'unit',
      (v_material->>'required_quantity')::numeric,0,(v_material->>'required_quantity')::numeric,'to_buy',
      COALESCE(v_material->'source_products','[]'::jsonb)
    )
    ON CONFLICT(readiness_check_id,material_id) DO UPDATE SET
      material_name_snapshot=EXCLUDED.material_name_snapshot,
      unit_snapshot=EXCLUDED.unit_snapshot,
      required_quantity=EXCLUDED.required_quantity,
      shortage_quantity=GREATEST(EXCLUDED.required_quantity-public.production_material_readiness_items.available_quantity,0),
      purchase_status=CASE
        WHEN GREATEST(EXCLUDED.required_quantity-public.production_material_readiness_items.available_quantity,0)>0
          AND public.production_material_readiness_items.purchase_status='received' THEN 'to_buy'
        WHEN GREATEST(EXCLUDED.required_quantity-public.production_material_readiness_items.available_quantity,0)=0
          AND public.production_material_readiness_items.purchase_status IN ('to_buy','ordered') THEN 'received'
        ELSE public.production_material_readiness_items.purchase_status END,
      source_products=EXCLUDED.source_products,updated_at=now();
  END LOOP;

  IF jsonb_array_length(COALESCE(v_calc->'blockers','[]'::jsonb))>0
    OR NOT EXISTS (SELECT 1 FROM public.production_material_readiness_items i WHERE i.readiness_check_id=v_check_id)
    OR EXISTS (SELECT 1 FROM public.production_material_readiness_items i WHERE i.readiness_check_id=v_check_id AND i.shortage_quantity>0)
  THEN v_status:='blocked';
  ELSE v_status:='pending';
  END IF;

  UPDATE public.production_material_readiness_checks SET status=v_status,updated_at=now() WHERE id=v_check_id;
  UPDATE public.production_orders SET material_readiness_status=v_status,updated_at=now() WHERE id=p_production_order_id;

  SELECT COALESCE(jsonb_agg(to_jsonb(i) ORDER BY i.material_name_snapshot),'[]'::jsonb)
  INTO v_items FROM public.production_material_readiness_items i WHERE i.readiness_check_id=v_check_id;
  SELECT * INTO v_check FROM public.production_material_readiness_checks WHERE id=v_check_id;
  RETURN jsonb_build_object('success',true,'legacy_started',false,'check_id',v_check_id,
    'status',v_status,'blockers',v_check.blockers,'recipe_snapshot',v_check.recipe_snapshot,'items',v_items);
END;
$function$


CREATE OR REPLACE FUNCTION private.save_production_material(p_material_id bigint, p_material_name text, p_unit text, p_category text, p_unit_cost numeric, p_notes text, p_is_active boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE v_material public.production_materials%ROWTYPE; v_id bigint;
BEGIN
  IF auth.uid() IS DISTINCT FROM '3ee2f38f-0070-476f-b8fc-a15d7c20816c'::uuid THEN RAISE EXCEPTION 'unauthorized'; END IF;
  IF NULLIF(btrim(p_material_name),'') IS NULL OR NULLIF(btrim(p_unit),'') IS NULL THEN
    RAISE EXCEPTION 'material_name_and_unit_required';
  END IF;
  IF p_unit_cost IS NOT NULL AND p_unit_cost<0 THEN RAISE EXCEPTION 'invalid_material_unit_cost'; END IF;
  PERFORM pg_advisory_xact_lock(73192461);

  IF p_material_id IS NULL THEN
    INSERT INTO public.production_materials(material_name,unit,category,unit_cost,notes,is_active,created_by)
    VALUES(btrim(p_material_name),btrim(p_unit),COALESCE(NULLIF(btrim(p_category),''),'other'),p_unit_cost,p_notes,COALESCE(p_is_active,true),auth.uid())
    RETURNING id INTO v_id;
  ELSE
    SELECT * INTO v_material FROM public.production_materials WHERE id=p_material_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'material_not_found'; END IF;
    IF v_material.unit IS DISTINCT FROM btrim(p_unit) AND EXISTS (
      SELECT 1 FROM public.production_material_recipe_items i WHERE i.material_id=p_material_id
    ) THEN RAISE EXCEPTION 'material_unit_locked_after_bom_use'; END IF;
    IF COALESCE(p_is_active,true)=false AND EXISTS (
      SELECT 1 FROM public.production_material_recipe_items i
      JOIN public.production_material_recipe_versions v ON v.id=i.recipe_version_id
      WHERE i.material_id=p_material_id AND v.is_current=true
    ) THEN RAISE EXCEPTION 'material_used_in_current_recipe'; END IF;
    UPDATE public.production_materials
    SET material_name=btrim(p_material_name),unit=btrim(p_unit),
        category=COALESCE(NULLIF(btrim(p_category),''),'other'),
        unit_cost=p_unit_cost,notes=p_notes,is_active=COALESCE(p_is_active,true),updated_at=now()
    WHERE id=p_material_id RETURNING id INTO v_id;
  END IF;
  RETURN jsonb_build_object('success',true,'material_id',v_id);
END;
$function$


CREATE OR REPLACE FUNCTION private.save_production_material_readiness_items(p_check_id bigint, p_items jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_check public.production_material_readiness_checks%ROWTYPE;
  v_item jsonb;
  v_available numeric;
  v_purchase text;
  v_shortage numeric;
  v_status text;
  v_items jsonb;
BEGIN
  IF auth.uid() IS DISTINCT FROM '3ee2f38f-0070-476f-b8fc-a15d7c20816c'::uuid THEN RAISE EXCEPTION 'unauthorized'; END IF;
  IF jsonb_typeof(p_items)<>'array' THEN RAISE EXCEPTION 'invalid_material_readiness_items'; END IF;
  PERFORM pg_advisory_xact_lock(73192461);
  SELECT * INTO v_check FROM public.production_material_readiness_checks WHERE id=p_check_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'material_readiness_check_not_found'; END IF;
  IF EXISTS (
    SELECT 1 FROM public.production_tasks t
    WHERE t.production_order_id=v_check.production_order_id AND t.task_status IN ('in_progress','completed')
  ) THEN RAISE EXCEPTION 'material_readiness_locked_after_production_started'; END IF;

  FOR v_item IN SELECT value FROM jsonb_array_elements(p_items)
  LOOP
    v_available:=COALESCE((v_item->>'available_quantity')::numeric,0);
    v_purchase:=COALESCE(v_item->>'purchase_status','to_buy');
    IF v_available<0 OR v_purchase NOT IN ('to_buy','ordered','received','not_needed') THEN
      RAISE EXCEPTION 'invalid_material_readiness_item';
    END IF;
    SELECT GREATEST(required_quantity-v_available,0) INTO v_shortage
    FROM public.production_material_readiness_items
    WHERE id=(v_item->>'id')::bigint AND readiness_check_id=p_check_id
    FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'material_readiness_item_not_found'; END IF;
    IF v_shortage>0 AND v_purchase IN ('received','not_needed') THEN
      RAISE EXCEPTION 'material_shortage_not_received';
    END IF;
    IF v_shortage=0 AND v_purchase IN ('to_buy','ordered') THEN v_purchase:='received'; END IF;
    UPDATE public.production_material_readiness_items
    SET available_quantity=v_available,shortage_quantity=v_shortage,
        purchase_status=v_purchase,notes=COALESCE(v_item->>'notes',notes),updated_at=now()
    WHERE id=(v_item->>'id')::bigint AND readiness_check_id=p_check_id;
  END LOOP;

  IF jsonb_array_length(v_check.blockers)>0 OR EXISTS (
    SELECT 1 FROM public.production_material_readiness_items
    WHERE readiness_check_id=p_check_id AND shortage_quantity>0
  ) THEN v_status:='blocked'; ELSE v_status:='pending'; END IF;

  UPDATE public.production_material_readiness_checks
  SET status=v_status,confirmed_at=NULL,confirmed_by=NULL,updated_at=now()
  WHERE id=p_check_id;
  UPDATE public.production_orders SET material_readiness_status=v_status,updated_at=now()
  WHERE id=v_check.production_order_id;

  SELECT COALESCE(jsonb_agg(to_jsonb(i) ORDER BY i.material_name_snapshot),'[]'::jsonb)
  INTO v_items FROM public.production_material_readiness_items i WHERE i.readiness_check_id=p_check_id;
  RETURN jsonb_build_object('success',true,'check_id',p_check_id,'status',v_status,'items',v_items);
END;
$function$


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


CREATE OR REPLACE FUNCTION public.confirm_production_material_readiness(p_check_id bigint)
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO ''
AS $function$
  SELECT private.confirm_production_material_readiness(p_check_id);
$function$


CREATE OR REPLACE FUNCTION public.get_inventory_quest_summary()
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO ''
AS $function$
  SELECT private.get_inventory_quest_summary();
$function$


CREATE OR REPLACE FUNCTION public.refresh_production_material_readiness(p_production_order_id bigint)
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO ''
AS $function$
  SELECT private.refresh_production_material_readiness(p_production_order_id);
$function$


CREATE OR REPLACE FUNCTION public.save_production_material(p_material_id bigint, p_material_name text, p_unit text, p_category text, p_unit_cost numeric, p_notes text, p_is_active boolean)
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO ''
AS $function$
  SELECT private.save_production_material(p_material_id,p_material_name,p_unit,p_category,p_unit_cost,p_notes,p_is_active);
$function$


CREATE OR REPLACE FUNCTION public.save_production_material_readiness_items(p_check_id bigint, p_items jsonb)
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO ''
AS $function$
  SELECT private.save_production_material_readiness_items(p_check_id,p_items);
$function$


CREATE OR REPLACE FUNCTION public.save_production_material_recipe(p_product_slug text, p_product_name text, p_size text, p_color text, p_change_reason text, p_items jsonb)
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO ''
AS $function$
  SELECT private.save_production_material_recipe(p_product_slug,p_product_name,p_size,p_color,p_change_reason,p_items);
$function$


CREATE OR REPLACE FUNCTION public.start_production_work_session(p_schedule_entry_id bigint, p_note text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_entry public.production_schedule_entries%ROWTYPE;
  v_task public.production_tasks%ROWTYPE;
  v_production_order public.production_orders%ROWTYPE;
  v_calendar public.production_calendar_days%ROWTYPE;
  v_session_id bigint;
  v_work_type text;
  v_actor uuid;
  v_order_status text;
  v_today date;
BEGIN
  IF auth.role() <> 'service_role' THEN
    RAISE EXCEPTION 'unauthorized';
  END IF;

  PERFORM pg_advisory_xact_lock(73192461);

  v_actor := COALESCE(
    auth.uid(),
    '3ee2f38f-0070-476f-b8fc-a15d7c20816c'::uuid
  );

  v_today := (now() AT TIME ZONE 'Asia/Bangkok')::date;

  -- 1. ล็อก Schedule Entry
  SELECT *
  INTO v_entry
  FROM public.production_schedule_entries
  WHERE id = p_schedule_entry_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'schedule_entry_not_found';
  END IF;

  IF v_entry.entry_type NOT IN (
    'production',
    'final_qc',
    'packing'
  ) THEN
    RAISE EXCEPTION 'invalid_work_type';
  END IF;

  IF v_entry.entry_status NOT IN (
    'planned',
    'in_progress'
  ) THEN
    RAISE EXCEPTION 'schedule_entry_not_active';
  END IF;

  -- 2. ต้องเป็นงานที่กำหนดไว้สำหรับวันนี้
  IF v_entry.work_date <> v_today THEN
    RAISE EXCEPTION 'work_date_not_today';
  END IF;

  -- 3. ตรวจและล็อก Calendar Day
  SELECT *
  INTO v_calendar
  FROM public.production_calendar_days
  WHERE work_date = v_entry.work_date
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'calendar_day_not_found';
  END IF;

  IF NOT v_calendar.is_working_day THEN
    RAISE EXCEPTION 'calendar_day_not_working';
  END IF;

  -- วันที่เต็มยังทำงานตามตารางที่จองไว้ได้
  -- แต่วันที่เจ้าของล็อกเองห้ามเริ่มงาน
  IF v_calendar.lock_status = 'locked'
     AND COALESCE(v_calendar.lock_reason, '') <> 'capacity_full' THEN
    RAISE EXCEPTION 'calendar_day_locked';
  END IF;

  -- 4. ตรวจ Production Order ที่เกี่ยวข้อง
  SELECT *
  INTO v_production_order
  FROM public.production_orders
  WHERE id = v_entry.production_order_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'production_order_not_found';
  END IF;

  -- ล็อก Production Order ก่อนตรวจแหล่งที่มาของงาน
  SELECT * INTO v_production_order
  FROM public.production_orders
  WHERE id = v_entry.production_order_id
  FOR UPDATE;

  IF v_production_order.production_status NOT IN ('planned','in_progress') THEN
    RAISE EXCEPTION 'production_order_not_active';
  END IF;

  IF v_production_order.production_kind = 'customer' THEN
    SELECT status INTO v_order_status
    FROM public.orders
    WHERE id = v_production_order.order_id
    FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'order_not_found'; END IF;
    IF v_order_status NOT IN ('confirmed','payment_confirmed','preparing')
     AND NOT (
       v_order_status = 'canceled'
       AND v_entry.entry_type = 'production'
       AND EXISTS (
         SELECT 1 FROM public.production_tasks t
         JOIN public.production_workpieces w ON w.id=t.workpiece_id
         WHERE t.id=v_entry.production_task_id
           AND w.workpiece_status='in_progress'
       )
     ) THEN
    RAISE EXCEPTION 'order_status_not_allowed';
  END IF;
  END IF;

  -- 5. ตรวจ Task สำหรับงานผลิต
  IF v_entry.entry_type = 'production' THEN
    IF COALESCE(v_production_order.material_readiness_status,'ready') <> 'ready' THEN
      RAISE EXCEPTION 'material_readiness_not_confirmed';
    END IF;

    SELECT *
    INTO v_task
    FROM public.production_tasks
    WHERE id = v_entry.production_task_id
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'production_task_not_found';
    END IF;

    IF v_task.production_order_id <> v_entry.production_order_id THEN
      RAISE EXCEPTION 'task_order_mismatch';
    END IF;

    IF v_task.task_status NOT IN (
      'pending',
      'in_progress'
    ) THEN
      RAISE EXCEPTION 'production_task_not_active';
    END IF;

    -- ขั้นตอนก่อนหน้าของสินค้าชิ้นเดียวกันต้องเสร็จทั้งหมด
    IF EXISTS (
      SELECT 1
      FROM public.production_tasks previous_task
      WHERE previous_task.production_order_id = v_task.production_order_id
        AND previous_task.workpiece_id = v_task.workpiece_id
        AND previous_task.stage_order < v_task.stage_order
        AND previous_task.task_status <> 'completed'
    ) THEN
      RAISE EXCEPTION 'previous_stage_not_completed';
    END IF;

    -- ป้องกัน Timer ซ้อนใน Task เดียวกัน
    IF EXISTS (
      SELECT 1
      FROM public.production_work_sessions
      WHERE production_task_id = v_task.id
        AND ended_at IS NULL
    ) THEN
      RAISE EXCEPTION 'task_timer_already_running';
    END IF;

    v_work_type := 'production';
    IF EXISTS (
      SELECT 1 FROM public.production_rework_schedule_entries m
      JOIN public.production_rework_cases c ON c.id=m.rework_case_id
      WHERE m.schedule_entry_id=v_entry.id AND c.status IN ('planned','in_progress')
    ) THEN
      v_work_type := 'rework';
      UPDATE public.production_rework_cases SET status='in_progress',updated_at=now()
      WHERE id=(SELECT m.rework_case_id FROM public.production_rework_schedule_entries m WHERE m.schedule_entry_id=v_entry.id)
        AND status='planned';
    END IF;

    -- เปลี่ยนสถานะเฉพาะเมื่อเริ่มครั้งแรก
    IF v_task.task_status = 'pending' THEN

      UPDATE public.production_tasks
      SET
        task_status = 'in_progress',
        started_at = COALESCE(started_at, now()),
        updated_at = now()
      WHERE id = v_task.id;

      INSERT INTO public.production_task_history (
        task_id,
        old_status,
        new_status,
        note,
        created_by
      )
      VALUES (
        v_task.id,
        'pending',
        'in_progress',
        CASE WHEN v_work_type='rework' THEN COALESCE(p_note,'เริ่มจับเวลาแก้ไขงาน') ELSE COALESCE(p_note,'เริ่มจับเวลาการผลิต') END,
        v_actor
      );

    END IF;

  ELSIF v_entry.entry_type = 'final_qc' THEN

    -- ต้องมี Task การผลิต และทุก Task ต้องเสร็จแล้ว
    IF NOT EXISTS (
      SELECT 1
      FROM public.production_tasks t
      WHERE t.production_order_id = v_entry.production_order_id
    ) OR EXISTS (
      SELECT 1
      FROM public.production_tasks t
      WHERE t.production_order_id = v_entry.production_order_id
        AND t.task_status <> 'completed'
    ) THEN
      RAISE EXCEPTION 'production_tasks_not_completed';
    END IF;

    v_work_type := 'final_qc';

  ELSE

    -- Packing ต้องรอ Final QC เสร็จแล้ว
    IF NOT EXISTS (
      SELECT 1
      FROM public.production_schedule_entries qc
      WHERE qc.production_order_id = v_entry.production_order_id
        AND qc.entry_type = 'final_qc'
        AND qc.entry_status = 'completed'
    ) THEN
      RAISE EXCEPTION 'final_qc_not_completed';
    END IF;

    v_work_type := 'packing';
  END IF;

  -- 6. ป้องกัน Timer ซ้อนใน Schedule Entry
  IF EXISTS (
    SELECT 1
    FROM public.production_work_sessions
    WHERE schedule_entry_id = p_schedule_entry_id
      AND ended_at IS NULL
  ) THEN
    RAISE EXCEPTION 'entry_timer_already_running';
  END IF;

  -- 7. เปิด Session ใหม่
  INSERT INTO public.production_work_sessions (
    production_order_id,
    production_task_id,
    schedule_entry_id,
    work_type,
    started_at,
    note,
    created_by
  )
  VALUES (
    v_entry.production_order_id,
    v_entry.production_task_id,
    v_entry.id,
    v_work_type,
    clock_timestamp(),
    p_note,
    v_actor
  )
  RETURNING id INTO v_session_id;

  UPDATE public.production_schedule_entries
  SET
    entry_status = 'in_progress',
    updated_at = now()
  WHERE id = v_entry.id;

  RETURN jsonb_build_object(
    'success', true,
    'session_id', v_session_id,
    'schedule_entry_id', v_entry.id,
    'production_task_id', v_entry.production_task_id,
    'work_type', v_work_type,
    'status', 'started'
  );
END;
$function$


REVOKE ALL ON FUNCTION private.save_production_material(bigint,text,text,text,numeric,text,boolean) FROM PUBLIC,anon;
REVOKE ALL ON FUNCTION private.save_production_material_recipe(text,text,text,text,text,jsonb) FROM PUBLIC,anon;
REVOKE ALL ON FUNCTION private.calculate_production_material_readiness(bigint) FROM PUBLIC,anon;
REVOKE ALL ON FUNCTION private.refresh_production_material_readiness(bigint) FROM PUBLIC,anon;
REVOKE ALL ON FUNCTION private.save_production_material_readiness_items(bigint,jsonb) FROM PUBLIC,anon;
REVOKE ALL ON FUNCTION private.confirm_production_material_readiness(bigint) FROM PUBLIC,anon;
REVOKE ALL ON FUNCTION private.get_inventory_quest_summary() FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION private.save_production_material(bigint,text,text,text,numeric,text,boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION private.save_production_material_recipe(text,text,text,text,text,jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION private.calculate_production_material_readiness(bigint) TO authenticated;
GRANT EXECUTE ON FUNCTION private.refresh_production_material_readiness(bigint) TO authenticated;
GRANT EXECUTE ON FUNCTION private.save_production_material_readiness_items(bigint,jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION private.confirm_production_material_readiness(bigint) TO authenticated;
GRANT EXECUTE ON FUNCTION private.get_inventory_quest_summary() TO authenticated;

REVOKE ALL ON FUNCTION public.save_production_material(bigint,text,text,text,numeric,text,boolean) FROM PUBLIC,anon;
REVOKE ALL ON FUNCTION public.save_production_material_recipe(text,text,text,text,text,jsonb) FROM PUBLIC,anon;
REVOKE ALL ON FUNCTION public.refresh_production_material_readiness(bigint) FROM PUBLIC,anon;
REVOKE ALL ON FUNCTION public.save_production_material_readiness_items(bigint,jsonb) FROM PUBLIC,anon;
REVOKE ALL ON FUNCTION public.confirm_production_material_readiness(bigint) FROM PUBLIC,anon;
REVOKE ALL ON FUNCTION public.get_inventory_quest_summary() FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.save_production_material(bigint,text,text,text,numeric,text,boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION public.save_production_material_recipe(text,text,text,text,text,jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.refresh_production_material_readiness(bigint) TO authenticated;
GRANT EXECUTE ON FUNCTION public.save_production_material_readiness_items(bigint,jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.confirm_production_material_readiness(bigint) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_inventory_quest_summary() TO authenticated;
