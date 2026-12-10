-- DRAFT, NOT APPLIED. Undo for lockdown steps 2 and 3 (see RLS_LOCKDOWN_PLAN.md).
-- Run only the section for the step being backed out, and only if staging shows a problem.
-- Each section puts the database back to its 2026-12-10 state for that step.

-- Undo step 3: unpin the search_path this lockdown set (leaves every other function alone).
BEGIN;
SET LOCAL search_path = pg_catalog;
DO $$
DECLARE f regprocedure;
BEGIN
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
            WHERE n.nspname IN ('public', 'prep_inventory', 'actual_inventory', 'purchasing')
              AND p.proconfig @> ARRAY['search_path=public, extensions, pg_temp'] LOOP
    EXECUTE format('ALTER FUNCTION %s RESET search_path', f);
  END LOOP;
END $$;
COMMIT;

-- Undo step 2: drop the runtime-candidate policies in the private schemas and turn RLS
-- back off, except on the two tables that already had RLS before this lockdown.
BEGIN;
SET LOCAL search_path = pg_catalog;
DO $$
DECLARE t record;
BEGIN
  FOR t IN SELECT p.polname, p.polrelid::regclass AS rel FROM pg_policy p
             JOIN pg_class c ON c.oid = p.polrelid JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname IN ('actual_inventory', 'prep_inventory', 'purchasing')
              AND p.polname LIKE 'runtime\_candidate\_%' LOOP
    EXECUTE format('DROP POLICY %I ON %s', t.polname, t.rel);
  END LOOP;
  FOR t IN SELECT c.oid::regclass AS rel FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname IN ('actual_inventory', 'prep_inventory', 'purchasing')
              AND c.relkind IN ('r', 'p') AND c.relrowsecurity
              AND (n.nspname, c.relname) NOT IN (('prep_inventory', 'menu_portions'), ('purchasing', 'inventory_par_versions')) LOOP
    EXECUTE format('ALTER TABLE %s DISABLE ROW LEVEL SECURITY', t.rel);
  END LOOP;
END $$;
COMMIT;

-- Step 1 is open PR #135 (migrations/20261203_public_api_lockdown.sql); undo it as that PR describes.
