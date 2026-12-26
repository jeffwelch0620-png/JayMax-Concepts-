import React, { act } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import * as api from "./lib/api";
import { chooseOldScreens, newScreensOn } from "./lib/newScreens";
import { useStoreState } from "./lib/useStoreState";
import { overviewTestOwner as owner } from "./testFixtures/managerOverview";
let mockJournal = false;   // whether this build has dated prep lists and counts
jest.mock("./lib/api", () => ({ currentSession: jest.fn(), authLogin: jest.fn(), authLogout: jest.fn(), actualInventoryEnabled: true, prepExecutionEnabled: true, get prepDayTasksEnabled() { return mockJournal; }, get prepObservationsEnabled() { return mockJournal; }, analyticsEnabled: true, nativePurchasesEnabled: true, foodCostEnabled: true, SESSION_EXPIRED_EVENT: "test-expired" }));
jest.mock("./lib/newScreens", () => ({ newScreensBuilt: true, newScreensOn: jest.fn(), chooseOldScreens: jest.fn(), oldScreensChosen: () => false, SCREENS_CHANGED_EVENT: "test-screens-changed" }));
jest.mock("./lib/useStoreState", () => ({ useStoreState: jest.fn() }));
jest.mock("./components/AiAssistant", () => ({ AiAssistant: props => props.open ? <p data-testid="sous">{props.stores.map(s => s.short).join(",")}</p> : null }));
jest.mock("./components/OwnerDashboard", () => ({ OwnerDashboard: () => <p>TEST ONLY old owner page</p> }));
jest.mock("./components/OwnershipHome", () => ({ OwnershipHome: props => <div>TEST ONLY ownership <button data-testid="open-order" onClick={() => props.onOpenOrder("rudds", "po-1")}>order</button>{props.onOpenReport && <button data-testid="open-report" onClick={() => props.onOpenReport("rudds")}>report</button>}</div> }));
jest.mock("./components/LoginsPanel", () => ({ LoginsPanel: () => <p>TEST ONLY logins</p> }));
jest.mock("./components/ActualInventoryTab", () => ({ ActualInventoryTab: props => <p>TEST ONLY Actual Inventory {props.view || "counts"}</p> }));
jest.mock("./components/ManagersPage", () => ({ ManagersPage: props => <div>TEST ONLY managers {props.rid} {props.framed ? "framed" : "own frame"}<button data-testid="go-prep" onClick={() => props.onOpenPrep({ rid: props.rid, day: "2026-12-22", track: "daily" })}>prep</button></div> }));
jest.mock("./components/FoodCostPage", () => ({ FoodCostPage: props => <p>TEST ONLY food cost {props.rid} {props.canOpenInvoices ? "with invoices" : "no invoices page"}</p> }));
jest.mock("./components/StoreReportPage", () => ({ StoreReportPage: props => <div>TEST ONLY daily report {props.rid}<button data-testid="report-link" onClick={() => props.onOpen("foodCost")}>{props.pages.includes("stock") ? "with stock" : "no stock"}</button></div> }));
jest.mock("./components/PrepTab", () => ({ PrepTab: () => <p>TEST ONLY prep</p> }));
jest.mock("./components/PurchaseOrdersTab", () => ({ PurchaseOrdersTab: props => <p>TEST ONLY orders {props.rid} {props.focusOrder?.id}</p> }));
jest.mock("./components/OrderTab", () => ({ OrderTab: () => <p>TEST ONLY plan an order</p> }));
jest.mock("./components/StaffSheet", () => ({ StaffSheet: props => <div data-testid="staff-screens">{props.stores.map(s => s.short).join(",")}<input data-testid="typed" /></div> }));

let root, container;
const find = id => container.querySelector(`[data-testid="${id}"]`);
const click = id => act(async () => find(id).click());
const labels = id => [...(find(id)?.querySelectorAll("button") || [])].map(b => b.textContent);
const text = () => container.textContent;
beforeEach(() => {
  global.IS_REACT_ACT_ENVIRONMENT = true; localStorage.clear(); jest.clearAllMocks(); newScreensOn.mockReturnValue(true);
  useStoreState.mockImplementation((loc, session, initial) => ({ state: initial, isCurrent: () => true, refresh: jest.fn() }));
  root = createRoot(container = document.createElement("div")); document.body.appendChild(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); });
async function open(user) { api.currentSession.mockReturnValue({ user: { ...owner, ...user } }); await act(async () => root.render(<App />)); }

test("an owner lands on the Ownership dashboard, in the light look, with a button for each store", async () => {
  await open({ role: "owner" });
  expect(text()).toContain("TEST ONLY ownership"); expect(container.querySelector('[data-jm-theme="light"]')).not.toBeNull();
  expect(["owner", "berts", "rudds", "papa_leonis"].map(id => find(`location-tab-${id}`)?.textContent)).toEqual(["All stores", "Bert's", "Rudd's", "Papa Leoni's"]);
  expect(find("main-nav")).toBeNull(); expect(labels("setup-pages")).toEqual(["Logins"]);
  await click("nav-page-logins"); expect(text()).toContain("TEST ONLY logins"); await click("nav-page-home"); expect(text()).toContain("TEST ONLY ownership");
  await click("nav-page-logins"); await click("location-tab-owner"); expect(text()).toContain("TEST ONLY ownership");
});

test("an owner opens a store on its dashboard, with five tabs and Setup at the side", async () => {
  await open({ role: "owner" }); await click("location-tab-berts");
  expect(text()).toContain("TEST ONLY managers berts framed"); expect(labels("main-nav")).toEqual(["Today", "Prep", "Counts", "Buying", "Reports"]);
  expect(labels("setup-pages")).toEqual(["Items and pars", "Recipes and costs", "Menu items", "Recipe cards", "Staff and PINs", "Logins"]);
  await click("nav-tab-buying"); expect(text()).toContain("TEST ONLY plan an order"); expect(labels("tab-pages")).toEqual(["Plan an order", "Orders", "Invoices", "Purchase history"]);
  await click("nav-page-purchaseOrders"); expect(text()).toContain("TEST ONLY orders berts"); expect(find("nav-tab-buying").getAttribute("aria-current")).toBe("page");
  await click("location-tab-rudds"); expect(text()).toContain("TEST ONLY managers rudds");
});

test("an order waiting on the Ownership dashboard opens in its own store", async () => {
  await open({ role: "owner" }); await click("open-order"); expect(text()).toContain("TEST ONLY orders rudds po-1");
});

test("a General Manager lands on their store, with no other store on the page", async () => {
  await open({ role: "manager", position: "GM", locations: ["berts"] });
  expect(text()).toContain("TEST ONLY managers berts"); expect(find("header-title").textContent).toBe("Bert's");
  expect(container.querySelector('[data-testid^="location-tab-"]')).toBeNull(); expect(labels("main-nav")).toEqual(["Today", "Prep", "Counts", "Reports"]); expect(find("setup-pages")).toBeNull();
  expect([...find("tablet-store").options].map(o => o.textContent)).toEqual(["Any store", "Bert's only"]);
  await click("open-ai-assistant"); expect(find("sous").textContent).toBe("Bert's");
  await click("go-prep"); expect(text()).toContain("TEST ONLY prep");
  await click("nav-tab-reports"); expect(text()).toContain("TEST ONLY food cost berts no invoices page"); expect(text()).not.toContain("TEST ONLY Actual Inventory");
  expect(text()).not.toMatch(/Rudd|Papa/);
});

test("the Daily report opens from the Ownership dashboard in its own store, and is a General Manager's first report", async () => {
  await open({ role: "owner" }); expect(find("open-report")).toBeNull();   // a build without dated prep lists and counts has no such page
  mockJournal = true;
  try {
    await act(async () => root.unmount()); root = createRoot(container); await open({ role: "owner" }); await click("open-report"); expect(text()).toContain("TEST ONLY daily report rudds"); expect(labels("tab-pages")).toEqual(["Daily report", "Weekly food cost", "Sales and prep", "Food cost from counts"]);
    await click("report-link"); expect(text()).toContain("TEST ONLY food cost rudds");
    await act(async () => root.unmount()); root = createRoot(container); await open({ role: "manager", position: "GM", locations: ["berts"] }); expect(text()).toContain("TEST ONLY managers berts"); await click("nav-tab-reports"); expect(text()).toContain("TEST ONLY daily report berts"); expect(text()).toContain("with stock"); expect(labels("tab-pages")).toEqual(["Daily report", "Weekly food cost"]); expect(text()).not.toMatch(/Rudd|Papa/);
    await act(async () => root.unmount()); root = createRoot(container); await open({ role: "manager", position: "KM", locations: ["berts"] }); expect(find("nav-tab-reports")).toBeNull();
  } finally { mockJournal = false; }
});

async function signIn(user) {
  api.authLogin.mockResolvedValue({ user: { id: "TEST-ONLY", email: "someone@example.invalid", ...user }, token: "test-only" });
  await click("sign-in-email");
  await act(async () => container.querySelector("form").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
}
test("each person who signs in on the same device starts where they belong", async () => {
  api.currentSession.mockReturnValue(null); await act(async () => root.render(<App />));
  await signIn({ role: "owner", locations: [] }); expect(text()).toContain("TEST ONLY ownership"); await click("sign-out");
  await signIn({ role: "manager", position: "GM", locations: ["rudds"] }); expect(text()).toContain("TEST ONLY managers rudds"); expect(find("header-title").textContent).toBe("Rudd's"); await click("sign-out");
  await signIn({ role: "owner", locations: [] }); expect(text()).toContain("TEST ONLY ownership");
});

test("the staff screens opened by a manager offer their store only, and stay open when the look changes", async () => {
  await open({ role: "manager", position: "GM", locations: ["berts"] }); await click("open-staff-sheet"); expect(find("staff-screens").textContent).toBe("Bert's");
  find("typed").value = "half typed";
  await act(async () => { newScreensOn.mockReturnValue(false); window.dispatchEvent(new Event("test-screens-changed")); });
  expect(find("app-shell")).toBeNull(); expect(find("typed").value).toBe("half typed"); expect(find("use-new-screens")).not.toBeNull();
});

test("Refresh shows only on pages it refreshes", async () => {
  await open({ role: "owner" }); await click("location-tab-berts"); expect(find("refresh-location-data")).toBeNull(); await click("nav-tab-prep"); expect(find("refresh-location-data")).not.toBeNull();
});

test("the menu on a phone opens, closes with Escape, and closes when a page is picked", async () => {
  await open({ role: "owner" }); await click("location-tab-berts"); expect(find("menu-dialog")).toBeNull();
  await click("open-menu"); expect(find("menu-dialog").getAttribute("aria-modal")).toBe("true");
  await act(async () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }))); expect(find("menu-dialog")).toBeNull();
  await click("open-menu"); await act(async () => find("menu-dialog").querySelector('[data-testid="nav-page-logins"]').click());
  expect(find("menu-dialog")).toBeNull(); expect(text()).toContain("TEST ONLY logins");
});

test("the staff PIN page can be set to one store from the menu", async () => {
  await open({ role: "owner" });
  await act(async () => { const s = find("tablet-store"); s.value = "rudds"; s.dispatchEvent(new Event("change", { bubbles: true })); });
  expect(localStorage.getItem("jm.tabletStore")).toBe("rudds"); expect(find("tablet-store").value).toBe("rudds");
});

test("Use the old screens goes back to the full row of tabs on the same page", async () => {
  await open({ role: "owner" }); await click("location-tab-berts"); await click("nav-tab-counts"); await click("use-old-screens");
  expect(chooseOldScreens).toHaveBeenCalledWith(true);
  await act(async () => { newScreensOn.mockReturnValue(false); window.dispatchEvent(new Event("test-screens-changed")); });
  expect(find("app-shell")).toBeNull(); expect(text()).toContain("TEST ONLY Actual Inventory counts"); expect(labels("main-nav")).toEqual(expect.arrayContaining(["Dashboard", "Waste / Adjustments", "Operations"]));
});
