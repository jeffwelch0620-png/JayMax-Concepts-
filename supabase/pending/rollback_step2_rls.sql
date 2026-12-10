-- DRAFT, NOT APPLIED. Undo for lockdown step 2 only (see RLS_LOCKDOWN_PLAN.md).
-- Run only if staging or production shows a problem after step 2.
--
-- Turns RLS back off on exactly the 106 tables step 2 enabled (the same list as
-- 20261210_02_enable_rls_private_schemas.sql) and drops the runtime_candidate_* policies step 2
-- added on those tables. Every other table, including private tables that already had RLS on
-- before step 2 (menu_portions, inventory_par_versions, the agent and par-proposal tables), is
-- left alone. Aborts if a listed table is missing.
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
  tname text;
  rel   regclass;
  pol   text;
BEGIN
  IF cardinality(tables) <> 106 THEN
    RAISE EXCEPTION 'list should hold 106 tables, holds %', cardinality(tables);
  END IF;
  FOREACH tname IN ARRAY tables LOOP
    rel := to_regclass(tname);
    IF rel IS NULL THEN
      RAISE EXCEPTION 'table % not found', tname;
    END IF;
    FOR pol IN SELECT polname FROM pg_policy
                WHERE polrelid = rel
                  AND polname IN ('runtime_candidate_select', 'runtime_candidate_insert',
                                  'runtime_candidate_update', 'runtime_candidate_delete') LOOP
      EXECUTE format('DROP POLICY %I ON %s', pol, rel);
    END LOOP;
    EXECUTE format('ALTER TABLE %s DISABLE ROW LEVEL SECURITY', rel);
  END LOOP;
END $$;
COMMIT;
