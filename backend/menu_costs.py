"""What a prep item and a menu button cost, from the items up (Jeff 2026-12-25: "Recipes and Menu Items only pull from
Items, not SKU's").

  item       dollars paid / units bought in the dates                                     (item_costs.py)
  prep item  what its approved recipe takes, at those costs  /  what the recipe gives that can be used
  button     its prep portions at prep cost  +  the items it uses straight from the case at item cost

The trim is in the recipe: 10 lb in for 8.59 lb that can be used makes each usable pound cost more, and two recipes on
one item (steaks and tips from a sirloin) share its cost by weight. A prep item that goes into another carries its cost
along. The newest approved recipe is the one that counts, also where a recipe further up was approved on an older one.

A read only: nothing is written, and no batch, stock or food cost record is touched. A cost is shown only when every
part of it is known. A missing part is named; it is never taken as free. For a button that also takes somebody saying
that what is set up is everything on it (menu_portions.py): the app can't see a bun nobody entered. Until then, and
always where that can't be saved yet, what is set up comes back as so_far and the cost stays unknown.
"""
from datetime import date, datetime
from decimal import Decimal, localcontext

from fastapi import APIRouter, HTTPException, Request

import analytics
import item_costs
import menu_portions
import prep_observations
from item_costs import shown
from purchase_api import serial

NO_RECIPE, CIRCLE, NO_PORTIONS, NOT_ALL, PREP_ONLY = 'no_recipe', 'circle', 'no_portions', 'not_all', 'prep_only'
TABLES = ('prep_inventory.products', 'prep_inventory.product_versions', 'prep_inventory.recipe_versions', 'prep_inventory.recipe_lines')


def times(a, b):
    with localcontext() as ctx:
        ctx.prec = 60
        return a * b


def add_up(lines):
    """(the total, what is missing). One unknown line leaves the whole unknown, and says which."""
    missing = {}
    for line in lines:
        for m in line['missing']: missing.setdefault((m['kind'], m['key']), m)
    if missing or not lines: return None, list(missing.values())
    with localcontext() as ctx:
        ctx.prec = 60
        return sum((line['cost'] for line in lines), Decimal(0)), []


def item_line(items, code, name, quantity, unit):
    """One purchased item in a recipe or on a button."""
    item = items.get(code)
    cost = item and item['cost']
    return {'kind': 'item', 'key': code, 'name': item['name'] if item else name, 'quantity': quantity, 'unit': unit,
            'cost': None if cost is None else times(cost, quantity),
            'missing': [] if cost is not None else [{'kind': 'item', 'key': code, 'name': item['name'] if item else name, 'why': item['why'] if item else item_costs.NOT_BOUGHT}]}


def prep_line(preps, product, quantity, unit):
    """One prep item in another recipe or on a button."""
    prep = preps[product]
    return {'kind': 'prep', 'key': str(product), 'name': prep['name'], 'quantity': quantity, 'unit': unit,
            'cost': None if prep['cost'] is None else times(prep['cost'], quantity), 'missing': prep['missing']}


async def prep_costs(conn, store, items):
    """{product id: what one unit of the prep item costs}, for every prep item at the store."""
    names = {r['id']: r for r in await conn.fetch(f'''SELECT p.id, p.base_unit, coalesce(n.name, p.identity_key) AS name
        FROM prep_inventory.products p LEFT JOIN {analytics.NAMES} n ON n.product_id=p.id WHERE p.store_id=$1''', store)}
    recipes = {r['product_id']: r for r in await conn.fetch('''SELECT DISTINCT ON (product_id) id, product_id, revision, usable_base_yield
        FROM prep_inventory.recipe_versions WHERE store_id=$1 ORDER BY product_id, revision DESC''', store)}
    lines = {}
    for r in await conn.fetch('''SELECT l.recipe_version_id, l.source_kind, l.raw_item_code, l.base_quantity, l.base_unit,
            i.name AS item_name, s.product_id AS prepared_product
        FROM prep_inventory.recipe_lines l LEFT JOIN public.items i ON i.code=l.raw_item_code
        LEFT JOIN prep_inventory.recipe_versions s ON s.id=l.prepared_recipe_id
        WHERE l.recipe_version_id=ANY($1::uuid[]) ORDER BY l.recipe_version_id, l.line_number''', [r['id'] for r in recipes.values()]):
        lines.setdefault(r['recipe_version_id'], []).append(r)
    done = {}

    def work_out(product, above=()):
        if product in done: return done[product]
        known, recipe = names[product], recipes.get(product)
        base = {'product_id': product, 'name': known['name'], 'unit': known['base_unit'], 'makes': None, 'batch_cost': None, 'cost': None, 'lines': []}
        me = {'kind': 'prep', 'key': str(product), 'name': known['name']}
        # The database holds recipes to a tree when they are approved; following newest recipes should never loop.
        if product in above: return {**base, 'missing': [{**me, 'why': CIRCLE}]}
        if recipe is None: done[product] = {**base, 'missing': [{**me, 'why': NO_RECIPE}]}; return done[product]
        used = []
        for r in lines.get(recipe['id'], []):
            if r['source_kind'] == 'raw': used.append(item_line(items, r['raw_item_code'], r['item_name'], r['base_quantity'], r['base_unit']))
            else: used.append(prep_line({r['prepared_product']: work_out(r['prepared_product'], (*above, product))}, r['prepared_product'], r['base_quantity'], r['base_unit']))
        total, missing = add_up(used)
        out = {**base, 'makes': recipe['usable_base_yield'], 'batch_cost': total, 'lines': used, 'missing': missing,
               'cost': None if total is None else item_costs.divide(total, recipe['usable_base_yield'])}
        if not any(m['why'] == CIRCLE for m in missing): done[product] = out     # worked out inside a loop, it isn't its own answer
        return out

    return {product: work_out(product) for product in names}


async def left_out(conn, store):
    """Prep items not worth a line of their own: another store's Bulk this kitchen makes (that store pays for what goes
    in it), and items taken off the prep plan. Their cost is still there for a recipe or button that uses them."""
    if not await analytics._has(conn, 'prep_inventory.planning_versions'): return set()
    retired = {str(r['product_id']) for r in await conn.fetch('''SELECT product_id FROM (SELECT DISTINCT ON (product_id) product_id, active
        FROM prep_inventory.planning_versions WHERE store_id=$1 ORDER BY product_id, revision DESC) p WHERE NOT active''', store)}
    return retired | set(await prep_observations.made_for_others(conn, store))


async def button_costs(conn, store, day, items, preps):
    """Every Toast item and add-on somebody has set up, with what one sold costs on that day's portions. cost is the whole
    cost or None; so_far is what the lines on it add up to while nobody has said they are everything."""
    if not await menu_portions.installed(conn): return None
    prep_rows, item_rows, names = {}, {}, {}
    for rows, out in ((await menu_portions.portion_rows(conn, store), prep_rows), (await menu_portions.item_rows(conn, store), item_rows)):
        for r in rows:
            key = (r['sold_kind'], r['sold_guid'])
            out.setdefault(key, []).append(r)
            if key not in names or r['recorded_at'] > names[key][0]: names[key] = (r['recorded_at'], r['sold_name'])
    # Until the table for it is there, nobody can say so, and nothing but prep can be on a button.
    unsaid = NOT_ALL if await menu_portions.items_installed(conn) else PREP_ONLY
    called = {r['code']: r['name'] for r in await conn.fetch('SELECT code, name FROM public.items WHERE code=ANY($1::text[])',
                                                              sorted({r['item_code'] for rows in item_rows.values() for r in rows if r['item_code'] is not None}))}
    out = []
    for key, (_, name) in names.items():
        prepared, no_prep = menu_portions.lines_on(prep_rows.get(key, []), day)
        straight = menu_portions.items_on(item_rows.get(key, []), day)
        everything = menu_portions.everything_on(prep_rows.get(key, []), item_rows.get(key, []), day)
        units = {r['item_code']: r['base_unit'] for r in item_rows.get(key, [])}
        if not prepared and not straight and not no_prep: continue          # cleared: it is missing on the portions page
        lines = ([prep_line(preps, p, q, preps[p]['unit']) for p, q in prepared.items()]
                 + [item_line(items, c, called.get(c, c), q, items[c]['unit'] if c in items else units[c]) for c, q in straight.items()])
        total, missing = add_up(lines)
        # "Uses no tracked prep" with no item on it (a tea) has a cost nobody has told the app about.
        if not lines or not everything: missing = missing + [{'kind': 'button', 'key': str(key[1]), 'name': name, 'why': unsaid if lines else NO_PORTIONS}]
        out.append({'kind': key[0], 'guid': key[1], 'name': name, 'cost': total if everything else None, 'so_far': None if everything else total,
                    'lines': lines, 'missing': missing})
    return sorted(out, key=lambda b: (b['kind'] != 'item', b['name'].lower()))


def present_lines(lines): return [{k: shown(v) if k == 'cost' else v for k, v in line.items() if k != 'missing'} | {'known': line['cost'] is not None} for line in lines]


def create_router(pool_factory, store_check, manager_authorize, clock=lambda: datetime.now().astimezone()):
    router = APIRouter()

    @router.get('/api/pg/menu-costs/{store}')
    async def read(store: str, request: Request, start: date | None = None, end: date | None = None):
        if not item_costs.enabled(): raise HTTPException(503, 'Purchases are not switched on')
        store_check(store); manager_authorize(request, store, False, require='see_analytics')
        today = item_costs.today_on(clock)
        start, end = item_costs.dates(start, end, today)
        async with pool_factory().acquire() as conn, conn.transaction(isolation='repeatable_read', readonly=True):
            if not await item_costs.ready(conn) or not await analytics._has(conn, *TABLES): return {'available': False, 'store_id': store}
            items = await item_costs.costs(conn, store, start, end)
            preps = await prep_costs(conn, store, items)
            buttons, hidden = await button_costs(conn, store, today, items, preps), await left_out(conn, store)
            return serial({'available': True, 'store_id': store, 'start': start, 'end': end, 'waiting_invoices': await item_costs.waiting(conn, store, start, end),
                           'preps': [{**p, 'cost': shown(p['cost']), 'batch_cost': shown(p['batch_cost']), 'lines': present_lines(p['lines'])}
                                     for p in sorted(preps.values(), key=lambda p: p['name'].lower()) if str(p['product_id']) not in hidden],
                           'buttons': None if buttons is None else [{**b, 'cost': shown(b['cost']), 'so_far': shown(b['so_far']), 'lines': present_lines(b['lines'])} for b in buttons]})

    return router
