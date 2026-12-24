import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { StaffSheet } from "./StaffSheet";
import * as api from "../lib/api";

// The light look on the employee screens: off unless the build has it, per tablet once it does.
// Invented people and sessions only.
jest.mock("../lib/api", () => ({ __esModule: true, staffPersonalLoginEnabled: true, staffPrepTasksEnabled: true, prepObservationsEnabled: true,
  actualInventoryEnabled: false, staffPrepCountsEnabled: false, nativePurchasesEnabled: false, prepDayTasksEnabled: true, NIGHT_MANAGER: "night_manager", PREP_TABLET: "prep_tablet",
  currentStaffSession: jest.fn(), staffTaskInbox: jest.fn(), staffSignOut: jest.fn(), STAFF_SIGNED_OUT_EVENT: "test-only-staff-signed-out" }));
jest.mock("../lib/push", () => ({ pushSupported: () => false }));
jest.mock("./EveningZoneCount", () => ({ EveningZoneCount: () => <p data-testid="old-count" /> }));
jest.mock("./NightCount", () => ({ NightCount: ({ rid }) => <p data-testid="new-count">{rid}</p> }));
jest.mock("./BulkPrepSheetStaff", () => ({ BulkPrepSheetStaff: ({ rid }) => <p data-testid="bulk-sheet">{rid}</p> }));
jest.mock("./MyShift", () => {
  const { useState } = jest.requireActual("react");
  return { MyShift: () => { const [n, setN] = useState(0); return <button data-testid="typed" onClick={() => setN(n + 1)}>{n}</button>; } };
});
jest.mock("../lib/newScreens", () => {
  const actual = jest.requireActual("../lib/newScreens");
  return { ...actual, get newScreensBuilt() { return global.testNewScreens; }, newScreensOn: () => global.testNewScreens && !actual.oldScreensChosen() };
});

let root, container;
beforeEach(() => {
  global.IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear();
  api.staffTaskInbox.mockResolvedValue({ tasks: [] });
  api.staffSignOut.mockResolvedValue(undefined);
  api.currentStaffSession.mockReturnValue({ token: "t", rid: "rudds", staff_member_id: "m-a", name: "Invented person", duty: "night_manager" });
  container = document.createElement("div"); document.body.appendChild(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); delete global.testNewScreens; });
const render = () => act(async () => root.render(<StaffSheet onClose={() => {}} />));
const q = id => container.querySelector(`[data-testid="${id}"]`);
const look = () => [q("staff-sheet").getAttribute("data-jm-theme"), q("staff-sheet").getAttribute("data-jm-store")];

test("the staff sheet is unchanged with the flag off", async () => {
  global.testNewScreens = false;
  await render();
  expect(look()).toEqual([null, null]);
  expect(q("old-count")).not.toBeNull(); expect(q("new-count")).toBeNull();
  expect(q("staff-switch-look")).toBeNull();
});

test("the staff sheet is light with the flag on, in the store's own colour", async () => {
  global.testNewScreens = true;
  await render();
  expect(look()).toEqual(["light", "rudds"]);
  expect(q("new-count").textContent).toBe("rudds"); expect(q("old-count")).toBeNull();
});

test("one tablet can go back to the old screen, stays there, and keeps what was typed", async () => {
  global.testNewScreens = true;
  await render();
  await act(async () => q("staff-view-prep").click());
  await act(async () => q("typed").click());
  await act(async () => q("staff-switch-look").click());
  expect(look()).toEqual([null, null]);
  expect(q("typed").textContent).toBe("1");
  await act(async () => root.unmount());
  root = createRoot(container);
  await render();
  expect(look()).toEqual([null, null]); expect(q("old-count")).not.toBeNull();
  await act(async () => q("staff-switch-look").click());
  expect(look()).toEqual(["light", "rudds"]);
});

test("the switch is off in a normal build", () => {
  const { newScreensBuilt, newScreensOn } = jest.requireActual("../lib/newScreens");
  expect([newScreensBuilt, newScreensOn()]).toEqual([false, false]);
});

test("a prep tablet's PIN opens the Bulk prep sheet at the kitchen that makes Bulk, and nowhere else", async () => {
  global.testNewScreens = true;
  const as = (duty, rid) => api.currentStaffSession.mockReturnValue({ token: "t", rid, staff_member_id: "m-b", name: "Invented prep lead", duty });
  as("prep_tablet", "rudds"); await render();
  expect(q("bulk-sheet").textContent).toBe("rudds"); expect(q("staff-view-bulk").textContent).toContain("Bulk prep sheet");
  await act(async () => q("staff-switch-look").click());     // back to the old screens: their shift
  expect(q("bulk-sheet")).toBeNull(); expect(q("staff-view-bulk")).toBeNull(); expect(q("typed")).not.toBeNull();
  localStorage.clear();
  for (const [duty, rid] of [["prep_tablet", "berts"], ["cook", "rudds"]]) {
    await act(async () => root.render(<div />)); as(duty, rid); await render();
    expect(q("bulk-sheet")).toBeNull(); expect(q("staff-view-bulk")).toBeNull();
  }
});
