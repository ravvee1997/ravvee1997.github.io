-- DRAFT ONLY — do not run against production until the paired checkout,
-- production-generation, QC, cancellation, and RLS changes have been reviewed.
-- This is a reviewable schema draft, not an applied Supabase migration.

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
  shipping_flower_count integer NOT NULL DEFAULT 1 CHECK (shipping_flower_count > 0),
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
  component_flower_count integer NOT NULL CHECK (component_flower_count > 0),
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
      AND order_item_id IS NOT NULL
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

REVOKE ALL ON public.ready_made_bouquet_recipe_items,
  public.ready_made_bouquet_production_settings,
  public.ready_made_bouquet_order_snapshots,
  public.ready_made_bouquet_workpiece_components
  FROM PUBLIC, anon;
GRANT SELECT ON public.ready_made_bouquets TO anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.ready_made_bouquets,
  public.ready_made_bouquet_recipe_items,
  public.ready_made_bouquet_production_settings
  TO authenticated;
GRANT SELECT ON public.ready_made_bouquet_order_snapshots,
  public.ready_made_bouquet_workpiece_components
  TO authenticated;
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

  IF EXISTS (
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

  IF v_component_count <= 0 THEN
    RAISE EXCEPTION 'invalid_bouquet_component_count';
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
  FROM jsonb_array_elements(p_items) AS item
  WHERE item->>'item_type' = 'ready_made_bouquet';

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
$function$


REVOKE ALL ON FUNCTION public.create_order_transaction(jsonb, jsonb, jsonb, jsonb)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_order_transaction(jsonb, jsonb, jsonb, jsonb)
  TO service_role;

COMMIT;
