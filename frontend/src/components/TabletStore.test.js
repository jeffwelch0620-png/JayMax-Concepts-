import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { StaffSignIn } from "./StaffSignIn";
import { offeredStores, setTabletStore, tabletStore } from "../lib/tabletStore";
jest.mock("../lib/api", () => ({ __esModule: true, rememberedStaff: () => null, rememberStaff: jest.fn(), staffSignInNames: jest.fn(), staffSignIn: jest.fn(), keepStaffSession: jest.fn() }));

let root, container;
beforeEach(() => { global.IS_REACT_ACT_ENVIRONMENT = true; localStorage.clear(); root = createRoot(container = document.createElement("div")); document.body.appendChild(container); });
afterEach(async () => { await act(async () => root.unmount()); container.remove(); });
const render = rid => act(async () => root.render(<StaffSignIn rid={rid} setRid={() => {}} onSignedIn={() => {}} large />));
const stores = () => [...container.querySelectorAll('[data-testid^="staff-store-"]')].map(b => b.textContent);

test("a device with no store set offers all three", async () => {
  await render(""); expect(stores()).toEqual(["Bert's", "Rudd's", "Papa Leoni's"]);
});

test("a device set to one store shows that store and no other", async () => {
  expect(setTabletStore("rudds")).toBe(true); await render(tabletStore());
  expect(stores()).toEqual([]); expect(container.querySelector('[data-testid="staff-only-store"]').textContent).toBe("Rudd's"); expect(container.textContent).not.toMatch(/Bert|Papa/);
});

test("a manager who opens it from the app is offered their own store, whatever the device is set to", () => {
  const berts = [{ id: "berts", short: "Bert's" }]; setTabletStore("rudds");
  expect(offeredStores(berts)).toEqual(berts); expect(offeredStores([...berts, { id: "rudds", short: "Rudd's" }]).map(s => s.id)).toEqual(["rudds"]);
});

test("a store this app doesn't have is ignored, and clearing goes back to any store", () => {
  localStorage.setItem("jm.tabletStore", "nowhere"); expect(tabletStore()).toBe("");
  setTabletStore("berts"); expect(setTabletStore("")).toBe(true); expect(tabletStore()).toBe("");
});
