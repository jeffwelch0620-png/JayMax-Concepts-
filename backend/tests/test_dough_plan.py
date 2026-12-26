"""Dough Bot's math (Jeff 2026-12-25), worked by hand on invented sales. Nothing here is a real store's number."""
import unittest
from datetime import date, timedelta
from decimal import Decimal as D
from fractions import Fraction

import dough_plan as dough

MON, TUE, WED, THU, FRI, SAT, SUN = range(7)
# Large balls sold on each open day of an invented store closed on Tuesday; small is half. An average day is 110 / 6.
SOLD = {MON: 10, WED: 10, THU: 10, FRI: 20, SAT: 40, SUN: 20}
START = date(2026, 3, 2)                        # a Monday
TODAY = START + timedelta(weeks=10, days=WED)   # a Wednesday with ten whole weeks before it
DAY = {n: TODAY + timedelta(days=(n - WED) % 7) for n in range(7)}
SET = {'closed_weekdays': [TUE], 'buffer_percent': D('40'), 'ahead_percent': D('10'), 'min_rest_hours': 20, 'best_until_hours': 80, 'toss_hours': 100}


def history(sold=SOLD, until=TODAY):
    days = (START + timedelta(days=n) for n in range((until - START).days))
    return {d: {'small': Fraction(sold[d.weekday()], 2), 'large': Fraction(sold[d.weekday()])} for d in days if d.weekday() in sold}


def store(sold=SOLD, **changes): return dough.Store(history(sold), {**SET, **changes})
def count(**lots): return {DAY[WED] - timedelta(days=int(k[1:])): {'small': 0, 'large': n} for k, n in lots.items()}


class DoughPlanTests(unittest.TestCase):
    def test_what_each_sold_item_takes(self):
        for name, balls in {'12" Cheese Pizza': (1, 0), '12 In Supreme': (1, 0), '16 Inch Lasagna Pizza': (0, 1), '18" Half and Half Pizza': (0, 1), '16" Family Feast': (0, 2),
                            '28" Mega Pie': (0, 3), 'The Calzone': (0, 1), 'The Stromboli': (0, 1), 'Cheesy  Breadsticks': (1, 0), 'Invented free cheese bread': (1, 0)}.items():
            self.assertEqual(dough.uses('rudds', 'item', name), balls, name)
        for name, balls in {'Breadsticks': (1, 0), 'Warm Cinnamon Sticks': (1, 0), 'Family Pack': (1, 1), 'Cabin Pack': (1, 2), 'Group Feast': (2, 3), '28" Mega pie': (0, 3)}.items():
            self.assertEqual(dough.uses('papa', 'item', name), balls, name)
        for name in ('12" Gluten-Free Pizza', 'Garlic bread', 'Cinnamon Rolls', '120 Sliders', 'Mega Catering', 'Pizza Rolls', 'Invented Pizza Sauce', 'Family Pack', None):
            self.assertIsNone(dough.uses('rudds', 'item', name), name)

    def test_a_size_option_is_a_pizza_only_at_a_pizzas_price(self):
        self.assertEqual(dough.uses('rudds', 'modifier', '12"', 2, '26.00'), (1, 0))
        self.assertEqual(dough.uses('rudds', 'modifier', '18" ', 1, '19.00'), (0, 1))
        for name, quantity, amount in (('16"', 2, '3.00'), ('16"', 1, None), ('16"', 0, '0'), ('12" Gluten-Free', 1, '18.00'), ('1H 16" Toppings', 1, '20.00')):
            self.assertIsNone(dough.uses('rudds', 'modifier', name, quantity, amount), (name, amount))
        self.assertEqual(dough.size_options([{'kind': 'modifier', 'guid': 'b', 'name': '16"'}, {'kind': 'modifier', 'guid': 'a', 'name': '12"'},
                                             {'kind': 'modifier', 'guid': 'c', 'name': 'Extra cheese'}, {'kind': 'item', 'guid': 'd', 'name': '16"'}, {'kind': 'modifier', 'guid': 'e', 'name': '12" Gluten-Free'}]), ['a', 'b', 'e'])

    def test_counting_a_day_and_saying_what_was_left_out(self):
        sale = lambda day, kind, name, quantity, amount=0: {'business_date': day, 'kind': kind, 'guid': name, 'name': name, 'quantity': D(quantity), 'amount': D(amount)}
        one, two = date(2026, 3, 6), date(2026, 3, 7)
        r = dough.count_balls('rudds', [
            sale(one, 'item', '16" Cheese Pizza', 3), sale(one, 'item', 'Mega Catering', 1), sale(one, 'item', '28" Mega Pie', 1), sale(one, 'item', '12" Gluten-Free Pizza', 2),
            sale(two, 'item', 'Invented Pizza', 3, 40), sale(two, 'modifier', '12"', 1, 14), sale(two, 'modifier', '16"', 1, 18), sale(two, 'modifier', '16"', 4, 6)], one)
        self.assertEqual(r['days'], {one: {'small': 0, 'large': 6}, two: {'small': 1, 'large': 1}})
        self.assertEqual({x['name']: (x['sold'], x['why']) for x in r['left_out']}, {'Mega Catering': (1, 'unknown'), '12" Gluten-Free Pizza': (2, 'gluten_free'), 'Invented Pizza': (3, 'size_option')})
        self.assertEqual({x['name']: x['sold'] for x in r['counted']}, {'16" Cheese Pizza': 3, '28" Mega Pie': 1, 'Pizza, 12" picked as its size': 1, 'Pizza, 16" picked as its size': 1})
        self.assertEqual(r['no_size'], [two], 'three pizzas with no size in the name, two sizes picked')

    def test_only_a_pizza_that_could_have_a_size_picked_waits_for_one(self):
        day = date(2026, 3, 6)
        rows = [{'business_date': day, 'kind': 'item', 'guid': n, 'name': n, 'quantity': D(3), 'amount': D(9)} for n in ('Invented Pizza', 'Side of Pizza Sauce', 'Pizza Slice', 'Pizza Fries', '14" Pizza')]
        found = {r['name']: r['why'] for r in dough.count_balls('rudds', rows, day)['left_out']}
        self.assertEqual(found, {'Invented Pizza': 'size_option', 'Side of Pizza Sauce': 'unknown', 'Pizza Slice': 'unknown', 'Pizza Fries': 'unknown', '14" Pizza': 'unknown'})

    def test_a_size_picked_on_a_pizza_already_sized_by_name_is_told_not_hidden(self):
        sale = lambda day, kind, name, quantity, amount=0: {'business_date': day, 'kind': kind, 'guid': name, 'name': name, 'quantity': D(quantity), 'amount': D(amount)}
        one, two, three = date(2026, 3, 6), date(2026, 3, 7), date(2026, 3, 8)
        r = dough.count_balls('rudds', [
            sale(one, 'item', '16" Cheese Pizza', 1), sale(one, 'modifier', '16"', 1, 18),                                    # perhaps one pizza, perhaps two
            sale(two, 'item', '16" Cheese Pizza', 4), sale(two, 'modifier', '16"', 4, 6),                                    # sizes at a topping's price
            sale(three, 'item', 'Invented Supreme', 2, 36), sale(three, 'modifier', '16"', 2, 36), sale(three, 'item', '28" Mega Pie', 1)], one)
        self.assertEqual(r['days'][one], {'small': 0, 'large': 2}, 'both are counted')
        self.assertEqual(r['both_ways'], [{'day': one, 'pizzas': 1}], 'and the day is named, with the most that could be counted twice')
        # One large by name, one with no size, one size picked. The numbers match, yet the size may have been picked on the
        # first and the second may have been a small, so the day is still in doubt.
        r = dough.count_balls('rudds', [sale(one, 'item', '16" Cheese Pizza', 1), sale(one, 'item', 'Supreme', 1, 18), sale(one, 'modifier', '16"', 1, 18)], one)
        self.assertEqual((r['days'][one], r['extra_size'], r['no_size'], r['both_ways']), ({'small': 0, 'large': 2}, [], [], [{'day': one, 'pizzas': 1}]))

    def test_a_days_picked_sizes_are_checked_against_the_pizzas_that_needed_one(self):
        sale = lambda day, kind, name, quantity, amount=0: {'business_date': day, 'kind': kind, 'guid': name, 'name': name, 'quantity': D(quantity), 'amount': D(amount)}
        even, over, under, alone = (date(2026, 3, n) for n in (5, 6, 7, 8))
        r = dough.count_balls('rudds', [
            sale(even, 'item', 'Supreme', 2, 36), sale(even, 'item', 'Invented Pizza', 1, 15), sale(even, 'modifier', '16"', 2, 36), sale(even, 'modifier', '12" Gluten-Free', 1, 15),
            sale(over, 'item', 'Supreme', 2, 36), sale(over, 'modifier', '16"', 5, 90),
            sale(under, 'item', 'Supreme', 3, 54), sale(under, 'modifier', '16"', 2, 36), sale(under, 'modifier', '12" Gluten-Free', 1, 2),
            sale(alone, 'item', 'Invented Burger', 9, 120), sale(alone, 'modifier', '18"', 4, 80)], even)
        self.assertEqual(r['days'], {even: {'small': 0, 'large': 2}, over: {'small': 0, 'large': 5}, under: {'small': 0, 'large': 2}, alone: {'small': 0, 'large': 4}}, 'a gluten-free size takes no ball')
        self.assertEqual(r['extra_size'], [{'day': over, 'pizzas': 3}, {'day': alone, 'pizzas': 4}], 'sizes with no pizza that needed one')
        self.assertEqual(r['no_size'], [under], 'and a gluten-free topping is not a size')
        self.assertIn(('Pizza, 12" Gluten-Free picked as its size', 'gluten_free'), [(x['name'], x['why']) for x in r['left_out']])

    def test_a_par_is_the_average_plus_the_buffer_up_to_the_busiest_day(self):
        s = store()
        friday = s.level(DAY[FRI], 'large', 40)
        self.assertEqual((friday['expected'], friday['average_day'], friday['buffer'], friday['capped'], friday['balls']), (20, Fraction(110, 6), Fraction(22, 3), False, 28))
        self.assertEqual([d for d, _ in friday['same']], [DAY[FRI] - timedelta(weeks=n) for n in (4, 3, 2, 1)])
        saturday = s.level(DAY[SAT], 'large', 40)
        self.assertEqual((saturday['capped'], saturday['busiest'], saturday['balls']), (True, 40, 40))
        self.assertEqual(s.level(DAY[FRI], 'small', 40)['balls'], 14)

    def test_only_the_last_four_same_weekdays_and_eight_weeks_count(self):
        h = history()
        h[DAY[FRI] - timedelta(weeks=5)] = {'small': Fraction(0), 'large': Fraction(500)}
        s = dough.Store(h, SET)
        self.assertEqual(s.expected(DAY[FRI], 'large')['expected'], 20)
        self.assertEqual(s.level(DAY[SAT], 'large', 40)['balls'], 48, 'a busier day within eight weeks lifts the limit')
        h[DAY[FRI] - timedelta(weeks=9)] = h.pop(DAY[FRI] - timedelta(weeks=5))
        self.assertEqual(dough.Store(h, SET).level(DAY[SAT], 'large', 40)['balls'], 40, 'one from nine weeks ago does not')

    def test_a_listed_date_goes_by_what_was_said_about_it_not_its_weekday(self):
        h, tuesday, friday = history(), DAY[TUE] - timedelta(weeks=1), DAY[FRI] - timedelta(weeks=1)
        h[tuesday] = {'small': Fraction(30), 'large': Fraction(60)}
        day = lambda d, closed: {'date': d, 'closed': closed, 'small': None, 'large': None}
        self.assertEqual(dough.Store(h, SET).level(DAY[SAT], 'large', 40)['busiest'], 40, 'a closed weekday nobody spoke for stays out')
        special = dough.Store(h, {**SET, 'days': [day(tuesday, False)]})
        self.assertEqual((special.level(DAY[SAT], 'large', 40)['busiest_day'], special.expected(tuesday + timedelta(weeks=2), 'large')['expected']), (tuesday, 60), 'a special opening counts')
        h[friday] = {'small': Fraction(1), 'large': Fraction(1)}
        self.assertEqual(dough.Store(h, SET).expected(DAY[FRI], 'large')['expected'], Fraction(61, 4))
        shut = dough.Store(h, {**SET, 'days': [day(friday, True)]}).expected(DAY[FRI], 'large')
        self.assertEqual((shut['expected'], friday in [d for d, _ in shut['same']]), (20, False), 'a confirmed closure does not')

    def test_a_typed_day_is_used_as_typed_and_not_held_to_the_busiest_day(self):
        s = store(days=[{'date': DAY[THU], 'closed': False, 'small': None, 'large': 90}, {'date': DAY[SUN], 'closed': True, 'small': None, 'large': None}])
        thursday = s.level(DAY[THU], 'large', 40)
        self.assertEqual((thursday['typed'], thursday['balls']), (True, 98))
        self.assertEqual(s.expected(DAY[THU], 'small')['expected'], 5, 'the size nobody typed keeps its average')
        self.assertFalse(s.is_open(DAY[SUN]))
        self.assertEqual(s.next_open(DAY[SAT], 2), [DAY[MON], DAY[WED] + timedelta(weeks=1)])

    def test_dough_is_for_the_day_after_next_while_it_is_still_at_its_best(self):
        s = store()
        self.assertEqual({n: s.targets(DAY[n])[1].weekday() for n in SOLD}, {MON: THU, WED: FRI, THU: SAT, FRI: SUN, SAT: MON, SUN: WED})
        two_closed = store({n: SOLD[n] for n in (WED, THU, FRI, SAT, SUN)}, closed_weekdays=[MON, TUE])
        self.assertEqual({n: tuple(d.weekday() for d in two_closed.targets(DAY[n])[:2]) for n in (WED, THU, FRI, SAT, SUN)},
                         {WED: (THU, FRI), THU: (FRI, SAT), FRI: (SAT, SUN), SAT: (SUN, SUN), SUN: (WED, WED)})
        self.assertEqual(store(min_rest_hours=48).targets(DAY[WED])[0], DAY[FRI], 'not rested by tomorrow')
        self.assertEqual(store().targets(DAY[WED])[2], [], 'with a short rest a later mixing day always covers it')
        self.assertIsNone(store(toss_hours=24, best_until_hours=24).targets(DAY[MON]), 'closed tomorrow, too old the day after')

    def test_a_day_nobody_can_mix_for_later_is_todays_even_past_its_best(self):
        # Closed Monday and Tuesday, with dough that rests two nights: Wednesday's dough isn't ready on Thursday, so
        # Sunday's has to cover Thursday as well.
        s = store({n: SOLD[n] for n in (WED, THU, FRI, SAT, SUN)}, closed_weekdays=[MON, TUE], min_rest_hours=30)
        wednesday, thursday = DAY[WED] + timedelta(weeks=1), DAY[THU] + timedelta(weeks=1)
        self.assertEqual(s.targets(DAY[SUN]), (wednesday, wednesday, [thursday]))
        r = s.mix({'small': [], 'large': [(DAY[FRI], Fraction(20))]}, DAY[SUN])
        # Sunday sells the 20 mixed on Friday. An average day is 20: Thursday's par is 10 + 8 = 18, and Wednesday sells 10 first.
        self.assertEqual((r['for'], r['only'], r['sizes']['large']['decided_by'], r['sizes']['large']['mix']), (wednesday, [thursday], 'only', 28))
        for day in s.plan(DAY[SUN], {DAY[FRI]: {'small': 10, 'large': 20}})['days']: self.assertEqual(day['short_today']['large'], 0, day['day'])

    def test_todays_mix_worked_by_hand(self):
        # On hand Wednesday: 5 mixed Sunday, 25 mixed Monday. Wednesday sells 10, so 20 of Monday's are left.
        # Friday needs 20 + 10% of 18.3 = 21.8, so 22. Thursday sells 10, which leaves 10. Mix 12.
        # Thursday's par is 10 + 40% of 18.3 = 17.3, so 18, and 20 are left. Nothing to add for it.
        s = store()
        lots = {'small': [], 'large': [(m, Fraction(n['large'])) for m, n in sorted(count(d3=5, d2=25).items())]}
        r = s.mix(lots, DAY[WED])['sizes']['large']
        self.assertEqual((r['mix'], r['decided_by']), (12, 'ahead'))
        ahead, soon = r['checks']
        self.assertEqual((ahead['day'], ahead['level'], ahead['ready'], ahead['short_before'], ahead['mix']), (DAY[FRI], 22, 10, 0, 12))
        self.assertEqual((soon['day'], soon['level'], soon['ready'], soon['mix']), (DAY[THU], 18, 20, 0))

    def test_the_next_open_day_wins_when_it_is_shorter(self):
        # Nothing on hand but 10 for today: Thursday's par of 18 comes to 18. Friday's 22 plus Thursday's 10 is more.
        s = store()
        self.assertEqual(s.mix({'small': [], 'large': [(DAY[MON] - timedelta(weeks=1), Fraction(10))]}, DAY[WED])['sizes']['large']['checks'][0]['short_before'], 10)
        # On Saturday, Monday needs 12 and Sunday's par is 28. With 60 on hand, 20 are left for Sunday, so 8 more for it.
        # For Monday: Sunday uses the 20, so 12 of new dough.
        r = s.mix({'small': [], 'large': [(DAY[FRI], Fraction(60))]}, DAY[SAT])['sizes']['large']
        self.assertEqual([c['mix'] for c in r['checks']], [12, 8])
        roomy = store({**SOLD, SAT: 60}, buffer_percent=D('150')).mix({'small': [], 'large': [(DAY[FRI], Fraction(90))]}, DAY[SAT])['sizes']['large']
        self.assertEqual(roomy['decided_by'], 'next')

    def test_dough_too_old_or_not_rested_is_never_counted_on(self):
        lots = lambda **k: {'small': [], 'large': [(m, Fraction(n['large'])) for m, n in sorted(count(**k).items())]}
        # Tossed at 90 hours, Monday's dough can't serve Friday: all 22 are mixed.
        self.assertEqual(store(toss_hours=90).mix(lots(d3=5, d2=25), DAY[WED])['sizes']['large']['checks'][0]['mix'], 22)
        plan = store().plan(DAY[WED], count(d5=7, d2=25))
        self.assertEqual((plan['too_old_now']['large'], plan['days'][0]['on_hand']['large']), (7, 25))
        self.assertEqual(plan['days'][0]['too_old']['large'], 7)
        rested = store(min_rest_hours=48).plan(DAY[WED], count(d1=30, d2=4))['days'][0]
        self.assertEqual((rested['on_hand']['large'], rested['resting']['large'], rested['short_today']['large']), (4, 30, 6))

    def test_with_no_count_a_usual_week_is_assumed_and_it_covers_every_day(self):
        for changes, sold in (({}, SOLD), ({'closed_weekdays': [MON, TUE]}, {n: SOLD[n] for n in (WED, THU, FRI, SAT, SUN)})):
            plan = store(sold, **changes).plan(DAY[WED])
            self.assertEqual([r['day'].weekday() for r in plan['days']], [n for n in (WED, THU, FRI, SAT, SUN, MON) if n in sold])
            for r in plan['days']:
                self.assertEqual(r['short_today'], {'small': 0, 'large': 0}, r['day'])
                self.assertGreaterEqual(r['on_hand']['large'], r['expected']['large'])

    def test_a_closed_day_ahead_moves_the_plan(self):
        shut = [{'date': DAY[FRI], 'closed': True, 'small': None, 'large': None}]
        plan = store(days=shut).plan(DAY[WED], count(d2=25))
        self.assertNotIn(DAY[FRI], [r['day'] for r in plan['days']])
        self.assertEqual((plan['days'][0]['mix']['next'], plan['days'][0]['mix']['for']), (DAY[THU], DAY[SAT]))
        today = store(days=[{'date': DAY[WED], 'closed': True, 'small': None, 'large': None}]).plan(DAY[WED], count(d2=25))
        self.assertEqual(today['days'][0]['day'], DAY[THU])

    def test_batches_and_trays_wait_for_their_numbers(self):
        s = store(small_oz=D('10'), large_oz=D('20'))
        self.assertEqual(dough.missing(s.settings, dough.FOR_BATCHES), ['batch_oz'])
        self.assertIsNone(s.batches({'small': 10, 'large': 20}))
        self.assertEqual(s.trays({'small': 10, 'large': 20}), {'small': None, 'large': None})
        s = store(small_oz=D('10'), large_oz=D('20'), batch_oz=D('1000'), large_per_tray=6)
        self.assertEqual(s.batches({'small': 10, 'large': 20}), Fraction(1, 2))
        self.assertEqual(s.trays({'small': 10, 'large': 20}), {'small': None, 'large': 4})

    def test_a_day_with_no_sales_to_go_by_says_so(self):
        s = store({n: SOLD[n] for n in SOLD if n != FRI})
        self.assertIsNone(s.expected(DAY[FRI], 'large'))
        plan = s.plan(DAY[WED])['days']
        self.assertEqual({r['day']: r['mix']['no_sales'] for r in plan}, {r['day']: [DAY[FRI]] for r in plan}, 'the days after it wait on it too')
        self.assertEqual(next(r for r in plan if r['day'] == DAY[FRI])['expected'], {'small': None, 'large': None})
        self.assertGreater(plan[0]['on_hand']['large'], 0, 'the weeks before are worked out without it')

    def test_opening_on_a_closed_weekday_waits_for_a_number_and_never_reads_as_zero(self):
        # Tuesday is always closed. This one is open, and nobody said what it will sell.
        opened = lambda **balls: store(days=[{'date': DAY[TUE], 'closed': False, 'small': None, 'large': None, **balls}])
        monday, tuesday = DAY[TUE] - timedelta(days=1), DAY[TUE]
        for day in (monday, tuesday):
            first = opened().plan(day, {day - timedelta(days=1): {'small': 30, 'large': 30}})['days'][0]
            self.assertEqual((first['mix']['no_sales'], first['mix']['sizes']), ([tuesday], {}), day)
        self.assertIsNone(opened().plan(tuesday)['days'][0]['expected']['large'])
        self.assertEqual(opened(large=25).plan(monday)['days'][0]['mix']['no_sales'], [tuesday], 'one size typed is still only half of it')
        self.assertNotIn('no_sales', opened(small=12, large=25).plan(monday)['days'][0]['mix'])
        self.assertEqual(opened().plan(DAY[WED])['days'][0]['mix'], store().plan(DAY[WED])['days'][0]['mix'], 'a day past the plan changes nothing')

    def test_a_store_with_no_sales_yet_can_go_by_typed_numbers_alone(self):
        typed = [{'date': DAY[n], 'closed': False, 'small': 6, 'large': 11} for n in (WED, THU, FRI)]
        s = dough.Store({}, {**SET, 'days': typed})
        level = s.level(DAY[FRI], 'large', 40)
        self.assertEqual((level['balls'], level['buffer'], level['busiest_day']), (11, 0, None))
        first = s.plan(DAY[WED])['days'][0]
        # Nothing on hand: Thursday's 11 and Friday's 11.
        self.assertEqual((first['mix']['sizes']['large']['mix'], first['short_today']['large']), (22, 11))

    def test_a_big_order_still_to_come_is_not_already_on_the_shelf(self):
        order = [{'date': DAY[THU], 'closed': False, 'small': None, 'large': 90}]
        usual, ordered = store().plan(DAY[WED])['days'][0], store(days=order).plan(DAY[WED])['days'][0]
        self.assertEqual(ordered['on_hand'], usual['on_hand'])
        self.assertGreater(ordered['mix']['sizes']['large']['mix'], usual['mix']['sizes']['large']['mix'] + 60)
        today = store(days=[{**order[0], 'date': DAY[WED]}]).plan(DAY[WED])['days'][0]
        self.assertEqual(today['short_today']['large'], 90 - usual['on_hand']['large'])

    def test_without_a_count_a_day_with_its_own_number_asks_for_one(self):
        typed = lambda day, **more: [{'date': day, 'closed': False, 'small': None, 'large': 90, **more}]
        # Friday's order: Wednesday mixes for it. Thursday can't know whether Wednesday did, so both ask for a count.
        for n in (WED, THU, FRI, SAT, SUN, MON): self.assertEqual(store(days=typed(DAY[FRI])).plan(DAY[n])['count_first'], [DAY[FRI]], n)
        self.assertEqual(store(days=typed(DAY[FRI], closed=True, large=None)).plan(DAY[THU])['count_first'], [DAY[FRI]])
        self.assertEqual(store(days=typed(DAY[FRI])).plan(DAY[THU], count(d2=25))['count_first'], [], 'counted')
        self.assertEqual(store(days=typed(DAY[SAT])).plan(DAY[WED])['count_first'], [], 'nothing is mixed for it yet')
        self.assertEqual(store(days=typed(DAY[WED] - timedelta(days=5))).plan(DAY[WED])['count_first'], [], 'its dough is long gone')
        self.assertEqual(store(days=typed(DAY[FRI], large=None)).plan(DAY[WED])['count_first'], [], 'a date with nothing typed is an ordinary day')

    def test_a_short_day_is_told_even_when_nothing_can_be_mixed_or_a_later_day_waits(self):
        nothing = store(toss_hours=24, best_until_hours=24).plan(DAY[MON], {DAY[MON] - timedelta(days=1): {'small': 5, 'large': 3}})['days'][0]
        self.assertEqual((nothing['mix'], nothing['short_today']['large']), (None, 7))
        opened = [{'date': DAY[TUE], 'closed': False, 'small': None, 'large': None}]
        rows = store(days=opened).plan(DAY[MON], {DAY[SUN]: {'small': 5, 'large': 3}})['days']
        self.assertEqual([r['short_today']['large'] for r in rows[:3]], [7, None, None], 'what is left after a day like that is not known')

    def test_nothing_to_go_by_at_all(self):
        empty = dough.Store({}, SET)
        self.assertIsNone(empty.level(DAY[FRI], 'large', 40))
        self.assertTrue(all(r['mix']['no_sales'] for r in empty.plan(DAY[WED])['days']))

    def test_numbers_are_shown_with_one_decimal_at_most(self):
        self.assertEqual(dough.shown({'a': Fraction(12), 'b': [Fraction(1, 3)], 'c': (Fraction(5, 4), None, 'x')}), {'a': 12, 'b': [D('0.3')], 'c': [D('1.3'), None, 'x']})


if __name__ == '__main__': unittest.main()
