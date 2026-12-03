# Pilot launch gaps — December 3, 2026

Status of the open safety and Pilot setup items before any store uses the screens. Production
facts below come from read-only catalog queries and the Supabase security advisor on 2026-12-03.
Nothing in production was changed.

| # | Item | Status | Evidence / next step |
| --- | --- | --- | --- |
| 1 | 106 internal tables with row security off | **Not exposed** | `anon`/`authenticated` have no USAGE on `purchasing`, `actual_inventory`, `prep_inventory`; 0 tables there are readable by them. `integrations` and `operations` have row security on. |
| 2 | Revoke public access to the Toast functions | **Done** | All 18 `public.jmax_toast_*` and 8 `integrations` Toast functions: EXECUTE false for `anon` and `authenticated`. |
| 3 | `public` tables granted to the API roles | **Fixed in code, not applied** | 38 tables carry Supabase's default `anon`/`authenticated` grants. Row security is on for all of them and no policy names those roles, so nothing is readable today, but row security is the only layer. `migrations/20261203_public_api_lockdown.sql` removes the grants. Apply on staging, then production (needs the owner's OK). |
| 4 | Security-definer functions without a fixed `search_path` | **None** | 0 found. The advisor's 118 `search_path` warnings are ordinary (invoker) trigger/guard functions in schemas the API can't reach; deferred. |
| 5 | Supabase connector split (staging full, production read-only) | **Open — owner** | The connector still runs SQL on production. Change it in the Claude connector settings. |
| 6 | Rotate the database password | **Open — owner** | Can't be confirmed from code. After rotating, update `DATABASE_URL` on Render. |
| 7 | Nov 13 backups onto the USB and vault | **Open — owner** | Manual copy. Tools: `backend/hosted_backup_cli.py export`, `export-payloads`, `verify-payloads`, `verify-restore` ([workflow](HOSTED_TO_LOCAL_BACKUP_WORKFLOW.md)). Keep the key file off the USB. |
| 8 | API on Render's Starter plan | **Set in `render.yaml`** | `plan: starter` is declared; confirm the live service in the Render dashboard. |
| 9 | Supplier email (Resend) | **Code done; settings unconfirmed** | Needs `RESEND_API_KEY` and an `EMAIL_FROM_ADDRESS` on a Resend-verified domain on Render. |
| 10 | Pilot manager list; stages 3–5 OKs | **Open — owners** | Which stores, stations and people go first is undecided. |

## Re-check query (expect 0 rows each)

```sql
-- API-readable tables in the app's schemas
SELECT n.nspname, c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname IN ('public','purchasing','actual_inventory','prep_inventory','integrations','operations')
  AND c.relkind IN ('r','v','m','p')
  AND (has_table_privilege('anon', c.oid, 'SELECT') OR has_table_privilege('authenticated', c.oid, 'SELECT'));

-- Policies that open a table to the API roles
SELECT schemaname, tablename, policyname FROM pg_policies
WHERE schemaname NOT IN ('cron') AND roles && ARRAY['anon','authenticated','public']::name[];
```
