import React, { act } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import * as api from "./lib/api";
import { newScreensOn } from "./lib/newScreens";
import { useStoreState } from "./lib/useStoreState";
import { overviewTestOwner as owner } from "./testFixtures/managerOverview";
jest.mock("./lib/api", () => ({ currentSession: jest.fn(), actualInventoryEnabled: true, prepExecutionEnabled: true, SESSION_EXPIRED_EVENT: "test-expired" }));
jest.mock("./lib/newScreens", () => ({ newScreensBuilt: true, newScreensOn: jest.fn(), chooseOldScreens: jest.fn(), oldScreensChosen: () => false, SCREENS_CHANGED_EVENT: "test-screens-changed" }));
jest.mock("./lib/useStoreState", () => ({ useStoreState: jest.fn() }));
jest.mock("./components/AiAssistant", () => ({ AiAssistant: () => null }));
jest.mock("./components/OwnerDashboard", () => ({ OwnerDashboard: () => <p>Owner group</p> }));
jest.mock("./components/ActualInventoryTab", () => ({ ActualInventoryTab: props => <p>TEST ONLY Actual Inventory {props.view || "counts"}</p> }));
jest.mock("./components/ManagersPage", () => ({ ManagersPage: props => <p>TEST ONLY managers {props.rid}</p> }));
jest.mock("./components/PrepTab", () => ({ PrepTab: () => <p>TEST ONLY prep</p> }));

let root, container;
const find = id => container.querySelector(`[data-testid="${id}"]`);
const click = id => act(async () => find(id).click());
const labels = id => [...(find(id)?.querySelectorAll("button") || [])].map(b => b.textContent);
beforeEach(() => {
  global.IS_REACT_ACT_ENVIRONMENT = true; newScreensOn.mockReturnValue(true);
  useStoreState.mockImplementation((loc, session, initial) => ({ state: initial, isCurrent: () => true }));
  root = createRoot(container = document.createElement("div")); document.body.appendChild(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); });
async function open(user) { api.currentSession.mockReturnValue({ user: { ...owner, ...user } }); await act(async () => root.render(<App />)); if (user.role === "owner") await click("location-tab-berts"); }

test("an owner lands on Managers with three daily tabs, and every other tab opens under Back office", async () => {
  await open({ role: "owner" });
  expect(labels("main-nav")).toEqual(["Managers", "Prep", "Enter Counts", "Back office"]); expect(container.textContent).toContain("TEST ONLY managers berts");
  expect(find("back-office-nav")).toBeNull(); await click("nav-back-office");
  const inBack = labels("back-office-nav");
  await act(async () => { newScreensOn.mockReturnValue(false); window.dispatchEvent(new Event("test-screens-changed")); });   // back to the old screens
  expect(container.textContent).toContain("TEST ONLY managers berts");   // the page being switched stays
  const before = labels("main-nav"); expect(find("nav-back-office")).toBeNull();
  expect([...inBack, "Managers", "Prep", "Enter Counts"].sort()).toEqual(before.sort());
});

test("the group stays open on one of its pages and closes on a daily page", async () => {
  await open({ role: "owner" }); await click("nav-back-office"); await click("nav-tab-dashboard");
  expect(container.textContent).toContain("Actual Inventory report"); expect(find("nav-back-office").getAttribute("aria-expanded")).toBe("true");
  await click("nav-tab-prep"); expect(container.textContent).toContain("TEST ONLY prep"); expect(find("back-office-nav")).toBeNull();
});

test("a General Manager's three trial tabs don't change", async () => {
  await open({ role: "manager", position: "GM" }); expect(labels("main-nav")).toEqual(["Managers", "Prep", "Enter Counts"]);
});
