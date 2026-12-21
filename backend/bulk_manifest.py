"""Bulk delivery manifest PDF (Jeff 2026-12-21: "Create manifest, and ultimately those will be emailed to the GM's at
each store, another step we can do later, but for now issue a pdf that I can manually send.").

One manifest per signed-off Bulk request (bulk_supply.py): the maker's 'fulfill' step is its content, what was sent,
what stays at the making kitchen for the owner, packaging, the per-item comments the Bulk Prep Sheet writes into the
sign-off note ("Item: comment" lines) and the run note. The owner's 'accept' step, once signed, fills the received
block. Read only: nothing is written, and the same bytes can later be attached to an email to the GMs.

The layout follows Jeff's own manifests (jmax-bulk-prep tools/make_manifest.py): title, a header grid, one row per
item with a check box, then a signature block. Costs are left out: the app has no reviewed cost for prepared items
yet (prep batches, observations and periods all report cost 'not_calculated'), so nothing here prices a line.
"""
import math
import re
from datetime import date, datetime, timedelta
from decimal import Decimal
from io import BytesIO
from uuid import UUID
from xml.sax.saxutils import escape
from zoneinfo import ZoneInfo

from fastapi import HTTPException, Request
from fastapi.responses import Response
import bulk_prep_sheet as sheet
import bulk_supply as bulk
import prep_day_tasks as day_tasks
from bulk_quick_count import STORE_ZONE

# How each store reads on the page when public.stores has no name for it.
SHORT = {'berts': "Bert's", 'rudds': "Rudd's", 'papa': "Papa Leoni's"}
MADE_BY = 'Bulk prep sheet: made by '
RUN_NOTE = 'Run note: '


def short(store):
    return SHORT.get(store, store)


def plain(value):
    """A decimal as the sheet shows it: no trailing zeros, no exponent ("36", "1.75")."""
    if value is None: return None
    text = format(Decimal(str(value)).normalize(), 'f')
    return '0' if text in ('-0', '') else text


def unit_text(unit):
    return str(unit or '').replace('_', ' ')


def plural(value, unit, many=None):
    return f"{plain(value)} {unit if Decimal(str(value)) == 1 else (many or unit + 's')}"


def amount(base, line, per_batch, container):
    """An amount sent or kept, read the way the Bulk Prep Sheet reads it: pieces for items counted one by one (a count
    base unit: steaks and chops), otherwise the owner's backup container when the item has one, else batches of the
    maker's recipe, with the batches and the volume or weight underneath. Returns (main, underneath)."""
    if base is None: return ('—', '')
    base = Decimal(str(base))
    factor = Decimal(str(line['factor'])) if line.get('factor') is not None else None
    exact = day_tasks.exact_source_quantity(base, factor) if factor else None
    volume = f"{plain(exact)} {unit_text(line['source_unit'])}" if exact is not None else f"{plain(base)} {unit_text(line['base_unit'])}"
    if line.get('count_unit'): return (volume, '')
    if base == 0: return ('0', '')
    unit, per = container
    boxes = sheet.in_batches(base, per) if unit else None
    batches = sheet.in_batches(base, per_batch) if per_batch else None
    batch_text = plural(batches, 'batch', 'batches') if batches is not None else None
    if boxes is not None:
        return (plural(boxes, unit), ' · '.join(x for x in (batch_text, volume) if x))
    if batch_text: return (batch_text, volume)
    return (volume, '')


def split_note(note, names):
    """The sign-off note as the Bulk Prep Sheet writes it (BulkPrepSheet.js signOffNote): who made it, one
    "Item: comment" line per item comment, then "Run note: ..." (which may run over several lines). Anything else,
    such as a note typed in the Bulk supply panel, is kept as the sign-off note."""
    made_by, comments, run, other = None, {}, [], []
    by_length = sorted(names.items(), key=lambda kv: -len(kv[1]))
    in_run = False
    for row in str(note or '').splitlines():
        if in_run: run.append(row); continue
        if row.startswith(RUN_NOTE): in_run = True; run.append(row[len(RUN_NOTE):]); continue
        if made_by is None and row.startswith(MADE_BY): made_by = row[len(MADE_BY):].strip(); continue
        hit = next((o for o, n in by_length if row.startswith(f'{n}: ') and o not in comments), None)
        if hit is not None: comments[hit] = row[len(names[hit]) + 2:].strip(); continue
        if row.strip(): other.append(row.strip())
    return {'made_by': made_by, 'comments': comments, 'run_note': '\n'.join(run).strip() or None, 'other_note': '\n'.join(other) or None}


async def shelf_life_days(conn, store, product_id, name):
    """Shelf life in days for a prepared item, from the legacy prep item it was reviewed against (the current
    crosswalk in prep_mapping.py), else from the one active legacy prep item at the same store with the same name.
    None when staging holds no shelf life for it."""
    if not await conn.fetchval("SELECT to_regclass('public.prep_items') IS NOT NULL"): return None
    if await conn.fetchval("SELECT to_regclass('prep_inventory.legacy_crosswalks') IS NOT NULL"):
        days = await conn.fetchval('''SELECT p.shelf_life_days FROM prep_inventory.legacy_crosswalks c JOIN public.prep_items p ON p.id=c.source_id AND p.store_id=c.store_id
            WHERE c.store_id=$1 AND c.product_id=$2 AND c.source_type='prep_item' AND p.shelf_life_days IS NOT NULL
            AND NOT EXISTS(SELECT 1 FROM prep_inventory.legacy_crosswalks n WHERE n.predecessor_id=c.id) ORDER BY c.confirmed_at DESC LIMIT 1''', store, product_id)
        if days is not None: return days
    found = {r['shelf_life_days'] for r in await conn.fetch('''SELECT shelf_life_days FROM public.prep_items WHERE store_id=$1 AND active
        AND lower(btrim(name))=lower(btrim($2)) AND shelf_life_days IS NOT NULL''', store, name)}
    return found.pop() if len(found) == 1 else None


def use_by(made, days):
    """Made day counts as day one (Jeff's make_manifest.py: date + life_days - 1); part days are not counted."""
    if days is None: return None
    days = Decimal(str(days))
    if not days.is_finite() or days <= 0: return None
    return made + timedelta(days=max(math.floor(days) - 1, 0))


def local(stamp):
    if stamp is None: return None
    if isinstance(stamp, str): stamp = datetime.fromisoformat(stamp)
    return stamp.astimezone(ZoneInfo(STORE_ZONE))


async def store_names(conn, stores):
    rows = {}
    if await conn.fetchval("SELECT to_regclass('public.stores') IS NOT NULL"):
        rows = {r['id']: r['name'] for r in await conn.fetch('SELECT id, name FROM public.stores WHERE id = ANY($1::text[])', list(stores))}
    return {s: rows.get(s) or short(s) for s in stores}


async def count_units(conn):
    return {r['unit_code'] for r in await conn.fetch("SELECT unit_code FROM purchasing.base_units WHERE dimension='count'")}


async def conversions_at(conn, store, at):
    """The store's prepared products, unit conversions, recipes and plans as they stood at a moment (the sign-off), so a
    manifest keeps reading the shipment the way it was signed off after a conversion or recipe yield changes. Only the
    fields container_for and maker_yields read; each table keeps every revision with the time it was saved."""
    products = await conn.fetch('''SELECT DISTINCT ON(product_id) id, product_id FROM prep_inventory.product_versions
        WHERE store_id=$1 AND confirmed_at<=$2 ORDER BY product_id, revision DESC''', store, at)
    profiles = await conn.fetch('''SELECT DISTINCT ON(product_version_id, source_unit) product_version_id, source_unit, base_units_per_source_unit
        FROM prep_inventory.unit_profiles WHERE store_id=$1 AND confirmed_at<=$2 ORDER BY product_version_id, source_unit, revision DESC''', store, at)
    recipes = await conn.fetch('''SELECT DISTINCT ON(product_id) id, usable_base_yield FROM prep_inventory.recipe_versions
        WHERE store_id=$1 AND recorded_at<=$2 ORDER BY product_id, revision DESC''', store, at)
    plans = await conn.fetch('''SELECT DISTINCT ON(product_id) product_id, recipe_version_id, track, schedule, active FROM prep_inventory.planning_versions
        WHERE store_id=$1 AND recorded_at<=$2 ORDER BY product_id, revision DESC''', store, at)
    ids = {str(r['id']) for r in recipes}
    return {'products': [{'id': str(r['id']), 'product_id': str(r['product_id'])} for r in products],
            'unitProfiles': [{'product_version_id': str(r['product_version_id']), 'source_unit': r['source_unit'],
                              'base_units_per_source_unit': r['base_units_per_source_unit']} for r in profiles],
            'recipes': [{'id': str(r['id']), 'usable_base_yield': r['usable_base_yield']} for r in recipes],
            'plans': [dict(r, product_id=str(r['product_id']), recipe_version_id=str(r['recipe_version_id']),
                           reviewNeeded=str(r['recipe_version_id']) not in ids) for r in plans]}


async def manifest(conn, store, request_id):
    """Everything the PDF prints, read from the signed-off request."""
    await bulk.ready(conn)
    if not await conn.fetchval('SELECT 1 FROM prep_inventory.bulk_requests WHERE id=$1 AND $2 IN (store_id, maker_store_id)', request_id, store):
        raise HTTPException(404, 'Bulk request is not for this location')
    request = await bulk.one(conn, request_id)
    fulfill = next((e for e in reversed(request['events']) if e['action'] == 'fulfill'), None)
    if fulfill is None: raise HTTPException(409, 'Nothing has been signed off for this Bulk request yet, so there is no manifest')
    accept = next((e for e in reversed(request['events']) if e['action'] == 'accept'), None)
    owner, maker = request['store_id'], request['maker_store_id']
    names = await store_names(conn, (owner, maker))
    at = fulfill['created_at'] if not isinstance(fulfill['created_at'], str) else datetime.fromisoformat(fulfill['created_at'])
    theirs, ours = await conversions_at(conn, owner, at), await conversions_at(conn, maker, at)  # as signed off, not as today
    yields, counted = sheet.maker_yields(ours), await count_units(conn)
    signed = local(fulfill['created_at'])
    made = min(date.fromisoformat(str(request['run_date'])), signed.date())  # the earlier day, so a use-by is never late
    note = split_note(fulfill['note'], {l['ordinal']: l['name'] for l in request['lines']})
    lines = []
    for l in request['lines']:
        line = dict(l, count_unit=l['base_unit'] in counted)
        per_batch, box = yields.get(str(l['maker_product_id'])), sheet.container_for(theirs, l['product_id'])
        days = await shelf_life_days(conn, owner, UUID(str(l['product_id'])), l['name'])
        if days is None: days = await shelf_life_days(conn, maker, UUID(str(l['maker_product_id'])), l['name'])
        sent = Decimal(str(l['sent_base_quantity'] or 0)) + Decimal(str(l['held_base_quantity'] or 0))
        lines.append({'ordinal': l['ordinal'], 'name': l['name'], 'sent': amount(l['sent_base_quantity'], line, per_batch, box),
                      'kept': amount(l['held_base_quantity'], line, per_batch, box) if Decimal(str(l['held_base_quantity'] or 0)) > 0 else None,
                      'received': amount(l['accepted_base_quantity'], line, per_batch, box) if accept else None,
                      'packaging': l['packaging'], 'use_by': use_by(made, days) if sent > 0 else None, 'shelf_life_days': days,
                      'comment': note['comments'].get(l['ordinal'])})
    return {'request_id': str(request['id']), 'kind': request['kind'], 'run_date': str(request['run_date']), 'made_date': made.isoformat(),
            'owner': owner, 'maker': maker, 'owner_name': names[owner], 'maker_name': names[maker], 'handoff': fulfill['handoff'],
            'signed_off_by': fulfill['actor'], 'signed_off_at': signed.isoformat(), 'made_by': note['made_by'],
            'run_note': note['run_note'], 'sign_off_note': note['other_note'], 'request_note': request['note'],
            'received': {'by': accept['actor'], 'at': local(accept['created_at']).isoformat(), 'note': accept['note']} if accept else None,
            'lines': lines, 'cost': 'not_shown'}


def file_name(data):
    who = re.sub(r'[^A-Za-z0-9]+', '', short(data['owner'])) or 'Store'
    return f"{who}-Manifest-{data['run_date']}{'-spot' if data['kind'] == 'spot' else ''}.pdf"


def render(data):
    """The manifest as PDF bytes (ReportLab, already a backend requirement)."""
    from reportlab.lib import colors
    from reportlab.lib.pagesizes import letter
    from reportlab.lib.styles import ParagraphStyle
    from reportlab.lib.units import inch
    from reportlab.platypus import Flowable, Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

    H1 = ParagraphStyle('h1', fontName='Helvetica-Bold', fontSize=15, leading=18)
    C = ParagraphStyle('c', fontName='Helvetica', fontSize=9.5, leading=11.5)
    CB = ParagraphStyle('cb', parent=C, fontName='Helvetica-Bold')
    S = ParagraphStyle('s', fontName='Helvetica', fontSize=7.5, leading=9, textColor=colors.HexColor('#444444'))
    N = ParagraphStyle('n', fontName='Helvetica', fontSize=8.5, leading=10.5)
    t = lambda v: escape(str(v)).replace('\n', '<br/>') if v not in (None, '') else ''

    class Box(Flowable):
        def wrap(self, aw, ah): return 9, 9
        def draw(self): self.canv.setLineWidth(1); self.canv.rect(0, 0, 9, 9)

    def grid(table, extra=()):
        table.setStyle(TableStyle([('GRID', (0, 0), (-1, -1), 0.6, colors.black), ('VALIGN', (0, 0), (-1, -1), 'TOP'),
                                   ('LINEBELOW', (0, 0), (-1, 0), 1.2, colors.black), ('TOPPADDING', (0, 0), (-1, -1), 4),
                                   ('BOTTOMPADDING', (0, 0), (-1, -1), 4), ('LEFTPADDING', (0, 0), (-1, -1), 4),
                                   ('RIGHTPADDING', (0, 0), (-1, -1), 4)] + list(extra)))
        return table

    def two(main, under):
        return [Paragraph(t(main), CB)] + ([Paragraph(t(under), S)] if under else [])

    run = date.fromisoformat(data['run_date'])
    signed = datetime.fromisoformat(data['signed_off_at'])
    maker, owner = short(data['maker']), short(data['owner'])
    ref = f"{'Spot' if data['kind'] == 'spot' else 'Bulk run'} {run.strftime('%m/%d/%Y')} · request {data['request_id'][:8]}"
    story = [Paragraph('BULK PREP DELIVERY MANIFEST', H1), Spacer(1, 4)]
    signer = str(data['signed_off_by'] or '') + (f" (made by {data['made_by']})" if data['made_by'] else '')
    info = [[Paragraph('<b>Run date</b>', C), Paragraph(t(run.strftime('%A %m/%d/%Y')), C), Paragraph('<b>Handoff</b>', C),
             Paragraph(f"<b>{'Delivery' if data['handoff'] == 'delivery' else 'Pickup'}</b>", C)],
            [Paragraph('<b>From</b>', C), Paragraph(t(f"{data['maker_name']} kitchen (Bulk prep)"), C), Paragraph('<b>To</b>', C), Paragraph(t(data['owner_name']), C)],
            [Paragraph('<b>Request</b>', C), Paragraph(t(ref), C), Paragraph('<b>Signed off</b>', C),
             Paragraph(t(f"{signer}, {signed.strftime('%m/%d/%Y %I:%M %p')}"), C)]]
    story += [grid(Table(info, colWidths=[0.85 * inch, 2.9 * inch, 0.85 * inch, 2.9 * inch])), Spacer(1, 6)]

    lines = data['lines']
    cols = [('', 0.3, lambda l: Box()), ('Item', 1.5, lambda l: Paragraph(t(l['name']), C)), ('Sent', 1.35, lambda l: two(*l['sent']))]
    if any(l['kept'] for l in lines): cols.append((f'Kept at {maker}', 1.05, lambda l: two(*l['kept']) if l['kept'] else ''))
    cols.append(('Packaging', 1.1, lambda l: Paragraph(t(l['packaging']), C)))
    if any(l['use_by'] for l in lines): cols.append(('Use by', 0.75, lambda l: Paragraph(t(l['use_by'].strftime('%a %m/%d') if l['use_by'] else ''), C)))
    if data['received']: cols.append(('Received', 1.0, lambda l: two(*l['received'])))
    cols.append(('Comment', None, lambda l: Paragraph(t(l['comment']), C)))
    # The comment takes what is left of the 7.5 in line, at least 1.4 in; the other columns narrow to make room.
    fixed = sum(w for _, w, _ in cols[1:] if w is not None)
    scale = min(1.0, (7.5 - 0.3 - 1.4) / fixed)
    widths = [0.3 * inch] + [(w * scale if w is not None else 7.5 - 0.3 - fixed * scale) * inch for _, w, _ in cols[1:]]
    rows = [[Paragraph(f'<b>{t(h)}</b>', C) for h, _, _ in cols]] + [[f(l) for _, _, f in cols] for l in lines]
    story.append(grid(Table(rows, colWidths=widths, repeatRows=1)))
    story.append(Spacer(1, 4))
    how = ('Amounts read as on the Bulk Prep Sheet: in the backup container where the item has one, else in batches of '
           f"{maker} recipe, with the batches and the volume or weight underneath; steaks and chops by the piece. ")
    if any(l['kept'] for l in lines): how += f"Kept at {maker} is still {owner} stock and counts toward the {owner} par. "
    if any(l['use_by'] for l in lines): how += 'Use by counts the day it was made as day one. '
    how += 'No cost is shown: the app has no reviewed cost for prepared items yet.'
    story.append(Paragraph(t(how), N))
    for label, key in (('Run note', 'run_note'), ('Sign-off note', 'sign_off_note')):
        if data[key]: story += [Spacer(1, 6), Paragraph(f'<b>{label}</b>', C), Paragraph(t(data[key]), C)]
    story.append(Spacer(1, 12))
    got = data['received']
    at = datetime.fromisoformat(got['at']) if got else None
    sig = [[Paragraph(f'Received at {t(owner)} by:', C), Paragraph(t(got['by']) if got else '', CB), Paragraph('Date:', C),
            Paragraph(t(at.strftime('%m/%d/%Y')) if at else '', CB), Paragraph('Time:', C), Paragraph(t(at.strftime('%I:%M %p')) if at else '', CB)]]
    table = Table(sig, colWidths=[1.55 * inch, 2.5 * inch, 0.5 * inch, 1.2 * inch, 0.5 * inch, 1.25 * inch], rowHeights=[0.4 * inch])
    table.setStyle(TableStyle([('LINEBELOW', (1, 0), (1, 0), 0.8, colors.black), ('LINEBELOW', (3, 0), (3, 0), 0.8, colors.black),
                               ('LINEBELOW', (5, 0), (5, 0), 0.8, colors.black), ('VALIGN', (0, 0), (-1, -1), 'BOTTOM')]))
    story.append(table)
    if got and got['note']: story += [Spacer(1, 4), Paragraph(t(f"Received note: {got['note']}"), N)]

    def footer(canvas, doc):
        canvas.setFont('Helvetica', 7.5)
        canvas.drawRightString(letter[0] - 0.5 * inch, 0.3 * inch, f"Manifest {run.strftime('%m/%d/%Y')} - {owner} from {maker} - page {doc.page}")

    out = BytesIO()
    SimpleDocTemplate(out, pagesize=letter, leftMargin=0.5 * inch, rightMargin=0.5 * inch, topMargin=0.5 * inch, bottomMargin=0.5 * inch,
                      title=f"{owner} Bulk manifest {data['run_date']}", author=f'{maker} Bulk kitchen').build(story, onFirstPage=footer, onLaterPages=footer)
    return out.getvalue()


def install_routes(router, context):
    # Read only: the making store (it signed off) and the requesting store's managers (its own requests).
    @router.get('/{store_id}/bulk-requests/{request_id}/manifest.pdf')
    async def manifest_pdf(store_id: str, request_id: UUID, request: Request):
        _, pool = await context(request, store_id)
        async with pool.acquire() as conn, conn.transaction(isolation='repeatable_read', readonly=True):
            data = await manifest(conn, store_id, request_id)
        return Response(render(data), media_type='application/pdf',
                        headers={'Content-Disposition': f'attachment; filename="{file_name(data)}"', 'Cache-Control': 'no-store'})
