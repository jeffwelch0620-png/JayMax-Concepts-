-- Items used straight from the case on a menu button (Jeff 2026-12-25: "Recipes and Menu Items only pull from Items,
-- not SKU's"). menu_portions says which prep items one sold Toast item or modifier uses. Some food reaches the plate
-- with no prep recipe in between (cheese on a pizza, a bun): this table holds those, by item, in the item's own unit.
-- Together they are what one sold button is made of, so its cost can be worked out (backend/menu_costs.py).
--
-- Append-only, read the same way as menu_portions: for a business date, a line's value is the most recently recorded
-- row whose effective_from is on or before that date (NULL = from the start). 0 takes a line off.
-- A row with no item is somebody saying "this is everything on it" (1) or taking that back (0). Until it is said, what
-- is set up may leave something out (a bun), so its cost shows as so far and never as the whole cost.
-- A button with only these lines also gets the "uses no tracked prep" marker in menu_portions, in the same save, so
-- prep against sales reads exactly as before and an app version that doesn't know this table loses nothing.
-- A planning reference: it never changes stock, food or accounting records.
-- Apply after 20261113_menu_portions.sql. Changes no rows and seeds nothing.
-- Undo: tools/ops/undo_20261225_menu_item_portions.sql.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE prep_inventory.menu_item_portions (
 id uuid PRIMARY KEY,
 store_id text NOT NULL REFERENCES public.stores(id),
 sold_kind text NOT NULL CHECK (sold_kind IN ('item','modifier')),
 sold_guid uuid NOT NULL,
 sold_name text NOT NULL CHECK (length(btrim(sold_name)) BETWEEN 1 AND 200),
 item_code text,
 base_unit text,
 base_quantity numeric NOT NULL CHECK (base_quantity >= 0 AND base_quantity < 1000000
   AND base_quantity NOT IN ('NaN'::numeric,'Infinity'::numeric,'-Infinity'::numeric)),
 effective_from date,
 reason text NOT NULL DEFAULT '' CHECK (length(reason) <= 500),
 recorded_by text NOT NULL CHECK (length(recorded_by) BETWEEN 1 AND 160),
 recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 request_key uuid NOT NULL,
 request_fingerprint text NOT NULL CHECK (request_fingerprint ~ '^[a-f0-9]{64}$'),
 FOREIGN KEY (store_id,item_code,base_unit) REFERENCES purchasing.item_bases(store_id,item_code,base_unit),
 CHECK ((item_code IS NULL AND base_unit IS NULL AND base_quantity IN (0,1))
     OR (item_code IS NOT NULL AND base_unit IS NOT NULL))
);
-- One row per line in each saved change; a retried change finds its rows by the key. No item has an empty code.
CREATE UNIQUE INDEX menu_item_portions_request_line ON prep_inventory.menu_item_portions(request_key, coalesce(item_code,''));
CREATE INDEX menu_item_portions_sold ON prep_inventory.menu_item_portions(store_id,sold_kind,sold_guid,recorded_at);

CREATE OR REPLACE FUNCTION prep_inventory.refuse_menu_item_portion_change() RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog AS $$
BEGIN
 RAISE EXCEPTION 'Menu portions are append-only: record a new portion instead';
END $$;
CREATE TRIGGER menu_item_portions_append_only BEFORE UPDATE OR DELETE ON prep_inventory.menu_item_portions
 FOR EACH ROW EXECUTE FUNCTION prep_inventory.refuse_menu_item_portion_change();
CREATE TRIGGER menu_item_portions_no_truncate BEFORE TRUNCATE ON prep_inventory.menu_item_portions
 FOR EACH STATEMENT EXECUTE FUNCTION prep_inventory.refuse_menu_item_portion_change();

ALTER TABLE prep_inventory.menu_item_portions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON prep_inventory.menu_item_portions FROM PUBLIC;
REVOKE ALL ON FUNCTION prep_inventory.refuse_menu_item_portion_change() FROM PUBLIC;
DO $clients$
DECLARE client_role text;
BEGIN
 FOR client_role IN SELECT rolname FROM pg_catalog.pg_roles WHERE rolname IN ('anon','authenticated','service_role') LOOP
  EXECUTE format('REVOKE ALL ON prep_inventory.menu_item_portions FROM %I',client_role);
  EXECUTE format('REVOKE ALL ON FUNCTION prep_inventory.refuse_menu_item_portion_change() FROM %I',client_role);
 END LOOP;
END $clients$;
COMMIT;
