"""Repeat the selected review checks; never use application/hosted connections."""
import argparse
import os
from pathlib import Path
import subprocess
import sys
from urllib.parse import urlsplit
import xml.etree.ElementTree as ET

ROOT = Path(__file__).resolve().parents[1]
# par_qualification_packet is no longer selected: it pins exact hashes of shared files (the
# migration list, this runner) for the parked hosted-par ritual, so every ordinary change
# fails it. Code is kept; see jmax-workspace docs/SECURITY-SETUP.md (2026-10-28).
OFFLINE_MODULES = ('s1_claim_gates s1_resources s1_failure s1_process s1_activation s1_request_transport s1_observation probe_reproducibility read_only_probe local_query_metrics maintenance_connection planning_numbers backend_planning_prices monetary_completeness catalog_reads db_auxiliary db_tls hosted_auxiliary_trial hosted_backup hosted_backup_cli hosted_build_workflows '
 'managed_development rotate_build_connections provision_build_connections staff_response staff_pin_security pg_routes pg_migrations '
 'connection_transition transition_permissions parallel_install_plan parallel_rotation_review credential_retirement_review '
 'client_handoff_review local_install_recovery local_supervisor_checkpoint local_parallel_install combined_rotation_rehearsal readonly_snapshot '
 'combined_rehearsal_result pooler_denial_contract pooler_drain_trial review_guards review_test_runner').split()
OFFLINE_CLASSES = ('staff_login::StaffLoginModelTests stations::StationModelTests store_transfers::TransferModelTests bulk_supply::BulkModelTests bulk_run_days::BulkRunDayModelTests bulk_daily_pars::BulkDailyParModelTests bulk_quick_count::QuickCountModelTests salad_track::SaladTrackRuleTests count_walk_order::LayoutModelTests staff_walk_order::SheetLayoutTests prep_calculation::BatchPlanTests par_authority::ParAuthorityTests par_authority::PositionTests order_calendar::OrderCalendarTests prep_count_zones::ZoneModelTests inventory_pars::InventoryParValidationTests catalog_integrity::CatalogValidationTests backup_fingerprint::FingerprintGuards deployment_readiness::ReadinessConfigurationTests runtime_permissions::RuntimeProfileTests '
 'runtime_permissions::RuntimeFixtureSafetyTests hosted_test_trial::HostedTrialGuards hosted_test_trial::TrialPoolTests '
 'schema_reconciliation::SchemaComparisonTests native_backup::BackupSafetyTests menu_contract::MenuModelTests '
 'menu_contract::MenuGraphValidationTests native_purchases::ParserTests '
 'apply_additive_migration::AdditivePlanGuards hosted_additive_index::HostedAdapterGuards '
 'hosted_additive_index::HostedReceiptGuards hosted_additive_index::HostedWriterGuards').split()
OFFLINE_CLASSES += ['reviewed_par_install::ParInstallGuards','reviewed_par_install::ParInstallReceiptTests',
                    's1_observation_pg::CollectorFixtureSafetyTests',
                    'par_role_preflight::ParRolePreflightGuards','deployment_readiness::ReadinessBatchTests',
                    'batched_fingerprints::BatchedFingerprintGuards','analytics::AnalyticsModelTests','toast_sales::ToastSalesTests','bulk_prep_sheet::SheetModelTests','prep_progress_view::ProgressModelTests','bulk_manifest::ManifestModelTests','night_count_status::StatusModelTests']
DATABASE_CASES = (
 ('analytics','AnalyticsDatabaseTests','test_a_short_bulk_run_and_a_delivery_accepted_short'),
 ('staff_login','StaffLoginDatabaseTests','test_an_owner_issues_the_first_pin_and_the_employee_replaces_it'),
 ('staff_login','StaffLoginDatabaseTests','test_five_wrong_pins_lock_the_person_until_a_manager_unlocks_them'),
 ('staff_login','StaffLoginDatabaseTests','test_a_session_ends_on_sign_out_idle_new_pin_or_inactive'),
 ('staff_login','StaffLoginDatabaseTests','test_a_session_is_for_one_store_and_never_a_manager'),
 ('staff_login','StaffLoginDatabaseTests','test_a_cook_sees_their_own_tasks_and_confirms_their_own_station'),
 ('staff_login','StaffLoginDatabaseTests','test_a_cook_reports_a_shortage_to_the_shift_leader'),
 ('staff_login','StaffLoginDatabaseTests','test_a_retried_pin_issue_replays'),
 ('staff_login','StaffLoginDatabaseTests','test_pins_can_be_issued_before_sign_in_is_switched_on'),
 ('staff_login','StaffLoginDatabaseTests','test_a_night_manager_signs_in_with_a_pin_and_saves_their_stores_nightly_count'),
 ('staff_login','StaffLoginDatabaseTests','test_a_retried_first_pin_change_signs_in_instead_of_counting_as_wrong'),
 ('stations','StationDatabaseTests','test_a_cooks_queue_follows_their_station_and_named_assignments_win'),
 ('stations','StationDatabaseTests','test_every_stint_is_kept_and_one_station_at_a_time'),
 ('stations','StationDatabaseTests','test_only_boh_shift_leaders_and_up_run_the_board'),
 ('stations','StationDatabaseTests','test_a_retried_end_of_shift_replays_and_never_ends_a_newer_stint'),
 ('stations','StationDatabaseTests','test_an_inactive_persons_open_stint_can_still_be_closed'),
 ('login_positions','LoginPositionTests','test_a_position_sets_the_access_class_and_reaches_the_session'),
 ('login_positions','LoginPositionTests','test_database_keeps_position_and_access_class_together'),
 ('login_positions','LoginPositionTests','test_the_auditor_signs_in_read_only'),
 ('public_api_lockdown','PublicApiLockdownTests','test_api_roles_lose_existing_rights_and_new_objects_get_none'),
 ('public_api_lockdown','PublicApiLockdownTests','test_the_owner_keeps_its_rights'),
 ('store_transfers','StoreTransferDatabaseTests','test_transfer_moves_cost_once_between_store_periods'),
 ('store_transfers','StoreTransferDatabaseTests','test_only_the_right_store_signs_and_closed_periods_are_held'),
 ('store_transfers','StoreTransferDatabaseTests','test_database_refuses_a_forged_cost'),
 ('bulk_supply','BulkSupplyDatabaseTests','test_request_is_par_minus_count_and_feeds_the_makers_run'),
 ('bulk_supply','BulkSupplyDatabaseTests','test_sign_off_order_shortfall_and_one_request_per_run'),
 ('bulk_supply','BulkSupplyDatabaseTests','test_database_refuses_a_forged_request_line'),
 ('bulk_supply','BulkSupplyDatabaseTests','test_run_cannot_be_released_while_a_request_is_uncovered'),
 ('bulk_supply','BulkFlowCountTests','test_a_bulk_count_covers_only_bulk_items_and_a_full_count_still_covers_all'),
 ('bulk_supply','BulkFlowCountTests','test_the_bulk_run_reads_the_bulk_count_not_a_later_salad_count'),
 ('bulk_supply','BulkFlowCountTests','test_a_scheduled_request_reads_the_latest_count_covering_bulk'),
 ('bulk_supply','BulkFlowAwaitingSetupTests','test_a_flow_count_waits_for_its_migration_and_the_setup_reports_no_flows'),
 ('bulk_supply','MakerCopyCountTests','test_a_copy_with_no_par_leaves_the_bulk_count_and_the_run_makes_the_request'),
 ('bulk_supply','MakerCopyCountTests','test_a_bulk_count_saved_before_its_items_left_can_still_be_corrected'),
 ('bulk_supply','MakerCopyCountTests','test_a_missing_count_with_a_par_is_still_not_zero_stock'),
 ('bulk_supply','MakerCopyAwaitingSetupTests','test_a_copy_stays_on_the_bulk_count_and_an_uncounted_copy_is_not_planned'),
 ('bulk_run_days','BulkRunDayDatabaseTests','test_bulk_runs_only_on_tuesday_or_friday_and_spot_requests_any_day'),
 ('bulk_run_days','BulkRunDayDatabaseTests','test_the_par_group_follows_the_run_day'),
 ('bulk_run_days','BulkRunDayDatabaseTests','test_database_refuses_another_day_or_the_wrong_par_group'),
 ('bulk_daily_pars','BulkDailyParDatabaseTests','test_daily_mode_targets_the_sum_of_the_days_each_run_covers'),
 ('bulk_daily_pars','BulkDailyParDatabaseTests','test_switching_mode_flags_a_saved_run_and_each_store_keeps_its_own_mode'),
 ('bulk_daily_pars','BulkDailyParDatabaseTests','test_database_refuses_daily_mode_without_pars_and_keeps_retired_pars'),
 ('bulk_quick_count','QuickCountDatabaseTests','test_the_check_shows_the_spot_prep_needed_before_the_next_run'),
 ('bulk_quick_count','QuickCountDatabaseTests','test_a_requesting_store_counts_spot_requests_on_their_way'),
 ('bulk_quick_count','QuickCountDatabaseTests','test_database_refuses_incomplete_or_changed_quick_counts'),
 ('bulk_supply','BulkFlowCountTests','test_an_item_that_could_not_be_counted_saves_without_a_line'),
 ('bulk_supply','BulkFlowCountTests','test_a_missed_item_is_counted_the_next_morning_on_the_same_count'),
 ('bulk_supply','BulkFlowCountTests','test_a_missed_count_refuses_what_it_should_not_change'),
 ('bulk_supply','BulkFlowCountTests','test_the_database_holds_a_missed_count_to_the_missed_items'),
 ('bulk_supply','BulkFlowCountTests','test_a_missed_count_waits_for_its_migration_and_keeps_a_pinned_search_path'),
 ('bulk_supply','BulkFlowCountTests','test_a_missed_item_says_when_bulk_was_sent_waits_or_came_in'),
 ('bulk_supply','BulkFlowCountTests','test_a_missed_item_keeps_the_counts_own_places_when_the_setup_changed_since'),
 ('bulk_supply','BulkFlowCountTests','test_a_missed_item_goes_onto_a_count_corrected_to_totals_and_one_placed_later_waits'),
 ('bulk_supply','BulkFlowCountTests','test_the_count_sheet_reads_the_last_count_and_par_for_a_second_look'),
 ('bulk_supply','BulkFlowCountTests','test_only_an_item_on_the_count_can_be_marked_not_counted'),
 ('bulk_supply','BulkFlowCountTests','test_what_the_closer_was_asked_and_answered_is_kept_on_the_count'),
 ('bulk_supply','BulkFlowCountTests','test_an_answer_never_holds_up_a_count'),
 ('bulk_supply','BulkFlowCountTests','test_more_than_there_could_be_is_marked_even_when_the_screen_did_not_ask'),
 ('bulk_supply','BulkFlowCountTests','test_a_second_count_the_same_night_is_checked_against_the_night_before'),
 ('bulk_supply','BulkFlowCountTests','test_a_corrected_container_size_is_used_for_both_nights'),
 ('bulk_supply','BulkFlowCountTests','test_correcting_a_number_takes_its_mark_off_and_a_later_batch_does_not'),
 ('bulk_supply','BulkFlowCountTests','test_a_cooks_report_since_the_last_count_silences_the_check_but_not_a_correction'),
 ('bulk_supply','BulkFlowCountTests','test_a_flagged_number_goes_from_the_count_to_the_morning_and_a_correction_takes_it_off'),
 ('bulk_supply','BulkFlowCountTests','test_a_check_that_fails_never_holds_up_the_count'),
 ('bulk_supply','BulkFlowCountTests','test_an_answer_about_a_missed_item_joins_the_count'),
 ('bulk_supply','BulkFlowCountTests','test_one_item_that_could_not_be_counted_does_not_hold_the_request'),
 ('bulk_prep_sheet','BulkPrepSheetDatabaseTests','test_sheet_lists_both_stores_with_par_on_hand_need_and_batches'),
 ('bulk_prep_sheet','BulkPrepSheetDatabaseTests','test_an_uncounted_item_says_check_before_prep_and_keeps_every_other_line'),
 ('bulk_prep_sheet','BulkPrepSheetDatabaseTests','test_an_odd_number_is_on_the_sheet_and_in_the_request_check_and_stays_with_the_count_that_was_used'),
 ('bulk_prep_sheet','BulkPrepSheetDatabaseTests','test_the_kitchens_own_uncounted_item_has_no_need_but_can_still_be_made'),
 ('bulk_prep_sheet','BulkPrepSheetDatabaseTests','test_made_for_another_store_signs_off_through_bulk_supply'),
 ('bulk_prep_sheet','BulkPrepSheetDatabaseTests','test_kitchens_copy_of_another_stores_item_with_no_par_is_only_on_that_stores_section'),
 ('bulk_prep_sheet','BulkSheetEntryDatabaseTests','test_entries_reach_the_managers_sheet_and_change_nothing_else'),
 ('bulk_prep_sheet','BulkSheetEntryDatabaseTests','test_only_a_prep_tablet_at_its_own_kitchen_enters'),
 ('bulk_prep_sheet','BulkSheetEntryDatabaseTests','test_an_entry_for_a_request_that_was_sent_again_stays_off'),
 ('bulk_forecast','BulkForecastDatabaseTests','test_loaded_amounts_show_beside_the_par_and_change_nothing_else'),
 ('bulk_forecast','BulkForecastDatabaseTests','test_no_count_shows_the_need_and_no_amount_to_make'),
 ('bulk_forecast','BulkForecastDatabaseTests','test_the_newest_file_from_before_the_run_is_the_one_used'),
 ('bulk_forecast','BulkForecastDatabaseTests','test_a_day_typed_as_zero_in_planning_is_closed'),
 ('bulk_forecast','BulkForecastDatabaseTests','test_a_retried_load_is_saved_once_and_a_reused_key_is_refused'),
 ('bulk_forecast','BulkForecastDatabaseTests','test_items_that_dont_match_are_named_and_a_file_with_none_is_refused'),
 ('bulk_forecast','BulkForecastDatabaseTests','test_a_retry_says_what_was_loaded_even_after_the_list_changed'),
 ('bulk_forecast','BulkForecastDatabaseTests','test_a_trace_short_is_kept_so_pieces_round_up'),
 ('bulk_forecast','BulkForecastDatabaseTests','test_only_someone_who_sets_pars_can_load'),
 ('bulk_manifest','BulkManifestDatabaseTests','test_a_signed_off_request_prints_as_a_manifest_for_both_stores'),
 ('prep_progress_view','BulkProgressDatabaseTests','test_making_store_sees_its_own_bulk_and_the_other_stores_part_with_comments'),
 ('prep_progress_view','BulkProgressDatabaseTests','test_requesting_store_reads_only_its_own_read_only_copy'),
 ('prep_progress_view','DatedProgressDatabaseTests','test_dated_task_progress_exceptions_and_comments'),
 ('prep_progress_view','DatedProgressDatabaseTests','test_without_task_progress_the_page_still_reads'),
 ('prep_count_zones','PrepCountZoneTests','test_zone_count_adds_up_zones_and_keeps_the_breakdown'),
 ('prep_count_zones','PrepCountZoneTests','test_zones_must_match_the_layout'),
 ('prep_count_zones','PrepCountZoneTests','test_layout_places_every_item_and_replays_by_key'),
 ('prep_count_zones','PrepCountZoneTests','test_database_refuses_zone_rows_that_do_not_add_up'),
 ('prep_count_zones','ZoneUnitTests','test_zones_in_their_own_units_add_up_in_base_amounts'),
 ('prep_count_zones','ZoneUnitTests','test_a_total_that_is_not_exact_in_the_line_unit_is_refused'),
 ('prep_count_zones','ZoneUnitTests','test_a_unit_from_another_item_is_refused'),
 ('prep_count_zones','ZoneUnitTests','test_zone_units_wait_for_their_migration'),
 ('prep_count_zones','ZoneUnitTests','test_database_refuses_zone_units_that_do_not_add_up'),
 ('prep_calculation','BatchPlanDatabaseTests','test_saved_plan_is_the_fewest_whole_batches_covering_the_deficit'),
 ('prep_calculation','BatchPlanDatabaseTests','test_database_refuses_an_unrounded_or_oversized_plan'),
 ('staff_walk_order','StaffWalkOrderTests','test_sheet_follows_walk_order_and_acceptance_keeps_location_quantities'),
 ('staff_walk_order','StaffWalkOrderTests','test_blank_location_is_incomplete_and_wrong_shapes_are_refused'),
 ('staff_walk_order','StaffWalkOrderTests','test_sheet_issued_before_a_walk_order_stays_totals_only'),
 ('count_walk_order','CountWalkOrderTests','test_layout_follows_walk_order_and_places_every_item'),
 ('count_walk_order','CountWalkOrderTests','test_location_quantities_add_up_to_the_count_total'),
 ('count_walk_order','CountWalkOrderTests','test_blank_location_leaves_item_uncounted_and_mismatches_are_refused'),
 ('count_walk_order','CountWalkOrderTests','test_database_refuses_location_rows_outside_the_counts_layout'),
 ('salad_track','SaladTrackDatabaseTests','test_salad_plan_saves_at_berts_and_is_refused_elsewhere'),
 ('salad_track','SaladTrackDatabaseTests','test_database_refuses_salad_outside_berts_even_without_the_api'),
 ('s1_observation_pg','S1CollectorDatabaseTests','test_complete_collector_reads_real_metadata_ledger_and_audit_without_writes'),
 ('s1_observation_pg','S1CollectorDatabaseTests','test_real_disposable_identity_without_adapter_is_refused_and_closed'),
 ('s1_observation_pg','S1CollectorDatabaseTests','test_real_ledger_shape_failure_preserves_prefix_and_skips_audit'),
 ('s1_observation_pg','S1CollectorDatabaseTests','test_seventy_ledger_rows_report_full_aggregate_and_keep_newest_sixty_four'),
 ('s1_observation_pg','S1CollectorDatabaseTests','test_server_statement_timeout_has_sqlstate_and_label_before_client_deadline'),
 ('s1_observation_pg','S1CollectorDatabaseTests','test_untruncated_coverage_and_newest_session_groups_use_one_observation'),
 ('read_only_probe_pg','ReadOnlyProbeDatabaseTests','test_complete_two_families_preserve_rows_catalog_sequence_and_independent_hash_formats'),
 ('read_only_probe_pg','ReadOnlyProbeDatabaseTests','test_full_cursor_fallback_and_sequences_are_included_in_envelopes'),
 ('read_only_probe_pg','ReadOnlyProbeDatabaseTests','test_unknown_inventory_or_unapproved_discovery_refuses_before_hashing'),
 ('read_only_probe_pg','ReadOnlyProbeDatabaseTests','test_missing_original_and_backup_catalog_or_relation_results_fail_closed'),
 ('read_only_probe_pg','ReadOnlyProbeDatabaseTests','test_snapshot_enforces_readonly_and_refuses_every_mutation_and_sequence_advance'),
 ('read_only_probe_pg','ReadOnlyProbeDatabaseTests','test_timeout_cancel_and_resource_failure_rollback_without_retry'),
 ('read_only_probe_pg','ReadOnlyProbeDatabaseTests','test_observed_slow_query_holds_and_later_family_never_runs'),
 ('batched_fingerprints','BatchedFingerprintDatabaseTests','test_original_projection_oracle_exclusions_and_chunk_boundaries'),
 ('batched_fingerprints','BatchedFingerprintDatabaseTests','test_backup_oracle_fallback_sequences_and_path_counters'),
 ('batched_fingerprints','BatchedFingerprintDatabaseTests','test_late_rows_and_original_columns_detect_drift'),
 ('batched_fingerprints','BatchedFingerprintDatabaseTests','test_missing_duplicate_extra_malformed_positions_refuse_without_fallback'),
 ('batched_fingerprints','BatchedFingerprintDatabaseTests','test_timeout_fails_closed_and_recovers_same_connection'),
 ('batched_fingerprints','BatchedFingerprintDatabaseTests','test_new_metric_bindings_attribute_both_families'),
 ('batched_fingerprints','BatchedFingerprintDatabaseTests','test_snapshot_phases_do_not_reuse_digests'),
 ('local_query_metrics_pg','LocalQueryMetricsDatabaseTests','test_iteration_cached_uncached_empty_exact_batch_and_early_exit'),
 ('local_query_metrics_pg','LocalQueryMetricsDatabaseTests','test_awaited_cursor_manual_fetch_forward_and_driver_refusals'),
 ('local_query_metrics_pg','LocalQueryMetricsDatabaseTests','test_nested_context_and_manual_transactions_preserve_commit_and_rollback'),
 ('local_query_metrics_pg','LocalQueryMetricsDatabaseTests','test_timeout_and_cancellation_are_propagated_and_connection_recovers'),
 ('local_query_metrics_pg','LocalQueryMetricsDatabaseTests','test_actual_backup_sequence_and_fallback_match_unwrapped_results'),
 ('inventory_pars','InventoryParTests','test_recovery_status_is_readonly_and_exact_retries_preserve_accounting'),
 ('inventory_pars','InventoryParTests','test_recovery_distinguishes_saved_superseded_and_unsaved_fenced_requests'),
 ('inventory_pars','InventoryParTests','test_recovery_rejects_changed_identity_and_holds_changed_profiles'),
 ('inventory_pars','InventoryParTests','test_recovery_withdrawal_authorization_and_missing_storage'),
 ('runtime_permissions','RuntimePermissionTests','test_later_par_schema_is_held_without_inheriting_candidate_access'),
 ('inventory_pars','InventoryParTests','test_unconfirmed_legacy_default_and_missing_installation_are_not_zero_targets'),
 ('inventory_pars','InventoryParTests','test_exact_target_zero_withdrawal_and_actor_are_metadata_only'),
 ('inventory_pars','InventoryParTests','test_parallel_retries_and_stale_versions_never_replace_a_newer_target'),
 ('inventory_pars','InventoryParTests','test_changed_supplier_keeps_target_and_changed_count_conversion_requires_review'),
 ('inventory_pars','InventoryParTests','test_missing_units_wrong_location_access_and_missing_revision_are_refused'),
 ('inventory_pars','InventoryParTests','test_history_guards_and_failed_insert_roll_back_review_and_store_revision'),
 ('inventory_pars','InventoryParTests','test_review_history_exact_retry_and_accounting_survive_disposable_restore'),
 ('inventory_pars','InventoryParTests','test_small_and_large_exact_targets_roundtrip_without_float_rounding'),
 ('inventory_pars','InventoryParTests','test_fixed_decimal_save_replay_reads_and_history_preserve_exact_request_identity'),
 ('legacy_prep_atomicity','LegacyPrepAtomicityTests','test_single_item_extreme_quantities_refuse_before_any_stock_write'),
 ('legacy_prep_atomicity','LegacyPrepAtomicityTests','test_single_item_finite_completion_and_zero_price_preserve_actual_facts'),
 ('legacy_prep_atomicity','LegacyPrepAtomicityTests','test_single_item_late_database_failure_rolls_back_stock_and_progress'),
 ('legacy_prep_atomicity','LegacyPrepAtomicityTests','test_direct_item_missing_price_has_specific_message_without_any_stock_write'),
 ('legacy_prep_atomicity','LegacyPrepAtomicityTests','test_direct_missing_later_price_is_refused_before_any_stock_write'),
 ('legacy_prep_atomicity','LegacyPrepAtomicityTests','test_task_missing_later_price_is_refused_before_any_stock_write'),
 ('legacy_prep_atomicity','LegacyPrepAtomicityTests','test_unknown_supplier_conversion_is_refused_before_any_prep_write'),
 ('legacy_prep_atomicity','LegacyPrepAtomicityTests','test_legacy_helper_ignores_unavailable_supplier_and_keeps_selected_unknown'),
 ('shared_catalog','SharedCatalogTests','test_a_location_adds_its_own_vendor_to_a_shared_item'),
 ('shared_catalog','SharedCatalogTests','test_shared_global_changes_and_conflicting_duplicate_sku_are_held_atomically'),
 ('shared_catalog','SharedCatalogTests','test_backend_planning_prices_use_location_alias_and_never_change_actual_report'),
 ('shared_catalog','SharedCatalogTests','test_monetary_reader_holds_preserve_adapter_evidence_and_actual_report'),
 ('legacy_prep_atomicity','LegacyPrepAtomicityTests','test_direct_later_invalid_cost_or_arithmetic_reaches_no_stock_writes'),
 ('legacy_prep_atomicity','LegacyPrepAtomicityTests','test_task_later_invalid_cost_or_arithmetic_reaches_no_stock_writes'),
 ('legacy_prep_atomicity','LegacyPrepAtomicityTests','test_direct_happy_path_deducts_both_and_writes_one_log'),
 ('legacy_prep_atomicity','LegacyPrepAtomicityTests','test_task_happy_path_deducts_both_and_updates_progress_once'),
 ('legacy_prep_atomicity','LegacyPrepAtomicityTests','test_direct_late_database_error_rolls_back_all_facts'),
 ('legacy_prep_atomicity','LegacyPrepAtomicityTests','test_task_late_database_error_rolls_back_all_facts_and_progress'),
 ('legacy_prep_atomicity','LegacyPrepAtomicityTests','test_unsafe_output_or_container_is_refused_before_any_stock_write'),
 ('shared_catalog','SharedCatalogTests','test_unsafe_planning_catalog_keeps_actual_report_and_reads_available'),
 ('legacy_prep_cutover','LegacyPrepCutoverTests','test_old_reads_work_before_cutover_then_flags_off_schema_holds_current_figures'),
 ('legacy_prep_cutover','LegacyPrepCutoverTests','test_flags_off_writers_cannot_restart_parallel_stock_after_batch_schema'),
 ('shared_catalog','SharedCatalogTests','test_catalog_supported_decimal_boundaries_roundtrip_without_rounding'),
 ('shared_catalog','SharedCatalogTests','test_catalog_extreme_decimals_are_422_without_changing_catalog_or_revision'),
 ('shared_catalog','SharedCatalogTests','test_exact_catalog_roundtrip_keeps_shared_metadata_profiles_and_actual_report'),
 ('manual_purchases','ManualPurchaseTests','test_capture_recovery_manual_absent_saved_and_partial_attachment_reads_are_readonly'),
 ('manual_purchases','ManualPurchaseTests','test_capture_recovery_rejects_changed_manual_body_foreign_scope_and_replay_actor'),
 ('manual_purchases','ManualPurchaseTests','test_capture_recovery_csv_requires_projection_and_raw_source_requires_only_bytes'),
 ('manual_purchases','ManualPurchaseTests','test_capture_recovery_filename_transport_matches_raw_probe_without_decoding_literals'),
 ('manual_purchases','ManualPurchaseTests','test_capture_recovery_status_requires_capture_role_and_location_without_writes'),
 ('backup_fingerprint','FingerprintDatabaseTests','test_server_cursor_fallback_and_legacy_fingerprints_are_equivalent'),
 ('apply_additive_migration','HostedBackupLocalDatabaseTests','test_export_deadline_and_operator_cancel_remove_only_owned_database_sessions'),
 ('apply_additive_migration','HostedBackupLocalDatabaseTests','test_direct_maintenance_export_restores_rows_and_closes_owned_transport'),
 ('apply_additive_migration','HostedBackupLocalDatabaseTests','test_encrypted_export_restore_and_close_failure_stay_disposable'),
 ('posted_invoice_corrections','PostedInvoiceCorrectionTests','test_recovery_identity_survives_same_version_correction_and_exact_retry'),
 ('posted_invoice_corrections','PostedInvoiceCorrectionTests','test_recovery_identity_survives_reissued_version_correction_and_exact_retry'),
 ('posted_invoice_corrections','PostedInvoiceCorrectionTests','test_competing_review_reads_winning_request_identity_without_another_posting'),
 ('posted_invoice_corrections','PostedInvoiceCorrectionTests','test_submitted_correction_status_before_and_after_commit_is_readonly_and_exact_retry_preserves_all_facts'),
 ('posted_invoice_corrections','PostedInvoiceCorrectionTests','test_submitted_correction_status_distinguishes_competitor_later_replacement_and_wrong_actor_or_body'),
 ('posted_invoice_corrections','PostedInvoiceCorrectionTests','test_submitted_correction_status_holds_changed_period_source_and_access_without_writes'),
 ('posted_invoice_corrections','PostedInvoiceCorrectionTests','test_submitted_correction_replay_requires_same_actor_version_and_body'),
 ('posted_invoice_corrections','PostedInvoiceCorrectionTests','test_submitted_correction_foreign_invoice_key_is_refused_without_returning_foreign_details'),
 ('posted_invoice_corrections','PostedInvoiceCorrectionTests','test_submitted_correction_discard_race_only_first_stale_predecessor_command_applies'),
 ('native_order_receiving','NativeOrderReceivingTests','test_unknown_catalog_factor_has_separate_confirmed_physical_profile'),
 ('native_order_receiving','NativeOrderReceivingTests','test_profile_retry_staleness_and_fixed_base_unit_guards'),
 ('combined_prep_cutover','CombinedPrepCutoverTests','test_combined_trial_counts_purchases_staff_containers_period_correction_and_restore'),
 ('owner_runtime_recovery','OwnerRuntimeRecoveryTests','test_ordinary_owner_inventory_transactions_and_restore_preserve_exact_replay'),
 ('prep_correction_review','PrepCorrectionReviewTests','test_dependency_review_uses_location_identity_and_feature_boundary'),
 ('prep_correction_review','PrepCorrectionReviewTests','test_dependency_graph_holds_current_use_but_keeps_released_descendants_as_history'),
 ('menu_contract','MenuContractTests','test_history_review_recipe_deletion_requires_revision_and_location'),
 ('menu_contract','MenuContractTests','test_history_review_cascading_stock_and_planning_references_are_retained'),
 ('menu_contract','MenuContractTests','test_definition_changes_leave_actual_report_and_purchase_facts_unchanged'),
 ('order_commands','OrderCommandTests','test_order_editor_cannot_approve_even_after_another_editor_changes_content'),
 ('order_commands','OrderCommandTests','test_installed_workflow_holds_legacy_and_flag_off_writes_before_side_effects'),
 ('order_commands','OrderCalendarTests','test_positions_gate_order_creation_and_approval'),
 ('order_commands','OrderCalendarTests','test_late_submit_needs_a_reason_and_records_it_once'),
 ('order_commands','OrderCalendarTests','test_calendar_shows_overdue_count_late_order_and_what_is_on_order'),
 ('order_commands','OrderCalendarTests','test_only_an_owner_or_ops_lead_changes_the_schedule_and_cycles_follow_it'),
 ('order_commands','OrderCalendarTests','test_weekly_days_are_set_and_removed_with_their_history'),
 ('order_commands','OrderCalendarTests','test_an_order_keeps_its_delivery_when_the_schedule_changes'),
 ('order_commands','OrderCalendarTests','test_far_ahead_moves_cannot_stack_and_have_a_limit'),
 ('staff_prep_counts','StaffPrepCountsTests','test_review_corrections_count_author_cannot_accept_after_staff_revision'),
 ('staff_count_drafts','StaffCountDraftTests','test_counter_cannot_accept_their_own_count_when_self_acceptance_is_off'),
 ('staff_count_drafts','StaffCountDraftTests','test_counter_accepts_their_own_count_when_self_acceptance_is_on'),
 ('staff_prep_production','StaffProductionTests','test_a_signed_in_cook_submits_verified_output_as_themself'),
 ('staff_prep_production','StaffProductionTests','test_shift_leaders_accept_kitchen_managers_send_back_and_reassign'),
 ('staff_prep_production','StaffProductionTests','test_shift_leaders_assign_open_tasks_and_kitchen_managers_reassign'),
 ('staff_prep_production','StaffProductionTests','test_review_corrections_production_author_and_claimed_roster_cannot_accept'),
 ('staff_prep_production','StaffProductionTests','test_review_corrections_production_root_collision_across_stores_and_revision_ids'),
 ('staff_prep_production','StaffProductionTests','test_review_corrections_production_cross_module_key_rolls_back_all_effects'),
 ('container_waste','ContainerWasteTests','test_review_corrections_waste_cross_module_key_rolls_back_contents_and_journal'),
 ('container_waste','ContainerWasteTests','test_direct_waste_single_withdrawal_storage_service_and_food_cost_independent'),
 ('native_purchases','PurchaseIntegrationTests','test_received_date_cost_fee_tax_and_track_isolation'),
 ('native_purchases','PurchaseIntegrationTests','test_capture_roundtrip_all_raw_and_typed_fields'),
 ('native_purchases','PurchaseIntegrationTests','test_current_source_follows_reissued_invoice_across_files_without_writes'),
 ('native_purchases','PurchaseIntegrationTests','test_source_lookup_index_preserves_reads_and_supports_selective_lookup'),
 ('deployment_readiness','DeploymentReadinessTests','test_readiness_holds_missing_or_wrong_source_lookup_index'),
 ('deployment_readiness','DeploymentReadinessTests','test_readiness_detects_function_exposure_then_hardens_full_chain_and_restores'),
 ('actual_inventory','ActualInventoryTests','test_explicit_value_usage_math_ignores_sales_flag_and_prep'),
 ('actual_inventory','ActualInventoryTests','test_prepared_items_excluded_and_fixed_unit_conflict_rolls_back'),
 ('actual_inventory','ActualInventoryTests','test_a_counted_boundary_takes_a_recount_not_a_second_count'),
 ('actual_inventory','ActualInventoryTests','test_only_credits_and_returns_link_to_a_matching_receipt'))
DATABASE_CASES += tuple(('usf_store_cost', 'UsfStoreCostTests', name) for name in (
    'test_charge_not_on_lines_posts_as_separate_store_cost',
    'test_database_refuses_a_gap_without_the_store_cost_policy',
    'test_large_gaps_totals_below_lines_and_credits_stay_held',
    'test_correction_of_a_store_cost_invoice_keeps_the_store_cost'))
DATABASE_CASES += tuple(('usf_pickup_invoice', 'UsfPickupInvoiceTests', name) for name in (
    'test_pickup_invoice_is_refused_before_and_posts_after',
    'test_pickup_invoice_keeps_the_store_cost_and_can_be_corrected',
    'test_every_other_type_reads_as_before'))
DATABASE_CASES += tuple(('apply_additive_migration', 'AdditiveDatabaseTests', name) for name in (
 'test_readonly_nested_failure_rolls_back_savepoint_and_keeps_outer_transaction',
 'test_dry_run_is_readonly_and_success_is_durable_without_business_changes',
 'test_failed_ledger_insert_rolls_back_the_index_and_all_history',
 'test_lost_commit_ack_is_unknown_until_fresh_read_and_never_blindly_reapplied',
 'test_partial_or_changed_native_body_and_changed_older_history_are_refused',
 'test_changed_checksum_or_database_rows_hold_before_ddl',
 'test_existing_or_wrong_index_without_ledger_is_refused',
 'test_unrelated_readiness_failure_is_refused',
 'test_lock_contention_times_out_without_recording_or_index_creation',
 'test_wrong_database_identity_and_nested_application_are_refused',
 'test_reconcile_refuses_partial_index_and_forged_additive_history',
 'test_unresolved_writer_holds_reconciliation_until_disconnect_proves_rollback',
 'test_cli_modes_require_reviewed_plan_hash_and_keep_existing_receipts'))
DATABASE_CASES += tuple(('hosted_additive_index', 'HostedAdapterDatabaseTests', name) for name in (
 'test_hosted_wrapper_is_readonly_then_preserves_exact_food_cost',
 'test_hosted_permission_checks_reject_client_private_access',
 'test_hosted_permission_checks_refuse_initial_ledger_column_exposure',
 'test_changed_ledger_defaults_permissions_and_uniqueness_hold_before_ddl',
 'test_duplicate_versions_cannot_collapse_into_fingerprint_map',
 'test_backup_sequence_drift_is_refused_inside_locked_apply',
 'test_precommit_backup_guard_failure_rolls_back_index_and_ledger',
 'test_hosted_commit_ack_loss_reconciles_without_reapplication',
 'test_hosted_active_writer_prevents_false_unapplied_reconciliation',
 'test_write_committing_during_lock_wait_is_seen_before_ddl',
 'test_reviewed_idle_login_holds_prepare_and_apply_before_table_locks',
 'test_unknown_login_write_transaction_holds_but_idle_observer_does_not',
 'test_activity_refresh_sees_new_session_in_same_transaction',
 'test_new_login_after_preflight_is_refused_by_locked_guard',
 'test_restricted_observer_cannot_claim_other_sessions_are_drained'))
DATABASE_CASES += tuple(('par_role_preflight', 'ParRolePreflightDatabaseTests', name) for name in (
 'test_readonly_report_keeps_catalog_accounting_and_role_inventory_unchanged',
 'test_real_refusals_report_only_the_evaluated_prefix',
 'test_public_and_extensions_findings_are_observed_without_waiving_installer_rules',
 'test_injected_write_is_refused_and_connection_is_closed_without_a_report'))
# Full par-install cases are not selected: the parked hosted-par installer requires every
# migration in the official list to be installed, so each later migration that adds tables
# fails them. Hold-rule cases below still run. See jmax-workspace docs/SECURITY-SETUP.md.
DATABASE_CASES += tuple(('reviewed_par_install', 'ParInstallDatabaseTests', name) for name in (
 'test_direct_snapshot_retains_legacy_fields_without_discarded_capture',
 'test_backend_classification_and_plan_bindings_cannot_be_omitted_or_relabelled',
 'test_backend_ledger_table_and_column_exposure_hold_before_plan',
 'test_backend_trust_never_waives_browser_private_access',
 'test_backend_authority_membership_and_future_defaults_are_held',
 'test_backend_hold_rules_classify_real_catalog_refusals',
 'test_classified_backend_still_holds_live_writers_and_changed_permissions',
 'test_browser_column_only_access_is_denied_with_a_classified_backend',
 'test_changed_source_plan_reference_flags_or_backup_binding_are_refused',
 'test_prior_missing_changed_extra_history_and_wrong_index_are_held',
 'test_ledger_failure_rolls_back_table_function_and_store_state',
 'test_unresolved_transaction_blocks_false_unapplied_result_until_disconnect',
 'test_default_grant_and_unexpected_policy_cannot_hide_in_new_delta',
 'test_drift_late_writer_and_precommit_guard_failure_roll_back',
 'test_known_and_unknown_writer_guards_and_hidden_activity_fail_closed',
 'test_write_committing_during_lock_wait_invalidates_plan',
))

# Existing tests that were in no list (2026-12-26). Database cases are each class's own tests that pass on a
# disposable database; out-of-date cases in these files and those needing other setup are not selected.
OFFLINE_MODULES += ['hosted_runtime_reference','toast_payload_backup','workflow_reads']
OFFLINE_CLASSES += ['prep_batches::BatchBoundaryTests','prep_containers::ContainerValidationTests','prep_day_tasks::PrepDayValidationTests',
                    'prep_execution::ExecutionValidationTests','prep_mapping::PrepConversionTests','prep_observations::ObservationBoundaryTests',
                    'prep_openings::OpeningBoundaryTests','prep_period_journal::JournalBoundaryTests','prep_periods::PeriodBoundaryTests',
                    'prep_planning::PrepPlanningValidationTests','prep_progress::ProgressValidationTests','staff_prep_tasks::StaffTaskValidationTests',
                    'supplier_contacts::SupplierContactValidationTests','supplier_prices::SupplierPriceValidationTests']
DATABASE_CASES += tuple(('actual_inventory_corrections','CorrectionTests',name) for name in (
 'test_concurrent_new_close_and_reopen_cannot_omit_a_period',
 'test_delayed_close_retry_reports_history_after_reopening',
 'test_late_purchase_and_linked_credit_allow_unchanged_counts_reclose',
 'test_opening_shared_with_active_previous_period_is_protected',
 'test_permissions_location_reason_and_database_suffix_guards',
 'test_reopen_is_atomic_idempotent_and_frozen',
 'test_replacement_can_itself_be_reopened_without_double_counting_history',
 'test_shared_count_correction_preserves_reports_and_recloses_in_order',
 'test_stale_preview_after_new_close_rolls_back'))
DATABASE_CASES += tuple(('actual_inventory_corrections','CorrectionUpgradeTests',name) for name in (
 'test_upgrade_preserves_existing_count_and_closed_report_facts',))
DATABASE_CASES += tuple(('actual_inventory_scope_bridges','ScopeBridgeTests',name) for name in (
 'test_accept_retry_concurrency_and_immutable_handoff',
 'test_add_zero_item_carries_value_and_closes_next_scope_with_new_purchase',
 'test_anchor_change_makes_preview_stale_without_writing_handoff',
 'test_nonzero_removed_stock_cannot_disappear',
 'test_pending_old_scope_period_cannot_be_remapped_into_new_scope',
 'test_physical_boundary_and_newer_scope_are_required',
 'test_remove_zero_item_and_hold_future_out_of_scope_purchase',
 'test_reopening_invalidates_handoff_and_rebuild_preserves_both_scope_generations'))
DATABASE_CASES += tuple(('hosted_install_preservation','PreservationTests',name) for name in (
 'test_additive_columns_preserve_original_projection_and_original_changes_are_detected',
 'test_exact_synthetic_roster_uuid_does_not_hide_original_staff_changes',
 'test_identifier_quoting_and_changed_columns_are_explicit',
 'test_old_migration_statement_changes_cannot_hide_behind_same_version_and_name',
 'test_only_exact_new_synthetic_identities_can_be_excluded_and_old_changes_still_detected',
 'test_original_table_locks_block_writes_only_until_commit',
 'test_removed_retyped_and_missing_tables_hold',
 'test_same_values_with_different_multiplicity_are_detected',
 'test_synthetic_activity_exclusion_preserves_existing_and_unattributed_audit_rows',
 'test_timezone_normalization_does_not_change_session_timezone'))
DATABASE_CASES += tuple(('hosted_native_install','NativeInstallTests',name) for name in (
 'test_actual_staff_routes_preserve_track1_and_require_independent_exact_count_review',
 'test_commit_is_visible_to_new_connection_and_original_values_and_history_survive',
 'test_committed_concurrent_workflow_survives_pool_restart_and_original_stores_are_untouched',
 'test_delivery_version_collision_and_unreviewed_catalog_hold',
 'test_failed_mid_chain_rolls_back_ddl_and_all_new_history',
 'test_lost_commit_acknowledgement_is_unknown_until_independently_reconciled',
 'test_nonowner_runtime_role_can_review_staff_production_with_scoped_rls_and_no_ddl',
 'test_staff_assignment_pending_production_independent_acceptance_finish_and_restart',
 'test_stale_rows_or_historical_sql_hold_before_native_ddl',
 'test_unreviewed_mandatory_ledger_field_and_edited_applied_body_hold'))
DATABASE_CASES += tuple(('native_entry_boundaries','NativeEntryBoundaryTests',name) for name in (
 'test_count_guard_is_disabled_when_actual_inventory_is_disabled',
 'test_manager_manual_capture_stays_separate_from_posting_and_pin_entry',
 'test_retired_entry_routes_cannot_change_stock_counts_or_purchases',
 'test_server_history_retains_signed_corrections_and_zero_food_sources'))
DATABASE_CASES += tuple(('native_inventory_views','NativeInventoryViewTests',name) for name in (
 'test_count_date_and_timing_order_beat_backdated_entry_and_future_count',
 'test_empty_and_purchase_only_states_do_not_invent_inventory',
 'test_incomplete_recount_and_new_scope_hold_totals_without_old_fallback',
 'test_last_count_value_ignores_stock_prices_portions_and_prepped_items',
 'test_missing_native_schema_raises_instead_of_zero_or_legacy_fallback',
 'test_received_window_and_signed_corrections_ignore_supplier_and_future_dates'))
DATABASE_CASES += tuple(('po_receipt_reconciliation','POReconciliationTests',name) for name in (
 'test_extras_and_completed_closed_period_keep_accounting_and_completion_unchanged',
 'test_new_invoice_correction_invalidates_review_before_any_reconciliation_write',
 'test_other_invoice_order_location_and_current_comparison_cannot_be_substituted',
 'test_other_stale_invoice_stays_held_and_changes_invalidate_parallel_preview',
 'test_reclassification_can_remove_food_delivery_without_removing_invoice_history',
 'test_reconciled_history_units_source_bytes_and_report_survive_native_recovery',
 'test_reconciliation_history_and_child_rows_are_sealed_and_partial_insert_rolls_back',
 'test_replacement_restores_partial_receiving_without_counting_both_generations',
 'test_same_key_concurrent_retry_replays_and_changed_review_conflicts',
 'test_successive_corrections_and_competing_reviews_extend_only_one_chain',
 'test_supplier_reissued_source_invalidates_old_preview_and_reconciles_new_line_ids'))
DATABASE_CASES += tuple(('prep_batches','PrepBatchTests',name) for name in (
 'test_any_lot_balance_change_requires_fresh_review_even_when_output_remains_sufficient',
 'test_atomic_failure_rolls_back_header_policy_and_movements',
 'test_consumer_replacement_releases_its_own_prior_allocations_atomically',
 'test_consumer_void_releases_source_and_then_producer_can_be_corrected',
 'test_dst_repeated_hour_preserves_offset_and_large_exact_quantities_do_not_round',
 'test_foreign_store_lot_missing_ingredients_and_future_source_are_held',
 'test_legacy_writers_are_blocked_before_any_database_call_only_when_pilot_enabled',
 'test_lot_overdraw_stale_preview_and_parallel_allocation_are_held',
 'test_nested_batch_consumes_recorded_prepared_lot_without_second_raw_withdrawal',
 'test_old_producing_recipe_lot_remains_usable_under_current_standard_recipe',
 'test_parallel_corrections_cannot_fork_and_retries_keep_the_original_event',
 'test_parallel_cross_store_key_reuse_returns_conflict_without_a_database_error',
 'test_raw_piece_and_prepared_bag_have_distinct_identities_without_false_loss_math',
 'test_recovery_retains_corrections_allocation_projection_and_sealed_facts',
 'test_replacement_and_void_append_exact_reversals_and_preserve_history',
 'test_restored_transaction_identifier_collision_cannot_append_old_batch_or_recipe_children',
 'test_safe_parallel_retry_changed_key_payload_and_replay_after_correction',
 'test_sealed_children_immutable_facts_and_reviewed_movement_tampering_are_rejected',
 'test_source_setup_change_holds_new_batch_but_retains_historical_snapshot',
 'test_timezone_date_naive_timestamp_unknown_loss_and_recipe_estimate_are_explicit',
 'test_trim_is_included_once_and_actual_food_cost_is_unchanged'))
DATABASE_CASES += tuple(('prep_containers','PrepContainerTests',name) for name in (
 'test_container_reservations_share_limits_with_prep_and_waste',
 'test_count_derived_opening_output_keeps_container_dependencies',
 'test_dependencies_block_batch_correction_and_flags_off_hold_legacy',
 'test_direct_sql_rejects_forged_balanced_quantity_and_orphan_command',
 'test_exact_retry_races_stale_movement_and_key_body_binding',
 'test_failure_rolls_back_command_children_and_store_revision',
 'test_future_unpack_cannot_fund_backdated_waste_prep_or_fill',
 'test_history_review_recipe_delete_with_container_hold_preserves_legacy_source',
 'test_nominal_capacity_is_not_actual_fill_and_unknown_cannot_become_zero',
 'test_partial_transfers_returns_and_unpack_preserve_accounting_and_total',
 'test_profile_revision_holds_new_fills_but_pins_existing_contents',
 'test_tiny_contents_and_movements_remain_exact_below_input_scale',
 'test_unpacked_contents_cannot_be_undone_after_reallocation',
 'test_verified_capacity_dimensions_and_manager_location_boundaries',
 'test_void_unused_fill_and_undo_latest_movement_preserve_history',
 'test_whole_sql_restore_retains_contents_history_and_exact_retry',
 'test_workflow_reads_profile_review_flags_match_individual_checks'))
DATABASE_CASES += tuple(('prep_day_tasks','PrepDayTaskTests',name) for name in (
 'test_database_seals_reject_partial_tasks_and_fabricated_zero_stock_calculation',
 'test_dated_drafts_overrides_and_exact_retry_survive_whole_sql_restore',
 'test_legacy_flag_off_holds_and_failed_task_insert_rollback_history_and_revision',
 'test_stale_plans_counts_and_cross_store_overrides_are_held'))
DATABASE_CASES += tuple(('prep_execution','PrepExecutionTests',name) for name in (
 'test_completion_is_reference_only_and_actual_output_can_differ_from_plan',
 'test_concurrent_completion_keys_stale_batch_and_cross_location_are_held',
 'test_direct_database_guards_reject_unknown_release_and_forged_production',
 'test_execution_guards_atomic_rollback_immutability_and_flag_off_draft_hold',
 'test_execution_history_and_linked_production_survive_whole_sql_restore',
 'test_release_reopen_edits_and_exact_retry_retain_history'))
DATABASE_CASES += tuple(('prep_list_archive','PrepListArchiveTests',name) for name in (
 'test_prep_archive_all_classifications_and_exact_stored_values_preserve_track1',
 'test_prep_archive_manager_scope_and_no_mutation_routes',
 'test_prep_archive_pagination_filter_and_cursor_validation'))
DATABASE_CASES += tuple(('prep_list_archive','PrecutoverArchiveTests',name) for name in (
 'test_prep_archive_before_installation_is_readonly_and_empty_is_confirmed',))
DATABASE_CASES += tuple(('prep_mapping','PrepMappingTests',name) for name in (
 'test_atomic_failure_rolls_back_recipe_and_all_children',
 'test_changed_raw_ancestor_holds_nested_recipe_promotion_and_cascades_review_status',
 'test_cross_store_catalog_edit_waits_until_recipe_source_capture_commits',
 'test_database_definitions_and_recipe_children_are_immutable_and_sealed',
 'test_database_refuses_an_unsealed_recipe_header_at_commit',
 'test_database_rejects_reviewed_line_mismatch_and_version_gaps',
 'test_fixed_units_cannot_be_changed_and_cross_store_versions_are_held',
 'test_fresh_whole_database_recovery_retains_private_definitions_sources_and_seals',
 'test_history_and_stale_review_status_preserve_old_recipe_snapshot',
 'test_identity_versions_and_profiles_leave_actual_counts_purchases_and_legacy_stock_unchanged',
 'test_invalid_numbers_confirmation_unknown_fields_and_physical_factors_held',
 'test_legacy_review_preserves_every_source_field_and_does_not_adopt_missing_units',
 'test_missing_confirmation_and_empty_schema_are_held',
 'test_nested_prepared_recipe_consumes_identity_not_another_raw_withdrawal_and_cycle_held',
 'test_nonfinite_legacy_measurements_remain_visible_and_unverified',
 'test_parallel_definition_retry_and_changed_payload',
 'test_parallel_recipe_promotions_replay_once_and_conflicting_successor_held',
 'test_prepared_recipe_unit_and_store_identity_mismatch_held',
 'test_raw_catalog_changes_invalidate_preview_but_exact_saved_retry_stays_saved',
 'test_raw_recipe_keeps_unit_and_exact_physical_quantity',
 'test_real_server_role_and_location_authority_confines_definition_writes',
 'test_source_drift_stales_legacy_review_and_stale_preview_cannot_promote',
 'test_unit_profile_revisions_preserve_old_factors_and_require_current_predecessor',
 'test_unverified_raw_identity_missing_yield_and_ambiguous_ingredients_held',
 'test_updated_output_profile_and_stale_product_versions_require_new_review'))
DATABASE_CASES += tuple(('prep_observations','PrepObservationTests',name) for name in (
 'test_atomic_failure_rolls_back_count_header_lines_and_first_policy',
 'test_concurrent_prep_and_waste_share_one_allocation_limit',
 'test_count_correction_retains_original_scope_after_new_prepared_identity_is_added',
 'test_database_seals_immutability_wrong_quantity_and_late_count_lines',
 'test_disabling_observation_ui_does_not_hide_waste_from_batch_allocation',
 'test_fresh_restore_preserves_waste_count_generations_and_shared_allocations',
 'test_full_physical_count_requires_explicit_zero_complete_scope_and_frozen_profiles',
 'test_included_trim_wrong_journal_and_future_or_foreign_source_are_held',
 'test_parallel_corrections_do_not_fork_and_date_identity_moves_are_held',
 'test_parallel_replay_changed_payload_and_void_replay_are_safe',
 'test_prepared_waste_reduces_allocatable_output_and_count_does_not_reset_it',
 'test_profile_or_catalog_drift_invalidates_reviews_and_preserves_old_counts',
 'test_raw_waste_count_and_corrections_do_not_change_actual_food_cost_or_legacy_stock',
 'test_stale_waste_and_batch_previews_hold_even_with_sufficient_remaining_output',
 'test_timezone_policy_is_explicit_and_zero_counts_can_precede_first_batch',
 'test_tiny_quantities_and_profile_factors_seal_exactly_without_scientific_notation_conflicts',
 'test_waste_replacement_releases_its_own_allocation_without_rewriting_history'))
DATABASE_CASES += tuple(('prep_openings','PrepOpeningTests',name) for name in (
 'test_all_zero_opening_is_complete_without_fake_sources_or_balance_resets',
 'test_backdated_activity_old_scope_and_post_activity_commissioning_are_held',
 'test_count_sources_feed_prep_and_waste_without_production_or_accounting_writeback',
 'test_database_seals_full_count_sources_rollback_and_late_children',
 'test_parallel_opening_exact_retry_and_duplicate_source_guards',
 'test_restore_preserves_opening_source_projection_and_period_without_double_production',
 'test_unused_count_correction_holds_stale_sources_until_void_and_reestablishment',
 'test_used_source_and_count_corrections_are_held_until_dependencies_resolved'))
DATABASE_CASES += tuple(('prep_openings','OpeningMigrationCompatibilityTests',name) for name in (
 'test_backfill_corrections_and_void_refresh_effective_generations',
 'test_concurrent_prep_and_waste_share_one_allocation_limit',
 'test_dst_repeated_hour_preserves_offset_and_large_exact_quantities_do_not_round',
 'test_full_physical_count_requires_explicit_zero_complete_scope_and_frozen_profiles',
 'test_lot_overdraw_stale_preview_and_parallel_allocation_are_held',
 'test_old_producing_recipe_lot_remains_usable_under_current_standard_recipe',
 'test_replacement_and_void_append_exact_reversals_and_preserve_history',
 'test_restored_transaction_identifier_collision_cannot_append_old_batch_or_recipe_children',
 'test_same_instant_activity_requires_cutoff_and_adjacent_periods_are_additive',
 'test_sealed_children_immutable_facts_and_reviewed_movement_tampering_are_rejected',
 'test_tiny_quantities_and_profile_factors_seal_exactly_without_scientific_notation_conflicts',
 'test_trim_is_included_once_and_actual_food_cost_is_unchanged',
 'test_waste_replacement_releases_its_own_allocation_without_rewriting_history'))
DATABASE_CASES += tuple(('prep_period_journal','PrepJournalTests',name) for name in (
 'test_added_item_earlier_stock_blocks_zero_and_stales_saved_handoff',
 'test_adjacent_snapshots_keep_partial_coverage_and_accounting_independent',
 'test_backfill_void_and_suffix_reopen_preserve_original_results',
 'test_concurrent_retry_stale_preview_atomic_rollback_and_db_guards',
 'test_deferred_seal_rejects_same_transaction_late_activity',
 'test_feature_store_and_approval_guards',
 'test_native_totals_seal_nested_waste_precision_and_reopening_suffix',
 'test_new_activity_invalidates_preview_before_first_save',
 'test_restore_saved_handoff_reopening_and_original_reports',
 'test_shared_count_correction_marks_both_periods_and_reopens_earliest',
 'test_zero_scope_addition_is_explicit_no_new_count_or_source'))
DATABASE_CASES += tuple(('prep_period_journal','JournalMigrationCompatibilityTests',name) for name in (
 'test_lot_overdraw_stale_preview_and_parallel_allocation_are_held',
 'test_same_instant_activity_requires_cutoff_and_adjacent_periods_are_additive',
 'test_used_source_and_count_corrections_are_held_until_dependencies_resolved'))
DATABASE_CASES += tuple(('prep_periods','PrepPeriodTests',name) for name in (
 'test_backfill_corrections_and_void_refresh_effective_generations',
 'test_measured_and_estimated_inputs_remain_distinct_and_units_do_not_reprice',
 'test_nested_waste_depletion_and_restore_keep_accounting_independent',
 'test_same_instant_activity_requires_cutoff_and_adjacent_periods_are_additive',
 'test_scope_foreign_counts_reversed_times_and_feature_gate_are_held',
 'test_waste_replacement_and_void_are_not_summed_twice'))
DATABASE_CASES += tuple(('prep_planning','PrepPlanningTests',name) for name in (
 'test_changed_purchased_ingredient_requires_recipe_review_before_replanning',
 'test_changed_sources_units_and_cross_store_are_held_but_retirement_remains_possible',
 'test_database_history_guards_and_store_revisions_rollback_atomically',
 'test_pars_tracks_recurring_retirement_and_restore_are_metadata_only',
 'test_prep_planning_and_exact_retry_survive_whole_sql_restore',
 'test_preserved_legacy_records_and_installed_flag_off_writes_stay_held',
 'test_racing_edits_exact_retry_actor_and_required_version'))
DATABASE_CASES += tuple(('prep_progress','PrepProgressTests',name) for name in (
 'test_changed_completion_requires_review_latest_version_and_can_remain_finished',
 'test_database_rejects_empty_finish_fabricated_totals_and_void_closure',
 'test_different_key_partial_race_reserves_root_once_and_repeated_review_is_held',
 'test_multiple_partial_batches_accumulate_exactly_without_automatic_finish_or_accounting_writes',
 'test_original_command_digest_and_immutable_records_survive_additive_upgrade',
 'test_parallel_partial_and_finish_retry_stale_reconciliation_preview_and_actor_keys',
 'test_progress_and_reconciliation_restore_retains_exact_retry_and_measured_totals',
 'test_reconciliation_cannot_hide_other_changed_links_or_select_an_unrelated_batch',
 'test_void_reconciliation_opens_task_replacement_production_finishes_without_root_reuse'))
DATABASE_CASES += tuple(('prep_progress','ProgressUpgradeTests',name) for name in (
 'test_actual_upgrade_preserves_old_completion_request_hashes_and_exact_retry',))
DATABASE_CASES += tuple(('runtime_permission_workflows','RuntimePhysicalTests',name) for name in (
 'test_runtime_physical_history_corrections_closures_and_original_key_replay',))
DATABASE_CASES += tuple(('runtime_permission_workflows','RuntimeOrderTests',name) for name in (
 'test_runtime_order_independence_receiving_and_food_cost',))
DATABASE_CASES += tuple(('runtime_permission_workflows','RuntimePriceTests',name) for name in (
 'test_runtime_posting_and_reviewed_price_adoption_remain_separate',))
DATABASE_CASES += tuple(('runtime_permission_workflows','RuntimeContactTests',name) for name in (
 'test_runtime_contact_parallel_retry_stale_edit_and_exact_replay',))
DATABASE_CASES += tuple(('runtime_permission_workflows','RuntimeWasteTests',name) for name in (
 'test_runtime_container_waste_correction_and_track1_separation',))
DATABASE_CASES += tuple(('runtime_permission_workflows','RuntimeAnalyticsTests',name) for name in (
 'test_runtime_analytics_saved_periods_and_suffix_reopen',))
DATABASE_CASES += tuple(('runtime_planning_ai','PlanningAITests',name) for name in (
 'test_planning_ai_concurrent_existing_missing_and_accounting_isolation',
 'test_planning_ai_reproduction_forecast_read',
 'test_planning_ai_reproduction_history_read',
 'test_planning_ai_reproduction_owner_forecast_requires_review',
 'test_planning_ai_versions_decimal_validation_and_scopes'))
DATABASE_CASES += tuple(('runtime_shared_state','SharedStateTests',name) for name in (
 'test_shared_state_area_and_sales_drafts_are_scoped_versioned_and_independent',
 'test_shared_state_candidate_loads_labeled_history_without_accounting_drift',
 'test_shared_state_owner_and_candidate_cannot_replace_history_or_bump_revision'))
DATABASE_CASES += tuple(('runtime_shared_state','PreinstallSharedStateTests',name) for name in (
 'test_shared_state_public_only_compatibility_and_requested_cutover',))
DATABASE_CASES += tuple(('runtime_task_cutover','RuntimeTaskCutoverTests',name) for name in (
 'test_task_cutover_owner_connection_cannot_restart_old_queue',
 'test_task_cutover_prep_insert_denied_update_guard_and_share_lock_retained'))
DATABASE_CASES += tuple(('runtime_task_cutover','LegacyTaskCompatibilityTests',name) for name in (
 'test_task_cutover_preinstallation_compatibility_and_requested_hold',))
DATABASE_CASES += tuple(('staff_prep_tasks','StaffTaskTests',name) for name in (
 'test_history_review_missing_task_progress_or_assignment_returns_conflict',
 'test_staff_tasks_assignment_reassignment_unassignment_preserve_actual_and_production',
 'test_staff_tasks_database_guards_forged_scope_progress_and_immutable_history',
 'test_staff_tasks_exact_retry_races_stale_revision_and_actor_binding',
 'test_staff_tasks_execution_change_holds_assignment_and_completed_progress_is_visible',
 'test_staff_tasks_explicit_date_track_and_claimed_identity_never_fall_back',
 'test_staff_tasks_flags_off_hold_legacy_reads_and_completion_before_mutation',
 'test_staff_tasks_restore_preserves_exact_retry_and_private_history',
 'test_staff_tasks_retry_after_reopen_and_new_draft_confirms_original_assignment',
 'test_staff_tasks_roles_location_and_no_staff_writes_even_auth_disabled',
 'test_staff_tasks_roster_change_and_deactivation_hold_preview_retain_history'))
DATABASE_CASES += tuple(('supplier_contacts','SupplierContactTests',name) for name in (
 'test_contact_clear_and_store_revision_are_independent_of_accounting',
 'test_contact_parallel_retry_stale_edits_and_exact_replay',
 'test_legacy_contacts_are_preserved_and_explicitly_resolved_once',
 'test_missing_versions_and_legacy_flag_off_writes_are_held',
 'test_renaming_keeps_identity_and_stale_vendor_versions_are_held',
 'test_supplier_contact_history_and_mapping_survive_whole_sql_restore'))
DATABASE_CASES += tuple(('supplier_prices','SupplierPriceTests',name) for name in (
 'test_conversion_and_preview_changes_hold_without_price_or_revision_writes',
 'test_corrected_invoice_invalidates_planning_cost_until_reviewed_again',
 'test_history_and_provenance_are_immutable_and_pack_edits_do_not_reprice',
 'test_native_snapshot_restore_preserves_price_events_and_candidates',
 'test_new_conversion_invalidates_invoice_price_and_same_amount_adoption_keeps_new_provenance',
 'test_old_received_dates_stale_previews_and_manual_overrides_are_held',
 'test_posting_is_independent_adoption_is_atomic_idempotent_and_store_scoped'))
DATABASE_CASES += tuple(('toast_payload_backup_pg','SplitBackupDatabaseTests',name) for name in (
 'test_damaged_or_mismatched_monthly_file_is_refused_before_any_write',
 'test_main_backup_leaves_rows_out_and_restores_with_its_monthly_files',
 'test_restore_refuses_without_every_needed_row'))

# Manager receiving journal: explicit local/CI selection, no hosted configuration.
OFFLINE_CLASSES += ['manager_handoff::HandoffValidationTests','manager_handoff::HandoffActorTests']
OFFLINE_CLASSES += ['manager_handoff_install::InstallGuards']
OFFLINE_CLASSES += ['workflow_integrity::SelfAcceptanceTests']
OFFLINE_MODULES += ['journal_backup_receipts','hosted_journal_backup']
OFFLINE_MODULES += ['receiving_install_evidence','receiving_install_coordinator']
OFFLINE_MODULES += ['account_recheck','login_limit']
OFFLINE_MODULES += ['host_header_gate']
DATABASE_CASES += tuple(('receiving_install_coordinator_pg','TransitionDatabaseTests',name) for name in (
 'test_complete_six_to_seven_chain_and_post_failure_keeps_installation',
 'test_changed_baseline_refuses_before_install_without_repair',
 'test_lost_commit_ack_reconciles_readonly_and_never_retries',
 'test_managed_markers_still_refuse_at_coordinator_boundary',
 'test_wrong_cluster_identity_refuses_preparation'))
DATABASE_CASES += tuple(('hosted_journal_backup_pg','JournalDatabaseTests',name) for name in (
 'test_seven_schema_export_restore_preserves_bytes_decimal_history_guards_and_replay',
 'test_frozen_six_schema_oracle_agrees_in_same_snapshot',
 'test_missing_operations_extra_schema_and_foreign_data_hold',
 'test_managed_helper_requires_independent_definition_binding_and_restores',
 'test_unclassified_external_dependency_and_changed_helper_hold',
 'test_nonempty_function_only_wrong_oid_and_role_targets_refuse',
 'test_types_default_acls_and_extra_empty_schema_targets_refuse',
 'test_nonlogin_role_acl_default_acl_and_rls_roundtrip',
 'test_reviewed_extension_version_roundtrip_and_changed_policy_refuses',
 'test_missing_and_login_enabled_recovery_roles_refuse_before_bootstrap',
 'test_sequence_and_global_role_changes_hold_including_fresh_postsnapshot_read',
 'test_overall_timeout_closes_only_owned_source_session',
 'test_failed_and_cancelled_dump_close_source_and_have_no_final_file'))
DATABASE_CASES += tuple(('manager_handoff_install','InstallDatabaseTests',name) for name in (
 'test_closed_start_preserves_original_and_reconciles_not_installed',
 'test_managed_schema_role_and_restore_markers_refuse_before_writes',
 'test_atomic_three_payloads_and_actual_restricted_logins',
 'test_namespace_version_source_and_changed_baseline_refuse',
 'test_ledger_late_failure_rolls_back_schema_permissions_and_settings',
 'test_unknown_commit_requires_readonly_reconciliation_and_no_retry',
 'test_policy_privilege_guard_and_owner_drift_hold',
 'test_encrypted_seven_schema_restore_preserves_history_acl_guards_and_exact_replay'))
DATABASE_CASES += tuple(('manager_handoff','HandoffDatabaseTests',name) for name in (
 'test_shared_draft_submit_correct_history_and_previous_are_stock_independent',
 'test_before_after_commit_status_exact_retry_and_changed_key_conflicts',
 'test_parallel_creates_same_keys_and_stale_edits_never_overwrite',
 'test_current_account_revocation_applies_to_reads_commands_and_saved_receipts',
 'test_feature_missing_timezone_inactive_store_future_date_and_foreign_scope_hold',
 'test_missing_storage_disabled_guards_and_malformed_requests_hold_without_writes',
 'test_immutable_history_context_and_late_failure_rollback_all_three_relations',
 'test_owner_truncate_refuses_each_journal_table_and_disabled_guard_holds',
 'test_historical_backfill_keeps_business_date_distinct_from_recording_time',
 'test_history_pages_and_foreign_note_ids_never_return_other_store',
 'test_disposable_dump_restore_preserves_context_history_and_exact_replay',
 'test_disposable_role_matrix_and_catalog_snapshot'))

OFFLINE_CLASSES += ['prep_handoff::PrepHandoffValidationTests']
DATABASE_CASES += tuple(('prep_handoff','PrepHandoffTests',name) for name in (
 'test_send_accept_then_changed_prep_needs_acceptance_again_and_writes_no_prep',
 'test_backup_and_same_person_take_over_need_a_reason_and_are_recorded',
 'test_correction_returns_to_waiting_and_only_sender_or_gm_corrects_or_withdraws',
 'test_refusals_store_role_recipient_duplicate_stale_and_replay',
 'test_commands_hold_the_prep_writers_store_lock_through_the_write',
 'test_reopen_blocks_take_over_and_a_re_release_still_needs_acceptance_again',
 'test_one_small_shared_pool_serves_concurrent_reads_and_commands',
 'test_history_cannot_be_rewritten'))


OFFLINE_CLASSES += ['bulk_forecast::ForecastModelTests']
OFFLINE_CLASSES += ['menu_portions::PortionModelTests']
DATABASE_CASES += tuple(('menu_portions','PortionDatabaseTests',name) for name in (
 'test_made_wasted_and_counted_against_what_sales_imply',
 'test_changes_are_kept_replayed_and_refused_outside_the_store',
 'test_an_item_only_counted_still_shows_its_use',
 'test_a_count_taken_before_that_days_prep_is_not_used'))
DATABASE_CASES += (('menu_portions','PortionOpeningTests','test_opening_stock_is_not_prep_made'),)
DATABASE_CASES += tuple(('menu_portions','PortionBulkTests',name) for name in (
 'test_bulk_made_for_another_store_is_only_on_its_owners_report', 'test_a_bulk_line_signed_off_at_zero_does_not_set_aside_a_count'))

DATABASE_CASES += tuple(('agent_records','AgentRecordDatabaseTests',name) for name in (
 'test_an_acceptance_names_an_agent_plan_with_exactly_the_proposed_pars',
 'test_an_issue_keeps_the_words_said_and_its_status_is_a_new_row'))


# Toast sales through another project's read-only door (2026-12-23).
DATABASE_CASES += tuple(('toast_sales','ToastDoorDatabaseTests',name) for name in (
 'test_the_door_gives_the_same_figures_as_reading_the_tables',
 'test_the_door_needs_its_key_and_gives_nothing_but_sales',
 'test_the_door_refuses_wide_ranges_unknown_parts_and_stores',
 'test_sample_sales_are_never_shown_as_sales'))

# Nightly staging prep export (2026-12-21).
OFFLINE_CLASSES += ['staging_prep_export::ExportGuardTests']
DATABASE_CASES += tuple(('staging_prep_export','StagingPrepExportDatabaseTests',name) for name in (
 'test_rows_come_back_exactly_through_a_scratch_schema',
 'test_the_export_runs_read_only_and_refuses_secret_columns',
 'test_a_login_that_row_security_would_hide_rows_from_is_refused',
 'test_extra_reference_tables_and_missing_ones'))
# Nightly count status on the Managers page (2026-12-21).
DATABASE_CASES += tuple(('night_count_status','NightCountStatusDatabaseTests',name) for name in (
 'test_a_whole_store_count_covers_every_flow_and_names_the_night_manager',
 'test_a_flow_count_covers_only_its_flow_and_the_newest_count_wins',
 'test_superseded_and_void_counts_are_ignored',
 'test_a_count_through_the_count_sheet_names_no_login_id_or_email',
 'test_items_that_could_not_be_counted_are_named_with_the_reason',
 'test_an_odd_number_shows_what_was_asked_and_the_answer',
 'test_a_missed_item_counted_the_next_morning_leaves_the_closers_name',
 'test_night_manager_sessions_cannot_read_it',
 'test_before_the_count_tables_exist_it_says_so'))

# Raw waste intake from the Staff Companion (2026-12-21).
OFFLINE_CLASSES += ['waste_intake::WasteIntakeModelTests']
DATABASE_CASES += tuple(('waste_intake','WasteIntakeDatabaseTests',name) for name in (
 'test_an_entry_lands_once_and_changes_nothing_in_inventory',
 'test_an_entry_with_nothing_filled_in_waits_and_can_be_recorded',
 'test_details_sent_later_fill_the_blanks_and_change_nothing_else',
 'test_details_during_and_after_a_review',
 'test_resends_at_the_same_moment_keep_one_entry',
 'test_each_store_sees_only_its_own_and_late_night_counts_on_its_own_day',
 'test_a_review_records_the_measured_waste_once',
 'test_two_reviewers_cannot_both_record_one_entry',
 'test_a_refused_match_saves_nothing',
 'test_close_reopen_and_a_voided_record_goes_back_to_waiting',
 'test_the_database_holds_the_rules_without_the_app'))

# Made, not received: another store's Bulk still at the kitchen (2026-12-24).
OFFLINE_CLASSES += ['bulk_not_received::NotReceivedModelTests']
DATABASE_CASES += tuple(('bulk_not_received','NotReceivedDatabaseTests',name) for name in (
 'test_three_made_two_moved_reads_one_not_received_and_only_for_its_owner',
 'test_received_in_parts_and_the_rest_stays',
 'test_the_most_there_could_be_counts_each_delivery_once_wherever_it_is',
 'test_thrown_out_is_the_owners_waste_and_a_mistake_is_taken_back',
 'test_the_request_and_the_sheet_take_off_what_is_not_received',
 'test_stock_received_after_the_count_is_counted_once',
 'test_a_count_typed_in_after_the_check_in_never_takes_stock_off_twice',
 'test_a_missed_item_waits_for_its_delivery_and_leaves_out_what_came_later',
 'test_after_a_count_the_server_takes_no_guess',
 'test_the_day_it_was_made',
 'test_stock_that_was_already_here_for_the_count_is_said_so',
 'test_a_short_delivery_stays_there_only_when_its_owner_says_so',
 'test_from_day_seven_it_is_not_counted_on_and_asks_to_be_thrown_out',
 'test_the_quick_check_counts_everything_made_and_not_received',
 'test_the_database_holds_the_rules_without_the_app',
 'test_the_request_guard_reads_the_same_amount_and_still_takes_an_older_apps_request',
 'test_the_dated_list_no_longer_makes_another_stores_bulk',
 'test_an_item_its_owner_retires_stays_off_the_kitchens_count',
 'test_a_retired_item_held_at_the_kitchen_is_counted_only_once_it_is_received',
 'test_made_against_sales_has_what_was_received_and_nothing_at_the_kitchen',
 'test_practice_sign_offs_from_before_the_start_are_left_out',
 'test_before_the_migration_and_after_its_undo_everything_is_as_it_was'))
# Weekly food cost: food bought against sales, for the General Manager and above (2026-12-25).
OFFLINE_CLASSES += ['food_cost::KindTests','food_cost::WeekTests','food_cost::AverageTests','food_cost::DayTests','food_cost::RouteTests']
DATABASE_CASES += tuple(('food_cost','FoodCostDatabaseTests',name) for name in (
 'test_invoices_count_as_soon_as_they_are_in_and_each_store_reads_its_own',
 'test_a_reissued_invoice_counts_once_at_its_newest_until_one_is_posted',
 'test_an_invoice_in_both_stores_an_undated_one_and_a_leftover_test_are_told_apart',
 'test_a_received_transfer_moves_cost_and_the_sales_can_be_missing',
 'test_one_weeks_lines_by_name_and_its_invoices'))

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('profile',choices=('offline','database'))
    parser.add_argument('--report',type=Path,required=True,help='New JUnit XML evidence path')
    parser.add_argument('--list',action='store_true',help='List selected targets without running')
    args = parser.parse_args()
    targets = (['backend/tests/test_'+name+'.py' for name in OFFLINE_MODULES] +
               ['backend/tests/test_'+name.replace('::','.py::',1) for name in OFFLINE_CLASSES]
               if args.profile == 'offline' else
               ['backend/tests/test_' + file + '.py::' + cls + '::' + method for file,cls,method in DATABASE_CASES]
               + ['backend/tests/test_item_changes.py'])
    if args.list:
        print('\n'.join(targets)); return
    report = args.report.resolve()
    if report.exists(): parser.error('Use a new report path to preserve previous evidence')
    env = os.environ.copy()
    dsn = env.get('NATIVE_PURCHASE_TEST_DSN','')
    for key in list(env):
        if key.startswith('REACT_APP_') or key.endswith('_ENABLED') or key in (
                'DATABASE_URL','AUXILIARY_DATABASE_URL','MAINTENANCE_DATABASE_URL','NATIVE_PURCHASE_TEST_DSN','TEST_PG_URL','BOOTSTRAP_TOKEN'):
            env.pop(key)
    env.update(DATABASE_URL='',AUXILIARY_DATABASE_URL='',PYTHON_DOTENV_DISABLED='1',
               USE_PG='true',AUTH_REQUIRED='true',AUTH_SECRET='synthetic-review-test-secret-only',
               MONGO_URL='mongodb://127.0.0.1:27017',DB_NAME='synthetic_review_test',
               # Tests sign in as invented logins with no account row; test_account_recheck turns the check back on.
               ACCOUNT_RECHECK='false')
    if args.profile == 'database':
        try:
            parsed = urlsplit(dsn)
            allowed = (parsed.scheme in ('postgres','postgresql') and parsed.hostname in ('127.0.0.1','localhost','::1')
                       and parsed.path == '/native_purchase_test_control' and parsed.username == 'purchase_implementation_test'
                       and not parsed.query and not parsed.fragment and parsed.port is not None)
        except ValueError: allowed = False
        if not allowed: parser.error('Database checks require the dedicated loopback disposable control database')
        dump = Path(env.get('NATIVE_BACKUP_PG_DUMP',''))
        if not dump.is_file(): parser.error('Set NATIVE_BACKUP_PG_DUMP to the local PostgreSQL pg_dump executable')
        env['NATIVE_PURCHASE_TEST_DSN'] = dsn
    env['PYTHONPATH'] = os.pathsep.join([str(ROOT/'tools/ops'),str(ROOT/'backend'),str(ROOT/'backend/tests'),str(ROOT),env.get('PYTHONPATH','')])
    report.parent.mkdir(parents=True,exist_ok=True)
    check = subprocess.run([sys.executable,str(ROOT/'tools/review_contracts.py'),'--check'],cwd=ROOT,env=env)
    if check.returncode: raise SystemExit(check.returncode)
    result = subprocess.run([sys.executable,'-m','pytest','--noconftest',*targets,'-q','--tb=short',
                            '-p','no:cacheprovider','--junitxml='+str(report)],cwd=ROOT,env=env)
    if result.returncode: raise SystemExit(result.returncode)
    suites = ET.parse(report).getroot().iter('testsuite')
    counts = {key:0 for key in ('tests','failures','errors','skipped')}
    for suite in suites:
        for key in counts: counts[key] += int(suite.get(key,'0'))
    if not counts['tests'] or any(counts[key] for key in ('failures','errors','skipped')):
        raise SystemExit('Selected review checks did not all execute and pass: '+str(counts))
    print('Selected review checks passed: '+str(counts))


if __name__ == '__main__': main()
