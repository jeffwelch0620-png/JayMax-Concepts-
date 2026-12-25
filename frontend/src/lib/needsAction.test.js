import { needsAction, partFailed, prepDone, receiveUnit, receivedBase, shortLines } from "./needsAction";

// Invented reads in the shapes of backend/night_count_status.py, bulk_supply.py and prep_progress.py.
const flow = (track, more = {}) => ({ track, status: "submitted", items_in_scope: 3, count: { counted_by: "Invented closer", not_counted: [] }, ...more });
const night = { flows: [flow("bulk", { count: { not_counted: [{ name: "Tartar sauce", reason: "not_found" }] } }), flow("daily"), flow("salad", { status: "missing", count: null })] };
const supply = { store_id: "berts", requests: [{ id: "r-1", store_id: "berts", status: "sent", run_date: "2026-12-22", lines: [{ sent_base_quantity: "640" }, { sent_base_quantity: "0" }] }] };
const daily = { dated: { items: [{ name: "Romaine", state: "finished_short", exceptions: [{ code: "finished_short" }], comments: [{ source: "Shortage reported (out of an ingredient)", text: "case was bad" }] }, { name: "Coleslaw", state: "open", exceptions: [] }] } };

test("Bulk to check in comes first, then missing items, a part nobody counted, and short prep", () => {
  const found = needsAction({ night, supply, progress: { daily } });
  expect(found.map(a => a.kind)).toEqual(["receive", "not_counted", "flow_missing", "short"]);
  expect(found.map(a => a.title)).toEqual(["Bulk is on its way", "Tartar sauce wasn't counted", "Salad Bar wasn't counted last night", "Romaine came up short"]);
  expect(found[0].detail).toContain("1 item for 2026-12-22"); expect(found[1].detail).toContain("Tartar sauce couldn't be found"); expect(found[3].detail).toBe("Romaine: case was bad");
});

test("an accepted delivery, a flow with nothing planned and a store's outgoing request need nothing", () => {
  const done = { store_id: "berts", requests: [{ ...supply.requests[0], status: "accepted" }, { ...supply.requests[0], id: "r-2", store_id: "rudds" }] };
  expect(needsAction({ night: { flows: [flow("bulk"), flow("salad", { status: "missing", count: null, items_in_scope: 0 })] }, supply: done, progress: {} })).toEqual([]);
  expect(needsAction({})).toEqual([]);
});

test("prep done counts the lines with an end, for Bulk from the store's own part of the run", () => {
  expect(prepDone(daily)).toEqual({ done: 1, total: 2, left: ["Coleslaw"] });
  expect(prepDone({ dated: { items: [] }, bulk_run: { run_day: true, copy: { lines: [{ name: "A", state: "sent" }, { name: "B", state: "requested" }] } } })).toEqual({ done: 1, total: 2, left: ["B"] });
  expect(prepDone({ dated: { items: [] }, bulk_run: { run_day: false } })).toBeNull();
  expect(shortLines({ bulk_run: { run_day: true, own: { lines: [{ name: "Mac", exceptions: [{ code: "made_short" }], comments: [] }] } } })).toEqual([{ name: "Mac", short: null, comment: "" }]);
});

test("received can't go above sent, is exact in the base unit, and falls back to it when containers aren't tidy", () => {
  const sauce = { name: "Sauce", base_unit: "fl_oz", source_unit: "bucket", factor: "640.000000000000", sent_base_quantity: "960.000000000000" };
  expect(receiveUnit(sauce)).toMatchObject({ unit: "bucket", sent: "1.5", step: 0.5 });
  expect([receivedBase(sauce, "1.5"), receivedBase(sauce, "1"), receivedBase(sauce, "0")]).toEqual(["960.000000000000", "640", "0"]);
  expect(() => receivedBase(sauce, "2")).toThrow("more than was sent");
  expect(receiveUnit({ ...sauce, sent_base_quantity: "100" })).toMatchObject({ unit: "fl_oz", sent: "100", step: 1 });
});

test("Bulk nobody sent for, prep with no list, held lists, reports and problems all need the manager", () => {
  const ex = code => ({ code, text: `Invented ${code}` }), counted = { flows: [flow("bulk"), flow("daily")] };
  const bulk = { dated: { items: [], exceptions: [ex("no_plan")] }, bulk_run: { run_day: true, copy: { store_id: "berts", maker_store_id: "rudds", message: null, exceptions: [ex("not_requested")], lines: [] } } };
  const progress = { bulk, daily: { dated: { items: [], exceptions: [ex("no_plan")] } },
    salad: { dated: { exceptions: [ex("not_released")], items: [{ name: "Cucumbers", exceptions: [ex("waiting_acceptance")] }, { name: "Radish", exceptions: [ex("plan_issue")] }] } } };
  expect(needsAction({ night: counted, progress }).map(a => [a.kind, a.title])).toEqual([["not_requested", "Your Bulk count hasn't been sent to Rudd's"], ["no_list", "No prep list yet for Daily"],
    ["not_released", "The Salad Bar list isn't released"], ["accept", "Cook reports to accept for Salad Bar"], ["check", "Radish needs a look"]]);
});

test("a missing Bulk count is said once, and blocked amounts are said when the count is there", () => {
  const own = { message: "No Bulk count from the night before this run.", lines: [{ name: "Mac sauce", exceptions: [{ code: "review_required", text: "Not counted" }] }] };
  const progress = { bulk: { dated: { items: [] }, bulk_run: { run_day: true, own, made_for: [] } } };
  expect(needsAction({ night: { flows: [flow("bulk", { status: "missing", count: null })] }, progress }).map(a => a.kind)).toEqual(["flow_missing"]);
  expect(needsAction({ night: { flows: [flow("bulk")] }, progress }).map(a => a.kind)).toEqual(["blocked"]);
  expect(partFailed({ dated: { available: false, message: "Not set up here" } })).toBe("Not set up here"); expect(partFailed(progress.bulk)).toBeNull();
});

test("the Bulk kitchen isn't done until the other store's part is made, and says who hasn't sent a count", () => {
  const made_for = [{ store_id: "berts", message: null, exceptions: [], lines: [{ name: "Ranch", state: "requested", requested: { base_quantity: "640" } }, { name: "Tartar", state: "requested", requested: { base_quantity: "0" } }] }];
  const run = { run_day: true, own: { lines: [{ name: "Mac sauce", state: "made", exceptions: [] }] }, made_for };
  expect(prepDone({ dated: { items: [] }, bulk_run: run })).toEqual({ done: 2, total: 3, left: ["Ranch for Bert's"] });
  const waiting = { ...run, made_for: [{ store_id: "berts", message: null, exceptions: [{ code: "not_requested" }], lines: [] }] };
  expect(needsAction({ progress: { bulk: { dated: { items: [] }, bulk_run: waiting } } }).map(a => a.title)).toEqual(["Bert's hasn't sent its Bulk count"]);
});

test("a part with nothing planned needs no list, a held Bulk list is said, and so is a problem on the other store's item", () => {
  const ex = (code, text = "") => ({ code, text }), none = { dated: { items: [], exceptions: [ex("no_plan")] } };
  expect(needsAction({ night: { flows: [flow("salad", { status: "missing", count: null, items_in_scope: 0 })] }, progress: { salad: none } })).toEqual([]);
  expect(needsAction({ night: { flows: [flow("bulk"), flow("daily")] }, progress: { salad: none } })).toEqual([]);   // not on the count yet, so no list to wait for
  const made_for = [{ store_id: "berts", exceptions: [], lines: [{ name: "Ranch", exceptions: [ex("review_required", "Review the recipe")] }] }];
  const bulk = { dated: { items: [], exceptions: [ex("not_released")] }, bulk_run: { run_day: true, own: { message: null, lines: [] }, made_for } };
  expect(needsAction({ progress: { bulk } }).map(a => [a.kind, a.title, a.action.sub])).toEqual([["not_released", "The Bulk list isn't released", "list"], ["check", "Ranch for Bert's needs a look", "sheet"]]);
});

test("a set-days Bulk item on the dated list still counts beside the run, once", () => {
  const run = { run_day: true, own: { lines: [{ product_id: "mac", name: "Mac sauce", state: "made" }] } };
  const dated = { items: [{ product_id: "mac", name: "Mac sauce", state: "open" }, { product_id: "mar", name: "Marinara", state: "open" }] };
  expect(prepDone({ dated, bulk_run: run })).toEqual({ done: 1, total: 2, left: ["Marinara"] });
});

test("odd numbers on last night's count are one line a part, even when the closer said they're right, and go when it is corrected", () => {
  const odd = (name, more = {}) => ({ product_id: name, name, asked: "possible", counted: "1664", compared_with: "976", base_unit: "fl_oz", answer: "right", ...more });
  const count = checks => ({ flows: [flow("bulk", { count: { event_id: "c-1", not_counted: [], checks } }), flow("daily")] });
  const [one] = needsAction({ night: count([odd("Invented sauce"), odd("Invented sauce", { asked: "par", compared_with: "464" })]) });
  expect([one.kind, one.title, one.action]).toEqual(["odd_number", "Check last night's number for Invented sauce", { type: "prep", track: "bulk", sub: "count" }]);
  expect(one.detail).toContain("52 qt counted, and there could be 30.5 qt at most. Marked as right."); expect(one.detail).toContain("An owner can correct the count in More setup."); expect(one.detail).not.toContain("request");
  // The request that went out keeps the number it was worked out from, also after something else on the count changed.
  const sent = (more = {}, quantity = "1664") => ({ store_id: "berts", requests: [{ id: "r", store_id: "berts", maker_store_id: "rudds", kind: "scheduled", status: "requested", run_date: "2026-12-22", count_event_id: "c-1", lines: [{ product_id: "Invented sauce", counted_base_quantity: quantity }], ...more }] });
  const said = (...a) => needsAction({ night: { night: "2026-12-21", ...count([odd("Invented sauce")]) }, supply: sent(...a) });
  const went = "Your Bulk request already went to Rudd's with this number. If it's wrong, cancel that request and send it again after the count is corrected.";
  expect(said()).toHaveLength(1); expect(said()[0].detail).toContain(went);
  expect(said({ count_event_id: "c-0" }).map(a => [a.kind, a.detail.includes(went)])).toEqual([["odd_number", true], ["request_old", false]]);
  // Not about an item the request doesn't have, another number, another run, or a request that is over.
  for (const a of [[{ lines: [] }], [{}, "1000"], [{ run_date: "2026-12-29" }], [{ status: "cancelled" }], [{ store_id: "rudds" }]]) expect(said(...a).map(x => x.detail).join()).not.toContain("request");
  // Once the count is corrected the kitchen still has the old amounts.
  const [old, ...none] = needsAction({ night: { night: "2026-12-21", ...count([]) }, supply: sent({ count_event_id: "c-0" }) });
  expect([old.title, old.action, none]).toEqual(["The Bulk count changed after your request was sent", { type: "prep", track: "bulk" }, []]); expect(old.detail).toContain("Rudd's still has the amounts from before.");
  const two = needsAction({ night: count([odd("Invented sauce"), odd("Second sauce", { answer: null })]) });
  expect(two.map(a => a.title)).toEqual(["Check last night's numbers for 2 Bulk items"]); expect(two[0].detail).toContain("Second sauce: 52 qt counted, and there could be 30.5 qt at most. Nobody was asked.");
  expect(needsAction({ night: count([]) })).toEqual([]);
  // One count of the whole store is on every part, and is said once.
  const all = { event_id: "c-2", whole_store: true, not_counted: [], checks: [odd("Invented sauce"), odd("Second sauce")] };
  expect(needsAction({ night: { flows: [flow("bulk", { count: all }), flow("daily", { count: all })] } }).map(a => a.title)).toEqual(["Check last night's numbers for 2 items"]);
});
