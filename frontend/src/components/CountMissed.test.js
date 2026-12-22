import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { CountMissed } from "./CountMissed";
import * as api from "../lib/api";

// Counting last night's missed items in the morning, on invented items and counts.
jest.mock("../lib/api", () => ({ __esModule: true, nativePrepObservationSetup: jest.fn(), previewMissedCount: jest.fn(), saveMissedCount: jest.fn(), currentSession: jest.fn() }));

const event = { id: "count-1", review_snapshot: { body: { track: "daily" }, not_counted: [{ product_id: "cuc", name: "Sliced cucumbers", reason: "not_found" }, { product_id: "slaw", name: "Slaw", reason: "not_reached" }] } };
const setup = { events: [event], policy: null, tracks: { on: "daily", cuc: "daily", slaw: "daily" }, lastCounts: {}, pars: {},
  products: [{ id: "v-on", product_id: "on", name: "Diced onion", base_unit: "lb" }, { id: "v-cuc", product_id: "cuc", name: "Sliced cucumbers", base_unit: "lb" }, { id: "v-slaw", product_id: "slaw", name: "Slaw", base_unit: "lb" }],
  profiles: ["on", "cuc", "slaw"].map(id => ({ id: `u-${id}`, product_version_id: `v-${id}`, source_unit: "quarter pan", base_units_per_source_unit: "2" })),
  zoneLayout: { header: { id: "layout-1" }, zones: [{ zone_code: "walk-in", name: "Walk-in", product_ids: ["on", "cuc", "slaw"] }] } };
let root, container, onClose;
beforeEach(() => {
  window.localStorage.clear(); global.IS_REACT_ACT_ENVIRONMENT = true; let keys = 0; onClose = jest.fn();
  Object.defineProperty(global, "crypto", { configurable: true, value: { randomUUID: () => `key-${keys += 1}` } });
  api.nativePrepObservationSetup.mockResolvedValue(setup); api.currentSession.mockReturnValue({ user: { name: "Invented manager" } });
  api.previewMissedCount.mockResolvedValue({ reviewHash: "a".repeat(64), review: {}, requestAlreadySent: false });
  api.saveMissedCount.mockResolvedValue({ event: { id: "count-2" } });
  root = createRoot(container = document.createElement("div")); document.body.appendChild(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); });
const render = (props = {}) => act(async () => root.render(<CountMissed rid="berts" eventId="count-1" maker="Rudd's" onClose={onClose} now={() => new Date("2026-12-22T11:10:00Z")} {...props} />));
const press = async (...all) => { for (const text of all) { const b = [...container.querySelectorAll("button")].find(x => x.textContent === text || x.getAttribute("aria-label") === text); if (!b) throw new Error(`No button "${text}"`); await act(async () => b.click()); } };

test("shows only what was missed, and sends only what was counted", async () => {
  await render();
  expect(container.textContent).toContain("Sliced cucumbers"); expect(container.textContent).toContain("Slaw"); expect(container.textContent).not.toContain("Diced onion");
  await press("Count in quarter pan", "3", "Next", "Can't count", "Couldn't find it", "Save to last night's count");
  const [rid, id, body, key] = api.saveMissedCount.mock.calls[0];
  expect([rid, id, key, body.expected_review_hash, body.reviewed]).toEqual(["berts", "count-1", "key-1", "a".repeat(64), true]);
  expect(Object.keys(body.missed).sort()).toEqual(["counted_at", "lines", "note"]);
  expect(body.missed.counted_at).toMatch(/^2026-12-22T06:10/); expect(body.missed.note).toBe("Counted the next morning by Invented manager");
  expect(body.missed.lines).toEqual([{ product_version_id: "v-cuc", profile_id: "u-cuc", evidence: "Counted the next morning: Invented manager", zones: [{ zone_code: "walk-in", quantity: "3" }] }]);
  expect(api.previewMissedCount.mock.calls[0][2]).toEqual(body.missed);
  expect(container.textContent).toContain("Added to last night's count"); expect(container.textContent).toContain("Open Prep to redo it"); expect(container.textContent).not.toContain("Fix a number");
  await press("Done"); expect(onClose).toHaveBeenCalledWith(true);
});

test("says when the Bulk count already went out without the item", async () => {
  api.nativePrepObservationSetup.mockResolvedValue({ ...setup, tracks: { cuc: "bulk", slaw: "bulk", on: "bulk" }, events: [{ ...event, review_snapshot: { ...event.review_snapshot, body: { track: "bulk" } } }] });
  api.previewMissedCount.mockResolvedValue({ reviewHash: "a".repeat(64), review: {}, requestAlreadySent: true });
  await render(); await press("Count in quarter pan", "3", "Next", "Count in quarter pan", "1", "Next", "Save to last night's count");
  expect(container.textContent).toContain("The Bulk count already went to Rudd's without this");
});

test("a refused save shows the server's reason and saves nothing", async () => {
  api.previewMissedCount.mockRejectedValue({ response: { status: 409, data: { detail: "More Slaw was made or delivered since the count, so a number now would count it twice. Count it tonight." } } });
  await render(); await press("Count in quarter pan", "3", "Next", "Count in quarter pan", "1", "Next", "Save to last night's count");
  expect(container.textContent).toContain("Count it tonight."); expect(api.saveMissedCount).not.toHaveBeenCalled(); expect(container.textContent).not.toContain("Added to last night's count");
});

test("a count someone changed meanwhile isn't added to", async () => {
  await render({ eventId: "older" });
  expect(container.textContent).toContain("Someone changed last night's count"); await press("Go back"); expect(onClose).toHaveBeenCalledWith(false);
});
