-- Owner-only Product Set catalog RPCs and narrow dependency deactivation.
-- All writes validate against canonical source catalogs and calculate retail prices server-side.

CREATE OR REPLACE FUNCTION public.get_product_set_admin_catalog()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  result jsonb;
BEGIN
  IF auth.uid() IS DISTINCT FROM '3ee2f38f-0070-476f-b8fc-a15d7c20816c'::uuid THEN
    RAISE EXCEPTION 'owner access required' USING ERRCODE = '42501';
  END IF;

  SELECT jsonb_build_object(
    'crafted_products', COALESCE((
      SELECT jsonb_agg(to_jsonb(cp) ORDER BY cp.display_order, cp.name)
      FROM public.crafted_products cp
    ), '[]'::jsonb),
    'product_sets', COALESCE((
      SELECT jsonb_agg(
        to_jsonb(ps) || jsonb_build_object(
          'components', COALESCE((
            SELECT jsonb_agg(to_jsonb(c) ORDER BY c.display_order, c.created_at)
            FROM public.product_set_components c
            WHERE c.product_set_id = ps.id
          ), '[]'::jsonb)
        )
        ORDER BY ps.display_order, ps.name
      )
      FROM public.product_sets ps
    ), '[]'::jsonb),
    'flowers', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id', f.id, 'slug', f.slug, 'name_th', f.name_th, 'name_en', f.name_en,
        'colors', f.colors, 'sizes', f.sizes, 'is_active', f.is_active
      ) ORDER BY f.display_order, f.id)
      FROM public.flowers f
    ), '[]'::jsonb),
    'ready_made_bouquets', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id', b.id, 'slug', b.slug, 'name', b.name,
        'retail_price', b.retail_price, 'is_active', b.is_active
      ) ORDER BY b.display_order, b.name)
      FROM public.ready_made_bouquets b
    ), '[]'::jsonb),
    'wrapping_materials', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id', w.id, 'slug', w.slug, 'name', w.name, 'price', w.price,
        'colors', w.colors, 'is_active', w.is_active
      ) ORDER BY w.name)
      FROM public.wrapping_materials w
    ), '[]'::jsonb)
  ) INTO result;

  RETURN result;
END;
$$;

CREATE OR REPLACE FUNCTION public.save_crafted_product(p_payload jsonb)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_id uuid;
  v_slug text := lower(btrim(COALESCE(p_payload->>'slug','')));
  v_name text := btrim(COALESCE(p_payload->>'name',''));
  v_price numeric(12,2) := COALESCE((p_payload->>'retail_price')::numeric, -1);
  v_minutes integer := COALESCE((p_payload->>'production_standard_minutes')::integer, 0);
  v_stages jsonb := COALESCE(p_payload->'production_stages','[]'::jsonb);
BEGIN
  IF auth.uid() IS DISTINCT FROM '3ee2f38f-0070-476f-b8fc-a15d7c20816c'::uuid THEN
    RAISE EXCEPTION 'owner access required' USING ERRCODE = '42501';
  END IF;
  IF v_slug !~ '^[a-z0-9]+(-[a-z0-9]+)*$' OR v_name = '' THEN
    RAISE EXCEPTION 'invalid crafted product name or slug';
  END IF;
  IF v_price < 0 OR v_minutes < 1 OR jsonb_typeof(v_stages) <> 'array' THEN
    RAISE EXCEPTION 'invalid price, production time, or stages';
  END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(v_stages) AS x(stage)
    WHERE jsonb_typeof(x.stage) <> 'object'
      OR NULLIF(btrim(x.stage->>'stage_name'),'') IS NULL
      OR COALESCE((x.stage->>'stage_order')::integer,0) < 1
      OR COALESCE((x.stage->>'allocation_percent')::numeric,0) <= 0
  ) OR EXISTS (
    SELECT 1 FROM jsonb_array_elements(v_stages) AS x(stage)
    GROUP BY (x.stage->>'stage_order')::integer HAVING COUNT(*) > 1
  ) OR (jsonb_array_length(v_stages) > 0 AND (
    SELECT COALESCE(SUM((x.stage->>'allocation_percent')::numeric),0)
    FROM jsonb_array_elements(v_stages) AS x(stage)
  ) <> 100) THEN
    RAISE EXCEPTION 'invalid production stage definition or allocation';
  END IF;

  IF NULLIF(p_payload->>'id','') IS NULL THEN
    INSERT INTO public.crafted_products
      (slug,name,description,image_url,retail_price,production_standard_minutes,
       production_stages,is_active,display_order)
    VALUES
      (v_slug,v_name,COALESCE(p_payload->>'description',''),
       NULLIF(p_payload->>'image_url',''),v_price,v_minutes,v_stages,
       COALESCE((p_payload->>'is_active')::boolean,false),
       COALESCE((p_payload->>'display_order')::integer,0))
    RETURNING id INTO v_id;
  ELSE
    v_id := (p_payload->>'id')::uuid;
    UPDATE public.crafted_products SET
      slug=v_slug, name=v_name, description=COALESCE(p_payload->>'description',''),
      image_url=NULLIF(p_payload->>'image_url',''), retail_price=v_price,
      production_standard_minutes=v_minutes, production_stages=v_stages,
      is_active=COALESCE((p_payload->>'is_active')::boolean,false),
      display_order=COALESCE((p_payload->>'display_order')::integer,0),
      catalog_version=catalog_version+1, updated_at=now()
    WHERE id=v_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'crafted product not found'; END IF;
  END IF;
  RETURN v_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.save_product_set(p_payload jsonb)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_id uuid;
  v_slug text := lower(btrim(COALESCE(p_payload->>'slug','')));
  v_name text := btrim(COALESCE(p_payload->>'name',''));
  v_skill numeric(12,2) := COALESCE((p_payload->>'skill_fee')::numeric, -1);
  v_requested_active boolean := COALESCE((p_payload->>'is_active')::boolean,false);
  v_active boolean := v_requested_active;
  v_total numeric(12,2) := 0;
  v_count integer := 0;
  v_production_component_count integer := 0;
  c record;
  v_price numeric(12,2);
  v_source_active boolean;
  v_size_price numeric(12,2);
  v_color_ok boolean;
BEGIN
  IF auth.uid() IS DISTINCT FROM '3ee2f38f-0070-476f-b8fc-a15d7c20816c'::uuid THEN
    RAISE EXCEPTION 'owner access required' USING ERRCODE = '42501';
  END IF;
  IF v_slug !~ '^[a-z0-9]+(-[a-z0-9]+)*$' OR v_name = '' OR v_skill < 0 THEN
    RAISE EXCEPTION 'invalid set name, slug, or skill fee';
  END IF;
  IF COALESCE(jsonb_typeof(p_payload->'components'),'') <> 'array'
     OR COALESCE(jsonb_array_length(p_payload->'components'),0) < 1 THEN
    RAISE EXCEPTION 'a set requires at least one component';
  END IF;

  FOR c IN
    SELECT * FROM jsonb_to_recordset(p_payload->'components') AS x(
      component_type text, flower_id bigint, ready_made_bouquet_id uuid,
      crafted_product_id uuid, wrapping_material_id bigint, size text,
      color text, quantity integer, display_order integer, component_note text
    )
  LOOP
    IF COALESCE(c.quantity,0) NOT BETWEEN 1 AND 100 THEN
      RAISE EXCEPTION 'component quantity must be between 1 and 100';
    END IF;
    v_price := NULL;
    v_source_active := false;

    IF c.component_type = 'flower' THEN
      SELECT f.is_active,
        (SELECT (sz->>'price')::numeric
         FROM jsonb_array_elements(f.sizes) sz
         WHERE sz->>'name' = c.size LIMIT 1),
        COALESCE(f.colors ? c.color, false)
      INTO v_source_active, v_size_price, v_color_ok
      FROM public.flowers f WHERE f.id=c.flower_id;
      IF NOT FOUND OR v_size_price IS NULL OR (c.color IS NOT NULL AND NOT v_color_ok) THEN
        RAISE EXCEPTION 'flower, size, or color is not in the canonical catalog';
      END IF;
      v_price := v_size_price;
    ELSIF c.component_type = 'ready_made_bouquet' THEN
      SELECT b.is_active,b.retail_price INTO v_source_active,v_price
      FROM public.ready_made_bouquets b WHERE b.id=c.ready_made_bouquet_id;
      IF NOT FOUND THEN RAISE EXCEPTION 'ready-made bouquet not found'; END IF;
    ELSIF c.component_type = 'crafted_product' THEN
      SELECT cp.is_active,cp.retail_price INTO v_source_active,v_price
      FROM public.crafted_products cp WHERE cp.id=c.crafted_product_id;
      IF NOT FOUND THEN RAISE EXCEPTION 'crafted product not found'; END IF;
    ELSIF c.component_type = 'wrapping_material' THEN
      SELECT w.is_active,w.price,
        (c.color IS NULL OR c.color = ANY(COALESCE(w.colors,ARRAY[]::text[])))
      INTO v_source_active,v_price,v_color_ok
      FROM public.wrapping_materials w WHERE w.id=c.wrapping_material_id;
      IF NOT FOUND OR NOT v_color_ok THEN
        RAISE EXCEPTION 'wrapping material or color is not in the canonical catalog';
      END IF;
    ELSE
      RAISE EXCEPTION 'unsupported component type';
    END IF;

    IF v_price IS NULL OR v_price < 0 THEN
      RAISE EXCEPTION 'component has no valid retail price';
    END IF;
    IF NOT v_source_active THEN v_active := false; END IF;
    v_total := v_total + (v_price * c.quantity);
    v_count := v_count + c.quantity;
    IF c.component_type IN ('flower','ready_made_bouquet','crafted_product') THEN
      v_production_component_count := v_production_component_count + c.quantity;
    END IF;
  END LOOP;

  IF v_requested_active AND NOT v_active THEN
    RAISE EXCEPTION 'cannot activate a set while one or more source components are inactive';
  END IF;
  IF v_count > 100 THEN RAISE EXCEPTION 'total set component quantity exceeds 100'; END IF;
  IF v_production_component_count < 1 THEN
    RAISE EXCEPTION 'a set must contain at least one producible component';
  END IF;

  IF NULLIF(p_payload->>'id','') IS NULL THEN
    INSERT INTO public.product_sets
      (slug,name,description,image_url,skill_fee,retail_price,is_active,display_order)
    VALUES
      (v_slug,v_name,COALESCE(p_payload->>'description',''),
       NULLIF(p_payload->>'image_url',''),v_skill,v_total+v_skill,
       v_active,COALESCE((p_payload->>'display_order')::integer,0))
    RETURNING id INTO v_id;
  ELSE
    v_id := (p_payload->>'id')::uuid;
    UPDATE public.product_sets SET
      slug=v_slug,name=v_name,description=COALESCE(p_payload->>'description',''),
      image_url=NULLIF(p_payload->>'image_url',''),skill_fee=v_skill,
      retail_price=v_total+v_skill,is_active=v_active,
      display_order=COALESCE((p_payload->>'display_order')::integer,0),
      component_version=component_version+1,price_updated_at=now(),updated_at=now()
    WHERE id=v_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'product set not found'; END IF;
    DELETE FROM public.product_set_components WHERE product_set_id=v_id;
  END IF;

  INSERT INTO public.product_set_components
    (product_set_id,component_type,flower_id,ready_made_bouquet_id,
     crafted_product_id,wrapping_material_id,size,color,quantity,display_order,component_note)
  SELECT v_id,x.component_type,x.flower_id,x.ready_made_bouquet_id,
         x.crafted_product_id,x.wrapping_material_id,x.size,x.color,
         x.quantity,COALESCE(x.display_order,0),COALESCE(x.component_note,'')
  FROM jsonb_to_recordset(p_payload->'components') AS x(
    component_type text, flower_id bigint, ready_made_bouquet_id uuid,
    crafted_product_id uuid, wrapping_material_id bigint, size text,
    color text, quantity integer, display_order integer, component_note text
  );

  RETURN v_id;
END;
$$;

-- A source deactivation closes only sets that reference that exact source.
-- Reactivating a source never reactivates a set; the owner must review it.
CREATE OR REPLACE FUNCTION public.deactivate_dependent_product_sets()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_column text;
BEGIN
  IF OLD.is_active IS NOT TRUE OR NEW.is_active IS NOT FALSE THEN
    RETURN NEW;
  END IF;
  v_column := CASE TG_TABLE_NAME
    WHEN 'flowers' THEN 'flower_id'
    WHEN 'ready_made_bouquets' THEN 'ready_made_bouquet_id'
    WHEN 'crafted_products' THEN 'crafted_product_id'
    WHEN 'wrapping_materials' THEN 'wrapping_material_id'
    ELSE NULL
  END;
  IF v_column IS NOT NULL THEN
    EXECUTE format(
      'UPDATE public.product_sets s SET is_active=false, updated_at=now()
       WHERE s.is_active=true AND EXISTS (
         SELECT 1 FROM public.product_set_components c
         WHERE c.product_set_id=s.id AND c.%I=$1
       )', v_column
    ) USING NEW.id;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS flowers_deactivate_product_sets ON public.flowers;
CREATE TRIGGER flowers_deactivate_product_sets AFTER UPDATE OF is_active ON public.flowers
FOR EACH ROW EXECUTE FUNCTION public.deactivate_dependent_product_sets();
DROP TRIGGER IF EXISTS bouquets_deactivate_product_sets ON public.ready_made_bouquets;
CREATE TRIGGER bouquets_deactivate_product_sets AFTER UPDATE OF is_active ON public.ready_made_bouquets
FOR EACH ROW EXECUTE FUNCTION public.deactivate_dependent_product_sets();
DROP TRIGGER IF EXISTS crafted_deactivate_product_sets ON public.crafted_products;
CREATE TRIGGER crafted_deactivate_product_sets AFTER UPDATE OF is_active ON public.crafted_products
FOR EACH ROW EXECUTE FUNCTION public.deactivate_dependent_product_sets();
DROP TRIGGER IF EXISTS wrapping_deactivate_product_sets ON public.wrapping_materials;
CREATE TRIGGER wrapping_deactivate_product_sets AFTER UPDATE OF is_active ON public.wrapping_materials
FOR EACH ROW EXECUTE FUNCTION public.deactivate_dependent_product_sets();

REVOKE ALL ON FUNCTION public.get_product_set_admin_catalog() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.save_crafted_product(jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.save_product_set(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_product_set_admin_catalog() TO authenticated;
GRANT EXECUTE ON FUNCTION public.save_crafted_product(jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.save_product_set(jsonb) TO authenticated;
