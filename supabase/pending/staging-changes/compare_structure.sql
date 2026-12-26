-- Read only: one SELECT, no business rows. Run it on two databases, save both results and diff them.
-- One line per object: kind, name, detail. Definitions are shown as a hash of their exact text, with
-- one exception: a Windows line ending (CR LF) reads the same as LF, wherever it stands, quoted values included. A lone
-- CR, a changed space inside a quoted value and a changed comment all show up.
-- A PARTIAL comparison. It covers schemas, tables, views, columns, constraints, indexes, triggers, functions,
-- sequences, types, access rules and rights in the six schemas below. It does not cover data, sequence positions,
-- logins and their settings, scheduled jobs, extensions, stored secrets, Edge Functions or Supabase's settings.
WITH s AS (
  SELECT oid, nspname::text AS sch, nspowner, nspacl FROM pg_namespace
  WHERE nspname IN ('public', 'integrations', 'prep_inventory', 'purchasing', 'actual_inventory', 'operations')
), c AS (
  SELECT c.*, s.sch || '.' || c.relname AS name FROM s JOIN pg_class c ON c.relnamespace = s.oid
  WHERE NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'e')
), f AS (
  SELECT p.*, s.sch || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' AS name
  FROM s JOIN pg_proc p ON p.pronamespace = s.oid
  WHERE NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e')
), api AS (
  SELECT oid, rolname::text AS rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated', 'service_role')
), r (kind, name, detail, hashed) AS (
  SELECT 'schema', sch, coalesce((SELECT string_agg(a.rolname || ':' || has_schema_privilege(a.oid, s.oid, 'usage')::int
    || has_schema_privilege(a.oid, s.oid, 'create')::int, ',' ORDER BY a.rolname) FROM api a), ''), false FROM s
  UNION ALL
  SELECT 'relation', name, concat(relkind, ' rls=', relrowsecurity, ' force=', relforcerowsecurity, ' ', reloptions::text), false
  FROM c WHERE relkind IN ('r', 'p', 'v', 'm', 'f')
  UNION ALL
  SELECT 'column', c.name || '.' || a.attname, concat(format_type(a.atttypid, a.atttypmod), CASE WHEN a.attnotnull THEN ' not null' END,
    ' default ' || replace(pg_get_expr(d.adbin, d.adrelid), chr(13) || chr(10), chr(10)), ' ', a.attidentity, a.attgenerated, ' ' || a.attacl::text), false
  FROM c JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
  LEFT JOIN pg_attrdef d ON d.adrelid = c.oid AND d.adnum = a.attnum WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f')
  UNION ALL
  SELECT 'constraint', c.name || '.' || x.conname, concat(pg_get_constraintdef(x.oid), ' valid=', x.convalidated), true
  FROM c JOIN pg_constraint x ON x.conrelid = c.oid
  UNION ALL
  SELECT 'index', c.name || '.' || i.indexrelid::regclass::text, concat(pg_get_indexdef(i.indexrelid), ' valid=', i.indisvalid), true
  FROM c JOIN pg_index i ON i.indrelid = c.oid
  UNION ALL
  SELECT 'trigger', c.name || '.' || t.tgname, concat(pg_get_triggerdef(t.oid), ' ', t.tgenabled), true
  FROM c JOIN pg_trigger t ON t.tgrelid = c.oid AND NOT t.tgisinternal
  UNION ALL
  SELECT 'view', name, pg_get_viewdef(oid), true FROM c WHERE relkind IN ('v', 'm')
  UNION ALL
  SELECT 'sequence', c.name, concat(format_type(q.seqtypid, NULL), ' start=', q.seqstart, ' by=', q.seqincrement, ' min=', q.seqmin,
    ' max=', q.seqmax, ' cache=', q.seqcache, ' cycle=', q.seqcycle, ' owned by ', (SELECT d.refobjid::regclass || '.' || a.attname FROM pg_depend d
      JOIN pg_attribute a ON a.attrelid = d.refobjid AND a.attnum = d.refobjsubid
      WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype IN ('a', 'i'))), false
  FROM c JOIN pg_sequence q ON q.seqrelid = c.oid
  UNION ALL
  -- The full definition: arguments with defaults, return type, language, body, settings and options.
  SELECT 'function', name, pg_get_functiondef(oid), true FROM f WHERE prokind <> 'a'
  UNION ALL
  SELECT 'aggregate', name, concat(prorettype::regtype), false FROM f WHERE prokind = 'a'
  UNION ALL
  SELECT 'type', s.sch || '.' || t.typname, concat(t.typtype, ' ', t.typbasetype::regtype, ' ', t.typnotnull, ' ', t.typdefault, ' ',
    (SELECT string_agg(quote_literal(e.enumlabel), ',' ORDER BY e.enumsortorder) FROM pg_enum e WHERE e.enumtypid = t.oid),
    (SELECT string_agg(pg_get_constraintdef(x.oid), ' ' ORDER BY x.conname) FROM pg_constraint x WHERE x.contypid = t.oid)), false
  FROM s JOIN pg_type t ON t.typnamespace = s.oid AND t.typtype IN ('e', 'd', 'r')
  WHERE NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_type'::regclass AND d.objid = t.oid AND d.deptype = 'e')
  UNION ALL
  SELECT 'rule', c.name || '.' || w.rulename, pg_get_ruledef(w.oid), true
  FROM c JOIN pg_rewrite w ON w.ev_class = c.oid AND w.rulename <> '_RETURN'
  UNION ALL
  -- App logins have a different random name in each database, so their rules read "app login".
  SELECT 'access rule', p.schemaname || '.' || p.tablename || '.' || p.policyname, concat(p.cmd, ' ', p.permissive, ' using ', p.qual, ' check ',
    p.with_check, ' to ', regexp_replace(p.roles::text, 'jaymax_build_(inventory|accounts)_[a-z0-9]+', 'app login \1', 'g')), true
  FROM pg_policies p JOIN s ON s.sch = p.schemaname
  UNION ALL
  SELECT 'rights', c.name, (SELECT string_agg(a.rolname || ':' || (SELECT string_agg(has_table_privilege(a.oid, c.oid, x)::int::text, '' ORDER BY n)
      FROM unnest(ARRAY['select', 'insert', 'update', 'delete', 'truncate', 'references', 'trigger']) WITH ORDINALITY u (x, n)), ',' ORDER BY a.rolname) FROM api a), false
  FROM c WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f')
  UNION ALL
  SELECT 'sequence rights', c.name, (SELECT string_agg(a.rolname || ':' || has_sequence_privilege(a.oid, c.oid, 'usage')::int
      || has_sequence_privilege(a.oid, c.oid, 'update')::int, ',' ORDER BY a.rolname) FROM api a), false FROM c WHERE c.relkind = 'S'
  UNION ALL
  SELECT 'function rights', f.name, (SELECT string_agg(a.rolname || ':' || has_function_privilege(a.oid, f.oid, 'execute')::int, ',' ORDER BY a.rolname) FROM api a), false FROM f
)
SELECT kind, name, CASE WHEN hashed OR detail LIKE '%' || chr(10) || '%' THEN md5(replace(detail, chr(13) || chr(10), chr(10))) ELSE detail END AS detail
FROM r ORDER BY kind COLLATE "C", name COLLATE "C";
