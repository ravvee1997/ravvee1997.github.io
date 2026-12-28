CREATE OR REPLACE FUNCTION public.finalize_production_replacement_plan_after_stock_decision()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF COALESCE(cardinality(NEW.pending_stock_decision_workpiece_ids),0)=0
     AND NEW.customer_replan_status IN ('completed','no_work')
     AND NEW.stock_recommendations_status IN ('created','dismissed','no_work') THEN
    NEW.status := 'applied';
    NEW.applied_at := COALESCE(NEW.applied_at,now());
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS production_replacement_plans_finalize_after_stock_decision ON public.production_replacement_plans;
CREATE TRIGGER production_replacement_plans_finalize_after_stock_decision
BEFORE UPDATE OF pending_stock_decision_workpiece_ids ON public.production_replacement_plans
FOR EACH ROW EXECUTE FUNCTION public.finalize_production_replacement_plan_after_stock_decision();
