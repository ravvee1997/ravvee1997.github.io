UPDATE public.production_workpieces w
SET stock_decision_status='pending_owner_decision',
    stock_status=CASE WHEN w.qc_status='passed' THEN 'eligible' ELSE w.stock_status END,
    updated_at=now()
FROM public.production_orders po
JOIN public.orders o ON o.id=po.order_id
WHERE w.production_order_id=po.id AND o.status='canceled'
  AND w.workpiece_status='completed'
  AND w.source_kind NOT IN ('bouquet_component','product_set_component')
  AND w.stock_decision_status='not_required'
  AND NOT EXISTS (SELECT 1 FROM public.product_set_workpiece_components child WHERE child.component_workpiece_id=w.id)
  AND NOT EXISTS (SELECT 1 FROM public.finished_goods_stock f WHERE f.workpiece_id=w.id AND f.stock_status IN ('reserved','sold'));

UPDATE public.finished_goods_stock f
SET stock_status='pending_owner_decision',updated_at=now()
FROM public.production_workpieces w
JOIN public.production_orders po ON po.id=w.production_order_id
JOIN public.orders o ON o.id=po.order_id
WHERE f.workpiece_id=w.id AND o.status='canceled'
  AND w.stock_decision_status='pending_owner_decision' AND f.stock_status='in_stock';

UPDATE public.production_replacement_plans p
SET completed_workpieces=COALESCE(x.completed_count,0),
    pending_stock_decision_workpiece_ids=COALESCE(x.pending_ids,ARRAY[]::bigint[]),
    status=CASE WHEN COALESCE(cardinality(x.pending_ids),0)>0 THEN 'pending_review' ELSE p.status END,
    updated_at=now()
FROM (
  SELECT po.order_id,count(w.id)::integer AS completed_count,
    COALESCE(array_agg(w.id ORDER BY w.id),ARRAY[]::bigint[]) AS pending_ids
  FROM public.production_orders po
  LEFT JOIN public.production_workpieces w
    ON w.production_order_id=po.id AND w.stock_decision_status='pending_owner_decision'
  GROUP BY po.order_id
) x
WHERE p.source_order_id=x.order_id;
