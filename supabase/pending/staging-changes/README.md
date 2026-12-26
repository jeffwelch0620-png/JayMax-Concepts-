# Staging changes with no file in this repository

Drafts for issue 217. **Nothing here has been run anywhere new, and nothing here is needed on production.** Every production step needs Jeff's own yes.

Staging's history holds 28 database changes that have no file in `migrations/`. This folder accounts for all 28, so nobody has to guess whether production is missing one.

| Group | Count | On production |
|---|---|---|
| Already covered by a file here or by the runbook's finishing step | 2 | Not needed |
| Toast changes production already has | 4 | Already there |
| Toast staff time links | 4 | Optional. No Inventory screen uses them. Jeff's own yes if ever wanted |
| Prep agent functions, staging only | 8 | Never |
| Staff companion rehearsal, made-up data | 10 | Never |

**Result:** the 14 updates already planned for production are complete. None of the 28 joins that list.

## The 28, in the order staging ran them

"After" is the change that comes just before it in staging's history. Files marked "here" are in this folder. The rest are listed by name only and kept in the private project folder with the runbook: they belong to other workstreams, not to this app.

| # | Change | After | Group | File |
|---|---|---|---|---|
| 1 | `toast_menu_modifier_links_every_placement` | `toast_menu_roster` | Production has it | By name only |
| 2 | `toast_menu_placement_prices_and_modifier_instances` | 1 | Production has it | By name only |
| 3 | `m5_staff_toast_link_time_entries` | `20261031_login_positions` | Optional | By name only |
| 4 | `m5_toast_time_entries_revision_guard` | 3 | Optional | By name only |
| 5 | `m5_toast_time_entries_overlap_and_reassign` | 4 | Optional | By name only |
| 6 | `m5_toast_time_entries_payload_required_provenance` | 5 | Optional | By name only |
| 7 | `toast_store_payloads_keep_ingestion_metadata` | `20261102_order_schedule_changes` | Production has it | By name only |
| 8 | `i3_sales_weekly_refetch` | `i3_sales_reconcile_fixes` | Production has it | By name only |
| 9 | `par_proposals_one_based_same_unit` | `20261203_agent_issues_par_proposals` | Covered | Here |
| 10 | `agent_api_v1` | 9 | Staging only | By name only |
| 11 | `agent_api_v2` | 10 | Staging only | By name only |
| 12 | `agent_api_v2_count_date_check` | 11 | Staging only | By name only |
| 13 | `agent_api_v2_review_fixes` | 12 | Staging only | By name only |
| 14 | `agent_api_v2_copilot_fixes` | 13 | Staging only | By name only |
| 15 | `agent_api_v3_shadow` | 14 | Staging only | By name only |
| 16 | `agent_api_v3_constraints` | 15 | Staging only | By name only |
| 17 | `agent_shadow_load_request_check` | 16 | Staging only | By name only |
| 18 | `sc03_rehearsal_isolated_auth_checkout` | 17 | Staging only | By name only |
| 19 | `sc03_overnight_reservation_manager_custody` | 18 | Staging only | By name only |
| 20 | `sc03_index_reserved_staff` | 19 | Staging only | By name only |
| 21 | `sc03_employee_list_privacy` | 20 | Staging only | By name only |
| 22 | `sc03_link_isolated_scheduler_rehearsal` | 21 | Staging only | By name only |
| 23 | `bert_synthetic_checkout_restart_readback` | 22 | Staging only | By name only |
| 24 | `bert_synthetic_current_and_ended_receipt` | 23 | Staging only | By name only |
| 25 | `bert_temporary_phone_station_window` | 24 | Staging only | By name only |
| 26 | `rud_synthetic_checkout_recovery` | 25 | Staging only | By name only |
| 27 | `rud_temporary_phone_station_window` | 26 | Staging only | By name only |
| 28 | `count_guards_keep_search_path` | `20261221_count_flows` | Covered | Here |

Staging also holds one small test schema, `sc_pilot`, that no recorded change created. It belongs to the same rehearsal and stays on staging.

Five more Toast changes (`toast_menu_roster` and four `i3_sales_*`) are on both databases but have no file here either. They are not part of the 28 because production already ran them.

## The order for production

This list is for `main` at `528635e` and the runbook as revised on Dec 26 (its steps 13 to 15). The runbook is private and isn't approved yet.

**Before any of it:** production already has steps 1 to 48 of `migrations/APPLY_ORDER.md`, plus `20261025_manager_handoff_notes`, `20261029_salad_manager_notes` and `20261113_menu_portions`. The 14 rest on those, so check them again on the day. If anything differs, stop.

1. The three lockdown steps: `20261203_public_api_lockdown`, then `supabase/pending` steps 2 and 3.
2. These 14, in this order:
   1. `20261203_bulk_run_days_tue_fri`
   2. `20261203_agent_issues_par_proposals`
   3. `20261221_count_zone_units`
   4. `20261221_count_flows`
   5. `20261222_maker_copies_uncounted`
   6. `20261223_count_missed_items`
   7. `20261224_bulk_sheet_entries`
   8. `20261224_usf_unlisted_store_cost`
   9. `20261224_made_not_received`
   10. `20261225_usf_pickup_invoice_posting`
   11. `20261119_auditor_position`
   12. `20261221_staff_roster_roles`
   13. `20261222_waste_reports`
   14. `20261111_prep_task_handoffs`
3. The runbook's finishing step (its step 15).

If the 14 are ever undone after the lockdown, run lockdown step 3 again afterwards. The undo puts back older copies of 15 functions without the setting that step gives them.

A database file merged after `528635e` adds to this list. Go through every one, open pull requests included, before the move and update this list first.

## How it was tested

On throwaway databases with made-up rows only. `compare_structure.sql` compares exact text, so a changed space inside a quoted value or a changed comment counts as a difference. Its first lines say what it leaves out. It is a partial comparison: it can show a difference, not prove two databases are the same in every way.

On PostgreSQL 16, by the builder:

- **A copy of production.** Built from this repository and production's recorded history. Of 4,658 objects, 3 differ from the real production, all functions: comments in one, one line break in another, and a setup function replaced by a stand-in.
- **Lockdown, the 14 and the finishing step on that copy.** What is left between it and the real staging is production's own (Toast reading functions, the app logins' rules, one reporting view, one stricter Toast column), the changes marked optional or staging only above, one list rule that staging writes as two checks and this repository as one, comments in one function, and what the finishing step itself adds.
- **What production must keep.** Unchanged before and after: stand-ins for all 7 scheduled Toast jobs, both app logins, their 66 access rules and table rights, and the 21 Toast functions compared. The Toast save, rebuild and refetch functions ran, and the app login could still read and write.
- **The undo.** Puts the copy back to where it was, once lockdown step 3 is run again.
- **All 28.** The repository's files plus the 28 drafts rebuild staging. Of 5,076 objects, 1 differs: one setting on a rehearsal function. The rehearsal schemas and `sc_pilot` are outside that count.

On PostgreSQL 17, in Inventory CI (`backend/tests/test_staging_changes.py`):

- The comparison catches a changed quoted value, return type, option, setting, sequence, default, check, view and access setting.
- The 14 go in after the lockdown, in the order above, and an app login keeps its rules and rights. The two drafts add nothing that changes how it works.

**Still needed before the move:** the full rehearsal on PostgreSQL 17, which both real databases run. Not covered anywhere: real rows, Supabase's own settings and Edge Functions.
