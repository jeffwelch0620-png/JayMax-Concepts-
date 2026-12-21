-- Each count zone may be counted in its own container (Jeff 2026-12-20: the nightly Bulk count
-- follows the tablet sheet, with backup in buckets and the line in pans). A zone row may carry
-- the verified unit it was counted in, that unit's factor and the base amount it gives. When an
-- item's zones carry units, every zone of that item does, each unit belongs to the counted
-- product version, and the zones' base amounts add up to the count line's base amount exactly.
-- Zones without units keep the earlier rule (zone quantities add up to the line quantity).
-- Existing rows are unchanged. No stock, purchase or accounting writes.
-- Apply after 20261029_prep_count_zones.sql.
BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE prep_inventory.count_zone_quantities
 ADD COLUMN profile_id uuid REFERENCES prep_inventory.unit_profiles(id),
 ADD COLUMN factor numeric,
 ADD COLUMN base_quantity numeric,
 ADD CONSTRAINT count_zone_unit_all_or_none
  CHECK ((profile_id IS NULL) = (factor IS NULL) AND (factor IS NULL) = (base_quantity IS NULL)),
 ADD CONSTRAINT count_zone_unit_amount
  CHECK (factor IS NULL OR (factor > 0 AND factor NOT IN ('NaN'::numeric, 'Infinity'::numeric) AND base_quantity = quantity * factor));

CREATE OR REPLACE FUNCTION prep_inventory.check_zone_total() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE line prep_inventory.count_observations; total numeric; total_base numeric; given integer; with_unit integer;
 placed integer; layouts integer; foreign_units integer;
BEGIN
 SELECT * INTO line FROM prep_inventory.count_observations WHERE event_id = NEW.event_id AND product_id = NEW.product_id;
 SELECT count(DISTINCT layout_id) INTO layouts FROM prep_inventory.count_zone_quantities WHERE event_id = NEW.event_id;
 IF layouts <> 1 THEN RAISE EXCEPTION 'A prep count follows one zone layout'; END IF;
 SELECT sum(quantity), sum(base_quantity), count(*), count(profile_id) INTO total, total_base, given, with_unit
  FROM prep_inventory.count_zone_quantities WHERE event_id = NEW.event_id AND product_id = NEW.product_id;
 SELECT count(*) INTO placed FROM prep_inventory.zone_layout_placements WHERE layout_id = NEW.layout_id AND product_id = NEW.product_id;
 IF given <> placed THEN RAISE EXCEPTION 'Count every zone of the prepared item'; END IF;
 IF with_unit = 0 THEN
  IF total IS DISTINCT FROM line.quantity THEN RAISE EXCEPTION 'Zone quantities do not add up to the counted total'; END IF;
 ELSE
  IF with_unit <> given THEN RAISE EXCEPTION 'Give every zone of the item its unit, or none'; END IF;
  SELECT count(*) INTO foreign_units FROM prep_inventory.count_zone_quantities z JOIN prep_inventory.unit_profiles u ON u.id = z.profile_id
   WHERE z.event_id = NEW.event_id AND z.product_id = NEW.product_id
   AND (u.product_version_id <> line.product_version_id OR u.store_id <> z.store_id OR u.base_units_per_source_unit <> z.factor);
  IF foreign_units > 0 THEN RAISE EXCEPTION 'Count each zone in a verified unit of the counted item'; END IF;
  IF total_base IS DISTINCT FROM line.base_quantity THEN RAISE EXCEPTION 'Zone amounts do not add up to the counted total'; END IF;
 END IF;
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION prep_inventory.check_zone_total() FROM PUBLIC;
COMMIT;
