BEGIN;

CREATE TABLE IF NOT EXISTS public.ready_made_bouquet_wrapping_slots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  bouquet_id uuid NOT NULL REFERENCES public.ready_made_bouquets(id) ON DELETE CASCADE,
  slot_key text NOT NULL CHECK (btrim(slot_key) <> ''),
  label text NOT NULL CHECK (btrim(label) <> ''),
  default_material_id bigint NOT NULL REFERENCES public.wrapping_materials(id) ON DELETE RESTRICT,
  default_color text NOT NULL DEFAULT '',
  quantity integer NOT NULL DEFAULT 1 CHECK (quantity BETWEEN 1 AND 20),
  is_changeable boolean NOT NULL DEFAULT true,
  display_order integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (bouquet_id, slot_key)
);

CREATE TABLE IF NOT EXISTS public.ready_made_bouquet_wrapping_choices (
  slot_id uuid NOT NULL REFERENCES public.ready_made_bouquet_wrapping_slots(id) ON DELETE CASCADE,
  material_id bigint NOT NULL REFERENCES public.wrapping_materials(id) ON DELETE RESTRICT,
  display_order integer NOT NULL DEFAULT 0,
  PRIMARY KEY (slot_id, material_id)
);

CREATE INDEX IF NOT EXISTS ready_made_wrapping_slots_bouquet_order_idx
  ON public.ready_made_bouquet_wrapping_slots (bouquet_id, display_order);
CREATE INDEX IF NOT EXISTS ready_made_wrapping_choices_material_idx
  ON public.ready_made_bouquet_wrapping_choices (material_id);

ALTER TABLE public.ready_made_bouquet_wrapping_slots ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ready_made_bouquet_wrapping_choices ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS ready_made_wrapping_slots_owner_manage ON public.ready_made_bouquet_wrapping_slots;
CREATE POLICY ready_made_wrapping_slots_owner_manage
  ON public.ready_made_bouquet_wrapping_slots
  FOR ALL TO authenticated
  USING ((select auth.uid()) = '3ee2f38f-0070-476f-b8fc-a15d7c20816c'::uuid)
  WITH CHECK ((select auth.uid()) = '3ee2f38f-0070-476f-b8fc-a15d7c20816c'::uuid);

DROP POLICY IF EXISTS ready_made_wrapping_choices_owner_manage ON public.ready_made_bouquet_wrapping_choices;
CREATE POLICY ready_made_wrapping_choices_owner_manage
  ON public.ready_made_bouquet_wrapping_choices
  FOR ALL TO authenticated
  USING ((select auth.uid()) = '3ee2f38f-0070-476f-b8fc-a15d7c20816c'::uuid)
  WITH CHECK ((select auth.uid()) = '3ee2f38f-0070-476f-b8fc-a15d7c20816c'::uuid);

REVOKE ALL ON public.ready_made_bouquet_wrapping_slots,
  public.ready_made_bouquet_wrapping_choices FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.ready_made_bouquet_wrapping_slots,
  public.ready_made_bouquet_wrapping_choices TO authenticated;
GRANT ALL ON public.ready_made_bouquet_wrapping_slots,
  public.ready_made_bouquet_wrapping_choices TO service_role;
-- Recipe and wrapping tables remain private; the read-only RPC below is the only public projection.
CREATE OR REPLACE FUNCTION public.save_ready_made_bouquet_wrapping_options(
  p_bouquet_id uuid,
  p_slots jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog, public'
AS $function$
DECLARE
  v_owner uuid := '3ee2f38f-0070-476f-b8fc-a15d7c20816c'::uuid;
  v_slot jsonb;
  v_slot_id uuid;
  v_slot_key text;
  v_label text;
  v_default_material_id bigint;
  v_default_color text;
  v_quantity integer;
  v_is_changeable boolean;
  v_material_ids bigint[];
  v_material_id bigint;
  v_order integer := 0;
BEGIN
  IF (select auth.uid()) IS DISTINCT FROM v_owner THEN
    RAISE EXCEPTION 'owner_only';
  END IF;

  IF p_bouquet_id IS NULL
     OR jsonb_typeof(p_slots) IS DISTINCT FROM 'array'
     OR jsonb_array_length(p_slots) > 20
     OR NOT EXISTS (SELECT 1 FROM public.ready_made_bouquets WHERE id = p_bouquet_id) THEN
    RAISE EXCEPTION 'invalid_bouquet_wrapping_payload';
  END IF;

  DELETE FROM public.ready_made_bouquet_wrapping_slots
  WHERE bouquet_id = p_bouquet_id;

  FOR v_slot IN SELECT value FROM jsonb_array_elements(p_slots) AS x(value)
  LOOP
    v_slot_key := NULLIF(btrim(v_slot->>'slot_key'), '');
    v_label := NULLIF(btrim(v_slot->>'label'), '');
    v_default_material_id := NULLIF(v_slot->>'default_material_id','')::bigint;
    v_default_color := COALESCE(v_slot->>'default_color','');
    v_quantity := NULLIF(v_slot->>'quantity','')::integer;
    v_is_changeable := COALESCE((v_slot->>'is_changeable')::boolean, false);

    SELECT COALESCE(array_agg(DISTINCT value::bigint), ARRAY[]::bigint[])
    INTO v_material_ids
    FROM jsonb_array_elements_text(COALESCE(v_slot->'material_ids','[]'::jsonb)) AS x(value);

    IF v_slot_key IS NULL OR v_label IS NULL
       OR v_default_material_id IS NULL
       OR v_quantity IS NULL OR v_quantity < 1 OR v_quantity > 20
       OR NOT (v_default_material_id = ANY(v_material_ids))
       OR EXISTS (
         SELECT 1 FROM unnest(v_material_ids) AS ids(id)
         LEFT JOIN public.wrapping_materials wm ON wm.id = ids.id
         WHERE wm.id IS NULL OR wm.is_active IS DISTINCT FROM true
       )
       OR NOT EXISTS (
         SELECT 1 FROM public.wrapping_materials wm
         WHERE wm.id = v_default_material_id AND wm.is_active = true
           AND (COALESCE(cardinality(wm.colors),0) = 0 OR (v_default_color <> '' AND v_default_color = ANY(wm.colors)))
       ) THEN
      RAISE EXCEPTION 'invalid_bouquet_wrapping_slot';
    END IF;

    IF EXISTS (
      SELECT 1
      FROM public.ready_made_bouquet_wrapping_slots s
      WHERE s.bouquet_id = p_bouquet_id AND s.slot_key = v_slot_key
    ) THEN
      RAISE EXCEPTION 'duplicate_bouquet_wrapping_slot';
    END IF;

    INSERT INTO public.ready_made_bouquet_wrapping_slots (
      bouquet_id, slot_key, label, default_material_id, default_color, quantity, is_changeable, display_order
    )
    VALUES (
      p_bouquet_id, v_slot_key, v_label, v_default_material_id, v_default_color, v_quantity, v_is_changeable, v_order
    )
    RETURNING id INTO v_slot_id;

    FOREACH v_material_id IN ARRAY v_material_ids
    LOOP
      INSERT INTO public.ready_made_bouquet_wrapping_choices(slot_id, material_id, display_order)
      VALUES (v_slot_id, v_material_id, array_position(v_material_ids, v_material_id) - 1);
    END LOOP;

    v_order := v_order + 1;
  END LOOP;

  RETURN jsonb_build_object('success', true, 'slot_count', jsonb_array_length(p_slots));
END;
$function$;

REVOKE ALL ON FUNCTION public.save_ready_made_bouquet_wrapping_options(uuid,jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_ready_made_bouquet_wrapping_options(uuid,jsonb) TO authenticated;

CREATE OR REPLACE FUNCTION public.save_ready_made_bouquet_with_wrapping(
  p_bouquet jsonb,
  p_recipe_items jsonb,
  p_production jsonb,
  p_wrapping_slots jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog, public'
AS $function$
DECLARE
  v_saved jsonb;
BEGIN
  IF (select auth.uid()) IS DISTINCT FROM '3ee2f38f-0070-476f-b8fc-a15d7c20816c'::uuid THEN
    RAISE EXCEPTION 'owner_only';
  END IF;

  v_saved := public.save_ready_made_bouquet(p_bouquet, p_recipe_items, p_production);
  PERFORM public.save_ready_made_bouquet_wrapping_options(
    (v_saved->>'bouquet_id')::uuid,
    COALESCE(p_wrapping_slots,'[]'::jsonb)
  );
  RETURN v_saved;
END;
$function$;

REVOKE ALL ON FUNCTION public.save_ready_made_bouquet_with_wrapping(jsonb,jsonb,jsonb,jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_ready_made_bouquet_with_wrapping(jsonb,jsonb,jsonb,jsonb) TO authenticated;

CREATE OR REPLACE FUNCTION public.get_ready_made_bouquet_options(p_bouquet_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
  SELECT jsonb_build_object(
    'id', b.id,
    'slug', b.slug,
    'name', b.name,
    'recipe_version', b.recipe_version,
    'retail_price', b.retail_price,
    'components', COALESCE((
      SELECT jsonb_agg(
        jsonb_build_object(
          'recipe_item_id', ri.id,
          'flower_id', f.id,
          'flower_slug', f.slug,
          'flower_name', COALESCE(NULLIF(f.name_th, ''), f.name_en, f.slug),
          'size', ri.size,
          'default_color', ri.color,
          'available_colors', COALESCE(f.colors, '[]'::jsonb),
          'quantity', ri.quantity,
          'display_order', ri.display_order
        )
        ORDER BY ri.display_order, ri.id
      )
      FROM public.ready_made_bouquet_recipe_items ri
      JOIN public.flowers f ON f.id = ri.flower_id
      WHERE ri.bouquet_id = b.id
        AND f.is_active = true
        AND EXISTS (
          SELECT 1
          FROM jsonb_array_elements(COALESCE(f.sizes, '[]'::jsonb)) AS size_option(value)
          WHERE size_option.value->>'name' = ri.size
        )
    ), '[]'::jsonb),
    'wrapping_slots', COALESCE((
      SELECT jsonb_agg(
        jsonb_build_object(
          'slot_id', s.id,
          'slot_key', s.slot_key,
          'label', s.label,
          'default_material_id', s.default_material_id,
          'default_color', s.default_color,
          'quantity', s.quantity,
          'is_changeable', s.is_changeable,
          'choices', COALESCE((
            SELECT jsonb_agg(
              jsonb_build_object(
                'material_id', wm.id,
                'slug', wm.slug,
                'name', wm.name,
                'price', wm.price,
                'colors', to_jsonb(wm.colors),
                'is_default', wm.id = s.default_material_id
              ) ORDER BY ch.display_order, wm.name
            )
            FROM public.ready_made_bouquet_wrapping_choices ch
            JOIN public.wrapping_materials wm ON wm.id = ch.material_id
            WHERE ch.slot_id = s.id AND wm.is_active = true
          ), '[]'::jsonb)
        ) ORDER BY s.display_order, s.id
      )
      FROM public.ready_made_bouquet_wrapping_slots s
      WHERE s.bouquet_id = b.id
    ), '[]'::jsonb)
  )
  FROM public.ready_made_bouquets b
  WHERE b.id = p_bouquet_id
    AND b.is_active = true
    AND EXISTS (
      SELECT 1
      FROM public.ready_made_bouquet_recipe_items ri
      JOIN public.flowers f ON f.id = ri.flower_id
      WHERE ri.bouquet_id = b.id AND f.is_active = true
    );
$function$;

REVOKE ALL ON FUNCTION public.get_ready_made_bouquet_options(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_ready_made_bouquet_options(uuid) TO anon, authenticated;
COMMENT ON FUNCTION public.get_ready_made_bouquet_options(uuid) IS
  'Public read-only projection of active bouquet choices. Returns no recipe costs, private production settings, or customer data.';

CREATE OR REPLACE FUNCTION public.disable_bouquets_when_recipe_color_unavailable()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog, public'
AS $function$
BEGIN
  IF NEW.colors IS DISTINCT FROM OLD.colors THEN
    UPDATE public.ready_made_bouquets b
    SET is_active = false, updated_at = now()
    WHERE b.is_active = true
      AND EXISTS (
        SELECT 1
        FROM public.ready_made_bouquet_recipe_items ri
        WHERE ri.bouquet_id = b.id
          AND ri.flower_id = NEW.id
          AND ri.color <> ''
          AND NOT EXISTS (
            SELECT 1
            FROM jsonb_array_elements_text(COALESCE(NEW.colors, '[]'::jsonb)) AS available_color(value)
            WHERE available_color.value = ri.color
          )
      );
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS disable_bouquets_when_recipe_color_unavailable ON public.flowers;
CREATE TRIGGER disable_bouquets_when_recipe_color_unavailable
AFTER UPDATE OF colors ON public.flowers
FOR EACH ROW
EXECUTE FUNCTION public.disable_bouquets_when_recipe_color_unavailable();

CREATE OR REPLACE FUNCTION public.disable_bouquets_when_wrapping_unavailable()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog, public'
AS $function$
BEGIN
  IF OLD.is_active IS DISTINCT FROM NEW.is_active AND NEW.is_active = false THEN
    UPDATE public.ready_made_bouquets b
    SET is_active = false, updated_at = now()
    WHERE b.is_active = true
      AND EXISTS (
        SELECT 1
        FROM public.ready_made_bouquet_wrapping_slots s
        WHERE s.bouquet_id = b.id
          AND (
            (s.is_changeable = false AND s.default_material_id = NEW.id)
            OR (
              s.is_changeable = true
              AND NOT EXISTS (
                SELECT 1
                FROM public.ready_made_bouquet_wrapping_choices ch
                JOIN public.wrapping_materials wm ON wm.id = ch.material_id
                WHERE ch.slot_id = s.id AND wm.is_active = true
              )
            )
          )
      );
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS disable_bouquets_when_wrapping_unavailable ON public.wrapping_materials;
CREATE TRIGGER disable_bouquets_when_wrapping_unavailable
AFTER UPDATE OF is_active ON public.wrapping_materials
FOR EACH ROW
EXECUTE FUNCTION public.disable_bouquets_when_wrapping_unavailable();

CREATE OR REPLACE FUNCTION public.disable_bouquets_when_fixed_wrapping_color_unavailable()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog, public'
AS $function$
BEGIN
  IF NEW.colors IS DISTINCT FROM OLD.colors THEN
    UPDATE public.ready_made_bouquets b
    SET is_active = false, updated_at = now()
    WHERE b.is_active = true
      AND EXISTS (
        SELECT 1
        FROM public.ready_made_bouquet_wrapping_slots s
        WHERE s.bouquet_id = b.id
          AND s.is_changeable = false
          AND s.default_material_id = NEW.id
          AND s.default_color <> ''
          AND NOT (s.default_color = ANY(COALESCE(NEW.colors, ARRAY[]::text[])))
      );
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS disable_bouquets_when_fixed_wrapping_color_unavailable ON public.wrapping_materials;
CREATE TRIGGER disable_bouquets_when_fixed_wrapping_color_unavailable
AFTER UPDATE OF colors ON public.wrapping_materials
FOR EACH ROW
EXECUTE FUNCTION public.disable_bouquets_when_fixed_wrapping_color_unavailable();

REVOKE ALL ON FUNCTION public.disable_bouquets_when_recipe_color_unavailable() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.disable_bouquets_when_wrapping_unavailable() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.disable_bouquets_when_fixed_wrapping_color_unavailable() FROM PUBLIC, anon, authenticated;

COMMIT;
