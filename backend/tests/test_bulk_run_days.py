"""M2 Bulk run days: Bulk runs and scheduled requests on Tuesday or Friday only (Jeff 2026-12-03; was
Monday or Thursday from 2026-11-04), and the par group follows the run day (Tuesday: weekday par;
Friday: weekend par)."""
import os
import unittest
from datetime import date
from uuid import UUID, uuid4

import asyncpg
from pydantic import ValidationError

import bulk_supply as bulk
import prep_day_tasks as tasks


class BulkRunDayModelTests(unittest.TestCase):
    def test_bulk_runs_on_tuesday_and_friday_with_their_par_group(self):
        # 2026-10-05 is a Monday.
        groups = {date(2026, 10, 5 + d): tasks.bulk_day_group(date(2026, 10, 5 + d)) for d in range(7)}
        self.assertEqual([g for g in groups.values()], [None, 'weekday', None, None, 'weekend', None, None])
        # The Tuesday run covers Tuesday to Thursday; the Friday run Friday to Monday.
        self.assertEqual(tasks.BULK_RUN_DAYS, {'weekday': (1, 2, 3), 'weekend': (4, 5, 6, 0)})

    def test_the_server_sets_the_bulk_par_group_but_other_tracks_still_choose(self):
        tasks.DraftIn(track='bulk', note='Bulk run')
        tasks.DraftIn(track='daily', day_group='weekend', note='Daily list')
        with self.assertRaises(ValidationError): tasks.DraftIn(track='daily', note='No par group')
        bulk.RequestIn(run_date='2026-10-09', kind='scheduled', count_event_id=uuid4(), note='Thursday count')


import test_bulk_supply as supply

TUESDAY, WEDNESDAY, FRIDAY = '2026-10-13', '2026-10-07', supply.RUN
# Tue/Fri replaces the Monday/Thursday functions and the daily-par run target, so it needs both before it.
MIGRATIONS = ('migrations/20261104_bulk_run_days.sql', 'migrations/20261105_bulk_daily_pars.sql', 'migrations/20261203_bulk_run_days_tue_fri.sql')


@unittest.skipUnless(os.getenv('NATIVE_PURCHASE_TEST_DSN'), 'Disposable PostgreSQL required')
class BulkRunDayDatabaseTests(supply.BulkSupplyDatabaseTests):
    for _name in [n for n in dir(supply.BulkSupplyDatabaseTests) if n.startswith('test_')]:
        locals()[_name] = None
    del _name

    async def asyncSetUp(self):
        await super().asyncSetUp()
        async with self.pool.acquire() as c:
            for name in MIGRATIONS:
                await c.execute((supply.day.recovery.counts.native.ROOT / name).read_text(encoding='utf-8'))
        # The daily-par migration adds planning columns after setup already queried them; drop cached plans.
        await self.pool.expire_connections()
        # Different weekday and weekend pars, so the par the server picks is visible.
        r = await self.edit(self.payload(track='bulk', weekday_par='5', weekend_par='9'), version=2); self.assertEqual(r.status_code, 200, r.text)
        self.maker_plan = r.json()['plan']

    async def test_bulk_runs_only_on_tuesday_or_friday_and_spot_requests_any_day(self):
        count = await self.prep_count('2', stamp='2026-10-06T22:00:00-04:00')
        refused = await self.preview_day(self.bulk_body(count_event_id=count['id']), day=WEDNESDAY)
        self.assertEqual(refused.status_code, 422, refused.text); self.assertIn('Tuesday or Friday', refused.text)
        asked = await self.catalog.post('/api/pg/purchases/rudds/bulk-requests/preview',
                                        json=dict(run_date=WEDNESDAY, kind='scheduled', count_event_id=str(await self.rudds_count('12', business_date='2026-10-06')), note='Tuesday count'))
        self.assertEqual(asked.status_code, 422, asked.text); self.assertIn('spot request', asked.text)
        spot = await self.request(dict(run_date=WEDNESDAY, kind='spot', note='Ran out early',
                                       lines=[dict(product_id=str(self.requester['product']), quantity='3', reason='Busy Tuesday')]))
        self.assertEqual(spot.status_code, 200, spot.text)

    async def test_the_par_group_follows_the_run_day(self):
        # Friday: the weekend par (9), even when the screen sends "weekday".
        friday = await self.write_day(self.bulk_body(day_group='weekday', count_event_id=(await self.prep_count('2'))['id']), day=FRIDAY)
        self.assertEqual(friday.status_code, 200, friday.text)
        snapshot = friday.json()['draft']['review_snapshot']
        self.assertEqual((snapshot['inputs']['day_group'], snapshot['tasks'][0]['target_par']), ('weekend', '9'))
        # Tuesday: the weekday par (5), from Monday night's count.
        tuesday = await self.write_day(self.bulk_body(day_group='weekend', count_event_id=(await self.prep_count('2', stamp='2026-10-12T22:00:00-04:00'))['id']), day=TUESDAY)
        self.assertEqual(tuesday.status_code, 200, tuesday.text)
        snapshot = tuesday.json()['draft']['review_snapshot']
        self.assertEqual((snapshot['inputs']['day_group'], snapshot['tasks'][0]['target_par']), ('weekday', '5'))
        # A requester's Friday request is stored with the weekend par group too.
        sent = await self.request(dict(run_date=FRIDAY, kind='scheduled', day_group='weekday', count_event_id=str(await self.rudds_count('12')), note='Thursday count'))
        self.assertEqual(sent.status_code, 200, sent.text)
        async with self.pool.acquire() as c:
            self.assertEqual(await c.fetchval('SELECT day_group FROM prep_inventory.bulk_requests WHERE id=$1', UUID(sent.json()['request']['id'])), 'weekend')

    async def test_database_refuses_another_day_or_the_wrong_par_group(self):
        saved = await self.write_day(self.bulk_body(count_event_id=(await self.prep_count('2'))['id']), day=FRIDAY)
        self.assertEqual(saved.status_code, 200, saved.text); draft = saved.json()['draft']
        async with self.pool.acquire() as c:
            with self.assertRaisesRegex(asyncpg.PostgresError, 'Friday run the weekend par'):
                async with c.transaction():
                    await c.execute('''INSERT INTO prep_inventory.day_list_versions(list_id,store_id,revision,predecessor_id,day_group,note,actor,review_snapshot,review_hash,request_key,request_fingerprint)
                        VALUES($1,'berts',2,$2,'weekday','Forged','synthetic-DB-probe',$3,$4,$5,$4)''',
                        UUID(draft['list_id']), UUID(draft['id']), draft['review_snapshot'], bytes(32), uuid4())
            count = await self.rudds_count('12', business_date='2026-10-06')
            for run, group, message in ((WEDNESDAY, 'weekday', 'Tuesday or Friday'), (FRIDAY, 'weekday', 'Friday run the weekend par')):
                with self.assertRaisesRegex(asyncpg.PostgresError, message):
                    async with c.transaction():
                        await c.execute('''INSERT INTO prep_inventory.bulk_requests(store_id,maker_store_id,run_date,kind,day_group,count_event_id,note,actor,
                            review_snapshot,request_key,request_fingerprint) VALUES('rudds','berts',$1,'scheduled',$2,$3,'Forged','tester','{"lines":[{}]}',$4,$5)''',
                            date.fromisoformat(run), group, count, uuid4(), b'\x00' * 32)
