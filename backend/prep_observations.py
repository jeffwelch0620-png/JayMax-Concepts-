"""Standalone measured waste and full physical prep counts; Track 1 independent."""
import os
from datetime import date, datetime, timezone
from decimal import Decimal
from typing import Literal
from uuid import UUID, uuid4
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from fastapi import Header, HTTPException, Request
from pydantic import AwareDatetime, Field, model_validator
import prep_batches as batches
import prep_count_checks as count_checks
import prep_count_zones as count_zones
import prep_mapping as mapping
from native_units import lock_store
from purchase_api import serial
from purchase_parser import fingerprint

PURPOSE = Literal['waste', 'count']


class Stamp(mapping.Strict):
    performed_at: AwareDatetime
    business_date: date
    timezone_name: str = Field(min_length=1, max_length=80)
    calendar_date_confirmed: Literal[True]
    note: str = Field(min_length=1, max_length=2000)

    @model_validator(mode='after')
    def boundary(self):
        try: zone = ZoneInfo(self.timezone_name)
        except (ZoneInfoNotFoundError, ValueError): raise ValueError('Select a valid IANA timezone')
        if self.performed_at.astimezone(zone).date() != self.business_date:
            raise ValueError('Date must match the confirmed calendar day at this location')
        return self


class WasteIn(Stamp):
    source_kind: Literal['raw', 'prepared']
    raw_item_code: str | None = None
    product_version_id: UUID | None = None
    profile_id: UUID | None = None
    source_batch_id: UUID | None = None
    quantity: Decimal = mapping.POSITIVE
    source_unit: str = Field(min_length=1, max_length=80)
    factor: Decimal = mapping.POSITIVE
    measurement_basis: Literal['measured']
    already_included_in_batch: Literal[False]
    category: Literal['storage_spoilage', 'service_discard', 'other']

    @model_validator(mode='after')
    def source(self):
        raw = bool(self.raw_item_code) and self.product_version_id is None and self.profile_id is None and self.source_batch_id is None
        prepared = self.raw_item_code is None and self.product_version_id is not None and self.profile_id is not None and self.source_batch_id is not None
        if not ((self.source_kind == 'raw' and raw) or (self.source_kind == 'prepared' and prepared)):
            raise ValueError('Select exactly one purchased item or prepared source batch')
        return self


class CountLine(mapping.Strict):
    product_version_id: UUID
    profile_id: UUID
    quantity: Decimal | None = Field(None, ge=0, max_digits=28, decimal_places=12)
    evidence: str = Field(min_length=1, max_length=2000)
    # With a zone layout: one quantity per zone the item is kept in; the server adds them up.
    zones: list[count_zones.ZoneQuantity] | None = Field(None, max_length=50)

    @model_validator(mode='after')
    def one_basis(self):
        if (self.quantity is None) == (self.zones is None):
            raise ValueError('Enter either the item total or its zone quantities')
        if self.zones and len({z.profile_id is None for z in self.zones}) > 1:
            raise ValueError('Give every zone of an item its unit, or none')
        return self


# Why an item on the count has no number (Jeff 2026-12-21: a closer can finish with "can't count" and a reason).
NOT_COUNTED = {'not_found': "couldn't find it", 'not_reached': "couldn't get to it", 'not_carried': 'not carried here',
               'no_container': "couldn't count it because its container isn't set up in the app"}


class NotCounted(mapping.Strict):
    product_version_id: UUID
    reason: Literal['not_found', 'not_reached', 'not_carried', 'no_container']


class CountIn(Stamp):
    complete_scope_confirmed: Literal[True]
    zone_layout_id: UUID | None = None
    # A count for one prep flow (Jeff 2026-12-20: the nightly Bulk count covers Bulk items only; salad
    # items go to the Salad Bar flow). Its scope is the store's items whose current plan is on that
    # track. None: every prepared item at the store, as before.
    track: Literal['daily', 'bulk', 'salad'] | None = None
    lines: list[CountLine] = Field(min_length=1, max_length=500)
    # Items in the count's scope that could not be counted, each with a reason. They get no line, so
    # nothing downstream sees a number for them: a missing count is never zero.
    not_counted: list[NotCounted] = Field(default_factory=list, max_length=500)
    # What the screen asked the closer about an odd number, and the answer (prep_count_checks).
    answers: count_checks.Answers = Field(default_factory=list)

    @model_validator(mode='after')
    def unique(self):
        if len({l.product_version_id for l in self.lines}) != len(self.lines):
            raise ValueError('Count each prepared identity once')
        named = [n.product_version_id for n in self.not_counted]
        if len(set(named)) != len(named) or set(named) & {l.product_version_id for l in self.lines}:
            raise ValueError('An item is either counted or marked as not counted, once')
        if (self.zone_layout_id is None) != all(l.zones is None for l in self.lines) or (self.zone_layout_id and any(l.zones is None for l in self.lines)):
            raise ValueError('A zone count gives zone quantities for every item')
        return self


def body_dump(body):
    # Counts without zones keep their earlier review and request fingerprints.
    payload = body.model_dump(mode='json')
    if isinstance(body, CountIn):
        if payload.get('zone_layout_id') is None: payload.pop('zone_layout_id', None)
        if payload.get('track') is None: payload.pop('track', None)
        if not payload.get('not_counted'): payload.pop('not_counted', None)
        count_checks.dump(payload)
        for line in payload['lines']: line_dump(line)
    return payload


def line_dump(line):
    if line.get('zones') is None: line.pop('zones', None)
    # Zones counted in the line's own unit keep their earlier shape and fingerprints.
    for zone in line.get('zones') or []:
        if zone.get('profile_id') is None: zone.pop('profile_id', None)
    return line


class ChangeIn(mapping.Strict):
    kind: Literal['replacement', 'void']
    replacement: WasteIn | CountIn | None = None
    reason: str = Field(min_length=1, max_length=2000)

    @model_validator(mode='after')
    def required(self):
        if (self.kind == 'replacement') != (self.replacement is not None):
            raise ValueError('Replacement requires a complete observation; void cannot include new quantities')
        return self


class RecordIn(mapping.Strict):
    body: WasteIn | CountIn
    expected_review_hash: str = Field(pattern=r'^[0-9a-f]{64}$')
    reviewed: Literal[True]


class CorrectionIn(mapping.Strict):
    change: ChangeIn
    expected_review_hash: str = Field(pattern=r'^[0-9a-f]{64}$')
    reviewed: Literal[True]


def enabled(): return batches.enabled() and os.getenv('PREP_OBSERVATIONS_ENABLED', 'false').lower() == 'true'


async def ready(conn):
    await batches.ready(conn)
    if not await conn.fetchval("SELECT to_regclass('prep_inventory.count_observations') IS NOT NULL"):
        raise HTTPException(503, 'Prep waste/count observations are awaiting schema setup')


async def predecessor(conn, store, purpose, ident):
    row = await conn.fetchrow('SELECT * FROM prep_inventory.observations WHERE id=$1 AND store_id=$2 AND purpose=$3', ident, store, purpose)
    if not row: raise HTTPException(404, 'Observation is not at this location or in this journal')
    if row['kind'] == 'void' or await conn.fetchval('SELECT 1 FROM prep_inventory.observations WHERE predecessor_id=$1', ident):
        raise HTTPException(409, 'Observation was corrected or voided. Select its current record.')
    return dict(row)


async def resolve_line(conn, store, l, placed):
    """One count line against the item's current definition and unit. placed: where each item is kept (the zone
    layout's placements), or None for a count without zones."""
    product = await mapping.current_product(conn, store, l.product_version_id)
    profile = await mapping.current_profile(conn, store, l.profile_id, l.product_version_id)
    quantity, counted = l.quantity, None
    if placed is not None:
        where = placed.get(str(product['product_id']))
        if not where: raise HTTPException(422, f"Add {product['name']} to a count zone first")
        quantity = count_zones.zone_total(product['name'], where, l.zones)
        ordered = sorted(l.zones, key=lambda z: where.index(z.zone_code))
        counted = [{'zone_code': z.zone_code, 'quantity': z.quantity} for z in ordered]
        if ordered[0].profile_id is not None:
            # Each zone in its own verified unit (a bucket in back, pans on the line):
            # the line is the zones' base total, exactly, in the line's unit.
            if not await count_zones.units_installed(conn):
                raise HTTPException(503, 'Counting each zone in its own unit is awaiting setup')
            counted = []
            for z in ordered:
                unit = await mapping.current_profile(conn, store, z.profile_id, l.product_version_id)
                counted.append({'zone_code': z.zone_code, 'quantity': z.quantity, 'profile_id': unit['id'], 'source_unit': unit['source_unit'],
                    'factor': unit['base_units_per_source_unit'], 'base_quantity': mapping.times(z.quantity, unit['base_units_per_source_unit'])})
            quantity = count_zones.in_line_unit(product['name'], batches.exact_sum([z['base_quantity'] for z in counted]), profile)
    return {'product': product, 'profile': profile, 'quantity': quantity, 'evidence': l.evidence, 'zones': counted}


def saved_line(n, x):
    v, u = x['product'], x['profile']
    return {'line_number': n, 'product_id': v['product_id'], 'product_version_id': v['id'], 'profile_id': u['id'],
            'base_unit': v['base_unit'], 'quantity': x['quantity'], 'factor': u['base_units_per_source_unit'],
            'base_quantity': mapping.times(x['quantity'], u['base_units_per_source_unit']), 'evidence': x['evidence']}


def plain_numbers(lines, zones):
    """Lines and zone amounts with their numbers as exact decimal text, as they are saved and compared."""
    for row in [*lines, *(z for counted in zones for z in counted)]:
        for k in ('quantity', 'factor', 'base_quantity'):
            if k in row: row[k] = format(row[k], 'f')


async def preview(conn, store, purpose, body=None, old_id=None, change=None, container_fill_id=None):
    await ready(conn)
    old = await predecessor(conn, store, purpose, old_id) if old_id else None
    linked = await conn.fetchval("SELECT to_regclass('prep_inventory.container_waste_links') IS NOT NULL")
    if old and linked and await conn.fetchval('SELECT 1 FROM prep_inventory.container_waste_links WHERE observation_id=$1',old_id):
        if not container_fill_id: raise HTTPException(409, 'Container waste requires its paired container reversal; use the container history')
    kind = change.kind if change else 'initial'
    if old and purpose == 'count' and await conn.fetchval("SELECT to_regclass('prep_inventory.opening_decisions') IS NOT NULL"):
        if await conn.fetchval('''SELECT EXISTS(SELECT 1 FROM prep_inventory.batch_events b JOIN prep_inventory.opening_decisions d ON d.id=b.opening_decision_id
            WHERE d.count_id=$1 AND prep_inventory.lot_used(b.id)>0)''', old_id):
            raise HTTPException(409, 'Opening count has dependent prep or waste. Resolve that use before correcting the count.')
    body = change.replacement if change else body
    movements, released = [], {}
    if old and purpose == 'waste':
        for m in await conn.fetch("SELECT * FROM prep_inventory.waste_movements WHERE event_id=$1 AND side='apply' ORDER BY ordinal", old_id):
            value = {k: m[k] for k in ('raw_item_code', 'product_id', 'base_unit', 'source_batch_id')}
            value.update(side='reverse', quantity=m['quantity'].copy_negate(), reverses_movement_id=m['id'])
            movements.append(value)
            if m['source_batch_id']: released[m['source_batch_id']] = m['quantity'].copy_negate()
    if kind == 'void':
        p = {k: old[k] for k in ('performed_at', 'business_date', 'timezone_name', 'raw_item_code', 'product_id', 'base_unit', 'source_batch_id')}
        p.update(body=None, movements=movements, lines=[], scope=old['review_snapshot'].get('scope', []))
    else:
        expected = WasteIn if purpose == 'waste' else CountIn
        if not isinstance(body, expected): raise HTTPException(422, 'Use the matching waste or physical-count form')
        policy = await conn.fetchrow('SELECT * FROM prep_inventory.batch_policies WHERE store_id=$1', store)
        if policy and policy['timezone_name'] != body.timezone_name:
            raise HTTPException(409, 'Location calendar-day timezone is already confirmed; review date-policy changes separately')
        if old and (old['performed_at'] != body.performed_at or old['business_date'] != body.business_date or old['timezone_name'] != body.timezone_name):
            raise HTTPException(422, 'Correction must retain the original observation time and date boundary')
        p = {'performed_at': body.performed_at, 'business_date': body.business_date, 'timezone_name': body.timezone_name,
             'body': body_dump(body), 'movements': movements, 'lines': [], 'scope': [],
             'raw_item_code': None, 'product_id': None, 'base_unit': None, 'source_batch_id': None}
        if purpose == 'waste':
            from prep_openings import activity_time, source_valid
            await activity_time(conn, store, body.performed_at)
            unit = body.source_unit.casefold()
            if body.source_kind == 'raw':
                source = await conn.fetchrow('''SELECT i.code,i.name,i.item_type,i.base_unit AS catalog_unit,i.pack_count,i.unit_qty,i.unit_uom,ib.base_unit
                    FROM public.items i JOIN public.store_items s ON s.item_code=i.code AND s.store_id=$1
                    JOIN purchasing.item_bases ib ON ib.store_id=s.store_id AND ib.item_code=i.code WHERE i.code=$2 AND i.item_type='raw' ''', store, body.raw_item_code)
                if not source: raise HTTPException(422, 'Purchased item needs a verified native base unit at this location')
                mapping.conversion(unit, source['base_unit'], body.factor)
                p.update(raw_item_code=body.raw_item_code, base_unit=source['base_unit'], source={'raw': dict(source)})
            else:
                if container_fill_id:
                    frozen = await conn.fetchrow('''SELECT p.product_version_id,p.unit_profile_id,f.source_batch_id,f.product_id,f.factor
                        FROM prep_inventory.container_fills f JOIN prep_inventory.container_profiles p ON p.id=f.profile_id
                        WHERE f.id=$1 AND f.store_id=$2''',container_fill_id,store)
                    if not frozen or (body.product_version_id,body.profile_id,body.source_batch_id,body.factor) != (frozen['product_version_id'],frozen['unit_profile_id'],frozen['source_batch_id'],frozen['factor']):
                        raise HTTPException(422, 'Container waste retains the original measured food conversion and lot')
                    product = dict(await conn.fetchrow('SELECT * FROM prep_inventory.product_versions WHERE id=$1',body.product_version_id))
                    profile = dict(await conn.fetchrow('SELECT * FROM prep_inventory.unit_profiles WHERE id=$1',body.profile_id))
                else:
                    product = await mapping.current_product(conn, store, body.product_version_id)
                    profile = await mapping.current_profile(conn, store, body.profile_id, body.product_version_id)
                if unit != profile['source_unit'] or body.factor != profile['base_units_per_source_unit']:
                    raise HTTPException(422, 'Prepared waste requires the exact verified unit conversion')
                lot = await conn.fetchrow('''SELECT * FROM prep_inventory.batch_events e WHERE e.id=$1 AND e.store_id=$2 AND e.product_id=$3
                    AND e.kind<>'void' AND NOT EXISTS(SELECT 1 FROM prep_inventory.batch_events WHERE predecessor_id=e.id)''', body.source_batch_id, store, product['product_id'])
                if not lot or lot['performed_at'] > body.performed_at or not await source_valid(conn, dict(lot)):
                    raise HTTPException(422, 'Choose a current recorded lot produced before this waste')
                p.update(product_id=product['product_id'], base_unit=product['base_unit'], source_batch_id=lot['id'],
                         source={'product': product, 'profile': profile, 'batch': {k: lot[k] for k in ('id', 'product_id', 'product_version_id', 'recipe_version_id', 'performed_at', 'review_hash')}})
                p['availableAfterReversal'] = batches.exact_sum([await batches.available(conn, lot['id'], body.performed_at), released.get(lot['id'], Decimal(0)), mapping.times(body.quantity,body.factor) if container_fill_id else Decimal(0)])
            p['factor'] = body.factor; p['baseQuantity'] = mapping.times(body.quantity, body.factor)
            if body.source_kind == 'prepared' and p['baseQuantity'] > p['availableAfterReversal']:
                raise HTTPException(409, 'Recorded source output is insufficient for this waste; refresh and review')
            if old and (old['raw_item_code'], old['product_id'], old['base_unit']) != (p['raw_item_code'], p['product_id'], p['base_unit']):
                raise HTTPException(422, 'Waste correction must retain the same item identity and canonical unit')
            p['movements'].append({k: p[k] for k in ('raw_item_code', 'product_id', 'base_unit', 'source_batch_id')} |
                                  {'side': 'apply', 'quantity': p['baseQuantity'].copy_negate(), 'reverses_movement_id': None})
        else:
            if old and (old['review_snapshot'].get('body') or {}).get('track') != body.track:
                raise HTTPException(422, 'A count correction keeps the original prep flow')
            if body.track:
                if not await flows_installed(conn): raise HTTPException(503, 'Counting by prep flow is awaiting setup')
                products = await count_products(conn, store, body.track)
                # A correction keeps its sealed scope, so it stays possible after the flow empties.
                if not products and not old: raise HTTPException(422, f'No prepared items are planned on the {body.track} flow here')
            else:
                products = await conn.fetch('SELECT * FROM prep_inventory.products WHERE store_id=$1 ORDER BY id::text', store)
            required = old['review_snapshot']['scope'] if old else [str(x['id']) for x in products]
            skipped = []
            for n in body.not_counted:
                product = await mapping.current_product(conn, store, n.product_version_id)
                skipped.append({'product_id': str(product['product_id']), 'product_version_id': str(product['id']), 'name': product['name'], 'reason': n.reason})
            skipped.sort(key=lambda x: x['product_id'])
            if old:
                # The database seals a correction to the original counted scope, so it neither adds a number for
                # an item that was not counted nor takes one away.
                kept = old['review_snapshot'].get('not_counted') or []
                if {(x['product_id'], x['reason']) for x in skipped} - {(x['product_id'], x['reason']) for x in kept}:
                    raise HTTPException(422, 'A count correction keeps the items that were counted; it cannot mark one as not counted')
                skipped = kept
            else:
                outside = [x['name'] for x in skipped if x['product_id'] not in required]
                if outside: raise HTTPException(422, f"Not on this count, so it cannot be marked as not counted: {', '.join(outside)}")
            # The counted items only: a database trigger compares the scope to the saved lines exactly.
            left_out = {x['product_id'] for x in skipped}
            p['scope'] = [x for x in required if x not in left_out]
            if skipped: p['not_counted'] = skipped
            # Items that got their number the next morning (prep_missed_counts) stay marked as such.
            if old and old['review_snapshot'].get('counted_later'): p['counted_later'] = old['review_snapshot']['counted_later']
            resolved = []
            layout = await count_zones.get_layout(conn, store, body.zone_layout_id) if body.zone_layout_id else None
            placed = count_zones.placements(layout) if layout else {}
            for l in body.lines: resolved.append(await resolve_line(conn, store, l, placed if layout else None))
            if len(resolved) != len(p['scope']) or sorted(str(x['product']['product_id']) for x in resolved) != p['scope']:
                raise HTTPException(422, 'Full prep count requires every item in its declared scope once, with an explicit quantity including zero, or a reason it could not be counted')
            for n, x in enumerate(sorted(resolved, key=lambda x: str(x['product']['product_id'])), 1):
                p['lines'].append(saved_line(n, x))
            names = {str(x['product']['product_id']): x['product']['name'] for x in resolved}
            asked = count_checks.kept(body.answers, p['lines'], names, old and old['review_snapshot'], count_checks.places(resolved))
            most = await count_checks.most_or_none(conn, store, body.performed_at, body.timezone_name, body.performed_at if old or count_checks.saved_late(body.performed_at) else None)
            checks = count_checks.with_possible(asked, p['lines'], names, most, count_checks.unchanged(old and old['review_snapshot'], p['lines']))
            if checks: p['checks'] = checks
            p['definitions'] = [{k: v for k, v in x.items() if k != 'zones'} for x in resolved]
            # Kept beside the lines: a database trigger compares the lines to the saved count exactly.
            if layout: p.update(zone_layout_id=layout['header']['id'], zones={str(x['product']['product_id']): x['zones'] for x in resolved})
            if not old and await conn.fetchval("SELECT 1 FROM prep_inventory.observations WHERE store_id=$1 AND purpose='count' AND kind='initial' AND performed_at=$2", store, body.performed_at):
                raise HTTPException(409, 'A physical prep count already exists at this time; correct its existing record')
    p.update(purpose=purpose, kind=kind, predecessor_id=old_id, root_id=old['root_id'] if old else None,
             revision=old['revision']+1 if old else 1, reason=change.reason if change else body.note,
             cost={'status': 'not_calculated', 'amount': None})
    if container_fill_id: p['container_fill_id'] = str(container_fill_id)
    for m in p['movements']: m['quantity'] = format(m['quantity'], 'f')
    plain_numbers(p['lines'], p.get('zones', {}).values())
    p = serial(p)
    return {'review': p, 'reviewHash': fingerprint(p).hex()}


async def track_products(conn, store, track):
    """The store's prepared items whose current plan is on this prep flow (active or not, so a paused
    item is still counted while it is on hand)."""
    if not await conn.fetchval("SELECT to_regclass('prep_inventory.planning_versions') IS NOT NULL"):
        raise HTTPException(503, 'Counting by prep flow needs prep planning')
    return await conn.fetch('''SELECT p.* FROM prep_inventory.products p WHERE p.store_id=$1 AND $2=(SELECT v.track FROM prep_inventory.planning_versions v
        WHERE v.product_id=p.id ORDER BY v.revision DESC LIMIT 1) ORDER BY p.id::text''', store, track)


async def copies_uncounted(conn):
    """migrations/20261222_maker_copies_uncounted.sql: a to-par task with no par plans without a count
    line. Until it is applied a maker's copies stay in its Bulk count, so its run can still plan them."""
    return bool(await conn.fetchval("""SELECT bool_or(position('coalesce(counted,0)' in p.prosrc) > 0) FROM pg_proc p
        JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='prep_inventory' AND p.proname='guard_day_task'"""))


def by_night(column, night, value):
    """SQL limiting a read to what was saved by the end of that night's day at the stores; nothing without a night."""
    return f" AND {column} < ({value}::date + 1)::timestamp AT TIME ZONE 'America/New_York'" if night else ''


async def made_for_others(conn, store, night=None):
    """A Bulk maker's copies of the stores it makes for, by product id: the maker's active to-par Bulk items
    (the plans bulk_supply.maker_products routes requests to) with the same identity as a requesting store's
    Bulk item and no par of their own (every par 0), also after that store retires it, or its stock would land on
    this store's count (Jeff 2026-12-24). A recurring item makes its own fixed quantity and a
    retired one may still have stock, so both stay counted. Copies exist so that store's requests reach this
    store's run; they are made to the request
    and leave on delivery, so the maker's nightly Bulk count leaves them out (Jeff 2026-12-21: Rudd's Bulk is
    Rudd's own eleven items). With no par the count never changes the run, which makes exactly what was
    requested (prep_day_tasks.batch_plan). Empty at a store that makes for no one, and until the day task
    guard plans a no-par item without a count (copies_uncounted). night: by both stores' plans as they stood that night."""
    import bulk_supply  # bulk_supply builds on prep_day_tasks, which builds on this module
    requesters = sorted(s for s, m in bulk_supply.MAKERS.items() if m == store)
    if not requesters or not await copies_uncounted(conn): return set()
    rows = await conn.fetch(f'''SELECT p.id::text AS id FROM prep_inventory.products p
        JOIN LATERAL (SELECT * FROM prep_inventory.planning_versions v WHERE v.product_id=p.id{by_night('v.recorded_at', night, '$3')} ORDER BY v.revision DESC LIMIT 1) v ON true
        WHERE p.store_id=$1 AND v.active AND v.track='bulk' AND v.schedule='daily' AND coalesce(v.weekday_par,0)=0 AND coalesce(v.weekend_par,0)=0
          AND (v.daily_pars IS NULL OR 0=ALL(v.daily_pars))
          AND p.identity_key IN (SELECT o.identity_key FROM prep_inventory.products o
            JOIN LATERAL (SELECT * FROM prep_inventory.planning_versions w WHERE w.product_id=o.id{by_night('w.recorded_at', night, '$3')} ORDER BY w.revision DESC LIMIT 1) w ON true
            WHERE o.store_id=ANY($2::text[]) AND w.track='bulk')''', store, requesters, *([night] if night else []))
    return {r['id'] for r in rows}


async def retired_cleared(conn, store, night=None):
    """Retired items with nothing left to count, by product id (Jeff 2026-12-22, "Build it"): the item's
    latest plan is retired and its latest saved count line was 0, or it was never counted, and no stock of
    it can have arrived since: no production, no accepted Bulk delivery, no Bulk delivery on its way, none of
    it held for this store at the maker (once bulk_not_received.py is set up, held goods are a place of their own and
    only what was received from there counts as arrived) and no cook
    report waiting (the arrival paths prep_missed_counts.waiting checks, plus held goods). A retired item that may
    be on hand stays on its flow's count until it is counted down to 0, so no stock leaves the count unseen.
    night: as it stood for that night's count instead of now, from the counts of earlier nights and all else as it was
    saved by the end of that day at the stores, so nothing entered, corrected or voided since changes it
    (night_count_status.scope_then)."""
    if not await conn.fetchval("SELECT to_regclass('prep_inventory.planning_versions') IS NOT NULL"): return set()
    since = '(c.performed_at IS NULL OR {at}>c.performed_at)'
    def then(at): return by_night(at, night, '$2')
    arrivals = [f'''EXISTS(SELECT 1 FROM prep_inventory.batch_events b WHERE b.store_id=p.store_id AND b.product_id=p.id AND b.kind<>'void'
        AND {since.format(at='b.performed_at')}{then('b.recorded_at')} AND NOT EXISTS(SELECT 1 FROM prep_inventory.batch_events n WHERE n.predecessor_id=b.id{then('n.recorded_at')}))''']
    if await conn.fetchval("SELECT to_regclass('prep_inventory.bulk_event_lines') IS NOT NULL"):
        lines = '''FROM prep_inventory.bulk_events e JOIN prep_inventory.bulk_event_lines x ON x.event_id=e.id
            JOIN prep_inventory.bulk_request_lines l ON l.request_id=x.request_id AND l.ordinal=x.ordinal
            WHERE l.store_id=p.store_id AND l.product_id=p.id'''
        arrivals.append(f"EXISTS(SELECT 1 {lines} AND x.base_quantity>0 AND e.action='accept' AND {since.format(at='e.created_at')}{then('e.created_at')})")
        if await conn.fetchval("SELECT to_regclass('prep_inventory.bulk_held_moves') IS NOT NULL"):
            arrivals.append(f'''EXISTS(SELECT 1 FROM prep_inventory.bulk_held_moves h JOIN prep_inventory.bulk_request_lines l ON l.request_id=h.request_id AND l.ordinal=h.ordinal
                WHERE l.store_id=p.store_id AND l.product_id=p.id AND h.action='received' AND {since.format(at='h.performed_at')}{then('h.recorded_at')}
                AND NOT EXISTS(SELECT 1 FROM prep_inventory.bulk_held_moves b WHERE b.takes_back=h.id{then('b.recorded_at')}))''')
        else: arrivals.append(f"EXISTS(SELECT 1 {lines} AND x.held_base_quantity>0 AND e.action='fulfill' AND {since.format(at='e.created_at')}{then('e.created_at')})")
        arrivals.append(f'''EXISTS(SELECT 1 {lines} AND x.base_quantity>0 AND e.action='fulfill'{then('e.created_at')}
            AND NOT EXISTS(SELECT 1 FROM prep_inventory.bulk_events d WHERE d.request_id=e.request_id AND d.action IN ('accept','cancel'){then('d.created_at')}))''')
    if await conn.fetchval("SELECT to_regclass('prep_inventory.staff_production_submissions') IS NOT NULL"):
        arrivals.append(f'''EXISTS(SELECT 1 FROM prep_inventory.staff_production_submissions s JOIN prep_inventory.day_tasks t ON t.id=s.task_id
            WHERE s.store_id=p.store_id AND t.product_id=p.id AND s.kind='submit'{then('s.recorded_at')}
            AND NOT EXISTS(SELECT 1 FROM prep_inventory.staff_production_submissions n WHERE n.predecessor_id=s.id{then('n.recorded_at')})
            AND NOT EXISTS(SELECT 1 FROM prep_inventory.staff_production_decisions d WHERE d.submission_id=s.id{then('d.recorded_at')}))''')
    rows = await conn.fetch(f'''SELECT p.id::text AS id FROM prep_inventory.products p
        JOIN LATERAL (SELECT v.active FROM prep_inventory.planning_versions v WHERE v.product_id=p.id{then('v.recorded_at')} ORDER BY v.revision DESC LIMIT 1) v ON true
        LEFT JOIN LATERAL (SELECT c.base_quantity, o.performed_at FROM prep_inventory.count_observations c
            JOIN prep_inventory.observations o ON o.id=c.event_id
            WHERE c.product_id=p.id AND o.store_id=p.store_id AND o.purpose='count' AND o.kind<>'void'
              AND NOT EXISTS(SELECT 1 FROM prep_inventory.observations x WHERE x.predecessor_id=o.id{then('x.recorded_at')}){then('o.recorded_at') + ' AND o.business_date < $2' if night else ''}
            ORDER BY o.performed_at DESC, o.id LIMIT 1) c ON true
        WHERE p.store_id=$1 AND NOT v.active AND coalesce(c.base_quantity, 0)=0 AND NOT ({' OR '.join(arrivals)})''', store, *([night] if night else []))
    return {r['id'] for r in rows}


async def count_products(conn, store, track):
    """What a count for this prep flow must cover: the flow's items (track_products), less retired items
    with nothing left to count (retired_cleared) and a Bulk maker's copies of other stores' items on its
    Bulk count."""
    products = await track_products(conn, store, track)
    left_out = await retired_cleared(conn, store)
    if track == 'bulk': left_out |= await made_for_others(conn, store)
    return [p for p in products if str(p['id']) not in left_out]


def not_counted(event):
    """Items a saved count could not count, by product id: {name, reason, text}. Empty for a count without any."""
    snapshot = event.get('review_snapshot') or {}
    return {x['product_id']: {'name': x['name'], 'reason': x['reason'], 'text': NOT_COUNTED[x['reason']]} for x in snapshot.get('not_counted') or []}


async def flows_installed(conn):
    """migrations/20261221_count_flows.sql: the dated draft and Bulk request guards take the latest
    count covering their flow. Until it is applied, a flow count could not feed a run."""
    return bool(await conn.fetchval("""SELECT bool_and(position('body''->>''track' in p.prosrc) > 0) FROM pg_proc p
        JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='prep_inventory' AND p.proname IN ('guard_day_version','guard_bulk_request')
        HAVING count(*)=2"""))


async def tracks(conn, store):
    """Each prepared item's current prep flow, for the count screens; None until counting by flow is
    set up (the screens then count the whole store). A Bulk maker's copies of other stores' items
    (made_for_others) and retired items with nothing left to count (retired_cleared) are on no flow's
    count, so the screens leave them out as the server does."""
    if not await conn.fetchval("SELECT to_regclass('prep_inventory.planning_versions') IS NOT NULL") or not await flows_installed(conn): return None
    rows = await conn.fetch('''SELECT DISTINCT ON (v.product_id) v.product_id::text AS product_id, v.track FROM prep_inventory.planning_versions v
        JOIN prep_inventory.products p ON p.id=v.product_id WHERE p.store_id=$1 ORDER BY v.product_id, v.revision DESC''', store)
    left_out = await made_for_others(conn, store) | await retired_cleared(conn, store)
    return {r['product_id']: r['track'] for r in rows if r['product_id'] not in left_out}


async def second_look(conn, store):
    """What the count screen compares a typed amount with before asking for a second look, in base units:
    each item's latest saved count, and the larger of its two pars. Items with neither are left out, and
    nothing here is ever filled in as a count."""
    last = await conn.fetch('''SELECT DISTINCT ON (c.product_id) c.product_id::text AS product_id, o.business_date, o.performed_at, c.base_quantity
        FROM prep_inventory.count_observations c JOIN prep_inventory.observations o ON o.id=c.event_id
        WHERE o.store_id=$1 AND o.purpose='count' AND o.kind<>'void' AND NOT EXISTS(SELECT 1 FROM prep_inventory.observations x WHERE x.predecessor_id=o.id)
        ORDER BY c.product_id, o.performed_at DESC, o.id''', store)
    pars = {}
    if await conn.fetchval("SELECT to_regclass('prep_inventory.planning_versions') IS NOT NULL"):
        import prep_day_tasks as day_tasks, prep_planning as planning  # both build on this module
        mode = await planning.bulk_par_mode(conn, store)
        for plan in map(dict, await conn.fetch('''SELECT v.*, u.base_units_per_source_unit AS factor FROM (SELECT DISTINCT ON (product_id) * FROM prep_inventory.planning_versions
                WHERE store_id=$1 ORDER BY product_id, revision DESC) v JOIN prep_inventory.unit_profiles u ON u.id=v.unit_profile_id
                WHERE v.active AND v.schedule='daily' ''', store)):
            # A Tuesday and a Friday: a Bulk item's par depends on the run it covers.
            days = (date(2026, 1, 6), date(2026, 1, 9)) if plan['track'] == 'bulk' else ()
            each = [day_tasks.bulk_run_target(plan, d, mode) for d in days] or [plan['weekday_par'], plan['weekend_par']]
            known = [Decimal(x) for x in each if x is not None]
            if known: pars[str(plan['product_id'])] = mapping.times(max(known), plan['factor'])
    return {'lastCounts': {r['product_id']: {k: r[k] for k in ('business_date', 'performed_at', 'base_quantity')} for r in last}, 'pars': pars}


async def persist(conn, store, plan, key, digest, actor):
    p = plan['review']; ident = uuid4()
    def uid(value): return UUID(value) if value else None
    await conn.execute("INSERT INTO prep_inventory.batch_policies(store_id,timezone_name,day_basis,confirmed_by) VALUES($1,$2,'calendar_day',$3) ON CONFLICT DO NOTHING", store, p['timezone_name'], actor)
    saved = await conn.fetchrow('''INSERT INTO prep_inventory.observations(id,store_id,purpose,root_id,predecessor_id,revision,kind,performed_at,
        business_date,timezone_name,raw_item_code,product_id,base_unit,source_batch_id,reason,review_snapshot,review_hash,recorded_by,request_key,request_fingerprint)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20) RETURNING *''',
        ident, store, p['purpose'], uid(p['root_id']) or ident, uid(p['predecessor_id']), p['revision'], p['kind'], datetime.fromisoformat(p['performed_at']),
        date.fromisoformat(p['business_date']), p['timezone_name'], p['raw_item_code'], uid(p['product_id']), p['base_unit'], uid(p['source_batch_id']),
        p['reason'], p, bytes.fromhex(plan['reviewHash']), actor, key, digest)
    for n, m in enumerate(p['movements'], 1):
        await conn.execute('''INSERT INTO prep_inventory.waste_movements(event_id,store_id,ordinal,side,raw_item_code,product_id,base_unit,source_batch_id,quantity,reverses_movement_id)
            VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)''', ident, store, n, m['side'], m['raw_item_code'], uid(m['product_id']), m['base_unit'], uid(m['source_batch_id']), Decimal(m['quantity']), uid(m['reverses_movement_id']))
    for l in p['lines']:
        await conn.execute('''INSERT INTO prep_inventory.count_observations(event_id,store_id,line_number,product_id,product_version_id,profile_id,base_unit,quantity,factor,base_quantity,evidence)
            VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)''', ident, store, l['line_number'], uid(l['product_id']), uid(l['product_version_id']), uid(l['profile_id']),
            l['base_unit'], Decimal(l['quantity']), Decimal(l['factor']), Decimal(l['base_quantity']), l['evidence'])
        if p.get('zones'):
            zones = p['zones'][l['product_id']]
            if any('profile_id' in z for z in zones):
                await conn.executemany('''INSERT INTO prep_inventory.count_zone_quantities(event_id,store_id,product_id,layout_id,zone_code,quantity,
                    profile_id,factor,base_quantity) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)''', [(ident, store, uid(l['product_id']), uid(p['zone_layout_id']),
                    z['zone_code'], Decimal(z['quantity']), uid(z['profile_id']), Decimal(z['factor']), Decimal(z['base_quantity'])) for z in zones])
            else:
                await conn.executemany('''INSERT INTO prep_inventory.count_zone_quantities(event_id,store_id,product_id,layout_id,zone_code,quantity)
                    VALUES($1,$2,$3,$4,$5,$6)''', [(ident, store, uid(l['product_id']), uid(p['zone_layout_id']), z['zone_code'], Decimal(z['quantity'])) for z in zones])
    return serial({'event': dict(saved), 'replayed': False})


async def setup(conn, store):
    await ready(conn)
    foundation = await mapping.setup(conn, store)
    batch = await batches.setup(conn, store)
    events = await conn.fetch('''SELECT * FROM prep_inventory.observations e WHERE store_id=$1
        AND NOT EXISTS(SELECT 1 FROM prep_inventory.observations WHERE predecessor_id=e.id) ORDER BY recorded_at DESC,id''', store)
    zoned = await count_zones.installed(conn)
    return serial({'products': foundation['products'], 'profiles': foundation['profiles'], 'rawItems': foundation['rawItems'],
                   'lots': batch['lots'], 'policy': batch['policy'], 'events': [dict(x) for x in events],
                   'zoneLayout': await count_zones.get_layout(conn, store) if zoned else None,
                   'proposedZoneLayout': await count_zones.proposed_layout(conn, store) if zoned else None,
                   'tracks': await tracks(conn, store), **await second_look(conn, store),
                   'possible': await count_checks.most_or_none(conn, store, datetime.now(timezone.utc), batch['policy']['timezone_name'] if batch['policy'] else 'America/New_York') or {},
                   'keepsAnswers': True,  # the screen sends answers only to a server that keeps them
                   'scope': 'Full prepared inventory; purchased items excluded', 'countBehavior': 'Observation only; no balance reset',
                   'cost': {'status': 'not_calculated', 'amount': None}})


# What the nightly count sheet reads. A night manager's name + PIN session (actor 'member:<id>', see
# staff_login.night_count_request) gets only this (with each item's last count and par, for the second look), never the observation journal, lots or raw items.
COUNT_SHEET = ('products', 'profiles', 'policy', 'zoneLayout', 'proposedZoneLayout', 'tracks', 'lastCounts', 'pars', 'possible', 'keepsAnswers', 'scope', 'countBehavior')


def count_sheet_view(full):
    return {k: full[k] for k in COUNT_SHEET}


def install_routes(router, context):
    async def ctx(request, store, write=False):
        actor, pool = await context(request, store, write)
        if not enabled(): raise HTTPException(503, 'Prep waste and physical counts are awaiting enablement')
        return actor, pool

    @router.get('/{store_id}/prep-observations/setup')
    async def get_setup(store_id: str, request: Request):
        actor, pool = await ctx(request, store_id)
        async with pool.acquire() as conn:
            async with conn.transaction(isolation='repeatable_read', readonly=True): full = await setup(conn, store_id)
        return count_sheet_view(full) if str(actor).startswith('member:') else full

    @router.get('/{store_id}/prep-observations/{purpose}/{root_id}/history')
    async def history(store_id: str, purpose: PURPOSE, root_id: UUID, request: Request):
        _, pool = await ctx(request, store_id)
        async with pool.acquire() as conn:
            async with conn.transaction(isolation='repeatable_read', readonly=True):
                await ready(conn)
                rows = await conn.fetch('SELECT * FROM prep_inventory.observations WHERE store_id=$1 AND purpose=$2 AND root_id=$3 ORDER BY revision', store_id, purpose, root_id)
                if not rows: raise HTTPException(404, 'Observation history is not at this location or in this journal')
                return serial({'events': [dict(x) for x in rows]})

    @router.post('/{store_id}/prep-observations/{purpose}/preview')
    async def initial_preview(store_id: str, purpose: PURPOSE, body: WasteIn | CountIn, request: Request):
        _, pool = await ctx(request, store_id, True)
        async with pool.acquire() as conn:
            async with conn.transaction(isolation='repeatable_read', readonly=True): return await preview(conn, store_id, purpose, body)

    @router.post('/{store_id}/prep-observations/{purpose}/{event_id}/change-preview')
    async def change_preview(store_id: str, purpose: PURPOSE, event_id: UUID, body: ChangeIn, request: Request):
        _, pool = await ctx(request, store_id, True)
        async with pool.acquire() as conn:
            async with conn.transaction(isolation='repeatable_read', readonly=True): return await preview(conn, store_id, purpose, old_id=event_id, change=body)

    async def record(request, store, purpose, body, key, old=None):
        actor, pool = await ctx(request, store, True)
        dumped = body.model_dump(mode='json')
        if not old: dumped['body'] = body_dump(body.body)
        elif body.change.replacement is not None: dumped['change']['replacement'] = body_dump(body.change.replacement)
        digest = fingerprint({'body': dumped, 'purpose': purpose, 'predecessor': str(old) if old else None})
        async with pool.acquire() as conn:
            async with conn.transaction():
                await ready(conn)
                await conn.execute('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', str(key))
                await lock_store(conn, store)
                previous = await mapping.replay(conn, 'observations', store, key, digest)
                if previous: return serial({'event': previous, 'replayed': True})
                await conn.execute('LOCK TABLE public.items,public.store_items,public.dishes,public.dish_lines,public.prep_items IN SHARE MODE')
                plan = await preview(conn, store, purpose, body.body if not old else None, old, body.change if old else None)
                if plan['reviewHash'] != body.expected_review_hash: raise HTTPException(409, 'Observation source/scope changed. Review a fresh preview.')
                return await persist(conn, store, plan, key, digest, actor)

    @router.post('/{store_id}/prep-count-zones')
    async def save_zone_layout(store_id: str, body: count_zones.ZoneLayoutIn, request: Request, idempotency_key: UUID = Header(...)):
        actor, pool = await ctx(request, store_id, True)
        async with pool.acquire() as conn:
            async with conn.transaction():
                await ready(conn)
                if not await count_zones.installed(conn): raise HTTPException(503, 'Prep count zones are awaiting schema setup')
                await lock_store(conn, store_id)
                return await count_zones.save_layout(conn, store_id, actor, body, idempotency_key, count_zones.layout_digest(body, actor))

    @router.post('/{store_id}/prep-observations/{purpose}')
    async def initial_record(store_id: str, purpose: PURPOSE, body: RecordIn, request: Request, idempotency_key: UUID = Header(...)):
        return await record(request, store_id, purpose, body, idempotency_key)

    @router.post('/{store_id}/prep-observations/{purpose}/{event_id}/changes')
    async def changed_record(store_id: str, purpose: PURPOSE, event_id: UUID, body: CorrectionIn, request: Request, idempotency_key: UUID = Header(...)):
        return await record(request, store_id, purpose, body, idempotency_key, event_id)
