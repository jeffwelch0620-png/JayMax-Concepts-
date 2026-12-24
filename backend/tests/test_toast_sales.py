"""Toast sales read through another project's read-only door (Jeff 2026-12-23): what is asked, what is refused,
and that the door gives the same figures as reading the tables. Every sale here is invented."""
import json
import os
import unittest
from datetime import date, datetime, timezone
from decimal import Decimal as D
from pathlib import Path
from unittest.mock import patch
from uuid import UUID, uuid4

import httpx

import analytics
import toast_sales

ROOT = Path(__file__).resolve().parents[2]
DOOR = ROOT / 'tools/ops/toast_sales_door.sql'
KEY = 'invented-door-key-' + 'x' * 32
SET = {'TOAST_SALES_URL': 'https://invented.supabase.co', 'TOAST_SALES_API_KEY': 'invented-api-key', 'TOAST_SALES_DOOR_KEY': KEY}
PLATE, SIDE = UUID(int=1), UUID(int=2)
START, END = date(2026, 11, 2), date(2026, 11, 4)
ANSWER = {'days': [{'business_date': '2026-11-01', 'orders': 9, 'net_sales': 90.50, 'discounts': 0, 'refunds': 0, 'status': 'complete', 'problems': []},
                   {'business_date': '2026-11-02', 'orders': 10, 'net_sales': 150.10, 'discounts': 1, 'refunds': 0, 'status': 'complete', 'problems': None}],
          'latest': '2026-11-04', 'covers': [{'business_date': '2026-11-02', 'quantity': 4, 'amount': 23.96}],
          'top': [{'item': str(PLATE), 'name': 'Invented Plate', 'quantity': 5, 'net_sales': 80.00}],
          'sold_by_day': [{'kind': 'item', 'business_date': '2026-11-02', 'guid': str(PLATE), 'name': 'Invented Plate', 'quantity': 5, 'amount': 80.00}],
          'open_items': 0}


class ToastSalesTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        clean = patch.dict(os.environ); clean.start(); self.addCleanup(clean.stop)
        for name in toast_sales.SETTINGS: os.environ.pop(name, None)

    def door(self, respond):
        """Answer the door's requests in this process; returns the list of requests made."""
        asked = []

        def handler(request):
            asked.append(request)
            return respond(request)
        fake = patch.object(toast_sales, '_client', lambda: httpx.AsyncClient(transport=httpx.MockTransport(handler)))
        fake.start(); self.addCleanup(fake.stop)
        return asked

    async def report(self): return await toast_sales.for_report('berts', START, END, [SIDE])

    async def test_without_settings_this_servers_own_database_is_read(self):
        asked = self.door(lambda r: httpx.Response(500))
        self.assertFalse(toast_sales.linked())
        self.assertIsNone(await self.report())
        self.assertIsNone(await toast_sales.for_menu('berts', START, END))
        self.assertIsNone(await toast_sales.for_change('berts', 'item', PLATE))
        self.assertEqual(asked, [])

    async def test_a_report_is_one_request_with_the_key_in_a_header_and_never_in_the_address(self):
        os.environ.update(SET)
        asked = self.door(lambda r: httpx.Response(200, json=ANSWER))
        source = await self.report()
        self.assertIsNone(await source.problem())
        self.assertEqual(len(asked), 1)
        self.assertEqual((asked[0].method, str(asked[0].url)), ('POST', 'https://invented.supabase.co/rest/v1/rpc/jmax_toast_sales_read'))
        self.assertEqual((asked[0].headers['x-toast-door-key'], asked[0].headers['apikey']), (KEY, 'invented-api-key'))
        self.assertNotIn(KEY, asked[0].content.decode())
        body = json.loads(asked[0].content)
        self.assertEqual((body['p_store'], body['p_from'], body['p_to'], body['p_days_from'], body['p_modifiers']),
                         ('berts', '2026-11-02', '2026-11-04', '2026-10-30', [str(SIDE)]))

    async def test_the_answer_reads_like_database_rows(self):
        os.environ.update(SET)
        self.door(lambda r: httpx.Response(200, json=ANSWER))
        source = await self.report()
        day = (await source.days('berts', START, END))[0]
        self.assertEqual((day['business_date'], day['net_sales'], day['orders']), (START, D('150.1'), 10))
        self.assertIsInstance(day['net_sales'], D)
        sold = (await source.sold_by_day('berts', START, END, [SIDE]))[0]
        self.assertEqual((sold['guid'], sold['quantity'], sold['amount']), (PLATE, D(5), D(80)))
        now = datetime(2026, 11, 5, 14, tzinfo=timezone.utc)
        s = await analytics.sales(None, 'berts', START, END, None, now, source)  # no database connection is used
        self.assertEqual((s['totals']['net_sales'], s['latest_day'], s['stale'], s['salad_bar']['covers']), (D('150.1'), END, False, D(4)))

    async def test_any_failure_shows_no_sales_and_never_reads_this_servers_own(self):
        def broken(request): raise httpx.ConnectError('cannot reach ' + KEY)
        cases = [(SET, lambda r: httpx.Response(401, json={'message': KEY})), (SET, lambda r: httpx.Response(302, headers={'location': 'https://elsewhere.example'})),
                 (SET, lambda r: httpx.Response(200, text='not json')), (SET, lambda r: httpx.Response(200, json={'days': []})), (SET, broken)]
        # One setting alone, an empty one, or an address that isn't a Supabase project's front door.
        cases += [({name: SET[name]}, None) for name in SET] + [({**SET, 'TOAST_SALES_DOOR_KEY': ''}, None), ({'TOAST_SALES_URL': ''}, None)]
        cases += [({**SET, 'TOAST_SALES_URL': url}, None) for url in (
            'http://invented.supabase.co', 'https://invented.supabase.co.example.com', 'https://a:b@invented.supabase.co', 'https://invented.supabase.co/x',
            'https://invented.supabase.co:8443', 'https://invented.supabase.co?x=1', 'invented.supabase.co')]
        now = datetime(2026, 11, 5, 14, tzinfo=timezone.utc)
        for settings, respond in cases:
            with self.subTest(settings=sorted(settings), url=settings.get('TOAST_SALES_URL')):
                for name in SET: os.environ.pop(name, None)
                os.environ.update(settings)
                asked = self.door(respond or (lambda r: httpx.Response(200, json=ANSWER)))
                with self.assertLogs('toast_sales', 'WARNING') as logs: source = await self.report()
                self.assertEqual(await source.problem(), 'link')
                self.assertEqual(len(asked), 1 if respond else 0)
                self.assertNotIn(KEY, ' '.join(logs.output))
                self.assertEqual(await analytics.sales(None, 'berts', START, END, None, now, source), {'available': False, 'reason': 'link'})

    async def test_an_answer_is_used_only_for_what_was_asked(self):
        os.environ.update(SET)
        self.door(lambda r: httpx.Response(200, json=ANSWER))
        source = await self.report()
        for wrong in (source.latest('rudds'), source.days('berts', date(2026, 10, 1), END), source.top('berts', START, START), source.sold('berts', START, END)):
            with self.assertRaises(LookupError): await wrong
        self.door(lambda r: httpx.Response(200, json={'was_sold': True}))
        source = await toast_sales.for_change('berts', 'item', PLATE)
        self.assertTrue(await source.was_sold('berts', 'item', PLATE))
        with self.assertRaises(LookupError): await source.was_sold('berts', 'item', SIDE)


TABLES = '''CREATE SCHEMA integrations;
CREATE TABLE integrations.toast_location_map(toast_restaurant_guid uuid PRIMARY KEY, store_id text NOT NULL UNIQUE);
CREATE TABLE integrations.toast_item_sales(toast_restaurant_guid uuid, business_date date, item_key text, item_guid uuid,
  display_name text, quantity numeric, net_amount numeric, PRIMARY KEY(toast_restaurant_guid, business_date, item_key));
CREATE TABLE integrations.toast_modifier_sales(toast_restaurant_guid uuid, business_date date, parent_item_key text, option_key text,
  option_guid uuid, display_name text, quantity numeric, amount numeric, PRIMARY KEY(toast_restaurant_guid, business_date, parent_item_key, option_key));
CREATE TABLE integrations.toast_daily_sales(store_id text, business_date date, orders integer, net_sales numeric, discounts numeric, refunds numeric,
  status text, problems text[]);
CREATE TABLE integrations.toast_employee_wages(name text, wage numeric);
INSERT INTO integrations.toast_employee_wages VALUES('Invented Person', 1);'''
CALL = '''SELECT public.jmax_toast_sales_read(p_parts=>$1::text[], p_store=>$2, p_from=>$3::date, p_to=>$4::date, p_days_from=>$5::date,
    p_modifiers=>$6::uuid[], p_kind=>$7, p_guid=>$8::uuid)::text'''


@unittest.skipUnless(os.getenv('NATIVE_PURCHASE_TEST_DSN'), 'Disposable PostgreSQL required')
class ToastDoorDatabaseTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        import asyncpg
        from urllib.parse import urlsplit
        self.pg = asyncpg
        dsn = os.environ['NATIVE_PURCHASE_TEST_DSN']; at = urlsplit(dsn)
        if at.hostname not in ('127.0.0.1', 'localhost') or not at.path.startswith('/native_purchase_test_'):
            raise RuntimeError('Refusing non-disposable/non-loopback test database')
        self.db = f'native_purchase_test_{uuid4().hex}'
        self.admin = await asyncpg.connect(dsn)
        self.made = [r for r in ('anon', 'authenticated', 'service_role') if not await self.admin.fetchval('SELECT 1 FROM pg_roles WHERE rolname=$1', r)]
        for role in self.made: await self.admin.execute(f'CREATE ROLE {role} NOLOGIN')
        await self.admin.execute(f'CREATE DATABASE {self.db}')
        self.c = await asyncpg.connect(dsn.rsplit('/', 1)[0] + '/' + self.db)
        await self.c.execute(TABLES); await self.c.execute(DOOR.read_text(encoding='utf-8'))
        await self.c.execute("INSERT INTO integrations.toast_sales_door_keys(key_sha256,used_by) VALUES(sha256(convert_to($1,'UTF8')),'test')", KEY)
        berts, rudds = uuid4(), uuid4()
        await self.c.execute('INSERT INTO integrations.toast_location_map VALUES($1,$2),($3,$4)', berts, 'berts', rudds, 'rudds')
        d1, d2 = date(2026, 11, 2), date(2026, 11, 3)
        await self.c.executemany('INSERT INTO integrations.toast_item_sales VALUES($1,$2,$3,$4,$5,$6,$7::numeric)', [
            (berts, d1, 'i1', PLATE, 'Invented Plate', 12, '120.00'), (berts, d2, 'i1', PLATE, 'Invented Plate', D('8.5'), '80.25'),
            (berts, d1, 's1', UUID(int=3), 'Salad Bar Entree', 3, '30.00'), (berts, d2, 'open:Cake', None, 'Cake', 1, '5.10'),
            (berts, date(2026, 10, 1), 'old', UUID(int=4), 'Old Plate', 1, '9.00'), (rudds, d1, 'i9', UUID(int=5), 'Other store item', 3, '900.00')])
        await self.c.executemany('INSERT INTO integrations.toast_modifier_sales VALUES($1,$2,$3,$4,$5,$6,$7,$8::numeric)', [
            (berts, d1, 'i1', 'm1', SIDE, 'Extra side', 4, '4.00'), (berts, d1, 'i1', 'm2', UUID(int=6), 'Add Salad Bar', 2, '11.98'),
            (berts, d1, 's1', 'm3', UUID(int=6), 'Add Salad Bar', 1, '0.00')])   # on a Salad Bar item: not a second cover
        await self.c.executemany('INSERT INTO integrations.toast_daily_sales VALUES($1,$2,$3,$4::numeric,$5::numeric,$6::numeric,$7,$8)', [
            ('berts', date(2026, 10, 31), 9, '90.00', '0', '0', 'complete', []), ('berts', d1, 10, '161.98', '1.00', '0', 'complete', []),
            ('berts', d2, 8, '85.35', '0', '2.00', 'needs review', ['refund without item detail']), ('rudds', d1, 3, '900.00', '0', '0', 'complete', [])])

    async def asyncTearDown(self):
        await self.c.close()
        await self.admin.execute(f'DROP DATABASE {self.db}')
        for role in self.made: await self.admin.execute(f'DROP ROLE {role}')
        await self.admin.close()

    async def ask(self, asked, key=KEY):
        """As the web layer calls it: the anonymous role, a read-only transaction and the request's headers."""
        async with self.c.transaction(readonly=True):
            await self.c.execute("SELECT set_config('request.headers', $1, true)", json.dumps({'x-toast-door-key': key} if key else {}))
            await self.c.execute('SET LOCAL ROLE anon')
            a = {'p_from': None, 'p_to': None, 'p_days_from': None, 'p_modifiers': [], 'p_kind': None, 'p_guid': None, **asked}
            return await self.c.fetchval(CALL, a['p_parts'], a['p_store'], *(a[k] and date.fromisoformat(a[k]) if k in ('p_from', 'p_to', 'p_days_from') else a[k]
                                         for k in ('p_from', 'p_to', 'p_days_from', 'p_modifiers', 'p_kind', 'p_guid')))

    def through_the_door(self):
        """toast_sales asks over HTTP; here the request goes to the function in this database."""
        async def handler(request):
            return httpx.Response(200, text=await self.ask(json.loads(request.content), request.headers['x-toast-door-key']))
        for p in (patch.dict(os.environ, SET), patch.object(toast_sales, '_client', lambda: httpx.AsyncClient(transport=httpx.MockTransport(handler)))):
            p.start(); self.addCleanup(p.stop)

    async def test_the_door_gives_the_same_figures_as_reading_the_tables(self):
        self.through_the_door()
        local, start, end = toast_sales.Local(self.c), date(2026, 11, 2), date(2026, 11, 4)
        self.assertIsNone(await local.problem())
        door = await toast_sales.for_report('berts', start, end, [SIDE])
        self.assertIsNone(await door.problem())
        plain = lambda rows: sorted((sorted((k, str(v)) for k, v in dict(r).items()) for r in rows), key=str)
        for name, args in (('days', (date(2026, 10, 30), end)), ('covers', (start, end)), ('top', (start, end)), ('sold_by_day', (start, end, [SIDE]))):
            with self.subTest(name):
                mine, theirs = await getattr(local, name)('berts', *args), await getattr(door, name)('berts', *args)
                self.assertTrue(mine); self.assertEqual(plain(mine), plain(theirs))
        self.assertEqual([r['name'] for r in await door.top('berts', start, end)], [r['name'] for r in await local.top('berts', start, end)])
        self.assertEqual((await door.latest('berts'), await door.open_items('berts', start, end)), (await local.latest('berts'), await local.open_items('berts', start, end)))
        self.assertEqual(sum(r['quantity'] for r in await door.covers('berts', start, end)), D(5))
        menu = await toast_sales.for_menu('berts', start, end)
        self.assertEqual(plain(await menu.sold('berts', start, end)), plain(await local.sold('berts', start, end)))
        for kind, guid in (('item', PLATE), ('item', SIDE), ('modifier', SIDE), ('item', UUID(int=5))):
            change = await toast_sales.for_change('berts', kind, guid)
            self.assertEqual(await change.was_sold('berts', kind, guid), await local.was_sold('berts', kind, guid), (kind, guid))
        now = datetime(2026, 11, 5, 14, tzinfo=timezone.utc)
        self.assertEqual(await analytics.sales(None, 'berts', start, end, None, now, door), await analytics.sales(self.c, 'berts', start, end, None, now))

    async def test_the_door_needs_its_key_and_gives_nothing_but_sales(self):
        latest = {'p_parts': ['latest'], 'p_store': 'berts'}
        self.assertEqual(json.loads(await self.ask(latest)), {'latest': '2026-11-03'})
        for key in (None, '', 'wrong', KEY + ' ', KEY.upper()):
            with self.subTest(key=bool(key)), self.assertRaises(self.pg.InsufficientPrivilegeError): await self.ask(latest, key)
        with self.assertRaises(self.pg.InsufficientPrivilegeError):   # no web request at all
            async with self.c.transaction():
                await self.c.execute('SET LOCAL ROLE anon'); await self.c.fetchval(CALL, ['latest'], 'berts', None, None, None, [], None, None)
        # The caller's role reaches no table itself, wages and the stored key hash included.
        for table in ('toast_item_sales', 'toast_daily_sales', 'toast_employee_wages', 'toast_sales_door_keys'):
            with self.subTest(table), self.assertRaises(self.pg.InsufficientPrivilegeError):
                async with self.c.transaction():
                    await self.c.execute('SET LOCAL ROLE anon'); await self.c.fetch(f'SELECT * FROM integrations.{table}')
        about = await self.c.fetchrow("SELECT provolatile::text, prosecdef, prosrc FROM pg_proc WHERE proname='jmax_toast_sales_read'")
        self.assertEqual((about['provolatile'], about['prosecdef']), ('s', True), 'STABLE: Postgres refuses a write inside it')
        for word in ('wage', 'employee', 'refund_', 'payload', 'EXECUTE '): self.assertNotIn(word, about['prosrc'])
        for role in ('authenticated', 'service_role', 'public'):
            self.assertFalse(await self.c.fetchval("SELECT has_function_privilege($1, (SELECT oid FROM pg_proc WHERE proname='jmax_toast_sales_read'), 'EXECUTE')", role), role)

    async def test_the_door_refuses_wide_ranges_unknown_parts_and_stores(self):
        good = {'p_parts': ['days'], 'p_store': 'berts', 'p_from': '2026-11-02', 'p_to': '2026-11-04', 'p_days_from': '2026-10-30'}
        self.assertEqual(len(json.loads(await self.ask(good))['days']), 3)
        for bad in ({'p_parts': ['wages']}, {'p_parts': None}, {'p_store': 'elsewhere'}, {'p_store': None}, {'p_from': None}, {'p_to': None}, {'p_days_from': None},
                    {'p_from': '2026-01-01'}, {'p_days_from': '2026-01-01'}, {'p_to': '2026-11-01'}, {'p_parts': ['was_sold']},
                    {'p_parts': ['was_sold'], 'p_kind': 'wage', 'p_guid': PLATE}):
            with self.subTest(bad=bad), self.assertRaises(self.pg.InvalidParameterValueError): await self.ask({**good, **bad})

    async def test_sample_sales_are_never_shown_as_sales(self):
        now = datetime(2026, 11, 5, 14, tzinfo=timezone.utc)
        read = lambda: analytics.sales(self.c, 'berts', date(2026, 11, 2), date(2026, 11, 4), None, now)
        self.assertTrue((await read())['available'])
        await self.c.execute("INSERT INTO integrations.toast_location_map VALUES('00000000-0000-4000-8000-0000000000b3','papa')")
        self.assertEqual(await read(), {'available': False, 'reason': 'sample_sales'})
        # The door holds to it too, for every store and part, so a server linked to such a project shows none.
        self.assertEqual(json.loads(await self.ask({'p_parts': ['latest'], 'p_store': 'berts'})), {'problem': 'sample_sales'})
        self.through_the_door()
        door = await toast_sales.for_report('berts', date(2026, 11, 2), date(2026, 11, 4), [])
        self.assertEqual(await analytics.sales(None, 'berts', date(2026, 11, 2), date(2026, 11, 4), None, now, door), {'available': False, 'reason': 'sample_sales'})
        self.assertEqual(await (await toast_sales.for_menu('berts', date(2026, 11, 2), date(2026, 11, 4))).problem(), 'sample_sales')
