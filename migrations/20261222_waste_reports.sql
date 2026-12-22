-- Raw waste intake (Jeff 2026-12-21): the Staff Companion sends each waste entry here once, as it was
-- logged, and it waits for a manager's review. A report changes no stock, count, par or cost. Only a
-- review that matches it to an exact item and a measured amount records waste, through the existing
-- waste observations (20261005_prep_observations.sql).
--
-- Both tables are append-only. A review step is a new waste_report_reviews row; the latest one says
-- where the report stands. Seeds nothing. Apply after 20261005_prep_observations.sql.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE prep_inventory.waste_reports (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 source text NOT NULL CHECK (source IN ('staff_companion')),
 entry_id text NOT NULL CHECK (entry_id ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{7,99}$'),   -- the sender's own ID; a resend keeps it
 store_id text NOT NULL REFERENCES public.stores(id),
 logged_at timestamptz NOT NULL,
 business_date date NOT NULL,             -- the store's calendar day of logged_at
 timezone_name text NOT NULL,
 logged_by text NOT NULL CHECK (length(btrim(logged_by)) BETWEEN 1 AND 120),   -- as the sender names them
 -- As typed; nothing here is matched to an Inventory item or unit yet.
 item text CHECK (length(btrim(item)) BETWEEN 1 AND 200),
 amount numeric CHECK (amount > 0 AND amount < 1000000),
 unit text CHECK (length(btrim(unit)) BETWEEN 1 AND 40),
 reason text CHECK (length(btrim(reason)) BETWEEN 1 AND 200),
 note text CHECK (length(btrim(note)) BETWEEN 1 AND 2000),
 photo_ref text CHECK (length(photo_ref) <= 500 AND photo_ref ~ '^[A-Za-z0-9][A-Za-z0-9._:/~-]*$'),   -- a reference the sender's own sign-in protects, never the photo
 received_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 request_fingerprint bytea NOT NULL CHECK (octet_length(request_fingerprint) = 32),
 UNIQUE (source, entry_id),
 UNIQUE (id, store_id),
 CHECK (item IS NOT NULL OR note IS NOT NULL OR photo_ref IS NOT NULL),
 CHECK (business_date = (logged_at AT TIME ZONE timezone_name)::date)
);
CREATE INDEX waste_reports_day ON prep_inventory.waste_reports(store_id, business_date);

CREATE TABLE prep_inventory.waste_report_reviews (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 report_id uuid NOT NULL,
 store_id text NOT NULL,
 revision integer NOT NULL CHECK (revision > 0),
 decision text NOT NULL CHECK (decision IN ('recorded', 'closed', 'reopened')),
 observation_id uuid UNIQUE,              -- the waste observation a 'recorded' review saved
 close_reason text CHECK (close_reason IN ('duplicate', 'already_recorded', 'not_waste', 'not_enough_detail')),
 note text NOT NULL CHECK (length(btrim(note)) BETWEEN 1 AND 2000),
 reviewed_by text NOT NULL CHECK (length(btrim(reviewed_by)) BETWEEN 1 AND 160),
 reviewed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 request_key uuid NOT NULL UNIQUE,
 request_fingerprint bytea NOT NULL CHECK (octet_length(request_fingerprint) = 32),
 UNIQUE (report_id, revision),
 FOREIGN KEY (report_id, store_id) REFERENCES prep_inventory.waste_reports(id, store_id),
 FOREIGN KEY (observation_id, store_id) REFERENCES prep_inventory.observations(id, store_id),
 CHECK ((decision = 'recorded') = (observation_id IS NOT NULL)),
 CHECK ((decision = 'closed') = (close_reason IS NOT NULL))
);

-- One review at a time per store, each building on the last. A report is waiting when it has no review,
-- was reopened, or the waste it was recorded as has since been voided.
CREATE FUNCTION prep_inventory.guard_waste_report_review() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog AS $$
DECLARE report prep_inventory.waste_reports; prior prep_inventory.waste_report_reviews; saved prep_inventory.observations; waiting boolean;
BEGIN
 PERFORM 1 FROM public.store_state WHERE store_id = NEW.store_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'A waste report review requires store coordination'; END IF;
 SELECT * INTO report FROM prep_inventory.waste_reports WHERE id = NEW.report_id;
 SELECT * INTO prior FROM prep_inventory.waste_report_reviews WHERE report_id = NEW.report_id ORDER BY revision DESC LIMIT 1;
 IF NEW.revision <> coalesce(prior.revision, 0) + 1 THEN RAISE EXCEPTION 'A waste report review must follow the latest one'; END IF;
 waiting := prior.id IS NULL OR prior.decision = 'reopened' OR (prior.decision = 'recorded' AND EXISTS (
  SELECT 1 FROM prep_inventory.observations v WHERE v.root_id = prior.observation_id AND v.kind = 'void'));
 IF NEW.decision = 'reopened' THEN
  IF prior.decision IS DISTINCT FROM 'closed' THEN RAISE EXCEPTION 'Only a closed waste report can be reopened'; END IF;
 ELSIF NOT waiting THEN
  RAISE EXCEPTION 'This waste report was already reviewed';
 END IF;
 IF NEW.decision = 'recorded' THEN
  SELECT * INTO saved FROM prep_inventory.observations WHERE id = NEW.observation_id;
  IF saved.purpose IS DISTINCT FROM 'waste' OR saved.kind IS DISTINCT FROM 'initial' OR saved.store_id IS DISTINCT FROM report.store_id
   OR saved.business_date IS DISTINCT FROM report.business_date THEN
   RAISE EXCEPTION 'A recorded waste report names a new waste record at the same store and day';
  END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER waste_report_review_guard BEFORE INSERT ON prep_inventory.waste_report_reviews
 FOR EACH ROW EXECUTE FUNCTION prep_inventory.guard_waste_report_review();

DO $tables$
DECLARE t text; client_role text;
BEGIN
 FOREACH t IN ARRAY ARRAY['waste_reports', 'waste_report_reviews'] LOOP
  EXECUTE format('CREATE TRIGGER immutable_fact BEFORE UPDATE OR DELETE ON prep_inventory.%I FOR EACH ROW EXECUTE FUNCTION purchasing.reject_fact_change()', t);
  EXECUTE format('ALTER TABLE prep_inventory.%I ENABLE ROW LEVEL SECURITY', t);
  EXECUTE format('REVOKE ALL ON prep_inventory.%I FROM PUBLIC', t);
  FOR client_role IN SELECT rolname FROM pg_catalog.pg_roles WHERE rolname IN ('anon', 'authenticated', 'service_role') LOOP
   EXECUTE format('REVOKE ALL ON prep_inventory.%I FROM %I', t, client_role);
  END LOOP;
 END LOOP;
END $tables$;
REVOKE ALL ON FUNCTION prep_inventory.guard_waste_report_review() FROM PUBLIC;
COMMIT;
