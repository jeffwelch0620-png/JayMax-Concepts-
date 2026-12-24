import React from "react";
import * as api from "../lib/api";
import { page } from "../testFixtures/page";
import { setupServer } from "../testFixtures/setupServer";
import { StaffPage } from "./StaffPage";
jest.mock("../lib/api", () => ({ ...jest.createMockFromModule("../lib/api"), isPostgres: true }));
let server, p; const owner = { role: "owner" }, soon = new Date(Date.now() + 6e5).toISOString();
beforeEach(() => { server = setupServer({ people: [{ name: "Sample cook", pin: "own", seen: "2026-12-20T15:00:00Z" }, { name: "Sample closer", role: "night_manager", pin: "own", locked: soon, seen: "2026-12-21T15:00:00Z" }, { name: "Sample helper" }, { name: "Sample leaver", active: false }] });
  Object.entries(server).forEach(([k, f]) => typeof f === "function" && api[k]?.mockImplementation?.(f)); p = page(); });
afterEach(() => p.close());
const show = (user = owner) => p.show(<StaffPage rid="berts" user={user} />), one = n => server.state.people.find(x => x.name === n), row = n => p.all(`person-${one(n).id}`);
const sent = name => server.state.calls.filter(c => c === name).length;

test("each person is listed once, with their role, PIN and last sign-in", async () => {
  await show(); for (const n of ["Sample cook", "Sample closer", "Sample helper"]) expect(row(n)).toHaveLength(1);
  expect(row("Sample cook")[0].textContent).toContain("PIN set"); expect(row("Sample closer")[0].textContent).toContain("Night manager"); expect(row("Sample closer")[0].textContent).toContain("Locked until"); expect(row("Sample helper")[0].textContent).toContain("No PIN yet"); expect(p.text()).toContain("Working here: 3"); expect(p.text()).toContain("Not working here now: 1");
});
test("a manager only unlocks; a shift leader only looks", async () => {
  await show({ role: "manager", position: "KM" }); expect(p.button("Change Sample cook")).toBeUndefined(); expect(p.button("Add a person")).toBeUndefined(); await p.press("Unlock Sample closer"); expect(p.text()).toContain("Sample closer can sign in again."); expect(row("Sample closer")[0].textContent).toContain("PIN set");
  server.state.pins[one("Sample closer").id].locked_until = soon; await show({ role: "manager", position: "SL-BOH" }); await p.press("Refresh"); expect(row("Sample closer")[0].textContent).toContain("Locked until"); expect(p.button("Unlock Sample closer")).toBeUndefined();
});
test("a role changes on Save, not on the first tap, and says it signs them out", async () => {
  await show(); await p.press("Change Sample cook"); expect(p.button("Save name and role").disabled).toBe(true); await p.type("Role for Sample cook", "prep_tablet"); expect(p.text()).toContain("Changing the role signs them out"); expect(one("Sample cook").role).toBe("cook"); await p.press("Save name and role"); expect(one("Sample cook").role).toBe("prep_tablet"); expect(row("Sample cook")[0].textContent).toContain("Prep tablet");
});
test("a PIN is 4 or 5 digits, a lost answer repeats the same request, and it is never left on screen", async () => {
  await show(); await p.press("Change Sample helper"); await p.type("New PIN for Sample helper", "12a"); expect(p.field("New PIN for Sample helper").value).toBe("12"); expect(p.button("Set the PIN").disabled).toBe(true);
  await p.type("New PIN for Sample helper", "4821"); server.state.lose.push("issueStaffPin"); await p.press("Set the PIN"); expect(p.text()).toContain("can't be saved twice"); await p.press("Set the PIN"); expect(new Set(api.issueStaffPin.mock.calls.map(c => c[3])).size).toBe(1); expect(p.field("New PIN for Sample helper").value).toBe(""); expect(row("Sample helper")[0].textContent).toContain("First PIN given"); expect(p.text()).not.toContain("4821");
});
test("adding someone whose answer was lost doesn't add them twice, and a name already here is refused", async () => {
  await show(); await p.press("Add a person"); await p.type("New person's name", " sample  COOK "); await p.press("Add them"); expect(p.text()).toContain("Sample cook is already on this list."); await p.type("New person's name", "Sample leaver"); await p.press("Add them"); expect(p.text()).toContain("Bring them back there");
  await p.type("New person's name", "Sample newcomer"); server.state.lose.push("createStaffMember"); await p.press("Add them"); expect(p.text()).toContain("Sample newcomer is added."); expect(server.state.people.filter(x => x.name === "Sample newcomer")).toHaveLength(1); expect(sent("createStaffMember")).toBe(1);
});
test("someone who left is turned off and can come back; deleting asks first and history refuses it", async () => {
  await show(); await p.press("Change Sample cook"); await p.press("Doesn't work here now"); expect(one("Sample cook").active).toBe(false); expect(p.text()).toContain("Not working here now: 2");
  await p.press("Delete Sample cook"); expect(sent("deleteStaffMember")).toBe(0); await p.press("Yes, delete Sample cook"); expect(p.text()).toContain("They have history here, so they stay on this list."); await p.press("Keep Sample cook"); await p.press("Bring back Sample cook"); expect(one("Sample cook").active).toBe(true);
});
test("a server without sign-in by name still shows the list, with no PIN boxes", async () => {
  api.staffSignInRoster.mockRejectedValue(Object.assign(new Error("x"), { response: { status: 503 } })); await show(); expect(p.text()).toContain("Sample cook"); await p.press("Change Sample cook"); expect(p.text()).not.toContain("Give a"); expect(p.text()).not.toContain("PIN set");
});
test("a server error that hides a landed save is checked against the list, and an unreadable list stops a second try", async () => {
  await show(); await p.press("Add a person"); await p.type("New person's name", "Sample newcomer"); api.createStaffMember.mockImplementationOnce(async (rid, b) => { await server.createStaffMember(rid, b); throw Object.assign(new Error("x"), { response: { status: 502, data: "" } }); }); await p.press("Add them"); expect(p.text()).toContain("Sample newcomer is added.");
  await p.press("Add a person"); await p.type("New person's name", "Sample second"); api.createStaffMember.mockRejectedValueOnce(new Error("Network Error")); api.listStaffMembers.mockRejectedValueOnce(new Error("Network Error")); await p.press("Add them"); expect(p.text()).toContain("Refresh to see whether it was saved"); expect(p.button("Add them").disabled).toBe(true); await p.press("Refresh"); expect(p.button("Add them").disabled).toBe(false);
});
test("a later lock is a new unlock, a lock that ran out isn't shown, and what happened is said in the person's row", async () => {
  await show(); const id = one("Sample closer").id; server.state.lose.push("unlockStaffSignIn"); await p.press("Unlock Sample closer"); expect(row("Sample closer")[0].textContent).toContain("can't be saved twice"); server.state.pins[id].locked_until = new Date(Date.now() + 9e5).toISOString(); await p.press("Refresh"); await p.press("Unlock Sample closer"); expect(row("Sample closer")[0].textContent).toContain("can sign in again"); expect(server.state.pins[id].locked_until).toBeNull(); expect(new Set(api.unlockStaffSignIn.mock.calls.map(c => c[2])).size).toBe(2);
  server.state.pins[id].locked_until = "2026-12-01T10:00:00Z"; await p.press("Refresh"); expect(row("Sample closer")[0].textContent).toContain("PIN set"); expect(p.button("Unlock Sample closer")).toBeUndefined();
});

test("a name fixed here keeps the role someone else gave meanwhile; two changes to the role stop", async () => {
  await show(); one("Sample cook").role = "night_manager"; await p.press("Change Sample cook"); await p.type("Name for Sample cook", "Sample line cook"); await p.press("Save name and role"); expect(one("Sample line cook").role).toBe("night_manager");
  await p.type("Name for Sample line cook", "Sample grill cook"); await p.press("Save name and role"); expect(one("Sample grill cook").role).toBe("night_manager");
  await p.press("Change Sample helper"); one("Sample helper").role = "night_manager"; await p.type("Role for Sample helper", "prep_tablet"); await p.press("Save name and role"); expect(p.text()).toContain("Someone else changed Sample helper meanwhile."); expect(one("Sample helper").role).toBe("night_manager");
});
