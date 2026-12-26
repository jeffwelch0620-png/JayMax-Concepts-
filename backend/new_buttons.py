"""New Toast buttons with no recipe behind them (Jeff 2026-12-25).

A button somebody adds in Toast sells from its first day, and until it is matched to what it uses, everything
worked out from sales reads too low. This lists the buttons (menu items, and modifiers or add-ons) that:
  * sold in the last RECENT days, and
  * did not sell in the weeks before that, and
  * have no menu portions and are not marked "uses no tracked prep" (backend/menu_portions.py).
Matching a button takes it off the list. Buttons that have sold for longer without portions are the ordinary
"Missing" list on the Menu portions screen, not an alert.

It only reads. Only days that came in complete count as sales history: a day with no row, or one that needs review,
is a day not read, and so is one with orders and no items behind them. A day the store was closed is complete, with no
orders. With too few complete earlier days to
compare, it says it can't tell rather than calling everything new. When recent days weren't read, what was found is
still new, but the list may be short, so those days are named and an empty list never reads as "none". Whenever it can't
tell, it says which it is: a store that has only just begun, or sales that should be here and aren't.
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
    """If most of what sells now shows no earlier sale, it is the earlier sales that are missing, not the menu that is
    new. If a whole kind (every add-on) stopped selling, its recent sales are missing."""
    for kind in ('item', 'modifier'):
        selling = [key for key in now if key[0] == kind]
        if not selling and sum(key[0] == kind for key in known) >= FEW: return False
        if len(selling) >= FEW and 2 * sum(key in known for key in selling) < len(selling): return False
    return True


def complete(rows, sold):
    """The days that can be compared. sold: the days with any item on file. A day with orders and no items isn't whole."""
    return {r['business_date'] for r in rows if r['status'] == 'complete' and (r['orders'] == 0 or r['business_date'] in sold)}


def not_read(rows, have, start, now):
    """The recent days whose sales should be in by now and aren't, or aren't complete. As on the sales page
    (analytics.py), a day with no row is due once the next morning's sync is, and one that came in incomplete is
    named at any hour. Today is never missing. have: the complete days."""
    due = now.date() - timedelta(days=1 if now.hour >= analytics.SALES_DUE_HOUR else 2)
    came = {r['business_date'] for r in rows}
    days = (start + timedelta(days=n) for n in range((now.date() - start).days))
    return [day for day in days if day not in have and (day <= due or day in came)]


async def fetch(toast, today):
    """The two reads through another project's door, or (None, None) when this server's own database holds the sales."""
    return await asyncio.gather(*(toast_sales.for_new(toast, start, end) for start, end in windows(today)))


async def new_buttons(conn, store, local, sources=(None, None)):
    """local: the time at the store."""
    today = local.date()
    toast = analytics.TOAST_STORE.get(store)
    if toast is None: return {'available': False, 'reason': toast_sales.NOT_HERE}
    if not await menu_portions.installed(conn): return {'available': False, 'reason': 'migration'}
    before, recent = (source or toast_sales.Local(conn) for source in sources)
    for source in (before, recent):
        problem = await source.problem()
        if problem: return {'available': False, 'reason': problem}
    earlier, now = windows(today)
    rows, whole = {}, {}
    for source, window in ((before, earlier), (recent, now)):
        rows[window] = await source.days(toast, *window)
        whole[window] = complete(rows[window], {r['business_date'] for r in await source.sold_by_day(toast, *window, []) if r['kind'] == 'item'})
    # A store is only just beginning when its first day on file is. Its days before that were never going to be there.
    first = min((r['business_date'] for part in rows.values() for r in part), default=earlier[0])
    unread = not_read(rows[now], whole[now], max(first, now[0]), local)
    gaps = {'days_not_read': unread, 'earlier_days_not_read': BEFORE - len(whole[earlier])}
    if len(whole[earlier]) < ENOUGH:
        return {'available': False, 'reason': 'too_soon' if (earlier[1] - first).days + 1 < ENOUGH else 'history', **gaps}
    known = {(r['kind'], r['guid']) for r in await before.sold(toast, *earlier) if (r['quantity'] or 0) > 0}
    selling = {(r['kind'], r['guid']): dict(r) for r in await recent.sold(toast, *now) if (r['quantity'] or 0) > 0}
    # Every day that is due came in complete with no orders: the store was closed, and nothing new sold.
    if not selling and whole[now] and not unread and all(r['orders'] == 0 for r in rows[now]):
        return {'available': True, 'days': RECENT, 'since': now[0], **gaps, 'buttons': []}
    # Otherwise nothing sold, or no complete day at all, means the sales are missing, not the new buttons.
    if not selling or not whole[now]: return {'available': False, 'reason': 'behind', **gaps}
    if not comparable(selling, known): return {'available': False, 'reason': 'history', **gaps}
    grouped = {}
    for r in await menu_portions.portion_rows(conn, store): grouped.setdefault((r['sold_kind'], r['sold_guid']), []).append(r)
    out = [r for key, r in selling.items() if key not in known and not matched(grouped.get(key, []), today)]
    out.sort(key=lambda r: (-r['quantity'], r['name'] or '', str(r['guid'])))
    return {'available': True, 'days': RECENT, 'since': now[0], **gaps, 'buttons': out}


def create_router(pool_factory, store_check, manager_authorize, clock=lambda: datetime.now().astimezone()):
    router = APIRouter()

    @router.get('/api/pg/new-toast-buttons/{store}')
    async def read(store: str, request: Request):
        if not analytics.enabled(): raise HTTPException(503, 'Analytics is not switched on')
        store_check(store); manager_authorize(request, store, False, require='see_analytics')
        local = clock().astimezone(ZoneInfo(order_calendar.DEFAULT_ZONE))
        sources = await fetch(analytics.TOAST_STORE.get(store), local.date())
        async with pool_factory().acquire() as conn, conn.transaction(isolation='repeatable_read', readonly=True):
            return serial({**await new_buttons(conn, store, local, sources), 'store_id': store})

    return router
