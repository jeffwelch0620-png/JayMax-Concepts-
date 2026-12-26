import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { NewToastButtons } from "./NewToastButtons";
import * as api from "../lib/api";

// Invented buttons. Only the logins that see analytics are asked for them at all.
jest.mock("../lib/api", () => ({ __esModule: true, analyticsEnabled: true, newToastButtons: jest.fn() }));
let root, box;
beforeEach(() => { global.IS_REACT_ACT_ENVIRONMENT = true; api.newToastButtons.mockReset(); root = createRoot(box = document.createElement("div")); });
afterEach(async () => { await act(async () => root.unmount()); });
const render = (user, round = 0) => act(async () => root.render(<NewToastButtons rid="berts" user={user} round={round} className="" />));
const GM = { role: "manager", position: "GM" }, KM = { role: "manager", position: "KM" };
const button = n => ({ kind: n % 2 ? "modifier" : "item", guid: `g${n}`, name: `Invented ${n}`, quantity: String(20 - n) });

test("a General Manager sees which buttons, most sold first, and nothing when there are none", async () => {
  api.newToastButtons.mockResolvedValueOnce({ store_id: "berts", available: true, buttons: Array.from({ length: 10 }, (_, n) => button(n)) }).mockResolvedValue({ store_id: "berts", available: true, buttons: [] });
  await render(GM);
  expect(box.textContent).toContain("10 new Toast buttons have no recipe."); expect(box.textContent).toContain("Invented 1 (add-on)19 sold"); expect(box.textContent).toContain("and 2 more");
  await render(GM, 1); expect(box.textContent).toBe("");
});
test("a failed check says so, too little history stays quiet, and other logins never ask", async () => {
  api.newToastButtons.mockResolvedValueOnce({ store_id: "berts", available: false, reason: "link" }).mockResolvedValueOnce({ store_id: "berts", available: false, reason: "too_soon" });
  await render(GM); expect(box.textContent).toContain("Couldn't check for new Toast buttons");
  await render(GM, 1); expect(box.textContent).toBe("");
  api.newToastButtons.mockClear(); await render(KM, 2); expect(box.textContent).toBe(""); expect(api.newToastButtons).not.toHaveBeenCalled();
});
