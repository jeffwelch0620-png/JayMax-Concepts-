import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { StaffTab } from "./StaffTab";
import * as api from "../lib/api";

jest.mock("../lib/api", () => ({ __esModule: true, isPostgres: false, currentSession: jest.fn(), listStaffMembers: jest.fn() }));
let root, container;
beforeEach(() => {
  global.IS_REACT_ACT_ENVIRONMENT = true;
  root = createRoot(container = document.createElement("div")); document.body.appendChild(container);
  api.listStaffMembers.mockResolvedValue([{ id: "s1", name: "Sample closer", role: "night_manager", active: true }]);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); });
const byTest = id => container.querySelector(`[data-testid="${id}"]`);
const show = user => { api.currentSession.mockReturnValue({ user }); return act(async () => root.render(<StaffTab rid="berts" showLogins={false} />)); };

test("a manager reads the staff list; an owner changes it", async () => {
  await show({ role: "manager", position: "GM" });
  expect(byTest("staff-member-s1").textContent).toContain("Sample closer"); expect(byTest("staff-member-s1").textContent).toContain("Night manager");
  expect(byTest("staff-list-read-only")).not.toBeNull();
  for (const id of ["add-staff-panel", "staff-member-role-s1", "staff-member-toggle-s1", "staff-member-delete-s1"]) expect(byTest(id)).toBeNull();
  await show({ role: "owner" });
  expect(byTest("staff-list-read-only")).toBeNull();
  for (const id of ["add-staff-panel", "staff-member-role-s1", "staff-member-toggle-s1", "staff-member-delete-s1"]) expect(byTest(id)).not.toBeNull();
});
