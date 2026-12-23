import { groupTabs, visibleTabs } from "./visibleTabs";

const TABS = ["dashboard", "counts", "prep", "history", "analytics", "managerOverview", "managerHandoff"].map(id => ({ id }));
const ids = (user, flags) => visibleTabs(TABS, user, flags).map(t => t.id);
const on = { analyticsEnabled: true, managerHandoffEnabled: true };

test("the Auditor sees analytics alongside the read-only tabs when it is switched on", () => {
  expect(ids({ role: "readonly", position: "AUD" }, on)).toEqual(["dashboard", "history", "analytics"]);
  expect(ids({ role: "readonly", position: "AUD" }, { analyticsEnabled: false })).toEqual(["dashboard", "history"]);
});

test("a read-only login without the Auditor position keeps dashboard and history only", () => {
  expect(ids({ role: "readonly" }, on)).toEqual(["dashboard", "history"]);
  expect(ids({ role: "readonly", position: "GM" }, on)).toEqual(["dashboard", "history"]); // position and access class disagree
});

test("staff, managers and owners keep their tabs", () => {
  expect(ids({ role: "staff" }, on)).toEqual(["dashboard", "counts", "prep"]);
  expect(ids({ role: "manager", position: "KM" }, on)).toEqual(["dashboard", "counts", "prep", "history", "managerOverview", "managerHandoff"]);
  expect(ids({ role: "owner" }, { analyticsEnabled: true })).toEqual(["dashboard", "counts", "prep", "history", "analytics", "managerOverview"]);
});

test("a General Manager sees only the Managers page, Prep and Counts for the trial", () => {
  expect(ids({ role: "manager", position: "GM" }, on)).toEqual(["counts", "prep", "managerOverview"]);
  // Other manager positions, and a manager with no position, keep their tabs.
  expect(ids({ role: "manager", position: "BPM" }, on)).toEqual(["dashboard", "counts", "prep", "history", "managerOverview", "managerHandoff"]);
  expect(ids({ role: "manager" }, on)).toEqual(["dashboard", "counts", "prep", "history", "managerOverview", "managerHandoff"]);
});

test("with the new screens an owner's other tabs all move under Back office, and none is lost", () => {
  const user = { role: "owner" }, visible = visibleTabs(TABS, user, on), { main, back } = groupTabs(visible, user, true);
  expect(main.map(t => t.id)).toEqual(["managerOverview", "prep", "counts"]);
  expect(back.map(t => t.id)).toEqual(["dashboard", "history", "analytics", "managerHandoff"]);
  expect([...main, ...back].map(t => t.id).sort()).toEqual(visible.map(t => t.id).sort());
});

test("no other login, and no build with the old screens, gets a Back office group", () => {
  for (const user of [{ role: "manager", position: "GM" }, { role: "manager", position: "KM" }, { role: "staff" }, { role: "readonly" }]) {
    const visible = visibleTabs(TABS, user, on);
    expect(groupTabs(visible, user, true)).toEqual({ main: visible, back: [] });
  }
  const visible = visibleTabs(TABS, { role: "owner" }, on);
  expect(groupTabs(visible, { role: "owner" }, false)).toEqual({ main: visible, back: [] });
});
