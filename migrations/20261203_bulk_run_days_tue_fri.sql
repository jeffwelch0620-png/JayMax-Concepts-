-- Bulk run days move to Tuesday and Friday (Jeff 2026-12-03; replaces Monday/Thursday from
-- 20261104_bulk_run_days.sql). Trucks stay Monday and Thursday; each big run is made the day after.
-- The Tuesday run covers Tuesday to Thursday and uses the weekday par group; the Friday run covers
-- Friday to Monday and uses the weekend par group. Night counts move with the runs: Monday night for
-- Tuesday, Thursday night for Friday. Spot requests may be any day. Applies to new drafts and requests
-- only; nothing recorded is changed. No stock, purchase or accounting writes.
-- Apply after 20261104_bulk_run_days.sql and 20261105_bulk_daily_pars.sql.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- The par group for a Bulk run on this date, or NULL when Bulk does not run that day.
CREATE OR REPLACE FUNCTION prep_inventory.bulk_run_day_group(run date) RETURNS text LANGUAGE sql IMMUTABLE AS $$
 SELECT CASE extract(isodow FROM run)::integer WHEN 2 THEN 'weekday' WHEN 5 THEN 'weekend' END
$$;

CREATE OR REPLACE FUNCTION prep_inventory.guard_bulk_run_day() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE identity prep_inventory.day_lists; expected text;
BEGIN
 SELECT * INTO identity FROM prep_inventory.day_lists WHERE id = NEW.list_id;
 IF identity.track = 'bulk' THEN
  expected := prep_inventory.bulk_run_day_group(identity.prep_date);
  IF expected IS NULL THEN RAISE EXCEPTION 'Bulk runs are on Tuesday or Friday'; END IF;
  IF NEW.day_group IS DISTINCT FROM expected THEN
   RAISE EXCEPTION 'A Tuesday Bulk run uses the weekday par and a Friday run the weekend par';
  END IF;
 END IF;
 RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION prep_inventory.guard_bulk_request_day() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE expected text;
BEGIN
 IF NEW.kind = 'scheduled' THEN
  expected := prep_inventory.bulk_run_day_group(NEW.run_date);
  IF expected IS NULL THEN RAISE EXCEPTION 'Bulk runs are on Tuesday or Friday; send a spot request for another day'; END IF;
  IF NEW.day_group IS DISTINCT FROM expected THEN
   RAISE EXCEPTION 'A Tuesday Bulk run uses the weekday par and a Friday run the weekend par';
  END IF;
 END IF;
 RETURN NEW;
END $$;

-- Daily mode: the Tuesday run adds up Tuesday to Thursday, the Friday run Friday to Monday
-- (daily_pars is Monday first, 1-based). backend/prep_day_tasks.py bulk_run_target mirrors this.
CREATE OR REPLACE FUNCTION prep_inventory.bulk_run_target(plan prep_inventory.planning_versions, run date, mode text) RETURNS numeric LANGUAGE sql IMMUTABLE AS $$
 SELECT CASE
  WHEN prep_inventory.bulk_run_day_group(run) IS NULL THEN NULL
  WHEN mode = 'daily' THEN (SELECT sum(plan.daily_pars[d]) FROM unnest(CASE prep_inventory.bulk_run_day_group(run)
    WHEN 'weekday' THEN ARRAY[2, 3, 4] ELSE ARRAY[5, 6, 7, 1] END) d HAVING count(plan.daily_pars[d]) = count(*))
  WHEN prep_inventory.bulk_run_day_group(run) = 'weekend' THEN plan.weekend_par
  ELSE plan.weekday_par END
$$;

REVOKE ALL ON FUNCTION prep_inventory.bulk_run_day_group(date) FROM PUBLIC;
REVOKE ALL ON FUNCTION prep_inventory.guard_bulk_run_day() FROM PUBLIC;
REVOKE ALL ON FUNCTION prep_inventory.guard_bulk_request_day() FROM PUBLIC;
COMMIT;
