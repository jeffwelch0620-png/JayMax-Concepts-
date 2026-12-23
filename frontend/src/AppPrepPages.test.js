import React, { act } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import * as api from "./lib/api";
import { useStoreState } from "./lib/useStoreState";
import { overviewTestOwner as owner } from "./testFixtures/managerOverview";
// The prep list, Bulk and Approvals in the new menu, and where each link on the store dashboard lands.
jest.mock("./lib/api", () => ({ currentSession: jest.fn(), authLogout: jest.fn(), actualInventoryEnabled: true, prepExecutionEnabled: true, prepDayTasksEnabled: true, nativePurchasesEnabled: true, SESSION_EXPIRED_EVENT: "test-expired" }));
jest.mock("./lib/newScreens", () => ({ newScreensBuilt: true, newScreensOn: () => true, chooseOldScreens: jest.fn(), oldScreensChosen: () => false, SCREENS_CHANGED_EVENT: "test-screens-changed" }));
jest.mock("./lib/useStoreState", () => ({ useStoreState: jest.fn() }));
jest.mock("./components/AiAssistant", () => ({ AiAssistant: () => null }));
jest.mock("./components/ManagersPage", () => ({ ManagersPage: p => <div>TEST ONLY dashboard{[["daily"], ["bulk"], ["daily", "count"], ["daily", "accept"], ["bulk", "sheet"]].map(([track, sub]) => <button key={`${track}-${sub}`} data-testid={`go-${track}-${sub || "list"}`} onClick={() => p.onOpenPrep({ rid: p.rid, day: "2026-12-22", track, ...(sub ? { sub } : {}) })}>go</button>)}</div> }));
jest.mock("./components/PrepTab", () => ({ PrepTab: p => <p>TEST ONLY old prep {String(p.tools)} {p.initialContext?.sub}</p> }));
jest.mock("./components/PrepListPage", () => ({ PrepListPage: p => <p>TEST ONLY list {p.rid} {p.initialContext?.day} {p.initialContext?.track}</p> }));
jest.mock("./components/BulkPage", () => ({ BulkPage: p => <p>TEST ONLY bulk {p.rid} {p.initialDay}</p> }));
jest.mock("./components/ApprovalsPage", () => ({ ApprovalsPage: p => <p>TEST ONLY approvals {p.rid}</p> }));
let root, container;
const text = () => container.textContent, find = id => container.querySelector(`[data-testid="${id}"]`), click = id => act(async () => find(id).click());
beforeEach(() => { global.IS_REACT_ACT_ENVIRONMENT = true; useStoreState.mockImplementation((loc, session, initial) => ({ state: initial, isCurrent: () => true, refresh: jest.fn() })); root = createRoot(container = document.createElement("div")); document.body.appendChild(container); });
afterEach(async () => { await act(async () => root.unmount()); container.remove(); });
async function open(user) { api.currentSession.mockReturnValue({ user: { ...owner, ...user } }); await act(async () => root.render(<App />)); }
const gm = { role: "manager", position: "GM", locations: ["berts"] };

test("each link on the store dashboard opens the page that has that work", async () => {
  await open(gm);
  for (const [id, page] of [["daily-list", "TEST ONLY list berts 2026-12-22 daily"], ["bulk-list", "TEST ONLY bulk berts 2026-12-22"], ["bulk-sheet", "TEST ONLY bulk berts 2026-12-22"], ["daily-accept", "TEST ONLY approvals berts"], ["daily-count", "TEST ONLY old prep true count"]]) {
    await click(`go-${id}`); expect(text()).toContain(page); await click("nav-tab-today");
  }
});
test("Prep has the list, Bulk and the pages not rebuilt yet, opened fresh from the menu", async () => {
  await open(gm); await click("go-daily-list"); await click("nav-tab-prep"); expect(text()).toContain("TEST ONLY list berts  "); await click("nav-page-bulk"); expect(text()).toContain("TEST ONLY bulk berts"); await click("nav-page-prepMore"); expect(text()).toContain("TEST ONLY old prep true");
});
test("a staff login keeps the prep page it has", async () => { await open({ role: "staff", position: "LC-PRP", locations: ["berts"] }); expect(text()).toContain("TEST ONLY old prep false"); expect(find("nav-page-bulk")).toBeNull(); });
