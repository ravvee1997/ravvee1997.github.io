-- Product Set catalog foundation only.
-- Checkout remains disabled until the paired snapshot, production, QC,
-- cancellation, archive, and customer/admin UI migrations are deployed.

CREATE TABLE IF NOT EXISTS public.crafted_products (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL UNIQUE CHECK (btrim(slug) <> ''),
  name text NOT NULL CHECK (btrim(name) <> ''),
  description text NOT NULL DEFAULT '',
  image_url text,
  retail_price numeric(12,2) NOT NULL CHECK (retail_price >= 0),
  production_standard_minutes integer NOT NULL CHECK (production_standard_minutes > 0),
  production_stages jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(production_stages) = 'array'),
  is_active boolean NOT NULL DEFAULT false,
  display_order integer NOT NULL DEFAULT 0,
  catalog_version integer NOT NULL DEFAULT 1 CHECK (catalog_version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.product_sets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL UNIQUE CHECK (btrim(slug) <> ''),
  name text NOT NULL CHECK (btrim(name) <> ''),
  description text NOT NULL DEFAULT '',
  image_url text,
  skill_fee numeric(12,2) NOT NULL DEFAULT 0 CHECK (skill_fee >= 0),
  retail_price numeric(12,2) NOT NULL DEFAULT 0 CHECK (retail_price >= 0),
  is_active boolean NOT NULL DEFAULT false,
  display_order integer NOT NULL DEFAULT 0,
  component_version integer NOT NULL DEFAULT 1 CHECK (component_version > 0),
  price_updated_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.product_set_components (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  product_set_id uuid NOT NULL REFERENCES public.product_sets(id) ON DELETE CASCADE,
  component_type text NOT NULL CHECK (
    component_type = ANY (ARRAY[
      'flower'::text, 'ready_made_bouquet'::text,
      'crafted_product'::text, 'wrapping_material'::text
    ])
  ),
  flower_id bigint REFERENCES public.flowers(id) ON DELETE RESTRICT,
  ready_made_bouquet_id uuid REFERENCES public.ready_made_bouquets(id) ON DELETE RESTRICT,
  crafted_product_id uuid REFERENCES public.crafted_products(id) ON DELETE RESTRICT,
  wrapping_material_id bigint REFERENCES public.wrapping_materials(id) ON DELETE RESTRICT,
  size text,
  color text,
  quantity integer NOT NULL CHECK (quantity BETWEEN 1 AND 100),
  display_order integer NOT NULL DEFAULT 0,
  component_note text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT product_set_component_source_matches_type CHECK (
    (component_type = 'flower' AND flower_id IS NOT NULL
      AND ready_made_bouquet_id IS NULL AND crafted_product_id IS NULL
      AND wrapping_material_id IS NULL AND NULLIF(btrim(size), '') IS NOT NULL)
    OR
    (component_type = 'ready_made_bouquet' AND flower_id IS NULL
      AND ready_made_bouquet_id IS NOT NULL AND crafted_product_id IS NULL
      AND wrapping_material_id IS NULL AND size IS NULL AND color IS NULL)
    OR
    (component_type = 'crafted_product' AND flower_id IS NULL
      AND ready_made_bouquet_id IS NULL AND crafted_product_id IS NOT NULL
      AND wrapping_material_id IS NULL AND size IS NULL AND color IS NULL)
    OR
    (component_type = 'wrapping_material' AND flower_id IS NULL
      AND ready_made_bouquet_id IS NULL AND crafted_product_id IS NULL
      AND wrapping_material_id IS NOT NULL AND size IS NULL)
  )
);

CREATE TABLE IF NOT EXISTS public.product_set_order_snapshots (
  order_item_id bigint PRIMARY KEY REFERENCES public.order_items(id) ON DELETE CASCADE,
  product_set_id uuid REFERENCES public.product_sets(id) ON DELETE SET NULL,
  component_version integer NOT NULL CHECK (component_version > 0),
  order_quantity integer NOT NULL CHECK (order_quantity BETWEEN 1 AND 100),
  set_unit_price numeric(12,2) NOT NULL CHECK (set_unit_price >= 0),
  set_total numeric(14,2) NOT NULL CHECK (set_total >= 0),
  skill_fee numeric(12,2) NOT NULL CHECK (skill_fee >= 0),
  component_flower_count integer NOT NULL CHECK (component_flower_count BETWEEN 0 AND 10000),
  component_snapshot jsonb NOT NULL CHECK (jsonb_typeof(component_snapshot) = 'array'),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.product_set_workpiece_components (
  product_set_workpiece_id bigint NOT NULL
    REFERENCES public.production_workpieces(id) ON DELETE CASCADE,
  component_workpiece_id bigint NOT NULL
    REFERENCES public.production_workpieces(id) ON DELETE CASCADE,
  component_snapshot jsonb NOT NULL CHECK (jsonb_typeof(component_snapshot) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (product_set_workpiece_id, component_workpiece_id),
  CONSTRAINT product_set_component_workpiece_used_once UNIQUE (component_workpiece_id),
  CONSTRAINT product_set_component_not_parent CHECK (product_set_workpiece_id <> component_workpiece_id)
);

CREATE INDEX IF NOT EXISTS crafted_products_active_order_idx
  ON public.crafted_products (is_active, display_order, name);
CREATE INDEX IF NOT EXISTS product_sets_active_order_idx
  ON public.product_sets (is_active, display_order, name);
CREATE INDEX IF NOT EXISTS product_set_components_set_order_idx
  ON public.product_set_components (product_set_id, display_order);
CREATE INDEX IF NOT EXISTS product_set_components_flower_idx
  ON public.product_set_components (flower_id) WHERE flower_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS product_set_components_bouquet_idx
  ON public.product_set_components (ready_made_bouquet_id) WHERE ready_made_bouquet_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS product_set_components_crafted_idx
  ON public.product_set_components (crafted_product_id) WHERE crafted_product_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS product_set_components_wrapping_idx
  ON public.product_set_components (wrapping_material_id) WHERE wrapping_material_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS product_set_snapshot_set_idx
  ON public.product_set_order_snapshots (product_set_id, created_at DESC);
CREATE INDEX IF NOT EXISTS product_set_workpiece_parent_idx
  ON public.product_set_workpiece_components (product_set_workpiece_id);
CREATE INDEX IF NOT EXISTS product_set_workpiece_child_idx
  ON public.product_set_workpiece_components (component_workpiece_id);

ALTER TABLE public.crafted_products ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.product_sets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.product_set_components ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.product_set_order_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.product_set_workpiece_components ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS crafted_products_public_active_read ON public.crafted_products;
CREATE POLICY crafted_products_public_active_read ON public.crafted_products
  FOR SELECT TO anon, authenticated
  USING (is_active OR (select auth.uid()) = '3ee2f38f-0070-476f-b8fc-a15d7c20816c'::uuid);
DROP POLICY IF EXISTS crafted_products_owner_manage ON public.crafted_products;
CREATE POLICY crafted_products_owner_manage ON public.crafted_products
  FOR ALL TO authenticated
  USING ((select auth.uid()) = '3ee2f38f-0070-476f-b8fc-a15d7c20816c'::uuid)
  WITH CHECK ((select auth.uid()) = '3ee2f38f-0070-476f-b8fc-a15d7c20816c'::uuid);

DROP POLICY IF EXISTS product_sets_public_active_read ON public.product_sets;
CREATE POLICY product_sets_public_active_read ON public.product_sets
  FOR SELECT TO anon, authenticated
  USING (is_active OR (select auth.uid()) = '3ee2f38f-0070-476f-b8fc-a15d7c20816c'::uuid);
DROP POLICY IF EXISTS product_sets_owner_manage ON public.product_sets;
CREATE POLICY product_sets_owner_manage ON public.product_sets
  FOR ALL TO authenticated
  USING ((select auth.uid()) = '3ee2f38f-0070-476f-b8fc-a15d7c20816c'::uuid)
  WITH CHECK ((select auth.uid()) = '3ee2f38f-0070-476f-b8fc-a15d7c20816c'::uuid);

DROP POLICY IF EXISTS product_set_components_owner_manage ON public.product_set_components;
CREATE POLICY product_set_components_owner_manage ON public.product_set_components
  FOR ALL TO authenticated
  USING ((select auth.uid()) = '3ee2f38f-0070-476f-b8fc-a15d7c20816c'::uuid)
  WITH CHECK ((select auth.uid()) = '3ee2f38f-0070-476f-b8fc-a15d7c20816c'::uuid);

DROP POLICY IF EXISTS product_set_snapshots_owner_read ON public.product_set_order_snapshots;
CREATE POLICY product_set_snapshots_owner_read ON public.product_set_order_snapshots
  FOR SELECT TO authenticated
  USING ((select auth.uid()) = '3ee2f38f-0070-476f-b8fc-a15d7c20816c'::uuid);

DROP POLICY IF EXISTS product_set_workpiece_components_owner_read ON public.product_set_workpiece_components;
CREATE POLICY product_set_workpiece_components_owner_read ON public.product_set_workpiece_components
  FOR SELECT TO authenticated
  USING ((select auth.uid()) = '3ee2f38f-0070-476f-b8fc-a15d7c20816c'::uuid);

REVOKE ALL ON public.crafted_products, public.product_sets, public.product_set_components,
  public.product_set_order_snapshots, public.product_set_workpiece_components
  FROM PUBLIC, anon, authenticated;

GRANT SELECT (id, slug, name, description, image_url, retail_price, is_active, display_order)
  ON public.crafted_products TO anon, authenticated;
GRANT SELECT (id, slug, name, description, image_url, skill_fee, retail_price, is_active, display_order)
  ON public.product_sets TO anon, authenticated;
GRANT SELECT ON public.product_set_components, public.product_set_order_snapshots,
  public.product_set_workpiece_components TO authenticated;

GRANT ALL ON public.crafted_products, public.product_sets, public.product_set_components,
  public.product_set_order_snapshots, public.product_set_workpiece_components TO service_role;
