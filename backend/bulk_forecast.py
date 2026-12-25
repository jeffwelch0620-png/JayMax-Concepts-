"""What sales say a Bulk run needs, beside its pars (Jeff 2026-12-24, step 1 of prep amounts from Toast sales).

A file of each item's average use per weekday, worked out from Toast sales outside the app, is loaded for a store.
The Bulk prep sheet then shows each item's need for the days the run covers next to the par it uses today.

Toast's own forecast is one tool in it, not the driver (Jeff 2026-12-24): it knows about weather and local events that
an average of past weeks doesn't. A day where it is marked_gap or more above or below the store's own average uses the
midpoint of the two; any other day uses the store's average alone.

Nothing here changes a par, a count, a request or production. Loaded amounts are append-only prep_inventory.par_proposals
rows (migrations/20261203_agent_issues_par_proposals.sql); until that is applied the sheet reads as before."""
from datetime import date, timedelta
from decimal import Decimal
from typing import Annotated
from uuid import UUID, uuid5

from fastapi import Header, HTTPException, Request
from pydantic import Field, model_validator

import prep_day_tasks as day_tasks
import prep_mapping as mapping
import prep_planning as planning
from native_units import lock_store
from purchase_api import serial
from purchase_parser import fingerprint

MARKED_GAP = Decimal('0.20')  # Jeff's example, both ways
METHOD = 'weekday-average, toast at a marked gap'
OLD_AFTER = timedelta(days=10)
DUST = Decimal('0.000001')
CENT = Decimal('0.01')

Amount = Annotated[Decimal, Field(ge=0, lt=1000000, max_digits=18, decimal_places=9, allow_inf_nan=False)]
Sales = Annotated[Decimal, Field(gt=0, max_digits=12, decimal_places=2, allow_inf_nan=False)]
Average = Annotated[Decimal, Field(ge=0, max_digits=12, decimal_places=2, allow_inf_nan=False)]  # 0: never open that weekday
Week = lambda kind: Annotated[list[kind], Field(min_length=7, max_length=7)]  # Monday first


class ItemIn(mapping.Strict):
    name: str = Field(min_length=1, max_length=200)
    unit: str = Field(min_length=1, max_length=60)  # must be the unit the item's par is in
    daily: Week(Amount)
    fixed: Week(Amount) | None = None               # the part of daily that doesn't move with sales, like a pizza bar
    cover_days: int | None = Field(default=None, ge=1, le=4)  # an item that keeps fewer days than the run covers

    @model_validator(mode='after')
    def parts(self):
        if self.fixed and any(f > d for f, d in zip(self.fixed, self.daily)): raise ValueError('The fixed part is part of the day\'s amount')
        return self


class LoadIn(mapping.Strict):
    sales_through: date
    source: str = Field(min_length=1, max_length=500)
    sales: Week(Average)                            # the store's own average net sales by weekday
    toast: dict[date, Sales] = Field(default_factory=dict, max_length=60)
    closed: list[date] = Field(default_factory=list, max_length=60)
    items: list[ItemIn] = Field(min_length=1, max_length=200)

    @model_validator(mode='after')
    def once(self):
        if len({key(i.name) for i in self.items}) != len(self.items): raise ValueError('List each item once')
        if not any(self.sales): raise ValueError('Give the average sales by weekday')
        return self


def key(name): return ' '.join(name.split()).casefold()


def day_factor(own, outside):
    """How much of the store's own average a day needs, and why."""
    if outside is None: return Decimal(1), 'own'
    if not own: return Decimal(1), 'check'
    if abs(outside - own) < MARKED_GAP * own: return Decimal(1), 'close'
    if outside > 2 * own or 2 * outside < own: return Decimal(1), 'check'
    return (own + outside) / (2 * own), 'toast'


def day_plan(run, sales, toast, closed, typed):
    """Each day the run covers. typed: forecasts a person entered in Planning; they win over Toast's, and 0 is closed."""
    days = []
    for n in range(len(day_tasks.BULK_RUN_DAYS[day_tasks.bulk_day_group(run)])):
        day = run + timedelta(days=n); iso = str(day)
        own, person = Decimal(sales[day.weekday()]), typed.get(iso)
        outside = Decimal(person) if person is not None else Decimal(toast[iso]) if iso in toast else None
        if outside == 0 or (person is None and iso in closed) or (outside is None and not own): factor, status = Decimal(0), 'closed'
        else: factor, status = day_factor(own, outside)
        if status == 'toast' and person is not None: status = 'typed'
        days.append({'date': day, 'own': own, 'forecast': outside, 'factor': factor, 'used': own * factor, 'status': status,
                     'difference': round((outside / own - 1) * 100) if outside and own else None})
    return days


def item_need(daily, fixed, cover_days, days):
    total, opens = Decimal(0), next((n for n, d in enumerate(days) if d['status'] != 'closed'), 0)
    for d in days[opens:opens + (cover_days or len(days))]:  # an item's days start when the store opens
        if d['status'] == 'closed': continue
        n = d['date'].weekday(); still = fixed[n] if fixed else Decimal(0)
        total += still + (daily[n] - still) * d['factor']
    return total


def to_make(need_base, line):
    """(what is short in base units, whole batches for it), after what is on hand and what is already made and not
    received (bulk_not_received.py). None until the item is counted; no batches without a batch size."""
    if not line or line.get('on_hand_base_quantity') is None: return None, None
    size = line.get('batch_base_yield')
    plan = day_tasks.batch_plan(need_base.quantize(DUST), Decimal(line['on_hand_base_quantity']), Decimal(line.get('incoming_base_quantity') or 0), Decimal(size or 1))
    return plan['need'], plan['batches'] if size else None


def unit_issue(line, base_unit, source_unit, factor):
    """The item's par moved to another unit after these amounts were loaded, so the two can't stand side by side."""
    if not line or line.get('factor') is None or (line['base_unit'], line['source_unit'], Decimal(line['factor'])) == (base_unit, source_unit, factor): return None
    return 'Its unit changed since these amounts were loaded. Load them again.'


def old_sales(through, run):
    return f"These amounts use sales through {through:%b} {through.day}. Load newer ones." if run - through > OLD_AFTER else None


async def installed(conn):
    # Also false for a login that wasn't given the table, so the sheet still opens.
    return bool(await conn.fetchval("SELECT coalesce(has_table_privilege(to_regclass('prep_inventory.par_proposals'), 'SELECT'), false)"))


async def section_forecast(conn, store, run, lines):
    """The newest load whose sales end before the run, worked out for the run's days."""
    rows = await conn.fetch('''WITH mine AS (SELECT * FROM prep_inventory.par_proposals WHERE store_id=$1 AND method=$2 AND (basis->>'sales_through')::date < $3)
        SELECT m.product_id, m.daily_pars, m.basis, u.source_unit, u.base_units_per_source_unit AS factor, u.base_unit, n.name
        FROM mine m JOIN prep_inventory.planning_versions b ON b.id=m.base_planning_version_id
        JOIN LATERAL (SELECT x.source_unit, x.base_units_per_source_unit, v.base_unit FROM prep_inventory.unit_profiles x
            JOIN prep_inventory.product_versions v ON v.id=x.product_version_id WHERE x.id=b.unit_profile_id) u ON true
        JOIN LATERAL (SELECT active, track FROM prep_inventory.planning_versions v WHERE v.product_id=m.product_id ORDER BY v.revision DESC LIMIT 1) p ON true
        JOIN LATERAL (SELECT name FROM prep_inventory.product_versions v WHERE v.product_id=m.product_id ORDER BY v.revision DESC LIMIT 1) n ON true
        WHERE m.basis->>'load' = (SELECT basis->>'load' FROM mine ORDER BY proposed_at DESC, id LIMIT 1) AND p.active AND p.track='bulk'
        ORDER BY lower(n.name)''', store, METHOD, run)
    if not rows: return None
    basis = rows[0]['basis']
    typed = {str(r['date']): r['amount'] for r in await conn.fetch(
        'SELECT date, amount FROM public.store_sales_projections WHERE store_id=$1 AND date BETWEEN $2 AND $3', store, run, run + timedelta(days=6))}
    days = day_plan(run, basis['sales'], basis['toast'], basis['closed'], typed)
    by_product = {str(l['product_id']): l for l in lines}
    items = []
    for r in rows:
        line, own = by_product.get(str(r['product_id'])), r['basis']
        need = item_need(r['daily_pars'], [Decimal(f) for f in own['fixed']] if own['fixed'] else None, own['cover_days'], days)
        issue = unit_issue(line, r['base_unit'], r['source_unit'], r['factor'])
        short, make = to_make(mapping.times(need.quantize(DUST), r['factor']), line) if not issue else (None, None)
        items.append({'product_id': r['product_id'], 'name': r['name'], 'need': need.quantize(CENT), 'unit': r['source_unit'],
                      'short': (short / r['factor']).quantize(DUST) if short is not None else None,  # steaks round it up to whole pieces
                      'make': make, 'cover_days': own['cover_days'],
                      'issue': issue})
    through = date.fromisoformat(basis['sales_through'])
    return serial({'sales_through': through, 'source': basis['source'], 'days': days, 'items': items, 'issue': old_sales(through, run)})


async def attach(conn, run, sheet):
    """Adds each store's forecast to its section of the sheet, where amounts were loaded."""
    if await installed(conn):
        for section in sheet['sections']:
            found = await section_forecast(conn, section['store_id'], run, section['lines'])
            if found: section['forecast'] = found
    return sheet


async def load(pool, store, actor, body, request_key):
    digest = fingerprint(serial({'store': store, 'actor': actor, 'body': body.model_dump(mode='json')}))
    async with pool.acquire() as conn, conn.transaction():
        await planning.ready(conn)
        if not await installed(conn): raise HTTPException(503, "Amounts from sales aren't set up on this server yet")
        await lock_store(conn, store)
        prior = await conn.fetchrow("SELECT request_fingerprint, basis FROM prep_inventory.par_proposals WHERE basis->>'load'=$1 LIMIT 1", str(request_key))
        if prior:
            if prior['request_fingerprint'] != digest: raise HTTPException(409, 'Request key belongs to another file')
            # What that load did, not what the Bulk list would match now.
            return {'request_key': str(request_key), **prior['basis']['receipt'], 'replayed': True}
        plans = {}
        for r in await conn.fetch('''SELECT n.name, v.id, v.product_id, u.source_unit FROM prep_inventory.products p
            JOIN LATERAL (SELECT * FROM prep_inventory.planning_versions v WHERE v.product_id=p.id ORDER BY v.revision DESC LIMIT 1) v ON true
            JOIN LATERAL (SELECT name FROM prep_inventory.product_versions n WHERE n.product_id=p.id ORDER BY n.revision DESC LIMIT 1) n ON true
            JOIN prep_inventory.unit_profiles u ON u.id=v.unit_profile_id
            WHERE p.store_id=$1 AND v.active AND v.track='bulk' AND v.schedule='daily' ''', store): plans.setdefault(key(r['name']), []).append(r)
        matched, skipped = [], []
        for item in body.items:
            found = plans.get(key(item.name), []); plan = found[0] if found else None
            if len(found) > 1: skipped.append({'name': item.name, 'why': "matches two items on this store's Bulk list"})
            elif not plan: skipped.append({'name': item.name, 'why': "isn't on this store's Bulk list"})
            elif key(plan['source_unit']) != key(item.unit): skipped.append({'name': item.name, 'why': f"is set up in {plan['source_unit']}, not {item.unit}"})
            else: matched.append((item, plan))
        receipt = {'loaded': sorted((p['name'] for _, p in matched), key=str.casefold), 'skipped': skipped}
        if not matched: raise HTTPException(422, 'Nothing was loaded. ' + '; '.join(f"{s['name']} {s['why']}" for s in skipped))
        whole = body.model_dump(mode='json', exclude={'items'}) | {'load': str(request_key), 'receipt': receipt}
        for item, plan in matched:
            await conn.execute('''INSERT INTO prep_inventory.par_proposals(store_id,product_id,base_planning_version_id,week_of,daily_pars,method,basis,proposed_by,
                request_key,request_fingerprint) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)''', store, plan['product_id'], plan['id'],
                body.sales_through - timedelta(days=body.sales_through.weekday()), item.daily, METHOD,
                whole | item.model_dump(mode='json', include={'fixed', 'cover_days'}), actor, uuid5(request_key, str(plan['product_id'])), digest)
        return {'request_key': str(request_key), **receipt, 'replayed': False}


def install_routes(router, context):
    @router.post('/{store_id}/bulk-forecast')
    async def load_forecast(store_id: str, body: LoadIn, request: Request, idempotency_key: UUID = Header(...)):
        actor, pool = await context(request, store_id, True, require='par')
        return await load(pool, store_id, actor, body, idempotency_key)
