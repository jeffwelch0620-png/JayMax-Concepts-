"""Prep progress for the Prep Manager and store managers: planned, made, state, exceptions and comments, read only.
Invented names and numbers only."""
import os
import unittest
from decimal import Decimal as D
from unittest.mock import patch
from uuid import UUID, uuid4

import httpx

import prep_progress as progress
import server


class ProgressModelTests(unittest.TestCase):
    def test_task_state(self):
        p = lambda **k: {'needs_review': False, 'closed': False, 'effective_base_quantity': '0'} | k
        self.assertEqual(progress.task_state(None, D(4), D(0)), 'unconfirmed')
        self.assertEqual(progress.task_state(p(needs_review=True, closed=True), D(4), D(4)), 'review_required')
        self.assertEqual(progress.task_state(p(closed=True), D(4), D(3)), 'finished_short')
        self.assertEqual(progress.task_state(p(closed=True), D(4), D(5)), 'finished')
        self.assertEqual(progress.task_state(p(), D(4), D(1)), 'in_progress')
        self.assertEqual(progress.task_state(p(), D(4), D(0)), 'open')

    def test_sign_off_comments_are_matched_by_item(self):
        note = 'Bulk prep sheet: made by Invented Cook\nTest Chili: made 1, not 2\nTest Slaw: \nRun note: one burner down'
        self.assertEqual(progress.sign_off_comments(note, 'Test Chili'), ['made 1, not 2'])
        self.assertEqual(progress.sign_off_comments(note, 'Test Slaw'), [])
        self.assertEqual(progress.sign_off_comments(None, 'Test Chili'), [])

    def test_supply_line_exceptions(self):
        base = {'ordinal': 1, 'product_id': 'p', 'name': 'Test Chili', 'factor': '1', 'base_unit': 'lb', 'source_unit': 'lb', 'need_base_quantity': '18',
                'par_base_quantity': '30', 'on_hand_base_quantity': '12'}
        codes = lambda line: [e['code'] for e in line['exceptions']]
        self.assertEqual(codes(progress.supply_line(base, {'status': 'requested'})), ['not_signed_off'])
        self.assertEqual(codes(progress.supply_line(base, None)), [])
        sent = base | {'sent_base_quantity': '12', 'held_base_quantity': '3', 'packaging': '3 bags'}
        line = progress.supply_line(sent, {'status': 'sent'})
        self.assertEqual(codes(line), ['made_short', 'held_back', 'not_accepted'])
        self.assertEqual((line['made']['base_quantity'], line['short']['base_quantity']), (D(15), D(3)))
        line = progress.supply_line(sent | {'accepted_base_quantity': '10'}, {'status': 'accepted'})
        self.assertEqual(codes(line), ['made_short', 'held_back', 'accepted_less'])
        self.assertEqual(line['not_accepted']['base_quantity'], D(2))
        line = progress.supply_line(base | {'sent_base_quantity': '20', 'held_base_quantity': '0'}, {'status': 'sent'})
        self.assertEqual(codes(line), ['above_request', 'not_accepted'])

    def test_own_line_against_production(self):
        l = {'product_id': 'p', 'name': 'Test Chili', 'factor': '1', 'base_unit': 'lb', 'source_unit': 'lb', 'par_base_quantity': '5',
             'on_hand_base_quantity': '2', 'need_base_quantity': '3', 'plan_base_quantity': '48', 'batches': '1'}
        batch = lambda out: {'output': out, 'kind': 'initial', 'reason': 'Invented note', 'performed_at': None, 'recorded_by': 'tester'}
        self.assertEqual(progress.own_line(l, [])['state'], 'open')
        self.assertEqual(progress.own_line(l | {'need_base_quantity': '0'}, [])['state'], 'nothing_needed')
        short = progress.own_line(l, [batch('2')]); self.assertEqual((short['state'], short['short']['base_quantity']), ('made_short', D(1)))
        over = progress.own_line(l, [batch('48'), batch('2')]); self.assertEqual((over['state'], over['above']['base_quantity']), ('made', D(2)))
        self.assertEqual(over['comments'][0]['text'], 'Invented note')
        self.assertEqual(progress.own_line(l | {'issue': 'Review this Bulk plan'}, [])['state'], 'review_required')
        self.assertEqual(progress.own_line(l | {'issue': 'Review this Bulk plan'}, [batch('2')])['state'], 'review_required')
        # An item the closer couldn't count waits for a check until something is made; then it is made, not short.
        uncounted = l | {'issue': 'Check before prep', 'not_counted_reason': 'not_found', 'need_base_quantity': None, 'plan_base_quantity': None}
        self.assertEqual(progress.own_line(uncounted, [])['state'], 'review_required')
        self.assertEqual((progress.own_line(uncounted, [batch('2')])['state'], progress.own_line(uncounted, [batch('2')])['exceptions']), ('made', []))


import test_bulk_prep_sheet as sheet_tests
import test_prep_batches as batches

RUN = sheet_tests.RUN  # a Friday


@unittest.skipUnless(os.getenv('NATIVE_PURCHASE_TEST_DSN'), 'Disposable PostgreSQL required')
class BulkProgressDatabaseTests(sheet_tests.BulkPrepSheetDatabaseTests):
    """In this fixture Bert's makes Rudd's Bulk (MAKERS is patched), so Rudd's is the store that gets the read-only copy."""
    for _name in [n for n in dir(sheet_tests.BulkPrepSheetDatabaseTests) if n.startswith('test_')]:
        locals()[_name] = None
    del _name
    entry = batches.PrepBatchTests.entry

    async def asyncSetUp(self):
        await super().asyncSetUp()
        token = server._token({'id': 'synthetic-rudds-manager', 'email': 'rudds@example.invalid', 'role': 'manager', 'locations': ['rudds']})
        self.rudds_only = httpx.AsyncClient(transport=httpx.ASGITransport(app=server.app), base_url='http://test', headers={'Authorization': 'Bearer ' + token})
        self.addAsyncCleanup(self.rudds_only.aclose)

    async def progress(self, store='berts', day=RUN, track='bulk', client=None):
        return await (client or self.catalog).get(f'/api/pg/purchases/{store}/prep-progress/{day}', params={'track': track})

    async def made_here(self, output, note, day=RUN):
        body = await self.entry(performed_at=f'{day}T10:00:00-04:00', business_date=day, output_quantity=output, note=note)
        p = await self.catalog.post('/api/pg/purchases/berts/prep-batches/preview', json=body); self.assertEqual(p.status_code, 200, p.text)
        r = await self.catalog.post('/api/pg/purchases/berts/prep-batches', json={'batch': body, 'expected_review_hash': p.json()['reviewHash'], 'reviewed': True},
                                    headers={'Idempotency-Key': str(uuid4())})
        self.assertEqual(r.status_code, 200, r.text)

    async def test_making_store_sees_its_own_bulk_and_the_other_stores_part_with_comments(self):
        await self.prep_count('2')
        sent = await self.scheduled(await self.rudds_count('12'))
        # Nothing made or signed off yet: open, and the other store's request is waiting on the sign-off.
        data = (await self.progress()).json()
        run = data['bulk_run']
        self.assertEqual((run['run_day'], data['makes_bulk_for'], data['bulk_made_at']), (True, ['rudds'], None))
        mine = run['own']['lines'][0]
        self.assertEqual((mine['state'], D(mine['need']['base_quantity']), D(mine['made']['base_quantity'])), ('open', D(3), D(0)))
        self.assertEqual([e['code'] for e in mine['exceptions']], ['not_started'])
        theirs = run['made_for'][0]
        self.assertEqual((theirs['store_id'], theirs['request']['status'], theirs['lines'][0]['state']), ('rudds', 'requested', 'requested'))
        self.assertEqual([e['code'] for e in theirs['lines'][0]['exceptions']], ['not_signed_off'])
        # The dated workflow is not enabled in this fixture: it says so instead of failing the page.
        self.assertFalse(data['dated'].get('items'))
        await self.made_here('2', 'Bulk prep sheet: Invented Cook made 1 batch\nComment: short on beans')
        name = theirs['lines'][0]['name']
        note = f'Bulk prep sheet: made by Invented Cook\n{name}: made 15 of 18, beans ran out\nRun note: one burner down'
        done = await self.step('berts', sent['id'], dict(action='fulfill', handoff='delivery', note=note,
                                                        lines=[dict(ordinal=1, base_quantity='12', held_base_quantity='3', packaging='3 x 5 lb bags')]))
        self.assertEqual(done.status_code, 200, done.text)
        data = (await self.progress()).json()
        mine = data['bulk_run']['own']['lines'][0]
        self.assertEqual((mine['state'], D(mine['made']['base_quantity'])), ('made_short', D(2)))
        self.assertIn('short on beans', mine['comments'][0]['text'])
        line = data['bulk_run']['made_for'][0]['lines'][0]
        self.assertEqual((line['state'], D(line['requested']['base_quantity']), D(line['made']['base_quantity']), D(line['held']['base_quantity']), D(line['short']['base_quantity'])),
                         ('sent', D(18), D(15), D(3), D(3)))
        self.assertEqual([e['code'] for e in line['exceptions']], ['made_short', 'held_back', 'not_accepted'])
        self.assertEqual([c['text'] for c in line['comments']], ['made 15 of 18, beans ran out'])
        labels = [c['source'] for c in data['bulk_run']['made_for'][0]['comments']]
        self.assertEqual(labels, ['Bulk request', 'Signed off as made (delivered)'])
        # Production on the sheet is not listed again as other production.
        self.assertEqual(data['other_production'], [])
        # Another day: no Bulk run; Bulk made that day is still listed, with its note, as production on no plan or sheet.
        await self.made_here('5', 'Invented spot batch', day='2026-10-08')
        other = (await self.progress(day='2026-10-08')).json()
        self.assertFalse(other['bulk_run']['run_day'])
        self.assertEqual([(o['name'], D(o['made']['base_quantity']), o['linked'], o['comments'][0]['text']) for o in other['other_production']],
                         [(name, D(5), False, 'Invented spot batch')])
        self.assertEqual((await self.progress(day='2026-10-08', track='daily')).json()['other_production'], [])

    async def test_requesting_store_reads_only_its_own_read_only_copy(self):
        sent = await self.scheduled(await self.rudds_count('12'))
        before = (await self.progress('rudds', client=self.rudds_only))
        self.assertEqual(before.status_code, 200, before.text)
        run = before.json()['bulk_run']
        self.assertEqual((before.json()['bulk_made_at'], run['own'], run['made_for']), ('berts', None, []))
        # No dated Bulk list is expected where Bulk is made elsewhere.
        self.assertEqual((before.json()['dated']['exceptions'], before.json()['dated']['message']), ([], "This store's Bulk is made at berts; its part of the run is shown below."))
        copy = run['copy']
        self.assertEqual((copy['store_id'], copy['maker_store_id'], copy['request']['id'], copy['lines'][0]['state']), ('rudds', 'berts', sent['id'], 'requested'))
        self.assertEqual(D(copy['lines'][0]['requested']['base_quantity']), D(18))
        self.assertEqual((await self.step('berts', sent['id'], dict(action='fulfill', handoff='pickup', note='Invented sign-off',
                                                                    lines=[dict(ordinal=1, base_quantity='18', packaging='4 bags')]))).status_code, 200)
        self.assertEqual((await self.step('rudds', sent['id'], dict(action='accept', note='Invented check-in', lines=[dict(ordinal=1, base_quantity='17')]))).status_code, 200)
        line = (await self.progress('rudds', client=self.rudds_only)).json()['bulk_run']['copy']['lines'][0]
        self.assertEqual((line['state'], D(line['accepted']['base_quantity']), D(line['not_accepted']['base_quantity'])), ('accepted', D(17), D(1)))
        self.assertEqual([e['code'] for e in line['exceptions']], ['accepted_less'])
        # A manager of the requesting store reads its own copy only: not the making store's progress, and still no Bulk prep sheet.
        self.assertEqual((await self.progress('berts', client=self.rudds_only)).status_code, 403)
        self.assertEqual((await self.rudds_only.get(f'/api/pg/purchases/rudds/bulk-prep-sheet/{RUN}')).status_code, 422)
        # Salad Bar is only at the store that has one.
        self.assertEqual((await self.progress('rudds', track='salad', client=self.rudds_only)).status_code, 422)


import test_prep_progress as progress_tests


@unittest.skipUnless(os.getenv('NATIVE_PURCHASE_TEST_DSN'), 'Disposable PostgreSQL required')
class DatedProgressDatabaseTests(progress_tests.PrepProgressTests):
    for _name in [n for n in dir(progress_tests.PrepProgressTests) if n.startswith('test_')]:
        locals()[_name] = None
    del _name

    async def read(self):
        r = await self.catalog.get('/api/pg/purchases/berts/prep-progress/2026-10-08', params={'track': 'daily'})
        self.assertEqual(r.status_code, 200, r.text)
        return r.json()

    async def test_dated_task_progress_exceptions_and_comments(self):
        empty = (await self.read())['dated']
        self.assertEqual((empty['has_plan'], [e['code'] for e in empty['exceptions']]), (False, ['no_plan']))
        d, task = await self.start()
        item = (await self.read())['dated']['items'][0]
        self.assertEqual((item['state'], D(item['planned']['base_quantity']), D(item['made']['base_quantity'])), ('open', D(4), D(0)))
        self.assertEqual([e['code'] for e in item['exceptions']], ['not_started'])
        self.assertEqual(item['comments'][0], {'source': 'Par exception', 'text': 'Reviewed planned output', 'at': None, 'by': None})
        first = await self.production(output_quantity='3', note='Invented: ran out of onions')
        await self.link(d, task, first, 1, action='complete')
        loose = await self.production(output_quantity='1', note='Invented: second pan, not linked')
        data = await self.read()
        section = data['dated']
        self.assertEqual((section['status'], [c['source'] for c in section['comments']]), ('released', ['Plan note', 'Released the plan']))
        item = section['items'][0]
        self.assertEqual((item['state'], D(item['made']['base_quantity']), D(item['remaining']['base_quantity']), D(item['not_linked']['base_quantity'])),
                         ('finished_short', D(3), D(1), D(1)))
        self.assertEqual([e['code'] for e in item['exceptions']], ['finished_short', 'not_linked'])
        texts = [c['text'] for c in item['comments']]
        self.assertIn('Manager reviewed quantities and measured production', texts)
        self.assertIn('Invented: ran out of onions', texts); self.assertIn('Invented: second pan, not linked', texts)
        self.assertEqual(data['other_production'], [])
        self.assertTrue(loose['id'])
        # Production changed after it was recorded against the task: review required, no remaining shown.
        await self.correct(first, '5')
        item = (await self.read())['dated']['items'][0]
        self.assertEqual((item['state'], item['remaining']), ('review_required', None))
        self.assertIn('review_required', [e['code'] for e in item['exceptions']])

    async def test_cook_output_waiting_in_the_acceptance_queue_is_an_exception(self):
        _, task = await self.start()
        # The queue reads task ids from the database as UUIDs; the view's task ids are text.
        waiting = [{'task_id': UUID(task['id']), 'track': 'daily'}]
        with patch.object(progress.acceptance_queue, 'waiting_output', return_value=waiting):
            item = (await self.read())['dated']['items'][0]
        self.assertIn('waiting_acceptance', [e['code'] for e in item['exceptions']])

    async def test_without_task_progress_the_page_still_reads(self):
        await self.start()
        with patch.dict(os.environ, {'PREP_EXECUTION_ENABLED': 'false'}):
            section = (await self.read())['dated']
        self.assertIn('not available', section['message'])
        self.assertEqual(section['items'][0]['state'], 'unconfirmed')
