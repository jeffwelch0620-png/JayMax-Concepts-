"""Count a missed item the next morning (Jeff 2026-12-22), without a whole new count.

A closer can mark an item "can't count" (prep_observations.NotCounted). The next morning a manager counts just
that item, and the server saves it as a correction of last night's count: the lines, places, time and people
already on the count are carried over exactly as saved, and only the missed items get a line. So whatever reads
last night's count reads the new number too, and nothing else about it moves. The database holds a correction to
the same rule (migrations/20261223_count_missed_items.sql)."""
import copy
from datetime import datetime, timedelta, timezone
from typing import Literal
from uuid import UUID
from zoneinfo import ZoneInfo

from fastapi import Header, HTTPException, Request
from pydantic import AwareDatetime, Field
import prep_batches as batches
import prep_count_checks as count_checks
import prep_count_zones as count_zones
import prep_day_tasks as day_tasks
import prep_mapping as mapping
import prep_observations as observations
from native_units import lock_store
from purchase_api import serial
from purchase_parser import fingerprint


class MissedIn(mapping.Strict):
    counted_at: AwareDatetime
    lines: list[observations.CountLine] = Field(min_length=1, max_length=500)
    note: str = Field(min_length=1, max_length=1500)
    answers: list[count_checks.Answer] = Field(default_factory=list, max_length=1000)


class MissedRecordIn(mapping.Strict):
    missed: MissedIn
    expected_review_hash: str = Field(pattern=r'^[0-9a-f]{64}$')
    reviewed: Literal[True]


def now(): return datetime.now(timezone.utc)


async def installed(conn):
    """migrations/20261223_count_missed_items.sql: a correction may add items its count names as not counted."""
    return bool(await conn.fetchval("""SELECT position('not_counted' in p.prosrc) > 0 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='prep_inventory' AND p.proname='seal_observation'"""))


async def saved_count(conn, store, event_id):
    """The current record of the count, when an item can still be added to it."""
    await observations.ready(conn)
    if not await installed(conn): raise HTTPException(503, 'Counting a missed item the next morning is awaiting setup')
    old = await observations.predecessor(conn, store, 'count', event_id)
    today = now().astimezone(ZoneInfo(old['timezone_name'])).date()
    if today > old['business_date'] + timedelta(days=1):
        raise HTTPException(409, "Only last night's count can be added to. Count the item tonight.")
    if await conn.fetchval("SELECT to_regclass('prep_inventory.opening_decisions') IS NOT NULL") and await conn.fetchval('''SELECT EXISTS(SELECT 1
            FROM prep_inventory.opening_decisions d WHERE d.count_id=$1 AND d.kind='initial' AND NOT EXISTS(SELECT 1 FROM prep_inventory.opening_decisions n WHERE n.predecessor_id=d.id))''', event_id):
        # Production follows the reviewed opening count, so replacing it would stop the next entry.
        raise HTTPException(409, "This is the store's opening count, so nothing can be added to it. Count the item tonight.")
    return old


async def count_layout(conn, store, old):
    """The zone layout the count was taken on; None for a count of item totals only."""
    layout_id = old['review_snapshot'].get('zone_layout_id')
    return await count_zones.get_layout(conn, store, UUID(layout_id)) if layout_id else None


async def flow_of(conn, store, product_id):
    if not await conn.fetchval("SELECT to_regclass('prep_inventory.planning_versions') IS NOT NULL"): return None
    return await conn.fetchval('SELECT track FROM prep_inventory.planning_versions WHERE store_id=$1 AND product_id=$2 ORDER BY revision DESC LIMIT 1', store, product_id)


async def bulk_status(conn, store, old):
    """Where the store's Bulk request for the run after this count stands, or None. A request already sent keeps the
    count it was sent with, so it does not pick up a number added later."""
    if not await conn.fetchval("SELECT to_regclass('prep_inventory.bulk_requests') IS NOT NULL"): return None
    return await conn.fetchval('''SELECT CASE WHEN EXISTS(SELECT 1 FROM prep_inventory.bulk_events e WHERE e.request_id=r.id AND e.action='fulfill') THEN 'sent' ELSE 'requested' END
        FROM prep_inventory.bulk_requests r WHERE r.store_id=$1 AND r.run_date=$2 AND r.kind='scheduled'
        AND NOT EXISTS(SELECT 1 FROM prep_inventory.bulk_events e WHERE e.request_id=r.id AND e.action='cancel')''', store, old['business_date'] + timedelta(days=1))


async def waiting(conn, store, old, layout):
    """Each item the count names as not counted: whether it can be counted now, and what to leave out of the number."""
    out, bulk = [], await conn.fetchval("SELECT to_regclass('prep_inventory.bulk_event_lines') IS NOT NULL")
    cooks = await conn.fetchval("SELECT to_regclass('prep_inventory.staff_production_submissions') IS NOT NULL")
    held = await conn.fetchval("SELECT to_regclass('prep_inventory.bulk_held_moves') IS NOT NULL")
    placed, track, newest = count_zones.placements(layout) if layout else None, (old['review_snapshot'].get('body') or {}).get('track'), {}
    for item in old['review_snapshot'].get('not_counted') or []:
        product = UUID(item['product_id']); flow = track or await flow_of(conn, store, product)
        if flow not in newest: newest[flow] = (await day_tasks.counts(conn, store, old['business_date'] + timedelta(days=1), flow))[0]['id']
        blocked = note = None; first = False
        if newest[flow] != old['id']: blocked = 'a newer count is in use'
        elif placed is not None and item['product_id'] not in placed: blocked = "it was given its place after last night's count"
        # On the shelf now, but not when the rest of this was counted.
        elif await conn.fetchval('''SELECT EXISTS(SELECT 1 FROM prep_inventory.batch_events e WHERE e.store_id=$1 AND e.product_id=$2 AND e.kind<>'void'
                AND e.performed_at>$3 AND NOT EXISTS(SELECT 1 FROM prep_inventory.batch_events n WHERE n.predecessor_id=e.id))''', store, product, old['performed_at']):
            blocked = 'more of it was made since the count'
        elif bulk and not held and await conn.fetchval('''SELECT EXISTS(SELECT 1 FROM prep_inventory.bulk_events e JOIN prep_inventory.bulk_event_lines x ON x.event_id=e.id
                JOIN prep_inventory.bulk_request_lines l ON l.request_id=x.request_id AND l.ordinal=x.ordinal
                WHERE l.store_id=$1 AND l.product_id=$2 AND e.action='accept' AND e.created_at>$3 AND x.base_quantity>0)''', store, product, old['performed_at']):
            blocked = 'more of it was checked in since the count'
        # Made, not received (bulk_not_received.py): the request takes off what came after the count, so this number leaves
        # it out; a delivery it takes as counted has to be checked in first, which asks whether it was here.
        elif held and await conn.fetchval('SELECT EXISTS(SELECT 1 FROM prep_inventory.bulk_not_received($3) WHERE store_id=$1 AND product_id=$2 AND waiting>0 AND signed_at<=$3)', store, product, old['performed_at']):
            blocked, first = "a Bulk delivery of it isn't checked in yet", True
        elif held and await conn.fetchval('''SELECT EXISTS(SELECT 1 FROM prep_inventory.bulk_not_received($3) WHERE store_id=$1 AND product_id=$2
                AND for_need>movable+CASE WHEN signed_at>$3 THEN waiting ELSE 0 END)''', store, product, old['performed_at']):
            note = 'Some of it came in from the Bulk kitchen after that count. Leave that out of the number.'
        elif bulk and await conn.fetchval('''SELECT EXISTS(SELECT 1 FROM prep_inventory.bulk_events e JOIN prep_inventory.bulk_event_lines x ON x.event_id=e.id
                JOIN prep_inventory.bulk_request_lines l ON l.request_id=x.request_id AND l.ordinal=x.ordinal WHERE l.store_id=$1 AND l.product_id=$2 AND e.action='fulfill' AND x.base_quantity>0
                AND NOT EXISTS(SELECT 1 FROM prep_inventory.bulk_events d WHERE d.request_id=e.request_id AND d.action IN ('accept','cancel')))''', store, product):
            note = "A Bulk delivery of it isn't checked in yet. Leave that delivery out of the number."
        elif cooks and await conn.fetchval('''SELECT EXISTS(SELECT 1 FROM prep_inventory.staff_production_submissions s JOIN prep_inventory.day_tasks t ON t.id=s.task_id
                WHERE s.store_id=$1 AND t.product_id=$2 AND s.kind='submit' AND s.recorded_at>$3
                AND NOT EXISTS(SELECT 1 FROM prep_inventory.staff_production_submissions n WHERE n.predecessor_id=s.id)
                AND NOT EXISTS(SELECT 1 FROM prep_inventory.staff_production_decisions d WHERE d.submission_id=s.id))''', store, product, old['performed_at']):
            note = 'A cook reported making more, and it is waiting to be accepted. Leave what was made out of the number.'
        out.append({**item, 'track': flow, 'blocked': blocked, 'note': note, **({'check_in_first': True} if first else {})})
    return out


async def read(conn, store, event_id):
    """What the screen needs: the missed items, on the layout the count was taken on, in the units they have now."""
    old = await saved_count(conn, store, event_id); layout = await count_layout(conn, store, old)
    items = await waiting(conn, store, old, layout); mine = {i['product_id'] for i in items if not i['blocked']}
    full = await observations.setup(conn, store); track = (old['review_snapshot'].get('body') or {}).get('track')
    layout = layout or full['zoneLayout']
    products = [p for p in full['products'] if p['product_id'] in mine]
    return serial({'store_id': store, 'event_id': event_id, 'business_date': old['business_date'], 'track': track, 'items': items, 'products': products,
        'profiles': [u for u in full['profiles'] if u['product_version_id'] in {p['id'] for p in products}], 'policy': full['policy'],
        'zoneLayout': layout and {**layout, 'zones': [{**z, 'product_ids': [p for p in z['product_ids'] if p in mine]} for z in layout['zones']]},
        # An item moved to another flow since the count is still on this one's.
        'tracks': {p: track for p in mine} if track else None,
        'lastCounts': {k: v for k, v in full['lastCounts'].items() if k in mine}, 'pars': {k: v for k, v in full['pars'].items() if k in mine},
        'possible': {k: v for k, v in full['possible'].items() if k in mine}, 'keepsAnswers': full['keepsAnswers']})


async def preview(conn, store, event_id, missed):
    old = await saved_count(conn, store, event_id); layout = await count_layout(conn, store, old); saved = old['review_snapshot']
    at = missed.counted_at.astimezone(ZoneInfo(old['timezone_name']))
    if missed.counted_at > now() + timedelta(minutes=5):
        raise HTTPException(422, "This device's clock is ahead. Set it to the right time, then save again.")
    if missed.counted_at < old['performed_at']: raise HTTPException(422, "This device's clock is behind last night's count. Set it to the right time, then save again.")
    items = {i['product_id']: i for i in await waiting(conn, store, old, layout)}
    placed = count_zones.placements(layout) if layout else None
    added, refused = {}, []
    for l in missed.lines:
        product = await mapping.current_product(conn, store, l.product_version_id); ident = str(product['product_id'])
        if ident not in items: raise HTTPException(422, f"{product['name']} already has a number on this count, or isn't on it")
        if ident in added: raise HTTPException(422, 'Count each prepared identity once')
        added[ident] = None
        if items[ident]['blocked']: refused.append(f"{product['name']} ({items[ident]['blocked']})"); continue
        if placed is not None and l.zones is None: raise HTTPException(422, f"Enter one quantity (0 if empty) for each zone of {product['name']}")
        if placed is None and l.zones is not None: l = await as_total(conn, store, product, l)
        added[ident] = (l, await observations.resolve_line(conn, store, l, placed))
    if refused:
        raise HTTPException(409, f"Count {'it' if len(refused) == 1 else 'these'} tonight instead: {'; '.join(refused)}. Mark {'it' if len(refused) == 1 else 'them'} as Can't count to save the rest.")

    # Everything already on the count, exactly as saved, with the new items added.
    p = copy.deepcopy(saved)
    new = [observations.saved_line(0, x) for _, x in added.values()]
    if layout: p['zones'] = {**p['zones'], **{k: x['zones'] for k, (_, x) in added.items()}}
    observations.plain_numbers(new, [p['zones'][k] for k in added] if layout else [])
    p['lines'] = [{**l, 'line_number': n} for n, l in enumerate(sorted([*p['lines'], *new], key=lambda l: str(l['product_id'])), 1)]
    p['scope'] = sorted([*p['scope'], *added])
    p['definitions'] = sorted([*p.get('definitions', []), *({k: v for k, v in x.items() if k != 'zones'} for _, x in added.values())], key=lambda d: str(d['product']['product_id']))
    p['body']['lines'] = [*p['body']['lines'], *(observations.line_dump(l.model_dump(mode='json')) for l, _ in added.values())]
    # What was asked about the items added now goes beside what the closer was asked last night.
    called = {k: items[k]['name'] for k in added}
    checks = count_checks.with_possible(count_checks.kept(missed.answers, new, called), new, called, await count_checks.most_or_none(conn, store, count_checks.night_of(missed.counted_at, old['timezone_name'])))
    if checks:
        p['checks'] = sorted([*(p.get('checks') or []), *checks], key=lambda c: (c['product_id'], c['asked']))
    if missed.answers:
        p['body']['answers'] = [*(p['body'].get('answers') or []), *count_checks.dump({'answers': [a.model_dump(mode='json') for a in missed.answers]})['answers']]
    gone = {i['product_version_id'] for k, i in items.items() if k in added}
    for part, keep in ((p, lambda n: n['product_id'] not in added), (p['body'], lambda n: n['product_version_id'] not in gone)):
        left = [n for n in part.get('not_counted') or [] if keep(n)]
        if left: part['not_counted'] = left
        else: part.pop('not_counted', None)
    names = ', '.join(sorted(items[k]['name'] for k in added))
    p['counted_later'] = [*(p.get('counted_later') or []), *({'product_id': k, 'name': items[k]['name'], 'was': items[k]['reason'], 'counted_at': at.isoformat()} for k in sorted(added))]
    p.update(kind='replacement', predecessor_id=event_id, root_id=old['root_id'], revision=old['revision'] + 1,
             reason=f'Counted the next morning ({at:%Y-%m-%d %H:%M}): {names}. {missed.note}'[:2000])
    p = serial(p)
    status = await bulk_status(conn, store, old) if any(items[k]['track'] == 'bulk' for k in added) else None
    return {'review': p, 'reviewHash': fingerprint(p).hex(), 'bulkRequest': status}


async def as_total(conn, store, product, l):
    """A count of item totals only (one corrected on the older screen) takes the item's places as one total in its unit."""
    profile = await mapping.current_profile(conn, store, l.profile_id, l.product_version_id)
    parts = []
    for z in l.zones:
        unit = await mapping.current_profile(conn, store, z.profile_id, l.product_version_id) if z.profile_id else profile
        parts.append(mapping.times(z.quantity, unit['base_units_per_source_unit']))
    if not parts: raise HTTPException(422, f"Enter a quantity for {product['name']}")
    return observations.CountLine(product_version_id=l.product_version_id, profile_id=l.profile_id, evidence=l.evidence,
                                  quantity=count_zones.in_line_unit(product['name'], batches.exact_sum(parts), profile))


def install_routes(router, context):
    path = '/{store_id}/prep-observations/count/{event_id}/missed'

    async def ctx(request, store, write=False):
        actor, pool = await context(request, store, write)
        # For managers and owners: a night manager's PIN session reaches the count sheet only.
        if str(actor).startswith('member:'): raise HTTPException(403, 'Signed-in staff can use the employee screens only')
        if not observations.enabled(): raise HTTPException(503, 'Prep waste and physical counts are awaiting enablement')
        return actor, pool

    @router.get(path)
    async def get_missed(store_id: str, event_id: UUID, request: Request):
        _, pool = await ctx(request, store_id)
        async with pool.acquire() as conn, conn.transaction(isolation='repeatable_read', readonly=True):
            return await read(conn, store_id, event_id)

    @router.post(path + '/preview')
    async def preview_missed(store_id: str, event_id: UUID, body: MissedIn, request: Request):
        _, pool = await ctx(request, store_id, True)
        async with pool.acquire() as conn, conn.transaction(isolation='repeatable_read', readonly=True):
            return await preview(conn, store_id, event_id, body)

    @router.post(path)
    async def save_missed(store_id: str, event_id: UUID, body: MissedRecordIn, request: Request, idempotency_key: UUID = Header(...)):
        actor, pool = await ctx(request, store_id, True)
        dumped = body.model_dump(mode='json'); count_checks.dump(dumped['missed'])
        digest = fingerprint({'body': dumped, 'kind': 'missed_count', 'predecessor': str(event_id)})
        async with pool.acquire() as conn, conn.transaction():
            await observations.ready(conn)
            await conn.execute('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', str(idempotency_key))
            await lock_store(conn, store_id)
            previous = await mapping.replay(conn, 'observations', store_id, idempotency_key, digest)
            if previous: return serial({'event': previous, 'replayed': True})
            plan = await preview(conn, store_id, event_id, body.missed)
            if plan['reviewHash'] != body.expected_review_hash: raise HTTPException(409, 'Something changed since this was checked. Save again.')
            return await observations.persist(conn, store_id, plan, idempotency_key, digest, actor)
