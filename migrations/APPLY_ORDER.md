# Reviewed migration apply order

Generated from `backend/deployment_readiness.py::MIGRATIONS`. Check with `python tools/review_contracts.py --check`. Do not sort SQL filenames.

This order applies to a reviewed legacy application public schema with `20260930_recurring_prep_items.sql` already installed. The reference schema snapshot is not a migration or a fresh-database installer.

For an existing hosted database, compare recorded migration history and object definitions first. Presence alone does not prove an applied checksum. Do not replay this list against partially installed objects, rename previously delivered files, or use an automatic Supabase CLI filename-order apply. A future workflow must reconcile CLI migration history explicitly. This guide does not apply SQL or change the current Supabase connection.

| Step | File |
| --- | --- |
| 1 | [20261004_native_purchase_import.sql](20261004_native_purchase_import.sql) |
| 2 | [20261004_actual_inventory_counts.sql](20261004_actual_inventory_counts.sql) |
| 3 | [20261004_actual_inventory_corrections.sql](20261004_actual_inventory_corrections.sql) |
| 4 | [20261004_actual_inventory_scope_bridges.sql](20261004_actual_inventory_scope_bridges.sql) |
| 5 | [20261004_posted_invoice_corrections.sql](20261004_posted_invoice_corrections.sql) |
| 6 | [20261005_manual_purchase_sources.sql](20261005_manual_purchase_sources.sql) |
| 7 | [20261005_native_order_receiving.sql](20261005_native_order_receiving.sql) |
| 8 | [20261005_po_receipt_reconciliation.sql](20261005_po_receipt_reconciliation.sql) |
| 9 | [20261005_staff_count_drafts.sql](20261005_staff_count_drafts.sql) |
| 10 | [20261005_prep_mapping_foundation.sql](20261005_prep_mapping_foundation.sql) |
| 11 | [20261005_prep_batch_events.sql](20261005_prep_batch_events.sql) |
| 12 | [20261005_prep_observations.sql](20261005_prep_observations.sql) |
| 13 | [20261005_prep_opening_sources.sql](20261005_prep_opening_sources.sql) |
| 14 | [20261005_prep_period_journal.sql](20261005_prep_period_journal.sql) |
| 15 | [20261006_shared_catalog.sql](20261006_shared_catalog.sql) |
| 16 | [20261006_supplier_price_history.sql](20261006_supplier_price_history.sql) |
| 17 | [20261006_order_commands.sql](20261006_order_commands.sql) |
| 18 | [20261006_supplier_contacts.sql](20261006_supplier_contacts.sql) |
| 19 | [20261007_prep_planning.sql](20261007_prep_planning.sql) |
| 20 | [20261007_prep_day_tasks.sql](20261007_prep_day_tasks.sql) |
| 21 | [20261007_prep_execution.sql](20261007_prep_execution.sql) |
| 22 | [20261007_prep_progress.sql](20261007_prep_progress.sql) |
| 23 | [20261007_staff_prep_counts.sql](20261007_staff_prep_counts.sql) |
| 24 | [20261007_prep_containers.sql](20261007_prep_containers.sql) |
| 25 | [20261007_staff_prep_tasks.sql](20261007_staff_prep_tasks.sql) |
| 26 | [20261007_container_waste.sql](20261007_container_waste.sql) |
| 27 | [20261007_staff_prep_production.sql](20261007_staff_prep_production.sql) |
| 28 | [20261008_container_waste_corrections.sql](20261008_container_waste_corrections.sql) |
| 29 | [20261007_native_private_access.sql](20261007_native_private_access.sql) |
| 30 | [20261013_purchase_source_lookup_index.sql](20261013_purchase_source_lookup_index.sql) |
| 31 | [20261018_reviewed_inventory_pars.sql](20261018_reviewed_inventory_pars.sql) |
| 32 | [20261029_salad_prep_track.sql](20261029_salad_prep_track.sql) |
| 33 | [20261029_count_walk_order.sql](20261029_count_walk_order.sql) |
| 34 | [20261029_prep_count_zones.sql](20261029_prep_count_zones.sql) |
| 35 | [20261029_prep_batch_rounding.sql](20261029_prep_batch_rounding.sql) |
| 36 | [20261030_bulk_supply.sql](20261030_bulk_supply.sql) |
| 37 | [20261030_bulk_release_coverage.sql](20261030_bulk_release_coverage.sql) |
| 38 | [20261031_store_transfers.sql](20261031_store_transfers.sql) |
| 39 | [20261031_login_positions.sql](20261031_login_positions.sql) |
| 40 | [20261031_stations.sql](20261031_stations.sql) |
| 41 | [20261101_staff_personal_login.sql](20261101_staff_personal_login.sql) |
| 42 | [20261101_staff_shortages.sql](20261101_staff_shortages.sql) |
| 43 | [20261101_staff_verified_production.sql](20261101_staff_verified_production.sql) |
| 44 | [20261102_order_calendar.sql](20261102_order_calendar.sql) |
| 45 | [20261102_order_schedule_changes.sql](20261102_order_schedule_changes.sql) |
| 46 | [20261104_bulk_run_days.sql](20261104_bulk_run_days.sql) |
| 47 | [20261105_bulk_daily_pars.sql](20261105_bulk_daily_pars.sql) |
| 48 | [20261105_bulk_quick_counts.sql](20261105_bulk_quick_counts.sql) |
| 49 | [20261203_bulk_run_days_tue_fri.sql](20261203_bulk_run_days_tue_fri.sql) |
| 50 | [20261221_count_zone_units.sql](20261221_count_zone_units.sql) |
| 51 | [20261221_count_flows.sql](20261221_count_flows.sql) |
| 52 | [20261222_maker_copies_uncounted.sql](20261222_maker_copies_uncounted.sql) |
| 53 | [20261223_count_missed_items.sql](20261223_count_missed_items.sql) |
| 54 | [20261224_bulk_sheet_entries.sql](20261224_bulk_sheet_entries.sql) |
| 55 | [20261224_usf_unlisted_store_cost.sql](20261224_usf_unlisted_store_cost.sql) |
| 56 | [20261224_made_not_received.sql](20261224_made_not_received.sql) |
| 57 | [20261225_usf_pickup_invoice_posting.sql](20261225_usf_pickup_invoice_posting.sql) |

## Separate manager receiving extension

After the reviewed native source order, [20261025_manager_handoff_notes.sql](20261025_manager_handoff_notes.sql) is a separate default-off receiving migration. It is not added to the sealed 31-file reviewed-par installer or the historical runtime candidate. Its independent structure reference and manifest are in `supabase/manager_handoff.schema.sql` and `supabase/manager_handoff.manifest.json`. No live timezone rows or role policies/grants are seeded. A separate exact installation, per-object permission and activation review is required; existing native installers must not apply it automatically.

[20261111_prep_task_handoffs.sql](20261111_prep_task_handoffs.sql) (AM-to-PM prep task handoff) builds on it: apply it after `20261025_manager_handoff_notes.sql` and `20261029_salad_manager_notes.sql`, and after the native day tasks and `20261007_staff_prep_tasks.sql`. It seeds nothing and is outside the native installers. Each store using the handoff needs its `operations.store_settings` timezone row (all three stores are `America/New_York`). Where the backend role is not the table owner, grant it SELECT and INSERT on the three new tables and UPDATE on `operations.prep_handoffs`.

[20261113_menu_portions.sql](20261113_menu_portions.sql) (M6 menu portions for prep against sales) adds one append-only table, `prep_inventory.menu_portions`; apply it after `20261005_prep_mapping_foundation.sql`. It seeds nothing, changes no stock or food records and is outside the native installers. Analytics reads it, so it is used only with `ANALYTICS_ENABLED`; the comparison also needs the server-only Toast tables in `integrations`. Where the backend role is not the table owner, grant it SELECT and INSERT on `prep_inventory.menu_portions`.

[20261225_menu_item_portions.sql](20261225_menu_item_portions.sql) (purchased items used straight on a menu button) adds one append-only table, `prep_inventory.menu_item_portions`; apply it after `20261113_menu_portions.sql`. It seeds nothing, changes no stock or food records and is outside the native installers. Until it is applied, Menu portions works as before and no menu item shows a full cost, only its prep so far. Where the backend role is not the table owner, grant it SELECT and INSERT on `prep_inventory.menu_item_portions`. Undo with `tools/ops/undo_20261225_menu_item_portions.sql`, which keeps any rows under a dated name.

[20261203_agent_issues_par_proposals.sql](20261203_agent_issues_par_proposals.sql) (Bulk Prep agent records) adds four append-only tables: `prep_inventory.agent_issues` and `agent_issue_updates` (issues staff raise with the prep agent, and their status), and `prep_inventory.par_proposals` and `par_proposal_decisions` (forecast daily pars waiting for a manager; an acceptance names an agent-sourced Bulk plan with exactly the proposed pars). Apply it after `20261105_bulk_daily_pars.sql`. It seeds nothing and is outside the native installers. Where the backend role is not the table owner, grant it SELECT and INSERT on the four tables.

[20261119_auditor_position.sql](20261119_auditor_position.sql) (the read-only Auditor position) replaces the `app_users_position_matches_role` check from `20261031_login_positions.sql` with the same rules plus `AUD` on the `readonly` access class; apply it after that file. It runs where `app_users` lives (the auxiliary database when `AUXILIARY_DATABASE_URL` is set), seeds nothing and is outside the native installers.

[20261221_staff_roster_roles.sql](20261221_staff_roster_roles.sql) (night manager and prep tablet roster roles) replaces the `staff_members_role_check` roster role check with the same `cook` and `owner_admin` roles plus `night_manager` and `prep_tablet`, and adds `role_changed` to the `staff_sessions_end_reason_check` reasons a sign-in can end for. A night manager's name + PIN sign-in opens their own store's nightly prep count; a prep tablet opens on Bulk prep. Apply it after `20261101_staff_personal_login.sql`. It seeds nothing, changes no records and is outside the native installers.

[20261222_waste_reports.sql](20261222_waste_reports.sql) (raw waste intake from the Staff Companion) adds three append-only tables: `prep_inventory.waste_reports` (each entry as it was sent), `waste_report_details` (blanks filled in later) and `waste_report_reviews` (what a manager decided; a recorded one names its waste observation). Apply it after `20261005_prep_observations.sql`. It seeds nothing, changes no stock or cost records and is outside the native installers. Where the backend role is not the table owner, grant it SELECT and INSERT on the three tables.

[20261203_public_api_lockdown.sql](20261203_public_api_lockdown.sql) (pre-Pilot security) removes the Supabase API roles `anon` and `authenticated` from every table, sequence and function in `public`, and from the applying role's default privileges there. The app never uses those roles; row security stays on. Apply it last, as `postgres`, on staging first. It changes no data and is outside the native installers. Check afterwards (expect 0): `SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind IN ('r','v','m','p') AND (has_table_privilege('anon', c.oid, 'SELECT') OR has_table_privilege('authenticated', c.oid, 'SELECT'))`.
