CREATE OR REPLACE FUNCTION public.set_order_cancellation_actor()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF NEW.status='canceled' THEN
    IF NEW.cancellation_actor IS NULL THEN
      NEW.cancellation_actor := CASE
        WHEN COALESCE(NEW.note,'') ILIKE 'ลูกค้าขอยกเลิกคำสั่งซื้อ:%' THEN 'customer'
        ELSE 'store'
      END;
    END IF;
    NEW.is_customer_visible := true;
  ELSE
    NEW.cancellation_actor := NULL;
  END IF;
  RETURN NEW;
END;
$$;

UPDATE public.order_status_history
SET is_customer_visible=true
WHERE status='canceled' AND is_customer_visible IS DISTINCT FROM true;
