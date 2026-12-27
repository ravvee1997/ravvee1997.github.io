BEGIN;

-- The public recipe picker only needs these columns. Keep internal unit_cost
-- available to the owner through a separately protected RPC.
REVOKE SELECT ON public.ready_made_bouquet_recipe_items FROM anon, authenticated;
GRANT SELECT (id,bouquet_id,flower_id,size,color,quantity,display_order)
  ON public.ready_made_bouquet_recipe_items TO anon, authenticated;
GRANT INSERT, UPDATE, DELETE ON public.ready_made_bouquet_recipe_items TO authenticated;

DROP POLICY IF EXISTS ready_made_recipe_owner_manage ON public.ready_made_bouquet_recipe_items;
DROP POLICY IF EXISTS ready_made_recipe_public_active_read ON public.ready_made_bouquet_recipe_items;
CREATE POLICY ready_made_recipe_authenticated_read
  ON public.ready_made_bouquet_recipe_items
  FOR SELECT TO authenticated
  USING (
    (select auth.uid()) = '3ee2f38f-0070-476f-b8fc-a15d7c20816c'::uuid
    OR EXISTS (
      SELECT 1 FROM public.ready_made_bouquets b
      WHERE b.id = bouquet_id AND b.is_active = true
    )
  );
CREATE POLICY ready_made_recipe_anon_active_read
  ON public.ready_made_bouquet_recipe_items
  FOR SELECT TO anon
  USING (EXISTS (
    SELECT 1 FROM public.ready_made_bouquets b
    WHERE b.id = bouquet_id AND b.is_active = true
  ));
CREATE POLICY ready_made_recipe_owner_insert
  ON public.ready_made_bouquet_recipe_items
  FOR INSERT TO authenticated
  WITH CHECK ((select auth.uid()) = '3ee2f38f-0070-476f-b8fc-a15d7c20816c'::uuid);
CREATE POLICY ready_made_recipe_owner_update
  ON public.ready_made_bouquet_recipe_items
  FOR UPDATE TO authenticated
  USING ((select auth.uid()) = '3ee2f38f-0070-476f-b8fc-a15d7c20816c'::uuid)
  WITH CHECK ((select auth.uid()) = '3ee2f38f-0070-476f-b8fc-a15d7c20816c'::uuid);
CREATE POLICY ready_made_recipe_owner_delete
  ON public.ready_made_bouquet_recipe_items
  FOR DELETE TO authenticated
  USING ((select auth.uid()) = '3ee2f38f-0070-476f-b8fc-a15d7c20816c'::uuid);

-- Wrapping option rows are public catalog configuration, but mutations remain owner-only.
REVOKE ALL ON public.ready_made_bouquet_wrapping_slots,
  public.ready_made_bouquet_wrapping_choices FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.ready_made_bouquet_wrapping_slots,
  public.ready_made_bouquet_wrapping_choices TO anon, authenticated;
GRANT INSERT, UPDATE, DELETE ON public.ready_made_bouquet_wrapping_slots,
  public.ready_made_bouquet_wrapping_choices TO authenticated;
GRANT ALL ON public.ready_made_bouquet_wrapping_slots,
  public.ready_made_bouquet_wrapping_choices TO service_role;

DROP POLICY IF EXISTS ready_made_wrapping_slots_owner_manage ON public.ready_made_bouquet_wrapping_slots;
DROP POLICY IF EXISTS ready_made_wrapping_choices_owner_manage ON public.ready_made_bouquet_wrapping_choices;
DROP POLICY IF EXISTS ready_made_wrapping_slots_public_active_read ON public.ready_made_bouquet_wrapping_slots;
DROP POLICY IF EXISTS ready_made_wrapping_choices_public_active_read ON public.ready_made_bouquet_wrapping_choices;

CREATE POLICY ready_made_wrapping_slots_authenticated_read
  ON public.ready_made_bouquet_wrapping_slots
  FOR SELECT TO authenticated
  USING (
    (select auth.uid()) = '3ee2f38f-0070-476f-b8fc-a15d7c20816c'::uuid
    OR EXISTS (
      SELECT 1 FROM public.ready_made_bouquets b
      WHERE b.id = bouquet_id AND b.is_active = true
    )
  );
CREATE POLICY ready_made_wrapping_slots_anon_active_read
  ON public.ready_made_bouquet_wrapping_slots
  FOR SELECT TO anon
  USING (EXISTS (
    SELECT 1 FROM public.ready_made_bouquets b
    WHERE b.id = bouquet_id AND b.is_active = true
  ));
CREATE POLICY ready_made_wrapping_slots_owner_insert
  ON public.ready_made_bouquet_wrapping_slots
  FOR INSERT TO authenticated
  WITH CHECK ((select auth.uid()) = '3ee2f38f-0070-476f-b8fc-a15d7c20816c'::uuid);
CREATE POLICY ready_made_wrapping_slots_owner_update
  ON public.ready_made_bouquet_wrapping_slots
  FOR UPDATE TO authenticated
  USING ((select auth.uid()) = '3ee2f38f-0070-476f-b8fc-a15d7c20816c'::uuid)
  WITH CHECK ((select auth.uid()) = '3ee2f38f-0070-476f-b8fc-a15d7c20816c'::uuid);
CREATE POLICY ready_made_wrapping_slots_owner_delete
  ON public.ready_made_bouquet_wrapping_slots
  FOR DELETE TO authenticated
  USING ((select auth.uid()) = '3ee2f38f-0070-476f-b8fc-a15d7c20816c'::uuid);

CREATE POLICY ready_made_wrapping_choices_authenticated_read
  ON public.ready_made_bouquet_wrapping_choices
  FOR SELECT TO authenticated
  USING (
    (select auth.uid()) = '3ee2f38f-0070-476f-b8fc-a15d7c20816c'::uuid
    OR EXISTS (
      SELECT 1
      FROM public.ready_made_bouquet_wrapping_slots s
      JOIN public.ready_made_bouquets b ON b.id = s.bouquet_id
      WHERE s.id = slot_id AND b.is_active = true
    )
  );
CREATE POLICY ready_made_wrapping_choices_anon_active_read
  ON public.ready_made_bouquet_wrapping_choices
  FOR SELECT TO anon
  USING (EXISTS (
    SELECT 1
    FROM public.ready_made_bouquet_wrapping_slots s
    JOIN public.ready_made_bouquets b ON b.id = s.bouquet_id
    WHERE s.id = slot_id AND b.is_active = true
  ));
CREATE POLICY ready_made_wrapping_choices_owner_insert
  ON public.ready_made_bouquet_wrapping_choices
  FOR INSERT TO authenticated
  WITH CHECK ((select auth.uid()) = '3ee2f38f-0070-476f-b8fc-a15d7c20816c'::uuid);
CREATE POLICY ready_made_wrapping_choices_owner_update
  ON public.ready_made_bouquet_wrapping_choices
  FOR UPDATE TO authenticated
  USING ((select auth.uid()) = '3ee2f38f-0070-476f-b8fc-a15d7c20816c'::uuid)
  WITH CHECK ((select auth.uid()) = '3ee2f38f-0070-476f-b8fc-a15d7c20816c'::uuid);
CREATE POLICY ready_made_wrapping_choices_owner_delete
  ON public.ready_made_bouquet_wrapping_choices
  FOR DELETE TO authenticated
  USING ((select auth.uid()) = '3ee2f38f-0070-476f-b8fc-a15d7c20816c'::uuid);

CREATE OR REPLACE FUNCTION public.get_ready_made_bouquet_options(p_bouquet_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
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

CREATE OR REPLACE FUNCTION public.get_ready_made_bouquet_admin_costs()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
BEGIN
  IF (select auth.uid()) IS DISTINCT FROM '3ee2f38f-0070-476f-b8fc-a15d7c20816c'::uuid THEN
    RAISE EXCEPTION 'owner_only';
  END IF;

  RETURN COALESCE((
    SELECT jsonb_agg(
      jsonb_build_object(
        'recipe_item_id', ri.id,
        'bouquet_id', ri.bouquet_id,
        'unit_cost', ri.unit_cost
      )
      ORDER BY ri.bouquet_id, ri.display_order, ri.id
    )
    FROM public.ready_made_bouquet_recipe_items ri
  ), '[]'::jsonb);
END;
$function$;

REVOKE ALL ON FUNCTION public.get_ready_made_bouquet_admin_costs() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_ready_made_bouquet_admin_costs() TO authenticated;

-- This is a trigger-only function; it must not be callable through the public RPC API.
REVOKE ALL ON FUNCTION public.sync_ready_made_bouquet_prices_from_flower() FROM PUBLIC, anon, authenticated;

COMMIT;
