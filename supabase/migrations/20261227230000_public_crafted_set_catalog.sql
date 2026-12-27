-- Public storefront catalog. Only customer-safe display fields are returned;
-- production stages, standard minutes, unit costs, and internal assembly settings
-- remain private behind service-role checkout/production functions.
CREATE OR REPLACE FUNCTION public.get_public_product_catalog()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
WITH active_crafted AS (
  SELECT cp.id,cp.slug,cp.name,cp.description,cp.image_url,
         cp.retail_price,cp.catalog_version,cp.display_order
  FROM public.crafted_products cp
  WHERE cp.is_active
    AND cp.production_standard_minutes > 0
    AND CASE
      WHEN jsonb_typeof(cp.production_stages)='array'
      THEN jsonb_array_length(cp.production_stages)>0
      ELSE false
    END
),
active_sets AS (
  SELECT
    ps.id,ps.slug,ps.name,ps.description,ps.image_url,
    ps.skill_fee,ps.retail_price,ps.component_version,ps.display_order,
    COALESCE((
      SELECT SUM(
        CASE c.component_type
          WHEN 'flower' THEN c.quantity
          WHEN 'ready_made_bouquet' THEN c.quantity*COALESCE(b.shipping_flower_count,0)
          ELSE 0
        END
      )
      FROM public.product_set_components c
      LEFT JOIN public.ready_made_bouquets b ON b.id=c.ready_made_bouquet_id
      WHERE c.product_set_id=ps.id
    ),0)::integer AS component_flower_count,
    COALESCE((
      SELECT jsonb_agg(
        jsonb_build_object(
          'component_type',c.component_type,
          'product_name',CASE c.component_type
            WHEN 'flower' THEN f.name_th
            WHEN 'ready_made_bouquet' THEN b.name
            WHEN 'crafted_product' THEN cp.name
            WHEN 'wrapping_material' THEN w.name
          END,
          'product_slug',CASE c.component_type
            WHEN 'flower' THEN f.slug
            WHEN 'ready_made_bouquet' THEN b.slug
            WHEN 'crafted_product' THEN cp.slug
            WHEN 'wrapping_material' THEN w.slug
          END,
          'image_url',CASE c.component_type
            WHEN 'ready_made_bouquet' THEN b.image_url
            WHEN 'crafted_product' THEN cp.image_url
            WHEN 'wrapping_material' THEN w.image_url
            ELSE NULL
          END,
          'size',c.size,
          'color',c.color,
          'quantity',c.quantity,
          'display_order',c.display_order
        )
        ORDER BY c.display_order,c.id
      )
      FROM public.product_set_components c
      LEFT JOIN public.flowers f ON f.id=c.flower_id
      LEFT JOIN public.ready_made_bouquets b ON b.id=c.ready_made_bouquet_id
      LEFT JOIN active_crafted cp ON cp.id=c.crafted_product_id
      LEFT JOIN public.wrapping_materials w ON w.id=c.wrapping_material_id
      WHERE c.product_set_id=ps.id
    ),'[]'::jsonb) AS components
  FROM public.product_sets ps
  WHERE ps.is_active
    AND ps.assembly_standard_minutes>0
    AND NULLIF(BTRIM(ps.assembly_stage_name),'') IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM public.product_set_components c
      WHERE c.product_set_id=ps.id
    )
    AND NOT EXISTS (
      SELECT 1
      FROM public.product_set_components c
      LEFT JOIN public.flowers f ON f.id=c.flower_id
      LEFT JOIN public.ready_made_bouquets b ON b.id=c.ready_made_bouquet_id
      LEFT JOIN active_crafted cp ON cp.id=c.crafted_product_id
      LEFT JOIN public.wrapping_materials w ON w.id=c.wrapping_material_id
      WHERE c.product_set_id=ps.id
        AND CASE c.component_type
          WHEN 'flower' THEN NOT (
            f.id IS NOT NULL AND f.is_active
            AND (c.color IS NULL OR f.colors ? c.color)
            AND EXISTS (
              SELECT 1 FROM jsonb_array_elements(f.sizes) AS size_row(value)
              WHERE size_row.value->>'name'=c.size
                AND NULLIF(size_row.value->>'price','') IS NOT NULL
            )
            AND EXISTS (
              SELECT 1 FROM public.production_settings setting
              WHERE setting.product_slug=f.slug AND setting.size=c.size
                AND setting.is_active=true AND setting.standard_minutes>0
            )
            AND EXISTS (
              SELECT 1 FROM public.production_stage_templates stage
              WHERE stage.product_slug=f.slug AND stage.size=c.size AND stage.is_active=true
              GROUP BY stage.product_slug,stage.size
              HAVING SUM(stage.allocation_percent)=100
            )
          )
          WHEN 'ready_made_bouquet' THEN NOT (
            b.id IS NOT NULL AND b.is_active
            AND EXISTS (
              SELECT 1 FROM public.ready_made_bouquet_production_settings setting
              WHERE setting.bouquet_id=b.id AND setting.assembly_standard_minutes>0
                AND NULLIF(BTRIM(setting.assembly_stage_name),'') IS NOT NULL
            )
            AND EXISTS (
              SELECT 1 FROM public.ready_made_bouquet_recipe_items recipe
              WHERE recipe.bouquet_id=b.id
            )
            AND NOT EXISTS (
              SELECT 1
              FROM public.ready_made_bouquet_recipe_items recipe
              JOIN public.flowers source_flower ON source_flower.id=recipe.flower_id
              WHERE recipe.bouquet_id=b.id
                AND (
                  source_flower.is_active IS NOT TRUE
                  OR NOT EXISTS (
                    SELECT 1 FROM public.production_settings setting
                    WHERE setting.product_slug=source_flower.slug AND setting.size=recipe.size
                      AND setting.is_active=true AND setting.standard_minutes>0
                  )
                  OR NOT EXISTS (
                    SELECT 1 FROM public.production_stage_templates stage
                    WHERE stage.product_slug=source_flower.slug AND stage.size=recipe.size
                      AND stage.is_active=true
                    GROUP BY stage.product_slug,stage.size
                    HAVING SUM(stage.allocation_percent)=100
                  )
                )
            )
          )
          WHEN 'crafted_product' THEN cp.id IS NULL
          WHEN 'wrapping_material' THEN NOT (
            w.id IS NOT NULL AND w.is_active
            AND (c.color IS NULL OR cardinality(w.colors)=0 OR c.color=ANY(w.colors))
          )
          ELSE true
        END
    )
)
SELECT jsonb_build_object(
  'crafted_products',
  COALESCE((
    SELECT jsonb_agg(jsonb_build_object(
      'id',cp.id,'slug',cp.slug,'name',cp.name,'description',cp.description,
      'image_url',cp.image_url,'retail_price',cp.retail_price,
      'catalog_version',cp.catalog_version
    ) ORDER BY cp.display_order,cp.name)
    FROM active_crafted cp
  ),'[]'::jsonb),
  'product_sets',
  COALESCE((
    SELECT jsonb_agg(jsonb_build_object(
      'id',ps.id,'slug',ps.slug,'name',ps.name,'description',ps.description,
      'image_url',ps.image_url,'skill_fee',ps.skill_fee,
      'retail_price',ps.retail_price,'component_version',ps.component_version,
      'component_flower_count',ps.component_flower_count,'components',ps.components
    ) ORDER BY ps.display_order,ps.name)
    FROM active_sets ps
  ),'[]'::jsonb)
);
$function$;

REVOKE ALL ON FUNCTION public.get_public_product_catalog() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_public_product_catalog() TO anon,authenticated;
COMMENT ON FUNCTION public.get_public_product_catalog() IS
'Returns only active storefront-safe crafted products and Product Sets; never returns production stages, standard minutes, unit costs, or internal assembly settings.';
