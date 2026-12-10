-- READ-ONLY check for the Jan 1 database lockdown (see RLS_LOCKDOWN_PLAN.md).
-- Safe to run on staging or production at any time: it opens a read-only transaction,
-- borrows the anon role for a few counts, and rolls back.
-- Run before and after each step. Every "should_be_zero" column must be 0, and every
-- "should_be_false" column false, after all three steps.
-- Assumes the Supabase roles anon and authenticated exist (true on both projects).
BEGIN READ ONLY;
SET LOCAL search_path = pg_catalog;

-- 1. Before applying anything: every login other than the owner that can reach the private
-- tables, and whether RLS would filter it. A login without BYPASSRLS sees no rows in the 106
-- tables after step 2 unless a policy names it (only the runtime candidate gets policies).
-- MEMBER, not USAGE: a NOINHERIT login (Supabase's authenticator) reaches a granted role by
-- SET ROLE, so it counts. can_become_bypassrls is true when the login, or any role it can
-- become, bypasses RLS (authenticator -> service_role).
SELECT r.rolname AS role, r.rolcanlogin AS can_login, r.rolbypassrls AS bypasses_rls,
       EXISTS (SELECT 1 FROM pg_roles b
                WHERE b.rolbypassrls AND pg_has_role(r.oid, b.oid, 'MEMBER')) AS can_become_bypassrls,
       string_agg(DISTINCT how, ', ') AS reaches_private_tables_via
  FROM pg_roles r
  CROSS JOIN LATERAL (
    SELECT 'grant (direct, via a role, or to PUBLIC)' AS how
     WHERE EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                    CROSS JOIN LATERAL aclexplode(c.relacl) a
                   WHERE n.nspname IN ('actual_inventory', 'prep_inventory', 'purchasing')
                     AND c.relkind IN ('r', 'p')
                     AND a.grantee <> c.relowner
                     AND (a.grantee = 0 OR pg_has_role(r.oid, a.grantee, 'MEMBER')))
    UNION ALL
    SELECT 'pg_read_all_data or pg_write_all_data'
     WHERE pg_has_role(r.oid, 'pg_read_all_data', 'MEMBER') OR pg_has_role(r.oid, 'pg_write_all_data', 'MEMBER')
  ) via
 WHERE r.rolname <> 'postgres' AND r.rolname NOT LIKE 'pg\_%'
 GROUP BY r.oid, r.rolname, r.rolcanlogin, r.rolbypassrls
 ORDER BY r.rolbypassrls, r.rolname;

-- 2. The before/after counts.
SELECT
  -- step 1: API roles' rights in public
  (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    CROSS JOIN (VALUES ('anon'), ('authenticated')) r(rolname)
    WHERE n.nspname = 'public' AND c.relkind IN ('r','p','v','m','f')
      AND has_table_privilege(r.rolname, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER'))
    AS client_table_grants_should_be_zero,
  (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    CROSS JOIN (VALUES ('anon'), ('authenticated')) r(rolname)
    WHERE n.nspname = 'public' AND c.relkind = 'S'
      AND has_sequence_privilege(r.rolname, c.oid, 'USAGE,SELECT,UPDATE'))
    AS client_sequence_grants_should_be_zero,
  -- direct grants only: PUBLIC's default EXECUTE is left alone by step 1 on purpose
  (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    CROSS JOIN LATERAL aclexplode(p.proacl) a
    WHERE n.nspname = 'public'
      AND a.grantee IN (SELECT oid FROM pg_roles WHERE rolname IN ('anon', 'authenticated')))
    AS client_function_grants_should_be_zero,
  (SELECT count(*) FROM pg_default_acl d CROSS JOIN LATERAL aclexplode(d.defaclacl) a
    WHERE d.defaclrole = 'postgres'::regrole
      AND (d.defaclnamespace = 0 OR d.defaclnamespace = 'public'::regnamespace)
      AND a.grantee IN (SELECT oid FROM pg_roles WHERE rolname IN ('anon', 'authenticated')))
    AS client_default_grants_from_postgres_should_be_zero,
  -- context: defaults owned by supabase_admin, which only Supabase can change
  (SELECT count(*) FROM pg_default_acl d CROSS JOIN LATERAL aclexplode(d.defaclacl) a
    WHERE d.defaclrole <> 'postgres'::regrole
      AND (d.defaclnamespace = 0 OR d.defaclnamespace = 'public'::regnamespace)
      AND a.grantee IN (SELECT oid FROM pg_roles WHERE rolname IN ('anon', 'authenticated')))
    AS client_default_grants_from_other_owners,
  (has_schema_privilege('public', 'public', 'CREATE')
    OR has_schema_privilege('anon', 'public', 'CREATE')
    OR has_schema_privilege('authenticated', 'public', 'CREATE'))
    AS client_create_on_public_should_be_false,
  (SELECT count(*) FROM pg_namespace n
    WHERE n.nspname IN ('actual_inventory', 'prep_inventory', 'purchasing', 'integrations', 'operations')
      AND (has_schema_privilege('anon', n.oid, 'USAGE') OR has_schema_privilege('authenticated', n.oid, 'USAGE')))
    AS client_usage_on_app_schemas_should_be_zero,
  -- context: other non-system schemas the API roles can use (Supabase-managed ones expected)
  (SELECT string_agg(n.nspname, ', ' ORDER BY n.nspname) FROM pg_namespace n
    WHERE n.nspname NOT IN ('public', 'information_schema', 'actual_inventory', 'prep_inventory', 'purchasing', 'integrations', 'operations')
      AND n.nspname NOT LIKE 'pg\_%'
      AND (has_schema_privilege('anon', n.oid, 'USAGE') OR has_schema_privilege('authenticated', n.oid, 'USAGE')))
    AS client_usage_on_other_schemas,
  -- step 2
  (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname IN ('public','actual_inventory','prep_inventory','purchasing','integrations','operations')
      AND c.relkind IN ('r','p') AND NOT c.relrowsecurity)
    AS tables_with_rls_off_should_be_zero,
  -- step 3
  (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    LEFT JOIN pg_depend d ON d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e'
    WHERE d.objid IS NULL
      AND n.nspname IN ('public','actual_inventory','prep_inventory','purchasing','integrations','operations')
      AND NOT EXISTS (SELECT 1 FROM unnest(coalesce(p.proconfig, '{}'::text[])) s WHERE s LIKE 'search_path=%'))
    AS functions_without_search_path_should_be_zero,
  -- context (not expected to be zero)
  (SELECT count(*) FROM pg_policies WHERE policyname LIKE 'runtime\_candidate\_%') AS runtime_candidate_policies,
  (SELECT rolbypassrls FROM pg_roles WHERE rolname = 'postgres') AS backend_login_bypasses_rls;

-- 3. What the public key sees through the database itself (expect 0 rows each before
-- step 1, and a permission error after it, which is the expected result).
SET LOCAL ROLE anon;
SELECT 'anon' AS who,
       (SELECT count(*) FROM public.stores) AS stores,
       (SELECT count(*) FROM public.items) AS items,
       (SELECT count(*) FROM public.staff_members) AS staff;
ROLLBACK;
