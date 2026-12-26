-- Undo of migrations/20261226_dough_bot.sql. Not a migration: run it by hand, only to take that one back.
-- The app works with or without the tables, so either can go first. Turn Dough Bot's two switches off as well.
-- No record is lost: a table with anything in it is kept under another name, with its guards, and the app no longer reads
-- it. An empty one is dropped. One that isn't there is passed over, so running this twice changes nothing more.
-- Applying the migration again starts new, empty tables.
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $$
DECLARE t text; kept text; filled boolean; k record;
BEGIN
 FOREACH t IN ARRAY ARRAY['dough_counts', 'dough_settings'] LOOP
  CONTINUE WHEN to_regclass('prep_inventory.' || t) IS NULL;
  EXECUTE format('LOCK TABLE prep_inventory.%I IN ACCESS EXCLUSIVE MODE', t);   -- nothing is saved between the look and the drop
  EXECUTE format('SELECT EXISTS (SELECT 1 FROM prep_inventory.%I)', t) INTO filled;
  IF NOT filled THEN
   EXECUTE format('DROP TABLE prep_inventory.%I', t);
   CONTINUE;
  END IF;
  kept := t || '_kept_' || to_char(clock_timestamp(), 'YYYYMMDDHH24MISS');
  -- Its keys' indexes take the new name too, so the migration can be applied again with its own names.
  FOR k IN SELECT conname, row_number() OVER (ORDER BY conname) AS n FROM pg_catalog.pg_constraint
   WHERE conrelid = to_regclass('prep_inventory.' || t) AND contype IN ('p', 'u') LOOP
   EXECUTE format('ALTER TABLE prep_inventory.%I RENAME CONSTRAINT %I TO %I', t, k.conname, kept || '_key' || k.n);
  END LOOP;
  EXECUTE format('ALTER TABLE prep_inventory.%I RENAME TO %I', t, kept);
 END LOOP;
END $$;
COMMIT;
