-- Checkout storage support for crafted products and Product Sets.
-- The existing four-argument transaction remains available for legacy bouquet orders.
ALTER TABLE public.order_items
  DROP CONSTRAINT IF EXISTS order_items_item_type_check;
ALTER TABLE public.order_items
  ADD CONSTRAINT order_items_item_type_check
  CHECK (item_type = ANY (ARRAY[
    'flower'::text,'wrapping'::text,'ready_made_bouquet'::text,
    'crafted_product'::text,'product_set'::text
  ]));

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS crafted_product_subtotal numeric NOT NULL DEFAULT 0
    CHECK (crafted_product_subtotal >= 0),
  ADD COLUMN IF NOT EXISTS product_set_subtotal numeric NOT NULL DEFAULT 0
    CHECK (product_set_subtotal >= 0);

-- Call the established atomic order/bouquet transaction, then attach Product Set
-- snapshots and the new subtotals inside this same outer transaction. Any failure
-- raises and rolls back the nested order creation as well.
CREATE OR REPLACE FUNCTION public.create_order_transaction(
  p_order jsonb,
  p_items jsonb,
  p_history jsonb,
  p_bouquet_snapshots jsonb,
  p_product_set_snapshots jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_result jsonb;
  v_order_id bigint;
  v_item_row record;
  v_snapshot jsonb;
  v_order_item_id bigint;
  v_set_item_count integer := 0;
  v_set_snapshot_count integer := 0;
  v_set_subtotal numeric := 0;
  v_crafted_subtotal numeric := 0;
  v_flower_subtotal numeric := 0;
  v_bouquet_subtotal numeric := 0;
  v_wrapping_subtotal numeric := 0;
  v_product_subtotal numeric := 0;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'service_role_only';
  END IF;
  IF jsonb_typeof(p_items) IS DISTINCT FROM 'array'
     OR jsonb_typeof(COALESCE(p_product_set_snapshots,'[]'::jsonb)) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'invalid_product_set_transaction_payload';
  END IF;

  SELECT COUNT(*)::integer INTO v_set_item_count
  FROM jsonb_array_elements(p_items) AS item(value)
  WHERE item.value->>'item_type'='product_set';

  SELECT COUNT(*)::integer INTO v_set_snapshot_count
  FROM jsonb_array_elements(COALESCE(p_product_set_snapshots,'[]'::jsonb));

  IF v_set_item_count <> v_set_snapshot_count THEN
    RAISE EXCEPTION 'product_set_snapshot_count_mismatch';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM jsonb_array_elements(COALESCE(p_product_set_snapshots,'[]'::jsonb)) AS snap(value)
    GROUP BY (snap.value->>'item_index')::integer
    HAVING COUNT(*) > 1
  ) THEN
    RAISE EXCEPTION 'duplicate_product_set_snapshot_item_index';
  END IF;

  -- Existing function creates order, order items, initial history, and bouquet snapshots.
  v_result := public.create_order_transaction(
    p_order,p_items,p_history,p_bouquet_snapshots
  );
  IF COALESCE((v_result->>'success')::boolean,false) IS NOT TRUE THEN
    RAISE EXCEPTION 'base_order_transaction_failed';
  END IF;
  v_order_id := (v_result->>'order_id')::bigint;

  FOR v_item_row IN
    SELECT value AS item,(ordinality-1)::integer AS item_index
    FROM jsonb_array_elements(p_items) WITH ORDINALITY
    WHERE value->>'item_type'='product_set'
  LOOP
    SELECT value INTO v_snapshot
    FROM jsonb_array_elements(COALESCE(p_product_set_snapshots,'[]'::jsonb))
    WHERE (value->>'item_index')::integer=v_item_row.item_index;

    IF v_snapshot IS NULL
       OR NULLIF(v_snapshot->>'product_set_id','') IS NULL
       OR COALESCE((v_snapshot->>'component_version')::integer,0) < 1
       OR (v_snapshot->>'order_quantity')::integer <> (v_item_row.item->>'quantity')::integer
       OR (v_snapshot->>'set_unit_price')::numeric <> (v_item_row.item->>'unit_price')::numeric
       OR (v_snapshot->>'set_total')::numeric <> (v_item_row.item->>'line_total')::numeric
       OR (v_snapshot->>'set_total')::numeric <>
          ((v_snapshot->>'set_unit_price')::numeric * (v_snapshot->>'order_quantity')::integer)
       OR (v_snapshot->>'skill_fee')::numeric < 0
       OR (v_snapshot->>'component_flower_count')::integer < 0
       OR jsonb_typeof(v_snapshot->'component_snapshot') IS DISTINCT FROM 'array'
       OR jsonb_array_length(v_snapshot->'component_snapshot') < 1 THEN
      RAISE EXCEPTION 'invalid_product_set_order_snapshot';
    END IF;

    SELECT id INTO v_order_item_id
    FROM (
      SELECT oi.id,(ROW_NUMBER() OVER (ORDER BY oi.id)-1)::integer AS item_index
      FROM public.order_items oi WHERE oi.order_id=v_order_id
    ) ordered_items
    WHERE ordered_items.item_index=v_item_row.item_index;

    IF v_order_item_id IS NULL THEN
      RAISE EXCEPTION 'product_set_order_item_not_found';
    END IF;

    INSERT INTO public.product_set_order_snapshots(
      order_item_id,product_set_id,component_version,order_quantity,
      set_unit_price,set_total,skill_fee,component_flower_count,component_snapshot
    ) VALUES (
      v_order_item_id,
      (v_snapshot->>'product_set_id')::uuid,
      (v_snapshot->>'component_version')::integer,
      (v_snapshot->>'order_quantity')::integer,
      (v_snapshot->>'set_unit_price')::numeric,
      (v_snapshot->>'set_total')::numeric,
      (v_snapshot->>'skill_fee')::numeric,
      (v_snapshot->>'component_flower_count')::integer,
      v_snapshot->'component_snapshot'
    );
  END LOOP;

  SELECT
    COALESCE(SUM(line_total) FILTER (WHERE item_type='flower'),0),
    COALESCE(SUM(line_total) FILTER (WHERE item_type='ready_made_bouquet'),0),
    COALESCE(SUM(line_total) FILTER (WHERE item_type='crafted_product'),0),
    COALESCE(SUM(line_total) FILTER (WHERE item_type='product_set'),0),
    COALESCE(SUM(line_total) FILTER (WHERE item_type='wrapping'),0)
  INTO v_flower_subtotal,v_bouquet_subtotal,v_crafted_subtotal,v_set_subtotal,v_wrapping_subtotal
  FROM public.order_items WHERE order_id=v_order_id;

  v_product_subtotal := v_flower_subtotal+v_bouquet_subtotal+v_crafted_subtotal+v_set_subtotal+v_wrapping_subtotal;

  IF v_crafted_subtotal <> COALESCE((p_order->>'crafted_product_subtotal')::numeric,0)
     OR v_set_subtotal <> COALESCE((p_order->>'product_set_subtotal')::numeric,0)
     OR v_product_subtotal <> (p_order->>'product_subtotal')::numeric THEN
    RAISE EXCEPTION 'product_subtotal_mismatch';
  END IF;

  UPDATE public.orders SET
    crafted_product_subtotal=v_crafted_subtotal,
    product_set_subtotal=v_set_subtotal
  WHERE id=v_order_id;

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.create_order_transaction(jsonb,jsonb,jsonb,jsonb,jsonb)
  FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.create_order_transaction(jsonb,jsonb,jsonb,jsonb,jsonb)
  TO service_role;


-- Immutable production snapshot for standalone crafted products.
CREATE TABLE IF NOT EXISTS public.crafted_product_order_snapshots (
  order_item_id bigint PRIMARY KEY REFERENCES public.order_items(id) ON DELETE CASCADE,
  crafted_product_id uuid REFERENCES public.crafted_products(id) ON DELETE SET NULL,
  catalog_version integer NOT NULL CHECK (catalog_version > 0),
  production_standard_minutes integer NOT NULL CHECK (production_standard_minutes > 0),
  production_stages jsonb NOT NULL CHECK (jsonb_typeof(production_stages)='array' AND jsonb_array_length(production_stages)>0),
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.crafted_product_order_snapshots ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS crafted_product_order_snapshots_owner_read ON public.crafted_product_order_snapshots;
CREATE POLICY crafted_product_order_snapshots_owner_read
ON public.crafted_product_order_snapshots FOR SELECT TO authenticated
USING ((select auth.uid())='3ee2f38f-0070-476f-b8fc-a15d7c20816c'::uuid);
REVOKE ALL ON public.crafted_product_order_snapshots FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.crafted_product_order_snapshots TO authenticated;
GRANT ALL ON public.crafted_product_order_snapshots TO service_role;

-- Extended atomic transaction: crafted product production snapshots are written
-- in the same transaction as the order and Product Set snapshots.
CREATE OR REPLACE FUNCTION public.create_order_transaction(
  p_order jsonb,
  p_items jsonb,
  p_history jsonb,
  p_bouquet_snapshots jsonb,
  p_product_set_snapshots jsonb,
  p_crafted_product_snapshots jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_result jsonb;
  v_order_id bigint;
  v_item_row record;
  v_snapshot jsonb;
  v_order_item_id bigint;
  v_item_count integer := 0;
  v_snapshot_count integer := 0;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'service_role_only';
  END IF;
  IF jsonb_typeof(COALESCE(p_crafted_product_snapshots,'[]'::jsonb)) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'invalid_crafted_product_snapshot_payload';
  END IF;

  SELECT COUNT(*)::integer INTO v_item_count
  FROM jsonb_array_elements(p_items) AS item(value)
  WHERE item.value->>'item_type'='crafted_product';
  SELECT COUNT(*)::integer INTO v_snapshot_count
  FROM jsonb_array_elements(COALESCE(p_crafted_product_snapshots,'[]'::jsonb));
  IF v_item_count <> v_snapshot_count THEN
    RAISE EXCEPTION 'crafted_product_snapshot_count_mismatch';
  END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(COALESCE(p_crafted_product_snapshots,'[]'::jsonb)) AS snap(value)
    GROUP BY (snap.value->>'item_index')::integer HAVING COUNT(*)>1
  ) THEN
    RAISE EXCEPTION 'duplicate_crafted_product_snapshot_item_index';
  END IF;

  v_result := public.create_order_transaction(
    p_order,p_items,p_history,p_bouquet_snapshots,p_product_set_snapshots
  );
  IF COALESCE((v_result->>'success')::boolean,false) IS NOT TRUE THEN
    RAISE EXCEPTION 'product_set_order_transaction_failed';
  END IF;
  v_order_id := (v_result->>'order_id')::bigint;

  FOR v_item_row IN
    SELECT value AS item,(ordinality-1)::integer AS item_index
    FROM jsonb_array_elements(p_items) WITH ORDINALITY
    WHERE value->>'item_type'='crafted_product'
  LOOP
    SELECT value INTO v_snapshot
    FROM jsonb_array_elements(COALESCE(p_crafted_product_snapshots,'[]'::jsonb))
    WHERE (value->>'item_index')::integer=v_item_row.item_index;

    IF v_snapshot IS NULL
       OR NULLIF(v_snapshot->>'crafted_product_id','') IS NULL
       OR COALESCE((v_snapshot->>'catalog_version')::integer,0)<1
       OR COALESCE((v_snapshot->>'production_standard_minutes')::integer,0)<1
       OR jsonb_typeof(v_snapshot->'production_stages') IS DISTINCT FROM 'array'
       OR jsonb_array_length(v_snapshot->'production_stages')=0 THEN
      RAISE EXCEPTION 'invalid_crafted_product_order_snapshot';
    END IF;

    SELECT id INTO v_order_item_id
    FROM (
      SELECT oi.id,(ROW_NUMBER() OVER (ORDER BY oi.id)-1)::integer AS item_index
      FROM public.order_items oi WHERE oi.order_id=v_order_id
    ) ordered_items
    WHERE ordered_items.item_index=v_item_row.item_index;
    IF v_order_item_id IS NULL THEN RAISE EXCEPTION 'crafted_product_order_item_not_found'; END IF;

    INSERT INTO public.crafted_product_order_snapshots(
      order_item_id,crafted_product_id,catalog_version,
      production_standard_minutes,production_stages
    ) VALUES (
      v_order_item_id,(v_snapshot->>'crafted_product_id')::uuid,
      (v_snapshot->>'catalog_version')::integer,
      (v_snapshot->>'production_standard_minutes')::integer,
      v_snapshot->'production_stages'
    );
  END LOOP;

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.create_order_transaction(jsonb,jsonb,jsonb,jsonb,jsonb,jsonb)
  FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.create_order_transaction(jsonb,jsonb,jsonb,jsonb,jsonb,jsonb)
  TO service_role;
