"""Raw waste intake and its review queue (Jeff 2026-12-21).

The Staff Companion's server sends each waste entry to one route. The entry waits, exactly as it was
logged, until a manager reviews it: they match it to an Inventory item and a measured amount, which
records waste through the existing waste observations, or close it with a reason. Receiving an entry
changes no stock, count, par or cost.

The Companion holds an intake key, never a staff or manager login. The key opens only the intake route
(it is not a session token, so every other route refuses it), and it can only add entries: it reads
nothing back and changes nothing. The server keeps the key's SHA-256, not the key.

Most entries start as a photo, with the item and amount blank until somebody fills them in (Jay 2026-12-23).
So an entry may arrive with no details, and sending it again with the same ID fills in what was still blank.
A detail that already has a value is never changed.

migrations/20261222_waste_reports.sql holds the tables; docs/WASTE_INTAKE.md is the sender's contract.
"""
import hashlib
import hmac
import os
import re
import time
from collections import deque
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
from typing import Literal
from urllib.parse import urlsplit
from uuid import UUID
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Header, HTTPException, Request
from fastapi.responses import JSONResponse
from pydantic import AwareDatetime, Field, ValidationError, field_validator, model_validator

import prep_mapping as mapping
import prep_observations as observations
from native_units import lock_store
from order_calendar import DEFAULT_ZONE
from purchase_api import serial
from purchase_parser import fingerprint

PATH = '/api/pg/waste-intake'        # server.py lets this one path past the session check; the key guards it
SOURCE = 'staff_companion'
PERMISSION = 'review_waste'
MAX_BYTES = 16 * 1024
PER_MINUTE = 120
EARLY = timedelta(minutes=15)        # a sender's clock may run a little ahead
OLDEST = timedelta(days=90)
WAITING_LIMIT = 200
DETAILS = ('item', 'amount', 'unit', 'reason', 'note', 'photo_ref')   # what an entry may leave blank and fill in later
KEY = re.compile(r'[A-Za-z0-9_-]{40,200}')
DIGEST = re.compile(r'[0-9a-f]{64}')
_recent = deque()


class EntryIn(mapping.Strict):
    """One waste entry as the Companion logged it. Free text stays as typed."""
    entry_id: str = Field(pattern=r'^[A-Za-z0-9][A-Za-z0-9._:-]{7,99}$')
    store: Literal['berts', 'rudds', 'papa']
    logged_at: AwareDatetime
    logged_by: str = Field(min_length=1, max_length=120)
    item: str | None = Field(None, max_length=200)
    amount: Decimal | None = Field(None, gt=0, lt=1000000, max_digits=18, decimal_places=6)
    unit: str | None = Field(None, max_length=40)
    reason: str | None = Field(None, max_length=200)
    note: str | None = Field(None, max_length=2000)
    photo_ref: str | None = Field(None, max_length=500)

    @field_validator(*DETAILS, mode='before')
    @classmethod
    def blank(cls, value):
        return None if isinstance(value, str) and not value.strip() else value

    @field_validator('logged_by', 'item', 'unit', 'reason', 'note')
    @classmethod
    def plain(cls, value):
        if value and any(ord(c) < 32 and c not in '\n\r\t' for c in value): raise ValueError('Use plain text')
        return value

    @field_validator('photo_ref')
    @classmethod
    def private_reference(cls, value):
        """The sender's photo ID, or its https address without a query: an address that carries its own
        access (a signed or public link) would let anyone who reads the queue pass the photo on."""
        if not value: return None
        if not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._:/~-]{0,499}', value) or ('://' in value and not value.startswith('https://')):
            raise ValueError('Send a photo ID or a plain https address with no query')
        return value

    @field_validator('logged_at')
    @classmethod
    def recent(cls, value):
        now = datetime.now(timezone.utc)
        if value > now + EARLY: raise ValueError('The logged time is in the future')
        if value < now - OLDEST: raise ValueError('The logged time is more than 90 days ago')
        return value.astimezone(timezone.utc)


class ReviewIn(mapping.Strict):
    """The report as the reviewer saw it: its latest review, and how many times details were added."""
    expected_revision: int = Field(ge=0)
    expected_details: int = Field(ge=0)


class RecordIn(ReviewIn):
    """The reviewer's match: the same measured waste form and review hash the waste journal uses."""
    body: observations.WasteIn
    expected_review_hash: str = Field(pattern=r'^[0-9a-f]{64}$')
    reviewed: Literal[True]


class DecisionIn(ReviewIn):
    decision: Literal['closed', 'reopened']
    close_reason: Literal['duplicate', 'already_recorded', 'not_waste', 'not_enough_detail'] | None = None
    note: str = Field(min_length=1, max_length=2000)

    @model_validator(mode='after')
    def reason_when_closing(self):
        if (self.decision == 'closed') != (self.close_reason is not None): raise ValueError('Give a reason when closing a report, and only then')
        return self


def enabled():
    return os.getenv('WASTE_INTAKE_ENABLED', 'false').strip().lower() == 'true'


def key_accepted(authorization, configured):
    """Whether the header carries the intake key. `configured` holds one SHA-256 hex digest, or two
    separated by a comma while the key is being replaced. No usable digest means no key is accepted."""
    if not (authorization or '').startswith('Bearer '): return False
    key = authorization[len('Bearer '):].strip()
    if not KEY.fullmatch(key): return False
    given = hashlib.sha256(key.encode()).hexdigest()
    known = [d.strip().lower() for d in (configured or '').split(',')]
    return any([hmac.compare_digest(given, d) for d in known if DIGEST.fullmatch(d)])


def within_rate(now=None):
    now = time.monotonic() if now is None else now
    while _recent and now - _recent[0] >= 60: _recent.popleft()
    if len(_recent) >= PER_MINUTE: return False
    _recent.append(now)
    return True


async def read_entry(request):
    """The request body, read only up to the size limit."""
    raw = b''
    async for chunk in request.stream():
        raw += chunk
        if len(raw) > MAX_BYTES: raise HTTPException(413, 'A waste entry is text only and at most 16 KB; send a photo reference, not the photo')
    try:
        return EntryIn.model_validate_json(raw)
    except ValidationError as error:
        # Field names and reasons only: never echo what was sent.
        raise HTTPException(422, [{'field': '.'.join(str(p) for p in e['loc']) or 'entry', 'msg': e['msg']}
                                  for e in error.errors(include_url=False, include_input=False, include_context=False)]) from None


async def ready(conn):
    if not await conn.fetchval("SELECT to_regclass('prep_inventory.waste_report_reviews') IS NOT NULL"):
        raise HTTPException(503, 'The waste intake is awaiting schema setup')


async def store_zone(conn, store):
    return await conn.fetchval('SELECT timezone_name FROM prep_inventory.batch_policies WHERE store_id=$1', store) or DEFAULT_ZONE


async def hold_entry(conn, entry_id):
    """One step at a time on an entry: details never arrive in the middle of its review."""
    await conn.execute('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', f'waste-intake:{SOURCE}:{entry_id}')


async def receive(pool, entry):
    """Keep one entry, or fill in what an entry already kept still has blank. A resend with nothing new
    answers with the one already kept, however late it comes. Returns (whether it is new, the answer)."""
    async with pool.acquire() as conn, conn.transaction():
        await ready(conn)
        await hold_entry(conn, entry.entry_id)
        row = await conn.fetchrow(f'SELECT r.id, r.entry_id, r.store_id, r.logged_at, r.logged_by, r.received_at, {NOW} FROM {REPORT} WHERE r.source=$1 AND r.entry_id=$2', SOURCE, entry.entry_id)
        added, created = [], row is None
        if row:
            sent = {name: getattr(entry, name) for name in DETAILS if getattr(entry, name) is not None}
            differs = [name for name, same in (('store', row['store_id'] == entry.store), ('logged_at', row['logged_at'] == entry.logged_at),
                                               ('logged_by', row['logged_by'] == entry.logged_by)) if not same]
            differs += [name for name, value in sent.items() if row[name] is not None and row[name] != value]
            if differs: raise HTTPException(409, f"This entry ID was already received with a different {', '.join(differs)}; what was sent first is kept")
            added = [name for name in sent if row[name] is None]
            if added:
                await conn.execute('''INSERT INTO prep_inventory.waste_report_details(report_id,revision,item,amount,unit,reason,note,photo_ref)
                    VALUES($1,$2,$3,$4,$5,$6,$7,$8)''', row['id'], row['details'] + 1, *(sent[name] if name in added else None for name in DETAILS))
        else:
            zone = await store_zone(conn, entry.store)
            row = await conn.fetchrow('''INSERT INTO prep_inventory.waste_reports(source,entry_id,store_id,logged_at,business_date,timezone_name,logged_by,
                    item,amount,unit,reason,note,photo_ref) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING *''',
                SOURCE, entry.entry_id, entry.store, entry.logged_at, entry.logged_at.astimezone(ZoneInfo(zone)).date(), zone, entry.logged_by,
                entry.item, entry.amount, entry.unit, entry.reason, entry.note, entry.photo_ref)
    return created, {'entry_id': row['entry_id'], 'store': row['store_id'], 'received_at': serial(row['received_at']), 'replayed': not created and not added, 'added': added}


def photo_url(ref):
    """The photo's address, only when it is on the Companion's own host (WASTE_INTAKE_PHOTO_HOST). It opens
    with the reviewer's Companion sign-in; anything else is shown as a plain reference."""
    host = os.getenv('WASTE_INTAKE_PHOTO_HOST', '').strip().lower()
    if not ref or not host or not ref.startswith('https://'): return None
    return ref if urlsplit(ref).netloc.lower() == host else None


# A report's details as they stand now. Each one is filled once (the database refuses a second value), so
# max() over the later rows is simply the row that filled it.
REPORT = f'''prep_inventory.waste_reports r
    CROSS JOIN LATERAL (SELECT count(*)::int AS details, {', '.join(f'max({name}) AS {name}' for name in DETAILS)}
        FROM prep_inventory.waste_report_details x WHERE x.report_id=r.id) d'''
NOW = 'd.details, ' + ', '.join(f'coalesce(r.{name}, d.{name}) AS {name}' for name in DETAILS)
# Not reviewed, reopened, its record voided, or closed for too little detail and more has come since.
IS_WAITING = '''(v.decision IS NULL OR v.decision='reopened' OR (v.decision='recorded' AND o.kind='void')
    OR (v.close_reason='not_enough_detail' AND d.details > v.details_seen))'''
# Each report with its latest review and the waste record that review saved, as it stands now.
REPORTS = f'''SELECT r.id, r.entry_id, r.store_id, r.logged_at, r.business_date, r.timezone_name, r.logged_by, r.received_at, {NOW},
        coalesce(v.revision, 0) AS revision, v.decision, v.close_reason, v.note AS review_note, v.reviewed_by, v.reviewed_at,
        v.observation_id, {IS_WAITING} AS waiting, coalesce(d.details > v.details_seen, false) AS details_after_review,
        o.kind AS record_kind, o.base_unit AS record_unit, o.review_snapshot AS record
    FROM {REPORT}
    LEFT JOIN LATERAL (SELECT * FROM prep_inventory.waste_report_reviews x WHERE x.report_id=r.id ORDER BY x.revision DESC LIMIT 1) v ON true
    LEFT JOIN LATERAL (SELECT * FROM prep_inventory.observations x WHERE x.root_id=v.observation_id ORDER BY x.revision DESC LIMIT 1) o ON true
    WHERE r.store_id=$1'''


def shown(row):
    r = dict(row)
    kind, saved = r.pop('record_kind'), r.pop('record') or {}
    unit = r.pop('record_unit')
    r['state'] = 'waiting' if r.pop('waiting') else r['decision']
    r['record_voided'] = kind == 'void'
    source = saved.get('source') or {}
    r['recorded'] = {'name': (source.get('raw') or source.get('product') or {}).get('name'), 'quantity': saved.get('baseQuantity'),
                     'unit': unit, 'category': (saved.get('body') or {}).get('category')} if r['state'] == 'recorded' else None
    r['photo_url'] = photo_url(r['photo_ref'])
    r['logged_at_local'] = r['logged_at'].astimezone(ZoneInfo(r['timezone_name'])).isoformat()
    return serial(r)


async def report(conn, store, report_id):
    row = await conn.fetchrow(f'{REPORTS} AND r.id=$2', store, report_id)
    if not row: raise HTTPException(404, 'This waste report is not at this location')
    return shown(row)


async def listing(conn, store, day=None):
    """What waits for review, oldest first; or everything logged on one day, with its outcome (the daily waste log)."""
    await ready(conn)
    waiting = await conn.fetchval(f'SELECT count(*) FROM ({REPORTS} AND {IS_WAITING}) q', store)
    rows = (await conn.fetch(f'{REPORTS} AND r.business_date=$2 ORDER BY r.logged_at, r.id', store, day) if day
            else await conn.fetch(f'{REPORTS} AND {IS_WAITING} ORDER BY r.logged_at, r.id LIMIT {WAITING_LIMIT}', store))
    return {'store': store, 'day': day.isoformat() if day else None, 'waiting': waiting, 'reports': [shown(r) for r in rows]}


async def begin(conn, store, report_id, key, digest, seen, needs):
    """Locks and checks every review step shares. Returns (earlier answer to this same request, report)."""
    await ready(conn)
    await conn.execute('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', str(key))
    await lock_store(conn, store)
    prior = await conn.fetchrow('SELECT * FROM prep_inventory.waste_report_reviews WHERE request_key=$1', key)
    if prior:
        if prior['request_fingerprint'] != digest: raise HTTPException(409, 'Request key belongs to another review')
        return True, await report(conn, store, prior['report_id'])
    await hold_entry(conn, (await report(conn, store, report_id))['entry_id'])
    current = await report(conn, store, report_id)
    if (current['revision'], current['details'], current['state']) != (seen.expected_revision, seen.expected_details, needs):
        raise HTTPException(409, 'This waste report changed since you opened it. Refresh and look again.')
    return False, current


async def add_review(conn, current, decision, note, actor, key, digest, observation=None, close_reason=None):
    await conn.execute('''INSERT INTO prep_inventory.waste_report_reviews(report_id,store_id,revision,details_seen,decision,observation_id,close_reason,note,
            reviewed_by,request_key,request_fingerprint) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)''', UUID(current['id']), current['store_id'],
        current['revision'] + 1, current['details'], decision, observation, close_reason, note, actor, key, digest)


async def record(pool, store, report_id, body, actor, key):
    """Match a waiting report to an item and a measured amount: one transaction saves the waste record and the review."""
    digest = fingerprint({'waste_report': str(report_id), 'actor': actor, 'body': body.model_dump(mode='json')})
    async with pool.acquire() as conn, conn.transaction():
        replayed, current = await begin(conn, store, report_id, key, digest, body, 'waiting')
        if replayed: return {'report': current, 'replayed': True}
        if body.body.business_date.isoformat() != current['business_date']:
            raise HTTPException(422, 'Keep the day this waste was logged on, so the daily log stays right')
        if await mapping.replay(conn, 'observations', store, key, digest): raise HTTPException(409, 'Request key belongs to another record')
        await conn.execute('LOCK TABLE public.items,public.store_items,public.dishes,public.dish_lines,public.prep_items IN SHARE MODE')
        plan = await observations.preview(conn, store, 'waste', body.body)
        if plan['reviewHash'] != body.expected_review_hash: raise HTTPException(409, 'The item or its stock changed. Review a fresh preview.')
        saved = await observations.persist(conn, store, plan, key, digest, actor)
        await add_review(conn, current, 'recorded', body.body.note, actor, key, digest, observation=UUID(saved['event']['id']))
        return {'report': await report(conn, store, report_id), 'replayed': False}


async def decide(pool, store, report_id, body, actor, key):
    digest = fingerprint({'waste_report': str(report_id), 'actor': actor, 'body': body.model_dump(mode='json')})
    async with pool.acquire() as conn, conn.transaction():
        replayed, current = await begin(conn, store, report_id, key, digest, body, 'waiting' if body.decision == 'closed' else 'closed')
        if replayed: return {'report': current, 'replayed': True}
        await add_review(conn, current, body.decision, body.note, actor, key, digest, close_reason=body.close_reason)
        return {'report': await report(conn, store, report_id), 'replayed': False}


def create_router(pool_factory, store_check, authorize):
    router = APIRouter()

    @router.post(PATH)
    async def intake(request: Request):
        if not enabled(): raise HTTPException(503, 'The waste intake is awaiting enablement')
        if not key_accepted(request.headers.get('authorization'), os.getenv('WASTE_INTAKE_KEY_SHA256', '')):
            raise HTTPException(401, 'A valid intake key is required')
        if not within_rate(): raise HTTPException(429, 'Too many waste entries at once. Send this one again in a minute.', headers={'Retry-After': '60'})
        created, result = await receive(pool_factory(), await read_entry(request))
        return JSONResponse(result, status_code=201 if created else 200)

    def reviewer(request, store, write):
        store_check(store)
        actor = authorize(request, store, write, PERMISSION)
        if not enabled(): raise HTTPException(503, 'The waste intake is awaiting enablement')
        return actor

    @router.get('/api/pg/waste-reports/{store}')
    async def list_reports(store: str, request: Request, day: date | None = None):
        reviewer(request, store, False)
        async with pool_factory().acquire() as conn, conn.transaction(isolation='repeatable_read', readonly=True):
            return await listing(conn, store, day)

    @router.post('/api/pg/waste-reports/{store}/{report_id}/record')
    async def record_report(store: str, report_id: UUID, body: RecordIn, request: Request, idempotency_key: UUID = Header(...)):
        actor = reviewer(request, store, True)
        if not observations.enabled(): raise HTTPException(503, 'Prep waste and physical counts are awaiting enablement')
        return await record(pool_factory(), store, report_id, body, actor, idempotency_key)

    @router.post('/api/pg/waste-reports/{store}/{report_id}/decisions')
    async def decide_report(store: str, report_id: UUID, body: DecisionIn, request: Request, idempotency_key: UUID = Header(...)):
        return await decide(pool_factory(), store, report_id, body, reviewer(request, store, True), idempotency_key)

    return router
