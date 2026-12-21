"""Bulk delivery manifest PDF: one signed-off Bulk request, as Jeff's paper manifest, read only."""
import base64
import os
import re
import unittest
import zlib
from datetime import date
from decimal import Decimal as D
from uuid import uuid4

import bulk_manifest as manifest


def pdf_text(data):
    """The text drawn on the pages (ReportLab writes each content stream ASCII85 over zlib)."""
    out = []
    for raw in re.findall(rb'stream\r?\n(.*?)\s*endstream', data, re.S):
        raw = raw.strip()
        if raw.endswith(b'~>'): raw = base64.a85decode(re.sub(rb'\s', b'', raw[:-2]))
        try: out.append(zlib.decompress(raw).decode('latin-1'))
        except zlib.error: out.append(raw.decode('latin-1'))
    # Wrapped lines drop their spaces, so the text is compared with all white space taken out (see has()).
    return ''.join(re.findall(r'\((.*?)\)\s*Tj', '\n'.join(out), re.S)).replace('\\(', '(').replace('\\)', ')').replace("\\'", "'")


def squash(text):
    return re.sub(r'\s', '', text)


def sample(**changes):
    line = {'ordinal': 1, 'name': 'Invented ranch', 'sent': ('2 buckets', '1.5 batches · 4 gal'), 'kept': ('0.5 buckets', '0.38 batches · 1 gal'),
            'received': None, 'packaging': '2 x 5 gal bucket', 'use_by': date(2026, 12, 28), 'shelf_life_days': D(7), 'comment': 'Made 1.5, buttermilk short'}
    steak = {'ordinal': 2, 'name': 'Invented ribeye 14 oz', 'sent': ('22 each', ''), 'kept': None, 'received': None, 'packaging': '22 steaks, 2 bags',
             'use_by': None, 'shelf_life_days': None, 'comment': None}
    return {'request_id': str(uuid4()), 'kind': 'scheduled', 'run_date': '2026-12-22', 'made_date': '2026-12-22', 'owner': 'berts', 'maker': 'rudds',
            'owner_name': "Invented Bert's grill", 'maker_name': "Invented Rudd's", 'handoff': 'delivery', 'signed_off_by': 'invented-prep-manager',
            'signed_off_at': '2026-12-22T14:05:00-05:00', 'made_by': 'Invented cook', 'run_note': 'Invented run note: one fryer down', 'sign_off_note': None,
            'request_note': 'Monday close', 'received': None, 'lines': [line, steak], 'cost': 'not_shown'} | changes


class ManifestModelTests(unittest.TestCase):
    def test_comments_and_run_note_come_out_of_the_sign_off_note(self):
        note = ("Bulk prep sheet: made by Invented cook\nRanch: made 1.5, buttermilk short\nRanch dressing: thin\n"
                "Run note: one fryer down\nsecond line")
        split = manifest.split_note(note, {1: 'Ranch', 2: 'Ranch dressing', 3: 'Ham'})
        self.assertEqual(split, {'made_by': 'Invented cook', 'comments': {1: 'made 1.5, buttermilk short', 2: 'thin'},
                                 'run_note': 'one fryer down\nsecond line', 'other_note': None})
        # A note typed in the Bulk supply panel is kept whole as the sign-off note.
        self.assertEqual(manifest.split_note('Invented Jeff', {1: 'Ranch'})['other_note'], 'Invented Jeff')

    def test_use_by_counts_the_made_day_as_day_one(self):
        made = date(2026, 12, 22)
        self.assertEqual(manifest.use_by(made, D(3)), date(2026, 12, 24))
        self.assertEqual(manifest.use_by(made, D('1.5')), made)
        self.assertEqual(manifest.use_by(made, D(1)), made)
        for none in (None, D(0), D(-2)): self.assertIsNone(manifest.use_by(made, none))

    def test_amounts_read_as_on_the_sheet(self):
        line = {'factor': '640', 'source_unit': 'gal', 'base_unit': 'fl_oz', 'count_unit': False}
        # A backup container: containers, then batches and the volume underneath.
        self.assertEqual(manifest.amount('1280', line, D(853.333333333333), ('bucket', D(640))), ('2 buckets', '1.5 batches · 2 gal'))
        # No container: batches over the volume. No recipe yield: the volume alone (base unit when the par unit isn't exact).
        self.assertEqual(manifest.amount('640', line, D(640), (None, None)), ('1 batch', '1 gal'))
        self.assertEqual(manifest.amount('100', line, None, (None, None)), ('0.15625 gal', ''))
        self.assertEqual(manifest.amount('100', line | {'factor': '3', 'source_unit': 'jar'}, None, (None, None)), ('100 fl oz', ''))
        # Steaks and chops (a count base unit) by the piece.
        self.assertEqual(manifest.amount('22', {'factor': '1', 'source_unit': 'each', 'base_unit': 'each', 'count_unit': True}, D(10), ('bag', D(5))), ('22 each', ''))
        self.assertEqual(manifest.amount('0', line, D(640), ('bucket', D(640))), ('0', ''))
        self.assertEqual(manifest.amount(None, line, None, (None, None)), ('—', ''))

    def test_pdf_shows_items_comments_and_the_received_block(self):
        data = sample()
        pdf = manifest.render(data)
        self.assertTrue(pdf.startswith(b'%PDF'))
        text = pdf_text(pdf)
        for want in ('BULK PREP DELIVERY MANIFEST', 'Invented ranch', 'Invented ribeye 14 oz', '2 buckets', '22 each', "Kept at Rudd's", 'Use by',
                     'Mon 12/28', 'Made 1.5, buttermilk short', 'Invented run note', 'Delivery', 'invented-prep-manager', 'Invented cook',
                     "Received at Bert's by:", 'No cost is shown'):
            self.assertIn(squash(want), squash(text))
        self.assertNotIn('$', text)
        self.assertEqual(manifest.file_name(data), 'Berts-Manifest-2026-12-22.pdf')
        self.assertEqual(manifest.file_name(data | {'kind': 'spot'}), 'Berts-Manifest-2026-12-22-spot.pdf')
        # Once accepted, the received block is filled and a Received column is added.
        got = sample(received={'by': 'invented-gm', 'at': '2026-12-22T16:40:00-05:00', 'note': 'All there'})
        got['lines'][0]['received'] = ('2 buckets', ''); got['lines'][1]['received'] = ('21 each', '')
        text = pdf_text(manifest.render(got))
        for want in ('Received', 'invented-gm', '12/22/2026', '04:40 PM', '21 each', 'Received note: All there'):
            self.assertIn(squash(want), squash(text))
        # Nothing kept and no shelf life: those columns are left off.
        bare = sample(); bare['lines'] = [dict(l, kept=None, use_by=None) for l in bare['lines']]
        text = pdf_text(manifest.render(bare))
        self.assertNotIn('Keptat', squash(text)); self.assertNotIn('Useby', squash(text))


import test_bulk_prep_sheet as sheet_tests

RUN = sheet_tests.RUN


@unittest.skipUnless(os.getenv('NATIVE_PURCHASE_TEST_DSN'), 'Disposable PostgreSQL required')
class BulkManifestDatabaseTests(sheet_tests.BulkPrepSheetDatabaseTests):
    """As in the sheet fixture, Bert's is the Bulk kitchen here and makes Rudd's Bulk (MAKERS is patched)."""
    for _name in [n for n in dir(sheet_tests.BulkPrepSheetDatabaseTests) if n.startswith('test_')]:
        locals()[_name] = None
    del _name

    async def pdf(self, store, request_id):
        return await self.catalog.get(f'/api/pg/purchases/{store}/bulk-requests/{request_id}/manifest.pdf')

    async def test_a_signed_off_request_prints_as_a_manifest_for_both_stores(self):
        sent = await self.scheduled(await self.rudds_count('12'))
        early = await self.pdf('berts', sent['id'])
        self.assertEqual(early.status_code, 409); self.assertIn('signed off', early.text)
        self.assertEqual((await self.pdf('berts', uuid4())).status_code, 404)
        name = sent['lines'][0]['name']
        # Staging holds a shelf life for the owner's item (a legacy prep item of the same name at Rudd's).
        async with self.pool.acquire() as c, c.transaction():
            await c.execute('SET LOCAL session_replication_role = replica')
            await c.execute("INSERT INTO prep_items(store_id,name,item_code,container,shelf_life_days,made_at) VALUES('rudds',$1,'test_food','bag',3,'berts')", name)
        note = f'Bulk prep sheet: made by Invented cook\n{name}: made 1, invented peppers short\nRun note: Invented run note'
        body = dict(request_id=sent['id'], handoff='delivery', note=note, lines=[dict(ordinal=1, made='1', kept='0.25', batch_base_yield='48', packaging='4 x 5 lb bags')])
        p = await self.sign_off(body); self.assertEqual(p.status_code, 200, p.text)
        self.assertEqual((await self.step('berts', sent['id'], p.json()['step'])).status_code, 200)
        async with self.pool.acquire() as c:
            data = await manifest.manifest(c, 'berts', sent['id'])
        line = data['lines'][0]
        # 36 lb sent and 12 kept, in batches of the 48 lb recipe with the weight underneath.
        self.assertEqual((line['sent'], line['kept'], line['packaging'], line['comment']),
                         (('0.75 batches', '36 lb'), ('0.25 batches', '12 lb'), '4 x 5 lb bags', 'made 1, invented peppers short'))
        self.assertEqual((data['made_by'], data['run_note'], data['handoff'], data['received'], data['cost']), ('Invented cook', 'Invented run note', 'delivery', None, 'not_shown'))
        made = date.fromisoformat(data['made_date'])
        self.assertEqual(line['use_by'], manifest.use_by(made, D(3)))
        for store in ('berts', 'rudds'):  # the making kitchen and the owner's managers
            r = await self.pdf(store, sent['id'])
            self.assertEqual(r.status_code, 200, r.text)
            self.assertEqual(r.headers['content-type'], 'application/pdf')
            self.assertEqual(r.headers['content-disposition'], f'attachment; filename="Rudds-Manifest-{RUN}.pdf"')
            self.assertTrue(r.content.startswith(b'%PDF'))
            text = pdf_text(r.content)
            for want in (name, '0.75 batches', '36 lb', '4 x 5 lb bags', 'made 1, invented peppers short', 'Invented run note', 'Delivery'):
                self.assertIn(squash(want), squash(text))
        self.assertIn((await self.pdf('papa', sent['id'])).status_code, (403, 404))  # no access there, and not its request
        ok = await self.step('rudds', sent['id'], dict(action='accept', note='Invented GM checked it in', lines=[dict(ordinal=1, base_quantity='30')]))
        self.assertEqual(ok.status_code, 200, ok.text)
        async with self.pool.acquire() as c:
            data = await manifest.manifest(c, 'rudds', sent['id'])
        self.assertEqual((data['received']['note'], data['lines'][0]['received']), ('Invented GM checked it in', ('0.63 batches', '30 lb')))
        text = pdf_text((await self.pdf('rudds', sent['id'])).content)
        self.assertIn(squash('Received note: Invented GM checked it in'), squash(text)); self.assertIn('30lb', squash(text))

    async def test_a_later_recipe_change_does_not_change_a_signed_off_manifest(self):
        sent = await self.scheduled(await self.rudds_count('12'))
        body = dict(request_id=sent['id'], handoff='delivery', note='Bulk prep sheet: made by Invented cook',
                    lines=[dict(ordinal=1, made='1', kept='0.25', batch_base_yield='48', packaging='4 x 5 lb bags')])
        p = await self.sign_off(body); self.assertEqual(p.status_code, 200, p.text)
        self.assertEqual((await self.step('berts', sent['id'], p.json()['step'])).status_code, 200)
        maker_product = sent['lines'][0]['maker_product_id']
        # After sign-off the kitchen doubles the recipe (48 lb to 96 lb) and repoints its Bulk plan at it.
        async with self.pool.acquire() as c, c.transaction():
            await c.execute('SET LOCAL session_replication_role = replica')
            old = await c.fetchrow("SELECT * FROM prep_inventory.recipe_versions WHERE product_id=$1 ORDER BY revision DESC LIMIT 1", maker_product)
            new = await c.fetchval("""INSERT INTO prep_inventory.recipe_versions SELECT (jsonb_populate_record(NULL::prep_inventory.recipe_versions,
                to_jsonb(r) || jsonb_build_object('id', gen_random_uuid(), 'revision', r.revision + 1, 'predecessor_id', r.id, 'usable_base_yield', 96,
                'request_key', gen_random_uuid(), 'recorded_at', clock_timestamp()))).* FROM prep_inventory.recipe_versions r WHERE r.id=$1 RETURNING id""", old['id'])
            await c.execute("""INSERT INTO prep_inventory.planning_versions SELECT (jsonb_populate_record(NULL::prep_inventory.planning_versions,
                to_jsonb(v) || jsonb_build_object('id', gen_random_uuid(), 'revision', v.revision + 1, 'predecessor_id', v.id, 'recipe_version_id', $2::uuid,
                'request_key', gen_random_uuid(), 'recorded_at', clock_timestamp()))).* FROM (SELECT * FROM prep_inventory.planning_versions
                WHERE product_id=$1 ORDER BY revision DESC LIMIT 1) v""", maker_product, new)
        async with self.pool.acquire() as c:
            data = await manifest.manifest(c, 'berts', sent['id'])
        # Still the batches signed off: 36 lb of the 48 lb recipe, not 0.38 of the new one.
        self.assertEqual((data['lines'][0]['sent'], data['lines'][0]['kept']), (('0.75 batches', '36 lb'), ('0.25 batches', '12 lb')))
