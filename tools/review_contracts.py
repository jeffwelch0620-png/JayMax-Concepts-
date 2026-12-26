"""Render/check review guides from source constants; never connect or apply SQL."""
import argparse
import ast
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def guides():
    tree = ast.parse((ROOT / 'backend/deployment_readiness.py').read_text(encoding='utf-8-sig'))
    values = {node.targets[0].id: ast.literal_eval(node.value) for node in tree.body
              if isinstance(node, ast.Assign) and isinstance(node.targets[0], ast.Name)
              and node.targets[0].id in ('MIGRATIONS','FEATURES')}
    order = '# Reviewed migration apply order\n\n'
    order += ('Generated from `backend/deployment_readiness.py::MIGRATIONS`. Check with '
              '`python tools/review_contracts.py --check`. Do not sort SQL filenames.\n\n'
              'This order applies to a reviewed legacy application public schema with '
              '`20260930_recurring_prep_items.sql` already installed. The reference schema '
              'snapshot is not a migration or a fresh-database installer.\n\n'
              'For an existing hosted database, compare recorded migration history and '
              'object definitions first. Presence alone does not prove an applied checksum. '
              'Do not replay this list against partially installed objects, rename previously '
              'delivered files, or use an automatic Supabase CLI filename-order apply. '
              'A future workflow must reconcile CLI migration history explicitly. '
              'This guide does not apply SQL or change the current Supabase connection.\n\n'
              '| Step | File |\n| --- | --- |\n')
    order += ''.join(f'| {i} | [{name}]({name}) |\n' for i,name in enumerate(values['MIGRATIONS'],1))
    feature_tree = ast.parse((ROOT / 'backend/manager_handoff_schema.py').read_text(encoding='utf-8'))
    receiving = {node.targets[0].id: ast.literal_eval(node.value) for node in feature_tree.body
                 if isinstance(node, ast.Assign) and isinstance(node.targets[0], ast.Name)}
    order += ('\n## Separate manager receiving extension\n\n'
              'After the reviewed native source order, [' + receiving['MIGRATION'] + '](' + receiving['MIGRATION'] + ') '
              'is a separate default-off receiving migration. It is not added to the sealed 31-file '
              'reviewed-par installer or the historical runtime candidate. Its independent structure '
              'reference and manifest are in `supabase/manager_handoff.schema.sql` and '
              '`supabase/manager_handoff.manifest.json`. No live timezone rows or role policies/grants '
              'are seeded. A separate exact installation, per-object permission and activation review '
              'is required; existing native installers must not apply it automatically.\n\n'
              '[20261111_prep_task_handoffs.sql](20261111_prep_task_handoffs.sql) (AM-to-PM prep task handoff) builds on it: '
              'apply it after `20261025_manager_handoff_notes.sql` and `20261029_salad_manager_notes.sql`, and after the native '
              'day tasks and `20261007_staff_prep_tasks.sql`. It seeds nothing and is outside the native installers. Each store '
              'using the handoff needs its `operations.store_settings` timezone row (all three stores are `America/New_York`). '
              'Where the backend role is not the table owner, grant it SELECT and INSERT on the three new tables and UPDATE on '
              '`operations.prep_handoffs`.\n\n'
              '[20261113_menu_portions.sql](20261113_menu_portions.sql) (M6 menu portions for prep against sales) adds one '
              'append-only table, `prep_inventory.menu_portions`; apply it after `20261005_prep_mapping_foundation.sql`. It seeds '
              'nothing, changes no stock or food records and is outside the native installers. Analytics reads it, so it is '
              'used only with `ANALYTICS_ENABLED`; the comparison also needs the server-only Toast tables in `integrations`. Where '
              'the backend role is not the table owner, grant it SELECT and INSERT on `prep_inventory.menu_portions`.\n\n'
              '[20261225_menu_item_portions.sql](20261225_menu_item_portions.sql) (purchased items used straight on a menu button) '
              'adds one append-only table, `prep_inventory.menu_item_portions`; apply it after `20261113_menu_portions.sql`. It '
              'seeds nothing, changes no stock or food records and is outside the native installers. Until it is applied, Menu '
              'portions works as before and no menu item shows a full cost, only its prep so far. Where the backend role is not the table owner, grant '
              'it SELECT and INSERT on `prep_inventory.menu_item_portions`. Undo with '
              '`tools/ops/undo_20261225_menu_item_portions.sql`, which keeps any rows under a dated name.\n\n'
              '[20261203_agent_issues_par_proposals.sql](20261203_agent_issues_par_proposals.sql) (Bulk Prep agent records) adds '
              'four append-only tables: `prep_inventory.agent_issues` and `agent_issue_updates` (issues staff raise with the prep '
              'agent, and their status), and `prep_inventory.par_proposals` and `par_proposal_decisions` (forecast daily pars '
              'waiting for a manager; an acceptance names an agent-sourced Bulk plan with exactly the proposed pars). Apply it '
              'after `20261105_bulk_daily_pars.sql`. It seeds nothing and is outside the native installers. Where the backend role '
              'is not the table owner, grant it SELECT and INSERT on the four tables.\n\n'
              '[20261119_auditor_position.sql](20261119_auditor_position.sql) (the read-only Auditor position) replaces the '
              '`app_users_position_matches_role` check from `20261031_login_positions.sql` with the same rules plus `AUD` on the '
              '`readonly` access class; apply it after that file. It runs where `app_users` lives (the auxiliary database when '
              '`AUXILIARY_DATABASE_URL` is set), seeds nothing and is outside the native installers.\n\n'
              '[20261221_staff_roster_roles.sql](20261221_staff_roster_roles.sql) (night manager and prep tablet roster roles) '
              'replaces the `staff_members_role_check` roster role check with the same `cook` and `owner_admin` roles plus '
              '`night_manager` and `prep_tablet`, and adds `role_changed` to the `staff_sessions_end_reason_check` reasons a '
              'sign-in can end for. A night manager\'s name + PIN sign-in opens their own store\'s nightly prep count; '
              'a prep tablet opens on Bulk prep. Apply it after `20261101_staff_personal_login.sql`. It seeds nothing, changes no '
              'records and is outside the native installers.\n\n'
              '[20261222_waste_reports.sql](20261222_waste_reports.sql) (raw waste intake from the Staff Companion) adds three '
              'append-only tables: `prep_inventory.waste_reports` (each entry as it was sent), `waste_report_details` (blanks filled '
              'in later) and `waste_report_reviews` (what a manager decided; a recorded one names its waste observation). Apply it after `20261005_prep_observations.sql`. It '
              'seeds nothing, changes no stock or cost records and is outside the native installers. Where the backend role is '
              'not the table owner, grant it SELECT and INSERT on the three tables.\n\n'
              '[20261203_public_api_lockdown.sql](20261203_public_api_lockdown.sql) (pre-Pilot security) removes the Supabase API '
              'roles `anon` and `authenticated` from every table, sequence and function in `public`, and from the applying role\'s '
              'default privileges there. The app never uses those roles; row security stays on. Apply it last, as `postgres`, on '
              'staging first. It changes no data and is outside the native installers. Check afterwards (expect 0): '
              '`SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = \'public\' '
              'AND c.relkind IN (\'r\',\'v\',\'m\',\'p\') AND (has_table_privilege(\'anon\', c.oid, \'SELECT\') '
              'OR has_table_privilege(\'authenticated\', c.oid, \'SELECT\'))`.\n')
    profile = '# Native build/test feature settings\n\n'
    profile += ('Generated from the reviewed feature map. This is a proposed testing profile, '
                'not evidence of live Render settings and not an instruction to enable features '
                'before their schema, permissions, and workflow checks pass.\n\n'
                'Keep the existing hosted Supabase connection, session pooler, and private '
                'backend credentials during build. Paid IPv4, connection/role changes, and '
                'operational release decisions are deferred. No connection secret belongs '
                'in frontend settings or this document.\n\n'
                'Both `USE_PG=true` and `REACT_APP_USE_PG=true` are required for PostgreSQL. '
                'For each reviewed feature, backend and frontend must agree; the browser '
                'settings require a frontend rebuild. `render.yaml` does not declare these '
                'native flags, so review dashboard overrides without exposing their secrets.\n\n'
                'A database with `purchasing.store_vendor_items` installed requires the '
                'PURCHASE_IMPORT, ACTUAL_INVENTORY, and CATALOG_MAPPING foundation together '
                'for catalog loading. Turning all native flags off does not restore legacy '
                'catalog compatibility after installation. The load error provides a retry '
                'and diagnosis; it does not bypass that compatibility hold.\n\n'
                'The full native testing profile below sets both columns to `true` only '
                'after each installed module is reviewed. A narrower profile must set both '
                'sides to `false` for held modules and honor all listed prerequisites.\n\n'
                '| Backend setting | Frontend build setting | Prerequisites |\n| --- | --- | --- |\n')
    profile += ''.join(f'| `{name}_ENABLED=true` | `REACT_APP_{browser}=true` | {", ".join(deps) or "None"} |\n'
                       for name,(browser,deps) in values['FEATURES'].items())
    profile += ('\nRun the existing `backend/deployment_readiness.py` configuration review '
                'with private backend and frontend settings. A matching configuration '
                'does not prove schema installation or runtime permissions; complete its '
                'read-only catalog checks separately. Authentication/PIN redesign remains '
                'deferred in build and required before operational use.\n')
    profile += ('\n## Separate manager journal capability\n\n'
                '`MANAGER_HANDOFF_NOTES_ENABLED=false` and `REACT_APP_MANAGER_HANDOFF_NOTES=false` '
                'are the defaults. `backend/manager_handoff_schema.py::configuration` reviews this '
                'pair separately so the sealed native/par profiles remain unchanged. The fictional '
                'CI frontend profile enables it for tests only. Before any live activation, require '
                'the separate receiving schema/permission review, PostgreSQL on both sides, configured '
                'personal signing, current `app_users` manager/owner authority, and reviewed store '
                'timezone rows. Matching flags alone do not establish readiness.\n')
    return {'migrations/APPLY_ORDER.md':order, 'docs/BUILD_TEST_FEATURE_PROFILE.md':profile}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument('--check',action='store_true'); mode.add_argument('--write',action='store_true')
    args = parser.parse_args(); stale = []
    for name,content in guides().items():
        path = ROOT/name
        if args.write:
            path.parent.mkdir(parents=True,exist_ok=True); path.write_text(content,encoding='utf-8')
        elif not path.is_file() or path.read_text(encoding='utf-8') != content:
            stale.append(name)
    if stale: raise SystemExit('Review guides differ from source: '+', '.join(stale))
    print('Review guides written' if args.write else 'Review guides match source')


if __name__ == '__main__': main()
