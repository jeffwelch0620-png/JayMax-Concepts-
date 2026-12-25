-- The read-only door to Toast sales (Jeff 2026-12-23). Run once in the project that holds the real Toast sales,
-- by a person, in its SQL editor. Not a numbered migration: no other database needs it.
-- How and when: docs/TOAST_SALES_DOOR.md. To take it away again: the last lines of this file.
--
-- Why a function and not a database login. A new login on a Supabase project can always reach more than it is
-- given: every login may use the network extension (schema net) and read its request queue, and that cannot be
-- taken away from one login. The function below returns sales figures for one store and dates, and nothing else.
--   * STABLE: Postgres refuses any write inside it, and the web layer runs it in a read-only transaction.
--   * It reads four sales tables. Employees, wages, jobs, raw orders and refunds are never named in it, and the
--     caller sends no SQL, table or column name.
--   * It answers only when the request carries the door key. This database keeps the key's SHA-256, never the key.
BEGIN;

CREATE TABLE integrations.toast_sales_door_keys (
  key_sha256 bytea PRIMARY KEY CHECK (length(key_sha256) = 32),
  used_by    text NOT NULL CHECK (used_by <> ''),
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE integrations.toast_sales_door_keys ENABLE ROW LEVEL SECURITY;   -- no policy: nobody but its owner
REVOKE ALL ON integrations.toast_sales_door_keys FROM PUBLIC;

CREATE FUNCTION public.jmax_toast_sales_read(
  p_parts text[], p_store text, p_from date DEFAULT NULL, p_to date DEFAULT NULL, p_days_from date DEFAULT NULL,
  p_modifiers uuid[] DEFAULT '{}', p_kind text DEFAULT NULL, p_guid uuid DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = ''
SET statement_timeout = '10s'
AS $door$
DECLARE
  v_key text := nullif(current_setting('request.headers', true), '')::json ->> 'x-toast-door-key';
  v_restaurant uuid;
  v_out jsonb := '{}'::jsonb;
BEGIN
  IF v_key IS NULL OR NOT EXISTS (SELECT 1 FROM integrations.toast_sales_door_keys k
                                  WHERE k.key_sha256 = sha256(convert_to(v_key, 'UTF8'))) THEN
    RAISE EXCEPTION 'Not allowed' USING ERRCODE = '42501';
  END IF;
  IF p_parts IS NULL OR NOT p_parts <@ ARRAY['days','latest','covers','top','sold_by_day','open_items','sold','was_sold'] THEN
    RAISE EXCEPTION 'Unknown part' USING ERRCODE = '22023';
  END IF;
  -- Every part but these two covers dates: a quarter, and the quarter before it for comparison.
  IF NOT p_parts <@ ARRAY['latest','was_sold'] AND (p_from IS NULL OR p_to IS NULL OR p_to < p_from OR p_to - p_from > 100
      OR ('days' = ANY(p_parts) AND (p_days_from IS NULL OR p_days_from > p_from OR p_to - p_days_from > 200))) THEN
    RAISE EXCEPTION 'Dates out of range' USING ERRCODE = '22023';
  END IF;
  IF 'was_sold' = ANY(p_parts) AND (p_guid IS NULL OR p_kind IS NULL OR p_kind NOT IN ('item','modifier')) THEN
    RAISE EXCEPTION 'Name one item' USING ERRCODE = '22023';
  END IF;
  -- A project holding made-up sample sales (toast_sales.py SAMPLE_IDS) says so and gives none of them out.
  IF EXISTS (SELECT 1 FROM integrations.toast_location_map m WHERE m.toast_restaurant_guid::text LIKE '00000000-0000-4000-8000-%') THEN
    RETURN jsonb_build_object('problem', 'sample_sales');
  END IF;
  SELECT m.toast_restaurant_guid INTO v_restaurant FROM integrations.toast_location_map m WHERE m.store_id = p_store;
  IF v_restaurant IS NULL THEN RAISE EXCEPTION 'Unknown store' USING ERRCODE = '22023'; END IF;

  -- The same figures as backend/toast_sales.py Local; test_toast_sales.py compares the two on one database.
  IF 'days' = ANY(p_parts) THEN
    v_out := v_out || jsonb_build_object('days', (SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.business_date), '[]') FROM (
      SELECT d.business_date, d.orders, d.net_sales, d.discounts, d.refunds, d.status, d.problems
      FROM integrations.toast_daily_sales d WHERE d.store_id = p_store AND d.business_date BETWEEN p_days_from AND p_to) x));
  END IF;
  IF 'latest' = ANY(p_parts) THEN
    v_out := v_out || jsonb_build_object('latest', (SELECT max(d.business_date) FROM integrations.toast_daily_sales d WHERE d.store_id = p_store));
  END IF;
  IF 'covers' = ANY(p_parts) THEN
    v_out := v_out || jsonb_build_object('covers', (SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.business_date), '[]') FROM (
      SELECT y.business_date, sum(y.quantity) AS quantity, sum(y.amount) AS amount FROM (
        SELECT s.business_date, s.quantity, s.net_amount AS amount FROM integrations.toast_item_sales s
        WHERE s.toast_restaurant_guid = v_restaurant AND s.business_date BETWEEN p_from AND p_to AND s.display_name ILIKE '%salad bar%'
        UNION ALL
        SELECT s.business_date, s.quantity, s.amount FROM integrations.toast_modifier_sales s
        WHERE s.toast_restaurant_guid = v_restaurant AND s.business_date BETWEEN p_from AND p_to AND s.display_name ILIKE '%salad bar%'
          AND NOT EXISTS (SELECT 1 FROM integrations.toast_item_sales p WHERE p.toast_restaurant_guid = s.toast_restaurant_guid
                          AND p.business_date = s.business_date AND p.item_key = s.parent_item_key AND p.display_name ILIKE '%salad bar%')) y
      GROUP BY y.business_date) x));
  END IF;
  IF 'top' = ANY(p_parts) THEN
    v_out := v_out || jsonb_build_object('top', (SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.net_sales DESC NULLS LAST, x.name), '[]') FROM (
      SELECT coalesce(s.item_guid::text, s.item_key) AS item, min(s.display_name) AS name, sum(s.quantity) AS quantity, sum(s.net_amount) AS net_sales
      FROM integrations.toast_item_sales s WHERE s.toast_restaurant_guid = v_restaurant AND s.business_date BETWEEN p_from AND p_to
      GROUP BY 1 ORDER BY sum(s.net_amount) DESC NULLS LAST, min(s.display_name) LIMIT 15) x));
  END IF;
  IF 'sold_by_day' = ANY(p_parts) THEN
    v_out := v_out || jsonb_build_object('sold_by_day', (SELECT coalesce(jsonb_agg(to_jsonb(x)), '[]') FROM (
      SELECT 'item' AS kind, s.business_date, s.item_guid AS guid, min(s.display_name) AS name, sum(s.quantity) AS quantity, sum(s.net_amount) AS amount
      FROM integrations.toast_item_sales s WHERE s.toast_restaurant_guid = v_restaurant AND s.business_date BETWEEN p_from AND p_to
        AND s.item_guid IS NOT NULL GROUP BY s.business_date, s.item_guid
      UNION ALL
      SELECT 'modifier', s.business_date, s.option_guid, min(s.display_name), sum(s.quantity), sum(s.amount)
      FROM integrations.toast_modifier_sales s WHERE s.toast_restaurant_guid = v_restaurant AND s.business_date BETWEEN p_from AND p_to
        AND s.option_guid = ANY(p_modifiers) GROUP BY s.business_date, s.option_guid) x));
  END IF;
  IF 'open_items' = ANY(p_parts) THEN
    v_out := v_out || jsonb_build_object('open_items', (SELECT coalesce(sum(s.net_amount), 0) FROM integrations.toast_item_sales s
      WHERE s.toast_restaurant_guid = v_restaurant AND s.business_date BETWEEN p_from AND p_to AND s.item_guid IS NULL));
  END IF;
  IF 'sold' = ANY(p_parts) THEN
    v_out := v_out || jsonb_build_object('sold', (SELECT coalesce(jsonb_agg(to_jsonb(x)), '[]') FROM (
      SELECT 'item' AS kind, s.item_guid AS guid, min(s.display_name) AS name, sum(s.quantity) AS quantity, sum(s.net_amount) AS amount
      FROM integrations.toast_item_sales s WHERE s.toast_restaurant_guid = v_restaurant AND s.business_date BETWEEN p_from AND p_to
        AND s.item_guid IS NOT NULL GROUP BY s.item_guid
      UNION ALL
      SELECT 'modifier', s.option_guid, min(s.display_name), sum(s.quantity), sum(s.amount)
      FROM integrations.toast_modifier_sales s WHERE s.toast_restaurant_guid = v_restaurant AND s.business_date BETWEEN p_from AND p_to
        AND s.option_guid IS NOT NULL GROUP BY s.option_guid) x));
  END IF;
  IF 'was_sold' = ANY(p_parts) THEN
    v_out := v_out || jsonb_build_object('was_sold', CASE p_kind
      WHEN 'item' THEN EXISTS (SELECT 1 FROM integrations.toast_item_sales s WHERE s.toast_restaurant_guid = v_restaurant AND s.item_guid = p_guid)
      ELSE EXISTS (SELECT 1 FROM integrations.toast_modifier_sales s WHERE s.toast_restaurant_guid = v_restaurant AND s.option_guid = p_guid) END);
  END IF;
  RETURN v_out;
END
$door$;

-- Supabase lets every role call a new public function. Only the web layer's anonymous role may call this one,
-- and the door key decides whether it answers.
REVOKE ALL ON FUNCTION public.jmax_toast_sales_read(text[], text, date, date, date, uuid[], text, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.jmax_toast_sales_read(text[], text, date, date, date, uuid[], text, uuid) TO anon;

COMMIT;

-- To take the door away:
--   DROP FUNCTION public.jmax_toast_sales_read(text[], text, date, date, date, uuid[], text, uuid);
--   DROP TABLE integrations.toast_sales_door_keys;
