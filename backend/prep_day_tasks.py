"""Reviewed dated Track 2 drafts and overrides. No execution or stock writers."""
import prep_tracks
import os
from datetime import date,timedelta
from decimal import ROUND_CEILING,Decimal,Inexact,localcontext
from typing import Literal
from uuid import UUID
from fastapi import Header,HTTPException,Request
from pydantic import Field,field_validator,model_validator
import prep_planning as planning
import prep_mapping as mapping
import prep_observations as observations
import catalog_mapping
from native_units import lock_store
from purchase_api import serial
from purchase_parser import fingerprint


def enabled():
    requested=os.getenv('PREP_DAY_TASKS_ENABLED','false').lower()=='true'
    if requested and (not planning.enabled() or not observations.enabled()):raise HTTPException(503,'Dated prep tasks require reviewed planning and native prep observations')
    return requested


async def installed(conn):return await conn.fetchval("SELECT to_regclass('prep_inventory.day_list_versions') IS NOT NULL")


async def ready(conn):
    if not enabled():raise HTTPException(503,'Dated prep task drafts are awaiting enablement')
    await planning.ready(conn);await observations.ready(conn)
    if not await installed(conn):raise HTTPException(503,'Dated prep task migration is awaiting setup')


async def hold_legacy(conn):
    if enabled() or await installed(conn):raise HTTPException(409,'Legacy prep lists and day overrides are retained. Use reviewed dated prep drafts; release and completion are awaiting cutover.')


class Override(mapping.Strict):
    planning_version_id:UUID
    kind:Literal['target_par','fixed_quantity','omit']
    quantity:Decimal|None=Field(default=None,ge=0,max_digits=28,decimal_places=12)
    reason:str=Field(min_length=1,max_length=2000)

    @model_validator(mode='after')
    def quantity_for_kind(self):
        if (self.kind=='omit')!=(self.quantity is None):raise ValueError('Quantity is required except when omitting an item')
        return self


class DraftIn(mapping.Strict):
    track:prep_tracks.Track
    day_group:Literal['weekday','weekend']|None=None  # Bulk: set by the server from the run day (bulk_day_group)
    count_event_id:UUID|None=None
    overrides:list[Override]=Field(default_factory=list,max_length=500)
    note:str=Field(min_length=1,max_length=2000)

    @model_validator(mode='after')
    def unique_overrides(self):
        if self.track!='bulk' and self.day_group is None:raise ValueError('Choose the weekday or weekend par')
        if len({o.planning_version_id for o in self.overrides})!=len(self.overrides):raise ValueError('Override each standing plan once')
        self.overrides.sort(key=lambda o:str(o.planning_version_id))
        return self


class CommitIn(mapping.Strict):
    draft:DraftIn
    expected_review_hash:str=Field(pattern=r'^[0-9a-f]{64}$')
    reviewed:Literal[True]

    @field_validator('reviewed',mode='before')
    @classmethod
    def explicit_review(cls,value):
        if value is not True:raise ValueError('Explicitly review this dated draft')
        return value


async def counts(conn,store,day,track=None):
    """The previous day's current prep counts, newest first. With a track: only counts that cover it,
    a whole-store count or a count for that prep flow (prep_observations.CountIn.track), so a Salad Bar
    count never stands in for the Bulk count, or the other way round."""
    return await conn.fetch('''SELECT o.* FROM prep_inventory.observations o WHERE store_id=$1 AND purpose='count'
        AND business_date=$2 AND kind<>'void' AND NOT EXISTS(SELECT 1 FROM prep_inventory.observations c WHERE c.predecessor_id=o.id)
        AND ($3::text IS NULL OR coalesce(o.review_snapshot->'body'->>'track',$3)=$3)
        ORDER BY performed_at DESC,id''',store,day-timedelta(days=1),track)


async def latest(conn,store,day,track):
    r=await conn.fetchrow('''SELECT v.* FROM prep_inventory.day_lists d JOIN prep_inventory.day_list_versions v ON v.list_id=d.id
        WHERE d.store_id=$1 AND d.prep_date=$2 AND d.track=$3 ORDER BY v.revision DESC LIMIT 1''',store,day,track)
    return serial(dict(r)) if r else None


def batch_plan(target_base,carryover_base,incoming_base,batch_base,requested_base=Decimal(0)):
    """Draft 0.7 daily/salad prep: N = max(0, T - H - I), then Q = r x ceil(N / r), in base units.
    T is the target, H the counted carryover, I confirmed incoming supply, r the recipe's batch yield.
    A Bulk run also makes R, what other stores requested from it (M3): N = max(0, T - H - I) + R."""
    with localcontext() as ctx:
        ctx.prec=100
        need=max(target_base-carryover_base-incoming_base,Decimal(0))+requested_base
        batches=(need/batch_base).to_integral_value(rounding=ROUND_CEILING)
        return {'need':need,'batches':batches,'planned_base':batches*batch_base}


def bulk_day_group(day):
    """Bulk runs on Tuesday and Friday (Jeff 2026-12-03; was Monday and Thursday). The Tuesday run covers
    Tuesday to Thursday and uses the weekday par; the Friday run covers Friday to Monday and uses the weekend
    par. None on other days. migrations/20261203_bulk_run_days_tue_fri.sql enforces the same."""
    return {1:'weekday',4:'weekend'}.get(day.weekday())


# Days each Bulk run covers, Monday is zero: Tuesday to Thursday, and Friday to Monday.
BULK_RUN_DAYS={'weekday':(1,2,3),'weekend':(4,5,6,0)}


def bulk_run_target(plan,day,mode):
    """A Bulk run's target par in the plan's unit (Jeff 2026-11-04). Window mode: the weekday or weekend
    par by run day. Daily mode: the sum of the daily pars for the days the run covers. None when Bulk does
    not run that day or the item has no daily pars. migrations/20261203_bulk_run_days_tue_fri.sql bulk_run_target
    is the same; a future par agent changes the pars, never this rule."""
    group=bulk_day_group(day)
    if group is None:return None
    if mode=='daily':
        pars=plan.get('daily_pars')
        if not pars:return None
        # Exact like the SQL numeric sum; the default 28-digit context would round and break the DB check.
        with localcontext() as ctx:
            ctx.prec=80;ctx.traps[Inexact]=True
            return sum((Decimal(pars[d]) for d in BULK_RUN_DAYS[group]),Decimal(0))
    return Decimal(plan['weekend_par'] if group=='weekend' else plan['weekday_par'])


async def requested_for_run(conn,store,day):
    import bulk_supply  # bulk_supply builds on this module
    return await bulk_supply.requested_for_run(conn,store,day)


def exact_source_quantity(base,factor):
    with localcontext() as ctx:
        ctx.prec=100
        value=(base/factor).quantize(Decimal('0.000000000001'))
        return value if mapping.times(value,factor)==base and value<Decimal('1e16') else None


async def preview(conn,store,day,body,expected):
    await ready(conn)
    if body.track=='bulk':
        group=bulk_day_group(day)
        if group is None:raise HTTPException(422,'Bulk runs are on Tuesday or Friday')
        body.day_group=group  # the server picks the par group from the run day, not the manager
    previous=await latest(conn,store,day,body.track)
    if previous and await conn.fetchval("SELECT to_regclass('prep_inventory.execution_events') IS NOT NULL"):
        phase=await conn.fetchval("SELECT action FROM prep_inventory.execution_events WHERE list_id=$1 AND action IN ('release','reopen') ORDER BY revision DESC LIMIT 1",UUID(previous['list_id']))
        if phase=='release':raise HTTPException(409,'Reopen the released dated draft before editing')
    if (previous['revision'] if previous else 0)!=expected:raise HTTPException(409,'Dated prep draft changed. Refresh and review your retained entries.')
    setup=await planning.setup(conn,store)
    plans=[p for p in setup['plans'] if p['active'] and p['track']==body.track]
    if len(plans)>500:raise HTTPException(422,'Dated draft supports at most 500 standing prep plans')
    by_id={p['id']:p for p in plans}
    if any(str(o.planning_version_id) not in by_id for o in body.overrides):raise HTTPException(409,'An overridden standing plan changed, retired or belongs to another track/location')
    overrides={str(o.planning_version_id):o for o in body.overrides}
    prior_counts=await counts(conn,store,day,body.track)
    count=None;count_lines={}
    if body.count_event_id:
        if not prior_counts or prior_counts[0]['id']!=body.count_event_id:raise HTTPException(409,'Choose the latest current physical prep count from the previous calendar day; corrected, voided or older counts are held')
        count=dict(prior_counts[0])
        count_lines={str(l['product_id']):dict(l) for l in await conn.fetch('SELECT * FROM prep_inventory.count_observations WHERE event_id=$1',body.count_event_id)}
    recipes={r['id']:r for r in setup['recipes']};profiles={p['id']:p for p in setup['unitProfiles']};products={p['product_id']:p for p in setup['products']}
    requested=await requested_for_run(conn,store,day) if body.track=='bulk' else None
    par_mode=setup['bulk_par_mode'] if body.track=='bulk' else None
    # With no par (T = 0) the count cannot change the plan: N = max(0, 0 - H - I) + R = R for any H. Once the
    # database agrees (migrations/20261222_maker_copies_uncounted.sql), an item left out of the count, such as
    # a Bulk maker's copy of another store's item, plans what was requested without assuming any stock.
    no_par_uncounted=await observations.copies_uncounted(conn)
    tasks=[]
    for p in sorted(plans,key=lambda p:p['product_id']):
        override=overrides.get(p['id'])
        scheduled=p['schedule']=='daily' or (p['schedule']=='recurring' and day.weekday() in p['recur_days'])
        included=override.kind!='omit' if override else scheduled
        recipe=recipes.get(p['recipe_version_id']);profile=profiles.get(p['unit_profile_id'])
        if included and (p['reviewNeeded'] or not recipe or not profile):raise HTTPException(409,'A scheduled prep definition, recipe or unit changed; review its standing plan before generating tasks')
        # Historical profiles stay readable even for an omitted obsolete definition.
        if not profile:profile=dict(await conn.fetchrow('SELECT * FROM prep_inventory.unit_profiles WHERE id=$1',UUID(p['unit_profile_id'])))
        factor=Decimal(str(profile['base_units_per_source_unit']));target=None;counted=None;needed=None;qty=None;issue=None
        incoming=None;batch=None;batches=None;asked=None
        mode=override.kind if override else ('fixed_quantity' if p['schedule']=='recurring' else 'target_par')
        if not included:mode='omit';qty=Decimal(0);needed=Decimal(0)
        elif mode=='fixed_quantity':
            qty=override.quantity if override else Decimal(p['fixed_quantity']);needed=mapping.times(qty,factor)
        else:
            if override:target=override.quantity
            elif body.track=='bulk':target=bulk_run_target(p,day,par_mode)
            else:target=Decimal(p['weekend_par'] if body.day_group=='weekend' else p['weekday_par'])
            line=count_lines.get(p['product_id'])
            if target is None:issue='Enter daily pars for this Bulk item; this store uses daily Bulk pars'
            elif not line and not (target==0 and no_par_uncounted):issue='Physical prep count is missing for this product; no zero stock assumed'
            else:
                # Confirmed incoming supply (I) arrives with store transfers (M3); none is recorded yet.
                counted=line['base_quantity'] if line else None;incoming=Decimal(0);batch=Decimal(str(recipe['usable_base_yield']))
                asked=requested.get(p['product_id'],Decimal(0)) if requested is not None else None
                calc=batch_plan(mapping.times(target,factor),counted if line else Decimal(0),incoming,batch,asked or Decimal(0))
                needed,batches=calc['need'],calc['batches'];qty=exact_source_quantity(calc['planned_base'],factor)
                if qty is None:issue='Whole batches cannot be expressed within 12 decimal places in this unit; enter a reviewed fixed quantity'
        tasks.append(serial({'ordinal':len(tasks)+1,'product_id':p['product_id'],'planning_version_id':p['id'],'recipe_version_id':p['recipe_version_id'],
            'unit_profile_id':p['unit_profile_id'],'name':products[p['product_id']]['name'],'source_unit':profile['source_unit'],'base_unit':products[p['product_id']]['base_unit'],
            'factor':factor,'included':included,'mode':mode,'target_par':target,'counted_base_quantity':counted,'needed_base_quantity':needed,
            'incoming_base_quantity':incoming,'requested_base_quantity':asked,'batch_base_yield':batch,'batches':batches,
            'counted_quantity':exact_source_quantity(counted,factor) if counted is not None else None,
            'needed_quantity':exact_source_quantity(needed,factor) if needed is not None and mode=='target_par' else None,
            'batch_yield':exact_source_quantity(batch,factor) if batch is not None else None,
            'planned_quantity':qty,'planned_base_quantity':mapping.times(qty,factor) if qty is not None else None,'issue':issue,
            'override_reason':override.reason if override else None}))
    review=serial({'store_id':store,'prep_date':day,'track':body.track,'base_revision':expected,'inputs':body.model_dump(),
        **({'par_mode':par_mode} if par_mode else {}),
        'source_scope':sorted(p['id'] for p in plans),'count':count,'tasks':tasks,'status':'draft','execution_ready':False,
        'unresolved_tasks':sum(t['included'] and t['planned_quantity'] is None for t in tasks),
        'requested':requested,
        # Requested items this run does not cover: not in it, omitted, unknown, or planned below the request.
        # Release is held until each is covered (migrations/20261030_bulk_release_coverage.sql).
        'uncovered_requests':sorted(k for k,v in (requested or {}).items() if Decimal(v) and not any(t['product_id']==k and t['included']
            and t['planned_base_quantity'] is not None and Decimal(t['planned_base_quantity'])>=Decimal(v) for t in tasks))})
    return {'review':review,'reviewHash':fingerprint(review).hex()}


async def read(conn,store,day,track):
    await ready(conn);setup=await planning.setup(conn,store)
    current=await latest(conn,store,day,track);available_counts=await counts(conn,store,day,track)
    if current:
        review=current['review_snapshot'];scope=sorted(p['id'] for p in setup['plans'] if p['active'] and p['track']==track)
        saved_count=review['inputs']['count_event_id']
        changed=scope!=review['source_scope'] or (bool(saved_count) and (not available_counts or str(available_counts[0]['id'])!=saved_count))
        scheduled={t['planning_version_id'] for t in review['tasks'] if t['included']}
        if track=='bulk':
            # The store switched Bulk par mode after this draft was saved.
            changed=changed or review.get('par_mode','window')!=setup['bulk_par_mode']
            # Another store's Bulk request was sent or cancelled after this draft was saved.
            now=await requested_for_run(conn,store,day)
            changed=changed or ({k:Decimal(v) for k,v in (review.get('requested') or {}).items() if Decimal(v)} if now is not None else None)!=({k:v for k,v in now.items() if v} if now is not None else None)
        current['source_changed']=changed or any(p['reviewNeeded'] and p['id'] in scheduled for p in setup['plans'])
    phase=None
    if current and await conn.fetchval("SELECT to_regclass('prep_inventory.execution_events') IS NOT NULL"):
        phase=await conn.fetchval("SELECT action FROM prep_inventory.execution_events WHERE list_id=$1 AND action IN ('release','reopen') ORDER BY revision DESC LIMIT 1",UUID(current['list_id']))
    return serial({'store_id':store,'prep_date':day,'track':track,'current':current,'planning':setup,'execution_status':'released' if phase=='release' else 'draft',
        'counts':[{'id':c['id'],'business_date':c['business_date'],'performed_at':c['performed_at'],'timezone_name':c['timezone_name'],'latest':n==0} for n,c in enumerate(available_counts)]})


async def commit(pool,store,day,actor,body,key,expected):
    digest=fingerprint(serial({'store':store,'day':day,'actor':actor,'expected':expected,'body':body.model_dump()}))
    async with pool.acquire() as conn,conn.transaction():
        await ready(conn);await catalog_mapping.lock_catalog(conn);await lock_store(conn,store)
        prior=await conn.fetchrow('SELECT * FROM prep_inventory.day_list_versions WHERE request_key=$1',key)
        if prior:
            if prior['request_fingerprint']!=digest:raise HTTPException(409,'Request key belongs to another dated prep edit')
            return serial({'request_key':key,'draft':dict(prior),'current_draft':await latest(conn,store,day,body.draft.track),'replayed':True})
        await conn.execute('LOCK TABLE public.items,public.store_items,public.dishes,public.dish_lines,public.prep_items IN SHARE MODE')
        plan=await preview(conn,store,day,body.draft,expected)
        if plan['reviewHash']!=body.expected_review_hash:raise HTTPException(409,'Planning, recipe, unit or physical count changed. Review a fresh preview.')
        identity=await conn.fetchval('''INSERT INTO prep_inventory.day_lists(store_id,prep_date,track) VALUES($1,$2,$3)
            ON CONFLICT(store_id,prep_date,track) DO NOTHING RETURNING id''',store,day,body.draft.track)
        if not identity:identity=await conn.fetchval('SELECT id FROM prep_inventory.day_lists WHERE store_id=$1 AND prep_date=$2 AND track=$3',store,day,body.draft.track)
        previous=await latest(conn,store,day,body.draft.track)
        row=await conn.fetchrow('''INSERT INTO prep_inventory.day_list_versions(list_id,store_id,revision,predecessor_id,count_event_id,
            day_group,note,actor,review_snapshot,review_hash,request_key,request_fingerprint)
            VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *''',identity,store,expected+1,
            UUID(previous['id']) if previous else None,body.draft.count_event_id,body.draft.day_group,body.draft.note,actor,plan['review'],bytes.fromhex(plan['reviewHash']),key,digest)
        for t in plan['review']['tasks']:
            await conn.execute('''INSERT INTO prep_inventory.day_tasks(version_id,store_id,ordinal,product_id,planning_version_id,recipe_version_id,
                unit_profile_id,included,planned_quantity,factor,planned_base_quantity,task_snapshot)
                VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)''',row['id'],store,t['ordinal'],UUID(t['product_id']),UUID(t['planning_version_id']),
                UUID(t['recipe_version_id']),UUID(t['unit_profile_id']),t['included'],Decimal(t['planned_quantity']) if t['planned_quantity'] is not None else None,
                Decimal(t['factor']),Decimal(t['planned_base_quantity']) if t['planned_base_quantity'] is not None else None,t)
        return serial({'request_key':key,'draft':dict(row),'current_draft':dict(row),'replayed':False})


def sign_off(draft):
    """Prepping above or below par needs sign-off: a GM and up, or for Bulk the Ops Lead or an owner (backend/positions.py)."""
    if not draft.overrides:return None
    return 'bulk_par_exception' if draft.track=='bulk' else 'par_exception'


def install_routes(router,context):
    @router.get('/{store_id}/prep-day-drafts/{day}')
    async def read_draft(store_id:str,day:date,request:Request,track:prep_tracks.Track='daily'):
        prep_tracks.check(store_id, track)
        _,pool=await context(request,store_id)
        async with pool.acquire() as conn,conn.transaction(isolation='repeatable_read',readonly=True):return await read(conn,store_id,day,track)

    @router.post('/{store_id}/prep-day-drafts/{day}/preview')
    async def preview_draft(store_id:str,day:date,body:DraftIn,request:Request):
        prep_tracks.check(store_id,body.track)
        _,pool=await context(request,store_id,True,require=sign_off(body))
        async with pool.acquire() as conn,conn.transaction(isolation='repeatable_read',readonly=True):return await preview(conn,store_id,day,body,planning.version(request))

    @router.put('/{store_id}/prep-day-drafts/{day}')
    async def save_draft(store_id:str,day:date,body:CommitIn,request:Request,idempotency_key:UUID=Header(...)):
        prep_tracks.check(store_id,body.draft.track)
        actor,pool=await context(request,store_id,True,require=sign_off(body.draft))
        return await commit(pool,store_id,day,actor,body,idempotency_key,planning.version(request))

    @router.get('/{store_id}/prep-day-drafts/{day}/history')
    async def history(store_id:str,day:date,request:Request,track:prep_tracks.Track='daily'):
        prep_tracks.check(store_id, track)
        _,pool=await context(request,store_id)
        async with pool.acquire() as conn,conn.transaction(isolation='repeatable_read',readonly=True):
            await ready(conn)
            return serial([dict(r) for r in await conn.fetch('''SELECT v.* FROM prep_inventory.day_lists d JOIN prep_inventory.day_list_versions v ON v.list_id=d.id
                WHERE d.store_id=$1 AND d.prep_date=$2 AND d.track=$3 ORDER BY v.revision''',store_id,day,track)])
