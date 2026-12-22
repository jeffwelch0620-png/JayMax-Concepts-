import { needsAction, prepDone, receiveUnit, receivedBase, shortLines } from "./needsAction";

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
