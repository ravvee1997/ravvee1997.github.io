-- Trigger functions are invoked by PostgreSQL triggers, not through PostgREST.
-- Do not expose the SECURITY DEFINER trigger function as a callable RPC.
REVOKE ALL ON FUNCTION public.deactivate_dependent_product_sets() FROM PUBLIC, anon, authenticated;
