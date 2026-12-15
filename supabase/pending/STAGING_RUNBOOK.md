# Staging runbook: Jan 1 database lockdown, steps 1 to 3

**Status: not run.** Run this only after Jeff says yes in writing to applying on staging
(project `jmax-staging`). Production gets its own yes and its own run; see the end.
Background, findings and the reasons for each step are in `RLS_LOCKDOWN_PLAN.md`.

## Before you start

- [ ] Jeff's written yes for staging, dated.
- [ ] In Render, each service's `DATABASE_URL` user is `postgres` (or `postgres.<ref>`) for
      the staging service. Stop if any service uses a `jaymax_build_*` login.
- [ ] Supabase Dashboard > Project Settings > Data API on staging exposes only `public`
      and `graphql_public`.
- [ ] A staging connection string for `postgres`, kept in your shell only
      (`export STAGING_DB_URL=...`). Never paste it into the repo, a PR or a chat.
- [ ] A folder outside the repo for the outputs below. Pick its name once, with the date
      written out (e.g. `~/lockdown-staging-20261216`), and use that same name in every
      later shell, including for a rollback on another day.
- [ ] A bash shell (on Windows, Git Bash or WSL).

Every command runs from `supabase/pending/` (step 1's file is in `migrations/`). Run this
setup in every new shell, with the folder name you picked above, not a computed date:

```sh
db() { psql "$STAGING_DB_URL" -X -v ON_ERROR_STOP=1 "$@"; }
OUT=~/lockdown-staging-20261216   # the name you picked; same in every shell
mkdir -p "$OUT"
```

## Step 0: record where staging stands (read-only)

```sh
db -x -f verify_rls_lockdown.sql > $OUT/0_verify_before.txt 2>&1
db -q -At -f snapshot_step1_grants.sql > $OUT/step1_restore_staging.sql
wc -l $OUT/step1_restore_staging.sql
```

Expected (live read, Dec 14):

| Check | Expected |
|---|---|
| Login list (first result) | `baseline_reader` (no BYPASSRLS) and Supabase's internal roles (`supabase_admin`, `supabase_etl_admin`, `supabase_read_only_user`, all BYPASSRLS). No `jaymax_build_*` login on staging. Stop if it lists a login the app uses that does not bypass RLS. |
| `client_table_grants_should_be_zero` | about 74 (37 public objects, for `anon` and for `authenticated`) |
| `client_sequence_grants_should_be_zero`, `client_function_grants_should_be_zero`, `client_default_grants_from_postgres_should_be_zero` | above 0; write the numbers down |
| `client_default_grants_from_other_owners` | write it down; step 1 can't change it, so it stays the same |
| `tables_with_rls_off_should_be_zero` | 106 |
| `functions_without_search_path_should_be_zero` | 118 |
| `client_create_on_public_should_be_false` | false |
| `anon` counts (last result) | 0 rows |
| `step1_restore_staging.sql` | non-empty: one `GRANT` per line. This file is step 1's rollback. |

Also note load times for the count and prep screens on the staging site (step 3 check).

## Step 1: remove the API roles' rights in `public` (PR #135)

```sh
db -f ../../migrations/20261203_public_api_lockdown.sql
db -x -f verify_rls_lockdown.sql > $OUT/1_verify.txt 2>&1
```

Expect these four to be 0: `client_table_grants_should_be_zero`,
`client_sequence_grants_should_be_zero`, `client_function_grants_should_be_zero` and
`client_default_grants_from_postgres_should_be_zero`. `client_default_grants_from_other_owners`
stays at its step 0 value (it counts supabase_admin's defaults, which step 1 can't touch).
The `anon` count query now fails
with "permission denied"; that is the intended result, and from here on verify ends with
that error after printing its counts.

Site check: sign in on staging, open counts, prep and orders.

Roll back step 1 (only after steps 3 and 2 are rolled back, if they were applied), using
the restore file in the folder from step 0:

```sh
ls -l $OUT/step1_restore_staging.sql   # must be step 0's file, not empty
db -1 -f $OUT/step1_restore_staging.sql
```

Expect some `WARNING: no privileges were granted` lines. Those are rights another role (such
as supabase_admin, for extension functions) granted; step 1 runs as `postgres` and can't remove
them, so they were never gone. The snapshot keeps them on purpose, so the restore is complete
even where step 1 could remove them. Only an `ERROR` means the rollback failed.

This puts back the rights that existed at step 0. A `public` table, view or function created
after step 1 never had `anon` or `authenticated` rights, and the restore won't add them; if
anything new landed in `public` since step 1, grant it by hand the way its migration expects.

## Step 2: row-level security on the 106 private tables

```sh
db -f 20261210_02_enable_rls_private_schemas.sql
db -x -f verify_rls_lockdown.sql > $OUT/2_verify.txt 2>&1
```

Expect the notice `RLS enabled on 106 tables; 0 runtime-candidate policies added (role
present: f)` on staging. Verify: `tables_with_rls_off_should_be_zero` is 0.

If it stops with an error instead, nothing changed. The error names the reason: a listed
table is missing, a newer private table has RLS off, some tables already have RLS on, or an
API role holds a right on a private table. Stop and bring the message back; don't edit the
lists on the spot.

Site check: save a count, a prep entry and a purchase document.

Roll back step 2 (after step 3 is rolled back, if it was applied):

```sh
db -f rollback_step2_rls.sql
```

## Step 3: pin the search path on 118 functions

```sh
db -f 20261210_03_pin_function_search_path.sql
db -x -f verify_rls_lockdown.sql > $OUT/3_verify.txt 2>&1
```

Expect: `functions_without_search_path_should_be_zero` is 0 and
`client_create_on_public_should_be_false` is false. Step 3 also stops, changing nothing, if
any application function created since Dec 10 is unpinned; bring that message back.

Site check: a staff production submission and a decision (the two guard functions read
`public` tables), and the count and prep screen load times against step 0. Seventeen SQL
functions lose inlining once pinned, so a slower screen points there.

Roll back step 3:

```sh
db -f rollback_step3_search_path.sql
```

## After all three

- [ ] Run the backend suite against staging the usual way.
- [ ] Run one hosted backup. It must log in as `postgres` (or another BYPASSRLS login),
      since it sets `row_security=off`.
- [ ] Supabase security advisor on staging: no `function_search_path_mutable` warnings,
      no new errors.
- [ ] Leave a day of normal staging use before asking for the production yes.
- [ ] Keep `$OUT` until production is done. Don't commit it.

## Rolling back

Undo in reverse order, only the steps that ran: step 3, then step 2, then step 1. Each
rollback touches only what its own step changed. Re-running a step after its rollback is
fine.

## Production (separate yes)

Use its own variable, function, folder and file names, so nothing points at staging and
staging's restore file stays untouched:

```sh
prod() { psql "$PROD_DB_URL" -X -v ON_ERROR_STOP=1 "$@"; }
OUT=~/lockdown-prod-YYYYMMDD   # write the real date once; same in every shell
mkdir -p "$OUT"
prod -x -f verify_rls_lockdown.sql > $OUT/0_verify_before.txt 2>&1
prod -q -At -f snapshot_step1_grants.sql > $OUT/step1_restore_prod.sql
```

Then the same steps as above with `prod` in place of `db`, and roll back step 1 with
`prod -1 -f $OUT/step1_restore_prod.sql`. Also:

- Before step 2, record the runtime candidate's row counts on three private tables, then
  check they match after. Step 2's notice should report `role present: t` and one
  runtime-candidate policy per right that login holds (Jeff's review run with the real
  runtime manifest made 158), and verify's `runtime_candidate_policies` should rise by
  that number.
- Run the advisor on production afterwards.

## Local check of this runbook (Dec 14, PostgreSQL 16, no real project)

On a throwaway database with the 106 tables, 118 functions, Supabase-style API-role
grants (tables, a view, a sequence, a function, a column grant and default privileges)
and a runtime-candidate role:

- Snapshot, then steps 1, 2 and 3 applied; verify showed every step 1 to 3 column at 0
  or false, and 70 runtime-candidate policies.
- Rollback 3 restored the catalog exactly to after step 2; rollback 2 exactly to after
  step 1.
- Running the snapshot output restored every `anon` and `authenticated` right exactly,
  column grant and default privileges included. The only catalog difference is form:
  entries listed in another order, and one function's empty ACL written out with the
  same default rights. Running it twice is harmless.
- Steps 1 to 3 applied again after the full rollback gave the same result as the first
  apply.
- An unlisted, unpinned function made step 3 stop with nothing changed.
