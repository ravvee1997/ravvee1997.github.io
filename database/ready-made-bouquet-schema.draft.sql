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
  retail_price numeric(12,2) NOT NULL CHECK (retail_price >= 0),
  recipe_cost numeric(12,2) NOT NULL CHECK (recipe_cost >= 0),
  component_flower_count integer NOT NULL CHECK (component_flower_count > 0),
  recipe_snapshot jsonb NOT NULL CHECK (jsonb_typeof(recipe_snapshot) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Links every parent bouquet unit to its actual per-unit component workpieces.
CREATE TABLE IF NOT EXISTS public.ready_made_bouquet_workpiece_components (
  bouquet_workpiece_id bigint NOT NULL
    REFERENCES public.production_workpieces(id) ON DELETE CASCADE,
  component_workpiece_id bigint NOT NULL
    REFERENCES public.production_workpieces(id) ON DELETE RESTRICT,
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

COMMIT;
