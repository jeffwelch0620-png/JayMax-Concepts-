import React from "react";
import * as api from "../lib/api";
import { page } from "../testFixtures/page";
import { bodyOf, DoughPage, sums } from "./DoughPage";
// Dough Bot's page on an invented store: every sale, weight and setting here is made up.
jest.mock("../lib/api", () => jest.createMockFromModule("../lib/api"));

const EMPTY = { closed_weekdays: null, buffer_percent: null, ahead_percent: null, min_rest_hours: null, best_until_hours: null, toss_hours: null, small_oz: null, large_oz: null, batch_oz: null, small_per_tray: null, large_per_tray: null, days: [], approved: [] };
const SET = { ...EMPTY, closed_weekdays: [1], buffer_percent: "40.00", ahead_percent: "10", min_rest_hours: 20, best_until_hours: 80, toss_hours: 100, small_oz: "10", large_oz: "20", batch_oz: "1000", approved: ["large_oz"] };
const DAYS = ["2026-05-13", "2026-05-14", "2026-05-15", "2026-05-16", "2026-05-17", "2026-05-18", "2026-05-19"], TODAY = DAYS[0];
const same = n => [["2026-04-15", n], ["2026-04-22", n], ["2026-04-29", n], ["2026-05-06", n]];
const need = (expected, balls, capped = false) => ({ expected, typed: false, same: same(expected), average_day: "23.3", percent: "40.00", buffer: "9.3", before_cap: "29.3", busiest: 40, busiest_day: "2026-05-09", capped, balls });
const mixed = (why, day, level, ready, short_before, mix) => ({ why, day, level, ready, short_before, mix });
const zero = { small: 0, large: 0 };
const planDay = (day, mix, more = {}) => ({ day, on_hand: { small: 30, large: 30 }, resting: zero, expected: { small: 10, large: 20 }, short_today: zero, too_old: zero, mix, batches: "0.8", trays: { small: null, large: null }, ...more });
const MIX = { for: "2026-05-15", next: "2026-05-14", only: [], sizes: {
  small: { mix: 0, decided_by: null, checks: [mixed("ahead", "2026-05-15", 12, 20, 0, 0), mixed("next", "2026-05-14", 15, 20, 0, 0)] },
  large: { mix: 33, decided_by: "ahead", checks: [mixed("ahead", "2026-05-15", 23, 0, 10, 33), mixed("next", "2026-05-14", 30, 10, 0, 20)] } } };
const answer = more => ({ store_id: "rudds", day: TODAY, today: TODAY, can_save: true, available: true, settings: { revision: 1, values: SET, actor: "usr_owner", recorded_at: "2026-05-12 15:00:00.123456+00:00" }, count: { revision: 0, lots: null, actor: null, recorded_at: null },
  missing: { par: [], plan: [], batches: [], trays: ["small_per_tray", "large_per_tray"] }, week: DAYS.map(day => day === "2026-05-19" ? { day, open: false, sizes: {} } : { day, open: true, sizes: { small: need(10, 20), large: need(20, 30, day === TODAY) } }),
  plan: { count_first: [], too_old_now: zero, days: [planDay(TODAY, MIX), planDay("2026-05-14", { ...MIX, for: "2026-05-16", next: "2026-05-15" }), planDay("2026-05-15", null)] }, lot_days: ["2026-05-11", "2026-05-10"],
  counted: [{ name: '16" Invented Pizza', small: 0, large: 1, sold: 80 }], left_out: [{ name: "Invented bread", why: "unknown", sold: 7 }, { name: "Gluten free invention", why: "gluten_free", sold: 3 }],
  sales: { from: "2026-03-04", through: "2026-05-12", latest: "2026-05-12", open_days: 60, not_in: [], review: [], no_size: [], both_ways: [], extra_size: [], quiet: [] }, ...more });
const bare = () => answer({ settings: { revision: 0, values: EMPTY, actor: null, recorded_at: null }, plan: null, missing: { par: ["closed_weekdays", "buffer_percent"], plan: ["closed_weekdays", "buffer_percent", "ahead_percent", "min_rest_hours", "best_until_hours", "toss_hours"], batches: ["small_oz", "large_oz", "batch_oz"], trays: ["small_per_tray", "large_per_tray"] },
  week: DAYS.map(day => ({ day, open: true, sizes: { small: { expected: 10, typed: false, same: same(10) }, large: { expected: 20, typed: false, same: same(20) } } })) });
// What the server sends when Toast can't be read: what was saved, and no number.
const down = more => { const { settings, count, can_save, lot_days } = answer(); return { store_id: "rudds", day: TODAY, today: TODAY, available: false, reason: "link", can_save, settings, count, lot_days, ...more }; };
let p; beforeEach(() => { jest.resetAllMocks(); api.dough.mockResolvedValue(answer()); p = page(); }); afterEach(() => p.close());
const show = (rid = "rudds") => p.show(<DoughPage rid={rid} />);

test("it says what to mix today, for which day, and how the number comes out, all provisional", async () => {
  await show(); expect(p.all("provisional")[0].textContent).toContain("aren't approved yet"); expect(api.dough).toHaveBeenCalledWith("rudds", null);
  const today = p.all("mix-today")[0].textContent;
  expect(p.all("mix-large")[0].textContent).toBe("33 large balls"); expect(p.all("mix-small")[0].textContent).toBe("0 small balls");
  expect(today).toContain("Mostly for Friday, May 15, and enough that Thursday is covered."); expect(today).toContain("About 0.8 batches by weight."); expect(today).toContain("Trays need: small balls on a tray and large balls on a tray.");
  expect(today).toContain("Nobody has counted this morning, so this assumes the usual dough from ordinary weeks is on hand."); expect(today).toContain("Friday needs 23. Nothing on hand will be left for it, and the days before it run 10 short. 23 − 0 + 10 = 33 (this one decides)"); expect(today).toContain("30 − 10 = 20");
  const wed = p.all(`week-${TODAY}`)[0].textContent; expect(wed).toContain("Wed, May 13"); expect(wed).toContain("2030033Friday"); expect(p.all("week-2026-05-19")[0].textContent).toContain("Closed"); expect(p.all("week-2026-05-15")[0].textContent).toContain("Nothing to mix");
  expect(p.text()).toContain("40 on May 9, so held to it"); expect(p.text()).toContain("Invented bread: 7 sold"); expect(p.text()).toContain("Gluten free invention: gluten-free crust, bought in, 3 sold");
});
test("a part of a ball rounds up, and enough on hand means none", () => {
  const [a, b] = sums("large", { mix: 21, decided_by: "ahead", checks: [mixed("ahead", TODAY, 24, "3.3", 0, 21), mixed("next", TODAY, 10, 15, 0, 0)] });
  expect(a.math).toBe("24 − 3.3 = about 20.7, so 21"); expect(b.math).toBe("10 − 15 = -5, so none");
});
test("a store with nothing set shows what sells and names what is missing, never a made-up number", async () => {
  api.dough.mockResolvedValue(bare()); await show();
  expect(p.text()).toContain("Not set yet: closed days, buffer for the next open day, buffer for the day after next, rest before use, at its best until and toss after."); expect(p.all("mix-large")).toHaveLength(0);
  expect(p.text()).toContain("Usually sells, large"); expect(p.text()).not.toContain("Needed, large");
  await p.press("Open the settings"); expect(p.box.textContent.match(/Missing/g)).toHaveLength(11); expect(p.button("Save the settings").disabled).toBe(true); expect(p.field("Toss after").value).toBe("");
});
test("this morning's count is saved for that day, and a lost answer sends the same save again", async () => {
  await show(); expect(p.button("Save the count").disabled).toBe(true);
  for (const [l, v] of [["Small mixed Mon, May 11", "12"], ["Large mixed Mon, May 11", "25"], ["Small mixed Sun, May 10", "0"]]) await p.type(l, v);
  expect(p.button("Save the count").disabled).toBe(true); await p.type("Large mixed Sun, May 10", "5");
  api.saveDoughCount.mockRejectedValueOnce(new Error("Network Error")).mockResolvedValueOnce({ store_id: "rudds", revision: 1, replayed: true });
  await p.press("Save the count"); expect(p.text()).toContain("This wasn't confirmed"); await p.press("Save the count");
  const [first, second] = api.saveDoughCount.mock.calls; expect(second).toEqual(first);
  expect(first).toEqual(["rudds", { expected_revision: 0, day: TODAY, lots: [{ mixed_on: "2026-05-11", small: 12, large: 25 }, { mixed_on: "2026-05-10", small: 0, large: 5 }] }, expect.any(String)]);
  expect(api.dough).toHaveBeenCalledTimes(2);
});
test("a changed setting is provisional again, an emptied one is missing, and special days go with it", async () => {
  await show(); await p.press("Settings for this storeShow. Last saved May 12"); expect(p.field("Large ball approved").checked).toBe(true); expect(p.field("Buffer for the next open day").value).toBe("40");
  await p.type("Large ball", "22.5"); expect(p.field("Large ball approved").checked).toBe(false); await p.type("Small ball", ""); await p.press("Monday"); await p.tick("Closed days approved");
  await p.press("Add a day"); await p.press("Save the settings"); expect(p.text()).toContain("Pick the date for each day that is different."); expect(api.saveDoughSettings).not.toHaveBeenCalled();
  await p.type("Date of day 1", "2026-05-22"); await p.type("Large expected on day 1", "90"); api.saveDoughSettings.mockResolvedValue({ store_id: "rudds", revision: 2, replayed: false }); await p.press("Save the settings");
  expect(api.saveDoughSettings.mock.calls[0][1]).toEqual({ expected_revision: 1, settings: { ...SET, buffer_percent: "40", large_oz: "22.5", small_oz: null, closed_weekdays: [0, 1], approved: ["closed_weekdays"], days: [{ date: "2026-05-22", closed: false, small: null, large: 90, note: "" }] } });
  expect(api.dough).toHaveBeenCalledTimes(2);
});
test("someone else's settings are never written over by changes made to older ones", async () => {
  await show(); await p.press("Settings for this storeShow. Last saved May 12"); await p.type("Toss after", "120");
  api.dough.mockResolvedValue(answer({ settings: { revision: 2, values: { ...SET, toss_hours: 90 }, actor: "usr_other", recorded_at: "2026-05-13T15:00:00Z" } })); await p.press("Refresh");
  expect(p.text()).toContain("saved again since you started"); api.saveDoughSettings.mockRejectedValue({ response: { status: 409, data: { detail: "Someone saved this since you opened it. Refresh and look again." } } });
  await p.press("Save the settings"); expect(api.saveDoughSettings.mock.calls[0][1].expected_revision).toBe(1); expect(p.text()).toContain("Someone saved this since you opened it."); await p.press("Undo my changes"); expect(p.field("Toss after").value).toBe("90");
});
test("a number that isn't plain is named before anything is sent", () => {
  const form = { ...Object.fromEntries(Object.keys(EMPTY).map(k => [k, ""])), closed_weekdays: null, days: [], approved: [] };
  expect(bodyOf({ ...form, toss_hours: "4 days", large_oz: "20.5" }).problem).toBe("Use a plain number for Toss after."); expect(bodyOf({ ...form, small_per_tray: "9.5" }).problem).toContain("Small balls on a tray"); expect(bodyOf({ ...form, toss_hours: "0", buffer_percent: "0" }).problem).toBe("Toss after can't be 0. Leave a box empty when nobody has set it."); expect(bodyOf(form).body).toEqual(EMPTY);
});
test("a server without the tables shows the numbers and saves nothing", async () => {
  api.dough.mockResolvedValue({ ...bare(), can_save: false }); await show(); expect(p.button("Save the count")).toBeUndefined(); expect(p.field("Small mixed Mon, May 11").disabled).toBe(true);
  await p.press("Open the settings"); expect(p.text()).toContain("Settings can be saved once Dough Bot's tables are added"); expect(p.field("Toss after").disabled).toBe(true);
});
test("Bert's says it is on hold, and sales that can't be read say why", async () => {
  api.dough.mockResolvedValue({ store_id: "berts", available: false, reason: "on_hold" }); await show("berts"); expect(p.text()).toContain("on hold while Rudd's and Papa's go first"); expect(p.all("provisional")).toHaveLength(0); await p.close();
  p = page(); api.dough.mockResolvedValue(down({ store_id: "papa" })); await show("papa_leonis"); expect(p.text()).toContain("Couldn't read Toast sales just now.");
});
test("an answer for another store or an unfinished one is an error, and Try again reads it again", async () => {
  api.dough.mockResolvedValueOnce(answer({ store_id: "papa" })); await show(); expect(p.text()).toContain("Couldn't read the dough numbers"); expect(p.all("mix-today")).toHaveLength(0); await p.press("Try again"); expect(p.all("mix-today")).toHaveLength(1);
});
test("a late answer for a day that was left never replaces the day on the screen", async () => {
  await show(); let late; api.dough.mockImplementationOnce(() => new Promise(r => { late = r; })); await p.type("Day to show", "2026-05-11"); expect(api.dough).toHaveBeenLastCalledWith("rudds", "2026-05-11");
  await p.type("Day to show", TODAY); await p.show(<DoughPage rid="rudds" />); late(answer({ day: "2026-05-11" })); await p.show(<DoughPage rid="rudds" />); expect(p.text()).toContain("What to mix today");
});
test("days Toast hasn't sent, dough past its time and a short day are all said out loud", async () => {
  const plan = { count_first: [], too_old_now: { small: 0, large: 6 }, days: [planDay(TODAY, MIX, { short_today: { small: "2.5", large: 0 }, on_hand: { small: 8, large: 30 }, expected: { small: "10.5", large: 20 }, resting: { small: 0, large: 12 } }), planDay("2026-05-14", MIX, { short_today: { small: 0, large: 9 } })] };
  api.dough.mockResolvedValue(answer({ plan, sales: { ...answer().sales, not_in: ["2026-05-12"], no_size: ["2026-05-08"] } })); await show();
  expect(p.text()).toContain("Toast sales aren't all in for Tue, May 12."); expect(p.text()).toContain("More pizzas sold than sizes picked on Fri, May 8"); expect(p.text()).toContain("6 large balls are past the toss time."); expect(p.text()).toContain("Still resting, not ready today: 12 large."); expect(p.text()).toContain("Dough may run short: Thu, May 14, 9 large."); expect(p.text()).toContain("Small: 8 ready and about 10.5 to sell, so today may run 2.5 short.");
});
test("what was typed stays through a refresh that can't reach Toast and while another page is open", async () => {
  const drafts = new Map(), open = () => p.show(<DoughPage rid="rudds" drafts={drafts} />); await open(); await p.press("Settings for this storeShow. Last saved May 12"); await p.type("Toss after", "120"); await p.type("Small mixed Mon, May 11", "12");
  api.dough.mockResolvedValueOnce(down()); await p.press("Refresh");
  expect(p.text()).toContain("Couldn't read Toast sales just now."); expect(p.text()).toContain("The numbers below are for Wednesday, May 13, from the last time it could be read"); expect(p.field("Toss after").value).toBe("120"); expect(p.field("Small mixed Mon, May 11").value).toBe("12");
  await p.show(<div />); await open(); expect(p.field("Toss after").value).toBe("120"); expect(p.field("Small mixed Mon, May 11").value).toBe("12");
  await p.press("Undo my changes"); expect(p.field("Toss after").value).toBe("100"); await p.show(<div />); await open(); expect(p.box.querySelector('[aria-label="Toss after"]')).toBeNull();
});
test("a day with no sales to go by is asked for, and the days after it wait", async () => {
  const waits = { for: null, next: null, only: [], sizes: {}, no_sales: ["2026-05-14"] }, d = answer(); d.plan.days = [planDay(TODAY, waits, { short_today: { small: 0, large: 7 } }), planDay("2026-05-14", waits, { expected: { small: null, large: null }, short_today: { small: null, large: null } })];
  api.dough.mockResolvedValue(d); await show(); expect(p.all("mix-large")).toHaveLength(0); expect(p.all("mix-today")).toHaveLength(0); expect(p.text()).toContain("There are no sales to go by for Thursday, May 14."); expect(p.text()).toContain("so today may run 7 short"); expect(p.all("week-2026-05-14")[0].textContent).toContain("Waits for a number for Thu, May 14");
  await p.press("Open the settings"); expect(p.button("Add a day")).toBeDefined();
});
test("a count someone else saved first is refused, keeps what was typed, and can be undone", async () => {
  const drafts = new Map(); await p.show(<DoughPage rid="rudds" drafts={drafts} />);
  for (const l of ["Small mixed Mon, May 11", "Large mixed Mon, May 11", "Small mixed Sun, May 10", "Large mixed Sun, May 10"]) await p.type(l, "3");
  api.saveDoughCount.mockRejectedValue({ response: { status: 409, data: { detail: "Someone saved this since you opened it. Refresh and look again." } } }); await p.press("Save the count"); expect(p.text()).toContain("Someone saved this since you opened it.");
  api.dough.mockResolvedValue(answer({ count: { revision: 1, lots: [{ mixed_on: "2026-05-11", small: 8, large: 9 }, { mixed_on: "2026-05-10", small: 0, large: 0 }], actor: "usr_other", recorded_at: null } })); await p.press("Refresh");
  expect(p.field("Small mixed Mon, May 11").value).toBe("3"); expect(p.text()).toContain("This count was saved again since you started."); await p.press("Undo what I typed");
  expect(p.field("Small mixed Mon, May 11").value).toBe("8"); expect(p.text()).toContain("Worked out from this morning's count."); expect(drafts.size).toBe(0);
});
test("a save that lands while Toast can't be read still shows as saved", async () => {
  await show(); await p.press("Settings for this storeShow. Last saved May 12"); await p.type("Toss after", "120"); api.saveDoughSettings.mockResolvedValue({ store_id: "rudds", revision: 2, replayed: false });
  api.dough.mockResolvedValue(down({ settings: { revision: 2, values: { ...SET, toss_hours: 120 }, actor: "usr_owner", recorded_at: null } }));
  await p.press("Save the settings"); expect(p.field("Toss after").value).toBe("120"); expect(p.button("Save the settings").disabled).toBe(true); expect(p.text()).toContain("so they leave out anything saved since"); expect(p.text()).not.toContain("Nobody has counted this morning"); expect(p.all("mix-large")).toHaveLength(1);
});
test("a closed store still says what is wrong with the dough it has, and a weekday pressed twice is unset again", async () => {
  const d = answer({ week: answer().week.map((w, i) => i ? w : { day: TODAY, open: false, sizes: {} }) }); d.plan = { count_first: [], too_old_now: { small: 0, large: 4 }, days: [planDay("2026-05-14", MIX, { short_today: { small: 0, large: 7 } })] };
  api.dough.mockResolvedValue(d); await show(); expect(p.text()).toContain("Closed. The next mixing day is Thursday, May 14."); expect(p.text()).toContain("4 large balls are past the toss time."); expect(p.text()).toContain("Dough may run short: Thu, May 14, 7 large.");
  await p.press("Settings for this storeShow. Last saved May 12"); await p.press("Tuesday"); expect(p.box.querySelector('[aria-label="Closed days approved"]')).toBeNull(); await p.press("Open every day"); expect(p.field("Closed days approved").checked).toBe(false);
});
test("with no count, a holiday or big order near today asks for one before anything is mixed", async () => {
  api.dough.mockResolvedValue(answer({ plan: { ...answer().plan, count_first: ["2026-05-15"] } })); await show();
  expect(p.all("mix-today")[0].textContent).toContain("Friday, May 15 has its own number or is closed. Dough already mixed with that in mind isn't in these numbers, so count the dough before you mix.");
});
test("a page first opened while Toast can't be read still takes a count and settings, and shows no dough numbers", async () => {
  api.dough.mockResolvedValue(down()); await show(); expect(p.text()).toContain("Couldn't read Toast sales just now."); expect(p.text()).toContain("You can still count the dough and change the settings.");
  expect(p.all("mix-today")).toHaveLength(0); expect(p.all("week-ahead")).toHaveLength(0); expect(p.text()).not.toContain("What to mix"); expect(p.text()).not.toContain("What was counted");
  for (const l of ["Small mixed Mon, May 11", "Large mixed Mon, May 11", "Small mixed Sun, May 10", "Large mixed Sun, May 10"]) await p.type(l, "3");
  api.saveDoughCount.mockResolvedValue({ store_id: "rudds", revision: 1, replayed: false }); await p.press("Save the count"); expect(api.saveDoughCount.mock.calls[0][1]).toMatchObject({ expected_revision: 0, day: TODAY });
  await p.press("Settings for this storeShow. Last saved May 12"); await p.type("Toss after", "90"); api.saveDoughSettings.mockResolvedValue({ store_id: "rudds", revision: 2, replayed: false });
  api.dough.mockResolvedValue(answer()); await p.press("Save the settings"); expect(api.saveDoughSettings.mock.calls[0][1].settings.toss_hours).toBe(90); expect(p.all("mix-large")).toHaveLength(1);
});
test("quiet days left out of the averages and pizzas that may be counted twice are named", async () => {
  api.dough.mockResolvedValue(answer({ sales: { ...answer().sales, quiet: ["2026-04-30"], both_ways: [{ day: "2026-05-08", pizzas: 2 }], extra_size: [{ day: "2026-05-09", pizzas: 3 }] }, week: answer().week.map((w, i) => ({ ...w, uncertain: i === 3 })) })); await show();
  expect(p.text()).toContain("Few or no orders came in on Thu, Apr 30, so those days are left out of the averages."); expect(p.text()).toContain("with a size picked on Fri, May 8 (2). If any of those were one pizza, it's counted twice or another's size is wrong");
  expect(p.text()).toContain("More sizes picked than pizzas known to need one on Sat, May 9 (3 more), so those days may be too high and are uncertain."); expect(p.all("week-2026-05-16")[0].textContent).toContain("Uncertain"); expect(p.all("week-2026-05-15")[0].textContent).not.toContain("Uncertain");
  expect(p.all("mix-math")[0].textContent).toContain("Friday is sized here with the 10% buffer, because dough can still be added the day before. Thursday gets the full 40%.");
});
