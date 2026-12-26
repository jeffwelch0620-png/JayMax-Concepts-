"""What a prep item and a menu button cost, from invented invoices, recipes and Toast sales (Jeff 2026-12-25)."""
import asyncio
import os
import unittest
from datetime import date, datetime, timezone
from decimal import Decimal as D
from pathlib import Path
from unittest.mock import patch
from uuid import UUID, uuid4

import httpx
from fastapi import FastAPI, HTTPException
from pydantic import ValidationError

import deployment_readiness as readiness
import item_costs
import menu_costs as costs
import menu_portions as portions
import positions

ROOT = Path(__file__).resolve().parents[2]
MIGRATION, UNDO = 'migrations/20261225_menu_item_portions.sql', 'tools/ops/undo_20261225_menu_item_portions.sql'
NOW = datetime(2026, 10, 7, 14, tzinfo=timezone.utc)


class CostModelTests(unittest.TestCase):
    items = {'cheese': {'code': 'cheese', 'name': 'Invented cheese', 'unit': 'lb', 'cost': D('2.50'), 'why': None},
             'spice': {'code': 'spice', 'name': 'Invented spice', 'unit': 'lb', 'cost': None, 'why': item_costs.NOT_BOUGHT}}

    def test_one_missing_part_leaves_the_whole_unknown_and_is_named(self):
        cheese, spice = (costs.item_line(self.items, c, c, D('0.375'), 'lb') for c in ('cheese', 'spice'))
        self.assertEqual(costs.add_up([cheese]), (D('0.9375'), []))
        total, missing = costs.add_up([cheese, spice, spice])
        self.assertEqual((total, [m['name'] for m in missing]), (None, ['Invented spice']))
        self.assertEqual(costs.add_up([]), (None, []), 'nothing on it is not free')
        gone = costs.item_line(self.items, 'gone', 'Item off the list', D(1), 'lb')
        self.assertEqual((gone['cost'], gone['missing'][0]['name']), (None, 'Item off the list'))

    def test_a_change_names_each_purchased_item_once(self):
        base = dict(sold_kind='item', sold_guid=str(uuid4()), sold_name='Invented Pie')
        self.assertIsNone(portions.PortionChange(**base, no_prep=True).items)
        portions.PortionChange(**base, no_prep=True, items=[{'item_code': 'cheese', 'base_quantity': '0.0078125'}])
        line = {'item_code': 'cheese', 'base_quantity': '1'}
        for bad in ([line, line], [line | {'base_quantity': '0'}], [line | {'base_quantity': '0.1234567890123'}], [line | {'item_code': ''}], [line | {'price': '1'}]):
            with self.assertRaises(ValidationError): portions.PortionChange(**base, items=bad)
        for empty in ({}, {'items': []}, {'no_prep': True}):
            with self.assertRaises(ValidationError): portions.PortionChange(**base, **empty, everything=True)
        self.assertTrue(portions.PortionChange(**base, items=[line], everything=True).everything)

    def test_the_migration_is_append_only_and_seeds_nothing(self):
        sql = (ROOT / MIGRATION).read_text(encoding='utf-8')
        self.assertNotIn('INSERT INTO', sql.upper())
        for guard in ('menu_item_portions_append_only', 'menu_item_portions_no_truncate', 'ENABLE ROW LEVEL SECURITY'): self.assertIn(guard, sql)


import test_menu_portions as menu


@unittest.skipUnless(os.getenv('NATIVE_PURCHASE_TEST_DSN'), 'Disposable PostgreSQL required')
class MenuCostDatabaseTests(menu.observations.PrepObservationTests):
    # The fixture: 60 lb of an invented item trims to 48 lb of "Prepared protein" (lb).
    for _name in [n for n in dir(menu.observations.PrepObservationTests) if n.startswith('test_')]:
        locals()[_name] = None
    del _name

    async def asyncSetUp(self):
        await super().asyncSetUp()
        await menu.install_portions(self)
        async with self.pool.acquire() as c:
            if self._testMethodName != 'test_before_the_migration_and_after_its_undo_portions_work_as_before':
                await c.execute((ROOT / MIGRATION).read_text(encoding='utf-8'))
        for p in (patch.dict(os.environ, {'PURCHASE_IMPORT_ENABLED': 'true', 'USE_PG': 'true'}),): p.start(); self.addCleanup(p.stop)

        def authorize(request, store, write, require=None):
            position = request.headers.get('x-position', 'OWN')
            if position not in positions.PERMISSIONS[require]: raise HTTPException(403, positions.DENIED[require])
            return 'usr_' + position
        app = FastAPI(); app.include_router(costs.create_router(lambda: self.pool, lambda s: None, authorize, clock=lambda: NOW))
        self.reader = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://test')
        self.addAsyncCleanup(self.reader.aclose)

    async def set(self, guid, lines=(), items=None, kind='item', name='Invented Plate', key=None, **over):
        more = {} if items is None else {'items': [{'item_code': c, 'base_quantity': q} for c, q in items.items()]}
        return await menu.set_portion(self, guid, lines, kind, name, key, 'OWN', **more, **over)

    async def read(self, store='berts', position='OWN', **params):
        got = await self.reader.get(f'/api/pg/menu-costs/{store}', params=params, headers={'x-position': position})
        self.assertEqual(got.status_code, 200, got.text)
        return got.json()

    async def button(self, name='Invented Plate'): return next((b for b in (await self.read())['buttons'] if b['name'] == name), None)
    async def prep(self, name='Prepared protein'): return next(p for p in (await self.read())['preps'] if p['name'] == name)

    async def purchase(self, amount='42.00'):
        """40 lb of the item on an invented invoice that is on the record."""
        file = (await self.capture(amounts=(amount,)))[0]
        posted = await self.post(file['documents'][0]); self.assertEqual(posted.status_code, 200, posted.text)

    async def unit_cost(self):
        async with self.pool.acquire() as c: return (await item_costs.costs(c, 'berts', date(2026, 9, 1), date(2026, 10, 7)))['test_food']['cost']

    async def test_trim_makes_the_usable_pound_cost_more_all_the_way_to_the_button(self):
        self.assertEqual((await self.prep())['cost'], None, 'no invoice yet')
        await self.purchase()
        raw = await self.unit_cost(); self.assertGreater(raw, 0)
        usable = raw * 60 / 48
        prep = await self.prep()
        self.assertEqual((D(prep['makes']), D(prep['batch_cost']), D(prep['cost']), prep['missing']), (D(48), item_costs.shown(raw * 60), item_costs.shown(usable), []))
        # One plate: 0.5 lb of the prep item, and 0.25 lb of the item straight from the case.
        saved = await self.set(menu.ITEM, ['0.5'], {'test_food': '0.25'}, everything=True); self.assertEqual((saved.status_code, saved.json()['saved']), (200, 3), saved.text)
        plate = await self.button()
        self.assertEqual((D(plate['cost']), plate['so_far'], plate['missing']), (item_costs.shown(usable / 2 + raw / 4), None, []))
        self.assertEqual([(l['kind'], D(l['quantity'])) for l in plate['lines']], [('prep', D('0.5')), ('item', D('0.25'))])

    async def test_a_prep_item_inside_another_carries_its_cost_and_the_newest_recipe_counts(self):
        await self.purchase()
        usable = await self.unit_cost() * 60 / 48
        body = await self.nested({'id': str(uuid4())}); del body     # approves "Invented marinated protein": 20 lb of the prep item gives 20 lb
        self.assertEqual(D((await self.prep('Invented marinated protein'))['cost']), item_costs.shown(usable))
        # The first recipe is approved again with a better yield (50 of 60): both follow it.
        self.r, _ = await self.promote(self.recipe(self.p, self.u, predecessor_id=self.r['id'], entered_yield='50'))
        better = item_costs.shown(await self.unit_cost() * 60 / 50)
        self.assertEqual([D((await self.prep(n))['cost']) for n in ('Prepared protein', 'Invented marinated protein')], [better, better])

    async def test_a_cost_is_the_whole_cost_only_once_somebody_says_that_is_everything_on_it(self):
        await self.purchase()
        raw = await self.unit_cost(); half = item_costs.shown(raw * 60 / 48 / 2)
        # Prep only, as the portions already set up are: a bun nobody entered can't be seen, so it isn't the plate's cost.
        self.assertEqual((await self.set(menu.ITEM, ['0.5'])).status_code, 200)
        plate = await self.button()
        self.assertEqual((plate['cost'], D(plate['so_far']), [m['why'] for m in plate['missing']]), (None, half, [costs.NOT_ALL]))
        # Prep and an item from the case, still not said to be all. Then said, and taken back by a change that doesn't say it.
        both = item_costs.shown(raw * 60 / 48 / 2 + raw / 4)
        for everything, items in ((False, {'test_food': '0.25'}), (True, {'test_food': '0.25'}), (None, None)):
            more = {} if everything is None else {'everything': everything}
            self.assertEqual((await self.set(menu.ITEM, ['0.5'], items, **more)).status_code, 200)
            plate = await self.button()
            self.assertEqual((D(plate['cost'] or 0), D(plate['so_far'] or 0)), (both, 0) if everything else (0, both), everything)
            sold = {s['name']: s for s in (await self.portions.get('/api/pg/menu-portions/berts')).json()['sold']}
            self.assertEqual(sold['Invented Plate']['everything'], bool(everything))
        history = (await self.portions.get('/api/pg/menu-portions/berts/history', params={'kind': 'item', 'guid': str(menu.ITEM)})).json()['changes']
        self.assertEqual([D(h['base_quantity']) for h in history if h.get('everything')], [D(0), D(1)])
        # Said from tomorrow: today's cost waits. The same request again changes nothing.
        key = str(uuid4()); said = dict(key=key, everything=True, effective_from='2026-10-08')
        self.assertFalse((await self.set(menu.ITEM, ['0.5'], {'test_food': '0.25'}, **said)).json()['replayed'])
        self.assertTrue((await self.set(menu.ITEM, ['0.5'], {'test_food': '0.25'}, **said)).json()['replayed'])
        self.assertEqual((await self.button())['cost'], None)
        async with self.pool.acquire() as c:
            items = await item_costs.costs(c, 'berts', date(2026, 9, 1), date(2026, 10, 7)); preps = await costs.prep_costs(c, 'berts', items)
            tomorrow = lambda: costs.button_costs(c, 'berts', date(2026, 10, 8), items, preps)
            self.assertEqual(item_costs.shown((await tomorrow())[0]['cost']), both)
            # An app from before the mark writes prep rows only. What it changed was never said to be everything.
            await c.execute("""INSERT INTO prep_inventory.menu_portions SELECT gen_random_uuid(),store_id,sold_kind,sold_guid,sold_name,product_id,base_unit,0.75,effective_from,'',
                recorded_by,clock_timestamp(),gen_random_uuid(),request_fingerprint FROM prep_inventory.menu_portions WHERE request_key=$1 AND product_id IS NOT NULL""", UUID(key))
            self.assertEqual(((await tomorrow())[0]['cost'], (await tomorrow())[0]['so_far'] is not None), (None, True))

    async def test_a_price_nobody_knows_leaves_no_cost_and_no_so_far(self):
        # An item with no invoice beside a prep item that has one, whether or not it is said to be everything.
        await self.purchase()
        async with self.pool.acquire() as c:
            await c.execute("INSERT INTO public.items(code,name,base_unit,item_type,active) SELECT 'bun','Invented bun','each',item_type,true FROM public.items WHERE code='test_food'")
            await c.execute("INSERT INTO public.store_items SELECT (jsonb_populate_record(s, '{\"item_code\":\"bun\"}')).* FROM public.store_items s WHERE s.store_id='berts' AND s.item_code='test_food'")
            await c.execute("INSERT INTO purchasing.item_bases SELECT (jsonb_populate_record(b, '{\"item_code\":\"bun\",\"base_unit\":\"each\"}')).* FROM purchasing.item_bases b WHERE b.store_id='berts' AND b.item_code='test_food'")
        for everything in (True, False):
            saved = await self.set(menu.ITEM, ['0.5'], {'bun': '1'}, everything=everything); self.assertEqual(saved.status_code, 200, saved.text)
            plate = await self.button()
            self.assertEqual((plate['cost'], plate['so_far']), (None, None))
            self.assertEqual([(m['key'], m['why']) for m in plate['missing']][0], ('bun', item_costs.NOT_BOUGHT))
            self.assertEqual([m['why'] for m in plate['missing']][1:], [] if everything else [costs.NOT_ALL])

    async def test_what_is_missing_is_named_and_never_free(self):
        self.assertEqual((await self.set(menu.ITEM, ['0.5'])).status_code, 200)
        self.assertEqual((await self.set(menu.DRINK, no_prep=True, name='Invented Tea')).status_code, 200)
        plate, tea = await self.button(), await self.button('Invented Tea')
        self.assertEqual((plate['cost'], [(m['kind'], m['key']) for m in plate['missing']]), (None, [('item', 'test_food'), ('button', str(menu.ITEM))]))
        self.assertEqual((tea['cost'], tea['missing'][0]['why']), (None, costs.NO_PORTIONS))
        bare = await self.product('No recipe yet'); self.assertEqual(bare['name'], 'No recipe yet')
        self.assertEqual(((await self.prep('No recipe yet'))['cost'], (await self.prep('No recipe yet'))['missing'][0]['why']), (None, costs.NO_RECIPE))
        self.assertIsNone(await self.button('Not set up'))

    async def test_a_button_with_only_purchased_items_leaves_prep_against_sales_as_it_was(self):
        await self.purchase()
        self.assertEqual((await self.set(menu.ITEM, items={'test_food': '0.375'}, everything=True)).status_code, 200)
        self.assertEqual(D((await self.button())['cost']), item_costs.shown(await self.unit_cost() * D('0.375')))
        async with self.pool.acquire() as c: report = await portions.prep_against_sales(c, 'berts', date(2026, 10, 5), date(2026, 10, 6), None)
        self.assertEqual([m['name'] for m in report['missing_items']], ['Invented Tea'], 'the plate is answered for: it uses no tracked prep')
        self.assertEqual(report['items'], [])
        sold = {s['name']: s for s in (await self.portions.get('/api/pg/menu-portions/berts')).json()['sold']}
        self.assertEqual((sold['Invented Plate']['status'], sold['Invented Plate']['items'], sold['Invented Plate']['no_prep']), ('mapped', [{'item_code': 'test_food', 'base_quantity': '0.375'}], True))

    async def test_changes_replay_replace_and_are_refused_as_one(self):
        key = str(uuid4())
        self.assertEqual((await self.set(menu.ITEM, ['1'], {'test_food': '2'}, key=key)).json(), {'saved': 2, 'replayed': False})
        self.assertEqual((await self.set(menu.ITEM, ['1'], {'test_food': '2'}, key=key)).json(), {'saved': 2, 'replayed': True})
        self.assertEqual((await self.set(menu.ITEM, ['1'], {'test_food': '3'}, key=key)).status_code, 409)
        # An item without its unit, or another store's, refuses the whole change: the prep line isn't saved either.
        self.assertEqual((await self.set(menu.ITEM, ['9'], {'other_food': '1'})).status_code, 422)
        plate = await self.button(); self.assertEqual([D(l['quantity']) for l in plate['lines']], [D(1), D(2)])
        # A page from before purchased items sends none of them: they stay. An empty list takes them off.
        self.assertEqual((await self.set(menu.ITEM, ['4'])).status_code, 200); self.assertEqual([D(l['quantity']) for l in (await self.button())['lines']], [D(4), D(2)])
        self.assertEqual((await self.set(menu.ITEM, ['4'], {})).status_code, 200); self.assertEqual([D(l['quantity']) for l in (await self.button())['lines']], [D(4)])
        self.assertEqual((await self.set(menu.ITEM, [], {})).status_code, 200); self.assertIsNone(await self.button(), 'cleared, so it is not set up any more')
        history = (await self.portions.get('/api/pg/menu-portions/berts/history', params={'kind': 'item', 'guid': str(menu.ITEM)})).json()['changes']
        self.assertEqual([(h.get('item_name'), D(h['base_quantity'])) for h in history if h.get('item_code')], [('Synthetic Food', D(0)), ('Synthetic Food', D(0)), ('Synthetic Food', D(2))])
        async with self.pool.acquire() as c:
            for sql in ('UPDATE prep_inventory.menu_item_portions SET base_quantity=9', 'DELETE FROM prep_inventory.menu_item_portions', 'TRUNCATE prep_inventory.menu_item_portions'):
                with self.assertRaisesRegex(Exception, 'append-only'): await c.execute(sql)

    async def test_a_change_from_a_date_is_the_cost_from_that_date(self):
        await self.purchase()
        raw = await self.unit_cost()
        self.assertEqual((await self.set(menu.ITEM, items={'test_food': '1'}, everything=True)).status_code, 200)
        self.assertEqual((await self.set(menu.ITEM, items={'test_food': '2'}, everything=True, effective_from='2026-10-08')).status_code, 200)
        self.assertEqual(D((await self.button())['cost']), item_costs.shown(raw), 'tomorrow is not today')
        shown = next(s for s in (await self.portions.get('/api/pg/menu-portions/berts')).json()['sold'] if s['name'] == 'Invented Plate')
        self.assertEqual((shown['next_change'], shown['everything'], D(shown['items'][0]['base_quantity'])), ('2026-10-08', True, D(1)))
        async with self.pool.acquire() as c:
            items = await item_costs.costs(c, 'berts', date(2026, 9, 1), date(2026, 10, 7))
            self.assertEqual((await costs.button_costs(c, 'berts', date(2026, 10, 8), items, await costs.prep_costs(c, 'berts', items)))[0]['cost'], raw * 2)

    async def test_a_page_left_open_while_somebody_else_saves_is_refused(self):
        async def seen(): return next(s for s in (await self.portions.get('/api/pg/menu-portions/berts')).json()['sold'] if s['name'] == 'Invented Plate')['last_changed_at']
        # Two pages open on a button nobody has set up: the second to save is told, not the first.
        self.assertIsNone(await seen()); self.assertEqual((await self.set(menu.ITEM, ['1'], {}, seen=None)).status_code, 200)
        self.assertEqual((await self.set(menu.ITEM, ['2'], {}, everything=True, seen=None)).status_code, 409)
        first = await seen(); key = str(uuid4()); change = dict(key=key, everything=True, seen=first)
        self.assertEqual((await self.set(menu.ITEM, ['1'], {'test_food': '1'}, **change)).status_code, 200)
        self.assertTrue((await self.set(menu.ITEM, ['1'], {'test_food': '1'}, **change)).json()['replayed'], 'a retry of the same change is not somebody else')
        late = await self.set(menu.ITEM, ['1.1'], {}, everything=True, seen=first)
        self.assertEqual((late.status_code, 'open it again' in late.text), (409, True), late.text)
        self.assertEqual([D(l['quantity']) for l in (await self.button())['lines']], [D(1), D(1)])
        self.assertEqual((await self.set(menu.ITEM, ['1.1'], {}, everything=True, seen=await seen())).status_code, 200)

    async def test_one_key_for_two_buttons_at_once_is_one_change_and_one_refusal(self):
        # Different prep items on each, so no index stops the second: only the key does.
        other = await self.product('Another prep item')
        body = lambda guid, name, product: dict(sold_kind='item', sold_guid=str(guid), sold_name=name, lines=[{'product_id': str(product), 'base_quantity': '1'}], items=[])
        save = lambda b, key: self.portions.post('/api/pg/menu-portions/berts', json=b, headers={'x-position': 'OWN', 'Idempotency-Key': key})
        plate, tea = body(menu.ITEM, 'Invented Plate', self.product_id), body(menu.DRINK, 'Invented Tea', other['product_id'])
        for b in (plate, tea):
            alone = await save(b, str(uuid4())); self.assertEqual(alone.status_code, 200, alone.text)
        for _ in range(5):
            key = str(uuid4()); got = await asyncio.gather(save(plate, key), save(tea, key))
            self.assertEqual(sorted(r.status_code for r in got), [200, 409], [r.text for r in got])
            async with self.pool.acquire() as c: self.assertEqual(await c.fetchval('SELECT count(DISTINCT sold_guid) FROM prep_inventory.menu_portions WHERE request_key=$1', UUID(key)), 1)

    async def test_only_the_general_manager_and_above_read_costs(self):
        self.assertEqual((await self.reader.get('/api/pg/menu-costs/berts', headers={'x-position': 'KM'})).status_code, 403)
        self.assertTrue((await self.read(position='GM'))['available'])
        with patch.dict(os.environ, {'PURCHASE_IMPORT_ENABLED': 'false'}): self.assertEqual((await self.reader.get('/api/pg/menu-costs/berts')).status_code, 503)

    async def test_before_the_migration_and_after_its_undo_portions_work_as_before(self):
        await self.purchase()
        async def state(expected):
            async with self.pool.acquire() as c:
                entry = readiness.migration_entry(Path(MIGRATION).name)
                self.assertEqual(readiness.extension_state(entry, await readiness.migration_object_presence(c, [entry]))['status'], expected)

        async def works_without():
            await state('not_applied')
            self.assertEqual((await self.set(menu.ITEM, ['1'], everything=True)).status_code, 503)
            self.assertEqual((await self.set(menu.ITEM, ['1'], {'test_food': '2'})).status_code, 503)
            self.assertEqual((await self.set(menu.ITEM, ['1'], {})).status_code, 200)
            plate = await self.button(); self.assertEqual([l['kind'] for l in plate['lines']], ['prep'])
            self.assertEqual((plate['cost'], plate['so_far'] is not None), (None, True), 'prep alone never shows as the whole cost')
            self.assertEqual([m['why'] for m in plate['missing']], [costs.PREP_ONLY])
            self.assertIsNone((await self.portions.get('/api/pg/menu-portions/berts')).json()['purchased'])
        await works_without()
        async with self.pool.acquire() as c:
            await c.execute((ROOT / MIGRATION).read_text(encoding='utf-8')); await c.execute((ROOT / UNDO).read_text(encoding='utf-8'))
            self.assertIsNone(await c.fetchval("SELECT to_regprocedure('prep_inventory.refuse_menu_item_portion_change()')"), 'an empty table leaves nothing behind')
            await c.execute((ROOT / MIGRATION).read_text(encoding='utf-8'))
        await state('objects_present_not_checksum_proof')
        self.assertEqual((await self.set(menu.ITEM, ['1'], {'test_food': '2'})).status_code, 200)
        async with self.pool.acquire() as c:
            await c.execute((ROOT / UNDO).read_text(encoding='utf-8'))
            kept = await c.fetchval("SELECT tablename FROM pg_tables WHERE schemaname='prep_inventory' AND tablename LIKE 'menu_item_portions_kept_%'")
            self.assertEqual(await c.fetchval(f'SELECT count(*) FROM prep_inventory.{kept}'), 1, 'what was saved is kept')
        await works_without()
        async with self.pool.acquire() as c:
            # Applied and taken back again with nothing saved: the rows kept the first time are still guarded.
            await c.execute((ROOT / MIGRATION).read_text(encoding='utf-8')); await c.execute((ROOT / UNDO).read_text(encoding='utf-8'))
            await c.execute((ROOT / UNDO).read_text(encoding='utf-8'))      # taken back twice: nothing left to do
            with self.assertRaisesRegex(Exception, 'append-only'): await c.execute(f'DELETE FROM prep_inventory.{kept}')
            await c.execute((ROOT / MIGRATION).read_text(encoding='utf-8'))
        self.assertEqual((await self.set(menu.ITEM, ['1'], {'test_food': '2'})).status_code, 200)
