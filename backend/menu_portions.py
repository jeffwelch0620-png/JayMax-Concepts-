"""M6 prep against sales (Jeff 2026-11-13).

Menu portions say which prep items one sold Toast menu item or modifier uses, and how much, in the prep
item's own base unit. Owners and the Operations & Integration Lead set them (positions.py set_portions);
the General Manager and above see them with the rest of Analytics.

The analytics section compares, for each prep item over a date range:
  used    = opening count + made - nested use - wasted - closing count   (counts only when both exist and each was
            taken after that day's last prep and waste, so it stands for the end of its day)
          = made - nested use - wasted                                    (otherwise)
  implied = sum over days of Toast sold quantity x the portion that stood that day
  gap     = used - implied
A positive gap means more left the shelf than sales explain (bigger portions, waste not recorded, staff
meals); a negative gap means sales imply more than was made (smaller portions, prep not recorded, or prep
made before the range). Menu items with no portions show as missing, never as zero use.

Some food reaches the plate with no prep recipe in between (cheese on a pizza, a bun). Those lines name the purchased
item instead (menu_item_portions, Jeff 2026-12-25). They are for what a menu item costs (menu_costs.py) and are never
part of the comparison above: a menu item with only such lines is saved as using no tracked prep. The same table holds
whether somebody said that what is set up is everything on it. Each change says it anew: one that doesn't takes it back.

Read only on food records: portions are a planning reference. Nothing here changes stock, food or
accounting records and nothing is deducted automatically (Inventory stays the only writer).
"""
import json
from datetime import date, datetime, timedelta
from decimal import Decimal
from typing import Literal
from uuid import UUID, uuid4
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Header, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

import analytics
import order_calendar
import prep_observations
import toast_sales
from purchase_api import serial
from purchase_parser import fingerprint

TABLE = 'prep_inventory.menu_portions'
ITEMS = 'prep_inventory.menu_item_portions'     # purchased items used as they come
MENU_DAYS = 90            # the portions screen lists what sold in the last 90 days
MAX_LINES = 20
ROW_LIMIT = 50            # prep items shown in the analytics section
NO_PREP = None            # the line key of the "uses no tracked prep" marker
BULK_ZONE = order_calendar.DEFAULT_ZONE  # Bulk sign-offs fall on the stores' Eastern day


class Line(BaseModel):
    model_config = ConfigDict(extra='forbid')
    product_id: UUID
    base_quantity: Decimal = Field(gt=0, lt=1000000)

    @field_validator('base_quantity')
    @classmethod
    def places(cls, value):
        if not value.is_finite() or -value.normalize().as_tuple().exponent > 6:
            raise ValueError('Use at most six decimal places')
        return value


class ItemLine(BaseModel):
    """A purchased item used with no prep recipe in between, in the item's own unit."""
    model_config = ConfigDict(extra='forbid')
    item_code: str = Field(min_length=1, max_length=200)
    base_quantity: Decimal = Field(gt=0, lt=1000000)

    @field_validator('base_quantity')
    @classmethod
    def places(cls, value):
        # An ounce is 0.0625 lb and a fluid ounce 0.0078125 gal, so these keep more places than a prep line.
        if not value.is_finite() or -value.normalize().as_tuple().exponent > 12:
            raise ValueError('Use at most twelve decimal places')
        return value


class PortionChange(BaseModel):
    """The whole set of prep items and purchased items one sold item or modifier uses, from a date onward (None: from the start)."""
    model_config = ConfigDict(extra='forbid')
    sold_kind: Literal['item', 'modifier']
    sold_guid: UUID
    sold_name: str = Field(min_length=1, max_length=200)
    effective_from: date | None = None
    no_prep: bool = False
    lines: list[Line] = Field(default_factory=list, max_length=MAX_LINES)
    items: list[ItemLine] | None = Field(default=None, max_length=MAX_LINES)   # None: from an app that doesn't know them; they stay as they are
    everything: bool = False        # nothing that goes on it is left out, so its cost is the whole cost
    seen: datetime | None = None    # when the button was last changed, as the page showed it; None: never. Left out: an app that doesn't say
    reason: str = Field(default='', max_length=500)

    @field_validator('sold_name', 'reason')
    @classmethod
    def clean(cls, value):
        value = value.strip()
        if any(ord(c) < 32 for c in value): raise ValueError('Use plain text')
        return value

    @model_validator(mode='after')
    def shape(self):
        if not self.sold_name: raise ValueError('Name the menu item')
        if self.no_prep and self.lines: raise ValueError('An item that uses no tracked prep has no portions')
        if len({line.product_id for line in self.lines}) != len(self.lines): raise ValueError('List each prep item once')
        if len({line.item_code for line in self.items or ()}) != len(self.items or ()): raise ValueError('List each purchased item once')
        if self.everything and not (self.lines or self.items): raise ValueError('Add what goes on it before saying that is everything')
        return self


def lines_on(rows, day):
    """The lines that stand on a business date: for each prep item (and the no-prep marker), the most recently
    recorded row whose effective_from is on or before the date. Returns ({product_id: quantity > 0}, no_prep)."""
    best = {}
    for r in rows:
        if r['effective_from'] is not None and day is not None and r['effective_from'] > day: continue
        key = r['product_id']
        if key not in best or r['recorded_at'] > best[key]['recorded_at']: best[key] = r
    marker = best.pop(NO_PREP, None)
    return ({k: Decimal(r['base_quantity']) for k, r in best.items() if r['base_quantity'] > 0},
            bool(marker and marker['base_quantity'] > 0))


def items_on(rows, day):
    """The purchased items that stand on a business date, by the same rule: {item_code: quantity > 0}."""
    return lines_on([{**r, 'product_id': r['item_code']} for r in rows], day)[0]


def stands(row, day): return row['effective_from'] is None or day is None or row['effective_from'] <= day


def everything_on(prep, straight, day):
    """Whether what stands on a business date was said to be everything on it, in the same change that last touched it.
    Every change writes a prep row (or the no-prep marker), so one from an app that doesn't know the mark undoes it."""
    said = [r for r in straight if r['item_code'] is None and stands(r, day)]
    last = [r for r in prep if stands(r, day)]
    if not said or not last: return False
    newest = max(said, key=lambda r: r['recorded_at'])
    return newest['base_quantity'] > 0 and newest['request_key'] == max(last, key=lambda r: r['recorded_at'])['request_key']


def next_change(prep, straight, day):
    """The first later date on which something else stands on it than on this one, or None."""
    now = lines_on(prep, day), items_on(straight, day)
    later = sorted({r['effective_from'] for r in (*prep, *straight) if r['effective_from'] is not None and r['effective_from'] > day})
    return next((d for d in later if (lines_on(prep, d), items_on(straight, d)) != now), None)


def with_portions(grouped, start, end):
    """Prep items that some sold item uses on at least one day of the range. A line only changes on a row's
    effective_from, so the start of the range and each such date inside it cover every day. A portion that
    starts after the range, or was cleared before it, does not count: those items show as missing portions."""
    used = set()
    for rows in grouped.values():
        days = {start} | {r['effective_from'] for r in rows if r['effective_from'] is not None and start < r['effective_from'] <= end}
        for day in days: used |= set(lines_on(rows, day)[0])
    return used


async def installed(conn):
    return await conn.fetchval('SELECT to_regclass($1) IS NOT NULL', TABLE)


async def items_installed(conn):
    return await conn.fetchval('SELECT to_regclass($1) IS NOT NULL', ITEMS)


async def purchased(conn, store):
    """The store's purchased items whose unit is set, so an amount of one means something."""
    return [dict(r) for r in await conn.fetch('''SELECT b.item_code, i.name, b.base_unit FROM purchasing.item_bases b
        JOIN public.items i ON i.code=b.item_code JOIN public.store_items si ON si.store_id=b.store_id AND si.item_code=b.item_code
        WHERE b.store_id=$1 AND i.item_type='raw' AND i.active AND si.active ORDER BY lower(i.name), i.code''', store)]


async def item_rows(conn, store, kind=None, guid=None):
    if not await items_installed(conn): return []
    return await conn.fetch(f'''SELECT * FROM {ITEMS} WHERE store_id=$1 AND ($2::text IS NULL OR sold_kind=$2)
        AND ($3::uuid IS NULL OR sold_guid=$3) ORDER BY recorded_at, id''', store, kind, guid)


async def products(conn, store):
    """The store's prep items with their current name and the track of their latest plan (none if not planned)."""
    plans = (f'LEFT JOIN {analytics.PLANS} pl ON pl.product_id=p.id' if await analytics._has(conn, 'prep_inventory.planning_versions')
             else 'LEFT JOIN (SELECT NULL::uuid AS product_id, NULL::text AS track) pl ON false')
    return [dict(r) for r in await conn.fetch(f'''SELECT p.id AS product_id, coalesce(n.name, p.identity_key) AS name, p.base_unit, pl.track
        FROM prep_inventory.products p LEFT JOIN {analytics.NAMES} n ON n.product_id=p.id {plans}
        WHERE p.store_id=$1 ORDER BY lower(coalesce(n.name, p.identity_key))''', store)]


async def portion_rows(conn, store, kind=None, guid=None):
    return await conn.fetch(f'''SELECT * FROM {TABLE} WHERE store_id=$1 AND ($2::text IS NULL OR sold_kind=$2)
        AND ($3::uuid IS NULL OR sold_guid=$3) ORDER BY recorded_at, id''', store, kind, guid)


async def modifiers_with_portions(conn, store):
    """Add-ons that have ever had portions here: the only add-ons a comparison with sales needs."""
    if not await installed(conn): return []
    return [r['sold_guid'] for r in await conn.fetch(f"SELECT DISTINCT sold_guid FROM {TABLE} WHERE store_id=$1 AND sold_kind='modifier'", store)]


async def menu(conn, store, today, source=None):
    """What sold in the last 90 days (plus anything that already has portions) with the portions that stand today."""
    toast = analytics.TOAST_STORE.get(store)
    source = source or toast_sales.Local(conn)
    problem = toast_sales.NOT_HERE if toast is None else await source.problem()
    if problem: return {'available': False, 'reason': problem}
    if not await installed(conn): return {'available': False, 'reason': 'migration'}
    sold = {(r['kind'], r['guid']): dict(r) for r in await source.sold(toast, today - timedelta(days=MENU_DAYS), today)}
    grouped = {}
    for r in await portion_rows(conn, store):
        grouped.setdefault((r['sold_kind'], r['sold_guid']), []).append(r)
    straight = {}
    for r in await item_rows(conn, store):
        straight.setdefault((r['sold_kind'], r['sold_guid']), []).append(r)
    out = []
    for key in set(sold) | set(grouped):
        s = sold.get(key) or {'kind': key[0], 'guid': key[1], 'name': grouped[key][-1]['sold_name'], 'quantity': Decimal(0), 'amount': Decimal(0)}
        lines, no_prep = lines_on(grouped.get(key, []), today)
        rows = grouped.get(key, [])
        items = items_on(straight.get(key, []), today)
        out.append({**s, 'no_prep': no_prep, 'lines': [{'product_id': k, 'base_quantity': v} for k, v in lines.items()],
                    'items': [{'item_code': k, 'base_quantity': v} for k, v in items.items()],
                    'everything': bool(lines or items) and everything_on(rows, straight.get(key, []), today),
                    'next_change': next_change(rows, straight.get(key, []), today),
                    'status': 'mapped' if lines or items else 'no_prep' if no_prep else 'missing',
                    'changes': len({r['request_key'] for r in rows}), 'last_changed_at': rows[-1]['recorded_at'] if rows else None})
    out.sort(key=lambda r: (r['kind'] != 'item', -(r['amount'] or 0), -(r['quantity'] or 0), r['name']))
    return {'available': True, 'days': MENU_DAYS, 'products': await products(conn, store),
            'purchased': await purchased(conn, store) if await items_installed(conn) else None, 'sold': out}


async def save(pool, store, actor, body, key):
    toast = analytics.TOAST_STORE.get(store)
    fetched = await toast_sales.for_change(toast, body.sold_kind, body.sold_guid)
    # A change with no word on purchased items keeps the fingerprint it had before there were any, so a retry still matches.
    digest = fingerprint(serial({'store': store, 'actor': actor, 'change': body.model_dump(mode='json', exclude=({'items'} if body.items is None else set()) | (set() if body.everything else {'everything'})
        | (set() if 'seen' in body.model_fields_set else {'seen'}))})).hex()
    async with pool.acquire() as conn, conn.transaction():
        if not await installed(conn): raise HTTPException(503, 'Menu portions are awaiting their migration')
        if (body.items or body.everything) and not await items_installed(conn): raise HTTPException(503, 'Items used straight from the case are awaiting their migration')
        source = fetched or toast_sales.Local(conn)
        if toast is None or await source.problem(): raise HTTPException(503, 'Toast sales are not available to this server')
        # The key first, whatever button it is for: one key used for two buttons at once is one change and one refusal.
        await conn.execute("SELECT pg_advisory_xact_lock(hashtextextended('menu-portions-key:'||$1,0))", str(key))
        await conn.execute("SELECT pg_advisory_xact_lock(hashtextextended('menu-portions:'||$1||':'||$2,0))", store, str(body.sold_guid))
        prior = await conn.fetch(f'SELECT * FROM {TABLE} WHERE request_key=$1', key)
        if prior:
            if any(r['store_id'] != store or r['recorded_by'] != actor or r['request_fingerprint'] != digest for r in prior):
                raise HTTPException(409, 'Request key belongs to another portion change')
            more = await conn.fetchval(f'SELECT count(*) FROM {ITEMS} WHERE request_key=$1', key) if await items_installed(conn) else 0
            return serial({'saved': len(prior) + more, 'replayed': True})
        if not await source.was_sold(toast, body.sold_kind, body.sold_guid):
            raise HTTPException(422, 'That menu item has no Toast sales at this store')
        wanted = {line.product_id: line.base_quantity for line in body.lines}
        units = {r['id']: r['base_unit'] for r in await conn.fetch(
            'SELECT id, base_unit FROM prep_inventory.products WHERE store_id=$1 AND id=ANY($2::uuid[])', store, list(wanted))}
        if set(units) != set(wanted): raise HTTPException(422, "Choose this store's prep items")
        history = await portion_rows(conn, store, body.sold_kind, body.sold_guid)
        if 'seen' in body.model_fields_set and body.seen != (history[-1]['recorded_at'] if history else None):
            raise HTTPException(409, 'Somebody changed this menu item while it was open here. Close it, open it again and check what is on it')
        straight = await item_rows(conn, store, body.sold_kind, body.sold_guid)
        uses = {line.item_code: line.base_quantity for line in body.items or ()}
        bases = {r['item_code']: r['base_unit'] for r in await purchased(conn, store)} if uses else {}
        if set(uses) - set(bases): raise HTTPException(422, "Choose this store's purchased items, with their unit set up")
        # What stands once this is saved. An older app sends no items, so those saved before stay.
        stays = set(items_on(straight, body.effective_from)) if body.items is None else set(uses)
        no_prep = body.no_prep or (not wanted and bool(stays))
        # Lines used before but left out now are set to zero from the same date; the marker is written once used.
        earlier = {r['product_id']: r['base_unit'] for r in history if r['product_id'] is not None}
        rows = [(p, units[p], q) for p, q in wanted.items()]
        rows += [(p, earlier[p], Decimal(0)) for p in sorted(set(earlier) - set(wanted))]
        if no_prep or any(r['product_id'] is None for r in history):
            rows.append((None, None, Decimal(1 if no_prep else 0)))
        if not rows: raise HTTPException(422, 'Add a prep item or mark the item as using no tracked prep')
        used = {r['item_code']: r['base_unit'] for r in straight if r['item_code'] is not None} if body.items is not None else {}
        item_lines = [(c, bases[c], q) for c, q in uses.items()] + [(c, used[c], Decimal(0)) for c in sorted(set(used) - set(uses))]
        if body.everything or any(r['item_code'] is None for r in straight): item_lines.append((None, None, Decimal(1 if body.everything else 0)))
        for product, unit, quantity in rows:
            await conn.execute(f'''INSERT INTO {TABLE}(id,store_id,sold_kind,sold_guid,sold_name,product_id,base_unit,base_quantity,
                effective_from,reason,recorded_by,request_key,request_fingerprint) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)''',
                uuid4(), store, body.sold_kind, body.sold_guid, body.sold_name, product, unit, quantity, body.effective_from,
                body.reason, actor, key, digest)
        for code, unit, quantity in item_lines:
            await conn.execute(f'''INSERT INTO {ITEMS}(id,store_id,sold_kind,sold_guid,sold_name,item_code,base_unit,base_quantity,
                effective_from,reason,recorded_by,request_key,request_fingerprint) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)''',
                uuid4(), store, body.sold_kind, body.sold_guid, body.sold_name, code, unit, quantity, body.effective_from,
                body.reason, actor, key, digest)
        return serial({'saved': len(rows) + len(item_lines), 'replayed': False})


async def history(conn, store, kind, guid):
    if not await installed(conn): return {'available': False}
    names = {r['product_id']: r['name'] for r in await products(conn, store)}
    changes = [{**dict(r), 'product_name': names.get(r['product_id'])} for r in await portion_rows(conn, store, kind, guid)]
    straight = await item_rows(conn, store, kind, guid)
    called = {r['code']: r['name'] for r in await conn.fetch('SELECT code, name FROM public.items WHERE code=ANY($1::text[])', [r['item_code'] for r in straight if r['item_code'] is not None])} if straight else {}
    changes += [{**dict(r), 'item_name': called.get(r['item_code']), 'everything': r['item_code'] is None} for r in straight]
    return {'available': True, 'changes': sorted(changes, key=lambda r: r['recorded_at'], reverse=True)}


# ---- Analytics section ----------------------------------------------------------------------------

async def prep_against_sales(conn, store, start, end, track, source=None):
    toast = analytics.TOAST_STORE.get(store)
    if toast is None or not await installed(conn): return {'available': False}
    source = source or toast_sales.Local(conn)
    problem = await source.problem()
    if problem: return analytics.no_sales(problem)
    if not await analytics._has(conn, 'prep_inventory.batch_events', 'prep_inventory.batch_movements',
                                'prep_inventory.observations', 'prep_inventory.waste_movements', 'prep_inventory.count_observations'):
        return {'available': False}
    catalog = {r['product_id']: r for r in await products(conn, store)}
    # This kitchen's copies of the items it makes for another store are that store's, on its report only.
    copies = await prep_observations.made_for_others(conn, store)
    keep = lambda p: p in catalog and str(p) not in copies and (track is None or catalog[p]['track'] == track)

    # The portions that stood each day, and what sold.
    grouped = {}
    for r in await portion_rows(conn, store):
        grouped.setdefault((r['sold_kind'], r['sold_guid']), []).append(r)
    sold = await source.sold_by_day(toast, start, end, [guid for kind, guid in grouped if kind == 'modifier'])
    open_items = await source.open_items(toast, start, end)
    implied, missing, sources = {}, {}, {}
    coverage = {'mapped': Decimal(0), 'no_prep': Decimal(0), 'missing': Decimal(0), 'open_items': analytics._num(open_items)}
    modifiers_mapped = set()
    for r in sold:
        key = (r['kind'], r['guid'])
        lines, no_prep = lines_on(grouped.get(key, []), r['business_date'])
        qty = analytics._num(r['quantity'])
        if r['kind'] == 'item':
            coverage['mapped' if lines else 'no_prep' if no_prep else 'missing'] += analytics._num(r['amount'])
            if not lines and not no_prep:
                m = missing.setdefault(r['guid'], {'kind': 'item', 'guid': r['guid'], 'name': r['name'], 'quantity': Decimal(0), 'amount': Decimal(0)})
                m['quantity'] += qty; m['amount'] += analytics._num(r['amount'])
        elif lines:
            modifiers_mapped.add(r['guid'])
        for product, per in lines.items():
            implied[product] = implied.get(product, Decimal(0)) + qty * per
            s = sources.setdefault(product, {})
            s[key] = s.get(key, {'name': r['name'], 'quantity': Decimal(0), 'use': Decimal(0)})
            s[key]['quantity'] += qty; s[key]['use'] += qty * per

    # Made, used inside other prep, wasted: current revisions only, by business date. Opening stock recorded
    # when a store starts counting prep (prep_openings.py, source_kind 'opening') is stock on hand, not prep
    # made, so only production events count (as prep_inventory.period_movements does).
    production = ("AND e.source_kind='production'" if await conn.fetchval('''SELECT EXISTS(SELECT 1 FROM information_schema.columns
        WHERE table_schema='prep_inventory' AND table_name='batch_events' AND column_name='source_kind')''') else '')
    moves = await conn.fetch(f'''SELECT m.product_id, m.kind, sum(m.quantity) AS quantity
        FROM prep_inventory.batch_events e JOIN prep_inventory.batch_movements m ON m.event_id=e.id
        WHERE e.store_id=$1 AND e.business_date BETWEEN $2 AND $3 AND e.kind<>'void' {production} AND m.side='apply' AND m.kind IN ('output','prepared_input')
          AND NOT EXISTS (SELECT 1 FROM prep_inventory.batch_events n WHERE n.predecessor_id=e.id)
        GROUP BY m.product_id, m.kind''', store, start, end)
    wasted = await conn.fetch('''SELECT o.product_id, -sum(m.quantity) AS quantity
        FROM prep_inventory.observations o JOIN prep_inventory.waste_movements m ON m.event_id=o.id
        WHERE o.store_id=$1 AND o.purpose='waste' AND o.kind<>'void' AND o.product_id IS NOT NULL AND o.business_date BETWEEN $2 AND $3
          AND m.side='apply' AND NOT EXISTS (SELECT 1 FROM prep_inventory.observations x WHERE x.predecessor_id=o.id)
        GROUP BY o.product_id''', store, start, end)
    # Bulk made at another store (bulk_supply.py) is its owner's from the sign-off and never the kitchen's (Jeff
    # 2026-12-24), so nothing here takes it off the kitchen that made it. For the owner it is stock once it gets here:
    # what it accepted, and what it later received from "Made, not received" (bulk_not_received.py). Until that is set
    # up, Bulk held at the kitchen counts from the sign-off (it is in the owner's "Held at" count zone). Sent but never
    # accepted is a transfer loss, listed under Transfers, and is no store's use. Dates are the Eastern day.
    # Lines at zero move nothing, so they are left out (and never set aside a count).
    placed = await analytics._has(conn, 'prep_inventory.bulk_held_moves')
    held = '''SELECT l.product_id, h.performed_at AS at, h.base_quantity AS received
            FROM prep_inventory.bulk_held_moves h JOIN prep_inventory.bulk_request_lines l ON l.request_id=h.request_id AND l.ordinal=h.ordinal
            WHERE h.store_id=$1 AND h.action='received' AND NOT EXISTS (SELECT 1 FROM prep_inventory.bulk_held_moves b WHERE b.takes_back=h.id)''' if placed else '''SELECT l.product_id, fe.created_at AS at, f.held_base_quantity AS received
            FROM prep_inventory.bulk_requests r JOIN prep_inventory.bulk_request_lines l ON l.request_id=r.id
            JOIN prep_inventory.bulk_event_lines f ON f.request_id=l.request_id AND f.ordinal=l.ordinal
            JOIN prep_inventory.bulk_events fe ON fe.id=f.event_id AND fe.action='fulfill'
            WHERE r.store_id=$1 AND f.held_base_quantity>0'''
    bulk = [] if not await analytics._has(conn, 'prep_inventory.bulk_requests', 'prep_inventory.bulk_event_lines') else await conn.fetch(f'''SELECT product_id, day, sum(received) AS received, max(at) AS at
        FROM (SELECT product_id, at, received, (at AT TIME ZONE $4)::date AS day FROM ({held}
            UNION ALL
            SELECT l.product_id, {'coalesce(ae.arrived_at, ae.created_at)' if placed else 'ae.created_at'}, a.base_quantity
            FROM prep_inventory.bulk_requests r JOIN prep_inventory.bulk_request_lines l ON l.request_id=r.id
            JOIN prep_inventory.bulk_event_lines a ON a.request_id=l.request_id AND a.ordinal=l.ordinal
            JOIN prep_inventory.bulk_events ae ON ae.id=a.event_id AND ae.action='accept'
            WHERE r.store_id=$1 AND a.base_quantity > 0) x) b
        WHERE day BETWEEN $2::date - 1 AND $3 GROUP BY product_id, day''', store, start, end, BULK_ZONE)
    # Counts: the day before the range (opening) and the last day of it (closing), latest count that day.
    counts = await conn.fetch('''SELECT DISTINCT ON (c.product_id, o.business_date) c.product_id, o.business_date, o.performed_at, c.base_quantity
        FROM prep_inventory.observations o JOIN prep_inventory.count_observations c ON c.event_id=o.id
        WHERE o.store_id=$1 AND o.purpose='count' AND o.kind<>'void' AND o.business_date IN ($2::date - 1, $3::date)
          AND NOT EXISTS (SELECT 1 FROM prep_inventory.observations x WHERE x.predecessor_id=o.id)
        ORDER BY c.product_id, o.business_date, o.performed_at DESC''', store, start, end)
    # A count stands for the end of its day only if nothing was made, used in prep or wasted after it that day;
    # otherwise the counted interval and the business days don't line up and the counts are left out.
    last = await conn.fetch(f'''SELECT product_id, business_date, max(performed_at) AS performed_at FROM (
            SELECT m.product_id, e.business_date, e.performed_at FROM prep_inventory.batch_events e JOIN prep_inventory.batch_movements m ON m.event_id=e.id
            WHERE e.store_id=$1 AND e.business_date IN ($2::date - 1, $3::date) AND e.kind<>'void' {production} AND m.side='apply'
              AND m.kind IN ('output','prepared_input') AND NOT EXISTS (SELECT 1 FROM prep_inventory.batch_events n WHERE n.predecessor_id=e.id)
            UNION ALL
            SELECT o.product_id, o.business_date, o.performed_at FROM prep_inventory.observations o
            WHERE o.store_id=$1 AND o.purpose='waste' AND o.kind<>'void' AND o.product_id IS NOT NULL AND o.business_date IN ($2::date - 1, $3::date)
              AND NOT EXISTS (SELECT 1 FROM prep_inventory.observations x WHERE x.predecessor_id=o.id)) a
        GROUP BY product_id, business_date''', store, start, end)
    activity = {(r['product_id'], r['business_date']): r['performed_at'] for r in last}
    for r in bulk:
        key = (r['product_id'], r['day'])
        if key[1] in (start - timedelta(days=1), end) and (key not in activity or r['at'] > activity[key]): activity[key] = r['at']
    counts = [r for r in counts if not (activity.get((r['product_id'], r['business_date'])) and activity[(r['product_id'], r['business_date'])] > r['performed_at'])]
    made, nested, waste = {}, {}, {}
    for r in moves:
        (made if r['kind'] == 'output' else nested)[r['product_id']] = abs(analytics._num(r['quantity']))
    for r in wasted: waste[r['product_id']] = analytics._num(r['quantity'])
    received = {}
    for r in bulk:
        if r['day'] >= start: received[r['product_id']] = received.get(r['product_id'], Decimal(0)) + analytics._num(r['received'])
    opening = {r['product_id']: analytics._num(r['base_quantity']) for r in counts if r['business_date'] < start}
    closing = {r['product_id']: analytics._num(r['base_quantity']) for r in counts if r['business_date'] == end}
    mapped_products = with_portions(grouped, start, end)

    out = []
    # Items counted on both ends are listed even with nothing made or wasted: their use comes from the counts.
    candidates = set(made) | set(nested) | set(waste) | set(received) | set(implied) | mapped_products | (set(opening) & set(closing))
    for p in sorted(p for p in candidates if keep(p)):
        counted = p in opening and p in closing
        used = made.get(p, Decimal(0)) + received.get(p, Decimal(0)) - nested.get(p, Decimal(0)) - waste.get(p, Decimal(0))
        if counted: used += opening[p] - closing[p]
        has_portions = p in mapped_products
        use = implied.get(p, Decimal(0)) if has_portions else None
        gap = used - use if use is not None else None
        top = sorted(sources.get(p, {}).values(), key=lambda s: -s['use'])[:5]
        out.append({'product_id': p, 'name': catalog[p]['name'], 'unit': catalog[p]['base_unit'], 'track': catalog[p]['track'],
                    'made': made.get(p, Decimal(0)), 'bulk_received': received.get(p, Decimal(0)), 'nested_use': nested.get(p, Decimal(0)), 'wasted': waste.get(p, Decimal(0)),
                    'opening': opening.get(p) if counted else None, 'closing': closing.get(p) if counted else None, 'counts_used': counted,
                    'used': used, 'implied': use, 'gap': gap, 'has_portions': has_portions,
                    'gap_percent': round(gap / use * 100) if gap is not None and use else None, 'from_sales': top})
    out.sort(key=lambda r: (not r['has_portions'], -abs(r['gap_percent'] or 0), r['name']))
    total = coverage['mapped'] + coverage['no_prep'] + coverage['missing'] + coverage['open_items']
    days = await source.statuses(toast, start, end)
    return {'available': True, 'items': out[:ROW_LIMIT], 'item_count': len(out),
            'coverage': {**coverage, 'total': total,
                         'covered_percent': round((coverage['mapped'] + coverage['no_prep']) / total * 100) if total else None},
            'missing_items': sorted(missing.values(), key=lambda m: -m['amount'])[:analytics.LIST_LIMIT], 'missing_count': len(missing),
            'modifiers_with_portions': len(modifiers_mapped),
            'sales_days': len(days), 'sales_days_complete': sum(d['status'] == 'complete' for d in days), 'range_days': (end - start).days + 1}


# ---- Routes -----------------------------------------------------------------------------------------

def create_router(pool_factory, store_check, manager_authorize, clock=lambda: datetime.now().astimezone()):
    router = APIRouter()

    def today():
        return clock().astimezone(ZoneInfo(order_calendar.DEFAULT_ZONE)).date()

    def can_edit(request, store):
        try:
            manager_authorize(request, store, True, require='set_portions'); return True
        except HTTPException as e:
            if e.status_code != 403: raise
            return False

    @router.get('/api/pg/menu-portions/{store}')
    async def read(store: str, request: Request):
        if not analytics.enabled(): raise HTTPException(503, 'Analytics is not switched on')
        store_check(store); manager_authorize(request, store, False, require='see_analytics')
        day = today()
        source = await toast_sales.for_menu(analytics.TOAST_STORE.get(store), day - timedelta(days=MENU_DAYS), day)
        async with pool_factory().acquire() as conn, conn.transaction(isolation='repeatable_read', readonly=True):
            return serial({**await menu(conn, store, day, source), 'can_edit': can_edit(request, store), 'store_id': store})

    @router.get('/api/pg/menu-portions/{store}/history')
    async def read_history(store: str, request: Request, kind: Literal['item', 'modifier'], guid: UUID):
        if not analytics.enabled(): raise HTTPException(503, 'Analytics is not switched on')
        store_check(store); manager_authorize(request, store, False, require='see_analytics')
        async with pool_factory().acquire() as conn, conn.transaction(isolation='repeatable_read', readonly=True):
            return serial(await history(conn, store, kind, guid))

    @router.post('/api/pg/menu-portions/{store}')
    async def change(store: str, body: PortionChange, request: Request, idempotency_key: UUID = Header(...)):
        if not analytics.enabled(): raise HTTPException(503, 'Analytics is not switched on')
        store_check(store)
        actor = manager_authorize(request, store, True, require='set_portions')
        return await save(pool_factory(), store, actor, body, idempotency_key)

    return router
