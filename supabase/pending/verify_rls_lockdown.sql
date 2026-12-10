-- READ-ONLY check for the Jan 1 database lockdown (see RLS_LOCKDOWN_PLAN.md).
-- Safe to run on staging or production at any time: it opens a read-only transaction,
-- borrows the anon and authenticated roles for a few counts, and rolls back.
-- Run before and after each step. Every "should_be_zero" column must be 0 after all three steps.
BEGIN READ ONLY;
SET LOCAL search_path = pg_catalog;

SELECT
  -- step 1
  (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    CROSS JOIN (VALUES ('anon'), ('authenticated')) r(rolname)
    WHERE n.nspname = 'public' AND c.relkind IN ('r','p','v','m','f')
      AND has_table_privilege(r.rolname, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'))
    AS client_table_grants_should_be_zero,
  (SELECT count(*) FROM pg_namespace n
    WHERE n.nspname NOT IN ('public', 'information_schema', 'graphql_public', 'graphql', 'storage', 'realtime', 'extensions')
      AND n.nspname NOT LIKE 'pg\_%'
      AND (has_schema_privilege('anon', n.oid, 'USAGE') OR has_schema_privilege('authenticated', n.oid, 'USAGE')))
    AS client_schema_usage_outside_public_should_be_zero,
  -- step 2
  (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname IN ('public','actual_inventory','prep_inventory','purchasing','integrations','operations')
      AND c.relkind IN ('r','p') AND NOT c.relrowsecurity)
    AS tables_with_rls_off_should_be_zero,
  -- step 3
  (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    LEFT JOIN pg_depend d ON d.objid = p.oid AND d.deptype = 'e'
    WHERE d.objid IS NULL
      AND n.nspname IN ('public','actual_inventory','prep_inventory','purchasing','integrations','operations')
      AND NOT EXISTS (SELECT 1 FROM unnest(coalesce(p.proconfig, '{}'::text[])) s WHERE s LIKE 'search_path=%'))
    AS functions_without_search_path_should_be_zero,
  -- context (not expected to be zero)
  (SELECT count(*) FROM pg_policies WHERE policyname LIKE 'runtime\_candidate\_%') AS runtime_candidate_policies,
  (SELECT rolbypassrls FROM pg_roles WHERE rolname = 'postgres') AS backend_login_bypasses_rls;

-- What the public key sees through the database itself (expect 0 rows each, or a permission error after step 1).
SET LOCAL ROLE anon;
SELECT 'anon' AS who,
       (SELECT count(*) FROM public.stores) AS stores,
       (SELECT count(*) FROM public.items) AS items,
       (SELECT count(*) FROM public.staff_members) AS staff;
ROLLBACK;
