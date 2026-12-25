"""The questions a closer was asked about a nightly count, and the answers, kept on the count (Jeff 2026-12-25).

The count screen already asks for a second look at an odd number (frontend lib/nightCount.js question), but only the
closer ever knew it had asked. What was asked, both numbers and the answer now go on the count itself, in
review_snapshot checks, beside "can't count" reasons (not_counted). Nothing here stops a count from saving, changes a
number or needs a database change. The counted number is always the count's own line, never the one the screen sent."""
from decimal import Decimal
from typing import Annotated, Literal
from uuid import UUID

from pydantic import BeforeValidator, Field, ValidationError, model_validator
import prep_mapping as mapping


class Answer(mapping.Strict):
    product_version_id: UUID
    # last: half or double the last count. par: more than double par. unit: a full bucket where the line has pans.
    asked: Literal['last', 'par', 'unit']
    compared_with: Decimal | None = Field(None, ge=0, max_digits=28, decimal_places=12)  # as the closer saw it, in base units
    zone_code: str | None = Field(None, min_length=1, max_length=80)
    source_unit: str | None = Field(None, min_length=1, max_length=80)
    answer: Literal['right']

    @model_validator(mode='after')
    def shape(self):
        about_unit = self.zone_code is not None and self.source_unit is not None and self.compared_with is None
        about_amount = self.compared_with is not None and self.zone_code is None and self.source_unit is None
        if not (about_unit if self.asked == 'unit' else about_amount): raise ValueError('Say what the count was compared with')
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


def plain(value):
    """An exact amount as text, without trailing zeros."""
    text = format(Decimal(value), 'f')
    return text.rstrip('0').rstrip('.') if '.' in text else text


def shown(snapshot, later=()):
    """What the pages that list a night's counts read: no ids beyond the item's. later: the items counted the next
    morning, whose answer isn't the closer's."""
    after = {i['product_id'] for i in later or []}
    return [{k: c[k] for k in ('product_id', 'name', 'asked', 'counted', 'compared_with', 'base_unit', 'source_unit', 'answer') if k in c}
            | ({'later': True} if c['product_id'] in after else {}) for c in snapshot or []]
