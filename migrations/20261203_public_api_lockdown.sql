-- Public API lockdown (pre-Pilot security item, 2026-12-03). Supabase grants its API roles `anon` and
-- `authenticated` full table, sequence and function rights in `public` by default. Nothing in this app
-- uses them: the web app talks only to the backend, the backend and Toast sync use their own roles,
-- and production's public tables have row security on with no anon/authenticated policy (checked
-- 2026-12-03). Row security is therefore the only thing between the public API key and tables such as
-- `staff_pins` and `app_users`. This removes the grants so one stray policy or a table created with row
-- security off can't expose data, and stops new objects made by the applying role from getting them.
-- Changes no data. `service_role`, `postgres` and the app's own roles keep their rights. PUBLIC's default
-- function EXECUTE is left alone (the app's roles rely on it). Defaults owned by `supabase_admin` can only
-- be changed by Supabase; re-run the check query in migrations/APPLY_ORDER.md after any new public table.
-- Undo: GRANT the same rights back to anon/authenticated.
BEGIN;
SET LOCAL lock_timeout = '5s';
DO $$ DECLARE r text;
BEGIN
 FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
   EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA public FROM %I', r);
   EXECUTE format('REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM %I', r);
   EXECUTE format('REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM %I', r);
   EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM %I', r);
   EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM %I', r);
   EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM %I', r);
  END IF;
 END LOOP;
END $$;
COMMIT;
