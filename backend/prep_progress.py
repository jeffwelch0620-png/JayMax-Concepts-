"""Prep progress (Jeff 2026-12-21): one read-only page per store, day and prep track for the Prep Manager and the
store's managers. For each prep item: what was planned or needed, what was made, where it stands, the exceptions
(finished short, above plan, review required, made short of a request, held back, not started or not finished) and
the comments already saved with the work (manager commands, plan and override notes, production notes, cooks'
shortage reports, the Bulk sign-off and acceptance notes).

It only reads what the existing workflows saved and acts on nothing: the dated prep workflow (prep_execution.py),
the Bulk prep sheet (bulk_prep_sheet.py) and the Bulk supply steps (bulk_supply.py) stay where the work is done.
A store whose Bulk is made at another store (bulk_supply.MAKERS: Bert's at Rudd's) gets a read-only copy of its own
part of that run: what it requested, what the making store signed off as made, sent and held, and what it accepted.
That copy is read under the requesting store's own access and never opens the making store's sheet."""
from datetime import date
from decimal import Decimal, localcontext
from uuid import UUID

from fastapi import HTTPException, Request
import acceptance_queue
import bulk_prep_sheet as sheet
import bulk_supply as bulk
import prep_day_tasks as day_tasks
import prep_execution as execution
import prep_planning as planning
import prep_tracks
import staff_shortages
from purchase_api import serial

COMMANDS = {'release': 'Released the plan', 'reopen': 'Reopened the plan', 'complete': 'Finished with production',
            'link': 'Linked production', 'finish': 'Marked finished', 'reconcile': 'Reviewed changed production'}
SUPPLY_STEPS = {'fulfill': 'Signed off as made', 'accept': 'Accepted', 'cancel': 'Cancelled'}
SHORT_REASONS = {'out_of_ingredient': 'out of an ingredient', 'ran_out_of_time': 'ran out of time', 'equipment': 'equipment', 'other': 'other'}


def dec(value):
    return Decimal(str(value)) if value is not None else None


def less(a, b):
    """a - b, exact."""
    with localcontext() as ctx:
        ctx.prec = 100
        return a - b


def total(values):
    with localcontext() as ctx:
        ctx.prec = 100
        return sum(values, Decimal(0))


def amount(base, factor, base_unit, source_unit):
    """An amount for display: in the item's par unit when it is exact there, always in its base unit."""
    if base is None: return None
    source = day_tasks.exact_source_quantity(base, factor) if factor else None
    return {'base_quantity': base, 'base_unit': base_unit, 'quantity': source, 'unit': source_unit if source is not None else None}


def comment(source, text, at=None, by=None):
    return {'source': source, 'text': text, 'at': at, 'by': by}


def exception(code, text):
    return {'code': code, 'text': text}


async def unavailable(part):
    """Run one part of the read; a part that is not set up or not enabled says so instead of failing the page."""
    try:
        return await part()
    except HTTPException as e:
        return {'available': False, 'message': e.detail if isinstance(e.detail, str) else 'Not available'}


async def has(conn, table):
    return await conn.fetchval('SELECT to_regclass($1) IS NOT NULL', table)


async def production(conn, store, day):
    """Current production recorded at the store for the day (corrections applied, voids left out), by product."""
    if not await has(conn, 'prep_inventory.batch_events'): return {}
    rows = await conn.fetch('''SELECT e.id, e.root_id, e.product_id, e.kind, e.reason, e.performed_at, e.recorded_by, e.base_unit,
            e.review_snapshot->>'usableBaseOutput' AS output FROM prep_inventory.batch_events e
        WHERE e.store_id=$1 AND e.business_date=$2 AND coalesce(to_jsonb(e)->>'source_kind','production')='production' AND e.kind<>'void'
          AND NOT EXISTS(SELECT 1 FROM prep_inventory.batch_events n WHERE n.predecessor_id=e.id)
        ORDER BY e.performed_at, e.id''', store, day)
    found = {}
    for r in rows:
        found.setdefault(str(r['product_id']), []).append(dict(r))
    return found


async def linked_roots(conn, store):
    if not await has(conn, 'prep_inventory.execution_events'): return set()
    return {str(r['batch_root_id']) for r in await conn.fetch(
        "SELECT batch_root_id FROM prep_inventory.execution_events WHERE store_id=$1 AND action IN ('complete','link') AND batch_root_id IS NOT NULL", store)}


def production_comments(batches):
    return [comment('Correction' if b['kind'] == 'replacement' else 'Production note', b['reason'], b['performed_at'], b['recorded_by']) for b in batches]


def task_state(progress, planned, made):
    """Where a dated task stands. 'unconfirmed' when this database cannot report task progress."""
    if progress is None: return 'unconfirmed'
    if progress['needs_review']: return 'review_required'
    if progress['closed']: return 'finished_short' if planned is not None and made < planned else 'finished'
    return 'in_progress' if made > 0 or dec(progress.get('effective_base_quantity') or 0) > 0 else 'open'


async def dated_track(conn, store, day, track, made_today, linked, waiting, shortages):
    """The dated plan for the track and each included task's progress (prep_execution.state)."""
    await day_tasks.ready(conn)
    current = await day_tasks.latest(conn, store, day, track)
    try:
        await execution.ready(conn)
        state = await execution.state(conn, store, day, track)
        progress_note = None if state['progress_supported'] else 'Task progress is not set up in this database; made amounts are not confirmed.'
    except HTTPException as e:
        state, progress_note = None, f'Task progress is not available: {e.detail}'
    section = {'track': track, 'available': True, 'message': progress_note, 'has_plan': current is not None,
               'status': state['status'] if state else ('draft' if current else None), 'revision': state['revision'] if state else 0,
               'items': [], 'comments': [], 'exceptions': []}
    if not current:
        section['exceptions'].append(exception('no_plan', 'No dated plan is saved for this day.'))
        return section
    section['comments'].append(comment('Plan note', current['note'], current['recorded_at'], current['actor']))
    if state:
        for e in state['history']:
            if e['action'] in ('release', 'reopen'): section['comments'].append(comment(COMMANDS[e['action']], e['reason'], e['recorded_at'], e['actor']))
    if section['status'] != 'released':
        section['exceptions'].append(exception('not_released', 'The plan is saved but not released to the kitchen yet.'))
    tasks = [dict(t) for t in await conn.fetch('SELECT * FROM prep_inventory.day_tasks WHERE version_id=$1 ORDER BY ordinal', UUID(current['id']))]
    progress = {p['task_id']: p for p in (state or {}).get('task_progress') or []}
    history = (state or {}).get('history') or []
    for t in tasks:
        if not t['included']: continue
        snap, task_id, product = t['task_snapshot'], str(t['id']), str(t['product_id'])
        factor, base_unit, source_unit = dec(t['factor']), snap.get('base_unit'), snap.get('source_unit')
        p = progress.get(task_id) if state and state['progress_supported'] else None
        planned = dec(t['planned_base_quantity'])
        made = dec(p['reviewed_base_quantity']) if p else Decimal(0)
        status = task_state(p, planned, made)
        item = {'task_id': task_id, 'product_id': product, 'name': snap.get('name'), 'state': status,
                'planned': amount(planned, factor, base_unit, source_unit), 'made': amount(made, factor, base_unit, source_unit) if p else None,
                'remaining': None, 'above_plan': None, 'exceptions': [], 'comments': []}
        if snap.get('override_reason'): item['comments'].append(comment('Par exception', snap['override_reason']))
        if snap.get('issue'): item['exceptions'].append(exception('plan_issue', snap['issue']))
        if p and planned is not None and status != 'review_required':
            item['remaining'] = amount(max(less(planned, made), Decimal(0)), factor, base_unit, source_unit)
            above = max(less(made, planned), Decimal(0))
            if above > 0:
                item['above_plan'] = amount(above, factor, base_unit, source_unit)
                item['exceptions'].append(exception('above_plan', 'Made more than planned.'))
        if status == 'finished_short': item['exceptions'].append(exception('finished_short', 'Finished with a shortfall.'))
        if status == 'review_required': item['exceptions'].append(exception('review_required', 'Production changed after it was recorded against this task; a manager reviews it.'))
        if section['status'] == 'released' and status == 'open': item['exceptions'].append(exception('not_started', 'Not started yet.'))
        if section['status'] == 'released' and status == 'in_progress': item['exceptions'].append(exception('not_finished', 'Started, not finished yet.'))
        for e in history:
            if e.get('task_id') == task_id and e['action'] in COMMANDS: item['comments'].append(comment(COMMANDS[e['action']], e['reason'], e['recorded_at'], e['actor']))
        recorded = made_today.get(product, [])
        item['comments'] += production_comments([b for b in recorded if str(b['root_id']) in linked])
        loose = [b for b in recorded if str(b['root_id']) not in linked]
        if loose:
            item['not_linked'] = amount(total(dec(b['output'] or 0) for b in loose), factor, base_unit, source_unit)
            item['exceptions'].append(exception('not_linked', 'Production was recorded today but is not linked to this task yet.'))
            item['comments'] += production_comments(loose)
        reports = [w for w in waiting if str(w.get('task_id')) == task_id]
        if reports: item['exceptions'].append(exception('waiting_acceptance', f'{len(reports)} cook output report(s) waiting for a manager in the acceptance queue.'))
        for s in shortages:
            if str(s['task_id']) == task_id:
                item['exceptions'].append(exception('shortage_reported', 'A cook reported a shortage.'))
                item['comments'].append(comment(f"Shortage reported ({SHORT_REASONS.get(s['reason'], s['reason'])})", s['note'], s['reported_at'], s['staff_name']))
        section['items'].append(item)
    return section


async def track_products(conn, store, track):
    """Names of the products whose current standing plan is on this track."""
    setup = await planning.setup(conn, store)
    names = {str(p['product_id']): p['name'] for p in setup['products']}
    return {str(p['product_id']): names[str(p['product_id'])] for p in setup['plans'] if p['track'] == track and str(p['product_id']) in names}


def sign_off_comments(note, name):
    """The item's own lines of a Bulk sign-off note (BulkPrepSheet.js signOffNote: one "Item: comment" line per item)."""
    prefix = f'{name}: '
    return [line[len(prefix):].strip() for line in (note or '').splitlines() if line.startswith(prefix) and line[len(prefix):].strip()]


def supply_line(l, request):
    """One requested item of another store's Bulk: requested, made (sent plus held), accepted, and what stands out."""
    factor, base_unit, source_unit = dec(l.get('factor')), l.get('base_unit'), l.get('source_unit')
    show = lambda v: amount(v, factor, base_unit, source_unit)
    requested = dec(l.get('need_base_quantity'))
    sent, held, accepted = dec(l.get('sent_base_quantity')), dec(l.get('held_base_quantity')), dec(l.get('accepted_base_quantity'))
    still = dec(l.get('still_there_base_quantity')) or Decimal(0)
    made = total([sent, held]) if sent is not None else None
    status = request['status'] if request else 'not_requested'
    line = {'ordinal': l.get('ordinal'), 'product_id': l.get('product_id'), 'name': l.get('name'), 'state': status,
            'par': show(dec(l['par_base_quantity'])) if l.get('par_base_quantity') is not None else None,
            'on_hand': show(dec(l['on_hand_base_quantity'])) if l.get('on_hand_base_quantity') is not None else None,
            'requested': show(requested), 'batches': l.get('batches'), 'made': show(made), 'sent': show(sent), 'held': show(held),
            'accepted': show(accepted), 'packaging': l.get('packaging'), 'exceptions': [], 'comments': []}
    if l.get('issue'): line['exceptions'].append(exception('review_required', l['issue']))
    if status == 'requested' and requested and requested > 0: line['exceptions'].append(exception('not_signed_off', 'Not signed off as made yet.'))
    if made is not None and requested is not None:
        if made < requested: line['exceptions'].append(exception('made_short', 'Made short of what was requested.')); line['short'] = show(less(requested, made))
        elif made > requested: line['exceptions'].append(exception('above_request', 'Made more than was requested.')); line['above'] = show(less(made, requested))
    if held:
        line['exceptions'].append(exception('held_back', 'Part was kept at the making store. It is this store\'s, made and not received, and counts toward its par until day 7.'))
    if status == 'sent': line['exceptions'].append(exception('not_accepted', 'Sent, not accepted yet.'))
    if accepted is not None and sent is not None and accepted + still < sent:
        line['exceptions'].append(exception('accepted_less', 'Accepted less than was sent.')); line['not_accepted'] = show(less(sent, accepted + still))
    return line


async def supply_copy(conn, section, maker):
    """The requesting store's part of the making store's Bulk run, read only. The numbers come from the Bulk prep
    sheet's own section for that store (bulk_prep_sheet.made_for_section) and its Bulk request (bulk_supply.one)."""
    requester = section['store_id']
    request = await bulk.one(conn, UUID(section['request']['id'])) if section['request'] else None
    copy = {'store_id': requester, 'maker_store_id': maker, 'message': section['issue'],
            'request': {k: request[k] for k in ('id', 'status', 'note', 'created_at', 'actor')} if request else None,
            'lines': [], 'comments': [], 'exceptions': []}
    if request:
        copy['comments'].append(comment('Bulk request', request['note'], request['created_at'], request['actor']))
        for e in request['events']:
            label = SUPPLY_STEPS.get(e['action'], e['action'])
            if e['action'] == 'fulfill': label += f" ({'ready for pickup' if e['handoff'] == 'pickup' else 'delivered'})"
            copy['comments'].append(comment(label, e['note'], e['created_at'], e['actor']))
        if request['status'] == 'cancelled': copy['exceptions'].append(exception('cancelled', 'This Bulk request was cancelled.'))
    elif not section['issue']:
        copy['exceptions'].append(exception('not_requested', 'The Bulk request for this run has not been sent yet; these amounts are from last night\'s Bulk count.'))
    fulfill = next((e for e in (request or {}).get('events', []) if e['action'] == 'fulfill'), None)
    for l in section['lines']:
        line = supply_line(l, request)
        for text in sign_off_comments(fulfill['note'] if fulfill else None, l.get('name') or ''):
            line['comments'].append(comment('Sign-off comment', text, fulfill['created_at'], fulfill['actor']))
        copy['lines'].append(line)
    return copy


def own_line(l, recorded):
    """A Bulk prep sheet line the kitchen makes for itself, against the production recorded for it that day."""
    factor, base_unit, source_unit = dec(l.get('factor')), l.get('base_unit'), l.get('source_unit')
    show = lambda v: amount(v, factor, base_unit, source_unit)
    need, plan = dec(l.get('need_base_quantity')), dec(l.get('plan_base_quantity'))
    made = total(dec(b['output'] or 0) for b in recorded)
    line = {'product_id': l['product_id'], 'name': l['name'], 'par': show(dec(l.get('par_base_quantity'))), 'on_hand': show(dec(l.get('on_hand_base_quantity'))),
            'need': show(need), 'batches': l.get('batches'), 'plan': show(plan), 'made': show(made), 'exceptions': [], 'comments': production_comments(recorded)}
    if l.get('issue') and l.get('not_counted_reason') and made > 0:
        line['state'] = 'made'  # it was checked and made; without a count there is no need to compare it with
    elif l.get('issue'):
        line['state'] = 'review_required'; line['exceptions'].append(exception('review_required', l['issue']))
    elif made == 0:
        line['state'] = 'open' if need else 'nothing_needed'
        if need: line['exceptions'].append(exception('not_started', 'Nothing recorded as made yet.'))
    elif need is not None and made < need:
        line['state'] = 'made_short'; line['short'] = show(less(need, made)); line['exceptions'].append(exception('made_short', 'Made short of what was needed.'))
    else:
        line['state'] = 'made'
        if plan is not None and made > plan: line['above'] = show(less(made, plan)); line['exceptions'].append(exception('above_plan', 'Made more than the batches planned.'))
    return line


async def bulk_run(conn, store, day, made_today):
    """The Bulk run on a Tuesday or Friday: for a store that makes Bulk, its own sheet lines against what was
    recorded as made and each requesting store's part; for a store whose Bulk is made elsewhere, its own part only."""
    await bulk.ready(conn)
    if day_tasks.bulk_day_group(day) is None:
        return {'available': True, 'run_day': False, 'message': 'Bulk runs are on Tuesday or Friday.', 'own': None, 'made_for': [], 'copy': None}
    if store in bulk.MAKERS:
        maker = bulk.MAKERS[store]
        # Bert's own part only: made_for_section reads this store's request, count and plans, and the making
        # kitchen's batch size for these items, as the making store's sheet shows them.
        copy = await supply_copy(conn, await sheet.made_for_section(conn, store, maker, day, await planning.setup(conn, maker)), maker)
        return {'available': True, 'run_day': True, 'message': None, 'maker_store_id': maker, 'own': None, 'made_for': [], 'copy': copy}
    data = await sheet.read(conn, store, day)
    own = data['sections'][0]
    made_for = [await supply_copy(conn, s, store) for s in data['sections'][1:]]
    return {'available': True, 'run_day': True, 'message': None, 'day_group': data['day_group'], 'copy': None, 'made_for': made_for,
            'own': {'message': own['issue'], 'lines': [own_line(l, made_today.get(str(l['product_id']), [])) for l in own['lines']],
                    'not_on_sheet': own['not_on_sheet']}}


async def read(conn, store, day, track):
    prep_tracks.check(store, track)
    made_today = await production(conn, store, day)
    linked = await linked_roots(conn, store)
    waiting = [w for w in await acceptance_queue.waiting_output(conn, store, day) if w.get('track') in (track, None)]
    shortages = [s for s in await staff_shortages.for_day(conn, store, day) if s['track'] == track]
    dated = await unavailable(lambda: dated_track(conn, store, day, track, made_today, linked, waiting, shortages))
    run = await unavailable(lambda: bulk_run(conn, store, day, made_today)) if track == 'bulk' else None
    if track == 'bulk' and store in bulk.MAKERS and dated.get('available') and not dated['has_plan']:
        # This store's Bulk is made at another store: no dated Bulk list here is expected, not an exception.
        dated.update(exceptions=[], message=f'This store\'s Bulk is made at {bulk.MAKERS[store]}; its part of the run is shown below.')
    # Production recorded today for this track's items that is on no dated task and no Bulk prep sheet line.
    shown = {i['product_id'] for i in dated.get('items', [])} | {l['product_id'] for l in ((run or {}).get('own') or {}).get('lines', [])}
    names = await track_products(conn, store, track) if made_today else {}
    other = [{'product_id': pid, 'name': names[pid], 'made': amount(total(dec(b['output'] or 0) for b in batches), None, batches[0]['base_unit'], None),
              'linked': all(str(b['root_id']) in linked for b in batches), 'comments': production_comments(batches)}
             for pid, batches in sorted(made_today.items(), key=lambda kv: names.get(kv[0], '').casefold()) if pid in names and pid not in shown]
    return serial({'store_id': store, 'prep_date': day, 'track': track, 'bulk_made_at': bulk.MAKERS.get(store),
                   'makes_bulk_for': sorted(s for s, m in bulk.MAKERS.items() if m == store),
                   'dated': dated, 'bulk_run': run, 'other_production': other})


def install_routes(router, context):
    # Read only, for managers and owners at the store (and the read-only Auditor): purchase_api context.
    @router.get('/{store_id}/prep-progress/{day}')
    async def read_progress(store_id: str, day: date, request: Request, track: prep_tracks.Track = 'daily'):
        prep_tracks.check(store_id, track)
        _, pool = await context(request, store_id)
        async with pool.acquire() as conn, conn.transaction(isolation='repeatable_read', readonly=True):
            await day_tasks.ready(conn)
            return await read(conn, store_id, day, track)
