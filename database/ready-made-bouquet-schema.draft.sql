-- REFERENCE COPY — the matching migration was applied to the production Supabase project.
-- Canonical versioned migration: supabase/migrations/20261227065905_ready_made_bouquet_core.sql
-- Keep this file synchronized only if the versioned migration is intentionally revised.

BEGIN;

CREATE TABLE IF NOT EXISTS public.ready_made_bouquets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL UNIQUE,
  name text NOT NULL CHECK (btrim(name) <> ''),
  description text NOT NULL DEFAULT '',
  image_url text,
  retail_price numeric(12,2) NOT NULL CHECK (retail_price >= 0),
  is_active boolean NOT NULL DEFAULT false,
  display_order integer NOT NULL DEFAULT 0,
  recipe_version integer NOT NULL DEFAULT 1 CHECK (recipe_version > 0),
  shipping_flower_count integer NOT NULL DEFAULT 1 CHECK (shipping_flower_count BETWEEN 1 AND 100),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.ready_made_bouquet_recipe_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  bouquet_id uuid NOT NULL REFERENCES public.ready_made_bouquets(id) ON DELETE CASCADE,
  flower_id bigint NOT NULL REFERENCES public.flowers(id) ON DELETE RESTRICT,
  size text NOT NULL CHECK (btrim(size) <> ''),
  color text NOT NULL DEFAULT '',
  quantity integer NOT NULL CHECK (quantity BETWEEN 1 AND 100),
  unit_cost numeric(12,2) NOT NULL CHECK (unit_cost >= 0),
  display_order integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ready_made_bouquet_recipe_component_unique
    UNIQUE (bouquet_id, flower_id, size, color)
);

CREATE TABLE IF NOT EXISTS public.ready_made_bouquet_production_settings (
  bouquet_id uuid PRIMARY KEY REFERENCES public.ready_made_bouquets(id) ON DELETE CASCADE,
  assembly_standard_minutes integer NOT NULL CHECK (assembly_standard_minutes > 0),
  assembly_stage_name text NOT NULL DEFAULT 'ประกอบช่อสำเร็จรูป'
    CHECK (btrim(assembly_stage_name) <> ''),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Private, immutable-at-checkout snapshot. Never expose this table to customers.
CREATE TABLE IF NOT EXISTS public.ready_made_bouquet_order_snapshots (
  order_item_id bigint PRIMARY KEY REFERENCES public.order_items(id) ON DELETE CASCADE,
  bouquet_id uuid REFERENCES public.ready_made_bouquets(id) ON DELETE SET NULL,
  recipe_version integer NOT NULL CHECK (recipe_version > 0),
  order_quantity integer NOT NULL CHECK (order_quantity BETWEEN 1 AND 100),
  retail_price numeric(12,2) NOT NULL CHECK (retail_price >= 0),
  retail_total numeric(14,2) NOT NULL CHECK (retail_total >= 0),
  recipe_cost_per_bouquet numeric(12,2) NOT NULL CHECK (recipe_cost_per_bouquet >= 0),
  recipe_cost_total numeric(14,2) NOT NULL CHECK (recipe_cost_total >= 0),
  component_flower_count integer NOT NULL CHECK (component_flower_count BETWEEN 1 AND 10000),
  recipe_snapshot jsonb NOT NULL CHECK (jsonb_typeof(recipe_snapshot) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Links every parent bouquet unit to its actual per-unit component workpieces.
CREATE TABLE IF NOT EXISTS public.ready_made_bouquet_workpiece_components (
  bouquet_workpiece_id bigint NOT NULL
    REFERENCES public.production_workpieces(id) ON DELETE CASCADE,
  component_workpiece_id bigint NOT NULL
    REFERENCES public.production_workpieces(id) ON DELETE CASCADE,
  recipe_component_snapshot jsonb NOT NULL
    CHECK (jsonb_typeof(recipe_component_snapshot) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (bouquet_workpiece_id, component_workpiece_id),
  CONSTRAINT ready_made_component_workpiece_used_once UNIQUE (component_workpiece_id),
  CONSTRAINT ready_made_component_not_parent CHECK (bouquet_workpiece_id <> component_workpiece_id)
);

-- Backward-compatible extension: existing flower and wrapping values remain valid.
ALTER TABLE public.order_items
  DROP CONSTRAINT IF EXISTS order_items_item_type_check;
ALTER TABLE public.order_items
  ADD CONSTRAINT order_items_item_type_check
  CHECK (item_type = ANY (ARRAY['flower'::text, 'wrapping'::text, 'ready_made_bouquet'::text]));

-- Component workpieces are never standalone finished-flower stock.
-- Parent bouquet workpieces reference the customer-facing bouquet order line.
ALTER TABLE public.finished_goods_stock
  DROP CONSTRAINT IF EXISTS finished_goods_stock_source_kind_check;
ALTER TABLE public.finished_goods_stock
  ADD CONSTRAINT finished_goods_stock_source_kind_check
  CHECK (source_kind = ANY (ARRAY['production'::text, 'off_system'::text, 'ready_made_bouquet'::text]));

ALTER TABLE public.production_workpieces
  DROP CONSTRAINT IF EXISTS production_workpiece_source_check;
ALTER TABLE public.production_workpieces
  ADD CONSTRAINT production_workpiece_source_check CHECK (
    (
      source_kind = 'customer'
      AND stock_batch_id IS NULL
    )
    OR (
      source_kind = 'stock'
      AND order_item_id IS NULL
      AND stock_batch_id IS NOT NULL
    )
    OR (
      source_kind = 'bouquet_component'
      AND order_item_id IS NULL
      AND stock_batch_id IS NULL
    )
    OR (
      source_kind = 'ready_made_bouquet'
      AND stock_batch_id IS NULL
    )
  );

CREATE INDEX IF NOT EXISTS ready_made_bouquets_active_order_idx
  ON public.ready_made_bouquets (is_active, display_order, name);
CREATE INDEX IF NOT EXISTS ready_made_recipe_bouquet_order_idx
  ON public.ready_made_bouquet_recipe_items (bouquet_id, display_order);
CREATE INDEX IF NOT EXISTS ready_made_snapshot_bouquet_idx
  ON public.ready_made_bouquet_order_snapshots (bouquet_id, created_at DESC);
CREATE INDEX IF NOT EXISTS ready_made_component_parent_idx
  ON public.ready_made_bouquet_workpiece_components (bouquet_workpiece_id);
CREATE INDEX IF NOT EXISTS ready_made_component_child_idx
  ON public.ready_made_bouquet_workpiece_components (component_workpiece_id);

ALTER TABLE public.ready_made_bouquets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ready_made_bouquet_recipe_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ready_made_bouquet_production_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ready_made_bouquet_order_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ready_made_bouquet_workpiece_components ENABLE ROW LEVEL SECURITY;

-- Public catalog rows only. Recipe, cost, snapshots, and production settings stay private.
DROP POLICY IF EXISTS ready_made_bouquets_public_active_read ON public.ready_made_bouquets;
CREATE POLICY ready_made_bouquets_public_active_read
  ON public.ready_made_bouquets
  FOR SELECT TO anon, authenticated
  USING (is_active OR (select auth.uid()) = '3ee2f38f-0070-476f-b8fc-a15d7c20816c'::uuid);

DROP POLICY IF EXISTS ready_made_bouquets_owner_manage ON public.ready_made_bouquets;
CREATE POLICY ready_made_bouquets_owner_manage
  ON public.ready_made_bouquets
  FOR ALL TO authenticated
  USING ((select auth.uid()) = '3ee2f38f-0070-476f-b8fc-a15d7c20816c'::uuid)
  WITH CHECK ((select auth.uid()) = '3ee2f38f-0070-476f-b8fc-a15d7c20816c'::uuid);

DROP POLICY IF EXISTS ready_made_recipe_owner_manage ON public.ready_made_bouquet_recipe_items;
CREATE POLICY ready_made_recipe_owner_manage
  ON public.ready_made_bouquet_recipe_items
  FOR ALL TO authenticated
  USING ((select auth.uid()) = '3ee2f38f-0070-476f-b8fc-a15d7c20816c'::uuid)
  WITH CHECK ((select auth.uid()) = '3ee2f38f-0070-476f-b8fc-a15d7c20816c'::uuid);

DROP POLICY IF EXISTS ready_made_production_settings_owner_manage ON public.ready_made_bouquet_production_settings;
CREATE POLICY ready_made_production_settings_owner_manage
  ON public.ready_made_bouquet_production_settings
  FOR ALL TO authenticated
  USING ((select auth.uid()) = '3ee2f38f-0070-476f-b8fc-a15d7c20816c'::uuid)
  WITH CHECK ((select auth.uid()) = '3ee2f38f-0070-476f-b8fc-a15d7c20816c'::uuid);

DROP POLICY IF EXISTS ready_made_snapshots_owner_read ON public.ready_made_bouquet_order_snapshots;
CREATE POLICY ready_made_snapshots_owner_read
  ON public.ready_made_bouquet_order_snapshots
  FOR SELECT TO authenticated
  USING ((select auth.uid()) = '3ee2f38f-0070-476f-b8fc-a15d7c20816c'::uuid);

DROP POLICY IF EXISTS ready_made_workpiece_components_owner_read ON public.ready_made_bouquet_workpiece_components;
CREATE POLICY ready_made_workpiece_components_owner_read
  ON public.ready_made_bouquet_workpiece_components
  FOR SELECT TO authenticated
  USING ((select auth.uid()) = '3ee2f38f-0070-476f-b8fc-a15d7c20816c'::uuid);

REVOKE ALL ON public.ready_made_bouquets FROM PUBLIC, anon;
REVOKE ALL ON public.ready_made_bouquet_recipe_items,
  public.ready_made_bouquet_production_settings,
  public.ready_made_bouquet_order_snapshots,
  public.ready_made_bouquet_workpiece_components
  FROM PUBLIC, anon;
GRANT SELECT ON public.ready_made_bouquets TO anon, authenticated;
GRANT SELECT ON public.ready_made_bouquet_recipe_items,
  public.ready_made_bouquet_production_settings
  TO authenticated;
GRANT SELECT ON public.ready_made_bouquet_order_snapshots,
  public.ready_made_bouquet_workpiece_components
  TO authenticated;
REVOKE INSERT, UPDATE, DELETE ON public.ready_made_bouquets,
  public.ready_made_bouquet_recipe_items,
  public.ready_made_bouquet_production_settings
  FROM authenticated;
GRANT ALL ON public.ready_made_bouquets,
  public.ready_made_bouquet_recipe_items,
  public.ready_made_bouquet_production_settings,
  public.ready_made_bouquet_order_snapshots,
  public.ready_made_bouquet_workpiece_components
  TO service_role;


-- Owner-only atomic save for bouquet catalog, recipe, and assembly settings.
CREATE OR REPLACE FUNCTION public.save_ready_made_bouquet(
  p_bouquet jsonb,
  p_recipe_items jsonb,
  p_production jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_owner uuid := '3ee2f38f-0070-476f-b8fc-a15d7c20816c'::uuid;
  v_id uuid;
  v_existing public.ready_made_bouquets%ROWTYPE;
  v_recipe_version integer;
  v_old_recipe jsonb := '[]'::jsonb;
  v_new_recipe jsonb := '[]'::jsonb;
  v_retail_price numeric;
  v_assembly_minutes integer;
  v_component_count integer;
  v_is_active boolean;
BEGIN
  IF (select auth.uid()) IS DISTINCT FROM v_owner THEN
    RAISE EXCEPTION 'owner_only';
  END IF;

  IF jsonb_typeof(p_bouquet) IS DISTINCT FROM 'object'
     OR jsonb_typeof(p_recipe_items) IS DISTINCT FROM 'array'
     OR jsonb_array_length(p_recipe_items) < 1
     OR jsonb_array_length(p_recipe_items) > 50
     OR jsonb_typeof(p_production) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'invalid_ready_made_payload';
  END IF;

  IF NULLIF(BTRIM(p_bouquet->>'name'), '') IS NULL
     OR NULLIF(BTRIM(p_bouquet->>'slug'), '') IS NULL THEN
    RAISE EXCEPTION 'bouquet_name_and_slug_required';
  END IF;

  v_retail_price := NULLIF(p_bouquet->>'retail_price', '')::numeric;
  IF v_retail_price IS NULL OR v_retail_price < 0 THEN
    RAISE EXCEPTION 'invalid_bouquet_retail_price';
  END IF;

  v_assembly_minutes := NULLIF(p_production->>'assembly_standard_minutes', '')::integer;
  IF v_assembly_minutes IS NULL OR v_assembly_minutes <= 0 THEN
    RAISE EXCEPTION 'invalid_bouquet_assembly_minutes';
  END IF;

  v_is_active := COALESCE((p_bouquet->>'is_active')::boolean, false);
  v_id := NULLIF(p_bouquet->>'id', '')::uuid;

  IF COALESCE((p_bouquet->>'is_active')::boolean,false) AND EXISTS (
    SELECT 1
    FROM jsonb_to_recordset(p_recipe_items) AS r(
      flower_id bigint,
      size text,
      color text,
      quantity integer,
      unit_cost numeric
    )
    LEFT JOIN public.flowers f ON f.id = r.flower_id
    WHERE f.id IS NULL
       OR f.is_active IS DISTINCT FROM true
       OR NULLIF(BTRIM(r.size), '') IS NULL
       OR r.quantity IS NULL OR r.quantity < 1 OR r.quantity > 100
       OR r.unit_cost IS NULL OR r.unit_cost < 0
       OR NOT EXISTS (
         SELECT 1 FROM jsonb_array_elements(COALESCE(f.sizes, '[]'::jsonb)) s
         WHERE s->>'name' = r.size
       )
       OR (
         jsonb_array_length(COALESCE(f.colors, '[]'::jsonb)) > 1
         AND NULLIF(BTRIM(COALESCE(r.color, '')), '') IS NULL
       )
       OR (
         NULLIF(BTRIM(COALESCE(r.color, '')), '') IS NOT NULL
         AND NOT EXISTS (
           SELECT 1 FROM jsonb_array_elements_text(COALESCE(f.colors, '[]'::jsonb)) c
           WHERE c = r.color
         )
       )
  ) THEN
    RAISE EXCEPTION 'invalid_ready_made_recipe_component';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM jsonb_to_recordset(p_recipe_items) AS r(
      flower_id bigint, size text, color text
    )
    JOIN public.flowers f ON f.id = r.flower_id
    GROUP BY r.flower_id, r.size,
      COALESCE(NULLIF(BTRIM(r.color), ''), CASE
        WHEN jsonb_array_length(COALESCE(f.colors, '[]'::jsonb)) = 1 THEN f.colors->>0
        ELSE ''
      END)
    HAVING COUNT(*) > 1
  ) THEN
    RAISE EXCEPTION 'duplicate_ready_made_recipe_component';
  END IF;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'flower_id', r.flower_id,
        'size', r.size,
        'color', COALESCE(NULLIF(BTRIM(r.color), ''), CASE
          WHEN jsonb_array_length(COALESCE(f.colors, '[]'::jsonb)) = 1 THEN f.colors->>0
          ELSE ''
        END),
        'quantity', r.quantity,
        'unit_cost', r.unit_cost,
        'display_order', COALESCE(r.display_order, 0)
      ) ORDER BY COALESCE(r.display_order, 0), r.flower_id, r.size
    ),
    '[]'::jsonb
  )
  INTO v_new_recipe
  FROM jsonb_to_recordset(p_recipe_items) AS r(
    flower_id bigint,
    size text,
    color text,
    quantity integer,
    unit_cost numeric,
    display_order integer
  )
  JOIN public.flowers f ON f.id = r.flower_id;

  SELECT COALESCE(SUM(r.quantity), 0)::integer
  INTO v_component_count
  FROM jsonb_to_recordset(p_recipe_items) AS r(quantity integer);

  IF v_component_count <= 0 OR v_component_count > 100 THEN
    RAISE EXCEPTION 'invalid_bouquet_component_count';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM jsonb_to_recordset(p_recipe_items) AS r(
      flower_id bigint,
      size text,
      color text,
      quantity integer,
      unit_cost numeric,
      display_order integer
    )
    JOIN public.flowers f ON f.id = r.flower_id
    LEFT JOIN public.production_settings ps
      ON ps.product_slug = f.slug
     AND ps.size = r.size
     AND ps.is_active = true
    LEFT JOIN LATERAL (
      SELECT
        COUNT(*)::integer AS stage_count,
        COALESCE(SUM(st.allocation_percent),0) AS allocation_total,
        COALESCE(BOOL_AND(NULLIF(BTRIM(st.stage_name),'') IS NOT NULL),false) AS stage_names_valid
      FROM public.production_stage_templates st
      WHERE st.product_slug = f.slug
        AND st.size = r.size
        AND st.is_active = true
    ) stage_check ON true
    WHERE ps.product_slug IS NULL
       OR ps.standard_minutes IS NULL
       OR ps.standard_minutes <= 0
       OR stage_check.stage_count = 0
       OR stage_check.allocation_total <> 100
       OR NOT stage_check.stage_names_valid
  ) THEN
    RAISE EXCEPTION 'bouquet_component_production_settings_incomplete';
  END IF;

  IF v_id IS NULL THEN
    INSERT INTO public.ready_made_bouquets (
      slug, name, description, image_url, retail_price,
      is_active, display_order, recipe_version, shipping_flower_count
    )
    VALUES (
      BTRIM(p_bouquet->>'slug'),
      BTRIM(p_bouquet->>'name'),
      COALESCE(p_bouquet->>'description', ''),
      NULLIF(p_bouquet->>'image_url', ''),
      v_retail_price,
      false,
      COALESCE(NULLIF(p_bouquet->>'display_order', '')::integer, 0),
      1,
      v_component_count
    )
    RETURNING * INTO v_existing;
    v_id := v_existing.id;
    v_recipe_version := 1;
  ELSE
    SELECT * INTO v_existing
    FROM public.ready_made_bouquets
    WHERE id = v_id
    FOR UPDATE;

    IF NOT FOUND THEN RAISE EXCEPTION 'bouquet_not_found'; END IF;

    SELECT COALESCE(
      jsonb_agg(
        jsonb_build_object(
          'flower_id', ri.flower_id,
          'size', ri.size,
          'color', ri.color,
          'quantity', ri.quantity,
          'unit_cost', ri.unit_cost,
          'display_order', ri.display_order
        ) ORDER BY ri.display_order, ri.flower_id, ri.size, ri.color
      ),
      '[]'::jsonb
    )
    INTO v_old_recipe
    FROM public.ready_made_bouquet_recipe_items ri
    WHERE ri.bouquet_id = v_id;

    v_recipe_version := v_existing.recipe_version
      + CASE WHEN v_old_recipe IS DISTINCT FROM v_new_recipe THEN 1 ELSE 0 END;

    UPDATE public.ready_made_bouquets
    SET slug = BTRIM(p_bouquet->>'slug'),
        name = BTRIM(p_bouquet->>'name'),
        description = COALESCE(p_bouquet->>'description', ''),
        image_url = NULLIF(p_bouquet->>'image_url', ''),
        retail_price = v_retail_price,
        is_active = false,
        display_order = COALESCE(NULLIF(p_bouquet->>'display_order', '')::integer, 0),
        recipe_version = v_recipe_version,
        shipping_flower_count = v_component_count,
        updated_at = now()
    WHERE id = v_id;
  END IF;

  DELETE FROM public.ready_made_bouquet_recipe_items
  WHERE bouquet_id = v_id;

  INSERT INTO public.ready_made_bouquet_recipe_items (
    bouquet_id, flower_id, size, color, quantity, unit_cost, display_order
  )
  SELECT
    v_id,
    r.flower_id,
    r.size,
    COALESCE(NULLIF(BTRIM(r.color), ''), CASE
      WHEN jsonb_array_length(COALESCE(f.colors, '[]'::jsonb)) = 1 THEN f.colors->>0
      ELSE ''
    END),
    r.quantity,
    r.unit_cost,
    COALESCE(r.display_order, 0)
  FROM jsonb_to_recordset(p_recipe_items) AS r(
    flower_id bigint,
    size text,
    color text,
    quantity integer,
    unit_cost numeric,
    display_order integer
  )
  JOIN public.flowers f ON f.id = r.flower_id;

  INSERT INTO public.ready_made_bouquet_production_settings (
    bouquet_id, assembly_standard_minutes, assembly_stage_name, updated_at
  )
  VALUES (
    v_id,
    v_assembly_minutes,
    COALESCE(NULLIF(BTRIM(p_production->>'assembly_stage_name'), ''), 'ประกอบช่อสำเร็จรูป'),
    now()
  )
  ON CONFLICT (bouquet_id) DO UPDATE
  SET assembly_standard_minutes = EXCLUDED.assembly_standard_minutes,
      assembly_stage_name = EXCLUDED.assembly_stage_name,
      updated_at = now();

  UPDATE public.ready_made_bouquets
  SET is_active = v_is_active, updated_at = now()
  WHERE id = v_id;

  RETURN jsonb_build_object(
    'success', true,
    'bouquet_id', v_id,
    'recipe_version', v_recipe_version,
    'is_active', v_is_active
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.save_ready_made_bouquet(jsonb, jsonb, jsonb)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_ready_made_bouquet(jsonb, jsonb, jsonb)
  TO authenticated;


-- Backward-compatible four-argument transaction. The original three-argument
-- overload remains available to older callers and continues to use the default
-- zero bouquet subtotal.
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS ready_made_bouquet_subtotal numeric(12,2)
  NOT NULL DEFAULT 0 CHECK (ready_made_bouquet_subtotal >= 0);

CREATE OR REPLACE FUNCTION public.create_order_transaction(p_order jsonb, p_items jsonb, p_history jsonb, p_bouquet_snapshots jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  new_order_id BIGINT;
  new_order_number TEXT;
  new_tracking_token UUID;
  v_item_row record;
  v_snapshot jsonb;
  v_order_item_id bigint;
  v_snapshot_count integer := 0;
  v_bouquet_item_count integer := 0;
  v_bouquet_subtotal numeric := 0;
BEGIN

  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'service_role_only';
  END IF;

  -- 1. บันทึกข้อมูลคำสั่งซื้อ
  INSERT INTO public.orders (
    order_number,
    status,
    recipient_name,
    recipient_phone,
    house_number,
    village,
    soi,
    road,
    subdistrict,
    district,
    province,
    postcode,
    customer_note,
    shipping_provider,
    box_size,
    shipping_fee,
    shipping_surcharge,
    flower_subtotal,
    ready_made_bouquet_subtotal,
    wrapping_subtotal,
    discount_type,
    discount_value,
    discount_amount,
    product_subtotal,
    grand_total
  )
  VALUES (
    p_order->>'order_number',
    COALESCE(p_order->>'status', 'pending'),
    p_order->>'recipient_name',
    p_order->>'recipient_phone',
    p_order->>'house_number',
    p_order->>'village',
    p_order->>'soi',
    p_order->>'road',
    p_order->>'subdistrict',
    p_order->>'district',
    p_order->>'province',
    p_order->>'postcode',
    p_order->>'customer_note',
    p_order->>'shipping_provider',
    p_order->>'box_size',
    (p_order->>'shipping_fee')::NUMERIC,
    (p_order->>'shipping_surcharge')::NUMERIC,
    (p_order->>'flower_subtotal')::NUMERIC,
    COALESCE((p_order->>'ready_made_bouquet_subtotal')::NUMERIC, 0),
    (p_order->>'wrapping_subtotal')::NUMERIC,
    p_order->>'discount_type',
    (p_order->>'discount_value')::NUMERIC,
    (p_order->>'discount_amount')::NUMERIC,
    (p_order->>'product_subtotal')::NUMERIC,
    (p_order->>'grand_total')::NUMERIC
  )
  RETURNING id, order_number, tracking_token
  INTO new_order_id, new_order_number, new_tracking_token;


  -- 2. บันทึกรายการสินค้า และ private recipe snapshot ใน transaction เดียว
  IF jsonb_typeof(p_items) IS DISTINCT FROM 'array'
     OR jsonb_typeof(COALESCE(p_bouquet_snapshots, '[]'::jsonb)) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'invalid_order_items_payload';
  END IF;

  SELECT COUNT(*)::integer
  INTO v_bouquet_item_count
  FROM jsonb_array_elements(p_items) AS item(value)
  WHERE item.value->>'item_type' = 'ready_made_bouquet';

  SELECT COUNT(*)::integer
  INTO v_snapshot_count
  FROM jsonb_array_elements(COALESCE(p_bouquet_snapshots, '[]'::jsonb));

  IF v_bouquet_item_count <> v_snapshot_count THEN
    RAISE EXCEPTION 'bouquet_snapshot_count_mismatch';
  END IF;

  FOR v_item_row IN
    SELECT value AS item, (ordinality - 1)::integer AS item_index
    FROM jsonb_array_elements(p_items) WITH ORDINALITY
  LOOP
    INSERT INTO public.order_items (
      order_id, item_type, product_name, product_slug, image_url,
      size, color, quantity, unit, unit_price, line_total, item_details
    )
    VALUES (
      new_order_id,
      v_item_row.item->>'item_type',
      v_item_row.item->>'product_name',
      v_item_row.item->>'product_slug',
      v_item_row.item->>'image_url',
      v_item_row.item->>'size',
      v_item_row.item->>'color',
      (v_item_row.item->>'quantity')::integer,
      v_item_row.item->>'unit',
      (v_item_row.item->>'unit_price')::numeric,
      (v_item_row.item->>'line_total')::numeric,
      COALESCE(v_item_row.item->'item_details', '{}'::jsonb)
    )
    RETURNING id INTO v_order_item_id;

    IF v_item_row.item->>'item_type' = 'ready_made_bouquet' THEN
      SELECT value INTO v_snapshot
      FROM jsonb_array_elements(COALESCE(p_bouquet_snapshots, '[]'::jsonb))
      WHERE (value->>'item_index')::integer = v_item_row.item_index;

      IF v_snapshot IS NULL
         OR (v_snapshot->>'order_quantity')::integer <> (v_item_row.item->>'quantity')::integer
         OR (v_snapshot->>'retail_price')::numeric <> (v_item_row.item->>'unit_price')::numeric
         OR (v_snapshot->>'retail_total')::numeric <> ((v_item_row.item->>'unit_price')::numeric * (v_item_row.item->>'quantity')::integer)
         OR (v_snapshot->>'recipe_cost_per_bouquet')::numeric < 0
         OR (v_snapshot->>'recipe_cost_total')::numeric < 0
         OR (v_snapshot->>'recipe_cost_total')::numeric <> ((v_snapshot->>'recipe_cost_per_bouquet')::numeric * (v_snapshot->>'order_quantity')::integer)
         OR (v_snapshot->>'component_flower_count')::integer <= 0
         OR jsonb_typeof(v_snapshot->'recipe_snapshot') IS DISTINCT FROM 'object' THEN
        RAISE EXCEPTION 'invalid_bouquet_order_snapshot';
      END IF;

      INSERT INTO public.ready_made_bouquet_order_snapshots (
        order_item_id, bouquet_id, recipe_version, order_quantity,
        retail_price, retail_total, recipe_cost_per_bouquet, recipe_cost_total,
        component_flower_count, recipe_snapshot
      )
      VALUES (
        v_order_item_id,
        (v_snapshot->>'bouquet_id')::uuid,
        (v_snapshot->>'recipe_version')::integer,
        (v_snapshot->>'order_quantity')::integer,
        (v_snapshot->>'retail_price')::numeric,
        (v_snapshot->>'retail_total')::numeric,
        (v_snapshot->>'recipe_cost_per_bouquet')::numeric,
        (v_snapshot->>'recipe_cost_total')::numeric,
        (v_snapshot->>'component_flower_count')::integer,
        v_snapshot->'recipe_snapshot'
      );
    END IF;
  END LOOP;

  SELECT COALESCE(SUM((item.value->>'line_total')::numeric),0)
  INTO v_bouquet_subtotal
  FROM jsonb_array_elements(p_items) AS item(value)
  WHERE item.value->>'item_type' = 'ready_made_bouquet';

  IF v_bouquet_subtotal <> COALESCE((p_order->>'ready_made_bouquet_subtotal')::numeric,0) THEN
    RAISE EXCEPTION 'bouquet_subtotal_mismatch';
  END IF;

  -- 3. บันทึกประวัติสถานะเริ่มต้น
  INSERT INTO public.order_status_history (
    order_id,
    status,
    note,
    image_url,
    is_customer_visible
  )
  VALUES (
    new_order_id,
    COALESCE(p_history->>'status', 'pending'),
    p_history->>'note',
    p_history->>'image_url',
    COALESCE(
      (p_history->>'is_customer_visible')::BOOLEAN,
      TRUE
    )
  );


  -- 4. ส่งข้อมูลกลับ
  RETURN jsonb_build_object(
    'success', TRUE,
    'order_id', new_order_id,
    'order_number', new_order_number,
    'tracking_token', new_tracking_token
  );

END;
$function$;


REVOKE ALL ON FUNCTION public.create_order_transaction(jsonb, jsonb, jsonb, jsonb)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_order_transaction(jsonb, jsonb, jsonb, jsonb)
  TO service_role;


-- Extend the existing production generator without changing the flower-only path.
CREATE OR REPLACE FUNCTION public.generate_production_order(p_order_id bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_order public.orders%ROWTYPE;
  v_item public.order_items%ROWTYPE;
  v_bouquet_item public.order_items%ROWTYPE;
  v_bouquet_snapshot public.ready_made_bouquet_order_snapshots%ROWTYPE;
  v_component jsonb;

  v_production_order_id bigint;
  v_standard_minutes integer;
  v_stage_count integer;
  v_stage_total numeric;

  v_planned_minutes numeric := 0;
  v_buffer_minutes integer;

  v_flower_count integer := 0;
  v_bouquet_count integer := 0;
  v_component_unit_no integer := 0;
  v_component_instance_no integer;
  v_component_quantity integer;
  v_component_standard_minutes integer;
  v_component_stage_count integer;
  v_component_stage_total numeric;
  v_component_flower_count integer;
  v_bouquet_unit_no integer;
  v_bouquet_workpiece_id bigint;
  v_component_workpiece_id bigint;
  v_component_slug text;
  v_component_name text;
  v_component_size text;
  v_component_color text;
  v_assembly_minutes integer;
  v_assembly_stage_name text;
  v_expected_task_count integer := 0;
  v_created_task_count integer := 0;
  v_unit_no integer;
  v_workpiece_id bigint;

  v_issues jsonb := '[]'::jsonb;
  v_issue jsonb;
  v_issue_key text;

  v_error_message text;
  v_error_state text;

BEGIN
  -- อนุญาตเฉพาะ service_role
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'unauthorized',
      'message', 'ไม่ได้รับอนุญาตให้เรียกฟังก์ชันนี้'
    );
  END IF;

  -- ตรวจสอบและล็อกออเดอร์
  SELECT *
  INTO v_order
  FROM public.orders
  WHERE id = p_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'order_not_found'
    );
  END IF;

  -- ตรวจสอบสถานะออเดอร์
  IF v_order.status IS NULL OR v_order.status NOT IN (
    'confirmed',
    'payment_confirmed',
    'preparing'
  ) THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'not_eligible',
      'current_status', v_order.status
    );
  END IF;

  -- ป้องกันการสร้างงานซ้ำ
  SELECT id
  INTO v_production_order_id
  FROM public.production_orders
  WHERE order_id = p_order_id;

  IF FOUND THEN
    RETURN jsonb_build_object(
      'success', true,
      'code', 'already_exists',
      'production_order_id', v_production_order_id
    );
  END IF;

  /*
    ล็อกตารางตั้งค่าการผลิตชั่วคราว
    ป้องกัน INSERT / UPDATE / DELETE
    ระหว่างตรวจสอบและสร้าง Tasks
  */
  LOCK TABLE
    public.production_settings,
    public.production_stage_templates
  IN SHARE MODE;

  -- ตรวจสอบรายการดอกไม้ทั้งหมดก่อนสร้าง
  -- เพิ่ม FOR UPDATE เพื่อป้องกันข้อมูลสินค้าเปลี่ยนระหว่างทำงาน
  FOR v_item IN
    SELECT oi.*
    FROM public.order_items oi
    WHERE oi.order_id = p_order_id
      AND oi.item_type = 'flower'
    ORDER BY oi.id
    FOR UPDATE OF oi
  LOOP
    v_flower_count := v_flower_count + 1;

    -- ตรวจสอบข้อมูลสินค้า
    IF NULLIF(trim(v_item.product_name), '') IS NULL
       OR NULLIF(trim(v_item.product_slug), '') IS NULL
       OR NULLIF(trim(v_item.size), '') IS NULL
       OR v_item.quantity IS NULL
       OR v_item.quantity <= 0 THEN

      v_issues := v_issues || jsonb_build_array(
        jsonb_build_object(
          'item_id', v_item.id,
          'type', 'invalid_product_data',
          'title', 'ข้อมูลสินค้าไม่ครบ',
          'message', 'กรุณาตรวจสอบชื่อสินค้า slug ขนาด และจำนวนสินค้า'
        )
      );

      CONTINUE;
    END IF;

    -- ตรวจเวลาผลิตมาตรฐาน
    SELECT standard_minutes
    INTO v_standard_minutes
    FROM public.production_settings
    WHERE product_slug = v_item.product_slug
      AND size = v_item.size
      AND is_active = true;

    IF NOT FOUND THEN
      v_issues := v_issues || jsonb_build_array(
        jsonb_build_object(
          'item_id', v_item.id,
          'product_name', v_item.product_name,
          'product_slug', v_item.product_slug,
          'size', v_item.size,
          'type', 'missing_standard_time',
          'title', 'ไม่มีเวลาผลิตมาตรฐาน',
          'message', 'กรุณากำหนดเวลาผลิตมาตรฐานของสินค้ารายการนี้'
        )
      );

      CONTINUE;
    END IF;

    -- ตรวจ Stage Template
    SELECT
      COUNT(*),
      COALESCE(SUM(allocation_percent), 0)
    INTO
      v_stage_count,
      v_stage_total
    FROM public.production_stage_templates
    WHERE product_slug = v_item.product_slug
      AND size = v_item.size
      AND is_active = true;

    IF v_stage_count = 0 THEN
      v_issues := v_issues || jsonb_build_array(
        jsonb_build_object(
          'item_id', v_item.id,
          'product_name', v_item.product_name,
          'product_slug', v_item.product_slug,
          'size', v_item.size,
          'type', 'missing_stage_template',
          'title', 'ไม่มีขั้นตอนการผลิต',
          'message', 'กรุณากำหนด Stage Template ของสินค้านี้'
        )
      );

      CONTINUE;
    END IF;

    -- ตรวจชื่อขั้นตอนต้องไม่ว่าง
    IF EXISTS (
      SELECT 1
      FROM public.production_stage_templates
      WHERE product_slug = v_item.product_slug
        AND size = v_item.size
        AND is_active = true
        AND NULLIF(BTRIM(stage_name), '') IS NULL
    ) THEN
      v_issues := v_issues || jsonb_build_array(
        jsonb_build_object(
          'item_id', v_item.id,
          'product_name', v_item.product_name,
          'product_slug', v_item.product_slug,
          'size', v_item.size,
          'type', 'invalid_stage_template',
          'title', 'ชื่อขั้นตอนการผลิตไม่ถูกต้อง',
          'message', 'พบขั้นตอนการผลิตที่ไม่มีชื่อ กรุณาตรวจสอบ Stage Template'
        )
      );

      CONTINUE;
    END IF;

    -- ตรวจสัดส่วนเวลารวม
    IF v_stage_total <> 100 THEN
      v_issues := v_issues || jsonb_build_array(
        jsonb_build_object(
          'item_id', v_item.id,
          'product_name', v_item.product_name,
          'product_slug', v_item.product_slug,
          'size', v_item.size,
          'type', 'invalid_stage_allocation',
          'title', 'สัดส่วนเวลาไม่ครบ 100%',
          'message', 'กรุณาปรับสัดส่วนเวลาให้รวมเท่ากับ 100%'
        )
      );

      CONTINUE;
    END IF;

    -- รวมจำนวน Tasks ที่ควรสร้าง
    v_expected_task_count := v_expected_task_count + (v_stage_count * v_item.quantity);

    -- เวลาผลิตรวม = เวลามาตรฐาน x จำนวนสินค้า
    v_planned_minutes :=
      v_planned_minutes
      + (v_standard_minutes * v_item.quantity);

  END LOOP;

  -- ตรวจสอบสูตรช่อสำเร็จรูปและ snapshot ขั้นตอนผลิตก่อนสร้างงาน
  FOR v_bouquet_item IN
    SELECT oi.*
    FROM public.order_items oi
    WHERE oi.order_id = p_order_id
      AND oi.item_type = 'ready_made_bouquet'
    ORDER BY oi.id
    FOR UPDATE OF oi
  LOOP
    v_bouquet_count := v_bouquet_count + 1;

    SELECT * INTO v_bouquet_snapshot
    FROM public.ready_made_bouquet_order_snapshots
    WHERE order_item_id = v_bouquet_item.id
    FOR UPDATE;

    IF NOT FOUND
       OR v_bouquet_snapshot.order_quantity IS DISTINCT FROM v_bouquet_item.quantity
       OR jsonb_typeof(v_bouquet_snapshot.recipe_snapshot->'components') IS DISTINCT FROM 'array'
       OR jsonb_array_length(COALESCE(v_bouquet_snapshot.recipe_snapshot->'components','[]'::jsonb)) = 0 THEN
      v_issues := v_issues || jsonb_build_array(jsonb_build_object(
        'item_id', v_bouquet_item.id,
        'type', 'missing_bouquet_snapshot',
        'title', 'ไม่พบสูตรช่อที่บันทึกไว้',
        'message', 'ไม่สามารถสร้างงานผลิตได้ เนื่องจาก snapshot สูตรช่อไม่ครบ'
      ));
      CONTINUE;
    END IF;

    v_assembly_minutes := NULLIF(v_bouquet_snapshot.recipe_snapshot->>'assembly_standard_minutes','')::integer;
    v_assembly_stage_name := NULLIF(BTRIM(v_bouquet_snapshot.recipe_snapshot->>'assembly_stage_name'),'');
    IF v_assembly_minutes IS NULL OR v_assembly_minutes <= 0 OR v_assembly_stage_name IS NULL THEN
      v_issues := v_issues || jsonb_build_array(jsonb_build_object(
        'item_id', v_bouquet_item.id,
        'type', 'missing_bouquet_assembly_settings',
        'title', 'ไม่มีเวลาประกอบช่อ',
        'message', 'snapshot ของช่อไม่มีเวลาหรือชื่อขั้นตอนประกอบที่ถูกต้อง'
      ));
      CONTINUE;
    END IF;

    v_component_flower_count := 0;

    FOR v_component IN
      SELECT value
      FROM jsonb_array_elements(v_bouquet_snapshot.recipe_snapshot->'components')
    LOOP
      v_component_slug := NULLIF(BTRIM(v_component->>'flower_slug'),'');
      v_component_name := NULLIF(BTRIM(v_component->>'flower_name'),'');
      v_component_size := NULLIF(BTRIM(v_component->>'size'),'');
      v_component_color := NULLIF(BTRIM(v_component->>'color'),'');
      v_component_quantity := NULLIF(v_component->>'quantity','')::integer;
      v_component_standard_minutes := NULLIF(v_component->>'standard_minutes','')::integer;
      v_component_stage_count := CASE
        WHEN jsonb_typeof(v_component->'stages') = 'array'
          THEN jsonb_array_length(v_component->'stages')
        ELSE 0
      END;

      SELECT COALESCE(SUM(NULLIF(value->>'allocation_percent','')::numeric),0)
      INTO v_component_stage_total
      FROM jsonb_array_elements(COALESCE(v_component->'stages','[]'::jsonb));

      IF v_component_slug IS NULL
         OR v_component_name IS NULL
         OR v_component_size IS NULL
         OR v_component_quantity IS NULL
         OR v_component_quantity <= 0
         OR v_component_standard_minutes IS NULL
         OR v_component_standard_minutes <= 0
         OR v_component_stage_count = 0
         OR v_component_stage_total <> 100
         OR EXISTS (
           SELECT 1
           FROM jsonb_array_elements(COALESCE(v_component->'stages','[]'::jsonb)) AS st(value)
           WHERE NULLIF(BTRIM(st.value->>'stage_name'),'') IS NULL
              OR NULLIF(st.value->>'stage_order','') IS NULL
              OR NULLIF(st.value->>'allocation_percent','') IS NULL
         ) THEN
        v_issues := v_issues || jsonb_build_array(jsonb_build_object(
          'item_id', v_bouquet_item.id,
          'product_slug', v_component_slug,
          'size', v_component_size,
          'type', 'invalid_component_production_snapshot',
          'title', 'ข้อมูลการผลิตดอกไม้ในสูตรไม่ครบ',
          'message', 'ตรวจพบส่วนประกอบที่ไม่มีเวลามาตรฐานหรือ Stage Template ที่ถูกต้อง'
        ));
        CONTINUE;
      END IF;

      v_component_flower_count := v_component_flower_count + v_component_quantity;
      v_expected_task_count := v_expected_task_count
        + (v_component_stage_count * v_component_quantity * v_bouquet_item.quantity);
      v_planned_minutes := v_planned_minutes
        + (v_component_standard_minutes * v_component_quantity * v_bouquet_item.quantity);
    END LOOP;

    IF v_component_flower_count * v_bouquet_item.quantity
       <> v_bouquet_snapshot.component_flower_count THEN
      v_issues := v_issues || jsonb_build_array(jsonb_build_object(
        'item_id', v_bouquet_item.id,
        'type', 'invalid_bouquet_snapshot',
        'title', 'จำนวนดอกไม้ในสูตรไม่ตรงกัน',
        'message', 'จำนวนส่วนประกอบใน snapshot ไม่ตรงกับจำนวนที่บันทึกไว้ในคำสั่งซื้อ'
      ));
    END IF;

    v_expected_task_count := v_expected_task_count + v_bouquet_item.quantity;
    v_planned_minutes := v_planned_minutes + (v_assembly_minutes * v_bouquet_item.quantity);
  END LOOP;

  -- ต้องมีรายการดอกไม้อย่างน้อยหนึ่งรายการ
  IF v_flower_count = 0 AND v_bouquet_count = 0 THEN
    v_issues := v_issues || jsonb_build_array(
      jsonb_build_object(
        'item_id', NULL,
        'type', 'invalid_product_data',
        'title', 'ไม่มีรายการดอกไม้',
        'message', 'ออเดอร์นี้ไม่มีสินค้าในประเภทดอกไม้สำหรับผลิต'
      )
    );
  END IF;

  -- หากข้อมูลไม่ครบ บันทึก Alert และหยุด
  IF jsonb_array_length(v_issues) > 0 THEN

    FOR v_issue IN
      SELECT value
      FROM jsonb_array_elements(v_issues)
    LOOP
      v_issue_key :=
        'order:' || p_order_id
        || ':item:' || COALESCE(v_issue->>'item_id', 'none')
        || ':' || (v_issue->>'type');

      INSERT INTO public.production_alerts (
        order_id,
        order_number,
        alert_key,
        alert_type,
        severity,
        title,
        message,
        details,
        status
      )
      VALUES (
        p_order_id,
        v_order.order_number,
        v_issue_key,
        v_issue->>'type',
        'warning',
        v_issue->>'title',
        v_issue->>'message',
        v_issue,
        'open'
      )
      ON CONFLICT (alert_key) WHERE status = 'open'
      DO UPDATE SET
        last_seen = now(),
        updated_at = now(),
        details = EXCLUDED.details,
        message = EXCLUDED.message,
        title = EXCLUDED.title;

    END LOOP;

    RETURN jsonb_build_object(
      'success', false,
      'code', 'validation_failed',
      'order_id', p_order_id,
      'issues', v_issues
    );
  END IF;

  -- Safety Buffer 20% แยกจากเวลาผลิต
  v_buffer_minutes := CEIL(v_planned_minutes * 0.20);

  -- สร้าง Production Order และ Tasks
  -- หากเกิดข้อผิดพลาด ให้ย้อนกลับการสร้างทั้งชุด
  BEGIN

    INSERT INTO public.production_orders (
      order_id,
      priority_level,
      production_status,
      planned_minutes,
      buffer_minutes,
      created_by
    )
    VALUES (
      p_order_id,
      3,
      'pending',
      v_planned_minutes::integer,
      v_buffer_minutes,
      '3ee2f38f-0070-476f-b8fc-a15d7c20816c'::uuid
    )
    RETURNING id INTO v_production_order_id;

    -- สร้าง Tasks เฉพาะรายการดอกไม้
    -- แถว order_items ถูกล็อกไว้ตั้งแต่รอบตรวจสอบแล้ว
    FOR v_item IN
      SELECT *
      FROM public.order_items
      WHERE order_id = p_order_id
        AND item_type = 'flower'
      ORDER BY id
    LOOP

      SELECT standard_minutes
      INTO v_standard_minutes
      FROM public.production_settings
      WHERE product_slug = v_item.product_slug
        AND size = v_item.size
        AND is_active = true;

      /*
        Largest Remainder Method
        กระจายนาทีที่เหลือหลังปัดเศษ
        เศษเท่ากันให้ stage_order น้อยกว่าก่อน
      */

      -- สร้าง Workpiece แยกตามจำนวนจริง แล้วสร้าง Tasks ต่อชิ้น
      FOR v_unit_no IN 1..v_item.quantity LOOP
        INSERT INTO public.production_workpieces (
          production_order_id, order_item_id, unit_no
        ) VALUES (
          v_production_order_id, v_item.id, v_unit_no
        ) RETURNING id INTO v_workpiece_id;

        INSERT INTO public.production_tasks (
          production_order_id, order_item_id, workpiece_id, stage_template_id,
          product_name, product_slug, size, quantity, stage_name, stage_order,
          standard_unit_minutes, estimated_minutes, task_status
        )
        WITH stage_base AS (
          SELECT st.id AS stage_template_id, st.stage_name, st.stage_order,
            FLOOR(v_standard_minutes * st.allocation_percent / 100)::integer AS base_minutes,
            (v_standard_minutes * st.allocation_percent / 100)
              - FLOOR(v_standard_minutes * st.allocation_percent / 100) AS fractional_minutes
          FROM public.production_stage_templates st
          WHERE st.product_slug = v_item.product_slug
            AND st.size = v_item.size
            AND st.is_active = true
        ),
        stage_ranked AS (
          SELECT *,
            ROW_NUMBER() OVER (ORDER BY fractional_minutes DESC, stage_order ASC) AS remainder_rank,
            v_standard_minutes - SUM(base_minutes) OVER () AS remaining_minutes
          FROM stage_base
        )
        SELECT
          v_production_order_id, v_item.id, v_workpiece_id, stage_template_id,
          v_item.product_name, v_item.product_slug, v_item.size, 1,
          stage_name, stage_order,
          base_minutes + CASE WHEN remainder_rank <= remaining_minutes THEN 1 ELSE 0 END,
          base_minutes + CASE WHEN remainder_rank <= remaining_minutes THEN 1 ELSE 0 END,
          'pending'
        FROM stage_ranked
        ORDER BY stage_order;
      END LOOP;

    END LOOP;

    -- สร้าง Workpiece ดอกไม้ส่วนประกอบและ Workpiece ช่อแยกเป็นรายชิ้นจริง
    FOR v_bouquet_item IN
      SELECT oi.*
      FROM public.order_items oi
      WHERE oi.order_id = p_order_id
        AND oi.item_type = 'ready_made_bouquet'
      ORDER BY oi.id
    LOOP
      SELECT * INTO v_bouquet_snapshot
      FROM public.ready_made_bouquet_order_snapshots
      WHERE order_item_id = v_bouquet_item.id;

      v_assembly_minutes := (v_bouquet_snapshot.recipe_snapshot->>'assembly_standard_minutes')::integer;
      v_assembly_stage_name := v_bouquet_snapshot.recipe_snapshot->>'assembly_stage_name';

      FOR v_bouquet_unit_no IN 1..v_bouquet_item.quantity LOOP
        INSERT INTO public.production_workpieces (
          production_order_id, order_item_id, unit_no,
          product_name, product_slug, size, color, image_url,
          source_kind, stock_status
        )
        VALUES (
          v_production_order_id,
          v_bouquet_item.id,
          v_bouquet_unit_no,
          v_bouquet_item.product_name,
          'ready-made-bouquet:' || v_bouquet_item.product_slug,
          'ช่อสำเร็จรูป',
          NULL,
          v_bouquet_item.image_url,
          'ready_made_bouquet',
          'not_eligible'
        )
        RETURNING id INTO v_bouquet_workpiece_id;

        FOR v_component IN
          SELECT value
          FROM jsonb_array_elements(v_bouquet_snapshot.recipe_snapshot->'components')
        LOOP
          v_component_slug := v_component->>'flower_slug';
          v_component_name := v_component->>'flower_name';
          v_component_size := v_component->>'size';
          v_component_color := NULLIF(v_component->>'color','');
          v_component_quantity := (v_component->>'quantity')::integer;
          v_component_standard_minutes := (v_component->>'standard_minutes')::integer;

          FOR v_component_instance_no IN 1..v_component_quantity LOOP
            v_component_unit_no := v_component_unit_no + 1;

            INSERT INTO public.production_workpieces (
              production_order_id, order_item_id, unit_no,
              product_name, product_slug, size, color, image_url,
              source_kind, stock_status
            )
            VALUES (
              v_production_order_id,
              NULL,
              v_component_unit_no,
              v_component_name,
              v_component_slug,
              v_component_size,
              v_component_color,
              NULL,
              'bouquet_component',
              'not_eligible'
            )
            RETURNING id INTO v_component_workpiece_id;

            INSERT INTO public.ready_made_bouquet_workpiece_components (
              bouquet_workpiece_id,
              component_workpiece_id,
              recipe_component_snapshot
            )
            VALUES (
              v_bouquet_workpiece_id,
              v_component_workpiece_id,
              v_component || jsonb_build_object(
                'bouquet_unit_no', v_bouquet_unit_no,
                'component_instance_no', v_component_instance_no
              )
            );

            INSERT INTO public.production_tasks (
              production_order_id, order_item_id, workpiece_id, stage_template_id,
              product_name, product_slug, size, quantity, stage_name, stage_order,
              standard_unit_minutes, estimated_minutes, task_status
            )
            WITH stage_base AS (
              SELECT
                st.value->>'stage_name' AS stage_name,
                (st.value->>'stage_order')::integer AS stage_order,
                FLOOR(v_component_standard_minutes * (st.value->>'allocation_percent')::numeric / 100)::integer AS base_minutes,
                (v_component_standard_minutes * (st.value->>'allocation_percent')::numeric / 100)
                  - FLOOR(v_component_standard_minutes * (st.value->>'allocation_percent')::numeric / 100) AS fractional_minutes
              FROM jsonb_array_elements(v_component->'stages') st(value)
            ),
            stage_ranked AS (
              SELECT *,
                ROW_NUMBER() OVER (ORDER BY fractional_minutes DESC, stage_order ASC) AS remainder_rank,
                v_component_standard_minutes - SUM(base_minutes) OVER () AS remaining_minutes
              FROM stage_base
            )
            SELECT
              v_production_order_id, NULL, v_component_workpiece_id, NULL,
              v_component_name, v_component_slug, v_component_size, 1,
              stage_name, stage_order,
              base_minutes + CASE WHEN remainder_rank <= remaining_minutes THEN 1 ELSE 0 END,
              base_minutes + CASE WHEN remainder_rank <= remaining_minutes THEN 1 ELSE 0 END,
              'pending'
            FROM stage_ranked
            ORDER BY stage_order;
          END LOOP;
        END LOOP;

        -- Assembly task is always ordered after all component production stages.
        INSERT INTO public.production_tasks (
          production_order_id, order_item_id, workpiece_id, stage_template_id,
          product_name, product_slug, size, quantity, stage_name, stage_order,
          standard_unit_minutes, estimated_minutes, task_status
        )
        VALUES (
          v_production_order_id,
          v_bouquet_item.id,
          v_bouquet_workpiece_id,
          NULL,
          v_bouquet_item.product_name,
          'ready-made-bouquet:' || v_bouquet_item.product_slug,
          'ช่อสำเร็จรูป',
          1,
          v_assembly_stage_name,
          999999,
          v_assembly_minutes,
          v_assembly_minutes,
          'pending'
        );
      END LOOP;
    END LOOP;

    -- ตรวจจำนวน Tasks ที่สร้างได้จริง
    SELECT COUNT(*)
    INTO v_created_task_count
    FROM public.production_tasks
    WHERE production_order_id = v_production_order_id;

    -- หากจำนวนไม่ตรง ให้ Rollback ทั้งชุด
    IF v_created_task_count <> v_expected_task_count THEN
      RAISE EXCEPTION
        'Task count mismatch: expected %, created %',
        v_expected_task_count,
        v_created_task_count;
    END IF;

  EXCEPTION
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS
        v_error_message = MESSAGE_TEXT,
        v_error_state = RETURNED_SQLSTATE;

      v_issue_key :=
        'order:' || p_order_id || ':generation_failed';

      INSERT INTO public.production_alerts (
        order_id,
        order_number,
        alert_key,
        alert_type,
        severity,
        title,
        message,
        details,
        status
      )
      VALUES (
        p_order_id,
        v_order.order_number,
        v_issue_key,
        'generation_failed',
        'urgent',
        'สร้างงานผลิตไม่สำเร็จ',
        'ระบบไม่สามารถสร้าง Production Order และ Tasks ได้',
        jsonb_build_object(
          'sqlstate', v_error_state,
          'error', v_error_message,
          'expected_task_count', v_expected_task_count,
          'created_task_count', v_created_task_count
        ),
        'open'
      )
      ON CONFLICT (alert_key) WHERE status = 'open'
      DO UPDATE SET
        last_seen = now(),
        updated_at = now(),
        details = EXCLUDED.details,
        message = EXCLUDED.message;

      RETURN jsonb_build_object(
        'success', false,
        'code', 'generation_failed',
        'order_id', p_order_id,
        'error', v_error_message
      );
  END;

  -- ปิด Alert เก่าที่เกี่ยวกับการสร้างงาน
  UPDATE public.production_alerts
  SET
    status = 'resolved',
    resolved_at = now(),
    resolved_by =
      '3ee2f38f-0070-476f-b8fc-a15d7c20816c'::uuid,
    updated_at = now()
  WHERE order_id = p_order_id
    AND status = 'open'
    AND alert_type IN (
      'missing_standard_time',
      'missing_stage_template',
      'invalid_stage_allocation',
      'invalid_product_data',
      'invalid_stage_template',
      'missing_bouquet_snapshot',
      'missing_bouquet_assembly_settings',
      'invalid_bouquet_snapshot',
      'invalid_component_production_snapshot',
      'generation_failed'
    );

  RETURN jsonb_build_object(
    'success', true,
    'code', 'created',
    'order_id', p_order_id,
    'production_order_id', v_production_order_id,
    'flower_item_count', v_flower_count,
    'ready_made_bouquet_item_count', v_bouquet_count,
    'bouquet_component_workpiece_count', v_component_unit_no,
    'planned_minutes', v_planned_minutes,
    'buffer_minutes', v_buffer_minutes,
    'expected_task_count', v_expected_task_count,
    'created_task_count', v_created_task_count
  );

END;
$function$;




-- Component QC never creates standalone flower stock. A bouquet can enter
-- finished-goods stock only after every mapped component is completed and passed.
CREATE OR REPLACE FUNCTION public.record_production_workpiece_qc(p_workpiece_id bigint, p_result text, p_note text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_workpiece public.production_workpieces%rowtype;
  v_actor uuid;
  v_stock_id bigint;
  v_component_count integer := 0;
  v_unpassed_component_count integer := 0;
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'unauthorized';
  end if;
  if p_result not in ('passed','failed','rework') then
    raise exception 'invalid_qc_result';
  end if;

  select * into v_workpiece
  from public.production_workpieces
  where id=p_workpiece_id
  for update;
  if not found then raise exception 'workpiece_not_found'; end if;

  if not exists(select 1 from public.production_tasks t where t.workpiece_id=p_workpiece_id) then
    raise exception 'workpiece_has_no_production_tasks';
  end if;
  if exists(select 1 from public.production_tasks t
            where t.workpiece_id=p_workpiece_id and t.task_status<>'completed') then
    raise exception 'workpiece_production_not_completed';
  end if;

  if v_workpiece.product_name is null or v_workpiece.product_slug is null or v_workpiece.size is null then
    raise exception 'workpiece_product_snapshot_missing';
  end if;

  IF v_workpiece.source_kind = 'bouquet_component' THEN
    IF NOT EXISTS (
      SELECT 1
      FROM public.ready_made_bouquet_workpiece_components
      WHERE component_workpiece_id = p_workpiece_id
    ) THEN
      RAISE EXCEPTION 'bouquet_component_parent_missing';
    END IF;
  END IF;

  IF v_workpiece.source_kind = 'ready_made_bouquet' THEN
    SELECT COUNT(*)::integer
    INTO v_component_count
    FROM public.ready_made_bouquet_workpiece_components
    WHERE bouquet_workpiece_id = p_workpiece_id;

    IF v_component_count = 0 THEN
      RAISE EXCEPTION 'bouquet_components_missing';
    END IF;

    SELECT COUNT(*)::integer
    INTO v_unpassed_component_count
    FROM public.ready_made_bouquet_workpiece_components link
    JOIN public.production_workpieces component
      ON component.id = link.component_workpiece_id
    WHERE link.bouquet_workpiece_id = p_workpiece_id
      AND (
        component.workpiece_status <> 'completed'
        OR component.qc_status <> 'passed'
      );

    IF v_unpassed_component_count > 0 THEN
      RAISE EXCEPTION 'bouquet_components_not_qc_passed';
    END IF;
  END IF;

  v_actor:=coalesce(auth.uid(),'3ee2f38f-0070-476f-b8fc-a15d7c20816c'::uuid);

  insert into public.production_workpiece_quality_checks(workpiece_id,result,note,checked_by)
  values(p_workpiece_id,p_result,nullif(trim(p_note),''),v_actor);

  update public.production_workpieces
  set qc_status=p_result,
      stock_status=case
        when v_workpiece.source_kind='bouquet_component' then 'not_eligible'
        when p_result='passed' then 'in_stock'
        else 'rejected'
      end,
      updated_at=now()
  where id=p_workpiece_id;

  IF p_result = 'passed' AND v_workpiece.source_kind <> 'bouquet_component' THEN
    INSERT INTO public.finished_goods_stock(
      workpiece_id, product_name, product_slug, size, color,
      image_url, stock_status, source_kind
    )
    VALUES(
      v_workpiece.id,
      v_workpiece.product_name,
      v_workpiece.product_slug,
      v_workpiece.size,
      v_workpiece.color,
      v_workpiece.image_url,
      'in_stock',
      CASE
        WHEN v_workpiece.source_kind = 'ready_made_bouquet' THEN 'ready_made_bouquet'
        ELSE 'production'
      END
    )
    ON CONFLICT(workpiece_id) DO UPDATE
      SET stock_status='in_stock',
          source_kind=EXCLUDED.source_kind,
          updated_at=now()
    RETURNING id INTO v_stock_id;
  ELSIF v_workpiece.source_kind = 'ready_made_bouquet' AND p_result <> 'passed' THEN
    UPDATE public.finished_goods_stock
    SET stock_status='removed', updated_at=now()
    WHERE workpiece_id = p_workpiece_id;
  END IF;

  return jsonb_build_object(
    'success',true,'workpiece_id',p_workpiece_id,'qc_result',p_result,
    'stock_added',p_result='passed' AND v_workpiece.source_kind <> 'bouquet_component','stock_id',v_stock_id
  );
end;
$function$;




-- On cancellation, a bouquet unit is preserved as a whole if any component
-- has started. Its remaining components and assembly must still be completed.
CREATE OR REPLACE FUNCTION public.apply_production_order_cancellation(p_order_id bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_po public.production_orders%rowtype; v_started integer:=0; v_unstarted integer:=0; v_cancelled_entries integer:=0; v_preserved_bouquet_workpiece_ids bigint[] := ARRAY[]::bigint[];
begin
  if auth.role() is distinct from 'service_role' then raise exception 'unauthorized'; end if;
  select * into v_po from public.production_orders where order_id=p_order_id for update;
  if not found then return jsonb_build_object('success',true,'production_order_found',false); end if;
  perform 1 from public.production_workpieces where production_order_id=v_po.id order by id for update;

  -- If any component of a bouquet unit has started, preserve every component
  -- in that same unit and its parent assembly workpiece for completion.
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
  select count(*) into v_started from public.production_workpieces where production_order_id=v_po.id and workpiece_status in ('in_progress','completed');
  select count(*) into v_unstarted from public.production_workpieces w
    where w.production_order_id=v_po.id and w.workpiece_status='pending'
      and NOT (w.id = ANY(v_preserved_bouquet_workpiece_ids))
      and not exists(select 1 from public.production_tasks t where t.workpiece_id=w.id and (t.task_status<>'pending' or t.started_at is not null or t.completed_at is not null))
      and not exists(select 1 from public.production_work_sessions s where s.production_task_id in(select t.id from public.production_tasks t where t.workpiece_id=w.id));
  with target_workpieces as (
    select w.id from public.production_workpieces w where w.production_order_id=v_po.id and w.workpiece_status='pending'
      and NOT (w.id = ANY(v_preserved_bouquet_workpiece_ids))
      and not exists(select 1 from public.production_tasks t where t.workpiece_id=w.id and (t.task_status<>'pending' or t.started_at is not null or t.completed_at is not null))
      and not exists(select 1 from public.production_work_sessions s where s.production_task_id in(select t.id from public.production_tasks t where t.workpiece_id=w.id))
  ), canceled as (
    update public.production_schedule_entries e set entry_status='canceled',updated_at=now()
    where e.production_task_id in(select t.id from public.production_tasks t join target_workpieces w on w.id=t.workpiece_id)
      and e.entry_status='planned' returning e.id
  ) select count(*) into v_cancelled_entries from canceled;
  update public.production_schedule_entries b set entry_status='canceled',updated_at=now()
  where b.entry_type='safety_buffer' and b.entry_status='planned'
    and b.related_schedule_entry_id in(
      select e.id from public.production_schedule_entries e join public.production_tasks t on t.id=e.production_task_id
      join public.production_workpieces w on w.id=t.workpiece_id
      where w.production_order_id=v_po.id and w.workpiece_status='pending'
        and NOT (w.id = ANY(v_preserved_bouquet_workpiece_ids))
        and not exists(select 1 from public.production_tasks x where x.workpiece_id=w.id and (x.task_status<>'pending' or x.started_at is not null or x.completed_at is not null))
    );
  with skipped as (
    update public.production_tasks t set task_status='skipped',updated_at=now()
    where t.production_order_id=v_po.id and t.task_status='pending'
      and t.workpiece_id in(
        select w.id from public.production_workpieces w where w.production_order_id=v_po.id and w.workpiece_status='pending'
          and NOT (w.id = ANY(v_preserved_bouquet_workpiece_ids))
          and not exists(select 1 from public.production_tasks x where x.workpiece_id=w.id and (x.task_status<>'pending' or x.started_at is not null or x.completed_at is not null))
          and not exists(select 1 from public.production_work_sessions s where s.production_task_id in(select x.id from public.production_tasks x where x.workpiece_id=w.id))
      ) returning t.id
  )
  insert into public.production_task_history(task_id,old_status,new_status,note,created_by)
  select id,'pending','skipped','ยกเลิกออเดอร์ก่อนเริ่มผลิตชิ้นงาน','3ee2f38f-0070-476f-b8fc-a15d7c20816c'::uuid from skipped;
  if v_started=0 then
    update public.production_orders set production_status='canceled',updated_at=now() where id=v_po.id;
  elsif exists(select 1 from public.production_tasks t where t.production_order_id=v_po.id and t.task_status in ('pending','in_progress')) then
    update public.production_orders set production_status='in_progress',updated_at=now() where id=v_po.id;
  else
    update public.production_orders set production_status='completed',updated_at=now() where id=v_po.id;
  end if;
  return jsonb_build_object('success',true,'production_order_id',v_po.id,'started_workpieces',v_started,
    'unstarted_workpieces_skipped',v_unstarted,'schedule_entries_canceled',v_cancelled_entries);
end $function$;



-- Recheck production and QC again at delete time to close the download-to-delete gap.
CREATE OR REPLACE FUNCTION public.delete_archived_orders(p_archive_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_batch RECORD;
  v_order RECORD;
  v_expected JSONB;
  v_count INTEGER := 0;
  v_slips JSONB;
  v_qrs JSONB;
  v_history_images JSONB;
BEGIN

  -- 1. Lock archive batch
  SELECT *
  INTO v_batch
  FROM public.order_archive_batches
  WHERE id = p_archive_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Archive batch not found';
  END IF;

  IF v_batch.deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'Archive batch already deleted';
  END IF;

  IF COALESCE(cardinality(v_batch.order_ids), 0) = 0 THEN
    RAISE EXCEPTION 'Archive batch has no orders';
  END IF;

  -- 2. Lock and validate every archived order
  FOR v_order IN
    SELECT *
    FROM public.orders
    WHERE id = ANY(v_batch.order_ids)
    ORDER BY id
    FOR UPDATE
  LOOP

    SELECT value
    INTO v_expected
    FROM jsonb_array_elements(v_batch.order_versions)
    WHERE (value->>'id')::BIGINT = v_order.id;

    IF v_expected IS NULL THEN
      RAISE EXCEPTION 'Order % missing from archive snapshot', v_order.id;
    END IF;

    IF v_order.status NOT IN ('delivered', 'canceled') THEN
      RAISE EXCEPTION 'Order % is not eligible for deletion', v_order.id;
    END IF;

    IF v_order.status IS DISTINCT FROM v_expected->>'status'
       OR v_order.updated_at IS DISTINCT FROM
          (v_expected->>'updated_at')::TIMESTAMPTZ THEN
      RAISE EXCEPTION 'Order % has changed since archive', v_order.id;
    END IF;

    -- Recheck production/QC immediately before deletion. A canceled order may
    -- still contain a started bouquet unit that must finish assembly and QC.
    PERFORM 1
    FROM public.production_orders
    WHERE order_id = v_order.id
    FOR UPDATE;

    PERFORM 1
    FROM public.production_workpieces piece
    JOIN public.production_orders production
      ON production.id = piece.production_order_id
    WHERE production.order_id = v_order.id
    FOR UPDATE OF piece;

    IF EXISTS (
      SELECT 1
      FROM public.production_orders production
      LEFT JOIN public.production_workpieces piece
        ON piece.production_order_id = production.id
      WHERE production.order_id = v_order.id
        AND (
          COALESCE(production.production_status,'') NOT IN ('completed','canceled')
          OR (
            piece.id IS NOT NULL
            AND (
              COALESCE(piece.workpiece_status,'') NOT IN ('completed','canceled')
              OR (
                piece.workpiece_status = 'completed'
                AND piece.qc_status IS DISTINCT FROM 'passed'
              )
            )
          )
        )
    ) THEN
      RAISE EXCEPTION 'Order % still has production or QC work to complete', v_order.id;
    END IF;

  END LOOP;

  -- Ensure every archived order still exists
  SELECT COUNT(*)
  INTO v_count
  FROM public.orders
  WHERE id = ANY(v_batch.order_ids);

  IF v_count <> cardinality(v_batch.order_ids) THEN
    RAISE EXCEPTION 'Some archived orders are missing';
  END IF;

  -- 3. Collect storage paths before deletion
  SELECT COALESCE(jsonb_agg(slip_path), '[]'::jsonb)
  INTO v_slips
  FROM public.payment_submissions
  WHERE order_id = ANY(v_batch.order_ids)
    AND slip_path IS NOT NULL;

  SELECT COALESCE(jsonb_agg(payment_qr_path), '[]'::jsonb)
  INTO v_qrs
  FROM public.orders
  WHERE id = ANY(v_batch.order_ids)
    AND payment_qr_path IS NOT NULL;

  SELECT COALESCE(jsonb_agg(image_url), '[]'::jsonb)
  INTO v_history_images
  FROM public.order_status_history
  WHERE order_id = ANY(v_batch.order_ids)
    AND image_url IS NOT NULL;

  -- 4. Delete exact archived orders
  DELETE FROM public.orders
  WHERE id = ANY(v_batch.order_ids);

  GET DIAGNOSTICS v_count = ROW_COUNT;

  -- 5. Mark archive batch as deleted
  UPDATE public.order_archive_batches
  SET
    deleted_at = NOW(),
    deleted_count = v_count
  WHERE id = p_archive_id;

  RETURN jsonb_build_object(
    'success', true,
    'archive_id', p_archive_id,
    'deleted_count', v_count,
    'payment_slips', v_slips,
    'payment_qrs', v_qrs,
    'history_images', v_history_images
  );

END;
$function$;


COMMIT;
