import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { Login } from "./Login";
import { authLogin } from "../lib/api";

jest.mock("../lib/api", () => ({ __esModule: true, authLogin: jest.fn() }));
jest.mock("../lib/newScreens", () => {
  const actual = jest.requireActual("../lib/newScreens");
  return { ...actual, get newScreensBuilt() { return !!global.testNewScreens; }, newScreensOn: () => !!global.testNewScreens && !actual.oldScreensChosen() };
});
let root, container;
beforeEach(() => { global.IS_REACT_ACT_ENVIRONMENT = true; root = createRoot(container = document.createElement("div")); document.body.appendChild(container); });
afterEach(async () => { await act(async () => root.unmount()); container.remove(); delete global.testNewScreens; localStorage.clear(); });

test("staff PIN sign-in is a full button that opens the employee sign-in", async () => {
  const onOpenStaff = jest.fn();
  await act(async () => root.render(<Login onLogin={() => {}} onOpenStaff={onOpenStaff} />));
  const button = container.querySelector('[data-testid="open-staff-pin-sign-in"]');
  expect(button.tagName).toBe("BUTTON");
  expect(button.getAttribute("type")).toBe("button");
  expect(button.textContent).toBe("Staff sign-in with PIN");
  await act(async () => button.click());
  expect(onOpenStaff).toHaveBeenCalledTimes(1);
});

test("without a staff screen there is no PIN button", async () => {
  await act(async () => root.render(<Login onLogin={() => {}} />));
  expect(container.querySelector('[data-testid="open-staff-pin-sign-in"]')).toBeNull();
});

test("pressing Sign in twice sends one try, and a refusal shows and lets them try again", async () => {
  let refuse; authLogin.mockReset(); authLogin.mockImplementation(() => new Promise((_, no) => { refuse = no; }));
  await act(async () => root.render(<Login onLogin={() => {}} />));
  const form = container.querySelector("form"), send = () => act(async () => { form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
  await send(); await send();
  expect(authLogin).toHaveBeenCalledTimes(1); expect(container.querySelector('button[type="submit"]').disabled).toBe(true);
  await act(async () => refuse({ response: { data: { detail: "Too many wrong passwords." } } }));
  expect(container.textContent).toContain("Too many wrong passwords."); expect(container.querySelector('button[type="submit"]').disabled).toBe(false);
  await send(); expect(authLogin).toHaveBeenCalledTimes(2);
});

describe("the new sign-in", () => {
  const q = id => container.querySelector(`[data-testid="${id}"]`);
  const click = id => act(async () => q(id).click());
  const render = props => act(async () => root.render(<Login onLogin={() => {}} onOpenStaff={() => {}} {...props} />));
  beforeEach(() => { global.testNewScreens = true; });

  test("is light, with two large buttons, Email and PIN, and no boxes until one is pressed", async () => {
    const onOpenStaff = jest.fn();
    await render({ onOpenStaff });
    expect(q("sign-in").getAttribute("data-jm-theme")).toBe("light");
    expect([q("sign-in-email"), q("open-staff-pin-sign-in")].map(b => [b.tagName, b.querySelector("b").textContent])).toEqual([["BUTTON", "Email"], ["BUTTON", "PIN"]]);
    expect(container.querySelector("input")).toBeNull();
    await click("open-staff-pin-sign-in");
    expect(onOpenStaff).toHaveBeenCalledTimes(1);
  });

  test("Email opens the email and password boxes, and Back returns to the two buttons", async () => {
    await render();
    await click("sign-in-email");
    expect([...container.querySelectorAll("input")].map(i => i.type)).toEqual(["email", "password"]);
    await click("sign-in-back");
    expect(q("open-staff-pin-sign-in")).not.toBeNull();
  });

  test("someone sent to use their own account lands on the email boxes with the reason", async () => {
    await render({ notice: "Manager and owner access requires your personal account." });
    expect(q("login-notice").textContent).toContain("personal account");
    expect(container.querySelector('input[type="email"]')).not.toBeNull();
  });

  test("one tablet can use the old sign-in, and come back", async () => {
    await render();
    await click("login-switch-look");
    expect(q("sign-in")).toBeNull(); expect(q("open-staff-pin-sign-in").textContent).toBe("Staff sign-in with PIN");
    await click("login-switch-look");
    expect(q("sign-in-email")).not.toBeNull();
  });
});
