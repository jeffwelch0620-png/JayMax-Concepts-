"""Raw waste intake (Jeff 2026-12-21): what the Companion may send, what its key opens, and the review that
is the only way an entry becomes recorded waste. Every name, item and entry here is invented."""
import asyncio
import hashlib
import json
import os
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch
from uuid import uuid4
from zoneinfo import ZoneInfo

import asyncpg
import httpx
from fastapi import FastAPI, HTTPException, Response
from pydantic import ValidationError
from starlette.requests import Request

import positions
import waste_intake as intake

KEY = 'invented-intake-key-0123456789-abcdefghij-ABCDEFGHIJ'
OTHER = 'invented-other-key--0123456789-abcdefghij-ABCDEFGHIJ'
digest = lambda key: hashlib.sha256(key.encode()).hexdigest()
ZONE = ZoneInfo('America/New_York')
ON = {'WASTE_INTAKE_ENABLED': 'true', 'WASTE_INTAKE_KEY_SHA256': digest(KEY)}


def entry(**changes):
    body = {'entry_id': f'invented-{uuid4()}', 'store': 'berts', 'logged_at': datetime.now(timezone.utc).isoformat(), 'logged_by': 'Invented Cook',
            'item': None, 'amount': None, 'unit': None, 'reason': None, 'note': 'dropped a tray', 'photo_ref': None} | changes
    return {k: v for k, v in body.items() if v is not None}


def authorize(request, store, write, require=None):
    position = request.headers.get('x-position')
    if position not in positions.PERMISSIONS[require]: raise HTTPException(403, positions.DENIED[require])
    return 'usr_' + position


class WasteIntakeModelTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self): intake._recent.clear()

    def test_an_entry_keeps_what_was_typed_and_every_detail_may_be_blank(self):
        full = intake.EntryIn(**entry(item='chkn tenders', amount='2.5', unit='pans', reason='dropped', photo_ref='https://companion.example.invalid/waste/photos/a1'))
        self.assertEqual((full.item, str(full.amount), full.unit), ('chkn tenders', '2.5', 'pans'))
        self.assertIsNone(intake.EntryIn(**entry(item='  ', note='photo is dark')).item, 'a blank is not an item')
        intake.EntryIn(**entry(note=None, photo_ref='photo-0001'))
        for nothing in ({}, dict.fromkeys(intake.DETAILS), dict.fromkeys(intake.DETAILS, ''), dict.fromkeys(intake.DETAILS, ' ')):
            bare = intake.EntryIn(**entry(note=None) | nothing)
            self.assertEqual([getattr(bare, name) for name in intake.DETAILS], [None] * 6, nothing)

    def test_bad_entries_are_refused(self):
        now = datetime.now(timezone.utc)
        for bad in ({'store': 'comm'}, {'entry_id': 'short'}, {'entry_id': 'has a space in it'}, {'logged_by': ' '}, {'amount': '0'}, {'amount': '-1'}, {'amount': 'NaN'},
                    {'logged_at': '2026-12-21T20:00:00'}, {'logged_at': (now + timedelta(hours=1)).isoformat()}, {'logged_at': '0001-01-01T00:00:00+00:00'},
                    {'note': 'bad\x00note'}, {'note': 'x' * 2001}, {'raw_item_code': 'test_food'}):
            with self.assertRaises(ValidationError, msg=str(bad)): intake.EntryIn(**entry(**bad))

    def test_a_photo_reference_never_carries_its_own_access(self):
        for good in ('photo-0001', 'waste/2026/photo-1', 'https://companion.example.invalid/waste/photos/a1'):
            self.assertEqual(intake.EntryIn(**entry(photo_ref=good)).photo_ref, good)
        for bad in ('https://cdn.example.invalid/p.jpg?sig=abc', 'http://companion.example.invalid/p', 'https://a@b.example.invalid/p', 'javascript://x', 'data:image/png;base64,AAAA', 'p#1'):
            with self.assertRaises(ValidationError, msg=bad): intake.EntryIn(**entry(photo_ref=bad))
        ref = 'https://companion.example.invalid/waste/photos/a1'
        with patch.dict(os.environ, {'WASTE_INTAKE_PHOTO_HOST': 'companion.example.invalid'}):
            self.assertEqual(intake.photo_url(ref), ref)
            for other in ('https://elsewhere.example.invalid/a1', 'https://companion.example.invalid.evil.invalid/a1', 'photo-0001', None):
                self.assertIsNone(intake.photo_url(other))
        with patch.dict(os.environ, {'WASTE_INTAKE_PHOTO_HOST': ''}): self.assertIsNone(intake.photo_url(ref))

    def test_only_the_intake_key_is_accepted(self):
        self.assertTrue(intake.key_accepted('Bearer ' + KEY, digest(KEY)))
        self.assertTrue(intake.key_accepted('Bearer ' + KEY, f'{digest(OTHER)}, {digest(KEY).upper()}'), 'two while the key is being replaced')
        for header, known in ((None, digest(KEY)), ('Bearer ', digest(KEY)), (KEY, digest(KEY)), ('Bearer ' + OTHER, digest(KEY)), ('Bearer ' + KEY, ''), ('Bearer ' + KEY, None),
                              ('Bearer ' + KEY, KEY), ('Bearer ' + digest(KEY), digest(KEY)), ('Bearer short', digest('short'))):
            self.assertFalse(intake.key_accepted(header, known), (header, known))

    async def test_the_key_opens_nothing_else_and_the_intake_needs_no_login(self):
        import server
        async def call(path, method='POST'):
            request = Request({'type': 'http', 'method': method, 'path': path, 'query_string': b'', 'headers': [(b'authorization', ('Bearer ' + KEY).encode())],
                               'scheme': 'http', 'server': ('testserver', 80), 'client': ('127.0.0.1', 1)})
            async def ok(_): return Response(status_code=204)
            return (await server.collaboration_security(request, ok)).status_code
        with patch.object(server, 'AUTH_SECRET', 'TEST-ONLY-intake-secret'), patch.object(server, 'AUTH_REQUIRED', True), patch.object(server, 'USE_PG', True):
            results = [await call(intake.PATH)] + [await call(path, method) for path, method in (
                (intake.PATH + '/', 'POST'), (intake.PATH + '/berts', 'GET'), ('/api/pg/waste-reports/berts', 'GET'), (f'/api/pg/waste-reports/berts/{uuid4()}/record', 'POST'),
                ('/api/pg/purchases/berts/prep-observations/waste', 'POST'), ('/api/pg/state/berts', 'GET'))]
        self.assertEqual(results, [204] + [401] * 6)
        routes = [(r.path, sorted(r.methods)) for r in intake.create_router(None, None, None).routes if r.path.startswith(intake.PATH)]
        self.assertEqual(routes, [(intake.PATH, ['POST'])], 'the key can add an entry and read nothing back')

    async def test_the_key_and_size_are_checked_before_anything_is_kept(self):
        kept = []
        async def receive(pool, body): kept.append(body); return {'entry_id': body.entry_id, 'replayed': False}
        app = FastAPI(); app.include_router(intake.create_router(lambda: None, lambda s: None, authorize))
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://test') as client:
            post = lambda key=KEY, **kw: client.post(intake.PATH, headers={'Authorization': 'Bearer ' + key}, **kw)
            with patch.object(intake, 'receive', receive), patch.dict(os.environ, ON):
                self.assertEqual((await post(OTHER, json=entry())).status_code, 401)
                self.assertEqual((await client.post(intake.PATH, json=entry())).status_code, 401)
                self.assertEqual((await post(content=b'{"note":"' + b'x' * intake.MAX_BYTES + b'"}')).status_code, 413)
                refused = await post(json=entry(logged_by=' ', note='private words'))
                self.assertEqual((refused.status_code, refused.json()['detail'][0]['field']), (422, 'logged_by'))
                self.assertNotIn('private words', refused.text)
                self.assertEqual((await post(content=b'not json')).status_code, 422)
                self.assertEqual(kept, [])
                self.assertEqual((await post(json=entry())).status_code, 201)
                self.assertEqual(len(kept), 1)
                with patch.object(intake, 'PER_MINUTE', len(intake._recent)):
                    limited = await post(json=entry())
                    self.assertEqual((limited.status_code, limited.headers['retry-after']), (429, '60'))
                with patch.dict(os.environ, {'WASTE_INTAKE_ENABLED': 'false'}):
                    self.assertEqual((await post(json=entry())).status_code, 503)

    def test_kitchen_managers_and_up_review(self):
        allowed = {code for code, (role, _, _) in positions.POSITIONS.items() if positions.can({'role': role, 'position': code}, intake.PERMISSION)}
        self.assertEqual(allowed, {'OWN', 'OPS', 'GM', 'KM', 'BPM'})
        self.assertTrue(positions.can({'role': 'manager'}, intake.PERMISSION))
        self.assertFalse(positions.can({'role': 'staff'}, intake.PERMISSION))

    def test_migration_is_append_only_and_seeds_nothing(self):
        sql = (Path(__file__).resolve().parents[2] / 'migrations/20261222_waste_reports.sql').read_text(encoding='utf-8')
        self.assertNotIn('INSERT INTO', sql.upper())
        for guard in ('immutable_fact', 'ENABLE ROW LEVEL SECURITY', "'anon', 'authenticated', 'service_role'"): self.assertIn(guard, sql)


import test_prep_observations as observations


@unittest.skipUnless(os.getenv('NATIVE_PURCHASE_TEST_DSN'), 'Disposable PostgreSQL required')
class WasteIntakeDatabaseTests(observations.PrepObservationTests):
    for _name in [n for n in dir(observations.PrepObservationTests) if n.startswith('test_')]:
        locals()[_name] = None
    del _name

    async def asyncSetUp(self):
        await super().asyncSetUp()
        intake._recent.clear()
        root = observations.fixtures.foundation.recovery.counts.native.ROOT
        async with self.pool.acquire() as c:
            await c.execute((root / 'migrations/20261222_waste_reports.sql').read_text(encoding='utf-8'))
        flags = patch.dict(os.environ, ON); flags.start(); self.addCleanup(flags.stop)
        app = FastAPI()
        def store_check(store):
            if store not in ('berts', 'rudds', 'papa'): raise HTTPException(404, 'Unknown store')
        app.include_router(intake.create_router(lambda: self.pool, store_check, authorize))
        self.reports = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://test')
        self.addAsyncCleanup(self.reports.aclose)
        # Yesterday at noon in the store's zone: always in the past and never near a day boundary.
        self.noon = datetime.now(ZONE).replace(hour=12, minute=0, second=0, microsecond=0) - timedelta(days=1)
        self.day = self.noon.date().isoformat()

    async def send(self, body, key=KEY):
        return await self.reports.post(intake.PATH, json=body, headers={'Authorization': 'Bearer ' + key})

    async def sent(self, **changes):
        body = entry(logged_at=self.noon.isoformat(), **changes)
        r = await self.send(body); self.assertEqual(r.status_code, 201, r.text)
        listed = (await self.listed(body['store'], day=self.day))['reports']
        return next(x for x in listed if x['entry_id'] == body['entry_id'])

    async def listed(self, store='berts', position='KM', status=200, **params):
        r = await self.reports.get(f'/api/pg/waste-reports/{store}', params=params, headers={'x-position': position})
        self.assertEqual(r.status_code, status, r.text); return r.json()

    async def step(self, report, action, body, key=None, position='KM', store=None):
        return await self.reports.post(f"/api/pg/waste-reports/{store or report['store_id']}/{report['id']}/{action}", json=body,
                                       headers={'x-position': position, 'Idempotency-Key': key or str(uuid4())})

    async def match(self, report, **changes):
        """The reviewer's match and its preview, ready to save."""
        source = changes.pop('source', None)
        body = await self.waste(source, performed_at=self.noon.isoformat(), business_date=self.day, note='Invented review: weighed what was thrown out', **changes)
        plan = await self.plan_obs('waste', body); self.assertEqual(plan.status_code, 200, plan.text)
        return {'body': body, 'expected_review_hash': plan.json()['reviewHash'], 'reviewed': True, 'expected_revision': report['revision'], 'expected_details': report['details']}

    async def facts(self):
        """Every row of waste, counts, batches and stock that an entry must not touch."""
        async with self.pool.acquire() as c:
            return [await c.fetchval(f'SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text)::text,$1) FROM {table} t', 'none') for table in (
                'prep_inventory.observations', 'prep_inventory.waste_movements', 'prep_inventory.batch_movements', 'public.store_items', 'public.store_state')]

    async def test_an_entry_lands_once_and_changes_nothing_in_inventory(self):
        before = await self.facts()
        body = entry(logged_at=self.noon.isoformat(), item='chkn tenders', amount=2.5, unit='pans', reason='dropped', photo_ref='photo-0001')
        first, again = await self.send(body), await self.send(body)
        self.assertEqual((first.status_code, first.json()['replayed']), (201, False), first.text)
        self.assertEqual((again.status_code, again.json()['replayed'], again.json()['received_at']), (200, True, first.json()['received_at']))
        # The same instant written with another offset is the same entry.
        self.assertEqual((await self.send(body | {'logged_at': self.noon.astimezone(timezone.utc).isoformat()})).status_code, 200)
        for changed, named in (({'amount': 3}, 'amount'), ({'store': 'rudds'}, 'store'), ({'logged_by': 'Invented Other'}, 'logged_by'), ({'logged_at': (self.noon + timedelta(minutes=1)).isoformat()}, 'logged_at')):
            refused = await self.send(body | changed)
            self.assertEqual(refused.status_code, 409, 'the first one is kept'); self.assertIn(f'different {named};', refused.json()['detail'])
        self.assertEqual(await self.facts(), before)
        waiting = await self.listed()
        self.assertEqual((waiting['waiting'], len(waiting['reports'])), (1, 1))
        row = waiting['reports'][0]
        self.assertEqual((row['item'], row['amount'], row['unit'], row['reason'], row['logged_by'], row['photo_ref'], row['business_date'], row['state'], row['revision']),
                         ('chkn tenders', '2.5', 'pans', 'dropped', 'Invented Cook', 'photo-0001', self.day, 'waiting', 0))
        self.assertEqual(datetime.fromisoformat(row['logged_at_local']).hour, 12)

    async def test_an_entry_with_nothing_filled_in_waits_and_can_be_recorded(self):
        report = await self.sent(note=None)
        self.assertEqual([report[name] for name in intake.DETAILS] + [report['state'], report['details']], [None] * 6 + ['waiting', 0])
        done = await self.step(report, 'record', await self.match(report, quantity='4')); self.assertEqual(done.status_code, 200, done.text)
        self.assertEqual((done.json()['report']['state'], done.json()['report']['recorded']['quantity'], done.json()['report']['item']), ('recorded', '4', None))

    async def test_details_sent_later_fill_the_blanks_and_change_nothing_else(self):
        before = await self.facts()
        bare = entry(logged_at=self.noon.isoformat(), note=None)
        self.assertEqual((await self.send(bare)).json()['added'], [])
        first = await self.send(bare | {'item': 'chkn tenders', 'amount': 2.5})
        self.assertEqual((first.status_code, first.json()['replayed'], first.json()['added']), (200, False, ['item', 'amount']), first.text)
        # The photo comes on its own, and what an earlier send held is not lost by leaving it out.
        self.assertEqual((await self.send(bare | {'photo_ref': 'photo-0001', 'item': ''})).json()['added'], ['photo_ref'])
        # An older send that arrives late, or the same one again, adds nothing and removes nothing.
        for late in (bare, bare | {'item': 'chkn tenders', 'amount': 2.5}, bare | {'item': 'chkn tenders', 'amount': '2.50', 'photo_ref': 'photo-0001'}):
            again = await self.send(late); self.assertEqual((again.status_code, again.json()['replayed'], again.json()['added']), (200, True, []))
        refused = await self.send(bare | {'amount': 3, 'unit': 'pans'})
        self.assertEqual(refused.status_code, 409); self.assertIn('different amount;', refused.json()['detail'])
        row = (await self.listed())['reports'][0]
        self.assertEqual(([row[name] for name in intake.DETAILS], row['details'], row['state']), (['chkn tenders', '2.5', None, None, None, 'photo-0001'], 2, 'waiting'))
        self.assertEqual(await self.facts(), before)
        answers = await asyncio.gather(*(self.send(bare | {'unit': 'pans'}) for _ in range(4)))
        self.assertEqual(sorted(r.json()['replayed'] for r in answers), [False, True, True, True])

    async def test_details_during_and_after_a_review(self):
        bare = lambda report: {'entry_id': report['entry_id'], 'store': 'berts', 'logged_at': self.noon.isoformat(), 'logged_by': 'Invented Cook'}
        close = lambda report, reason: {'decision': 'closed', 'close_reason': reason, 'note': 'Invented', 'expected_revision': report['revision'], 'expected_details': report['details']}
        report = await self.sent(note=None)
        ready = await self.match(report)
        self.assertEqual((await self.send(bare(report) | {'item': 'tendrs'})).status_code, 200)
        self.assertEqual((await self.step(report, 'record', ready)).status_code, 409, 'the reviewer had not seen the item')
        self.assertEqual((await self.step(report, 'decisions', close(report, 'duplicate'))).status_code, 409)
        report = (await self.listed())['reports'][0]
        closed = (await self.step(report, 'decisions', close(report, 'not_enough_detail'))).json()['report']
        self.assertEqual((closed['state'], closed['details_after_review']), ('closed', False))
        self.assertEqual((await self.send(bare(report))).json()['replayed'], True)
        self.assertEqual((await self.listed())['waiting'], 0, 'nothing new, so it stays closed')
        self.assertEqual((await self.send(bare(report) | {'amount': 4, 'unit': 'lb'})).status_code, 200)
        back = (await self.listed())['reports'][0]
        self.assertEqual((back['state'], back['decision'], back['details_after_review'], back['amount']), ('waiting', 'closed', True, '4'))
        done = (await self.step(back, 'record', await self.match(back, quantity='4'))).json()['report']
        self.assertEqual((done['state'], done['details_after_review']), ('recorded', False))
        self.assertEqual((await self.send(bare(report) | {'note': 'it was the second tray'})).status_code, 200)
        after = (await self.listed(day=self.day))['reports'][0]
        self.assertEqual((after['state'], after['note'], after['details_after_review'], after['recorded']['quantity']), ('recorded', 'it was the second tray', True, '4'))
        other = await self.sent(note=None)
        self.assertEqual((await self.step(other, 'decisions', close(other, 'duplicate'))).status_code, 200)
        self.assertEqual((await self.send(bare(other) | {'item': 'tendrs'})).status_code, 200)
        self.assertEqual((await self.listed())['waiting'], 0, 'more detail does not undo a duplicate')

    async def test_resends_at_the_same_moment_keep_one_entry(self):
        body = entry(logged_at=self.noon.isoformat())
        answers = await asyncio.gather(*(self.send(body) for _ in range(5)))
        self.assertEqual(sorted(r.status_code for r in answers), [200, 200, 200, 200, 201])
        self.assertEqual((await self.listed())['waiting'], 1)

    async def test_each_store_sees_only_its_own_and_late_night_counts_on_its_own_day(self):
        await self.sent(note='dropped'); rudds = await self.sent(store='rudds', note='burnt')
        late = entry(logged_at=self.noon.replace(hour=23, minute=30).isoformat())
        self.assertEqual((await self.send(late)).status_code, 201)
        self.assertEqual({r['store_id'] for r in (await self.listed('berts', day=self.day))['reports']}, {'berts'})
        self.assertEqual(len((await self.listed('berts', day=self.day))['reports']), 2, '11:30 PM Eastern is still that day')
        self.assertEqual([r['note'] for r in (await self.listed('rudds'))['reports']], ['burnt'])
        self.assertEqual((await self.listed('papa'))['reports'], [])
        close = {'decision': 'closed', 'close_reason': 'duplicate', 'note': 'Invented', 'expected_revision': 0, 'expected_details': 0}
        self.assertEqual((await self.step(rudds, 'decisions', close, store='berts')).status_code, 404)
        for position in ('FOHM', 'SL-BOH', 'AUD', 'LC-FRY'):
            await self.listed(position=position, status=403)
            self.assertEqual((await self.step(rudds, 'decisions', close, position=position)).status_code, 403)

    async def test_a_review_records_the_measured_waste_once(self):
        source, _ = await self.record(await self.entry(performed_at=self.noon.replace(hour=9).isoformat(), business_date=self.day))
        report = await self.sent(item='pulled prk', note='tray hit the floor')
        ready, key = await self.match(report, source=source, quantity='5'), str(uuid4())
        saved = await self.step(report, 'record', ready, key); self.assertEqual(saved.status_code, 200, saved.text)
        done = saved.json()['report']
        self.assertEqual((done['state'], done['reviewed_by'], done['recorded']['quantity'], done['recorded']['unit'], done['item']), ('recorded', 'usr_KM', '5', 'lb', 'pulled prk'))
        again = await self.step(report, 'record', ready, key)
        self.assertEqual((again.status_code, again.json()['replayed']), (200, True))
        self.assertEqual((await self.step(report, 'record', ready)).status_code, 409, 'already reviewed')
        self.assertEqual((await self.state())['lots'][0]['remainingRecordedQuantity'], '43', 'only the reviewed amount left the batch, once')
        self.assertEqual((await self.listed())['waiting'], 0)
        self.assertEqual((await self.listed(day=self.day))['reports'][0]['state'], 'recorded')

    async def test_two_reviewers_cannot_both_record_one_entry(self):
        report = await self.sent()
        ready = await self.match(report)
        answers = await asyncio.gather(self.step(report, 'record', ready), self.step(report, 'record', ready, position='GM'))
        self.assertEqual(sorted(r.status_code for r in answers), [200, 409])
        async with self.pool.acquire() as c: self.assertEqual(await c.fetchval('SELECT count(*) FROM prep_inventory.waste_movements'), 1)

    async def test_a_refused_match_saves_nothing(self):
        report = await self.sent(); ready = await self.match(report); before = await self.facts()
        other_day = (self.noon - timedelta(days=1))
        moved = ready | {'body': ready['body'] | {'performed_at': other_day.isoformat(), 'business_date': other_day.date().isoformat()}}
        self.assertEqual((await self.step(report, 'record', moved)).status_code, 422, 'it stays on the day it was logged')
        self.assertEqual((await self.step(report, 'record', ready | {'expected_review_hash': '0' * 64})).status_code, 409)
        self.assertEqual((await self.step(report, 'record', ready | {'expected_revision': 3})).status_code, 409)
        self.assertEqual((await self.facts())[:4], before[:4])
        self.assertEqual((await self.listed())['reports'][0]['revision'], 0)

    async def test_close_reopen_and_a_voided_record_goes_back_to_waiting(self):
        report = await self.sent()
        close = {'decision': 'closed', 'close_reason': 'duplicate', 'note': 'Invented: same tray logged twice', 'expected_revision': 0, 'expected_details': 0}
        self.assertEqual((await self.step(report, 'decisions', close | {'close_reason': None})).status_code, 422)
        key = str(uuid4())
        closed = (await self.step(report, 'decisions', close, key)).json()['report']
        self.assertEqual((closed['state'], closed['close_reason'], closed['revision']), ('closed', 'duplicate', 1))
        self.assertTrue((await self.step(report, 'decisions', close, key)).json()['replayed'])
        self.assertEqual((await self.step(report, 'decisions', close | {'note': 'Changed'}, key)).status_code, 409)
        self.assertEqual((await self.listed())['waiting'], 0)
        opened = (await self.step(report, 'decisions', {'decision': 'reopened', 'note': 'Invented: it was a second tray', 'expected_revision': 1, 'expected_details': 0})).json()['report']
        self.assertEqual((opened['state'], opened['revision']), ('waiting', 2))
        self.assertEqual((await self.step(report, 'decisions', {'decision': 'reopened', 'note': 'Again', 'expected_revision': 2, 'expected_details': 0})).status_code, 409)
        done = (await self.step(opened, 'record', await self.match(opened))).json()['report']
        self.assertEqual(done['state'], 'recorded')
        event = next(e for e in (await self.state())['events'] if e['id'] == done['observation_id'])
        await self.change_obs(event, {'kind': 'void', 'reason': 'Invented: recorded on the wrong item'})
        back = (await self.listed())['reports'][0]
        self.assertEqual((back['state'], back['record_voided'], back['recorded']), ('waiting', True, None))
        self.assertEqual((await self.step(back, 'record', await self.match(back, quantity='4'))).json()['report']['recorded']['quantity'], '4')

    async def test_the_database_holds_the_rules_without_the_app(self):
        report = await self.sent(); other = await self.sent(store='rudds')
        event, _ = await self.save_obs('waste', await self.waste(performed_at=(self.noon - timedelta(days=1)).isoformat(), business_date=(self.noon - timedelta(days=1)).date().isoformat()))
        async with self.pool.acquire() as c:
            async def review(target, revision, decision, observation=None, reason=None, seen=0):
                await c.execute('''INSERT INTO prep_inventory.waste_report_reviews(report_id,store_id,revision,decision,observation_id,close_reason,note,reviewed_by,
                    request_key,request_fingerprint,details_seen) VALUES($1::uuid,'berts',$2,$3,$4::uuid,$5,'Invented','synthetic',$6,$7,$8)''', target['id'], revision, decision, observation, reason, uuid4(), b'\x00' * 32, seen)
            async def fill(revision, **details):
                await c.execute('INSERT INTO prep_inventory.waste_report_details(report_id,revision,item,note) VALUES($1::uuid,$2,$3,$4)', report['id'], revision, details.get('item'), details.get('note'))
            with self.assertRaisesRegex(asyncpg.PostgresError, 'same store and day'): await review(report, 1, 'recorded', event['id'])
            with self.assertRaisesRegex(asyncpg.PostgresError, 'same store and day'): await review(report, 1, 'recorded')
            with self.assertRaises(asyncpg.CheckViolationError): await review(report, 1, 'closed')
            with self.assertRaisesRegex(asyncpg.PostgresError, 'Only a closed'): await review(report, 1, 'reopened')
            with self.assertRaisesRegex(asyncpg.PostgresError, 'follow the latest'): await review(report, 2, 'closed', reason='duplicate')
            with self.assertRaises(asyncpg.ForeignKeyViolationError): await review(other, 1, 'closed', reason='duplicate')
            with self.assertRaisesRegex(asyncpg.PostgresError, 'still blank'): await fill(1, note='changed')
            with self.assertRaisesRegex(asyncpg.PostgresError, 'follow the latest'): await fill(2, item='tendrs')
            with self.assertRaises(asyncpg.CheckViolationError): await fill(1)
            await fill(1, item='tendrs')
            with self.assertRaisesRegex(asyncpg.PostgresError, 'still blank'): await fill(2, item='pork')
            with self.assertRaisesRegex(asyncpg.PostgresError, 'since it was opened'): await review(report, 1, 'closed', reason='duplicate')
            await review(report, 1, 'closed', reason='duplicate', seen=1)
            with self.assertRaisesRegex(asyncpg.PostgresError, 'already reviewed'): await review(report, 2, 'closed', reason='duplicate', seen=1)
            for sql in ("UPDATE prep_inventory.waste_reports SET note='edited'", 'DELETE FROM prep_inventory.waste_reports', "UPDATE prep_inventory.waste_report_details SET item='edited'", "UPDATE prep_inventory.waste_report_reviews SET note='edited'"):
                with self.assertRaisesRegex(asyncpg.PostgresError, 'immutable|append|change'): await c.execute(sql)


if __name__ == '__main__': unittest.main()
