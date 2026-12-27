-- Allow finished standalone crafted products and completed Product Sets
-- into finished goods stock. Component workpieces remain explicitly ineligible.
ALTER TABLE public.finished_goods_stock
  DROP CONSTRAINT IF EXISTS finished_goods_stock_source_kind_check;

ALTER TABLE public.finished_goods_stock
  ADD CONSTRAINT finished_goods_stock_source_kind_check CHECK (
    source_kind = ANY (ARRAY[
      'production'::text,
      'off_system'::text,
      'ready_made_bouquet'::text,
      'crafted_product'::text,
      'product_set'::text
    ])
  );
