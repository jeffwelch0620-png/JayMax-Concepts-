-- READ-ONLY. Run just before step 1 (migrations/20261203_public_api_lockdown.sql) and keep the output.
-- It prints, one per row, the GRANT statements that put back every right `anon` and `authenticated`
-- hold in `public` today: tables, views, columns, sequences, functions, and the default privileges
-- that step 1 removes. Step 1 has no rollback file because the rights to restore are whatever the
-- project holds at the time; this output is that rollback.
--
-- Save it with psql, for example:
--   psql "$STAGING_DB_URL" -X -q -At -v ON_ERROR_STOP=1 -f snapshot_step1_grants.sql > step1_restore_staging.sql
-- To undo step 1, run step1_restore_staging.sql as `postgres` inside one transaction:
--   psql "$STAGING_DB_URL" -X -v ON_ERROR_STOP=1 -1 -f step1_restore_staging.sql
-- The output holds object and role names only; keep it out of the public repo all the same.
BEGIN READ ONLY;
SET LOCAL search_path = pg_catalog;

WITH api AS (
  SELECT oid, rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated')
), stmts AS (
  -- tables, views, materialized views, foreign tables, partitioned tables, sequences
  SELECT 1 AS ord, format('GRANT %s ON %s %I.%I TO %I%s;',
           a.privilege_type,
           CASE WHEN c.relkind = 'S' THEN 'SEQUENCE' ELSE 'TABLE' END,
           n.nspname, c.relname, api.rolname,
           CASE WHEN a.is_grantable THEN ' WITH GRANT OPTION' ELSE '' END) AS stmt
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    CROSS JOIN LATERAL aclexplode(c.relacl) a
    JOIN api ON api.oid = a.grantee
   WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
  UNION ALL
  -- column-level rights
  SELECT 2, format('GRANT %s (%I) ON TABLE %I.%I TO %I%s;',
           a.privilege_type, att.attname, n.nspname, c.relname, api.rolname,
           CASE WHEN a.is_grantable THEN ' WITH GRANT OPTION' ELSE '' END)
    FROM pg_attribute att
    JOIN pg_class c ON c.oid = att.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace
    CROSS JOIN LATERAL aclexplode(att.attacl) a
    JOIN api ON api.oid = a.grantee
   WHERE n.nspname = 'public' AND att.attnum > 0 AND NOT att.attisdropped
  UNION ALL
  -- functions and procedures
  SELECT 3, format('GRANT %s ON %s %s TO %I%s;',
           a.privilege_type,
           CASE WHEN p.prokind = 'p' THEN 'PROCEDURE' ELSE 'FUNCTION' END,
           p.oid::regprocedure::text, api.rolname,
           CASE WHEN a.is_grantable THEN ' WITH GRANT OPTION' ELSE '' END)
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    CROSS JOIN LATERAL aclexplode(p.proacl) a
    JOIN api ON api.oid = a.grantee
   WHERE n.nspname = 'public' AND p.prokind IN ('f', 'p', 'w')
  UNION ALL
  -- default privileges in public owned by the role that will apply step 1 (postgres)
  SELECT 4, format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public GRANT %s ON %s TO %I%s;',
           d.defaclrole::regrole::text, a.privilege_type,
           CASE d.defaclobjtype WHEN 'r' THEN 'TABLES' WHEN 'S' THEN 'SEQUENCES'
                                WHEN 'f' THEN 'FUNCTIONS' WHEN 'T' THEN 'TYPES' END,
           api.rolname,
           CASE WHEN a.is_grantable THEN ' WITH GRANT OPTION' ELSE '' END)
    FROM pg_default_acl d
    CROSS JOIN LATERAL aclexplode(d.defaclacl) a
    JOIN api ON api.oid = a.grantee
   WHERE d.defaclnamespace = 'public'::regnamespace
     AND d.defaclrole = 'postgres'::regrole
     AND d.defaclobjtype IN ('r', 'S', 'f')
)
SELECT stmt FROM stmts ORDER BY ord, stmt;

ROLLBACK;
