import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { ManagerToday } from "./ManagerToday";
import * as api from "../lib/api";
import { todayISO } from "../lib/calc";
import { previousDay } from "./NightCountStatus";

// The new Managers page on invented reads for Bert's, whose Bulk is made at Rudd's.
jest.mock("../lib/api", () => ({ __esModule: true, nightCountStatus: jest.fn(), bulkSupply: jest.fn(), prepProgress: jest.fn(), signBulkStep: jest.fn(), bulkManifestPdf: jest.fn(), missedCount: jest.fn() }));

const day = todayISO();
const flow = (track, more = {}) => ({ track, status: "submitted", items_in_scope: 3, count: { counted_by: "Invented closer", performed_at: "2026-12-22 02:04:00+00:00", lines: 3, not_counted: [] }, ...more });
const night = flows => ({ store_id: "berts", night: "2026-12-21", flows });
const line = { ordinal: 1, name: "Pizza sauce", base_unit: "fl_oz", source_unit: "bucket", factor: "640", sent_base_quantity: "1280", held_base_quantity: "0", accepted_base_quantity: null, packaging: "2 buckets" };
const request = (status, more = {}) => ({ id: "req-1", store_id: "berts", maker_store_id: "rudds", run_date: day, kind: "scheduled", status, events: [], lines: [{ ...line, ...more }, { ...line, ordinal: 2, name: "Ranch", sent_base_quantity: "0" }] });
const progress = (track, more = {}) => ({ store_id: "berts", prep_date: day, track, dated: { items: [] }, bulk_run: null, ...more });
let root, container, keys;
beforeEach(() => {
  global.IS_REACT_ACT_ENVIRONMENT = true; keys = 0; Object.defineProperty(global, "crypto", { configurable: true, value: { randomUUID: () => `key-${keys += 1}` } });
  api.nightCountStatus.mockResolvedValue(night([flow("bulk"), flow("daily"), flow("salad")]));
  api.bulkSupply.mockResolvedValue({ store_id: "berts", requests: [] });
  api.prepProgress.mockImplementation((rid, asked, track) => Promise.resolve(progress(track)));
  api.signBulkStep.mockResolvedValue({ request: { id: "req-1" } });
  root = createRoot(container = document.createElement("div")); document.body.appendChild(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); });
const render = props => act(async () => root.render(<ManagerToday rid="berts" user={{ id: "u", name: "Invented GM" }} {...props} />));
const press = async text => { const b = [...container.querySelectorAll("button")].find(x => x.textContent === text || x.getAttribute("aria-label") === text); if (!b) throw new Error(`No button "${text}"`); await act(async () => b.click()); };
const summary = () => container.querySelector('[data-testid="today-summary"]').textContent;
const kinds = () => [...container.querySelectorAll('[data-testid="action"]')].map(x => x.dataset.kind);

test("with everything counted and nothing sent, nothing needs the manager", async () => {
  await render();
  expect(summary()).toBe("Nothing needs you"); expect(kinds()).toEqual([]);
  expect(api.nightCountStatus).toHaveBeenCalledWith("berts", previousDay(day));
});

test("a failed read says so and never shows Nothing needs you", async () => {
  api.nightCountStatus.mockRejectedValue(new Error("down"));
  await render();
  expect(summary()).toBe("Not everything could be checked");
  expect(container.textContent).toContain("Couldn't read last night's count: down"); expect(container.textContent).not.toContain("Nothing needs you"); expect(container.textContent).not.toContain("caught up");
});

test("another store's answer is not shown as this store's", async () => {
  api.bulkSupply.mockResolvedValue({ store_id: "rudds", requests: [request("sent")] });
  await render();
  expect(summary()).toBe("Not everything could be checked"); expect(kinds()).toEqual([]);
});

test("a delivery that all came is accepted with exactly what was sent, then leaves the list", async () => {
  api.bulkSupply.mockResolvedValueOnce({ store_id: "berts", requests: [request("sent")] }).mockResolvedValue({ store_id: "berts", requests: [request("accepted", { accepted_base_quantity: "1280" })] });
  await render();
  expect(kinds()).toEqual(["receive"]); expect(summary()).toBe("1 thing needs you");
  await press("It all came");
  expect(api.signBulkStep).toHaveBeenCalledWith("berts", "req-1", { action: "accept", note: "Received by Invented GM", lines: [{ ordinal: 1, base_quantity: "1280" }, { ordinal: 2, base_quantity: "0" }] }, "key-1");
  expect(kinds()).toEqual([]); expect(container.textContent).toContain("Pizza sauce: 2 of 2 bucket");
});

test("received can't go above sent, a short one shows, and a lost answer is retried with the same key", async () => {
  api.bulkSupply.mockResolvedValue({ store_id: "berts", requests: [request("sent")] });
  await render();
  expect(container.querySelector('[aria-label="More Pizza sauce"]').disabled).toBe(true);
  await press("Less Pizza sauce"); expect(container.textContent).toContain("0.5 short");
  api.signBulkStep.mockRejectedValueOnce(new Error("Network Error"));
  await press("Save what came"); await press("Try the same again");
  const [first, second] = api.signBulkStep.mock.calls;
  expect(first[2].lines[0].base_quantity).toBe("960"); expect(second).toEqual(first);
});

test("an uncounted item opens the count, and the page uses plain words", async () => {
  api.nightCountStatus.mockResolvedValue(night([flow("bulk", { count: { ...flow("bulk").count, not_counted: [{ name: "Tartar sauce", reason: "not_found" }] } }), flow("daily"), flow("salad", { status: "missing", count: null })]));
  const onOpenPrep = jest.fn();
  await render({ onOpenPrep });
  expect(kinds()).toEqual(["not_counted", "flow_missing"]);
  await press("Open the count");
  expect(onOpenPrep).toHaveBeenCalledWith({ rid: "berts", day, track: "bulk", sub: "count" });
  expect(container.textContent).not.toMatch(/\btrack\b|revision/i);
});

test("an item missed last night can be counted from here this morning, but not on an older day", async () => {
  const missed = flow("bulk", { count: { ...flow("bulk").count, event_id: "count-1", not_counted: [{ product_id: "t", name: "Tartar sauce", reason: "not_found" }] } });
  api.nightCountStatus.mockResolvedValue(night([missed, flow("daily"), flow("salad")]));
  api.missedCount.mockResolvedValue({ event_id: "count-1", track: "bulk", items: [], products: [], profiles: [], zoneLayout: null });
  await render(); await press("Count it now");
  expect(container.querySelector('[data-testid="count-missed"]')).not.toBeNull(); expect(api.missedCount).toHaveBeenCalledWith("berts", "count-1");
  await press("Go back"); expect(kinds()).toEqual(["not_counted"]);
  const input = container.querySelector('[aria-label="Day"]');
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, previousDay(day)); input.dispatchEvent(new Event("input", { bubbles: true })); });
  expect(container.textContent).not.toContain("Count it now"); expect(container.textContent).toContain("Open the count");
});

test("a prep read that answers but isn't available counts as not read", async () => {
  api.prepProgress.mockImplementation((rid, asked, track) => Promise.resolve(progress(track, track === "daily" ? { dated: { available: false, message: "Prep lists aren't set up" } } : {})));
  await render();
  expect(summary()).toBe("Not everything could be checked"); expect(container.textContent).toContain("Prep lists aren't set up"); expect(container.textContent).not.toContain("caught up");
});

test("minus on an uneven amount gives a tidy number", async () => {
  api.bulkSupply.mockResolvedValue({ store_id: "berts", requests: [request("sent", { sent_base_quantity: "1472" })] });   // 2.3 buckets
  await render(); await press("Less Pizza sauce");
  expect(container.querySelector('[aria-label="Received Pizza sauce"]').value).toBe("1.8");
  await press("Save what came"); expect(api.signBulkStep.mock.calls[0][2].lines[0].base_quantity).toBe("1152");
});

test("an odd number on last night's count is listed and opens the count", async () => {
  api.nightCountStatus.mockResolvedValue(night([flow("bulk", { count: { ...flow("bulk").count, checks: [{ product_id: "s", name: "Invented sauce", asked: "possible", counted: "1664", compared_with: "976", base_unit: "fl_oz", answer: "right" }] } }), flow("daily")]));
  const onOpenPrep = jest.fn(); await render({ onOpenPrep });
  expect(kinds()).toEqual(["odd_number"]); await press("Open the count");
  expect(onOpenPrep).toHaveBeenCalledWith({ rid: "berts", day, track: "bulk", sub: "count" });
});
