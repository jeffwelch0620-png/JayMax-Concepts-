"""Evening prep count zones: per-zone quantities that add up to the one prep count line."""
import os
import unittest
from datetime import datetime
from decimal import Decimal
from uuid import UUID, uuid4

import asyncpg

import prep_count_checks as checks
import prep_count_zones as count_zones
import prep_observations as observations
from fastapi import HTTPException
import test_prep_observations as prep

MIGRATION = 'migrations/20261029_prep_count_zones.sql'
UNITS = 'migrations/20261221_count_zone_units.sql'
STAMP = {'performed_at': '2026-10-05T21:30:00-04:00', 'business_date': '2026-10-05', 'timezone_name': 'America/New_York',
         'calendar_date_confirmed': True, 'note': 'Invented evening count', 'complete_scope_confirmed': True}


class ZoneModelTests(unittest.TestCase):
    def line(self, **changes):
        return {'product_version_id': str(uuid4()), 'profile_id': str(uuid4()), 'evidence': 'Invented', **changes}

    def test_a_line_has_either_a_total_or_zone_quantities(self):
        self.assertEqual(observations.CountLine(**self.line(quantity='2')).quantity, Decimal(2))
        zoned = observations.CountLine(**self.line(zones=[{'zone_code': 'walk-in', 'quantity': '1.5'}]))
        self.assertIsNone(zoned.quantity)
        for bad in (self.line(), self.line(quantity='2', zones=[{'zone_code': 'walk-in', 'quantity': '2'}])):
            with self.assertRaises(ValueError): observations.CountLine(**bad)
        with self.assertRaises(ValueError): observations.CountLine(**self.line(zones=[{'zone_code': 'walk-in', 'quantity': 'NaN'}]))

    def test_zone_counts_name_their_layout_for_every_line(self):
        zoned = self.line(zones=[{'zone_code': 'walk-in', 'quantity': '1'}])
        observations.CountIn(**STAMP, zone_layout_id=str(uuid4()), lines=[zoned])
        for bad in ({'lines': [zoned]}, {'zone_layout_id': str(uuid4()), 'lines': [zoned, self.line(quantity='1')]},
                    {'zone_layout_id': str(uuid4()), 'lines': [self.line(quantity='1')]}):
            with self.assertRaises(ValueError): observations.CountIn(**STAMP, **bad)

    def test_an_answer_says_what_the_count_was_compared_with(self):
        about = dict(product_version_id=str(uuid4()), answer='right')
        checks.Answer(**about, asked='last', compared_with='14.5'); checks.Answer(**about, asked='unit', zone_code='line', source_unit='bucket')
        for bad in (dict(asked='last'), dict(asked='unit', compared_with='2'), dict(asked='unit', zone_code='line'), dict(asked='par', compared_with='-1'),
                    dict(asked='par', compared_with='2', source_unit='bucket'), dict(asked='last', compared_with='2', answer='no'), dict(asked='other', compared_with='2')):
            with self.assertRaises(ValueError): checks.Answer(**(about | bad))
            # On a count it is left out, and the count still goes through.
            both = observations.CountIn(**STAMP, lines=[self.line(quantity='2')], answers=[about | bad, about | dict(asked='last', compared_with='14.5')])
            self.assertEqual([a.asked for a in both.answers], ['last'])
        self.assertEqual(observations.CountIn(**STAMP, lines=[self.line(quantity='2')], answers='no').answers, [])
        line = self.line(quantity='2')
        self.assertNotIn('answers', observations.body_dump(observations.CountIn(**STAMP, lines=[line])))
        body = observations.CountIn(**STAMP, lines=[line], answers=[about | dict(asked='last', compared_with='14.5')])
        self.assertEqual(observations.body_dump(body)['answers'], [about | dict(asked='last', compared_with='14.5')])
        self.assertEqual([checks.plain(Decimal(x)) for x in ('0', '100', '1.500', '0.25')], ['0', '100', '1.5', '0.25'])

    def test_a_correction_leaves_the_items_it_does_not_change_alone(self):
        old = dict(product_id='p', name='Invented sauce', asked='possible', counted='40', base_unit='lb', compared_with='10', last='10', last_night='2026-10-07', added='0', answer='delivery_missing')
        line = dict(product_id='p', product_version_id='v', base_quantity=Decimal(40), base_unit='lb'); fresh = {k: v for k, v in old.items() if k not in ('last', 'last_night', 'added')}
        now = {'p': {'most': '39', 'last': '10', 'last_night': '2026-10-07', 'added': '29'}}; low = {'p': now['p'] | {'most': '5'}}
        same = checks.unchanged({'lines': [{'product_id': 'p', 'base_quantity': '40.000'}]}, [line]); self.assertEqual((same, checks.unchanged(None, [line])), ({'p'}, set()))
        # Marked or not, what was found when it was counted stands; a changed number is looked at again.
        self.assertEqual((checks.with_possible([old], [line], {'p': 'x'}, now, same), checks.with_possible([], [line], {'p': 'x'}, low, same)), ([old], []))
        self.assertEqual((checks.with_possible([fresh], [line], {'p': 'x'}, now), len(checks.with_possible([], [line], {'p': 'x'}, low))), ([], 1))
        both = checks.readable([dict(product_version_id=str(uuid4()), answer='delivery_missing', asked=a, compared_with='2') for a in ('par', 'possible')])
        self.assertEqual([a.answer for a in both], ['right', 'delivery_missing'])

    def test_a_round_of_counting_starts_at_three_or_at_six(self):
        start = lambda text: checks.round_start(datetime.fromisoformat(text), 'America/New_York').isoformat()
        for at, began in (('2026-10-08T22:00:00-04:00', '2026-10-08T15:00:00-04:00'), ('2026-10-09T01:30:00-04:00', '2026-10-08T15:00:00-04:00'), ('2026-10-08T09:00:00-04:00', '2026-10-08T06:00:00-04:00'),
                          ('2026-10-08T14:59:00-04:00', '2026-10-08T06:00:00-04:00'), ('2026-10-09T02:00:00+00:00', '2026-10-08T15:00:00-04:00'), ('2026-11-01T22:00:00-05:00', '2026-11-01T15:00:00-05:00')):
            self.assertEqual(start(at), began)

    def test_a_container_question_goes_when_the_place_is_counted_in_another_one(self):
        asked = dict(product_id='p', name='Invented sauce', asked='unit', counted='35', base_unit='lb', zone_code='line', source_unit='bucket', answer='right')
        line = dict(product_id='p', product_version_id='v', base_quantity=Decimal(35), base_unit='lb')
        keep = lambda zones: checks.kept([], [line], {'p': 'Invented sauce'}, {'checks': [asked]}, zones)
        self.assertEqual((keep(None), keep({'p': None}), keep({'p': [dict(zone_code='line', source_unit='bucket')]})), ([asked],) * 3)
        self.assertEqual(keep({'p': [dict(zone_code='line', source_unit='quarter pan')]}), [])
        # Every place in the line's own container: the places don't say it.
        same = lambda unit: checks.places([{'product': {'product_id': 'p'}, 'profile': {'source_unit': unit}, 'zones': [{'zone_code': 'line', 'quantity': Decimal(1)}]}])
        self.assertEqual((keep(same('bucket')), keep(same('pan')), checks.places([{'product': {'product_id': 'p'}, 'profile': {'source_unit': 'pan'}, 'zones': None}])), ([asked], [], {'p': []}))
        self.assertEqual([c.get('later') for c in checks.shown([asked], [{'product_id': 'p'}]) + checks.shown([asked], None)], [True, None])

    def test_an_item_is_counted_or_marked_not_counted_once(self):
        line, other = self.line(quantity='2'), str(uuid4())
        skipped = {'product_version_id': other, 'reason': 'not_found'}
        body = observations.CountIn(**STAMP, lines=[line], not_counted=[skipped])
        self.assertEqual(observations.body_dump(body)['not_counted'], [skipped])
        # A count without any keeps its earlier shape, so its fingerprint does not change.
        self.assertNotIn('not_counted', observations.body_dump(observations.CountIn(**STAMP, lines=[line])))
        for bad in ([skipped, skipped], [skipped | {'product_version_id': line['product_version_id']}], [skipped | {'reason': 'busy'}], [{'product_version_id': other}]):
            with self.assertRaises(ValueError): observations.CountIn(**STAMP, lines=[line], not_counted=bad)
        with self.assertRaises(ValueError): observations.CountIn(**STAMP, lines=[], not_counted=[skipped])

    def test_an_items_zones_all_carry_a_unit_or_none(self):
        unit = str(uuid4())
        both = observations.CountLine(**self.line(zones=[{'zone_code': 'walk-in', 'quantity': '1', 'profile_id': unit},
                                                         {'zone_code': 'line', 'quantity': '2', 'profile_id': unit}]))
        self.assertEqual(str(both.zones[1].profile_id), unit)
        with self.assertRaises(ValueError):
            observations.CountLine(**self.line(zones=[{'zone_code': 'walk-in', 'quantity': '1', 'profile_id': unit}, {'zone_code': 'line', 'quantity': '2'}]))

    def test_zones_without_units_keep_their_fingerprint_shape(self):
        body = observations.CountIn(**STAMP, zone_layout_id=str(uuid4()), lines=[self.line(zones=[{'zone_code': 'walk-in', 'quantity': '1'}])])
        self.assertEqual(observations.body_dump(body)['lines'][0]['zones'], [{'zone_code': 'walk-in', 'quantity': '1'}])

    def test_a_line_total_is_exact_in_its_unit_or_refused(self):
        self.assertEqual(count_zones.in_line_unit('Ranch', Decimal('576'), {'base_units_per_source_unit': Decimal('128'), 'source_unit': 'gal'}), Decimal('4.5'))
        self.assertEqual(count_zones.in_line_unit('Peppers', Decimal('17.5'), {'base_units_per_source_unit': Decimal('1'), 'source_unit': 'lb'}), Decimal('17.5'))
        with self.assertRaises(HTTPException):
            count_zones.in_line_unit('Peppers', Decimal('1'), {'base_units_per_source_unit': Decimal('3'), 'source_unit': 'bag'})

    def test_a_flow_count_names_its_track_and_a_whole_count_keeps_its_shape(self):
        bulk = observations.CountIn(**STAMP, track='bulk', lines=[self.line(quantity='2')])
        self.assertEqual(observations.body_dump(bulk)['track'], 'bulk')
        self.assertNotIn('track', observations.body_dump(observations.CountIn(**STAMP, lines=[self.line(quantity='2')])))
        with self.assertRaises(ValueError): observations.CountIn(**STAMP, track='prep', lines=[self.line(quantity='2')])

    def test_counts_without_zones_keep_their_fingerprint_shape(self):
        body = observations.CountIn(**STAMP, lines=[self.line(quantity='2')])
        dumped = observations.body_dump(body)
        self.assertNotIn('zone_layout_id', dumped)
        self.assertNotIn('zones', dumped['lines'][0])


@unittest.skipUnless(os.getenv('NATIVE_PURCHASE_TEST_DSN'), 'Disposable PG required')
class PrepCountZoneTests(prep.PrepObservationTests):
    # Reuse the prep observation fixture without re-running its own tests here.
    for _name in [n for n in dir(prep.PrepObservationTests) if n.startswith('test_')]:
        locals()[_name] = None
    del _name

    async def asyncSetUp(self):
        await super().asyncSetUp()
        async with self.pool.acquire() as c:
            await c.execute((prep.fixtures.foundation.recovery.counts.native.ROOT / MIGRATION).read_text(encoding='utf-8'))
        self.products = [p['product_id'] for p in (await self.state())['products']]

    async def save_zones(self, zones, key=None):
        return await self.client.post('/api/pg/purchases/berts/prep-count-zones', json={'note': 'Invented zones', 'zones': zones},
                                      headers={'Idempotency-Key': key or str(uuid4())})

    async def salad_zones(self):
        saved = await self.save_zones([{'name': 'Walk-in', 'product_ids': self.products},
                                       {'name': 'Salad station', 'product_ids': self.products[:1]}])
        self.assertEqual(saved.status_code, 200, saved.text)
        return saved.json()

    async def zone_body(self, layout, walk_in='2', station='1.5'):
        body = await self.count_body()
        ids = {r['product_version_id']: r for r in body['lines']}
        versions = {p['id']: p['product_id'] for p in (await self.state())['products']}
        for line in ids.values():
            line.pop('quantity')
            line['zones'] = [{'zone_code': 'walk-in', 'quantity': walk_in}]
            if versions[line['product_version_id']] == self.products[0]: line['zones'].append({'zone_code': 'salad-station', 'quantity': station})
        return body | {'zone_layout_id': layout['header']['id'], 'performed_at': '2026-10-05T21:30:00-04:00'}

    async def test_zone_count_adds_up_zones_and_keeps_the_breakdown(self):
        setup = await self.state()
        self.assertIsNone(setup['zoneLayout'])
        self.assertEqual(setup['proposedZoneLayout']['zones'][0]['name'], 'Walk-in')
        layout = await self.salad_zones()
        self.assertEqual([z['zone_code'] for z in layout['zones']], ['walk-in', 'salad-station'])
        self.assertEqual((await self.state())['zoneLayout']['header']['id'], layout['header']['id'])
        event, _ = await self.save_obs('count', await self.zone_body(layout))
        async with self.pool.acquire() as c:
            line = await c.fetchval('SELECT quantity FROM prep_inventory.count_observations WHERE event_id=$1 AND product_id=$2', event['id'], self.products[0])
            zones = await c.fetch('SELECT zone_code,quantity FROM prep_inventory.count_zone_quantities WHERE event_id=$1 AND product_id=$2', event['id'], self.products[0])
        self.assertEqual(line, Decimal('3.5'))
        self.assertEqual({r['zone_code']: r['quantity'] for r in zones}, {'walk-in': Decimal(2), 'salad-station': Decimal('1.5')})

    async def test_zones_must_match_the_layout(self):
        layout = await self.salad_zones()
        body = await self.zone_body(layout)
        target = next(l for l in body['lines'] if len(l['zones']) == 2)
        target['zones'].pop()
        self.assertEqual((await self.plan_obs('count', body)).status_code, 422)
        target['zones'] += [{'zone_code': 'salad-station', 'quantity': '1'}, {'zone_code': 'freezer', 'quantity': '1'}]
        self.assertEqual((await self.plan_obs('count', body)).status_code, 422)
        body = await self.zone_body(layout)
        body['zone_layout_id'] = str(uuid4())
        self.assertEqual((await self.plan_obs('count', body)).status_code, 422)

    async def test_layout_places_every_item_and_replays_by_key(self):
        self.assertEqual((await self.save_zones([{'name': 'Walk-in', 'product_ids': []}])).status_code, 422)
        if len(self.products) > 1:
            self.assertEqual((await self.save_zones([{'name': 'Walk-in', 'product_ids': self.products[:1]}])).status_code, 422)
        self.assertEqual((await self.save_zones([{'name': 'Walk-in', 'product_ids': self.products}, {'name': 'Walk In', 'product_ids': self.products}])).status_code, 422)
        self.assertEqual((await self.save_zones([{'name': 'Walk-in', 'product_ids': self.products + [str(uuid4())]}])).status_code, 422)
        key = str(uuid4())
        first = await self.save_zones([{'name': 'Walk-in', 'product_ids': self.products}], key)
        again = await self.save_zones([{'name': 'Walk-in', 'product_ids': self.products}], key)
        self.assertEqual(first.json()['header']['id'], again.json()['header']['id'])
        self.assertEqual((await self.save_zones([{'name': 'Cooler', 'product_ids': self.products}], key)).status_code, 409)

    async def test_database_refuses_zone_rows_that_do_not_add_up(self):
        layout = await self.salad_zones()
        event, _ = await self.save_obs('count', await self.zone_body(layout))
        async with self.pool.acquire() as c:
            with self.assertRaises(asyncpg.PostgresError):
                await c.execute('UPDATE prep_inventory.count_zone_quantities SET quantity=9 WHERE event_id=$1', event['id'])
        body = await self.count_body()
        plain, _ = await self.save_obs('count', body | {'performed_at': '2026-10-05T22:00:00-04:00'})
        async with self.pool.acquire() as c:
            with self.assertRaises(asyncpg.PostgresError):
                async with c.transaction():
                    await c.execute('''INSERT INTO prep_inventory.count_zone_quantities(event_id,store_id,product_id,layout_id,zone_code,quantity)
                        VALUES($1,'berts',$2,$3,'walk-in',0.5)''', plain['id'], self.products[0], layout['header']['id'])


@unittest.skipUnless(os.getenv('NATIVE_PURCHASE_TEST_DSN'), 'Disposable PG required')
class ZoneUnitTests(PrepCountZoneTests):
    """Each zone counted in its own verified unit: a bucket in back, pans on the line."""
    for _name in ('test_zone_count_adds_up_zones_and_keeps_the_breakdown', 'test_zones_must_match_the_layout',
                  'test_layout_places_every_item_and_replays_by_key', 'test_database_refuses_zone_rows_that_do_not_add_up'):
        locals()[_name] = None
    del _name

    async def asyncSetUp(self):
        await super().asyncSetUp()
        self.bag = await self.profile(self.p, unit='bag', factor='3')

    async def install_units(self):
        async with self.pool.acquire() as c:
            await c.execute((prep.fixtures.foundation.recovery.counts.native.ROOT / UNITS).read_text(encoding='utf-8'))

    async def unit_body(self, layout, walk_in=('2', 'bag'), station=('1.5', 'base'), line_unit='base'):
        units = {'bag': self.bag['id'], 'base': self.u['id']}
        body = await self.zone_body(layout, walk_in[0], station[0])
        for line in body['lines']:
            if line['product_version_id'] != self.p['id']: continue
            line['profile_id'] = units[line_unit]
            line['zones'][0]['profile_id'] = units[walk_in[1]]
            if len(line['zones']) > 1: line['zones'][1]['profile_id'] = units[station[1]]
        return body

    async def test_zones_in_their_own_units_add_up_in_base_amounts(self):
        await self.install_units()
        layout = await self.salad_zones()
        self.assertEqual(self.products[0], self.p['product_id'])
        body = await self.unit_body(layout)
        review = (await self.plan_obs('count', body)).json()['review']
        self.assertEqual(review['zones'][self.p['product_id']], [
            {'zone_code': 'walk-in', 'quantity': '2', 'profile_id': self.bag['id'], 'source_unit': 'bag', 'factor': '3', 'base_quantity': '6'},
            {'zone_code': 'salad-station', 'quantity': '1.5', 'profile_id': self.u['id'], 'source_unit': 'lb', 'factor': '1', 'base_quantity': '1.5'}])
        event, _ = await self.save_obs('count', body)
        async with self.pool.acquire() as c:
            line = await c.fetchrow('SELECT quantity,base_quantity FROM prep_inventory.count_observations WHERE event_id=$1 AND product_id=$2', event['id'], self.products[0])
            zones = await c.fetch('SELECT zone_code,quantity,profile_id,factor,base_quantity FROM prep_inventory.count_zone_quantities WHERE event_id=$1 AND product_id=$2', event['id'], self.products[0])
        self.assertEqual((line['quantity'], line['base_quantity']), (Decimal('7.5'), Decimal('7.5')))
        self.assertEqual({r['zone_code']: (r['quantity'], str(r['profile_id']), r['factor'], r['base_quantity']) for r in zones},
                         {'walk-in': (Decimal(2), self.bag['id'], Decimal(3), Decimal(6)), 'salad-station': (Decimal('1.5'), self.u['id'], Decimal(1), Decimal('1.5'))})

    async def test_a_total_that_is_not_exact_in_the_line_unit_is_refused(self):
        await self.install_units()
        layout = await self.salad_zones()
        refused = await self.plan_obs('count', await self.unit_body(layout, walk_in=('0', 'bag'), station=('1', 'base'), line_unit='bag'))
        self.assertEqual(refused.status_code, 422, refused.text)
        self.assertIn('exact amount in bag', refused.text)
        exact = await self.plan_obs('count', await self.unit_body(layout, walk_in=('1', 'bag'), station=('3', 'base'), line_unit='bag'))
        self.assertEqual(exact.status_code, 200, exact.text)
        line = next(l for l in exact.json()['review']['lines'] if l['product_id'] == self.p['product_id'])
        self.assertEqual((line['quantity'], line['base_quantity']), ('2', '6'))

    async def test_a_unit_from_another_item_is_refused(self):
        await self.install_units()
        layout = await self.salad_zones()
        other = await self.product('Invented other item')
        other_unit = await self.profile(other)
        body = await self.unit_body(layout)
        next(l for l in body['lines'] if l['product_version_id'] == self.p['id'])['zones'][0]['profile_id'] = other_unit['id']
        self.assertEqual((await self.plan_obs('count', body)).status_code, 422)

    async def test_zone_units_wait_for_their_migration(self):
        layout = await self.salad_zones()
        self.assertEqual((await self.plan_obs('count', await self.unit_body(layout))).status_code, 503)
        plain, _ = await self.save_obs('count', await self.zone_body(layout))
        self.assertTrue(plain['id'])

    async def test_database_refuses_zone_units_that_do_not_add_up(self):
        await self.install_units()
        layout = await self.salad_zones()
        event, _ = await self.save_obs('count', await self.unit_body(layout))
        async with self.pool.acquire() as c:
            with self.assertRaises(asyncpg.PostgresError):
                await c.execute('UPDATE prep_inventory.count_zone_quantities SET base_quantity=9 WHERE event_id=$1', event['id'])
        # A count saved without zones (7.5 lb), then zone rows written straight to the database.
        body = await self.count_body('7.5', performed_at='2026-10-05T22:00:00-04:00')
        next(l for l in body['lines'] if l['product_version_id'] == self.p['id'])['profile_id'] = self.u['id']
        plain, _ = await self.save_obs('count', body)
        bag, lb = self.bag['id'], self.u['id']
        cases = {
            'a base amount that is not quantity times factor': [('2', bag, '3', '7'), ('1.5', lb, '1', '1.5')],
            "a factor that is not the unit's": [('2', bag, '2', '4'), ('3.5', lb, '1', '3.5')],
            'a unit of another item': [('2', bag, '3', '6'), ('1.5', str((await self.profile(await self.product('Invented other item')))['id']), '1', '1.5')],
            'one zone without its unit': [('2', bag, '3', '6'), ('1.5', None, None, None)],
            'zones that do not reach the line': [('2', bag, '3', '6'), ('1', lb, '1', '1')],
            'exact zones': [('2', bag, '3', '6'), ('1.5', lb, '1', '1.5')],
        }
        async def write(c, zones):
            for code, (quantity, profile, factor, base) in zip(('walk-in', 'salad-station'), zones):
                await c.execute('''INSERT INTO prep_inventory.count_zone_quantities(event_id,store_id,product_id,layout_id,zone_code,quantity,profile_id,factor,base_quantity)
                    VALUES($1,'berts',$2,$3,$4,$5,$6,$7,$8)''', UUID(plain['id']), UUID(self.products[0]), UUID(layout['header']['id']), code, Decimal(quantity),
                    UUID(profile) if profile else None, Decimal(factor) if factor else None, Decimal(base) if base else None)
        async with self.pool.acquire() as c:
            for label, zones in cases.items():
                if label == 'exact zones': continue
                with self.subTest(label), self.assertRaises(asyncpg.PostgresError):
                    async with c.transaction(): await write(c, zones)
            async with c.transaction(): await write(c, cases['exact zones'])
            self.assertEqual(await c.fetchval('SELECT sum(base_quantity) FROM prep_inventory.count_zone_quantities WHERE event_id=$1', UUID(plain['id'])), Decimal('7.5'))
