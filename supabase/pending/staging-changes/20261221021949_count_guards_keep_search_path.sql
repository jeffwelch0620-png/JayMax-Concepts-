-- DRAFT, applied nowhere new. Staging ran this on 2026-12-21 (its history entry 20261221021949); the text below is what it ran.
-- Production does not need it as its own file. The finishing step in the production runbook (run after the updates) sets the same
-- setting on these three functions and any other the updates rebuild.
-- Place: after migrations/20261221_count_flows.sql.
-- Staging already has it, so do not run it there again.
BEGIN;
-- Restores the fixed search_path that the Dec 20 staging lockdown set on these three trigger
-- functions; CREATE OR REPLACE in count_zone_units / count_flows reset it.
ALTER FUNCTION prep_inventory.check_zone_total() SET search_path TO 'public', 'extensions', 'pg_temp';
ALTER FUNCTION prep_inventory.guard_day_version() SET search_path TO 'public', 'extensions', 'pg_temp';
ALTER FUNCTION prep_inventory.guard_bulk_request() SET search_path TO 'public', 'extensions', 'pg_temp';
COMMIT;
