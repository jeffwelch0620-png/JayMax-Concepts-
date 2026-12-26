"""New Toast buttons with no recipe behind them (Jeff 2026-12-25), on invented sales."""
import json
import os
import unittest
from datetime import date, datetime, timedelta, timezone
from unittest.mock import patch
from uuid import UUID, uuid4

import httpx
from fastapi import FastAPI, HTTPException

import new_buttons
import positions
import test_menu_portions as menu
import test_toast_sales as door
import toast_sales

TODAY = date(2026, 10, 7)
OLD, SIZE, SPECIAL, VOIDED = (UUID(int=n) for n in (21, 22, 23, 24))


class NewButtonModelTests(unittest.IsolatedAsyncioTestCase):
    def test_the_two_ranges_meet_without_overlapping_and_fit_the_door(self):
        (a, b), (c, d) = new_buttons.windows(TODAY)
        self.assertEqual((c, d, b), (date(2026, 9, 8), TODAY, date(2026, 9, 7)))
        self.assertEqual((b - a).days + 1, new_buttons.BEFORE)
        self.assertLessEqual(max(b - a, d - c).days, 100, 'the door refuses more than 100 days')

    def test_a_match_that_starts_later_already_counts(self):
        later = [menu.row('fries', '1', date(2026, 11, 1))]
        self.assertTrue(new_buttons.matched(later, TODAY))
        self.assertTrue(new_buttons.matched([menu.row(None, '1')], TODAY))
        self.assertFalse(new_buttons.matched([menu.row('fries', '1'), menu.row('fries', '0', None, 1)], TODAY))
        self.assertFalse(new_buttons.matched([], TODAY))

    def test_missing_history_is_not_a_new_menu(self):
        now = [('item', n) for n in range(10)] + [('modifier', n) for n in range(4)]
        self.assertTrue(new_buttons.comparable(now, {('item', n) for n in range(5)}))
        self.assertFalse(new_buttons.comparable(now, {('item', n) for n in range(4)}))
        self.assertFalse(new_buttons.comparable([('modifier', n) for n in range(10)] + now[:10], set(now[:10])), 'add-ons are checked on their own')
        self.assertTrue(new_buttons.comparable(now[10:], set()), 'too few to judge by')
        addons = {('modifier', n) for n in range(10)}
        self.assertFalse(new_buttons.comparable(now[:10], set(now[:10]) | addons), 'no add-on at all sold lately, and ten used to')

    def test_only_a_complete_day_was_read_and_a_closed_day_is_one(self):
        start, at = date(2026, 10, 1), lambda hour: datetime(2026, 10, 7, hour)
        rows = [{'business_date': date(2026, 10, d), 'status': s, 'orders': n} for d, s, n in ((1, 'complete', 0), (2, 'complete', 90), (3, 'needs review', 90), (5, 'complete', 90), (7, 'complete', 90))]
        sold = {date(2026, 10, d) for d in (2, 3, 5, 7)}; have = new_buttons.complete(rows, sold)
        self.assertEqual(have, {date(2026, 10, d) for d in (1, 2, 5, 7)}, 'closed on the 1st')
        self.assertEqual(new_buttons.complete(rows, sold - {date(2026, 10, 5)}), {date(2026, 10, d) for d in (1, 2, 7)}, 'orders and no items behind them')
        late = new_buttons.analytics.SALES_DUE_HOUR
        self.assertEqual(new_buttons.not_read(rows, have, start, at(late)), [date(2026, 10, d) for d in (3, 4, 6)], 'today is never due')
        self.assertEqual(new_buttons.not_read(rows, have, start, at(late - 1)), [date(2026, 10, d) for d in (3, 4)], "yesterday isn't due before the morning sync")
        early = rows + [{'business_date': date(2026, 10, 6), 'status': 'needs review'}]
        self.assertEqual(new_buttons.not_read(early, have, start, at(late - 1)), [date(2026, 10, d) for d in (3, 4, 6)], 'it came in, and incomplete')

    async def test_it_is_off_with_analytics_and_only_for_those_who_see_it(self):
        def authorize(request, store, write, require=None):
            if request.headers['x-position'] not in positions.PERMISSIONS[require]: raise HTTPException(403, positions.DENIED[require])
        app = FastAPI(); app.include_router(new_buttons.create_router(lambda: None, lambda s: None, authorize))
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://test') as client:
            for flag, position, status in (('false', 'OWN', 503), ('true', 'KM', 403)):
                with patch.dict(os.environ, {'ANALYTICS_ENABLED': flag}):
                    self.assertEqual((await client.get('/api/pg/new-toast-buttons/berts', headers={'x-position': position})).status_code, status)


@unittest.skipUnless(os.getenv('NATIVE_PURCHASE_TEST_DSN'), 'Disposable PostgreSQL required')
class NewButtonDatabaseTests(menu.observations.PrepObservationTests):
    for _name in [n for n in dir(menu.observations.PrepObservationTests) if n.startswith('test_')]:
        locals()[_name] = None
    del _name

    async def asyncSetUp(self):
        await super().asyncSetUp()
        clean = patch.dict(os.environ); clean.start(); self.addCleanup(clean.stop)
        for name in toast_sales.SETTINGS: os.environ.pop(name, None)
        await menu.install_portions(self)
        async with self.pool.acquire() as c:
            await c.execute("""ALTER TABLE integrations.toast_daily_sales ADD orders integer DEFAULT 0, ADD net_sales numeric DEFAULT 0,
                ADD discounts numeric DEFAULT 0, ADD refunds numeric DEFAULT 0, ADD problems text[] DEFAULT '{}'""")
            here = await c.fetchval("SELECT toast_restaurant_guid FROM integrations.toast_location_map WHERE store_id='berts'")
            # The fixture's plate, tea and side first sold Oct 5. The old button sold in August too.
            await c.executemany('INSERT INTO integrations.toast_item_sales VALUES($1,$2,$3,$4,$5,$6,$7)', [
                (here, date(2026, 8, 1), 'i5', OLD, 'Invented Burger', 9, 90), (here, date(2026, 10, 5), 'i5', OLD, 'Invented Burger', 9, 90),
                (here, date(2026, 10, 6), 'i6', SPECIAL, 'Invented Special', 1, 10), (here, date(2026, 10, 6), 'i7', VOIDED, 'Voided item', 0, 0)])
            await c.executemany('INSERT INTO integrations.toast_modifier_sales VALUES($1,$2,$3,$4,$5,$6,$7,$8)', [
                (here, date(2026, 10, 6), 'i5', 'm5', SIZE, 'Large', 40, 0)])
            await self.earlier(c, new_buttons.ENOUGH)
            await self.lately(c)
        app = FastAPI()
        app.include_router(new_buttons.create_router(lambda: self.pool, lambda s: None, lambda *a, **k: 'usr_gm',
                                                     clock=lambda: datetime(2026, 10, 7, 14, tzinfo=timezone.utc)))
        self.client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://test')
        self.addAsyncCleanup(self.client.aclose)

    async def earlier(self, c, days, first=date(2026, 8, 1)):
        await c.execute("DELETE FROM integrations.toast_daily_sales WHERE business_date < '2026-09-08'")
        await c.executemany("INSERT INTO integrations.toast_daily_sales VALUES('berts',$1,'complete')",
                            [(first + timedelta(days=n),) for n in range(days)])

    async def lately(self, c, day=None, status=None):
        """Every recent day in and complete, but for one day: another status, or no row at all."""
        await c.execute("DELETE FROM integrations.toast_daily_sales WHERE business_date >= '2026-09-08'")
        await c.executemany("INSERT INTO integrations.toast_daily_sales VALUES('berts',$1,$2)",
                            [(d, status if d == day else 'complete') for d in (date(2026, 9, 8) + timedelta(days=n) for n in range(29)) if d != day or status])

    async def read(self, store='berts'):
        answer = await self.client.get(f'/api/pg/new-toast-buttons/{store}')
        self.assertEqual(answer.status_code, 200, answer.text)
        return answer.json()

    def names(self, answer): return [(b['kind'], b['name']) for b in answer['buttons']]

    async def test_only_new_unmatched_buttons_show_and_matching_one_clears_it(self):
        first = await self.read()
        self.assertEqual((first['available'], first['since'], first['days'], first['days_not_read']), (True, '2026-09-08', 30, []))
        # Most sold first; the size choice is a modifier. The burger is old, the voided item never really sold.
        self.assertEqual(self.names(first), [('modifier', 'Large'), ('item', 'Invented Tea'), ('item', 'Invented Plate'), ('modifier', 'Extra side'), ('item', 'Invented Special')])
        self.assertEqual((await menu.set_portion(self, menu.ITEM, ['1.5'], 'item', 'Invented Plate', None, 'OWN')).status_code, 200)
        self.assertEqual((await menu.set_portion(self, menu.DRINK, (), 'item', 'Invented Tea', None, 'OWN', no_prep=True)).status_code, 200)
        self.assertEqual((await menu.set_portion(self, SIZE, ['0.1'], 'modifier', 'Large', None, 'OWN', effective_from='2026-12-01')).status_code, 200)
        self.assertEqual(self.names(await self.read()), [('modifier', 'Extra side'), ('item', 'Invented Special')])
        # Taking the portions away puts it back: it has no recipe again.
        self.assertEqual((await menu.set_portion(self, menu.ITEM, (), 'item', 'Invented Plate', None, 'OWN')).status_code, 200)
        self.assertIn(('item', 'Invented Plate'), self.names(await self.read()))

    async def test_through_the_door_it_reads_the_same(self):
        here, asked = await self.read(), []

        async def answer(request):
            a = json.loads(request.content); asked.append(a)
            start, end = date.fromisoformat(a['p_from']), date.fromisoformat(a['p_to'])
            async with self.pool.acquire() as c:
                local = toast_sales.Local(c)
                rows = {'sold': await local.sold(a['p_store'], start, end), 'days': await local.days(a['p_store'], start, end),
                        'sold_by_day': await local.sold_by_day(a['p_store'], start, end, a['p_modifiers'])}
            return httpx.Response(200, text=json.dumps({k: [dict(r) for r in v] for k, v in rows.items()}, default=str))
        with patch.dict(os.environ, door.SET), patch.object(toast_sales, '_client', lambda: httpx.AsyncClient(transport=httpx.MockTransport(answer))):
            self.assertEqual(await self.read(), here)
            self.assertEqual([(a['p_from'], a['p_to']) for a in sorted(asked, key=lambda a: a['p_from'])], [('2026-06-30', '2026-09-07'), ('2026-09-08', '2026-10-07')])
            self.assertTrue(all(a['p_parts'] == ['sold', 'days', 'sold_by_day'] and a['p_modifiers'] == [] and a['p_days_from'] == a['p_from'] for a in asked))
        with patch.dict(os.environ, door.SET), patch.object(toast_sales, '_client', lambda: httpx.AsyncClient(transport=httpx.MockTransport(lambda r: httpx.Response(500)))):
            down = await self.read()
            self.assertEqual((down['available'], down['reason']), (False, 'link'), 'a link that is down never reads as no new buttons')

    async def test_too_few_earlier_days_says_it_cannot_tell(self):
        # A store whose first day is Aug 12: 27 days before the recent ones. And one that began ten days ago: nothing is missing.
        async with self.pool.acquire() as c: await self.earlier(c, new_buttons.ENOUGH - 1, date(2026, 8, 12))
        soon = {'available': False, 'reason': 'too_soon', 'days_not_read': [], 'store_id': 'berts'}
        self.assertEqual(await self.read(), {**soon, 'earlier_days_not_read': 43})
        async with self.pool.acquire() as c: await c.execute("DELETE FROM integrations.toast_daily_sales WHERE business_date<'2026-09-28'")
        self.assertEqual(await self.read(), {**soon, 'earlier_days_not_read': 70})
        # The import failing since that first day is not the same thing.
        async with self.pool.acquire() as c: await c.execute("UPDATE integrations.toast_daily_sales SET status='failed'")
        answer = await self.read(); self.assertEqual((answer['reason'], len(answer['days_not_read'])), ('too_soon', 9))
        async with self.pool.acquire() as c: await c.execute('DROP TABLE prep_inventory.menu_portions CASCADE')
        self.assertEqual((await self.read())['reason'], 'migration')

    async def test_an_earlier_day_that_failed_or_needs_review_is_not_history(self):
        for status in ('needs review', 'failed'):
            async with self.pool.acquire() as c:
                await self.earlier(c, new_buttons.ENOUGH)
                await c.execute("UPDATE integrations.toast_daily_sales SET status=$1 WHERE business_date='2026-08-03'", status)
            answer = await self.read(); self.assertEqual((answer['reason'], answer['earlier_days_not_read']), ('history', 43), status)
        # 27 complete days, then an outage: the days on file go back far enough, so it isn't a new store.
        async with self.pool.acquire() as c: await self.earlier(c, new_buttons.ENOUGH - 1)
        self.assertEqual((await self.read())['reason'], 'history')

    async def test_day_totals_with_no_items_behind_them_are_said(self):
        async with self.pool.acquire() as c:
            here = await c.fetchval("SELECT toast_restaurant_guid FROM integrations.toast_location_map WHERE store_id='berts'")
            await c.executemany("INSERT INTO integrations.toast_item_sales VALUES($1,'2026-10-06',$2,$3,'Invented',1,1)", [(here, f'n{n}', UUID(int=100 + n)) for n in range(12)])
        self.assertEqual((await self.read())['reason'], 'history')
        # A recent day with orders and no items on file: the total came in, the items didn't.
        async with self.pool.acquire() as c:
            await c.execute("DELETE FROM integrations.toast_item_sales WHERE item_key LIKE 'n%'")
            await c.execute("UPDATE integrations.toast_daily_sales SET orders=80 WHERE business_date IN ('2026-10-04','2026-10-05')")
        self.assertEqual((await self.read())['days_not_read'], ['2026-10-04'], 'the 5th has items')

    async def test_recent_days_not_read_are_named_and_never_read_as_none(self):
        for status in (None, 'needs review', 'failed'):
            async with self.pool.acquire() as c: await self.lately(c, date(2026, 10, 4), status)
            answer = await self.read()
            self.assertEqual((answer['available'], answer['days_not_read']), (True, ['2026-10-04']), status)
            self.assertIn(('item', 'Invented Special'), self.names(answer), 'what was found is still new')
        # The import stopped three weeks ago: the old button is all that sold since, and that isn't "no new buttons".
        async with self.pool.acquire() as c:
            await c.execute("DELETE FROM integrations.toast_daily_sales WHERE business_date > '2026-09-14'")
            for table in ('toast_item_sales', 'toast_modifier_sales'): await c.execute(f"DELETE FROM integrations.{table} WHERE business_date > '2026-09-14'")
            here = await c.fetchval("SELECT toast_restaurant_guid FROM integrations.toast_location_map WHERE store_id='berts'")
            await c.execute("INSERT INTO integrations.toast_item_sales VALUES($1,'2026-09-10','i5',$2,'Invented Burger',9,90)", here, OLD)
        answer = await self.read()
        self.assertEqual((answer['buttons'], len(answer['days_not_read']), answer['days_not_read'][0]), ([], 22, '2026-09-15'))
        async with self.pool.acquire() as c: await c.execute("UPDATE integrations.toast_daily_sales SET status='failed' WHERE business_date > '2026-09-07'")
        answer = await self.read()
        self.assertEqual((answer['available'], answer['reason'], len(answer['days_not_read'])), (False, 'behind', 29))

    async def test_a_closed_day_is_a_day_read(self):
        # Complete with no orders, as the sales page takes a closed day: the list is whole.
        async with self.pool.acquire() as c:
            self.assertFalse(await c.fetchval("SELECT EXISTS(SELECT 1 FROM integrations.toast_item_sales WHERE business_date='2026-10-04')"))
        self.assertEqual((await self.read())['days_not_read'], [])

    async def test_a_month_known_to_have_no_orders_is_none_and_a_gap_in_it_is_not(self):
        async with self.pool.acquire() as c:
            for table in ('toast_item_sales', 'toast_modifier_sales'): await c.execute(f"DELETE FROM integrations.{table} WHERE business_date >= '2026-09-08'")
        answer = await self.read(); self.assertEqual((answer['available'], answer['buttons'], answer['days_not_read']), (True, [], []))
        for change in ("status='failed'", 'orders=NULL', 'orders=80'):
            async with self.pool.acquire() as c:
                await self.lately(c); await c.execute(f"UPDATE integrations.toast_daily_sales SET {change} WHERE business_date='2026-09-20'")
            answer = await self.read(); self.assertEqual((answer['available'], answer['reason'], answer['days_not_read']), (False, 'behind', ['2026-09-20']), change)
