"""Weekly food cost (Jeff 2026-12-25): what counts as food, which weeks get a percent, and who may see it.
Every invoice, price and sale here is invented."""
import asyncio
import os
import unittest
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal as D
from unittest.mock import patch
from uuid import uuid4

import httpx
from fastapi import FastAPI, HTTPException

import analytics
import food_cost
import positions
import toast_sales

MON = date(2026, 11, 2)          # a Monday
EMPTY = {'sales_days': [], 'no_sales': False, 'deliveries': [], 'unread': [], 'short': [], 'twice': []}
TODAY = date(2026, 11, 25)       # a Wednesday, three full weeks later
WEEK = timedelta(days=7)
ON = {'ANALYTICS_ENABLED': 'true', 'PURCHASE_IMPORT_ENABLED': 'true', 'USE_PG': 'true'}


def line(amount, name='CHEESE, SAMPLE', category=None, decided=None):
    return {'description': name, 'category': category, 'amount': None if amount is None else D(amount), 'decided': decided}


def invoice(day, *lines, vendor='us_foods', kind='invoice', number=None, posted=False, twice=False, pickup=False, ship_to='SAMPLE GRILL', gap='0', **header):
    lines = [x if isinstance(x, dict) else line(x) for x in lines]
    total = sum((x['amount'] or D(0) for x in lines), D(0)) + D(gap)
    usf = {'net_after_adjustment_source': total, 'net_before_adjustment_source': total, 'delivery_adjustment_source': D(0), 'total_source': None,
           'subtotal_source': None, 'fees_source': None, 'tax_source': None, 'discount_source': None}
    return {'vendor_id': vendor, 'vendor_name': {'us_foods': 'US Foods', 'pfg': 'PFG'}.get(vendor, vendor), 'document_type': kind, 'number': number or str(uuid4()),
            'invoice_date': day, 'posted': posted, 'twice': twice, 'pickup': pickup, 'customer_name': 'SAMPLE GRILL', 'ship_to': ship_to, 'header': {**usf, **header}, 'lines': lines}


def full(monday, food='100'):
    """A week with both suppliers' two deliveries in, the food split evenly over them."""
    part = str(D(food) / 4)
    return [invoice(monday + timedelta(days=d), part, vendor=v) for v in ('us_foods', 'pfg') for d in (0, 3)]


def sold(monday, each='100', days=7, status='complete'):
    return [{'business_date': monday + timedelta(days=i), 'net_sales': D(each), 'status': status} for i in range(days)]


class KindTests(unittest.TestCase):
    def test_a_us_foods_line_is_sorted_by_the_first_word_of_its_name(self):
        for name in ('CHEESE, SAMPLE SHRD', 'PANCAKE MIX, SAMPLE', 'STRAWBERRY, SLCD', 'CUPCAKE, CHOC', 'SYRUP, PNCK MAPL', 'CREAMER, HALF & HALF', 'JUICE, LMN 100%', 'BAKING SODA, BOX',
                     'SODA, BAKING', 'SHORTENING, FRYG SAMPLE', 'WATER CHESTNUT, SLCD', ''):
            self.assertEqual(food_cost.sort_line('us_foods', None, name, None), 'food', name)
        for name in ('SYRUP, FONTN COLA', 'SYRUP, VNL ITLNSTYL PLST BTL', 'COFFEE, GRND', 'TEA BAG, ICED', 'WATER, PRFID', 'JUICE, APPL 100%'):
            self.assertEqual(food_cost.sort_line('us_foods', None, name, None), 'drinks', name)
        for name in ('BAG, T-SHIRT', 'BOX, PIZA 12"', 'NAPKIN, DNNR WHT', 'PAN, ENTR 9" FOIL', 'GUEST CHECK, 1 PART', 'KIT, CTLY', 'STRAW, JMB', 'DEGREASER, AP', 'SOAP, HAND'):
            self.assertEqual(food_cost.sort_line('us_foods', None, name, None), 'supplies', name)

    def test_a_pfg_line_goes_by_the_category_pfg_prints(self):
        for category, kind in (('DAIRY PROD & SUBS', 'food'), ('BEVERAGE', 'drinks'), ('DISPOSABLES', 'supplies'), ('CHEMICALS & CLEANING', 'supplies'), ('EQUIPMENT & SUPPLY', 'supplies')):
            self.assertEqual(food_cost.sort_line('pfg', category, 'SAMPLE', None), kind)
        self.assertEqual(food_cost.sort_line('pfg', 'GROCERY DRY', 'JUICE LEMON PACKET', None), 'food', 'the category wins over the name')
        self.assertEqual(food_cost.sort_line('pfg', None, 'LINER PIZZA', None), 'supplies', 'no category: the name decides')

    def test_what_a_person_decided_wins_and_a_drink_is_never_food(self):
        self.assertEqual(food_cost.sort_line('us_foods', None, 'CHEESE, SAMPLE', 'nonfood'), 'supplies')
        self.assertEqual(food_cost.sort_line('us_foods', None, 'BAG, SPINACH', 'food'), 'food')
        for decided in ('fee', 'tax'): self.assertEqual(food_cost.sort_line('pfg', 'DISPOSABLES', 'FUEL', decided), 'fees')
        # The Invoices page only knows food and not food. Fountain syrup is a drink cost either way (Jeff 2026-12-17).
        # Another supplier's names, typed in by hand, don't follow US Foods' pattern: food until a person says otherwise.
        for name in ('Bag of onions', 'Box tomatoes', 'Tray of eggs'): self.assertEqual(food_cost.sort_line('sample_farm', None, name, None), 'food')
        for decided in ('food', 'nonfood'): self.assertEqual(food_cost.sort_line('us_foods', None, 'SYRUP, FONTN COLA', decided), 'drinks')


class WeekTests(unittest.TestCase):
    def weeks(self, invoices, days, moves=(), today=TODAY, start=MON):
        return food_cost.build_weeks(invoices, days, list(moves), start, today)

    def test_a_finished_week_is_food_bought_over_sales(self):
        paper, cola = line('30', 'NAPKIN, SAMPLE'), line('10', 'SYRUP, FONTN COLA')
        w = self.weeks([*full(MON, '200'), invoice(MON, paper, cola)], sold(MON))[0]
        self.assertEqual((w['state'], w['week_start'], w['week_end'], w['sales']), ('complete', MON, date(2026, 11, 8), D('700')))
        self.assertEqual((w['food'], w['drinks'], w['supplies'], w['bought']), (D('200'), D('10'), D('30'), D('240')))
        self.assertEqual((w['food_percent'], w['bought_percent']), (D('28.6'), D('34.3')))

    def test_credits_take_off_and_fees_stay_out_of_food(self):
        credit = invoice(date(2026, 11, 6), '-20', kind='credit')
        pfg = invoice(MON, '50', vendor='pfg', total_source=D('63'), subtotal_source=D('50'), fees_source=D('11'), tax_source=D('2'), discount_source=D(0))
        w = self.weeks([*full(MON, '200'), credit, pfg, invoice(MON, '40', gap='4')], sold(MON))[0]
        self.assertEqual((w['food'], w['fees'], w['bought']), (D('270'), D('17'), D('270')))
        self.assertEqual(w['notes']['held'], [])

    def test_a_supplier_with_one_delivery_in_leaves_the_week_without_a_percent(self):
        one = [x for x in full(MON, '200') if not (x['vendor_id'] == 'us_foods' and x['invoice_date'] > MON)]
        # A credit or a second invoice on the same day is not the other delivery.
        one += [invoice(date(2026, 11, 6), '-5', kind='credit'), invoice(MON, '5')]
        w = self.weeks(one, sold(MON))[0]
        self.assertEqual((w['state'], w['food_percent'], w['bought_percent']), ('incomplete', None, None))
        self.assertEqual(w['missing']['deliveries'], [{'vendor_id': 'us_foods', 'name': 'US Foods', 'days': 1, 'usual': 2}])
        self.assertEqual(w['food'], D('150'), 'what is in still shows in dollars')
        picked_up = self.weeks([*one, invoice(date(2026, 11, 5), '5', pickup=True)], sold(MON))[0]
        self.assertEqual((picked_up['missing']['deliveries'][0]['days'], picked_up['food']), (1, D('155')), 'a pickup is bought, but it is not the truck')
        nothing = self.weeks([], sold(MON))[0]
        self.assertEqual(([d['days'] for d in nothing['missing']['deliveries']], nothing['food_percent']), ([0, 0], None))

    def test_missing_sales_days_or_no_sales_at_all_leave_no_percent(self):
        w = self.weeks(full(MON), sold(MON, days=6))[0]
        self.assertEqual((w['state'], w['missing']['sales_days'], w['food_percent']), ('incomplete', [date(2026, 11, 8)], None))
        blank = sold(MON); blank[2]['net_sales'] = None
        self.assertEqual(self.weeks(full(MON), blank)[0]['missing']['sales_days'], [date(2026, 11, 4)], 'a day with no figure is not a $0 day')
        closed = self.weeks(full(MON), sold(MON, each='0'))[0]
        self.assertEqual((closed['state'], closed['missing']['no_sales'], closed['food_percent']), ('incomplete', True, None))
        review = self.weeks(full(MON), sold(MON, status='needs review'))[0]
        self.assertEqual((review['state'], len(review['notes']['review_days'])), ('complete', 7))

    def test_a_line_with_no_amount_or_an_invoice_in_both_stores_leaves_no_percent(self):
        w = self.weeks([*full(MON), invoice(MON, line(None), number='S-1')], sold(MON))[0]
        self.assertEqual((w['state'], w['missing']['unread']), ('incomplete', [{'name': 'US Foods', 'number': 'S-1'}]))
        w = self.weeks([*full(MON), invoice(MON, '9', number='S-2', twice=True)], sold(MON))[0]
        self.assertEqual((w['state'], w['missing']['twice']), ('incomplete', [{'name': 'US Foods', 'number': 'S-2', 'posted': False}]))

    def test_an_invoice_that_does_not_add_up_counts_and_is_named(self):
        off = invoice(MON, '40', number='S-3', gap='-3')
        w = self.weeks([*full(MON), off], sold(MON))[0]
        self.assertEqual((w['state'], w['food']), ('complete', D('140')))
        self.assertEqual(w['notes']['held'], [{'name': 'US Foods', 'number': 'S-3', 'difference': D('-3')}])
        self.assertEqual(self.weeks([*full(MON), {**off, 'posted': True}], sold(MON))[0]['notes']['held'], [])

    def test_an_invoice_far_above_its_lines_may_be_missing_some_so_the_week_gets_no_percent(self):
        far = invoice(MON, '40', number='S-4', gap='600')
        w = self.weeks([*full(MON), far], sold(MON))[0]
        self.assertEqual((w['state'], w['food_percent'], w['missing']['short'], w['notes']['held']), ('incomplete', None, [{'name': 'US Foods', 'number': 'S-4', 'difference': D('600')}], []))
        self.assertEqual(self.weeks([*full(MON), {**far, 'posted': True}], sold(MON))[0]['state'], 'complete')
        # PFG prints its own subtotal. A blank tax cell, or a discount on the whole invoice, must not hide the gap.
        pfg = dict(vendor='pfg', net_after_adjustment_source=None, net_before_adjustment_source=None, delivery_adjustment_source=None, fees_source=D('12'))
        for header, gap in ((dict(total_source=D('1012'), subtotal_source=D('1000'), tax_source=None, discount_source=D(0)), D('600')),
                            (dict(total_source=D('1012'), subtotal_source=None, tax_source=None, discount_source=None), D('600')),
                            (dict(total_source=D('912'), subtotal_source=D('1000'), tax_source=D(0), discount_source=D('100')), D('600'))):
            w = self.weeks([*full(MON), invoice(MON, '400', number='S-5', **pfg, **header)], sold(MON))[0]
            self.assertEqual((w['state'], [x['difference'] for x in w['missing']['short']]), ('incomplete', [gap]), header)
        # Its lines are all there when they match the subtotal: a blank tax cell or a discount alone holds nothing back.
        for header, discounts in ((dict(total_source=D('478'), subtotal_source=D('400'), tax_source=None, discount_source=D(0)), []),
                                  (dict(total_source=D('352'), subtotal_source=D('400'), tax_source=D(0), discount_source=D('60')), [{'name': 'PFG', 'number': 'S-7', 'amount': D('60')}])):
            w = self.weeks([*full(MON), invoice(MON, '400', number='S-7', **pfg, **header)], sold(MON))[0]
            self.assertEqual((w['state'], w['notes']['held'], w['notes']['discounts']), ('complete', [], discounts), header)
        w = self.weeks([*full(MON), invoice(MON, '400', number='S-6', **pfg, total_source=None, subtotal_source=None, tax_source=None, discount_source=None)], sold(MON))[0]
        self.assertEqual((w['state'], w['notes']['held']), ('complete', [{'name': 'PFG', 'number': 'S-6', 'difference': None}]), 'it states no total, so there is nothing to hold it against')

    def test_stock_delivered_to_another_kitchen_stays_with_the_store_that_bought_it(self):
        bulk = invoice(MON, '80', line('20', 'BAG, SAMPLE'), ship_to='SAMPLE KITCHEN')
        w = self.weeks([*full(MON), bulk], sold(MON))[0]
        self.assertEqual((w['food'], w['notes']['elsewhere']), (D('180'), [{'name': 'SAMPLE KITCHEN', 'food': D('80')}]))

    def test_a_received_store_transfer_moves_its_cost(self):
        w = self.weeks(full(MON, '200'), sold(MON), [{'record_date': date(2026, 11, 4), 'cost': D('-25'), 'kind': 'food'}, {'record_date': date(2026, 11, 9), 'cost': D('5'), 'kind': 'food'}])
        self.assertEqual((w[0]['moved'], w[0]['food'], w[0]['bought'], w[0]['food_percent']), (D('-25'), D('175'), D('175'), D('25.0')))
        self.assertEqual(w[1]['moved'], D('5'))
        cola = self.weeks([*full(MON, '200'), invoice(MON, line('40', 'SYRUP, FONTN COLA'))], sold(MON), [{'record_date': MON, 'cost': D('-5'), 'kind': 'drinks'}])[0]
        self.assertEqual((cola['food'], cola['drinks'], cola['bought']), (D('200'), D('35'), D('235')), 'a drink sent over is still a drink')

    def test_this_week_is_running_and_gets_no_percent(self):
        now = date(2026, 11, 23)
        weeks = self.weeks(full(now), sold(now, days=2))
        self.assertEqual([w['state'] for w in weeks], ['incomplete'] * 3 + ['running'])
        self.assertEqual((weeks[-1]['sales'], weeks[-1]['food'], weeks[-1]['food_percent']), (D('200'), D('100'), None))
        self.assertEqual(weeks[-1]['missing'], EMPTY, 'a week that is still running is not missing anything yet')
        # Its Sunday is still part of it.
        self.assertEqual(self.weeks([], [], today=date(2026, 11, 8))[-1]['state'], 'running')


class AverageTests(unittest.TestCase):
    def weeks(self, *foods):
        """Finished weeks from MON on; None is a week with a delivery missing."""
        invoices, days = [], []
        for i, food in enumerate(foods):
            monday = MON + i * WEEK
            invoices += full(monday, food or '100')[0 if food else 1:]; days += sold(monday)
        return food_cost.build_weeks(invoices, days, [], MON, MON + len(foods) * WEEK)

    def test_it_is_dollars_over_dollars_for_the_last_four_whole_weeks(self):
        a = food_cost.average(self.weeks('700', '100', '200', '300', '400'))
        self.assertEqual((a['weeks'], a['start'], a['end']), (4, MON + WEEK, MON + 5 * WEEK - timedelta(days=1)))
        self.assertEqual((a['food'], a['sales'], a['food_percent']), (D('1000'), D('2800'), D('35.7')))
        self.assertEqual((a['skipped'], a['before']), (0, None), 'four weeks before are needed to compare')

    def test_a_week_with_something_missing_is_left_out_and_counted_as_left_out(self):
        a = food_cost.average(self.weeks('100', '200', '300', None, '400'))
        self.assertEqual((a['weeks'], a['start'], a['food'], a['skipped']), (4, MON, D('1000'), 1))
        after = food_cost.average(self.weeks('100', '200', None))
        self.assertEqual((after['weeks'], after['end'], after['skipped']), (2, MON + 2 * WEEK - timedelta(days=1), 1), 'the newest weeks left out count too')
        self.assertIsNone(food_cost.average(self.weeks(None, None)))

    def test_it_compares_with_the_four_whole_weeks_before(self):
        a = food_cost.average(self.weeks(*['140'] * 4, *['210'] * 4))
        self.assertEqual((a['food_percent'], a['before']), (D('30.0'), {'food_percent': D('20.0'), 'bought_percent': D('20.0'), 'start': MON, 'end': MON + 4 * WEEK - timedelta(days=1)}))


class DayTests(unittest.TestCase):
    def test_the_week_ends_when_sundays_sales_are_due_not_at_midnight(self):
        # Toast saves Sunday early on Monday morning. Until 8 AM Eastern nothing is late yet.
        for hour, day in ((5, date(2026, 11, 22)), (12, date(2026, 11, 22)), (13, date(2026, 11, 23)), (23, date(2026, 11, 23))):
            self.assertEqual(food_cost.today_of(datetime(2026, 11, 23, hour, 30, tzinfo=timezone.utc)), day, hour)


class RouteTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.asked = []

        test = self; self.open = self.most = 0

        class Pool:
            def acquire(self): return Conn()

        class Conn:
            def transaction(self, **kw): return self
            async def __aenter__(self): test.open += 1; test.most = max(test.most, test.open); return self
            async def __aexit__(self, *a): test.open -= 1; return False

        def authorize(request, store, write, require=None):
            self.asked.append((store, write, require))
            who, stores = request.headers.get('x-position'), request.headers.get('x-stores', '').split(',')
            if who not in positions.PERMISSIONS[require]: raise HTTPException(403, positions.DENIED[require])
            if store not in stores: raise HTTPException(403, 'Another store')

        async def none(*a): return None

        async def report(conn, store, now, source):
            await asyncio.sleep(0)
            return {'store_id': store, 'available': True, 'average': {'food_percent': D('30.1')}, 'weeks': []}
        app = FastAPI()
        app.include_router(food_cost.create_router(lambda: Pool(), lambda s: None, authorize, clock=lambda: datetime(2026, 11, 25, 14, tzinfo=timezone.utc)))
        for target, name, fake in ((food_cost, 'report', report), (toast_sales, 'for_days', none)):
            p = patch.object(target, name, fake); p.start(); self.addCleanup(p.stop)
        self.client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://test')

    async def asyncTearDown(self): await self.client.aclose()

    async def get(self, path, position='GM', stores='berts', env=ON):
        with patch.dict(os.environ, env): return await self.client.get(path, headers={'x-position': position, 'x-stores': stores})

    async def test_a_general_manager_reads_only_their_own_store(self):
        self.assertEqual((await self.get('/api/pg/food-cost/berts')).json()['average'], {'food_percent': '30.1'})
        self.assertEqual((await self.get('/api/pg/food-cost/rudds')).status_code, 403)
        self.assertEqual((await self.get('/api/pg/food-cost/rudds/weeks/2026-11-02')).status_code, 403)
        self.assertEqual([s['store_id'] for s in (await self.get('/api/pg/food-cost-summary')).json()['stores']], ['berts'])
        self.assertEqual({a[1:] for a in self.asked}, {(False, 'see_analytics')})

    async def test_a_manager_below_the_general_manager_is_refused(self):
        for path in ('/api/pg/food-cost/berts', '/api/pg/food-cost/berts/weeks/2026-11-02', '/api/pg/food-cost-summary'):
            r = await self.get(path, 'KM'); self.assertEqual((r.status_code, 'General Manager' in r.json()['detail']), (403, True), path)

    async def test_an_owner_reads_both_stores(self):
        stores = (await self.get('/api/pg/food-cost-summary', 'OWN', 'berts,rudds')).json()['stores']
        self.assertEqual([(s['store_id'], s['average']['food_percent'], 'weeks' in s) for s in stores], [('berts', '30.1', False), ('rudds', '30.1', False)])
        self.assertEqual(self.most, 2, 'one connection and its transaction: the dashboard never takes a second one from the counts')

    async def test_it_is_off_unless_both_analytics_and_invoices_are_on(self):
        for off in ('ANALYTICS_ENABLED', 'PURCHASE_IMPORT_ENABLED'):
            self.assertEqual((await self.get('/api/pg/food-cost/berts', env={**ON, off: 'false'})).status_code, 503, off)
            self.assertEqual((await self.get('/api/pg/food-cost-summary', env={**ON, off: 'false'})).status_code, 503, off)

    async def test_a_week_is_asked_for_by_its_monday_and_within_what_the_page_shows(self):
        for day in ('2026-11-03', '2026-06-01', '2026-11-30'):
            self.assertEqual((await self.get(f'/api/pg/food-cost/berts/weeks/{day}')).status_code, 422, day)


import test_store_transfers as moved   # noqa: E402 (the database fixture is only needed below)
from test_toast_sales import TABLES as TOAST_TABLES   # noqa: E402

NOW = datetime(2026, 10, 14, 16, tzinfo=timezone.utc)     # a Wednesday, two days into the third week
FIRST = date(2026, 9, 28)                                 # the Monday of the week the fixture's purchases fall in


@unittest.skipUnless(os.getenv('NATIVE_PURCHASE_TEST_DSN'), 'Disposable PostgreSQL required')
class FoodCostDatabaseTests(moved.StoreTransferDatabaseTests):
    for _name in [n for n in dir(moved.StoreTransferDatabaseTests) if n.startswith('test_')]:
        locals()[_name] = None
    del _name

    async def asyncSetUp(self):
        await super().asyncSetUp()
        async with self.pool.acquire() as c:
            await c.execute(TOAST_TABLES)
            await c.executemany("INSERT INTO integrations.toast_daily_sales VALUES($1,$2,10,$3,0,0,'complete','{}')",
                                [(s, FIRST + timedelta(days=i), D('100')) for s in ('berts', 'rudds') for i in range(15)])
            await c.execute("INSERT INTO integrations.toast_location_map VALUES($1,'berts'),($2,'rudds')", uuid4(), uuid4())

    async def bring_in(self, vendor, day, *amounts, number=None, store='berts', **overrides):
        """One invoice file, as the Invoices page saves it."""
        source, *_ = moved.actual.native.sample(vendor, number or uuid4().hex, amounts, {'invoice_date': day and str(day) or '', **overrides})
        r = await self.client.post(f'/api/pg/purchases/{store}/files', files={'file': ('synthetic.csv', source, 'text/csv')}, headers={'Idempotency-Key': str(uuid4())})
        self.assertEqual(r.status_code, 200, r.text)
        return r.json()['documents'][0]

    async def whole_week(self, monday, amount='25', store='berts'):
        for vendor in ('PFG', 'US Foods'):
            for day in (0, 3): await self.bring_in(vendor, monday + timedelta(days=day), amount, store=store)

    async def read(self, store='berts'):
        async with self.pool.acquire() as c, c.transaction(readonly=True): return await food_cost.report(c, store, NOW)

    async def week(self, monday=FIRST, store='berts'):
        return next(w for w in (await self.read(store))['weeks'] if w['week_start'] == monday)

    async def test_invoices_count_as_soon_as_they_are_in_and_each_store_reads_its_own(self):
        await self.whole_week(FIRST)
        r = await self.read()
        self.assertEqual((r['available'], len(r['weeks']), r['weeks'][-1]['state'], r['undated']), (True, food_cost.WEEKS + 1, 'running', 0))
        w = await self.week()
        # 4 deliveries of $25. The PFG files also carry a $1 fee and $2 tax each, which are not food.
        self.assertEqual((w['state'], w['sales'], w['food'], w['fees'], w['food_percent']), ('complete', D('700'), D('100'), D('6'), D('14.3')))
        self.assertEqual((r['average']['weeks'], r['average']['food_percent']), (1, D('14.3')))
        other = await self.week(store='rudds')
        self.assertEqual((other['invoices'], other['food'], [d['days'] for d in other['missing']['deliveries']]), (0, D('0'), [0, 0]))

    async def test_a_reissued_invoice_counts_once_at_its_newest_until_one_is_posted(self):
        await self.whole_week(FIRST)
        first = await self.bring_in('PFG', FIRST, '40', number='S-REISSUED')
        self.assertEqual((await self.week())['food'], D('140'))
        await self.bring_in('PFG', FIRST, '30', number='S-REISSUED')
        self.assertEqual((await self.week())['food'], D('130'))
        posted = await self.bring_in('PFG', FIRST, '40', '9', number='S-POSTED')
        body = self.body(posted); body['received_date'] = str(FIRST)
        body['lines'][1].update(classification='nonfood', movement_kind='no_inventory', item_code=None, base_unit=None, received_quantity=None, received_unit=None, base_units_per_received_unit=None)
        r = await self.post(posted, body); self.assertEqual(r.status_code, 200, r.text)
        w = await self.week()
        self.assertEqual((w['food'], w['supplies'], w['invoices']), (D('170'), D('9'), 6), 'the person\'s not food is not food')
        await self.bring_in('PFG', FIRST, '400', number='S-POSTED')      # brought in after, not on the record yet
        self.assertEqual((await self.week())['food'], D('170'))
        self.assertNotEqual(first['id'], posted['id'])

    async def test_an_invoice_in_both_stores_an_undated_one_and_a_leftover_test_are_told_apart(self):
        await self.whole_week(FIRST); await self.whole_week(FIRST, store='rudds')
        self.assertEqual((await self.week())['missing']['twice'], [])
        for store in ('berts', 'rudds'): await self.bring_in('US Foods', FIRST, '10', number='S-TWICE', store=store)
        for store in ('berts', 'rudds'):
            w = await self.week(store=store)
            self.assertEqual((w['state'], [x['number'] for x in w['missing']['twice']]), ('incomplete', ['S-TWICE']), store)
        # Put on the record at one store, it is that store's, and the other's week is whole again.
        both = await self.bring_in('US Foods', FIRST, '10', number='S-TWICE')
        body = self.body(both); body['received_date'] = str(FIRST)
        r = await self.post(both, body); self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual([(w['state'], w['food']) for w in (await self.week(), await self.week(store='rudds'))], [('complete', D('110')), ('complete', D('100'))])
        # The same number under another account at this store is most likely the same invoice.
        await self.bring_in('US Foods', FIRST, '7', number='S-AGAIN'); await self.bring_in('US Foods', FIRST, '7', number='S-AGAIN', customer_number='00456')
        self.assertEqual({x['number'] for x in (await self.week())['missing']['twice']}, {'S-AGAIN'})
        async with self.pool.acquire() as c: self.assertEqual(await c.fetchval("SELECT count(*) FROM purchasing.document_identities WHERE document_number='S-AGAIN'"), 2)
        await self.bring_in('PFG', None, '10', number='S-UNDATED')
        await self.bring_in('PFG', FIRST, '999', number='TEST-ONLY-LEFTOVER')
        self.assertEqual(((await self.read())['undated'], (await self.week())['food']), (1, D('124')))

    async def test_a_received_transfer_moves_cost_and_the_sales_can_be_missing(self):
        await self.whole_week(FIRST)
        self.assertEqual((await self.purchase())[0].status_code, 200)
        t = (await self.send()).json()['transfer']
        got = await self.step('rudds', t, action='receive', received_base_quantity='8', record_date='2026-10-06', note='x'); self.assertEqual(got.status_code, 200, got.text)
        after = FIRST + WEEK
        self.assertEqual([(await self.week(after, s))['moved'] for s in ('berts', 'rudds')], [D('-8.00'), D('8.00')])
        async with self.pool.acquire() as c:
            self.assertEqual([m['kind'] for m in await food_cost.read_moves(c, 'rudds', after, after + WEEK)], ['food'])
            # Read again as if the invoice line had been a fountain syrup: the move follows the line that priced it.
            with patch.object(food_cost, 'sort_line', lambda vendor, category, name, decided: (vendor, name, decided)):
                self.assertEqual([m['kind'] for m in await food_cost.read_moves(c, 'rudds', after, after + WEEK)], [('pfg', 'Synthetic food 1', 'food')])
            await c.execute('DROP TABLE integrations.toast_daily_sales')
        r = await self.read()
        self.assertEqual((r['available'], 'weeks' in r), (False, False))

    async def test_one_weeks_lines_by_name_and_its_invoices(self):
        await self.whole_week(FIRST)
        await self.bring_in('US Foods', FIRST, '15', number='S-PAPER', description_snapshot='NAPKIN, SAMPLE')
        async with self.pool.acquire() as c: d = await food_cost.week_detail(c, 'berts', FIRST)
        self.assertEqual([(x['kind'], x['vendor'], x['name'], x['amount']) for x in d['lines']],
                         [('food', 'PFG', 'Synthetic food 1', D('50')), ('food', 'US Foods', 'Synthetic food 1', D('50')), ('supplies', 'US Foods', 'NAPKIN, SAMPLE', D('15'))])
        self.assertEqual((len(d['invoices']), {i['posted'] for i in d['invoices']}), (5, {False}))
        async with self.pool.acquire() as c: self.assertEqual((await food_cost.week_detail(c, 'rudds', FIRST))['lines'], [])


if __name__ == '__main__': unittest.main()
