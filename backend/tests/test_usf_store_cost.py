"""Synthetic-only proof that US Foods charges on no invoice line post as a separate store cost.

Jeff 2026-12-23: a US Foods total above its lines (delivery charge, tax on supplies) is a
separate store cost. Item cost still comes from the lines alone, and the database refuses
any reconciliation that does not carry the policy and its limits.
"""
import os
import unittest
from decimal import Decimal
from unittest.mock import patch

import purchase_api
import test_actual_inventory as counts
import test_posted_invoice_corrections as corrections

MIGRATION = counts.native.ROOT/'migrations/20261224_usf_unlisted_store_cost.sql'


@unittest.skipUnless(os.getenv('NATIVE_PURCHASE_TEST_DSN'), 'Disposable PG DSN required')
class UsfStoreCostTests(unittest.IsolatedAsyncioTestCase):
    asyncTearDown = counts.ActualInventoryTests.asyncTearDown
    capture = counts.ActualInventoryTests.capture
    body = counts.ActualInventoryTests.body
    post = counts.ActualInventoryTests.post
    plan = corrections.PostedInvoiceCorrectionTests.plan
    correct = corrections.PostedInvoiceCorrectionTests.correct

    async def asyncSetUp(self):
        await corrections.PostedInvoiceCorrectionTests.asyncSetUp(self)
        async with self.pool.acquire() as conn:
            await conn.execute(MIGRATION.read_text(encoding='utf-8'))

    async def usf(self, total, amounts=('40.00',)):
        file, *_ = await self.capture('US Foods', amounts=amounts, overrides={
            'net_after_adjustment_source': total, 'net_before_adjustment_source': total})
        return file['documents'][0]

    async def row_counts(self):
        async with self.pool.acquire() as conn:
            return {t: await conn.fetchval(f'SELECT count(*) FROM purchasing.{t}')
                    for t in ('posting_batches', 'posting_lines', 'reconciliation_checks', 'mapping_decisions')}

    async def test_charge_not_on_lines_posts_as_separate_store_cost(self):
        doc = await self.usf('42.00')
        self.assertEqual(doc['status'], 'awaiting_review')
        r = await self.post(doc); self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual(Decimal(r.json()['document']['totals']['storeCost']), Decimal('2.00'))
        async with self.pool.acquire() as conn:
            check = await conn.fetchrow('SELECT * FROM purchasing.reconciliation_checks ORDER BY revision DESC LIMIT 1')
            self.assertEqual((check['line_total'], check['expected_document_total'], check['stated_document_total']),
                             (Decimal('40.00'), Decimal('42.00'), Decimal('42.00')))
            explanation = check['component_explanation']
            self.assertEqual(explanation['unlistedStoreCost'], '2.00')
            self.assertEqual(explanation['storeCostPolicy'], 'unlisted-charges-separate-store-cost-v1')
            # Item cost stays the line amount; the store cost is not spread onto the item.
            facts = await conn.fetch('SELECT vendor_line_amount FROM purchasing.actual_purchase_facts')
            self.assertEqual([f['vendor_line_amount'] for f in facts], [Decimal('40.00')])

    async def test_database_refuses_a_gap_without_the_store_cost_policy(self):
        for explanation in ({}, {'unlistedStoreCost': '2.00', 'storeCostPolicy': 'another-policy'},
                            {'unlistedStoreCost': '1.00', 'storeCostPolicy': 'unlisted-charges-separate-store-cost-v1'}):
            doc = await self.usf('42.00')
            with patch.object(purchase_api, 'store_cost_explanation', lambda totals, e=explanation: e):
                r = await self.post(doc)
            self.assertEqual(r.status_code, 409, r.text)
            self.assertEqual(await self.row_counts(), {'posting_batches': 0, 'posting_lines': 0,
                                                   'reconciliation_checks': 0, 'mapping_decisions': 0})

    async def test_large_gaps_totals_below_lines_and_credits_stay_held(self):
        # Over $50, over 10% of the lines, below the lines, and a credit.
        for total, amounts in (('650.01', ('600.00',)), ('45.00', ('40.00',)), ('38.00', ('40.00',)), ('-3.00', ('-5.00',))):
            doc = await self.usf(total, amounts)
            self.assertEqual(doc['status'], 'held', total)
            self.assertEqual((await self.post(doc)).status_code, 409, total)
        self.assertEqual((await self.row_counts())['posting_batches'], 0)

    async def test_correction_of_a_store_cost_invoice_keeps_the_store_cost(self):
        doc = await self.usf('42.00')
        self.assertEqual((await self.post(doc)).status_code, 200)
        plan = await self.plan(doc, received_quantity='3'); self.assertEqual(plan.status_code, 200, plan.text)
        r = await self.correct(doc, plan.json()); self.assertEqual(r.status_code, 200, r.text)
        async with self.pool.acquire() as conn:
            latest = await conn.fetchval('SELECT component_explanation FROM purchasing.reconciliation_checks ORDER BY revision DESC LIMIT 1')
            self.assertEqual(latest['unlistedStoreCost'], '2.00')
