-- DRAFT, NOT APPLIED. Step 3 of the Jan 1 database lockdown (see RLS_LOCKDOWN_PLAN.md).
-- Apply to staging first, then production, only after Jeff approves.
--
-- What it does: pins search_path on the 118 application functions the Supabase security
-- advisor reports as "function_search_path_mutable" (same list on production and staging,
-- read 2026-12-10). Without a pinned path a function resolves names using whoever calls it,
-- and the session's temporary schema is searched first, so a caller could shadow a table.
--
-- Path chosen: public, extensions, pg_temp. That is the backend login's current path
-- ("$user", public, extensions; no "postgres" schema exists) with pg_temp moved last, so name
-- resolution stays the same for the app. It is not pg_catalog-only like newer functions:
-- prep_inventory.guard_staff_production_decision() and guard_staff_production_submission()
-- read public.store_state and public.staff_members without a schema prefix, and would break.
--
-- Having public first in the path is only safe while no untrusted role can create objects in
-- public (otherwise it could shadow a function, operator or type). On 2026-12-10 PUBLIC, anon and
-- authenticated had no CREATE on public on either project. This step checks that again and
-- aborts if any of them has it. Jeff chose this for launch (2026-12-10); schema-qualifying the two
-- guard functions and pinning all 118 to pg_catalog, like the newer migrations, comes after Jan 1.
--
-- Functions that already pin a path, and functions owned by extensions, are untouched.
-- Any name below that no longer exists, a different count still unpinned, or CREATE on public
-- for an API role aborts.
BEGIN;
SET LOCAL search_path = pg_catalog;
SET LOCAL lock_timeout = '5s';

DO $$
DECLARE
  fns constant text[] := ARRAY[
    'public.jmax_touch_updated_at()',
    'purchasing.check_complete_po_receipt()',
    'purchasing.check_complete_po_reconciliation()',
    'purchasing.correct_document(uuid,text,text,bytea,uuid,uuid,jsonb,text)',
    'purchasing.default_store_control_number()',
    'purchasing.guard_complete_correction()',
    'purchasing.guard_correction()',
    'purchasing.guard_inventory_par()',
    'purchasing.guard_legacy_invoice()',
    'purchasing.guard_line_addition()',
    'purchasing.guard_manual_attachment()',
    'purchasing.guard_order_content()',
    'purchasing.guard_po_receipt_line()',
    'purchasing.guard_po_reconciliation()',
    'purchasing.guard_po_reconciliation_line()',
    'purchasing.guard_received_order()',
    'purchasing.guard_received_order_line()',
    'purchasing.lock_mapping_version()',
    'purchasing.new_vendor_revision()',
    'purchasing.post_document(uuid,text,text,bytea)',
    'purchasing.record_supplier_price()',
    'purchasing.reject_fact_change()',
    'purchasing.seal_correction_lines()',
    'purchasing.supplier_pack(uuid)',
    'purchasing.text_cells(jsonb)',
    'purchasing.validate_review(uuid)',
    'purchasing.version_order()',
    'purchasing.version_supplier_contact()',
    'purchasing.version_vendor()',
    'actual_inventory.check_location_total()',
    'actual_inventory.count_descends_from(uuid,uuid)',
    'actual_inventory.guard_closed_purchase_date()',
    'actual_inventory.guard_closure()',
    'actual_inventory.guard_purchase_batch()',
    'actual_inventory.guard_recount()',
    'actual_inventory.guard_reopen()',
    'actual_inventory.guard_scope_bridge()',
    'actual_inventory.guard_store_transfer()',
    'actual_inventory.guard_store_transfer_event()',
    'actual_inventory.seal_count_child()',
    'actual_inventory.seal_scope_child()',
    'prep_inventory.assert_container_timeline(text)',
    'prep_inventory.assert_lot_allocations(text)',
    'prep_inventory.bulk_par_mode(text)',
    'prep_inventory.bulk_quick_count_scope(text)',
    'prep_inventory.bulk_requested_base(text,date,uuid)',
    'prep_inventory.bulk_run_day_group(date)',
    'prep_inventory.bulk_run_target(prep_inventory.planning_versions,date,text)',
    'prep_inventory.bump_staff_prep_revision()',
    'prep_inventory.can_reverse_container_waste(uuid,uuid)',
    'prep_inventory.check_bulk_event_lines()',
    'prep_inventory.check_bulk_quick_count_lines()',
    'prep_inventory.check_bulk_request_lines()',
    'prep_inventory.check_container_definition()',
    'prep_inventory.check_container_fill()',
    'prep_inventory.check_container_move()',
    'prep_inventory.check_container_profile()',
    'prep_inventory.check_recipe_seal()',
    'prep_inventory.check_zone_total()',
    'prep_inventory.container_available_since(uuid,timestamp with time zone)',
    'prep_inventory.container_lot_timeline(uuid)',
    'prep_inventory.container_unit_scale(text)',
    'prep_inventory.guard_batch_event()',
    'prep_inventory.guard_batch_movement()',
    'prep_inventory.guard_bulk_event()',
    'prep_inventory.guard_bulk_event_line()',
    'prep_inventory.guard_bulk_par_mode()',
    'prep_inventory.guard_bulk_quick_count()',
    'prep_inventory.guard_bulk_quick_count_line()',
    'prep_inventory.guard_bulk_release()',
    'prep_inventory.guard_bulk_request()',
    'prep_inventory.guard_bulk_request_day()',
    'prep_inventory.guard_bulk_request_line()',
    'prep_inventory.guard_bulk_run_day()',
    'prep_inventory.guard_container_child()',
    'prep_inventory.guard_container_command()',
    'prep_inventory.guard_container_waste_link()',
    'prep_inventory.guard_count_opening_dependencies()',
    'prep_inventory.guard_day_task()',
    'prep_inventory.guard_day_version()',
    'prep_inventory.guard_execution()',
    'prep_inventory.guard_observation()',
    'prep_inventory.guard_observation_child()',
    'prep_inventory.guard_opening_decision()',
    'prep_inventory.guard_period_closure()',
    'prep_inventory.guard_period_reopening()',
    'prep_inventory.guard_planning_version()',
    'prep_inventory.guard_recipe_child()',
    'prep_inventory.guard_staff_prep_decision()',
    'prep_inventory.guard_staff_prep_sheet()',
    'prep_inventory.guard_staff_prep_submission()',
    'prep_inventory.guard_staff_production_decision()',
    'prep_inventory.guard_staff_production_submission()',
    'prep_inventory.guard_staff_session()',
    'prep_inventory.guard_station_change()',
    'prep_inventory.guard_station_stint()',
    'prep_inventory.guard_station_stint_end()',
    'prep_inventory.guard_task_assignment()',
    'prep_inventory.guard_version_chain()',
    'prep_inventory.hold_legacy_count_write()',
    'prep_inventory.hold_released_draft()',
    'prep_inventory.lot_remaining(uuid)',
    'prep_inventory.lot_used(uuid)',
    'prep_inventory.opening_source_valid(uuid)',
    'prep_inventory.period_movements(prep_inventory.period_closures)',
    'prep_inventory.period_sources_current(prep_inventory.period_closures)',
    'prep_inventory.seal_batch_event()',
    'prep_inventory.seal_container_command()',
    'prep_inventory.seal_container_timeline()',
    'prep_inventory.seal_container_waste_command()',
    'prep_inventory.seal_day_version()',
    'prep_inventory.seal_linked_waste_observation()',
    'prep_inventory.seal_observation()',
    'prep_inventory.seal_opening_decision()',
    'prep_inventory.seal_period_sources()',
    'prep_inventory.seal_staff_production_effect()',
    'prep_inventory.staff_sheet_current(jsonb,text)',
    'prep_inventory.task_progress(uuid)'
  ];
  fn text;
  oid_ regprocedure;
  unpinned integer;
  client_create boolean;
BEGIN
  SELECT bool_or(CASE WHEN r.rolname = 'public' OR EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r.rolname)
                      THEN has_schema_privilege(r.rolname, 'public', 'CREATE') ELSE false END)
    INTO client_create
    FROM (VALUES ('public'), ('anon'), ('authenticated')) r(rolname);
  IF client_create THEN
    RAISE EXCEPTION 'PUBLIC, anon or authenticated can CREATE in schema public; revoke that before pinning a public-first path';
  END IF;

  IF cardinality(fns) <> 118 THEN
    RAISE EXCEPTION 'list should hold 118 functions, holds %', cardinality(fns);
  END IF;

  FOREACH fn IN ARRAY fns LOOP
    oid_ := to_regprocedure(fn);
    IF oid_ IS NULL THEN
      RAISE EXCEPTION 'function % not found; re-check before applying', fn;
    END IF;
    EXECUTE format('ALTER FUNCTION %s SET search_path = public, extensions, pg_temp', oid_);
  END LOOP;

  SELECT count(*) INTO unpinned
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    LEFT JOIN pg_depend d ON d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e'
   WHERE d.objid IS NULL
     AND n.nspname IN ('public', 'prep_inventory', 'actual_inventory', 'purchasing', 'integrations', 'operations')
     AND NOT EXISTS (SELECT 1 FROM unnest(coalesce(p.proconfig, '{}'::text[])) s WHERE s LIKE 'search_path=%');
  IF unpinned <> 0 THEN
    RAISE EXCEPTION '% application functions still have no pinned search_path', unpinned;
  END IF;
END $$;

COMMIT;
