import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { PrepTab } from "./PrepTab";
import * as api from "../lib/api";

// The managers' evening count (Jeff 2026-12-21): one walkthrough of every flow by default, or just the
// flow picked above. Invented store data only; the count itself is tested in EveningZoneCount.test.js.
jest.mock("../lib/api", () => ({ __esModule: true, listPrepItems: jest.fn().mockResolvedValue([]), prepDayDraft: jest.fn(() => new Promise(() => {})),
  prepDayTasksEnabled: true, prepObservationsEnabled: true, staffPrepCountsEnabled: true, currentSession: () => ({ user: { role: "manager" } }) }));
jest.mock("./EveningZoneCount", () => ({ EveningZoneCount: ({ rid, track }) => <p data-testid="zone-count">{`${rid}:${track}`}</p> }));
jest.mock("./StaffPrepCounts", () => ({ StaffPrepCountReview: () => null }));
jest.mock("./BulkSupply", () => ({ BulkSupply: () => null }));
jest.mock("./BulkPrepSheet", () => ({ BulkPrepSheet: ({ rid, initialDay }) => <p data-testid="bulk-sheet">{`${rid}:${initialDay}`}</p> }));
let root, container;
beforeEach(() => { global.IS_REACT_ACT_ENVIRONMENT = true; api.listPrepItems.mockResolvedValue([]); api.prepDayDraft.mockReturnValue(new Promise(() => {})); container = document.createElement("div"); document.body.appendChild(container); root = createRoot(container); });
afterEach(async () => { await act(async () => root.unmount()); container.remove(); });
const q = id => container.querySelector(`[data-testid="${id}"]`);
const click = el => act(async () => el.click());

test("the evening count opens on the whole walkthrough and can narrow to the flow picked above", async () => {
  await act(async () => root.render(<PrepTab rid="berts" items={[]} dishes={[]} prepStock={[]} prepLogs={[]} drafts={new Map()}/>));
  await click(q("prep-subtab-count"));
  expect(q("zone-count").textContent).toBe("berts:all");
  await click(q("prep-track-salad"));
  expect(q("prep-count-one-flow").textContent).toBe("Salad Bar Prep only");
  await click(q("prep-count-one-flow"));
  expect(q("zone-count").textContent).toBe("berts:salad");
  await click(q("prep-count-everything"));
  expect(q("zone-count").textContent).toBe("berts:all");
});

test("Bert's managers keep the Bulk flow for pars, requests and counts, but no Bulk prep sheet", async () => {
  await act(async () => root.render(<PrepTab rid="berts" items={[]} dishes={[]} prepStock={[]} prepLogs={[]} drafts={new Map()}/>));
  await click(q("prep-track-bulk"));
  expect(q("prep-subtab-sheet")).toBeNull();
});

test("following prep progress into the Bulk prep sheet keeps the overview's run date", async () => {
  await act(async () => root.render(<PrepTab rid="rudds" initialContext={{ rid: "rudds", day: "2026-12-18", track: "bulk", sub: "sheet" }} items={[]} dishes={[]} prepStock={[]} prepLogs={[]} drafts={new Map()}/>));
  expect(q("bulk-sheet").textContent).toBe("rudds:2026-12-18");
});

test("opened from the new menu, the parts that have their own page are left out", async () => {
  await act(async () => root.render(<PrepTab tools rid="berts" items={[]} dishes={[]} prepStock={[]} prepLogs={[]} drafts={new Map()}/>));
  for (const id of ["count", "stations", "accept", "sheet"]) expect(q(`prep-subtab-${id}`)).toBeNull(); expect(q("prep-subtab-inventory")).not.toBeNull();
});
