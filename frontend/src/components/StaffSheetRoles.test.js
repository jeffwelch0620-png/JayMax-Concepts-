import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { StaffSheet } from "./StaffSheet";
import * as api from "../lib/api";

// Name + PIN roster roles (Jeff 2026-12-20): a night manager lands on the nightly count walkthrough
// (every flow, Jeff 2026-12-21), a prep tablet on Bulk prep where Bulk is made (Daily at Bert's), and a
// cook keeps their shift. Invented people and sessions only.
jest.mock("../lib/api", () => ({ __esModule: true, staffPersonalLoginEnabled: true, staffPrepTasksEnabled: true, prepObservationsEnabled: true,
  actualInventoryEnabled: false, staffPrepCountsEnabled: false, nativePurchasesEnabled: false, NIGHT_MANAGER: "night_manager", PREP_TABLET: "prep_tablet",
  currentStaffSession: jest.fn(), staffTaskInbox: jest.fn(), staffSignOut: jest.fn(), STAFF_SIGNED_OUT_EVENT: "test-only-staff-signed-out" }));
jest.mock("../lib/push", () => ({ pushSupported: () => false }));
jest.mock("./EveningZoneCount", () => ({ EveningZoneCount: ({ rid, track, staff }) => <p data-testid="night-count">{`${rid}:${track}:${staff ? "staff" : "manager"}`}</p> }));
jest.mock("./MyShift", () => ({ MyShift: ({ rid, track }) => <p data-testid="my-shift">{`${rid}:${track}`}</p> }));
jest.mock("./StaffSignIn", () => ({ StaffSignIn: ({ setRid, onSignedIn }) => <button data-testid="test-sign-in" onClick={() => { setRid("rudds"); onSignedIn({ token: "t", rid: "rudds", staff_member_id: "m-night", name: "Invented night manager", duty: "night_manager" }); }}>Sign in</button> }));

let root, container;
beforeEach(() => {
  global.IS_REACT_ACT_ENVIRONMENT = true;
  jest.clearAllMocks();
  api.staffTaskInbox.mockResolvedValue({ tasks: [] });
  api.staffSignOut.mockResolvedValue(undefined);
  container = document.createElement("div"); document.body.appendChild(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); });
const render = () => act(async () => root.render(<StaffSheet onClose={() => {}} />));
const q = id => container.querySelector(`[data-testid="${id}"]`);
const resume = duty => api.currentStaffSession.mockReturnValue({ token: "t", rid: "berts", staff_member_id: "m-a", name: "Invented person", duty });

test("a night manager's sign-in opens straight on their store's nightly count walkthrough", async () => {
  resume("night_manager");
  await render();
  expect(q("night-count").textContent).toBe("berts:all:staff");
  expect(q("staff-view-night").textContent).toContain("Nightly count");
  expect(q("staff-view-night").textContent).not.toContain("Bulk");
  await act(async () => q("staff-view-prep").click());
  expect(q("night-count")).toBeNull();
  expect(q("my-shift")).not.toBeNull();
});

test("signing in as a night manager lands on the count, and signing out forgets the role", async () => {
  api.currentStaffSession.mockReturnValue(null);
  await render();
  await act(async () => q("test-sign-in").click());
  expect(q("night-count").textContent).toBe("rudds:all:staff");
  await act(async () => q("staff-lock-button").click());
  expect(q("staff-view-night")).toBeNull();
  expect(q("test-sign-in")).not.toBeNull();
});

test("when a night manager's sign-in ends mid-count, signing back in lands on the same nightly count", async () => {
  resume("night_manager");
  await render();
  await act(async () => q("staff-view-prep").click());
  await act(async () => q("staff-view-night").click());
  expect(q("night-count").textContent).toBe("berts:all:staff");
  // The server ended the sign-in (30 minutes without a request): the count screen closes.
  await act(async () => window.dispatchEvent(new Event("test-only-staff-signed-out")));
  expect(q("night-count")).toBeNull();
  expect(container.textContent).toContain("Your sign-in has ended. Sign in again with your name and PIN.");
  await act(async () => q("test-sign-in").click());
  expect(q("night-count").textContent).toBe("rudds:all:staff");
  expect(container.textContent).not.toContain("Your sign-in has ended"); // no stale notice over the count
});

test("a prep tablet opens on Daily at Bert's, whose Bulk is made at Rudd's, and on Bulk at Rudd's", async () => {
  resume("prep_tablet");
  await render();
  expect(q("my-shift").textContent).toBe("berts:daily");
  await act(async () => root.render(<div />));
  api.currentStaffSession.mockReturnValue({ token: "t", rid: "rudds", staff_member_id: "m-b", name: "Invented tablet", duty: "prep_tablet" });
  await render();
  expect(q("my-shift").textContent).toBe("rudds:bulk");
});

test("a cook keeps their shift without the nightly count", async () => {
  expect(q("staff-view-night")).toBeNull();
  await act(async () => root.render(<div />));
  resume("cook");
  await render();
  expect(q("my-shift").textContent).toBe("berts:daily");
  expect(q("staff-view-night")).toBeNull();
  expect(q("night-count")).toBeNull();
});

test("the delivery receipts notice is off the nightly count, and on the other staff screens", async () => {
  api.nativePurchasesEnabled = true;
  try {
    resume("night_manager"); await render(); expect(q("night-count")).not.toBeNull(); expect(q("staff-purchase-handoff")).toBeNull();
    await act(async () => q("staff-view-tasks").click()); expect(q("staff-purchase-handoff")).not.toBeNull();
  } finally { api.nativePurchasesEnabled = false; }
});
