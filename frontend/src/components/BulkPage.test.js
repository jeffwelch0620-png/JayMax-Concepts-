import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { BulkPage, lineAmount } from "./BulkPage";
import * as api from "../lib/api";
import { todayISO } from "../lib/calc";
import { nextRunDate } from "./BulkSupply";

// Invented Bulk for Bert's, made at Rudd's.
jest.mock("../lib/api", () => ({ __esModule: true, currentSession: jest.fn(), bulkSupply: jest.fn(), prepDayDraft: jest.fn(), previewBulkRequest: jest.fn(), sendBulkRequest: jest.fn(), signBulkStep: jest.fn(), bulkManifestPdf: jest.fn(), prepPlanning: jest.fn() }));
jest.mock("./BulkPrepSheetNew", () => ({ ...jest.requireActual("./BulkPrepSheetNew"), BulkPrepSheetNew: p => <p>TEST ONLY sheet {p.rid} {p.initialDay || "next"}</p> }));
const day = todayISO(), run = nextRunDate(), line = { ordinal: 1, product_id: "p1", name: "Ranch", base_unit: "qt", source_unit: "bucket", factor: "16", target_par: "4", counted_base_quantity: "16", requested_base_quantity: "48", sent_base_quantity: null, held_base_quantity: null, accepted_base_quantity: null };
const request = (id, status, more = {}) => ({ id, store_id: "berts", maker_store_id: "rudds", run_date: day, kind: "scheduled", status, events: [], lines: [line], ...more });
const supply = (requests = [], more = {}) => ({ store_id: "berts", maker_store_id: "rudds", makes_for: [], requests, open_shortfalls: [], ...more });
let root, container, keys, onOpen;
beforeEach(() => {
  global.IS_REACT_ACT_ENVIRONMENT = true; keys = 0; onOpen = jest.fn(); Object.defineProperty(global, "crypto", { configurable: true, value: { randomUUID: () => `key-${keys += 1}` } });
  api.currentSession.mockReturnValue({ user: { name: "Sample manager" } }); api.bulkSupply.mockResolvedValue(supply()); api.prepDayDraft.mockResolvedValue({ counts: [{ id: "count-1", latest: true }] });
  api.previewBulkRequest.mockImplementation((rid, body) => Promise.resolve({ reviewHash: "hash", review: { lines: [line, { ...line, ordinal: 2, name: "Mac sauce", requested_base_quantity: "0" }], inputs: body } })); api.sendBulkRequest.mockResolvedValue({ request: { id: "r" } }); api.signBulkStep.mockResolvedValue({ request: { id: "r" } });
  root = createRoot(container = document.createElement("div")); document.body.appendChild(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); });
const render = (props = {}) => act(async () => root.render(<BulkPage rid="berts" user={{ name: "Sample manager" }} onOpen={onOpen} {...props} />));
const button = t => [...container.querySelectorAll("button")].find(b => b.textContent === t || b.getAttribute("aria-label") === t);
const press = async t => { const b = button(t); if (!b) throw new Error(`No button "${t}" in: ${container.textContent}`); await act(async () => b.click()); };
const text = () => container.textContent;

test("an amount reads in its own container, or its base unit without one", () => { expect(lineAmount("48", line)).toBe("3 bucket"); expect(lineAmount("48", { ...line, factor: null })).toBe("48 qt"); expect(lineAmount(null, line)).toBe("not set"); });

test("the count shows what it asks for and goes once, with the amounts shown", async () => {
  await render(); expect(text()).toContain("Par 4 bucket, have 1 bucket"); expect(text()).toContain("3 bucket"); expect(text()).toContain("1 more item has enough.");
  api.sendBulkRequest.mockRejectedValueOnce(new Error("Network Error")); await press("Send to Rudd's"); expect(text()).toContain("This wasn't confirmed"); await press("Send the same again");
  const [a, b] = api.sendBulkRequest.mock.calls; expect(a[1]).toEqual({ request: expect.objectContaining({ run_date: run, kind: "scheduled", count_event_id: "count-1" }), expected_review_hash: "hash", reviewed: true }); expect(b).toEqual(a);
});

test("a run already sent isn't offered again, and a night with no count opens the count", async () => {
  api.bulkSupply.mockResolvedValue(supply([request("r1", "requested", { run_date: run })])); await render(); expect(text()).toContain("Sent. Rudd's has it."); expect(button("Send to Rudd's")).toBeUndefined(); expect(api.previewBulkRequest).not.toHaveBeenCalled();
  api.bulkSupply.mockResolvedValue(supply()); api.prepDayDraft.mockResolvedValue({ counts: [] }); await act(async () => root.render(null)); await render(); expect(text()).toContain("There's no Bulk count from"); expect(button("Send to Rudd's")).toBeUndefined();
});

test("what arrived is checked in, and what is owed is listed", async () => {
  api.bulkSupply.mockResolvedValue(supply([request("r2", "sent", { lines: [{ ...line, sent_base_quantity: "48" }] })], { open_shortfalls: [{ request_id: "r0", product_id: "p9", name: "Pizza sauce", shortfall_base_quantity: "10", base_unit: "qt", run_date: day, store_id: "berts" }] }));
  await render(); expect(text()).toContain("Pizza sauce: 10 qt short"); await press("Less Ranch"); await press("Save what came");
  expect(api.signBulkStep.mock.calls[0].slice(0, 3)).toEqual(["berts", "r2", { action: "accept", note: "Received by Sample manager", lines: [{ ordinal: 1, base_quantity: "40" }] }]); expect(api.bulkSupply).toHaveBeenCalledTimes(2);
});

test("cancelling a request asks once more", async () => {
  api.bulkSupply.mockResolvedValue(supply([request("r3", "requested")])); await render(); await press("Cancel this request"); expect(api.signBulkStep).not.toHaveBeenCalled(); await press("Yes, cancel it"); expect(api.signBulkStep.mock.calls[0].slice(0, 3)).toEqual(["berts", "r3", { action: "cancel", note: "Cancelled by Sample manager" }]);
});

test("the Bulk kitchen gets the sheet, extras to make and what it owes", async () => {
  api.bulkSupply.mockResolvedValue({ store_id: "rudds", maker_store_id: null, makes_for: ["berts"], open_shortfalls: [], requests: [request("r4", "requested", { kind: "spot", lines: [{ ...line, factor: null, reason: "Ran out" }] }), request("r5", "accepted")] });
  await render({ rid: "rudds" }); expect(text()).toContain("TEST ONLY sheet rudds"); expect(text()).toContain("Extra for Bert's"); expect(text()).toContain("Ranch: 48 qt. Ran out"); expect(text()).toContain("Last four weeks: 1"); expect(text()).not.toContain("Send the count");
});

test("the Bulk kitchen's link to a day with no run opens the next one, and the dated list is one press away", async () => {
  api.bulkSupply.mockResolvedValue({ store_id: "rudds", maker_store_id: null, makes_for: ["berts"], open_shortfalls: [], requests: [] }); await render({ rid: "rudds", initialDay: "2026-12-23" });
  expect(text()).toContain("TEST ONLY sheet rudds next"); await press("Open the dated Bulk list"); expect(onOpen).toHaveBeenCalledWith({ track: "bulk", day: "2026-12-23", sub: "list" });
});

test("another store's answer is refused", async () => { api.bulkSupply.mockResolvedValue({ ...supply(), store_id: "rudds" }); await render(); expect(text()).toContain("That answer was for another store."); expect(button("Send to Rudd's")).toBeUndefined(); });

test("what is made and not received is on the owner's page and in its request, and only listed at the Bulk kitchen", async () => {
  const lot = { request_id: "r1", ordinal: 1, store_id: "berts", product_id: "p1", name: "Ranch", base_unit: "qt", source_unit: "bucket", factor: "16", made_on: day, last_day: day, day: 1, past_date: false, signed_at: null, movable_base_quantity: "16", waiting_base_quantity: "0" }, held = { last_count_at: null, lots: [lot], holding: [], recent: [] };
  api.bulkSupply.mockResolvedValue(supply([], { made_not_received: held })); api.previewBulkRequest.mockResolvedValue({ reviewHash: "hash", review: { not_checked_in: ["Mac sauce"], lines: [{ ...line, not_received_base_quantity: "16", requested_base_quantity: "32" }] } });
  await render(); expect(text()).toContain("Par 4 bucket, have 1 bucket, 1 bucket made and not received"); expect(text()).toContain("Check in the delivery first: Mac sauce."); expect(api.previewBulkRequest).toHaveBeenCalledTimes(1); await press("Refresh"); expect(api.previewBulkRequest).toHaveBeenCalledTimes(2); expect(button("Receive Ranch")).toBeDefined();
  await act(async () => root.render(null)); api.bulkSupply.mockResolvedValue({ store_id: "rudds", maker_store_id: null, makes_for: ["berts"], open_shortfalls: [], requests: [], made_not_received: { ...held, lots: [], holding: [lot] } });
  await render({ rid: "rudds" }); expect(text()).toContain("Holding for Bert's"); expect(button("Receive Ranch")).toBeUndefined();
});

test("an odd number on the count is said before it is sent, and never holds it", async () => {
  api.previewBulkRequest.mockResolvedValue({ reviewHash: "hash", review: { lines: [line] }, checks: [{ product_id: "p1", name: "Ranch", asked: "possible", counted: "1664", compared_with: "976", base_unit: "fl_oz", answer: "right" }] });
  await render(); expect(text()).toContain("Check before prep: Ranch: 52 qt counted, and there could be 30.5 qt at most."); await press("Send to Rudd's"); expect(api.sendBulkRequest).toHaveBeenCalledTimes(1);
});
