"""Nightly count status on the Managers page: which prep flows were counted on a night, and by whom. Read only.
Invented names only."""
import os
import unittest
from datetime import date, datetime, timedelta, timezone
from uuid import uuid4

import httpx
from fastapi import APIRouter, FastAPI

import night_count_status as status
import server

NIGHT = '2026-10-07'


class StatusModelTests(unittest.TestCase):
    def test_salad_bar_is_only_a_flow_where_the_store_has_one(self):
        self.assertEqual(status.flows('berts'), ['bulk', 'daily', 'salad'])
        self.assertEqual(status.flows('rudds'), ['bulk', 'daily'])


import test_prep_day_tasks as day


@unittest.skipUnless(os.getenv('NATIVE_PURCHASE_TEST_DSN'), 'Disposable PostgreSQL required')
class NightCountStatusDatabaseTests(day.PrepDayTaskTests):
    # Reuse the dated-draft fixture (one Bert's item planned on the Daily flow) without re-running its tests.
    for _name in [n for n in dir(day.PrepDayTaskTests) if n.startswith('test_')]:
        locals()[_name] = None
    del _name

    async def status(self, store='berts', night=NIGHT, client=None):
        return await (client or self.catalog).get(f'/api/pg/purchases/{store}/night-count-status/{night}')

    async def read(self, store='berts', night=NIGHT):
        r = await self.status(store, night); self.assertEqual(r.status_code, 200, r.text)
        return {f['track']: f for f in r.json()['flows']}

    async def count(self, track=None, at='22:00', by='tester', kind='initial', predecessor=None, lines=0, store='berts', night=NIGHT, not_counted=None, later=None, checks=None):
        """A nightly count written directly, as a night manager's session or a manager would save it (lines: 0 or 1, the fixture has one item)."""
        event = uuid4()
        body = {**({'body': {'track': track}} if track else {}), **({'not_counted': not_counted} if not_counted else {}), **({'counted_later': later} if later else {}), **({'checks': checks} if checks else {})}
        async with self.pool.acquire() as c, c.transaction():
            await c.execute('SET LOCAL session_replication_role = replica')
            prior = await c.fetchrow('SELECT root_id, revision FROM prep_inventory.observations WHERE id=$1', predecessor) if predecessor else None
            await c.execute('''INSERT INTO prep_inventory.observations(id,store_id,purpose,root_id,predecessor_id,revision,kind,performed_at,business_date,timezone_name,
                reason,review_snapshot,review_hash,recorded_by,request_key,request_fingerprint)
                VALUES($1,$8,'count',$2,$3,$4,$5,($6::date + $7::time) AT TIME ZONE 'America/New_York',$6,'America/New_York','Invented nightly count',$9::jsonb,
                $12,$10,$11,$12)''', event, prior['root_id'] if prior else event, predecessor, prior['revision'] + 1 if prior else 1, kind, date.fromisoformat(night),
                datetime.strptime(at, '%H:%M').time(), store, body, by, uuid4(), b'\x01' * 32)
            for n in range(1, lines + 1):
                await c.execute('''INSERT INTO prep_inventory.count_observations(event_id,store_id,line_number,product_id,product_version_id,profile_id,base_unit,
                    quantity,factor,base_quantity,evidence) VALUES($1,$2,$3,$4,$5,$6,'lb',1,1,1,'Measured')''',
                    event, store, n, self.p['product_id'], self.p['id'], self.u['id'])
        return event

    async def test_a_whole_store_count_covers_every_flow_and_names_the_night_manager(self):
        member = await self.member('Invented Night Lead')
        empty = await self.read()
        self.assertEqual({k: v['status'] for k, v in empty.items()}, {'bulk': 'missing', 'daily': 'missing'})  # Salad Bar isn't counted yet, so it isn't missing
        self.assertEqual((empty['daily']['count'], empty['daily']['items_in_scope'], empty['bulk']['items_in_scope']), (None, 1, 0))
        walk = await self.count(by=f'member:{member}', lines=1)
        flows = await self.read()
        for flow in ('bulk', 'daily', 'salad'):
            c = flows[flow]['count']
            self.assertEqual((flows[flow]['status'], c['event_id'], c['whole_store'], c['lines'], c['counted_by'], c['corrected']),
                             ('submitted', str(walk), True, 1, 'Invented Night Lead', False))
        self.assertTrue(flows['daily']['count']['performed_at'].startswith('2026-10-08 02:00'))
        # Another night, or another store, is not this night's count.
        self.assertEqual((await self.read(night='2026-10-08'))['daily']['status'], 'missing')
        self.assertEqual((await self.read(store='rudds'))['daily']['status'], 'missing')
        self.assertNotIn('salad', await self.read(store='rudds'))

    async def test_a_flow_count_covers_only_its_flow_and_the_newest_count_wins(self):
        bulk = await self.count(track='bulk', at='21:00', lines=1)
        flows = await self.read()
        self.assertEqual({k: v['status'] for k, v in flows.items()}, {'bulk': 'submitted', 'daily': 'missing'})
        self.assertEqual((flows['bulk']['count']['whole_store'], flows['bulk']['count']['lines']), (False, 1))
        # A later whole-store walkthrough covers every flow, so it is now the Bulk flow's latest count too.
        walk = await self.count(at='23:00')
        flows = await self.read()
        self.assertEqual({k: v['count']['event_id'] for k, v in flows.items()}, {'bulk': str(walk), 'daily': str(walk), 'salad': str(walk)})
        # A Salad Bar count after that covers the Salad Bar only.
        salad = await self.count(track='salad', at='23:30')
        flows = await self.read()
        self.assertEqual((flows['salad']['count']['event_id'], flows['daily']['count']['event_id']), (str(salad), str(walk)))
        self.assertTrue(bulk)

    async def test_a_night_is_judged_by_the_plans_of_that_night(self):
        async def plan(track, active, at):
            """The next version of the one item's plan, saved at that time."""
            async with self.pool.acquire() as c, c.transaction():
                await c.execute('SET LOCAL session_replication_role = replica')
                await c.execute('''INSERT INTO prep_inventory.planning_versions SELECT (jsonb_populate_record(v, jsonb_build_object('id', gen_random_uuid(), 'revision', v.revision+1,
                    'predecessor_id', v.id, 'request_key', gen_random_uuid(), 'track', $2::text, 'active', $3::boolean, 'recorded_at', $4::timestamptz))).*
                    FROM prep_inventory.planning_versions v WHERE v.product_id=$1 ORDER BY v.revision DESC LIMIT 1''', self.p['product_id'], track, active, at)
        async with self.pool.acquire() as c, c.transaction():
            await c.execute('SET LOCAL session_replication_role = replica')
            await c.execute("UPDATE prep_inventory.planning_versions SET recorded_at=$2 WHERE product_id=$1", self.p['product_id'], datetime(2026, 10, 1, tzinfo=timezone.utc))
        then = lambda flows: {k: (v['items_in_scope'], v['items_planned_then']) for k, v in flows.items()}
        self.assertEqual(then(await self.read()), {'bulk': (0, 0), 'daily': (1, 1)})
        # Moved to Bulk at 12:30 AM the next day, store time: nobody is asked for a Daily count now, but one was due that night.
        await plan('bulk', True, datetime(2026, 10, 8, 4, 30, tzinfo=timezone.utc))
        flows = await self.read()
        self.assertEqual((then(flows), flows['daily']['status']), ({'bulk': (1, 0), 'daily': (0, 1)}, 'missing'))
        self.assertEqual(then(await self.read(night='2026-10-08')), {'bulk': (1, 1), 'daily': (0, 0)})
        # Before the item was set up, nothing was due.
        self.assertEqual(then(await self.read(night='2026-09-01')), {'bulk': (1, 0), 'daily': (0, 0)})

    async def test_items_that_could_not_be_counted_are_named_with_the_reason(self):
        await self.count('daily', lines=1, not_counted=[{'product_id': 'x', 'product_version_id': 'y', 'name': 'Invented sauce', 'reason': 'not_found'}])
        await self.count('bulk', at='22:10')
        flows = await self.read()
        self.assertEqual(flows['daily']['count']['not_counted'], [{'product_id': 'x', 'name': 'Invented sauce', 'reason': 'not_found'}])
        self.assertEqual((flows['bulk']['count']['not_counted'], flows['bulk']['count']['checks']), ([], []))

    async def test_an_odd_number_shows_what_was_asked_and_the_answer(self):
        asked = {'product_id': 'x', 'name': 'Invented sauce', 'asked': 'last', 'counted': '52', 'compared_with': '14.5', 'base_unit': 'qt', 'answer': 'right'}
        await self.count('daily', lines=1, checks=[asked | {'zone_code': 'line'}])
        self.assertEqual((await self.read())['daily']['count']['checks'], [asked])

    async def test_a_missed_item_counted_the_next_morning_leaves_the_closers_name(self):
        member = await self.member('Invented Night Lead')
        first = await self.count('daily', by=f'member:{member}', lines=1, not_counted=[{'product_id': 'x', 'product_version_id': 'y', 'name': 'Invented sauce', 'reason': 'not_found'}])
        await self.count('daily', kind='replacement', predecessor=first, lines=1, by='tester',
                         later=[{'product_id': 'x', 'name': 'Invented sauce', 'counted_at': '2026-10-08T06:10:00-04:00', 'was': 'not_found'}],
                         checks=[{'product_id': k, 'name': 'Invented', 'asked': 'par', 'counted': '9', 'compared_with': '4', 'base_unit': 'qt', 'answer': 'right'} for k in ('x', 'z')])
        count = (await self.read())['daily']['count']
        self.assertEqual((count['counted_by'], count['not_counted'], count['counted_later']),
                         ('Invented Night Lead', [], [{'name': 'Invented sauce', 'counted_at': '2026-10-08T06:10:00-04:00'}]))
        self.assertEqual([c.get('later') for c in count['checks']], [True, None])     # that answer is the morning's, not the closer's

    async def test_superseded_and_void_counts_are_ignored(self):
        first = await self.count(track='daily', at='21:00', lines=1)
        fixed = await self.count(track='daily', at='21:00', kind='replacement', predecessor=first, lines=1)
        flows = await self.read()
        self.assertEqual((flows['daily']['count']['event_id'], flows['daily']['count']['corrected']), (str(fixed), True))
        await self.count(track='daily', at='21:00', kind='void', predecessor=fixed)
        self.assertEqual((await self.read())['daily']['status'], 'missing')

    async def test_a_count_through_the_count_sheet_names_no_login_id_or_email(self):
        saved = await self.prep_count(stamp=f'{NIGHT}T22:00:00-04:00')
        r = await self.status(); self.assertEqual(r.status_code, 200, r.text)
        daily = {f['track']: f for f in r.json()['flows']}['daily']['count']
        self.assertEqual((daily['event_id'], daily['whole_store'], daily['lines'], daily['counted_by']), (saved['id'], True, 1, 'Manager login'))
        self.assertNotIn('@', r.text); self.assertNotIn(saved['recorded_by'], r.text)
        # A login table that keeps a display name shows it instead.
        async with self.pool.acquire() as c:
            if await c.fetchval("SELECT to_regclass('public.app_users') IS NULL"):
                await c.execute('CREATE TABLE public.app_users(id text PRIMARY KEY, email text, password_hash text, role text)')
            await c.execute('ALTER TABLE public.app_users ADD COLUMN display_name text')
            await c.execute('''INSERT INTO public.app_users(id,email,password_hash,role,display_name) VALUES($1,'gm@example.invalid','not-a-real-hash','manager','Invented GM')
                ON CONFLICT (id) DO UPDATE SET display_name='Invented GM' ''', saved['recorded_by'])
        self.assertEqual((await self.read())['daily']['count']['counted_by'], 'Invented GM')
        # A staff member removed from the roster is still not shown by id.
        gone = uuid4(); await self.count(track='bulk', at='23:00', by=f'member:{gone}')
        r = await self.status()
        self.assertEqual({f['track']: f for f in r.json()['flows']}['bulk']['count']['counted_by'], 'Staff member no longer on the roster')
        self.assertNotIn(str(gone), r.text)

    async def test_night_manager_sessions_cannot_read_it(self):
        member = await self.member('Invented Night Lead')
        await self.count(by=f'member:{member}')
        token = server._sign({'sub': f'member:{member}', 'email': f'member:{member}', 'role': 'staff', 'kind': 'staff', 'sid': str(uuid4()), 'store': 'berts',
                              'duty': 'night_manager', 'exp': int((datetime.now(timezone.utc) + timedelta(hours=1)).timestamp())})
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=server.app), base_url='http://test', headers={'Authorization': 'Bearer ' + token}) as staff:
            # The app's access check refuses a staff session here (401 for this invented session, 403 for a live one).
            self.assertIn((await self.status(client=staff)).status_code, (401, 403))
        # Even where a store's access check let a staff session through, this read refuses it.
        async def lenient(request, store_id): return f'member:{member}', self.pool
        router = APIRouter(); status.install_routes(router, lenient); app = FastAPI(); app.include_router(router)
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://test') as client:
            r = await client.get(f'/berts/night-count-status/{NIGHT}')
            self.assertEqual(r.status_code, 403, r.text); self.assertNotIn('Invented Night Lead', r.text)

    async def test_before_the_count_tables_exist_it_says_so(self):
        async def ready(request, store_id): return 'tester', self.pool
        router = APIRouter(); status.install_routes(router, ready); app = FastAPI(); app.include_router(router)
        async with self.pool.acquire() as c:
            await c.execute('ALTER TABLE prep_inventory.count_observations RENAME TO count_observations_hidden')
        try:
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://test') as client:
                self.assertEqual((await client.get(f'/berts/night-count-status/{NIGHT}')).status_code, 503)
        finally:
            async with self.pool.acquire() as c:
                await c.execute('ALTER TABLE prep_inventory.count_observations_hidden RENAME TO count_observations')

    async def member(self, name, store='berts'):
        async with self.pool.acquire() as c:
            return await c.fetchval('INSERT INTO staff_members(store_id,name) VALUES($1,$2) RETURNING id', store, name)
