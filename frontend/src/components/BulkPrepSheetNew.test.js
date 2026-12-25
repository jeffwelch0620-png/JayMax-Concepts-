import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { BulkPrepSheetNew, mathText, planOf, recordedMade } from "./BulkPrepSheetNew";
import * as api from "../lib/api";

// The new Bulk prep sheet against the same reads and saves as the old one. Invented run, items and names.
jest.mock("../lib/api", () => ({ __esModule: true, bulkPrepSheet: jest.fn(), prepProgress: jest.fn(), previewBulkSheetSignOff: jest.fn(), signBulkStep: jest.fn(),
  nativePrepBatchSetup: jest.fn(), previewNativePrepBatch: jest.fn(), saveNativePrepBatch: jest.fn(), bulkManifestPdf: jest.fn(), currentSession: jest.fn(), missedCount: jest.fn(), previewMissedCount: jest.fn(), saveMissedCount: jest.fn() }));

const math = { incoming_base_quantity: "0", incoming_batches: "0.00", batch_yield: "1", batch_base_yield: "640", base_unit: "fl_oz", source_unit: "bucket", factor: "640", issue: null, container_unit: null, on_hand_containers: null };
const mac = { ...math, store_id: "rudds", product_id: "mac-r", name: "Mac sauce", recipe_version_id: "rec-mac", par: "4", par_batches: "4.00", on_hand_batches: "1.50", on_hand_base_quantity: "960", need_batches: "2.50", need_base_quantity: "1600", batches: "3" };
const full = { ...mac, product_id: "ranch-r", name: "Ranch", on_hand_batches: "4.00", need_batches: "0.00", need_base_quantity: "0", batches: "0" };
const lost = { ...mac, product_id: "pork-r", name: "Pork, pulled", need_batches: null, need_base_quantity: null, on_hand_batches: null, on_hand_base_quantity: null, batches: null, issue: "Check before prep: last night's closer couldn't find it.", not_counted_reason: "not_found" };
const sauce = { ...math, store_id: "berts", product_id: "sauce-b", maker_product_id: "mac-r", ordinal: 1, name: "Pizza sauce", par: "3", par_batches: "3.00", on_hand_batches: "1.00", on_hand_base_quantity: "640", need_batches: "2.00", need_base_quantity: "1280", batches: "2" };
const ribeye = { ...math, store_id: "berts", product_id: "rib-b", ordinal: 2, name: "Ribeye 14 oz", base_unit: "each", source_unit: "each", factor: "1", batch_base_yield: "9", par: "60", on_hand_quantity: "22", on_hand_base_quantity: "22", need_quantity: "38", need_base_quantity: "38", batches: "5" };
const sheet = (own, theirs, request = { id: "req-1", status: "requested" }, more = {}) => ({ store_id: "rudds", run_date: "2026-12-22", day_group: "weekday",
  sections: [{ store_id: "rudds", kind: "own", issue: null, request: null, lines: own }, { store_id: "berts", kind: "made_for", issue: null, request, lines: theirs, not_counted: [], ...more }] });
const recipe = { id: "rec-mac", reviewNeeded: false, entered_yield: "1", usable_base_yield: "640", outputUnit: "bucket", lines: [{ id: "line-1", source_kind: "raw", source_unit: "lb", factor: "16", entered_quantity: "10" }] };

let root, container, keys;
beforeEach(() => {
  window.localStorage.clear(); global.IS_REACT_ACT_ENVIRONMENT = true; keys = 0;
  Object.defineProperty(global, "crypto", { configurable: true, value: { randomUUID: () => `key-${keys += 1}` } });
  jest.useFakeTimers().setSystemTime(new Date("2026-12-22T15:00:00Z"));
  api.currentSession.mockReturnValue({ user: { name: "Invented manager" } });
  api.prepProgress.mockResolvedValue({ bulk_run: { own: { lines: [] } } });
  api.nativePrepBatchSetup.mockResolvedValue({ recipes: [recipe], policy: { timezone_name: "America/New_York" } });
  api.previewNativePrepBatch.mockResolvedValue({ reviewHash: "a".repeat(64), review: {} });
  api.saveNativePrepBatch.mockResolvedValue({ event: { id: "batch-1" } });
  api.previewBulkSheetSignOff.mockResolvedValue({ step: { action: "fulfill", handoff: "delivery", note: "n", lines: [] } });
  api.signBulkStep.mockResolvedValue({ request: { id: "req-1" } });
  root = createRoot(container = document.createElement("div")); document.body.appendChild(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); jest.useRealTimers(); });
const open = async (...args) => { api.bulkPrepSheet.mockResolvedValue(sheet(...args)); await act(async () => root.render(<BulkPrepSheetNew rid="rudds" />)); };
const line = id => container.querySelector(`[data-testid="make-${id}"]`);
const press = async (text, inside = container) => { const b = [...inside.querySelectorAll("button")].find(x => x.textContent === text || x.getAttribute("aria-label") === text); if (!b) throw new Error(`No button "${text}"`); await act(async () => b.click()); };
const has = text => container.textContent.includes(text);
const type = async (name, value) => { const i = container.querySelector(`input[aria-label="${name}"]`); await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(i, value); i.dispatchEvent(new Event("input", { bubbles: true })); }); };

test("Made all 3 saves 3 batches with the same request body as the old sheet", async () => {
  await open([mac], []);
  expect(line("rudds:mac-r").querySelector('[data-testid="to-make"]').textContent).toBe("3");
  await press("Made all 3");
  const batch = api.previewNativePrepBatch.mock.calls[0][1];
  expect(batch).toMatchObject({ recipe_version_id: "rec-mac", planned_batches: "3", output_quantity: "3", business_date: "2026-12-22", timezone_name: "America/New_York", note: "Bulk prep sheet 2026-12-22: Invented manager made 3 batches" });
  expect(batch.inputs).toEqual([expect.objectContaining({ recipe_line_id: "line-1", quantity: "30", measurement_basis: "recipe_estimate" })]);
  expect(api.saveNativePrepBatch).toHaveBeenCalledWith("rudds", { batch, expected_review_hash: "a".repeat(64), reviewed: true }, "key-1");
  expect(has("Saved: 3 batches made")).toBe(true); expect(has("All done")).toBe(true);
});

test("made 2 of 3 needs a reason first, and the reason lands in the saved note", async () => {
  await open([mac], []);
  await press("Less Made Mac sauce for Rudd's"); await press("Less Made Mac sauce for Rudd's");
  const save = [...line("rudds:mac-r").querySelectorAll("button")].find(b => b.textContent === "Save 2");
  expect(save.disabled).toBe(true); expect(has("1 short. Why?")).toBe(true);
  await press("Ran out of product"); await press("Save 2");
  expect(api.previewNativePrepBatch.mock.calls[0][1].note).toContain("Comment: 2 of 3 made: Ran out of product");
  expect(has("Saved: 2 batches made of 3")).toBe(true);
});

test("a line that couldn't be counted shows Check before prep and no number, and can still be entered", async () => {
  await open([lost], []);
  const l = line("rudds:pork-r");
  expect(l.textContent).toContain("Check before prep"); expect(l.querySelector('[data-testid="to-make"]')).toBeNull();
  expect([...l.querySelectorAll("button")].find(b => b.textContent === "Save 0").disabled).toBe(true);
  await press("More Made Pork, pulled for Rudd's"); await press("Save 0.5");
  expect(api.previewNativePrepBatch.mock.calls[0][1].planned_batches).toBe("0.5");
});

test("a line saved earlier shows as done after a reload, so it isn't entered twice", async () => {
  api.prepProgress.mockResolvedValue({ bulk_run: { own: { lines: [{ product_id: "mac-r", made: { base_quantity: "1280" } }] } } });
  await open([mac, full], []);
  expect(line("rudds:mac-r")).toBeNull();
  expect(has("Saved: 2 batches made of 3")).toBe(true); expect(has("Nothing needed.")).toBe(true);
  await press("Made more Mac sauce for Rudd's");
  expect(line("rudds:mac-r").querySelector('[data-testid="to-make"]').textContent).toBe("1");
  await press("Made all 1");
  expect(has("Saved: 3 batches made")).toBe(true);
  expect(recordedMade(null, [mac])).toEqual({ "mac-r": 0 });
});

test("when what was saved can't be checked, the sheet says so", async () => {
  api.prepProgress.mockRejectedValue(new Error("down"));
  await open([mac], []);
  expect(has("Couldn't check what was already saved for this run")).toBe(true); expect(line("rudds:mac-r")).not.toBeNull();
});

test("a save whose answer was lost is sent again with the same key after a reload", async () => {
  api.saveNativePrepBatch.mockRejectedValueOnce(new Error("Network Error"));
  await open([mac], []);
  await press("Made all 3"); expect(has("This save wasn't confirmed")).toBe(true);
  // The server had it after all, so it is in what is recorded already and isn't added a second time.
  api.prepProgress.mockResolvedValue({ bulk_run: { own: { lines: [{ product_id: "mac-r", made: { base_quantity: "1920" } }] } } });
  await act(async () => root.render(<div />)); await open([mac], []);
  await press("Try the same save again");
  const [first, second] = api.saveNativePrepBatch.mock.calls;
  expect(second).toEqual(first); expect(api.previewNativePrepBatch).toHaveBeenCalledTimes(1);
  expect(has("Saved: 3 batches made")).toBe(true);
});

test("ribeyes show pieces, not batches", async () => {
  await open([], [ribeye]);
  expect(line("berts:2").textContent).toContain("Make 38 pieces"); expect(line("berts:2").textContent).not.toContain("batch");
  await press("Less Made Ribeye 14 oz for Bert's");
  expect(line("berts:2").querySelector("input").value).toBe("37");
});

test("a chop need of 50 asks for 50 pieces, not the 2 batches they are cut from", async () => {
  const chops = { ...ribeye, product_id: "chop-b", name: "Pork chops", batch_base_yield: "45", par: "72", on_hand_quantity: "22", need_quantity: "50.000000000000", need_base_quantity: "50.000000000000", batches: "2" };
  await open([], [chops]);
  expect(line("berts:2").textContent).toContain("Make 50 pieces"); expect(line("berts:2").querySelector("input").value).toBe("50");
  await press("Why 50?"); expect(line("berts:2").textContent).toContain("= need 50 each.");
  await type("Made Pork chops for Bert's", "2");
  expect(line("berts:2").textContent).toContain("48 short. Why?");
  await press("Ran out of time"); await press("Save 2");
  expect(has("Made 2 each of 50. Ran out of time")).toBe(true);
});

test("a chop line this tablet kept as done at the old number opens again, with the reason to pick", async () => {
  const chops = { ...ribeye, product_id: "chop-b", name: "Pork chops", batch_base_yield: "45", need_quantity: "50", need_base_quantity: "50", batches: "2" };
  window.localStorage.setItem("jm.bulkShare.v1|rudds|2026-12-22|req-1", JSON.stringify({ values: { "berts:2": "2" }, ready: { "berts:2": true } }));
  await open([], [chops]);
  expect(line("berts:2").textContent).toContain("48 short. Why?");
  await press("Ran out of time"); await press("Save 2");
  expect(has("Made 2 each of 50. Ran out of time")).toBe(true);
});

test("the paper backup asks for the same pieces", async () => {
  await open([], [{ ...ribeye, name: "Pork chops", batch_base_yield: "45", need_quantity: "50", need_base_quantity: "50", batches: "2" }]);
  const row = [...container.querySelectorAll(".cps-table tbody tr")].find(r => r.textContent.includes("Pork chops"));
  expect(row.querySelector(".cps-center").textContent).toBe("50");
});

test("part of a piece is made as a whole one, and nothing needed stays nothing", () => {
  expect(planOf({ ...ribeye, need_quantity: null, need_base_quantity: "37.5", batches: "5" })).toBe(38);
  expect(mathText({ ...ribeye, need_quantity: "37.5", need_base_quantity: "37.5", batches: "5" })).toContain("= need 37.5 each, rounded up to 38 pieces.");
  expect(planOf({ ...ribeye, need_base_quantity: "0", batches: "0" })).toBe(0);
  expect(planOf({ ...ribeye, need_base_quantity: null, batches: null })).toBeNull();
  expect(planOf({ ...ribeye, batches: null })).toBeNull();
  expect(planOf(sauce)).toBe(2);
});

test("Bert's share goes once: made = sent + kept, with the reason for a short line", async () => {
  await open([], [sauce, ribeye]);
  await press("Send Bert's their Bulk"); expect(has("2 lines are still open")).toBe(true);
  expect([...container.querySelectorAll("button")].find(b => b.textContent.startsWith("Record that")).disabled).toBe(true);
  await press("Back to the sheet");
  await press("Less Made Pizza sauce for Bert's"); await press("Ran out of time"); await press("Save 1.5");
  await press("Made all 38");
  expect(api.previewBulkSheetSignOff).not.toHaveBeenCalled();
  await press("Send Bert's their Bulk"); await press("More Kept Pizza sauce");
  expect(has("Made 1.5 = 1 sent + 0.5 kept here")).toBe(true);
  await press("Ready for pickup");
  api.signBulkStep.mockRejectedValueOnce(new Error("Network Error"));
  await press("Send to Bert's"); await press("Send the same again");
  expect(api.previewBulkSheetSignOff).toHaveBeenCalledTimes(1);
  expect(api.previewBulkSheetSignOff.mock.calls[0]).toEqual(["rudds", "2026-12-22", { request_id: "req-1", handoff: "pickup",
    note: "Bulk prep sheet: made by Invented manager\nPizza sauce: 1.5 of 2 made: Ran out of time",
    lines: [{ ordinal: 1, made: "1.5", made_in: "batches", batch_base_yield: "640", kept: "0.5", packaging: "1.5 batches" }, { ordinal: 2, made: "38", made_in: "par_unit", kept: "0", packaging: "38 each" }] }]);
  const [first, second] = api.signBulkStep.mock.calls;
  expect(second).toEqual(first);
});

test("what was made for Bert's is still there after a reload, and a sent share can't be sent again", async () => {
  await open([], [sauce]);
  await press("Made all 2");
  await act(async () => root.render(<div />)); await open([], [sauce]);
  expect(line("berts:1")).toBeNull(); expect(has("Made 2 batches. Not sent yet.")).toBe(true);
  await act(async () => root.render(<div />));
  await open([], [{ ...sauce, sent_base_quantity: "1280", held_base_quantity: "0" }], { id: "req-1", status: "sent" });
  expect(has("sent, waiting for Bert's to accept")).toBe(true); expect(has("Send Bert's their Bulk")).toBe(false); expect(has("Fix it")).toBe(false);
});

test("an item Bert's couldn't count is named, and the other lines stay", async () => {
  await open([], [sauce], { id: "req-1", status: "requested" }, { not_counted: [{ product_id: "t", name: "Tartar sauce", reason: "not_found" }] });
  expect(has("Check before prep: Tartar sauce for Bert's. Last night's closer couldn't find it")).toBe(true);
  expect(line("berts:1")).not.toBeNull();
});

test("a try again on the same page adds what was made, and plus and minus keep tidy numbers", async () => {
  api.saveNativePrepBatch.mockRejectedValueOnce(new Error("Network Error"));
  await open([mac], []);
  await press("Made all 3"); await press("Try the same save again"); expect(has("Saved: 3 batches made")).toBe(true);
  await open([], [{ ...sauce, batches: "2.3" }]); await act(async () => root.render(<div />)); await open([], [{ ...sauce, batches: "2.3" }]);
  await press("Less Made Pizza sauce for Bert's"); expect(line("berts:1").querySelector("input").value).toBe("1.8");
});

test("an item the closer couldn't count can be counted from its line, and what is typed on the sheet stays", async () => {
  api.missedCount.mockResolvedValue({ event_id: "count-1", track: "bulk", items: [], tracks: { "pork-r": "bulk" }, policy: null, lastCounts: {}, pars: {}, products: [{ id: "v-p", product_id: "pork-r", name: "Pork, pulled", base_unit: "lb" }],
    profiles: [{ id: "u-p", product_version_id: "v-p", source_unit: "half pan", base_units_per_source_unit: "10" }], zoneLayout: { header: { id: "l" }, zones: [{ zone_code: "walk-in", name: "Walk-in", product_ids: ["pork-r"] }] } });
  api.previewMissedCount.mockResolvedValue({ reviewHash: "b".repeat(64), bulkRequest: null }); api.saveMissedCount.mockResolvedValue({ event: { id: "count-2" } });
  const data = sheet([mac, lost], []); data.sections[0].count = { id: "count-1" };
  api.bulkPrepSheet.mockResolvedValue(data); await act(async () => root.render(<BulkPrepSheetNew rid="rudds" initialDay="2026-12-22" />));
  expect(line("rudds:mac-r").textContent).not.toContain("Count it now");
  await press("Less Made Mac sauce for Rudd's"); await press("Count Pork, pulled now");
  expect(container.querySelector('[data-testid="count-missed"]')).not.toBeNull(); expect(container.querySelector('[data-testid="bulk-sheet-new"]').hidden).toBe(true);
  await press("Go back");
  const typed = () => container.querySelector('[aria-label="Made Mac sauce for Rudd\'s"]').value;
  expect(container.querySelector('[data-testid="count-missed"]')).toBeNull(); expect(typed()).toBe("2.5");
  // Once it is saved, its line has an amount to make and what was typed on the others stays.
  await press("Count Pork, pulled now"); await press("Count in half pan"); await press("1"); await press("Next");
  const after = sheet([mac, { ...mac, product_id: "pork-r", name: "Pork, pulled", batches: "2", need_batches: "2.00" }], []); after.sections[0].count = { id: "count-2" };
  api.bulkPrepSheet.mockResolvedValue(after); await press("Save to last night's count"); await press("Done");
  expect(line("rudds:pork-r").querySelector('[data-testid="to-make"]').textContent).toBe("2"); expect(line("rudds:pork-r").textContent).not.toContain("Count it now"); expect(typed()).toBe("2.5");
});

test("after counting a missed item, a failed read keeps the sheet and a resent request starts it over", async () => {
  api.missedCount.mockResolvedValue({ event_id: "count-1", track: "bulk", items: [], products: [], profiles: [], zoneLayout: null });
  const data = id => { const d = sheet([mac, lost], [sauce], { id, status: "requested" }); d.sections[0].count = { id: "count-1" }; return d; };
  api.bulkPrepSheet.mockResolvedValue(data("req-1")); await act(async () => root.render(<BulkPrepSheetNew rid="rudds" initialDay="2026-12-22" />));
  const typed = name => container.querySelector(`[aria-label="Made ${name}"]`).value;
  await press("Less Made Mac sauce for Rudd's"); await press("Less Made Pizza sauce for Bert's");
  expect([typed("Mac sauce for Rudd's"), typed("Pizza sauce for Bert's")]).toEqual(["2.5", "1.5"]);
  api.bulkPrepSheet.mockRejectedValueOnce(new Error("Network Error"));
  await press("Count Pork, pulled now"); await press("Go back");
  expect(has("Couldn't read the amounts again")).toBe(true); expect(typed("Pizza sauce for Bert's")).toBe("1.5");
  api.bulkPrepSheet.mockResolvedValue(data("req-2")); await press("Try again");
  expect(has("Couldn't read the amounts again")).toBe(false); expect(typed("Pizza sauce for Bert's")).toBe("2");
});

const entered = (l, made, more = {}) => ({ ...l, entry: { made, made_in: "batches", batch_base_yield: "640", planned: l.batches, reason: null, entered_by: "Invented prep lead", ...more } });

test("what the prep tablet entered is saved together for this kitchen's own items, with who made it and why it was short", async () => {
  await open([entered(mac, "3"), entered({ ...mac, product_id: "ranch-r", name: "Ranch" }, "2.000000", { reason: "Ran out of product" }), { ...mac, product_id: "third-r", name: "Third" }], []);
  expect(line("rudds:mac-r").textContent).toContain("Invented prep lead entered 3 batches");
  await press("Save those 2 items");
  const [one, two] = api.previewNativePrepBatch.mock.calls.slice(-2).map(c => c[1]);
  expect(one.planned_batches).toBe("3"); expect(one.note).toBe("Bulk prep sheet 2026-12-22: Invented prep lead made 3 batches");
  expect(two.planned_batches).toBe("2"); expect(two.note).toContain("Invented prep lead made 2 batches"); expect(two.note).toContain("Comment: 2 of 3 made: Ran out of product");
  expect(has("Saved: 3 batches made")).toBe(true); expect(line("rudds:third-r")).not.toBeNull(); expect(has("Save those")).toBe(false);
});

test("what the prep tablet entered for Bert's is ready to send, and a changed amount is the manager's own", async () => {
  await open([], [entered(sauce, "1", { reason: "Ran out of time" })]);
  expect(line("berts:1")).toBeNull(); expect(has("Made 1 batch of 2. Ran out of time. Entered by Invented prep lead. Not sent yet.")).toBe(true);
  await press("Send Bert's their Bulk"); await press("Send to Bert's");
  const body = api.previewBulkSheetSignOff.mock.calls.slice(-1)[0][2];
  expect(body.lines[0].made).toBe("1"); expect(body.note).toContain("made by Invented prep lead"); expect(body.note).toContain("1 of 2 made: Ran out of time");
});

test("an item that needed nothing but was made anyway still shows to be saved", async () => {
  await open([entered(full, "1")], []);
  await press("Save that item"); expect(has("Saved: 1 batch made")).toBe(true);
});

test("an entry at another batch size isn't used", async () => {
  await open([], [entered(sauce, "2", { batch_base_yield: "320" })]);
  expect(line("berts:1").textContent).toContain("the batch size has changed since"); expect(line("berts:1").querySelector("input").value).toBe("2");
  expect(has("Entered by")).toBe(false);
});

test("a corrected entry, or an item saved meanwhile, stops the save and reads the sheet again", async () => {
  await open([entered(mac, "3", { recorded_at: "t1" })], [entered(sauce, "2", { recorded_at: "t1" })]);
  const saves = api.saveNativePrepBatch.mock.calls.length, previews = api.previewBulkSheetSignOff.mock.calls.length;
  api.bulkPrepSheet.mockResolvedValue(sheet([entered(mac, "2", { recorded_at: "t2", reason: "Ran out of time" })], [entered(sauce, "2", { recorded_at: "t1" })]));
  await press("Save that item");
  expect(api.saveNativePrepBatch.mock.calls.length).toBe(saves); expect(has("The sheet was read again")).toBe(true); expect(line("rudds:mac-r").querySelector("input").value).toBe("2");
  api.prepProgress.mockResolvedValue({ bulk_run: { own: { lines: [{ product_id: "mac-r", made: { base_quantity: "1280" } }] } } });     // another manager saved it
  await press("Save that item");
  expect(api.saveNativePrepBatch.mock.calls.length).toBe(saves); expect(has("Saved: 2 batches made of 3")).toBe(true);
  api.bulkPrepSheet.mockResolvedValue(sheet([], [entered(sauce, "1", { recorded_at: "t3", reason: "Ran out of time" })]));
  await press("Send Bert's their Bulk"); await press("Send to Bert's");
  expect(api.previewBulkSheetSignOff.mock.calls.length).toBe(previews); expect(has("The sheet was read again")).toBe(true);
});

test("when what is recorded can't be read, the prep tablet's items aren't offered together", async () => {
  api.prepProgress.mockRejectedValue(new Error("down"));
  await open([entered(mac, "3")], []);
  expect(has("Save that item")).toBe(false); expect(line("rudds:mac-r").textContent).toContain("Invented prep lead entered 3 batches");
});

test("an amount the manager typed is kept apart from the prep tablet's entry", async () => {
  await open([], [sauce]);
  await press("Less Made Pizza sauce for Bert's");     // 1.5, typed and left
  await act(async () => root.render(<div />));
  await open([], [entered(sauce, "1", { reason: "Ran out of time" })]);
  const l = line("berts:1"); expect(l.querySelector("input").value).toBe("1.5"); expect(l.textContent).toContain("Invented prep lead entered 1 batch. Ran out of time"); expect(l.textContent).toContain("0.5 short. Why?");
  await press("Ran out of product"); await press("Save 1.5");
  await press("Send Bert's their Bulk"); await press("Send to Bert's");
  const body = api.previewBulkSheetSignOff.mock.calls.slice(-1)[0][2];
  expect(body.lines[0].made).toBe("1.5"); expect(body.note).toContain("made by Invented manager"); expect(body.note).not.toContain("prep lead");
});

test("Fix it keeps the prep tablet's reason when the short amount stays", async () => {
  await open([], [entered(sauce, "1", { reason: "Ran out of time" })]);
  await press("Fix Pizza sauce for Bert's"); await press("Save 1");
  await press("Send Bert's their Bulk"); await press("Send to Bert's");
  expect(api.previewBulkSheetSignOff.mock.calls.slice(-1)[0][2].note).toContain("1 of 2 made: Ran out of time");
});

test("leaving while a save is being prepared sends nothing, so it can't be saved twice", async () => {
  let ready; api.previewNativePrepBatch.mockReturnValue(new Promise(r => { ready = r; }));
  await open([mac], []);
  const saves = api.saveNativePrepBatch.mock.calls.length;
  await press("Made all 3"); expect([...container.querySelectorAll("button")].find(b => b.textContent === "Refresh").disabled).toBe(true);
  await act(async () => root.render(<div />));
  await act(async () => ready({ reviewHash: "a".repeat(64), review: {} }));
  expect(api.saveNativePrepBatch.mock.calls.length).toBe(saves);
  await open([mac], []); expect(line("rudds:mac-r").textContent).not.toContain("This save wasn't confirmed");
});

test("an odd number is said above the lines, also when it leaves nothing to make", async () => {
  const enough = { ...sauce, on_hand_batches: "3.00", on_hand_base_quantity: "1920", need_batches: "0.00", need_base_quantity: "0", batches: "0" };
  const checks = [{ product_id: "sauce-b", name: "Pizza sauce", asked: "possible", counted: "1664", compared_with: "976", base_unit: "fl_oz", answer: "right" }];
  await open([mac], [enough], { id: "req-1", status: "requested" }, { checks });
  expect(line("berts:1")).toBeNull(); expect(has("Check before prep: Pizza sauce for Bert's: 52 qt counted, and there could be 30.5 qt at most. Marked as right.")).toBe(true);
});
