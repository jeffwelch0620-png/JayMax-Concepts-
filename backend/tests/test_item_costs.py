"""Item cost as dollars paid over units bought, from invented invoices on the record (Jeff 2026-12-21)."""
import os
import unittest
from datetime import date, datetime, timezone
from decimal import Decimal as D
from unittest.mock import patch
from uuid import uuid4

import httpx
from fastapi import FastAPI, HTTPException

import item_costs as costs
import positions

ON = {'PURCHASE_IMPORT_ENABLED': 'true', 'USE_PG': 'true'}
NOW = datetime(2026, 10, 20, 14, tzinfo=timezone.utc)


def authorize(request, store, write, require=None):
    position = request.headers.get('x-position', 'OWN')
    if position not in positions.PERMISSIONS[require]: raise HTTPException(403, positions.DENIED[require])
    return 'usr_' + position


class CostModelTests(unittest.IsolatedAsyncioTestCase):
    def test_dollars_over_units_and_no_cost_is_never_zero(self):
        self.assertEqual(costs.average(D(40), D('100.00')), (D('2.5'), None))
        self.assertEqual(costs.average(D(40), D('0')), (None, costs.NO_CHARGE))
        self.assertEqual(costs.average(D(0), D('0'), True), (None, costs.RETURNED))
        self.assertEqual(costs.average(D(0), D('0')), (None, costs.NOT_BOUGHT), 'a line shorted to nothing was not bought, and nothing went back')
        self.assertEqual(costs.average(D(0), D('30')), (None, costs.NONE_CAME))
        self.assertEqual(costs.average(D(-5), D('-12')), (None, costs.RETURNED))
        self.assertIsNone(costs.shown(None))
        self.assertEqual(str(costs.shown(costs.divide(D(10), D(3)))), '3.333333')

    def test_dates_default_to_thirteen_weeks_and_are_checked(self):
        self.assertEqual(costs.dates(None, None, date(2026, 12, 25)), (date(2026, 9, 26), date(2026, 12, 25)))
        self.assertEqual(costs.dates(date(2026, 1, 1), None, date(2026, 12, 25))[0], date(2026, 1, 1))
        for bad in ((date(2026, 12, 26), date(2026, 12, 25)), (date(2025, 1, 1), date(2026, 12, 25))):
            with self.assertRaises(HTTPException) as held: costs.dates(*bad, date(2026, 12, 25))
            self.assertEqual(held.exception.status_code, 422)

    async def test_the_route_is_off_with_purchases_and_for_the_general_manager_and_above(self):
        app = FastAPI(); app.include_router(costs.create_router(lambda: None, lambda s: None, authorize, clock=lambda: NOW))
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://test') as client:
            with patch.dict(os.environ, ON | {'PURCHASE_IMPORT_ENABLED': 'false'}):
                self.assertEqual((await client.get('/api/pg/item-costs/berts')).status_code, 503)
            with patch.dict(os.environ, ON):
                self.assertEqual((await client.get('/api/pg/item-costs/berts', headers={'x-position': 'KM'})).status_code, 403)
                self.assertEqual((await client.get('/api/pg/item-costs/berts?start=2026-10-02&end=2026-10-01')).status_code, 422)


import test_native_purchases as native

CORRECTIONS = 'migrations/20261004_posted_invoice_corrections.sql'


@unittest.skipUnless(os.getenv('NATIVE_PURCHASE_TEST_DSN'), 'Disposable PostgreSQL required')
class CostDatabaseTests(native.PurchaseIntegrationTests):
    # Reuse the invoice fixture without re-running its own tests here.
    for _name in [n for n in dir(native.PurchaseIntegrationTests) if n.startswith('test_')]:
        locals()[_name] = None
    del _name

    async def asyncSetUp(self):
        await super().asyncSetUp()
        if self._testMethodName != 'test_before_corrections_are_set_up_it_says_so':
            async with self.pool.acquire() as c: await c.execute((native.ROOT / CORRECTIONS).read_text(encoding='utf-8'))
        app = FastAPI(); app.include_router(costs.create_router(lambda: self.pool, lambda s: None, authorize, clock=lambda: NOW))
        self.reader = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://test')
        self.addAsyncCleanup(self.reader.aclose)

    async def buy(self, amount, cases='1', per_case='20', day='2026-10-04', vendor='PFG', sku='0001', kind=None, **line):
        """One invented invoice with one line, on the record. Returns the line."""
        overrides = {'vendor_sku_snapshot': sku, 'description_snapshot': f'Synthetic {sku}', **({'document_type_raw': kind} if kind else {})}
        file, *_ = await self.capture(vendor, amounts=(amount,), overrides=overrides)
        doc = file['documents'][0]
        body = self.body(doc, **{'received_quantity': cases, 'base_units_per_received_unit': per_case, **line})
        if not kind: body['received_date'] = day
        posted = await self.post(doc, body)
        self.assertEqual(posted.status_code, 200, posted.text)
        return doc['lines'][0]

    async def read(self, store='berts', **params):
        got = await self.reader.get(f'/api/pg/item-costs/{store}', params=params)
        self.assertEqual(got.status_code, 200, got.text)
        return got.json()

    async def item(self, code='test_food', **params): return next(i for i in (await self.read(**params))['items'] if i['code'] == code)

    async def test_the_average_is_weighted_by_units_across_products_and_pack_sizes(self):
        # 100 lb at $2.00 in 20 lb cases, 10 lb at $5.00 in one 10 lb case: $250 / 110 lb, not ($2 + $5) / 2.
        await self.buy('200.00', cases='5', per_case='20', sku='BIG-1')
        await self.buy('50.00', cases='1', per_case='10', sku='SMALL-2', vendor='US Foods', day='2026-10-06')
        food = await self.item()
        self.assertEqual((food['cost'], food['why'], food['unit'], D(food['quantity']), D(food['amount'])), ('2.272727', None, 'lb', D(110), D(250)))
        self.assertEqual([(p['sku'], D(p['cost']), p['receipts']) for p in food['products']], [('BIG-1', D(2), 1), ('SMALL-2', D(5), 1)])
        self.assertEqual((food['last']['day'], D(food['last']['cost'])), ('2026-10-06', D(5)), 'the last price paid is beside it, never in place of it')
        # The other item nobody bought has no cost, and says why.
        other = await self.item('other_food')
        self.assertEqual((other['cost'], other['why'], other['products']), (None, costs.NO_UNIT, []))
        self.assertEqual((await self.read('rudds'))['items'], [], "another store's invoices are its own")

    async def test_only_what_arrived_in_the_dates_counts(self):
        await self.buy('100.00', per_case='20', day='2026-09-01')
        await self.buy('40.00', per_case='20', day='2026-10-10')
        self.assertEqual(D((await self.item())['cost']), D('3.5'))
        self.assertEqual(D((await self.item(start='2026-10-01', end='2026-10-20'))['cost']), D(2))
        gone = await self.item(start='2026-10-11', end='2026-10-20')
        self.assertEqual((gone['cost'], gone['why'], gone['last']['day'], D(gone['last']['cost'])), (None, costs.NOT_BOUGHT, '2026-10-10', D(2)))

    async def test_a_credit_and_a_return_belong_to_the_goods_they_are_for(self):
        first = await self.buy('100.00', cases='2', per_case='20', day='2026-09-28')           # 40 lb, $100
        await self.buy('-20.00', kind='Credit Memo', movement_kind='price_credit', received_quantity=None,
                       base_units_per_received_unit=None, original_line_id=first['id'], movement_date='2026-10-08')
        # $80 / 40 lb for September's goods, though the credit came in October, and nothing for October.
        self.assertEqual(D((await self.item(start='2026-09-01', end='2026-09-30'))['cost']), D(2))
        self.assertEqual((await self.item(start='2026-10-01', end='2026-10-20'))['why'], costs.NOT_BOUGHT)
        # A return with no known receipt counts on its own day: 1 case back for $30 against a new 2 cases for $120.
        await self.buy('120.00', cases='2', per_case='20', day='2026-10-10')
        await self.buy('-30.00', cases='-1', per_case='20', kind='Credit', movement_kind='physical_return', movement_date='2026-10-12')
        october = await self.item(start='2026-10-01', end='2026-10-20')
        self.assertEqual((D(october['quantity']), D(october['amount']), D(october['cost'])), (D(20), D(90), D('4.5')))

    async def test_supplies_fees_and_invoices_not_on_the_record_are_left_out(self):
        await self.buy('40.00')
        nonfood = dict(classification='nonfood', movement_kind='no_inventory', received_quantity=None, base_units_per_received_unit=None, item_code=None, base_unit=None)
        file, *_ = await self.capture(amounts=('500.00',)); doc = file['documents'][0]
        self.assertEqual((await self.post(doc, self.body(doc, **nonfood))).status_code, 200)
        await self.capture(amounts=('900.00',))
        await self.capture(amounts=('901.00',), overrides={'invoice_date': None})
        read = await self.read()
        self.assertEqual(D(next(i for i in read['items'] if i['code'] == 'test_food')['cost']), D(2))
        self.assertEqual(read['waiting_invoices'], 2, 'an invoice nobody posted is said, not counted, also with no date on it')

    async def test_a_case_that_never_came_and_an_item_of_another_kind_are_said_right(self):
        await self.buy('30.00', cases='0', per_case='10', sku='SHORT-1')
        short = await self.item()
        self.assertEqual((short['cost'], short['why'], short['last']), (None, costs.NONE_CAME, None))
        # The replacement came free: $30 for 10 lb in all, and no single delivery to call the last price.
        await self.buy('0.00', cases='1', per_case='10', sku='SHORT-1', day='2026-10-06')
        made_good = await self.item()
        self.assertEqual((D(made_good['cost']), made_good['last']), (D(3), None))
        # An item somebody files under another type after it was bought still shows.
        async with self.pool.acquire() as c: await c.execute("UPDATE public.items SET item_type='other' WHERE code='test_food'")
        self.assertEqual(D((await self.item())['cost']), D(3))

    async def test_reading_writes_nothing(self):
        await self.buy('40.00')
        async with self.pool.acquire() as c, c.transaction(readonly=True):
            self.assertIn('test_food', await costs.costs(c, 'berts', date(2026, 10, 1), date(2026, 10, 20)))

    async def test_before_corrections_are_set_up_it_says_so(self):
        self.assertEqual(await self.read(), {'available': False, 'store_id': 'berts'})
