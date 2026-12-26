"""Made, not received (Jeff 2026-12-24): another store's Bulk still at the kitchen is the owner's stock in its own place."""
import os
import unittest
from datetime import date, datetime, time, timedelta, timezone
from decimal import Decimal as D
from unittest.mock import patch
from uuid import UUID, uuid4
from zoneinfo import ZoneInfo

import asyncpg
from pydantic import ValidationError

import analytics
import bulk_forecast as forecast
import bulk_not_received as not_received
import bulk_quick_count as quick
import bulk_supply as bulk
import menu_portions as portions
import prep_count_checks as count_checks
import prep_missed_counts as missed_counts
import prep_observations as observations
import test_bulk_supply as supply
import test_menu_portions as portion_tests

ROOT = supply.day.recovery.counts.native.ROOT
MIGRATION, UNDO = 'migrations/20261224_made_not_received.sql', 'tools/ops/undo_20261224_made_not_received.sql'


class NotReceivedModelTests(unittest.TestCase):
    def test_a_move_says_what_it_is(self):
        line = dict(request_id=uuid4(), ordinal=1, base_quantity='1')
        for ok in (dict(action='received', lines=[line]), dict(action='thrown_out', reason='past_date', lines=[line]), dict(action='taken_back', move_id=uuid4())):
            not_received.MoveIn(**ok)
        for bad in (dict(action='received'), dict(action='received', lines=[line, line]), dict(action='received', reason='other', lines=[line]),
                    dict(action='thrown_out', lines=[line]), dict(action='taken_back'), dict(action='taken_back', move_id=uuid4(), lines=[line]),
                    dict(action='thrown_out', reason='past_date', in_count_at='2026-12-24T22:00:00-05:00', lines=[line]),
                    dict(action='received', in_count_at='2026-12-24T22:00:00-05:00', not_in_count_at='2026-12-24T22:00:00-05:00', lines=[line]),
                    dict(action='received', lines=[line | {'base_quantity': '0'}])):
            with self.assertRaises(ValidationError): not_received.MoveIn(**bad)

    def test_only_an_acceptance_says_what_is_still_there(self):
        line = dict(ordinal=1, base_quantity='1', still_there_base_quantity='1')
        bulk.StepIn(action='accept', note='x', lines=[line], in_count_at='2026-12-24T22:00:00-05:00')
        for bad in (dict(lines=[line]), dict(lines=[dict(ordinal=1, base_quantity='1')], in_count_at='2026-12-24T22:00:00-05:00')):
            with self.assertRaises(ValidationError): bulk.StepIn(action='fulfill', handoff='pickup', note='x', **bad)
        # A step saved without them keeps the retry check it had before they existed.
        plain = bulk.StepIn(action='accept', note='x', lines=[dict(ordinal=1, base_quantity='1')]).sent_as()
        self.assertEqual((set(plain), set(plain['lines'][0])), ({'action', 'handoff', 'lines', 'note'}, {'ordinal', 'base_quantity', 'held_base_quantity', 'packaging'}))

    def test_amounts_from_sales_take_off_what_is_made_and_not_received(self):
        line = {'on_hand_base_quantity': '5', 'incoming_base_quantity': '24', 'batch_base_yield': '40'}
        self.assertEqual(forecast.to_make(D(90), line), (D(61), D(2)))
        self.assertEqual(forecast.to_make(D(90), line | {'incoming_base_quantity': None}), (D(85), D(3)))


@unittest.skipUnless(os.getenv('NATIVE_PURCHASE_TEST_DSN'), 'Disposable PG required')
class NotReceivedDatabaseTests(supply.MakerCopyCountTests):
    """In this fixture Bert's makes Rudd's Bulk (test_bulk_supply), so Rudd's is the owner: par 30 lb. Dates follow the
    clock, because stock is received when it is recorded."""
    for _name in [n for n in dir(supply.MakerCopyCountTests) if n.startswith('test_')]:
        locals()[_name] = None
    del _name

    async def asyncSetUp(self):
        await super().asyncSetUp()
        flag = patch.dict(os.environ, {'PREP_EXECUTION_ENABLED': 'true'}); flag.start(); self.addCleanup(flag.stop)
        for name in ('20261005_prep_opening_sources.sql', '20261007_prep_execution.sql', '20261030_bulk_release_coverage.sql'): await self.run_sql('migrations/' + name)
        await self.run_sql(MIGRATION)
        # A count is saved on its own night, and its night is the one before a run. Stock moves are stamped by the database's
        # clock, so these counts are taken now for a night up to four days ahead. Only this throwaway database lets them.
        async with self.pool.acquire() as c:
            same_day = [r['conname'] for r in await c.fetch('''SELECT conname FROM pg_constraint WHERE conrelid='prep_inventory.observations'::regclass
                AND contype='c' AND pg_get_constraintdef(oid) LIKE '%business_date = %performed_at%' ''')]
            self.assertEqual(len(same_day), 1)
            await c.execute(f'ALTER TABLE prep_inventory.observations DROP CONSTRAINT "{same_day[0]}"')
        self.today = datetime.now(ZoneInfo(not_received.ZONE)).date()
        self.next_run = next(d for d in (self.today + timedelta(days=n) for n in range(1, 8)) if d.weekday() in (1, 4))
        self.product = str(self.requester['product'])

    async def run_sql(self, path):
        async with self.pool.acquire() as c: await c.execute((ROOT / path).read_text(encoding='utf-8'))
        await self.pool.expire_connections()

    async def made(self, sent, held, run=None):
        """Bert's signs off an amount for Rudd's today: sent, and kept there for Rudd's."""
        r = await self.request(dict(run_date=str(run or self.today), kind='spot', note='Invented need', lines=[dict(product_id=self.product, quantity=str(D(sent) + D(held)), reason='Invented')]))
        self.assertEqual(r.status_code, 200, r.text); rid = r.json()['request']['id']
        done = await self.step('berts', rid, dict(action='fulfill', handoff='pickup', note='Made', lines=[dict(ordinal=1, base_quantity=sent, held_base_quantity=held, packaging='Buckets')]))
        self.assertEqual(done.status_code, 200, done.text)
        return rid

    async def accept(self, rid, amount, still='0', **body):
        r = await self.step('rudds', rid, dict(action='accept', note='In', lines=[dict(ordinal=1, base_quantity=amount, **({'still_there_base_quantity': still} if still != '0' else {}))]) | body)
        self.assertEqual(r.status_code, 200, r.text); return r.json()['request']['lines'][0]

    async def supply(self, store='rudds'):
        r = await self.catalog.get(f'/api/pg/purchases/{store}/bulk-supply', params={'since': str(self.today - timedelta(days=28))})
        self.assertEqual(r.status_code, 200, r.text); return r.json()['made_not_received']

    async def left(self):
        return [(D(l['movable_base_quantity']), D(l['waiting_base_quantity'])) for l in (await self.supply())['lots']]

    async def move(self, action, rid=None, amount=None, key=None, store='rudds', **body):
        return await self.catalog.post(f'/api/pg/purchases/{store}/bulk-held-moves', headers={'Idempotency-Key': key or str(uuid4())},
                                       json=dict(action=action, **({'lines': [dict(request_id=rid, ordinal=1, base_quantity=amount)]} if rid else {}), **body))

    async def moved(self, *a, **k):
        r = await self.move(*a, **k); self.assertEqual(r.status_code, 200, r.text); return r.json()

    async def count(self, quantity, at, night=None):
        """Rudd's Bulk count for the next run, taken at a chosen moment."""
        event = await self.rudds_count(quantity, business_date=str(night or self.next_run - timedelta(days=1)))
        async with self.pool.acquire() as c, c.transaction():
            await c.execute('SET LOCAL session_replication_role = replica')
            await c.execute('UPDATE prep_inventory.observations SET performed_at=$2 WHERE id=$1', event, at)
        return event

    def ask(self, count, run=None): return dict(run_date=str(run or self.next_run), kind='scheduled', count_event_id=str(count), note='Invented count')

    async def test_three_made_two_moved_reads_one_not_received_and_only_for_its_owner(self):
        rid = await self.made('2', '1')
        self.assertEqual(await self.left(), [(D(1), D(2))])      # sent, not checked in yet
        await self.accept(rid, '2')
        mine, theirs = await self.supply(), await self.supply('berts')
        lot = mine['lots'][0]
        self.assertEqual((D(lot['movable_base_quantity']), D(lot['waiting_base_quantity']), lot['made_on'], lot['last_day'], lot['day'], lot['past_date'], lot['packaging']),
                         (D(1), D(0), str(self.today), str(self.today + timedelta(days=6)), 1, False, 'Buckets'))
        self.assertEqual((mine['holding'], theirs['lots']), ([], []), "the kitchen has none of it as its own")
        self.assertEqual([(l['store_id'], D(l['movable_base_quantity'])) for l in theirs['holding']], [('rudds', D(1))])

    def night(self, after):
        return datetime.combine(self.today + timedelta(days=after), time(22), ZoneInfo('America/New_York'))

    async def most(self, until=None):
        async with self.pool.acquire() as c: found = await count_checks.most_possible(c, 'rudds', self.night(1), 'America/New_York', until)
        m = found.get(self.product); return m and (D(m['last']), D(m['added']), D(m['most']))

    async def test_the_most_there_could_be_counts_each_delivery_once_wherever_it_is(self):
        await self.count('5', datetime.now(timezone.utc) - timedelta(days=2))
        self.assertEqual(await self.most(), (D(5), D(0), D(5)))
        rid = await self.made('2', '1'); all_in = (D(5), D(3), D(8))
        self.assertEqual(await self.most(), all_in)                                 # on its way, and one held
        await self.accept(rid, '2'); self.assertEqual(await self.most(), all_in)    # checked in
        await self.moved('received', rid, '0.5'); self.assertEqual(await self.most(), all_in)
        before = datetime.now(timezone.utc)
        await self.moved('thrown_out', rid, '0.5', reason='spoiled'); self.assertEqual(await self.most(), (D(5), D('2.5'), D('7.5')))
        self.assertEqual(await self.most(until=before), all_in)                     # it was still there for a count taken before that
        self.assertEqual(await self.most(until=datetime.now(timezone.utc) - timedelta(days=1)), (D(5), D(0), D(5)))     # signed off after the count being corrected
        # A count after all that has it, except what is still at the kitchen, which is none now.
        await self.count('6', datetime.now(timezone.utc) + timedelta(minutes=1), night=self.today)
        async with self.pool.acquire() as c: found = await count_checks.most_possible(c, 'rudds', self.night(3), 'America/New_York')
        self.assertEqual(D(found[self.product]['most']), D(6))
        # The kitchen's own number never has the other store's stock in it.
        async with self.pool.acquire() as c: self.assertEqual(await count_checks.most_possible(c, 'berts', self.night(1), 'America/New_York'), {})

    async def test_received_in_parts_and_the_rest_stays(self):
        rid = await self.made('0', '3'); await self.accept(rid, '0')
        key = str(uuid4())
        first = await self.moved('received', rid, '1.25', key=key)
        self.assertEqual([D(l['movable_base_quantity']) for l in first['made_not_received']['lots']], [D('1.75')])
        self.assertTrue((await self.moved('received', rid, '1.25', key=key))['replayed'])
        self.assertEqual((await self.move('received', rid, '1', key=key)).status_code, 409)      # a used key, another amount
        self.assertEqual(await self.left(), [(D('1.75'), D(0))])
        over = await self.move('received', rid, '2'); self.assertEqual(over.status_code, 409); self.assertIn('more than is left', over.text)
        self.assertEqual((await self.move('received', rid, '1', store='berts')).status_code, 404)   # the kitchen can't receive it
        self.assertEqual((await self.move('received', str(uuid4()), '1')).status_code, 404)
        await self.moved('received', rid, '1.75')
        after = await self.supply(); self.assertEqual((after['lots'], len(after['recent'])), ([], 2))
        self.assertNotIn('on_day', after)
        # The Daily report asks for one day, and gets all of it, however long ago and however many were recorded since.
        async with self.pool.acquire() as c, c.transaction():
            await c.execute('SET LOCAL session_replication_role = replica')
            await c.execute("""UPDATE prep_inventory.bulk_held_moves SET performed_at='2026-11-21 03:30:00+00', recorded_at='2026-11-21 03:30:00+00' WHERE base_quantity=1.75""")
        async def on(day, store='rudds'):
            r = await self.catalog.get(f'/api/pg/purchases/{store}/bulk-supply', params={'since': str(self.today), 'day': day}); self.assertEqual(r.status_code, 200, r.text)
            return [D(m['base_quantity']) for m in r.json()['made_not_received']['on_day']]
        self.assertEqual((await on('2026-11-20'), await on('2026-11-21'), await on('2026-11-20', 'berts')), ([D('1.75')], [], []))   # 10:30 PM on Nov 20 at the store

    async def test_thrown_out_is_the_owners_waste_and_a_mistake_is_taken_back(self):
        rid = await self.made('0', '3'); await self.accept(rid, '0')
        out = await self.moved('thrown_out', rid, '3', reason='past_date', note='Invented note')
        self.assertEqual(out['made_not_received']['lots'], [])
        async with self.pool.acquire() as c:
            mine = await analytics.waste(c, 'rudds', self.today, self.today, None); theirs = await analytics.waste(c, 'berts', self.today, self.today, None)
        self.assertEqual((mine['entries'], mine['by_reason'], D(mine['top_items'][0]['quantity']), theirs['entries']), (1, {'storage_spoilage': 1}, D(3), 0))
        move = out['made_not_received']['recent'][0]['id']
        self.assertEqual((await self.move('taken_back', move_id=move, store='berts')).status_code, 404)
        back = await self.moved('taken_back', move_id=move)
        self.assertEqual(([D(l['movable_base_quantity']) for l in back['made_not_received']['lots']], back['made_not_received']['recent']), ([D(3)], []))
        self.assertEqual((await self.move('taken_back', move_id=move)).status_code, 409)
        async with self.pool.acquire() as c: self.assertEqual((await analytics.waste(c, 'rudds', self.today, self.today, None))['entries'], 0)

    async def test_the_request_and_the_sheet_take_off_what_is_not_received(self):
        rid = await self.made('2', '4'); await self.accept(rid, '2')
        later = datetime.now(timezone.utc) + timedelta(hours=1)
        count = await self.count('5', later)       # after the 2 came in, so they are in the 5
        sheet = await self.catalog.get(f'/api/pg/purchases/berts/bulk-prep-sheet/{self.next_run}'); self.assertEqual(sheet.status_code, 200, sheet.text)
        self.assertEqual(sheet.json()['incoming_rule'], 'made_not_received')
        line = sheet.json()['sections'][1]['lines'][0]
        self.assertEqual([D(line[k]) for k in ('par_base_quantity', 'on_hand_base_quantity', 'incoming_base_quantity', 'need_base_quantity')], [D(30), D(5), D(4), D(21)])
        sent = await self.request(self.ask(count)); self.assertEqual(sent.status_code, 200, sent.text)
        line = sent.json()['request']['lines'][0]
        self.assertEqual([D(line[k]) for k in ('counted_base_quantity', 'not_received_base_quantity', 'requested_base_quantity')], [D(5), D(4), D(21)])
        line = (await self.catalog.get(f'/api/pg/purchases/berts/bulk-prep-sheet/{self.next_run}')).json()['sections'][1]['lines'][0]
        self.assertEqual([D(line[k]) for k in ('incoming_base_quantity', 'need_base_quantity')], [D(4), D(21)], 'the sent request says the same')

    async def test_stock_received_after_the_count_is_counted_once(self):
        rid = await self.made('2', '4')
        count = await self.count('5', datetime.now(timezone.utc))
        async def asked():
            p = await self.catalog.post('/api/pg/purchases/rudds/bulk-requests/preview', json=self.ask(count)); self.assertEqual(p.status_code, 200, p.text)
            return p.json()['review']['lines'][0]['requested_base_quantity'], p.json()['reviewHash']
        # The 2 sent aren't checked in, so they may be in the 5: they are taken as counted, never taken off twice.
        self.assertEqual(D((await asked())[0]), D(21))            # 30 - 5 - 4
        p = await self.catalog.post('/api/pg/purchases/rudds/bulk-requests/preview', json=self.ask(count)); self.assertEqual(len(p.json()['review']['not_checked_in']), 1)
        at = (await self.supply())['last_count_at']
        await self.accept(rid, '2', not_in_count_at=at)
        before = await asked(); self.assertEqual(D(before[0]), D(19))            # they came after it: 30 - 5 - 6
        await self.moved('received', rid, '1', not_in_count_at=at)
        self.assertEqual(before, await asked(), 'moving it after the count changes nothing')
        await self.moved('thrown_out', rid, '1', reason='spoiled')
        self.assertEqual(D((await asked())[0]), D(20))

    async def test_a_count_typed_in_after_the_check_in_never_takes_stock_off_twice(self):
        # Paper counts are typed in the next day: 6 came and were checked in, 1 more was received, and only then is the
        # night's count of 11 saved, dated before both. Nobody could be asked about it.
        rid = await self.made('6', '4'); at = datetime.now(timezone.utc)
        await self.accept(rid, '6'); await self.moved('received', rid, '1')
        count = await self.count('11', at)
        p = (await self.catalog.post('/api/pg/purchases/rudds/bulk-requests/preview', json=self.ask(count))).json()['review']
        self.assertEqual((D(p['lines'][0]['not_received_base_quantity']), D(p['lines'][0]['requested_base_quantity']), len(p['taken_as_counted'])), (D(3), D(16), 1))
        self.assertNotIn('not_checked_in', p)

    async def test_a_missed_item_waits_for_its_delivery_and_leaves_out_what_came_later(self):
        rid = await self.made('2', '4'); at = datetime.now(timezone.utc)
        event = await self.count('5', at)
        async with self.pool.acquire() as c, c.transaction():
            await c.execute('SET LOCAL session_replication_role = replica')
            await c.execute('DELETE FROM prep_inventory.count_observations WHERE event_id=$1', event)
            await c.execute('UPDATE prep_inventory.observations SET review_snapshot=$2 WHERE id=$1', event, {'body': {'track': 'bulk'}, 'not_counted': [{'product_id': self.product, 'name': 'Invented', 'reason': 'not_found'}]})
        async def found():
            async with self.pool.acquire() as c: return (await missed_counts.waiting(c, 'rudds', dict(await c.fetchrow('SELECT * FROM prep_inventory.observations WHERE id=$1', event)), None))[0]
        first = await found(); self.assertEqual((first['check_in_first'], first['blocked']), (True, "a Bulk delivery of it isn't checked in yet"))
        said = (await self.supply())['last_count_at']
        await self.accept(rid, '2', in_count_at=said); self.assertEqual((await found())['blocked'], None); self.assertIsNone((await found())['note'])
        await self.moved('received', rid, '1', not_in_count_at=said)
        self.assertEqual(((await found())['blocked'], (await found())['note'][:21]), (None, 'Some of it came in fr'))

    async def test_after_a_count_the_server_takes_no_guess(self):
        rid = await self.made('2', '4'); await self.count('5', datetime.now(timezone.utc))
        self.assertEqual((await self.move('received', rid, '1')).status_code, 409)
        late = await self.step('rudds', rid, dict(action='accept', note='In', lines=[dict(ordinal=1, base_quantity='2')])); self.assertEqual(late.status_code, 409, late.text)
        self.assertIn('already here for it', late.text)
        await self.accept(rid, '0')      # nothing came, so there is nothing to ask
        await self.moved('thrown_out', rid, '1', reason='missing')

    async def test_the_day_it_was_made(self):
        old = await self.made('0', '1', run=self.today - timedelta(days=8)); yesterday = await self.made('0', '2', run=self.today - timedelta(days=1)); early = await self.made('0', '3', run=self.today + timedelta(days=2))
        found = {l['request_id']: l['day'] for l in (await self.supply())['lots']}
        self.assertEqual((found[old], found[yesterday], found[early]), (1, 2, 1))

    async def test_stock_that_was_already_here_for_the_count_is_said_so(self):
        rid = await self.made('2', '4')
        async with self.pool.acquire() as c: signed = await c.fetchval("SELECT created_at FROM prep_inventory.bulk_events WHERE request_id=$1 AND action='fulfill'", UUID(rid))
        count = await self.count('5', datetime.now(timezone.utc)); at = (await self.supply())['last_count_at']
        self.assertEqual((await self.move('received', rid, '1', in_count_at='2026-12-23T03:00:00Z')).status_code, 409)
        self.assertEqual((await self.step('rudds', rid, dict(action='accept', note='In', in_count_at='2026-12-23T03:00:00Z', lines=[dict(ordinal=1, base_quantity='2')]))).status_code, 409)
        await self.accept(rid, '2', in_count_at=at); await self.moved('received', rid, '1', in_count_at=at)
        p = await self.catalog.post('/api/pg/purchases/rudds/bulk-requests/preview', json=self.ask(count))
        self.assertEqual(D(p.json()['review']['lines'][0]['requested_base_quantity']), D(22))         # 30 - 5 - the 3 still there
        async with self.pool.acquire() as c, c.transaction():                                         # now the last count is from before the sign-off
            await c.execute('SET LOCAL session_replication_role = replica'); await c.execute('UPDATE prep_inventory.observations SET performed_at=$2 WHERE id=$1', count, signed - timedelta(minutes=1))
        early = await self.move('received', rid, '1', in_count_at=(await self.supply())['last_count_at'])
        self.assertEqual(early.status_code, 422, early.text)

    async def test_a_short_delivery_stays_there_only_when_its_owner_says_so(self):
        rid = await self.made('5', '0')
        self.assertEqual((await self.step('rudds', rid, dict(action='accept', note='In', lines=[dict(ordinal=1, base_quantity='3', still_there_base_quantity='3')]))).status_code, 422)
        line = await self.accept(rid, '3', still='1')     # 1 still at the kitchen, 1 never came
        self.assertEqual((D(line['still_there_base_quantity']), D(line['shortfall_base_quantity'])), (D(1), D(1)))
        self.assertEqual(await self.left(), [(D(1), D(0))])
        async with self.pool.acquire() as c: found = await analytics.transfers(c, 'rudds', self.today, self.today, None)
        self.assertEqual([(D(d['still_owed']), D(d['sent_not_accepted'])) for d in found['bulk']['differences']], [(D(1), D(1))])

    async def test_from_day_seven_it_is_not_counted_on_and_asks_to_be_thrown_out(self):
        await self.made('0', '4'); now = datetime.now(timezone.utc)
        async with self.pool.acquire() as c:
            for days, amount in ((5, D(4)), (6, None)):
                self.assertEqual((await not_received.for_need(c, 'rudds', now, self.today + timedelta(days=days))).get(self.product), amount)
            for days, past in ((5, False), (6, True)):
                lot = (await not_received.lots(c, 'rudds', self.today + timedelta(days=days)))[0]
                self.assertEqual((lot['day'], lot['past_date'], lot['movable_base_quantity']), (days + 1, past, D(4)), 'it stays until someone throws it out')

    async def test_the_quick_check_counts_everything_made_and_not_received(self):
        rid = await self.made('2', '4'); await self.accept(rid, '2'); now = datetime.now(timezone.utc)
        waiting = await self.request(dict(run_date=str(self.today), kind='spot', note='Not made yet', lines=[dict(product_id=self.product, quantity='7', reason='Invented')]))
        self.assertEqual(waiting.status_code, 200, waiting.text)
        async with self.pool.acquire() as c:
            self.assertEqual(await quick.incoming(c, 'rudds', now, self.today + timedelta(days=2)), {self.product: D(11)})     # 4 there + 7 asked

    async def test_the_database_holds_the_rules_without_the_app(self):
        rid = UUID(await self.made('0', '3'))
        async def put(action='received', amount='1', store='rudds', reason=None, at='clock_timestamp()', takes_back=None, request=rid):
            async with self.pool.acquire() as c, c.transaction():
                return await c.fetchval(f'''INSERT INTO prep_inventory.bulk_held_moves(request_id,ordinal,store_id,action,base_quantity,reason,takes_back,performed_at,actor,request_key,request_fingerprint)
                    VALUES($1,1,$2,$3,$4,$5,$6,{at},'tester',$7,$8) RETURNING id''', request, store, action, D(amount), reason, takes_back, uuid4(), b'\x01' * 32)
        for bad in (dict(amount='3.1'), dict(store='berts'), dict(action='thrown_out'), dict(at="clock_timestamp()+interval '1 minute'"), dict(at="clock_timestamp()-interval '1 day'"), dict(amount='0'), dict(amount='NaN')):
            with self.assertRaises(asyncpg.PostgresError): await put(**bad)
        one = await put(amount='3')
        with self.assertRaises(asyncpg.PostgresError): await put(amount='0.1')
        with self.assertRaises(asyncpg.PostgresError): await put('taken_back', '2', takes_back=one)
        await put('taken_back', '3', takes_back=one)
        with self.assertRaises(asyncpg.PostgresError): await put('taken_back', '3', takes_back=one)
        async with self.pool.acquire() as c:
            for sql in ('UPDATE prep_inventory.bulk_held_moves SET base_quantity=1', 'DELETE FROM prep_inventory.bulk_held_moves'):
                with self.assertRaises(asyncpg.PostgresError): await c.execute(sql)

    async def test_the_request_guard_reads_the_same_amount_and_still_takes_an_older_apps_request(self):
        await self.made('0', '4'); count = await self.count('5', datetime.now(timezone.utc))
        async def put(asked, waiting):
            async with self.pool.acquire() as c, c.transaction():
                ident = await c.fetchval('''INSERT INTO prep_inventory.bulk_requests(store_id,maker_store_id,run_date,kind,day_group,count_event_id,note,actor,review_snapshot,request_key,request_fingerprint)
                    VALUES('rudds','berts',$1,'scheduled',$5,$2,'x','tester','{"lines":[{}]}',$3,$4) RETURNING id''', self.next_run, count, uuid4(), b'\x00' * 32,
                    'weekday' if self.next_run.weekday() == 1 else 'weekend')
                await c.execute('''INSERT INTO prep_inventory.bulk_request_lines(request_id,store_id,maker_store_id,ordinal,product_id,maker_product_id,base_unit,planning_version_id,factor,target_par,
                    counted_base_quantity,not_received_base_quantity,requested_base_quantity) VALUES($1,'rudds','berts',1,$2,$3,'lb',$4,1,30,5,$5,$6)''',
                    ident, self.requester['product'], UUID(self.p['product_id']), self.requester['plan'], waiting, D(asked))
        for asked, waiting, why in (('25', D(4), 'par minus counted'), ('25', D(0), 'made and not received changed'), ('21', None, 'par minus counted')):
            with self.assertRaisesRegex(asyncpg.PostgresError, why): await put(asked, waiting)
        await put('25', None)       # par minus counted, as the app before this asks

    async def test_the_dated_list_no_longer_makes_another_stores_bulk(self):
        sent = await self.request(self.ask(await self.count('12', datetime.now(timezone.utc)))); self.assertEqual(sent.status_code, 200, sent.text)
        saved = await self.write_day(self.bulk_body(), day=str(self.next_run)); self.assertEqual(saved.status_code, 200, saved.text)
        review = saved.json()['draft']['review_snapshot']
        self.assertEqual((D(review['tasks'][0]['planned_base_quantity']), review['uncovered_requests']), (D(0), []))
        # And its release waits for none of it.
        command = dict(action='release', draft_version_id=saved.json()['draft']['id'], reason='Invented review')
        ok = await self.catalog.post(f'/api/pg/purchases/berts/prep-execution/{self.next_run}/preview', params={'track': 'bulk'}, json=command, headers={'If-Match': '0'})
        self.assertEqual(ok.status_code, 200, ok.text)
        done = await self.catalog.post(f'/api/pg/purchases/berts/prep-execution/{self.next_run}/commands', params={'track': 'bulk'}, headers={'If-Match': '0', 'Idempotency-Key': str(uuid4())},
                                       json=dict(command=command, expected_review_hash=ok.json()['reviewHash'], reviewed=True))
        self.assertEqual(done.status_code, 200, done.text)
        # A released list holds back no request: what the store asks for is made from the Bulk prep sheet.
        self.assertEqual((await self.step('rudds', sent.json()['request']['id'], dict(action='cancel', note='Recounted'))).status_code, 200)
        again = await self.request(self.ask(await self.count('10', datetime.now(timezone.utc)))); self.assertEqual(again.status_code, 200, again.text)

    async def test_an_item_its_owner_retires_stays_off_the_kitchens_count(self):
        self.assertNotIn(self.p['product_id'], await self.tracks())
        async with self.pool.acquire() as c, c.transaction():
            await c.execute('SET LOCAL session_replication_role = replica')
            await c.execute('UPDATE prep_inventory.planning_versions SET active=false WHERE id=$1', self.requester['plan'])
        self.assertNotIn(self.p['product_id'], await self.tracks())
        sheet = await self.catalog.get(f'/api/pg/purchases/berts/bulk-prep-sheet/{self.next_run}'); self.assertEqual(sheet.status_code, 200, sheet.text)
        self.assertEqual(sheet.json()['sections'][0]['lines'], [])

    async def test_a_retired_item_held_at_the_kitchen_is_counted_only_once_it_is_received(self):
        rid = await self.made('0', '4'); await self.accept(rid, '0'); await self.count('0', datetime.now(timezone.utc))
        async with self.pool.acquire() as c, c.transaction():
            await c.execute('SET LOCAL session_replication_role = replica')
            await c.execute('UPDATE prep_inventory.planning_versions SET active=false WHERE id=$1', self.requester['plan'])
        async with self.pool.acquire() as c: self.assertIn(self.product, await observations.retired_cleared(c, 'rudds'))
        self.assertEqual(await self.left(), [(D(4), D(0))], 'and it is still on the owners made, not received list')
        await self.moved('received', rid, '1', not_in_count_at=(await self.supply())['last_count_at'])
        async with self.pool.acquire() as c: self.assertNotIn(self.product, await observations.retired_cleared(c, 'rudds'))

    async def test_made_against_sales_has_what_was_received_and_nothing_at_the_kitchen(self):
        await portion_tests.install_portions(self)
        rid = await self.made('2', '4'); await self.accept(rid, '2'); await self.moved('received', rid, '1')
        async with self.pool.acquire() as c:
            mine = await portions.prep_against_sales(c, 'rudds', self.today, self.today, None); theirs = await portions.prep_against_sales(c, 'berts', self.today, self.today, None)
        row = next(i for i in mine['items'] if str(i['product_id']) == self.product)
        self.assertEqual((row['bulk_received'], row['used']), (D(3), D(3)))
        self.assertEqual([i for i in theirs['items'] if str(i['product_id']) == self.p['product_id']], [])

    async def test_practice_sign_offs_from_before_the_start_are_left_out(self):
        rid = UUID(await self.made('0', '4'))
        async with self.pool.acquire() as c, c.transaction():
            await c.execute('SET LOCAL session_replication_role = replica')
            await c.execute("UPDATE prep_inventory.bulk_events SET created_at='2026-12-21 23:59-05' WHERE request_id=$1", rid)
        self.assertEqual(await self.left(), [])

    async def test_before_the_migration_and_after_its_undo_everything_is_as_it_was(self):
        rid = await self.made('2', '4'); await self.accept(rid, '2'); await self.moved('received', rid, '1')
        await self.run_sql(UNDO)
        async with self.pool.acquire() as c:
            self.assertEqual(await c.fetchval("SELECT count(*) FROM pg_tables WHERE schemaname='prep_inventory' AND tablename LIKE 'bulk_held_moves_kept_%'"), 1, 'what was recorded is kept')
        self.assertIsNone(await self.supply())
        self.assertEqual((await self.move('received', rid, '1')).status_code, 503)
        sent = await self.request(self.ask(await self.count('5', datetime.now(timezone.utc)))); self.assertEqual(sent.status_code, 200, sent.text)
        self.assertEqual(D(sent.json()['request']['lines'][0]['requested_base_quantity']), D(25))
        await self.run_sql(MIGRATION)
        self.assertEqual(await self.left(), [(D(4), D(0))])
