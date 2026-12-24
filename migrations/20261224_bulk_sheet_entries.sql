-- What the prep tablet entered on the Bulk prep sheet (Jeff 2026-12-22: the Bulk sheet for a name + PIN sign-in).
-- An entry says how much of one line was made and, when it is short, why. It is a note for the manager who
-- saves production and signs off the other store's share: it changes no counts, stock, production or requests.
-- Entries are append-only; a correction is a new entry and the newest one shows.
-- Apply after 20261101_staff_personal_login.sql and 20261221_staff_roster_roles.sql. Seeds nothing.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE prep_inventory.bulk_sheet_entries (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 store_id text NOT NULL,                  -- the kitchen that makes the Bulk
 run_date date NOT NULL,
 line_store_id text NOT NULL,             -- the store the line is made for
 product_id uuid NOT NULL,
 request_id uuid REFERENCES prep_inventory.bulk_requests(id),   -- the other store's request the sheet showed
 made_in text NOT NULL CHECK (made_in IN ('batches', 'par_unit')),
 batch_base_yield numeric CHECK (batch_base_yield IS NULL OR batch_base_yield > 0),
 made numeric NOT NULL CHECK (made >= 0),
 planned numeric CHECK (planned IS NULL OR planned >= 0),
 reason text CHECK (reason IS NULL OR length(btrim(reason)) > 0),
 staff_member_id uuid NOT NULL,
 recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 request_key uuid NOT NULL UNIQUE,
 request_fingerprint bytea NOT NULL CHECK (octet_length(request_fingerprint) = 32),
 CHECK (made_in = 'par_unit' OR batch_base_yield IS NOT NULL),
 CHECK ((line_store_id = store_id) = (request_id IS NULL)),
 FOREIGN KEY (product_id, line_store_id) REFERENCES prep_inventory.products(id, store_id),
 FOREIGN KEY (staff_member_id, store_id) REFERENCES public.staff_members(id, store_id)
);
CREATE INDEX bulk_sheet_entries_run ON prep_inventory.bulk_sheet_entries(store_id, run_date);

CREATE TRIGGER immutable_fact BEFORE UPDATE OR DELETE ON prep_inventory.bulk_sheet_entries
 FOR EACH ROW EXECUTE FUNCTION purchasing.reject_fact_change();
REVOKE ALL ON prep_inventory.bulk_sheet_entries FROM PUBLIC;
DO $$ BEGIN
 IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN REVOKE ALL ON prep_inventory.bulk_sheet_entries FROM anon; END IF;
 IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN REVOKE ALL ON prep_inventory.bulk_sheet_entries FROM authenticated; END IF;
END $$;

COMMIT;
