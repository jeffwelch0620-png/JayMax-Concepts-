import { landingPage, MENU, menuFor, menuPages, RETIRED, SETUP } from "./menu";
import { visibleTabs } from "./visibleTabs";

// Every page id App.js can open in a store.
const TABS = ["dashboard", "managerOverview", "managerHandoff", "analytics", "prep", "counts", "setup", "invoices", "order", "purchaseOrders", "menu", "costing",
  "recipeCards", "sales", "adjustments", "history", "scheduling", "team"].map(id => ({ id }));
const on = { analyticsEnabled: true, managerHandoffEnabled: true };
const pages = user => menuPages(user, visibleTabs(TABS, user, on), { foodCost: true, storeReport: true });
const shape = user => { const m = menuFor(pages(user)); return { tabs: m.tabs.map(t => t.label), setup: m.setup.map(p => p.label) }; };

test("an owner gets five tabs and Setup, and every page is on the menu once or named as retired", () => {
  expect(shape({ role: "owner" })).toEqual({ tabs: ["Today", "Prep", "Counts", "Buying", "Reports"], setup: ["Items and pars", "Prep items", "Recipes and costs", "Menu items", "Recipe cards", "Staff and PINs", "Store setup", "Logins", "More setup"] });
  const listed = [...MENU.flatMap(t => t.pages), ...SETUP].map(p => p.id);
  expect(new Set(listed).size).toBe(listed.length);
  const added = ["logins", "approvals", "bulk", "stock", "stations", "prepMore", "nightCount", "prepItems", "storeSetup", "setupMore", "foodCost", "storeReport"];   // pages the new menu has that were part of an old tab
  expect([...listed.filter(id => !added.includes(id)), ...RETIRED].sort()).toEqual(TABS.map(t => t.id).sort()); expect(pages({ role: "owner" })).toEqual(expect.arrayContaining(added));
});

test("every store manager gets Today, Prep and Counts, and the ones who may order get Buying; under Setup a General Manager looks at items and unlocks PINs, others only unlock", () => {
  const setup = { GM: ["Items and pars", "Staff and PINs"], KM: ["Staff and PINs"], FOHM: ["Staff and PINs"], BPM: ["Staff and PINs"], "SL-BOH": [], "SL-FOH": [] };
  for (const position of [...Object.keys(setup), undefined]) expect(shape({ role: "manager", position })).toEqual({ tabs: ["Today", "Prep", "Counts", ...(["GM", "KM", "FOHM", undefined].includes(position) ? ["Buying"] : []), ...(position === "GM" ? ["Reports"] : [])], setup: position ? setup[position] : ["Staff and PINs"] });
  expect(landingPage(pages({ role: "manager", position: "GM" }))).toBe("managerOverview");
});

test("a manager has Approvals, the prep list and Bulk; staff and read-only logins don't, nor does a build without dated prep lists", () => {
  for (const id of ["approvals", "prep", "bulk", "stock", "stations", "prepMore", "nightCount", "counts"]) expect(pages({ role: "manager", position: "GM" })).toContain(id);
  for (const user of [{ role: "staff" }, { role: "readonly", position: "AUD" }]) for (const id of ["approvals", "bulk", "stock", "stations", "prepMore", "nightCount"]) expect(pages(user)).not.toContain(id);
  const user = { role: "manager", position: "GM" }; expect(menuPages(user, visibleTabs(TABS, user, on), { prepPages: false })).toEqual(["managerOverview", "prep", "counts"]);
});

test("Buying has its four pages for a manager who may order, and only the ones this build has rebuilt", () => {
  const user = { role: "manager", position: "KM" }, buying = p => (menuFor(p).tabs.find(t => t.id === "buying")?.pages || []).map(x => x.label); expect(buying(pages(user))).toEqual(["Plan an order", "Orders", "Invoices", "Purchase history"]);
  expect(buying(menuPages(user, visibleTabs(TABS, user, on), { buying: ["invoices", "history"] }))).toEqual(["Invoices", "Purchase history"]); expect(buying(menuPages(user, visibleTabs(TABS, user, on), { buying: [] }))).toEqual([]); expect(buying(menuPages({ role: "owner" }, visibleTabs(TABS, { role: "owner" }, on), { buying: [] }))).toHaveLength(4);
});

test("only an owner gets the Logins page and the pages that change how a store is set up", () => {
  for (const user of [{ role: "manager", position: "GM" }, { role: "manager" }, { role: "staff" }, { role: "readonly", position: "AUD" }]) for (const id of ["logins", "prepItems", "storeSetup", "setupMore"]) expect(pages(user)).not.toContain(id);
});

test("staff land on Prep, and a read-only login on the food cost report", () => {
  expect(landingPage(pages({ role: "staff" }))).toBe("prep"); expect(pages({ role: "staff" })).not.toContain("dashboard");
  expect(landingPage(pages({ role: "readonly", position: "AUD" }))).toBe("dashboard");
  expect(shape({ role: "readonly", position: "AUD" }).tabs).toEqual(["Buying", "Reports"]);
});

test("the Daily report and Weekly food cost are for the General Manager and above and the Auditor, and come first under Reports", () => {
  const reports = user => (menuFor(pages(user)).tabs.find(t => t.id === "reports")?.pages || []).map(p => p.label);
  expect(reports({ role: "owner" })).toEqual(["Daily report", "Weekly food cost", "Sales and prep", "Food cost from counts"]); expect(reports({ role: "manager", position: "GM" })).toEqual(["Daily report", "Weekly food cost"]); expect(pages({ role: "readonly", position: "AUD" })).toEqual(expect.arrayContaining(["storeReport", "foodCost"]));
  for (const user of [{ role: "manager", position: "KM" }, { role: "manager", position: "FOHM" }, { role: "manager" }, { role: "staff" }, { role: "readonly" }]) for (const id of ["storeReport", "foodCost"]) expect(pages(user)).not.toContain(id);
  expect(menuPages({ role: "owner" }, visibleTabs(TABS, { role: "owner" }, on))).not.toContain("foodCost"); expect(menuPages({ role: "owner" }, visibleTabs(TABS, { role: "owner" }, on), { foodCost: true })).not.toContain("storeReport");   // a build without invoices or sales, or without counts
});
