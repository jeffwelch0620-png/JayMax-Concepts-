-- US Foods will-call (pickup) invoices carry the document type FWC_INV. The invoice reader
-- (purchase_parser.parse_csv) reads them as invoices, but both posting checks compared the raw
-- type with 'invoice' and refused every one: "Document identity differs from source header".
-- The checks now read FWC_INV as an invoice, the same way they read "credit memo" as a credit.
-- Every other document type is still refused, and nothing else in the checks changes.
--
-- Replaces purchasing.validate_review(uuid) and purchasing.post_document(uuid,text,text,bytea)
-- from 20261224_usf_unlisted_store_cost.sql with that one change. Owner and grants are kept;
-- any per-function settings (the pinned search_path on staging) are put back after the replace.
-- Apply after 20261224_usf_unlisted_store_cost.sql. Changes no rows and seeds nothing.
-- Undo: apply 20261224_usf_unlisted_store_cost.sql again.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TEMP TABLE pickup_invoice_function_settings ON COMMIT DROP AS
SELECT p.oid::regprocedure AS fn, s.setting
FROM pg_proc p CROSS JOIN LATERAL unnest(coalesce(p.proconfig,'{}'::text[])) AS s(setting)
WHERE p.oid IN ('purchasing.validate_review(uuid)'::regprocedure,
                'purchasing.post_document(uuid,text,text,bytea)'::regprocedure);

CREATE OR REPLACE FUNCTION purchasing.validate_review(p_version uuid) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE d purchasing.document_versions; i purchasing.document_identities;
 r purchasing.reconciliation_checks; n integer; mapped integer; source_sum numeric; source_total numeric; store_cost numeric;
BEGIN
 SELECT * INTO STRICT i FROM purchasing.document_identities WHERE id=(SELECT document_id FROM purchasing.document_versions WHERE id=p_version) FOR UPDATE;
 SELECT * INTO STRICT d FROM purchasing.document_versions WHERE id=p_version FOR UPDATE;
 IF cardinality(d.projection_errors)>0 OR d.confirmed_currency<>'USD'
 THEN RAISE EXCEPTION 'Source projection and USD currency must be confirmed'; END IF;
 IF d.revision<>(SELECT max(revision) FROM purchasing.document_versions WHERE document_id=i.id)
 THEN RAISE EXCEPTION 'Review the latest source version before posting'; END IF;
 -- Serialize with the guarded legacy invoice writer, including older app builds.
 PERFORM pg_advisory_xact_lock(hashtext('purchase-invoice'),
     hashtext(concat_ws('|',i.store_id,i.vendor_id,i.document_number)));
 IF EXISTS (SELECT 1 FROM public.invoices WHERE store_id=i.store_id AND vendor_id=i.vendor_id
     AND btrim(invoice_number)=i.document_number)
 THEN RAISE EXCEPTION 'Legacy invoice already exists; reconcile before posting'; END IF;
 IF EXISTS (SELECT 1 FROM purchasing.document_identities other
     JOIN purchasing.posting_batches posted ON posted.document_id=other.id
     WHERE other.store_id=i.store_id AND other.vendor_id=i.vendor_id AND other.document_type=i.document_type
       AND other.document_number=i.document_number AND other.id<>i.id)
 THEN RAISE EXCEPTION 'Invoice number already posted under a different identity namespace'; END IF;
 INSERT INTO public.store_state(store_id) VALUES(i.store_id) ON CONFLICT(store_id) DO NOTHING;
 PERFORM 1 FROM public.store_state WHERE store_id=i.store_id FOR UPDATE;
 IF EXISTS (SELECT 1 FROM purchasing.document_lines l
     JOIN LATERAL (SELECT * FROM purchasing.mapping_decisions WHERE line_id=l.id ORDER BY revision DESC LIMIT 1) m ON true
     JOIN public.reporting_periods p ON p.store_id=i.store_id AND p.status='closed'
       AND m.inventory_record_date BETWEEN p.period_start AND p.period_end
     WHERE l.document_version_id=p_version)
 THEN RAISE EXCEPTION 'Closed inventory period requires correction review'; END IF;
 IF NOT d.header_consistency_confirmed THEN RAISE EXCEPTION 'Repeated headers not confirmed consistent'; END IF;
 SELECT count(*),sum(extended_amount_source) INTO n,source_sum
 FROM purchasing.document_lines WHERE document_version_id=p_version;
 IF n<>d.expected_line_count OR EXISTS (
   SELECT 1 FROM purchasing.document_lines WHERE document_version_id=p_version AND extended_amount_source IS NULL)
 THEN RAISE EXCEPTION 'Incomplete source document'; END IF;
 SELECT * INTO r FROM purchasing.reconciliation_checks
 WHERE document_version_id=p_version ORDER BY revision DESC LIMIT 1;
 IF NOT FOUND OR r.status<>'balanced' OR r.line_total<>source_sum
 THEN RAISE EXCEPTION 'Missing, held or stale reconciliation'; END IF;
 source_total:=coalesce(d.total_source,d.net_after_adjustment_source);
 IF source_total IS NULL OR source_total<>r.stated_document_total
 THEN RAISE EXCEPTION 'Source total not reconciled'; END IF;
 IF d.subtotal_source IS NOT NULL AND d.subtotal_source<>source_sum
 THEN RAISE EXCEPTION 'Source subtotal does not match line amounts'; END IF;
 IF d.total_source IS NOT NULL THEN
  IF d.fees_source IS NULL OR d.tax_source IS NULL OR d.discount_source IS NULL
  THEN RAISE EXCEPTION 'Missing source total components'; END IF;
  IF d.discount_source<>0 THEN RAISE EXCEPTION 'Discount allocation policy requires review'; END IF;
  IF r.expected_document_total<>source_sum+d.fees_source+d.tax_source-d.discount_source
  THEN RAISE EXCEPTION 'Reconciliation does not match retained invoice components'; END IF;
 ELSE
  IF d.delivery_adjustment_source IS NULL OR d.delivery_adjustment_source<>0
   OR d.net_before_adjustment_source IS NULL OR d.net_before_adjustment_source<>d.net_after_adjustment_source
  THEN RAISE EXCEPTION 'Vendor adjustment interpretation requires review'; END IF;
  -- Charges on no line (delivery charge, sales tax on supplies) are a separate store cost:
  -- Jeff 2026-12-23. Same limits as purchase_parser.unlisted_store_cost.
  store_cost:=coalesce((r.component_explanation->>'unlistedStoreCost')::numeric,0);
  IF store_cost<>0 AND (r.component_explanation->>'storeCostPolicy' IS DISTINCT FROM 'unlisted-charges-separate-store-cost-v1'
     OR store_cost<0 OR source_sum<=0 OR store_cost>50 OR store_cost>source_sum*0.10)
  THEN RAISE EXCEPTION 'Unlisted charges are outside the separate store cost policy'; END IF;
  IF r.expected_document_total<>source_sum+store_cost
  THEN RAISE EXCEPTION 'Unexplained source total difference'; END IF;
 END IF;
 IF d.document_number IS NULL OR btrim(d.document_number)<>i.document_number
  OR d.document_type_raw IS NULL OR
   (CASE WHEN lower(btrim(d.document_type_raw)) IN ('credit memo','creditmemo','credit_memo')
     THEN 'credit' WHEN lower(btrim(d.document_type_raw))='fwc_inv' THEN 'invoice'
     ELSE lower(btrim(d.document_type_raw)) END)<>i.document_type
 THEN RAISE EXCEPTION 'Document identity differs from source header'; END IF;
 SELECT count(*) INTO mapped FROM purchasing.document_lines l
 JOIN LATERAL (SELECT * FROM purchasing.mapping_decisions
  WHERE line_id=l.id ORDER BY revision DESC LIMIT 1) m ON true
 WHERE l.document_version_id=p_version AND m.store_id=i.store_id;
 IF mapped<>n THEN RAISE EXCEPTION 'Every source line needs a verified disposition'; END IF;
 IF EXISTS (
  SELECT 1 FROM purchasing.document_lines l
  JOIN LATERAL (SELECT * FROM purchasing.mapping_decisions WHERE line_id=l.id ORDER BY revision DESC LIMIT 1) m ON true
  WHERE l.document_version_id=p_version AND m.classification='food'
   AND m.inventory_cost_amount<>l.extended_amount_source
 ) THEN RAISE EXCEPTION 'Food costs must use source line amounts; taxes and fees stay separate'; END IF;
 IF EXISTS (
  SELECT 1 FROM purchasing.document_lines l
  JOIN LATERAL (SELECT * FROM purchasing.mapping_decisions WHERE line_id=l.id ORDER BY revision DESC LIMIT 1) m ON true
  WHERE l.document_version_id=p_version AND m.movement_kind='price_credit'
  AND NOT EXISTS (
   SELECT 1 FROM purchasing.current_purchase_facts original
   JOIN purchasing.mapping_decisions om ON om.id=original.mapping_id
   WHERE original.line_id=m.credit_original_line_id AND original.store_id=m.store_id
    AND original.item_code=m.item_code AND original.base_unit=m.base_unit AND original.vendor_id=i.vendor_id
    AND om.movement_kind='receipt'
  )
 ) THEN RAISE EXCEPTION 'Price credit requires a matching posted original receipt'; END IF;

 RETURN r.id;
END $$;

CREATE OR REPLACE FUNCTION purchasing.post_document(p_version uuid,p_key text,p_actor text,p_fingerprint bytea) RETURNS uuid
LANGUAGE plpgsql AS $$
DECLARE d purchasing.document_versions; i purchasing.document_identities;
 r purchasing.reconciliation_checks; prior purchasing.posting_batches;
 b uuid; n integer; mapped integer; source_sum numeric; source_total numeric; store_cost numeric;
BEGIN
 SELECT * INTO STRICT i FROM purchasing.document_identities WHERE id=(SELECT document_id FROM purchasing.document_versions WHERE id=p_version) FOR UPDATE;
 SELECT * INTO STRICT d FROM purchasing.document_versions WHERE id=p_version FOR UPDATE;
 IF cardinality(d.projection_errors)>0 OR d.confirmed_currency<>'USD'
 THEN RAISE EXCEPTION 'Source projection and USD currency must be confirmed'; END IF;
 SELECT * INTO prior FROM purchasing.posting_batches WHERE document_id=i.id;
 IF FOUND THEN
   IF prior.document_version_id=p_version AND prior.idempotency_key=p_key
    AND prior.request_fingerprint=p_fingerprint THEN RETURN prior.id; END IF;
   RAISE EXCEPTION 'Document already posted; use linked correction workflow';
 END IF;
 IF d.revision<>(SELECT max(revision) FROM purchasing.document_versions WHERE document_id=i.id)
 THEN RAISE EXCEPTION 'Review the latest source version before posting'; END IF;
 -- Serialize with the guarded legacy invoice writer, including older app builds.
 PERFORM pg_advisory_xact_lock(hashtext('purchase-invoice'),
     hashtext(concat_ws('|',i.store_id,i.vendor_id,i.document_number)));
 IF EXISTS (SELECT 1 FROM public.invoices WHERE store_id=i.store_id AND vendor_id=i.vendor_id
     AND btrim(invoice_number)=i.document_number)
 THEN RAISE EXCEPTION 'Legacy invoice already exists; reconcile before posting'; END IF;
 IF EXISTS (SELECT 1 FROM purchasing.document_identities other
     JOIN purchasing.posting_batches posted ON posted.document_id=other.id
     WHERE other.store_id=i.store_id AND other.vendor_id=i.vendor_id AND other.document_type=i.document_type
       AND other.document_number=i.document_number AND other.id<>i.id)
 THEN RAISE EXCEPTION 'Invoice number already posted under a different identity namespace'; END IF;
 INSERT INTO public.store_state(store_id) VALUES(i.store_id) ON CONFLICT(store_id) DO NOTHING;
 PERFORM 1 FROM public.store_state WHERE store_id=i.store_id FOR UPDATE;
 IF EXISTS (SELECT 1 FROM purchasing.document_lines l
     JOIN LATERAL (SELECT * FROM purchasing.mapping_decisions WHERE line_id=l.id ORDER BY revision DESC LIMIT 1) m ON true
     JOIN public.reporting_periods p ON p.store_id=i.store_id AND p.status='closed'
       AND m.inventory_record_date BETWEEN p.period_start AND p.period_end
     WHERE l.document_version_id=p_version)
 THEN RAISE EXCEPTION 'Closed inventory period requires correction review'; END IF;
 IF NOT d.header_consistency_confirmed THEN RAISE EXCEPTION 'Repeated headers not confirmed consistent'; END IF;
 SELECT count(*),sum(extended_amount_source) INTO n,source_sum
 FROM purchasing.document_lines WHERE document_version_id=p_version;
 IF n<>d.expected_line_count OR EXISTS (
   SELECT 1 FROM purchasing.document_lines WHERE document_version_id=p_version AND extended_amount_source IS NULL)
 THEN RAISE EXCEPTION 'Incomplete source document'; END IF;
 SELECT * INTO r FROM purchasing.reconciliation_checks
 WHERE document_version_id=p_version ORDER BY revision DESC LIMIT 1;
 IF NOT FOUND OR r.status<>'balanced' OR r.line_total<>source_sum
 THEN RAISE EXCEPTION 'Missing, held or stale reconciliation'; END IF;
 source_total:=coalesce(d.total_source,d.net_after_adjustment_source);
 IF source_total IS NULL OR source_total<>r.stated_document_total
 THEN RAISE EXCEPTION 'Source total not reconciled'; END IF;
 IF d.subtotal_source IS NOT NULL AND d.subtotal_source<>source_sum
 THEN RAISE EXCEPTION 'Source subtotal does not match line amounts'; END IF;
 IF d.total_source IS NOT NULL THEN
  IF d.fees_source IS NULL OR d.tax_source IS NULL OR d.discount_source IS NULL
  THEN RAISE EXCEPTION 'Missing source total components'; END IF;
  IF d.discount_source<>0 THEN RAISE EXCEPTION 'Discount allocation policy requires review'; END IF;
  IF r.expected_document_total<>source_sum+d.fees_source+d.tax_source-d.discount_source
  THEN RAISE EXCEPTION 'Reconciliation does not match retained invoice components'; END IF;
 ELSE
  IF d.delivery_adjustment_source IS NULL OR d.delivery_adjustment_source<>0
   OR d.net_before_adjustment_source IS NULL OR d.net_before_adjustment_source<>d.net_after_adjustment_source
  THEN RAISE EXCEPTION 'Vendor adjustment interpretation requires review'; END IF;
  -- Charges on no line (delivery charge, sales tax on supplies) are a separate store cost:
  -- Jeff 2026-12-23. Same limits as purchase_parser.unlisted_store_cost.
  store_cost:=coalesce((r.component_explanation->>'unlistedStoreCost')::numeric,0);
  IF store_cost<>0 AND (r.component_explanation->>'storeCostPolicy' IS DISTINCT FROM 'unlisted-charges-separate-store-cost-v1'
     OR store_cost<0 OR source_sum<=0 OR store_cost>50 OR store_cost>source_sum*0.10)
  THEN RAISE EXCEPTION 'Unlisted charges are outside the separate store cost policy'; END IF;
  IF r.expected_document_total<>source_sum+store_cost
  THEN RAISE EXCEPTION 'Unexplained source total difference'; END IF;
 END IF;
 IF d.document_number IS NULL OR btrim(d.document_number)<>i.document_number
  OR d.document_type_raw IS NULL OR
   (CASE WHEN lower(btrim(d.document_type_raw)) IN ('credit memo','creditmemo','credit_memo')
     THEN 'credit' WHEN lower(btrim(d.document_type_raw))='fwc_inv' THEN 'invoice'
     ELSE lower(btrim(d.document_type_raw)) END)<>i.document_type
 THEN RAISE EXCEPTION 'Document identity differs from source header'; END IF;
 SELECT count(*) INTO mapped FROM purchasing.document_lines l
 JOIN LATERAL (SELECT * FROM purchasing.mapping_decisions
  WHERE line_id=l.id ORDER BY revision DESC LIMIT 1) m ON true
 WHERE l.document_version_id=p_version AND m.store_id=i.store_id;
 IF mapped<>n THEN RAISE EXCEPTION 'Every source line needs a verified disposition'; END IF;
 IF EXISTS (
  SELECT 1 FROM purchasing.document_lines l
  JOIN LATERAL (SELECT * FROM purchasing.mapping_decisions WHERE line_id=l.id ORDER BY revision DESC LIMIT 1) m ON true
  WHERE l.document_version_id=p_version AND m.classification='food'
   AND m.inventory_cost_amount<>l.extended_amount_source
 ) THEN RAISE EXCEPTION 'Food costs must use source line amounts; taxes and fees stay separate'; END IF;
 IF EXISTS (
  SELECT 1 FROM purchasing.document_lines l
  JOIN LATERAL (SELECT * FROM purchasing.mapping_decisions WHERE line_id=l.id ORDER BY revision DESC LIMIT 1) m ON true
  WHERE l.document_version_id=p_version AND m.movement_kind='price_credit'
  AND NOT EXISTS (
   SELECT 1 FROM purchasing.current_purchase_facts original
   JOIN purchasing.mapping_decisions om ON om.id=original.mapping_id
   WHERE original.line_id=m.credit_original_line_id AND original.store_id=m.store_id
    AND original.item_code=m.item_code AND original.base_unit=m.base_unit AND original.vendor_id=i.vendor_id
    AND om.movement_kind='receipt'
  )
 ) THEN RAISE EXCEPTION 'Price credit requires a matching posted original receipt'; END IF;
 INSERT INTO purchasing.posting_batches(document_id,document_version_id,reconciliation_id,idempotency_key,posted_by,request_fingerprint)
 VALUES(i.id,p_version,r.id,p_key,p_actor,p_fingerprint) RETURNING id INTO b;
 INSERT INTO purchasing.posting_lines(batch_id,document_version_id,line_id,mapping_id)
 SELECT b,p_version,l.id,m.id FROM purchasing.document_lines l
 JOIN LATERAL (SELECT id FROM purchasing.mapping_decisions WHERE line_id=l.id ORDER BY revision DESC LIMIT 1) m ON true
 WHERE l.document_version_id=p_version;
 RETURN b;
END $$;

DO $$
DECLARE c record;
BEGIN
 FOR c IN SELECT fn, split_part(setting,'=',1) AS name, substr(setting,strpos(setting,'=')+1) AS value
          FROM pickup_invoice_function_settings LOOP
  EXECUTE format('ALTER FUNCTION %s SET %I TO %s', c.fn, c.name, c.value);
 END LOOP;
END $$;

COMMIT;
