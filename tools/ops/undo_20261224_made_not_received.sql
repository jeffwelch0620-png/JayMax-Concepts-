-- Undo of migrations/20261224_made_not_received.sql. Not a migration: run it by hand, only to take that one back.
-- The app works with or without the migration, so either can go first. The four replaced functions go back to their
-- earlier text, with any pinned search_path kept. No record is lost: if anything was received, thrown out or sent
-- with the new amounts, the table is kept under another name and the new columns stay (the app no longer reads them).
-- Applying the migration again starts a new, empty table: what was already received shows as not received until it is
-- recorded again, or the kept rows are copied back.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TEMP TABLE made_not_received_settings ON COMMIT DROP AS
SELECT p.oid::regprocedure AS fn, s.setting
FROM pg_proc p CROSS JOIN LATERAL unnest(coalesce(p.proconfig, '{}'::text[])) AS s(setting)
WHERE p.oid IN ('prep_inventory.guard_bulk_request_line()'::regprocedure, 'prep_inventory.guard_bulk_event_line()'::regprocedure,
                'prep_inventory.bulk_requested_base(text, date, uuid)'::regprocedure, 'prep_inventory.guard_bulk_release()'::regprocedure);

-- From 20261105_bulk_daily_pars.sql, 20261030_bulk_supply.sql and 20261030_bulk_release_coverage.sql, unchanged.
CREATE OR REPLACE FUNCTION prep_inventory.guard_bulk_request_line() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE parent prep_inventory.bulk_requests; plan prep_inventory.planning_versions; counted numeric; factor numeric; target numeric;
BEGIN
 SELECT * INTO parent FROM prep_inventory.bulk_requests WHERE id = NEW.request_id;
 IF parent.created_xid <> pg_current_xact_id() THEN RAISE EXCEPTION 'A sent Bulk request cannot gain lines'; END IF;
 IF (SELECT identity_key FROM prep_inventory.products WHERE id = NEW.product_id)
    IS DISTINCT FROM (SELECT identity_key FROM prep_inventory.products WHERE id = NEW.maker_product_id)
 THEN RAISE EXCEPTION 'The maker''s item must be the same prepared item'; END IF;
 IF NOT EXISTS (SELECT 1 FROM prep_inventory.planning_versions p WHERE p.store_id = NEW.maker_store_id AND p.product_id = NEW.maker_product_id
    AND p.active AND p.track = 'bulk' AND p.schedule = 'daily' AND NOT EXISTS (SELECT 1 FROM prep_inventory.planning_versions q WHERE q.product_id = p.product_id AND q.revision > p.revision))
 THEN RAISE EXCEPTION 'The maker has no active to-par Bulk plan for this item'; END IF;
 IF parent.kind = 'spot' THEN
  IF NEW.planning_version_id IS NOT NULL OR NEW.factor IS NOT NULL OR NEW.target_par IS NOT NULL OR NEW.counted_base_quantity IS NOT NULL
     OR NEW.requested_base_quantity <= 0 OR coalesce(length(btrim(NEW.reason)), 0) = 0
  THEN RAISE EXCEPTION 'A spot request line is a positive amount with a reason'; END IF;
  RETURN NEW;
 END IF;
 SELECT * INTO plan FROM prep_inventory.planning_versions WHERE id = NEW.planning_version_id;
 IF plan.id IS NULL OR plan.store_id <> NEW.store_id OR plan.product_id <> NEW.product_id OR NOT plan.active OR plan.track <> 'bulk'
    OR plan.schedule <> 'daily'
    OR EXISTS (SELECT 1 FROM prep_inventory.planning_versions q WHERE q.product_id = plan.product_id AND q.revision > plan.revision)
 THEN RAISE EXCEPTION 'A scheduled request line needs the item''s current Bulk par'; END IF;
 SELECT base_units_per_source_unit INTO factor FROM prep_inventory.unit_profiles WHERE id = plan.unit_profile_id;
 target := prep_inventory.bulk_run_target(plan, parent.run_date, prep_inventory.bulk_par_mode(parent.store_id));
 IF target IS NULL THEN RAISE EXCEPTION 'Enter daily pars for this Bulk item before requesting it'; END IF;
 SELECT base_quantity INTO counted FROM prep_inventory.count_observations WHERE event_id = parent.count_event_id AND product_id = NEW.product_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'Count this item before requesting it; a missing count is not zero'; END IF;
 IF NEW.factor IS DISTINCT FROM factor OR NEW.target_par IS DISTINCT FROM target OR NEW.counted_base_quantity IS DISTINCT FROM counted
    OR NEW.requested_base_quantity IS DISTINCT FROM greatest(target * factor - counted, 0) OR NEW.reason IS NOT NULL
 THEN RAISE EXCEPTION 'A scheduled request is par minus counted on hand'; END IF;
 RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION prep_inventory.guard_bulk_event_line() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE event prep_inventory.bulk_events; sent numeric;
BEGIN
 SELECT * INTO event FROM prep_inventory.bulk_events WHERE id = NEW.event_id;
 IF event.created_xid <> pg_current_xact_id() OR event.request_id <> NEW.request_id THEN RAISE EXCEPTION 'A signed Bulk step cannot gain lines'; END IF;
 IF event.action = 'cancel' THEN RAISE EXCEPTION 'A cancellation has no lines'; END IF;
 IF event.action = 'fulfill' AND NEW.base_quantity + NEW.held_base_quantity > 0 AND coalesce(length(btrim(NEW.packaging)), 0) = 0 THEN RAISE EXCEPTION 'Sign off the packaging of each item made'; END IF;
 IF event.action = 'accept' THEN
  IF NEW.packaging IS NOT NULL OR NEW.held_base_quantity <> 0 THEN RAISE EXCEPTION 'Packaging and held amounts are signed off by the maker'; END IF;
  SELECT l.base_quantity INTO sent FROM prep_inventory.bulk_event_lines l JOIN prep_inventory.bulk_events e ON e.id = l.event_id
   WHERE e.request_id = NEW.request_id AND e.action = 'fulfill' AND l.ordinal = NEW.ordinal;
  IF NEW.base_quantity > coalesce(sent, 0) THEN RAISE EXCEPTION 'Accepted more than was sent'; END IF;
 END IF;
 RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION prep_inventory.bulk_requested_base(maker text, run date, product uuid) RETURNS numeric LANGUAGE sql STABLE AS $$
 SELECT coalesce(sum(l.requested_base_quantity), 0) FROM prep_inventory.bulk_request_lines l
  JOIN prep_inventory.bulk_requests r ON r.id = l.request_id
  WHERE r.maker_store_id = maker AND r.run_date = run AND r.kind = 'scheduled' AND l.maker_product_id = product
   AND NOT EXISTS (SELECT 1 FROM prep_inventory.bulk_events e WHERE e.request_id = r.id AND e.action = 'cancel')
$$;

CREATE OR REPLACE FUNCTION prep_inventory.guard_bulk_release() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE identity prep_inventory.day_lists; missing text;
BEGIN
 IF NEW.action <> 'release' THEN RETURN NEW; END IF;
 SELECT * INTO identity FROM prep_inventory.day_lists WHERE id = NEW.list_id;
 IF identity.track <> 'bulk' THEN RETURN NEW; END IF;
 SELECT string_agg(l.maker_product_id::text, ', ') INTO missing FROM (
   SELECT l.maker_product_id, sum(l.requested_base_quantity) AS asked FROM prep_inventory.bulk_request_lines l
    JOIN prep_inventory.bulk_requests r ON r.id = l.request_id
    WHERE r.maker_store_id = identity.store_id AND r.run_date = identity.prep_date AND r.kind = 'scheduled'
     AND NOT EXISTS (SELECT 1 FROM prep_inventory.bulk_events e WHERE e.request_id = r.id AND e.action = 'cancel')
    GROUP BY l.maker_product_id) l
  WHERE l.asked > 0 AND NOT EXISTS (SELECT 1 FROM prep_inventory.day_tasks t WHERE t.version_id = NEW.draft_version_id
   AND t.product_id = l.maker_product_id AND t.included AND t.planned_base_quantity >= l.asked);
 IF missing IS NOT NULL THEN RAISE EXCEPTION 'Another store''s Bulk request is not covered by this run'; END IF;
 RETURN NEW;
END $$;

DO $$
DECLARE c record;
BEGIN
 FOR c IN SELECT fn, split_part(setting, '=', 1) AS name, substr(setting, strpos(setting, '=') + 1) AS value FROM made_not_received_settings LOOP
  EXECUTE format('ALTER FUNCTION %s SET %I TO %s', c.fn, c.name, c.value);
 END LOOP;
END $$;

DROP TRIGGER guard_bulk_arrival ON prep_inventory.bulk_events;
DROP FUNCTION prep_inventory.guard_bulk_arrival();
DROP TRIGGER guard_bulk_held_move ON prep_inventory.bulk_held_moves;
DROP FUNCTION prep_inventory.guard_bulk_held_move();
DROP FUNCTION prep_inventory.bulk_not_received_for_run(text, uuid, timestamptz, date);
DROP FUNCTION prep_inventory.bulk_not_received(timestamptz);

DO $$
DECLARE kept text := 'bulk_held_moves_kept_' || to_char(clock_timestamp(), 'YYYYMMDDHH24MISS');
BEGIN
 IF EXISTS (SELECT 1 FROM prep_inventory.bulk_held_moves) THEN
  EXECUTE format('ALTER TABLE prep_inventory.bulk_held_moves RENAME TO %I', kept);
  EXECUTE format('ALTER INDEX prep_inventory.bulk_held_moves_line RENAME TO %I', kept || '_line');
 ELSE
  DROP TABLE prep_inventory.bulk_held_moves;
 END IF;
 IF NOT EXISTS (SELECT 1 FROM prep_inventory.bulk_request_lines WHERE not_received_base_quantity IS NOT NULL) THEN
  ALTER TABLE prep_inventory.bulk_request_lines DROP COLUMN not_received_base_quantity;
 END IF;
 IF NOT EXISTS (SELECT 1 FROM prep_inventory.bulk_events WHERE arrived_at IS NOT NULL OR not_in_count_at IS NOT NULL) THEN
  ALTER TABLE prep_inventory.bulk_events DROP COLUMN arrived_at, DROP COLUMN not_in_count_at;
 END IF;
END $$;

COMMIT;
