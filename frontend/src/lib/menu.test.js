import { landingPage, MENU, menuFor, menuPages, RETIRED, SETUP } from "./menu";
import { visibleTabs } from "./visibleTabs";

// Every page id App.js can open in a store.
const TABS = ["dashboard", "managerOverview", "managerHandoff", "analytics", "prep", "counts", "setup", "invoices", "order", "purchaseOrders", "menu", "costing",
  "recipeCards", "sales", "adjustments", "history", "scheduling", "team"].map(id => ({ id }));
const on = { analyticsEnabled: true, managerHandoffEnabled: true };
const pages = user => menuPages(user, visibleTabs(TABS, user, on));
const shape = user => { const m = menuFor(pages(user)); return { tabs: m.tabs.map(t => t.label), setup: m.setup.map(p => p.label) }; };

test("an owner gets five tabs and Setup, and every page is on the menu once or named as retired", () => {
  expect(shape({ role: "owner" })).toEqual({ tabs: ["Today", "Prep", "Counts", "Buying", "Reports"], setup: ["Items and pars", "Prep items", "Recipes and costs", "Menu items", "Recipe cards", "Staff and PINs", "Store setup", "Logins", "More setup"] });
  const listed = [...MENU.flatMap(t => t.pages), ...SETUP].map(p => p.id);
  expect(new Set(listed).size).toBe(listed.length);
  const added = ["logins", "approvals", "bulk", "stock", "stations", "prepMore", "nightCount", "prepItems", "storeSetup", "setupMore"];   // pages the new menu has that were part of an old tab
  expect([...listed.filter(id => !added.includes(id)), ...RETIRED].sort()).toEqual(TABS.map(t => t.id).sort()); expect(pages({ role: "owner" })).toEqual(expect.arrayContaining(added));
});

test("every store manager gets Today, Prep and Counts; under Setup a General Manager looks at items and unlocks PINs, others only unlock", () => {
  const setup = { GM: ["Items and pars", "Staff and PINs"], KM: ["Staff and PINs"], FOHM: ["Staff and PINs"], BPM: ["Staff and PINs"], "SL-BOH": [], "SL-FOH": [] };
  for (const position of [...Object.keys(setup), undefined]) expect(shape({ role: "manager", position })).toEqual({ tabs: ["Today", "Prep", "Counts"], setup: position ? setup[position] : ["Staff and PINs"] });
  expect(landingPage(pages({ role: "manager", position: "GM" }))).toBe("managerOverview");
});

test("a manager has Approvals, the prep list and Bulk; staff and read-only logins don't, nor does a build without dated prep lists", () => {
  for (const id of ["approvals", "prep", "bulk", "stock", "stations", "prepMore", "nightCount", "counts"]) expect(pages({ role: "manager", position: "GM" })).toContain(id);
  for (const user of [{ role: "staff" }, { role: "readonly", position: "AUD" }]) for (const id of ["approvals", "bulk", "stock", "stations", "prepMore", "nightCount"]) expect(pages(user)).not.toContain(id);
  const user = { role: "manager", position: "GM" }; expect(menuPages(user, visibleTabs(TABS, user, on), { prepPages: false })).toEqual(["managerOverview", "prep", "counts"]);
});

test("only an owner gets the Logins page and the pages that change how a store is set up", () => {
  for (const user of [{ role: "manager", position: "GM" }, { role: "manager" }, { role: "staff" }, { role: "readonly", position: "AUD" }]) for (const id of ["logins", "prepItems", "storeSetup", "setupMore"]) expect(pages(user)).not.toContain(id);
});

test("staff land on Prep, and a read-only login on the food cost report", () => {
  expect(landingPage(pages({ role: "staff" }))).toBe("prep"); expect(pages({ role: "staff" })).not.toContain("dashboard");
  expect(landingPage(pages({ role: "readonly", position: "AUD" }))).toBe("dashboard");
  expect(shape({ role: "readonly", position: "AUD" }).tabs).toEqual(["Buying", "Reports"]);
});
