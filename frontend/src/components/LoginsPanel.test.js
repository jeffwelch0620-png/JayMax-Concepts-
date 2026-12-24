import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { LoginsPanel } from "./LoginsPanel";
import * as api from "../lib/api";

jest.mock("../lib/api", () => ({ __esModule: true, currentSession: jest.fn(), listLogins: jest.fn(), createLogin: jest.fn(), setLoginAccess: jest.fn(), resetLoginPassword: jest.fn(), deleteLogin: jest.fn(), unlockLogin: jest.fn() }));
let root, container;
beforeEach(() => {
  global.IS_REACT_ACT_ENVIRONMENT = true;
  root = createRoot(container = document.createElement("div")); document.body.appendChild(container); jest.clearAllMocks();
  api.currentSession.mockReturnValue({ user: { id: "usr_owner", role: "owner" } });
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); });
const render = el => act(async () => root.render(el));
const click = el => act(async () => el.click());
const byTest = id => container.querySelector(`[data-testid="${id}"]`);
const button = text => [...container.querySelectorAll("button")].find(b => b.textContent === text);
async function input(el, value) { await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, value); el.dispatchEvent(new Event("input", { bubbles: true })); }); }
async function choose(el, value) { await act(async () => { el.value = value; el.dispatchEvent(new Event("change", { bubbles: true })); }); }

test("a new login can be given a position, which sets its access class", async () => {
  api.listLogins.mockResolvedValue([]);
  api.createLogin.mockResolvedValue({});
  await render(<LoginsPanel />);
  await input(byTest("login-add-email"), "km.berts@example.invalid");
  await input(byTest("login-add-password"), "invented-password-123");
  await choose(byTest("login-add-position"), "KM");
  expect(byTest("login-add-role")).toBeNull(); // the position decides manager / staff / owner
  await click(byTest("login-add-loc-berts"));
  await click(byTest("login-add-submit"));
  expect(api.createLogin).toHaveBeenCalledWith(expect.objectContaining({ email: "km.berts@example.invalid", position: "KM", role: "manager", locations: ["berts"] }));
});

test("an existing login's position and stores can be changed", async () => {
  api.listLogins.mockResolvedValue([{ id: "usr_1", email: "lead@example.invalid", role: "manager", locations: ["rudds"], position: null }]);
  api.setLoginAccess.mockResolvedValue({ id: "usr_1", role: "manager", position: "BPM", locations: ["berts", "rudds"] });
  await render(<LoginsPanel showToast={jest.fn()} />);
  expect(byTest("login-usr_1").textContent).toContain("manager");
  await click(byTest("login-edit-usr_1"));
  await choose(byTest("login-position-usr_1"), "BPM");
  await click([...byTest("login-access-usr_1").querySelectorAll("input[type=checkbox]")][0]); // Bert's
  await click(button("Save"));
  expect(api.setLoginAccess).toHaveBeenCalledWith("usr_1", { position: "BPM", locations: ["rudds", "berts"] });
  expect(api.listLogins).toHaveBeenCalledTimes(2);
});

test("reset password and remove work in the page, with no browser pop-up", async () => {
  const prompt = jest.spyOn(window, "prompt"), confirm = jest.spyOn(window, "confirm");
  api.listLogins.mockResolvedValue([{ id: "usr_km", email: "km.berts@example.invalid", role: "manager", position: "KM", locations: ["berts"] }]);
  api.resetLoginPassword.mockResolvedValue({ ok: true }); api.deleteLogin.mockResolvedValue({});
  const showToast = jest.fn();
  await render(<LoginsPanel showToast={showToast} />);
  await click(byTest("login-reset-usr_km"));
  await input(byTest("login-reset-input-usr_km"), "short");
  await click(byTest("login-reset-save-usr_km"));
  expect(api.resetLoginPassword).not.toHaveBeenCalled();
  expect(byTest("login-error").textContent).toContain("at least 12");
  await input(byTest("login-reset-input-usr_km"), "invented-password-456");
  await click(byTest("login-reset-save-usr_km"));
  expect(api.resetLoginPassword).toHaveBeenCalledWith("usr_km", "invented-password-456");
  expect(byTest("login-reset-form-usr_km")).toBeNull();
  expect(showToast).toHaveBeenCalledWith("Password updated");
  await click(byTest("login-delete-usr_km"));
  expect(api.deleteLogin).not.toHaveBeenCalled();     // asks first, in the page
  await click(byTest("login-delete-yes-usr_km"));
  expect(api.deleteLogin).toHaveBeenCalledWith("usr_km");
  expect(prompt).not.toHaveBeenCalled(); expect(confirm).not.toHaveBeenCalled();
  prompt.mockRestore(); confirm.mockRestore();
});

test("one password reset at a time: the form locks while it saves", async () => {
  let finish; api.resetLoginPassword.mockImplementation(() => new Promise(r => { finish = r; }));
  api.listLogins.mockResolvedValue([{ id: "usr_a", email: "a@example.invalid", role: "manager", locations: ["berts"] }, { id: "usr_b", email: "b@example.invalid", role: "manager", locations: ["berts"] }]);
  await render(<LoginsPanel />);
  await click(byTest("login-reset-usr_a"));
  await input(byTest("login-reset-input-usr_a"), "invented-password-789");
  await click(byTest("login-reset-save-usr_a"));
  expect(byTest("login-reset-save-usr_a").disabled).toBe(true);
  expect(byTest("login-reset-usr_b").disabled).toBe(true);           // can't open another login's form meanwhile
  await click(byTest("login-reset-save-usr_a"));
  expect(api.resetLoginPassword).toHaveBeenCalledTimes(1);
  await act(async () => finish({ ok: true }));
  expect(byTest("login-reset-form-usr_a")).toBeNull();
  expect(byTest("login-reset-usr_b").disabled).toBe(false);
});

test("a store login takes one store: picking another replaces it", async () => {
  api.listLogins.mockResolvedValue([]); api.createLogin.mockResolvedValue({});
  await render(<LoginsPanel />);
  await input(byTest("login-add-email"), "gm@example.invalid"); await input(byTest("login-add-password"), "invented-password-123");
  await choose(byTest("login-add-position"), "GM");
  expect(byTest("login-add-loc-berts").type).toBe("radio");
  await click(byTest("login-add-loc-berts")); await click(byTest("login-add-loc-rudds")); await click(byTest("login-add-submit"));
  expect(api.createLogin).toHaveBeenCalledWith(expect.objectContaining({ position: "GM", locations: ["rudds"] }));
});

test("a login that held two stores can't be saved as a one-store manager until one is picked", async () => {
  api.listLogins.mockResolvedValue([{ id: "usr_2", email: "two@example.invalid", role: "manager", locations: ["berts", "rudds"], position: "BPM" }]);
  api.setLoginAccess.mockResolvedValue({});
  await render(<LoginsPanel />);
  await click(byTest("login-edit-usr_2")); await choose(byTest("login-position-usr_2"), "KM"); await click(button("Save"));
  expect(api.setLoginAccess).not.toHaveBeenCalled(); expect(byTest("login-access-usr_2").textContent).toContain("Pick the one store this login works at");
  await click(byTest("login-stores-usr_2-berts")); await click(button("Save"));
  expect(api.setLoginAccess).toHaveBeenCalledWith("usr_2", { position: "KM", locations: ["berts"] });
});

test("a locked login says until when and an owner unlocks it; a lock that ran out isn't shown", async () => {
  const login = (id, lockedUntil) => ({ id, email: `${id}@example.invalid`, role: "manager", locations: ["berts"], ...(lockedUntil ? { lockedUntil } : {}) });
  const soon = new Date(Date.now() + 6e5).toISOString(), past = new Date(Date.now() - 6e4).toISOString();
  api.listLogins.mockResolvedValueOnce([login("usr_a", soon), login("usr_b", past), login("usr_c")]).mockResolvedValue([login("usr_a"), login("usr_b"), login("usr_c")]);
  api.unlockLogin.mockResolvedValue({ ok: true });
  const showToast = jest.fn();
  await render(<LoginsPanel showToast={showToast} />);
  expect(byTest("login-usr_a").textContent).toContain("Locked until");
  for (const id of ["usr_b", "usr_c"]) { expect(byTest(`login-${id}`).textContent).not.toContain("Locked until"); expect(byTest(`login-unlock-${id}`)).toBeNull(); }
  await click(byTest("login-unlock-usr_a"));
  expect(api.unlockLogin).toHaveBeenCalledWith("usr_a");
  expect(byTest("login-unlock-usr_a")).toBeNull();
  expect(showToast).toHaveBeenCalledWith("usr_a@example.invalid can sign in again");
});

test("Refresh shows a lock that came after the page opened", async () => {
  const login = { id: "usr_a", email: "a@example.invalid", role: "manager", locations: ["berts"] };
  api.listLogins.mockResolvedValueOnce([login]).mockResolvedValue([{ ...login, lockedUntil: new Date(Date.now() + 6e5).toISOString() }]);
  await render(<LoginsPanel />);
  expect(byTest("login-unlock-usr_a")).toBeNull();
  await click(byTest("login-refresh"));
  expect(byTest("login-unlock-usr_a")).not.toBeNull();
});

test("a late answer never replaces a newer list, and a failed Refresh keeps the list", async () => {
  const login = { id: "usr_a", email: "a@example.invalid", role: "manager", locations: ["berts"] }, locked = { ...login, lockedUntil: new Date(Date.now() + 6e5).toISOString() };
  let late; api.listLogins.mockResolvedValueOnce([locked]).mockImplementationOnce(() => new Promise(r => { late = r; })).mockResolvedValueOnce([login]).mockRejectedValue(new Error("Network Error"));
  api.unlockLogin.mockResolvedValue({ ok: true });
  await render(<LoginsPanel />);
  await click(byTest("login-refresh")); await click(byTest("login-unlock-usr_a"));
  await act(async () => late([locked]));
  expect(byTest("login-unlock-usr_a")).toBeNull();
  await click(byTest("login-refresh"));
  expect(byTest("login-usr_a")).not.toBeNull(); expect(byTest("login-error").textContent).toContain("Couldn't load logins");
});

test("an unlock that failed says so and keeps the button", async () => {
  api.listLogins.mockResolvedValue([{ id: "usr_a", email: "a@example.invalid", role: "manager", locations: ["berts"], lockedUntil: new Date(Date.now() + 6e5).toISOString() }]);
  api.unlockLogin.mockRejectedValue({ response: { data: { detail: "Sign-in could not be checked. Try again shortly." } } });
  await render(<LoginsPanel />);
  await click(byTest("login-unlock-usr_a"));
  expect(byTest("login-error").textContent).toContain("Try again shortly");
  expect(byTest("login-unlock-usr_a").disabled).toBe(false);
});
