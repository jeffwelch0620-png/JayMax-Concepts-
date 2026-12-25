"""The questions a closer was asked about a nightly count, and the answers, kept on the count (Jeff 2026-12-25).

The count screen already asks for a second look at an odd number (frontend lib/nightCount.js question), but only the
closer ever knew it had asked. What was asked, both numbers and the answer now go on the count itself, in
review_snapshot checks, beside "can't count" reasons (not_counted). Nothing here stops a count from saving, changes a
number or needs a database change. The counted number is always the count's own line, never the one the screen sent.

One question is worked out here too: more than possible. An item can't be more than its last count plus what was made
or delivered since plus what is still held for the store. On 88 real counts that found all three impossible numbers and
asked about nothing else, where "half or double the last count" asked about 30 and found one. The screen asks it as the
closer types; the server works it out again when the count is saved, so a count from an older screen is checked too."""
import logging
from datetime import datetime, time, timedelta, timezone
from decimal import Decimal
from typing import Annotated, Literal
from zoneinfo import ZoneInfo
from uuid import UUID

from pydantic import BeforeValidator, Field, ValidationError, model_validator
import prep_mapping as mapping

log = logging.getLogger(__name__)
# Counts are rounded to a quarter pan, so this much over is not a question. The highest good count was 100% of what was
# possible and the lowest bad one 107%.
OVER = Decimal('1.05')
# A close that runs past midnight is still the night it started (frontend lib/countDraft.js countNight), and a count from
# before 3 PM isn't tonight's (lib/nightCount.js savedTonight).
MORNING, EVENING = 6, 15


class Answer(mapping.Strict):
    product_version_id: UUID
    # possible: more than there could be. par: more than double par. unit: a full bucket where the line has pans.
    # last: half or double the last count, which a screen loaded before possible still asks.
    asked: Literal['possible', 'last', 'par', 'unit']
    compared_with: Decimal | None = Field(None, ge=0, max_digits=28, decimal_places=12)  # as the closer saw it, in base units
    zone_code: str | None = Field(None, min_length=1, max_length=80)
    source_unit: str | None = Field(None, min_length=1, max_length=80)
    answer: Literal['right', 'delivery_missing']   # delivery_missing: it's right, and a delivery isn't in the app

    @model_validator(mode='after')
    def shape(self):
        about_unit = self.zone_code is not None and self.source_unit is not None and self.compared_with is None
        about_amount = self.compared_with is not None and self.zone_code is None and self.source_unit is None
        if not (about_unit if self.asked == 'unit' else about_amount): raise ValueError('Say what the count was compared with')
        if self.asked != 'possible': self.answer = 'right'     # a missing delivery only answers what is possible
        return self


def readable(answers):
    """Only the answers that can be read: one that can't is left out, because a count is never refused over its answers."""
    out = []
    for a in answers if isinstance(answers, list) else []:
        try: out.append(Answer.model_validate(a))
        except ValidationError: pass
    return out[:1000]


Answers = Annotated[list[Answer], BeforeValidator(readable)]


def dump(payload):
    """A body with no answers keeps its earlier shape and fingerprint."""
    if not payload.get('answers'): payload.pop('answers', None)
    for a in payload.get('answers') or []:
        for k in ('compared_with', 'zone_code', 'source_unit'):
            if a.get(k) is None: a.pop(k, None)
    return payload


def kept(answers, lines, names, before=None, zones=None):
    """What goes on the count, in item order. lines: its lines (saved_line). names: each product's name.
    An answer about an item with no number on this count is left out rather than refused: it can't hold up a save.
    before: the count being corrected. An item whose number didn't change keeps what was asked about it. zones: this
    count's places by product id; a question about a container goes when that place is now counted in another one."""
    mine = {str(l['product_version_id']): l for l in lines}
    out = {}
    for a in answers:
        line = mine.get(str(a.product_version_id))
        if not line: continue
        ident = str(line['product_id'])
        out[ident, a.asked, a.zone_code or ''] = {'product_id': ident, 'name': names[ident], 'asked': a.asked, 'counted': plain(line['base_quantity']),
            'base_unit': line['base_unit'], **({'zone_code': a.zone_code, 'source_unit': a.source_unit} if a.asked == 'unit' else {'compared_with': plain(a.compared_with)}), 'answer': a.answer}
    answered = {k[0] for k in out}
    for c in (before or {}).get('checks') or []:
        line = next((l for l in lines if str(l['product_id']) == c['product_id']), None)
        if line and c['product_id'] not in answered and Decimal(line['base_quantity']) == Decimal(c['counted']):
            if c['asked'] == 'unit' and (zones or {}).get(c['product_id']) and not any(z['zone_code'] == c['zone_code'] and z.get('source_unit') == c['source_unit']
                                                                                       for z in zones[c['product_id']]): continue
            out[c['product_id'], c['asked'], c.get('zone_code') or ''] = c
    return [out[k] for k in sorted(out)]


def places(resolved):
    """Each item's places with the container each was counted in: the line's own when every place has the same one."""
    return {str(x['product']['product_id']): [{'zone_code': z['zone_code'], 'source_unit': z.get('source_unit') or x['profile']['source_unit']} for z in x['zones'] or []] for x in resolved}


def round_start(at, timezone):
    """When the round of counting that at belongs to began: 3 PM for a night's count, 6 AM for one made in the day."""
    zone = ZoneInfo(timezone); local = at.astimezone(zone); past_midnight = local.hour < MORNING
    return datetime.combine(local.date() - timedelta(days=past_midnight), time(EVENING if past_midnight or local.hour >= EVENING else MORNING), zone)


def saved_late(at):
    """Whether a count is saved well after it was taken. Within the hour a tablet's clock can simply be off."""
    return datetime.now(timezone.utc) - at > timedelta(hours=1)


async def most_possible(conn, store, at, timezone_name, until=None):
    """The most of each Bulk item there could be at a time, in base units, by product id: {most, last, last_night, added}.

    last: its latest count from before this round of counting, in today's container sizes, so a corrected size reads the
    same on both. A second count the same night is never compared with the first. added: made here since, and for a store whose
    Bulk is made elsewhere everything signed off for it that the last count can't have (bulk_not_received.py): received
    since, on its way, or still held for it. until: leave out what was made or signed off after this, for a correction or a count saved later.
    Only Bulk items, because only Bulk records what is made. An item is left out when there is nothing to compare with,
    or when someone reported making some and a manager hasn't saved it yet."""
    import bulk_not_received as not_received, bulk_supply as bulk  # both build on modules that use this one
    if not await conn.fetchval("SELECT to_regclass('prep_inventory.planning_versions') IS NOT NULL"): return {}
    delivered = store in bulk.MAKERS
    if delivered and not await not_received.installed(conn): return {}
    parts = await conn.fetch('''WITH pick AS (SELECT DISTINCT ON (c.product_id) c.event_id, c.product_id, c.profile_id, c.base_unit, c.quantity, c.factor, o.performed_at,
                ((o.performed_at AT TIME ZONE o.timezone_name) - interval '6 hours')::date AS night
            FROM prep_inventory.count_observations c JOIN prep_inventory.observations o ON o.id=c.event_id
            WHERE o.store_id=$1 AND o.purpose='count' AND o.kind<>'void' AND o.performed_at<$2
              AND NOT EXISTS(SELECT 1 FROM prep_inventory.observations x WHERE x.predecessor_id=o.id)
            ORDER BY c.product_id, o.performed_at DESC, o.id),
        -- Only the counts picked are opened: there is one more every night.
        last AS (SELECT k.*, o.review_snapshot->'zones'->(k.product_id::text) AS zones FROM pick k JOIN prep_inventory.observations o ON o.id=k.event_id)
        SELECT l.product_id, l.performed_at, l.night, l.base_unit=v.base_unit AS same_unit, coalesce(z.quantity, l.quantity) AS quantity,
            coalesce((SELECT n.base_units_per_source_unit FROM prep_inventory.unit_profiles n WHERE n.product_version_id=v.id AND n.source_unit=coalesce(z.source_unit, u.source_unit)
                ORDER BY n.revision DESC LIMIT 1), z.factor, l.factor) AS factor
        FROM last l
        JOIN LATERAL (SELECT w.track FROM prep_inventory.planning_versions w WHERE w.product_id=l.product_id ORDER BY w.revision DESC LIMIT 1) t ON t.track='bulk'
        JOIN LATERAL (SELECT w.id, w.base_unit FROM prep_inventory.product_versions w WHERE w.product_id=l.product_id ORDER BY w.revision DESC LIMIT 1) v ON true
        JOIN prep_inventory.unit_profiles u ON u.id=l.profile_id
        -- Each place in its own container; an older count has one total in the line's unit instead.
        LEFT JOIN LATERAL jsonb_to_recordset(CASE WHEN l.zones->0 ? 'source_unit' THEN l.zones END) AS z(quantity numeric, factor numeric, source_unit text) ON true''', store, round_start(at, timezone_name))
    last, skip = {}, {p['product_id'] for p in parts if not p['same_unit']}
    for p in parts:
        at = last.setdefault(p['product_id'], {'last': Decimal(0), 'last_night': p['night'], 'counted_at': p['performed_at'], 'added': Decimal(0)})
        at['last'] += p['quantity'] * p['factor']
    since = [[k for k in last], [last[k]['counted_at'] for k in last]]
    rows = list(await conn.fetch('''SELECT b.product_id, sum((b.review_snapshot->>'usableBaseOutput')::numeric) AS amount
        FROM unnest($2::uuid[], $3::timestamptz[]) AS s(product_id, counted_at) JOIN prep_inventory.batch_events b ON b.product_id=s.product_id
        WHERE b.store_id=$1 AND b.kind<>'void' AND coalesce(to_jsonb(b)->>'source_kind','production')='production' AND b.performed_at>s.counted_at AND ($4::timestamptz IS NULL OR b.performed_at<=$4)
          AND NOT EXISTS(SELECT 1 FROM prep_inventory.batch_events n WHERE n.predecessor_id=b.id) GROUP BY b.product_id''', store, *since, until))
    if delivered:
        # What was thrown out at the Bulk kitchen after until was still there then.
        rows += await conn.fetch('''SELECT s.product_id, sum(r.for_need+r.unsure+coalesce((SELECT sum(x.base_quantity) FROM prep_inventory.bulk_held_moves x WHERE x.request_id=r.request_id AND x.ordinal=r.ordinal
                AND x.action='thrown_out' AND x.performed_at>$4 AND NOT EXISTS(SELECT 1 FROM prep_inventory.bulk_held_moves b WHERE b.takes_back=x.id)), 0)) AS amount FROM (SELECT DISTINCT counted_at FROM unnest($2::timestamptz[]) AS x(counted_at)) d
            CROSS JOIN LATERAL prep_inventory.bulk_not_received(d.counted_at) r
            JOIN unnest($3::uuid[], $2::timestamptz[]) AS s(product_id, counted_at) ON s.product_id=r.product_id AND s.counted_at=d.counted_at
            WHERE r.store_id=$1 AND ($4::timestamptz IS NULL OR r.signed_at<=$4) GROUP BY s.product_id''', store, since[1], since[0], until)
    for r in rows: last[r['product_id']]['added'] += r['amount'] or 0
    # Reported by a cook or a prep tablet since that count and not saved by a manager yet: nobody can say how much there could
    # be. With until, one that was saved or signed off after it isn't in the sum above either, so it is still unknown.
    if await conn.fetchval("SELECT to_regclass('prep_inventory.staff_production_submissions') IS NOT NULL"):
        skip |= {r['product_id'] for r in await conn.fetch('''SELECT t.product_id FROM unnest($2::uuid[], $3::timestamptz[]) AS c(product_id, counted_at)
            JOIN prep_inventory.day_tasks t ON t.product_id=c.product_id AND t.store_id=$1 JOIN prep_inventory.staff_production_submissions s ON s.task_id=t.id AND s.store_id=$1
            WHERE s.kind='submit' AND s.recorded_at>c.counted_at AND ($4::timestamptz IS NULL OR s.recorded_at<=$4) AND NOT EXISTS(SELECT 1 FROM prep_inventory.staff_production_submissions n WHERE n.predecessor_id=s.id)
              AND NOT EXISTS(SELECT 1 FROM prep_inventory.staff_production_decisions d WHERE d.submission_id=s.id
                AND ($4::timestamptz IS NULL OR d.decision='rejected' OR EXISTS(SELECT 1 FROM prep_inventory.batch_events b WHERE b.id=d.batch_event_id AND b.performed_at<=$4)))''', store, *since, until)}
    if await conn.fetchval("SELECT to_regclass('prep_inventory.bulk_sheet_entries') IS NOT NULL"):
        skip |= {r['product_id'] for r in await conn.fetch('''SELECT e.product_id FROM (SELECT DISTINCT ON (e.run_date, e.product_id) e.*, s.counted_at
                FROM unnest($2::uuid[], $3::timestamptz[]) AS s(product_id, counted_at) JOIN prep_inventory.bulk_sheet_entries e ON e.product_id=s.product_id AND e.line_store_id=$1
                WHERE e.recorded_at>s.counted_at AND ($4::timestamptz IS NULL OR e.recorded_at<=$4) ORDER BY e.run_date, e.product_id, e.recorded_at DESC, e.id) e
            WHERE e.made>0 AND NOT EXISTS(SELECT 1 FROM prep_inventory.batch_events b WHERE b.product_id=e.product_id AND b.kind<>'void' AND b.recorded_at>=e.recorded_at
                AND b.performed_at>e.counted_at AND ($4::timestamptz IS NULL OR b.performed_at<=$4) AND NOT EXISTS(SELECT 1 FROM prep_inventory.batch_events n WHERE n.predecessor_id=b.id))
              AND NOT EXISTS(SELECT 1 FROM prep_inventory.bulk_events f WHERE f.request_id=e.request_id AND f.action='fulfill' AND ($4::timestamptz IS NULL OR f.created_at<=$4))''', store, *since, until)}
    return {str(k): {'most': plain(v['last'] + v['added']), 'last': plain(v['last']), 'last_night': v['last_night'].isoformat(), 'added': plain(v['added'])}
            for k, v in last.items() if k not in skip}


async def most_or_none(conn, store, at, timezone_name, until=None):
    """most_possible, or None when it can't be worked out: a check never holds up a count."""
    try:
        async with conn.transaction(): return await most_possible(conn, store, at, timezone_name, until)
    except Exception:
        log.exception('The most there could be on the count was not worked out for %s', store)
        return None


def unchanged(before, lines):
    """The items whose number a correction leaves as it was. What was found about them when they were counted stands."""
    was = {l['product_id']: Decimal(l['base_quantity']) for l in (before or {}).get('lines') or []}
    return {str(l['product_id']) for l in lines if was.get(str(l['product_id'])) == Decimal(l['base_quantity'])}


def with_possible(checks, lines, names, most, same=()):
    """checks with every line that is more than possible, worked out here, and the closer's answer when they were asked.
    One the screen asked about that is possible after all (a delivery came in meanwhile) comes off. same: items a
    correction leaves as they were (unchanged), which aren't looked at again."""
    if most is None: return checks
    lines = [l for l in lines if str(l['product_id']) not in same]
    mine = {str(l['product_id']) for l in lines}
    answers = {c['product_id']: c.get('answer') for c in checks if c['asked'] == 'possible'}
    out = [c for c in checks if c['asked'] != 'possible' or c['product_id'] not in mine]
    for l in lines:
        ident = str(l['product_id']); m = most.get(ident)
        if m and Decimal(l['base_quantity']) > Decimal(m['most']) * OVER:
            out.append({'product_id': ident, 'name': names[ident], 'asked': 'possible', 'counted': plain(l['base_quantity']), 'base_unit': l['base_unit'], 'compared_with': m['most'],
                        'last': m['last'], 'last_night': m['last_night'], 'added': m['added'], 'answer': answers.get(ident)})
    return sorted(out, key=lambda c: (c['product_id'], c['asked'], c.get('zone_code') or ''))


def plain(value):
    """An exact amount as text, without trailing zeros."""
    text = format(Decimal(value), 'f')
    return text.rstrip('0').rstrip('.') if '.' in text else text


def shown(snapshot, later=()):
    """What the pages that list a night's counts read: no ids beyond the item's. later: the items counted the next
    morning, whose answer isn't the closer's."""
    after = {i['product_id'] for i in later or []}
    return [{k: c[k] for k in ('product_id', 'name', 'asked', 'counted', 'compared_with', 'last', 'last_night', 'added', 'base_unit', 'source_unit', 'answer') if k in c}
            | ({'later': True} if c['product_id'] in after else {}) for c in snapshot or []]


def before_prep(event, products):
    """A count's odd numbers for the items a page shows, so whoever preps or orders from the count looks first. Without
    the store's earlier count: the kitchen that makes another store's Bulk reads this too, and only needs tonight's."""
    snapshot, wanted = (event or {}).get('review_snapshot') or {}, {str(p) for p in products}
    return [{k: v for k, v in c.items() if k not in ('last', 'last_night', 'added')} for c in shown(snapshot.get('checks'), snapshot.get('counted_later')) if c['product_id'] in wanted]
