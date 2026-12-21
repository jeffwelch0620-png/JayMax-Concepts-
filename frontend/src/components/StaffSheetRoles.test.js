import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { StaffSheet } from "./StaffSheet";
import * as api from "../lib/api";

// Name + PIN roster roles (Jeff 2026-12-20): a night manager lands on the nightly Bulk count, a prep
// tablet on Bulk prep, and a cook keeps their shift. Invented people and sessions only.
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

test("a night manager's sign-in opens straight on their store's nightly Bulk count", async () => {
  resume("night_manager");
  await render();
  expect(q("night-count").textContent).toBe("berts:bulk:staff");
  expect(q("staff-view-night").textContent).toContain("Nightly Bulk count");
  await act(async () => q("staff-view-prep").click());
  expect(q("night-count")).toBeNull();
  expect(q("my-shift")).not.toBeNull();
});

test("signing in as a night manager lands on the count, and signing out forgets the role", async () => {
  api.currentStaffSession.mockReturnValue(null);
  await render();
  await act(async () => q("test-sign-in").click());
  expect(q("night-count").textContent).toBe("rudds:bulk:staff");
  await act(async () => q("staff-lock-button").click());
  expect(q("staff-view-night")).toBeNull();
  expect(q("test-sign-in")).not.toBeNull();
});

test("a prep tablet opens on Bulk prep and a cook keeps their shift without the nightly count", async () => {
  resume("prep_tablet");
  await render();
  expect(q("my-shift").textContent).toBe("berts:bulk");
  expect(q("staff-view-night")).toBeNull();
  await act(async () => root.render(<div />));
  resume("cook");
  await render();
  expect(q("my-shift").textContent).toBe("berts:daily");
  expect(q("staff-view-night")).toBeNull();
  expect(q("night-count")).toBeNull();
});
