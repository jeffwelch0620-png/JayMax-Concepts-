"""Dough Bot (Jeff 2026-12-25): dough balls needed by size and day at Rudd's and Papa's, and what to mix today for which
day, from Toast sales. Everything it shows is provisional: it sets no par, makes no prep list and changes no stock.
The math is dough_plan.py. Bert's is on hold (Jeff 2026-12-25: "hold on that. We can start on Rudds first").

Owners and the Operations & Integration Lead only, while Jeff tests it (positions.py set_pars).

A store's numbers (closed days, buffers, rest and toss times, weights, balls per tray) are typed on the page and kept in
prep_inventory.dough_settings, never in the code. One that isn't set shows as missing and what needs it is left out.
Until migrations/20261226_dough_bot.sql is applied the page shows what sales say and can't save.
"""
import os
from datetime import date, datetime, timedelta
from decimal import Decimal
from typing import Annotated, Literal
from uuid import UUID
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Header, HTTPException, Request
from pydantic import Field, model_validator

import analytics
import dough_plan
import prep_mapping as mapping
import toast_sales
from order_calendar import DEFAULT_ZONE
from purchase_api import serial
from purchase_parser import fingerprint

PERMISSION = 'par'               # server.py reads it as set_pars
STORES = ('rudds', 'papa')
HISTORY = timedelta(days=70)     # 8 weeks of open days, with room for holidays; the Toast door gives 100
LOOK_BACK = timedelta(days=28)   # the lists of what was counted and what wasn't, and the earliest day that can be opened
OPEN_ORDERS = 10                 # a handful of catering orders on a closed day isn't an open day, unless someone says it was
PAR_BACK = timedelta(days=56)    # days missing or left out are named this far back, since a par looks at 8 weeks
OLDEST_LOT = timedelta(days=14)
SETTINGS, COUNTS = 'prep_inventory.dough_settings', 'prep_inventory.dough_counts'

Balls = Annotated[int, Field(ge=0, le=5000)]
Percent = Annotated[Decimal, Field(ge=0, le=300, max_digits=6, decimal_places=2, allow_inf_nan=False)]
Hours = Annotated[int, Field(ge=1, le=336)]
Ounces = Annotated[Decimal, Field(gt=0, le=20000, max_digits=9, decimal_places=3, allow_inf_nan=False)]
Tray = Annotated[int, Field(ge=1, le=500)]
Name = Literal['closed_weekdays', 'buffer_percent', 'ahead_percent', 'min_rest_hours', 'best_until_hours', 'toss_hours',
               'small_oz', 'large_oz', 'batch_oz', 'small_per_tray', 'large_per_tray']


class DayIn(mapping.Strict):
    """A day that isn't like its weekday: closed, open on a closed weekday, or with its own expected sales."""
    date: date
    closed: bool = False
    small: Balls | None = None
    large: Balls | None = None
    note: str = Field(default='', max_length=200)

    @model_validator(mode='after')
    def one_or_the_other(self):
        if self.closed and (self.small is not None or self.large is not None): raise ValueError('A closed day sells nothing')
        return self


class SettingsIn(mapping.Strict):
    closed_weekdays: list[Annotated[int, Field(ge=0, le=6)]] | None = Field(default=None, max_length=6)   # Monday is 0
    buffer_percent: Percent | None = None
    ahead_percent: Percent | None = None
    min_rest_hours: Hours | None = None
    best_until_hours: Hours | None = None
    toss_hours: Hours | None = None
    small_oz: Ounces | None = None
    large_oz: Ounces | None = None
    batch_oz: Ounces | None = None
    small_per_tray: Tray | None = None
    large_per_tray: Tray | None = None
    days: list[DayIn] = Field(default_factory=list, max_length=60)
    approved: list[Name] = Field(default_factory=list)

    @model_validator(mode='after')
    def together(self):
        if self.closed_weekdays is not None and len(set(self.closed_weekdays)) != len(self.closed_weekdays): raise ValueError('List each closed day once')
        if len({d.date for d in self.days}) != len(self.days): raise ValueError('List each date once')
        if len(set(self.approved)) != len(self.approved) or any(getattr(self, n) is None for n in self.approved): raise ValueError('Only a value that is set can be approved')
        times = [t for t in (self.min_rest_hours, self.best_until_hours, self.toss_hours) if t is not None]
        if times != sorted(times): raise ValueError('Dough rests first, is at its best next and is tossed last')
        return self


class SettingsChange(mapping.Strict):
    expected_revision: int = Field(ge=0)
    settings: SettingsIn


class LotIn(mapping.Strict):
    mixed_on: date
    small: Balls
    large: Balls


class CountIn(mapping.Strict):
    expected_revision: int = Field(ge=0)
    day: date
    lots: list[LotIn] = Field(min_length=1, max_length=14)

    @model_validator(mode='after')
    def dated(self):
        if len({lot.mixed_on for lot in self.lots}) != len(self.lots): raise ValueError('List each mixing day once')
        if any(not self.day - OLDEST_LOT <= lot.mixed_on < self.day for lot in self.lots): raise ValueError('Count dough mixed before today, in the last two weeks')
        return self


def enabled(): return os.getenv('DOUGH_BOT_ENABLED', 'false').strip().lower() == 'true'


async def installed(conn):
    """Also false for a login that wasn't given the tables, so the page still opens."""
    return bool(await conn.fetchval("""SELECT CASE WHEN coalesce(has_schema_privilege(to_regnamespace('prep_inventory'), 'USAGE'), false)
        THEN (SELECT coalesce(bool_and(coalesce(has_table_privilege(to_regclass(t), 'SELECT') AND has_table_privilege(to_regclass(t), 'INSERT'), false)), false) FROM unnest($1::text[]) t)
        ELSE false END""", [SETTINGS, COUNTS]))


async def saved_settings(conn, store):
    return await conn.fetchrow(f'SELECT * FROM {SETTINGS} WHERE store_id=$1 ORDER BY revision DESC LIMIT 1', store)


async def saved_count(conn, store, day):
    return await conn.fetchrow(f'SELECT * FROM {COUNTS} WHERE store_id=$1 AND count_date=$2 ORDER BY revision DESC LIMIT 1', store, day)


async def sales(conn, store, start, end, fetched):
    """Toast sales by day, or why there are none. fetched: what the door gave, None where this database has them."""
    toast, source = analytics.TOAST_STORE[store], fetched or toast_sales.Local(conn)
    problem = await source.problem()
    if problem: return None, problem
    options = [] if fetched else dough_plan.size_options(await source.sold(toast, start, end))
    return {'days': await source.days(toast, start, end), 'latest': await source.latest(toast), 'rows': await source.sold_by_day(toast, start, end, options)}, None


def lot_days(s, day, toss_hours):
    """The mixing days to count: every one still inside the toss time, and the one before them for what should be gone."""
    days = [d for d in (day - timedelta(days=n) for n in range(1, OLDEST_LOT.days + 1)) if s.is_open(d)]
    if toss_hours is None: return days[:5]
    return days[:sum((day - d).days * 24 <= toss_hours for d in days) + 1]


def count_days(s, day, values, lots):
    """What the count asks for, with any mixing day already counted."""
    return sorted({*lot_days(s, day, values['toss_hours']), *(lots or ())}, reverse=True)


def work_out(store, day, found, values, lots):
    """Everything the page shows, from a store's sales rows, its settings and this morning's count."""
    end = day - timedelta(days=1)
    balls = dough_plan.count_balls(store, found['rows'], day - LOOK_BACK)
    zero = dict.fromkeys(dough_plan.SIZES, 0)
    # A day whose order count is blank isn't a day with no orders: it is one that isn't all in.
    orders = {d['business_date']: d['orders'] for d in found['days'] if d['orders'] is not None}
    listed = {d['date']: d for d in values['days']}
    closed = {d: x['closed'] for d, x in listed.items()}
    complete = {d['business_date'] for d in found['days'] if d['status'] == 'complete'}
    items = {r['business_date'] for r in found['rows'] if r['kind'] == 'item'}
    # A slow day counts once someone says the store was open, by listing it as a day that isn't closed.
    opened = {d for d, n in orders.items() if closed.get(d) is not True and (n > OPEN_ORDERS or (n > 0 and closed.get(d) is False))}
    # So does a day with no orders at all, as a real zero, when Toast's day is complete and it is listed with no numbers.
    # Listed with numbers it was a plan made before the day, which says nothing of whether the store opened.
    empty = {d for d, n in orders.items() if n == 0 and closed.get(d) is False and d in complete and listed[d]['small'] is None and listed[d]['large'] is None}
    # A day with orders but not one item in yet isn't a day that sold no dough.
    have = (items & set(orders)) | (set(orders) - opened)
    opened |= empty
    history = {d: balls['days'].get(d, zero) for d in opened & (items | empty)}
    s = dough_plan.Store(history, values)
    needs = {'par': dough_plan.missing(values, dough_plan.FOR_PAR), 'plan': dough_plan.missing(values, dough_plan.FOR_PLAN),
             'batches': dough_plan.missing(values, dough_plan.FOR_BATCHES), 'trays': dough_plan.missing(values, dough_plan.FOR_TRAYS)}
    review = {d['business_date'] for d in found['days'] if d['status'] != 'complete'}
    doubtful = set(balls['no_size']) | {x['day'] for x in (*balls['extra_size'], *balls['both_ways'])} | review
    week = []
    for n in range(dough_plan.WEEK_AHEAD):
        d = day + timedelta(days=n); row = {'day': d, 'open': s.is_open(d), 'sizes': {}}
        for size in dough_plan.SIZES if row['open'] else ():
            level = None if needs['par'] else s.level(d, size, values['buffer_percent'])
            row['sizes'][size] = level or s.expected(d, size)
        row['uncertain'] = any(found_ and s.basis(d, found_) & doubtful for found_ in row['sizes'].values())
        week.append(row)
    recent = [d for d in (end - timedelta(days=n) for n in range(PAR_BACK.days)) if s.is_open(d)]
    used = s.used()   # a day whose count is in doubt is named whenever a number here can come from it
    return dough_plan.shown({
        'missing': needs, 'week': week, 'plan': None if needs['plan'] else s.plan(day, lots),
        'lot_days': count_days(s, day, values, lots),
        'counted': balls['counted'], 'left_out': balls['left_out'],
        'sales': {'from': min(history, default=None), 'through': max(history, default=None), 'latest': found['latest'], 'open_days': len(history),
                  'not_in': sorted(d for d in recent if d not in have), 'review': sorted(review & used),
                  'quiet': sorted(d for d in set(orders) - opened if d >= day - PAR_BACK and s.is_open(d)),
                  'no_size': [d for d in balls['no_size'] if d in used], 'extra_size': [x for x in balls['extra_size'] if x['day'] in used], 'both_ways': [b for b in balls['both_ways'] if b['day'] in used]}})


async def read(conn, store, day, today, fetched):
    here = await installed(conn)
    row, count = (await saved_settings(conn, store), await saved_count(conn, store, day)) if here else (None, None)
    values = SettingsIn.model_validate(row['settings']).model_dump() if row else SettingsIn().model_dump()
    out = {'store_id': store, 'day': day, 'today': today, 'can_save': here,
           'settings': {'revision': row['revision'] if row else 0, 'values': values, 'actor': row['actor'] if row else None, 'recorded_at': row['recorded_at'] if row else None},
           'count': {'revision': count['revision'] if count else 0, 'lots': count['lots'] if count else None, 'actor': count['actor'] if count else None, 'recorded_at': count['recorded_at'] if count else None}}
    lots = {date.fromisoformat(lot['mixed_on']): lot for lot in count['lots']} if count else None
    found, problem = await sales(conn, store, day - HISTORY, day - timedelta(days=1), fetched)
    # Without sales the dough can still be counted and the settings changed; no number is worked out.
    if problem: return serial({**out, 'available': False, 'reason': problem, 'lot_days': count_days(dough_plan.Store({}, values), day, values, lots)})
    return serial({**out, 'available': True, **work_out(store, day, found, values, lots)})


async def append(pool, store, actor, key, scope, table, latest, body, insert):
    """One new revision: a repeat of the same request answers as before, and a stale one is refused."""
    digest = fingerprint(serial({'store': store, 'actor': actor, 'table': table, 'body': body.model_dump(mode='json')}))
    async with pool.acquire() as conn, conn.transaction():
        if not await installed(conn): raise HTTPException(503, "Dough Bot can't save here until its tables are added")
        await conn.execute('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', f'dough:key:{key}')
        await conn.execute('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', f'dough:{scope}')
        prior = await conn.fetchrow(f'SELECT revision, request_fingerprint FROM {table} WHERE request_key=$1', key)
        if prior:
            if prior['request_fingerprint'] != digest: raise HTTPException(409, 'Request key belongs to another change')
            return {'store_id': store, 'revision': prior['revision'], 'replayed': True}
        now = await latest(conn)
        if (now['revision'] if now else 0) != body.expected_revision: raise HTTPException(409, 'Someone saved this since you opened it. Refresh and look again.')
        await insert(conn, body.expected_revision + 1, digest)
        return {'store_id': store, 'revision': body.expected_revision + 1, 'replayed': False}


async def save_settings(pool, store, actor, body, key):
    return await append(pool, store, actor, key, f'settings:{store}', SETTINGS, lambda c: saved_settings(c, store), body, lambda c, revision, digest: c.execute(
        f'INSERT INTO {SETTINGS}(store_id,revision,settings,actor,request_key,request_fingerprint) VALUES($1,$2,$3,$4,$5,$6)',
        store, revision, body.settings.model_dump(mode='json'), actor, key, digest))


async def save_count(pool, store, actor, body, key):
    return await append(pool, store, actor, key, f'count:{store}:{body.day}', COUNTS, lambda c: saved_count(c, store, body.day), body, lambda c, revision, digest: c.execute(
        f'INSERT INTO {COUNTS}(store_id,count_date,revision,lots,actor,request_key,request_fingerprint) VALUES($1,$2,$3,$4,$5,$6,$7)',
        store, body.day, revision, [lot.model_dump(mode='json') for lot in body.lots], actor, key, digest))


def create_router(pool_factory, store_check, authorize, clock=lambda: datetime.now().astimezone()):
    router = APIRouter()

    def allowed(request, store, write):
        store_check(store)
        actor = authorize(request, store, write, PERMISSION)
        if not enabled(): raise HTTPException(503, 'Dough Bot is not switched on')
        return actor

    def day_here(asked):
        today = clock().astimezone(ZoneInfo(DEFAULT_ZONE)).date()
        if asked is not None and not today - LOOK_BACK <= asked <= today: raise HTTPException(422, 'Pick today or a day in the last four weeks')
        return asked or today, today

    @router.get('/api/pg/dough/{store}')
    async def show(store: str, request: Request, day: date | None = None):
        allowed(request, store, False)
        if store not in STORES: return {'store_id': store, 'available': False, 'reason': 'on_hold'}
        day, today = day_here(day)
        fetched = await toast_sales.for_dough(analytics.TOAST_STORE[store], day - HISTORY, day - timedelta(days=1), dough_plan.size_options)
        async with pool_factory().acquire() as conn, conn.transaction(isolation='repeatable_read', readonly=True):
            return await read(conn, store, day, today, fetched)

    def changing(request, store):
        actor = allowed(request, store, True)
        if store not in STORES: raise HTTPException(422, 'Dough at this store is on hold')
        return actor

    @router.post('/api/pg/dough/{store}/settings')
    async def change_settings(store: str, body: SettingsChange, request: Request, idempotency_key: UUID = Header(...)):
        return await save_settings(pool_factory(), store, changing(request, store), body, idempotency_key)

    @router.post('/api/pg/dough/{store}/counts')
    async def count(store: str, body: CountIn, request: Request, idempotency_key: UUID = Header(...)):
        actor = changing(request, store); day_here(body.day)
        return await save_count(pool_factory(), store, actor, body, idempotency_key)

    return router
