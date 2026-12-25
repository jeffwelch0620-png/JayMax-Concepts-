"""What each item costs, as a weighted average of what was paid (Jeff 2026-12-21: "Period average if it is weighted").

  cost of one unit  =  dollars paid in the dates  /  units bought in the dates        (never an average of prices)

An item is one thing a recipe asks for. Any number of supplier products (SKUs) of any pack size sit under it, and each
posted invoice line already says which item it was, how many of the item's own units came in and what was paid. So the
big buys weigh more than the small ones, a new SKU changes the cost and not the recipe, and no SKU's price is a recipe's
price. Each store has its own cost, from its own invoices.

A read only: nothing here writes and no table is added. What it goes by:
  * invoice lines on the record (posted), at their latest correction. Taxes, fees and supplies are not in them.
  * the day the goods arrived. A credit or a return with a known receipt belongs to that receipt, so money that comes
    back later still lowers what those goods cost.
  * transfers between stores are left out: they move cost that was paid once already.
An item nobody bought in the dates has no cost and says so. It is never zero.
"""
from datetime import date, datetime, timedelta
from decimal import Decimal, localcontext
from zoneinfo import ZoneInfo

from fastapi import APIRouter, HTTPException, Request

import order_calendar
import purchase_api
from purchase_api import serial

DAYS = 91                        # 13 weeks unless other dates are chosen: long enough for what is bought now and then
MAX_DAYS = 400
PLACES = Decimal('0.000001')     # what is sent out; sums keep every digit
# Why there is no cost.
NOT_BOUGHT, NO_CHARGE, RETURNED, NONE_CAME, NO_UNIT = 'not_bought', 'no_charge', 'returned', 'none_came', 'no_unit'

LINES = '''WITH lines AS (
    SELECT f.item_code, f.base_unit, f.base_quantity AS quantity, f.inventory_cost_amount AS amount, f.vendor_id, m.movement_kind,
        nullif(btrim(l.vendor_sku_snapshot), '') AS sku, l.description_snapshot AS description, l.pack_description_raw AS pack,
        coalesce(o.inventory_record_date, f.inventory_record_date) AS day
    FROM purchasing.current_purchase_facts f
    JOIN purchasing.mapping_decisions m ON m.id=f.mapping_id
    JOIN purchasing.document_lines l ON l.id=f.line_id
    LEFT JOIN purchasing.current_purchase_facts o ON o.line_id=m.credit_original_line_id AND o.store_id=f.store_id AND o.item_code=f.item_code
    WHERE f.store_id=$1 AND f.item_code IS NOT NULL AND m.movement_kind<>'no_inventory')'''


def enabled(): return purchase_api.enabled()


def divide(part, whole):
    with localcontext() as ctx:
        ctx.prec = 60
        return part / whole


def shown(value): return None if value is None else value.quantize(PLACES)


def average(quantity, amount, sent_back=False):
    """(cost of one unit, why there is none). A line can be posted with none received: a case that never came."""
    if quantity < 0 or (quantity == 0 and sent_back): return None, RETURNED
    if quantity == 0: return None, NONE_CAME if amount > 0 else NOT_BOUGHT
    if amount <= 0: return None, NO_CHARGE
    return divide(amount, quantity), None


async def ready(conn):
    """Costs come from the view that corrections keep current; a server without it says so."""
    return await conn.fetchval("SELECT to_regclass('purchasing.current_purchase_facts') IS NOT NULL")


async def costs(conn, store, start, end):
    """{item code: what it cost in the dates}, for every purchased item the store carries or bought. `cost` keeps every
    digit for recipes to go on with. `products` are the SKUs under the item, the most money first."""
    rows = await conn.fetch(f'''{LINES}
        SELECT item_code, base_unit, vendor_id, sku, CASE WHEN sku IS NULL THEN description END AS unnumbered,
            (array_agg(description ORDER BY day DESC, description))[1] AS description, (array_agg(pack ORDER BY day DESC, pack))[1] AS pack,
            sum(quantity) AS quantity, sum(amount) AS amount, count(*) FILTER (WHERE movement_kind='receipt') AS receipts,
            bool_or(movement_kind='physical_return') AS sent_back,
            max(day) FILTER (WHERE movement_kind='receipt') AS last_day
        FROM lines WHERE day BETWEEN $2 AND $3 GROUP BY item_code, base_unit, vendor_id, sku, 5''', store, start, end)
    last = {r['item_code']: r for r in await conn.fetch(f'''{LINES}
        SELECT item_code, day, sum(quantity) AS quantity, sum(amount) AS amount FROM (
            SELECT *, max(day) OVER (PARTITION BY item_code) AS newest FROM lines
            WHERE movement_kind='receipt' AND quantity>0 AND amount>0 AND day<=$2) x
        WHERE day=newest GROUP BY item_code, day''', store, end)}
    items = await conn.fetch('''SELECT i.code, i.name, i.category, b.base_unit, si.active AND i.active AS active
        FROM public.store_items si JOIN public.items i ON i.code=si.item_code
        LEFT JOIN purchasing.item_bases b ON b.store_id=si.store_id AND b.item_code=si.item_code
        WHERE si.store_id=$1 AND (i.item_type='raw' OR i.code=ANY($2::text[])) ORDER BY lower(i.name), i.code''', store, sorted({r['item_code'] for r in rows}))
    bought = {}
    for r in rows: bought.setdefault(r['item_code'], []).append(r)
    out = {}
    for i in items:
        lines, newest = bought.get(i['code'], []), last.get(i['code'])
        if not i['active'] and not lines: continue
        quantity, amount = (sum((r[k] for r in lines), Decimal(0)) for k in ('quantity', 'amount'))
        cost, why = average(quantity, amount, any(r['sent_back'] for r in lines)) if lines else (None, NOT_BOUGHT if i['base_unit'] else NO_UNIT)
        products = [{'vendor_id': r['vendor_id'], 'sku': r['sku'], 'description': r['description'], 'pack': r['pack'], 'quantity': r['quantity'],
                     'amount': r['amount'], 'cost': average(r['quantity'], r['amount'])[0], 'receipts': r['receipts'], 'last_day': r['last_day']} for r in lines]
        out[i['code']] = {'code': i['code'], 'name': i['name'], 'category': i['category'], 'unit': i['base_unit'], 'cost': cost, 'why': why,
                          'quantity': quantity, 'amount': amount, 'products': sorted(products, key=lambda p: (-p['amount'], p['description'] or '')),
                          'last': {'day': newest['day'], 'cost': divide(newest['amount'], newest['quantity'])} if newest else None}
    return out


async def waiting(conn, store, start, end):
    """Invoices for these dates, or with no date on them, that nobody has put on the record. Their prices are not in the costs."""
    return await conn.fetchval('''SELECT count(*) FROM purchasing.document_identities i
        JOIN LATERAL (SELECT v.invoice_date FROM purchasing.document_versions v WHERE v.document_id=i.id ORDER BY v.revision DESC LIMIT 1) v ON true
        WHERE i.store_id=$1 AND (v.invoice_date IS NULL OR v.invoice_date BETWEEN $2 AND $3)
          AND NOT EXISTS (SELECT 1 FROM purchasing.posting_batches b WHERE b.document_id=i.id)''', store, start, end)


def present(item):
    """An item's cost as it is sent out, rounded; the page does no math of its own."""
    return {**item, 'cost': shown(item['cost']), 'last': item['last'] and {**item['last'], 'cost': shown(item['last']['cost'])},
            'products': [{**p, 'cost': shown(p['cost'])} for p in item['products']]}


def today_on(clock): return clock().astimezone(ZoneInfo(order_calendar.DEFAULT_ZONE)).date()


def dates(start, end, today):
    end = end or today
    start = start or end - timedelta(days=DAYS - 1)
    if start > end: raise HTTPException(422, 'The first day must be on or before the last')
    if (end - start).days + 1 > MAX_DAYS: raise HTTPException(422, f'Choose at most {MAX_DAYS} days')
    return start, end


def create_router(pool_factory, store_check, manager_authorize, clock=lambda: datetime.now().astimezone()):
    router = APIRouter()

    @router.get('/api/pg/item-costs/{store}')
    async def read(store: str, request: Request, start: date | None = None, end: date | None = None):
        if not enabled(): raise HTTPException(503, 'Purchases are not switched on')
        store_check(store); manager_authorize(request, store, False, require='see_analytics')
        start, end = dates(start, end, today_on(clock))
        async with pool_factory().acquire() as conn, conn.transaction(isolation='repeatable_read', readonly=True):
            if not await ready(conn): return {'available': False, 'store_id': store}
            items = [present(i) for i in (await costs(conn, store, start, end)).values()]
            return serial({'available': True, 'store_id': store, 'start': start, 'end': end, 'items': items,
                           'waiting_invoices': await waiting(conn, store, start, end)})

    return router
