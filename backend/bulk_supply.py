"""M3 Bulk supply (Jeff 2026-10-29): Bert's Bulk is made at Rudd's from Bert's own goods.
Bert's sends its Bulk count as a request (par minus on hand), Rudd's makes it in the Tuesday or
Friday run and signs off the amounts and packaging, sent and held at Rudd's for Bert's, and
Bert's manager accepts what arrived. There is one par per item for the owning store, met by its
stock wherever it is held: Bert's goods still at Rudd's are Bert's "Made, not received" stock
(bulk_not_received.py, Jeff 2026-12-24), so a request is par minus counted on site minus made and
not received. A shortfall stays open until a spot prep or the next run. migrations/20261030_bulk_supply.sql
enforces the same rules. No stock, purchase or accounting writes."""
from datetime import date
from decimal import Decimal
from typing import Literal
from uuid import UUID

from fastapi import Header, HTTPException, Request
from pydantic import AwareDatetime, Field, field_validator, model_validator
import bulk_not_received as not_received
import prep_count_checks as count_checks
import prep_day_tasks as day_tasks
import prep_mapping as mapping
import prep_observations as observations
import prep_planning as planning
from native_units import lock_store
from purchase_api import serial
from purchase_parser import fingerprint

# Requesting store -> the store whose Bulk kitchen makes its Bulk.
MAKERS = {'berts': 'rudds'}
QUANTITY = Field(ge=0, max_digits=28, decimal_places=12)


async def installed(conn):
    return await conn.fetchval("SELECT to_regclass('prep_inventory.bulk_requests') IS NOT NULL")


async def ready(conn):
    await day_tasks.ready(conn)
    if not await installed(conn): raise HTTPException(503, 'Bulk supply migration is awaiting setup')


def maker_for(store):
    if store not in MAKERS: raise HTTPException(422, 'This location makes its own Bulk')
    return MAKERS[store]


class SpotLine(mapping.Strict):
    product_id: UUID
    quantity: Decimal = mapping.POSITIVE
    reason: str = Field(min_length=1, max_length=2000)


class RequestIn(mapping.Strict):
    run_date: date
    kind: Literal['scheduled', 'spot']
    day_group: Literal['weekday', 'weekend'] | None = None
    count_event_id: UUID | None = None
    lines: list[SpotLine] = Field(default_factory=list, max_length=500)
    note: str = Field(min_length=1, max_length=2000)

    @model_validator(mode='after')
    def by_kind(self):
        if self.kind == 'scheduled':
            # The par group follows the run day (prep_day_tasks.bulk_day_group); the server sets it.
            if self.count_event_id is None or self.lines:
                raise ValueError('A scheduled request uses last night\'s count')
        else:
            if self.day_group is not None or self.count_event_id is not None or not self.lines:
                raise ValueError('A spot request lists the items and amounts needed')
            if len({l.product_id for l in self.lines}) != len(self.lines): raise ValueError('Request each item once')
            self.lines.sort(key=lambda l: str(l.product_id))
        return self


class RequestCommit(mapping.Strict):
    request: RequestIn
    expected_review_hash: str = Field(pattern=r'^[0-9a-f]{64}$')
    reviewed: Literal[True]


class StepLine(mapping.Strict):
    ordinal: int = Field(gt=0)
    base_quantity: Decimal = QUANTITY
    held_base_quantity: Decimal = Field(default=Decimal(0), ge=0, max_digits=28, decimal_places=12)
    packaging: str | None = Field(default=None, min_length=1, max_length=500)
    # On an acceptance: what was sent but is still at the maker. It stays made, not received; anything else missing is short.
    still_there_base_quantity: Decimal = Field(default=Decimal(0), ge=0, max_digits=28, decimal_places=12)

    @field_validator('base_quantity', 'held_base_quantity', 'still_there_base_quantity')
    @classmethod
    def finite(cls, value):
        if not value.is_finite(): raise ValueError('Use a finite decimal')
        return value


class StepIn(mapping.Strict):
    action: Literal['fulfill', 'accept', 'cancel']
    handoff: Literal['delivery', 'pickup'] | None = None
    lines: list[StepLine] = Field(default_factory=list, max_length=500)
    note: str = Field(min_length=1, max_length=2000)
    # The last count, when the delivery was already here for it, or when it wasn't (bulk_not_received.in_count).
    in_count_at: AwareDatetime | None = None
    not_in_count_at: AwareDatetime | None = None

    @model_validator(mode='after')
    def by_action(self):
        if (self.action == 'fulfill') != (self.handoff is not None): raise ValueError('Choose delivery or pickup when signing off what was sent')
        if self.action == 'cancel' and self.lines: raise ValueError('A cancellation has no amounts')
        if self.action != 'cancel' and not self.lines: raise ValueError('Sign off every requested item')
        if len({l.ordinal for l in self.lines}) != len(self.lines): raise ValueError('Sign off each item once')
        if self.action == 'accept' and any(l.packaging or l.held_base_quantity for l in self.lines): raise ValueError('Packaging and held amounts are signed off by the maker')
        if self.action != 'accept' and (self.in_count_at or self.not_in_count_at or any(l.still_there_base_quantity for l in self.lines)): raise ValueError('Only an acceptance says what is still there')
        if self.in_count_at and self.not_in_count_at: raise ValueError('It was in the count or it was not')
        self.lines.sort(key=lambda l: l.ordinal)
        return self

    def sent_as(self):
        """The body for the retry check, without the newer fields when they aren't used, so a save that was waiting for
        its answer when the app was updated is still the same save."""
        body = self.model_dump()
        for k in ('in_count_at', 'not_in_count_at'):
            if body[k] is None: del body[k]
        for l in body['lines']:
            if not l['still_there_base_quantity']: del l['still_there_base_quantity']
        return body


async def maker_released(conn, maker, run_date):
    if not await conn.fetchval("SELECT to_regclass('prep_inventory.execution_events') IS NOT NULL"): return False
    current = await day_tasks.latest(conn, maker, run_date, 'bulk')
    if not current: return False
    phase = await conn.fetchval("SELECT action FROM prep_inventory.execution_events WHERE list_id=$1 AND action IN ('release','reopen') ORDER BY revision DESC LIMIT 1", UUID(current['list_id']))
    return phase == 'release'


async def maker_products(conn, maker):
    """The maker's prepared items with an active to-par Bulk plan (so requests reach its run), by name."""
    rows = await conn.fetch('''SELECT p.id, p.identity_key, p.base_unit FROM prep_inventory.products p
        JOIN LATERAL (SELECT * FROM prep_inventory.planning_versions v WHERE v.product_id=p.id ORDER BY v.revision DESC LIMIT 1) v ON true
        WHERE p.store_id=$1 AND v.active AND v.track='bulk' AND v.schedule='daily' ''', maker)
    return {r['identity_key']: dict(r) for r in rows}


async def preview(conn, store, body):
    await ready(conn)
    maker = maker_for(store)
    if body.kind == 'scheduled':
        group = day_tasks.bulk_day_group(body.run_date)
        if group is None: raise HTTPException(422, 'Bulk runs are on Tuesday or Friday; send a spot request for another day')
        body.day_group = group  # Tuesday: weekday par; Friday: weekend par
    placed = await not_received.installed(conn)
    # Once made, not received is set up, a dated Bulk list no longer carries other stores' requests, so its release holds none back.
    if body.kind == 'scheduled' and not placed and await maker_released(conn, maker, body.run_date):
        raise HTTPException(409, "The maker already released this Bulk run; send a spot request instead")
    setup = await planning.setup(conn, store)
    products = {p['product_id']: p for p in setup['products']}
    profiles = {p['id']: p for p in setup['unitProfiles']}
    keys = {r['id']: r['identity_key'] for r in await conn.fetch('SELECT id::text, identity_key FROM prep_inventory.products WHERE store_id=$1', store)}
    made = await maker_products(conn, maker)
    plans = {p['product_id']: p for p in setup['plans'] if p['active'] and p['track'] == 'bulk'}
    lines, missing_count, not_made, missing_pars, uncounted, unsure = [], [], [], [], [], {}
    count, checks = None, []
    if body.kind == 'scheduled':
        available = await day_tasks.counts(conn, store, body.run_date, 'bulk')
        if not available or available[0]['id'] != body.count_event_id:
            raise HTTPException(409, 'Use the latest prep count from the night before the Bulk run')
        # Only which count was used: the making store must not see the requester's other prep counts.
        count = {k: available[0][k] for k in ('id', 'business_date', 'performed_at', 'timezone_name')}
        counted = {str(l['product_id']): l['base_quantity'] for l in await conn.fetch('SELECT product_id, base_quantity FROM prep_inventory.count_observations WHERE event_id=$1', body.count_event_id)}
        # Items the closer marked "can't count": named on the request but asked for nothing, so one missing
        # item never holds the rest. Any other missing item still stops the request.
        skipped = observations.not_counted(dict(available[0]))
        waiting = await not_received.for_need(conn, store, available[0]['performed_at'], body.run_date) if placed else {}
        unsure = await not_received.unsure(conn, store, available[0]['performed_at']) if placed else {}
        for p in sorted(plans.values(), key=lambda p: products[p['product_id']]['name'].casefold()):
            if p['schedule'] != 'daily': continue
            name = products[p['product_id']]['name']
            profile = profiles.get(p['unit_profile_id'])
            # The requester only needs its par and unit; the maker's recipe is what gets made.
            if not profile: raise HTTPException(409, f'Review the Bulk plan for {name} before requesting it')
            maker_item = made.get(keys[p['product_id']])
            if not maker_item or maker_item['base_unit'] != products[p['product_id']]['base_unit']: not_made.append(name); continue
            # The requester's own par mode: window (weekday/weekend par) or the sum of its daily pars.
            target = day_tasks.bulk_run_target(p, body.run_date, setup['bulk_par_mode'])
            if target is None: missing_pars.append(name); continue
            if p['product_id'] not in counted and p['product_id'] in skipped:
                uncounted.append({'product_id': p['product_id'], 'name': name, 'reason': skipped[p['product_id']]['reason']}); continue
            if p['product_id'] not in counted: missing_count.append(name); continue
            factor = Decimal(str(profile['base_units_per_source_unit']))
            on_hand, there = counted[p['product_id']], waiting.get(p['product_id'], Decimal(0))
            lines.append({'product_id': p['product_id'], 'maker_product_id': str(maker_item['id']), 'name': name,
                'base_unit': products[p['product_id']]['base_unit'], 'source_unit': profile['source_unit'],
                'planning_version_id': p['id'], 'factor': factor, 'target_par': target, 'counted_base_quantity': on_hand,
                **({'not_received_base_quantity': there} if placed else {}),
                'requested_base_quantity': max(mapping.times(target, factor) - on_hand - there, Decimal(0)), 'reason': None})
        checks = count_checks.before_prep(dict(available[0]), [l['product_id'] for l in lines])
    else:
        for l in body.lines:
            p = plans.get(str(l.product_id))
            name = products.get(str(l.product_id), {}).get('name', str(l.product_id))
            profile = profiles.get(p['unit_profile_id']) if p else None
            if not p or not profile: raise HTTPException(422, f'{name} has no Bulk plan here to request against')
            maker_item = made.get(keys[str(l.product_id)])
            if not maker_item or maker_item['base_unit'] != products[str(l.product_id)]['base_unit']: not_made.append(name); continue
            factor = Decimal(str(profile['base_units_per_source_unit']))
            lines.append({'product_id': str(l.product_id), 'maker_product_id': str(maker_item['id']), 'name': name,
                'base_unit': products[str(l.product_id)]['base_unit'], 'source_unit': profile['source_unit'],
                'planning_version_id': None, 'factor': None, 'target_par': None, 'counted_base_quantity': None,
                'requested_base_quantity': mapping.times(l.quantity, factor), 'reason': l.reason})
    if not_made: raise HTTPException(409, f"The maker has no active to-par Bulk plan for: {', '.join(not_made)}. Add one there (par can be 0) first.")
    if missing_pars: raise HTTPException(409, f"Enter daily pars for these Bulk items before requesting: {', '.join(missing_pars)}")
    if missing_count: raise HTTPException(409, f"Count these Bulk items before requesting; a missing count is not zero: {', '.join(missing_count)}")
    if not lines: raise HTTPException(409, 'No Bulk items to request')
    for n, line in enumerate(lines, 1): line['ordinal'] = n
    review = serial({'store_id': store, 'maker_store_id': maker, 'run_date': body.run_date, 'kind': body.kind,
        'inputs': body.model_dump(), **({'par_mode': setup['bulk_par_mode']} if body.kind == 'scheduled' else {}), 'count': count, 'lines': lines,
        **({'not_counted': uncounted} if uncounted else {}), **unsure})
    # The count's odd numbers are for whoever sends it to look at; they are no part of the request.
    return {'review': review, 'reviewHash': fingerprint(review).hex(), 'checks': checks}


async def lock_both(conn, store):
    for s in sorted({store, maker_for(store)}): await lock_store(conn, s)


async def send(pool, store, actor, body, key):
    digest = fingerprint(serial({'store': store, 'actor': actor, 'body': body.model_dump()}))
    async with pool.acquire() as conn, conn.transaction():
        await ready(conn); await lock_both(conn, store)
        prior = await conn.fetchrow('SELECT * FROM prep_inventory.bulk_requests WHERE request_key=$1', key)
        if prior:
            if prior['request_fingerprint'] != digest: raise HTTPException(409, 'Request key belongs to another Bulk request')
            return serial({'request_key': key, 'request': await one(conn, prior['id']), 'replayed': True})
        plan = await preview(conn, store, body.request)
        if plan['reviewHash'] != body.expected_review_hash: raise HTTPException(409, 'Pars, counts or the maker\'s plans changed. Review a fresh preview.')
        if body.request.kind == 'scheduled' and await conn.fetchval('''SELECT 1 FROM prep_inventory.bulk_requests r WHERE r.store_id=$1 AND r.run_date=$2 AND r.kind='scheduled'
            AND NOT EXISTS(SELECT 1 FROM prep_inventory.bulk_events e WHERE e.request_id=r.id AND e.action='cancel')''', store, body.request.run_date):
            raise HTTPException(409, 'This Bulk run already has a request from this store; cancel it before sending another')
        r = body.request
        ident = await conn.fetchval('''INSERT INTO prep_inventory.bulk_requests(store_id,maker_store_id,run_date,kind,day_group,count_event_id,note,actor,
            review_snapshot,request_key,request_fingerprint) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id''',
            store, maker_for(store), r.run_date, r.kind, r.day_group, r.count_event_id, r.note, actor, plan['review'], key, digest)
        for l in plan['review']['lines']:
            dec = lambda k: Decimal(l[k]) if l[k] is not None else None
            there = 'not_received_base_quantity' in l
            await conn.execute(f'''INSERT INTO prep_inventory.bulk_request_lines(request_id,store_id,maker_store_id,ordinal,product_id,maker_product_id,base_unit,
                planning_version_id,factor,target_par,counted_base_quantity,requested_base_quantity,reason{',not_received_base_quantity' if there else ''})
                VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13{',$14' if there else ''})''',
                ident, store, maker_for(store), l['ordinal'], UUID(l['product_id']), UUID(l['maker_product_id']), l['base_unit'],
                UUID(l['planning_version_id']) if l['planning_version_id'] else None, dec('factor'), dec('target_par'), dec('counted_base_quantity'),
                Decimal(l['requested_base_quantity']), l['reason'], *([Decimal(l['not_received_base_quantity'])] if there else []))
        return serial({'request_key': key, 'request': await one(conn, ident), 'replayed': False})


async def step(pool, store, request_id, actor, body, key):
    digest = fingerprint(serial({'store': store, 'request': request_id, 'actor': actor, 'body': body.sent_as()}))
    async with pool.acquire() as conn, conn.transaction():
        await ready(conn)
        parent = await conn.fetchrow('SELECT * FROM prep_inventory.bulk_requests WHERE id=$1 AND $2 IN (store_id, maker_store_id)', request_id, store)
        if not parent: raise HTTPException(404, 'Bulk request is not for this location')
        for s in sorted({parent['store_id'], parent['maker_store_id']}): await lock_store(conn, s)
        prior = await conn.fetchrow('SELECT * FROM prep_inventory.bulk_events WHERE request_key=$1', key)
        if prior:
            if prior['request_fingerprint'] != digest: raise HTTPException(409, 'Request key belongs to another Bulk sign-off')
            return serial({'request_key': key, 'request': await one(conn, request_id), 'replayed': True})
        done = {r['action'] for r in await conn.fetch('SELECT action FROM prep_inventory.bulk_events WHERE request_id=$1', request_id)}
        if 'cancel' in done: raise HTTPException(409, 'This Bulk request was cancelled')
        if body.action in done: raise HTTPException(409, 'This step was already signed off')
        if body.action == 'fulfill' and store != parent['maker_store_id']: raise HTTPException(403, 'Only the making store signs off what it sent')
        if body.action in ('accept', 'cancel') and store != parent['store_id']: raise HTTPException(403, 'Only the requesting store accepts or cancels its request')
        if body.action == 'accept' and 'fulfill' not in done: raise HTTPException(409, 'Nothing has been sent to accept yet')
        if body.action == 'cancel' and 'fulfill' in done: raise HTTPException(409, 'A request that was already sent cannot be cancelled')
        ordinals = [r['ordinal'] for r in await conn.fetch('SELECT ordinal FROM prep_inventory.bulk_request_lines WHERE request_id=$1 ORDER BY ordinal', request_id)]
        if body.action != 'cancel' and [l.ordinal for l in body.lines] != ordinals:
            raise HTTPException(422, 'Sign off every requested item, entering zero for any not sent or not received')
        if body.action == 'fulfill' and any(l.base_quantity + l.held_base_quantity > 0 and not l.packaging for l in body.lines):
            raise HTTPException(422, 'Sign off the packaging of each item made')
        said = {}
        if body.action == 'accept':
            signed = await conn.fetch('''SELECT l.ordinal, l.base_quantity, e.created_at FROM prep_inventory.bulk_event_lines l
                JOIN prep_inventory.bulk_events e ON e.id=l.event_id WHERE e.request_id=$1 AND e.action='fulfill' ''', request_id)
            sent = {r['ordinal']: r['base_quantity'] for r in signed}
            if any(l.base_quantity + l.still_there_base_quantity > sent.get(l.ordinal, 0) for l in body.lines): raise HTTPException(422, 'Accepted more than was sent')
            if await not_received.installed(conn):
                if any(l.base_quantity for l in body.lines):
                    said = {'arrived_at': await not_received.in_count(conn, store, body, signed[0]['created_at']), 'not_in_count_at': body.not_in_count_at}
            elif body.in_count_at or body.not_in_count_at or any(l.still_there_base_quantity for l in body.lines):
                raise HTTPException(503, "Made, not received isn't set up on this server yet")
        event = await conn.fetchval(f'''INSERT INTO prep_inventory.bulk_events(request_id,action,store_id,handoff,note,actor,request_key,request_fingerprint{''.join(',' + k for k in said)})
            VALUES($1,$2,$3,$4,$5,$6,$7,$8{''.join(f',${n}' for n in range(9, 9 + len(said)))}) RETURNING id''', request_id, body.action, store, body.handoff, body.note, actor, key, digest,
            *said.values())
        for l in body.lines:
            await conn.execute('INSERT INTO prep_inventory.bulk_event_lines(event_id,request_id,ordinal,base_quantity,held_base_quantity,packaging) VALUES($1,$2,$3,$4,$5,$6)',
                event, request_id, l.ordinal, l.base_quantity, l.still_there_base_quantity if body.action == 'accept' else l.held_base_quantity, l.packaging)
        return serial({'request_key': key, 'request': await one(conn, request_id), 'replayed': False})


async def one(conn, request_id):
    r = dict(await conn.fetchrow('SELECT * FROM prep_inventory.bulk_requests WHERE id=$1', request_id))
    lines = [dict(l) for l in await conn.fetch('SELECT * FROM prep_inventory.bulk_request_lines WHERE request_id=$1 ORDER BY ordinal', request_id)]
    events = [dict(e) for e in await conn.fetch("""SELECT id,action,store_id,handoff,note,actor,created_at,
        (to_jsonb(e)->>'arrived_at')::timestamptz AS arrived_at FROM prep_inventory.bulk_events e WHERE request_id=$1 ORDER BY created_at,id""", request_id)]
    amounts = {}
    for row in await conn.fetch('''SELECT e.action, l.ordinal, l.base_quantity, l.held_base_quantity, l.packaging FROM prep_inventory.bulk_event_lines l
        JOIN prep_inventory.bulk_events e ON e.id=l.event_id WHERE e.request_id=$1''', request_id):
        amounts[(row['action'], row['ordinal'])] = row
    reviewed = {l['ordinal']: l for l in r['review_snapshot']['lines']}
    for l in lines:
        sent, got = amounts.get(('fulfill', l['ordinal'])), amounts.get(('accept', l['ordinal']))
        l['name'] = reviewed[l['ordinal']]['name']; l['source_unit'] = reviewed[l['ordinal']]['source_unit']
        l['sent_base_quantity'] = sent['base_quantity'] if sent else None
        l['held_base_quantity'] = sent['held_base_quantity'] if sent else None
        l['packaging'] = sent['packaging'] if sent else None
        l['accepted_base_quantity'] = got['base_quantity'] if got else None
        l['still_there_base_quantity'] = got['held_base_quantity'] if got else None
        # What is still at the maker counts toward the owner's par (one par, any location).
        l['shortfall_base_quantity'] = max(l['requested_base_quantity'] - got['base_quantity'] - sent['held_base_quantity'] - got['held_base_quantity'], Decimal(0)) if got else None
    actions = [e['action'] for e in events]
    r['status'] = ('cancelled' if 'cancel' in actions else 'accepted' if 'accept' in actions else 'sent' if 'fulfill' in actions else 'requested')
    r['lines'] = lines; r['events'] = events
    del r['request_fingerprint']; del r['created_xid']
    return serial(r)


def open_shortfalls(requests):
    """What is still owed per store and item. A spot request covers what is already owed first:
    its delivery (sent + held) pays down earlier shortfalls, oldest first, and only the part of it
    asked beyond what was owed can add a new shortfall. A later scheduled run is par minus a fresh
    count, so it replaces what was owed with its own shortfall; an older run signed off late only
    pays down what is owed (its count is out of date)."""
    owed, latest_run = {}, {}
    # In the order deliveries were accepted, not the order requests were opened.
    accepted_at = lambda r: next((e['created_at'] for e in r.get('events', []) if e['action'] == 'accept'), r['created_at'])
    for r in sorted((r for r in requests if r['status'] == 'accepted'), key=lambda r: (accepted_at(r), r['id'])):
        for l in r['lines']:
            key = (r['store_id'], l['product_id'])
            supplied = Decimal(l['accepted_base_quantity'] or 0) + Decimal(l.get('held_base_quantity') or 0) + Decimal(l.get('still_there_base_quantity') or 0)
            newest = r.get('kind') != 'spot' and r['run_date'] >= latest_run.get(key, r['run_date'])
            if newest:
                latest_run[key] = r['run_date']
                owed[key] = []
                new = Decimal(l['shortfall_base_quantity'] or 0)
            elif r.get('kind') != 'spot':
                left = supplied
                for entry in owed.get(key, []):
                    paid = min(entry[1], left); entry[1] -= paid; left -= paid
                owed[key] = [e for e in owed.get(key, []) if e[1] > 0]
                new = Decimal(0)
            else:
                before = sum((e[1] for e in owed.get(key, [])), Decimal(0))
                left = supplied
                for entry in owed.get(key, []):
                    paid = min(entry[1], left); entry[1] -= paid; left -= paid
                owed[key] = [e for e in owed.get(key, []) if e[1] > 0]
                # Outstanding is now max(owed before, asked) - delivered; the old entries hold part of it.
                new = max(max(before, Decimal(l['requested_base_quantity'])) - supplied, Decimal(0)) - sum((e[1] for e in owed[key]), Decimal(0))
            if new > 0:
                owed.setdefault(key, []).append([{'request_id': r['id'], 'run_date': r['run_date'], 'store_id': r['store_id'], 'product_id': l['product_id'],
                    'name': l['name'], 'base_unit': l['base_unit']}, new])
    return [entry | {'shortfall_base_quantity': amount} for entries in owed.values() for entry, amount in entries]


async def read(conn, store, since, day=None):
    """day: also every request that belongs to that day (its run, or signed off or checked in on it, on the stores' own
    clock), however long ago its run was, for a report on a day gone by. Neither the window nor its limit drops one."""
    await ready(conn)
    # Closed history follows the window; anything still waiting on a step or still short stays listed.
    ids = [r['id'] for r in await conn.fetch('''SELECT r.id FROM prep_inventory.bulk_requests r WHERE $1 IN (r.store_id, r.maker_store_id) AND (r.run_date>=$2
        OR NOT EXISTS(SELECT 1 FROM prep_inventory.bulk_events e WHERE e.request_id=r.id AND e.action IN ('accept','cancel'))
        OR EXISTS(SELECT 1 FROM prep_inventory.bulk_request_lines q
            JOIN prep_inventory.bulk_event_lines a ON a.request_id=q.request_id AND a.ordinal=q.ordinal JOIN prep_inventory.bulk_events ae ON ae.id=a.event_id AND ae.action='accept'
            JOIN prep_inventory.bulk_event_lines f ON f.request_id=q.request_id AND f.ordinal=q.ordinal JOIN prep_inventory.bulk_events fe ON fe.id=f.event_id AND fe.action='fulfill'
            WHERE q.request_id=r.id AND a.base_quantity+a.held_base_quantity+f.held_base_quantity<q.requested_base_quantity))
        ORDER BY r.run_date DESC, r.created_at DESC LIMIT 500''', store, since)]
    on_day = {r['id'] for r in await conn.fetch('''SELECT r.id FROM prep_inventory.bulk_requests r WHERE $1 IN (r.store_id, r.maker_store_id) AND (r.run_date=$2
        OR EXISTS(SELECT 1 FROM prep_inventory.bulk_events e WHERE e.request_id=r.id AND e.action IN ('fulfill','accept')
            AND e.created_at >= $2::date::timestamp AT TIME ZONE $3 AND e.created_at < ($2::date + 1)::timestamp AT TIME ZONE $3))''', store, day, not_received.ZONE)} if day else set()
    loaded = {i: await one(conn, i) for i in dict.fromkeys([*ids, *on_day])}
    # A short request is closed by a delivery accepted after it, whatever that request's own date.
    short = [r['id'] for r in loaded.values() if r['status'] == 'accepted' and any(Decimal(l['shortfall_base_quantity'] or 0) > 0 for l in r['lines'])]
    if short:
        for (i,) in await conn.fetch('''SELECT DISTINCT r.id FROM prep_inventory.bulk_requests r JOIN prep_inventory.bulk_events e ON e.request_id=r.id AND e.action='accept'
            WHERE $1 IN (r.store_id, r.maker_store_id) AND e.created_at>=(SELECT min(created_at) FROM prep_inventory.bulk_events
            WHERE action='accept' AND request_id=ANY($2::uuid[]))''', store, [UUID(i) for i in short]):
            if i not in loaded: loaded[i] = await one(conn, i)
    owed = open_shortfalls(list(loaded.values()))
    owed_ids = {o['request_id'] for o in owed}
    shown = sorted((r for r in loaded.values() if r['run_date'] >= since.isoformat() or r['status'] in ('requested', 'sent') or r['id'] in owed_ids or UUID(r['id']) in on_day),
        key=lambda r: (r['run_date'], r['created_at']), reverse=True)
    return serial({'store_id': store, 'day': day, 'maker_store_id': MAKERS.get(store), 'makes_for': sorted(s for s, m in MAKERS.items() if m == store),
        'requests': shown, 'open_shortfalls': owed, 'made_not_received': await not_received.read(conn, store, day=day)})


async def requested_for_run(conn, maker, run_date):
    """Other stores' live scheduled requests for the maker's dated Bulk list: {maker product id: base amount}. None are
    on it once made, not received is set up: they are made from the Bulk prep sheet and signed off to their store, and
    a dated list records the maker's own production (Jeff 2026-12-24)."""
    if not await installed(conn): return None
    if await not_received.installed(conn): return {}
    rows = await conn.fetch('''SELECT l.maker_product_id::text AS product_id, sum(l.requested_base_quantity) AS amount FROM prep_inventory.bulk_request_lines l
        JOIN prep_inventory.bulk_requests r ON r.id=l.request_id WHERE r.maker_store_id=$1 AND r.run_date=$2 AND r.kind='scheduled'
        AND NOT EXISTS(SELECT 1 FROM prep_inventory.bulk_events e WHERE e.request_id=r.id AND e.action='cancel') GROUP BY l.maker_product_id''', maker, run_date)
    return {r['product_id']: r['amount'] for r in rows}


def install_routes(router, context):
    @router.get('/{store_id}/bulk-supply')
    async def read_supply(store_id: str, request: Request, since: date, day: date | None = None):
        _, pool = await context(request, store_id)
        async with pool.acquire() as conn, conn.transaction(isolation='repeatable_read', readonly=True): return await read(conn, store_id, since, day)

    # Who may request, sign off and accept Bulk: backend/positions.py (Jeff 2026-10-30).
    @router.post('/{store_id}/bulk-requests/preview')
    async def preview_request(store_id: str, body: RequestIn, request: Request):
        _, pool = await context(request, store_id, True, require='bulk_request')
        async with pool.acquire() as conn, conn.transaction(isolation='repeatable_read', readonly=True): return await preview(conn, store_id, body)

    @router.post('/{store_id}/bulk-requests')
    async def send_request(store_id: str, body: RequestCommit, request: Request, idempotency_key: UUID = Header(...)):
        actor, pool = await context(request, store_id, True, require='bulk_request')
        return await send(pool, store_id, actor, body, idempotency_key)

    @router.post('/{store_id}/bulk-requests/{request_id}/steps')
    async def sign_step(store_id: str, request_id: UUID, body: StepIn, request: Request, idempotency_key: UUID = Header(...)):
        actor, pool = await context(request, store_id, True, require='bulk_fulfill' if body.action == 'fulfill' else 'bulk_request')
        return await step(pool, store_id, request_id, actor, body, idempotency_key)

    # The owner's managers receive or throw out what is still at the Bulk kitchen, as they accept a delivery.
    @router.post('/{store_id}/bulk-held-moves')
    async def move_held(store_id: str, body: not_received.MoveIn, request: Request, idempotency_key: UUID = Header(...)):
        actor, pool = await context(request, store_id, True, require='bulk_request')
        return await not_received.save(pool, store_id, actor, body, idempotency_key)
