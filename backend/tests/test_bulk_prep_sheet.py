"""Tablet Bulk Prep Sheet: both stores' Bulk for one run, need and whole batches, and the made sign-off."""
import os
import unittest
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal as D
from unittest.mock import patch
from uuid import uuid4

from fastapi import HTTPException
from pydantic import ValidationError

import bulk_prep_sheet as sheet
import bulk_sheet_entries as entries
import prep_count_checks as count_checks
import prep_observations as observations


class SheetModelTests(unittest.TestCase):
    def test_need_is_par_minus_on_hand_in_whole_batches(self):
        # Par 5 gal at 128 fl oz per gal, 200 fl oz on hand: 440 fl oz needed, three 160 fl oz batches.
        m = sheet.line_math(D(640), D(200), D(160), D(128))
        self.assertEqual((m['need_base_quantity'], m['batches'], m['plan_base_quantity'], m['incoming_base_quantity']), (D(440), D(3), D(480), D(0)))
        self.assertEqual((m['need_quantity'], m['plan_quantity'], m['batch_yield']), (D('3.4375'), D('3.75'), D('1.25')))
        # Over par: nothing to make.
        self.assertEqual((sheet.line_math(D(5), D(9), D(48), D(1))['need_base_quantity'], sheet.line_math(D(5), D(9), D(48), D(1))['batches']), (D(0), D(0)))
        # Another store's request is already par minus its count.
        self.assertEqual(sheet.line_math(None, None, D(48), D(1), D(49))['batches'], D(2))

    def test_every_reason_an_item_was_not_counted_is_accepted_and_has_words(self):
        for reason in observations.NOT_COUNTED:
            self.assertEqual(observations.NotCounted(product_version_id=uuid4(), reason=reason).reason, reason)
        self.assertEqual(sheet.not_counted_issue({'reason': 'no_container', 'text': observations.NOT_COUNTED['no_container']}),
                         "Check before prep: last night's closer couldn't count it because its container isn't set up in the app.")
        with self.assertRaises(ValidationError): observations.NotCounted(product_version_id=uuid4(), reason='guess')

    def test_amounts_in_batches_for_the_sheet(self):
        line = sheet.batch_columns({'batch_base_yield': D(1088), 'par_base_quantity': D(620), 'on_hand_base_quantity': D(248),
                                    'incoming_base_quantity': D(0), 'need_base_quantity': D(372)})
        self.assertEqual([line[k] for k in ('par_batches', 'on_hand_batches', 'incoming_batches', 'need_batches')], [D('0.57'), D('0.23'), D('0.00'), D('0.34')])
        self.assertIsNone(sheet.batch_columns({'batch_base_yield': None, 'par_base_quantity': D(5)})['par_batches'])

    def test_on_hand_in_the_backup_container(self):
        setup = {'products': [{'id': 'v1', 'product_id': 'p1'}], 'unitProfiles': [
            {'product_version_id': 'v1', 'source_unit': 'qt', 'base_units_per_source_unit': '32'},
            {'product_version_id': 'v1', 'source_unit': 'Bucket', 'base_units_per_source_unit': '640'}]}
        line = sheet.container_columns({'product_id': 'p1', 'on_hand_base_quantity': D(1120)}, setup)
        self.assertEqual((line['container_unit'], line['on_hand_containers']), ('Bucket', D('1.75')))
        none = sheet.container_columns({'product_id': 'p2', 'on_hand_base_quantity': D(5)}, setup)
        self.assertEqual((none['container_unit'], none['on_hand_containers']), (None, None))

    def test_made_lines(self):
        sheet.MadeLine(ordinal=1, made='2.5', kept='0.5', batch_base_yield='640', packaging='2 buckets')
        sheet.MadeLine(ordinal=1, made_in='par_unit', made='15', packaging='15 each')
        for bad in (dict(made='1', kept='2', batch_base_yield='1'), dict(made='-1', batch_base_yield='1'), dict(made='1', batch_base_yield='1', extra='x'), dict(made='1')):
            with self.assertRaises(ValidationError): sheet.MadeLine(ordinal=1, **bad)
        self.assertIsNone(sheet.exact12(D('1e-13')))
        self.assertEqual(sheet.exact12(D('1.5')), D('1.500000000000'))


    def test_entries(self):
        base = dict(line_store_id='berts', product_id=str(uuid4()), batch_base_yield='48', made='1')
        self.assertIsNone(entries.EntryIn(**base).reason)
        entries.EntryIn(line_store_id='berts', product_id=str(uuid4()), made_in='par_unit', made='12')
        for bad in (dict(made='-1'), dict(batch_base_yield=None), dict(reason='  '), dict(made='NaN'), dict(extra='x')):
            with self.assertRaises(ValidationError): entries.EntryIn(**(base | bad))

    def test_pieces_are_checked_against_the_pieces_needed(self):
        ident = str(uuid4())
        chops = {'product_id': ident, 'name': 'Pork chops', 'source_unit': 'each', 'factor': '1', 'batch_base_yield': '45', 'batches': '2', 'need_base_quantity': '50'}
        run = lambda line: {'sections': [{'store_id': 'rudds', 'kind': 'own', 'request': None, 'lines': [line]}]}
        entry = lambda **k: entries.EntryIn(**(dict(line_store_id='rudds', product_id=ident, made_in='par_unit') | k))
        with self.assertRaises(HTTPException) as short: entries.check_line(run(chops), entry(made='2'), [])     # the 2 batches they are cut from
        self.assertEqual(short.exception.status_code, 422)
        self.assertEqual(entries.check_line(run(chops), entry(made='48', reason='Ran out of product'), [])[2], D(50))
        self.assertEqual(entries.check_line(run(chops), entry(made='50'), [])[2], D(50))
        self.assertEqual(entries.check_line(run(chops), entry(made_in='batches', batch_base_yield='45', made='2'), [])[2], D(2))
        self.assertEqual(entries.to_make(chops | {'need_base_quantity': '37.5'}, 'par_unit'), D(38))
        self.assertEqual(entries.to_make(chops | {'need_base_quantity': '18.00000000001', 'factor': '0.666666666667'}, 'par_unit'), D(27))
        self.assertIsNone(entries.to_make(chops | {'need_base_quantity': None, 'batches': None}, 'par_unit'))
        self.assertIsNone(entries.to_make(chops | {'batches': None}, 'par_unit'))     # its recipe here needs review first


import test_bulk_supply as supply

RUN = supply.RUN  # a Friday: weekend pars


@unittest.skipUnless(os.getenv('NATIVE_PURCHASE_TEST_DSN'), 'Disposable PostgreSQL required')
class BulkPrepSheetDatabaseTests(supply.BulkSupplyDatabaseTests):
    """In this fixture Bert's is the Bulk kitchen and makes Rudd's Bulk (MAKERS is patched)."""
    for _name in [n for n in dir(supply.BulkSupplyDatabaseTests) if n.startswith('test_')]:
        locals()[_name] = None
    del _name

    async def sheet(self, store='berts', day=RUN):
        return await self.catalog.get(f'/api/pg/purchases/{store}/bulk-prep-sheet/{day}')

    async def sign_off(self, body):
        return await self.catalog.post(f'/api/pg/purchases/berts/bulk-prep-sheet/{RUN}/sign-off-preview', json=body)

    async def test_sheet_lists_both_stores_with_par_on_hand_need_and_batches(self):
        empty = await self.sheet(); self.assertEqual(empty.status_code, 200, empty.text)
        own, other = empty.json()['sections']
        self.assertEqual((own['store_id'], own['kind'], other['store_id'], other['kind']), ('berts', 'own', 'rudds', 'made_for'))
        self.assertIn('No Bulk count', own['issue']); self.assertIn('not zero', own['lines'][0]['issue'])
        self.assertIn('no Bulk request', other['issue'])
        await self.prep_count('2')
        count = await self.rudds_count('12')
        data = (await self.sheet()).json()
        self.assertEqual((data['day_group'], data['incoming_rule']), ('weekend', 'none_recorded'))
        own, other = data['sections']
        mine = own['lines'][0]
        # The maker's own: par 5, 2 on hand, 3 needed, one 48 lb batch.
        self.assertEqual([D(mine[k]) for k in ('par', 'on_hand_base_quantity', 'need_base_quantity', 'batches', 'plan_base_quantity')], [D(5), D(2), D(3), D(1), D(48)])
        self.assertIsNone(mine['issue'])
        # The same amounts in batches of the 48 lb recipe, for the sheet (two places).
        self.assertEqual([D(mine[k]) for k in ('par_batches', 'on_hand_batches', 'incoming_batches', 'need_batches')], [D('0.10'), D('0.04'), D('0.00'), D('0.06')])
        # Rudd's, before its request is sent: what the request would ask from last night's count.
        self.assertIsNone(other['request']); self.assertEqual(other['count']['id'], str(count))
        theirs = other['lines'][0]
        self.assertEqual((theirs['store_id'], theirs['ordinal']), ('rudds', 1))
        self.assertEqual([D(theirs[k]) for k in ('par', 'on_hand_base_quantity', 'need_base_quantity', 'batches')], [D(30), D(12), D(18), D(1)])
        self.assertEqual([D(theirs[k]) for k in ('par_batches', 'on_hand_batches', 'need_batches')], [D('0.63'), D('0.25'), D('0.38')])
        sent = await self.scheduled(count)
        other = (await self.sheet()).json()['sections'][1]
        self.assertEqual((other['request']['id'], other['request']['status']), (sent['id'], 'requested'))
        self.assertEqual([D(other['lines'][0][k]) for k in ('need_base_quantity', 'batches')], [D(18), D(1)])
        # Only on a run day, and only where the Bulk is made.
        self.assertEqual((await self.sheet(day='2026-10-08')).status_code, 422)
        self.assertEqual((await self.sheet(store='rudds')).status_code, 422)

    async def test_made_for_another_store_signs_off_through_bulk_supply(self):
        sent = await self.scheduled(await self.rudds_count('12'))
        body = dict(request_id=sent['id'], handoff='delivery', note='Invented Bulk cook',
                    lines=[dict(ordinal=1, made='1', kept='0.25', batch_base_yield='48', packaging='4 x 5 lb bags')])  # batches (one 48 lb batch)
        for bad in (body | {'lines': []}, body | {'lines': [dict(ordinal=2, made='1', packaging='x')]}, body | {'lines': [dict(ordinal=1, made='1')]},
                    body | {'lines': [dict(ordinal=1, made='1', kept='2', packaging='x')]}):
            self.assertEqual((await self.sign_off(bad)).status_code, 422)
        self.assertEqual((await self.sign_off(body | {'request_id': str(uuid4())})).status_code, 404)
        # A batch size other than the recipe's (changed while the sheet was open) is refused.
        stale = await self.sign_off(body | {'lines': [dict(ordinal=1, made='1', batch_base_yield='96', packaging='x')]})
        self.assertEqual(stale.status_code, 409); self.assertIn('batch size changed', stale.text)
        # Pieces items (steaks, chops) are entered in the par unit instead of batches.
        each = await self.sign_off(body | {'lines': [dict(ordinal=1, made_in='par_unit', made='20', kept='2', packaging='x')]})
        self.assertEqual([D(each.json()['step']['lines'][0][k]) for k in ('base_quantity', 'held_base_quantity')], [D(18), D(2)])
        p = await self.sign_off(body); self.assertEqual(p.status_code, 200, p.text)
        step = p.json()['step']
        self.assertEqual((step['action'], D(step['lines'][0]['base_quantity']), D(step['lines'][0]['held_base_quantity']), step['lines'][0]['packaging']),
                         ('fulfill', D(36), D(12), '4 x 5 lb bags'))
        done = await self.step('berts', sent['id'], step); self.assertEqual(done.status_code, 200, done.text)
        self.assertEqual(done.json()['request']['status'], 'sent')
        line = (await self.sheet()).json()['sections'][1]['lines'][0]
        self.assertEqual((D(line['sent_base_quantity']), D(line['held_base_quantity'])), (D(36), D(12)))
        self.assertEqual((await self.sign_off(body)).status_code, 409)

    async def test_an_uncounted_item_says_check_before_prep_and_keeps_every_other_line(self):
        await self.copy_to_rudds('0', store='berts', identity='second-sauce', name='Second sauce')
        second = await self.copy_to_rudds('9', identity='second-sauce', name='Second sauce')
        reason = dict(product_id=str(second['product']), product_version_id=str(second['version']), name='Second sauce', reason='not_found')
        await self.rudds_count('12', snapshot={'body': {'track': 'bulk'}, 'not_counted': [reason]})
        other = (await self.sheet()).json()['sections'][1]
        # Before the request is sent, and after: the counted line stands and the other one is named, not zero.
        self.assertIsNone(other['issue'])
        self.assertEqual([D(l['need_base_quantity']) for l in other['lines']], [D(18)])
        named = [dict(product_id=str(second['product']), name='Second sauce', reason='not_found')]
        self.assertEqual(other['not_counted'], named)
        await self.scheduled(other['count']['id'])
        self.assertEqual((await self.sheet()).json()['sections'][1]['not_counted'], named)

    async def test_an_odd_number_is_on_the_sheet_and_in_the_request_check_and_stays_with_the_count_that_was_used(self):
        rudds = str(self.requester['product'])
        odd = lambda product: dict(product_id=product, name='Invented item', asked='possible', counted='12', base_unit='lb', compared_with='6', last='6', last_night='2026-10-07', added='0', answer='right')
        gone = odd(str(uuid4()))     # an item that isn't on the sheet
        await self.prep_count('2')
        async with self.pool.acquire() as c, c.transaction():
            await c.execute('SET LOCAL session_replication_role = replica')
            await c.execute("UPDATE prep_inventory.observations SET review_snapshot=review_snapshot || $1::jsonb WHERE store_id='berts' AND purpose='count'", {'checks': [odd(self.p['product_id']), gone]})
        count = await self.rudds_count('12', snapshot={'body': {'track': 'bulk'}, 'checks': [odd(rudds), gone]})
        own, other = (await self.sheet()).json()['sections']
        self.assertEqual([[(c['product_id'], c['compared_with'], c['answer']) for c in s['checks']] for s in (own, other)], [[(self.p['product_id'], '6', 'right')], [(rudds, '6', 'right')]])
        self.assertFalse({'last', 'last_night', 'added'} & {k for s in (own, other) for c in s['checks'] for k in c})     # the maker doesn't get the store's earlier count
        self.assertEqual([(s['lines'][0]['issue'], D(s['lines'][0]['need_base_quantity'])) for s in (own, other)], [(None, D(3)), (None, D(18))])     # the amounts still show
        # Whoever sends the count sees it first, and it is no part of the request.
        preview = await self.catalog.post('/api/pg/purchases/rudds/bulk-requests/preview',
                                          json=dict(run_date=RUN, kind='scheduled', day_group='weekday', count_event_id=str(count), note='Sunday night Bulk count'))
        self.assertEqual(preview.status_code, 200, preview.text)
        self.assertEqual([c['product_id'] for c in preview.json()['checks']], [rudds]); self.assertNotIn('checks', preview.json()['review'])
        await self.scheduled(count)
        self.assertEqual([c['product_id'] for c in (await self.sheet()).json()['sections'][1]['checks']], [rudds])

    async def test_the_kitchens_own_uncounted_item_has_no_need_but_can_still_be_made(self):
        await self.prep_count('2')
        async with self.pool.acquire() as c, c.transaction():
            await c.execute('SET LOCAL session_replication_role = replica')
            await c.execute('DELETE FROM prep_inventory.count_observations WHERE product_id=$1', supply.UUID(self.p['product_id']))
            await c.execute("UPDATE prep_inventory.observations SET review_snapshot=review_snapshot || $1::jsonb WHERE store_id='berts' AND purpose='count'",
                            {'not_counted': [dict(product_id=self.p['product_id'], product_version_id=self.p['id'], name='Item', reason='not_reached')]})
        mine = (await self.sheet()).json()['sections'][0]['lines'][0]
        self.assertEqual((mine['not_counted_reason'], mine['on_hand_base_quantity'], mine['need_base_quantity'], mine['batches']), ('not_reached', None, None, None))
        self.assertIn('Check before prep', mine['issue'])
        self.assertEqual(D(mine['batch_base_yield']), D(48))

    async def test_kitchens_copy_of_another_stores_item_with_no_par_is_only_on_that_stores_section(self):
        # Jeff 2026-12-21: the kitchen keeps a copy of each item it makes for another store; with no par of
        # its own for this run it belongs on that store's section, not on the kitchen's own list.
        r = await self.edit(self.payload(track='bulk', weekday_par='5', weekend_par='0'), version=2); self.assertEqual(r.status_code, 200, r.text)
        await self.prep_count('2')
        await self.rudds_count('12')
        own, other = (await self.sheet()).json()['sections']
        self.assertEqual(own['lines'], [])
        self.assertEqual([D(other['lines'][0][k]) for k in ('par', 'need_base_quantity')], [D(30), D(18)])


@unittest.skipUnless(os.getenv('NATIVE_PURCHASE_TEST_DSN'), 'Disposable PostgreSQL required')
class BulkSheetEntryDatabaseTests(supply.BulkSupplyDatabaseTests):
    """A prep tablet's name and PIN enters what was made; the manager's sheet shows it and nothing else changes."""
    for _name in [n for n in dir(supply.BulkSupplyDatabaseTests) if n.startswith('test_')]:
        locals()[_name] = None
    del _name

    TABLE = '20261224_bulk_sheet_entries.sql'

    async def asyncSetUp(self):
        await super().asyncSetUp()
        flag = patch.dict(os.environ, {'STAFF_PERSONAL_LOGIN_ENABLED': 'true'}); flag.start(); self.addCleanup(flag.stop)
        root = supply.day.recovery.counts.native.ROOT / 'migrations'
        self.apply = lambda c, name: c.execute((root / name).read_text(encoding='utf-8'))
        self.member = uuid4()
        async with self.pool.acquire() as c:
            await c.execute('ALTER TABLE public.staff_members ADD CONSTRAINT staff_assignment_scope UNIQUE(id,store_id)')   # 20261007_staff_prep_tasks.sql
            for name in ('20261101_staff_personal_login.sql', '20261221_staff_roster_roles.sql'): await self.apply(c, name)
            await c.execute("INSERT INTO public.staff_members(id,store_id,name,role,active) VALUES($1,'berts','Invented prep lead','prep_tablet',true)", self.member)

    async def token(self, duty='prep_tablet', store='berts'):
        async with self.pool.acquire() as c:
            sid = await c.fetchval("INSERT INTO prep_inventory.staff_sessions(store_id,staff_member_id,expires_at) VALUES('berts',$1,clock_timestamp()+interval '1 hour') RETURNING id", self.member)
        import server
        return {'Authorization': 'Bearer ' + server._staff_token({'sub': f'member:{self.member}', 'email': f'member:{self.member}', 'role': 'staff', 'kind': 'staff',
            'sid': str(sid), 'store': store, 'duty': duty, 'exp': int((datetime.now(timezone.utc) + timedelta(hours=1)).timestamp())})}

    async def read(self, auth=None):
        return await self.catalog.get(f'/api/pg/purchases/berts/bulk-prep-sheet/{RUN}', headers=auth or {})

    async def enter(self, auth, key=None, **body):
        return await self.catalog.post(f'/api/pg/purchases/berts/bulk-prep-sheet/{RUN}/entries', headers=auth | {'Idempotency-Key': key or str(uuid4())}, json=body)

    async def test_entries_reach_the_managers_sheet_and_change_nothing_else(self):
        auth = await self.token()
        await self.prep_count('2'); sent = await self.scheduled(await self.rudds_count('12'))
        before = await self.read(auth); self.assertEqual(before.status_code, 200, before.text)
        self.assertEqual((before.json()['entries_ready'], before.json()['saved_products']), (False, []))
        own, theirs = (s['lines'][0] for s in before.json()['sections'])
        mine = dict(line_store_id='berts', product_id=own['product_id'], batch_base_yield='48', made='1')
        other = dict(line_store_id='rudds', product_id=theirs['product_id'], batch_base_yield='48', made='0.5', reason='Ran out of time')
        self.assertEqual((await self.enter(auth, **mine)).status_code, 503)     # awaiting the migration
        async with self.pool.acquire() as c: await self.apply(c, self.TABLE)
        counts = lambda c: c.fetchrow("SELECT (SELECT count(*) FROM prep_inventory.batch_events) b, (SELECT count(*) FROM prep_inventory.bulk_events) e, (SELECT count(*) FROM prep_inventory.observations) o")
        async with self.pool.acquire() as c: start = await counts(c)
        key = str(uuid4())
        async def most(until=None):
            async with self.pool.acquire() as c: return set(await count_checks.most_possible(c, 'berts', datetime.fromisoformat('2026-10-09T22:00:00-04:00'), 'America/New_York', until))
        self.assertEqual(await most(), {mine['product_id']})
        first = await self.enter(auth, key, **mine); self.assertEqual(first.status_code, 200, first.text)
        self.assertEqual(await most(), set())     # some was made and no manager has saved how much, so there's no telling
        async def batch(at):
            async with self.pool.acquire() as c, c.transaction():
                await c.execute('SET LOCAL session_replication_role = replica')
                await c.execute("""INSERT INTO prep_inventory.batch_events(id,store_id,root_id,revision,kind,product_id,product_version_id,recipe_version_id,base_unit,
                    performed_at,business_date,timezone_name,reason,review_snapshot,review_hash,recorded_by,request_key,request_fingerprint)
                    SELECT i,'berts',i,1,'initial',$1,$2,$3,$4,$5,$6,'America/New_York','Invented batch',$7,$8,'tester',gen_random_uuid(),$8 FROM gen_random_uuid() i""",
                    supply.UUID(self.p['product_id']), supply.UUID(self.p['id']), supply.UUID(self.r['id']), self.p['base_unit'], datetime.fromisoformat(at), date.fromisoformat(at[:10]), {'usableBaseOutput': '48'}, b'\x01' * 32)
        await batch('2026-10-02T10:00:00-04:00'); self.assertEqual(await most(), set())     # an older batch saved late isn't the one the tablet told about
        await batch('2026-10-09T10:00:00-04:00'); self.assertEqual(await most(), {mine['product_id']})     # that one is
        # For a count taken before that batch it stays unknown: the batch isn't in what there could be then.
        now = datetime.now(timezone.utc); self.assertEqual(await most(now), {mine['product_id']})
        async with self.pool.acquire() as c, c.transaction():
            await c.execute('SET LOCAL session_replication_role = replica'); await c.execute("UPDATE prep_inventory.batch_events SET performed_at=$1, business_date=($1::timestamptz AT TIME ZONE 'America/New_York')::date WHERE performed_at>'2026-10-09'", now + timedelta(hours=1))
        self.assertEqual((await most(now), await most()), (set(), {mine['product_id']}))
        async with self.pool.acquire() as c: start = await counts(c)
        self.assertEqual((await self.enter(auth, key, **mine)).json(), {'id': first.json()['id'], 'replayed': True})
        self.assertEqual((await self.enter(auth, key, **(mine | {'made': '2'}))).status_code, 409)
        self.assertEqual((await self.enter(auth, **(other | {'reason': None}))).status_code, 422)     # short: say why
        self.assertEqual((await self.enter(auth, **(other | {'batch_base_yield': '40'}))).status_code, 409)
        self.assertEqual((await self.enter(auth, **(other | {'product_id': str(uuid4())}))).status_code, 404)
        self.assertEqual((await self.enter(auth, **other)).status_code, 200)
        self.assertEqual((await self.enter(auth, **(other | {'made': '1', 'reason': None}))).status_code, 200)     # a correction: the newest shows
        shown = (await self.read()).json()     # the manager's sheet
        self.assertNotIn('saved_products', shown)
        a, b = (s['lines'][0]['entry'] for s in shown['sections'])
        self.assertEqual((D(a['made']), a['made_in'], a['reason'], a['entered_by']), (D(1), 'batches', None, 'Invented prep lead'))
        self.assertEqual((D(b['made']), b['reason'], D(b['planned'])), (D(1), None, D(1)))
        async with self.pool.acquire() as c:
            self.assertEqual(await counts(c), start)     # no production, sign-off or count
            with self.assertRaises(Exception): await c.execute("UPDATE prep_inventory.bulk_sheet_entries SET made=9")
        # Once the manager signed it off the line is closed to the tablet.
        step = (await self.catalog.post(f'/api/pg/purchases/berts/bulk-prep-sheet/{RUN}/sign-off-preview', json=dict(request_id=sent['id'], handoff='delivery', note='Invented',
            lines=[dict(ordinal=1, made='1', batch_base_yield='48', packaging='1 bucket')]))).json()['step']
        done = await self.catalog.post(f"/api/pg/purchases/berts/bulk-requests/{sent['id']}/steps", json=step, headers={'Idempotency-Key': str(uuid4())})
        self.assertEqual(done.status_code, 200, done.text)
        self.assertEqual((await self.enter(auth, **other)).status_code, 409)

    async def test_only_a_prep_tablet_at_its_own_kitchen_enters(self):
        async with self.pool.acquire() as c: await self.apply(c, self.TABLE)
        await self.prep_count('2')
        auth = await self.token()
        line = (await self.read(auth)).json()['sections'][0]['lines'][0]
        body = dict(line_store_id='berts', product_id=line['product_id'], batch_base_yield='48', made='1')
        self.assertEqual((await self.enter({}, **body)).status_code, 403)     # a manager saves production itself
        self.assertIn((await self.enter(await self.token(duty='cook'), **body)).status_code, (401, 403))
        for path in ('prep-batches/setup', f'prep-progress/{RUN}', 'prep-observations/setup'):
            self.assertEqual((await self.catalog.get('/api/pg/purchases/berts/' + path, headers=auth)).status_code, 403, path)
        # Not before the run day, and not for an item a manager already saved.
        with patch.object(entries, 'datetime') as clock:
            clock.now.return_value = datetime(2026, 10, 8, 12, tzinfo=timezone.utc)
            self.assertEqual((await self.enter(auth, **body)).status_code, 422)
        with patch.object(entries, 'saved_products', return_value=[line['product_id']]):
            self.assertEqual((await self.enter(auth, **body)).status_code, 409)

    async def test_an_entry_for_a_request_that_was_sent_again_stays_off(self):
        async with self.pool.acquire() as c: await self.apply(c, self.TABLE)
        auth = await self.token(); await self.scheduled(await self.rudds_count('12'))
        data = (await self.read()).json(); line = data['sections'][1]['lines'][0]
        self.assertEqual((await self.enter(auth, line_store_id='rudds', product_id=line['product_id'], batch_base_yield='48', made='1')).status_code, 200)
        async with self.pool.acquire() as c:
            sheet_now = {'sections': [data['sections'][1] | {'request': {'id': str(uuid4())}, 'lines': [{k: v for k, v in line.items() if k != 'entry'}]}]}
            self.assertNotIn('entry', (await entries.attach(c, 'berts', supply.date.fromisoformat(RUN), sheet_now))['sections'][0]['lines'][0])
