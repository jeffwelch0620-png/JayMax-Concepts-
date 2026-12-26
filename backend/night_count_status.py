"""Nightly count status (Jeff 2026-12-21): for the Managers page, which prep flows were counted on a night and by whom.

Read only. A nightly prep count is a current physical count in prep_inventory.observations (purpose 'count', not void,
not corrected by a later row). Its body's track says which flow it covers; a count with no track is the whole-store
walkthrough and covers every flow (prep_day_tasks.counts reads counts the same way). A count is recorded as counted:
no manager acceptance step exists for it, so none is reported.

Who counted is a name only: a night manager's own name + PIN session ('member:<id>') shows the staff member's name; a
manager or owner login shows that login's display name where the login table keeps one, else "Manager login". The
login id or email is never returned. Night managers' sessions cannot read this (they reach the count sheet only)."""
from datetime import date

from fastapi import HTTPException, Request
import prep_count_checks
import prep_tracks
from purchase_api import serial

# The order of the one nightly walkthrough (frontend lib/prepTracks.js walkthroughFlows): Bulk first.
FLOWS = ('bulk', 'daily', 'salad')
# Not on the walk yet (Jeff 2026-12-23: Salad Bar waits for its item list and storage areas), so a night without its
# count isn't missing one. Empty this together with NOT_COUNTED_YET in frontend lib/prepTracks.js.
NOT_COUNTED_YET = ('salad',)
ZONE = 'America/New_York'  # all three stores
NAME_COLUMNS = ('display_name', 'full_name', 'name')


def flows(store):
    return [f for f in FLOWS if f != 'salad' or store in prep_tracks.SALAD_STORES]


async def counts(conn, store, night):
    """The night's current prep counts, newest first, with their line counts."""
    rows = await conn.fetch('''SELECT o.id, o.performed_at, o.recorded_at, o.revision,
            -- A missed item counted the next morning (prep_missed_counts) leaves the count the closer's.
            CASE WHEN o.review_snapshot->'counted_later' IS NULL THEN o.recorded_by ELSE (SELECT f.recorded_by FROM prep_inventory.observations f WHERE f.id=o.root_id) END AS recorded_by,
            o.review_snapshot->'counted_later' AS counted_later, o.review_snapshot->'body'->>'track' AS track,
            o.review_snapshot->'not_counted' AS not_counted, o.review_snapshot->'checks' AS checks,
            (SELECT count(*) FROM prep_inventory.count_observations c WHERE c.event_id=o.id) AS lines
        FROM prep_inventory.observations o WHERE o.store_id=$1 AND o.purpose='count' AND o.business_date=$2 AND o.kind<>'void'
          AND NOT EXISTS(SELECT 1 FROM prep_inventory.observations n WHERE n.predecessor_id=o.id)
        ORDER BY o.performed_at DESC, o.recorded_at DESC, o.id''', store, night)
    return [dict(r) for r in rows]


async def names(conn, store, actors):
    """A display name for each actor; never an id or email."""
    found = {}
    members = {a.removeprefix('member:') for a in actors if a.startswith('member:')}
    if members and await conn.fetchval("SELECT to_regclass('public.staff_members') IS NOT NULL"):
        for r in await conn.fetch('SELECT id::text AS id, name FROM public.staff_members WHERE store_id=$1 AND id::text=ANY($2::text[])', store, sorted(members)):
            found[f"member:{r['id']}"] = r['name']
    logins = sorted(a for a in actors if not a.startswith('member:'))
    column = await conn.fetchval('''SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name='app_users'
        AND column_name=ANY($1::text[]) ORDER BY array_position($1::text[], column_name::text) LIMIT 1''', list(NAME_COLUMNS)) if logins else None
    if column in NAME_COLUMNS:  # one of the fixed column names above, never caller input
        for r in await conn.fetch(f'SELECT id, {column} AS name FROM public.app_users WHERE id=ANY($1::text[])', logins):
            if (r['name'] or '').strip(): found[r['id']] = r['name'].strip()
    return {a: found.get(a) or ('Staff member no longer on the roster' if a.startswith('member:') else 'Manager login') for a in actors}


async def scope(conn, store):
    """How many of the store's prepared items are planned on each flow; None when prep planning is not set up.
    Once counting by flow is set up these are the items each flow's count covers (prep_observations.tracks),
    so a flow left with only retired items that were counted down to 0 asks for no count."""
    if not await conn.fetchval("SELECT to_regclass('prep_inventory.planning_versions') IS NOT NULL"): return None
    import prep_observations  # it builds on more of the app than this read-only status needs at import time
    by_flow = await prep_observations.tracks(conn, store)
    if by_flow is not None:
        out = {}
        for track in by_flow.values(): out[track] = out.get(track, 0) + 1
        return out
    rows = await conn.fetch('''SELECT t.track, count(*) AS n FROM prep_inventory.products p CROSS JOIN LATERAL (SELECT v.track FROM prep_inventory.planning_versions v
        WHERE v.product_id=p.id ORDER BY v.revision DESC LIMIT 1) t WHERE p.store_id=$1 GROUP BY t.track''', store)
    return {r['track']: r['n'] for r in rows}


async def scope_then(conn, store, night):
    """How many items were planned on each flow when that night ended, for a report on a day gone by: scope() is today's
    plans, so a flow retired or set up since would read as never due or as missed. A retired item that still
    had stock to count down that night counts, and a maker's copy of another store's item doesn't, as in scope().
    One rule for the dates: what was due goes by what was saved by the end of that day, since nobody could count what
    wasn't asked for yet; what was found is each count as it stands now, with any correction made since (counts()).
    None when prep planning is not set up."""
    if not await conn.fetchval("SELECT to_regclass('prep_inventory.planning_versions') IS NOT NULL"): return None
    import prep_observations
    by_flow = await prep_observations.flows_installed(conn)
    left_out = await prep_observations.retired_cleared(conn, store, night) | await prep_observations.made_for_others(conn, store, night) if by_flow else set()
    rows = await conn.fetch('''SELECT DISTINCT ON (v.product_id) v.product_id::text AS product_id, v.track FROM prep_inventory.planning_versions v
        JOIN prep_inventory.products p ON p.id=v.product_id WHERE p.store_id=$1 AND v.recorded_at < ($2::date + 1)::timestamp AT TIME ZONE $3
        ORDER BY v.product_id, v.revision DESC''', store, night, ZONE)
    out = {}
    for r in rows:
        if r['product_id'] not in left_out: out[r['track']] = out.get(r['track'], 0) + 1
    return out


async def read(conn, store, night):
    rows = await counts(conn, store, night)
    who = await names(conn, store, {str(r['recorded_by']) for r in rows})
    planned, then = await scope(conn, store), await scope_then(conn, store, night)
    out = []
    for flow in flows(store):
        row = next((r for r in rows if r['track'] in (None, flow)), None)
        if row is None and flow in NOT_COUNTED_YET: continue
        count = row and {'event_id': row['id'], 'performed_at': row['performed_at'], 'recorded_at': row['recorded_at'], 'whole_store': row['track'] is None,
                         'lines': row['lines'], 'corrected': row['revision'] > 1, 'counted_by': who[str(row['recorded_by'])],
                         # Items the closer marked "can't count", with the reason (prep_observations.NotCounted); none on older counts.
                         'not_counted': [{'product_id': n['product_id'], 'name': n['name'], 'reason': n['reason']} for n in row['not_counted'] or []],
                         # Odd numbers the closer was asked about, and the answer; none on older counts.
                         'checks': prep_count_checks.shown(row['checks'], row['counted_later']),
                         'counted_later': [{'name': n['name'], 'counted_at': n['counted_at']} for n in row['counted_later'] or []]}
        entry = {'track': flow, 'status': 'submitted' if row else 'missing', 'count': count}
        if planned is not None: entry['items_in_scope'] = planned.get(flow, 0)
        if then is not None: entry['items_planned_then'] = then.get(flow, 0)
        out.append(entry)
    return serial({'store_id': store, 'night': night, 'flows': out,
                   'note': 'A nightly count is recorded as counted; there is no manager acceptance step for it.'})


def install_routes(router, context):
    # Read only, for managers and owners at the store (and the read-only Auditor): purchase_api context.
    @router.get('/{store_id}/night-count-status/{night}')
    async def read_status(store_id: str, night: date, request: Request):
        actor, pool = await context(request, store_id)
        # Night managers sign in to count, not to see who else counted.
        if str(actor).startswith('member:'): raise HTTPException(403, 'Signed-in staff can use the employee screens only')
        async with pool.acquire() as conn, conn.transaction(isolation='repeatable_read', readonly=True):
            if not await conn.fetchval("SELECT to_regclass('prep_inventory.count_observations') IS NOT NULL"):
                raise HTTPException(503, 'Prep waste/count observations are awaiting schema setup')
            return await read(conn, store_id, night)
