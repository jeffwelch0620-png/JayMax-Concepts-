import React, { act } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import * as api from "./lib/api";
import { useStoreState } from "./lib/useStoreState";
import { overviewTestOwner as owner } from "./testFixtures/managerOverview";
// The prep list, Bulk and Approvals in the new menu, and where each link on the store dashboard lands.
jest.mock("./lib/api", () => ({ __esModule: true, currentSession: jest.fn(), authLogout: jest.fn(), actualInventoryEnabled: true, prepExecutionEnabled: true, prepDayTasksEnabled: true, nativePurchasesEnabled: true, orderWorkflowEnabled: true, prepObservationsEnabled: true, SESSION_EXPIRED_EVENT: "test-expired" }));
jest.mock("./lib/newScreens", () => ({ newScreensBuilt: true, newScreensOn: () => true, chooseOldScreens: jest.fn(), oldScreensChosen: () => false, SCREENS_CHANGED_EVENT: "test-screens-changed" }));
jest.mock("./lib/useStoreState", () => ({ useStoreState: jest.fn() }));
jest.mock("./components/AiAssistant", () => ({ AiAssistant: () => null }));
jest.mock("./components/ManagersPage", () => ({ ManagersPage: p => <div>TEST ONLY dashboard{[["daily"], ["bulk"], ["daily", "count"], ["daily", "accept"], ["bulk", "sheet"]].map(([track, sub]) => <button key={`${track}-${sub}`} data-testid={`go-${track}-${sub || "list"}`} onClick={() => p.onOpenPrep({ rid: p.rid, day: "2026-12-22", track, ...(sub ? { sub } : {}) })}>go</button>)}</div> }));
jest.mock("./components/PrepTab", () => ({ PrepTab: p => <p>TEST ONLY old prep {String(p.tools)} {p.initialContext?.sub}</p> }));
jest.mock("./components/PrepListPage", () => ({ PrepListPage: p => <p>TEST ONLY list {p.rid} {p.initialContext?.day} {p.initialContext?.track}</p> }));
jest.mock("./components/BulkPage", () => ({ BulkPage: p => <p>TEST ONLY bulk {p.rid} {p.initialDay}</p> }));
jest.mock("./components/ApprovalsPage", () => ({ ApprovalsPage: p => <p>TEST ONLY approvals {p.rid}</p> }));
jest.mock("./components/StockPage", () => ({ StockPage: p => <p>TEST ONLY stock {p.rid}</p> }));
jest.mock("./components/StationsPage", () => ({ StationsPage: p => <p>TEST ONLY stations {p.rid} {p.user.position}</p> }));
jest.mock("./components/NightCountPage", () => ({ NightCountPage: p => <p>TEST ONLY night count {p.rid} {p.initialDay}</p> }));
jest.mock("./components/ItemCountPage", () => ({ ItemCountPage: p => <p>TEST ONLY item count {p.rid}</p> }));
jest.mock("./components/ActualInventoryTab", () => ({ ActualInventoryTab: () => <p>TEST ONLY old counts</p> }));
jest.mock("./components/ItemsPage", () => ({ ItemsPage: p => <p>TEST ONLY items {p.rid} {p.user.role}</p> }));
jest.mock("./components/PrepItemsPage", () => ({ PrepItemsPage: p => <p>TEST ONLY prep items {p.rid}</p> }));
jest.mock("./components/StaffPage", () => ({ StaffPage: p => <p>TEST ONLY staff {p.rid} {p.user.position}</p> }));
jest.mock("./components/StoreSetupPage", () => ({ StoreSetupPage: p => <button data-testid="to-stations" onClick={() => p.onOpen("stations")}>TEST ONLY store setup {p.rid}</button> }));
jest.mock("./components/OrderPlanPage", () => ({ OrderPlanPage: p => <button data-testid="made" onClick={() => p.onMade("po-9")}>TEST ONLY plan {p.rid}</button> }));
jest.mock("./components/OrdersPage", () => ({ OrdersPage: p => <button data-testid="to-invoices" onClick={() => p.onOpen("invoices")}>TEST ONLY orders {p.rid} {p.user.position} {p.focusOrder?.id || "none"}</button> }));
jest.mock("./components/InvoicesPage", () => ({ InvoicesPage: p => <p>TEST ONLY invoices {p.rid} {p.actorId} {p.focus ? "one pack" : "all"}</p> }));
jest.mock("./components/PurchaseHistoryPage", () => ({ PurchaseHistoryPage: p => <p>TEST ONLY bought {p.rid}</p> }));
jest.mock("./components/OrderTab", () => ({ OrderTab: () => <p>TEST ONLY old order</p> }));
jest.mock("./components/InvoicesTab", () => ({ InvoicesTab: () => <p>TEST ONLY old invoices</p> }));
jest.mock("./components/SetupTab", () => ({ SetupTab: p => <button data-testid="check-pack" onClick={() => p.onVerifySupplier({ itemCode: "a", skuId: "b" })}>TEST ONLY old setup {String(p.tools)}</button> }));
let root, container;
const text = () => container.textContent, find = id => container.querySelector(`[data-testid="${id}"]`), click = id => act(async () => find(id).click());
beforeEach(() => { global.IS_REACT_ACT_ENVIRONMENT = true; useStoreState.mockImplementation((loc, session, initial) => ({ state: initial, isCurrent: () => true, refresh: jest.fn() })); root = createRoot(container = document.createElement("div")); document.body.appendChild(container); });
afterEach(async () => { await act(async () => root.unmount()); container.remove(); });
async function open(user) { api.currentSession.mockReturnValue({ user: { ...owner, ...user } }); await act(async () => root.render(<App />)); }
const gm = { role: "manager", position: "GM", locations: ["berts"] };

test("each link on the store dashboard opens the page that has that work", async () => {
  await open(gm);
  for (const [id, page] of [["daily-list", "TEST ONLY list berts 2026-12-22 daily"], ["bulk-list", "TEST ONLY bulk berts 2026-12-22"], ["bulk-sheet", "TEST ONLY bulk berts 2026-12-22"], ["daily-accept", "TEST ONLY approvals berts"], ["daily-count", "TEST ONLY night count berts 2026-12-22"]]) {
    await click(`go-${id}`); expect(text()).toContain(page); await click("nav-tab-today");
  }
});
test("Prep has the list, Bulk and the pages not rebuilt yet, opened fresh from the menu", async () => {
  await open(gm); await click("go-daily-list"); await click("nav-tab-prep"); expect(text()).toContain("TEST ONLY list berts  "); await click("nav-page-bulk"); expect(text()).toContain("TEST ONLY bulk berts"); await click("nav-page-prepMore"); expect(text()).toContain("TEST ONLY old prep true");
});
test("stock and stations sit under Prep, and Counts has the nightly count first and the item count next to it", async () => {
  await open(gm); await click("nav-tab-prep"); await click("nav-page-stock"); expect(text()).toContain("TEST ONLY stock berts"); await click("nav-page-stations"); expect(text()).toContain("TEST ONLY stations berts GM");
  await click("nav-tab-counts"); expect(text()).toContain("TEST ONLY night count berts"); await click("nav-page-counts"); expect(text()).toContain("TEST ONLY item count berts"); expect(text()).not.toContain("old counts");
});
test("a build without counts and batches of its own leaves those two pages out, and a count link opens the old page", async () => {
  api.prepObservationsEnabled = false; try { await open(gm); await click("go-daily-count"); expect(text()).toContain("TEST ONLY old prep true count"); expect(find("nav-page-stock")).toBeNull(); await click("nav-tab-counts"); expect(text()).toContain("TEST ONLY item count"); expect(find("nav-page-nightCount")).toBeNull(); } finally { api.prepObservationsEnabled = true; }
});
test("a staff login keeps the prep page it has", async () => { await open({ role: "staff", position: "LC-PRP", locations: ["berts"] }); expect(text()).toContain("TEST ONLY old prep false"); expect(find("nav-page-bulk")).toBeNull(); });
test("Setup has a page each for items, prep items, staff and the store, and the rest of the old page under More setup", async () => {
  await open({ role: "owner" }); await click("location-tab-berts"); for (const [id, page] of [["setup", "TEST ONLY items berts owner"], ["prepItems", "TEST ONLY prep items berts"], ["team", "TEST ONLY staff berts"], ["storeSetup", "TEST ONLY store setup berts"], ["setupMore", "TEST ONLY old setup true"]]) { await click(`nav-page-${id}`); expect(text()).toContain(page); }
  await click("nav-page-storeSetup"); await click("to-stations"); expect(text()).toContain("TEST ONLY stations berts");
});
test("a General Manager opens items and staff, and none of the pages that change a store", async () => {
  await open(gm); await click("nav-page-setup"); expect(text()).toContain("TEST ONLY items berts manager"); await click("nav-page-team"); expect(text()).toContain("TEST ONLY staff berts GM"); for (const id of ["prepItems", "storeSetup", "setupMore"]) expect(find(`nav-page-${id}`)).toBeNull();
});
test("Buying has a page each for planning, orders, invoices and history, and a new draft opens under Orders once", async () => {
  await open(gm); await click("nav-tab-buying"); expect(text()).toContain("TEST ONLY plan berts"); await click("made"); expect(text()).toContain("TEST ONLY orders berts GM po-9"); await click("to-invoices"); expect(text()).toContain(`TEST ONLY invoices berts ${owner.id} all`); await click("nav-page-history"); expect(text()).toContain("TEST ONLY bought berts"); await click("nav-page-purchaseOrders"); expect(text()).toContain("TEST ONLY orders berts GM none");
});
test("a supplier's pack opened from Setup lands on Invoices at that pack, and the menu opens it plain after", async () => { await open({ role: "owner" }); await click("location-tab-berts"); await click("nav-page-setupMore"); await click("check-pack"); expect(text()).toContain("one pack"); await click("nav-tab-prep"); await click("nav-tab-buying"); await click("nav-page-invoices"); expect(text()).toContain(`${owner.id} all`); });
test("a build without the order or invoice records gives a manager no Buying, and an owner the old pages", async () => {
  api.orderWorkflowEnabled = api.nativePurchasesEnabled = false; try { await open(gm); expect(find("nav-tab-buying")).toBeNull(); await act(async () => root.unmount()); root = createRoot(container); await open({ role: "owner" }); await click("location-tab-berts"); await click("nav-tab-buying"); expect(text()).toContain("TEST ONLY old order"); await click("nav-page-invoices"); expect(text()).toContain("TEST ONLY old invoices"); } finally { api.orderWorkflowEnabled = api.nativePurchasesEnabled = true; }
});
test("a shift leader has no Buying", async () => { await open({ ...gm, position: "SL-BOH" }); expect(find("nav-tab-buying")).toBeNull(); });
