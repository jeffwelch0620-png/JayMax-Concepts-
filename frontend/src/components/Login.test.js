import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { Login } from "./Login";

jest.mock("../lib/api", () => ({ __esModule: true, authLogin: jest.fn() }));
let root, container;
beforeEach(() => { global.IS_REACT_ACT_ENVIRONMENT = true; root = createRoot(container = document.createElement("div")); document.body.appendChild(container); });
afterEach(async () => { await act(async () => root.unmount()); container.remove(); });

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
