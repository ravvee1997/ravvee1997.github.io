-- Add explicit assembly time to each set and keep all new-order prices in sync
-- with the canonical source catalog. Existing order snapshots remain immutable.
ALTER TABLE public.product_sets
  ADD COLUMN IF NOT EXISTS assembly_standard_minutes integer NOT NULL DEFAULT 1
    CHECK (assembly_standard_minutes > 0),
  ADD COLUMN IF NOT EXISTS assembly_stage_name text NOT NULL DEFAULT 'ประกอบชุดสินค้า'
    CHECK (NULLIF(BTRIM(assembly_stage_name),'') IS NOT NULL);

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
  v_assembly_minutes integer := COALESCE((p_payload->>'assembly_standard_minutes')::integer, 1);
  v_assembly_stage text := btrim(COALESCE(p_payload->>'assembly_stage_name','ประกอบชุดสินค้า'));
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
  v_component_production_ready boolean := true;
  v_production_ready boolean := true;
BEGIN
  IF auth.uid() IS DISTINCT FROM '3ee2f38f-0070-476f-b8fc-a15d7c20816c'::uuid THEN
    RAISE EXCEPTION 'owner access required' USING ERRCODE = '42501';
  END IF;
  IF v_slug !~ '^[a-z0-9]+(-[a-z0-9]+)*$' OR v_name = '' OR v_skill < 0 OR v_assembly_minutes < 1 OR v_assembly_stage = '' THEN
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
      SELECT
        EXISTS (SELECT 1 FROM public.production_settings ps
          WHERE ps.product_slug=(SELECT slug FROM public.flowers WHERE id=c.flower_id)
            AND ps.size=c.size AND ps.is_active=true AND ps.standard_minutes>0)
        AND EXISTS (
          SELECT 1 FROM public.production_stage_templates st
          WHERE st.product_slug=(SELECT slug FROM public.flowers WHERE id=c.flower_id)
            AND st.size=c.size AND st.is_active=true
          GROUP BY st.product_slug,st.size HAVING SUM(st.allocation_percent)=100
        )
      INTO v_component_production_ready;
    ELSIF c.component_type = 'ready_made_bouquet' THEN
      SELECT b.is_active,b.retail_price INTO v_source_active,v_price
      FROM public.ready_made_bouquets b WHERE b.id=c.ready_made_bouquet_id;
      IF NOT FOUND THEN RAISE EXCEPTION 'ready-made bouquet not found'; END IF;
      SELECT
        EXISTS (SELECT 1 FROM public.ready_made_bouquet_production_settings ps
          WHERE ps.bouquet_id=c.ready_made_bouquet_id
            AND ps.assembly_standard_minutes>0
            AND NULLIF(BTRIM(ps.assembly_stage_name),'') IS NOT NULL)
        AND EXISTS (SELECT 1 FROM public.ready_made_bouquet_recipe_items ri
          WHERE ri.bouquet_id=c.ready_made_bouquet_id)
        AND NOT EXISTS (
          SELECT 1
          FROM public.ready_made_bouquet_recipe_items ri
          JOIN public.flowers f ON f.id=ri.flower_id
          WHERE ri.bouquet_id=c.ready_made_bouquet_id
            AND (
              f.is_active IS NOT TRUE
              OR NOT EXISTS (SELECT 1 FROM public.production_settings ps
                WHERE ps.product_slug=f.slug AND ps.size=ri.size AND ps.is_active=true AND ps.standard_minutes>0)
              OR NOT EXISTS (SELECT 1 FROM public.production_stage_templates st
                WHERE st.product_slug=f.slug AND st.size=ri.size AND st.is_active=true
                GROUP BY st.product_slug,st.size HAVING SUM(st.allocation_percent)=100)
            )
        )
      INTO v_component_production_ready;
    ELSIF c.component_type = 'crafted_product' THEN
      SELECT cp.is_active,cp.retail_price INTO v_source_active,v_price
      FROM public.crafted_products cp WHERE cp.id=c.crafted_product_id;
      IF NOT FOUND THEN RAISE EXCEPTION 'crafted product not found'; END IF;
      SELECT jsonb_array_length(cp.production_stages)>0
        AND (SELECT COALESCE(SUM((stage->>'allocation_percent')::numeric),0)
             FROM jsonb_array_elements(cp.production_stages) AS x(stage))=100
      INTO v_component_production_ready
      FROM public.crafted_products cp WHERE cp.id=c.crafted_product_id;
    ELSIF c.component_type = 'wrapping_material' THEN
      SELECT w.is_active,w.price,
        (c.color IS NULL OR c.color = ANY(COALESCE(w.colors,ARRAY[]::text[])))
      INTO v_source_active,v_price,v_color_ok
      FROM public.wrapping_materials w WHERE w.id=c.wrapping_material_id;
      IF NOT FOUND OR NOT v_color_ok THEN
        RAISE EXCEPTION 'wrapping material or color is not in the canonical catalog';
      END IF;
      v_component_production_ready := true;
    ELSE
      RAISE EXCEPTION 'unsupported component type';
    END IF;

    IF v_price IS NULL OR v_price < 0 THEN
      RAISE EXCEPTION 'component has no valid retail price';
    END IF;
    IF NOT v_source_active THEN v_active := false; END IF;
    IF NOT v_component_production_ready THEN v_production_ready := false; END IF;
    v_total := v_total + (v_price * c.quantity);
    v_count := v_count + c.quantity;
    IF c.component_type IN ('flower','ready_made_bouquet','crafted_product') THEN
      v_production_component_count := v_production_component_count + c.quantity;
    END IF;
  END LOOP;

  IF v_requested_active AND NOT v_active THEN
    RAISE EXCEPTION 'cannot activate a set while one or more source components are inactive';
  END IF;
  IF v_requested_active AND NOT v_production_ready THEN
    RAISE EXCEPTION 'cannot activate a set until every production component has valid production settings';
  END IF;
  IF v_count > 100 THEN RAISE EXCEPTION 'total set component quantity exceeds 100'; END IF;
  IF v_production_component_count < 1 THEN
    RAISE EXCEPTION 'a set must contain at least one producible component';
  END IF;

  IF NULLIF(p_payload->>'id','') IS NULL THEN
    INSERT INTO public.product_sets
      (slug,name,description,image_url,skill_fee,retail_price,is_active,display_order,assembly_standard_minutes,assembly_stage_name)
    VALUES
      (v_slug,v_name,COALESCE(p_payload->>'description',''),
       NULLIF(p_payload->>'image_url',''),v_skill,v_total+v_skill,
       v_active,COALESCE((p_payload->>'display_order')::integer,0),v_assembly_minutes,v_assembly_stage)
    RETURNING id INTO v_id;
  ELSE
    v_id := (p_payload->>'id')::uuid;
    UPDATE public.product_sets SET
      slug=v_slug,name=v_name,description=COALESCE(p_payload->>'description',''),
      image_url=NULLIF(p_payload->>'image_url',''),skill_fee=v_skill,
      retail_price=v_total+v_skill,is_active=v_active,
      assembly_standard_minutes=v_assembly_minutes,assembly_stage_name=v_assembly_stage,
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

 OR v_name = '' OR v_skill < 0 OR v_assembly_minutes < 1 OR v_assembly_stage = '' THEN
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


-- Recalculate current set prices and preserve manual availability decisions.
-- Any invalidated source option disables only the dependent sets. Reactivation
-- never reopens them automatically.
CREATE OR REPLACE FUNCTION public.refresh_dependent_product_sets()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_column text;
  v_invalid text;
BEGIN
  CASE TG_TABLE_NAME
    WHEN 'flowers' THEN
      v_column := 'flower_id';
      v_invalid := $invalid$
        NOT EXISTS (
          SELECT 1 FROM public.flowers f
          WHERE f.id=c.flower_id AND f.is_active=true
            AND EXISTS (SELECT 1 FROM jsonb_array_elements(f.sizes) AS sz(value) WHERE sz.value->>'name'=c.size)
            AND (c.color IS NULL OR f.colors ? c.color)
        )$invalid$;
    WHEN 'ready_made_bouquets' THEN
      v_column := 'ready_made_bouquet_id';
      v_invalid := $invalid$
        NOT EXISTS (SELECT 1 FROM public.ready_made_bouquets b
          WHERE b.id=c.ready_made_bouquet_id AND b.is_active=true)$invalid$;
    WHEN 'crafted_products' THEN
      v_column := 'crafted_product_id';
      v_invalid := $invalid$
        NOT EXISTS (SELECT 1 FROM public.crafted_products cp
          WHERE cp.id=c.crafted_product_id AND cp.is_active=true
            AND jsonb_array_length(cp.production_stages)>0
            AND (SELECT COALESCE(SUM((stage->>'allocation_percent')::numeric),0)
                 FROM jsonb_array_elements(cp.production_stages) AS x(stage))=100)$invalid$;
    WHEN 'wrapping_materials' THEN
      v_column := 'wrapping_material_id';
      v_invalid := $invalid$
        NOT EXISTS (SELECT 1 FROM public.wrapping_materials w
          WHERE w.id=c.wrapping_material_id AND w.is_active=true
            AND (c.color IS NULL OR c.color=ANY(COALESCE(w.colors,ARRAY[]::text[]))))$invalid$;
    ELSE
      RETURN NEW;
  END CASE;

  EXECUTE format($sql$
    UPDATE public.product_sets s
    SET retail_price = s.skill_fee + COALESCE((
      SELECT SUM(c.quantity * CASE c.component_type
        WHEN 'flower' THEN COALESCE((
          SELECT (sz.value->>'price')::numeric
          FROM public.flowers f
          CROSS JOIN LATERAL jsonb_array_elements(f.sizes) AS sz(value)
          WHERE f.id=c.flower_id AND sz.value->>'name'=c.size LIMIT 1
        ),0)
        WHEN 'ready_made_bouquet' THEN COALESCE((SELECT b.retail_price FROM public.ready_made_bouquets b WHERE b.id=c.ready_made_bouquet_id),0)
        WHEN 'crafted_product' THEN COALESCE((SELECT cp.retail_price FROM public.crafted_products cp WHERE cp.id=c.crafted_product_id),0)
        WHEN 'wrapping_material' THEN COALESCE((SELECT w.price FROM public.wrapping_materials w WHERE w.id=c.wrapping_material_id),0)
        ELSE 0 END)
      FROM public.product_set_components c WHERE c.product_set_id=s.id
    ),0),
    is_active = s.is_active AND NOT EXISTS (
      SELECT 1 FROM public.product_set_components c
      WHERE c.product_set_id=s.id AND c.%I=$1 AND (%s)
    ),
    component_version=s.component_version+1,
    price_updated_at=now(),updated_at=now()
    WHERE EXISTS (
      SELECT 1 FROM public.product_set_components c
      WHERE c.product_set_id=s.id AND c.%I=$1
    )
  $sql$,v_column,v_invalid,v_column) USING NEW.id;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS flowers_deactivate_product_sets ON public.flowers;
DROP TRIGGER IF EXISTS bouquets_deactivate_product_sets ON public.ready_made_bouquets;
DROP TRIGGER IF EXISTS crafted_deactivate_product_sets ON public.crafted_products;
DROP TRIGGER IF EXISTS wrapping_deactivate_product_sets ON public.wrapping_materials;

DROP TRIGGER IF EXISTS flowers_refresh_product_sets ON public.flowers;
CREATE TRIGGER flowers_refresh_product_sets
AFTER UPDATE OF is_active, colors, sizes ON public.flowers
FOR EACH ROW EXECUTE FUNCTION public.refresh_dependent_product_sets();

DROP TRIGGER IF EXISTS bouquets_refresh_product_sets ON public.ready_made_bouquets;
CREATE TRIGGER bouquets_refresh_product_sets
AFTER UPDATE OF is_active, retail_price, recipe_version ON public.ready_made_bouquets
FOR EACH ROW EXECUTE FUNCTION public.refresh_dependent_product_sets();

DROP TRIGGER IF EXISTS crafted_refresh_product_sets ON public.crafted_products;
CREATE TRIGGER crafted_refresh_product_sets
AFTER UPDATE OF is_active, retail_price, production_standard_minutes, production_stages ON public.crafted_products
FOR EACH ROW EXECUTE FUNCTION public.refresh_dependent_product_sets();

DROP TRIGGER IF EXISTS wrapping_refresh_product_sets ON public.wrapping_materials;
CREATE TRIGGER wrapping_refresh_product_sets
AFTER UPDATE OF is_active, price, colors ON public.wrapping_materials
FOR EACH ROW EXECUTE FUNCTION public.refresh_dependent_product_sets();

REVOKE ALL ON FUNCTION public.refresh_dependent_product_sets() FROM PUBLIC, anon, authenticated, service_role;

