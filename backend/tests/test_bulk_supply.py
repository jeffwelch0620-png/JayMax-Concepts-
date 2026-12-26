"""M3 Bulk supply: request (par minus count), the maker's run, sign-off, acceptance, shortfall."""
import os
import unittest
from datetime import date, datetime, time
from decimal import Decimal as D
from unittest.mock import patch
from uuid import UUID, uuid4

import asyncpg
from pydantic import ValidationError

import bulk_supply as bulk
import prep_count_checks as count_checks
import prep_day_tasks as tasks
import prep_missed_counts as missed_counts
import prep_observations as observations


class BulkModelTests(unittest.TestCase):
    def test_scheduled_uses_the_count_and_spot_lists_items(self):
        ident = uuid4()
        bulk.RequestIn(run_date='2026-10-08', kind='scheduled', day_group='weekday', count_event_id=ident, note='Sunday count')
        for bad in (dict(kind='scheduled', day_group='weekday', note='No count'),
                    dict(kind='scheduled', day_group='weekday', count_event_id=ident, note='x', lines=[dict(product_id=ident, quantity='1', reason='r')]),
                    dict(kind='spot', note='Nothing listed'),
                    dict(kind='spot', note='Twice', lines=[dict(product_id=ident, quantity='1', reason='r')] * 2),
                    dict(kind='spot', note='Zero', lines=[dict(product_id=ident, quantity='0', reason='r')])):
            with self.assertRaises(ValidationError): bulk.RequestIn(run_date='2026-10-08', **bad)

    def test_sign_off_steps(self):
        line = dict(ordinal=1, base_quantity='3', packaging='2 x 4 qt deli')
        bulk.StepIn(action='fulfill', handoff='pickup', lines=[line], note='Made Monday')
        for bad in (dict(action='fulfill', lines=[line]),
                    dict(action='accept', lines=[line]),
                    dict(action='cancel', lines=[line]),
                    dict(action='accept', lines=[]),
                    dict(action='fulfill', handoff='delivery', lines=[line, line]),
                    dict(action='accept', lines=[dict(ordinal=1, base_quantity='-1')]),
                    dict(action='accept', lines=[dict(ordinal=1, base_quantity='1', held_base_quantity='1')])):
            with self.assertRaises(ValidationError): bulk.StepIn(note='x', **bad)

    def test_a_bulk_run_adds_other_stores_requests_before_rounding(self):
        # Rudd's own need 3, Bert's asked 18: 21 rounds up to one 48-unit batch.
        self.assertEqual(tasks.batch_plan(D(5), D(2), D(0), D(48), D(18)), {'need': D(21), 'batches': D(1), 'planned_base': D(48)})
        self.assertEqual(tasks.batch_plan(D(5), D(9), D(0), D(10), D(12))['batches'], D(2))

    def test_spot_prep_pays_down_a_shortfall_and_the_next_run_recounts_it(self):
        def req(i, run, short, accepted='5', kind='scheduled', held='0', asked=None):
            asked = asked or str(D(short) + D(accepted) + D(held))
            return {'id': i, 'run_date': run, 'created_at': run, 'store_id': 'berts', 'status': 'accepted', 'kind': kind,
                    'lines': [{'product_id': 'p', 'name': 'Chili', 'base_unit': 'oz', 'requested_base_quantity': asked, 'shortfall_base_quantity': short,
                               'accepted_base_quantity': accepted, 'held_base_quantity': held}]}
        owed = lambda *rs: [(s['request_id'], D(s['shortfall_base_quantity'])) for s in bulk.open_shortfalls(list(rs))]
        self.assertEqual(owed(req('a', '2026-10-05', '10')), [('a', D(10))])
        # A 3 oz spot delivery (2 sent + 1 held) leaves 7 oz still owed; a second spot of 7 clears it.
        self.assertEqual(owed(req('a', '2026-10-05', '10'), req('s', '2026-10-06', '0', accepted='2', kind='spot', held='1')), [('a', D(7))])
        self.assertEqual(owed(req('a', '2026-10-05', '10'), req('s', '2026-10-06', '0', accepted='3', kind='spot'), req('t', '2026-10-07', '0', accepted='7', kind='spot')), [])
        # A make-up spot request of 10 with only 3 delivered still leaves 7 owed in total, not 7 twice.
        self.assertEqual(owed(req('a', '2026-10-05', '10'), req('s', '2026-10-06', '7', accepted='3', kind='spot')), [('a', D(7))])
        self.assertEqual(owed(req('a', '2026-10-05', '10'), req('s', '2026-10-06', '7', accepted='3', kind='spot'), req('t', '2026-10-07', '0', accepted='7', kind='spot')), [])
        # Asking for more than was owed adds only the extra: owed 2, asked 5, got 1 -> 4 owed.
        self.assertEqual(sum(D(s['shortfall_base_quantity']) for s in bulk.open_shortfalls([req('a', '2026-10-05', '2'), req('s', '2026-10-06', '4', accepted='1', kind='spot')])), D(4))
        # A spot opened before the scheduled request but accepted after it still pays it down.
        early_spot = req('s', '2026-10-08', '0', accepted='10', kind='spot') | {'created_at': '2026-10-08T08:00', 'events': [{'action': 'accept', 'created_at': '2026-10-08T16:00'}]}
        run = req('b', '2026-10-08', '10') | {'created_at': '2026-10-08T09:00', 'events': [{'action': 'accept', 'created_at': '2026-10-08T12:00'}]}
        self.assertEqual(owed(early_spot, run), [])
        # Monday's run signed off late (after Thursday's) cannot bring back Monday's shortage.
        thursday = req('t', '2026-10-08', '0') | {'events': [{'action': 'accept', 'created_at': '2026-10-08T12:00'}]}
        monday = req('m', '2026-10-05', '10') | {'events': [{'action': 'accept', 'created_at': '2026-10-08T16:00'}]}
        self.assertEqual(owed(thursday, monday), [])
        # The next scheduled run is par minus a fresh count, so it replaces what was owed with its own result.
        self.assertEqual(owed(req('a', '2026-10-05', '10'), req('b', '2026-10-08', '2', accepted='0')), [('b', D(2))])
        self.assertEqual(owed(req('a', '2026-10-05', '10'), req('b', '2026-10-08', '0')), [])


import test_prep_day_tasks as day

MIGRATION = 'migrations/20261030_bulk_supply.sql'
RUN = '2026-10-09'  # a Friday


@unittest.skipUnless(os.getenv('NATIVE_PURCHASE_TEST_DSN'), 'Disposable PostgreSQL required')
class BulkSupplyDatabaseTests(day.PrepDayTaskTests):
    # Reuse the dated-draft fixture without re-running its own tests here.
    for _name in [n for n in dir(day.PrepDayTaskTests) if n.startswith('test_')]:
        locals()[_name] = None
    del _name

    # Bulk runs only on Tuesday or Friday, so dated drafts here default to the Friday run.
    async def preview_day(self, body=None, version=0, day=RUN, store='berts'):
        return await super().preview_day(body, version, day, store)

    async def write_day(self, body=None, version=0, key=None, day=RUN, payload=None):
        return await super().write_day(body, version, key, day, payload)

    async def prep_count(self, quantity='2', stamp='2026-10-08T22:00:00-04:00'):  # Thursday night, for Friday's run
        return await super().prep_count(quantity, stamp)

    async def asyncSetUp(self):
        await super().asyncSetUp()
        # The fixture's prepared item lives at Bert's, so here Bert's makes Rudd's Bulk.
        makers = patch.dict(bulk.MAKERS, {'rudds': 'berts'}, clear=True); makers.start(); self.addCleanup(makers.stop)
        async with self.pool.acquire() as c:
            await c.execute((day.recovery.counts.native.ROOT / MIGRATION).read_text(encoding='utf-8'))
        r = await self.edit(self.payload(track='bulk', weekday_par='5', weekend_par='5'), version=1); self.assertEqual(r.status_code, 200, r.text)
        self.maker_plan = r.json()['plan']
        self.requester = await self.copy_to_rudds(par='30')

    async def copy_to_rudds(self, par, store='rudds', identity=None, name=None):
        """Rudd's own copy of the same prepared item, with a Bulk par, written directly. With an identity and a
        name it is another item, for either store."""
        ids = {k: uuid4() for k in ('product', 'version', 'profile', 'recipe', 'plan')}
        async with self.pool.acquire() as c, c.transaction():
            await c.execute('SET LOCAL session_replication_role = replica')

            async def copy(table, source_id, changes):
                await c.execute(f'''INSERT INTO prep_inventory.{table} SELECT (jsonb_populate_record(NULL::prep_inventory.{table},
                    to_jsonb(t) || $2::jsonb)).* FROM prep_inventory.{table} t WHERE id=$1''', source_id,
                    {'store_id': store, 'request_key': str(uuid4()), **{k: str(v) if isinstance(v, UUID) else v for k, v in changes.items()}})
            base = {'predecessor_id': None, 'revision': 1}
            await copy('products', UUID(self.p['product_id']), {'id': ids['product'], **({'identity_key': identity} if identity else {})})
            await copy('product_versions', UUID(self.p['id']), {'id': ids['version'], 'product_id': ids['product'], **({'name': name} if name else {}), **base})
            await copy('unit_profiles', UUID(self.u['id']), {'id': ids['profile'], 'product_version_id': ids['version'], **base})
            await copy('recipe_versions', UUID(self.r['id']), {'id': ids['recipe'], 'product_id': ids['product'], 'product_version_id': ids['version'],
                                                              'output_profile_id': ids['profile'], **base})
            await copy('planning_versions', UUID(self.maker_plan['id']), {'id': ids['plan'], 'product_id': ids['product'], 'recipe_version_id': ids['recipe'],
                                                                         'unit_profile_id': ids['profile'], 'weekday_par': par, 'weekend_par': par, **base})
        return ids

    async def rudds_count(self, quantity, business_date='2026-10-08', at='22:00', snapshot=None):
        event = uuid4()
        async with self.pool.acquire() as c, c.transaction():
            await c.execute('SET LOCAL session_replication_role = replica')
            await c.execute('''INSERT INTO prep_inventory.observations(id,store_id,purpose,root_id,revision,kind,performed_at,business_date,timezone_name,
                reason,review_snapshot,review_hash,recorded_by,request_key,request_fingerprint)
                VALUES($1,'rudds','count',$1,1,'initial',($2::date + $5::time) AT TIME ZONE 'America/New_York',$2,'America/New_York',
                'Invented Rudd''s Bulk count',$6,$3,'tester',$4,$3)''', event, date.fromisoformat(business_date), b'\x01' * 32, uuid4(), time.fromisoformat(at), snapshot or {})
            await c.execute('''INSERT INTO prep_inventory.count_observations(event_id,store_id,line_number,product_id,product_version_id,profile_id,base_unit,
                quantity,factor,base_quantity,evidence) VALUES($1,'rudds',1,$2,$3,$4,'lb',$5,1,$5,'Measured')''',
                event, self.requester['product'], self.requester['version'], self.requester['profile'], D(quantity))
        return event

    async def request(self, body, key=None):
        p = await self.catalog.post('/api/pg/purchases/rudds/bulk-requests/preview', json=body)
        if p.status_code != 200: return p
        return await self.catalog.post('/api/pg/purchases/rudds/bulk-requests', json={'request': body, 'expected_review_hash': p.json()['reviewHash'], 'reviewed': True},
                                       headers={'Idempotency-Key': key or str(uuid4())})

    async def scheduled(self, count):
        r = await self.request(dict(run_date=RUN, kind='scheduled', day_group='weekday', count_event_id=str(count), note='Sunday night Bulk count'))
        self.assertEqual(r.status_code, 200, r.text)
        return r.json()['request']

    async def step(self, store, request_id, body):
        return await self.catalog.post(f'/api/pg/purchases/{store}/bulk-requests/{request_id}/steps', json=body, headers={'Idempotency-Key': str(uuid4())})

    def bulk_body(self, **changes):
        return self.draft_body(track='bulk') | changes

    async def test_request_is_par_minus_count_and_feeds_the_makers_run(self):
        sent = await self.scheduled(await self.rudds_count('12'))
        line = sent['lines'][0]
        self.assertEqual((sent['status'], D(line['requested_base_quantity']), D(line['counted_base_quantity'])), ('requested', D(18), D(12)))
        # The making store sees which count was used, not the requester's whole count record.
        self.assertEqual(set(sent['review_snapshot']['count']), {'id', 'business_date', 'performed_at', 'timezone_name'})
        # The maker's Bulk run: its own need (5 - 2 = 3) plus Rudd's 18 = 21, one 48 lb batch.
        count = await self.prep_count('2')
        saved = await self.write_day(self.bulk_body(count_event_id=count['id']))
        self.assertEqual(saved.status_code, 200, saved.text)
        t = saved.json()['draft']['review_snapshot']['tasks'][0]
        self.assertEqual((D(t['requested_base_quantity']), D(t['needed_base_quantity']), D(t['batches']), D(t['planned_base_quantity'])), (D(18), D(21), D(1), D(48)))
        # Cancelling the request flags the saved run for a fresh review.
        self.assertEqual((await self.step('rudds', sent['id'], dict(action='cancel', note='Recounted'))).status_code, 200)
        read = (await self.catalog.get(f'/api/pg/purchases/berts/prep-day-drafts/{RUN}', params={'track': 'bulk'})).json()
        self.assertTrue(read['current']['source_changed'])

    async def test_sign_off_order_shortfall_and_one_request_per_run(self):
        sent = await self.scheduled(await self.rudds_count('12'))
        rid = sent['id']
        self.assertEqual((await self.step('rudds', rid, dict(action='accept', note='Too early', lines=[dict(ordinal=1, base_quantity='1')]))).status_code, 409)
        fulfill = dict(action='fulfill', handoff='pickup', note='Made Thursday', lines=[dict(ordinal=1, base_quantity='12', held_base_quantity='3', packaging='3 x 5 lb bags')])
        self.assertEqual((await self.step('rudds', rid, fulfill)).status_code, 403)
        self.assertEqual((await self.step('berts', rid, fulfill | {'lines': [dict(ordinal=1, base_quantity='0', held_base_quantity='3')]})).status_code, 422)
        done = await self.step('berts', rid, fulfill); self.assertEqual(done.status_code, 200, done.text)
        self.assertEqual(done.json()['request']['status'], 'sent')
        self.assertEqual((await self.step('rudds', rid, dict(action='cancel', note='Late'))).status_code, 409)
        self.assertEqual((await self.step('rudds', rid, dict(action='accept', note='Over', lines=[dict(ordinal=1, base_quantity='13')]))).status_code, 422)
        ok = await self.step('rudds', rid, dict(action='accept', note='Checked in', lines=[dict(ordinal=1, base_quantity='12')]))
        self.assertEqual(ok.status_code, 200, ok.text)
        line = ok.json()['request']['lines'][0]
        # One par, any location: 18 requested = 12 accepted at Rudd's own store + 3 held at the maker + 3 still owed.
        self.assertEqual((D(line['accepted_base_quantity']), D(line['held_base_quantity']), D(line['shortfall_base_quantity']), line['packaging']), (D(12), D(3), D(3), '3 x 5 lb bags'))
        # Still owed stays listed even when its run is older than the history window.
        supply = (await self.catalog.get('/api/pg/purchases/rudds/bulk-supply', params={'since': '2026-12-01'})).json()
        self.assertEqual([(s['request_id'], D(s['shortfall_base_quantity'])) for s in supply['open_shortfalls']], [(rid, D(3))])
        again = await self.request(dict(run_date=RUN, kind='scheduled', day_group='weekday', count_event_id=str(await self.rudds_count('20', at='23:00')), note='Second'))
        self.assertEqual(again.status_code, 409)
        spot = await self.request(dict(run_date=RUN, kind='spot', note='Make up the shortfall',
                                       lines=[dict(product_id=str(self.requester['product']), quantity='3', reason='Short on Thursday')]))
        self.assertEqual(spot.status_code, 200, spot.text)
        self.assertEqual(D(spot.json()['request']['lines'][0]['requested_base_quantity']), D(3))
        # The spot prep makes up the shortfall; it stays closed even once both runs are older than the window.
        sid = spot.json()['request']['id']
        made = await self.step('berts', sid, dict(action='fulfill', handoff='delivery', note='Spot prep', lines=[dict(ordinal=1, base_quantity='3', packaging='1 x 5 lb bag')]))
        self.assertEqual(made.status_code, 200, made.text)
        self.assertEqual((await self.step('rudds', sid, dict(action='accept', note='In', lines=[dict(ordinal=1, base_quantity='3')]))).status_code, 200)
        later = (await self.catalog.get('/api/pg/purchases/rudds/bulk-supply', params={'since': '2026-12-01'})).json()
        self.assertEqual((later['open_shortfalls'], later['requests']), ([], []))
        # A report on a day gone by asks for that day: its run, or what was signed off or checked in on it on the store's clock, however old the run.
        async def on(day, store='rudds'):
            r = await self.catalog.get(f'/api/pg/purchases/{store}/bulk-supply', params={'since': '2026-12-01', 'day': day}); self.assertEqual(r.status_code, 200, r.text)
            return r.json()
        both = await on(RUN)
        self.assertEqual((both['day'], {r['id'] for r in both['requests']}, both['open_shortfalls']), (RUN, {rid, sid}, []))
        async with self.pool.acquire() as c, c.transaction():
            await c.execute('SET LOCAL session_replication_role = replica')
            await c.execute("UPDATE prep_inventory.bulk_events SET created_at='2026-11-21 03:30:00+00' WHERE request_id=$1 AND action='accept'", UUID(rid))
        self.assertEqual([r['id'] for r in (await on('2026-11-20'))['requests']], [rid])   # 10:30 PM on Nov 20 at the store
        self.assertEqual([r['id'] for r in (await on('2026-11-20', 'berts'))['requests']], [rid])
        self.assertEqual((await on('2026-11-21'))['requests'], [])
        self.assertIsNone(later['day'])

    async def test_database_refuses_a_forged_request_line(self):
        count = await self.rudds_count('12')
        async with self.pool.acquire() as c:
            with self.assertRaisesRegex(asyncpg.PostgresError, 'par minus counted on hand'):
                async with c.transaction():
                    ident = await c.fetchval('''INSERT INTO prep_inventory.bulk_requests(store_id,maker_store_id,run_date,kind,day_group,count_event_id,note,actor,
                        review_snapshot,request_key,request_fingerprint) VALUES('rudds','berts',$1,'scheduled','weekday',$2,'Forged','tester','{"lines":[{}]}',$3,$4) RETURNING id''',
                        date.fromisoformat(RUN), count, uuid4(), b'\x00' * 32)
                    await c.execute('''INSERT INTO prep_inventory.bulk_request_lines(request_id,store_id,maker_store_id,ordinal,product_id,maker_product_id,base_unit,
                        planning_version_id,factor,target_par,counted_base_quantity,requested_base_quantity) VALUES($1,'rudds','berts',1,$2,$3,'lb',$4,1,30,12,40)''',
                        ident, self.requester['product'], UUID(self.p['product_id']), self.requester['plan'])

    async def test_run_cannot_be_released_while_a_request_is_uncovered(self):
        flag = patch.dict(os.environ, {'PREP_EXECUTION_ENABLED': 'true'}); flag.start(); self.addCleanup(flag.stop)
        async with self.pool.acquire() as c:
            for name in ('20261005_prep_opening_sources.sql', '20261007_prep_execution.sql', '20261030_bulk_release_coverage.sql'):
                await c.execute((day.recovery.counts.native.ROOT / 'migrations' / name).read_text(encoding='utf-8'))
        await self.scheduled(await self.rudds_count('12'))  # Rudd's asks for 18 lb
        count = await self.prep_count('2')

        async def release(version, override):
            body = self.bulk_body(count_event_id=count['id'], overrides=[dict(planning_version_id=self.maker_plan['id'], reason='Invented maker decision', **override)])
            saved = await self.write_day(body, version=version); self.assertEqual(saved.status_code, 200, saved.text)
            draft = saved.json()['draft']
            command = dict(action='release', draft_version_id=draft['id'], reason='Manager reviewed the Bulk run')
            return draft, await self.catalog.post(f'/api/pg/purchases/berts/prep-execution/{RUN}/preview', params={'track': 'bulk'}, json=command, headers={'If-Match': '0'})

        for version, override in ((0, dict(kind='omit', quantity=None)), (1, dict(kind='fixed_quantity', quantity='10'))):
            draft, refused = await release(version, override)
            self.assertEqual(draft['review_snapshot']['uncovered_requests'], [self.p['product_id']])
            self.assertEqual(refused.status_code, 409, refused.text)
            self.assertIn('not covered', refused.text)
        draft, ok = await release(2, dict(kind='fixed_quantity', quantity='20'))
        self.assertEqual((draft['review_snapshot']['uncovered_requests'], ok.status_code), ([], 200), ok.text)
        command = dict(action='release', draft_version_id=draft['id'], reason='Manager reviewed the Bulk run')
        done = await self.catalog.post(f'/api/pg/purchases/berts/prep-execution/{RUN}/commands', params={'track': 'bulk'}, headers={'If-Match': '0', 'Idempotency-Key': str(uuid4())},
                                       json=dict(command=command, expected_review_hash=ok.json()['reviewHash'], reviewed=True))
        self.assertEqual(done.status_code, 200, done.text)  # the database release guard lets a covering run through


@unittest.skipUnless(os.getenv('NATIVE_PURCHASE_TEST_DSN'), 'Disposable PG required')
class BulkFlowCountTests(BulkSupplyDatabaseTests):
    """Jeff 2026-12-20: the nightly Bulk count covers Bulk items only; salad items go to the Salad Bar flow."""
    for _name in [n for n in dir(BulkSupplyDatabaseTests) if n.startswith('test_')]:
        locals()[_name] = None
    del _name

    async def asyncSetUp(self):
        await super().asyncSetUp()
        async with self.pool.acquire() as c:
            await c.execute((day.recovery.counts.native.ROOT / 'migrations/20261221_count_flows.sql').read_text(encoding='utf-8'))

    def flow_body(self, track='bulk', stamp='2026-10-08T22:00:00-04:00'):
        return dict(performed_at=stamp, business_date=stamp[:10], timezone_name='America/New_York', calendar_date_confirmed=True,
                    note='Invented Bulk count', complete_scope_confirmed=True, lines=[dict(product_version_id=self.p['id'], profile_id=self.u['id'],
                    quantity='2', evidence='Measured')], **({'track': track} if track else {}))

    async def save_count(self, body):
        p = await self.catalog.post('/api/pg/purchases/berts/prep-observations/count/preview', json=body)
        self.assertEqual(p.status_code, 200, p.text)
        r = await self.catalog.post('/api/pg/purchases/berts/prep-observations/count', json={'body': body, 'expected_review_hash': p.json()['reviewHash'], 'reviewed': True},
                                    headers={'Idempotency-Key': str(uuid4())})
        self.assertEqual(r.status_code, 200, r.text)
        return p.json()['review'], r.json()['event']

    async def later_salad_count(self, store='berts'):
        """A later Salad Bar count the same night, written directly (the fixture has no salad plan)."""
        event = uuid4()
        async with self.pool.acquire() as c, c.transaction():
            await c.execute('SET LOCAL session_replication_role = replica')
            await c.execute('''INSERT INTO prep_inventory.observations(id,store_id,purpose,root_id,revision,kind,performed_at,business_date,timezone_name,
                reason,review_snapshot,review_hash,recorded_by,request_key,request_fingerprint)
                VALUES($1,$4,'count',$1,1,'initial','2026-10-08T23:30:00-04:00','2026-10-08','America/New_York','Invented salad count',
                '{"body":{"track":"salad"}}'::jsonb,$2,'tester',$3,$2)''', event, b'\x02' * 32, uuid4(), store)
        return event

    async def test_a_bulk_count_covers_only_bulk_items_and_a_full_count_still_covers_all(self):
        other = await self.product('Invented salad item'); await self.profile(other)
        review, bulk_count = await self.save_count(self.flow_body())
        self.assertEqual(review['scope'], [self.p['product_id']])
        self.assertEqual(review['body']['track'], 'bulk')
        full = await self.catalog.post('/api/pg/purchases/berts/prep-observations/count/preview', json=self.flow_body(track=None, stamp='2026-10-08T22:30:00-04:00'))
        self.assertEqual(full.status_code, 422, full.text)
        none = await self.catalog.post('/api/pg/purchases/berts/prep-observations/count/preview', json=self.flow_body(track='salad', stamp='2026-10-08T22:30:00-04:00'))
        self.assertEqual(none.status_code, 422, none.text)
        self.assertIn('No prepared items are planned on the salad flow', none.text)
        # A correction keeps its flow.
        change = {'kind': 'replacement', 'replacement': self.flow_body(track=None), 'reason': 'Invented recount'}
        moved = await self.catalog.post(f"/api/pg/purchases/berts/prep-observations/count/{bulk_count['id']}/change-preview", json=change)
        self.assertEqual(moved.status_code, 422, moved.text)
        kept = await self.catalog.post(f"/api/pg/purchases/berts/prep-observations/count/{bulk_count['id']}/change-preview",
                                       json=change | {'replacement': self.flow_body()})
        self.assertEqual(kept.status_code, 200, kept.text)
        self.assertEqual(kept.json()['review']['scope'], [self.p['product_id']])

    async def test_the_bulk_run_reads_the_bulk_count_not_a_later_salad_count(self):
        _, bulk_count = await self.save_count(self.flow_body())
        salad = await self.later_salad_count()
        async with self.pool.acquire() as c:
            self.assertEqual((await tasks.counts(c, 'berts', date.fromisoformat(RUN)))[0]['id'], salad)
            self.assertEqual((await tasks.counts(c, 'berts', date.fromisoformat(RUN), 'bulk'))[0]['id'], UUID(bulk_count['id']))
            self.assertEqual([r['id'] for r in await tasks.counts(c, 'berts', date.fromisoformat(RUN), 'salad')], [salad])
        p = await self.preview_day(self.draft_body(track='bulk', day_group='weekend', count_event_id=bulk_count['id']))
        self.assertEqual(p.status_code, 200, p.text)
        self.assertEqual(p.json()['review']['count']['id'], bulk_count['id'])
        # The database guard takes the same count, so the reviewed Bulk run saves.
        saved = await self.write_day(self.draft_body(track='bulk', day_group='weekend', count_event_id=bulk_count['id']))
        self.assertEqual(saved.status_code, 200, saved.text)
        # A draft on the salad flow cannot take the Bulk count.
        async with self.pool.acquire() as c:
            with self.assertRaises(asyncpg.PostgresError):
                async with c.transaction():
                    await c.execute("INSERT INTO prep_inventory.day_lists(store_id,prep_date,track) VALUES('berts',$1,'salad')", date.fromisoformat(RUN))
                    lid = await c.fetchval("SELECT id FROM prep_inventory.day_lists WHERE store_id='berts' AND prep_date=$1 AND track='salad'", date.fromisoformat(RUN))
                    await c.execute('''INSERT INTO prep_inventory.day_list_versions(list_id,store_id,revision,count_event_id,day_group,note,actor,review_snapshot,review_hash,
                        request_key,request_fingerprint) VALUES($1,'berts',1,$2,'weekend','x','tester',$3,$4,$5,$4)''', lid, UUID(bulk_count['id']),
                        {'store_id': 'berts', 'prep_date': RUN, 'track': 'salad', 'base_revision': 0, 'inputs': {'track': 'salad', 'day_group': 'weekend',
                         'count_event_id': bulk_count['id'], 'note': 'x', 'overrides': []}, 'status': 'draft', 'execution_ready': False, 'tasks': []}, b'\x03' * 32, uuid4())

    async def test_an_item_that_could_not_be_counted_saves_without_a_line(self):
        second = await self.copy_to_rudds('5', store='berts', identity='second-sauce', name='Second sauce')
        body = self.flow_body()
        # Left out with no reason: refused, as before.
        silent = await self.catalog.post('/api/pg/purchases/berts/prep-observations/count/preview', json=body)
        self.assertEqual(silent.status_code, 422, silent.text)
        skipped = [dict(product_version_id=str(second['version']), reason='not_found')]
        review, saved = await self.save_count(body | {'not_counted': skipped})
        # The database accepts it as is: the scope is what was counted, and the reason is kept beside it.
        self.assertEqual(review['scope'], [self.p['product_id']])
        self.assertEqual(saved['review_snapshot']['not_counted'],
                         [dict(product_id=str(second['product']), product_version_id=str(second['version']), name='Second sauce', reason='not_found')])
        async with self.pool.acquire() as c:
            self.assertEqual(await c.fetchval('SELECT count(*) FROM prep_inventory.count_observations WHERE event_id=$1', UUID(saved['id'])), 1)
            self.assertEqual(await c.fetchval('SELECT count(*) FROM prep_inventory.count_observations WHERE product_id=$1', second['product']), 0)
        # A correction keeps the counted items and the reason, and cannot mark a counted item as not counted.
        path = f"/api/pg/purchases/berts/prep-observations/count/{saved['id']}/change-preview"
        change = {'kind': 'replacement', 'replacement': body, 'reason': 'Invented recount'}
        fixed = await self.catalog.post(path, json=change); self.assertEqual(fixed.status_code, 200, fixed.text)
        self.assertEqual(fixed.json()['review']['not_counted'], saved['review_snapshot']['not_counted'])
        moved = await self.catalog.post(path, json=change | {'replacement': body | {'not_counted': [skipped[0] | {'reason': 'not_reached'}]}})
        self.assertEqual(moved.status_code, 422, moved.text)

    # Counting a missed item the next morning (prep_missed_counts).
    async def sql(self, *names):
        async with self.pool.acquire() as c:
            for name in names: await c.execute((day.recovery.counts.native.ROOT / 'migrations' / name).read_text(encoding='utf-8'))

    async def another(self, identity, name): return await self.copy_to_rudds('5', store='berts', identity=identity, name=name)

    async def missed_fixture(self, migrate=True):
        """Bert's Bulk count with two items marked "can't count", read at 6:15 the next morning, and the first one's number."""
        if migrate: await self.sql('20261223_count_missed_items.sql')
        self.morning = datetime.fromisoformat('2026-10-09T06:15:00-04:00')
        clock = patch.object(missed_counts, 'now', lambda: self.morning); clock.start(); self.addCleanup(clock.stop)
        second, third = await self.another('second-sauce', 'Second sauce'), await self.another('third-sauce', 'Third sauce')
        _, saved = await self.save_count(self.flow_body() | {'not_counted': [self.skip(second, 'not_found'), self.skip(third, 'not_reached')]})
        return second, third, saved, self.missed_body(second)

    def skip(self, item, reason): return dict(product_version_id=str(item['version']), reason=reason)

    def missed_body(self, item, quantity='3', **line):
        amount = line or {'quantity': quantity}
        return {'counted_at': '2026-10-09T06:10:00-04:00', 'note': 'Counted by Invented manager',
                'lines': [dict(product_version_id=str(item['version']), profile_id=str(item['profile']), evidence='Next morning', **amount)]}

    def missed_path(self, saved, end=''):
        return f"/api/pg/purchases/berts/prep-observations/count/{saved['id']}/missed{end}"

    async def read_missed(self, saved, status=200):
        r = await self.catalog.get(self.missed_path(saved)); self.assertEqual(r.status_code, status, r.text); return r.json()

    async def save_missed(self, saved, body, key=None):
        p = await self.catalog.post(self.missed_path(saved, '/preview'), json=body); self.assertEqual(p.status_code, 200, p.text)
        r = await self.catalog.post(self.missed_path(saved), json={'missed': body, 'expected_review_hash': p.json()['reviewHash'], 'reviewed': True},
                                    headers={'Idempotency-Key': key or str(uuid4())})
        self.assertEqual(r.status_code, 200, r.text)
        return p.json(), r.json()

    def same_line(self, before, after):
        """This store's counted item is untouched by the correction."""
        find = lambda snap: {k: v for k, v in next(l for l in snap['lines'] if l['product_id'] == self.p['product_id']).items() if k != 'line_number'}
        self.assertEqual(find(after), find(before))

    async def test_a_missed_item_is_counted_the_next_morning_on_the_same_count(self):
        second, third, saved, body = await self.missed_fixture()
        screen = await self.read_missed(saved)
        self.assertEqual({i['name']: (i['reason'], i['track'], i['blocked'], i['note']) for i in screen['items']}, {'Second sauce': ('not_found', 'bulk', None, None), 'Third sauce': ('not_reached', 'bulk', None, None)})
        self.assertEqual({p['product_id'] for p in screen['products']}, {str(second['product']), str(third['product'])})
        self.assertEqual({u['id'] for u in screen['profiles']}, {str(second['profile']), str(third['profile'])})
        key = str(uuid4()); preview, done = await self.save_missed(saved, body, key)
        event, snap = done['event'], done['event']['review_snapshot']
        self.assertIsNone(preview['bulkRequest'])
        # The same count, for the same night, with one more number; the other item keeps its reason.
        self.assertEqual((event['root_id'], event['predecessor_id'], event['business_date'], event['performed_at'], event['kind'], event['revision']),
                         (saved['id'], saved['id'], saved['business_date'], saved['performed_at'], 'replacement', 2))
        self.assertEqual(snap['scope'], sorted([self.p['product_id'], str(second['product'])]))
        self.assertEqual([x['name'] for x in snap['not_counted']], ['Third sauce'])
        self.assertEqual([(x['name'], x['was'], x['counted_at']) for x in snap['counted_later']], [('Second sauce', 'not_found', '2026-10-09T06:10:00-04:00')])
        self.same_line(saved['review_snapshot'], snap)
        self.assertEqual(D(next(l for l in snap['lines'] if l['product_id'] == str(second['product']))['quantity']), D(3))
        # What reads last night's Bulk count now reads this one.
        async with self.pool.acquire() as c:
            self.assertEqual([str(r['id']) for r in await tasks.counts(c, 'berts', date.fromisoformat(RUN), 'bulk')], [event['id']])
        # The same save again changes nothing; the third item can follow on the new record, and not on the old one.
        again = await self.catalog.post(self.missed_path(saved), json={'missed': body, 'expected_review_hash': preview['reviewHash'], 'reviewed': True}, headers={'Idempotency-Key': key})
        self.assertEqual((again.status_code, again.json()['replayed'], again.json()['event']['id']), (200, True, event['id']))
        await self.read_missed(saved, 409)
        _, last = await self.save_missed(event, self.missed_body(third, '0'))
        self.assertNotIn('not_counted', last['event']['review_snapshot']); self.assertNotIn('not_counted', last['event']['review_snapshot']['body'])
        self.assertEqual(sorted(x['name'] for x in last['event']['review_snapshot']['counted_later']), ['Second sauce', 'Third sauce'])

    async def test_a_missed_count_refuses_what_it_should_not_change(self):
        second, third, saved, body = await self.missed_fixture()
        async def refused(change, status, words):
            r = await self.catalog.post(self.missed_path(saved, '/preview'), json=body | change)
            self.assertEqual(r.status_code, status, r.text); self.assertIn(words, r.text)
        mine = {'version': self.p['id'], 'profile': self.u['id']}
        await refused({'lines': self.missed_body(mine)['lines']}, 422, 'already has a number')
        await refused({'counted_at': '2026-10-08T21:00:00-04:00'}, 422, 'clock is behind')
        await refused({'counted_at': '2026-10-09T06:30:00-04:00'}, 422, 'clock is ahead')
        # Made after the count: it is on the shelf now, and was not last night. The other item can still be added.
        made = uuid4()
        async with self.pool.acquire() as c, c.transaction():
            await c.execute('SET LOCAL session_replication_role = replica')
            await c.execute("""INSERT INTO prep_inventory.batch_events(id,store_id,root_id,revision,kind,product_id,product_version_id,recipe_version_id,base_unit,
                performed_at,business_date,timezone_name,reason,review_snapshot,review_hash,recorded_by,request_key,request_fingerprint)
                VALUES($1,'berts',$1,1,'initial',$2,$3,$4,$5,'2026-10-09T05:30:00-04:00','2026-10-09','America/New_York','Invented batch','{}'::jsonb,$6,'tester',$7,$6)""",
                made, second['product'], second['version'], second['recipe'], self.p['base_unit'], b'\x01' * 32, uuid4())
        both = {'lines': [*body['lines'], *self.missed_body(third)['lines']]}
        await refused(both, 409, "Second sauce (more of it was made since the count). Mark it as Can't count to save the rest.")
        screen = await self.read_missed(saved)
        self.assertEqual(([p['product_id'] for p in screen['products']], {i['name']: i['blocked'] for i in screen['items']}),
                         ([str(third['product'])], {'Second sauce': 'more of it was made since the count', 'Third sauce': None}))
        # A newer count for the same part of the night is the one in use.
        await self.save_count(self.flow_body(stamp='2026-10-08T23:00:00-04:00') | {'not_counted': [self.skip(second, 'not_found'), self.skip(third, 'not_found')]})
        await refused({'lines': self.missed_body(third)['lines']}, 409, 'a newer count is in use')
        self.morning = datetime.fromisoformat('2026-10-10T06:15:00-04:00')
        await self.read_missed(saved, 409)

    async def test_the_database_holds_a_missed_count_to_the_missed_items(self):
        second, third, saved, body = await self.missed_fixture()
        p = await self.catalog.post(self.missed_path(saved, '/preview'), json=body); self.assertEqual(p.status_code, 200, p.text)
        def other_number(r):
            for l in r['lines']:
                if l['product_id'] == self.p['product_id']: l['quantity'], l['base_quantity'] = '7', format(D(7) * D(l['factor']), 'f')
        def drop_reason(r): r.pop('not_counted')
        for edit, words in ((other_number, 'cannot change another count'), (drop_reason, 'must stay on the count')):
            plan = p.json(); edit(plan['review'])
            with self.assertRaisesRegex(asyncpg.PostgresError, words):
                async with self.pool.acquire() as c, c.transaction():
                    await observations.persist(c, 'berts', plan, uuid4(), b'\x05' * 32, 'tester')
        # An item the count never named can't be added, and an ordinary correction still keeps the original scope.
        plan = p.json(); stranger = await self.another('fourth-sauce', 'Fourth sauce')
        for l in plan['review']['lines']:
            if l['product_id'] == str(second['product']): l.update(product_id=str(stranger['product']), product_version_id=str(stranger['version']), profile_id=str(stranger['profile']))
        plan['review']['lines'] = [l | {'line_number': n} for n, l in enumerate(sorted(plan['review']['lines'], key=lambda l: l['product_id']), 1)]
        plan['review']['scope'] = [l['product_id'] for l in plan['review']['lines']]
        with self.assertRaisesRegex(asyncpg.PostgresError, 'must retain original scope'):
            async with self.pool.acquire() as c, c.transaction():
                await observations.persist(c, 'berts', plan, uuid4(), b'\x05' * 32, 'tester')
        whole = self.flow_body(); whole['lines'].append(body['lines'][0])
        r = await self.catalog.post(f"/api/pg/purchases/berts/prep-observations/count/{saved['id']}/change-preview", json={'kind': 'replacement', 'replacement': whole, 'reason': 'Invented'})
        self.assertEqual(r.status_code, 422, r.text)

    async def test_a_missed_count_waits_for_its_migration_and_keeps_a_pinned_search_path(self):
        second, third, saved, body = await self.missed_fixture(migrate=False)
        await self.read_missed(saved, 503)
        async with self.pool.acquire() as c:
            pinned = lambda: c.fetchval("SELECT proconfig FROM pg_proc WHERE oid='prep_inventory.seal_observation()'::regprocedure")
            await self.sql('20261223_count_missed_items.sql'); self.assertIsNone(await pinned())
            await c.execute('ALTER FUNCTION prep_inventory.seal_observation() SET search_path TO public, extensions, pg_temp')
            before = await pinned(); await self.sql('20261223_count_missed_items.sql'); self.assertEqual(await pinned(), before)
        await self.save_missed(saved, body)

    async def test_a_missed_item_says_when_bulk_was_sent_waits_or_came_in(self):
        second, third, saved, body = await self.missed_fixture(); request = uuid4()
        async def write(sql, *args):
            async with self.pool.acquire() as c, c.transaction():
                await c.execute('SET LOCAL session_replication_role = replica'); await c.execute(sql, *args)
        async def step(action, quantity, handoff=None):
            event = uuid4()
            await write("INSERT INTO prep_inventory.bulk_events(id,request_id,action,store_id,handoff,note,actor,request_key,request_fingerprint) VALUES($1,$2,$3,'berts',$4,'x','tester',$5,$6)",
                        event, request, action, handoff, uuid4(), b'\x01' * 32)
            await write('INSERT INTO prep_inventory.bulk_event_lines(event_id,request_id,ordinal,base_quantity) VALUES($1,$2,1,$3)', event, request, D(quantity))
        async def state():
            items = {i['name']: (i['blocked'], bool(i['note'])) for i in (await self.read_missed(saved))['items']}
            r = await self.catalog.post(self.missed_path(saved, '/preview'), json=self.missed_body(third)); self.assertEqual(r.status_code, 200, r.text)
            return items['Second sauce'], items['Third sauce'], r.json()['bulkRequest']
        await write("""INSERT INTO prep_inventory.bulk_requests(id,store_id,maker_store_id,run_date,kind,day_group,count_event_id,note,actor,review_snapshot,request_key,request_fingerprint)
            VALUES($1,'berts','rudds',$2,'scheduled','weekend',$3,'x','tester','{}'::jsonb,$4,$5)""", request, date.fromisoformat(RUN), UUID(saved['id']), uuid4(), b'\x01' * 32)
        await write("""INSERT INTO prep_inventory.bulk_request_lines(request_id,store_id,maker_store_id,ordinal,product_id,maker_product_id,base_unit,requested_base_quantity)
            VALUES($1,'berts','rudds',1,$2,$2,$3,3)""", request, second['product'], self.p['base_unit'])
        clear = (None, False)
        self.assertEqual(await state(), (clear, clear, 'requested'))
        await step('fulfill', '3', 'delivery'); self.assertEqual(await state(), ((None, True), clear, 'sent'))
        await step('accept', '3'); self.assertEqual(await state(), (('more of it was checked in since the count', False), clear, 'sent'))

    async def layout(self, **zones):
        """Every Bert's item in the Walk-in, plus the given zones."""
        async with self.pool.acquire() as c:
            every = [str(r['id']) for r in await c.fetch("SELECT id FROM prep_inventory.products WHERE store_id='berts' ORDER BY id")]
        body = {'note': 'Invented zones', 'zones': [{'name': 'Walk-in', 'product_ids': every}, *({'name': k, 'product_ids': v} for k, v in zones.items())]}
        r = await self.catalog.post('/api/pg/purchases/berts/prep-count-zones', json=body, headers={'Idempotency-Key': str(uuid4())})
        self.assertEqual(r.status_code, 200, r.text); return r.json()

    async def new_version(self, table, source, **changes):
        """The next version of an item or unit set up at Bert's, or another unit for it, written directly."""
        async with self.pool.acquire() as c, c.transaction():
            await c.execute('SET LOCAL session_replication_role = replica')
            ident = uuid4()
            await c.execute(f"""INSERT INTO prep_inventory.{table} SELECT (jsonb_populate_record(NULL::prep_inventory.{table}, to_jsonb(t) || $2::jsonb)).*
                FROM prep_inventory.{table} t WHERE id=$1""", UUID(str(source)), {'id': str(ident), 'request_key': str(uuid4()), **changes})
        return ident

    async def zoned_fixture(self):
        await self.sql('20261029_prep_count_zones.sql', '20261221_count_zone_units.sql', '20261223_count_missed_items.sql')
        self.morning = datetime.fromisoformat('2026-10-09T06:15:00-04:00')
        clock = patch.object(missed_counts, 'now', lambda: self.morning); clock.start(); self.addCleanup(clock.stop)
        second = await self.another('second-sauce', 'Second sauce'); first = await self.layout(Line=[str(second['product'])])
        body = self.flow_body() | {'zone_layout_id': first['header']['id'], 'not_counted': [self.skip(second, 'no_container')]}
        body['lines'] = [dict(product_version_id=self.p['id'], profile_id=self.u['id'], evidence='Measured', zones=[{'zone_code': 'walk-in', 'quantity': '2', 'profile_id': self.u['id']}])]
        return second, first, body

    async def test_a_missed_item_keeps_the_counts_own_places_when_the_setup_changed_since(self):
        second, first, body = await self.zoned_fixture(); _, saved = await self.save_count(body)
        # In the morning a manager sets up the missing container, renames the counted item and moves the missed one.
        pan = await self.new_version('unit_profiles', second['profile'], source_unit='invented pan', base_units_per_source_unit='2', revision=1, predecessor_id=None)
        await self.new_version('product_versions', self.p['id'], name='Renamed sauce', revision=2, predecessor_id=self.p['id'])
        await self.layout()
        screen = await self.read_missed(saved)
        self.assertEqual((screen['zoneLayout']['header']['id'], [z['zone_code'] for z in screen['zoneLayout']['zones'] if z['product_ids']]), (first['header']['id'], ['walk-in', 'line']))
        self.assertIn(str(pan), {u['id'] for u in screen['profiles']})
        zones = [{'zone_code': 'walk-in', 'quantity': '1', 'profile_id': str(second['profile'])}, {'zone_code': 'line', 'quantity': '3', 'profile_id': str(pan)}]
        _, done = await self.save_missed(saved, self.missed_body(second, zones=zones)); snap = done['event']['review_snapshot']
        self.same_line(saved['review_snapshot'], snap)
        self.assertEqual(snap['zones'][self.p['product_id']], saved['review_snapshot']['zones'][self.p['product_id']])
        async with self.pool.acquire() as c:
            factor = await c.fetchval('SELECT base_units_per_source_unit FROM prep_inventory.unit_profiles WHERE id=$1', second['profile'])
            self.assertEqual(await c.fetchval('SELECT base_quantity FROM prep_inventory.count_observations WHERE event_id=$1 AND product_id=$2', UUID(done['event']['id']), second['product']), factor + 6)
            self.assertEqual(await c.fetchval('SELECT count(*) FROM prep_inventory.count_zone_quantities WHERE event_id=$1', UUID(done['event']['id'])), 3)

    async def test_a_missed_item_goes_onto_a_count_corrected_to_totals_and_one_placed_later_waits(self):
        second, first, body = await self.zoned_fixture()
        late = await self.another('late-sauce', 'Late sauce')   # set up before the count, given its place after it
        body['not_counted'].append(self.skip(late, 'not_reached')); _, saved = await self.save_count(body)
        await self.layout(Line=[str(second['product'])])
        self.assertEqual({i['name']: i['blocked'] for i in (await self.read_missed(saved))['items']}, {'Second sauce': None, 'Late sauce': "it was given its place after last night's count"})
        # The older correction screen saves item totals only.
        change = {'kind': 'replacement', 'replacement': self.flow_body(), 'reason': 'Invented fix'}; path = f"/api/pg/purchases/berts/prep-observations/count/{saved['id']}"
        p = await self.catalog.post(f'{path}/change-preview', json=change); self.assertEqual(p.status_code, 200, p.text)
        r = await self.catalog.post(f'{path}/changes', json={'change': change, 'expected_review_hash': p.json()['reviewHash'], 'reviewed': True}, headers={'Idempotency-Key': str(uuid4())})
        self.assertEqual(r.status_code, 200, r.text); fixed = r.json()['event']
        self.assertEqual({i['name']: i['blocked'] for i in (await self.read_missed(fixed))['items']}, {'Second sauce': None, 'Late sauce': None})
        zones = [{'zone_code': 'walk-in', 'quantity': '1.5'}, {'zone_code': 'line', 'quantity': '2'}]
        _, done = await self.save_missed(fixed, self.missed_body(second, zones=zones)); snap = done['event']['review_snapshot']
        self.same_line(fixed['review_snapshot'], snap); self.assertNotIn('zones', snap)
        self.assertEqual(D(next(l for l in snap['lines'] if l['product_id'] == str(second['product']))['quantity']), D('3.5'))

    async def test_the_count_sheet_reads_the_last_count_and_par_for_a_second_look(self):
        url = '/api/pg/purchases/berts/prep-observations/setup'
        first = (await self.catalog.get(url)).json()
        self.assertEqual(first['lastCounts'], {})
        plan = self.maker_plan; factor = D(self.u['base_units_per_source_unit'])
        self.assertEqual(D(first['pars'][self.p['product_id']]), max(D(plan['weekday_par']), D(plan['weekend_par'])) * factor)
        await self.save_count(self.flow_body(stamp='2026-10-07T22:00:00-04:00'))
        body = self.flow_body(); body['lines'][0]['quantity'] = '3'
        await self.save_count(body)
        # The latest one, in base units, with its night; another store's count is never read here.
        last = (await self.catalog.get(url)).json()['lastCounts'][self.p['product_id']]
        self.assertEqual((last['business_date'], D(last['base_quantity'])), ('2026-10-08', D(3) * factor))
        # When it was taken, so the screen can tell tonight's count from one taken earlier in the day.
        self.assertEqual(datetime.fromisoformat(last['performed_at']), datetime.fromisoformat(body['performed_at']))
        self.assertEqual((await self.catalog.get(url.replace('berts', 'rudds'))).json()['lastCounts'], {})

    def answer(self, version=None, **more):
        return dict(product_version_id=str(version or self.p['id']), answer='right', **(more or dict(asked='last', compared_with='4.5')))

    async def test_what_the_closer_was_asked_and_answered_is_kept_on_the_count(self):
        second = await self.another('second-sauce', 'Second sauce')
        lines = [*self.flow_body()['lines'], dict(product_version_id=str(second['version']), profile_id=str(second['profile']), quantity='3', evidence='Measured')]
        body = self.flow_body() | {'lines': lines, 'answers': [self.answer(), self.answer(asked='unit', zone_code='line', source_unit='bucket'), self.answer(second['version'], asked='par', compared_with='1')]}
        review, saved = await self.save_count(body)
        snap = saved['review_snapshot']; mine = next(l for l in snap['lines'] if l['product_id'] == self.p['product_id'])
        by = {(c['name'], c['asked']): c for c in snap['checks']}
        self.assertEqual({k: (D(c['counted']), c.get('compared_with'), c.get('zone_code'), c.get('source_unit'), c['answer']) for k, c in by.items()},
                         {(self.p['name'], 'last'): (D(mine['base_quantity']), '4.5', None, None, 'right'), (self.p['name'], 'unit'): (D(mine['base_quantity']), None, 'line', 'bucket', 'right'),
                          ('Second sauce', 'par'): (D(3), '1', None, None, 'right')})
        self.assertEqual(review['checks'], snap['checks'])
        # A count with nothing asked saves exactly as it did before.
        plain, _ = await self.save_count(self.flow_body(stamp='2026-10-08T22:30:00-04:00') | {'lines': lines})
        self.assertNotIn('checks', plain); self.assertNotIn('answers', plain['body'])
        # Correcting one number keeps what was asked about the other and drops what was asked about the old number.
        change = {'kind': 'replacement', 'reason': 'Invented recount', 'replacement': self.flow_body() | {'lines': [lines[0] | {'quantity': '1'}, lines[1]]}}
        fixed = await self.catalog.post(f"/api/pg/purchases/berts/prep-observations/count/{saved['id']}/change-preview", json=change)
        self.assertEqual(fixed.status_code, 200, fixed.text)
        self.assertEqual([c['name'] for c in fixed.json()['review']['checks']], ['Second sauce'])

    async def made_here(self, amount, at, kind='production'):
        ident = uuid4()
        async with self.pool.acquire() as c, c.transaction():
            await c.execute('SET LOCAL session_replication_role = replica')
            await c.execute("""INSERT INTO prep_inventory.batch_events(id,store_id,root_id,revision,kind,product_id,product_version_id,recipe_version_id,base_unit,
                performed_at,business_date,timezone_name,reason,review_snapshot,review_hash,recorded_by,request_key,request_fingerprint)
                VALUES($1,'berts',$1,1,'initial',$2,$3,$4,$5,$6,$7,'America/New_York','Invented batch',$8,$9,'tester',$10,$9)""", ident, UUID(self.p['product_id']), UUID(self.p['id']),
                UUID(self.r['id']), self.p['base_unit'], datetime.fromisoformat(at), date.fromisoformat(at[:10]), {'usableBaseOutput': str(amount)}, b'\x01' * 32, uuid4())
        return ident

    async def checks(self, quantity, stamp='2026-10-08T22:00:00-04:00', **more):
        body = self.flow_body(stamp=stamp) | more; body['lines'] = [body['lines'][0] | {'quantity': quantity}]
        r = await self.catalog.post('/api/pg/purchases/berts/prep-observations/count/preview', json=body)
        self.assertEqual(r.status_code, 200, r.text); return r.json()['review'].get('checks') or []

    async def test_more_than_there_could_be_is_marked_even_when_the_screen_did_not_ask(self):
        f = D(self.u['base_units_per_source_unit'])
        self.assertEqual(await self.checks('500'), [])     # nothing to compare with yet
        await self.save_count(self.flow_body(stamp='2026-10-07T22:00:00-04:00') | {'lines': [self.flow_body()['lines'][0] | {'quantity': '10'}]})
        await self.made_here(4 * f, '2026-10-08T10:00:00-04:00'); await self.made_here(50 * f, '2026-10-07T10:00:00-04:00')     # the second one is in that count
        # 10 last night + 4 made since = 14 at most, and up to 5% over isn't asked about.
        self.assertEqual(await self.checks('14.7'), [])
        [c] = await self.checks('14.8')
        self.assertEqual((c['asked'], D(c['counted']), D(c['compared_with']), D(c['last']), c['last_night'], D(c['added']), c['answer']),
                         ('possible', D('14.8') * f, 14 * f, 10 * f, '2026-10-07', 4 * f, None))
        # The closer's answer goes with it; the amount is worked out here, whatever the screen said.
        [c] = await self.checks('20', answers=[self.answer(asked='possible', compared_with='1') | {'answer': 'delivery_missing'}])
        self.assertEqual((D(c['compared_with']), c['answer']), (14 * f, 'delivery_missing'))
        # Asked, but possible after all: nothing to look at.
        self.assertEqual(await self.checks('12', answers=[self.answer(asked='possible', compared_with='1')]), [])
        # The screen gets the same limit.
        shown = (await self.catalog.get('/api/pg/purchases/berts/prep-observations/setup')).json()['possible'][self.p['product_id']]
        self.assertEqual((D(shown['most']), D(shown['last']), D(shown['added'])), (14 * f, 10 * f, 4 * f))

    async def test_a_second_count_the_same_night_is_checked_against_the_night_before(self):
        one = lambda q, stamp: self.save_count(self.flow_body(stamp=stamp) | {'lines': [self.flow_body()['lines'][0] | {'quantity': q}]})
        await one('10', '2026-10-07T22:00:00-04:00'); await one('2', '2026-10-08T21:00:00-04:00')
        self.assertEqual(await self.checks('9'), [])                                         # 2 was typed first tonight, but 10 were here last night
        self.assertEqual(await self.checks('9', stamp='2026-10-09T01:30:00-04:00'), [])      # past midnight is still tonight
        self.assertEqual(len(await self.checks('9', stamp='2026-10-09T22:00:00-04:00')), 1)  # the next night it is 2 at most
        # A recount in the day is the last count for that evening, and is itself compared with the night before.
        self.assertEqual([D(c['compared_with']) for c in await self.checks('9', stamp='2026-10-09T09:00:00-04:00')], [D(2)])
        await one('9', '2026-10-09T09:00:00-04:00'); self.assertEqual(await self.checks('9', stamp='2026-10-09T20:00:00-04:00'), [])
        # Counted at none, and none made since: any is too many.
        await one('0', '2026-10-09T21:00:00-04:00'); self.assertEqual([D(c['compared_with']) for c in await self.checks('1', stamp='2026-10-10T22:00:00-04:00')], [D(0)])

    async def test_a_corrected_container_size_is_used_for_both_nights(self):
        big = await self.profile(self.p, unit='invented pan', factor='8')
        line = lambda u, q: {'lines': [self.flow_body()['lines'][0] | {'profile_id': u['id'], 'quantity': q}]}
        await self.save_count(self.flow_body(stamp='2026-10-07T22:00:00-04:00') | line(big, '7'))
        right = await self.profile(self.p, unit='invented pan', factor='3', predecessor=big['id'])
        async with self.pool.acquire() as c: most = await count_checks.most_possible(c, 'berts', datetime.fromisoformat('2026-10-08T22:00:00-04:00'), 'America/New_York')
        self.assertEqual(D(most[self.p['product_id']]['most']), D(21))     # 7 pans of 3, not the 56 it was saved as
        body = self.flow_body() | line(right, '8')
        r = await self.catalog.post('/api/pg/purchases/berts/prep-observations/count/preview', json=body)
        self.assertEqual([D(c['compared_with']) for c in r.json()['review']['checks']], [D(21)])

    async def test_correcting_a_number_takes_its_mark_off_and_a_later_batch_does_not(self):
        f = D(self.u['base_units_per_source_unit'])
        await self.save_count(self.flow_body(stamp='2026-10-07T22:00:00-04:00') | {'lines': [self.flow_body()['lines'][0] | {'quantity': '10'}]})
        body = self.flow_body() | {'answers': [self.answer(asked='possible', compared_with='10')]}; line = body['lines'][0]
        _, saved = await self.save_count(body | {'lines': [line | {'quantity': '40'}]})
        self.assertEqual([c['answer'] for c in saved['review_snapshot']['checks']], ['right'])
        await self.made_here(100 * f, '2026-10-09T09:00:00-04:00')     # after the count, so it explains nothing about it
        async def corrected(q):
            r = await self.catalog.post(f"/api/pg/purchases/berts/prep-observations/count/{saved['id']}/change-preview",
                                        json={'kind': 'replacement', 'reason': 'Invented recount', 'replacement': self.flow_body() | {'lines': [line | {'quantity': q}]}})
            self.assertEqual(r.status_code, 200, r.text); return [c['answer'] for c in r.json()['review'].get('checks') or []]
        self.assertEqual((await corrected('4'), await corrected('40'), await corrected('30')), ([], ['right'], [None]))

    async def test_a_cooks_report_since_the_last_count_silences_the_check_but_not_a_correction(self):
        one = lambda q, stamp: self.flow_body(stamp=stamp) | {'lines': [self.flow_body()['lines'][0] | {'quantity': q}]}
        await self.save_count(one('10', '2026-10-07T22:00:00-04:00'))
        said = {'answers': [self.answer(asked='possible', compared_with='10') | {'answer': 'delivery_missing'}]}
        _, saved = await self.save_count(one('40', '2026-10-08T22:00:00-04:00') | said)
        task, report = uuid4(), uuid4()
        async with self.pool.acquire() as c, c.transaction():
            # The columns of 20261007_staff_prep_production.sql that this reads; the rest of that setup isn't in this fixture.
            await c.execute('''CREATE TABLE prep_inventory.staff_production_submissions(id uuid, store_id text, predecessor_id uuid, task_id uuid, kind text, recorded_at timestamptz);
                CREATE TABLE prep_inventory.staff_production_decisions(submission_id uuid, decision text, batch_event_id uuid); SET LOCAL session_replication_role = replica''')
            await c.execute('''INSERT INTO prep_inventory.day_tasks(id,version_id,store_id,ordinal,product_id,planning_version_id,recipe_version_id,unit_profile_id,included,planned_quantity,factor,planned_base_quantity,task_snapshot)
                VALUES($1,$1,'berts',1,$2,$1,$1,$1,true,1,1,1,'{}')''', task, UUID(self.p['product_id']))
            await c.execute("INSERT INTO prep_inventory.staff_production_submissions VALUES($1,'berts',NULL,$2,'submit','2026-10-09T10:00:00-04:00')", report, task)
        self.assertEqual(await self.checks('500', stamp='2026-10-09T22:00:00-04:00'), [])     # some was made, and no manager has saved how much
        change = {'kind': 'replacement', 'reason': 'Invented recount', 'replacement': one('40', '2026-10-08T22:00:00-04:00')}
        r = await self.catalog.post(f"/api/pg/purchases/berts/prep-observations/count/{saved['id']}/change-preview", json=change)
        self.assertEqual([(c['asked'], c['answer']) for c in r.json()['review']['checks']], [('possible', 'delivery_missing')])
        # A number changed on that correction can't be judged by what was only saved after the count, and an unchanged one isn't looked at again.
        batch = await self.made_here(50, '2026-10-09T11:00:00-04:00')
        await self.pool.execute("INSERT INTO prep_inventory.staff_production_decisions VALUES($1,'accepted',$2)", report, batch)
        await self.pool.execute("UPDATE prep_inventory.staff_production_submissions SET recorded_at='2026-10-08T10:00:00-04:00'")
        change['replacement'] = one('41', '2026-10-08T22:00:00-04:00')
        r = await self.catalog.post(f"/api/pg/purchases/berts/prep-observations/count/{saved['id']}/change-preview", json=change)
        self.assertEqual(r.json()['review'].get('checks') or [], [])
        await self.pool.execute("UPDATE prep_inventory.staff_production_decisions SET decision='rejected', batch_event_id=NULL")     # nothing was made after all
        r = await self.catalog.post(f"/api/pg/purchases/berts/prep-observations/count/{saved['id']}/change-preview", json=change)
        self.assertEqual([c['asked'] for c in r.json()['review']['checks']], ['possible'])
        await self.pool.execute('DELETE FROM prep_inventory.staff_production_decisions')
        # A report nobody ever looked at from before the last count was on the shelf then.
        await self.pool.execute("UPDATE prep_inventory.staff_production_submissions SET recorded_at='2026-10-08T10:00:00-04:00'")
        self.assertEqual([c['asked'] for c in await self.checks('500', stamp='2026-10-09T22:00:00-04:00')], ['possible'])

    async def test_a_flagged_number_goes_from_the_count_to_the_morning_and_a_correction_takes_it_off(self):
        one = lambda q, stamp: self.flow_body(stamp=stamp) | {'lines': [self.flow_body()['lines'][0] | {'quantity': q}]}
        await self.save_count(one('2', '2026-10-07T22:00:00-04:00'))
        limit = (await self.catalog.get('/api/pg/purchases/berts/prep-observations/setup')).json()['possible'][self.p['product_id']]['most']
        _, saved = await self.save_count(one('40', '2026-10-08T22:00:00-04:00') | {'answers': [self.answer(asked='possible', compared_with=limit)]})
        async def morning():
            night = await self.catalog.get('/api/pg/purchases/berts/night-count-status/2026-10-08'); away = await self.catalog.get('/api/pg/purchases/rudds/night-count-status/2026-10-08')
            sheet = await self.catalog.get(f'/api/pg/purchases/berts/bulk-prep-sheet/{RUN}')
            self.assertEqual([r.status_code for r in (night, away, sheet)], [200] * 3); self.assertFalse([c for f in away.json()['flows'] for c in (f['count'] or {}).get('checks') or []])
            own = sheet.json()['sections'][0]
            return [[(c['name'], c['asked'], D(c['counted']), c['answer']) for c in x] for x in (next(f for f in night.json()['flows'] if f['track'] == 'bulk')['count']['checks'], own['checks'])], D(own['lines'][0]['need_base_quantity'])
        flagged = [(self.p['name'], 'possible', D(40), 'right')]
        self.assertEqual(await morning(), ([flagged, flagged], D(0)))     # it says there is enough, which is why someone looks first
        change = {'kind': 'replacement', 'reason': 'Invented recount', 'replacement': one('1', '2026-10-08T22:00:00-04:00')}; url = f"/api/pg/purchases/berts/prep-observations/count/{saved['id']}"
        plan = await self.catalog.post(url + '/change-preview', json=change); self.assertEqual(plan.status_code, 200, plan.text)
        done = await self.catalog.post(url + '/changes', json={'change': change, 'expected_review_hash': plan.json()['reviewHash'], 'reviewed': True}, headers={'Idempotency-Key': str(uuid4())})
        self.assertEqual(done.status_code, 200, done.text)
        self.assertEqual(await morning(), ([[], []], D(4)))

    async def test_a_check_that_fails_never_holds_up_the_count(self):
        await self.save_count(self.flow_body(stamp='2026-10-07T22:00:00-04:00'))
        async def broken(conn, *a): await conn.fetch('SELECT * FROM prep_inventory.no_such_table')
        with patch.object(count_checks, 'most_possible', broken), self.assertLogs(count_checks.log, 'ERROR'):
            _, saved = await self.save_count(self.flow_body() | {'lines': [self.flow_body()['lines'][0] | {'quantity': '500'}], 'answers': [self.answer(asked='par', compared_with='1')]})
            self.assertEqual([c['asked'] for c in saved['review_snapshot']['checks']], ['par'])
            self.assertEqual((await self.catalog.get('/api/pg/purchases/berts/prep-observations/setup')).json()['possible'], {})

    async def test_an_answer_never_holds_up_a_count(self):
        # About an item that has no number on this count: left out, and the count saves.
        second = await self.another('second-sauce', 'Second sauce')
        _, saved = await self.save_count(self.flow_body() | {'not_counted': [self.skip(second, 'not_found')], 'answers': [self.answer(second['version'])]})
        self.assertNotIn('checks', saved['review_snapshot'])

    async def test_an_answer_about_a_missed_item_joins_the_count(self):
        second, third, saved, body = await self.missed_fixture()
        self.assertTrue((await self.read_missed(saved))['keepsAnswers'])
        key = str(uuid4()); asked = body | {'answers': [self.answer(second['version'])]}
        preview, done = await self.save_missed(saved, asked, key)
        self.assertEqual([(c['name'], c['counted'], c['compared_with']) for c in done['event']['review_snapshot']['checks']], [('Second sauce', '3', '4.5')])
        _, last = await self.save_missed(done['event'], self.missed_body(third, '0'))
        self.assertEqual([c['name'] for c in last['event']['review_snapshot']['checks']], ['Second sauce'])

    async def test_only_an_item_on_the_count_can_be_marked_not_counted(self):
        second = await self.copy_to_rudds('5', store='rudds', identity='second-sauce', name='Second sauce')
        away = await self.catalog.post('/api/pg/purchases/berts/prep-observations/count/preview',
                                       json=self.flow_body() | {'not_counted': [dict(product_version_id=str(second['version']), reason='not_found')]})
        self.assertEqual(away.status_code, 422, away.text)

    async def test_one_item_that_could_not_be_counted_does_not_hold_the_request(self):
        await self.copy_to_rudds('0', store='berts', identity='second-sauce', name='Second sauce')
        second = await self.copy_to_rudds('9', identity='second-sauce', name='Second sauce')
        # Missing with no reason still stops the whole request.
        held = await self.request(dict(run_date=RUN, kind='scheduled', count_event_id=str(await self.rudds_count('12', at='21:00')), note='Bulk count'))
        self.assertEqual(held.status_code, 409, held.text); self.assertIn('Second sauce', held.text)
        reason = dict(product_id=str(second['product']), product_version_id=str(second['version']), name='Second sauce', reason='not_found')
        sent = await self.scheduled(await self.rudds_count('12', snapshot={'body': {'track': 'bulk'}, 'not_counted': [reason]}))
        self.assertEqual([D(l['requested_base_quantity']) for l in sent['lines']], [D(18)])
        self.assertEqual(sent['review_snapshot']['not_counted'], [dict(product_id=str(second['product']), name='Second sauce', reason='not_found')])

    async def flow_tracks(self):
        setup = await self.catalog.get('/api/pg/purchases/berts/prep-observations/setup')
        self.assertEqual(setup.status_code, 200, setup.text)
        return setup.json()['tracks']

    async def test_a_retired_item_never_counted_is_off_the_count(self):
        """Jeff 2026-12-22 ("Build it"): a retired test item leaves the count sheet once nothing of it is left."""
        status = lambda: self.catalog.get('/api/pg/purchases/berts/night-count-status/2026-10-08')
        bulk_scope = lambda r: next(f['items_in_scope'] for f in r.json()['flows'] if f['track'] == 'bulk')
        self.assertEqual(bulk_scope(await status()), 1)
        r = await self.edit(dict(action='retire', note='Invented retirement'), version=2); self.assertEqual(r.status_code, 200, r.text)
        self.assertNotIn(self.p['product_id'], await self.flow_tracks())
        # Codex P2 on #168: the nightly status asks for no Bulk count when nothing is left to count.
        r = await status(); self.assertEqual(r.status_code, 200, r.text); self.assertEqual(bulk_scope(r), 0)
        # A night nobody counted before it was retired still says Bulk was due (Codex on #233); a night after that doesn't.
        async with self.pool.acquire() as c, c.transaction():
            await c.execute('SET LOCAL session_replication_role = replica')
            await c.execute("""UPDATE prep_inventory.planning_versions SET recorded_at=CASE WHEN active THEN '2026-10-01 12:00-04'::timestamptz ELSE '2026-10-09 09:00-04' END
                WHERE product_id=$1""", UUID(self.p['product_id']))
        for night, due in (('2026-10-08', 1), ('2026-10-09', 0)):
            r = await self.catalog.get(f'/api/pg/purchases/berts/night-count-status/{night}'); self.assertEqual(r.status_code, 200, r.text)
            flow = next(f for f in r.json()['flows'] if f['track'] == 'bulk')
            self.assertEqual((flow['status'], flow['items_in_scope'], flow['items_planned_then']), ('missing', 0, due))
        held = await self.catalog.post('/api/pg/purchases/berts/prep-observations/count/preview', json=self.flow_body())
        self.assertEqual(held.status_code, 422, held.text)
        # A whole-store count still covers every item.
        _, whole = await self.save_count(self.flow_body(track=None))
        self.assertTrue(whole['id'])

    async def test_a_retired_item_stays_on_the_count_until_it_is_counted_down_to_zero(self):
        pid = self.p['product_id']
        await self.save_count(self.flow_body())  # 2 on hand
        r = await self.edit(dict(action='retire', note='Invented retirement'), version=2); self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual((await self.flow_tracks())[pid], 'bulk')
        review, _ = await self.save_count(self.flow_body(stamp='2026-10-08T23:00:00-04:00') | {'lines': [self.flow_body()['lines'][0] | {'quantity': '0'}]})
        self.assertEqual(review['scope'], [pid])
        self.assertNotIn(pid, await self.flow_tracks())
        # A report on a night gone by goes by the stock of that night: retired with some left, it was due until it was counted down.
        async with self.pool.acquire() as c, c.transaction():
            await c.execute('SET LOCAL session_replication_role = replica')
            await c.execute("""UPDATE prep_inventory.planning_versions SET recorded_at=CASE WHEN active THEN '2026-10-01 12:00-04'::timestamptz ELSE '2026-10-06 09:00-04' END
                WHERE product_id=$1""", UUID(pid))
            for quantity, night in ((2, '2026-10-05'), (0, '2026-10-08')):
                await c.execute("""UPDATE prep_inventory.observations SET business_date=$2::date, performed_at=($2::date + time '22:00') AT TIME ZONE 'America/New_York',
                    recorded_at=($2::date + time '22:01') AT TIME ZONE 'America/New_York' WHERE id IN
                    (SELECT event_id FROM prep_inventory.count_observations WHERE product_id=$1 AND (quantity=0)=($3::int=0))""", UUID(pid), date.fromisoformat(night), quantity)
        for night, due in (('2026-10-07', 1), ('2026-10-08', 1), ('2026-10-09', 0)):
            r = await self.catalog.get(f'/api/pg/purchases/berts/night-count-status/{night}'); self.assertEqual(r.status_code, 200, r.text)
            flow = next(f for f in r.json()['flows'] if f['track'] == 'bulk')
            self.assertEqual((night, flow['items_in_scope'], flow['items_planned_then']), (night, 0, due))
        # Made again after that count: it is on the shelf, so it is counted again.
        made = uuid4()
        async with self.pool.acquire() as c, c.transaction():
            await c.execute('SET LOCAL session_replication_role = replica')
            await c.execute("""INSERT INTO prep_inventory.batch_events(id,store_id,root_id,revision,kind,product_id,product_version_id,recipe_version_id,base_unit,
                performed_at,business_date,timezone_name,reason,review_snapshot,review_hash,recorded_by,request_key,request_fingerprint)
                VALUES($1,'berts',$1,1,'initial',$2,$3,$4,$5,'2026-10-09T05:30:00-04:00','2026-10-09','America/New_York','Invented batch','{}'::jsonb,$6,'tester',$7,$6)""",
                made, UUID(pid), UUID(self.p['id']), UUID(self.r['id']), self.p['base_unit'], b'\x01' * 32, uuid4())
        self.assertEqual((await self.flow_tracks())[pid], 'bulk')
        async def then(night, **batch):
            """What was due that night, with the batch saved (and perhaps voided) at these times."""
            async with self.pool.acquire() as c, c.transaction():
                await c.execute('SET LOCAL session_replication_role = replica')
                await c.execute('DELETE FROM prep_inventory.batch_events WHERE predecessor_id=$1', made)
                await c.execute('UPDATE prep_inventory.batch_events SET recorded_at=$2::text::timestamptz WHERE id=$1', made, batch['saved'])
                if batch.get('voided'):
                    await c.execute("""INSERT INTO prep_inventory.batch_events SELECT (jsonb_populate_record(b, jsonb_build_object('id', gen_random_uuid(), 'predecessor_id', b.id, 'revision', 2,
                        'kind', 'void', 'request_key', gen_random_uuid(), 'recorded_at', $2::text::timestamptz))).* FROM prep_inventory.batch_events b WHERE b.id=$1""", made, batch['voided'])
            r = await self.catalog.get(f'/api/pg/purchases/berts/night-count-status/{night}'); self.assertEqual(r.status_code, 200, r.text)
            return next(f['items_planned_then'] for f in r.json()['flows'] if f['track'] == 'bulk')
        # What was due a night goes by what was saved by then (Codex on #233): not by a batch entered later for that day, nor less one voided later.
        self.assertEqual(await then('2026-10-09', saved='2026-10-09 05:31-04'), 1)
        self.assertEqual(await then('2026-10-09', saved='2026-10-10 09:00-04'), 0)
        self.assertEqual(await then('2026-10-09', saved='2026-10-09 05:31-04', voided='2026-10-10 09:00-04'), 1)
        self.assertEqual(await then('2026-10-09', saved='2026-10-09 05:31-04', voided='2026-10-09 12:00-04'), 0)
        self.assertEqual(await then('2026-10-09', saved='2026-10-09 05:31-04'), 1)
        review, _ = await self.save_count(self.flow_body(stamp='2026-10-09T22:00:00-04:00'))
        self.assertEqual(review['scope'], [pid])

    async def test_a_retired_item_with_a_bulk_delivery_on_its_way_or_checked_in_stays_on_the_count(self):
        """Codex P2 on #168: stock can also arrive by Bulk delivery, not only by production."""
        pid, request = self.p['product_id'], uuid4()
        _, zero = await self.save_count(self.flow_body() | {'lines': [self.flow_body()['lines'][0] | {'quantity': '0'}]})
        r = await self.edit(dict(action='retire', note='Invented retirement'), version=2); self.assertEqual(r.status_code, 200, r.text)
        self.assertNotIn(pid, await self.flow_tracks())
        async def write(sql, *args):
            async with self.pool.acquire() as c, c.transaction():
                await c.execute('SET LOCAL session_replication_role = replica'); await c.execute(sql, *args)
        async def step(action, quantity, handoff=None, held='0', request=request):
            event = uuid4()
            await write("INSERT INTO prep_inventory.bulk_events(id,request_id,action,store_id,handoff,note,actor,request_key,request_fingerprint) VALUES($1,$2,$3,'berts',$4,'x','tester',$5,$6)",
                        event, request, action, handoff, uuid4(), b'\x01' * 32)
            await write('INSERT INTO prep_inventory.bulk_event_lines(event_id,request_id,ordinal,base_quantity,held_base_quantity) VALUES($1,$2,1,$3,$4)', event, request, D(quantity), D(held))
        async def open_request(request):
            await write("""INSERT INTO prep_inventory.bulk_requests(id,store_id,maker_store_id,run_date,kind,day_group,count_event_id,note,actor,review_snapshot,request_key,request_fingerprint)
                VALUES($1,'berts','rudds',$2,'scheduled','weekend',$3,'x','tester','{}'::jsonb,$4,$5)""", request, date.fromisoformat(RUN), UUID(zero['id']), uuid4(), b'\x01' * 32)
            await write("""INSERT INTO prep_inventory.bulk_request_lines(request_id,store_id,maker_store_id,ordinal,product_id,maker_product_id,base_unit,requested_base_quantity)
                VALUES($1,'berts','rudds',1,$2,$2,$3,3)""", request, UUID(pid), self.p['base_unit'])
        # Codex P2 on #168: everything held at the maker for this store is still this store's stock on its count.
        held = uuid4(); await open_request(held)
        await step('fulfill', '0', 'delivery', held='3', request=held)
        self.assertEqual((await self.flow_tracks())[pid], 'bulk')
        await step('accept', '0', request=held)
        self.assertEqual((await self.flow_tracks())[pid], 'bulk')
        async with self.pool.acquire() as c, c.transaction():  # set that one aside to check the delivered path alone
            await c.execute('SET LOCAL session_replication_role = replica')
            await c.execute('DELETE FROM prep_inventory.bulk_event_lines WHERE request_id=$1', held)
        self.assertNotIn(pid, await self.flow_tracks())
        await write("""INSERT INTO prep_inventory.bulk_requests(id,store_id,maker_store_id,run_date,kind,day_group,count_event_id,note,actor,review_snapshot,request_key,request_fingerprint)
            VALUES($1,'berts','rudds',$2,'scheduled','weekend',$3,'x','tester','{}'::jsonb,$4,$5)""", request, date.fromisoformat(RUN), UUID(zero['id']), uuid4(), b'\x01' * 32)
        await write("""INSERT INTO prep_inventory.bulk_request_lines(request_id,store_id,maker_store_id,ordinal,product_id,maker_product_id,base_unit,requested_base_quantity)
            VALUES($1,'berts','rudds',1,$2,$2,$3,3)""", request, UUID(pid), self.p['base_unit'])
        self.assertNotIn(pid, await self.flow_tracks())  # requested only: nothing is coming yet
        await step('fulfill', '3', 'delivery')
        self.assertEqual((await self.flow_tracks())[pid], 'bulk')  # on its way
        await step('accept', '3')
        self.assertEqual((await self.flow_tracks())[pid], 'bulk')  # checked in after the count
        review, _ = await self.save_count(self.flow_body(stamp='2026-10-08T23:00:00-04:00'))
        self.assertEqual(review['scope'], [pid])

    async def test_a_scheduled_request_reads_the_latest_count_covering_bulk(self):
        whole = await self.rudds_count('12')
        await self.later_salad_count('rudds')
        sent = await self.scheduled(whole)
        self.assertEqual(sent['count_event_id'], str(whole))


@unittest.skipUnless(os.getenv('NATIVE_PURCHASE_TEST_DSN'), 'Disposable PG required')
class MakerCopyCountTests(BulkFlowCountTests):
    """Jeff 2026-12-21: Rudd's Bulk count is Rudd's own items. A maker's copy of a store it makes for, with no
    par of its own, leaves the maker's Bulk count; its run still makes exactly what that store requested."""
    for _name in [n for n in dir(BulkFlowCountTests) if n.startswith('test_')]:
        locals()[_name] = None
    del _name
    UNCOUNTED = True

    async def asyncSetUp(self):
        await super().asyncSetUp()
        async with self.pool.acquire() as c:
            for f in ('20261104_bulk_run_days.sql', '20261105_bulk_daily_pars.sql', '20261203_bulk_run_days_tue_fri.sql', '20261221_count_flows.sql',
                      *(('20261222_maker_copies_uncounted.sql',) if self.UNCOUNTED else ())):  # in apply order
                await c.execute((day.recovery.counts.native.ROOT / 'migrations' / f).read_text(encoding='utf-8'))
        # The daily-par migration adds planning columns after setup already queried them; drop cached plans.
        await self.pool.expire_connections()
        # Here Bert's makes for Rudd's: Bert's item becomes a copy with no par (Rudd's keeps its par of 30).
        r = await self.edit(self.payload(track='bulk', weekday_par='0', weekend_par='0'), version=2); self.assertEqual(r.status_code, 200, r.text)

    async def tracks(self):
        setup = await self.catalog.get('/api/pg/purchases/berts/prep-observations/setup')
        self.assertEqual(setup.status_code, 200, setup.text)
        return setup.json()['tracks']

    async def test_a_copy_with_no_par_leaves_the_bulk_count_and_the_run_makes_the_request(self):
        self.assertNotIn(self.p['product_id'], await self.tracks())
        held = await self.catalog.post('/api/pg/purchases/berts/prep-observations/count/preview', json=self.flow_body())
        self.assertEqual(held.status_code, 422, held.text)
        self.assertIn('No prepared items are planned on the bulk flow', held.text)
        # A whole-store count still covers every item.
        _, whole = await self.save_count(self.flow_body(track=None))
        self.assertTrue(whole['id'])
        sent = await self.scheduled(await self.rudds_count('12'))
        self.assertEqual(D(sent['lines'][0]['requested_base_quantity']), D(18))
        # No Bulk count from the night before: with no par the count cannot change the run, so it plans Rudd's 18.
        saved = await self.write_day(self.bulk_body())
        self.assertEqual(saved.status_code, 200, saved.text)
        t = saved.json()['draft']['review_snapshot']['tasks'][0]
        self.assertEqual((t['issue'], t['counted_base_quantity'], D(t['target_par']), D(t['needed_base_quantity']), D(t['batches']), D(t['planned_base_quantity'])),
                         (None, None, D(0), D(18), D(1), D(48)))
        # Only an active to-par copy leaves: made on a recurring schedule (its own fixed quantity) or retired
        # (stock may remain), it is counted (Codex P2 on #156).
        r = await self.edit(self.payload(track='bulk', weekday_par='0', weekend_par='0', schedule='recurring', recur_days=[4], fixed_quantity='1'), version=3)
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual((await self.tracks())[self.p['product_id']], 'bulk')
        r = await self.edit(self.payload(track='bulk', weekday_par='0', weekend_par='0'), version=4); self.assertEqual(r.status_code, 200, r.text)
        self.assertNotIn(self.p['product_id'], await self.tracks())
        r = await self.edit(dict(action='retire', note='Invented retirement'), version=5); self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual((await self.tracks())[self.p['product_id']], 'bulk')
        # With a par of its own the item is this store's again and back on its Bulk count.
        r = await self.edit(self.payload(track='bulk', weekday_par='5', weekend_par='5'), version=6); self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual((await self.tracks())[self.p['product_id']], 'bulk')
        review, _ = await self.save_count(self.flow_body(stamp='2026-10-08T23:00:00-04:00'))
        self.assertEqual(review['scope'], [self.p['product_id']])

    async def test_an_older_night_goes_by_who_the_item_was_made_for_then(self):
        """Codex on #233: this store's own item until Oct 6, Rudd's copy from then, and its own again from Oct 8."""
        r = await self.edit(self.payload(track='bulk', weekday_par='5', weekend_par='5'), version=3); self.assertEqual(r.status_code, 200, r.text)
        async def dated(rudds, *mine):
            async with self.pool.acquire() as c, c.transaction():
                await c.execute('SET LOCAL session_replication_role = replica')
                for revision, day in enumerate(mine, 1):
                    await c.execute("UPDATE prep_inventory.planning_versions SET recorded_at=($3::text || ' 09:00-04')::timestamptz WHERE product_id=$1 AND revision=$2", UUID(self.p['product_id']), revision, day)
                await c.execute("UPDATE prep_inventory.planning_versions SET recorded_at=($1::text || ' 09:00-04')::timestamptz WHERE store_id='rudds'", rudds)
        async def due(day):
            r = await self.catalog.get(f'/api/pg/purchases/berts/night-count-status/{day}'); self.assertEqual(r.status_code, 200, r.text)
            return next((f['items_in_scope'], f['items_planned_then']) for f in r.json()['flows'] if f['track'] == 'bulk')
        await dated('2026-10-01', '2026-10-01', '2026-10-01', '2026-10-06', '2026-10-08')
        self.assertEqual([await due(f'2026-10-0{d}') for d in (5, 6, 7, 8)], [(1, 1), (1, 0), (1, 0), (1, 1)])
        # Rudd's only set its item up on Oct 7, so before that there was no store to make it for.
        await dated('2026-10-07', '2026-10-01', '2026-10-01', '2026-10-06', '2026-10-08')
        self.assertEqual([await due(f'2026-10-0{d}') for d in (6, 7)], [(1, 1), (1, 0)])
        # A copy today that was this store's own then was still due then.
        r = await self.edit(self.payload(track='bulk', weekday_par='0', weekend_par='0'), version=4); self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual(await due('2026-10-08'), (0, 1))

    async def test_a_bulk_count_saved_before_its_items_left_can_still_be_corrected(self):
        r = await self.edit(self.payload(track='bulk', weekday_par='5', weekend_par='5'), version=3); self.assertEqual(r.status_code, 200, r.text)
        _, saved = await self.save_count(self.flow_body())
        r = await self.edit(self.payload(track='bulk', weekday_par='0', weekend_par='0'), version=4); self.assertEqual(r.status_code, 200, r.text)
        self.assertNotIn(self.p['product_id'], await self.tracks())
        # Codex P2 on #156: the flow has no items left to count, but the old count keeps its own scope.
        change = {'kind': 'replacement', 'replacement': self.flow_body(), 'reason': 'Invented recount'}
        fixed = await self.catalog.post(f"/api/pg/purchases/berts/prep-observations/count/{saved['id']}/change-preview", json=change)
        self.assertEqual(fixed.status_code, 200, fixed.text)
        self.assertEqual(fixed.json()['review']['scope'], [self.p['product_id']])

    async def test_a_missing_count_with_a_par_is_still_not_zero_stock(self):
        r = await self.edit(self.payload(track='bulk', weekday_par='5', weekend_par='5'), version=3); self.assertEqual(r.status_code, 200, r.text)
        p = await self.preview_day(self.bulk_body())
        self.assertEqual(p.status_code, 200, p.text)
        t = p.json()['review']['tasks'][0]
        self.assertEqual((t['planned_quantity'], t['issue']), (None, 'Physical prep count is missing for this product; no zero stock assumed'))


@unittest.skipUnless(os.getenv('NATIVE_PURCHASE_TEST_DSN'), 'Disposable PG required')
class MakerCopyAwaitingSetupTests(MakerCopyCountTests):
    """Until migrations/20261222_maker_copies_uncounted.sql is applied, the database cannot plan an uncounted
    item, so a maker's copy stays on its Bulk count."""
    for _name in [n for n in dir(MakerCopyCountTests) if n.startswith('test_')]:
        locals()[_name] = None
    del _name
    UNCOUNTED = False

    async def test_a_copy_stays_on_the_bulk_count_and_an_uncounted_copy_is_not_planned(self):
        self.assertEqual((await self.tracks())[self.p['product_id']], 'bulk')
        review, _ = await self.save_count(self.flow_body())
        self.assertEqual(review['scope'], [self.p['product_id']])
        await self.scheduled(await self.rudds_count('12'))
        p = await self.preview_day(self.bulk_body())
        self.assertEqual(p.status_code, 200, p.text)
        t = p.json()['review']['tasks'][0]
        self.assertEqual((t['planned_quantity'], t['issue']), (None, 'Physical prep count is missing for this product; no zero stock assumed'))


@unittest.skipUnless(os.getenv('NATIVE_PURCHASE_TEST_DSN'), 'Disposable PG required')
class BulkFlowAwaitingSetupTests(BulkSupplyDatabaseTests):
    """Until migrations/20261221_count_flows.sql is applied, a flow count could not feed a run, so none is taken."""
    for _name in [n for n in dir(BulkSupplyDatabaseTests) if n.startswith('test_')]:
        locals()[_name] = None
    del _name

    async def test_a_flow_count_waits_for_its_migration_and_the_setup_reports_no_flows(self):
        body = BulkFlowCountTests.flow_body(self)
        held = await self.catalog.post('/api/pg/purchases/berts/prep-observations/count/preview', json=body)
        self.assertEqual(held.status_code, 503, held.text)
        setup = (await self.catalog.get('/api/pg/purchases/berts/prep-observations/setup')).json()
        self.assertIsNone(setup['tracks'])
        body.pop('track')
        self.assertEqual((await self.catalog.post('/api/pg/purchases/berts/prep-observations/count/preview', json=body)).status_code, 200)
