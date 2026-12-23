// The new menu (Jeff 2026-12-22): "I also want to remove the number of tabs available and possibly only have
// several tabs, with other screens nested below or dropped down in Side Menus." Five tabs, each with its own
// pages, and a Setup list at the side. Ids are App.js page ids; a page still has its old screen until it is rebuilt.
export const MENU = [
  { id: "today", label: "Today", pages: [{ id: "managerOverview", label: "Store dashboard" }, { id: "managerHandoff", label: "Handoff note" }] },
  { id: "prep", label: "Prep", pages: [{ id: "prep", label: "Prep" }] },
  { id: "counts", label: "Counts", pages: [{ id: "counts", label: "Enter counts" }] },
  { id: "buying", label: "Buying", pages: [{ id: "order", label: "Plan an order" }, { id: "purchaseOrders", label: "Orders" }, { id: "invoices", label: "Invoices" }, { id: "history", label: "Purchase history" }] },
  { id: "reports", label: "Reports", pages: [{ id: "analytics", label: "Sales and prep" }, { id: "dashboard", label: "Food cost" }] },
];
export const SETUP = [{ id: "setup", label: "Items and pars" }, { id: "costing", label: "Recipes and costs" }, { id: "menu", label: "Menu items" },
  { id: "recipeCards", label: "Recipe cards" }, { id: "team", label: "Staff and PINs" }, { id: "logins", label: "Logins" }];
// Not in the new menu: typed-in sales (Analytics reads Toast), the old waste record count and the old task list.
// "Use the old screens" still reaches them.
export const RETIRED = ["sales", "adjustments", "scheduling"];

const STORE_PAGES = ["managerOverview", "prep", "counts"];
// The pages a login sees in the new menu. Every store manager has the General Manager's three until Buying and
// Reports are rebuilt (Jeff 2026-12-21: other tabs after rework). The server checks every permission again.
export function menuPages(user, visible) {
  const ids = visible.map(t => t.id).filter(id => !RETIRED.includes(id));
  if (user?.role === "owner") return [...ids, "logins"];
  if (user?.role === "manager") return ids.filter(id => STORE_PAGES.includes(id));
  if (user?.role === "staff") return ids.filter(id => ["prep", "counts"].includes(id));   // the food cost page refuses staff
  return ids;
}
export const menuFor = pages => ({
  tabs: MENU.map(t => ({ ...t, pages: t.pages.filter(p => pages.includes(p.id)) })).filter(t => t.pages.length),
  setup: SETUP.filter(p => pages.includes(p.id)),
});
// Where a login lands in a store: the store dashboard, else the first page it has.
export const landingPage = pages => ["managerOverview", "prep", "dashboard", ...pages].find(id => pages.includes(id)) || null;
