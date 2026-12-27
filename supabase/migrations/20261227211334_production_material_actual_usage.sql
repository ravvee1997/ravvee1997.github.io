
CREATE TABLE public.production_material_usage_entries (
  id bigserial PRIMARY KEY,
  production_order_id bigint NOT NULL,
  order_number_snapshot text NOT NULL,
  workpiece_id bigint NOT NULL,
  production_task_id bigint,
  rework_case_id bigint,
  product_name_snapshot text NOT NULL,
  product_slug_snapshot text NOT NULL,
  size_snapshot text NOT NULL,
  color_snapshot text,
  material_id bigint NOT NULL REFERENCES public.production_materials(id) ON DELETE RESTRICT,
  recipe_version_id bigint REFERENCES public.production_material_recipe_versions(id) ON DELETE RESTRICT,
  work_type text NOT NULL CHECK (work_type IN ('production','rework')),
  revision_no integer NOT NULL CHECK (revision_no>0),
  is_current boolean NOT NULL DEFAULT true,
  material_name_snapshot text NOT NULL,
  unit_snapshot text NOT NULL,
  standard_quantity numeric(12,3) NOT NULL DEFAULT 0 CHECK (standard_quantity>=0),
  actual_quantity numeric(12,3) NOT NULL DEFAULT 0 CHECK (actual_quantity>=0),
  waste_quantity numeric(12,3) NOT NULL DEFAULT 0 CHECK (waste_quantity>=0 AND waste_quantity<=actual_quantity),
  unit_cost_snapshot numeric(12,4) CHECK (unit_cost_snapshot IS NULL OR unit_cost_snapshot>=0),
  note text,
  recorded_by uuid NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (
    (work_type='production' AND rework_case_id IS NULL AND production_task_id IS NULL)
    OR (work_type='rework' AND rework_case_id IS NOT NULL AND production_task_id IS NOT NULL)
  )
);
CREATE UNIQUE INDEX production_material_usage_current_unique
ON public.production_material_usage_entries(
  workpiece_id,material_id,work_type,COALESCE(production_task_id,0),COALESCE(rework_case_id,0)
) WHERE is_current=true;
CREATE INDEX production_material_usage_order_idx
ON public.production_material_usage_entries(production_order_id,recorded_at DESC);
CREATE INDEX production_material_usage_workpiece_idx
ON public.production_material_usage_entries(workpiece_id,work_type,rework_case_id,recorded_at DESC);
CREATE INDEX production_material_usage_material_idx
ON public.production_material_usage_entries(material_id,recorded_at DESC);
CREATE INDEX production_material_usage_recipe_idx
ON public.production_material_usage_entries(recipe_version_id);
CREATE INDEX production_material_usage_date_idx
ON public.production_material_usage_entries(recorded_at DESC) WHERE is_current=true;

ALTER TABLE public.production_material_usage_entries ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.production_material_usage_entries FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.production_material_usage_entries TO authenticated;
CREATE POLICY production_material_usage_owner_read
ON public.production_material_usage_entries FOR SELECT TO authenticated
USING ((SELECT auth.uid())='3ee2f38f-0070-476f-b8fc-a15d7c20816c'::uuid);

CREATE OR REPLACE FUNCTION private.get_production_material_usage_context(
  p_workpiece_id bigint,
  p_work_type text,
  p_rework_case_id bigint DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $function$
DECLARE
  v_workpiece public.production_workpieces%ROWTYPE;
  v_order public.production_orders%ROWTYPE;
  v_case public.production_rework_cases%ROWTYPE;
  v_check public.production_material_readiness_checks%ROWTYPE;
  v_has_check boolean:=false;
  v_recipe_version_id bigint;
  v_recipe public.production_material_recipe_versions%ROWTYPE;
  v_task_id bigint;
  v_color text;
  v_order_number text;
  v_items jsonb:='[]'::jsonb;
  v_history jsonb:='[]'::jsonb;
BEGIN
  IF auth.uid() IS DISTINCT FROM '3ee2f38f-0070-476f-b8fc-a15d7c20816c'::uuid THEN RAISE EXCEPTION 'unauthorized'; END IF;
  IF p_work_type NOT IN ('production','rework') THEN RAISE EXCEPTION 'invalid_material_usage_work_type'; END IF;

  SELECT * INTO v_workpiece FROM public.production_workpieces WHERE id=p_workpiece_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'workpiece_not_found'; END IF;
  SELECT * INTO v_order FROM public.production_orders WHERE id=v_workpiece.production_order_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'production_order_not_found'; END IF;

  IF p_work_type='production' THEN
    IF p_rework_case_id IS NOT NULL THEN RAISE EXCEPTION 'production_usage_cannot_link_rework_case'; END IF;
    IF v_workpiece.workpiece_status<>'completed' OR EXISTS (
      SELECT 1 FROM public.production_tasks WHERE workpiece_id=p_workpiece_id AND task_status<>'completed'
    ) THEN RAISE EXCEPTION 'workpiece_production_not_completed'; END IF;
  ELSE
    IF p_rework_case_id IS NULL THEN RAISE EXCEPTION 'rework_case_required'; END IF;
    SELECT * INTO v_case FROM public.production_rework_cases
    WHERE id=p_rework_case_id AND workpiece_id=p_workpiece_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'rework_case_not_found'; END IF;
    IF v_case.status NOT IN ('awaiting_recheck','closed','failed_recheck') THEN
      RAISE EXCEPTION 'rework_not_completed_for_usage';
    END IF;
    v_task_id:=v_case.production_task_id;
    IF NOT EXISTS (
      SELECT 1 FROM public.production_tasks
      WHERE id=v_task_id AND workpiece_id=p_workpiece_id AND task_status='completed'
    ) THEN RAISE EXCEPTION 'rework_task_not_completed'; END IF;
  END IF;

  v_color:=COALESCE(NULLIF(v_workpiece.color,''),'*');
  SELECT * INTO v_check FROM public.production_material_readiness_checks
  WHERE production_order_id=v_workpiece.production_order_id;
  v_has_check:=FOUND;

  IF v_has_check THEN
    SELECT (x.value->>'recipe_version_id')::bigint INTO v_recipe_version_id
    FROM jsonb_array_elements(COALESCE(v_check.recipe_snapshot,'[]'::jsonb)) x(value)
    WHERE x.value->>'product_slug'=v_workpiece.product_slug
      AND x.value->>'size'=v_workpiece.size
      AND (x.value->>'color'=v_color OR x.value->>'color'='*')
    ORDER BY CASE WHEN x.value->>'color'=v_color THEN 0 ELSE 1 END
    LIMIT 1;
  ELSE
    SELECT id INTO v_recipe_version_id
    FROM public.production_material_recipe_versions
    WHERE product_slug=v_workpiece.product_slug AND size=v_workpiece.size
      AND color=v_color AND is_current=true
    LIMIT 1;
    IF v_recipe_version_id IS NULL AND v_color<>'*' THEN
      SELECT id INTO v_recipe_version_id
      FROM public.production_material_recipe_versions
      WHERE product_slug=v_workpiece.product_slug AND size=v_workpiece.size
        AND color='*' AND is_current=true
      LIMIT 1;
    END IF;
  END IF;

  IF v_order.order_id IS NOT NULL THEN
    SELECT o.order_number INTO v_order_number FROM public.orders o WHERE o.id=v_order.order_id;
  ELSE
    v_order_number:='Stock Batch #'||COALESCE(v_order.stock_batch_id::text,v_order.id::text);
  END IF;

  IF v_recipe_version_id IS NULL THEN
    RETURN jsonb_build_object(
      'success',true,'recipe_available',false,'message','ไม่พบ BOM snapshot สำหรับชิ้นงานนี้ · กรุณาตั้งสูตรวัสดุก่อน',
      'workpiece_id',p_workpiece_id,'production_order_id',v_workpiece.production_order_id,
      'order_number',v_order_number,'work_type',p_work_type,'rework_case_id',p_rework_case_id,
      'production_task_id',v_task_id,'product_name',v_workpiece.product_name,
      'product_slug',v_workpiece.product_slug,'size',v_workpiece.size,'color',v_workpiece.color,
      'items','[]'::jsonb,'history','[]'::jsonb
    );
  END IF;

  SELECT * INTO v_recipe FROM public.production_material_recipe_versions WHERE id=v_recipe_version_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'material_recipe_snapshot_missing'; END IF;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'material_id',ri.material_id,
    'material_name',ri.material_name_snapshot,
    'unit',ri.unit_snapshot,
    'standard_quantity',CASE WHEN p_work_type='production' THEN ri.quantity_per_unit ELSE 0 END,
    'unit_cost',ri.unit_cost_snapshot,
    'actual_quantity',COALESCE(u.actual_quantity,0),
    'waste_quantity',COALESCE(u.waste_quantity,0),
    'note',u.note,
    'revision_no',u.revision_no
  ) ORDER BY ri.id),'[]'::jsonb)
  INTO v_items
  FROM public.production_material_recipe_items ri
  LEFT JOIN LATERAL (
    SELECT ue.actual_quantity,ue.waste_quantity,ue.note,ue.revision_no
    FROM public.production_material_usage_entries ue
    WHERE ue.workpiece_id=p_workpiece_id AND ue.material_id=ri.material_id
      AND ue.work_type=p_work_type AND ue.production_task_id IS NOT DISTINCT FROM v_task_id
      AND ue.rework_case_id IS NOT DISTINCT FROM p_rework_case_id AND ue.is_current=true
    ORDER BY ue.revision_no DESC LIMIT 1
  ) u ON true
  WHERE ri.recipe_version_id=v_recipe_version_id;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'id',ue.id,'material_id',ue.material_id,'material_name',ue.material_name_snapshot,
    'unit',ue.unit_snapshot,'work_type',ue.work_type,'revision_no',ue.revision_no,
    'is_current',ue.is_current,'standard_quantity',ue.standard_quantity,
    'actual_quantity',ue.actual_quantity,'waste_quantity',ue.waste_quantity,
    'unit_cost',ue.unit_cost_snapshot,'note',ue.note,'recorded_at',ue.recorded_at
  ) ORDER BY ue.recorded_at DESC,ue.id DESC),'[]'::jsonb)
  INTO v_history
  FROM public.production_material_usage_entries ue
  WHERE ue.workpiece_id=p_workpiece_id AND ue.work_type=p_work_type
    AND ue.production_task_id IS NOT DISTINCT FROM v_task_id
    AND ue.rework_case_id IS NOT DISTINCT FROM p_rework_case_id;

  RETURN jsonb_build_object(
    'success',true,'recipe_available',true,
    'workpiece_id',p_workpiece_id,'production_order_id',v_workpiece.production_order_id,
    'order_number',v_order_number,'work_type',p_work_type,'rework_case_id',p_rework_case_id,
    'production_task_id',v_task_id,'product_name',v_workpiece.product_name,
    'product_slug',v_workpiece.product_slug,'size',v_workpiece.size,'color',v_workpiece.color,
    'recipe_version_id',v_recipe.id,'recipe_version_no',v_recipe.version_no,
    'recipe_change_reason',v_recipe.change_reason,'items',v_items,'history',v_history
  );
END;
$function$;

CREATE OR REPLACE FUNCTION private.save_production_material_usage(
  p_workpiece_id bigint,
  p_work_type text,
  p_rework_case_id bigint,
  p_items jsonb,
  p_note text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $function$
DECLARE
  v_context jsonb;
  v_recipe_version_id bigint;
  v_task_id bigint;
  v_item jsonb;
  v_context_item jsonb;
  v_material_id bigint;
  v_actual numeric(12,3);
  v_waste numeric(12,3);
  v_note text;
  v_standard numeric(12,3);
  v_unit_cost numeric(12,4);
  v_material_name text;
  v_unit text;
  v_current record;
  v_revision integer;
  v_saved integer:=0;
  v_standard_cost numeric(14,4):=0;
  v_actual_cost numeric(14,4):=0;
  v_waste_cost numeric(14,4):=0;
BEGIN
  IF auth.uid() IS DISTINCT FROM '3ee2f38f-0070-476f-b8fc-a15d7c20816c'::uuid THEN RAISE EXCEPTION 'unauthorized'; END IF;
  IF p_work_type NOT IN ('production','rework') THEN RAISE EXCEPTION 'invalid_material_usage_work_type'; END IF;
  IF jsonb_typeof(p_items)<>'array' THEN RAISE EXCEPTION 'material_usage_items_required'; END IF;
  PERFORM pg_advisory_xact_lock(73192461);

  PERFORM 1 FROM public.production_workpieces WHERE id=p_workpiece_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'workpiece_not_found'; END IF;
  PERFORM 1 FROM public.production_orders po
  JOIN public.production_workpieces w ON w.production_order_id=po.id
  WHERE w.id=p_workpiece_id FOR UPDATE OF po;

  v_context:=private.get_production_material_usage_context(p_workpiece_id,p_work_type,p_rework_case_id);
  IF COALESCE((v_context->>'recipe_available')::boolean,false) IS NOT TRUE THEN
    RAISE EXCEPTION 'material_usage_bom_missing';
  END IF;
  v_recipe_version_id:=(v_context->>'recipe_version_id')::bigint;
  v_task_id:=NULLIF(v_context->>'production_task_id','')::bigint;

  IF jsonb_array_length(p_items)<>jsonb_array_length(v_context->'items') THEN
    RAISE EXCEPTION 'material_usage_items_must_match_bom';
  END IF;
  IF (SELECT count(DISTINCT (x.value->>'material_id')::bigint) FROM jsonb_array_elements(p_items) x(value))
     <>jsonb_array_length(p_items) THEN
    RAISE EXCEPTION 'duplicate_material_usage_item';
  END IF;

  FOR v_item IN SELECT value FROM jsonb_array_elements(p_items)
  LOOP
    v_material_id:=(v_item->>'material_id')::bigint;
    v_actual:=COALESCE((v_item->>'actual_quantity')::numeric,0);
    v_waste:=COALESCE((v_item->>'waste_quantity')::numeric,0);
    v_note:=NULLIF(btrim(COALESCE(v_item->>'note',p_note,'')),'');
    IF v_actual<0 OR v_waste<0 OR v_waste>v_actual THEN
      RAISE EXCEPTION 'invalid_actual_or_waste_quantity';
    END IF;

    SELECT value INTO v_context_item
    FROM jsonb_array_elements(v_context->'items') x(value)
    WHERE (x.value->>'material_id')::bigint=v_material_id
    LIMIT 1;
    IF NOT FOUND THEN RAISE EXCEPTION 'material_usage_material_not_in_bom'; END IF;

    v_standard:=(v_context_item->>'standard_quantity')::numeric;
    v_unit_cost:=NULLIF(v_context_item->>'unit_cost','')::numeric;
    v_material_name:=v_context_item->>'material_name';
    v_unit:=v_context_item->>'unit';

    SELECT revision_no,actual_quantity,waste_quantity,note
    INTO v_current
    FROM public.production_material_usage_entries
    WHERE workpiece_id=p_workpiece_id AND material_id=v_material_id
      AND work_type=p_work_type AND production_task_id IS NOT DISTINCT FROM v_task_id
      AND rework_case_id IS NOT DISTINCT FROM p_rework_case_id AND is_current=true
    FOR UPDATE;

    IF FOUND THEN
      v_revision:=v_current.revision_no;
      IF v_current.actual_quantity IS DISTINCT FROM v_actual
        OR v_current.waste_quantity IS DISTINCT FROM v_waste
        OR v_current.note IS DISTINCT FROM v_note THEN
        UPDATE public.production_material_usage_entries SET is_current=false
        WHERE workpiece_id=p_workpiece_id AND material_id=v_material_id
          AND work_type=p_work_type AND production_task_id IS NOT DISTINCT FROM v_task_id
          AND rework_case_id IS NOT DISTINCT FROM p_rework_case_id AND is_current=true;
        v_revision:=v_revision+1;
      ELSE
        CONTINUE;
      END IF;
    ELSE
      v_revision:=1;
    END IF;

    INSERT INTO public.production_material_usage_entries(
      production_order_id,order_number_snapshot,workpiece_id,production_task_id,rework_case_id,
      product_name_snapshot,product_slug_snapshot,size_snapshot,color_snapshot,
      material_id,recipe_version_id,work_type,revision_no,is_current,
      material_name_snapshot,unit_snapshot,standard_quantity,actual_quantity,
      waste_quantity,unit_cost_snapshot,note,recorded_by
    )
    VALUES(
      (v_context->>'production_order_id')::bigint,v_context->>'order_number',
      p_workpiece_id,v_task_id,p_rework_case_id,
      v_context->>'product_name',v_context->>'product_slug',v_context->>'size',v_context->>'color',
      v_material_id,v_recipe_version_id,p_work_type,v_revision,true,
      v_material_name,v_unit,v_standard,v_actual,v_waste,v_unit_cost,v_note,auth.uid()
    );
    v_saved:=v_saved+1;
  END LOOP;

  SELECT
    COALESCE(SUM(standard_quantity*COALESCE(unit_cost_snapshot,0)),0),
    COALESCE(SUM(actual_quantity*COALESCE(unit_cost_snapshot,0)),0),
    COALESCE(SUM(waste_quantity*COALESCE(unit_cost_snapshot,0)),0)
  INTO v_standard_cost,v_actual_cost,v_waste_cost
  FROM public.production_material_usage_entries
  WHERE workpiece_id=p_workpiece_id AND work_type=p_work_type
    AND production_task_id IS NOT DISTINCT FROM v_task_id
    AND rework_case_id IS NOT DISTINCT FROM p_rework_case_id AND is_current=true;

  RETURN jsonb_build_object(
    'success',true,'workpiece_id',p_workpiece_id,'work_type',p_work_type,
    'rework_case_id',p_rework_case_id,'recipe_version_id',v_recipe_version_id,
    'saved_rows',v_saved,'standard_cost',round(v_standard_cost,2),
    'actual_cost',round(v_actual_cost,2),'waste_cost',round(v_waste_cost,2),
    'variance_cost',round(v_actual_cost-v_standard_cost,2)
  );
END;
$function$;

CREATE OR REPLACE FUNCTION private.get_production_material_usage_summary(
  p_from_date date DEFAULT NULL,
  p_to_date date DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $function$
DECLARE
  v_standard numeric(14,4):=0;
  v_actual numeric(14,4):=0;
  v_production_actual numeric(14,4):=0;
  v_rework_cost numeric(14,4):=0;
  v_waste numeric(14,4):=0;
  v_uncosted integer:=0;
  v_workpieces integer:=0;
  v_orders integer:=0;
  v_by_product jsonb:='[]'::jsonb;
  v_by_material jsonb:='[]'::jsonb;
BEGIN
  IF auth.uid() IS DISTINCT FROM '3ee2f38f-0070-476f-b8fc-a15d7c20816c'::uuid THEN RAISE EXCEPTION 'unauthorized'; END IF;
  IF p_from_date IS NOT NULL AND p_to_date IS NOT NULL AND p_from_date>p_to_date THEN
    RAISE EXCEPTION 'invalid_date_range';
  END IF;

  SELECT
    COALESCE(SUM(u.standard_quantity*COALESCE(u.unit_cost_snapshot,0)),0),
    COALESCE(SUM(u.actual_quantity*COALESCE(u.unit_cost_snapshot,0)),0),
    COALESCE(SUM(u.actual_quantity*COALESCE(u.unit_cost_snapshot,0)) FILTER(WHERE u.work_type='production'),0),
    COALESCE(SUM(u.actual_quantity*COALESCE(u.unit_cost_snapshot,0)) FILTER(WHERE u.work_type='rework'),0),
    COALESCE(SUM(u.waste_quantity*COALESCE(u.unit_cost_snapshot,0)),0),
    COUNT(*) FILTER(WHERE u.unit_cost_snapshot IS NULL)::integer,
    COUNT(DISTINCT u.workpiece_id)::integer,
    COUNT(DISTINCT u.production_order_id)::integer
  INTO v_standard,v_actual,v_production_actual,v_rework_cost,v_waste,v_uncosted,v_workpieces,v_orders
  FROM public.production_material_usage_entries u
  WHERE u.is_current=true
    AND (p_from_date IS NULL OR (u.recorded_at AT TIME ZONE 'Asia/Bangkok')::date>=p_from_date)
    AND (p_to_date IS NULL OR (u.recorded_at AT TIME ZONE 'Asia/Bangkok')::date<=p_to_date);

  SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY x.product_name,x.size,x.work_type),'[]'::jsonb)
  INTO v_by_product
  FROM (
    SELECT u.product_slug_snapshot product_slug,u.product_name_snapshot product_name,
      u.size_snapshot size,u.color_snapshot color,u.work_type,
      COUNT(DISTINCT u.workpiece_id)::integer workpiece_count,
      SUM(u.standard_quantity) standard_quantity,
      SUM(u.actual_quantity) actual_quantity,
      SUM(u.waste_quantity) waste_quantity,
      SUM(u.standard_quantity*COALESCE(u.unit_cost_snapshot,0)) standard_cost,
      SUM(u.actual_quantity*COALESCE(u.unit_cost_snapshot,0)) actual_cost,
      SUM(u.waste_quantity*COALESCE(u.unit_cost_snapshot,0)) waste_cost,
      SUM((u.actual_quantity-u.standard_quantity)*COALESCE(u.unit_cost_snapshot,0)) variance_cost
    FROM public.production_material_usage_entries u
    WHERE u.is_current=true
      AND (p_from_date IS NULL OR (u.recorded_at AT TIME ZONE 'Asia/Bangkok')::date>=p_from_date)
      AND (p_to_date IS NULL OR (u.recorded_at AT TIME ZONE 'Asia/Bangkok')::date<=p_to_date)
    GROUP BY u.product_slug_snapshot,u.product_name_snapshot,u.size_snapshot,u.color_snapshot,u.work_type
  ) x;

  SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY x.material_name,x.work_type),'[]'::jsonb)
  INTO v_by_material
  FROM (
    SELECT u.material_id,u.material_name_snapshot material_name,u.unit_snapshot unit,u.work_type,
      SUM(u.actual_quantity) actual_quantity,SUM(u.waste_quantity) waste_quantity,
      SUM(u.actual_quantity*COALESCE(u.unit_cost_snapshot,0)) actual_cost,
      SUM(u.waste_quantity*COALESCE(u.unit_cost_snapshot,0)) waste_cost,
      COUNT(*) FILTER(WHERE u.unit_cost_snapshot IS NULL)::integer uncosted_lines
    FROM public.production_material_usage_entries u
    WHERE u.is_current=true
      AND (p_from_date IS NULL OR (u.recorded_at AT TIME ZONE 'Asia/Bangkok')::date>=p_from_date)
      AND (p_to_date IS NULL OR (u.recorded_at AT TIME ZONE 'Asia/Bangkok')::date<=p_to_date)
    GROUP BY u.material_id,u.material_name_snapshot,u.unit_snapshot,u.work_type
  ) x;

  RETURN jsonb_build_object(
    'success',true,'workpiece_count',v_workpieces,'order_count',v_orders,
    'standard_cost',round(v_standard,2),'actual_cost',round(v_actual,2),
    'production_actual_cost',round(v_production_actual,2),'rework_cost',round(v_rework_cost,2),
    'waste_cost',round(v_waste,2),'variance_cost',round(v_actual-v_standard,2),
    'uncosted_lines',v_uncosted,'by_product',v_by_product,'by_material',v_by_material,
    'from_date',p_from_date,'to_date',p_to_date
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.get_production_material_usage_context(
  p_workpiece_id bigint,
  p_work_type text,
  p_rework_case_id bigint DEFAULT NULL
)
RETURNS jsonb LANGUAGE sql SET search_path=''
AS $function$
  SELECT private.get_production_material_usage_context(p_workpiece_id,p_work_type,p_rework_case_id);
$function$;

CREATE OR REPLACE FUNCTION public.save_production_material_usage(
  p_workpiece_id bigint,
  p_work_type text,
  p_rework_case_id bigint,
  p_items jsonb,
  p_note text DEFAULT NULL
)
RETURNS jsonb LANGUAGE sql SET search_path=''
AS $function$
  SELECT private.save_production_material_usage(p_workpiece_id,p_work_type,p_rework_case_id,p_items,p_note);
$function$;

CREATE OR REPLACE FUNCTION public.get_production_material_usage_summary(
  p_from_date date DEFAULT NULL,
  p_to_date date DEFAULT NULL
)
RETURNS jsonb LANGUAGE sql SET search_path=''
AS $function$
  SELECT private.get_production_material_usage_summary(p_from_date,p_to_date);
$function$;

REVOKE ALL ON FUNCTION private.get_production_material_usage_context(bigint,text,bigint) FROM PUBLIC,anon;
REVOKE ALL ON FUNCTION private.save_production_material_usage(bigint,text,bigint,jsonb,text) FROM PUBLIC,anon;
REVOKE ALL ON FUNCTION private.get_production_material_usage_summary(date,date) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION private.get_production_material_usage_context(bigint,text,bigint) TO authenticated;
GRANT EXECUTE ON FUNCTION private.save_production_material_usage(bigint,text,bigint,jsonb,text) TO authenticated;
GRANT EXECUTE ON FUNCTION private.get_production_material_usage_summary(date,date) TO authenticated;

REVOKE ALL ON FUNCTION public.get_production_material_usage_context(bigint,text,bigint) FROM PUBLIC,anon;
REVOKE ALL ON FUNCTION public.save_production_material_usage(bigint,text,bigint,jsonb,text) FROM PUBLIC,anon;
REVOKE ALL ON FUNCTION public.get_production_material_usage_summary(date,date) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.get_production_material_usage_context(bigint,text,bigint) TO authenticated;
GRANT EXECUTE ON FUNCTION public.save_production_material_usage(bigint,text,bigint,jsonb,text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_production_material_usage_summary(date,date) TO authenticated;
