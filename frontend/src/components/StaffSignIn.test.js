import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { StaffSignIn } from "./StaffSignIn";
import * as api from "../lib/api";

jest.mock("../lib/api", () => ({ __esModule: true, rememberedStaff: jest.fn(), rememberStaff: jest.fn(), staffSignInNames: jest.fn(), staffSignIn: jest.fn(), keepStaffSession: jest.fn() }));
let root, container;
beforeEach(() => {
  jest.useFakeTimers(); global.IS_REACT_ACT_ENVIRONMENT = true;
  root = createRoot(container = document.createElement("div")); document.body.appendChild(container); jest.clearAllMocks();
  api.rememberedStaff.mockReturnValue(null);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); jest.useRealTimers(); });
const render = el => act(async () => root.render(el));
const q = id => container.querySelector(`[data-testid="${id}"]`);
async function type(id, value) {
  const el = q(id);
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
  await act(async () => { setter.call(el, value); el.dispatchEvent(new Event("input", { bubbles: true })); });
}
const click = id => act(async () => q(id).click());
const settle = () => act(async () => { jest.advanceTimersByTime(250); await Promise.resolve(); });

test("names appear from 2 letters and an employee signs in with their PIN", async () => {
  api.staffSignInNames.mockResolvedValue([{ id: "m-a", name: "Invented cook A" }]);
  api.staffSignIn.mockResolvedValue({ token: "t", staff_member_id: "m-a", name: "Invented cook A" });
  const onSignedIn = jest.fn();
  await render(<StaffSignIn rid="berts" setRid={() => {}} onSignedIn={onSignedIn} />);
  await type("staff-name-entry", "i"); await settle();
  expect(api.staffSignInNames).not.toHaveBeenCalled();             // the roster is never listed
  await type("staff-name-entry", "in"); await settle();
  expect(api.staffSignInNames).toHaveBeenCalledWith("berts", "in");
  await click("staff-name-m-a");
  await click("staff-remember-me");
  await type("staff-pin-entry", "7350");
  await click("staff-sign-in-button");
  expect(api.staffSignIn).toHaveBeenCalledWith("berts", { staff_member_id: "m-a", pin: "7350" });
  expect(api.rememberStaff).toHaveBeenCalledWith("berts", { id: "m-a", name: "Invented cook A" });
  expect(onSignedIn).toHaveBeenCalled();
});

test("a first PIN is replaced before signing in", async () => {
  api.rememberedStaff.mockReturnValue({ rid: "berts", id: "m-a", name: "Invented cook A" });
  api.staffSignIn
    .mockRejectedValueOnce({ response: { status: 409, data: { detail: { code: "pin_change_required", message: "Choose your own PIN" } } } })
    .mockResolvedValueOnce({ token: "t", staff_member_id: "m-a", name: "Invented cook A" });
  const onSignedIn = jest.fn();
  await render(<StaffSignIn rid="berts" setRid={() => {}} onSignedIn={onSignedIn} />);
  expect(q("staff-sign-in-name").textContent).toContain("Invented cook A");   // remembered: no typing
  await type("staff-pin-entry", "4821");
  await click("staff-sign-in-button");
  expect(q("staff-new-pin")).not.toBeNull();
  await type("staff-new-pin-entry", "7350"); await type("staff-new-pin-confirm", "7351");
  await click("staff-sign-in-button");
  expect(q("staff-error").textContent).toContain("don't match");
  await type("staff-new-pin-confirm", "7350");
  await click("staff-sign-in-button");
  expect(api.staffSignIn).toHaveBeenLastCalledWith("berts", { staff_member_id: "m-a", pin: "4821", new_pin: "7350" });
  expect(onSignedIn).toHaveBeenCalled();
});

test("a wrong PIN or a lockout shows the server's message, and Not you? forgets the name", async () => {
  api.rememberedStaff.mockReturnValue({ rid: "berts", id: "m-a", name: "Invented cook A" });
  api.staffSignIn.mockRejectedValue({ response: { status: 423, data: { detail: "Too many wrong PINs. Try again after 14:30, or ask a manager to unlock you." } } });
  await render(<StaffSignIn rid="berts" setRid={() => {}} onSignedIn={() => {}} />);
  await type("staff-pin-entry", "1111");
  await click("staff-sign-in-button");
  expect(q("staff-error").textContent).toContain("ask a manager to unlock");
  expect(q("staff-pin-entry").value).toBe("");
  await click("staff-not-me");
  expect(api.rememberStaff).toHaveBeenCalledWith("berts", null);
  expect(q("staff-name-entry")).not.toBeNull();
  expect(q("staff-pin-entry")).toBeNull();   // no name picked, so no PIN box to mis-tap
});

test("a sign-in abandoned with Not you? never keeps or uses its session", async () => {
  api.rememberedStaff.mockReturnValue({ rid: "berts", id: "m-a", name: "Invented cook A" });
  let finish;
  api.staffSignIn.mockReturnValue(new Promise(r => { finish = r; }));
  const onSignedIn = jest.fn();
  await render(<StaffSignIn rid="berts" setRid={() => {}} onSignedIn={onSignedIn} />);
  await type("staff-pin-entry", "7350");
  await click("staff-sign-in-button");
  await click("staff-sign-in-button");                                // a second tap while pending is ignored
  expect(api.staffSignIn).toHaveBeenCalledTimes(1);
  await click("staff-not-me");
  await act(async () => finish({ token: "t", staff_member_id: "m-a", name: "Invented cook A", rid: "berts" }));
  expect(api.keepStaffSession).not.toHaveBeenCalled();
  expect(onSignedIn).not.toHaveBeenCalled();
});

test("changing stores while a sign-in is pending lets the employee sign in at the new store", async () => {
  api.rememberedStaff.mockReturnValue({ rid: "berts", id: "m-a", name: "Invented cook A" });
  let finish;
  api.staffSignIn.mockReturnValueOnce(new Promise(r => { finish = r; }));
  await render(<StaffSignIn rid="berts" setRid={() => {}} onSignedIn={() => {}} />);
  await type("staff-pin-entry", "7350");
  await click("staff-sign-in-button");
  expect(q("staff-sign-in-button").disabled).toBe(true);
  await render(<StaffSignIn rid="rudds" setRid={() => {}} onSignedIn={() => {}} />);
  expect(q("staff-sign-in-button").disabled).toBe(false);
  await act(async () => finish({ token: "t", staff_member_id: "m-a", name: "Invented cook A", rid: "berts" }));
  expect(q("staff-sign-in-button").disabled).toBe(false);
  expect(api.keepStaffSession).not.toHaveBeenCalled();
});

test("the name dropdown opens as they type, arrow keys and Enter pick a name, and no match says so", async () => {
  api.staffSignInNames.mockImplementation((rid, q) => Promise.resolve(q === "inv" ? [{ id: "m-a", name: "Invented cook A" }, { id: "m-b", name: "Invented cook B" }] : []));
  await render(<StaffSignIn rid="rudds" setRid={() => {}} onSignedIn={() => {}} />);
  await type("staff-name-entry", "i");
  expect(q("staff-name-hint")).not.toBeNull();
  await type("staff-name-entry", "inv"); await settle();
  const box = q("staff-name-entry");
  expect(box.getAttribute("role")).toBe("combobox");
  expect(box.getAttribute("aria-expanded")).toBe("true");
  expect([...q("staff-name-matches").querySelectorAll('[role="option"]')].map(o => o.textContent)).toEqual(["Invented cook A", "Invented cook B"]);
  const key = k => act(async () => box.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true })));
  await key("ArrowDown"); await key("ArrowDown");
  expect(box.getAttribute("aria-activedescendant")).toBe("staff-name-option-m-b");
  await key("Enter");
  expect(q("staff-sign-in-name").textContent).toContain("Invented cook B");
  expect(q("staff-pin-entry")).not.toBeNull();
  await click("staff-not-me");
  await type("staff-name-entry", "zz"); await settle();
  expect(q("staff-name-matches")).toBeNull();
  expect(q("staff-name-none").textContent).toContain("No one at this store matches");
});

test("Escape closes the dropdown without saying no one matches, and an arrow key reopens it", async () => {
  api.staffSignInNames.mockResolvedValue([{ id: "m-a", name: "Invented cook A" }]);
  await render(<StaffSignIn rid="berts" setRid={() => {}} onSignedIn={() => {}} />);
  await type("staff-name-entry", "inv"); await settle();
  const box = q("staff-name-entry");
  const key = k => act(async () => box.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true })));
  await key("Escape");
  expect(q("staff-name-matches")).toBeNull();
  expect(q("staff-name-none")).toBeNull();
  expect(box.getAttribute("aria-expanded")).toBe("false");
  await key("Enter");
  expect(q("staff-sign-in-name")).toBeNull();                // Enter on a closed dropdown picks nothing
  await key("ArrowDown");
  expect(q("staff-name-matches")).not.toBeNull();
  expect(box.getAttribute("aria-activedescendant")).toBe("staff-name-option-m-a");
  await key("Enter");
  expect(q("staff-sign-in-name").textContent).toContain("Invented cook A");
});

test("new lookup results clear a highlight left from the earlier list, so Enter never picks nothing", async () => {
  let second;
  api.staffSignInNames
    .mockResolvedValueOnce([{ id: "m-a", name: "Invented cook A" }, { id: "m-b", name: "Invented cook B" }, { id: "m-c", name: "Invented cook C" }])
    .mockReturnValueOnce(new Promise(r => { second = r; }));
  await render(<StaffSignIn rid="berts" setRid={() => {}} onSignedIn={() => {}} />);
  await type("staff-name-entry", "inv"); await settle();
  const box = q("staff-name-entry");
  const key = k => act(async () => box.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true })));
  await type("staff-name-entry", "invented c"); await settle();   // second lookup pending
  await key("ArrowDown"); await key("ArrowDown"); await key("ArrowDown");   // highlight the 3rd of the old list
  expect(box.getAttribute("aria-activedescendant")).toBe("staff-name-option-m-c");
  await act(async () => second([{ id: "m-c", name: "Invented cook C" }]));
  expect(box.getAttribute("aria-activedescendant")).toBeNull();
  await key("Enter");                                              // one match: Enter picks it
  expect(q("staff-sign-in-name").textContent).toContain("Invented cook C");
  expect(q("staff-pin-entry")).not.toBeNull();
});

test("a refused name lookup says so instead of showing no names", async () => {
  api.staffSignInNames.mockRejectedValue({ response: { status: 429, data: { detail: "Too many name lookups. Wait a minute and try again." } } });
  await render(<StaffSignIn rid="berts" setRid={() => {}} onSignedIn={() => {}} />);
  await type("staff-name-entry", "in"); await settle();
  expect(q("staff-error").textContent).toBe("Too many name lookups. Wait a minute and try again.");
  api.staffSignInNames.mockResolvedValue([{ id: "m-a", name: "Invented cook A" }]);   // the next lookup that works clears it
  await type("staff-name-entry", "inv"); await settle();
  expect(q("staff-error")).toBeNull();
  expect(q("staff-name-m-a")).not.toBeNull();
});
