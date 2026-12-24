"""Prep amounts suggested from sales, beside the pars on the Bulk prep sheet. Every number here is invented."""
import os
import unittest
from datetime import date
from decimal import Decimal as D
from uuid import uuid4

from pydantic import ValidationError

import bulk_forecast as forecast

SALES = ['1000', '1000', '1000', '1000', '2000', '2000', '1000']  # Monday first
FRIDAY, TUESDAY = date(2026, 10, 9), date(2026, 10, 6)
FRI, SAT, SUN, MON = '2026-10-09', '2026-10-10', '2026-10-11', '2026-10-12'


def body(**more):
    return dict(sales_through='2026-10-08', source='Invented sales', sales=SALES, toast={}, closed=[],
                items=[dict(name='Item', unit='lb', daily=['1', '2', '3', '4', '5', '6', '7'])]) | more


class ForecastModelTests(unittest.TestCase):
    def days(self, toast=None, closed=(), typed=None, day=FRIDAY):
        return forecast.day_plan(day, SALES, toast or {}, closed, typed or {})

    def test_a_run_covers_the_same_days_as_its_par(self):
        self.assertEqual([d['date'] for d in self.days()], [date.fromisoformat(d) for d in (FRI, SAT, SUN, MON)])
        self.assertEqual([d['date'].day for d in self.days(day=TUESDAY)], [6, 7, 8])

    def test_toast_goes_in_the_math_at_a_marked_difference_either_way_and_never_drives_it_alone(self):
        for toast, factor, status in ((None, '1', 'own'), ('2380', '1', 'close'), ('1620', '1', 'close'),
                                      ('2400', '1.1', 'toast'), ('1600', '0.9', 'toast'), ('3000', '1.25', 'toast'),
                                      ('4000', '1.5', 'toast'), ('1000', '0.75', 'toast'),
                                      # More than double or less than half reads as a typing mistake: shown, not used.
                                      ('4001', '1', 'check'), ('20', '1', 'check')):
            with self.subTest(toast=toast):
                self.assertEqual(forecast.day_factor(D(2000), D(toast) if toast else None), (D(factor), status))

    def test_only_the_day_toast_differs_on_changes(self):
        fri, sat, sun, mon = self.days({FRI: '2000', SAT: '3000'})
        self.assertEqual([(d['factor'], d['status']) for d in (fri, sat, sun)], [(D(1), 'close'), (D('1.25'), 'toast'), (D(1), 'own')])
        self.assertEqual((sat['own'], sat['forecast'], sat['used'], sat['difference']), (D(2000), D(3000), D(2500), 50))
        self.assertEqual(self.days({SAT: '1500'})[1]['difference'], -25)

    def test_a_closed_day_needs_nothing_and_a_typed_forecast_wins(self):
        fri = self.days({FRI: '3000'}, closed=[FRI])[0]
        self.assertEqual((fri['factor'], fri['used'], fri['status']), (D(0), D(0), 'closed'))
        typed = self.days({FRI: '3000'}, closed=[SAT], typed={FRI: '0', SAT: '2600'})
        self.assertEqual([d['status'] for d in typed[:2]], ['closed', 'typed'])
        self.assertEqual(typed[1]['factor'], D('1.15'))
        self.assertEqual(self.days(typed={SAT: '2100'})[1]['status'], 'close')

    def test_a_weekday_the_store_never_opens_is_closed(self):
        shut = SALES[:6] + ['0']
        plan = lambda **k: forecast.day_plan(FRIDAY, shut, k.get('toast', {}), (), k.get('typed', {}))[2]
        self.assertEqual((plan()['status'], plan()['factor'], plan()['difference']), ('closed', D(0), None))
        # Opening on it anyway: there is no average to compare with, so the day says to check it.
        self.assertEqual((plan(typed={SUN: '900'})['status'], plan(toast={SUN: '900'})['difference']), ('check', None))
        forecast.LoadIn(**body(sales=shut))

    def test_need_adds_up_the_open_days(self):
        days = self.days({SAT: '3000'}, closed=[SUN])
        daily = [D(n) for n in range(1, 8)]
        # Friday 5 + Saturday 6 x 1.25 + Sunday closed + Monday 1.
        self.assertEqual(forecast.item_need(daily, None, None, days), D('13.5'))
        # The part that doesn't move with sales (2 a day here) keeps its size, but not on a closed day.
        self.assertEqual(forecast.item_need(daily, [D(2)] * 7, None, days), D(5) + 2 + 4 * D('1.25') + D(1))
        # An item that only keeps three days is made for three.
        self.assertEqual(forecast.item_need(daily, None, 3, days), D('12.5'))
        # Closed on the first day, its three days start when the store opens.
        self.assertEqual(forecast.item_need(daily, None, 3, self.days(closed=[FRI])), D(6) + D(7) + D(1))
        self.assertEqual(forecast.item_need(daily, None, 3, self.days(closed=[FRI, SAT, SUN, MON])), D(0))

    def test_make_is_need_less_on_hand_in_whole_batches(self):
        line = {'on_hand_base_quantity': '20', 'batch_base_yield': '10'}
        self.assertEqual(forecast.to_make(D(45), line), (D(25), D(3)))
        self.assertEqual(forecast.to_make(D(15), line), (D(0), D(0)))
        # Dust from the averages never adds a batch.
        self.assertEqual(forecast.to_make(D('30.00000000001'), line), (D(10), D(1)))
        for missing in (None, line | {'on_hand_base_quantity': None}):
            self.assertEqual(forecast.to_make(D(45), missing), (None, None))
        self.assertEqual(forecast.to_make(D(45), line | {'batch_base_yield': None}), (D(25), None))

    def test_a_unit_changed_since_the_load_is_said(self):
        line = {'base_unit': 'lb', 'source_unit': 'bucket', 'factor': '20.0'}
        self.assertIsNone(forecast.unit_issue(line, 'lb', 'bucket', D(20)))
        for loaded in (('each', 'bucket', D(20)), ('lb', 'lb', D(1)), ('lb', 'bucket', D(25))):
            self.assertIn('unit changed', forecast.unit_issue(line, *loaded))
        # Nothing to compare with: no line this run, or one waiting for review.
        self.assertIsNone(forecast.unit_issue(None, 'lb', 'lb', D(1)))
        self.assertIsNone(forecast.unit_issue(line | {'source_unit': None, 'factor': None}, 'lb', 'lb', D(1)))

    def test_a_file_is_refused_when_it_cant_be_right(self):
        forecast.LoadIn(**body())
        item = body()['items'][0]
        for bad in (body(sales=SALES[:6]), body(sales=['-1'] + SALES[1:]), body(sales=['0'] * 7), body(toast={FRI: '0'}), body(toast={'Friday': '5'}), body(items=[]),
                    body(items=[item, item | {'name': 'ITEM '}]), body(items=[item | {'daily': ['1'] * 6}]), body(items=[item | {'daily': ['-1'] * 7}]),
                    body(items=[item | {'daily': ['NaN'] * 7}]), body(items=[item | {'fixed': ['9'] * 7}]), body(items=[item | {'cover_days': 0}]), body(extra='x')):
            with self.assertRaises(ValidationError): forecast.LoadIn(**bad)

    def test_old_sales_are_flagged(self):
        self.assertIsNone(forecast.old_sales(date(2026, 9, 29), FRIDAY))
        self.assertIn('Sep 28', forecast.old_sales(date(2026, 9, 28), FRIDAY))


import test_bulk_prep_sheet as sheets


@unittest.skipUnless(os.getenv('NATIVE_PURCHASE_TEST_DSN'), 'Disposable PostgreSQL required')
class BulkForecastDatabaseTests(sheets.BulkPrepSheetDatabaseTests):
    """Bert's is the Bulk kitchen in this fixture and makes Rudd's Bulk; the amounts are loaded for Rudd's."""
    for _name in [n for n in dir(sheets.BulkPrepSheetDatabaseTests) if n.startswith('test_')]:
        locals()[_name] = None
    del _name

    async def asyncSetUp(self):
        await super().asyncSetUp()
        root = sheets.supply.day.recovery.counts.native.ROOT / 'migrations'
        async with self.pool.acquire() as c:
            # The daily par column, which the records' migration needs.
            for name in ('20261104_bulk_run_days.sql', '20261105_bulk_daily_pars.sql', '20261203_bulk_run_days_tue_fri.sql', '20261203_agent_issues_par_proposals.sql'):
                await c.execute((root / name).read_text(encoding='utf-8'))
        await self.pool.expire_connections()  # plans cached before the new columns
        async with self.pool.acquire() as c:
            self.name = await c.fetchval('SELECT name FROM prep_inventory.product_versions WHERE id=$1', self.requester['version'])

    def file(self, **more):
        return body(items=[dict(name=self.name, unit='lb', daily=['10'] * 7)]) | more

    async def load(self, data, key=None, store='rudds'):
        return await self.owner_client.post(f'/api/pg/purchases/{store}/bulk-forecast', json=data, headers={'Idempotency-Key': key or str(uuid4())})

    async def rows(self):
        async with self.pool.acquire() as c: return await c.fetchval('SELECT count(*) FROM prep_inventory.par_proposals')

    async def test_loaded_amounts_show_beside_the_par_and_change_nothing_else(self):
        await self.rudds_count('12')
        before = (await self.sheet()).json()
        self.assertNotIn('forecast', before['sections'][1])
        r = await self.load(self.file(toast={SAT: '3000'}, closed=[SUN])); self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual((r.json()['loaded'], r.json()['skipped']), ([self.name], []))
        after = (await self.sheet()).json(); found = after['sections'][1].pop('forecast')
        self.assertEqual(after, before)
        # Friday 10 + Saturday 12.5 + Monday 10 = 32.5 lb, less 12 on hand: one 48 lb batch.
        item = found['items'][0]
        self.assertEqual((item['product_id'], D(item['need']), item['unit'], D(item['short']), D(item['make'])),
                         (str(self.requester['product']), D('32.5'), 'lb', D('20.5'), D(1)))
        self.assertEqual([d['status'] for d in found['days']], ['own', 'toast', 'closed', 'own'])
        self.assertIsNone(found['issue'])

    async def test_no_count_shows_the_need_and_no_amount_to_make(self):
        self.assertEqual((await self.load(self.file())).status_code, 200)
        section = (await self.sheet()).json()['sections'][1]
        self.assertEqual((section['lines'], D(section['forecast']['items'][0]['need']), section['forecast']['items'][0]['make']), ([], D(40), None))

    async def test_the_newest_file_from_before_the_run_is_the_one_used(self):
        await self.load(self.file())
        await self.load(self.file(items=[dict(name=self.name, unit='lb', daily=['1'] * 7)]))
        await self.load(self.file(sales_through=FRI, items=[dict(name=self.name, unit='lb', daily=['99'] * 7)]))
        self.assertEqual(D((await self.sheet()).json()['sections'][1]['forecast']['items'][0]['need']), D(4))

    async def test_a_day_typed_as_zero_in_planning_is_closed(self):
        await self.load(self.file())
        async with self.pool.acquire() as c:
            await c.execute("INSERT INTO public.store_sales_projections(store_id,date,amount,note,entered_by) VALUES('rudds',$1,0,'Closed','tester')", date.fromisoformat(SAT))
        found = (await self.sheet()).json()['sections'][1]['forecast']
        self.assertEqual((found['days'][1]['status'], D(found['items'][0]['need'])), ('closed', D(30)))

    async def test_a_retried_load_is_saved_once_and_a_reused_key_is_refused(self):
        key = str(uuid4()); first = await self.load(self.file(), key); again = await self.load(self.file(), key)
        self.assertEqual((first.json()['replayed'], again.json()['replayed'], await self.rows()), (False, True, 1))
        self.assertEqual((await self.load(self.file(source='Other'), key)).status_code, 409)

    async def test_a_retry_says_what_was_loaded_even_after_the_list_changed(self):
        key, data = str(uuid4()), self.file(); data['items'].append(dict(name='Added later', unit='lb', daily=['1'] * 7))
        first = (await self.load(data, key)).json()
        await self.copy_to_rudds('9', identity='added-later', name='Added later')
        again = (await self.load(data, key)).json()
        self.assertEqual((again['loaded'], again['skipped']), ([self.name], first['skipped'])); self.assertEqual((len(first['skipped']), await self.rows()), (1, 1))

    async def test_a_trace_short_is_kept_so_pieces_round_up(self):
        await self.rudds_count('12'); await self.load(self.file(items=[dict(name=self.name, unit='lb', daily=['8.001'] * 7)]))
        item = (await self.sheet()).json()['sections'][1]['forecast']['items'][0]
        self.assertEqual((D(item['need']), D(item['short'])), (D('32'), D('20.004')))

    async def test_items_that_dont_match_are_named_and_a_file_with_none_is_refused(self):
        other = dict(name='Not on the list', unit='lb', daily=['1'] * 7)
        r = await self.load(self.file(items=self.file()['items'] + [other]))
        self.assertEqual(r.json()['skipped'], [{'name': 'Not on the list', 'why': "isn't on this store's Bulk list"}])
        wrong = await self.load(self.file(items=[dict(name=self.name, unit='qt', daily=['1'] * 7)]))
        self.assertEqual(wrong.status_code, 422); self.assertIn('is set up in lb', wrong.text)
        self.assertEqual(await self.rows(), 1)
        await self.copy_to_rudds('9', identity='same-name', name=self.name)
        twice = await self.load(self.file()); self.assertEqual(twice.status_code, 422); self.assertIn('matches two items', twice.text)

    async def test_only_someone_who_sets_pars_can_load(self):
        r = await self.catalog.post('/api/pg/purchases/rudds/bulk-forecast', json=self.file(), headers={'Idempotency-Key': str(uuid4())})
        self.assertEqual((r.status_code, await self.rows()), (403, 0))


if __name__ == '__main__':
    unittest.main()
