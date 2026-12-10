-- DRAFT, NOT APPLIED. Step 2 of the Jan 1 database lockdown (see RLS_LOCKDOWN_PLAN.md).
-- Apply to staging first, then production, only after Jeff approves.
--
-- What it does: turns on row level security for every table in the three private
-- application schemas that still has it off (106 tables on both projects as of
-- 2026-12-10: actual_inventory 16, prep_inventory 56, purchasing 34). This follows the
-- rule in supabase/README.md that every table has RLS enabled.
--
-- Why the app keeps working: the deployed backend connects as postgres, which owns these
-- tables and has BYPASSRLS, so RLS never filters its queries. FORCE ROW LEVEL SECURITY is
-- deliberately not used.
--
-- The inventory runtime-candidate login (jaymax_build_inventory_<suffix>, production only
-- today) is not the live app, but it must see exactly what it sees now. For each table it
-- already has rights on, this adds the same per-command "runtime_candidate_*" policies the
-- public tables use (USING true), so its access is unchanged. Store-scoped rules replace
-- these in step 4. The role is found by prefix so its suffix stays out of this public repo.
--
-- Not covered: integrations and operations already have RLS on; the two private tables
-- that already have RLS (prep_inventory.menu_portions, purchasing.inventory_par_versions)
-- are left exactly as they are.
BEGIN;
SET LOCAL search_path = pg_catalog;
SET LOCAL lock_timeout = '5s';

DO $$
DECLARE
  expected  constant integer := 106;   -- update only after re-checking the target project
  runtime   text;
  role_hits integer;
  t         record;
  priv      text;
  clause    text;
  enabled   integer := 0;
  policies  integer := 0;
BEGIN
  SELECT count(*), min(rolname) INTO role_hits, runtime
    FROM pg_roles WHERE rolname LIKE 'jaymax\_build\_inventory\_%';
  IF role_hits > 1 THEN
    RAISE EXCEPTION 'expected at most one inventory runtime-candidate role, found %', role_hits;
  END IF;

  SELECT count(*) INTO enabled
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname IN ('actual_inventory', 'prep_inventory', 'purchasing')
     AND c.relkind IN ('r', 'p') AND NOT c.relrowsecurity;
  IF enabled = 0 THEN
    RAISE NOTICE 'every private table already has RLS on; nothing to do';
    RETURN;
  ELSIF enabled <> expected THEN
    RAISE EXCEPTION '% private tables have RLS off, expected %; re-check before applying', enabled, expected;
  END IF;
  enabled := 0;

  FOR t IN
    SELECT c.oid, c.oid::regclass AS rel
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname IN ('actual_inventory', 'prep_inventory', 'purchasing')
       AND c.relkind IN ('r', 'p') AND NOT c.relrowsecurity
     ORDER BY n.nspname, c.relname
  LOOP
    IF runtime IS NOT NULL THEN
      FOREACH priv IN ARRAY ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE'] LOOP
        CONTINUE WHEN NOT (
          has_table_privilege(runtime, t.oid, priv)
          OR (priv <> 'DELETE' AND has_any_column_privilege(runtime, t.oid, priv)));
        CONTINUE WHEN EXISTS (SELECT 1 FROM pg_policy p
                               WHERE p.polrelid = t.oid
                                 AND p.polname = 'runtime_candidate_' || lower(priv));
        clause := CASE priv WHEN 'INSERT' THEN 'WITH CHECK (true)'
                            WHEN 'UPDATE' THEN 'USING (true) WITH CHECK (true)'
                            ELSE 'USING (true)' END;
        EXECUTE format('CREATE POLICY %I ON %s AS PERMISSIVE FOR %s TO %I %s',
                       'runtime_candidate_' || lower(priv), t.rel, priv, runtime, clause);
        policies := policies + 1;
      END LOOP;
    END IF;
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', t.rel);
    enabled := enabled + 1;
  END LOOP;

  RAISE NOTICE 'RLS enabled on % tables; % runtime-candidate policies added (role present: %)',
               enabled, policies, runtime IS NOT NULL;

  IF EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
              WHERE n.nspname IN ('actual_inventory', 'prep_inventory', 'purchasing')
                AND c.relkind IN ('r', 'p') AND NOT c.relrowsecurity) THEN
    RAISE EXCEPTION 'some private tables still have RLS off';
  END IF;
END $$;

COMMIT;
