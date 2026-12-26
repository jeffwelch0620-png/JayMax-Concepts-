"""Dough Bot's math (Jeff 2026-12-25): how many dough balls a store needs each day and what to mix today for which day.
No database, web or clock here, so every number can be checked on its own. dough.py reads the sales and settings.

  expected   = average of the last 4 same weekdays
  par        = expected + buffer % of an average day, never above the busiest day of the last 8 weeks
  mix today  = the most that either of these is short of, after today's sales and what will be too old by then:
                 the day after next, at expected + ahead % of an average day (when dough is still at its best by then)
                 the next open day, at its par
                 any later day that no later mixing day can serve, at its par (long rests, or closed days in a row)

A store's own numbers (buffers, times, weights, closed days) are settings, never written here. One that isn't set is
reported as missing and what needs it is left out.
"""
import re
from copy import copy
from collections import namedtuple
from datetime import timedelta
from decimal import ROUND_HALF_UP, Decimal
from fractions import Fraction
from math import ceil

SIZES = ('small', 'large')
SAME_WEEKDAYS = 4       # sales averaged for a day
AVERAGE_WEEKS = 4       # what an average day is taken over
CAP_WEEKS = 8           # the busiest day a par is held to
SETTLE_WEEKS = 12       # weeks run ahead of today to find what is on hand when nobody has counted
WEEK_AHEAD = 7
# What each result needs set before it can be worked out.
FOR_PAR = ('closed_weekdays', 'buffer_percent')
FOR_PLAN = (*FOR_PAR, 'ahead_percent', 'min_rest_hours', 'best_until_hours', 'toss_hours')
FOR_BATCHES = ('small_oz', 'large_oz', 'batch_oz')
FOR_TRAYS = ('small_per_tray', 'large_per_tray')

Uses = namedtuple('Uses', SIZES)
# The balls one sold item takes, by its Toast name. Jeff 2026-12-25: "One ball each except Mega Pie. It is 3 large balls
# put together." Gluten-free crusts are bought in. Anything that looks like dough and has no rule is listed as not counted,
# never guessed at. Items typed in by hand on the register have no ID in Toast, so they never reach this list.
NO_DOUGH = re.compile(r'gluten', re.I)
RULES = {
    'rudds': (
        (re.compile(r'^12\s*("|in)', re.I), Uses(1, 0)),
        (re.compile(r'^(16|18)\b.*\bfamily feast\b', re.I), Uses(0, 2)),
        (re.compile(r'^(16|18)\s*("|in)', re.I), Uses(0, 1)),
        (re.compile(r'^28\s*("|in).*\bmega\b', re.I), Uses(0, 3)),
        (re.compile(r'\b(calzone|stromboli)\b', re.I), Uses(0, 1)),
        (re.compile(r'^cheesy breadsticks$|\bfree cheese bread$', re.I), Uses(1, 0))),
    'papa': (
        (re.compile(r'^12\s*("|in)', re.I), Uses(1, 0)),
        (re.compile(r'^(16|18)\s*("|in)', re.I), Uses(0, 1)),
        (re.compile(r'^28\s*("|in).*\bmega\b', re.I), Uses(0, 3)),
        (re.compile(r'\b(calzone|stromboli)\b', re.I), Uses(0, 1)),
        (re.compile(r'^(cheesy )?breadsticks$|^warm cinnamon sticks$', re.I), Uses(1, 0)),
        (re.compile(r'^family pack$', re.I), Uses(1, 1)), (re.compile(r'^cabin pack$', re.I), Uses(1, 2)), (re.compile(r'^group feast$', re.I), Uses(2, 3)))}
# A pizza whose size is picked as an option instead of being in its name. Toppings have options of the same names, at a
# topping's price, so an option is a pizza only at a pizza's price.
SIZE_OPTIONS = {'12"': Uses(1, 0), '16"': Uses(0, 1), '18"': Uses(0, 1)}
GLUTEN_FREE_SIZE = re.compile(r'^(12|16|18)"\s*gluten', re.I)   # a size too, on a bought-in crust: it accounts for a pizza and takes no ball
PIZZA_PRICE = 8
# A pizza with no size in its name: its size option is what counts it.
NO_SIZE = re.compile(r'^(?!\d+\s*("|in)).*pizza(?!.*\b(rolls?|slices?|sauce|fries|dip|bites?|kit)\b)', re.I)
# Pizzas whose names say neither a size nor "pizza". Each needs a size picked, so each day's picks can be checked against
# the pizzas that needed one: too few and balls are missed, too many and some are counted that shouldn't be.
PICKED = {
    'rudds': {'cabin fever', 'chicken bacon ranch', 'cuban', 'half and half', 'hawaiian', 'margherita', 'meat eater', 'pickle', 'rudds pepperoni', 'supreme', 'veggie', 'white'},
    'papa': set()}
# An item already sized by its name. One of these with a size picked on it too would be counted twice.
SIZED = re.compile(r'^(12|16|18)\s*("|in)', re.I)
# Names worth a second look when no rule counts them.
LOOKS_LIKE_DOUGH = re.compile(r'pizza|dough|crust|bread|calzone|stromboli|\bmegas?\b|\brolls?\b|\bfeast\b|cinnamon sticks?|^(12|16|18|28)\s*("|in)', re.I)


def at_a_pizzas_price(quantity, amount): return bool(quantity) and amount is not None and Fraction(amount) / Fraction(quantity) >= PIZZA_PRICE


def needs_size(store, name): return bool(NO_SIZE.search(name)) or name.lower() in PICKED[store]


def uses(store, kind, name, quantity=None, amount=None):
    """The balls one of this sold item or option takes, or None when it takes none that is known."""
    name = ' '.join((name or '').split())
    if kind == 'modifier':
        found = SIZE_OPTIONS.get(name)
        return found if found and at_a_pizzas_price(quantity, amount) else None
    if NO_DOUGH.search(name): return None
    return next((balls for rule, balls in RULES[store] if rule.search(name)), None)


def size_options(sold):
    """The add-ons to read day by day: every option named as a pizza size. Its price decides on each day."""
    named = lambda name: name in SIZE_OPTIONS or GLUTEN_FREE_SIZE.search(name)
    return sorted({r['guid'] for r in sold if r['kind'] == 'modifier' and named(' '.join((r['name'] or '').split()))}, key=str)


def count_balls(store, rows, first):
    """Balls used each day, the days whose count is in doubt, and, from first on, what was counted and what looks like dough
    but wasn't. The doubtful days go back as far as the rows do: an old one can still set a par (Store.used)."""
    by_day, counted, left_out, unsized, sized, named = {}, {}, {}, {}, {}, {}
    for r in rows:
        quantity, name, day = Fraction(r['quantity'] or 0), ' '.join((r['name'] or '').split()), r['business_date']
        balls = uses(store, r['kind'], name, r['quantity'], r['amount'])
        if balls:
            mine = by_day.setdefault(day, dict.fromkeys(SIZES, Fraction(0)))
            for size, each in zip(SIZES, balls): mine[size] += quantity * each
            if r['kind'] == 'modifier': sized[day] = sized.get(day, 0) + quantity
            elif SIZED.search(name): named[day] = named.get(day, 0) + quantity
        picked_free = r['kind'] == 'modifier' and GLUTEN_FREE_SIZE.search(name) and at_a_pizzas_price(r['quantity'], r['amount'])
        if picked_free: sized[day] = sized.get(day, 0) + quantity
        why = 'gluten_free' if picked_free else None if balls or r['kind'] != 'item' else 'gluten_free' if NO_DOUGH.search(name) else 'size_option' if needs_size(store, name) else 'unknown' if LOOKS_LIKE_DOUGH.search(name) else None
        if why == 'size_option': unsized[day] = unsized.get(day, 0) + quantity
        if day < first or not quantity: continue
        if balls:
            label = f'Pizza, {name} picked as its size' if r['kind'] == 'modifier' else name
            row = counted.setdefault((label, balls), {'name': label, **balls._asdict(), 'sold': Fraction(0)}); row['sold'] += quantity
        elif why:
            label = f'Pizza, {name} picked as its size' if picked_free else name
            row = left_out.setdefault(label, {'name': label, 'why': why, 'sold': Fraction(0)}); row['sold'] += quantity
    order = lambda rows: sorted(rows.values(), key=lambda r: (-r['sold'], r['name']))
    # A day's picked sizes should equal the pizzas that needed one. Either way round, that day's total is uncertain.
    # Equal numbers don't prove a match. On a day that sold pizzas both ways, a size may have been picked on one already sized
    # by its name while another's size is missing: the balls add up but small and large may not. Toast gives the picks
    # without the item they were on, so the day stays in doubt. pizzas: the most there could be.
    both = [{'day': d, 'pizzas': min(n, sized[d])} for d, n in sorted(named.items()) if n > 0 and sized.get(d, 0) > 0]
    return {'days': by_day, 'counted': order(counted), 'left_out': order(left_out), 'both_ways': both,
            'extra_size': [{'day': d, 'pizzas': n - unsized.get(d, 0)} for d, n in sorted(sized.items()) if n > unsized.get(d, 0)],
            'no_size': sorted(d for d, n in unsized.items() if n > sized.get(d, 0))}


def missing(settings, names): return [n for n in names if settings.get(n) is None]


class Store:
    """One store's sales history and settings. history: {date: {'small': balls, 'large': balls}}, open days only."""

    def __init__(self, history, settings):
        self.settings = settings
        self.closed = set(settings.get('closed_weekdays') or ())
        self.typed = {d['date']: d for d in settings.get('days') or ()}
        # A date someone listed goes by what they said, before its weekday: a special opening counts, and a closure doesn't.
        self.history = sorted((d, balls) for d, balls in history.items() if self.is_open(d))
        self.week = 7 - len(self.closed)

    def is_open(self, day):
        typed = self.typed.get(day)
        if typed is not None: return not typed['closed']
        return day.weekday() not in self.closed

    def used(self):
        """Every past day a number here can come from: the busiest day's weeks, and each weekday's last same days."""
        days = [d for d, _ in self.history]
        return set(days[-CAP_WEEKS * self.week:]).union(*([d for d in days if d.weekday() == n][-SAME_WEEKDAYS:] for n in range(7)))

    def basis(self, day, found):
        """The past days one day's number (expected() or level()) really comes from."""
        days = set() if found['typed'] else {d for d, _ in found['same']}
        if found.get('buffer'): days |= {d for d, _ in self.history[-AVERAGE_WEEKS * self.week:]}
        return days | ({found['busiest_day']} if found.get('capped') else set())

    def next_open(self, day, count=1, within=21):
        """The next open days after a day."""
        found = [d for d in (day + timedelta(days=n) for n in range(1, within + 1)) if self.is_open(d)]
        return found[:count]

    def expected(self, day, size):
        """What a day should sell and where that comes from; None with no sales on that weekday to go by."""
        typed = (self.typed.get(day) or {}).get(size)
        same = [(d, balls[size]) for d, balls in self.history if d.weekday() == day.weekday()][-SAME_WEEKDAYS:]
        if typed is not None: return {'expected': Fraction(typed), 'typed': True, 'same': same}
        return {'expected': sum((n for _, n in same), Fraction(0)) / len(same), 'typed': False, 'same': same} if same else None

    def level(self, day, size, percent):
        """Balls to have ready for a day: expected sales plus a part of an average day, held to the busiest day.
        A number a person typed for the day is not held to it: a holiday can beat any day of the last 8 weeks."""
        found = self.expected(day, size)
        if found is None: return None
        if not self.history:   # a typed number at a store with no sales yet stands on its own
            return {**found, 'average_day': Fraction(0), 'percent': percent, 'buffer': Fraction(0), 'before_cap': found['expected'], 'busiest': None, 'busiest_day': None, 'capped': False, 'balls': ceil(found['expected'])}
        recent = [balls[size] for _, balls in self.history[-AVERAGE_WEEKS * self.week:]]
        average = sum(recent, Fraction(0)) / len(recent)
        busiest_day, busiest = max(((d, balls[size]) for d, balls in self.history[-CAP_WEEKS * self.week:]), key=lambda x: (x[1], x[0]))
        buffer = Fraction(percent) / 100 * average
        full = found['expected'] + buffer
        held = not found['typed'] and full > max(busiest, found['expected'])
        balls = max(found['expected'], busiest) if held else full
        return {**found, 'average_day': average, 'percent': percent, 'buffer': buffer, 'before_cap': full, 'busiest': busiest, 'busiest_day': busiest_day,
                'capped': held, 'balls': ceil(balls)}

    def usable(self, mixed_on, day):
        """Rested long enough and not too old. Dough is used through the day it reaches the toss hours."""
        return self.settings['min_rest_hours'] <= (day - mixed_on).days * 24 <= self.settings['toss_hours']

    def targets(self, day):
        """The days today's dough is sized for: (the next open day it can serve, the day it is mostly for, [later days that
        only today's dough can serve])."""
        ahead = self.next_open(day, 21)
        serves = [d for d in ahead if self.usable(day, d)]
        if not serves: return None
        second = ahead[1] if len(ahead) > 1 else None
        best = second in serves and (second - day).days * 24 <= self.settings['best_until_hours']
        target = second if best else serves[0]
        # A day nobody can mix for later is today's to cover, even past its best.
        return serves[0], target, [d for d in serves if d > target and not any(self.usable(m, d) for m in ahead if m < d)]

    def short_of(self, lots, today, target, level, size):
        """What today's dough must add for a target day: its level, less the balls still good that day once every open
        day before it has sold as expected (oldest dough first), plus what those days run short that today's dough can cover."""
        left, short = [list(lot) for lot in lots], Fraction(0)
        for day in [today, *self.next_open(today, 21)]:
            if day >= target: break
            if not self.is_open(day): continue
            need = self._sell(left, day, self.sales(day, size))
            if day > today and self.usable(today, day): short += need
        ready = sum((n for mixed_on, n in left if self.usable(mixed_on, target)), Fraction(0))
        return {'day': target, 'level': level, 'ready': ready, 'short_before': short, 'mix': max(0, ceil(level - ready + short))}

    def unknown(self, days):
        """The open days with no sales to go by and no number typed: nothing that depends on one can be worked out."""
        return [d for d in days if self.is_open(d) and any(self.expected(d, size) is None for size in SIZES)]

    def sales(self, day, size):
        found = self.expected(day, size)
        return found['expected'] if found else Fraction(0)

    def _sell(self, lots, day, need):
        """Takes a day's sales off the lots, oldest first, and returns what they couldn't cover."""
        for lot in lots:
            if need <= 0: break
            if self.usable(lot[0], day):
                used = min(lot[1], need); lot[1] -= used; need -= used
        return need

    def mix(self, lots, today):
        """What to mix on a day with these balls on hand that morning, per size."""
        days = self.targets(today)
        if not days: return None
        soon, target, only = days
        last = max([target, *only])
        out = {'for': target, 'next': soon, 'only': only, 'sizes': {}}
        unknown = self.unknown(d for d in [today, *self.next_open(today, 21)] if d <= last)
        if unknown: return {**out, 'no_sales': unknown}
        for size in SIZES:
            par, ahead = self.level(soon, size, self.settings['buffer_percent']), self.level(target, size, self.settings['ahead_percent'])
            first = self.short_of(lots[size], today, soon, par['balls'], size)
            # When both are the same day its par is the one that counts.
            checks = [{**first, 'why': 'next'}] if soon == target else [{**self.short_of(lots[size], today, target, ahead['balls'], size), 'why': 'ahead'}, {**first, 'why': 'next'}]
            checks += [{**self.short_of(lots[size], today, d, self.level(d, size, self.settings['buffer_percent'])['balls'], size), 'why': 'only'} for d in only]
            top = max(checks, key=lambda c: c['mix'])
            out['sizes'][size] = {'mix': top['mix'], 'decided_by': top['why'] if top['mix'] else None, 'checks': checks}
        return out

    def close_day(self, lots, today, mixed):
        """The lots left after a day's sales, what is too old by the next open day, and today's dough added."""
        after = self.next_open(today)
        tossed = dict.fromkeys(SIZES, Fraction(0)); kept = {}
        for size in SIZES:
            left = [list(lot) for lot in lots[size]]
            self._sell(left, today, self.sales(today, size))
            old = [n for mixed_on, n in left if after and (after[0] - mixed_on).days * 24 > self.settings['toss_hours']]
            tossed[size] = sum(old, Fraction(0))
            kept[size] = [(m, n) for m, n in left if n > 0 and not (after and (after[0] - m).days * 24 > self.settings['toss_hours'])]
            if mixed and mixed['sizes'].get(size) and mixed['sizes'][size]['mix']: kept[size].append((today, Fraction(mixed['sizes'][size]['mix'])))
        return kept, tossed

    def usual_lots(self, today):
        """What would be on hand this morning had every day of the last weeks gone as this plan says, with nobody knowing
        about a holiday or a big order still to come."""
        if not self.history: return {size: [] for size in SIZES}
        # Days with no sales to go by are left out of those weeks: nobody can say what they used.
        self = copy(self)
        self.typed = {d: typed for d, typed in self.typed.items() if d < today and (typed['closed'] or not self.unknown([d]))}
        self.closed = self.closed | (set(range(7)) - {d.weekday() for d, _ in self.history})
        day = today - timedelta(days=7 * SETTLE_WEEKS)
        while day < today and not self.is_open(day): day += timedelta(days=1)
        first = {size: self.level(day, size, self.settings['buffer_percent']) for size in SIZES}
        lots = {size: [(day - timedelta(days=1), Fraction(found['balls'] if found else 0))] for size, found in first.items()}
        while day < today:
            lots, _ = self.close_day(lots, day, self.mix(lots, day))
            day = next(iter(self.next_open(day)), today)
        return {size: [(m, n) for m, n in mine if (today - m).days * 24 <= self.settings['toss_hours']] for size, mine in lots.items()}

    def batches(self, sizes):
        """How many batches the balls take, by weight. None until every weight is set."""
        s = self.settings
        if missing(s, FOR_BATCHES): return None
        return (sizes['small'] * Fraction(s['small_oz']) + sizes['large'] * Fraction(s['large_oz'])) / Fraction(s['batch_oz'])

    def trays(self, sizes):
        return {size: ceil(Fraction(sizes[size]) / self.settings[f'{size}_per_tray']) if self.settings.get(f'{size}_per_tray') else None for size in SIZES}

    def plan(self, today, counted=None):
        """Today and the open days after it, each with what is on hand, what to mix and for which day."""
        lots = {size: [(m, Fraction(n[size])) for m, n in sorted(counted.items()) if n[size]] for size in SIZES} if counted is not None else self.usual_lots(today)
        old = {size: sum((n for m, n in lots[size] if (today - m).days * 24 > self.settings['toss_hours']), Fraction(0)) for size in SIZES}
        waits, rows, days = [], [], [d for d in (today + timedelta(days=n) for n in range(WEEK_AHEAD)) if self.is_open(d)]
        for day in days:
            on_hand = {size: sum((n for m, n in lots[size] if self.usable(m, day)), Fraction(0)) for size in SIZES}
            resting = {size: sum((n for m, n in lots[size] if (day - m).days * 24 < self.settings['min_rest_hours']), Fraction(0)) for size in SIZES}
            sells = {size: None if self.expected(day, size) is None else self.sales(day, size) for size in SIZES}
            mixed = self.mix(lots, day)
            # What a day like that uses isn't known, so neither is what is left after it: the rest of the week waits too.
            known = not waits
            waits = waits or (mixed or {}).get('no_sales') or self.unknown([day])
            if waits: mixed = {'for': None, 'next': None, 'only': [], 'sizes': {}, 'no_sales': waits}
            after, tossed = self.close_day(lots, day, mixed)
            row = {'day': day, 'on_hand': on_hand, 'resting': resting, 'expected': sells, 'short_today': {s: max(Fraction(0), sells[s] - on_hand[s]) if known and sells[s] is not None else None for s in SIZES},
                   'too_old': {s: tossed[s] for s in SIZES}, 'mix': mixed}
            if mixed and not mixed.get('no_sales'):
                balls = {s: mixed['sizes'][s]['mix'] for s in SIZES}
                row.update(batches=self.batches(balls), trays=self.trays(balls))
            rows.append(row)
            lots = after
        return {'too_old_now': old, 'days': rows, 'count_first': [] if counted is not None else self.count_first(today)}

    def count_first(self, today):
        """Days with their own numbers that dough already mixed may have been for, or may be left from. With no count
        nobody can say, so the page asks for one before anything is mixed."""
        targets = self.targets(today)
        last = max([targets[1], *targets[2]]) if targets else today
        return [d for d, typed in sorted(self.typed.items()) if (today - d).days * 24 <= self.settings['toss_hours'] and d <= last and (typed['closed'] or any(typed[s] is not None for s in SIZES))]


def shown(value):
    """Fractions as plain numbers with one decimal, so 12 reads 12 and a third reads 0.3."""
    if isinstance(value, Fraction):
        whole = (Decimal(value.numerator) / Decimal(value.denominator)).quantize(Decimal('0.1'), ROUND_HALF_UP)
        return int(whole) if whole == whole.to_integral_value() else whole
    if isinstance(value, dict): return {k: shown(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)): return [shown(v) for v in value]
    return value
