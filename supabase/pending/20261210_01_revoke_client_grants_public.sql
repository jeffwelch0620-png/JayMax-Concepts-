-- DRAFT, NOT APPLIED. Step 1 of the Jan 1 database lockdown (see RLS_LOCKDOWN_PLAN.md).
-- Apply to staging first, then production, only after Jeff approves. Do not add this file
-- to backend/deployment_readiness.py::MIGRATIONS until it has been applied and reviewed.
--
-- What it does: the backend reaches the database only through its own PostgreSQL login
-- (DATABASE_URL), never through the Supabase Data API. The public (anon) and signed-in
-- (authenticated) API roles still hold full table rights on every public table. RLS with no
-- client policies already returns nothing to them, but the grants are one bad policy away
-- from an open table. This removes them, and stops new public tables from getting them.
--
-- Leaves alone: schema USAGE on public (Supabase expects it), service_role, postgres, the
-- build roles, and every private schema (anon/authenticated have no rights there today).
BEGIN;
SET LOCAL search_path = pg_catalog;
SET LOCAL lock_timeout = '5s';

REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon, authenticated;      -- tables and views
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM anon, authenticated;
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA public FROM anon, authenticated;  -- today only jmax_touch_updated_at()

-- New objects created by postgres in public stop inheriting client grants. Supabase's own
-- supabase_admin defaults can't be changed from postgres; app migrations run as postgres.
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE ALL ON TABLES FROM anon, authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE ALL ON SEQUENCES FROM anon, authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE EXECUTE ON FUNCTIONS FROM anon, authenticated;

-- Refuse to commit unless no client role can touch any public relation or sequence.
DO $$
DECLARE leftover text;
BEGIN
  SELECT string_agg(format('%s:%s', r.rolname, c.oid::regclass), ', ' ORDER BY 1)
    INTO leftover
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    CROSS JOIN (VALUES ('anon'), ('authenticated')) AS r(rolname)
   WHERE n.nspname = 'public'
     AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
     AND (CASE WHEN c.relkind = 'S'
               THEN has_sequence_privilege(r.rolname, c.oid, 'USAGE,SELECT,UPDATE')
               ELSE has_table_privilege(r.rolname, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
                    OR has_any_column_privilege(r.rolname, c.oid, 'SELECT,INSERT,UPDATE')
          END);
  IF leftover IS NOT NULL THEN
    RAISE EXCEPTION 'client roles still have access to: %', leftover;
  END IF;
END $$;

COMMIT;
