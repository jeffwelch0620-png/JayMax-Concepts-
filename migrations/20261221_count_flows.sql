-- Night counts by prep flow (Jeff 2026-12-20: the nightly Bulk count covers Bulk items only; salad
-- items go to the Salad Bar flow). A prep count may name a track in its sealed review
-- (review_snapshot body.track); without one it covers the whole store, as before. A dated draft and a
-- scheduled Bulk request now take the previous night's latest count that covers their track (a
-- whole-store count or one for that track), matching prep_day_tasks.counts in the backend, so a
-- later Salad Bar count never stands in for the Bulk count. Only these two guards change; the
-- count's own scope check (prep_observations) already holds the lines to its declared scope.
-- Existing rows are unchanged. No stock, purchase or accounting writes.
-- Apply after 20261007_prep_day_tasks.sql and 20261030_bulk_supply.sql.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- From 20261007_prep_day_tasks.sql, with the track-aware count selection.
CREATE OR REPLACE FUNCTION prep_inventory.guard_day_version() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE identity prep_inventory.day_lists; observed prep_inventory.observations;
BEGIN
 SELECT * INTO identity FROM prep_inventory.day_lists WHERE id=NEW.list_id;
 IF NEW.created_xid<>pg_current_xact_id() OR (NEW.review_snapshot->>'store_id') IS DISTINCT FROM NEW.store_id
 OR (NEW.review_snapshot->>'prep_date')::date IS DISTINCT FROM identity.prep_date
 OR (NEW.review_snapshot->>'track') IS DISTINCT FROM identity.track
 OR (NEW.review_snapshot->>'base_revision')::integer IS DISTINCT FROM NEW.revision-1
 OR (NEW.review_snapshot->'inputs'->>'track') IS DISTINCT FROM identity.track
 OR (NEW.review_snapshot->'inputs'->>'day_group') IS DISTINCT FROM NEW.day_group
 OR (NEW.review_snapshot->'inputs'->>'count_event_id')::uuid IS DISTINCT FROM NEW.count_event_id
 OR (NEW.review_snapshot->'inputs'->>'note') IS DISTINCT FROM NEW.note
 OR (NEW.review_snapshot->>'status') IS DISTINCT FROM 'draft'
 OR (NEW.review_snapshot->>'execution_ready')::boolean IS DISTINCT FROM false
 OR jsonb_typeof(NEW.review_snapshot->'tasks') IS DISTINCT FROM 'array'
 OR jsonb_typeof(NEW.review_snapshot->'inputs'->'overrides') IS DISTINCT FROM 'array'
 THEN RAISE EXCEPTION 'Dated draft needs matching sealed review evidence'; END IF;
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(NEW.review_snapshot->'inputs'->'overrides') o
   WHERE coalesce(length(btrim(o->>'reason')),0)=0 OR coalesce(o->>'kind','') NOT IN ('omit','target_par','fixed_quantity')
    OR (o->>'kind'='omit' AND o->>'quantity' IS NOT NULL)
    OR (o->>'kind'<>'omit' AND (o->>'quantity' IS NULL OR (o->>'quantity')::numeric<0
      OR (o->>'quantity')::numeric IN ('NaN'::numeric,'Infinity'::numeric,'-Infinity'::numeric))))
 OR jsonb_array_length(NEW.review_snapshot->'inputs'->'overrides')<>(SELECT count(DISTINCT o->>'planning_version_id') FROM jsonb_array_elements(NEW.review_snapshot->'inputs'->'overrides') o)
 THEN RAISE EXCEPTION 'Day overrides require unique planning identities and reviewed quantities/reasons'; END IF;
 IF NEW.count_event_id IS NOT NULL THEN
  SELECT * INTO observed FROM prep_inventory.observations WHERE id=NEW.count_event_id;
  IF observed.purpose<>'count' OR observed.kind='void' OR observed.business_date<>identity.prep_date-1
  OR EXISTS(SELECT 1 FROM prep_inventory.observations WHERE predecessor_id=observed.id)
  OR coalesce(observed.review_snapshot->'body'->>'track',identity.track) IS DISTINCT FROM identity.track
  OR observed.id IS DISTINCT FROM (SELECT o.id FROM prep_inventory.observations o WHERE o.store_id=NEW.store_id
     AND o.purpose='count' AND o.business_date=identity.prep_date-1 AND o.kind<>'void'
     AND coalesce(o.review_snapshot->'body'->>'track',identity.track)=identity.track
     AND NOT EXISTS(SELECT 1 FROM prep_inventory.observations c WHERE c.predecessor_id=o.id) ORDER BY o.performed_at DESC,o.id LIMIT 1)
  THEN RAISE EXCEPTION 'Dated draft requires a current prior-day prep count'; END IF;
 END IF;
 INSERT INTO public.store_state(store_id,revision) VALUES(NEW.store_id,1)
 ON CONFLICT(store_id) DO UPDATE SET revision=store_state.revision+1,updated_at=now();
 RETURN NEW;
END $$;

-- From 20261030_bulk_supply.sql, with the track-aware count selection.
-- A scheduled request uses the requester's latest current count covering Bulk from the night before the run.
CREATE OR REPLACE FUNCTION prep_inventory.guard_bulk_request() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE latest uuid;
BEGIN
 IF NEW.kind = 'scheduled' THEN
  SELECT o.id INTO latest FROM prep_inventory.observations o WHERE o.store_id = NEW.store_id AND o.purpose = 'count'
   AND o.business_date = NEW.run_date - 1 AND o.kind <> 'void'
   AND coalesce(o.review_snapshot->'body'->>'track', 'bulk') = 'bulk'
   AND NOT EXISTS (SELECT 1 FROM prep_inventory.observations c WHERE c.predecessor_id = o.id)
   ORDER BY o.performed_at DESC, o.id LIMIT 1;
  IF latest IS DISTINCT FROM NEW.count_event_id THEN RAISE EXCEPTION 'Use the latest prep count from the night before the Bulk run'; END IF;
  IF EXISTS (SELECT 1 FROM prep_inventory.bulk_requests r WHERE r.store_id = NEW.store_id AND r.run_date = NEW.run_date AND r.kind = 'scheduled'
     AND NOT EXISTS (SELECT 1 FROM prep_inventory.bulk_events e WHERE e.request_id = r.id AND e.action = 'cancel'))
  THEN RAISE EXCEPTION 'This Bulk run already has a request from this store; cancel it before sending another'; END IF;
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION prep_inventory.guard_day_version() FROM PUBLIC;
REVOKE ALL ON FUNCTION prep_inventory.guard_bulk_request() FROM PUBLIC;
COMMIT;
