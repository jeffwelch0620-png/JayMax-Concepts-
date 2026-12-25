import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { BulkPrepSheet, PrintablePrepSheet, shown, itemNote, signOffNote, NOTE_MAX } from "./BulkPrepSheet";
import * as api from "../lib/api";

jest.mock("../lib/api", () => ({ __esModule: true, bulkPrepSheet: jest.fn(), previewBulkSheetSignOff: jest.fn(), signBulkStep: jest.fn(),
  nativePrepBatchSetup: jest.fn(), previewNativePrepBatch: jest.fn(), saveNativePrepBatch: jest.fn(), bulkManifestPdf: jest.fn() }));

// Invented Tuesday run at Rudd's: its own Mac sauce, and Bert's Mac sauce made there.
const math = { incoming_base_quantity: "0", batch_yield: "1", batch_base_yield: "640" };
const own = { store_id: "rudds", product_id: "mac-r", name: "Mac sauce", base_unit: "fl_oz", source_unit: "bucket", factor: "640", recipe_version_id: "rec-mac",
  par: "2", par_base_quantity: "1280", on_hand_quantity: "0.5", on_hand_base_quantity: "320", need_quantity: "1.5", need_base_quantity: "960",
  batches: "2", plan_quantity: "2", plan_base_quantity: "1280", issue: null, ...math,
  par_batches: "2.00", on_hand_batches: "0.50", incoming_batches: "0.00", need_batches: "1.50", container_unit: "bucket", on_hand_containers: "0.50" };
const berts = { store_id: "berts", product_id: "mac-b", maker_product_id: "mac-r", ordinal: 1, name: "Mac sauce", base_unit: "fl_oz", source_unit: "bucket", factor: "640",
  par: "3", par_base_quantity: "1920", on_hand_quantity: "1", on_hand_base_quantity: "640", need_quantity: "2", need_base_quantity: "1280",
  batches: "2", plan_quantity: "2", plan_base_quantity: "1280", issue: null, ...math,
  par_batches: "3.00", on_hand_batches: "1.00", incoming_batches: "0.00", need_batches: "2.00", container_unit: null, on_hand_containers: null };
const sheet = (request = { id: "req-1", status: "requested" }) => ({ store_id: "rudds", run_date: "2026-12-22", day_group: "weekday", par_mode: "window", incoming_rule: "none_recorded",
  sections: [{ store_id: "rudds", kind: "own", count: { id: "c-1" }, request: null, issue: null, lines: [own], not_on_sheet: [] },
    { store_id: "berts", kind: "made_for", count: null, request, issue: null, lines: [berts], not_on_sheet: [] }] });
const recipe = { id: "rec-mac", reviewNeeded: false, entered_yield: "1", usable_base_yield: "640", outputUnit: "bucket",
  lines: [{ id: "line-1", source_kind: "raw", source_unit: "lb", factor: "16", entered_quantity: "10" }] };

let root, container;
beforeEach(() => {
  window.localStorage.clear(); global.IS_REACT_ACT_ENVIRONMENT = true; Object.defineProperty(global, "crypto", { configurable: true, value: { randomUUID: () => "stable-key" } });
  jest.useFakeTimers().setSystemTime(new Date("2026-12-22T15:00:00Z"));
  root = createRoot(container = document.createElement("div")); document.body.appendChild(container); jest.clearAllMocks();
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); jest.useRealTimers(); });
const render = el => act(async () => root.render(el));
const click = el => act(async () => el.click());
const q = label => container.querySelector(`[aria-label="${label}"]`);
const button = text => [...container.querySelectorAll("button")].find(b => b.textContent === text);
async function input(label, value) { const el = q(label); await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, value); el.dispatchEvent(new Event("input", { bubbles: true })); }); }

test("amounts show in the par unit when exact, otherwise in the base unit", () => {
  expect(shown("1.500000000000", "960", own)).toBe("1.5 bucket");
  expect(shown(null, "7", own)).toBe("7 fl_oz");
  expect(shown(null, null, own)).toBe("—");
});

test("one page lists both stores' Bulk for the run with par, on hand, need and batches", async () => {
  api.bulkPrepSheet.mockResolvedValue(sheet());
  await render(<BulkPrepSheet rid="rudds" />);
  expect(api.bulkPrepSheet).toHaveBeenCalledWith("rudds", "2026-12-22");
  expect(container.textContent).toContain("RUDD'S | BULK PREP SHEET");
  expect(q("Bulk par group").textContent).toBe("Tuesday run: weekday pars");
  const mine = q("Prep Mac sauce for Rudd's"), theirs = q("Prep Mac sauce for Bert's");
  expect(mine.textContent).toContain("Rudd's"); expect(theirs.textContent).toContain("Bert's");
  expect([q("Par Mac sauce").textContent, q("On hand Mac sauce").textContent, q("Need Mac sauce").textContent, q("Batches Mac sauce").textContent]).toEqual(["2 batches", "0.5 buckets", "1.5 batches", "2"]);
  // Amounts in batches, on hand in the backup container where there is one, with the volume underneath.
  expect(mine.textContent).toContain("2 bucket"); expect(mine.textContent).toContain("0.5 batches · 0.5 bucket");
  expect(theirs.querySelector('[aria-label="Need Mac sauce"]').textContent).toBe("2 batches");
  expect(theirs.querySelector('[aria-label="On hand Mac sauce"]').textContent).toBe("1 batch");
  expect(theirs.querySelector('[aria-label="Made, not received Mac sauce"]').textContent).toBe("0 batches");
  expect(container.querySelector(".count-print-sheet").textContent).toContain("Made");
});

test("the kitchen's own made amount is saved as a production batch from the recipe", async () => {
  api.bulkPrepSheet.mockResolvedValue(sheet());
  api.nativePrepBatchSetup.mockResolvedValue({ recipes: [recipe], policy: { timezone_name: "America/New_York" } });
  api.previewNativePrepBatch.mockResolvedValue({ reviewHash: "a".repeat(64), review: {} });
  api.saveNativePrepBatch.mockResolvedValue({ event: { id: "batch-1" } });
  await render(<BulkPrepSheet rid="rudds" />);
  await input("Made Mac sauce for Rudd's", "2");
  await click(button("Save Rudd's made"));
  expect(container.textContent).toContain("Write who made it.");
  expect(api.saveNativePrepBatch).not.toHaveBeenCalled();
  await input("Made by Rudd's", "Jeff");
  await click(button("Save Rudd's made"));
  const batch = api.previewNativePrepBatch.mock.calls[0][1];
  expect(batch).toMatchObject({ recipe_version_id: "rec-mac", planned_batches: "2", output_quantity: "2", business_date: "2026-12-22", timezone_name: "America/New_York" });
  expect(batch.inputs).toEqual([expect.objectContaining({ recipe_line_id: "line-1", quantity: "20", measurement_basis: "recipe_estimate", source_batch_id: null })]);
  expect(api.saveNativePrepBatch).toHaveBeenCalledWith("rudds", { batch, expected_review_hash: "a".repeat(64), reviewed: true }, "stable-key");
  expect(container.textContent).toContain("Saved: 2 batches made");
  expect(q("Made Mac sauce for Rudd's").disabled).toBe(true);
});

test("a production save whose answer was lost is replayed with the same key after leaving the sheet", async () => {
  api.bulkPrepSheet.mockResolvedValue(sheet());
  api.nativePrepBatchSetup.mockResolvedValue({ recipes: [recipe], policy: null });
  api.previewNativePrepBatch.mockResolvedValue({ reviewHash: "b".repeat(64), review: {} });
  api.saveNativePrepBatch.mockRejectedValueOnce(new Error("Network Error")).mockResolvedValueOnce({ event: { id: "batch-1" } });
  await render(<BulkPrepSheet rid="rudds" />);
  await input("Made Mac sauce for Rudd's", "1.5"); await input("Made by Rudd's", "Jeff");
  await click(button("Save Rudd's made"));
  expect(container.textContent).toContain("Network Error");
  const first = api.saveNativePrepBatch.mock.calls[0];
  // Leave the sheet and come back: the unconfirmed save is still there and is replayed, not made again.
  await act(async () => root.unmount()); root = createRoot(container); await render(<BulkPrepSheet rid="rudds" />);
  expect(q("Made Mac sauce for Rudd's").value).toBe("1.5");
  expect(q("Made Mac sauce for Rudd's").disabled).toBe(true);
  expect(container.textContent).toContain("A save was not confirmed");
  await click(button("Retry the same save"));
  expect(api.previewNativePrepBatch).toHaveBeenCalledTimes(1);
  expect(api.saveNativePrepBatch.mock.calls[1]).toEqual(first);
  expect(container.textContent).toContain("Saved: 1.5 batches made");
  expect(window.localStorage.length).toBe(0);
});

test("a recipe with another prep item in it goes to full production details", async () => {
  api.bulkPrepSheet.mockResolvedValue(sheet());
  api.nativePrepBatchSetup.mockResolvedValue({ recipes: [{ ...recipe, lines: [{ ...recipe.lines[0], source_kind: "prepared" }] }], policy: null });
  await render(<BulkPrepSheet rid="rudds" />);
  await input("Made Mac sauce for Rudd's", "1"); await input("Made by Rudd's", "Jeff");
  await click(button("Save Rudd's made"));
  expect(api.previewNativePrepBatch).not.toHaveBeenCalled();
  expect(container.textContent).toContain("uses another prep item");
});

test("Bert's made amount is the Bulk supply sign-off, converted by the server", async () => {
  const step = { action: "fulfill", handoff: "delivery", note: "Bulk prep sheet: made by Jeff", lines: [{ ordinal: 1, base_quantity: "1920.000000000000", held_base_quantity: "0E-12", packaging: "3 bucket" }] };
  api.bulkPrepSheet.mockResolvedValueOnce(sheet()).mockResolvedValueOnce(sheet({ id: "req-1", status: "sent" }));
  api.previewBulkSheetSignOff.mockResolvedValue({ request_id: "req-1", step });
  api.signBulkStep.mockResolvedValue({ request: { id: "req-1" } });
  await render(<BulkPrepSheet rid="rudds" />);
  expect(button("Download manifest (PDF)")).toBeUndefined(); // nothing signed off yet
  expect(button("Sign off Bert's made").disabled).toBe(true);
  await input("Made Mac sauce for Bert's", "3"); await input("Made by Bert's", "Jeff");
  expect(q("Packaging Mac sauce").value).toBe("3 batches");
  await click(button("Sign off Bert's made"));
  expect(api.previewBulkSheetSignOff).toHaveBeenCalledWith("rudds", "2026-12-22", { request_id: "req-1", handoff: "delivery", note: "Bulk prep sheet: made by Jeff",
    lines: [{ ordinal: 1, made: "3", made_in: "batches", batch_base_yield: "640", kept: "0", packaging: "3 batches" }] });
  expect(api.signBulkStep).toHaveBeenCalledWith("rudds", "req-1", step, "stable-key");
  expect(container.textContent).toContain("Signed off; waiting for them to accept");
  // The signed-off sign-off is the delivery manifest for Bert's, as a PDF to send.
  api.bulkManifestPdf.mockResolvedValue({ blob: new Blob(["%PDF"]), name: "Berts-Manifest-2026-12-22.pdf" });
  URL.createObjectURL = jest.fn(() => "blob:manifest"); URL.revokeObjectURL = jest.fn();
  const clicked = jest.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function () { clicked.file = this.download; });
  await click(button("Download manifest (PDF)"));
  expect(api.bulkManifestPdf).toHaveBeenCalledWith("rudds", "req-1");
  expect(clicked.file).toBe("Berts-Manifest-2026-12-22.pdf");
  clicked.mockRestore();
});

test("until Bert's sends its request the sheet shows its count and holds the sign-off", async () => {
  api.bulkPrepSheet.mockResolvedValue(sheet(null));
  await render(<BulkPrepSheet rid="rudds" />);
  expect(container.textContent).toContain("Bert's hasn't sent its Bulk request for this run yet");
  expect(q("Made Mac sauce for Bert's").disabled).toBe(true);
  expect(button("Sign off Bert's made")).toBeUndefined();
});

test("a refused sheet shows why", async () => {
  api.bulkPrepSheet.mockRejectedValue({ response: { status: 422, data: { detail: "Bulk runs are on Tuesday or Friday" } } });
  await render(<BulkPrepSheet rid="rudds" />);
  expect(container.textContent).toContain("Bulk runs are on Tuesday or Friday");
});

test("the paper backup lists every line with a blank Made column", () => {
  const box = document.createElement("div"), r = createRoot(box);
  act(() => r.render(<PrintablePrepSheet data={sheet()} />));
  expect([...box.querySelectorAll("tbody tr")].map(t => t.textContent)).toEqual(["RUDD'S BULK", "Mac sauceRudd's2 batches0.5 buckets1.5 batches2_______ batches",
    "BERT'S BULK", "Mac sauceBert's3 batches1 batch2 batches2_______ batches"]);
  expect(box.textContent).toContain("Run note");
  act(() => r.unmount());
});

test("an item comment and the run note are saved with the production record", async () => {
  api.bulkPrepSheet.mockResolvedValue(sheet());
  api.nativePrepBatchSetup.mockResolvedValue({ recipes: [recipe], policy: null });
  api.previewNativePrepBatch.mockResolvedValue({ reviewHash: "a".repeat(64), review: {} });
  api.saveNativePrepBatch.mockResolvedValue({ event: { id: "batch-1" } });
  await render(<BulkPrepSheet rid="rudds" />);
  await input("Made Mac sauce for Rudd's", "1"); await input("Made by Rudd's", "Jeff");
  await input("Comment Mac sauce for Rudd's", "made 1, not 2: cheese ran out");
  await act(async () => { const t = q("Run note"); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(t, "one cook short"); t.dispatchEvent(new Event("input", { bubbles: true })); });
  await click(button("Save Rudd's made"));
  expect(api.previewNativePrepBatch.mock.calls[0][1].note).toBe("Bulk prep sheet 2026-12-22: Jeff made 1 batch\nComment: made 1, not 2: cheese ran out\nRun note: one cook short");
});

test("Bert's item comments go on the sign-off note, labeled by item", async () => {
  const step = { action: "fulfill", handoff: "delivery", note: "x", lines: [] };
  api.bulkPrepSheet.mockResolvedValueOnce(sheet()).mockResolvedValueOnce(sheet({ id: "req-1", status: "sent" }));
  api.previewBulkSheetSignOff.mockResolvedValue({ request_id: "req-1", step });
  api.signBulkStep.mockResolvedValue({ request: { id: "req-1" } });
  await render(<BulkPrepSheet rid="rudds" />);
  await input("Made Mac sauce for Bert's", "2"); await input("Made by Bert's", "Jeff");
  await input("Comment Mac sauce for Bert's", "thin batch, added roux");
  await click(button("Sign off Bert's made"));
  expect(api.previewBulkSheetSignOff.mock.calls[0][2].note).toBe("Bulk prep sheet: made by Jeff\nMac sauce: thin batch, added roux");
});

test("steaks and chops are counted and made in pieces", async () => {
  const steak = { ...own, product_id: "rib", name: "Ribeye 14 oz", store_id: "berts", ordinal: 2, maker_product_id: "rib-r", source_unit: "each", factor: "1", base_unit: "each",
    par: "24", on_hand_quantity: "10", on_hand_base_quantity: "10", need_quantity: "14", need_base_quantity: "14", batch_base_yield: "15.54", par_batches: "1.54", container_unit: null, on_hand_containers: null };
  const data = sheet(); data.sections[1].lines = [{ ...berts }, steak];
  api.bulkPrepSheet.mockResolvedValue(data);
  api.previewBulkSheetSignOff.mockResolvedValue({ request_id: "req-1", step: { action: "fulfill", handoff: "delivery", note: "x", lines: [] } });
  api.signBulkStep.mockResolvedValue({ request: { id: "req-1" } });
  await render(<BulkPrepSheet rid="rudds" />);
  const row = q("Prep Ribeye 14 oz for Bert's");
  expect(row.querySelector('[aria-label="Par Ribeye 14 oz"]').textContent).toBe("24 each");
  expect(row.querySelector('[aria-label="Need Ribeye 14 oz"]').textContent).toBe("14 each");
  expect(row.textContent).toContain("Made (each)");
  await input("Made Mac sauce for Bert's", "2"); await input("Made Ribeye 14 oz for Bert's", "15"); await input("Made by Bert's", "Jeff");
  await click(button("Sign off Bert's made"));
  expect(api.previewBulkSheetSignOff.mock.calls[0][2].lines[1]).toEqual({ ordinal: 2, made: "15", made_in: "par_unit", kept: "0", packaging: "15 each" });
});

test("notes leave out empty comments and stop at the record's limit", () => {
  expect(itemNote("Base", "  ", "")).toBe("Base");
  expect(signOffNote("Jeff", [{ ordinal: 1, name: "A" }, { ordinal: 2, name: "B" }], { 2: " late " }, " truck late ")).toBe("Bulk prep sheet: made by Jeff\nB: late\nRun note: truck late");
  expect(signOffNote("Jeff", Array.from({ length: 10 }, (_, i) => ({ ordinal: i, name: `Item ${i}` })), Object.fromEntries(Array.from({ length: 10 }, (_, i) => [i, "x".repeat(300)])), "").length).toBeGreaterThan(NOTE_MAX);
});

test("opened from the manager overview, the sheet shows the run the overview was showing", async () => {
  api.bulkPrepSheet.mockResolvedValue(sheet());
  await render(<BulkPrepSheet rid="rudds" initialDay="2026-12-18" />);
  expect(api.bulkPrepSheet).toHaveBeenCalledWith("rudds", "2026-12-18");
  expect(q("Bulk run date").value).toBe("2026-12-18");
});

test("items the closer couldn't count are named on the screen and on the paper backup", async () => {
  const data = sheet(); data.sections[1].not_counted = [{ product_id: "tartar-b", name: "Tartar sauce", reason: "not_reached" }];
  data.sections[0].lines.push({ ...own, product_id: "pork-r", name: "Pork, pulled", issue: "Check before prep: last night's closer couldn't find it.", not_counted_reason: "not_found" });
  api.bulkPrepSheet.mockResolvedValue(data);
  await render(<BulkPrepSheet rid="rudds" />);
  const paper = container.querySelector(".count-print-sheet").textContent;
  expect(q("Bert's Bulk made at Rudd's").textContent).toContain("Check before prep: Tartar sauce for Bert's. Last night's closer couldn't get to it");
  expect(paper).toContain("Check before prep: Tartar sauce."); expect(paper).toContain("Pork, pulledCheck before prep: last night's closer couldn't find it.");
});

test("an odd number on either count is on the screen and on the paper backup", async () => {
  const odd = name => ({ product_id: name, name, asked: "possible", counted: "1664", compared_with: "976", base_unit: "fl_oz", answer: null }), data = sheet();
  data.sections[0].checks = [odd("Mac sauce")]; data.sections[1].checks = [odd("Tartar sauce")];
  api.bulkPrepSheet.mockResolvedValue(data);
  await render(<BulkPrepSheet rid="rudds" />);
  expect(q("Bert's Bulk made at Rudd's").textContent).toContain("Check before prep: Tartar sauce for Bert's: 52 qt counted"); expect(q("Rudd's Bulk").textContent).toContain("Check before prep: Mac sauce: 52 qt counted");
  const paper = container.querySelector(".count-print-sheet").textContent;
  expect(paper).toContain("Check before prep: Mac sauce: 52 qt"); expect(paper).toContain("Check before prep: Tartar sauce: 52 qt");
});
