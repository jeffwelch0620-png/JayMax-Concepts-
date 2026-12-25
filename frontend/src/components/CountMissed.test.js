import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { CountMissed } from "./CountMissed";
import * as api from "../lib/api";

// Counting last night's missed items in the morning, on invented items and counts.
jest.mock("../lib/api", () => ({ __esModule: true, missedCount: jest.fn(), previewMissedCount: jest.fn(), saveMissedCount: jest.fn(), currentSession: jest.fn() }));

const item = (id, name, more = {}) => ({ product_id: id, name, reason: "not_found", track: "daily", blocked: null, note: null, ...more });
const missed = { store_id: "berts", event_id: "count-1", track: "daily", policy: null, tracks: { cuc: "daily", slaw: "daily" }, lastCounts: {}, pars: {}, items: [item("cuc", "Sliced cucumbers"), item("slaw", "Slaw")],
  products: [{ id: "v-cuc", product_id: "cuc", name: "Sliced cucumbers", base_unit: "lb" }, { id: "v-slaw", product_id: "slaw", name: "Slaw", base_unit: "lb" }],
  profiles: ["cuc", "slaw"].map(id => ({ id: `u-${id}`, product_version_id: `v-${id}`, source_unit: "quarter pan", base_units_per_source_unit: "2" })),
  zoneLayout: { header: { id: "layout-1" }, zones: [{ zone_code: "walk-in", name: "Walk-in", product_ids: ["cuc", "slaw"] }] } };
let root, container, onClose;
beforeEach(() => {
  window.localStorage.clear(); global.IS_REACT_ACT_ENVIRONMENT = true; let keys = 0; onClose = jest.fn();
  Object.defineProperty(global, "crypto", { configurable: true, value: { randomUUID: () => `key-${keys += 1}` } });
  api.missedCount.mockResolvedValue(missed); api.currentSession.mockReturnValue({ user: { name: "Invented manager" } });
  api.previewMissedCount.mockResolvedValue({ reviewHash: "a".repeat(64), review: {}, bulkRequest: null });
  api.saveMissedCount.mockResolvedValue({ event: { id: "count-2" } });
  root = createRoot(container = document.createElement("div")); document.body.appendChild(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); });
const render = (props = {}) => act(async () => root.render(<CountMissed rid="berts" eventId="count-1" maker="Rudd's" onClose={onClose} now={() => new Date("2026-12-22T11:10:00Z")} {...props} />));
const press = async (...all) => { for (const text of all) { const b = [...container.querySelectorAll("button")].find(x => x.textContent === text || x.getAttribute("aria-label") === text); if (!b) throw new Error(`No button "${text}"`); await act(async () => b.click()); } };

test("shows only what was missed, and sends only what was counted", async () => {
  await render();
  expect(container.textContent).toContain("Sliced cucumbers"); expect(container.textContent).toContain("Slaw");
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

test("an odd number the manager marks as right is sent with its answer", async () => {
  api.missedCount.mockResolvedValue({ ...missed, keepsAnswers: true, possible: { cuc: { most: "2", last: "2", last_night: "2026-12-20", added: "0" } } });
  await render(); await press("Count in quarter pan", "3", "Next", "Yes, that's right", "Can't count", "Couldn't find it", "Save to last night's count");
  expect(api.saveMissedCount.mock.calls[0][2].missed.answers).toEqual([{ product_version_id: "v-cuc", asked: "possible", answer: "right", compared_with: "2" }]);
});

test("says when the Bulk count already went out without the item", async () => {
  api.missedCount.mockResolvedValue({ ...missed, track: "bulk", tracks: { cuc: "bulk", slaw: "bulk" } });
  api.previewMissedCount.mockResolvedValue({ reviewHash: "a".repeat(64), review: {}, bulkRequest: "requested" });
  await render(); await press("Count in quarter pan", "3", "Next", "Count in quarter pan", "1", "Next", "Save to last night's count");
  expect(container.textContent).toContain("The Bulk count already went to Rudd's without this"); expect(container.textContent).toContain("Spot request"); expect(container.textContent).not.toContain("Open Prep to redo it");
});

test("an item that can't be added is named with why, and the rest can still be counted", async () => {
  api.missedCount.mockResolvedValue({ ...missed, products: [missed.products[1]], items: [item("cuc", "Sliced cucumbers", { blocked: "more of it was made since the count" }), item("slaw", "Slaw", { note: "A Bulk delivery of it isn't checked in yet. Leave that delivery out of the number." })],
    zoneLayout: { ...missed.zoneLayout, zones: [{ ...missed.zoneLayout.zones[0], product_ids: ["slaw"] }] } });
  await render();
  expect(container.textContent).toContain("Sliced cucumbers: more of it was made since the count. Count it tonight."); expect(container.textContent).toContain("Slaw: A Bulk delivery of it isn't checked in yet.");
  await press("Count in quarter pan", "1", "Next", "Save to last night's count");
  expect(api.saveMissedCount.mock.calls[0][2].missed.lines.map(l => l.product_version_id)).toEqual(["v-slaw"]);
});

test("a refused save shows the server's reason and saves nothing", async () => {
  api.previewMissedCount.mockRejectedValue({ response: { status: 409, data: { detail: "Count it tonight instead: Slaw (more of it was made since the count). Mark it as Can't count to save the rest." } } });
  await render(); await press("Count in quarter pan", "3", "Next", "Count in quarter pan", "1", "Next", "Save to last night's count");
  expect(container.textContent).toContain("Count it tonight instead: Slaw"); expect(api.saveMissedCount).not.toHaveBeenCalled(); expect(container.textContent).not.toContain("Added to last night's count");
});

test("a count someone changed meanwhile shows the server's answer, and nothing can be typed", async () => {
  api.missedCount.mockRejectedValue({ response: { status: 409, data: { detail: "Observation was corrected or voided. Select its current record." } } });
  await render();
  expect(container.textContent).toContain("corrected or voided"); expect(container.querySelector('[data-testid^="night-line"]')).toBeNull(); await press("Go back"); expect(onClose).toHaveBeenCalledWith(false);
});
