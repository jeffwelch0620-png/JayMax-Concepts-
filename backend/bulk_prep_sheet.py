"""Tablet Bulk Prep Sheet (Jeff 2026-12-21): one page for the Bulk kitchen on a Tuesday or Friday run.
Every Bulk item it makes, for itself and for the stores it makes for (Bert's at Rudd's), each line tagged
with its store: this run's par (Tuesday: weekday par, Friday: weekend par, or the store's daily pars),
on hand from that store's latest Bulk count the night before, what is already made for it and not received
(bulk_not_received.py), need = max(0, par - on hand - made, not received),
and whole batches of the maker's recipe. Read only: what was made is saved through the existing flows,
production batches for the maker's own Bulk and the Bulk supply sign-off for another store's request
(bulk_supply.py), so Bert's stock made at Rudd's stays Bert's. The sign-off preview here only turns the
amounts entered in each item's par unit into that sign-off's exact base amounts. No stock writes.
A prep tablet's name and PIN reads the same sheet and enters what was made for a manager to save
(bulk_sheet_entries.py, Jeff 2026-12-22)."""
from datetime import date
from decimal import ROUND_HALF_UP, Decimal, localcontext
from typing import Literal
from uuid import UUID

from fastapi import HTTPException, Request
from pydantic import Field, field_validator, model_validator
import bulk_forecast as forecast
import bulk_not_received as not_received
import bulk_sheet_entries as entries
import bulk_supply as bulk
import prep_count_checks as count_checks
import prep_day_tasks as day_tasks
import prep_mapping as mapping
import prep_observations as observations
import prep_planning as planning
from purchase_api import serial

# What a store already has beside its count. For a store whose Bulk is made here that is what was made for it and not
# received yet, the amount its Bulk request takes off (Jeff 2026-12-24); this kitchen's own items have none. Until
# migrations/20261224_made_not_received.sql is applied nothing is recorded, and need is par minus on hand.
INCOMING_RULE, NOT_RECEIVED_RULE = 'none_recorded', 'made_not_received'
STEP = Decimal('0.000000000001')


def exact12(value):
    """The value if it fits the sign-off's 12 decimal places exactly, else None."""
    with localcontext() as ctx:
        ctx.prec = 100
        fitted = value.quantize(STEP)
        return fitted if fitted == value else None


def line_math(target_base, on_hand_base, batch_base, factor, requested_base=None, incoming=Decimal(0)):
    """need = max(0, T - H - I) in base units, then whole batches of the recipe yield r: ceil(need / r).
    A request from another store is already par minus its count and what it has made and not received (incoming,
    shown beside it), so its need is the request."""
    if requested_base is None:
        plan = day_tasks.batch_plan(target_base, on_hand_base, incoming, batch_base)
    else:
        plan = day_tasks.batch_plan(Decimal(0), Decimal(0), Decimal(0), batch_base, requested_base)
    src = lambda v: day_tasks.exact_source_quantity(v, factor) if v is not None else None
    return {'incoming_base_quantity': incoming, 'need_base_quantity': plan['need'], 'need_quantity': src(plan['need']),
            'batch_base_yield': batch_base, 'batch_yield': src(batch_base), 'batches': plan['batches'],
            'plan_base_quantity': plan['planned_base'], 'plan_quantity': src(plan['planned_base'])}


def in_batches(base, batch_base):
    """A base amount as batches of the maker's recipe (or as containers), to two places, for showing on the sheet (Jeff
    2026-12-21: Bulk is made by the batch, so par, on hand, on the way and need read in batches too).
    Display only: need and batches are still worked out exactly in base units above."""
    if base is None or not batch_base: return None
    with localcontext() as ctx:
        ctx.prec = 100
        return (Decimal(base) / Decimal(batch_base)).quantize(Decimal('0.01'), rounding=ROUND_HALF_UP)


def batch_columns(line):
    b = line.get('batch_base_yield')
    line.update(par_batches=in_batches(line.get('par_base_quantity'), b), on_hand_batches=in_batches(line.get('on_hand_base_quantity'), b),
                incoming_batches=in_batches(line.get('incoming_base_quantity'), b), need_batches=in_batches(line.get('need_base_quantity'), b))
    return line


# Backup containers, in the order the count sheet uses them (Jeff 2026-12-21: "counts need to be in containers
# not measurements"). On hand also shows in the first of these the item has a unit for.
CONTAINERS = ('bucket', 'bag', 'bin', '8-qt cambro', 'cambro')


def container_for(setup, product_id):
    version = next((p['id'] for p in setup['products'] if str(p['product_id']) == str(product_id)), None)
    units = {u['source_unit'].casefold(): u for u in setup['unitProfiles'] if str(u['product_version_id']) == str(version)}
    unit = next((units[c] for c in CONTAINERS if c in units), None)
    return (unit['source_unit'], Decimal(str(unit['base_units_per_source_unit']))) if unit else (None, None)


def container_columns(line, setup):
    unit, per = container_for(setup, line['product_id'])
    line.update(container_unit=unit, on_hand_containers=in_batches(line.get('on_hand_base_quantity'), per))
    return line


def blank_math():
    return dict.fromkeys(('incoming_base_quantity', 'need_base_quantity', 'need_quantity', 'batch_base_yield', 'batch_yield',
                          'batches', 'plan_base_quantity', 'plan_quantity'))


def to_par(plans):
    """Active to-par Bulk plans; items made on a fixed schedule stay on the dated Bulk list."""
    return [p for p in plans if p['active'] and p['track'] == 'bulk' and p['schedule'] == 'daily'], \
        [p for p in plans if p['active'] and p['track'] == 'bulk' and p['schedule'] != 'daily']


async def made_for_keys(conn, maker):
    """Identity keys of the items other stores have on Bulk plans with this kitchen. The kitchen keeps its own
    copy of each so it can make it for them (bulk_supply.maker_products); those copies belong on that store's
    section, not on the kitchen's own list (Jeff 2026-12-21: Rudd's and Bert's menus differ), also after that store
    retires the item (Jeff 2026-12-24: another store's stock is never on this kitchen's list)."""
    requesters = sorted(s for s, m in bulk.MAKERS.items() if m == maker)
    if not requesters: return set()
    return {r['identity_key'] for r in await conn.fetch('''SELECT p.identity_key FROM prep_inventory.products p
        JOIN LATERAL (SELECT * FROM prep_inventory.planning_versions v WHERE v.product_id=p.id ORDER BY v.revision DESC LIMIT 1) v ON true
        WHERE p.store_id = ANY($1::text[]) AND v.track='bulk' ''', requesters)}


def not_counted_issue(item):
    return f"Check before prep: last night's closer {item['text']}." if item['reason'] != 'not_carried' else \
        "Check before prep: last night's closer marked this as not carried here."


async def own_section(conn, store, day, setup):
    products = {p['product_id']: p for p in setup['products']}
    keys = {str(r['id']): r['identity_key'] for r in await conn.fetch('SELECT id, identity_key FROM prep_inventory.products WHERE store_id=$1', store)}
    for_others = await made_for_keys(conn, store)
    profiles = {p['id']: p for p in setup['unitProfiles']}
    recipes = {r['id']: r for r in setup['recipes']}
    plans, fixed = to_par(setup['plans'])
    available = await day_tasks.counts(conn, store, day, 'bulk')
    count = dict(available[0]) if available else None
    counted, skipped = {}, observations.not_counted(count) if count else {}
    if count:
        counted = {str(l['product_id']): l['base_quantity'] for l in await conn.fetch(
            'SELECT product_id, base_quantity FROM prep_inventory.count_observations WHERE event_id=$1', count['id'])}
    lines = []
    for p in sorted(plans, key=lambda p: products[p['product_id']]['name'].casefold()):
        product = products[p['product_id']]
        # This kitchen's copy of another store's item, with no par of its own for this run: it is made
        # for that store and shown on its section. A shared item this kitchen also uses (par > 0) stays.
        if keys.get(p['product_id']) in for_others and not day_tasks.bulk_run_target(p, day, setup['bulk_par_mode']):
            continue
        profile, recipe = profiles.get(p['unit_profile_id']), recipes.get(p['recipe_version_id'])
        line = {'store_id': store, 'product_id': p['product_id'], 'name': product['name'], 'base_unit': product['base_unit'],
                'planning_version_id': p['id'], 'recipe_version_id': p['recipe_version_id'], 'unit_profile_id': p['unit_profile_id'],
                'source_unit': profile['source_unit'] if profile else None, 'factor': None, 'par': None, 'par_base_quantity': None,
                'on_hand_base_quantity': None, 'on_hand_quantity': None, 'issue': None, **blank_math()}
        lines.append(line)
        if p['reviewNeeded'] or not profile or not recipe:
            line['issue'] = 'Review this Bulk plan, its recipe or unit before prepping it'; continue
        factor = Decimal(str(profile['base_units_per_source_unit']))
        target = day_tasks.bulk_run_target(p, day, setup['bulk_par_mode'])
        line.update(factor=factor, par=target, par_base_quantity=mapping.times(target, factor) if target is not None else None)
        if target is None:
            line['issue'] = 'Enter daily pars for this Bulk item; this store uses daily Bulk pars'; continue
        if p['product_id'] in skipped:
            # Not zero and not a number: no need or batches, but the batch size stays so what is made can be entered.
            size = Decimal(str(recipe['usable_base_yield']))
            line.update(issue=not_counted_issue(skipped[p['product_id']]), not_counted_reason=skipped[p['product_id']]['reason'],
                        batch_base_yield=size, batch_yield=day_tasks.exact_source_quantity(size, factor)); continue
        if p['product_id'] not in counted:
            line['issue'] = 'Not in last night\'s Bulk count; a missing count is not zero'; continue
        on_hand = counted[p['product_id']]
        line.update(on_hand_base_quantity=on_hand, on_hand_quantity=day_tasks.exact_source_quantity(on_hand, factor),
                    **line_math(mapping.times(target, factor), on_hand, Decimal(str(recipe['usable_base_yield'])), factor))
    for line in lines: container_columns(batch_columns(line), setup)
    return {'store_id': store, 'kind': 'own', 'count': {k: count[k] for k in ('id', 'business_date', 'performed_at', 'timezone_name')} if count else None,
            'request': None, 'issue': None if count else 'No Bulk count from the night before this run. Count Bulk items first.',
            'lines': lines, 'checks': count_checks.before_prep(count, [l['product_id'] for l in lines]), 'not_on_sheet': sorted(products[p['product_id']]['name'] for p in fixed)}


async def live_request(conn, requester, maker, day):
    ident = await conn.fetchval('''SELECT r.id FROM prep_inventory.bulk_requests r WHERE r.store_id=$1 AND r.maker_store_id=$2 AND r.run_date=$3
        AND r.kind='scheduled' AND NOT EXISTS(SELECT 1 FROM prep_inventory.bulk_events e WHERE e.request_id=r.id AND e.action='cancel')''', requester, maker, day)
    return await bulk.one(conn, ident) if ident else None


def maker_yields(setup):
    """The maker's batch yield in base units for each of its to-par Bulk items, by product."""
    recipes = {r['id']: r for r in setup['recipes']}
    return {str(p['product_id']): Decimal(str(recipes[p['recipe_version_id']]['usable_base_yield'])) for p in to_par(setup['plans'])[0]
            if p['recipe_version_id'] in recipes and not p['reviewNeeded']}


async def made_for_section(conn, requester, maker, day, setup):
    """Another store's Bulk made here: its sent request for this run, or, until it is sent, what that
    request would ask (its Bulk plans and last night's Bulk count only, as the request itself carries)."""
    yields = maker_yields(setup)
    theirs = await planning.setup(conn, requester)  # their containers: on hand is their count
    section = {'store_id': requester, 'kind': 'made_for', 'count': None, 'request': None, 'issue': None, 'lines': [], 'not_counted': [], 'checks': [], 'not_on_sheet': []}
    request = await live_request(conn, requester, maker, day)
    if request:
        section['request'] = {k: request[k] for k in ('id', 'status', 'count_event_id', 'note', 'created_at')}
        section['not_counted'] = request['review_snapshot'].get('not_counted') or []
        rows = request['lines']
        # The count the request was worked out from, even if it was corrected since: the amounts asked for still come from it.
        used = await conn.fetchval('SELECT review_snapshot FROM prep_inventory.observations WHERE id=$1 AND store_id=$2', request['count_event_id'], requester)
        section['checks'] = count_checks.before_prep({'review_snapshot': used}, [l['product_id'] for l in rows])
    else:
        available = await day_tasks.counts(conn, requester, day, 'bulk')
        if not available:
            section['issue'] = 'No Bulk count from the night before this run, and no Bulk request sent yet.'
            return section
        section['count'] = {k: available[0][k] for k in ('id', 'business_date', 'performed_at', 'timezone_name')}
        try:
            preview = await bulk.preview(conn, requester, bulk.RequestIn(run_date=day, kind='scheduled', count_event_id=available[0]['id'], note='Bulk prep sheet'))
        except HTTPException as e:
            section['issue'] = e.detail
            return section
        section['not_counted'] = preview['review'].get('not_counted') or []
        section['checks'], rows = preview['checks'], preview['review']['lines']
    for l in rows:
        factor = Decimal(str(l['factor']))
        requested, on_hand, target = Decimal(str(l['requested_base_quantity'])), Decimal(str(l['counted_base_quantity'])), Decimal(str(l['target_par']))
        line = {'store_id': requester, 'product_id': l['product_id'], 'maker_product_id': l['maker_product_id'], 'ordinal': l['ordinal'], 'name': l['name'],
                'base_unit': l['base_unit'], 'source_unit': l['source_unit'], 'factor': factor, 'par': target, 'par_base_quantity': mapping.times(target, factor),
                'on_hand_base_quantity': on_hand, 'on_hand_quantity': day_tasks.exact_source_quantity(on_hand, factor), 'issue': None, **blank_math()}
        for k in ('sent_base_quantity', 'held_base_quantity', 'packaging', 'accepted_base_quantity'):
            if k in l: line[k] = l[k]
        there = Decimal(str(l.get('not_received_base_quantity') or 0))
        batch = yields.get(str(l['maker_product_id']))
        if batch is None:
            line['issue'] = 'Review the Bulk plan and recipe for this item here before prepping it'
            line.update(incoming_base_quantity=there, need_base_quantity=requested, need_quantity=day_tasks.exact_source_quantity(requested, factor))
        else:
            line.update(line_math(None, None, batch, factor, requested, there))
        section['lines'].append(container_columns(batch_columns(line), theirs))
    return section


async def read(conn, store, day):
    await bulk.ready(conn)
    if store in bulk.MAKERS: raise HTTPException(422, 'This location\'s Bulk is made at another store; open the Bulk prep sheet there')
    group = day_tasks.bulk_day_group(day)
    if group is None: raise HTTPException(422, 'Bulk runs are on Tuesday or Friday')
    setup = await planning.setup(conn, store)
    sections = [await own_section(conn, store, day, setup)]
    for requester in sorted(s for s, m in bulk.MAKERS.items() if m == store):
        sections.append(await made_for_section(conn, requester, store, day, setup))
    return serial({'store_id': store, 'run_date': day, 'day_group': group, 'par_mode': setup['bulk_par_mode'], 'incoming_rule': NOT_RECEIVED_RULE if await not_received.installed(conn) else INCOMING_RULE,
                   'sections': sections})


class MadeLine(mapping.Strict):
    ordinal: int = Field(gt=0)
    # Batches of the maker's recipe (Jeff 2026-12-21: Bulk is made by the batch), whole or part; pieces items
    # (steaks and chops, "individual") in the request line's par unit instead.
    made_in: Literal['batches', 'par_unit'] = 'batches'
    # The batch size the sheet showed, so a recipe changed while the sheet was open is refused, not applied.
    batch_base_yield: Decimal | None = Field(default=None, gt=0, max_digits=28, decimal_places=12)
    made: Decimal = Field(ge=0, max_digits=28, decimal_places=12)
    kept: Decimal = Field(default=Decimal(0), ge=0, max_digits=28, decimal_places=12)  # of them, held here for the owner
    packaging: str | None = Field(default=None, min_length=1, max_length=500)

    @field_validator('made', 'kept')
    @classmethod
    def finite(cls, value):
        if not value.is_finite(): raise ValueError('Use a finite decimal')
        return value

    @model_validator(mode='after')
    def within(self):
        if self.kept > self.made: raise ValueError('What stays here is part of what was made')
        if self.made_in == 'batches' and self.batch_base_yield is None: raise ValueError('Send the batch size shown on the sheet')
        return self


class SignOffIn(mapping.Strict):
    request_id: UUID
    handoff: Literal['delivery', 'pickup']
    note: str = Field(min_length=1, max_length=2000)
    lines: list[MadeLine] = Field(min_length=1, max_length=500)


async def sign_off_preview(conn, store, day, body):
    """The exact Bulk supply 'fulfill' sign-off for what was made, from batches of the maker's recipe.
    The caller sends it unchanged to bulk-requests/{id}/steps, which checks it again."""
    await bulk.ready(conn)
    found = await conn.fetchval('SELECT 1 FROM prep_inventory.bulk_requests WHERE id=$1 AND maker_store_id=$2 AND run_date=$3 AND kind=$4',
                                body.request_id, store, day, 'scheduled')
    if not found: raise HTTPException(404, 'No Bulk request for this run is made here')
    request = await bulk.one(conn, body.request_id)
    if request['status'] != 'requested': raise HTTPException(409, 'This Bulk request was already signed off or cancelled')
    rows = {l['ordinal']: l for l in request['lines']}
    yields = maker_yields(await planning.setup(conn, store))
    if sorted(l.ordinal for l in body.lines) != sorted(rows): raise HTTPException(422, 'Enter what was made for every requested item, 0 for any not made')
    lines = []
    for l in sorted(body.lines, key=lambda l: l.ordinal):
        row = rows[l.ordinal]
        if l.made_in == 'par_unit':
            if row['factor'] is None: raise HTTPException(409, 'This request has no par unit to convert from')
            per = Decimal(str(row['factor']))
        else:
            per = yields.get(str(row['maker_product_id']))
            if per is None: raise HTTPException(409, f"{row['name']}: review the Bulk plan and recipe for this item here before signing off")
            if per != l.batch_base_yield: raise HTTPException(409, f"{row['name']}: the batch size changed since the sheet was opened. Reload the sheet and check the batches made")
        sent, held = exact12(mapping.times(l.made - l.kept, per)), exact12(mapping.times(l.kept, per))
        if sent is None or held is None: raise HTTPException(422, f"{row['name']}: that amount can't be kept exactly in {row['base_unit']}; sign off in the Bulk supply panel")
        if sent + held > 0 and not l.packaging: raise HTTPException(422, f"{row['name']}: sign off the packaging of each item made")
        lines.append({'ordinal': l.ordinal, 'base_quantity': sent, 'held_base_quantity': held, **({'packaging': l.packaging} if l.packaging else {})})
    step = {'action': 'fulfill', 'handoff': body.handoff, 'note': body.note, 'lines': lines}
    bulk.StepIn(**step)  # the same shape the sign-off route takes
    return serial({'request_id': body.request_id, 'step': step})


def install_routes(router, context):
    @router.get('/{store_id}/bulk-prep-sheet/{day}')
    async def read_sheet(store_id: str, day: date, request: Request):
        actor, pool = await context(request, store_id)
        async with pool.acquire() as conn, conn.transaction(isolation='repeatable_read', readonly=True):
            found = await entries.attach(conn, store_id, day, await read(conn, store_id, day))
            # A prep tablet's session can't read the production records, so the sheet says what is already saved.
            if str(actor).startswith('member:'): found['saved_products'] = await entries.saved_products(conn, store_id, day)
            else: await forecast.attach(conn, day, found)  # what sales say, beside the pars; managers only
            return found

    # Signing off what was made for another store is the maker's step (backend/positions.py bulk_fulfill).
    @router.post('/{store_id}/bulk-prep-sheet/{day}/sign-off-preview')
    async def preview_sign_off(store_id: str, day: date, body: SignOffIn, request: Request):
        _, pool = await context(request, store_id, True, require='bulk_fulfill')
        async with pool.acquire() as conn, conn.transaction(isolation='repeatable_read', readonly=True): return await sign_off_preview(conn, store_id, day, body)
