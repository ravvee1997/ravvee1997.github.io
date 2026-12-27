-- Remove redundant owner ALL policies. The public-active-read policies already
-- include owner visibility, while table DML remains revoked from anon/authenticated.
-- Future owner writes must go through explicitly owner-checked RPCs.
DROP POLICY IF EXISTS crafted_products_owner_manage ON public.crafted_products;
DROP POLICY IF EXISTS product_sets_owner_manage ON public.product_sets;

-- Keep the single SELECT policy on each public catalog:
-- active rows for anon/authenticated, all rows for the verified owner.
