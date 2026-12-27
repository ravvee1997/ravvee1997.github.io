
CREATE SCHEMA IF NOT EXISTS private;
REVOKE ALL ON SCHEMA private FROM PUBLIC,anon;
GRANT USAGE ON SCHEMA private TO authenticated;

CREATE TABLE public.production_rework_cases (
  id bigserial PRIMARY KEY,
  workpiece_id bigint NOT NULL REFERENCES public.production_workpieces(id) ON DELETE RESTRICT,
  production_task_id bigint NOT NULL REFERENCES public.production_tasks(id) ON DELETE RESTRICT,
  source_qc_check_id bigint NOT NULL REFERENCES public.production_workpiece_quality_checks(id) ON DELETE RESTRICT,
  reason text NOT NULL CHECK (length(btrim(reason)) > 0),
  status text NOT NULL DEFAULT 'planned'
    CHECK (status IN ('planned','in_progress','awaiting_recheck','closed','failed_recheck','canceled')),
  estimated_minutes integer NOT NULL CHECK (estimated_minutes > 0),
  actual_minutes integer NOT NULL DEFAULT 0 CHECK (actual_minutes >= 0),
  plan_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by uuid NOT NULL,
  approved_by uuid NOT NULL,
  approved_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz
);
CREATE UNIQUE INDEX production_rework_one_open_case_per_workpiece
ON public.production_rework_cases(workpiece_id)
WHERE status IN ('planned','in_progress','awaiting_recheck');
CREATE INDEX production_rework_cases_workpiece_history
ON public.production_rework_cases(workpiece_id,created_at DESC);

CREATE TABLE public.production_rework_schedule_entries (
  rework_case_id bigint NOT NULL REFERENCES public.production_rework_cases(id) ON DELETE RESTRICT,
  schedule_entry_id bigint NOT NULL UNIQUE REFERENCES public.production_schedule_entries(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (rework_case_id,schedule_entry_id)
);

ALTER TABLE public.production_rework_cases ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.production_rework_cases FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.production_rework_cases TO authenticated;
CREATE POLICY production_rework_cases_owner_read
ON public.production_rework_cases FOR SELECT TO authenticated
USING ((SELECT auth.uid())='3ee2f38f-0070-476f-b8fc-a15d7c20816c'::uuid);

ALTER TABLE public.production_rework_schedule_entries ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.production_rework_schedule_entries FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION private.calculate_production_rework_plan(p_workpiece_id bigint, p_task_id bigint, p_rework_minutes integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_workpiece public.production_workpieces%ROWTYPE;
  v_task public.production_tasks%ROWTYPE;
  v_order public.production_orders%ROWTYPE;
  v_qc public.production_workpiece_quality_checks%ROWTYPE;
  v_transit_days integer:=0;
  v_area_matches integer:=0;
  v_ship_by date;
  v_latest date;
  v_today date:=(now() AT TIME ZONE 'Asia/Bangkok')::date;
  v_final_qc_id bigint;
  v_final_qc_minutes integer;
  v_packing_id bigint;
  v_packing_minutes integer;
  v_support_start date;
  v_day record;
  v_support record;
  v_existing_used integer;
  v_local_used integer;
  v_remaining integer;
  v_work_done integer:=0;
  v_buffer_total integer;
  v_buffer_done integer:=0;
  v_low integer;
  v_high integer;
  v_mid integer;
  v_chunk integer;
  v_buffer_delta integer;
  v_candidate_buffer integer;
  v_sequence integer;
  v_db_sequence integer;
  v_plan_sequence integer;
  v_entries jsonb:='[]'::jsonb;
  v_support_moves jsonb:='[]'::jsonb;
  v_daily jsonb:='[]'::jsonb;
  v_blockers jsonb:='[]'::jsonb;
  v_usage jsonb:='{}'::jsonb;
  v_last_work_date date;
  v_found boolean;
  v_needed integer;
  v_transit_warning text;
  v_entry_index integer;
BEGIN
  IF auth.uid() IS DISTINCT FROM '3ee2f38f-0070-476f-b8fc-a15d7c20816c'::uuid THEN RAISE EXCEPTION 'unauthorized'; END IF;
  IF p_rework_minutes IS NULL OR p_rework_minutes<=0 THEN RAISE EXCEPTION 'invalid_rework_minutes'; END IF;

  SELECT * INTO v_workpiece FROM public.production_workpieces WHERE id=p_workpiece_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'workpiece_not_found'; END IF;
  SELECT * INTO v_task FROM public.production_tasks WHERE id=p_task_id AND workpiece_id=p_workpiece_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'rework_task_not_found'; END IF;
  SELECT * INTO v_order FROM public.production_orders WHERE id=v_workpiece.production_order_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'production_order_not_found'; END IF;

  IF v_workpiece.qc_status NOT IN ('failed','rework') THEN RAISE EXCEPTION 'workpiece_not_qc_failed'; END IF;
  IF v_workpiece.workpiece_status<>'completed' OR v_task.task_status<>'completed' THEN
    RAISE EXCEPTION 'workpiece_or_task_not_completed';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.production_rework_cases c
    WHERE c.workpiece_id=p_workpiece_id AND c.status IN ('planned','in_progress','awaiting_recheck')
  ) THEN RAISE EXCEPTION 'rework_case_already_open'; END IF;
  IF EXISTS (
    SELECT 1 FROM public.production_work_sessions s WHERE s.production_task_id=p_task_id AND s.ended_at IS NULL
  ) OR EXISTS (
    SELECT 1 FROM public.production_schedule_entries e
    WHERE e.production_task_id=p_task_id AND e.entry_type='production' AND e.entry_status='in_progress'
  ) THEN RAISE EXCEPTION 'rework_task_has_active_timer_or_entry'; END IF;

  SELECT * INTO v_qc FROM public.production_workpiece_quality_checks
  WHERE workpiece_id=p_workpiece_id ORDER BY checked_at DESC,id DESC LIMIT 1;
  IF NOT FOUND OR v_qc.result NOT IN ('failed','rework') THEN RAISE EXCEPTION 'latest_qc_check_not_failed'; END IF;

  IF v_order.production_kind='customer' THEN
    IF v_order.order_id IS NULL OR NOT EXISTS (
      SELECT 1 FROM public.orders o WHERE o.id=v_order.order_id AND o.status IN ('confirmed','payment_confirmed','preparing')
    ) THEN RAISE EXCEPTION 'customer_order_not_active'; END IF;
    IF v_order.due_date IS NULL THEN RAISE EXCEPTION 'customer_order_due_date_missing'; END IF;

    -- Match the current transit estimate: standard 2 days, with the same destination-area warning.
    SELECT count(*)::integer INTO v_area_matches
    FROM public.shipping_area_rules r
    JOIN public.orders o ON o.id=v_order.order_id
    WHERE r.postcode=trim(coalesce(o.postcode,''))
      AND trim(r.province)=trim(coalesce(o.province,''))
      AND trim(r.district)=trim(coalesce(o.district,''))
      AND trim(r.subdistrict)=trim(coalesce(o.subdistrict,''));
    v_transit_days:=2;
    v_transit_warning:=CASE WHEN v_area_matches=1 THEN NULL ELSE 'destination_area_not_found_using_2_day_standard' END;
    v_ship_by:=v_order.due_date-v_transit_days;
    v_latest:=v_ship_by-1;

    SELECT id,planned_minutes INTO v_final_qc_id,v_final_qc_minutes
    FROM public.production_schedule_entries
    WHERE production_order_id=v_order.id AND entry_type='final_qc'
    ORDER BY id DESC LIMIT 1;
    SELECT id,planned_minutes INTO v_packing_id,v_packing_minutes
    FROM public.production_schedule_entries
    WHERE production_order_id=v_order.id AND entry_type='packing'
    ORDER BY id DESC LIMIT 1;

    IF v_final_qc_id IS NULL OR v_packing_id IS NULL THEN
      v_blockers:=v_blockers||jsonb_build_array('ไม่พบรายการ Final QC หรือ Packing ที่จองไว้');
    ELSIF EXISTS (
      SELECT 1 FROM public.production_schedule_entries
      WHERE id IN (v_final_qc_id,v_packing_id) AND entry_status<>'planned'
    ) THEN
      v_blockers:=v_blockers||jsonb_build_array('Final QC หรือ Packing เริ่มแล้ว/เสร็จแล้ว จึงเลื่อนอย่างปลอดภัยไม่ได้');
    END IF;

    IF EXISTS (
      SELECT 1 FROM public.production_tasks t
      WHERE t.production_order_id=v_order.id AND t.id<>p_task_id AND t.task_status<>'completed'
        AND NOT EXISTS (
          SELECT 1 FROM public.production_schedule_entries e
          WHERE e.production_task_id=t.id AND e.entry_type='production'
            AND e.entry_status IN ('planned','in_progress')
        )
    ) THEN
      v_blockers:=v_blockers||jsonb_build_array('มีขั้นตอนผลิตอื่นที่ยังไม่เสร็จและยังไม่มีตารางรองรับ');
    END IF;
  ELSE
    v_ship_by:=NULL;
    v_latest:=v_today+365;
  END IF;

  IF v_latest<v_today THEN
    v_blockers:=v_blockers||jsonb_build_array('เลยวัน Ship-by แล้ว ไม่สามารถจัดแผนให้ทันกำหนดส่งได้');
  END IF;
  IF jsonb_array_length(v_blockers)>0 THEN
    RETURN jsonb_build_object('ready',false,'blockers',v_blockers,'ship_by',v_ship_by,
      'latest_completion_date',v_latest,'transit_days',v_transit_days,'transit_warning',v_transit_warning,
      'entries',v_entries,'support_moves',v_support_moves,'daily_summary',v_daily);
  END IF;

  SELECT GREATEST(v_today,COALESCE(MAX(e.work_date),v_today)) INTO v_support_start
  FROM public.production_schedule_entries e
  WHERE e.production_order_id=v_order.id AND e.entry_type='production'
    AND e.production_task_id<>p_task_id AND e.entry_status<>'canceled';

  v_buffer_total:=CEIL(p_rework_minutes*0.20)::integer;

  FOR v_day IN
    SELECT c.work_date,c.capacity_minutes FROM public.production_calendar_days c
    WHERE c.work_date>=v_today AND c.work_date<=v_latest
      AND c.is_working_day=true AND c.lock_status='unlocked'
    ORDER BY c.work_date
  LOOP
    EXIT WHEN v_work_done>=p_rework_minutes;
    IF EXISTS (
      SELECT 1 FROM public.production_schedule_entries e
      WHERE e.production_task_id=p_task_id AND e.entry_type='production'
        AND e.work_date=v_day.work_date AND e.entry_status<>'canceled'
    ) THEN CONTINUE; END IF;

    SELECT COALESCE(SUM(e.planned_minutes),0)::integer INTO v_existing_used
    FROM public.production_schedule_entries e
    WHERE e.work_date=v_day.work_date AND e.entry_status<>'canceled'
      AND e.id IS DISTINCT FROM v_final_qc_id AND e.id IS DISTINCT FROM v_packing_id;
    v_local_used:=COALESCE((v_usage->>v_day.work_date::text)::integer,0);
    v_remaining:=v_day.capacity_minutes-v_existing_used-v_local_used;
    IF v_remaining<=0 THEN CONTINUE; END IF;

    v_low:=0; v_high:=p_rework_minutes-v_work_done; v_chunk:=0; v_buffer_delta:=0;
    WHILE v_low<=v_high LOOP
      v_mid:=(v_low+v_high)/2;
      v_candidate_buffer:=CASE
        WHEN v_work_done+v_mid>=p_rework_minutes THEN v_buffer_total-v_buffer_done
        ELSE FLOOR((v_work_done+v_mid)::numeric*v_buffer_total/p_rework_minutes)::integer-v_buffer_done
      END;
      IF v_mid+v_candidate_buffer<=v_remaining THEN
        v_chunk:=v_mid; v_buffer_delta:=v_candidate_buffer; v_low:=v_mid+1;
      ELSE v_high:=v_mid-1;
      END IF;
    END LOOP;
    IF v_chunk<=0 THEN CONTINUE; END IF;

    SELECT COALESCE(MAX(e.sequence_no),0) INTO v_db_sequence
    FROM public.production_schedule_entries e WHERE e.work_date=v_day.work_date;
    SELECT COALESCE(MAX((x.value->>'sequence_no')::integer),0) INTO v_plan_sequence
    FROM jsonb_array_elements(v_entries) x(value)
    WHERE x.value->>'work_date'=v_day.work_date::text;
    v_sequence:=GREATEST(v_db_sequence,v_plan_sequence)+1;
    v_entry_index:=jsonb_array_length(v_entries);
    v_entries:=v_entries||jsonb_build_array(jsonb_build_object(
      'entry_type','production','work_date',v_day.work_date,'production_task_id',p_task_id,
      'planned_minutes',v_chunk,'sequence_no',v_sequence,'safety_buffer_minutes',v_buffer_delta
    ));
    IF v_buffer_delta>0 THEN
      v_entries:=v_entries||jsonb_build_array(jsonb_build_object(
        'entry_type','safety_buffer','work_date',v_day.work_date,'production_task_id',NULL,
        'planned_minutes',v_buffer_delta,'sequence_no',v_sequence+1,'related_production_index',v_entry_index
      ));
    END IF;

    v_work_done:=v_work_done+v_chunk;
    v_buffer_done:=v_buffer_done+v_buffer_delta;
    v_usage:=jsonb_set(v_usage,ARRAY[v_day.work_date::text],to_jsonb(v_local_used+v_chunk+v_buffer_delta),true);
    v_last_work_date:=v_day.work_date;
    v_daily:=v_daily||jsonb_build_array(jsonb_build_object(
      'work_date',v_day.work_date,'capacity_minutes',v_day.capacity_minutes,
      'existing_used_minutes',v_existing_used+v_local_used,'rework_minutes',v_chunk,
      'safety_buffer_minutes',v_buffer_delta,'total_used_minutes',v_existing_used+v_local_used+v_chunk+v_buffer_delta,
      'remaining_minutes',v_remaining-v_chunk-v_buffer_delta
    ));
  END LOOP;

  IF v_work_done<p_rework_minutes OR v_buffer_done<>v_buffer_total THEN
    v_blockers:=v_blockers||jsonb_build_array('กำลังการผลิตที่ว่างไม่เพียงพอสำหรับงานแก้ไขและ Safety Buffer 20%');
  END IF;

  IF v_order.production_kind='customer' AND jsonb_array_length(v_blockers)=0 THEN
    FOR v_support IN
      SELECT * FROM (
        SELECT 'final_qc'::text AS entry_type,v_final_qc_id AS entry_id,v_final_qc_minutes AS planned_minutes
        UNION ALL SELECT 'packing'::text,v_packing_id,v_packing_minutes
      ) support_rows
      ORDER BY CASE entry_type WHEN 'final_qc' THEN 1 ELSE 2 END
    LOOP
      v_needed:=COALESCE(v_support.planned_minutes,0);
      v_found:=false;
      FOR v_day IN
        SELECT c.work_date,c.capacity_minutes FROM public.production_calendar_days c
        WHERE c.work_date>=GREATEST(v_last_work_date,v_support_start)
          AND c.work_date<=v_latest AND c.is_working_day=true AND c.lock_status='unlocked'
        ORDER BY c.work_date
      LOOP
        SELECT COALESCE(SUM(e.planned_minutes),0)::integer INTO v_existing_used
        FROM public.production_schedule_entries e
        WHERE e.work_date=v_day.work_date AND e.entry_status<>'canceled'
          AND e.id IS DISTINCT FROM v_final_qc_id AND e.id IS DISTINCT FROM v_packing_id;
        v_local_used:=COALESCE((v_usage->>v_day.work_date::text)::integer,0);
        v_remaining:=v_day.capacity_minutes-v_existing_used-v_local_used;
        IF v_remaining>=v_needed THEN v_found:=true; EXIT; END IF;
      END LOOP;

      IF NOT v_found THEN
        v_blockers:=v_blockers||jsonb_build_array(
          CASE WHEN v_support.entry_type='final_qc'
            THEN 'ไม่พบกำลังการผลิตสำหรับ Final QC หลังจบงานแก้ไข'
            ELSE 'ไม่พบกำลังการผลิตสำหรับ Packing หลังจบงานแก้ไข' END
        );
        EXIT;
      END IF;

      SELECT COALESCE(MAX(e.sequence_no),0) INTO v_db_sequence
      FROM public.production_schedule_entries e WHERE e.work_date=v_day.work_date;
      SELECT COALESCE(MAX((x.value->>'sequence_no')::integer),0) INTO v_plan_sequence
      FROM jsonb_array_elements(v_entries) x(value)
      WHERE x.value->>'work_date'=v_day.work_date::text;
      SELECT GREATEST(v_db_sequence,v_plan_sequence,
        COALESCE((SELECT MAX((x.value->>'sequence_no')::integer)
          FROM jsonb_array_elements(v_support_moves) x(value)
          WHERE x.value->>'work_date'=v_day.work_date::text),0))+1
      INTO v_sequence;

      v_support_moves:=v_support_moves||jsonb_build_array(jsonb_build_object(
        'schedule_entry_id',v_support.entry_id,'entry_type',v_support.entry_type,
        'work_date',v_day.work_date,'planned_minutes',v_needed,'sequence_no',v_sequence
      ));
      v_usage:=jsonb_set(v_usage,ARRAY[v_day.work_date::text],to_jsonb(v_local_used+v_needed),true);
      v_daily:=v_daily||jsonb_build_array(jsonb_build_object(
        'work_date',v_day.work_date,'capacity_minutes',v_day.capacity_minutes,
        'existing_used_minutes',v_existing_used+v_local_used,
        CASE WHEN v_support.entry_type='final_qc' THEN 'final_qc_minutes' ELSE 'packing_minutes' END,v_needed,
        'total_used_minutes',v_existing_used+v_local_used+v_needed,
        'remaining_minutes',v_remaining-v_needed
      ));
      v_support_start:=v_day.work_date;
    END LOOP;
  END IF;

  RETURN jsonb_build_object(
    'ready',jsonb_array_length(v_blockers)=0,'blockers',v_blockers,
    'workpiece_id',p_workpiece_id,'production_task_id',p_task_id,
    'rework_minutes',p_rework_minutes,'safety_buffer_minutes',v_buffer_total,
    'ship_by',v_ship_by,'latest_completion_date',v_latest,'transit_days',v_transit_days,
    'transit_warning',v_transit_warning,'rework_end_date',v_last_work_date,
    'entries',v_entries,'support_moves',v_support_moves,'daily_summary',v_daily
  );
END;
$function$


CREATE OR REPLACE FUNCTION private.approve_production_rework(p_workpiece_id bigint, p_task_id bigint, p_rework_minutes integer, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_plan jsonb;
  v_case_id bigint;
  v_qc_id bigint;
  v_item jsonb;
  v_support jsonb;
  v_entry_id bigint;
  v_last_entry_id bigint;
  v_last_date date;
  v_expected_buffer integer:=0;
  v_minutes integer;
  v_sequence integer;
  v_actor uuid;
  v_workpiece public.production_workpieces%ROWTYPE;
  v_task public.production_tasks%ROWTYPE;
BEGIN
  IF auth.uid() IS DISTINCT FROM '3ee2f38f-0070-476f-b8fc-a15d7c20816c'::uuid THEN RAISE EXCEPTION 'unauthorized'; END IF;
  IF NULLIF(btrim(p_reason),'') IS NULL THEN RAISE EXCEPTION 'rework_reason_required'; END IF;
  PERFORM pg_advisory_xact_lock(73192461);

  SELECT * INTO v_workpiece FROM public.production_workpieces WHERE id=p_workpiece_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'workpiece_not_found'; END IF;
  SELECT * INTO v_task FROM public.production_tasks WHERE id=p_task_id AND workpiece_id=p_workpiece_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'rework_task_not_found'; END IF;
  PERFORM 1 FROM public.production_orders WHERE id=v_workpiece.production_order_id FOR UPDATE;

  IF EXISTS (
    SELECT 1 FROM public.finished_goods_stock
    WHERE workpiece_id=p_workpiece_id AND stock_status IN ('reserved','sold')
  ) THEN RAISE EXCEPTION 'workpiece_stock_reserved_or_sold'; END IF;

  v_plan:=private.calculate_production_rework_plan(p_workpiece_id,p_task_id,p_rework_minutes);
  IF COALESCE((v_plan->>'ready')::boolean,false) IS NOT TRUE THEN
    RAISE EXCEPTION 'rework_schedule_not_ready: %',COALESCE(v_plan->'blockers','[]'::jsonb)::text;
  END IF;

  PERFORM c.id FROM public.production_calendar_days c
  WHERE c.work_date IN (
    SELECT (x.value->>'work_date')::date FROM jsonb_array_elements(v_plan->'entries') x(value)
    UNION
    SELECT (x.value->>'work_date')::date FROM jsonb_array_elements(v_plan->'support_moves') x(value)
  )
  ORDER BY c.work_date FOR UPDATE;

  v_plan:=private.calculate_production_rework_plan(p_workpiece_id,p_task_id,p_rework_minutes);
  IF COALESCE((v_plan->>'ready')::boolean,false) IS NOT TRUE THEN
    RAISE EXCEPTION 'rework_schedule_changed: %',COALESCE(v_plan->'blockers','[]'::jsonb)::text;
  END IF;

  SELECT id INTO v_qc_id FROM public.production_workpiece_quality_checks
  WHERE workpiece_id=p_workpiece_id ORDER BY checked_at DESC,id DESC LIMIT 1;
  v_actor:=auth.uid();

  INSERT INTO public.production_rework_cases(
    workpiece_id,production_task_id,source_qc_check_id,reason,status,
    estimated_minutes,actual_minutes,plan_snapshot,created_by,approved_by,approved_at
  ) VALUES (
    p_workpiece_id,p_task_id,v_qc_id,btrim(p_reason),'planned',
    p_rework_minutes,0,v_plan,v_actor,v_actor,now()
  ) RETURNING id INTO v_case_id;

  UPDATE public.production_tasks SET task_status='pending',completed_at=NULL,updated_at=now() WHERE id=p_task_id;
  INSERT INTO public.production_task_history(task_id,old_status,new_status,note,created_by)
  VALUES(p_task_id,'completed','pending','เปิด Rework Case #'||v_case_id||' · '||btrim(p_reason),v_actor);

  UPDATE public.production_workpieces
  SET workpiece_status='pending',
      stock_status=CASE WHEN source_kind IN ('bouquet_component','product_set_component') THEN 'not_eligible' ELSE 'rejected' END,
      updated_at=now()
  WHERE id=p_workpiece_id;
  UPDATE public.finished_goods_stock SET stock_status='removed',updated_at=now()
  WHERE workpiece_id=p_workpiece_id AND stock_status='in_stock';
  UPDATE public.production_orders SET production_status='in_progress',updated_at=now()
  WHERE id=v_workpiece.production_order_id;

  v_last_entry_id:=NULL; v_last_date:=NULL; v_expected_buffer:=0;
  FOR v_item IN
    SELECT x.value FROM jsonb_array_elements(v_plan->'entries') WITH ORDINALITY x(value,ordinality)
    ORDER BY x.ordinality
  LOOP
    IF v_item->>'entry_type'='production' THEN
      IF v_last_entry_id IS NOT NULL AND v_expected_buffer>0 THEN RAISE EXCEPTION 'rework_buffer_pair_incomplete'; END IF;
      v_minutes:=(v_item->>'planned_minutes')::integer;
      v_sequence:=(v_item->>'sequence_no')::integer;
      INSERT INTO public.production_schedule_entries(
        production_order_id,production_task_id,work_date,entry_type,planned_minutes,
        sequence_no,entry_status,is_locked,related_schedule_entry_id
      ) VALUES (
        v_workpiece.production_order_id,p_task_id,(v_item->>'work_date')::date,
        'production',v_minutes,v_sequence,'planned',false,NULL
      ) RETURNING id INTO v_entry_id;
      INSERT INTO public.production_rework_schedule_entries(rework_case_id,schedule_entry_id)
      VALUES(v_case_id,v_entry_id);
      v_last_entry_id:=v_entry_id;
      v_last_date:=(v_item->>'work_date')::date;
      v_expected_buffer:=COALESCE((v_item->>'safety_buffer_minutes')::integer,0);
      IF v_expected_buffer=0 THEN v_last_entry_id:=NULL; v_last_date:=NULL; END IF;
    ELSIF v_item->>'entry_type'='safety_buffer' THEN
      v_minutes:=(v_item->>'planned_minutes')::integer;
      v_sequence:=(v_item->>'sequence_no')::integer;
      IF v_last_entry_id IS NULL OR v_expected_buffer<=0 OR v_last_date IS DISTINCT FROM (v_item->>'work_date')::date
        OR v_minutes<>v_expected_buffer THEN RAISE EXCEPTION 'invalid_rework_safety_buffer'; END IF;
      INSERT INTO public.production_schedule_entries(
        production_order_id,production_task_id,work_date,entry_type,planned_minutes,
        sequence_no,entry_status,is_locked,related_schedule_entry_id
      ) VALUES (
        v_workpiece.production_order_id,NULL,(v_item->>'work_date')::date,
        'safety_buffer',v_minutes,v_sequence,'planned',false,v_last_entry_id
      );
      v_last_entry_id:=NULL; v_last_date:=NULL; v_expected_buffer:=0;
    ELSE
      RAISE EXCEPTION 'unsupported_rework_schedule_entry';
    END IF;
  END LOOP;
  IF v_last_entry_id IS NOT NULL OR v_expected_buffer<>0 THEN RAISE EXCEPTION 'rework_buffer_pair_incomplete'; END IF;

  FOR v_support IN SELECT x.value FROM jsonb_array_elements(v_plan->'support_moves') x(value)
  LOOP
    UPDATE public.production_schedule_entries
    SET work_date=(v_support->>'work_date')::date,
        sequence_no=(v_support->>'sequence_no')::integer,updated_at=now()
    WHERE id=(v_support->>'schedule_entry_id')::bigint
      AND entry_type=v_support->>'entry_type' AND entry_status='planned';
    IF NOT FOUND THEN RAISE EXCEPTION 'rework_support_entry_changed'; END IF;
  END LOOP;

  -- Same lock/unlock behavior as lock_full_production_days(), without its service-role-only gate.
  WITH daily_usage AS (
    SELECT d.id,d.capacity_minutes,COALESCE(SUM(e.planned_minutes),0) AS used_minutes
    FROM public.production_calendar_days d
    LEFT JOIN public.production_schedule_entries e
      ON e.work_date=d.work_date AND e.entry_status<>'canceled'
    WHERE d.is_working_day=true
    GROUP BY d.id,d.capacity_minutes
  )
  UPDATE public.production_calendar_days d
  SET lock_status='locked',lock_reason='capacity_full',locked_by=NULL,locked_at=now(),updated_at=now()
  FROM daily_usage u
  WHERE d.id=u.id AND u.used_minutes>=u.capacity_minutes
    AND (d.lock_status='unlocked' OR d.lock_reason='capacity_full');

  WITH daily_usage AS (
    SELECT d.id,d.capacity_minutes,COALESCE(SUM(e.planned_minutes),0) AS used_minutes
    FROM public.production_calendar_days d
    LEFT JOIN public.production_schedule_entries e
      ON e.work_date=d.work_date AND e.entry_status<>'canceled'
    GROUP BY d.id,d.capacity_minutes
  )
  UPDATE public.production_calendar_days d
  SET lock_status='unlocked',lock_reason=NULL,locked_by=NULL,locked_at=NULL,updated_at=now()
  FROM daily_usage u
  WHERE d.id=u.id AND d.lock_status='locked' AND d.lock_reason='capacity_full'
    AND u.used_minutes<d.capacity_minutes;

  RETURN jsonb_build_object('success',true,'rework_case_id',v_case_id,
    'workpiece_id',p_workpiece_id,'production_task_id',p_task_id,'status','planned','plan',v_plan);
END;
$function$


CREATE OR REPLACE FUNCTION public.preview_production_rework(p_workpiece_id bigint, p_task_id bigint, p_rework_minutes integer)
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO ''
AS $function$
  SELECT private.calculate_production_rework_plan(p_workpiece_id,p_task_id,p_rework_minutes);
$function$


CREATE OR REPLACE FUNCTION public.approve_production_rework(p_workpiece_id bigint, p_task_id bigint, p_rework_minutes integer, p_reason text)
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO ''
AS $function$
  SELECT private.approve_production_rework(p_workpiece_id,p_task_id,p_rework_minutes,p_reason);
$function$


CREATE OR REPLACE FUNCTION public.start_production_work_session(p_schedule_entry_id bigint, p_note text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_entry public.production_schedule_entries%ROWTYPE;
  v_task public.production_tasks%ROWTYPE;
  v_production_order public.production_orders%ROWTYPE;
  v_calendar public.production_calendar_days%ROWTYPE;
  v_session_id bigint;
  v_work_type text;
  v_actor uuid;
  v_order_status text;
  v_today date;
BEGIN
  IF auth.role() <> 'service_role' THEN
    RAISE EXCEPTION 'unauthorized';
  END IF;

  PERFORM pg_advisory_xact_lock(73192461);

  v_actor := COALESCE(
    auth.uid(),
    '3ee2f38f-0070-476f-b8fc-a15d7c20816c'::uuid
  );

  v_today := (now() AT TIME ZONE 'Asia/Bangkok')::date;

  -- 1. ล็อก Schedule Entry
  SELECT *
  INTO v_entry
  FROM public.production_schedule_entries
  WHERE id = p_schedule_entry_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'schedule_entry_not_found';
  END IF;

  IF v_entry.entry_type NOT IN (
    'production',
    'final_qc',
    'packing'
  ) THEN
    RAISE EXCEPTION 'invalid_work_type';
  END IF;

  IF v_entry.entry_status NOT IN (
    'planned',
    'in_progress'
  ) THEN
    RAISE EXCEPTION 'schedule_entry_not_active';
  END IF;

  -- 2. ต้องเป็นงานที่กำหนดไว้สำหรับวันนี้
  IF v_entry.work_date <> v_today THEN
    RAISE EXCEPTION 'work_date_not_today';
  END IF;

  -- 3. ตรวจและล็อก Calendar Day
  SELECT *
  INTO v_calendar
  FROM public.production_calendar_days
  WHERE work_date = v_entry.work_date
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'calendar_day_not_found';
  END IF;

  IF NOT v_calendar.is_working_day THEN
    RAISE EXCEPTION 'calendar_day_not_working';
  END IF;

  -- วันที่เต็มยังทำงานตามตารางที่จองไว้ได้
  -- แต่วันที่เจ้าของล็อกเองห้ามเริ่มงาน
  IF v_calendar.lock_status = 'locked'
     AND COALESCE(v_calendar.lock_reason, '') <> 'capacity_full' THEN
    RAISE EXCEPTION 'calendar_day_locked';
  END IF;

  -- 4. ตรวจ Production Order ที่เกี่ยวข้อง
  SELECT *
  INTO v_production_order
  FROM public.production_orders
  WHERE id = v_entry.production_order_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'production_order_not_found';
  END IF;

  -- ล็อก Production Order ก่อนตรวจแหล่งที่มาของงาน
  SELECT * INTO v_production_order
  FROM public.production_orders
  WHERE id = v_entry.production_order_id
  FOR UPDATE;

  IF v_production_order.production_status NOT IN ('planned','in_progress') THEN
    RAISE EXCEPTION 'production_order_not_active';
  END IF;

  IF v_production_order.production_kind = 'customer' THEN
    SELECT status INTO v_order_status
    FROM public.orders
    WHERE id = v_production_order.order_id
    FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'order_not_found'; END IF;
    IF v_order_status NOT IN ('confirmed','payment_confirmed','preparing')
     AND NOT (
       v_order_status = 'canceled'
       AND v_entry.entry_type = 'production'
       AND EXISTS (
         SELECT 1 FROM public.production_tasks t
         JOIN public.production_workpieces w ON w.id=t.workpiece_id
         WHERE t.id=v_entry.production_task_id
           AND w.workpiece_status='in_progress'
       )
     ) THEN
    RAISE EXCEPTION 'order_status_not_allowed';
  END IF;
  END IF;

  -- 5. ตรวจ Task สำหรับงานผลิต
  IF v_entry.entry_type = 'production' THEN

    SELECT *
    INTO v_task
    FROM public.production_tasks
    WHERE id = v_entry.production_task_id
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'production_task_not_found';
    END IF;

    IF v_task.production_order_id <> v_entry.production_order_id THEN
      RAISE EXCEPTION 'task_order_mismatch';
    END IF;

    IF v_task.task_status NOT IN (
      'pending',
      'in_progress'
    ) THEN
      RAISE EXCEPTION 'production_task_not_active';
    END IF;

    -- ขั้นตอนก่อนหน้าของสินค้าชิ้นเดียวกันต้องเสร็จทั้งหมด
    IF EXISTS (
      SELECT 1
      FROM public.production_tasks previous_task
      WHERE previous_task.production_order_id = v_task.production_order_id
        AND previous_task.workpiece_id = v_task.workpiece_id
        AND previous_task.stage_order < v_task.stage_order
        AND previous_task.task_status <> 'completed'
    ) THEN
      RAISE EXCEPTION 'previous_stage_not_completed';
    END IF;

    -- ป้องกัน Timer ซ้อนใน Task เดียวกัน
    IF EXISTS (
      SELECT 1
      FROM public.production_work_sessions
      WHERE production_task_id = v_task.id
        AND ended_at IS NULL
    ) THEN
      RAISE EXCEPTION 'task_timer_already_running';
    END IF;

    v_work_type := 'production';
    IF EXISTS (
      SELECT 1 FROM public.production_rework_schedule_entries m
      JOIN public.production_rework_cases c ON c.id=m.rework_case_id
      WHERE m.schedule_entry_id=v_entry.id AND c.status IN ('planned','in_progress')
    ) THEN
      v_work_type := 'rework';
      UPDATE public.production_rework_cases SET status='in_progress',updated_at=now()
      WHERE id=(SELECT m.rework_case_id FROM public.production_rework_schedule_entries m WHERE m.schedule_entry_id=v_entry.id)
        AND status='planned';
    END IF;

    -- เปลี่ยนสถานะเฉพาะเมื่อเริ่มครั้งแรก
    IF v_task.task_status = 'pending' THEN

      UPDATE public.production_tasks
      SET
        task_status = 'in_progress',
        started_at = COALESCE(started_at, now()),
        updated_at = now()
      WHERE id = v_task.id;

      INSERT INTO public.production_task_history (
        task_id,
        old_status,
        new_status,
        note,
        created_by
      )
      VALUES (
        v_task.id,
        'pending',
        'in_progress',
        CASE WHEN v_work_type='rework' THEN COALESCE(p_note,'เริ่มจับเวลาแก้ไขงาน') ELSE COALESCE(p_note,'เริ่มจับเวลาการผลิต') END,
        v_actor
      );

    END IF;

  ELSIF v_entry.entry_type = 'final_qc' THEN

    -- ต้องมี Task การผลิต และทุก Task ต้องเสร็จแล้ว
    IF NOT EXISTS (
      SELECT 1
      FROM public.production_tasks t
      WHERE t.production_order_id = v_entry.production_order_id
    ) OR EXISTS (
      SELECT 1
      FROM public.production_tasks t
      WHERE t.production_order_id = v_entry.production_order_id
        AND t.task_status <> 'completed'
    ) THEN
      RAISE EXCEPTION 'production_tasks_not_completed';
    END IF;

    v_work_type := 'final_qc';

  ELSE

    -- Packing ต้องรอ Final QC เสร็จแล้ว
    IF NOT EXISTS (
      SELECT 1
      FROM public.production_schedule_entries qc
      WHERE qc.production_order_id = v_entry.production_order_id
        AND qc.entry_type = 'final_qc'
        AND qc.entry_status = 'completed'
    ) THEN
      RAISE EXCEPTION 'final_qc_not_completed';
    END IF;

    v_work_type := 'packing';
  END IF;

  -- 6. ป้องกัน Timer ซ้อนใน Schedule Entry
  IF EXISTS (
    SELECT 1
    FROM public.production_work_sessions
    WHERE schedule_entry_id = p_schedule_entry_id
      AND ended_at IS NULL
  ) THEN
    RAISE EXCEPTION 'entry_timer_already_running';
  END IF;

  -- 7. เปิด Session ใหม่
  INSERT INTO public.production_work_sessions (
    production_order_id,
    production_task_id,
    schedule_entry_id,
    work_type,
    started_at,
    note,
    created_by
  )
  VALUES (
    v_entry.production_order_id,
    v_entry.production_task_id,
    v_entry.id,
    v_work_type,
    clock_timestamp(),
    p_note,
    v_actor
  )
  RETURNING id INTO v_session_id;

  UPDATE public.production_schedule_entries
  SET
    entry_status = 'in_progress',
    updated_at = now()
  WHERE id = v_entry.id;

  RETURN jsonb_build_object(
    'success', true,
    'session_id', v_session_id,
    'schedule_entry_id', v_entry.id,
    'production_task_id', v_entry.production_task_id,
    'work_type', v_work_type,
    'status', 'started'
  );
END;
$function$


CREATE OR REPLACE FUNCTION public.stop_production_work_session(p_session_id bigint, p_finish_entry boolean DEFAULT false, p_complete_task boolean DEFAULT false, p_note text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_session public.production_work_sessions%ROWTYPE;
  v_entry public.production_schedule_entries%ROWTYPE;
  v_task public.production_tasks%ROWTYPE;
  v_end_time timestamptz;
  v_duration integer;
  v_actual_minutes integer;
  v_actor uuid;
BEGIN
  IF auth.role() <> 'service_role' THEN
    RAISE EXCEPTION 'unauthorized';
  END IF;

  PERFORM pg_advisory_xact_lock(73192461);

  v_actor := COALESCE(
    auth.uid(),
    '3ee2f38f-0070-476f-b8fc-a15d7c20816c'::uuid
  );

  IF p_complete_task AND NOT p_finish_entry THEN
    RAISE EXCEPTION
      'complete_task_requires_finish_entry';
  END IF;

  -- ล็อก Session
  SELECT *
  INTO v_session
  FROM public.production_work_sessions
  WHERE id = p_session_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'work_session_not_found';
  END IF;

  IF v_session.ended_at IS NOT NULL THEN
    RAISE EXCEPTION 'work_session_already_closed';
  END IF;

  -- ล็อก Schedule Entry
  IF v_session.schedule_entry_id IS NOT NULL THEN

    SELECT *
    INTO v_entry
    FROM public.production_schedule_entries
    WHERE id = v_session.schedule_entry_id
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'schedule_entry_not_found';
    END IF;

  END IF;

  -- ล็อก Task
  IF v_session.production_task_id IS NOT NULL THEN

    SELECT *
    INTO v_task
    FROM public.production_tasks
    WHERE id = v_session.production_task_id
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'production_task_not_found';
    END IF;

  END IF;

  IF p_complete_task THEN

    IF v_session.work_type NOT IN ('production','rework')
       OR v_session.production_task_id IS NULL THEN
      RAISE EXCEPTION 'invalid_task_completion';
    END IF;

    IF v_task.task_status <> 'in_progress' THEN
      RAISE EXCEPTION 'task_not_in_progress';
    END IF;

    -- ต้องไม่มีช่วงผลิตอื่นที่ยังรอทำหรือกำลังทำ
    IF EXISTS (
      SELECT 1
      FROM public.production_schedule_entries
      WHERE production_task_id = v_task.id
        AND entry_type = 'production'
        AND entry_status IN ('planned', 'in_progress')
        AND id <> v_entry.id
    ) THEN
      RAISE EXCEPTION
        'other_production_entries_not_finished';
    END IF;

  END IF;

  -- คำนวณเวลาทำงานจริง
  v_end_time := clock_timestamp();

  v_duration := GREATEST(
    0,
    FLOOR(
      EXTRACT(
        EPOCH FROM (v_end_time - v_session.started_at)
      )
    )::integer
  );

  -- ปิด Session โดยเก็บประวัติไว้
  UPDATE public.production_work_sessions
  SET
    ended_at = v_end_time,
    duration_seconds = v_duration,
    note = CASE
      WHEN NULLIF(p_note, '') IS NULL THEN note
      WHEN NULLIF(note, '') IS NULL THEN p_note
      ELSE note || E'\n' || p_note
    END
  WHERE id = v_session.id;

  IF v_session.work_type = 'rework' THEN
    UPDATE public.production_rework_cases
    SET actual_minutes=(
      SELECT CEIL(COALESCE(SUM(s.duration_seconds),0)::numeric/60)::integer
      FROM public.production_work_sessions s
      JOIN public.production_rework_schedule_entries m ON m.schedule_entry_id=s.schedule_entry_id
      WHERE m.rework_case_id=public.production_rework_cases.id
        AND s.work_type='rework' AND s.ended_at IS NOT NULL
    ),updated_at=now()
    WHERE id=(SELECT m.rework_case_id FROM public.production_rework_schedule_entries m
      WHERE m.schedule_entry_id=v_session.schedule_entry_id);
  END IF;

  -- รวมเวลาจริงจากทุก Session ของ Task
  IF v_session.production_task_id IS NOT NULL THEN

    SELECT CEIL(
      COALESCE(SUM(duration_seconds), 0)::numeric / 60
    )::integer
    INTO v_actual_minutes
    FROM public.production_work_sessions
    WHERE production_task_id = v_session.production_task_id
      AND ended_at IS NOT NULL
      AND work_type = 'production';

    UPDATE public.production_tasks
    SET
      actual_minutes = v_actual_minutes,
      updated_at = now()
    WHERE id = v_session.production_task_id;

  END IF;

  -- ปิดช่วงเวลาที่จองไว้ เมื่อผู้ใช้เลือก
  IF p_finish_entry THEN

    UPDATE public.production_schedule_entries
    SET
      entry_status = 'completed',
      updated_at = now()
    WHERE id = v_entry.id
      AND entry_status = 'in_progress';

    IF NOT FOUND THEN
      RAISE EXCEPTION 'schedule_entry_not_in_progress';
    END IF;

  END IF;

  -- จบ Task จริงเมื่อผู้ใช้ยืนยันเท่านั้น
  IF p_complete_task THEN

    UPDATE public.production_tasks
    SET
      task_status = 'completed',
      completed_at = now(),
      actual_minutes = v_actual_minutes,
      updated_at = now()
    WHERE id = v_task.id;

    INSERT INTO public.production_task_history (
      task_id,
      old_status,
      new_status,
      note,
      created_by
    )
    VALUES (
      v_task.id,
      'in_progress',
      'completed',
      CASE WHEN v_session.work_type='rework' THEN COALESCE(p_note,'แก้ไขขั้นตอนนี้เสร็จแล้ว · รอตรวจ QC ซ้ำ') ELSE COALESCE(p_note,'ทำขั้นตอนผลิตเสร็จสมบูรณ์') END,
      v_actor
    );

  END IF;

  IF p_complete_task AND v_session.work_type='rework' THEN
    UPDATE public.production_rework_cases SET status='awaiting_recheck',closed_at=NULL,updated_at=now()
    WHERE id=(SELECT m.rework_case_id FROM public.production_rework_schedule_entries m
      WHERE m.schedule_entry_id=v_session.schedule_entry_id)
      AND status IN ('planned','in_progress');
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'session_id', v_session.id,
    'duration_seconds', v_duration,
    'actual_minutes', v_actual_minutes,
    'entry_finished', p_finish_entry,
    'task_completed', p_complete_task,
    'status', 'stopped'
  );

END;
$function$


CREATE OR REPLACE FUNCTION public.record_production_workpiece_qc(p_workpiece_id bigint, p_result text, p_note text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_workpiece public.production_workpieces%ROWTYPE;
  v_actor uuid;
  v_stock_id bigint;
  v_component_count integer := 0;
  v_unpassed_component_count integer := 0;
  v_is_product_set_child boolean := false;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'unauthorized'; END IF;
  IF p_result NOT IN ('passed','failed','rework') THEN RAISE EXCEPTION 'invalid_qc_result'; END IF;
  IF p_result <> 'passed' AND EXISTS (
    SELECT 1 FROM public.finished_goods_stock
    WHERE workpiece_id=p_workpiece_id AND stock_status IN ('reserved','sold')
  ) THEN RAISE EXCEPTION 'workpiece_stock_reserved_or_sold'; END IF;

  SELECT * INTO v_workpiece FROM public.production_workpieces
  WHERE id=p_workpiece_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'workpiece_not_found'; END IF;

  IF NOT EXISTS(SELECT 1 FROM public.production_tasks WHERE workpiece_id=p_workpiece_id) THEN
    RAISE EXCEPTION 'workpiece_has_no_production_tasks';
  END IF;
  IF EXISTS(SELECT 1 FROM public.production_tasks WHERE workpiece_id=p_workpiece_id AND task_status<>'completed') THEN
    RAISE EXCEPTION 'workpiece_production_not_completed';
  END IF;
  IF v_workpiece.product_name IS NULL OR v_workpiece.product_slug IS NULL OR v_workpiece.size IS NULL THEN
    RAISE EXCEPTION 'workpiece_product_snapshot_missing';
  END IF;

  IF v_workpiece.source_kind='bouquet_component' AND NOT EXISTS(
    SELECT 1 FROM public.ready_made_bouquet_workpiece_components WHERE component_workpiece_id=p_workpiece_id
  ) THEN RAISE EXCEPTION 'bouquet_component_parent_missing'; END IF;

  IF v_workpiece.source_kind='ready_made_bouquet' THEN
    SELECT COUNT(*)::integer INTO v_component_count
    FROM public.ready_made_bouquet_workpiece_components WHERE bouquet_workpiece_id=p_workpiece_id;
    IF v_component_count=0 THEN RAISE EXCEPTION 'bouquet_components_missing'; END IF;
    SELECT COUNT(*)::integer INTO v_unpassed_component_count
    FROM public.ready_made_bouquet_workpiece_components link
    JOIN public.production_workpieces component ON component.id=link.component_workpiece_id
    WHERE link.bouquet_workpiece_id=p_workpiece_id
      AND (component.workpiece_status<>'completed' OR component.qc_status<>'passed');
    IF v_unpassed_component_count>0 THEN RAISE EXCEPTION 'bouquet_components_not_qc_passed'; END IF;
  END IF;

  IF v_workpiece.source_kind='product_set' THEN
    SELECT COUNT(*)::integer INTO v_component_count
    FROM public.product_set_workpiece_components WHERE product_set_workpiece_id=p_workpiece_id;
    IF v_component_count=0 THEN RAISE EXCEPTION 'product_set_components_missing'; END IF;
    SELECT COUNT(*)::integer INTO v_unpassed_component_count
    FROM public.product_set_workpiece_components link
    JOIN public.production_workpieces component ON component.id=link.component_workpiece_id
    WHERE link.product_set_workpiece_id=p_workpiece_id
      AND (component.workpiece_status<>'completed' OR component.qc_status<>'passed');
    IF v_unpassed_component_count>0 THEN RAISE EXCEPTION 'product_set_components_not_qc_passed'; END IF;
  END IF;

  SELECT EXISTS(
    SELECT 1 FROM public.product_set_workpiece_components
    WHERE component_workpiece_id=p_workpiece_id
  ) INTO v_is_product_set_child;

  v_actor:=COALESCE(auth.uid(),'3ee2f38f-0070-476f-b8fc-a15d7c20816c'::uuid);
  INSERT INTO public.production_workpiece_quality_checks(workpiece_id,result,note,checked_by)
  VALUES(p_workpiece_id,p_result,NULLIF(TRIM(p_note),''),v_actor);

  UPDATE public.production_workpieces
  SET qc_status=p_result,
      stock_status=CASE
        WHEN v_workpiece.source_kind IN ('bouquet_component','product_set_component') OR v_is_product_set_child
          THEN 'not_eligible'
        WHEN p_result='passed' THEN 'in_stock'
        ELSE 'rejected'
      END,
      updated_at=now()
  WHERE id=p_workpiece_id;

  IF p_result='passed'
     AND v_workpiece.source_kind NOT IN ('bouquet_component','product_set_component')
     AND NOT v_is_product_set_child THEN
    INSERT INTO public.finished_goods_stock(
      workpiece_id,product_name,product_slug,size,color,image_url,stock_status,source_kind
    ) VALUES (
      v_workpiece.id,v_workpiece.product_name,v_workpiece.product_slug,v_workpiece.size,
      v_workpiece.color,v_workpiece.image_url,'in_stock',
      CASE
        WHEN v_workpiece.source_kind='ready_made_bouquet' THEN 'ready_made_bouquet'
        WHEN v_workpiece.source_kind='crafted_product' THEN 'crafted_product'
        WHEN v_workpiece.source_kind='product_set' THEN 'product_set'
        ELSE 'production'
      END
    )
    ON CONFLICT(workpiece_id) DO UPDATE
      SET stock_status='in_stock',source_kind=EXCLUDED.source_kind,updated_at=now()
    RETURNING id INTO v_stock_id;
  ELSIF p_result<>'passed' THEN
    UPDATE public.finished_goods_stock SET stock_status='removed',updated_at=now()
    WHERE workpiece_id=p_workpiece_id AND stock_status='in_stock';
  END IF;

  UPDATE public.production_rework_cases
  SET status=CASE WHEN p_result='passed' THEN 'closed' ELSE 'failed_recheck' END,
      closed_at=now(),updated_at=now()
  WHERE workpiece_id=p_workpiece_id AND status='awaiting_recheck';

  RETURN jsonb_build_object(
    'success',true,'workpiece_id',p_workpiece_id,'qc_result',p_result,
    'stock_added',p_result='passed' AND v_workpiece.source_kind NOT IN ('bouquet_component','product_set_component') AND NOT v_is_product_set_child,
    'stock_id',v_stock_id
  );
END;
$function$


REVOKE ALL ON FUNCTION private.calculate_production_rework_plan(bigint,bigint,integer) FROM PUBLIC,anon;
REVOKE ALL ON FUNCTION private.approve_production_rework(bigint,bigint,integer,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION private.calculate_production_rework_plan(bigint,bigint,integer) TO authenticated;
GRANT EXECUTE ON FUNCTION private.approve_production_rework(bigint,bigint,integer,text) TO authenticated;
REVOKE ALL ON FUNCTION public.preview_production_rework(bigint,bigint,integer) FROM PUBLIC,anon;
REVOKE ALL ON FUNCTION public.approve_production_rework(bigint,bigint,integer,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.preview_production_rework(bigint,bigint,integer) TO authenticated;
GRANT EXECUTE ON FUNCTION public.approve_production_rework(bigint,bigint,integer,text) TO authenticated;
