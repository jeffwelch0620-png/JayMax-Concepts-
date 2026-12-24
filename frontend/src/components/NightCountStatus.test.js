import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { NightCountStatus, previousDay } from "./NightCountStatus";

// Invented names only.
const DAY = "2026-12-22", NIGHT = "2026-12-21";
let root, container, api;
const render = (props = {}) => act(async () => root.render(<NightCountStatus rid="berts" day={DAY} readApi={api} {...props}/>));
const row = label => container.querySelector(`[aria-label="Count ${label}"]`)?.textContent || "";
const read = (changes = {}) => ({ store_id: "berts", night: NIGHT, note: "Recorded as counted.", flows: [
  { track: "bulk", status: "submitted", items_in_scope: 4, count: { event_id: "c1", performed_at: "2026-12-22 03:10:00+00:00", recorded_at: "2026-12-22 03:11:00+00:00",
    whole_store: true, lines: 12, corrected: false, counted_by: "Invented Night Lead" } },
  { track: "daily", status: "submitted", items_in_scope: 8, count: { event_id: "c1", performed_at: "2026-12-22 03:10:00+00:00", recorded_at: "2026-12-22 03:11:00+00:00",
    whole_store: true, lines: 12, corrected: false, counted_by: "Invented Night Lead" } },
  { track: "salad", status: "missing", items_in_scope: 1, count: null }], ...changes });

beforeEach(() => {
  global.IS_REACT_ACT_ENVIRONMENT = true;
  api = { nightCountStatus: jest.fn(() => Promise.resolve(read())) };
  container = document.createElement("div"); document.body.appendChild(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); });

test("the night is the day before the selected prep day", () => {
  expect(previousDay("2026-12-22")).toBe("2026-12-21");
  expect(previousDay("2026-03-01")).toBe("2026-02-28");
});

test("loading, then each flow submitted or not, read only", async () => {
  let resolve; api.nightCountStatus.mockReturnValueOnce(new Promise(r => { resolve = r; }));
  await render();
  expect(container.textContent).toContain("Loading last night's count");
  expect(api.nightCountStatus).toHaveBeenCalledWith("berts", NIGHT);
  await act(async () => resolve(read()));
  expect(row("Bulk Prep")).toContain("Submitted by Invented Night Lead at");
  expect(row("Bulk Prep")).toContain("Whole-store walkthrough · 12 lines counted");
  expect(row("Daily Prep")).toContain("8 items planned on this flow");
  expect(row("Salad Bar Prep")).toContain("Not submitted");
  expect(row("Salad Bar Prep")).not.toContain("Submitted by");
  expect(container.textContent).toContain("no manager acceptance step");
  expect(container.querySelectorAll("button").length).toBe(0);
});

test("a flow count and a corrected count say so", async () => {
  const flows = read().flows; flows[0].count = { ...flows[0].count, whole_store: false, lines: 1, corrected: true };
  api.nightCountStatus.mockResolvedValue(read({ flows }));
  await render();
  expect(row("Bulk Prep")).toContain("Flow count · 1 line counted · corrected after it was saved");
});

test("no count for any flow shows each as not submitted", async () => {
  api.nightCountStatus.mockResolvedValue(read({ flows: read().flows.map(f => ({ ...f, status: "missing", count: null })) }));
  await render();
  ["Bulk Prep", "Daily Prep", "Salad Bar Prep"].forEach(f => expect(row(f)).toContain("Not submitted"));
});

test("a server error or an answer for another store or night is shown as an error, not as data", async () => {
  api.nightCountStatus.mockRejectedValueOnce({ response: { data: { detail: "Prep waste/count observations are awaiting schema setup" } } });
  await render();
  expect(container.querySelector('[role="alert"]').textContent).toBe("Prep waste/count observations are awaiting schema setup");
  api.nightCountStatus.mockResolvedValueOnce(read({ night: "2026-12-20" }));
  await render({ generation: 1 });
  expect(container.querySelector('[role="alert"]').textContent).toContain("not confirmed for this store and night");
  expect(container.textContent).not.toContain("Invented Night Lead");
});

test("a late answer for an earlier day never replaces the selected day", async () => {
  let resolve; api.nightCountStatus.mockReturnValueOnce(new Promise(r => { resolve = r; }));
  await render();
  api.nightCountStatus.mockResolvedValueOnce(read({ night: "2026-12-22", flows: read().flows.map(f => ({ ...f, status: "missing", count: null })) }));
  await render({ day: "2026-12-23" });
  expect(row("Bulk Prep")).toContain("Not submitted");
  await act(async () => resolve(read()));
  expect(row("Bulk Prep")).toContain("Not submitted");
  expect(container.textContent).not.toContain("Invented Night Lead");
});

test("without the read it says it is not available", async () => {
  await render({ readApi: {} });
  expect(container.textContent).toContain("not available here");
});
