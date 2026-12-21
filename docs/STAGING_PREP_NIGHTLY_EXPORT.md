# Nightly staging prep export

Added December 21, 2026. Staging (Supabase project `abwruoghdxnhdhxnoifw`) is becoming the
source of truth for Bulk prep counts and pars, and it is also where migrations are tried first.
This job copies the prep data off staging every night, so real counts and pars survive a
migration test that goes wrong.

## What it copies

- Every table in `prep_inventory`: pars (`planning_versions`, `bulk_par_modes`, `par_proposals`),
  counts (`count_observations`, `count_zone_quantities`, `bulk_quick_counts`, `observations`),
  Bulk requests and runs, and item setup (`products`, `product_versions`, `unit_profiles`,
  recipes, zone layouts, stations). New tables in the schema are picked up automatically.
- `public.stores`, which those rows point to.
- Never: `staff_member_pins`, `staff_sessions`, `staff_sign_in_events`. The export also refuses
  to run if a selected table has a column named like a PIN hash, password, secret or token.

Each table becomes one JSON Lines file. Each line is the row exactly as PostgreSQL's
`to_jsonb` writes it, so numbers, arrays, bytes and times keep their exact values. A
`manifest.json` records the snapshot time, each table's columns, row count and SHA-256, and the
applied Supabase migration versions. All tables come from one read-only snapshot.

## Where it runs and where files land

| Choice | Why |
| --- | --- |
| GitHub Actions, `.github/workflows/staging-prep-export.yml`, 08:30 UTC daily and on demand | Free, runs away from staging, and needs no Render change. |
| One encrypted file per night, kept 90 days as the run's artifact | The repository is public, so the copy leaves the runner only encrypted. Logs and the run summary show row counts only. |

Not chosen: a Render cron job (a separate paid service with no disk of its own, and it needs Render
settings changed) and Supabase `pg_cron` writing to Storage (it lives in the same project a bad
migration could damage, and it needs a staging database change).

## One-time setup (Jeff)

Two repository secrets, under Settings > Secrets and variables > Actions:

1. `STAGING_PREP_EXPORT_KEY`: make a key on your own computer and keep a copy in your password
   manager. Without it the nightly files cannot be opened.

   ```
   python -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())"
   ```

2. `STAGING_PREP_EXPORT_DATABASE_URL`: the staging Session pooler URL (port 5432) for a login
   that can read the prep tables. A read-only login is best. In the staging SQL editor, with a
   new password of your own in place of the placeholder:

   ```sql
   CREATE ROLE prep_export_reader LOGIN BYPASSRLS PASSWORD '<new password>';
   GRANT USAGE ON SCHEMA prep_inventory, public, supabase_migrations TO prep_export_reader;
   GRANT SELECT ON ALL TABLES IN SCHEMA prep_inventory TO prep_export_reader;
   REVOKE ALL ON prep_inventory.staff_member_pins, prep_inventory.staff_sessions,
                 prep_inventory.staff_sign_in_events FROM prep_export_reader;
   GRANT SELECT ON public.stores, supabase_migrations.schema_migrations TO prep_export_reader;
   ALTER DEFAULT PRIVILEGES IN SCHEMA prep_inventory GRANT SELECT ON TABLES TO prep_export_reader;
   ```

   Its pooler user name is `prep_export_reader.abwruoghdxnhdhxnoifw`. `BYPASSRLS` is needed
   because the export refuses to run when row security would hide rows from it. A table added
   later by a role other than the one that ran the `ALTER DEFAULT PRIVILEGES` line needs its own
   `GRANT SELECT`; the export then fails loudly rather than skipping it.

Then run the workflow once by hand (Actions > Staging prep nightly export > Run workflow).

The job checks that the URL belongs to project `abwruoghdxnhdhxnoifw` and refuses any other.

## Opening a night's file

Download the artifact from that night's run, unzip it, then:

```
set STAGING_PREP_EXPORT_KEY=<the key>            (PowerShell: $env:STAGING_PREP_EXPORT_KEY = "<the key>")
python backend/staging_prep_export.py unpack staging-prep-<time>.tar.gz.enc --key-env STAGING_PREP_EXPORT_KEY --out <new folder>
```

`unpack` refuses a wrong key or a changed file, and checks every table file against the manifest.

## Putting rows back after a bad migration

The export never writes into live tables, and neither does restore. Prep facts are append-only
and guarded by triggers, so putting rows back is a reviewed, manual step:

1. Make loading SQL for a new scratch schema, and read it before running it:

   ```
   python backend/staging_prep_export.py stage-sql <unpacked folder> --scratch-schema prep_restore_20261221 --output restore.sql
   ```

2. Run `restore.sql` in the staging SQL editor. It creates `prep_restore_20261221` with one
   `row jsonb` table per exported table and gives the API roles no access.
3. Compare with the live tables, for example:

   ```sql
   SELECT (jsonb_populate_record(NULL::prep_inventory.planning_versions, s.row)).*
   FROM prep_restore_20261221.prep_inventory__planning_versions s
   WHERE NOT EXISTS (SELECT 1 FROM prep_inventory.planning_versions p WHERE p.id = (s.row->>'id')::uuid);
   ```

4. Insert the missing rows in the order their predecessors need, in one reviewed transaction,
   then drop the scratch schema.

## Limits

- This is not the full application backup (`docs/HOSTED_TO_LOCAL_BACKUP_WORKFLOW.md`); it covers
  prep data only.
- Files older than 90 days are deleted by GitHub.
- If the key is lost, the files cannot be opened.
- A failed night shows as a failed run in Actions and GitHub emails the repository owner.
