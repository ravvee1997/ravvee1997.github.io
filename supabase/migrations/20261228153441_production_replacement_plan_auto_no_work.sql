CREATE OR REPLACE FUNCTION public.set_production_replacement_plan_initial_status()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF COALESCE(cardinality(NEW.customer_replan_order_ids),0)=0 THEN
    NEW.customer_replan_status := 'no_work';
  END IF;

  IF jsonb_array_length(COALESCE(NEW.stock_recommendations,'[]'::jsonb))=0 THEN
    NEW.stock_recommendations_status := 'no_work';
  END IF;

  IF NEW.customer_replan_status='no_work'
     AND NEW.stock_recommendations_status='no_work' THEN
    NEW.status := 'applied';
    NEW.applied_at := COALESCE(NEW.applied_at,now());
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS production_replacement_plans_set_initial_status ON public.production_replacement_plans;
CREATE TRIGGER production_replacement_plans_set_initial_status
BEFORE INSERT ON public.production_replacement_plans
FOR EACH ROW EXECUTE FUNCTION public.set_production_replacement_plan_initial_status();

UPDATE public.production_replacement_plans
SET customer_replan_status='no_work',updated_at=now()
WHERE cardinality(customer_replan_order_ids)=0 AND customer_replan_status='pending';

UPDATE public.production_replacement_plans
SET stock_recommendations_status='no_work',updated_at=now()
WHERE jsonb_array_length(COALESCE(stock_recommendations,'[]'::jsonb))=0 AND stock_recommendations_status='pending';

UPDATE public.production_replacement_plans
SET status='applied',applied_at=COALESCE(applied_at,now()),updated_at=now()
WHERE customer_replan_status='no_work'
  AND stock_recommendations_status='no_work'
  AND status='pending_review';
