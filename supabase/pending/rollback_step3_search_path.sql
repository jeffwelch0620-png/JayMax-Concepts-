-- DRAFT, NOT APPLIED. Undo for lockdown step 3 only (see RLS_LOCKDOWN_PLAN.md).
-- Run only if staging or production shows a problem after step 3.
--
-- Unpins the search_path that step 3 set: functions in the application schemas whose setting
-- is exactly 'public, extensions, pg_temp'. Functions pinned any other way are left alone.
BEGIN;
SET LOCAL search_path = pg_catalog;
SET LOCAL lock_timeout = '5s';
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
