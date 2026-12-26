"""New Toast buttons with no recipe behind them (Jeff 2026-12-25).

A button somebody adds in Toast sells from its first day, and until it is matched to what it uses, everything
worked out from sales reads too low. This lists the buttons (menu items, and modifiers or add-ons) that:
  * sold in the last RECENT days, and
  * did not sell in the weeks before that, and
  * have no menu portions and are not marked "uses no tracked prep" (backend/menu_portions.py).
Matching a button takes it off the list. Buttons that have sold for longer without portions are the ordinary
"Missing" list on the Menu portions screen, not an alert.

It only reads. With too little earlier sales history to compare, it says it can't tell rather than calling
everything new.
"""
import asyncio
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

from fastapi import APIRouter, HTTPException, Request

import analytics
import menu_portions
import order_calendar
import toast_sales
from purchase_api import serial

RECENT = 30        # days a button counts as new, today included
BEFORE = 70        # days before that it must not have sold in
ENOUGH = 28        # days of earlier sales needed before anything can be called new
FEW = 10           # with at least this many buttons of a kind selling, half of them must have sold before too


def windows(today):
    """((earlier start, earlier end), (recent start, today)): next to each other, never overlapping."""
    recent = today - timedelta(days=RECENT - 1)
    return (recent - timedelta(days=BEFORE), recent - timedelta(days=1)), (recent, today)


def matched(rows, today):
    """Whether it has portions or the no-prep mark today, or from a later date somebody already chose."""
    return any(lines or no_prep for lines, no_prep in (menu_portions.lines_on(rows, day) for day in (today, date.max)))


def comparable(now, known):
    """A day's total can be on file without the items or add-ons sold that day. If most of what sells now shows no
    earlier sale, it is the earlier sales that are missing, not the menu that is new."""
    for kind in ('item', 'modifier'):
        selling = [key for key in now if key[0] == kind]
        if len(selling) >= FEW and 2 * sum(key in known for key in selling) < len(selling): return False
    return True


async def fetch(toast, today):
    """The two reads through another project's door, or (None, None) when this server's own database holds the sales."""
    return await asyncio.gather(*(toast_sales.for_new(toast, start, end) for start, end in windows(today)))


async def new_buttons(conn, store, today, sources=(None, None)):
    toast = analytics.TOAST_STORE.get(store)
    if toast is None: return {'available': False, 'reason': toast_sales.NOT_HERE}
    if not await menu_portions.installed(conn): return {'available': False, 'reason': 'migration'}
    before, recent = (source or toast_sales.Local(conn) for source in sources)
    for source in (before, recent):
        problem = await source.problem()
        if problem: return {'available': False, 'reason': problem}
    earlier, now = windows(today)
    if len(await before.statuses(toast, *earlier)) < ENOUGH: return {'available': False, 'reason': 'too_soon'}
    known = {(r['kind'], r['guid']) for r in await before.sold(toast, *earlier) if (r['quantity'] or 0) > 0}
    selling = {(r['kind'], r['guid']): dict(r) for r in await recent.sold(toast, *now) if (r['quantity'] or 0) > 0}
    if not comparable(selling, known): return {'available': False, 'reason': 'too_soon'}
    grouped = {}
    for r in await menu_portions.portion_rows(conn, store): grouped.setdefault((r['sold_kind'], r['sold_guid']), []).append(r)
    out = [r for key, r in selling.items() if key not in known and not matched(grouped.get(key, []), today)]
    out.sort(key=lambda r: (-r['quantity'], r['name'] or '', str(r['guid'])))
    return {'available': True, 'days': RECENT, 'since': now[0], 'buttons': out}


def create_router(pool_factory, store_check, manager_authorize, clock=lambda: datetime.now().astimezone()):
    router = APIRouter()

    @router.get('/api/pg/new-toast-buttons/{store}')
    async def read(store: str, request: Request):
        if not analytics.enabled(): raise HTTPException(503, 'Analytics is not switched on')
        store_check(store); manager_authorize(request, store, False, require='see_analytics')
        day = clock().astimezone(ZoneInfo(order_calendar.DEFAULT_ZONE)).date()
        sources = await fetch(analytics.TOAST_STORE.get(store), day)
        async with pool_factory().acquire() as conn, conn.transaction(isolation='repeatable_read', readonly=True):
            return serial({**await new_buttons(conn, store, day, sources), 'store_id': store})

    return router
