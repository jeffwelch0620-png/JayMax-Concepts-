"""What the prep tablet entered on the Bulk prep sheet (Jeff 2026-12-22).

A prep tablet's own name and PIN opens the sheet for the kitchen that makes the Bulk (staff_login.prep_sheet_request)
and says how much of each line was made and, when it is short, why. An entry is a note for the manager: it changes no
counts, stock or production. The manager's sheet starts on these amounts, and the manager still saves the kitchen's own
production and signs off the other store's share, exactly as before. The newest entry for a line is the one that shows.
migrations/20261224_bulk_sheet_entries.sql holds the table; until it is applied the sheet reads as before and takes no
entries.
"""
from datetime import date, datetime
from decimal import ROUND_CEILING, ROUND_HALF_UP, Decimal
from typing import Literal
from uuid import UUID

from fastapi import Header, HTTPException, Request
from pydantic import Field, model_validator

import prep_mapping as mapping
import staff_login
from native_units import lock_store
from purchase_api import serial
from purchase_parser import fingerprint


class EntryIn(mapping.Strict):
    line_store_id: str = Field(min_length=1, max_length=40)
    product_id: UUID
    # Batches of the recipe; pieces items (steaks and chops) in the line's par unit, as on the manager's sheet.
    made_in: Literal['batches', 'par_unit'] = 'batches'
    batch_base_yield: Decimal | None = Field(default=None, gt=0, max_digits=28, decimal_places=12)
    made: Decimal = Field(ge=0, max_digits=28, decimal_places=12)
    reason: str | None = Field(default=None, min_length=1, max_length=300)

    @model_validator(mode='after')
    def whole(self):
        if not self.made.is_finite(): raise ValueError('Use a finite decimal')
        if self.made_in == 'batches' and self.batch_base_yield is None: raise ValueError('Send the batch size shown on the sheet')
        if self.reason is not None and not self.reason.strip(): raise ValueError('Say why it came up short')
        return self


async def installed(conn):
    return bool(await conn.fetchval("SELECT to_regclass('prep_inventory.bulk_sheet_entries') IS NOT NULL"))


async def latest(conn, store, day):
    """The newest entry for each line of the run, by (store the line is for, product)."""
    rows = await conn.fetch('''SELECT DISTINCT ON (e.line_store_id, e.product_id) e.line_store_id, e.product_id, e.request_id, e.made_in, e.batch_base_yield,
            e.made, e.planned, e.reason, e.recorded_at, m.name AS entered_by
        FROM prep_inventory.bulk_sheet_entries e JOIN public.staff_members m ON m.id=e.staff_member_id
        WHERE e.store_id=$1 AND e.run_date=$2 ORDER BY e.line_store_id, e.product_id, e.recorded_at DESC, e.id''', store, day)
    return {(r['line_store_id'], str(r['product_id'])): dict(r) for r in rows}


async def attach(conn, store, day, sheet):
    """Adds each line's newest entry to the sheet. An entry made for a request that was since cancelled and sent
    again stays off, because it answered other amounts."""
    sheet['entries_ready'] = await installed(conn)
    if not sheet['entries_ready']: return sheet
    found = await latest(conn, store, day)
    for section in sheet['sections']:
        request = str((section.get('request') or {}).get('id') or '') or None
        for line in section['lines']:
            e = found.get((section['store_id'], str(line['product_id'])))
            if e and (str(e['request_id']) if e['request_id'] else None) == request:
                line['entry'] = serial({k: e[k] for k in ('made_in', 'batch_base_yield', 'made', 'planned', 'reason', 'recorded_at', 'entered_by')})
    return sheet


async def saved_products(conn, store, day):
    """The kitchen's own items a manager already recorded production for on the run day."""
    import prep_progress  # prep_progress reads this sheet
    return sorted(await prep_progress.production(conn, store, day))


def to_make(line, made_in):
    """How many the sheet asks for, in what the entry is in: whole batches, or the pieces needed (steaks and chops),
    never the batches those pieces are cut from."""
    if line['batches'] is None: return None
    if made_in == 'batches': return Decimal(str(line['batches']))
    if line['need_base_quantity'] is None or not line['factor']: return None
    # To six places first, as the screen does (planOf in BulkPrepSheet.js), so both ask for the same number.
    pieces = (Decimal(str(line['need_base_quantity'])) / Decimal(str(line['factor']))).quantize(Decimal('0.000001'), rounding=ROUND_HALF_UP)
    return pieces.to_integral_value(rounding=ROUND_CEILING)


def check_line(sheet, body, saved):
    """The sheet line an entry is for, or why it can't be entered."""
    section = next((s for s in sheet['sections'] if s['store_id'] == body.line_store_id), None)
    line = next((l for l in (section or {}).get('lines', []) if str(l['product_id']) == str(body.product_id)), None)
    if not line: raise HTTPException(404, "That item isn't on this run's Bulk prep sheet. Reload the sheet")
    name = line['name']
    if section['kind'] == 'made_for':
        status = (section['request'] or {}).get('status')
        if status is None: raise HTTPException(409, "That store hasn't sent its Bulk request for this run yet")
        if status != 'requested': raise HTTPException(409, f'{name}: your manager already signed this off. Tell them about any change')
    elif str(body.product_id) in saved:
        raise HTTPException(409, f'{name}: your manager already saved this. Tell them about any change')
    if body.made_in == 'par_unit':
        if not line['source_unit']: raise HTTPException(409, f'{name}: its unit needs review before you can enter it')
    elif line['batch_base_yield'] is None:
        raise HTTPException(409, f'{name}: its recipe needs review before you can enter it')
    elif Decimal(str(line['batch_base_yield'])) != body.batch_base_yield:
        raise HTTPException(409, f'{name}: the batch size changed. Reload the sheet and check what you made')
    planned = to_make(line, body.made_in)
    if planned is not None and body.made < planned and not body.reason: raise HTTPException(422, f'{name}: say why it came up short')
    return section, line, planned


async def enter(pool, store, day, actor, body, key):
    import bulk_prep_sheet as sheet  # bulk_prep_sheet attaches these entries
    if not str(actor).startswith('member:'): raise HTTPException(403, 'Sign in with your own name and PIN to enter what you made')
    member = UUID(str(actor).removeprefix('member:'))
    if day > datetime.now(staff_login.STORE_ZONE).date(): raise HTTPException(422, "Enter what you made on the day of the run")
    digest = fingerprint(serial({'store': store, 'day': day, 'member': member, 'body': body.model_dump(mode='json')}))
    async with pool.acquire() as conn, conn.transaction():
        if not await installed(conn): raise HTTPException(503, "Entering what you made isn't set up yet. Tell your manager")
        await conn.execute('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', str(key))
        prior = await conn.fetchrow('SELECT id, request_fingerprint FROM prep_inventory.bulk_sheet_entries WHERE request_key=$1', key)
        if prior:
            if prior['request_fingerprint'] != digest: raise HTTPException(409, 'Request key belongs to another entry')
            return {'id': str(prior['id']), 'replayed': True}
        await lock_store(conn, store)
        section, _, planned = check_line(await sheet.read(conn, store, day), body, await saved_products(conn, store, day))
        ident = await conn.fetchval('''INSERT INTO prep_inventory.bulk_sheet_entries(store_id,run_date,line_store_id,product_id,request_id,made_in,batch_base_yield,
                made,planned,reason,staff_member_id,request_key,request_fingerprint) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id''',
            store, day, body.line_store_id, body.product_id, UUID(str(section['request']['id'])) if section['request'] else None, body.made_in, body.batch_base_yield,
            body.made, planned, body.reason.strip() if body.reason else None, member, key, digest)
        return {'id': str(ident), 'replayed': False}


def install_routes(router, context):
    @router.post('/{store_id}/bulk-prep-sheet/{day}/entries')
    async def post_entry(store_id: str, day: date, body: EntryIn, request: Request, idempotency_key: UUID = Header(...)):
        actor, pool = await context(request, store_id, True)
        return await enter(pool, store_id, day, actor, body, idempotency_key)
