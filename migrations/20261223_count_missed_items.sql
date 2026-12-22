-- An item the closer could not count can get its number the next morning, on the same count (Jeff
-- 2026-12-22, his "Build it"). A saved count names what was not counted (review_snapshot not_counted, each
-- with a reason) and leaves it out of its scope. Until now a correction had to keep that scope, so the
-- item needed a whole new count.
--
-- Only seal_observation changes, from migrations/20261005_prep_observations.sql, and only its last rule: a
-- correction may add items that its predecessor names as not counted. It cannot add any other item, take one
-- away, or change a number, container or place already on the count. Every other rule is copied unchanged.
-- Until this is applied the backend refuses the step (prep_observations.missed_installed).
-- Existing rows are unchanged. No stock, purchase or accounting writes.
-- Apply after 20261005_prep_observations.sql.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- Replacing a function drops a search_path pinned on it (supabase/pending/20261210_03_pin_function_search_path.sql),
-- so whatever is pinned now is put back below.
DO $$ BEGIN
 PERFORM set_config('count_missed.search_path', coalesce((SELECT substr(c, length('search_path=')+1) FROM pg_proc f, unnest(f.proconfig) c
  WHERE f.oid='prep_inventory.seal_observation()'::regprocedure AND c LIKE 'search_path=%'), ''), true);
END $$;

CREATE OR REPLACE FUNCTION prep_inventory.seal_observation() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE actual jsonb; line jsonb; n integer; source prep_inventory.batch_events; scope jsonb; prior jsonb;
BEGIN
 IF NEW.review_snapshot->>'purpose' IS DISTINCT FROM NEW.purpose OR NEW.review_snapshot->>'kind' IS DISTINCT FROM NEW.kind
 OR (NEW.review_snapshot->>'revision')::integer IS DISTINCT FROM NEW.revision
 OR (NEW.review_snapshot->>'predecessor_id')::uuid IS DISTINCT FROM NEW.predecessor_id
 OR (NEW.kind<>'initial' AND (NEW.review_snapshot->>'root_id')::uuid IS DISTINCT FROM NEW.root_id)
 OR (NEW.review_snapshot->>'performed_at')::timestamptz IS DISTINCT FROM NEW.performed_at
 OR (NEW.review_snapshot->>'business_date')::date IS DISTINCT FROM NEW.business_date
 OR NEW.review_snapshot->>'timezone_name' IS DISTINCT FROM NEW.timezone_name
 OR NEW.review_snapshot->>'reason' IS DISTINCT FROM NEW.reason
 OR NEW.review_snapshot->'cost' IS DISTINCT FROM '{"status":"not_calculated","amount":null}'::jsonb
 THEN RAISE EXCEPTION 'Observation header differs from its reviewed facts'; END IF;
 IF NEW.purpose='waste' THEN
  SELECT coalesce(jsonb_agg(jsonb_build_object('side',side,'raw_item_code',raw_item_code,'product_id',product_id,'base_unit',base_unit,
    'source_batch_id',source_batch_id,'quantity',quantity::text,'reverses_movement_id',reverses_movement_id) ORDER BY ordinal),'[]'::jsonb)
   INTO actual FROM prep_inventory.waste_movements WHERE event_id=NEW.id;
  IF actual IS DISTINCT FROM NEW.review_snapshot->'movements' THEN RAISE EXCEPTION 'Waste movements differ from reviewed quantities'; END IF;
  IF NEW.kind='void' THEN
   IF EXISTS(SELECT 1 FROM prep_inventory.waste_movements WHERE event_id=NEW.id AND side='apply') THEN RAISE EXCEPTION 'Void cannot apply waste'; END IF;
  ELSE
   IF NEW.review_snapshot->'body'->'already_included_in_batch' IS DISTINCT FROM 'false'::jsonb
    OR NEW.review_snapshot->'body'->>'measurement_basis' IS DISTINCT FROM 'measured'
    OR (NEW.review_snapshot->>'baseQuantity')::numeric IS DISTINCT FROM (NEW.review_snapshot->'body'->>'quantity')::numeric*(NEW.review_snapshot->>'factor')::numeric
   THEN RAISE EXCEPTION 'Waste must be separate measured loss with a verified conversion'; END IF;
   SELECT count(*) INTO n FROM prep_inventory.waste_movements WHERE event_id=NEW.id AND side='apply'
    AND (raw_item_code,product_id,base_unit,source_batch_id) IS NOT DISTINCT FROM (NEW.raw_item_code,NEW.product_id,NEW.base_unit,NEW.source_batch_id)
    AND quantity=-(NEW.review_snapshot->>'baseQuantity')::numeric;
   IF n<>1 OR (SELECT count(*) FROM prep_inventory.waste_movements WHERE event_id=NEW.id AND side='apply')<>1 THEN RAISE EXCEPTION 'Waste requires one exact withdrawal'; END IF;
   IF NEW.product_id IS NOT NULL THEN
    SELECT * INTO source FROM prep_inventory.batch_events WHERE id=NEW.source_batch_id;
    IF source.kind='void' OR source.performed_at>NEW.performed_at THEN RAISE EXCEPTION 'Waste source must be produced before waste'; END IF;
    IF (NEW.review_snapshot->>'factor')::numeric IS DISTINCT FROM (SELECT u.base_units_per_source_unit FROM prep_inventory.unit_profiles u
       JOIN prep_inventory.product_versions v ON v.id=u.product_version_id
       WHERE u.id=(NEW.review_snapshot->'body'->>'profile_id')::uuid AND u.product_version_id=(NEW.review_snapshot->'body'->>'product_version_id')::uuid
        AND u.store_id=NEW.store_id AND v.product_id=NEW.product_id AND v.base_unit=NEW.base_unit)
    THEN RAISE EXCEPTION 'Waste unit must match the frozen prepared profile'; END IF;
   END IF;
  END IF;
  IF (SELECT count(*) FROM prep_inventory.waste_movements WHERE event_id=NEW.id AND side='reverse')<>
   (SELECT count(*) FROM prep_inventory.waste_movements WHERE event_id=NEW.predecessor_id AND side='apply')
   OR EXISTS(SELECT 1 FROM prep_inventory.waste_movements m LEFT JOIN prep_inventory.waste_movements prior_m ON prior_m.id=m.reverses_movement_id
    WHERE m.event_id=NEW.id AND m.side='reverse' AND (prior_m.id IS NULL OR prior_m.event_id IS DISTINCT FROM NEW.predecessor_id OR prior_m.side<>'apply'
    OR (m.raw_item_code,m.product_id,m.base_unit,m.source_batch_id,m.quantity) IS DISTINCT FROM
       (prior_m.raw_item_code,prior_m.product_id,prior_m.base_unit,prior_m.source_batch_id,-prior_m.quantity)))
   THEN RAISE EXCEPTION 'Waste correction must exactly reverse its predecessor'; END IF;
  PERFORM prep_inventory.assert_lot_allocations(NEW.store_id);
 ELSE
  SELECT coalesce(jsonb_agg(jsonb_build_object('line_number',line_number,'product_id',product_id,'product_version_id',product_version_id,
    'profile_id',profile_id,'base_unit',base_unit,'quantity',quantity::text,'factor',factor::text,'base_quantity',base_quantity::text,'evidence',evidence) ORDER BY line_number),'[]'::jsonb)
    INTO actual FROM prep_inventory.count_observations WHERE event_id=NEW.id;
  IF actual IS DISTINCT FROM NEW.review_snapshot->'lines' THEN RAISE EXCEPTION 'Physical prep observations differ from reviewed quantities'; END IF;
  IF NEW.kind='void' THEN
   IF jsonb_array_length(actual)<>0 THEN RAISE EXCEPTION 'Void cannot add physical counts'; END IF;
  ELSE
   IF NEW.review_snapshot->'body'->'complete_scope_confirmed' IS DISTINCT FROM 'true'::jsonb
    THEN RAISE EXCEPTION 'Physical prep scope must be explicitly confirmed'; END IF;
   SELECT coalesce(jsonb_agg(product_id::text ORDER BY product_id::text),'[]'::jsonb) INTO scope FROM prep_inventory.count_observations WHERE event_id=NEW.id;
   IF scope IS DISTINCT FROM NEW.review_snapshot->'scope' OR jsonb_array_length(scope)=0 THEN RAISE EXCEPTION 'Count scope must be complete and nonempty'; END IF;
   IF EXISTS(SELECT 1 FROM prep_inventory.count_observations c JOIN prep_inventory.unit_profiles u ON u.id=c.profile_id
    WHERE c.event_id=NEW.id AND c.factor IS DISTINCT FROM u.base_units_per_source_unit) THEN RAISE EXCEPTION 'Count factor differs from frozen profile'; END IF;
  END IF;
  IF NEW.predecessor_id IS NOT NULL THEN
   SELECT review_snapshot INTO prior FROM prep_inventory.observations WHERE id=NEW.predecessor_id;
   IF NEW.review_snapshot->'scope' IS DISTINCT FROM prior->'scope' THEN
    -- The one way a correction's scope changes: items the closer could not count get their number later.
    IF NEW.kind<>'replacement' OR NOT (NEW.review_snapshot->'scope' @> (prior->'scope'))
     OR EXISTS(SELECT 1 FROM jsonb_array_elements_text(NEW.review_snapshot->'scope') s(id) WHERE NOT ((prior->'scope') ? s.id)
      AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(coalesce(prior->'not_counted','[]'::jsonb)) m WHERE m->>'product_id'=s.id))
    THEN RAISE EXCEPTION 'Count correction must retain original scope'; END IF;
    -- What stays uncounted is what was uncounted before, less the items that now have a number.
    IF coalesce(NEW.review_snapshot->'not_counted','[]'::jsonb) IS DISTINCT FROM
     (SELECT coalesce(jsonb_agg(m.value ORDER BY m.ordinality),'[]'::jsonb) FROM jsonb_array_elements(coalesce(prior->'not_counted','[]'::jsonb)) WITH ORDINALITY m
       WHERE NOT ((NEW.review_snapshot->'scope') ? (m.value->>'product_id')))
    THEN RAISE EXCEPTION 'Items still not counted must stay on the count with their reason'; END IF;
    -- Every number already on the count stays exactly as it was, place by place.
    IF EXISTS(SELECT 1 FROM jsonb_array_elements(prior->'lines') p WHERE NOT EXISTS(
      SELECT 1 FROM jsonb_array_elements(NEW.review_snapshot->'lines') l WHERE l-'line_number'=p-'line_number'))
     OR EXISTS(SELECT 1 FROM jsonb_each(coalesce(prior->'zones','{}'::jsonb)) z WHERE NEW.review_snapshot->'zones'->z.key IS DISTINCT FROM z.value)
     OR NEW.review_snapshot->>'zone_layout_id' IS DISTINCT FROM prior->>'zone_layout_id'
     OR NEW.review_snapshot->'body'->>'track' IS DISTINCT FROM prior->'body'->>'track'
    THEN RAISE EXCEPTION 'Adding a missed item cannot change another count'; END IF;
   END IF;
  END IF;
 END IF;
 RETURN NULL;
END $$;
DO $$ BEGIN
 IF current_setting('count_missed.search_path')<>'' THEN
  EXECUTE 'ALTER FUNCTION prep_inventory.seal_observation() SET search_path TO '||current_setting('count_missed.search_path');
 END IF;
END $$;
REVOKE ALL ON FUNCTION prep_inventory.seal_observation() FROM PUBLIC;
COMMIT;
