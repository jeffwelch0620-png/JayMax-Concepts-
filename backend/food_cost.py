"""Weekly food cost (Jeff 2026-12-25: "I want something with food cost in it for GM's and above"): food bought as a
percent of sales, week by week. The General Manager and above see it (positions.py see_analytics), each for the stores
they are assigned to.

  food %  =  food on the week's invoices  /  Toast net sales        weeks run Monday to Sunday, by invoice date

A read only: nothing here writes and no table is added. It reads the invoices as they were brought in, whether or not
they are on the record yet, so a week shows as soon as its files are in. Once an invoice is posted, the version and the
food / not food decision a person made there are what count.

One week is not a food cost: a big truck reads high and the week after reads low. The figure to go by is the average of
the last four whole weeks, dollars over dollars. Stock is not counted here. Actual food cost (opening count + bought -
closing count) is actual_inventory_api.py, once a full stock count stands at each end.

A week gets no percent while something that would change it is missing. Late invoices must never look like good food cost.
"""
import asyncio
import re
from datetime import date, datetime, timedelta
from decimal import ROUND_HALF_UP, Decimal
from zoneinfo import ZoneInfo

from fastapi import APIRouter, HTTPException, Request

import analytics
import order_calendar
import purchase_api
import toast_sales
from purchase_parser import STORE_COST_LIMIT, document_totals

STORES = ('berts', 'rudds')      # Papa's invoices don't come in here yet
WEEKS = 12                       # finished weeks shown, with the running one: 90 days, within the Toast door's 100
AVERAGE_WEEKS = 4
WEEK = timedelta(days=7)
# Each supplier delivers at least twice a week at both stores (checked on the 2026 invoices). Fewer invoice days than
# this means an invoice is still to come in, or the week had one truck; either way its percent would mislead.
# A will-call pickup is bought food but no truck, so it never stands in for one.
DELIVERIES = {'pfg': ('PFG', 2), 'us_foods': ('US Foods', 2)}
KINDS = ('food', 'drinks', 'supplies')

# PFG prints a category on every line. US Foods does not, but starts each name with what the thing is ("BAG, T-SHIRT").
PFG_KINDS = {'BEVERAGE': 'drinks', 'DISPOSABLES': 'supplies', 'CHEMICALS & CLEANING': 'supplies', 'EQUIPMENT & SUPPLY': 'supplies'}
# Fountain syrup is a drink cost, not food (Jeff 2026-12-17); coffee, tea and bottled drinks go with it.
DRINK = re.compile(r'''COFFEE\b(?!\sCAKE)|TEA\b|WATER\b(?!\sCHESTNUT)|JUICE\b(?!.*\b(LMN|LEMON|LIME)\b)|SODA\b(?!.*\bBAKING\b)|(SPORTS?\s)?DRINK\b|LEMONADE\b|CO2\b
    |SYRUP\b.*(FONTN|FOUNTAIN|ITLN|B-I-B|\bBIB\b|\bBNB\b)''', re.VERBOSE)
SUPPLY = re.compile(r'''(APRON|BAG|BAND|BLEACH|BOWL|BOX|BROOM|BRUSH|BUCKET|CAN\sLINER|CLEANER|CONT|CONTAINER|CRAYON|CUP|CUTLERY|DEGREASER|DELIMER|DETERGENT|FILM|FOIL|FORK|FUEL
    |GLOVE|GRILL\sBRICK|GUEST\sCHECK|HAIRNET|KIT,\sCTLY|KNIFE|LABEL|LADLE|LID|LINER|MEAL\sKIT|MITT|MOP|NAPKIN|PAD|PAN|PICK|PIZZA\sSAVER|PLACEMAT|PLATE|RINSE|SANITIZER|SCOOP
    |SCRUBBER|SKEWER|SOAP|SPONGE|SPOON|STRAW|TAPE|THERMOMETER|TISSUE|TONGS?|TOOTHPICK|TOWEL|TRAY|WIPES?|WRAP)\b''', re.VERBOSE)


def enabled(): return analytics.enabled() and purchase_api.enabled()


def sort_line(vendor_id, category, description, decided):
    """food, drinks, supplies or fees. decided: what a person said on the Invoices page, which knows food and not
    food but has no word for a drink, so a drink is told by its line either way."""
    if decided in ('fee', 'tax'): return 'fees'
    name = (description or '').strip().upper()
    category = (category or '').strip().upper()
    if vendor_id == 'pfg' and category: kind = PFG_KINDS.get(category, 'food')
    elif vendor_id not in DELIVERIES: kind = 'food'      # typed in by hand from a supplier whose names follow no pattern
    else: kind = 'drinks' if DRINK.match(name) else 'supplies' if SUPPLY.match(name) else 'food'
    if decided is None or kind == 'drinks': return kind
    return 'food' if decided == 'food' else 'supplies'


def percent(part, whole):
    return (part / whole * 100).quantize(Decimal('0.1'), ROUND_HALF_UP) if whole > 0 else None


def fees(header, totals):
    """What the supplier added that is on no line: a store cost, never food (Jeff 2026-12-23)."""
    if header.get('total_source') is not None: return (header.get('fees_source') or 0) + (header.get('tax_source') or 0)
    return totals.get('storeCost') or 0


def shortfall(header, totals):
    """How far the supplier's own figures for the goods are from the lines; None when it states none to go by.
    document_totals leaves this open when a fee, tax or discount cell is blank. The subtotal then still shows a missing line."""
    lines = totals['lineTotal']
    if lines is None: return None
    gaps = [g for g in (totals['difference'], None if header.get('subtotal_source') is None else header['subtotal_source'] - lines) if g is not None]
    if not gaps and header.get('total_source') is not None:
        gaps = [header['total_source'] - fees(header, totals) + (header.get('discount_source') or 0) - lines]
    return max(gaps, key=abs, default=None)


def build_week(monday, invoices, sales, moves, today):
    sunday = monday + timedelta(days=6)
    running = sunday >= today
    dollars = dict.fromkeys((*KINDS, 'fees'), Decimal(0))
    unread, short, twice, held, discounts, elsewhere = [], [], [], [], [], {}
    for doc in invoices:
        name = {'name': doc['vendor_name'], 'number': doc['number']}
        if doc['twice']: twice.append({**name, 'posted': doc['posted']})
        if any(x['amount'] is None for x in doc['lines']): unread.append(name)
        away = doc['ship_to'] and doc['customer_name'] and doc['ship_to'].strip().upper() != doc['customer_name'].strip().upper()
        for x in doc['lines']:
            kind, amount = sort_line(doc['vendor_id'], x['category'], x['description'], x['decided']), x['amount'] or 0
            dollars[kind] += amount
            if away and kind == 'food': elsewhere[doc['ship_to'].strip()] = elsewhere.get(doc['ship_to'].strip(), 0) + amount
        totals = document_totals(doc['header'], [{'extended_amount_source': x['amount']} for x in doc['lines']])
        dollars['fees'] += fees(doc['header'], totals)
        if totals['status'] == 'held' and not doc['posted'] and name not in unread:
            # A few dollars off changes no percent. Far off can be a line that never came in, so the week waits.
            gap = shortfall(doc['header'], totals)
            if gap != 0: (short if gap is not None and abs(gap) > STORE_COST_LIMIT else held).append({**name, 'difference': gap})
        if doc['header'].get('discount_source'): discounts.append({**name, 'amount': doc['header']['discount_source']})
    for m in moves: dollars[m['kind']] += m['cost']
    moved = sum((m['cost'] for m in moves), Decimal(0))
    food = dollars['food']
    bought = sum(dollars[k] for k in KINDS)
    sold = sum((d['net_sales'] or 0 for d in sales), Decimal(0))
    missing = {'sales_days': [], 'no_sales': False, 'deliveries': [], 'unread': [], 'short': [], 'twice': []}
    if not running:
        have = {d['business_date'] for d in sales if d['net_sales'] is not None}
        missing['sales_days'] = [d for d in (monday + timedelta(days=i) for i in range(7)) if d not in have]
        missing['no_sales'] = sold <= 0
        for vendor_id, (label, usual) in DELIVERIES.items():
            days = len({d['invoice_date'] for d in invoices if d['vendor_id'] == vendor_id and d['document_type'] == 'invoice' and not d['pickup']})
            if days < usual: missing['deliveries'].append({'vendor_id': vendor_id, 'name': label, 'days': days, 'usual': usual})
        missing['unread'], missing['short'], missing['twice'] = unread, short, twice
    whole = not running and not any(missing.values())
    return {'week_start': monday, 'week_end': sunday, 'state': 'running' if running else 'complete' if whole else 'incomplete',
            'sales': sold, 'food': food, 'drinks': dollars['drinks'], 'supplies': dollars['supplies'], 'fees': dollars['fees'], 'moved': moved, 'bought': bought,
            'food_percent': percent(food, sold) if whole else None, 'bought_percent': percent(bought, sold) if whole else None,
            'invoices': len(invoices), 'missing': missing,
            'notes': {'held': held, 'discounts': discounts, 'review_days': [d['business_date'] for d in sales if d['status'] != 'complete'],
                      'elsewhere': [{'name': k, 'food': v} for k, v in sorted(elsewhere.items())]}}


def monday_of(day): return day - timedelta(days=day.weekday())


def build_weeks(invoices, days, moves, start, today):
    """Every week from start (a Monday) to the one today is in, oldest first."""
    inside = lambda rows, key, monday: [r for r in rows if monday <= r[key] < monday + WEEK]
    mondays = [start + i * WEEK for i in range((monday_of(today) - start).days // 7 + 1)]
    return [build_week(m, inside(invoices, 'invoice_date', m), inside(days, 'business_date', m), inside(moves, 'record_date', m), today) for m in mondays]


def average(weeks):
    """The last four whole weeks, dollars over dollars, and the four whole weeks before them. A week with something
    missing is left out of both its food and its sales, so it moves neither."""
    done = [w for w in weeks if w['state'] == 'complete']
    if not done: return None
    last, before = done[-AVERAGE_WEEKS:], done[-2 * AVERAGE_WEEKS:-AVERAGE_WEEKS]

    def over(part):
        food, bought, sold = (sum((w[k] for w in part), Decimal(0)) for k in ('food', 'bought', 'sales'))
        return {'start': part[0]['week_start'], 'end': part[-1]['week_end'], 'food': food, 'bought': bought, 'sales': sold,
                'food_percent': percent(food, sold), 'bought_percent': percent(bought, sold)}
    was = over(before) if len(before) == AVERAGE_WEEKS else None
    return {**over(last), 'weeks': len(last), 'skipped': sum(w['state'] == 'incomplete' and w['week_start'] > last[0]['week_start'] for w in weeks),
            'before': was and {k: was[k] for k in ('food_percent', 'bought_percent', 'start', 'end')}}


# The version of each invoice that counts: the one on the record (its latest correction), else the newest brought in.
# Documents numbered TEST-ONLY are leftovers of acceptance tests, not purchases.
# One invoice number brought in twice (at the other store, or here under another account) counts where it was put on
# the record. Until it is, both show it as twice.
INVOICES = '''SELECT d.id AS version_id, i.vendor_id, coalesce(n.name,i.vendor_id) AS vendor_name, i.document_type, i.document_number AS number, d.invoice_date,
        p.document_version_id IS NOT NULL AS posted, d.customer_name_snapshot AS customer_name, s.name_snapshot AS ship_to,
        d.total_source, d.subtotal_source, d.fees_source, d.tax_source, d.discount_source, d.net_after_adjustment_source, d.net_before_adjustment_source,
        d.delivery_adjustment_source,
        coalesce(lower(btrim(d.document_type_raw))='fwc_inv',false) AS pickup, coalesce(o.again,false) AND (p.document_version_id IS NULL OR o.posted) AS twice
    FROM purchasing.document_identities i
    LEFT JOIN LATERAL (SELECT c.document_version_id FROM purchasing.current_posting_lines c WHERE c.document_id=i.id LIMIT 1) p ON true
    JOIN LATERAL (SELECT v.* FROM purchasing.document_versions v WHERE v.document_id=i.id AND (p.document_version_id IS NULL OR v.id=p.document_version_id)
        ORDER BY v.revision DESC LIMIT 1) d ON true
    LEFT JOIN LATERAL (SELECT true AS again, bool_or(EXISTS (SELECT 1 FROM purchasing.current_posting_lines c WHERE c.document_id=x.id)) AS posted
        FROM purchasing.document_identities x WHERE i.vendor_id=ANY($4) AND x.id<>i.id AND x.vendor_id=i.vendor_id AND x.document_type=i.document_type
        AND x.document_number=i.document_number HAVING count(*)>0) o ON true
    LEFT JOIN public.vendors n ON n.id=i.vendor_id
    LEFT JOIN purchasing.document_parties s ON s.document_version_id=d.id AND s.party_role='ship_to'
    WHERE i.store_id=$1 AND (p.document_version_id IS NOT NULL OR o.posted IS NOT TRUE) AND i.document_number NOT LIKE 'TEST-ONLY%' AND (d.invoice_date BETWEEN $2 AND $3 OR d.invoice_date IS NULL)
    ORDER BY d.invoice_date, i.vendor_id, i.document_number'''
LINES = '''SELECT l.document_version_id AS version_id, l.description_snapshot AS description, l.vendor_category_raw AS category, l.extended_amount_source AS amount,
        m.classification AS decided
    FROM purchasing.document_lines l
    LEFT JOIN (purchasing.current_posting_lines c JOIN purchasing.mapping_decisions m ON m.id=c.mapping_id) ON c.line_id=l.id
    WHERE l.document_version_id=ANY($1::uuid[]) ORDER BY l.document_version_id, l.line_ordinal'''
HEADER = ('total_source', 'subtotal_source', 'fees_source', 'tax_source', 'discount_source', 'net_after_adjustment_source', 'net_before_adjustment_source', 'delivery_adjustment_source')


async def read_invoices(conn, store, start, end):
    """This store's invoices dated in the range, each with its lines; and how many carry no date a week could hold."""
    rows = [dict(r) for r in await conn.fetch(INVOICES, store, start, end, list(DELIVERIES))]
    dated = {r['version_id']: {**{k: v for k, v in r.items() if k not in HEADER}, 'header': {k: r[k] for k in HEADER}, 'lines': []}
             for r in rows if r['invoice_date'] is not None}
    for x in await conn.fetch(LINES, list(dated)): dated[x['version_id']]['lines'].append(dict(x))
    return list(dated.values()), len(rows) - len(dated)


async def read_moves(conn, store, start, end):
    """Stock received from, or by, another store at cost (store_transfers.py): in for the one, out for the other. It is
    the kind of thing the invoice line that priced it is."""
    if not await analytics._has(conn, 'actual_inventory.transfer_movements'): return []
    rows = await conn.fetch('''SELECT v.record_date, v.cost_amount AS cost, i.vendor_id, l.vendor_category_raw AS category, l.description_snapshot AS description,
            m.classification AS decided
        FROM actual_inventory.transfer_movements v JOIN actual_inventory.store_transfers t ON t.id=v.transfer_id
        JOIN purchasing.mapping_decisions m ON m.id=t.cost_mapping_id JOIN purchasing.document_lines l ON l.id=m.line_id
        JOIN purchasing.document_versions d ON d.id=l.document_version_id JOIN purchasing.document_identities i ON i.id=d.document_id
        WHERE v.store_id=$1 AND v.record_date BETWEEN $2 AND $3''', store, start, end)
    return [{'record_date': r['record_date'], 'cost': r['cost'], 'kind': sort_line(r['vendor_id'], r['category'], r['description'], r['decided'])} for r in rows]


def today_of(now):
    """The day the page is on. It turns when yesterday's sales are due from Toast, so a Monday never opens on a week
    that only waits for the morning's sync."""
    return (now.astimezone(ZoneInfo(order_calendar.DEFAULT_ZONE)) - timedelta(hours=analytics.SALES_DUE_HOUR)).date()


def span(today):
    return monday_of(today) - WEEKS * WEEK, today


async def report(conn, store, now, source=None):
    today = today_of(now)
    start, end = span(today)
    base = {'store_id': store, 'available': False, 'today': today}
    if store not in STORES: return {**base, 'reason': 'store'}
    if not await analytics._has(conn, 'purchasing.document_versions', 'purchasing.current_posting_lines'): return {**base, 'reason': 'invoices'}
    source = source or toast_sales.Local(conn)
    problem = await source.problem()
    if problem: return {**base, **analytics.no_sales(problem)}
    invoices, undated = await read_invoices(conn, store, start, end)
    weeks = build_weeks(invoices, await source.days(analytics.TOAST_STORE[store], start, end), await read_moves(conn, store, start, end), start, today)
    return {**base, 'available': True, 'average': average(weeks), 'weeks': weeks, 'undated': undated}


async def week_detail(conn, store, monday):
    """One week's invoices, and what was bought by name under each kind, biggest first: where a misplaced line shows."""
    invoices, _ = await read_invoices(conn, store, monday, monday + timedelta(days=6))
    lines = {}
    for doc in invoices:
        for x in doc['lines']:
            key = (sort_line(doc['vendor_id'], x['category'], x['description'], x['decided']), doc['vendor_name'], (x['description'] or '').strip() or 'No name on the line')
            lines[key] = lines.get(key, Decimal(0)) + (x['amount'] or 0)
    bought = [{'kind': k, 'vendor': v, 'name': n, 'amount': a} for (k, v, n), a in sorted(lines.items(), key=lambda i: (-i[1], i[0]))]
    return {'store_id': store, 'week_start': monday, 'lines': bought,
            'invoices': [{'vendor': d['vendor_name'], 'number': d['number'], 'type': d['document_type'], 'date': d['invoice_date'], 'posted': d['posted'],
                          'amount': sum((x['amount'] or 0 for x in d['lines']), Decimal(0))} for d in invoices]}


def create_router(pool_factory, store_check, manager_authorize, clock=lambda: datetime.now().astimezone()):
    router = APIRouter()

    def on():
        if not enabled(): raise HTTPException(503, 'Weekly food cost is not switched on')

    async def read(stores, now):
        # The door is asked before a database connection is held, and the stores share one, as in analytics.py.
        sources = await asyncio.gather(*(toast_sales.for_days(analytics.TOAST_STORE[store] if store in STORES else None, *span(today_of(now))) for store in stores))
        async with pool_factory().acquire() as conn, conn.transaction(isolation='repeatable_read', readonly=True):
            return [await report(conn, store, now, source) for store, source in zip(stores, sources)]

    @router.get('/api/pg/food-cost/{store}')
    async def one(store: str, request: Request):
        on(); store_check(store); manager_authorize(request, store, False, require='see_analytics')
        return purchase_api.serial((await read([store], clock()))[0])

    @router.get('/api/pg/food-cost/{store}/weeks/{monday}')
    async def week(store: str, monday: date, request: Request):
        on(); store_check(store); manager_authorize(request, store, False, require='see_analytics')
        start, end = span(today_of(clock()))
        if monday.weekday() or not start <= monday <= end: raise HTTPException(422, 'Choose a week the page shows, by its Monday')
        async with pool_factory().acquire() as conn, conn.transaction(isolation='repeatable_read', readonly=True):
            return purchase_api.serial(await week_detail(conn, store, monday))

    @router.get('/api/pg/food-cost-summary')
    async def every(request: Request):
        """The four-week figure for each store this login may see, for the Ownership dashboard."""
        on()
        stores, refused = [], None
        for store in STORES:
            store_check(store)
            try:
                manager_authorize(request, store, False, require='see_analytics'); stores.append(store)
            except HTTPException as e:
                if e.status_code != 403: raise
                refused = e
        if not stores: raise refused
        reports = await read(stores, clock())
        return purchase_api.serial({'stores': [{k: r.get(k) for k in ('store_id', 'available', 'reason', 'today', 'average')} for r in reports]})

    return router
