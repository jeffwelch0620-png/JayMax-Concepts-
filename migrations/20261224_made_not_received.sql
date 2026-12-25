-- "Made, not received" (Jeff 2026-12-24: "Berts Bulk Stock or other Bert's stock held at Rudds should not be on
-- Rudds ledger anywhere. I want that to be a storage location within Berts flows"). What the Bulk kitchen signed off
-- for another store and that store hasn't received yet is the owner's stock in a place of its own. It is worked out
-- from the sign-offs, so nobody counts it:
--   made for the store (sent + held) - received - thrown out.
--   1. bulk_held_moves: the owner receives held stock in parts, any amount, any number of times, or records it
--      thrown out or missing. A mistake is taken back with a new record. Append-only.
--   2. When a delivery comes short, the owner says how much of the rest is still at the Bulk kitchen (the acceptance
--      line's held amount, always 0 until now), and whether it arrived before the last count (arrived_at).
--   3. A scheduled request is par - counted on site - made, not received. Day 1 is the day it was made; from day 7 it
--      no longer counts toward need.
--   4. The maker's dated Bulk list no longer carries other stores' requests: those are on the Bulk prep sheet, and
--      never the maker's own production.
-- Sign-offs from before Dec 22 2026 are practice runs and are left out.
-- Replaces guard_bulk_request_line() from 20261105_bulk_daily_pars.sql, and guard_bulk_event_line(),
-- bulk_requested_base(text, date, uuid) and guard_bulk_release() from 20261030_bulk_supply.sql and
-- 20261030_bulk_release_coverage.sql. Any per-function settings (the pinned search_path on staging) are put back.
-- Deploy the app that reads it first, then apply: until then the app reads as before, while an older app on this
-- schema can't save a maker's dated Bulk list for a run that has another store's request.
-- Apply after 20261222_maker_copies_uncounted.sql. Changes no rows and seeds nothing.
-- Undo: tools/ops/undo_20261224_made_not_received.sql.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TEMP TABLE made_not_received_settings ON COMMIT DROP AS
SELECT p.oid::regprocedure AS fn, s.setting
FROM pg_proc p CROSS JOIN LATERAL unnest(coalesce(p.proconfig, '{}'::text[])) AS s(setting)
WHERE p.oid IN ('prep_inventory.guard_bulk_request_line()'::regprocedure, 'prep_inventory.guard_bulk_event_line()'::regprocedure,
                'prep_inventory.bulk_requested_base(text, date, uuid)'::regprocedure, 'prep_inventory.guard_bulk_release()'::regprocedure);

-- NULL on a request sent before this, or by an older version of the app: its amount is par minus counted.
ALTER TABLE prep_inventory.bulk_request_lines ADD COLUMN IF NOT EXISTS not_received_base_quantity numeric
 CHECK (not_received_base_quantity >= 0 AND not_received_base_quantity NOT IN ('NaN'::numeric, 'Infinity'::numeric));
-- When an accepted delivery got here, if that was before it was checked in. NULL: when it was checked in.
ALTER TABLE prep_inventory.bulk_events ADD COLUMN IF NOT EXISTS arrived_at timestamptz CHECK (arrived_at IS NULL OR action = 'accept');
-- The count it was said not to be in: it wasn't here for that one, so nor for any before it.
ALTER TABLE prep_inventory.bulk_events ADD COLUMN IF NOT EXISTS not_in_count_at timestamptz CHECK (not_in_count_at IS NULL OR (action = 'accept' AND arrived_at IS NULL));

CREATE TABLE prep_inventory.bulk_held_moves (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 request_id uuid NOT NULL,
 ordinal integer NOT NULL,
 store_id text NOT NULL,                  -- the store that owns the stock
 action text NOT NULL CHECK (action IN ('received', 'thrown_out', 'taken_back')),
 base_quantity numeric NOT NULL CHECK (base_quantity > 0 AND base_quantity NOT IN ('NaN'::numeric, 'Infinity'::numeric)),
 reason text CHECK (reason IN ('past_date', 'spoiled', 'missing', 'other')),
 takes_back uuid UNIQUE REFERENCES prep_inventory.bulk_held_moves(id),
 performed_at timestamptz NOT NULL,       -- when it got here or was thrown out
 not_in_count_at timestamptz CHECK (not_in_count_at IS NULL OR action = 'received'),   -- as on bulk_events
 note text CHECK (note IS NULL OR length(btrim(note)) > 0),
 actor text NOT NULL,
 recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 request_key uuid NOT NULL,
 request_fingerprint bytea NOT NULL CHECK (octet_length(request_fingerprint) = 32),
 UNIQUE (request_key, request_id, ordinal),
 CHECK ((action = 'thrown_out') = (reason IS NOT NULL)),
 CHECK ((action = 'taken_back') = (takes_back IS NOT NULL)),
 FOREIGN KEY (request_id, ordinal) REFERENCES prep_inventory.bulk_request_lines(request_id, ordinal),
 FOREIGN KEY (request_id, store_id) REFERENCES prep_inventory.bulk_requests(id, store_id)
);
CREATE INDEX bulk_held_moves_line ON prep_inventory.bulk_held_moves(request_id, ordinal);

-- Every signed-off line and what is left of it, for its owner. movable: at the Bulk kitchen and free to receive or
-- throw out. waiting: sent, not checked in yet. for_need: what the owner had there as of its count (counted_at), so
-- something that got here after that count, and so not in it, is still included. unsure: signed off before the count
-- and either not checked in, or checked in later with nobody saying the count hadn't got it (a paper count can be
-- typed in after the check-in). It is taken as being in the count and left out of for_need, so nothing is ever taken
-- off a store's need twice, and the app names it. Without a count for_need is what is left now.
CREATE FUNCTION prep_inventory.bulk_not_received(counted_at timestamptz) RETURNS TABLE (
 request_id uuid, ordinal integer, store_id text, maker_store_id text, product_id uuid, maker_product_id uuid, base_unit text, packaging text,
 made_on date, last_day date, signed_at timestamptz, movable numeric, waiting numeric, for_need numeric, unsure numeric)
LANGUAGE sql STABLE SET search_path = pg_catalog AS $$
 SELECT r.id, l.ordinal, r.store_id, r.maker_store_id, l.product_id, l.maker_product_id, l.base_unit, f.packaging, d.made_on, d.made_on + 6, fe.created_at,
  k.kept - m.gone, w.waiting,
  k.kept - m.gone + m.after_count + CASE WHEN c.late THEN w.waiting ELSE 0 END
   + CASE WHEN ae.id IS NOT NULL AND coalesce(ae.arrived_at, ae.created_at) > counted_at AND (c.late OR coalesce(ae.not_in_count_at >= counted_at, false)) THEN a.base_quantity ELSE 0 END,
  m.unsure + CASE WHEN c.late THEN 0 WHEN ae.id IS NULL THEN w.waiting
   WHEN coalesce(ae.arrived_at, ae.created_at) > counted_at AND NOT coalesce(ae.not_in_count_at >= counted_at, false) THEN a.base_quantity ELSE 0 END
 FROM prep_inventory.bulk_events fe
 JOIN prep_inventory.bulk_requests r ON r.id = fe.request_id
 JOIN prep_inventory.bulk_event_lines f ON f.event_id = fe.id
 JOIN prep_inventory.bulk_request_lines l ON l.request_id = f.request_id AND l.ordinal = f.ordinal
 LEFT JOIN prep_inventory.bulk_events ae ON ae.request_id = r.id AND ae.action = 'accept'
 LEFT JOIN prep_inventory.bulk_event_lines a ON a.event_id = ae.id AND a.ordinal = f.ordinal
 -- late: no count could have it, because it was signed off after it.
 CROSS JOIN LATERAL (SELECT counted_at IS NULL OR fe.created_at > counted_at AS late) c
 CROSS JOIN LATERAL (SELECT f.held_base_quantity + coalesce(a.held_base_quantity, 0) AS kept) k
 CROSS JOIN LATERAL (SELECT CASE WHEN ae.id IS NULL THEN f.base_quantity ELSE 0 END AS waiting) w
 CROSS JOIN LATERAL (SELECT coalesce(sum(x.base_quantity), 0) AS gone,
   coalesce(sum(x.base_quantity) FILTER (WHERE x.action = 'received' AND x.performed_at > counted_at AND (c.late OR coalesce(x.not_in_count_at >= counted_at, false))), 0) AS after_count,
   coalesce(sum(x.base_quantity) FILTER (WHERE x.action = 'received' AND x.performed_at > counted_at AND NOT c.late AND NOT coalesce(x.not_in_count_at >= counted_at, false)), 0) AS unsure
   FROM prep_inventory.bulk_held_moves x WHERE x.request_id = f.request_id AND x.ordinal = f.ordinal AND x.action <> 'taken_back'
    AND NOT EXISTS (SELECT 1 FROM prep_inventory.bulk_held_moves b WHERE b.takes_back = x.id)) m
 -- A run's Bulk is made on the run day, however late it is signed off, or the day it is signed off if that is earlier.
 -- An extra has only the day it was needed by, so it is made the day it is signed off, or the day before.
 CROSS JOIN LATERAL (SELECT (fe.created_at AT TIME ZONE 'America/New_York')::date AS on_day) s
 CROSS JOIN LATERAL (SELECT CASE WHEN r.kind = 'spot' AND s.on_day - r.run_date > 1 THEN s.on_day ELSE least(r.run_date, s.on_day) END AS made_on) d
 WHERE fe.action = 'fulfill' AND fe.created_at >= timestamptz '2026-12-22 00:00:00-05'
$$;

-- What the owner has made and not received for one item, for a Bulk run: nothing on day 7 or later that day.
CREATE FUNCTION prep_inventory.bulk_not_received_for_run(owner text, product uuid, counted_at timestamptz, run date) RETURNS numeric
LANGUAGE sql STABLE SET search_path = pg_catalog AS $$
 SELECT coalesce(sum(n.for_need), 0) FROM prep_inventory.bulk_not_received(counted_at) n
  WHERE n.store_id = owner AND n.product_id = product AND n.last_day > run
$$;

CREATE FUNCTION prep_inventory.guard_bulk_held_move() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE lot record; prior prep_inventory.bulk_held_moves;
BEGIN
 PERFORM 1 FROM prep_inventory.bulk_requests WHERE id = NEW.request_id FOR UPDATE;
 SELECT * INTO lot FROM prep_inventory.bulk_not_received(NULL) n WHERE n.request_id = NEW.request_id AND n.ordinal = NEW.ordinal;
 IF NOT FOUND OR lot.store_id <> NEW.store_id THEN RAISE EXCEPTION 'Only the store it was made for receives it, once the maker signed it off'; END IF;
 IF NEW.performed_at < lot.signed_at OR NEW.performed_at > clock_timestamp() THEN RAISE EXCEPTION 'It is received or thrown out after it was made, and not later than now'; END IF;
 IF NEW.action = 'taken_back' THEN
  SELECT * INTO prior FROM prep_inventory.bulk_held_moves WHERE id = NEW.takes_back;
  IF prior.action = 'taken_back' OR (prior.request_id, prior.ordinal, prior.base_quantity) IS DISTINCT FROM (NEW.request_id, NEW.ordinal, NEW.base_quantity)
  THEN RAISE EXCEPTION 'Take back the whole amount of one earlier record'; END IF;
 ELSIF NEW.base_quantity > lot.movable THEN RAISE EXCEPTION 'More than is left at the Bulk kitchen';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER guard_bulk_held_move BEFORE INSERT ON prep_inventory.bulk_held_moves
 FOR EACH ROW EXECUTE FUNCTION prep_inventory.guard_bulk_held_move();
CREATE TRIGGER immutable_fact BEFORE UPDATE OR DELETE ON prep_inventory.bulk_held_moves
 FOR EACH ROW EXECUTE FUNCTION purchasing.reject_fact_change();

CREATE FUNCTION prep_inventory.guard_bulk_arrival() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
 IF NEW.arrived_at IS NOT NULL AND (NEW.arrived_at > clock_timestamp() OR NEW.arrived_at <
   (SELECT created_at FROM prep_inventory.bulk_events WHERE request_id = NEW.request_id AND action = 'fulfill'))
 THEN RAISE EXCEPTION 'A delivery arrives after it was signed off, and not later than now'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER guard_bulk_arrival BEFORE INSERT ON prep_inventory.bulk_events
 FOR EACH ROW EXECUTE FUNCTION prep_inventory.guard_bulk_arrival();

-- As 20261030_bulk_supply.sql, except that the owner may say part of what was sent is still at the maker.
CREATE OR REPLACE FUNCTION prep_inventory.guard_bulk_event_line() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE event prep_inventory.bulk_events; sent numeric;
BEGIN
 SELECT * INTO event FROM prep_inventory.bulk_events WHERE id = NEW.event_id;
 IF event.created_xid <> pg_current_xact_id() OR event.request_id <> NEW.request_id THEN RAISE EXCEPTION 'A signed Bulk step cannot gain lines'; END IF;
 IF event.action = 'cancel' THEN RAISE EXCEPTION 'A cancellation has no lines'; END IF;
 IF event.action = 'fulfill' AND NEW.base_quantity + NEW.held_base_quantity > 0 AND coalesce(length(btrim(NEW.packaging)), 0) = 0 THEN RAISE EXCEPTION 'Sign off the packaging of each item made'; END IF;
 IF event.action = 'accept' THEN
  IF NEW.packaging IS NOT NULL THEN RAISE EXCEPTION 'Packaging is signed off by the maker'; END IF;
  SELECT l.base_quantity INTO sent FROM prep_inventory.bulk_event_lines l JOIN prep_inventory.bulk_events e ON e.id = l.event_id
   WHERE e.request_id = NEW.request_id AND e.action = 'fulfill' AND l.ordinal = NEW.ordinal;
  IF NEW.base_quantity + NEW.held_base_quantity > coalesce(sent, 0) THEN RAISE EXCEPTION 'Accepted more than was sent'; END IF;
 END IF;
 RETURN NEW;
END $$;

-- As 20261105_bulk_daily_pars.sql, except that a request also takes off what was made and not received.
CREATE OR REPLACE FUNCTION prep_inventory.guard_bulk_request_line() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE parent prep_inventory.bulk_requests; plan prep_inventory.planning_versions; counted numeric; factor numeric; target numeric; waiting numeric;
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
     OR NEW.not_received_base_quantity IS NOT NULL OR NEW.requested_base_quantity <= 0 OR coalesce(length(btrim(NEW.reason)), 0) = 0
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
 -- An older version of the app doesn't send it: the request is then par minus counted, as before.
 IF NEW.not_received_base_quantity IS NOT NULL THEN
  waiting := prep_inventory.bulk_not_received_for_run(NEW.store_id, NEW.product_id,
   (SELECT performed_at FROM prep_inventory.observations WHERE id = parent.count_event_id), parent.run_date);
  IF NEW.not_received_base_quantity IS DISTINCT FROM waiting THEN RAISE EXCEPTION 'What was made and not received changed; review a fresh preview'; END IF;
 END IF;
 IF NEW.factor IS DISTINCT FROM factor OR NEW.target_par IS DISTINCT FROM target OR NEW.counted_base_quantity IS DISTINCT FROM counted
    OR NEW.requested_base_quantity IS DISTINCT FROM greatest(target * factor - counted - coalesce(waiting, 0), 0) OR NEW.reason IS NOT NULL
 THEN RAISE EXCEPTION 'A scheduled request is par minus counted on hand and made, not received'; END IF;
 RETURN NEW;
END $$;

-- Another store's Bulk is made from the Bulk prep sheet and signed off to that store, so a dated list, which records
-- the maker's own production, neither adds it nor waits for it.
CREATE OR REPLACE FUNCTION prep_inventory.bulk_requested_base(maker text, run date, product uuid) RETURNS numeric LANGUAGE sql STABLE AS $$
 SELECT 0::numeric
$$;
CREATE OR REPLACE FUNCTION prep_inventory.guard_bulk_release() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 RETURN NEW;
END $$;

DO $$
DECLARE c record;
BEGIN
 FOR c IN SELECT fn, split_part(setting, '=', 1) AS name, substr(setting, strpos(setting, '=') + 1) AS value FROM made_not_received_settings LOOP
  EXECUTE format('ALTER FUNCTION %s SET %I TO %s', c.fn, c.name, c.value);
 END LOOP;
END $$;

REVOKE ALL ON prep_inventory.bulk_held_moves FROM PUBLIC;
REVOKE ALL ON FUNCTION prep_inventory.bulk_not_received(timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION prep_inventory.bulk_not_received_for_run(text, uuid, timestamptz, date) FROM PUBLIC;
REVOKE ALL ON FUNCTION prep_inventory.guard_bulk_held_move() FROM PUBLIC;
REVOKE ALL ON FUNCTION prep_inventory.guard_bulk_arrival() FROM PUBLIC;
DO $$ DECLARE r text; BEGIN
 FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
   EXECUTE format('REVOKE ALL ON prep_inventory.bulk_held_moves FROM %I', r);
   EXECUTE format('REVOKE ALL ON FUNCTION prep_inventory.bulk_not_received(timestamptz), prep_inventory.bulk_not_received_for_run(text, uuid, timestamptz, date),
    prep_inventory.guard_bulk_held_move(), prep_inventory.guard_bulk_arrival() FROM %I', r);
  END IF;
 END LOOP;
END $$;

COMMIT;
