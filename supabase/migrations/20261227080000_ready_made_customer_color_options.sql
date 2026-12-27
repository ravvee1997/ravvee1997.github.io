-- Public, cost-free recipe options for the customer-facing ready-made bouquet picker.
-- Only active bouquets and currently active source flowers are exposed.
-- Private unit_cost and production settings are deliberately omitted.
BEGIN;

CREATE OR REPLACE FUNCTION public.get_ready_made_bouquet_options(p_bouquet_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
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
    ), '[]'::jsonb)
  )
  FROM public.ready_made_bouquets b
  WHERE b.id = p_bouquet_id
    AND b.is_active = true
    AND EXISTS (
      SELECT 1
      FROM public.ready_made_bouquet_recipe_items ri
      JOIN public.flowers f ON f.id = ri.flower_id
      WHERE ri.bouquet_id = b.id
        AND f.is_active = true
    );
$function$;

REVOKE ALL ON FUNCTION public.get_ready_made_bouquet_options(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_ready_made_bouquet_options(uuid) TO anon, authenticated;

COMMIT;
