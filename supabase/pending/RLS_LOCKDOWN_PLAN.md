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
| Runtime-candidate login (`jaymax_build_inventory_*`) | exists; only permission-probe traffic, not the live app | does not exist |

So today the public key cannot read or change application data. The gaps are
defence in depth: client grants that one permissive policy would open, 106 tables
relying only on missing grants, and functions whose name lookup follows the caller.

## The steps

| Step | File | Change | Effect on the running app |
|---|---|---|---|
| 1 | already in open PR #135 (`migrations/20261203_public_api_lockdown.sql`) | Revoke all `anon`/`authenticated` rights on public tables, sequences and functions, and their default privileges | None: the backend never logs in as those roles |
| 2 | `20261210_02_enable_rls_private_schemas.sql` | Enable RLS on the 106 private tables; give the runtime-candidate login matching `runtime_candidate_*` policies where it already has rights | None for `postgres` (owner + BYPASSRLS). Runtime candidate keeps exactly its current access |
| 3 | `20261210_03_pin_function_search_path.sql` | `SET search_path = public, extensions, pg_temp` on the 118 functions | None expected: same lookup order the backend login uses today, with the temp schema moved last |
| - | `verify_rls_lockdown.sql` | Read-only before/after check | - |
| - | `rollback_rls_lockdown.sql` | Undo per step | - |

Steps 2 and 3 each run in one transaction and aborts instead of half-applying if the
database no longer matches what was read on 2026-12-10 (table count, function list,
leftover client rights). Step 2 is safe to re-run.

Two functions, `prep_inventory.guard_staff_production_decision()` and
`guard_staff_production_submission()`, read `public.store_state` and
`public.staff_members` without a schema prefix. That is why step 3 keeps `public`
in the path instead of the `pg_catalog`-only path newer migrations use.

Local check (throwaway PostgreSQL 16 with the same schema shape, 106 tables, the
118 function signatures and a runtime-candidate role): steps 2 and 3 apply after an equivalent step 1, the
verify script reports zeros, the runtime candidate still reads and updates what it
could before, a re-run of step 2 is a no-op, new public tables get no client
rights, and the rollback restores equivalent rights, RLS flags, policies and settings.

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
   grants, 106 tables with RLS off, 118 functions, `anon` reads 0 rows).
2. Apply step 1 (PR #135, once merged). Run verify: client table grants 0; `anon` query now errors with
   "permission denied". Load the staging site, sign in, open counts, prep and orders.
3. Apply step 2. Run verify: RLS off 0. Repeat the site check, including saving a
   count, a prep entry and a purchase document.
4. Apply step 3. Run verify: functions without search path 0. Repeat the site check,
   including a staff production submission and decision (the two functions above).
5. Run the backend suite against staging the usual way, and one hosted backup. The
   backup sets `row_security=off`, so it must log in as `postgres` (or another
   BYPASSRLS login) or it will now fail on the private tables.
6. Run Supabase's security advisor on staging: expect no
   `function_search_path_mutable` warnings and no new errors.
7. Leave it a day of normal staging use, then repeat on production with the same
   checks, plus the advisor.

If any check fails, run the matching section of `rollback_rls_lockdown.sql`.

Expected follow-ups after apply: `schema_reconciliation` and the pinned
`runtime_permissions` catalog contracts will report drift (RLS flags, ACLs and
function settings changed). Re-baseline them, then move these files into
`migrations/` and register them in `backend/deployment_readiness.py::MIGRATIONS`,
the migration count tests and `migrations/APPLY_ORDER.md`.

## Not covered by these drafts

- **`integrations` and `operations`:** RLS is already on with no policies (advisor
  INFO). Fine while only BYPASSRLS logins read them.
- **`baseline_reader`** (read-only login with `pg_read_all_data`): after step 2 it sees
  no rows in the 106 tables. Structure-only use (schema copies) is unaffected.

## Step 4 outline: store-scoped policies (waits on Jay and Rudd)

Not drafted, because it depends on the open owner questions and on PR #8's store
membership model in jmax-platform (canonical store ids, cross-store roles).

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
