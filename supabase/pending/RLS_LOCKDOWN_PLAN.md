# Jan 1 database lockdown: RLS, client grants and function search paths

**Status: drafts only. Nothing here has been applied to staging or production.**
Apply order: staging first, then production, each only after Jeff approves in writing.
Owner lane: database (Jeff). Read-only findings below are from 2026-12-10.

## What was found (read-only)

| Check | Production | Staging |
|---|---|---|
| Login the backend uses | `postgres` via the pooler (Render `DATABASE_URL`, per `docs/HOSTED_SOURCE_INDEX_MAINTENANCE_PLAN.md`; matches query stats) | `postgres` (only application login with query traffic) |
| That login bypasses RLS and owns the tables | yes | yes |
| Backend uses the Supabase Data API or API keys | no (`SUPABASE_ANON_KEY` appears only in `.env.example`) | no |
| `anon`/`authenticated` table rights in `public` | full rights on 37 tables + 1 view | full rights on 37 tables |
| What `anon` actually reads from `public` | 0 rows (RLS, no client policies) | 0 rows |
| Client schema access outside `public` | Supabase-managed schemas only | Supabase-managed schemas only |
| Private tables with RLS off | 106 (`actual_inventory` 16, `prep_inventory` 56, `purchasing` 34) | 106 (same split) |
| Client rights on private schemas | none | none |
| Functions with no pinned `search_path` | 118 | 118 (same list) |
| `PUBLIC`/`anon`/`authenticated` can CREATE in `public` | no | no |
| Non-owner logins reaching the private tables | runtime candidate (direct grants, no BYPASSRLS); `baseline_reader` (`pg_read_all_data`, no BYPASSRLS); Supabase's internal read-only and ETL roles (BYPASSRLS) | `baseline_reader`; Supabase's internal roles |
| Runtime-candidate login (`jaymax_build_inventory_*`) | exists; only permission-probe traffic, not the live app | does not exist |

So today the public key cannot read or change application data. The gaps are
defence in depth: client grants that one permissive policy would open, 106 tables
relying only on missing grants, and functions whose name lookup follows the caller.

## The steps

| Step | File | Change | Effect on the running app |
|---|---|---|---|
| 1 | merged in PR #135 on 2026-12-09 (`migrations/20261203_public_api_lockdown.sql`); not applied to either project yet | Revoke all `anon`/`authenticated` rights on public tables, sequences and functions, and their default privileges | None: the backend never logs in as those roles |
| 2 | `20261210_02_enable_rls_private_schemas.sql` | Enable RLS on the 106 private tables, named in the file; give the runtime-candidate login matching `runtime_candidate_*` policies where it already has rights | None for `postgres` (owner + BYPASSRLS). Runtime candidate keeps exactly its current access |
| 3 | `20261210_03_pin_function_search_path.sql` | `SET search_path = public, extensions, pg_temp` on the 118 functions | None expected: same lookup order the backend login uses today, with the temp schema moved last |
| - | `verify_rls_lockdown.sql` | Read-only before/after check | - |
| - | `rollback_step2_rls.sql`, `rollback_step3_search_path.sql` | Undo one step each | - |

Steps 2 and 3 each run in one transaction and abort, changing nothing, if the
database no longer matches what was read on 2026-12-10:

- **Step 2** aborts if a listed table is missing, if only some listed tables already
  have RLS on, if a private table that isn't listed has RLS off (a newer table), or if
  `PUBLIC`, `anon` or `authenticated` hold any table or column right on a private table or view.
- **Step 3** aborts if a listed function is missing, if any application function is
  still unpinned afterwards, or if `PUBLIC`, `anon` or `authenticated` can CREATE in
  `public`.

Both are no-ops when re-run after a full apply. Neither step touches the public-schema
grants; `verify_rls_lockdown.sql` checks those (step 1).

Two functions, `prep_inventory.guard_staff_production_decision()` and
`guard_staff_production_submission()`, read `public.store_state` and
`public.staff_members` without a schema prefix. That is why step 3 keeps `public`
in the path instead of the `pg_catalog`-only path newer migrations use. A
`public`-first path is only safe while no untrusted role can create objects in
`public`, which step 3 and the verify script both check. Decision (Jeff, 2026-12-10):
keep this for launch. Schema-qualifying those two functions and pinning all 118 to
`pg_catalog` comes after Jan 1.

Local checks, none connected to a real project:

- Throwaway PostgreSQL 16 with the 106 table names, the four agent and par-proposal
  tables from #137 (RLS already on), the 118 function signatures and a runtime-candidate
  role. Step 1 (the #135 file), then steps 2 and 3, apply cleanly; verify shows every
  `should_be_zero` at 0; the runtime candidate still reads and updates what it could
  before; re-runs are no-ops. Each rollback restores the catalog exactly to the state
  before its step, and leaves the #137 tables with RLS on. Each abort case above was
  triggered and stopped the step.
- Jeff's review run (PostgreSQL 17, the repo's schema and all migrations on main, a
  runtime role granted from the real runtime manifest): 158 `runtime_candidate_*`
  policies, one per privilege the role holds, and the repo's database CI profile passed
  apart from the expected catalog-drift test.

## Staging test plan

Render is connected to both projects. The backend logs in as `postgres` on each,
which owns every table and bypasses RLS, so these drafts should not change anything
a person using the staging site sees. Two things to confirm first, because they
cannot be read from the database side:

1. In Render, open each service's Environment tab and read the user name in
   `DATABASE_URL` (the part before `:` after `postgresql://`, e.g. `postgres.<ref>`).
   Note which service points at staging and which at production. If any service
   uses a `jaymax_build_*` login instead of `postgres`, stop: step 2 changes what that
   login can see only where it has no grants today, but the plan should be re-checked.
2. Confirm in Supabase Dashboard > Project Settings > Data API that the exposed
   schemas are `public` and `graphql_public` only, on both projects.

Then, on staging:

1. Run `verify_rls_lockdown.sql` and save the output (expected now: 74 client table
   grants, 106 tables with RLS off, 118 functions, `anon` reads 0 rows). Read the first
   result: every login it lists without BYPASSRLS will see no rows in the 106 tables
   after step 2 unless it is the runtime candidate. Stop if it lists one the app uses.
2. Apply step 1 (`migrations/20261203_public_api_lockdown.sql`, merged in #135). Run
   verify: every step 1 column 0 or false; the `anon` query now errors with "permission
   denied". Load the staging site, sign in, open counts, prep and orders.
3. Apply step 2. Run verify: RLS off 0. Repeat the site check, including saving a
   count, a prep entry and a purchase document.
4. Apply step 3. Run verify: functions without search path 0. Repeat the site check,
   including a staff production submission and decision (the two functions above).
   Note how long the count and prep screens take to load before and after: 17 SQL
   functions (for example `container_unit_scale`, `bulk_run_target`) can no longer be
   inlined once they carry a `SET` clause.
5. Run the backend suite against staging the usual way, and one hosted backup. The
   backup sets `row_security=off`, so it must log in as `postgres` (or another
   BYPASSRLS login) or it will now fail on the private tables.
6. Run Supabase's security advisor on staging: expect no
   `function_search_path_mutable` warnings and no new errors.
7. Leave it a day of normal staging use, then repeat on production with the same
   checks, plus the advisor.

Staging has no runtime-candidate login, so the `runtime_candidate_*` branch of step 2
only runs on production. It was exercised locally against the real runtime manifest
(above). On production, record the runtime candidate's row counts on a few private
tables before step 2 and check they match after; verify's `runtime_candidate_policies`
should rise by the number step 2 reports.

If any check fails, run `rollback_step3_search_path.sql` and/or `rollback_step2_rls.sql`
(each undoes only its own step; undo step 3 before step 2).

Expected follow-ups after apply: `schema_reconciliation` and the pinned
`runtime_permissions` catalog contracts will report drift (RLS flags, ACLs and
function settings changed). Re-baseline them, then move these files into
`migrations/` and register them in `backend/deployment_readiness.py::MIGRATIONS`,
the migration count tests and `migrations/APPLY_ORDER.md`. In the same change, add a
database test that fails when a table in the private schemas has RLS off or an
application function has no pinned `search_path`, so new objects stay covered.

## Not covered by these drafts

- **`integrations` and `operations`:** RLS is already on with no policies (advisor
  INFO). Fine while only BYPASSRLS logins read them.
- **`baseline_reader`** (read-only login with `pg_read_all_data`, no BYPASSRLS): after
  step 2 it sees no rows in the 106 tables. Structure-only use (schema copies) is
  unaffected. It is the only non-BYPASSRLS login besides the runtime candidate that
  reaches these tables today; Supabase's internal read-only and ETL roles bypass RLS.
- **Runtime-candidate rotation:** the `runtime_candidate_*` policies name the current
  role, so a rotated replacement login sees no rows (not an error) until the policies
  are re-pointed. `backend/transition_permissions.py` (`policy_valid`) only accepts
  `public.` tables, so the rotation tooling needs a follow-up before any rotation.

## Step 4 outline: store-scoped policies (waits on Jay and Rudd)

Not drafted, because it depends on the open owner questions and on PR #8's store
membership model in jmax-platform (canonical store ids, cross-store roles).

0. Set `security_invoker = true` on the 9 views in the private schemas (owned by
   `postgres`), so they don't bypass RLS for a role that can select from them.
1. Decide which login the backend uses at launch. Today it is `postgres`, which no
   policy can limit; store rules in the database only bite once the backend moves to
   a non-owner, non-BYPASSRLS runtime login (the runtime-candidate work in `docs/`).
2. Carry the signed-in user and store into each transaction, e.g.
   `SET LOCAL app.user_id` / `app.store_ids` set by the backend after its own auth check.
3. Add one helper, e.g. `app_private.can_access_store(store_id)`, reading the
   membership table from PR #8, with a pinned search path.
4. Replace each `runtime_candidate_*` `USING (true)` policy with
   `USING (app_private.can_access_store(store_id))` per table, per command; append-only
   fact tables keep no UPDATE/DELETE policy.
5. Tests: one store's user sees none of another store's rows; owners see all;
   staff sessions are limited to their screens' tables.
6. Must be in place before real users sign in on Jan 1 if the backend switches login;
   otherwise the backend's own store checks (`backend/positions.py`) stay the control.
