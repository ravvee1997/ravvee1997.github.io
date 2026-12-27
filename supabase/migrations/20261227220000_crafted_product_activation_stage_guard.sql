-- An active standalone crafted product must be production-ready.
-- Inactive drafts may be saved before their production stages are configured.
DO $$
DECLARE
  v_definition text;
  v_old text := $old$
  IF v_price < 0 OR v_minutes < 1 OR jsonb_typeof(v_stages) <> 'array' THEN
    RAISE EXCEPTION 'invalid price, production time, or stages';
  END IF;
$old$;
  v_new text := $new$
  IF v_price < 0 OR v_minutes < 1 OR jsonb_typeof(v_stages) <> 'array' THEN
    RAISE EXCEPTION 'invalid price, production time, or stages';
  END IF;
  IF COALESCE((p_payload->>'is_active')::boolean,false)
     AND jsonb_array_length(v_stages)=0 THEN
    RAISE EXCEPTION 'active crafted product requires at least one production stage';
  END IF;
$new$;
BEGIN
  SELECT pg_get_functiondef('public.save_crafted_product(jsonb)'::regprocedure)
  INTO v_definition;
  IF position(v_old IN v_definition)=0 THEN
    RAISE EXCEPTION 'crafted_product_activation_guard_patch_target_not_found';
  END IF;
  v_definition:=replace(v_definition,v_old,v_new);
  EXECUTE v_definition;
END;
$$;
