-- Dough Bot (Jeff 2026-12-25): what each store has set for its dough, and the morning count of dough balls.
--   1. dough_settings: a store's closed days, buffers, rest and toss times, ball and batch weights, balls per tray and
--      days with their own numbers. Saved whole each time; the latest revision is the one in use. Which values a
--      person has approved is part of it. A value nobody has set is left out, and the app shows it as missing.
--   2. dough_counts: the balls on hand on one morning, by the day they were mixed. The latest revision stands.
-- Both are append-only: a correction is a new revision. backend/dough.py checks what is in them.
-- Seeds nothing. Reads and changes no other table: no prep item, par, count, stock, purchase or accounting record.
-- Apply after 20261005_prep_mapping_foundation.sql. Outside the native installers.
-- Undo: tools/ops/undo_20261226_dough_bot.sql, which keeps anything that was saved.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE prep_inventory.dough_settings (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 store_id text NOT NULL REFERENCES public.stores(id),
 revision integer NOT NULL CHECK (revision > 0),
 settings jsonb NOT NULL CHECK (jsonb_typeof(settings) = 'object'),
 actor text NOT NULL CHECK (length(btrim(actor)) BETWEEN 1 AND 160),
 recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 request_key uuid NOT NULL UNIQUE,
 request_fingerprint bytea NOT NULL CHECK (octet_length(request_fingerprint) = 32),
 UNIQUE (store_id, revision)
);

CREATE TABLE prep_inventory.dough_counts (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 store_id text NOT NULL REFERENCES public.stores(id),
 count_date date NOT NULL,
 revision integer NOT NULL CHECK (revision > 0),
 lots jsonb NOT NULL CHECK (jsonb_typeof(lots) = 'array' AND jsonb_array_length(lots) > 0),   -- [{mixed_on, small, large}]
 actor text NOT NULL CHECK (length(btrim(actor)) BETWEEN 1 AND 160),
 recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 request_key uuid NOT NULL UNIQUE,
 request_fingerprint bytea NOT NULL CHECK (octet_length(request_fingerprint) = 32),
 UNIQUE (store_id, count_date, revision)
);

-- Written out, not made in a loop, so deployment_readiness.py can check each one is there.
CREATE TRIGGER immutable_fact BEFORE UPDATE OR DELETE ON prep_inventory.dough_settings FOR EACH ROW EXECUTE FUNCTION purchasing.reject_fact_change();
CREATE TRIGGER immutable_fact BEFORE UPDATE OR DELETE ON prep_inventory.dough_counts FOR EACH ROW EXECUTE FUNCTION purchasing.reject_fact_change();
CREATE TRIGGER no_truncate BEFORE TRUNCATE ON prep_inventory.dough_settings FOR EACH STATEMENT EXECUTE FUNCTION purchasing.reject_fact_change();
CREATE TRIGGER no_truncate BEFORE TRUNCATE ON prep_inventory.dough_counts FOR EACH STATEMENT EXECUTE FUNCTION purchasing.reject_fact_change();

DO $tables$
DECLARE t text; client_role text;
BEGIN
 FOREACH t IN ARRAY ARRAY['dough_settings', 'dough_counts'] LOOP
  EXECUTE format('ALTER TABLE prep_inventory.%I ENABLE ROW LEVEL SECURITY', t);
  EXECUTE format('REVOKE ALL ON prep_inventory.%I FROM PUBLIC', t);
  FOR client_role IN SELECT rolname FROM pg_catalog.pg_roles WHERE rolname IN ('anon', 'authenticated', 'service_role') LOOP
   EXECUTE format('REVOKE ALL ON prep_inventory.%I FROM %I', t, client_role);
  END LOOP;
 END LOOP;
END $tables$;
COMMIT;
