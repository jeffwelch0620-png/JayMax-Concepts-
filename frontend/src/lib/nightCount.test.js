import { amount, amountText, answerTo, answered, baseTotal, buildCount, keptAnswers, lineState, overPar, overPossible, question, questions, saveTimes, savedTonight, startContainer, toBody, totalText, unitKeys } from "./nightCount";

// Invented counts on staging item names and containers.
const product = (id, name, base_unit = "lb") => ({ id: `v-${id}`, product_id: id, name, base_unit });
const unit = (id, source_unit, size) => ({ id: `u-${id}-${source_unit}`, product_version_id: `v-${id}`, source_unit, base_units_per_source_unit: size });
const setup = {
  products: [product("gp", "Chopped green pepper"), product("rib", "Ribeye 14 oz", "each"), product("soup", "Invented soup", "qt"), product("cuc", "Sliced cucumbers")],
  profiles: [unit("gp", "bucket", "17.5"), unit("gp", "third pan", "2.5"), unit("gp", "lb", "1"), unit("rib", "each", "1"), unit("soup", "quart", "1"), unit("cuc", "quarter pan", "2")],
  tracks: { gp: "bulk", rib: "bulk", soup: "bulk", cuc: "salad" },
  zoneLayout: { header: { id: "layout-1" }, zones: [
    { zone_code: "backup", name: "Backup", walk_position: 1, product_ids: ["gp"] }, { zone_code: "line", name: "Line", walk_position: 2, product_ids: ["gp", "rib"] },
    { zone_code: "walk-in", name: "Walk-in", walk_position: 3, product_ids: ["cuc"] }, { zone_code: "station", name: "Salad station", walk_position: 4, product_ids: ["cuc"] }] },
};
const none = { values: {}, fracs: {}, units: {}, cant: {} };
const bulk = buildCount({ code: "BRT", flows: ["bulk"], setup }), pepper = bulk.lines.find(l => l.id === "gp");

test("overPossible and overPar: more than 5% over the most there could be, or over double par", () => {
  expect([[52, "30.5"], [32.1, "30.5"], [32, "30.5"], [0, "30.5"], [1, "0"], [0, "0"]].map(([v, most]) => overPossible(v, { most }))).toEqual([true, true, false, false, true, false]);
  expect(overPossible(500, undefined)).toBe(false);
  expect([[56, 10.5], [17.5, 10.5], [5, 0], [5, NaN]].map(([v, par]) => overPar(v, par))).toEqual([true, false, false, false]);
});

test("the count walks the cooler, then the line: an item is met at each and adds up, and one with no place is still listed", () => {
  expect(bulk.areas).toEqual(["Walk-in cooler", "Line", "No place set"]);
  expect(bulk.rows.map(r => [r.area, r.line.id, r.line.group])).toEqual([["Walk-in cooler", "gp", "Vegetables"], ["Line", "gp", "Vegetables"], ["Line", "rib", "Steaks and chops"], ["No place set", "soup", "Other items"]]);
  expect(pepper.boxes.map(b => [b.label, b.start])).toEqual([["Walk-in cooler", "u-gp-bucket"], ["On the line", "u-gp-third pan"]]);
  expect(bulk.lines.find(l => l.id === "rib").boxes[0].label).toBe("Walk-in and line");   // one total until it's placed in both
  expect(totalText(pepper, { ...none, values: { "gp|backup": "2", "gp|line": "3" } })).toBe("42.5 lb");
  expect(totalText({ ...pepper, baseUnit: "fl_oz" }, { ...none, values: { "gp|backup": "2", "gp|line": "3" } })).toBe("1.33 qt");
  expect(bulk.lines.map(l => l.id)).toEqual(["gp", "rib", "soup"]);
  expect(bulk.rows.find(r => r.line.id === "soup")).toMatchObject({ area: "No place set", boxes: [] });
});

test("two prep lists share one walk, and a renamed cooler or a dry stock shelf still starts in the backup's container", () => {
  const both = buildCount({ code: "BRT", flows: ["bulk", "daily"], setup: { ...setup, tracks: { ...setup.tracks, cuc: "daily" } } });
  expect([both.flows, both.areas]).toEqual([["bulk", "daily"], ["Walk-in cooler", "Line", "Salad station", "No place set"]]);
  expect(both.rows.filter(r => r.area === "Walk-in cooler").map(r => [r.line.id, r.line.flow, r.line.group])).toEqual([["gp", "bulk", "Vegetables"], ["cuc", "daily", "Daily prep"]]);
  const zones = [{ zone_code: "walk-in-cooler", name: "Walk-in Cooler", product_ids: ["gp", "rib"] }, { zone_code: "line", name: "Line", product_ids: ["rib"] }, { zone_code: "dry-stock", name: "Dry stock", product_ids: ["gp"] }];
  const named = buildCount({ code: "BRT", flows: ["bulk"], setup: { ...setup, zoneLayout: { header: { id: "l" }, zones } } });
  expect(named.lines.find(l => l.id === "gp").boxes.map(b => [b.label, b.start])).toEqual([["Walk-in cooler", "u-gp-bucket"], ["Dry stock", "u-gp-bucket"]]);
  expect(named.lines.find(l => l.id === "rib").boxes.map(b => b.label)).toEqual(["Walk-in cooler", "On the line"]);   // two counts now, so neither says it's both
});

test("the cooler is known however it's typed, and an area nobody described starts in no container", () => {
  const at = names => buildCount({ code: "BRT", flows: ["bulk"], setup: { ...setup, zoneLayout: { header: { id: "l" }, zones: names.map((name, i) => ({ zone_code: `z${i}`, name, product_ids: ["gp"] })) } } }), boxes = names => at(names).lines.find(l => l.id === "gp").boxes.map(b => [b.area, b.label, b.start]);
  window.localStorage.clear();
  expect(boxes(["Walk In Cooler", "LINE", "Walk In Freezer"])).toEqual([["Walk-in cooler", "Walk-in cooler", "u-gp-bucket"], ["LINE", "On the line", "u-gp-third pan"], ["Walk In Freezer", "Walk In Freezer", "u-gp-bucket"]]);
  expect(boxes(["Below bar", "Backup", "Line"]).slice(0, 2)).toEqual([["Below bar", "Below bar", ""], ["Walk-in cooler", "Walk-in cooler", "u-gp-bucket"]]);
  window.localStorage.setItem("jm.zoneUnit.gp.z0", "u-gp-lb"); expect(boxes(["Below bar", "Backup", "Line"])[0][2]).toBe("u-gp-lb"); expect(boxes(["Backup", "Line"])[0][2]).toBe("u-gp-bucket"); window.localStorage.clear();
  expect(boxes(["Backup", "Walk-in", "Line"]).slice(0, 2)).toEqual([["Walk-in cooler", "Backup", "u-gp-bucket"], ["Walk-in cooler", "Walk-in", "u-gp-bucket"]]);   // one stop, two boxes, told apart
});

test("items off the paper are listed list by list, each under its own heading once", () => {
  const all = (code, more) => buildCount({ code, flows: ["bulk", "daily"], setup: { ...setup, products: [setup.products[3], ...setup.products.slice(0, 3), product("dip", "Invented dip")], tracks: { ...setup.tracks, cuc: "daily", dip: "daily" }, zoneLayout: { header: { id: "l" }, zones: [{ zone_code: "w", name: "Walk-in", product_ids: ["cuc", "gp", "soup", "dip"] }, ...more] } } }).rows.filter(r => r.area === "Walk-in cooler").map(r => [r.line.id, r.line.group]);
  expect(all("BRT", [{ zone_code: "l", name: "Line", product_ids: ["gp"] }, { zone_code: "b", name: "Backup", product_ids: ["gp"] }])).toEqual([["gp", "Vegetables"], ["soup", "Other items"], ["cuc", "Daily prep"], ["dip", "Daily prep"]]);
  expect(all(undefined, [])).toEqual([["gp", "Bulk prep"], ["soup", "Bulk prep"], ["cuc", "Daily prep"], ["dip", "Daily prep"]]);
});

test("a walk-in with no Backup beside it keeps the paper's setup, and other items follow the area's own order", () => {
  const count = buildCount({ code: "BRT", flows: ["bulk", "daily"], setup: { ...setup, products: [...setup.products, product("dip", "Invented dip")], tracks: { ...setup.tracks, cuc: "daily", dip: "daily" }, zoneLayout: { header: { id: "l" }, zones: [{ zone_code: "w", name: "Walk In", product_ids: ["dip", "soup", "cuc", "gp"] }, { zone_code: "l", name: "Line", product_ids: ["gp"] }] } } });
  expect(count.rows.filter(r => r.area === "Walk-in cooler").map(r => r.line.id)).toEqual(["gp", "soup", "dip", "cuc"]); expect(count.lines[0].boxes.map(b => b.start)).toEqual(["u-gp-bucket", "u-gp-third pan"]);
});

test("lists saved by one tap are a second apart, never after the tap, and never on two dates", () => {
  const at = tap => saveTimes(2, "America/New_York", new Date(tap)).map(d => d.toISOString());
  expect(at("2026-12-22T03:30:10.400Z")).toEqual(["2026-12-22T03:30:09.400Z", "2026-12-22T03:30:10.400Z"]);
  expect(at("2026-12-22T05:00:00.200Z")).toEqual(["2026-12-22T04:59:57.200Z", "2026-12-22T04:59:58.200Z"]);   // midnight in the store
  expect(saveTimes(1, "America/New_York", new Date("2026-12-22T05:00:00Z"))[0].toISOString()).toBe("2026-12-22T05:00:00.000Z");
});

test("a store with no lists yet counts everything as one", () => {
  const all = buildCount({ code: "BRT", setup: { ...setup, tracks: null } }); expect([all.flows, all.lines.length]).toEqual([[null], 4]);
  expect(toBody({ count: all, entries: none, timezone: "America/New_York", now: new Date(), by: "x" }).track).toBeUndefined();
});

test("an item is open until every place it's kept has a number", () => {
  const salad = buildCount({ code: "BRT", flows: ["salad"], setup });
  expect(salad.rows.map(r => [r.area, r.line.id, r.boxes.length])).toEqual([["Walk-in cooler", "cuc", 1], ["Salad station", "cuc", 1]]);
  expect(lineState(salad.lines[0], { ...none, values: { "cuc|walk-in": "1" }, units: { "cuc|walk-in": "u-cuc-quarter pan" } })).toBe("open");
});

test("a full bucket count of 2 plus the half key is 2.5, exactly", () => {
  const e = { ...none, values: { "gp|backup": "2", "gp|line": "0", x: "3." }, fracs: { "gp|backup": "0.5", "gp|line": "0.25" } };
  expect([amount(e, "gp|backup"), amount(e, "gp|line"), amount(e, "x"), amount(e, "empty")]).toEqual(["2.5", "0.25", "3", null]);
  expect([amountText(e, "gp|backup"), amountText(e, "gp|line")]).toEqual(["2½", "¼"]);
  expect(["bucket", "third pan", "lb", "qt", "each", "portion", "2-lb bag"].map(unitKeys)).toEqual(["fraction", "fraction", "decimal", "decimal", "whole", "whole", "whole"]);
});

test("a second look adds the boxes up in one unit, asks once, and asks again when the number changes", () => {
  const known = { ...setup, possible: { gp: { most: "20", last: "15", last_night: "2026-12-20", added: "5" } }, pars: { gp: "10" } };
  const e = { ...none, values: { "gp|backup": "3", "gp|line": "1" } };
  expect(baseTotal(pepper, e)).toBe(55);
  const q = question(pepper, e, known);
  expect(q).toMatchObject({ kind: "possible", total: 55, compare: 20, last: 15, added: 5, night: "2026-12-20" });
  expect(question(pepper, e, known, { [q.id]: true })).toBeNull();
  expect(question(pepper, { ...e, values: { "gp|backup": "4", "gp|line": "1" } }, known, { [q.id]: true })).toMatchObject({ total: 72.5 });
  expect(question(pepper, e, { ...setup, pars: { gp: "10" } })).toMatchObject({ kind: "par", compare: 10 });
  expect(question(pepper, e, setup)).toBeNull();
  expect(question(pepper, { ...e, values: { "gp|backup": "3" } }, known)).toBeNull();   // not finished yet
});

test("what a closer was asked and answered is sent once it is answered, to a server that keeps it", () => {
  const known = { ...setup, keepsAnswers: true, possible: { gp: { most: "20", last: "20", last_night: "2026-12-20", added: "0" } }, pars: {} };
  const e = { ...none, values: { "gp|backup": "3", "gp|line": "1" }, units: { "gp|line": "u-gp-bucket" }, cant: { rib: "not_found", soup: "not_found" } };
  const [bucket, amountAsked] = questions(pepper, e, known), ok = { [bucket.id]: answerTo(bucket), [amountAsked.id]: answerTo(amountAsked) };
  const send = extras => toBody({ count: bulk, flow: "bulk", entries: e, timezone: "America/New_York", now: new Date(), by: "x", extras }).answers;
  expect(send({ setup: known, ok })).toEqual([{ product_version_id: "v-gp", asked: "unit", answer: "right", zone_code: "line", source_unit: "bucket" }, { product_version_id: "v-gp", asked: "possible", answer: "right", compared_with: "20" }]);
  expect(send({ setup: known, ok: { ...ok, [amountAsked.id]: answerTo(amountAsked, "delivery_missing") } })[1].answer).toBe("delivery_missing");
  expect(send({ setup: known, ok: { [bucket.id]: answerTo(bucket) } })).toHaveLength(1);
  // What's possible or par can change before the save (a delivery entered, a reload). What goes is what the closer saw, and a question they didn't see is asked.
  const later = { ...known, possible: { gp: { most: "500", last: "20", last_night: "2026-12-20", added: "480" } }, pars: { gp: "10" } }, said = { ...ok, [amountAsked.id]: answerTo(amountAsked, "delivery_missing") };
  expect(question(pepper, e, later, said)).toMatchObject({ kind: "par", compare: 10 });
  const both = { ...said, [question(pepper, e, later, said).id]: answerTo(question(pepper, e, later, said)) };
  expect(send({ setup: later, ok: both }).map(a => [a.asked, a.answer, a.compared_with])).toEqual([["unit", "right", undefined], ["possible", "delivery_missing", "20"], ["par", "right", "10"]]);
  // Only answers with what was asked come back from the tablet's draft.
  expect(keptAnswers({ ...ok, "gp|amount|72.5": true, "gp|possible|9": "right", "gp|par|8": { asked: "other" } })).toEqual(ok); expect(keptAnswers(undefined)).toEqual({});
  expect([send({ setup: known }), send({ setup: { ...known, keepsAnswers: undefined }, ok }), send({})]).toEqual([undefined, undefined, undefined]);
  // Changing the number leaves the old answer behind.
  expect(toBody({ count: bulk, flow: "bulk", entries: { ...e, values: { "gp|backup": "1", "gp|line": "0" } }, timezone: "America/New_York", now: new Date(), by: "x", extras: { setup: known, ok } }).answers).toBeUndefined();
});

test("full buckets on the line are asked about; pans, and buckets in the back, are not", () => {
  const e = { ...none, values: { "gp|backup": "1", "gp|line": "1" }, units: { "gp|line": "u-gp-bucket" } };
  const q = question(pepper, e, setup);
  expect(q).toMatchObject({ kind: "unit", unit: "bucket" });
  expect(question(pepper, e, setup, { [q.id]: true })).toBeNull();
  expect(question(pepper, { ...e, units: {} }, setup)).toBeNull();
  expect(question(pepper, { ...e, values: { "gp|backup": "1", "gp|line": "0" } }, setup)).toBeNull();
});

test("what is sent: counted lines, reasons for the rest, and no number for them", () => {
  const e = { values: { "gp|backup": "2", "gp|line": "1", "rib|line": "24" }, fracs: { "gp|backup": "0.5" }, units: {}, cant: { rib: "not_found", soup: "not_carried" } };
  const body = toBody({ count: bulk, flow: "bulk", entries: e, timezone: "America/New_York", now: new Date("2026-12-22T03:30:00Z"), by: "Invented closer",
    extras: { oldest: { gp: "12/19" }, low: { gp: true }, thrown: " ranch, 1 pan ", notes: "" } });
  expect(body).toEqual({ performed_at: "2026-12-21T22:30:00-05:00", business_date: "2026-12-21", timezone_name: "America/New_York", calendar_date_confirmed: true, complete_scope_confirmed: true,
    note: "Nightly count by Invented closer · Thrown out: ranch, 1 pan", zone_layout_id: "layout-1", track: "bulk",
    lines: [{ product_version_id: "v-gp", profile_id: "u-gp-lb", evidence: "Nightly count: Invented closer (oldest made 12/19; low before the next delivery)",
      zones: [{ zone_code: "backup", quantity: "2.5", profile_id: "u-gp-bucket" }, { zone_code: "line", quantity: "1", profile_id: "u-gp-third pan" }] }],
    not_counted: [{ product_version_id: "v-rib", reason: "not_found" }, { product_version_id: "v-soup", reason: "not_carried" }] });
  expect(toBody({ count: bulk, flow: "bulk", entries: { ...e, cant: { soup: "not_carried" } }, timezone: "America/New_York", now: new Date(), by: "x" }).lines).toHaveLength(2);
});

test("a part is already saved only when its last count was taken this evening", () => {
  const at = taken => ({ ...setup, lastCounts: { gp: { business_date: "any", performed_at: taken, base_quantity: "1" } } });
  const evening = new Date("2026-12-22T02:30:00Z"), afterMidnight = new Date("2026-12-22T05:20:00Z"), nextEvening = new Date("2026-12-23T02:30:00Z");
  const saved = (taken, now) => savedTonight(at(taken), bulk.lines, "America/New_York", now);
  expect([evening, afterMidnight, nextEvening].map(now => saved("2026-12-22 01:59:00.123456+00:00", now))).toEqual([true, true, false]);   // 8:59 PM
  // Saved at 12:30 AM: still that night until morning, never the next evening's count, though it has that date.
  expect([new Date("2026-12-22T06:00:00Z"), nextEvening].map(now => saved("2026-12-22 05:30:00+00:00", now))).toEqual([true, false]);
  // A manager's count at 10 AM is not the closer's.
  expect(saved("2026-12-21 15:00:00+00:00", evening)).toBe(false);
  expect(savedTonight(setup, bulk.lines, "America/New_York", evening)).toBe(false);
});

test("an item off the paper sheet starts in the container this tablet last used, when it still exists", () => {
  const more = { ...setup, profiles: [...setup.profiles, unit("cuc", "lb", "1")] }, starts = () => buildCount({ code: "BRT", flows: ["salad"], setup: more }).lines[0].boxes.map(b => b.start);
  window.localStorage.clear(); expect(starts()).toEqual(["", ""]);   // never picked: the closer picks
  window.localStorage.setItem("jm.zoneUnit.cuc.walk-in", "u-cuc-quarter pan"); window.localStorage.setItem("jm.zoneUnit.cuc.station", "gone"); window.localStorage.setItem("jm.zoneUnit.gp.backup", "u-gp-lb");
  expect(starts()).toEqual(["u-cuc-quarter pan", ""]);
  expect(buildCount({ code: "BRT", flows: ["bulk"], setup: more }).lines[0].boxes[0].start).toBe("u-gp-bucket");   // the paper sheet decides
  window.localStorage.clear();
});

test("line and backup have their own container, and an unknown one is never filled in", () => {
  // Bert's Dec 21: ranch had only a bucket set up, so its line pans were saved as buckets.
  const items = [product("ranch", "Ranch (Bert's)", "fl_oz"), product("onion", "Chopped white onion")];
  const ranch = { products: items, tracks: { ranch: "bulk", onion: "bulk" }, profiles: [unit("ranch", "bucket", "512"), unit("onion", "bucket", "20"), unit("onion", "lb", "1"), unit("onion", "third pan", "2.5")],
    zoneLayout: { header: { id: "l" }, zones: [{ zone_code: "backup", name: "Backup", product_ids: ["ranch", "onion"] }, { zone_code: "line", name: "Line", product_ids: ["ranch", "onion"] }] } };
  const lines = buildCount({ code: "BRT", flow: "bulk", setup: ranch }).lines, starts = id => lines.find(l => l.id === id).boxes.map(b => b.start);
  expect(starts("ranch")).toEqual(["u-ranch-bucket", ""]); expect(starts("onion")).toEqual(["u-onion-bucket", "u-onion-third pan"]);
  const line = lines.find(l => l.id === "ranch"), typed = { ...none, values: { "ranch|backup": "1", "ranch|line": "3" } };
  expect([answered(line, typed, line.boxes[1]), lineState(line, typed)]).toEqual([false, "open"]);   // a number with no container isn't counted
  expect([startContainer([unit("x", "each", "1")]), startContainer([unit("x", "bucket", "20")]), startContainer([unit("x", "lb", "1"), unit("x", "bucket", "20")])]).toEqual(["u-x-each", "", ""]);
});

test("pork counted in a bucket and half pans is sent in pounds, not in bags it doesn't fill evenly", () => {
  const pork = { products: [product("pork", "Pulled pork")], tracks: { pork: "bulk" }, profiles: [unit("pork", "bag", "0.375"), unit("pork", "lb", "1"), unit("pork", "half pan", "10"), unit("pork", "bucket", "20")],
    zoneLayout: { header: { id: "layout-1" }, zones: [{ zone_code: "backup", name: "Backup", product_ids: ["pork"] }, { zone_code: "line", name: "Line", product_ids: ["pork"] }] } };
  const count = buildCount({ code: "BRT", flows: ["bulk"], setup: pork }), entries = { ...none, values: { "pork|backup": "0", "pork|line": "2" }, units: { "pork|backup": "u-pork-bucket", "pork|line": "u-pork-half pan" } };
  const [line] = toBody({ count, flow: "bulk", entries, timezone: "America/New_York", now: new Date("2026-01-15T03:00:00Z"), by: "Invented closer" }).lines;
  expect(line).toMatchObject({ profile_id: "u-pork-lb", zones: [{ zone_code: "backup", quantity: "0", profile_id: "u-pork-bucket" }, { zone_code: "line", quantity: "2", profile_id: "u-pork-half pan" }] });
});
