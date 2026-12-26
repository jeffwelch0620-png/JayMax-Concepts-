"""Where Toast sales are read from (Jeff 2026-12-23).

Two places can hold them:
  * This server's own database, schema integrations. Production works this way: the daily Toast sync saves there.
  * Another project's database, through its locked read-only door (tools/ops/toast_sales_door.sql). Staging works
    this way, so it shows the restaurants' real sales without a copy of them. The door is one function that
    returns sales figures for a store and dates and can do nothing else.

The door is used when TOAST_SALES_URL, TOAST_SALES_API_KEY and TOAST_SALES_DOOR_KEY are set. Once any of them is
set this server never reads sales from its own database: a door that is half set up, refused or down shows as
"couldn't be read", never as other numbers. Sample sales (restaurants with the reserved test ids below) are never
shown as sales, wherever they are found.

A reader is made for one read, before the database transaction opens, so no connection waits on the network.
"""
import asyncio
import json
import logging
import os
from datetime import date, timedelta
from decimal import Decimal
from urllib.parse import urlsplit
from uuid import UUID

import httpx

logger = logging.getLogger(__name__)

SETTINGS = ('TOAST_SALES_URL', 'TOAST_SALES_API_KEY', 'TOAST_SALES_DOOR_KEY')
FUNCTION = 'jmax_toast_sales_read'
KEY_HEADER = 'x-toast-door-key'
TIMEOUT = 12                     # seconds for one read; the door stops its own queries at 10
MAX_ANSWER = 20_000_000          # bytes; a quarter of one store's sales is about a tenth of this
# Restaurant ids of sample data. Toast's own ids are random and never start like this.
SAMPLE_IDS = '00000000-0000-4000-8000-%'

NOT_HERE, SAMPLE, LINK = 'toast', 'sample_sales', 'link'   # why there are no sales to show

# Salad Bar covers (proposed rule, to confirm with Jay and Rudd): menu items and add-ons whose Toast name
# contains "salad bar", e.g. "Salad Bar Entree", "Pizza Bar and Salad Bar Combo", "Salad Bar with meal".
SALAD_BAR = '%salad bar%'
TOP_ITEMS = 15
REPORT = ('days', 'latest', 'covers', 'top', 'sold_by_day', 'open_items')

TOAST_TABLES = ('integrations.toast_daily_sales', 'integrations.toast_item_sales', 'integrations.toast_modifier_sales',
                'integrations.toast_location_map')


async def toast_readable(conn):
    """The Toast tables are server-only (no anon or authenticated access). A database login that may not read
    them sees the section as not set up, instead of the whole report failing. Schema access is checked first:
    without USAGE on the schema, even resolving a table name in it is a permission error (runtime_permissions.py
    keeps the restricted login out of integrations)."""
    if not await conn.fetchval("""SELECT CASE WHEN to_regnamespace('integrations') IS NULL THEN false
                                      ELSE has_schema_privilege('integrations', 'USAGE') END"""):
        return False
    for table in TOAST_TABLES:
        if not await conn.fetchval("SELECT CASE WHEN to_regclass($1) IS NULL THEN false ELSE has_table_privilege(to_regclass($1), 'SELECT') END", table):
            return False
    return True


class Local:
    """Sales in this server's own database, read on the caller's connection."""

    def __init__(self, conn): self.conn = conn

    async def problem(self):
        if not await toast_readable(self.conn): return NOT_HERE
        if not await self.conn.fetchval('''SELECT NOT EXISTS(SELECT 1 FROM integrations.toast_location_map
                WHERE toast_restaurant_guid::text LIKE $1)''', SAMPLE_IDS): return SAMPLE
        return None

    async def days(self, toast, start, end):
        return await self.conn.fetch('''SELECT business_date, orders, net_sales, discounts, refunds, status, problems
            FROM integrations.toast_daily_sales WHERE store_id=$1 AND business_date BETWEEN $2 AND $3 ORDER BY business_date''', toast, start, end)

    async def statuses(self, toast, start, end):
        return await self.conn.fetch('''SELECT business_date, status FROM integrations.toast_daily_sales
            WHERE store_id=$1 AND business_date BETWEEN $2 AND $3''', toast, start, end)

    async def latest(self, toast):
        return await self.conn.fetchval('SELECT max(business_date) FROM integrations.toast_daily_sales WHERE store_id=$1', toast)

    async def covers(self, toast, start, end):
        return await self.conn.fetch('''SELECT business_date, sum(quantity) AS quantity, sum(amount) AS amount FROM (
                SELECT s.business_date, s.quantity, s.net_amount AS amount FROM integrations.toast_item_sales s
                JOIN integrations.toast_location_map m ON m.toast_restaurant_guid=s.toast_restaurant_guid
                WHERE m.store_id=$1 AND s.business_date BETWEEN $2 AND $3 AND s.display_name ILIKE $4
                UNION ALL
                SELECT s.business_date, s.quantity, s.amount FROM integrations.toast_modifier_sales s
                JOIN integrations.toast_location_map m ON m.toast_restaurant_guid=s.toast_restaurant_guid
                WHERE m.store_id=$1 AND s.business_date BETWEEN $2 AND $3 AND s.display_name ILIKE $4
                  -- An add-on on an item that is itself a Salad Bar item is the same cover: count it once.
                  AND NOT EXISTS (SELECT 1 FROM integrations.toast_item_sales p WHERE p.toast_restaurant_guid=s.toast_restaurant_guid
                                  AND p.business_date=s.business_date AND p.item_key=s.parent_item_key AND p.display_name ILIKE $4)) x
            GROUP BY business_date ORDER BY business_date''', toast, start, end, SALAD_BAR)

    async def top(self, toast, start, end):
        return await self.conn.fetch('''SELECT coalesce(s.item_guid::text, s.item_key) AS item, min(s.display_name) AS name,
                sum(s.quantity) AS quantity, sum(s.net_amount) AS net_sales
            FROM integrations.toast_item_sales s JOIN integrations.toast_location_map m ON m.toast_restaurant_guid=s.toast_restaurant_guid
            WHERE m.store_id=$1 AND s.business_date BETWEEN $2 AND $3
            GROUP BY 1 ORDER BY sum(s.net_amount) DESC NULLS LAST, min(s.display_name) LIMIT $4''', toast, start, end, TOP_ITEMS)

    async def sold_by_day(self, toast, start, end, modifiers):
        """Every item sold each day, and of the add-ons only the named ones (those that have portions)."""
        return await self.conn.fetch('''SELECT 'item' AS kind, s.business_date, s.item_guid AS guid, min(s.display_name) AS name,
                sum(s.quantity) AS quantity, sum(s.net_amount) AS amount
            FROM integrations.toast_item_sales s JOIN integrations.toast_location_map m ON m.toast_restaurant_guid=s.toast_restaurant_guid
            WHERE m.store_id=$1 AND s.business_date BETWEEN $2 AND $3 AND s.item_guid IS NOT NULL GROUP BY s.business_date, s.item_guid
            UNION ALL
            SELECT 'modifier', s.business_date, s.option_guid, min(s.display_name), sum(s.quantity), sum(s.amount)
            FROM integrations.toast_modifier_sales s JOIN integrations.toast_location_map m ON m.toast_restaurant_guid=s.toast_restaurant_guid
            WHERE m.store_id=$1 AND s.business_date BETWEEN $2 AND $3 AND s.option_guid=ANY($4::uuid[]) GROUP BY s.business_date, s.option_guid''',
                                     toast, start, end, list(modifiers))

    async def open_items(self, toast, start, end):
        return await self.conn.fetchval('''SELECT coalesce(sum(s.net_amount),0) FROM integrations.toast_item_sales s
            JOIN integrations.toast_location_map m ON m.toast_restaurant_guid=s.toast_restaurant_guid
            WHERE m.store_id=$1 AND s.business_date BETWEEN $2 AND $3 AND s.item_guid IS NULL''', toast, start, end)

    async def sold(self, toast, start, end):
        return await self.conn.fetch('''SELECT 'item' AS kind, s.item_guid AS guid, min(s.display_name) AS name, sum(s.quantity) AS quantity, sum(s.net_amount) AS amount
                FROM integrations.toast_item_sales s JOIN integrations.toast_location_map m ON m.toast_restaurant_guid=s.toast_restaurant_guid
                WHERE m.store_id=$1 AND s.business_date BETWEEN $2 AND $3 AND s.item_guid IS NOT NULL GROUP BY s.item_guid
            UNION ALL
            SELECT 'modifier', s.option_guid, min(s.display_name), sum(s.quantity), sum(s.amount)
                FROM integrations.toast_modifier_sales s JOIN integrations.toast_location_map m ON m.toast_restaurant_guid=s.toast_restaurant_guid
                WHERE m.store_id=$1 AND s.business_date BETWEEN $2 AND $3 AND s.option_guid IS NOT NULL GROUP BY s.option_guid''', toast, start, end)

    async def was_sold(self, toast, kind, guid):
        table, column = ('toast_item_sales', 'item_guid') if kind == 'item' else ('toast_modifier_sales', 'option_guid')
        return await self.conn.fetchval(f'''SELECT EXISTS(SELECT 1 FROM integrations.{table} s JOIN integrations.toast_location_map m
            ON m.toast_restaurant_guid=s.toast_restaurant_guid WHERE m.store_id=$1 AND s.{column}=$2)''', toast, guid)


def _number(value): return None if value is None else Decimal(value)
def _day(value): return None if value is None else date.fromisoformat(value)


CASTS = {'business_date': _day, 'guid': UUID, 'orders': lambda v: None if v is None else int(v),
         **{k: _number for k in ('net_sales', 'discounts', 'refunds', 'quantity', 'amount')}}


def _rows(rows): return [{k: CASTS[k](v) if k in CASTS else v for k, v in r.items()} for r in rows]


READ = {'days': _rows, 'latest': _day, 'covers': _rows, 'top': _rows, 'sold_by_day': _rows, 'open_items': Decimal,
        'sold': _rows, 'was_sold': lambda v: v is True}


class Fetched:
    """What the door answered for one store and range. Asking for another store or a wider range is a mistake in
    this program, so it raises instead of returning a partial answer."""

    def __init__(self, asked, parts): self.asked, self.parts = asked, parts

    async def problem(self): return None

    def _get(self, part, toast, start=None, end=None, first='p_from'):
        a = self.asked
        if part not in self.parts or toast != a['p_store'] or (start is not None and (start < a[first] or end > a['p_to'])):
            raise LookupError(f'Toast sales were not fetched for this read: {part}')
        return self.parts[part]

    def _exact(self, part, toast, start, end):
        if (start, end) != (self.asked['p_from'], self.asked['p_to']): raise LookupError(f'Toast sales were fetched for other dates: {part}')
        return self._get(part, toast)

    async def days(self, toast, start, end):
        return [r for r in self._get('days', toast, start, end, 'p_days_from') if start <= r['business_date'] <= end]

    statuses = days

    async def latest(self, toast): return self._get('latest', toast)
    async def covers(self, toast, start, end): return self._exact('covers', toast, start, end)
    async def top(self, toast, start, end): return self._exact('top', toast, start, end)
    async def open_items(self, toast, start, end): return self._exact('open_items', toast, start, end)
    async def sold(self, toast, start, end): return self._exact('sold', toast, start, end)

    async def sold_by_day(self, toast, start, end, modifiers):
        # The add-ons were listed just before the fetch. One given its first portions in between shows next time.
        return self._exact('sold_by_day', toast, start, end)

    async def was_sold(self, toast, kind, guid):
        if (kind, guid) != (self.asked['p_kind'], self.asked['p_guid']): raise LookupError('Another Toast item was fetched')
        return self._get('was_sold', toast)


class Unread:
    """The door is set up but gave no sales, and why. Nothing else may be asked of it."""

    def __init__(self, why=LINK): self.why = why

    async def problem(self): return self.why


def linked():
    """Whether this server reads sales through the door. Any one setting is enough: half a set never falls back."""
    return any(name in os.environ for name in SETTINGS)


def _door():
    url, api_key, door_key = (os.environ.get(name, '').strip() for name in SETTINGS)
    parts = urlsplit(url)
    if (parts.scheme != 'https' or not (parts.hostname or '').endswith('.supabase.co') or parts.port or parts.username or parts.password
            or parts.path.strip('/') or parts.query or parts.fragment):
        raise ValueError('TOAST_SALES_URL')
    if not api_key or len(door_key) < 32: raise ValueError('Toast sales door keys')
    return f'https://{parts.hostname}/rest/v1/rpc/{FUNCTION}', {'apikey': api_key, KEY_HEADER: door_key}


def _client(): return httpx.AsyncClient(timeout=TIMEOUT, follow_redirects=False)


async def _ask(parts, toast, start=None, end=None, days_from=None, modifiers=(), kind=None, guid=None):
    asked = {'p_parts': list(parts), 'p_store': toast, 'p_from': start, 'p_to': end, 'p_days_from': days_from,
             'p_modifiers': list(modifiers), 'p_kind': kind, 'p_guid': guid}
    try:
        url, headers = _door()
        async with asyncio.timeout(TIMEOUT), _client() as client:
            answer = await client.post(url, headers={**headers, 'content-type': 'application/json'}, content=json.dumps(asked, default=str))
        if answer.status_code != 200:
            logger.warning('Toast sales door answered %s', answer.status_code)
            return Unread()
        if len(answer.content) > MAX_ANSWER: raise ValueError('answer too large')
        body = json.loads(answer.content, parse_float=Decimal)
        if body.get('problem') == SAMPLE: return Unread(SAMPLE)
        return Fetched(asked, {part: READ[part](body[part]) for part in parts})
    except Exception as exc:
        # The request holds the keys and a driver message can repeat them: keep only the kind of failure.
        logger.warning('Toast sales door could not be read (%s)', type(exc).__name__)
        return Unread()


# What a route asks for before it opens its transaction. None: read this server's own database.

async def for_report(toast, start, end, modifiers):
    """One store's Analytics range, with the same number of days before it for comparison."""
    if not linked() or toast is None: return None
    return await _ask(REPORT, toast, start, end, days_from=start - (end - start) - timedelta(days=1), modifiers=modifiers)


async def for_days(toast, start, end):
    """One store's daily totals only."""
    if not linked() or toast is None: return None
    return await _ask(('days',), toast, start, end, days_from=start)


async def for_dough(toast, start, end, options):
    """Every item sold each day, with the add-ons that options picks out of what sold (dough.py: the pizza sizes)."""
    if not linked() or toast is None: return None
    menu = await _ask(('sold',), toast, start, end)
    if await menu.problem(): return menu
    return await _ask(('days', 'latest', 'sold_by_day'), toast, start, end, days_from=start, modifiers=options(await menu.sold(toast, start, end)))


async def for_menu(toast, start, end):
    if not linked() or toast is None: return None
    return await _ask(('sold',), toast, start, end)


async def for_change(toast, kind, guid):
    if not linked() or toast is None: return None
    return await _ask(('was_sold',), toast, kind=kind, guid=guid)
