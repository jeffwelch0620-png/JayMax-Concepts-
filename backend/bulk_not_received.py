"""Made, not received (Jeff 2026-12-24): what the Bulk kitchen signed off for another store and that store hasn't
received yet. It is the owner's stock in a place of its own, never the kitchen's, so Bert's reads 2 buckets in its
walk-in and 1 made, not received. Nobody counts it: it is worked out from the sign-offs, made (sent + held) less what
was received or thrown out, by prep_inventory.bulk_not_received (migrations/20261224_made_not_received.sql), which the
database's own request check reads too. The owner receives held stock in parts, any amount, any number of times; from
day 7 it no longer counts toward need and asks to be thrown out, but nothing removes it by itself. Until that migration
is applied everything reads and saves as before. No stock, purchase or accounting writes."""
from datetime import datetime, timedelta
from decimal import Decimal
from typing import Literal
from uuid import UUID
from zoneinfo import ZoneInfo

from fastapi import HTTPException
from pydantic import AwareDatetime, Field, model_validator
import prep_mapping as mapping
from native_units import lock_store
from purchase_api import serial
from purchase_parser import fingerprint

ZONE = 'America/New_York'  # all three stores
RECENT = timedelta(days=7)
REASONS = Literal['past_date', 'spoiled', 'missing', 'other']


class HeldLine(mapping.Strict):
    request_id: UUID
    ordinal: int = Field(gt=0)
    base_quantity: Decimal = mapping.POSITIVE


class MoveIn(mapping.Strict):
    action: Literal['received', 'thrown_out', 'taken_back']
    lines: list[HeldLine] = Field(default_factory=list, max_length=500)
    move_id: UUID | None = None                  # the record to take back
    reason: REASONS | None = None
    # The last count, when it was already here for it: the count has it, so it must not count twice. Or the last count,
    # when it wasn't. One of them is needed when that count came after the sign-off (in_count).
    in_count_at: AwareDatetime | None = None
    not_in_count_at: AwareDatetime | None = None
    note: str | None = Field(default=None, min_length=1, max_length=2000)

    @model_validator(mode='after')
    def by_action(self):
        if (self.action == 'taken_back') != (self.move_id is not None): raise ValueError('Choose the record to take back')
        if (self.action == 'taken_back') == bool(self.lines): raise ValueError('List what was received or thrown out')
        if (self.action == 'thrown_out') != (self.reason is not None): raise ValueError('Say why it was thrown out')
        if (self.in_count_at or self.not_in_count_at) and self.action != 'received': raise ValueError('Only received stock can be in a count')
        if self.in_count_at and self.not_in_count_at: raise ValueError('It was in the count or it was not')
        if len({(l.request_id, l.ordinal) for l in self.lines}) != len(self.lines): raise ValueError('List each item made once')
        self.lines.sort(key=lambda l: (str(l.request_id), l.ordinal))
        return self


async def installed(conn):
    return await conn.fetchval("SELECT to_regclass('prep_inventory.bulk_held_moves') IS NOT NULL")


async def for_need(conn, store, counted_at, run_date):
    """What the store had made and not received as of a count, per item, in base units, for a run: anything received
    after the count is still in it, because the count hasn't got it, and nothing on day 7 or later that day is."""
    rows = await conn.fetch('''SELECT product_id::text AS product_id, sum(for_need) AS amount FROM prep_inventory.bulk_not_received($2)
        WHERE store_id=$1 AND last_day>$3 GROUP BY product_id''', store, counted_at, run_date)
    return {r['product_id']: r['amount'] for r in rows if r['amount']}


async def last_count(conn, store):
    """When the store's Bulk was last counted: a whole-store count or a Bulk one."""
    return await conn.fetchval('''SELECT max(o.performed_at) FROM prep_inventory.observations o WHERE o.store_id=$1 AND o.purpose='count' AND o.kind<>'void'
        AND coalesce(o.review_snapshot->'body'->>'track','bulk')='bulk' AND NOT EXISTS(SELECT 1 FROM prep_inventory.observations c WHERE c.predecessor_id=o.id)''', store)


async def in_count(conn, store, body, signed_at):
    """When stock got here that the last count already has, or None when it came after that count. A count taken after
    the sign-off may or may not have it, so then the answer is needed, about that count: a guess would take the stock
    off the store's need twice, or not at all."""
    last, said = await last_count(conn, store), body.in_count_at or body.not_in_count_at
    if said and said != last: raise HTTPException(409, 'There is a newer count now. Refresh and choose again.')
    if last and last >= signed_at:
        if not said: raise HTTPException(409, 'There was a count after this was made. Refresh, then say whether it was already here for it.')
        return body.in_count_at
    if body.in_count_at: raise HTTPException(422, 'It was signed off after the last count, so that count does not have it.')
    return None


async def unsure(conn, store, counted_at):
    """Items signed off before the count that nobody said weren't in it, for the screens to name: they are taken as
    counted. not_checked_in: the delivery is still to be checked in. taken_as_counted: it was checked in or received
    after that count, which may have been typed in later."""
    rows = await conn.fetch(f'''SELECT DISTINCT {item_name('n')}, n.waiting>0 AS waiting FROM prep_inventory.bulk_not_received($2) n
        WHERE n.store_id=$1 AND n.unsure>0 ORDER BY 1''', store, counted_at)
    found = {k: [r['name'] for r in rows if r['waiting'] == w] for k, w in (('not_checked_in', True), ('taken_as_counted', False))}
    return {k: v for k, v in found.items() if v}


def item_name(l):
    return f"""coalesce((SELECT v.name FROM prep_inventory.product_versions v WHERE v.product_id={l}.product_id ORDER BY v.revision DESC LIMIT 1), 'An item no longer on the list') AS name"""


# The unit the owner's par is in, for showing amounts; base units when the item has no plan.
UNIT = '''LEFT JOIN LATERAL (SELECT u.source_unit, u.base_units_per_source_unit AS factor FROM prep_inventory.planning_versions p
    JOIN prep_inventory.unit_profiles u ON u.id=p.unit_profile_id WHERE p.product_id=n.product_id ORDER BY p.revision DESC LIMIT 1) u ON true'''


async def lots(conn, store, today, side='store_id'):
    """What is made and not received now, oldest first: the store's own, or with side='maker_store_id' what this
    kitchen is holding for other stores (on no list of its own stock)."""
    if side not in ('store_id', 'maker_store_id'): raise ValueError(side)
    rows = await conn.fetch(f'''SELECT n.request_id, n.ordinal, n.store_id, n.maker_store_id, n.product_id, n.base_unit, n.packaging, n.made_on, n.last_day,
            n.signed_at, n.movable AS movable_base_quantity, n.waiting AS waiting_base_quantity, {item_name('n')}, u.source_unit, u.factor
        FROM prep_inventory.bulk_not_received(NULL) n {UNIT} WHERE n.{side}=$1 AND n.movable+n.waiting>0 ORDER BY n.made_on, name, n.request_id, n.ordinal''', store)
    return [{**dict(r), 'day': (today - r['made_on']).days + 1, 'past_date': today >= r['last_day']} for r in rows]


async def recent_moves(conn, store, since): return await moves(conn, store, 'm.recorded_at>=$2', since, 'LIMIT 100')


async def day_moves(conn, store, day):
    """All that was received from the hold or thrown out on that day, on the stores' own clock."""
    return await moves(conn, store, f"m.performed_at >= $2::date::timestamp AT TIME ZONE '{ZONE}' AND m.performed_at < ($2::date + 1)::timestamp AT TIME ZONE '{ZONE}'", day)


async def moves(conn, store, which, value, limit=''):
    rows = await conn.fetch(f'''SELECT m.id, m.request_id, m.ordinal, n.product_id, m.action, m.base_quantity, m.reason, m.performed_at, m.recorded_at, m.note, m.actor, n.base_unit,
            {item_name('n')}, u.source_unit, u.factor FROM prep_inventory.bulk_held_moves m
        JOIN prep_inventory.bulk_request_lines n ON n.request_id=m.request_id AND n.ordinal=m.ordinal {UNIT}
        WHERE m.store_id=$1 AND {which} AND m.action<>'taken_back' AND NOT EXISTS(SELECT 1 FROM prep_inventory.bulk_held_moves b WHERE b.takes_back=m.id)
        ORDER BY m.recorded_at DESC, name {limit}''', store, value)
    return [dict(r) for r in rows]


async def read(conn, store, now=None, day=None):
    """For the Bulk and Stock pages; None until the migration is applied. day: also that day's moves, for the Daily report."""
    if not await installed(conn): return None
    now = now or datetime.now(ZoneInfo(ZONE)); today = now.astimezone(ZoneInfo(ZONE)).date()
    return serial({'today': today, 'last_count_at': await last_count(conn, store), 'lots': await lots(conn, store, today),
                   'holding': await lots(conn, store, today, 'maker_store_id'), 'recent': await recent_moves(conn, store, now - RECENT),
                   **({'on_day': await day_moves(conn, store, day)} if day else {})})


async def save(pool, store, actor, body, key):
    digest = fingerprint(serial({'store': store, 'actor': actor, 'body': body.model_dump()}))
    async with pool.acquire() as conn, conn.transaction():
        if not await installed(conn): raise HTTPException(503, "Receiving held Bulk isn't set up on this server yet")
        makers = {r['maker_store_id'] for r in await conn.fetch('SELECT DISTINCT maker_store_id FROM prep_inventory.bulk_requests WHERE store_id=$1', store)}
        for s in sorted(makers | {store}): await lock_store(conn, s)  # as a Bulk request does, so its amounts can't move under it
        prior = await conn.fetchrow('SELECT request_fingerprint FROM prep_inventory.bulk_held_moves WHERE request_key=$1 LIMIT 1', key)
        if prior:
            if prior['request_fingerprint'] != digest: raise HTTPException(409, 'Request key belongs to another save')
            return {'request_key': str(key), 'store_id': store, 'made_not_received': await read(conn, store), 'replayed': True}
        if body.action == 'taken_back':
            old = await conn.fetchrow('''SELECT m.*, EXISTS(SELECT 1 FROM prep_inventory.bulk_held_moves b WHERE b.takes_back=m.id) AS gone
                FROM prep_inventory.bulk_held_moves m WHERE m.id=$1 AND m.store_id=$2 AND m.action<>'taken_back' ''', body.move_id, store)
            if not old: raise HTTPException(404, 'That record is not for this location')
            if old['gone']: raise HTTPException(409, 'That was already taken back')
            moves = [(old['request_id'], old['ordinal'], old['base_quantity'], None)]
        else:
            open_lots = {(r['request_id'], r['ordinal']): r for r in await conn.fetch(
                f"SELECT n.*, {item_name('n')} FROM prep_inventory.bulk_not_received(NULL) n WHERE n.store_id=$1", store)}
            moves = []
            for l in body.lines:
                lot = open_lots.get((l.request_id, l.ordinal))
                if not lot: raise HTTPException(404, 'That was not made for this location')
                if l.base_quantity > lot['movable']:
                    raise HTTPException(409, f"{lot['name']}: more than is left there. Refresh to see what is left"
                        + (', and check in the delivery that is waiting first.' if lot['waiting'] else '.'))
                moves.append((l.request_id, l.ordinal, l.base_quantity, await in_count(conn, store, body, lot['signed_at']) if body.action == 'received' else None))
        for request_id, ordinal, amount, at in moves:
            await conn.execute('''INSERT INTO prep_inventory.bulk_held_moves(request_id,ordinal,store_id,action,base_quantity,reason,takes_back,performed_at,note,actor,request_key,
                request_fingerprint,not_in_count_at) VALUES($1,$2,$3,$4,$5,$6,$7,coalesce($8,clock_timestamp()),$9,$10,$11,$12,$13)''',
                request_id, ordinal, store, body.action, amount, body.reason, body.move_id, at, body.note, actor, key, digest, body.not_in_count_at)
        return {'request_key': str(key), 'store_id': store, 'made_not_received': await read(conn, store), 'replayed': False}
