
ALTER TABLE public.production_workpieces ADD COLUMN IF NOT EXISTS stock_decision_status text NOT NULL DEFAULT 'not_required';
ALTER TABLE public.production_workpieces DROP CONSTRAINT IF EXISTS production_workpieces_stock_decision_status_check;
ALTER TABLE public.production_workpieces ADD CONSTRAINT production_workpieces_stock_decision_status_check
  CHECK (stock_decision_status IN ('not_required','pending_owner_decision','retain','discard'));

ALTER TABLE public.finished_goods_stock DROP CONSTRAINT IF EXISTS finished_goods_stock_stock_status_check;
ALTER TABLE public.finished_goods_stock ADD CONSTRAINT finished_goods_stock_stock_status_check
  CHECK (stock_status IN ('in_stock','reserved','sold','removed','pending_owner_decision'));

CREATE TABLE IF NOT EXISTS public.production_workpiece_stock_decisions (
  id bigserial PRIMARY KEY,
  workpiece_id bigint NOT NULL REFERENCES public.production_workpieces(id) ON DELETE CASCADE,
  decision text NOT NULL CHECK (decision IN ('retain','discard')),
  note text,
  decided_by uuid,
  decided_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS production_workpiece_stock_decisions_workpiece_idx
  ON public.production_workpiece_stock_decisions(workpiece_id,decided_at DESC);
ALTER TABLE public.production_workpiece_stock_decisions ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.production_replacement_plans
  ADD COLUMN IF NOT EXISTS completed_workpieces integer NOT NULL DEFAULT 0 CHECK (completed_workpieces >= 0);
ALTER TABLE public.production_replacement_plans
  ADD COLUMN IF NOT EXISTS pending_stock_decision_workpiece_ids bigint[] NOT NULL DEFAULT ARRAY[]::bigint[];

CREATE OR REPLACE FUNCTION public.annotate_canceled_workpiece_stock_decisions()
RETURNS trigger LANGUAGE plpgsql SET search_path = ''
AS $$
DECLARE v_production_order_id bigint;
BEGIN
  IF NEW.status='canceled' AND OLD.status IS DISTINCT FROM 'canceled' THEN
    SELECT id INTO v_production_order_id FROM public.production_orders WHERE order_id=NEW.id FOR UPDATE;
    IF v_production_order_id IS NOT NULL THEN
      UPDATE public.production_workpieces w
      SET stock_decision_status='pending_owner_decision',
          stock_status=CASE WHEN w.qc_status='passed' THEN 'eligible' ELSE w.stock_status END,
          updated_at=now()
      WHERE w.production_order_id=v_production_order_id
        AND w.workpiece_status='completed'
        AND w.source_kind NOT IN ('bouquet_component','product_set_component')
        AND w.stock_decision_status='not_required'
        AND NOT EXISTS (SELECT 1 FROM public.product_set_workpiece_components child WHERE child.component_workpiece_id=w.id)
        AND NOT EXISTS (SELECT 1 FROM public.finished_goods_stock f WHERE f.workpiece_id=w.id AND f.stock_status IN ('reserved','sold'));

      UPDATE public.finished_goods_stock f
      SET stock_status='pending_owner_decision',updated_at=now()
      FROM public.production_workpieces w
      WHERE f.workpiece_id=w.id AND w.production_order_id=v_production_order_id
        AND w.stock_decision_status='pending_owner_decision' AND f.stock_status='in_stock';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS orders_annotate_canceled_stock_decisions ON public.orders;
CREATE TRIGGER orders_annotate_canceled_stock_decisions
AFTER UPDATE OF status ON public.orders
FOR EACH ROW EXECUTE FUNCTION public.annotate_canceled_workpiece_stock_decisions();

CREATE OR REPLACE FUNCTION public.populate_production_replacement_plan_stock_decisions()
RETURNS trigger LANGUAGE plpgsql SET search_path = ''
AS $$
DECLARE v_po_id bigint;
BEGIN
  SELECT id INTO v_po_id FROM public.production_orders WHERE order_id=NEW.source_order_id;
  IF v_po_id IS NOT NULL THEN
    SELECT count(*)::integer,COALESCE(array_agg(id ORDER BY id),ARRAY[]::bigint[])
    INTO NEW.completed_workpieces,NEW.pending_stock_decision_workpiece_ids
    FROM public.production_workpieces
    WHERE production_order_id=v_po_id AND stock_decision_status='pending_owner_decision';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS production_replacement_plans_a_populate_completed ON public.production_replacement_plans;
CREATE TRIGGER production_replacement_plans_a_populate_completed
BEFORE INSERT ON public.production_replacement_plans
FOR EACH ROW EXECUTE FUNCTION public.populate_production_replacement_plan_stock_decisions();

CREATE OR REPLACE FUNCTION public.set_production_replacement_plan_initial_status()
RETURNS trigger LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  IF COALESCE(cardinality(NEW.customer_replan_order_ids),0)=0 THEN NEW.customer_replan_status := 'no_work'; END IF;
  IF jsonb_array_length(COALESCE(NEW.stock_recommendations,'[]'::jsonb))=0 THEN NEW.stock_recommendations_status := 'no_work'; END IF;
  IF NEW.customer_replan_status='no_work' AND NEW.stock_recommendations_status='no_work'
     AND COALESCE(cardinality(NEW.pending_stock_decision_workpiece_ids),0)=0 THEN
    NEW.status := 'applied';
    NEW.applied_at := COALESCE(NEW.applied_at,now());
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.decide_production_workpiece_stock(
  p_workpiece_id bigint,p_decision text,p_note text DEFAULT NULL
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_workpiece public.production_workpieces%ROWTYPE;
  v_order_status text;
  v_actor uuid;
  v_stock_id bigint;
BEGIN
  IF p_decision NOT IN ('retain','discard') THEN RAISE EXCEPTION 'invalid_stock_decision'; END IF;
  SELECT w.* INTO v_workpiece
  FROM public.production_workpieces w
  JOIN public.production_orders po ON po.id=w.production_order_id
  JOIN public.orders o ON o.id=po.order_id
  WHERE w.id=p_workpiece_id FOR UPDATE OF w;
  IF NOT FOUND THEN RAISE EXCEPTION 'workpiece_not_found'; END IF;

  SELECT o.status INTO v_order_status
  FROM public.production_orders po JOIN public.orders o ON o.id=po.order_id
  WHERE po.id=v_workpiece.production_order_id;

  IF v_order_status<>'canceled' OR v_workpiece.workpiece_status<>'completed'
     OR v_workpiece.stock_decision_status<>'pending_owner_decision' THEN
    RAISE EXCEPTION 'workpiece_stock_decision_not_pending';
  END IF;
  IF v_workpiece.source_kind IN ('bouquet_component','product_set_component')
     OR EXISTS (SELECT 1 FROM public.product_set_workpiece_components WHERE component_workpiece_id=p_workpiece_id) THEN
    RAISE EXCEPTION 'component_workpiece_not_stock_eligible';
  END IF;

  v_actor:=COALESCE(auth.uid(),'3ee2f38f-0070-476f-b8fc-a15d7c20816c'::uuid);
  UPDATE public.production_workpieces
  SET stock_decision_status=p_decision,
      stock_status=CASE WHEN p_decision='discard' THEN 'rejected'
                        WHEN qc_status='passed' THEN 'in_stock' ELSE 'not_eligible' END,
      updated_at=now()
  WHERE id=p_workpiece_id;

  IF p_decision='discard' THEN
    UPDATE public.finished_goods_stock SET stock_status='removed',updated_at=now()
    WHERE workpiece_id=p_workpiece_id AND stock_status IN ('pending_owner_decision','in_stock');
  ELSIF v_workpiece.qc_status='passed' THEN
    INSERT INTO public.finished_goods_stock(workpiece_id,product_name,product_slug,size,color,image_url,stock_status,source_kind)
    VALUES (v_workpiece.id,v_workpiece.product_name,v_workpiece.product_slug,v_workpiece.size,
      v_workpiece.color,v_workpiece.image_url,'in_stock',
      CASE WHEN v_workpiece.source_kind='ready_made_bouquet' THEN 'ready_made_bouquet'
           WHEN v_workpiece.source_kind='crafted_product' THEN 'crafted_product'
           WHEN v_workpiece.source_kind='product_set' THEN 'product_set' ELSE 'production' END)
    ON CONFLICT(workpiece_id) DO UPDATE SET stock_status='in_stock',source_kind=EXCLUDED.source_kind,updated_at=now()
    RETURNING id INTO v_stock_id;
  END IF;

  INSERT INTO public.production_workpiece_stock_decisions(workpiece_id,decision,note,decided_by)
  VALUES (p_workpiece_id,p_decision,NULLIF(TRIM(p_note),''),v_actor);

  UPDATE public.production_replacement_plans
  SET pending_stock_decision_workpiece_ids=array_remove(pending_stock_decision_workpiece_ids,p_workpiece_id),
      updated_at=now()
  WHERE source_order_id=(SELECT po.order_id FROM public.production_orders po WHERE po.id=v_workpiece.production_order_id);

  RETURN jsonb_build_object('success',true,'workpiece_id',p_workpiece_id,'decision',p_decision,
    'stock_added',p_decision='retain' AND v_workpiece.qc_status='passed','stock_id',v_stock_id);
END;
$$;

REVOKE ALL ON FUNCTION public.decide_production_workpiece_stock(bigint,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.decide_production_workpiece_stock(bigint,text,text) TO service_role;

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
     AND v_workpiece.stock_decision_status IN ('not_required','retain') THEN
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
    'stock_added',p_result='passed' AND v_workpiece.source_kind NOT IN ('bouquet_component','product_set_component') AND NOT v_is_product_set_child AND v_workpiece.stock_decision_status IN ('not_required','retain'),
    'stock_id',v_stock_id
  );
END;
$function$

