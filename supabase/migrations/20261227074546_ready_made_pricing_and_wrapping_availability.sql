BEGIN;

-- Wrapping materials can now be temporarily hidden from the storefront
-- without deleting product data or breaking historical order snapshots.
ALTER TABLE public.wrapping_materials
  ADD COLUMN IF NOT EXISTS is_active boolean NOT NULL DEFAULT true;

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

  -- The bouquet selling price follows the existing flower size prices.
  -- Never trust a separately entered bouquet price from the browser.
  SELECT COALESCE(SUM(r.quantity * (sz.value->>'price')::numeric), 0)::numeric(12,2)
  INTO v_retail_price
  FROM jsonb_to_recordset(p_recipe_items) AS r(
    flower_id bigint,
    size text,
    quantity integer
  )
  JOIN public.flowers f ON f.id = r.flower_id
  CROSS JOIN LATERAL jsonb_array_elements(COALESCE(f.sizes, '[]'::jsonb)) AS sz(value)
  WHERE sz.value->>'name' = r.size
    AND NULLIF(sz.value->>'price', '') IS NOT NULL;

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
           AND NULLIF(s->>'price','') IS NOT NULL
           AND (s->>'price')::numeric >= 0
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


-- Keep ready-made bouquet prices synchronized with the same flower-size
-- retail prices used by the custom bouquet flow. Historical order snapshots
-- are immutable and are not modified by this trigger.
CREATE OR REPLACE FUNCTION public.sync_ready_made_bouquet_prices_from_flower()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
BEGIN
  IF NEW.sizes IS DISTINCT FROM OLD.sizes THEN
    UPDATE public.ready_made_bouquets b
    SET retail_price = (
      SELECT COALESCE(SUM(ri.quantity * (sz.value->>'price')::numeric),0)::numeric(12,2)
      FROM public.ready_made_bouquet_recipe_items ri
      JOIN public.flowers f ON f.id = ri.flower_id
      CROSS JOIN LATERAL jsonb_array_elements(COALESCE(f.sizes,'[]'::jsonb)) AS sz(value)
      WHERE ri.bouquet_id = b.id
        AND ri.flower_id = NEW.id
        AND sz.value->>'name' = ri.size
    ) + (
      SELECT COALESCE(SUM(ri.quantity * (sz.value->>'price')::numeric),0)::numeric(12,2)
      FROM public.ready_made_bouquet_recipe_items ri
      JOIN public.flowers f ON f.id = ri.flower_id
      CROSS JOIN LATERAL jsonb_array_elements(COALESCE(f.sizes,'[]'::jsonb)) AS sz(value)
      WHERE ri.bouquet_id = b.id
        AND ri.flower_id <> NEW.id
        AND sz.value->>'name' = ri.size
    ),
    updated_at = now()
    WHERE EXISTS (
      SELECT 1 FROM public.ready_made_bouquet_recipe_items ri
      WHERE ri.bouquet_id = b.id AND ri.flower_id = NEW.id
    );
  END IF;

  IF (NEW.is_active IS DISTINCT FROM OLD.is_active AND NEW.is_active = false)
     OR (NEW.sizes IS DISTINCT FROM OLD.sizes AND EXISTS (
       SELECT 1
       FROM public.ready_made_bouquet_recipe_items ri
       WHERE ri.flower_id = NEW.id
         AND NOT EXISTS (
           SELECT 1 FROM jsonb_array_elements(COALESCE(NEW.sizes,'[]'::jsonb)) sz
           WHERE sz->>'name' = ri.size
             AND NULLIF(sz->>'price','') IS NOT NULL
             AND (sz->>'price')::numeric >= 0
         )
     )) THEN
    UPDATE public.ready_made_bouquets b
    SET is_active = false, updated_at = now()
    WHERE b.is_active = true
      AND EXISTS (
        SELECT 1 FROM public.ready_made_bouquet_recipe_items ri
        WHERE ri.bouquet_id = b.id AND ri.flower_id = NEW.id
      );
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS sync_ready_made_bouquet_prices_from_flower ON public.flowers;
CREATE TRIGGER sync_ready_made_bouquet_prices_from_flower
AFTER UPDATE OF sizes, is_active ON public.flowers
FOR EACH ROW
EXECUTE FUNCTION public.sync_ready_made_bouquet_prices_from_flower();

COMMIT;
