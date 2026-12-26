"""A shared staff email login's whole shift, run through the real application on a throwaway PostgreSQL with
invented data: sign in with its password, load its store, count, build the prep list, finish a batch, and be kept
out of everything else. A manager at the same store makes the same requests beside it."""
import os
import re
import unittest
from uuid import uuid4
from unittest.mock import patch
import httpx
import server
import test_native_order_receiving as fixtures
import test_staff_login as employees

PASSWORD = 'invented-password-for-tests-only'
STAFF, MANAGER = 'line@example.invalid', 'km@example.invalid'
DAY = '2027-03-06'
PRICE = '12.34'   # what the invented supplier charges
FIGURE = re.compile('cost|price|sales|pct', re.I)   # a key that names a price, a cost or sales
# Not figures: how an item is costed, whether its sales are tracked, and the period's dates (its counts sit under dishSales).
LABELS = {'costingType', 'salesTracked', 'salesPeriod'}
# What the app's location load asks for (frontend fetchState), then what the prep and count screens read.
STORE_LOAD = ('/api/state/berts', '/api/pg/items/berts', '/api/pg/dishes/berts', '/api/pg/prep/berts/state')
SCREEN_READS = (f'/api/pg/prepcount/berts/session?date={DAY}', '/api/pg/prepcount/berts/history',
                f'/api/pg/preplists/berts?date={DAY}', '/api/pg/prep-items/berts', '/api/pg/prep-overrides/berts')
OTHER_READS = ('/api/pg/invoices/berts', '/api/pg/vendors', '/api/orders/berts', '/api/vendor-contacts/berts',
               '/api/reports/berts/prep', '/api/projections/berts', '/api/ai/history/berts', '/api/ai/par-advisor/berts',
               '/api/counts/berts/history')
REFUSED = 'Staff access is limited to prep workflow'


@unittest.skipUnless(os.getenv('NATIVE_PURCHASE_TEST_DSN'), 'Disposable PG required')
class StaffLoginWorkflowTests(unittest.IsolatedAsyncioTestCase):
    asyncTearDown = fixtures.NativeOrderReceivingTests.asyncTearDown

    async def asyncSetUp(self):
        await fixtures.NativeOrderReceivingTests.asyncSetUp(self)
        for target, value in [('server.USE_PG', True), ('server.AUTH_REQUIRED', True), ('server.ACCOUNT_RECHECK', True),
                              ('server._account_cache', {}), ('server._rate_buckets', {}),
                              ('db_pg.pool', lambda: self.pool), ('db_auxiliary.pool', lambda: self.pool)]:
            current = patch(target, value); current.start(); self.addCleanup(current.stop)
        # A shared staff login works the prep screens a store has before the newer prep features are switched on.
        # Every switch the shift depends on is set here, so the result does not turn on what another test left behind.
        current = patch.dict(os.environ, {**{flag: 'false' for flag in
            ('PREP_BATCHES_ENABLED', 'PREP_CONTAINERS_ENABLED', 'PREP_OBSERVATIONS_ENABLED',
             'STAFF_PREP_COUNTS_ENABLED', 'PREP_PLANNING_ENABLED', 'PREP_DAY_TASKS_ENABLED')},
            'PURCHASE_IMPORT_ENABLED': 'true', 'ACTUAL_INVENTORY_ENABLED': 'true', 'CATALOG_MAPPING_ENABLED': 'true'})
        current.start(); self.addCleanup(current.stop)
        async with self.pool.acquire() as conn:
            # The shared catalog is on, as set above, so the throwaway database gets its columns.
            await conn.execute((fixtures.recovery.counts.native.ROOT / 'migrations/20261006_shared_catalog.sql').read_text())
            for login, email, role in (('usr_line', STAFF, 'staff'), ('usr_km', MANAGER, 'manager')):
                await conn.execute('INSERT INTO app_users(id,email,password_hash,role,locations) VALUES($1,$2,$3,$4,$5)',
                                   login, email, server._password_hash(PASSWORD), role, ['berts'])
            await conn.execute("UPDATE vendor_items SET price=$1::numeric, price_source='invoice', price_updated_at=now() WHERE item_code='test_food'", PRICE)
            self.sauce = str(await conn.fetchval("INSERT INTO dishes(store_id,name,recipe_type,yield_qty,yield_uom,prep_par) VALUES('berts','Invented sauce','prep',4,'lb',15) RETURNING id"))
            await conn.execute("INSERT INTO dish_lines(dish_id,source_type,item_code,qty) VALUES($1,'item','test_food',1)", self.sauce)
            # Menu price, sales this week and a saved period's sales: there to be kept back.
            await conn.execute("INSERT INTO dishes(store_id,name,recipe_type,price,target_pct) VALUES('berts','Invented plate','menu',9.5,30)")
            sales = {'periodStart': '2027-03-01', 'periodEnd': '2027-03-07', 'dishSales': {self.sauce: 7}, 'itemCounts': {}}
            await conn.execute("INSERT INTO store_state(store_id,revision,sales_period) VALUES('berts',1,$1::jsonb) ON CONFLICT (store_id) DO UPDATE SET sales_period=EXCLUDED.sales_period", sales)
            await conn.execute("INSERT INTO reporting_periods(store_id,period_start,period_end,name,status,dish_sales,ref) VALUES('berts','2027-02-22','2027-02-28','Invented week','closed',$1::jsonb,'period_invented')", {self.sauce: 5})
        self.web = httpx.AsyncClient(transport=httpx.ASGITransport(app=server.app), base_url='http://test')
        self.addAsyncCleanup(self.web.aclose)

    async def sign_in(self, email):
        answer = await self.web.post('/api/auth/login', json={'email': email, 'password': PASSWORD})
        self.assertEqual(answer.status_code, 200, answer.text)
        return {'Authorization': 'Bearer ' + answer.json()['token']}

    async def shift(self, staff, manager):
        """The staff login counts and builds the list, the manager releases it, the staff login makes one batch."""
        session = (await self.web.get(SCREEN_READS[0], headers=staff)).json()
        entry = await self.web.post(f"/api/pg/prepcount/berts/session/{session['id']}/entry", headers=staff,
                                    json={'recipeId': self.sauce, 'onHand': 3, 'countedBy': 'Invented cook'})
        self.assertEqual(entry.status_code, 200, entry.text)
        submitted = await self.web.post(f"/api/pg/prepcount/berts/session/{session['id']}/submit", headers=staff, json={'countedBy': 'Invented cook'})
        self.assertEqual(submitted.status_code, 200, submitted.text)
        built = await self.web.post('/api/pg/preplists/berts/generate', headers=staff, json={'date': DAY})
        self.assertEqual(built.status_code, 200, built.text)
        listing = built.json()['list']
        released = await self.web.post(f"/api/pg/preplists/berts/{listing['id']}/release", headers=manager, json={'releasedBy': 'Invented manager'})
        self.assertEqual(released.status_code, 200, released.text)
        return listing

    async def test_a_staff_login_signs_in_counts_builds_the_list_and_finishes_a_batch(self):
        staff, manager = await self.sign_in(STAFF), await self.sign_in(MANAGER)
        me = (await self.web.get('/api/auth/me', headers=staff)).json()
        self.assertEqual((me['role'], me['locations']), ('staff', ['berts']))
        self.assertIn('berts', [r['id'] for r in (await self.web.get('/api/restaurants', headers=staff)).json()])
        for path in STORE_LOAD + SCREEN_READS:
            self.assertEqual((await self.web.get(path, headers=staff)).status_code, 200, path)
        listing = await self.shift(staff, manager)
        task = listing['tasks'][0]
        self.assertEqual((task['name'], task['counted'], task['batchesPlanned']), ('Invented sauce', 3.0, 3.0))
        done = await self.web.post(f"/api/pg/preplists/berts/{listing['id']}/task/{task['id']}/complete", headers=staff,
                                   json={'batches': 1, 'doneBy': 'Invented cook'})
        self.assertEqual(done.status_code, 200, done.text)
        seen = (await self.web.get(SCREEN_READS[2], headers=staff)).json()['list']['tasks'][0]
        self.assertEqual((seen['batchesDone'], seen['doneBy']), (1.0, 'Invented cook'))
        state = (await self.web.get('/api/pg/prep/berts/state', headers=staff)).json()
        self.assertEqual([(row['name'], row['onHand']) for row in state['prepStock']], [('Invented sauce', 4.0)])
        self.assertEqual([(log['kind'], log['batches'], log['produced']) for log in state['prepLogs']], [('batch', 1.0, 4.0)])
        async with self.pool.acquire() as conn:
            self.assertEqual(await conn.fetchval("SELECT status FROM count_sessions WHERE store_id='berts'"), 'submitted')
            self.assertEqual(await conn.fetchval('SELECT count(*) FROM prep_logs'), 1)

    @staticmethod
    def figures(payload):
        """Every value sent under a key that names a price, a cost or sales."""
        if isinstance(payload, list): return [found for part in payload for found in StaffLoginWorkflowTests.figures(part)]
        if not isinstance(payload, dict): return []
        return [(key, value) for key, value in payload.items() if FIGURE.search(key) and key not in LABELS and value not in (None, [], {}, '')] \
            + [found for value in payload.values() for found in StaffLoginWorkflowTests.figures(value)]

    async def test_nothing_a_staff_login_is_sent_in_its_shift_carries_a_price_a_cost_or_sales(self):
        staff, manager = await self.sign_in(STAFF), await self.sign_in(MANAGER)
        listing = await self.shift(staff, manager)
        finish = f"/api/pg/preplists/berts/{listing['id']}/task/{listing['tasks'][0]['id']}/complete"
        sent = [(finish, await self.web.post(finish, headers=staff, json={'batches': 1, 'doneBy': 'Invented cook'}))]
        for path in ('/api/auth/me', '/api/restaurants') + STORE_LOAD + SCREEN_READS:
            sent.append((path, await self.web.get(path, headers=staff)))
        for path, answer in sent:
            self.assertEqual(answer.status_code, 200, path)
            self.assertEqual(self.figures(answer.json()), [], path)
            self.assertNotIn(PRICE, answer.text, path)
        # The same reads give a manager the figures, so they were there to be kept back.
        kept = {key for path in STORE_LOAD for key, _ in self.figures((await self.web.get(path, headers=manager)).json())}
        self.assertLessEqual({'price', 'targetPct', 'dishSales', 'totalCost', 'cost'}, kept)
        items = (await self.web.get('/api/pg/items/berts', headers=staff)).json()
        self.assertTrue(any(sku for item in items for sku in item['vendorSkus']))   # the suppliers' products are still listed

    async def test_a_staff_login_is_refused_what_a_manager_at_the_same_store_may_read(self):
        staff, manager = await self.sign_in(STAFF), await self.sign_in(MANAGER)
        for path in OTHER_READS:
            refused = await self.web.get(path, headers=staff)
            self.assertEqual((refused.status_code, refused.json()['detail']), (403, REFUSED), path)
            self.assertEqual((await self.web.get(path, headers=manager)).status_code, 200, path)
        for path in ('/api/state/rudds', '/api/pg/items/rudds', f'/api/pg/preplists/rudds?date={DAY}'):   # another store
            self.assertEqual((await self.web.get(path, headers=staff)).status_code, 403, path)
        for path, body in (('/api/orders/berts', {}), ('/api/pg/staff/berts/pin', {'pin': '4821'}), ('/api/vendor-contacts/berts', {})):
            refused = await self.web.post(path, headers=staff, json=body)
            self.assertEqual((refused.status_code, refused.json()['detail']), (403, REFUSED), path)
        async with self.pool.acquire() as conn:
            self.assertEqual(await conn.fetchval('SELECT count(*) FROM purchase_orders'), 0)


@unittest.skipUnless(os.getenv('NATIVE_PURCHASE_TEST_DSN'), 'Disposable PG required')
class EmployeeSignInWorkflowTests(employees.StaffLoginDatabaseTests):
    """The newer way to work a shift: each employee signs in by name and PIN, with the newer prep features on.
    Run on the same throwaway database, beside a shared staff email login on the same tablet."""
    for _name in [n for n in dir(employees.StaffLoginDatabaseTests) if n.startswith('test_')]:
        locals()[_name] = None   # reuse the fixture without re-running its tests here
    del _name
    DAY_PLAN = '/api/pg/purchases/berts/staff-prep-tasks/2026-10-08'
    COUNT_SHEET = '/api/pg/purchases/berts/prep-observations/setup'

    async def asyncSetUp(self):
        await super().asyncSetUp()
        root = employees.staff.fixtures.fixtures.fixtures.recovery.counts.native.ROOT
        async with self.pool.acquire() as conn:
            for name in ('migrations/20261031_stations.sql', 'migrations/20261221_staff_roster_roles.sql'):
                await conn.execute((root / name).read_text(encoding='utf-8'))
        self.shared = {'Authorization': 'Bearer ' + server._token(
            {'id': 'invented-line', 'email': STAFF, 'role': 'staff', 'locations': ['berts']})}
        self.today = str(server.datetime.now(employees.staff_login.STORE_ZONE).date())

    async def assigned_task(self):
        """A manager starts the day's plan and gives one task to the cook."""
        _, task = await self.start()
        self.assertEqual((await self.assign(self.assignment_body(task))).status_code, 200)
        return task

    async def test_an_employee_signs_in_by_name_and_pin_and_works_the_employee_screens(self):
        task = await self.assigned_task()
        cook = {'Authorization': 'Bearer ' + await self.signed_in(self.member)}   # first PIN from the ops lead, then their own
        plan = await self.portal.post('/api/pg/staff/berts/prep-task-plan', headers=cook,
                                      json={'pin': '', 'day': '2026-10-08', 'track': 'daily', 'staff_member_id': str(self.member)})
        self.assertEqual(plan.status_code, 200, plan.text)
        self.assertEqual((plan.json()['identity_verified'], [t['id'] for t in plan.json()['tasks']]), (True, [task['id']]))
        station = f'/api/pg/staff/berts/station?day={self.today}'
        self.assertIn('PREP', [s['code'] for s in (await self.portal.get(station, headers=cook)).json()['stations']])
        moved = await self.portal.post('/api/pg/staff/berts/station', headers=cook | {'Idempotency-Key': str(uuid4())},
                                       json={'pin': '', 'staff_member_id': str(self.member), 'station_code': 'PREP', 'business_date': self.today})
        self.assertEqual(moved.status_code, 200, moved.text)
        self.assertEqual((await self.portal.get(station, headers=cook)).json()['station_code'], 'PREP')
        # A night manager signs in the same way and opens the nightly count sheet.
        changed = await self.portal.put(f'/api/pg/staff/berts/members/{self.other_member}', headers={'Authorization': 'Bearer ' + self.owner},
                                        json={'name': 'Invented cook B', 'role': 'night_manager', 'active': True})
        self.assertEqual(changed.status_code, 200, changed.text)
        closer = {'Authorization': 'Bearer ' + await self.signed_in(self.other_member, '5932', '6417')}
        sheet = await self.portal.get(self.COUNT_SHEET, headers=closer)
        self.assertEqual(sheet.status_code, 200, sheet.text)
        self.assertTrue(sheet.json()['products'])
        # Neither reaches a manager's screen or the store's item, dish and prep records.
        for path in (self.DAY_PLAN, '/api/pg/staff/berts/members') + STORE_LOAD:
            for who in (cook, closer):
                self.assertEqual((await self.portal.get(path, headers=who)).status_code, 403, path)
        self.assertEqual((await self.portal.get(self.COUNT_SHEET, headers=cook)).status_code, 403)   # the count sheet is the night manager's

    async def test_a_shared_staff_login_beside_it_reads_the_plan_by_kitchen_pin_and_is_sent_no_figures(self):
        task = await self.assigned_task()
        plan = await self.portal.post('/api/pg/staff/berts/prep-task-plan', headers=self.shared,
                                      json={'pin': '4826', 'day': '2026-10-08', 'track': 'daily', 'staff_member_id': str(self.member)})
        self.assertEqual(plan.status_code, 200, plan.text)
        self.assertEqual((plan.json()['identity_verified'], [t['id'] for t in plan.json()['tasks']]), (False, [task['id']]))
        self.assertEqual(StaffLoginWorkflowTests.figures(plan.json()), [])
        owner = {'Authorization': 'Bearer ' + self.owner}
        kept = set()
        for path in STORE_LOAD:
            answer = await self.portal.get(path, headers=self.shared)
            self.assertEqual(answer.status_code, 200, path)
            self.assertEqual(StaffLoginWorkflowTests.figures(answer.json()), [], path)
            kept |= {key for key, _ in StaffLoginWorkflowTests.figures((await self.portal.get(path, headers=owner)).json())}
        self.assertIn('price', kept)   # the owner is sent supplier prices on the same reads, so they were there to be kept back
        for path in (self.DAY_PLAN, self.COUNT_SHEET, '/api/pg/staff/berts/members', f'/api/pg/staff/berts/station?day={self.today}'):
            self.assertEqual((await self.portal.get(path, headers=self.shared)).status_code, 403, path)
            if 'station' not in path:
                self.assertEqual((await self.portal.get(path, headers=owner)).status_code, 200, path)
