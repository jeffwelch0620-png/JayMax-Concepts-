"""Synthetic-only proof that a US Foods will-call (pickup) invoice posts and can be corrected.

US Foods marks these FWC_INV. The reader takes them as invoices; until
20261225_usf_pickup_invoice_posting.sql the database's own check refused them.
"""
import os
import unittest
from decimal import Decimal

import test_actual_inventory as counts
import test_usf_store_cost as store_cost

MIGRATION = counts.native.ROOT/'migrations/20261225_usf_pickup_invoice_posting.sql'


@unittest.skipUnless(os.getenv('NATIVE_PURCHASE_TEST_DSN'), 'Disposable PG DSN required')
class UsfPickupInvoiceTests(unittest.IsolatedAsyncioTestCase):
    asyncSetUp = store_cost.UsfStoreCostTests.asyncSetUp
    asyncTearDown = store_cost.UsfStoreCostTests.asyncTearDown
    capture = store_cost.UsfStoreCostTests.capture
    body = store_cost.UsfStoreCostTests.body
    post = store_cost.UsfStoreCostTests.post
    plan = store_cost.UsfStoreCostTests.plan
    correct = store_cost.UsfStoreCostTests.correct
    row_counts = store_cost.UsfStoreCostTests.row_counts

    async def apply(self):
        async with self.pool.acquire() as conn: await conn.execute(MIGRATION.read_text(encoding='utf-8'))

    async def pickup(self, total='40.00', kind='FWC_INV', **sample):
        file, *_ = await self.capture('US Foods', **sample, overrides={
            'document_type_raw': kind, 'net_after_adjustment_source': total, 'net_before_adjustment_source': total})
        return file['documents'][0]

    async def test_pickup_invoice_is_refused_before_and_posts_after(self):
        doc = await self.pickup()
        self.assertEqual(doc['status'], 'awaiting_review')
        refused = await self.post(doc)
        self.assertEqual(refused.status_code, 409, refused.text)
        self.assertEqual((await self.row_counts())['posting_batches'], 0)
        await self.apply()
        r = await self.post(doc); self.assertEqual(r.status_code, 200, r.text)
        async with self.pool.acquire() as conn:
            self.assertEqual(await conn.fetchval('SELECT vendor_line_amount FROM purchasing.actual_purchase_facts'), Decimal('40.00'))

    async def test_pickup_invoice_keeps_the_store_cost_and_can_be_corrected(self):
        await self.apply()
        doc = await self.pickup('42.00')     # tax on supplies, on no line
        r = await self.post(doc); self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual(Decimal(r.json()['document']['totals']['storeCost']), Decimal('2.00'))
        plan = await self.plan(doc, received_quantity='3'); self.assertEqual(plan.status_code, 200, plan.text)
        fixed = await self.correct(doc, plan.json()); self.assertEqual(fixed.status_code, 200, fixed.text)

    async def test_every_other_type_reads_as_before(self):
        async with self.pool.acquire() as conn:
            for fn in ('validate_review(uuid)', 'post_document(uuid,text,text,bytea)'):
                await conn.execute(f"ALTER FUNCTION purchasing.{fn} SET search_path TO pg_catalog, public")
        await self.apply()
        doc = await self.pickup(kind='Invoice')
        self.assertEqual((await self.post(doc)).status_code, 200)
        async with self.pool.acquire() as conn:
            rows = await conn.fetch("SELECT prosrc, proconfig FROM pg_proc WHERE oid IN ('purchasing.validate_review(uuid)'::regprocedure, 'purchasing.post_document(uuid,text,text,bytea)'::regprocedure)")
        for row in rows:     # the pinned setting is kept, and no other type was let in
            self.assertEqual(row['proconfig'], ['search_path=pg_catalog, public'])
            self.assertEqual(row['prosrc'].count("='fwc_inv' THEN 'invoice'"), 1)


if __name__ == '__main__': unittest.main()
