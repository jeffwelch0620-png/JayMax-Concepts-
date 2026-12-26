"""Dough Bot's page (Jeff 2026-12-25): who sees it, what may be saved, and that it reads sales the same way from this
server's own tables and through the door. The math has its own tests (test_dough_plan.py). Every sale, weight and
setting here is invented."""
import json
import os
import unittest
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal as D
from pathlib import Path
from unittest.mock import patch
from uuid import UUID, uuid4

import httpx
from fastapi import FastAPI, HTTPException
from pydantic import ValidationError

import dough
import positions
import toast_sales
import test_toast_sales as door

MIGRATION = Path(__file__).resolve().parents[2] / 'migrations/20261226_dough_bot.sql'
UNDO = MIGRATION.parents[1] / 'tools/ops/undo_20261226_dough_bot.sql'
TODAY = date(2026, 5, 13)                                   # a Wednesday
NOW = datetime(2026, 5, 14, 2, tzinfo=timezone.utc)         # still Wednesday evening in the stores
CHEESE, SUPREME, PICKED, TOPPING, SIDE = (UUID(int=n) for n in range(101, 106))
SETTINGS = {'closed_weekdays': [1], 'buffer_percent': '40', 'ahead_percent': '10', 'min_rest_hours': 20, 'best_until_hours': 80, 'toss_hours': 100}


def authorize(request, store, write, require=None):
    position = request.headers.get('x-position', 'OWN')
    if position not in positions.PERMISSIONS['set_pars' if require == 'par' else require]: raise HTTPException(403, positions.DENIED['set_pars'])
    return 'usr_' + position


def store_check(store):
    if store not in ('berts', 'rudds', 'papa'): raise HTTPException(404, 'Unknown store')


def client(pool=None):
    app = FastAPI(); app.include_router(dough.create_router(lambda: pool, store_check, authorize, clock=lambda: NOW))
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://test')


class DoughModelTests(unittest.IsolatedAsyncioTestCase):
    def test_a_setting_nobody_typed_stays_empty(self):
        empty = dough.SettingsIn().model_dump()
        self.assertEqual({k for k, v in empty.items() if v is not None}, {'days', 'approved'})
        self.assertEqual((empty['days'], empty['approved']), ([], []))

    def test_settings_that_cannot_be_right_are_refused(self):
        dough.SettingsIn(**SETTINGS, small_oz='10.5', large_oz='20', batch_oz='1000', small_per_tray=9, large_per_tray=6, approved=['large_oz'],
                         days=[{'date': '2026-05-15', 'closed': True}, {'date': '2026-05-16', 'large': 90}])
        for bad in ({'closed_weekdays': [7]}, {'closed_weekdays': [1, 1]}, {'closed_weekdays': list(range(7))}, {'buffer_percent': '-1'}, {'buffer_percent': 'NaN'}, {'toss_hours': 0},
                    {'min_rest_hours': 48, 'toss_hours': 24}, {'best_until_hours': 101, 'toss_hours': 100}, {'small_oz': '0'}, {'batch_oz': 'Infinity'}, {'small_per_tray': 0}, {'approved': ['large_oz']},
                    {'approved': ['anything']}, {'price': 1}, {'days': [{'date': '2026-05-15', 'closed': True, 'large': 5}]}, {'days': [{'date': '2026-05-15'}, {'date': '2026-05-15'}]}):
            with self.assertRaises(ValidationError, msg=str(bad)): dough.SettingsIn(**bad)

    def test_a_count_is_of_dough_mixed_before_that_day(self):
        lot = lambda day, **more: {'mixed_on': day, 'small': 1, 'large': 2, **more}
        dough.CountIn(expected_revision=0, day='2026-05-13', lots=[lot('2026-05-11'), lot('2026-05-10')])
        for lots in ([], [lot('2026-05-13')], [lot('2026-04-28')], [lot('2026-05-11')] * 2, [lot('2026-05-11', large=-1)], [lot('2026-05-11', large=1.5)]):
            with self.assertRaises(ValidationError, msg=str(lots)): dough.CountIn(expected_revision=0, day='2026-05-13', lots=lots)

    async def test_only_owners_and_the_ops_lead_and_only_when_switched_on(self):
        async with client() as c:
            with patch.dict(os.environ, {'DOUGH_BOT_ENABLED': 'true'}):
                for position in ('GM', 'KM', 'BPM', 'AUD', 'BPC'):
                    for ask in (c.get('/api/pg/dough/rudds', headers={'x-position': position}),
                                c.post('/api/pg/dough/rudds/settings', json={'expected_revision': 0, 'settings': {}}, headers={'x-position': position, 'Idempotency-Key': str(uuid4())}),
                                c.post('/api/pg/dough/rudds/counts', json={'expected_revision': 0, 'day': str(TODAY), 'lots': [{'mixed_on': '2026-05-11', 'small': 1, 'large': 1}]},
                                       headers={'x-position': position, 'Idempotency-Key': str(uuid4())})):
                        self.assertEqual((await ask).status_code, 403, position)
                self.assertEqual((await c.get('/api/pg/dough/elsewhere')).status_code, 404)
                # Bert's is on hold: nothing is read, and nothing can be saved for it.
                self.assertEqual((await c.get('/api/pg/dough/berts')).json(), {'store_id': 'berts', 'available': False, 'reason': 'on_hold'})
                held = await c.post('/api/pg/dough/berts/settings', json={'expected_revision': 0, 'settings': {}}, headers={'Idempotency-Key': str(uuid4())})
                self.assertEqual(held.status_code, 422)
                for day in ('2026-05-14', '2026-04-14'): self.assertEqual((await c.get('/api/pg/dough/rudds', params={'day': day})).status_code, 422, day)
            for value in ('false', ''):
                with patch.dict(os.environ, {'DOUGH_BOT_ENABLED': value}): self.assertEqual((await c.get('/api/pg/dough/rudds')).status_code, 503)

    async def test_the_door_is_asked_what_sold_and_then_for_the_pizza_sizes_only(self):
        asked = []

        def answer(request):
            body = json.loads(request.content); asked.append(body)
            if body['p_parts'] == ['sold']:
                return httpx.Response(200, json={'sold': [{'kind': 'modifier', 'guid': str(g), 'name': n, 'quantity': 1, 'amount': 14} for g, n in ((PICKED, '12"'), (SIDE, 'Extra cheese'))]})
            return httpx.Response(200, json={'days': [], 'latest': None, 'sold_by_day': []})
        start, end = TODAY - dough.HISTORY, TODAY - timedelta(days=1)
        with patch.dict(os.environ, door.SET), patch.object(toast_sales, '_client', lambda: httpx.AsyncClient(transport=httpx.MockTransport(answer))):
            source = await toast_sales.for_dough('rudds', start, end, dough.dough_plan.size_options)
            self.assertEqual(await dough.sales(None, 'rudds', start, end, source), ({'days': [], 'latest': None, 'rows': []}, None))
        self.assertEqual([(a['p_parts'], a['p_modifiers'], a['p_from'], a['p_days_from']) for a in asked],
                         [(['sold'], [], str(start), None), (['days', 'latest', 'sold_by_day'], [str(PICKED)], str(start), str(start))])
        self.assertLessEqual((end - start).days, 100, 'the door gives at most 100 days')
        for bad in (httpx.Response(500), httpx.Response(200, json={'problem': 'sample_sales'})):
            with patch.dict(os.environ, door.SET), patch.object(toast_sales, '_client', lambda: httpx.AsyncClient(transport=httpx.MockTransport(lambda r: bad))):
                source = await toast_sales.for_dough('rudds', start, end, dough.dough_plan.size_options)
                self.assertIsNone((await dough.sales(None, 'rudds', start, end, source))[0])

    def test_what_is_missing_is_named_and_the_rest_still_shows(self):
        sold = [{'kind': 'item', 'business_date': TODAY - timedelta(days=n), 'guid': CHEESE, 'name': '16" Cheese Pizza', 'quantity': D(12), 'amount': D(1)} for n in range(1, 60)]
        days = [{'business_date': r['business_date'], 'orders': 30, 'status': 'complete'} for r in sold]
        found = {'days': days, 'latest': TODAY - timedelta(days=1), 'rows': sold}
        bare = dough.work_out('rudds', TODAY, found, dough.SettingsIn().model_dump(), None)
        self.assertEqual((bare['missing']['par'], bare['plan']), (['closed_weekdays', 'buffer_percent'], None))
        self.assertEqual((bare['week'][0]['sizes']['large']['expected'], 'balls' in bare['week'][0]['sizes']['large']), (12, False))
        planned = dough.work_out('rudds', TODAY, found, dough.SettingsIn(**SETTINGS).model_dump(), None)
        self.assertEqual((planned['missing']['plan'], planned['missing']['batches'], planned['missing']['trays']), ([], ['small_oz', 'large_oz', 'batch_oz'], ['small_per_tray', 'large_per_tray']))
        self.assertEqual((planned['plan']['days'][0]['day'], planned['plan']['days'][0]['batches']), (TODAY, None))

    def test_a_day_with_no_sales_in_yet_is_named_and_a_few_orders_are_not_an_open_day(self):
        rows = [{'business_date': TODAY - timedelta(days=n), 'orders': 3 if n == 3 else 30, 'status': 'needs review' if n == 5 else 'complete'} for n in range(2, 60)]
        # Day 4 has orders but no items in yet, which isn't a day that sold no dough. Day 1 has nothing at all.
        sold = [{'kind': 'item', 'business_date': r['business_date'], 'guid': SIDE, 'name': 'Invented fries', 'quantity': D(9), 'amount': D(1)} for r in rows if r['business_date'] != TODAY - timedelta(days=4)]
        r = dough.work_out('rudds', TODAY, {'days': rows, 'latest': None, 'rows': sold}, dough.SettingsIn(closed_weekdays=[]).model_dump(), None)['sales']
        self.assertEqual((r['not_in'], r['review'], r['open_days']), ([TODAY - timedelta(days=4), TODAY - timedelta(days=1)], [TODAY - timedelta(days=5)], 56))
        # A day typed as closed isn't waited for.
        shut = dough.SettingsIn(closed_weekdays=[], days=[{'date': str(TODAY - timedelta(days=1)), 'closed': True}]).model_dump()
        self.assertEqual(dough.work_out('rudds', TODAY, {'days': rows, 'latest': None, 'rows': sold}, shut, None)['sales']['not_in'], [TODAY - timedelta(days=4)])

    def test_a_doubtful_day_is_named_for_as_long_as_a_number_can_come_from_it(self):
        old, gone = TODAY - timedelta(days=42), TODAY - timedelta(days=63)      # both Wednesdays: six weeks back, and nine
        self.assertGreater(TODAY - old, dough.LOOK_BACK)
        days = [{'business_date': TODAY - timedelta(days=n), 'orders': 30, 'status': 'needs review' if TODAY - timedelta(days=n) in (old, gone) else 'complete'} for n in range(1, 70)]
        sale = lambda d, kind, name, quantity, amount: {'kind': kind, 'business_date': d, 'guid': CHEESE, 'name': name, 'quantity': D(quantity), 'amount': D(amount)}
        sold = [sale(d['business_date'], 'item', '16" Cheese Pizza', 10, 1) for d in days]
        for d in (old, gone): sold += [sale(d, 'modifier', '16"', 40, 800), sale(d, 'item', 'Invented Pizza', 45, 0)]
        look = lambda *listed: dough.work_out('rudds', TODAY, {'days': days, 'latest': None, 'rows': sold}, dough.SettingsIn(**{**SETTINGS, 'days': list(listed)}).model_dump(), None)
        r = look(); large = r['week'][0]['sizes']['large']
        self.assertEqual((large['busiest'], large['busiest_day']), (50, old), 'it sets the busiest day')
        self.assertEqual((r['sales']['both_ways'], r['sales']['no_size'], r['sales']['review']), ([{'day': old, 'pizzas': 10}], [old], [old]), 'so it is named, and one nothing uses is not')
        self.assertEqual([w['uncertain'] for w in r['week'] if w['open']], [False] * 6, 'it holds down no par here')
        # Said to be closed, it is used nowhere and named nowhere.
        r = look({'date': str(old), 'closed': True})
        self.assertEqual((r['week'][0]['sizes']['large']['busiest'], r['sales']['both_ways'], r['sales']['no_size'], r['sales']['quiet']), (10, [], [], []))

    def test_every_number_that_rests_on_a_doubtful_day_is_marked_uncertain(self):
        rows = [{'business_date': TODAY - timedelta(days=n), 'orders': 30, 'status': 'complete'} for n in range(1, 60)]
        sold = [{'kind': 'item', 'business_date': r['business_date'], 'guid': CHEESE, 'name': '16" Cheese Pizza', 'quantity': D(10), 'amount': D(1)} for r in rows]
        extra = lambda d: {'kind': 'modifier', 'business_date': d, 'guid': PICKED, 'name': '16"', 'quantity': D(3), 'amount': D(54)}      # no pizza that needed a size
        def marks(back, **settings):
            r = dough.work_out('rudds', TODAY, {'days': rows, 'latest': None, 'rows': [*sold, extra(TODAY - timedelta(days=back))]}, dough.SettingsIn(**settings).model_dump(), None)
            return r['sales']['extra_size'], [w['uncertain'] for w in r['week']]
        found = lambda back: [{'day': TODAY - timedelta(days=back), 'pizzas': 3}]
        self.assertEqual(marks(7), (found(7), [True] + [False] * 6), 'with no buffer set only its own weekday rests on it')
        self.assertEqual(marks(7, **SETTINGS), (found(7), [True] * 6 + [False]), 'the buffer is part of an average day, so every open day does')
        both = [{'kind': 'item', 'business_date': TODAY - timedelta(days=7), 'guid': SUPREME, 'name': 'Supreme', 'quantity': D(3), 'amount': D(54)}, extra(TODAY - timedelta(days=7))]
        mixed = dough.work_out('rudds', TODAY, {'days': rows, 'latest': None, 'rows': [*sold, *both]}, dough.SettingsIn().model_dump(), None)
        self.assertEqual((mixed['sales']['extra_size'], [b['pizzas'] for b in mixed['sales']['both_ways']], mixed['week'][0]['uncertain']), ([], [3], True), 'and a day sold both ways, though its numbers match')
        rows[6]['status'] = 'needs review'
        checked = dough.work_out('rudds', TODAY, {'days': rows, 'latest': None, 'rows': sold}, dough.SettingsIn().model_dump(), None)
        self.assertEqual((checked['sales']['review'], [w['uncertain'] for w in checked['week']]), ([TODAY - timedelta(days=7)], [True] + [False] * 6), 'so does a day Toast marked for a check')
        rows[6]['status'] = 'complete'
        self.assertEqual(marks(35, **SETTINGS)[1], [True] * 6 + [False], 'an older one sets the busiest day that every par here is held to')

    def test_a_special_opening_counts_and_a_confirmed_closure_does_not(self):
        special, shut = TODAY - timedelta(days=8), TODAY - timedelta(days=7)     # a Tuesday, always closed, and last Wednesday
        days = [{'business_date': TODAY - timedelta(days=n), 'orders': 30, 'status': 'complete'} for n in range(1, 60)]
        sold = [{'kind': 'item', 'business_date': d['business_date'], 'guid': CHEESE, 'name': '16" Cheese Pizza', 'quantity': D({special: 70, shut: 2}.get(d['business_date'], 10)), 'amount': D(1)} for d in days]
        def today(*listed):
            r = dough.work_out('rudds', TODAY, {'days': days, 'latest': None, 'rows': sold}, dough.SettingsIn(**{**SETTINGS, 'days': list(listed)}).model_dump(), None)['week'][0]['sizes']['large']
            return r['expected'], r['busiest']
        self.assertEqual(today(), (8, 10), 'by weekday alone')
        self.assertEqual(today({'date': str(special), 'closed': False}, {'date': str(shut), 'closed': True}), (10, 70), 'by what was said')

    def test_a_slow_day_is_named_and_counts_once_someone_says_the_store_was_open(self):
        slow, shut, tuesday = TODAY - timedelta(days=7), TODAY - timedelta(days=6), TODAY - timedelta(days=8)       # Wednesday, Thursday, Tuesday
        orders = lambda d: 0 if d in (shut, tuesday) else 6 if d == slow else 30
        rows = [{'business_date': TODAY - timedelta(days=n), 'orders': orders(TODAY - timedelta(days=n)), 'status': 'complete'} for n in range(1, 60)]
        sold = [{'kind': 'item', 'business_date': r['business_date'], 'guid': CHEESE, 'name': '16" Cheese Pizza', 'quantity': D(2 if r['business_date'] == slow else 10), 'amount': D(1)} for r in rows if r['orders']]
        look = lambda *days: dough.work_out('rudds', TODAY, {'days': rows, 'latest': None, 'rows': sold}, dough.SettingsIn(**{**SETTINGS, 'days': list(days)}).model_dump(), None)
        today = lambda r: r['week'][0]['sizes']['large']['expected']
        r = look()
        self.assertEqual((r['sales']['quiet'], r['sales']['not_in'], today(r)), ([slow, shut], [], 10), 'the closed weekday is not named')
        r = look({'date': str(slow), 'closed': False}, {'date': str(shut), 'closed': True})
        self.assertEqual((r['sales']['quiet'], today(r)), ([], 8), '10, 10, 10 and the slow 2')
        # Said to have been open, with Toast's day complete, no orders is a real zero. While Toast's day isn't, it may be missing.
        r = look({'date': str(shut), 'closed': False})
        self.assertEqual((r['sales']['quiet'], r['week'][1]['sizes']['large']['expected']), ([slow], 7.5), '10, 10, 10 and the empty 0')
        next(d for d in rows if d['business_date'] == shut)['status'] = 'needs review'
        r = look({'date': str(shut), 'closed': False})
        self.assertEqual((r['sales']['quiet'], r['week'][1]['sizes']['large']['expected']), ([slow, shut], 10))
        next(d for d in rows if d['business_date'] == shut)['status'] = 'complete'
        # A blank order count is missing, not zero, however the date is listed.
        blank = next(d for d in rows if d['business_date'] == shut); blank['orders'] = None
        for listed in ((), ({'date': str(shut), 'closed': False},)):
            r = look(*listed)
            self.assertEqual((r['sales']['quiet'], r['sales']['not_in'], r['week'][1]['sizes']['large']['expected']), ([slow], [shut], 10), listed)
        blank['orders'] = 0
        # A day with its own numbers typed ahead of time that then had no orders at all is never a day that sold nothing.
        r = look({'date': str(shut), 'closed': False, 'large': 40})
        self.assertEqual((r['sales']['quiet'], r['week'][1]['sizes']['large']['expected']), ([slow, shut], 10))

    def test_the_count_asks_for_dough_inside_the_toss_time_and_one_day_older(self):
        s = lambda **more: dough.dough_plan.Store({}, dough.SettingsIn(**{**SETTINGS, **more}).model_dump())
        back = lambda *days: [TODAY - timedelta(days=n) for n in days]
        self.assertEqual(dough.lot_days(s(), TODAY, 100), back(2, 3, 4, 5), 'yesterday was a closed Tuesday')
        self.assertEqual(dough.lot_days(s(closed_weekdays=[]), TODAY, None), back(1, 2, 3, 4, 5))

    def test_the_migration_is_append_only_and_seeds_nothing(self):
        sql = MIGRATION.read_text(encoding='utf-8')
        self.assertNotIn('INSERT INTO', sql.upper())
        for guard in ('immutable_fact', 'no_truncate', 'ENABLE ROW LEVEL SECURITY', 'FROM PUBLIC'): self.assertIn(guard, sql)


@unittest.skipUnless(os.getenv('NATIVE_PURCHASE_TEST_DSN'), 'Disposable PostgreSQL required')
class DoughDatabaseTests(door.ToastDoorDatabaseTests):
    for _name in [n for n in dir(door.ToastDoorDatabaseTests) if n.startswith('test_')]:
        locals()[_name] = None
    del _name

    async def asyncSetUp(self):
        await super().asyncSetUp()
        # The two things the migration builds on, as the native migrations make them.
        await self.c.execute('''CREATE TABLE public.stores(id text PRIMARY KEY); INSERT INTO public.stores VALUES('berts'),('rudds'),('papa');
            CREATE SCHEMA purchasing; CREATE SCHEMA prep_inventory;
            CREATE FUNCTION purchasing.reject_fact_change() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Facts are append-only'; END $$''')
        dsn = os.environ['NATIVE_PURCHASE_TEST_DSN'].rsplit('/', 1)[0] + '/' + self.db
        async def codec(conn): await conn.set_type_codec('jsonb', encoder=json.dumps, decoder=json.loads, schema='pg_catalog', format='text')
        self.pool = await self.pg.create_pool(dsn, min_size=1, max_size=4, init=codec)
        rudds = await self.c.fetchval("SELECT toast_restaurant_guid FROM integrations.toast_location_map WHERE store_id='rudds'")
        items, options, days = [], [], []
        for n in range(1, 71):
            d = TODAY - timedelta(days=n)
            if d.weekday() == 1: days.append(('rudds', d, 0)); continue
            days.append(('rudds', d, 40)); busy = 2 if d.weekday() == 5 else 1
            items.append((rudds, d, 'cheese', CHEESE, '16" Cheese Pizza', 20 * busy, '1.00'))
            items.append((rudds, d, 'supreme', SUPREME, 'Invented Pizza', 10, '150.00'))
            options += [(rudds, d, 'supreme', 'base', PICKED, '12"', 10, '140.00'), (rudds, d, 'supreme', 'top', TOPPING, '12"', 6, '9.00')]
        await self.c.executemany('INSERT INTO integrations.toast_item_sales VALUES($1,$2,$3,$4,$5,$6,$7::numeric)', items)
        await self.c.executemany('INSERT INTO integrations.toast_modifier_sales VALUES($1,$2,$3,$4,$5,$6,$7,$8::numeric)', options)
        await self.c.executemany("INSERT INTO integrations.toast_daily_sales VALUES($1,$2,$3,0,0,0,'complete','{}')", days)
        on = patch.dict(os.environ, {'DOUGH_BOT_ENABLED': 'true'}); on.start(); self.addCleanup(on.stop)
        self.web = client(self.pool)

    async def asyncTearDown(self):
        await self.web.aclose(); await self.pool.close(); await super().asyncTearDown()

    async def migrate(self): await self.c.execute(MIGRATION.read_text(encoding='utf-8'))

    async def page(self, store='rudds', **params):
        r = await self.web.get(f'/api/pg/dough/{store}', params=params); self.assertEqual(r.status_code, 200, r.text); return r.json()

    async def save(self, path, body, key=None, store='rudds'):
        return await self.web.post(f'/api/pg/dough/{store}/{path}', json=body, headers={'Idempotency-Key': str(key or uuid4())})

    async def test_before_its_tables_are_added_it_shows_sales_and_saves_nothing(self):
        r = await self.page()
        self.assertEqual((r['available'], r['can_save'], r['settings']['revision'], r['plan'], r['day']), (True, False, 0, None, str(TODAY)))
        # Ten options at a pizza's price are small balls; the six at a topping's price are not.
        self.assertEqual([r['week'][0]['sizes'][s]['expected'] for s in ('small', 'large')], [10, 20])
        self.assertEqual((await self.save('settings', {'expected_revision': 0, 'settings': SETTINGS})).status_code, 503)

    async def test_settings_and_a_count_make_the_plan(self):
        await self.migrate()
        self.assertEqual((await self.save('settings', {'expected_revision': 0, 'settings': {**SETTINGS, 'small_oz': '10', 'large_oz': '20', 'batch_oz': '1000', 'approved': ['large_oz']}})).json(),
                         {'store_id': 'rudds', 'revision': 1, 'replayed': False})
        r = await self.page()
        self.assertEqual((r['settings']['revision'], r['settings']['actor'], r['settings']['values']['approved'], r['missing']['plan'], r['count']['lots']), (1, 'usr_OWN', ['large_oz'], [], None))
        today = r['plan']['days'][0]
        self.assertEqual((today['day'], today['mix']['next'], today['mix']['for']), (str(TODAY), '2026-05-14', '2026-05-15'))
        lots = [{'mixed_on': '2026-05-10', 'small': 0, 'large': 5}, {'mixed_on': '2026-05-11', 'small': 30, 'large': 25}]
        self.assertEqual((await self.save('counts', {'expected_revision': 0, 'day': str(TODAY), 'lots': lots})).status_code, 200)
        r = await self.page(); today = r['plan']['days'][0]
        self.assertEqual((r['count']['revision'], r['count']['lots'], today['on_hand']), (1, lots, {'small': 30, 'large': 30}))
        # Large: an average day is 140 / 6 = 23.3. 30 less today's 20 leaves 10. Friday needs 20 + 2.3, so 23: none of
        # the 10 are left after Thursday, which is also 10 short, so 33. Thursday's par is 20 + 9.3, so 30: 20 to add.
        large = today['mix']['sizes']['large']
        self.assertEqual(([(c['why'], c['level'], c['ready'], c['short_before'], c['mix']) for c in large['checks']], large['mix']), ([('ahead', 23, 0, 10, 33), ('next', 30, 10, 0, 20)], 33))
        small = today['mix']['sizes']['small']['mix']
        self.assertEqual(D(str(today['batches'])), ((D(small) * 10 + 33 * 20) / 1000).quantize(D('0.1')))
        self.assertIsNone((await self.page(day='2026-05-11'))['count']['lots'], 'a count is for its own day')

    async def test_the_page_reads_the_same_through_the_door(self):
        await self.migrate(); await self.save('settings', {'expected_revision': 0, 'settings': SETTINGS})
        own = await self.page(); self.through_the_door(); far = await self.page()
        self.assertEqual(own, far); self.assertTrue(own['plan']['days'])
        with patch.dict(os.environ, {'TOAST_SALES_DOOR_KEY': 'wrong-' + 'x' * 40}):
            async def refused(request): return httpx.Response(403)
            with patch.object(toast_sales, '_client', lambda: httpx.AsyncClient(transport=httpx.MockTransport(refused))): down = await self.page()
        self.assertEqual((down['available'], down['reason'], 'week' in down), (False, 'link', False))
        # What was saved, and the days to count, still come, so the count and the settings can be done without sales.
        self.assertEqual({k: down[k] for k in ('settings', 'count', 'can_save', 'lot_days')}, {k: own[k] for k in ('settings', 'count', 'can_save', 'lot_days')})

    async def test_a_repeat_saves_once_and_a_stale_page_is_refused(self):
        await self.migrate()
        key, body = uuid4(), {'expected_revision': 0, 'settings': SETTINGS}
        first, again = await self.save('settings', body, key), await self.save('settings', body, key)
        self.assertEqual((first.json()['replayed'], again.json()['replayed'], again.json()['revision']), (False, True, 1))
        self.assertEqual((await self.save('settings', {**body, 'settings': {}}, key)).status_code, 409, 'the key is for one change')
        self.assertEqual((await self.save('settings', body)).status_code, 409, 'saved since the page was opened')
        self.assertEqual((await self.save('settings', body, store='papa')).json()['revision'], 1, 'each store has its own')
        import asyncio
        both = await asyncio.gather(*(self.save('settings', {'expected_revision': 1, 'settings': {**SETTINGS, 'buffer_percent': n}}) for n in ('10', '20')))
        self.assertEqual(sorted(r.status_code for r in both), [200, 409])
        self.assertEqual(await self.c.fetchval("SELECT count(*) FROM prep_inventory.dough_settings WHERE store_id='rudds'"), 2)
        self.assertEqual((await self.save('counts', {'expected_revision': 0, 'day': '2026-05-14', 'lots': [{'mixed_on': '2026-05-11', 'small': 1, 'large': 1}]})).status_code, 422)

    async def test_the_database_keeps_every_revision_and_opens_to_nobody_else(self):
        await self.migrate(); await self.save('settings', {'expected_revision': 0, 'settings': SETTINGS})
        for sql in ("UPDATE prep_inventory.dough_settings SET actor='x'", 'DELETE FROM prep_inventory.dough_settings', 'TRUNCATE prep_inventory.dough_settings', 'TRUNCATE prep_inventory.dough_counts'):
            with self.subTest(sql), self.assertRaises(self.pg.PostgresError): await self.c.execute(sql)
        # A login that can't open the schema, or can only read, gets the page without saving instead of an error.
        await self.c.execute('DROP ROLE IF EXISTS dough_reader'); await self.c.execute('CREATE ROLE dough_reader')
        try:
            for grant in (None, 'GRANT USAGE ON SCHEMA prep_inventory TO dough_reader', 'GRANT SELECT ON prep_inventory.dough_settings, prep_inventory.dough_counts TO dough_reader'):
                if grant: await self.c.execute(grant)
                async with self.c.transaction(): await self.c.execute('SET LOCAL ROLE dough_reader'); self.assertFalse(await dough.installed(self.c), grant)
        finally: await self.c.execute('DROP OWNED BY dough_reader'); await self.c.execute('DROP ROLE dough_reader')
        self.assertTrue(await dough.installed(self.c))
        for role in ('anon', 'authenticated', 'service_role'):
            for table in ('dough_settings', 'dough_counts'):
                self.assertFalse(await self.c.fetchval('SELECT has_table_privilege($1, $2, $3)', role, f'prep_inventory.{table}', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE'), (role, table))

    async def test_undo_keeps_what_was_saved_and_can_run_twice(self):
        undo = UNDO.read_text(encoding='utf-8')
        tables = lambda: self.c.fetch("SELECT relname FROM pg_class WHERE relnamespace='prep_inventory'::regnamespace AND relkind='r' ORDER BY 1")
        await self.c.execute(undo); self.assertEqual(await tables(), [], 'nothing to undo is not an error')
        await self.migrate(); await self.c.execute(undo); self.assertEqual(await tables(), [], 'empty tables go')
        await self.migrate(); await self.save('settings', {'expected_revision': 0, 'settings': SETTINGS})
        await self.c.execute(undo); await self.c.execute(undo)
        (kept,), = [tuple(r) for r in await tables()]
        self.assertRegex(kept, r'^dough_settings_kept_\d{14}$')
        self.assertEqual(await self.c.fetchval(f'SELECT count(*) FROM prep_inventory.{kept}'), 1)
        with self.assertRaises(self.pg.PostgresError): await self.c.execute(f'DELETE FROM prep_inventory.{kept}')
        page = await self.page(); self.assertEqual((page['can_save'], page['settings']['revision']), (False, 0), 'the page still opens')
        await self.migrate(); self.assertEqual((await self.page())['settings']['revision'], 0)
        names = {r['indexname'] for r in await self.c.fetch("SELECT indexname FROM pg_indexes WHERE schemaname='prep_inventory' AND tablename='dough_settings'")}
        self.assertEqual(names, {'dough_settings_pkey', 'dough_settings_request_key_key', 'dough_settings_store_id_revision_key'})
        self.assertEqual((await self.save('settings', {'expected_revision': 0, 'settings': SETTINGS})).json()['revision'], 1)


if __name__ == '__main__': unittest.main()
