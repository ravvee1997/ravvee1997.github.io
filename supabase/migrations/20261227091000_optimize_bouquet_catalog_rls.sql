BEGIN;

CREATE INDEX IF NOT EXISTS idx_ready_made_bouquet_recipe_items_flower_id
  ON public.ready_made_bouquet_recipe_items (flower_id);
CREATE INDEX IF NOT EXISTS idx_ready_made_bouquet_wrapping_slots_default_material_id
  ON public.ready_made_bouquet_wrapping_slots (default_material_id);

DROP POLICY IF EXISTS ready_made_bouquets_owner_manage ON public.ready_made_bouquets;
DROP POLICY IF EXISTS ready_made_bouquets_public_active_read ON public.ready_made_bouquets;

CREATE POLICY ready_made_bouquets_authenticated_read
  ON public.ready_made_bouquets
  FOR SELECT TO authenticated
  USING (
    is_active = true
    OR (select auth.uid()) = '3ee2f38f-0070-476f-b8fc-a15d7c20816c'::uuid
  );

CREATE POLICY ready_made_bouquets_anon_active_read
  ON public.ready_made_bouquets
  FOR SELECT TO anon
  USING (is_active = true);

CREATE POLICY ready_made_bouquets_owner_insert
  ON public.ready_made_bouquets
  FOR INSERT TO authenticated
  WITH CHECK ((select auth.uid()) = '3ee2f38f-0070-476f-b8fc-a15d7c20816c'::uuid);

CREATE POLICY ready_made_bouquets_owner_update
  ON public.ready_made_bouquets
  FOR UPDATE TO authenticated
  USING ((select auth.uid()) = '3ee2f38f-0070-476f-b8fc-a15d7c20816c'::uuid)
  WITH CHECK ((select auth.uid()) = '3ee2f38f-0070-476f-b8fc-a15d7c20816c'::uuid);

CREATE POLICY ready_made_bouquets_owner_delete
  ON public.ready_made_bouquets
  FOR DELETE TO authenticated
  USING ((select auth.uid()) = '3ee2f38f-0070-476f-b8fc-a15d7c20816c'::uuid);

COMMIT;
