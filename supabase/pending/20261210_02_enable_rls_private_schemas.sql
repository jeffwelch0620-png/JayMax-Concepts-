-- DRAFT, NOT APPLIED. Step 2 of the Jan 1 database lockdown (see RLS_LOCKDOWN_PLAN.md).
-- Apply to staging first, then production, only after Jeff approves.
--
-- What it does: turns on row level security for the 106 tables listed below, the tables in
-- the three private application schemas that had it off on both projects as of 2026-12-10
-- (actual_inventory 16, prep_inventory 56, purchasing 34; the same list on both). This follows
-- the rule in supabase/README.md that every table has RLS enabled. The list is explicit so
-- that rollback_step2_rls.sql can undo exactly these tables and nothing else.
--
-- Why the app keeps working: the deployed backend connects as postgres, which owns these
-- tables and has BYPASSRLS, so RLS never filters its queries. FORCE ROW LEVEL SECURITY is
-- deliberately not used.
--
-- The inventory runtime-candidate login (jaymax_build_inventory_<suffix>, production only
-- today) is not the live app, but it must see exactly what it sees now. For each listed table
-- it already has rights on, this adds the same per-command "runtime_candidate_*" policies the
-- public tables use (USING true), so its access is unchanged. The policies name that role, so
-- a rotated replacement login sees no rows until they are re-pointed. Store-scoped rules
-- replace these in step 4. The role is found by prefix so its suffix stays out of this repo.
--
-- Aborts, changing nothing, if: a listed table is missing; some listed tables already have RLS
-- on and some don't; a private table that is not listed has RLS off (a newer table: add it to
-- the list after checking it); or PUBLIC, anon or authenticated hold any table or column right on
-- a private table or view.
-- Re-running after a full apply is a no-op.
--
-- Not covered: integrations and operations already have RLS on, and private tables that
-- already had RLS on (menu_portions, inventory_par_versions and the agent/par-proposal tables)
-- are left exactly as they are.
BEGIN;
SET LOCAL search_path = pg_catalog;
SET LOCAL lock_timeout = '5s';

DO $$
DECLARE
  tables constant text[] := ARRAY[
    'actual_inventory.count_layouts',
    'actual_inventory.count_line_locations',
    'actual_inventory.count_lines',
    'actual_inventory.count_snapshots',
    'actual_inventory.layout_locations',
    'actual_inventory.layout_placements',
    'actual_inventory.period_closures',
    'actual_inventory.reopen_events',
    'actual_inventory.scope_bridges',
    'actual_inventory.scope_items',
    'actual_inventory.scopes',
    'actual_inventory.staff_decisions',
    'actual_inventory.staff_sheets',
    'actual_inventory.staff_submissions',
    'actual_inventory.store_transfer_events',
    'actual_inventory.store_transfers',
    'prep_inventory.batch_events',
    'prep_inventory.batch_movements',
    'prep_inventory.batch_policies',
    'prep_inventory.bulk_event_lines',
    'prep_inventory.bulk_events',
    'prep_inventory.bulk_par_modes',
    'prep_inventory.bulk_quick_count_lines',
    'prep_inventory.bulk_quick_counts',
    'prep_inventory.bulk_request_lines',
    'prep_inventory.bulk_requests',
    'prep_inventory.container_commands',
    'prep_inventory.container_definitions',
    'prep_inventory.container_fills',
    'prep_inventory.container_moves',
    'prep_inventory.container_profiles',
    'prep_inventory.container_waste_links',
    'prep_inventory.count_observations',
    'prep_inventory.count_zone_quantities',
    'prep_inventory.day_list_versions',
    'prep_inventory.day_lists',
    'prep_inventory.day_tasks',
    'prep_inventory.execution_events',
    'prep_inventory.legacy_container_sources',
    'prep_inventory.legacy_count_sources',
    'prep_inventory.legacy_crosswalks',
    'prep_inventory.legacy_day_sources',
    'prep_inventory.legacy_planning_sources',
    'prep_inventory.observations',
    'prep_inventory.opening_decisions',
    'prep_inventory.period_closures',
    'prep_inventory.period_reopenings',
    'prep_inventory.planning_versions',
    'prep_inventory.product_stations',
    'prep_inventory.product_versions',
    'prep_inventory.products',
    'prep_inventory.promotion_decisions',
    'prep_inventory.recipe_lines',
    'prep_inventory.recipe_versions',
    'prep_inventory.staff_decisions',
    'prep_inventory.staff_member_pins',
    'prep_inventory.staff_production_decisions',
    'prep_inventory.staff_production_submissions',
    'prep_inventory.staff_sessions',
    'prep_inventory.staff_sheets',
    'prep_inventory.staff_shortage_reports',
    'prep_inventory.staff_sign_in_events',
    'prep_inventory.staff_submissions',
    'prep_inventory.station_stints',
    'prep_inventory.stations',
    'prep_inventory.stint_ends',
    'prep_inventory.task_assignments',
    'prep_inventory.unit_profiles',
    'prep_inventory.waste_movements',
    'prep_inventory.zone_layout_placements',
    'prep_inventory.zone_layout_zones',
    'prep_inventory.zone_layouts',
    'purchasing.base_units',
    'purchasing.correction_lines',
    'purchasing.corrections',
    'purchasing.document_identities',
    'purchasing.document_lines',
    'purchasing.document_parties',
    'purchasing.document_source_rows',
    'purchasing.document_versions',
    'purchasing.import_files',
    'purchasing.item_bases',
    'purchasing.legacy_contact_resolutions',
    'purchasing.legacy_supplier_contacts',
    'purchasing.manual_attachments',
    'purchasing.mapping_decisions',
    'purchasing.order_calendar',
    'purchasing.order_commands',
    'purchasing.order_cycle_notes',
    'purchasing.order_schedule_changes',
    'purchasing.parse_runs',
    'purchasing.po_receipt_lines',
    'purchasing.po_receipt_reconciliation_lines',
    'purchasing.po_receipt_reconciliations',
    'purchasing.po_receipts',
    'purchasing.posting_batches',
    'purchasing.posting_lines',
    'purchasing.raw_rows',
    'purchasing.reconciliation_checks',
    'purchasing.store_supplier_contacts',
    'purchasing.store_vendor_items',
    'purchasing.supplier_contact_commands',
    'purchasing.supplier_contact_events',
    'purchasing.supplier_price_events',
    'purchasing.unit_profiles',
    'purchasing.upload_attempts'
  ];
  runtime   text;
  role_hits integer;
  tname     text;
  rel       regclass;
  off_count integer := 0;
  stray     text;
  priv      text;
  clause    text;
  enabled   integer := 0;
  policies  integer := 0;
BEGIN
  IF cardinality(tables) <> 106 THEN
    RAISE EXCEPTION 'list should hold 106 tables, holds %', cardinality(tables);
  END IF;

  SELECT count(*), min(rolname) INTO role_hits, runtime
    FROM pg_roles WHERE rolname LIKE 'jaymax\_build\_inventory\_%';
  IF role_hits > 1 THEN
    RAISE EXCEPTION 'expected at most one inventory runtime-candidate role, found %', role_hits;
  END IF;

  FOREACH tname IN ARRAY tables LOOP
    rel := to_regclass(tname);
    IF rel IS NULL THEN
      RAISE EXCEPTION 'table % not found; re-check before applying', tname;
    END IF;
    IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = rel) THEN
      off_count := off_count + 1;
    END IF;
  END LOOP;

  SELECT string_agg(format('%I.%I', n.nspname, c.relname), ', ') INTO stray
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname IN ('actual_inventory', 'prep_inventory', 'purchasing')
     AND c.relkind IN ('r', 'p') AND NOT c.relrowsecurity
     AND format('%s.%s', n.nspname, c.relname) <> ALL (tables);
  IF stray IS NOT NULL THEN
    RAISE EXCEPTION 'private tables not in the list have RLS off: %; re-check before applying', stray;
  END IF;

  -- Leftover client rights: nothing in the private schemas should be reachable by the API roles.
  SELECT string_agg(DISTINCT format('%s on %s', r.rolname, c.oid::regclass), ', ') INTO stray
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    CROSS JOIN (VALUES ('anon'), ('authenticated'), ('public')) r(rolname)
   WHERE n.nspname IN ('actual_inventory', 'prep_inventory', 'purchasing')
     AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
     AND CASE WHEN r.rolname = 'public' OR EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r.rolname)
              THEN has_table_privilege(r.rolname, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
                   OR has_any_column_privilege(r.rolname, c.oid, 'SELECT,INSERT,UPDATE,REFERENCES')
              ELSE false END;
  IF stray IS NOT NULL THEN
    RAISE EXCEPTION 'API roles hold rights in the private schemas (%); revoke them first', stray;
  END IF;

  IF off_count = 0 THEN
    RAISE NOTICE 'all 106 listed tables already have RLS on; nothing to do';
    RETURN;
  ELSIF off_count <> 106 THEN
    RAISE EXCEPTION '% of the 106 listed tables have RLS off; expected all or none', off_count;
  END IF;

  FOREACH tname IN ARRAY tables LOOP
    rel := to_regclass(tname);
    IF runtime IS NOT NULL THEN
      FOREACH priv IN ARRAY ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE'] LOOP
        CONTINUE WHEN NOT (
          has_table_privilege(runtime, rel, priv)
          OR (priv <> 'DELETE' AND has_any_column_privilege(runtime, rel, priv)));
        CONTINUE WHEN EXISTS (SELECT 1 FROM pg_policy p
                               WHERE p.polrelid = rel
                                 AND p.polname = 'runtime_candidate_' || lower(priv));
        clause := CASE priv WHEN 'INSERT' THEN 'WITH CHECK (true)'
                            WHEN 'UPDATE' THEN 'USING (true) WITH CHECK (true)'
                            ELSE 'USING (true)' END;
        EXECUTE format('CREATE POLICY %I ON %s AS PERMISSIVE FOR %s TO %I %s',
                       'runtime_candidate_' || lower(priv), rel, priv, runtime, clause);
        policies := policies + 1;
      END LOOP;
    END IF;
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', rel);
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
