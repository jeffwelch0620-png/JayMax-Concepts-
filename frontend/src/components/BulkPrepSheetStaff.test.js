import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { BulkPrepSheetStaff } from "./BulkPrepSheetStaff";
import * as api from "../lib/api";

// The Bulk prep sheet for a prep tablet's own name and PIN. Invented run, items and names.
jest.mock("../lib/api", () => ({ __esModule: true, staffBulkPrepSheet: jest.fn(), enterBulkPrepSheet: jest.fn(), currentSession: jest.fn() }));

const math = { incoming_base_quantity: "0", incoming_batches: "0.00", batch_yield: "1", batch_base_yield: "640", base_unit: "fl_oz", source_unit: "bucket", factor: "640", issue: null, container_unit: null, on_hand_containers: null };
const mac = { ...math, store_id: "rudds", product_id: "mac-r", name: "Mac sauce", par: "4", par_batches: "4.00", on_hand_batches: "1.50", on_hand_base_quantity: "960", need_batches: "2.50", need_base_quantity: "1600", batches: "3" };
const sauce = { ...math, store_id: "berts", product_id: "sauce-b", ordinal: 1, name: "Pizza sauce", par: "3", par_batches: "3.00", on_hand_batches: "1.00", on_hand_base_quantity: "640", need_batches: "2.00", need_base_quantity: "1280", batches: "2" };
const ribeye = { ...math, store_id: "berts", product_id: "rib-b", ordinal: 2, name: "Ribeye 14 oz", base_unit: "each", source_unit: "each", factor: "1", batch_base_yield: "9", par: "60", on_hand_quantity: "22", on_hand_base_quantity: "22", need_quantity: "38", need_base_quantity: "38", batches: "5" };
const sheet = (own, theirs, more = {}, request = { id: "req-1", status: "requested" }) => ({ store_id: "rudds", run_date: "2026-12-22", entries_ready: true, saved_products: [],
  sections: [{ store_id: "rudds", kind: "own", issue: null, request: null, lines: own }, { store_id: "berts", kind: "made_for", issue: null, request, lines: theirs, not_counted: [] }], ...more });

let root, container, keys;
beforeEach(() => {
  jest.clearAllMocks(); global.IS_REACT_ACT_ENVIRONMENT = true; keys = 0;
  Object.defineProperty(global, "crypto", { configurable: true, value: { randomUUID: () => `key-${keys += 1}` } });
  jest.useFakeTimers().setSystemTime(new Date("2026-12-22T15:00:00Z"));
  api.enterBulkPrepSheet.mockResolvedValue({ id: "e-1" });
  root = createRoot(container = document.createElement("div")); document.body.appendChild(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); jest.useRealTimers(); });
const open = async (...args) => { api.staffBulkPrepSheet.mockResolvedValue(sheet(...args)); await act(async () => root.render(<BulkPrepSheetStaff rid="rudds" />)); };
const line = id => container.querySelector(`[data-testid="make-${id}"]`);
const press = async (text, inside = container) => { const b = [...inside.querySelectorAll("button")].find(x => x.textContent === text || x.getAttribute("aria-label") === text); if (!b) throw new Error(`No button "${text}"`); await act(async () => b.click()); };
const has = text => container.textContent.includes(text);

test("each line saves once, as made, and the manager signs it off", async () => {
  await open([mac], [sauce, ribeye]);
  expect(api.staffBulkPrepSheet).toHaveBeenCalledWith("rudds", "2026-12-22"); expect(has("3 left to make")).toBe(true);
  await press("Made all 3");
  expect(api.enterBulkPrepSheet).toHaveBeenLastCalledWith("rudds", "2026-12-22", { line_store_id: "rudds", product_id: "mac-r", made: "3", made_in: "batches", batch_base_yield: "640" }, "key-1");
  await press("Made all 2"); await press("Made all 38");
  expect(api.enterBulkPrepSheet).toHaveBeenLastCalledWith("rudds", "2026-12-22", { line_store_id: "berts", product_id: "rib-b", made: "38", made_in: "par_unit" }, "key-3");
  expect(has("All entered")).toBe(true); expect(has("Your manager checks it and signs it off.")).toBe(true);
  expect(has("Send Bert's their Bulk")).toBe(false);
});

test("a short line needs a reason, 0 can be saved, and it can be fixed after", async () => {
  await open([mac], []);
  for (let i = 0; i < 6; i += 1) await press("Less Made Mac sauce for Rudd's");
  expect([...line("rudds:mac-r").querySelectorAll("button")].find(b => b.textContent === "Save 0").disabled).toBe(true);
  await press("Ran out of time"); await press("Save 0");
  expect(api.enterBulkPrepSheet.mock.calls[0][2]).toEqual({ line_store_id: "rudds", product_id: "mac-r", made: "0", made_in: "batches", batch_base_yield: "640", reason: "Ran out of time" });
  expect(has("You entered 0 batches of 3. Ran out of time")).toBe(true);
  await press("Fix Mac sauce for Rudd's");
  for (let i = 0; i < 6; i += 1) await press("More Made Mac sauce for Rudd's");
  await press("Made all 3");
  expect(api.enterBulkPrepSheet.mock.calls[1][2].reason).toBeUndefined(); expect(has("You entered 3 batches")).toBe(true);
});

test("a save whose answer was lost is sent again with the same key", async () => {
  api.enterBulkPrepSheet.mockRejectedValueOnce(new Error("Network Error"));
  await open([mac], []);
  await press("Made all 3"); expect(has("This save wasn't confirmed")).toBe(true);
  await press("Try the same save again");
  const [first, second] = api.enterBulkPrepSheet.mock.calls;
  expect(second).toEqual(first); expect(has("All entered")).toBe(true);
});

test("a refused save says why and can be entered again", async () => {
  api.enterBulkPrepSheet.mockRejectedValueOnce({ response: { status: 409, data: { detail: "Mac sauce: the batch size changed. Reload the sheet and check what you made" } } });
  await open([mac], []);
  await press("Made all 3"); expect(has("the batch size changed")).toBe(true); expect(has("This save wasn't confirmed")).toBe(false);
  await press("Made all 3"); expect(api.enterBulkPrepSheet.mock.calls[1][3]).toBe("key-2");
});

test("what was entered earlier shows as done, and what the manager saved is closed", async () => {
  const entry = { made: "2.000000", made_in: "batches", batch_base_yield: "640", reason: "Ran out of product", entered_by: "Invented prep lead" };
  await open([{ ...mac, entry }], [sauce]);
  expect(line("rudds:mac-r")).toBeNull(); expect(has("Invented prep lead entered 2 batches of 3. Ran out of product")).toBe(true);
  await act(async () => root.render(<div />));
  await open([{ ...mac, entry }], [sauce], { saved_products: ["mac-r"] }, { id: "req-1", status: "sent" });
  expect(has("Invented prep lead entered 2 batches. Your manager has saved this one.")).toBe(true);
  expect([...container.querySelectorAll("button")].some(b => /Fix|Made/.test(b.textContent))).toBe(false);
});

test("nothing can be entered before the day, before Bert's request, or until it is set up", async () => {
  const buttons = () => [...container.querySelectorAll("button")].filter(b => /^(Made all|Save)/.test(b.textContent)).length;
  jest.setSystemTime(new Date("2026-12-21T15:00:00Z"));
  await open([mac], [sauce]); expect(has("This is the next run.")).toBe(true); expect(buttons()).toBe(0);
  jest.setSystemTime(new Date("2026-12-22T15:00:00Z"));
  await act(async () => root.render(<div />)); await open([mac], [sauce], {}, null);
  expect(has("Bert's hasn't sent its Bulk request")).toBe(true); expect(buttons()).toBe(1);
  await act(async () => root.render(<div />)); await open([mac], [sauce], { entries_ready: false });
  expect(has("isn't set up yet")).toBe(true); expect(buttons()).toBe(0);
});

test("items nobody can enter are named for the manager and aren't counted as left to make", async () => {
  const lost = { ...mac, product_id: "ranch-r", name: "Ranch", batch_base_yield: null, batches: null, need_base_quantity: null, issue: "Not in last night's Bulk count; a missing count is not zero" };
  await open([lost, mac], []);
  expect(has("Ranch for Rudd's: not counted last night")).toBe(true); expect(has("1 left to make")).toBe(true); expect(line("rudds:ranch-r")).toBeNull();
});

test("an entry that no longer counts opens the line again and says why", async () => {
  const entry = { made: "2", made_in: "batches", batch_base_yield: "320", reason: "Ran out of product", entered_by: "Invented prep lead" };
  await open([{ ...mac, entry }], [{ ...sauce, entry: { ...entry, made: "1", batch_base_yield: "640", reason: null } }]);
  expect(line("rudds:mac-r").textContent).toContain("the batch size has changed since. Enter it again.");
  expect(line("berts:1").textContent).toContain("1 short. Why?");     // the need went up after it was entered
});

test("an odd number is said above the lines, also when it leaves nothing to make", async () => {
  const enough = { ...sauce, on_hand_batches: "3.00", on_hand_base_quantity: "1920", need_batches: "0.00", need_base_quantity: "0", batches: "0" };
  const checks = [{ product_id: "sauce-b", name: "Pizza sauce", asked: "possible", counted: "1664", compared_with: "976", base_unit: "fl_oz", answer: "right" }];
  await open([mac], [enough], { sections: [{ store_id: "rudds", kind: "own", issue: null, request: null, lines: [mac], checks: [] }, { store_id: "berts", kind: "made_for", issue: null, request: { id: "req-1", status: "requested" }, lines: [enough], not_counted: [], checks }] });
  expect(line("berts:1")).toBeNull(); expect(has("Check before prep: Pizza sauce for Bert's: 52 qt counted, and there could be 30.5 qt at most. Marked as right.")).toBe(true);
});
