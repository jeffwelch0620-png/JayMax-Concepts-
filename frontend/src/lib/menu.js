import { canOrder, canSeeAnalytics, canUnlockStaff } from "./positions";

// The new menu (Jeff 2026-12-22): "I also want to remove the number of tabs available and possibly only have
// several tabs, with other screens nested below or dropped down in Side Menus." Five tabs, each with its own
// pages, and a Setup list at the side. Ids are App.js page ids; a page still has its old screen until it is rebuilt.
export const MENU = [
  { id: "today", label: "Today", pages: [{ id: "managerOverview", label: "Store dashboard" }, { id: "approvals", label: "Approvals" }, { id: "managerHandoff", label: "Handoff note" }] },
  { id: "prep", label: "Prep", pages: [{ id: "prep", label: "Prep list" }, { id: "bulk", label: "Bulk" }, { id: "stock", label: "Stock and batches" }, { id: "stations", label: "Stations" }, { id: "prepMore", label: "More prep" }] },
  { id: "counts", label: "Counts", pages: [{ id: "nightCount", label: "Nightly count" }, { id: "counts", label: "Item count" }] },
  { id: "buying", label: "Buying", pages: [{ id: "order", label: "Plan an order" }, { id: "purchaseOrders", label: "Orders" }, { id: "invoices", label: "Invoices" }, { id: "history", label: "Purchase history" }] },
  { id: "reports", label: "Reports", pages: [{ id: "storeReport", label: "Daily report" }, { id: "foodCost", label: "Weekly food cost" }, { id: "analytics", label: "Sales and prep" }, { id: "dashboard", label: "Food cost from counts" }] },
];
export const SETUP = [{ id: "setup", label: "Items and pars" }, { id: "prepItems", label: "Prep items" }, { id: "costing", label: "Recipes and costs" }, { id: "menu", label: "Menu items" },
  { id: "recipeCards", label: "Recipe cards" }, { id: "team", label: "Staff and PINs" }, { id: "storeSetup", label: "Store setup" }, { id: "logins", label: "Logins" }, { id: "setupMore", label: "More setup" }];
// Not in the new menu: typed-in sales (Analytics reads Toast), the old waste record count and the old task list.
// "Use the old screens" still reaches them.
export const RETIRED = ["sales", "adjustments", "scheduling"];

// Pages the new menu adds; the old tabs reach the same work inside Prep.
const NEW_PAGES = { managerOverview: ["approvals"], prep: ["bulk", "stock", "stations", "prepMore"], counts: ["nightCount"], setup: ["prepItems", "storeSetup", "setupMore"] };
export const managesStore = user => ["owner", "manager"].includes(user?.role);
const STORE_PAGES = ["managerOverview", "approvals", "prep", "bulk", "stock", "stations", "prepMore", "nightCount", "counts"];
// Under Setup a General Manager looks at items and pars, and anyone who may unlock a PIN has the staff list.
// Buying is for the managers who may make an order (positions.py create_orders). Shift leaders and the Prep Manager may not.
const BUYING = ["order", "purchaseOrders", "invoices", "history"];
const setupPages = user => [...(user?.position === "GM" ? ["setup"] : []), ...(canUnlockStaff(user) ? ["team"] : [])];
// The pages a login sees in the new menu. Reports wait for the General Manager until they are rebuilt (Jeff 2026-12-21: other tabs after rework), except the Daily report and Weekly food cost. The server checks every permission again.
// prepPages: false where this build has no dated prep lists; Prep then stays the one old page.
// buying: the buying pages this build has rebuilt; a manager gets only those.
// journal: false where it has no counts or batches of its own to show, so neither has a page.
// foodCost: Weekly food cost, for the General Manager and above and the Auditor (Jeff 2026-12-25).
// storeReport: the Daily report, for the same logins, where this build has dated prep lists and counts. These two are the reports a General Manager has for now.
export function menuPages(user, visible, { foodCost = false, storeReport = false, ...built } = {}) {
  return [...pagesFor(user, visible, built), ...(canSeeAnalytics(user) ? [...(storeReport ? ["storeReport"] : []), ...(foodCost ? ["foodCost"] : [])] : [])];
}
function pagesFor(user, visible, { prepPages = true, journal = true, buying = BUYING }) {
  const manages = prepPages && managesStore(user);
  const ids = visible.map(t => t.id).filter(id => !RETIRED.includes(id)).flatMap(id => [id, ...(manages ? NEW_PAGES[id] || [] : [])]).filter(id => journal || !["stock", "nightCount"].includes(id));
  if (user?.role === "owner") return [...ids, "logins"];
  if (user?.role === "manager") return [...ids.filter(id => STORE_PAGES.includes(id)), ...(manages && canOrder(user) ? buying : []), ...(manages ? setupPages(user) : [])];
  if (user?.role === "staff") return ids.filter(id => ["prep", "counts"].includes(id));   // the food cost page refuses staff
  return ids;
}
export const menuFor = pages => ({
  tabs: MENU.map(t => ({ ...t, pages: t.pages.filter(p => pages.includes(p.id)) })).filter(t => t.pages.length),
  setup: SETUP.filter(p => pages.includes(p.id)),
});
// Where a login lands in a store: the store dashboard, else the first page it has.
export const landingPage = pages => ["managerOverview", "prep", "dashboard", ...pages].find(id => pages.includes(id)) || null;
