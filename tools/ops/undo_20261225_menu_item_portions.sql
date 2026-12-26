-- Undo of migrations/20261225_menu_item_portions.sql. Not a migration: run it by hand, only to take that one back.
-- The app works with or without the migration, so either can go first. An empty table is dropped. If any portion was
-- saved, the table is kept under a dated name with its rows and guards, and the app no longer reads it. Prep portions,
-- the "uses no tracked prep" marks, invoices, recipes and stock are not touched. The migration can be applied again.
BEGIN;
SET LOCAL lock_timeout = '5s';
DO $$
DECLARE kept text := 'menu_item_portions_kept_' || to_char(clock_timestamp(), 'YYYYMMDDHH24MISS');
BEGIN
 IF to_regclass('prep_inventory.menu_item_portions') IS NULL THEN
  RAISE NOTICE 'Not applied: nothing to undo';
  RETURN;
 END IF;
 LOCK TABLE prep_inventory.menu_item_portions IN ACCESS EXCLUSIVE MODE;
 IF EXISTS (SELECT 1 FROM prep_inventory.menu_item_portions) THEN
  EXECUTE format('ALTER INDEX prep_inventory.menu_item_portions_sold RENAME TO %I', kept || '_sold');
  EXECUTE format('ALTER INDEX prep_inventory.menu_item_portions_request_line RENAME TO %I', kept || '_line');
  EXECUTE format('ALTER TABLE prep_inventory.menu_item_portions RENAME TO %I', kept);
  RAISE NOTICE 'Kept as prep_inventory.%', kept;
 ELSE
  DROP TABLE prep_inventory.menu_item_portions;
  -- A table kept by an earlier undo still guards its rows with this function.
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgfoid = 'prep_inventory.refuse_menu_item_portion_change()'::regprocedure) THEN
   DROP FUNCTION prep_inventory.refuse_menu_item_portion_change();
  END IF;
 END IF;
END $$;
COMMIT;
