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
test("a failed check and too little history are said, and other logins never ask", async () => {
  api.newToastButtons.mockResolvedValueOnce({ store_id: "berts", available: false, reason: "link" }).mockResolvedValueOnce({ store_id: "berts", available: false, reason: "too_soon" });
  await render(GM); expect(box.textContent).toContain("Couldn't check for new Toast buttons");
  await render(GM, 1); expect(box.textContent).toContain("There isn't enough earlier sales history here yet");
  api.newToastButtons.mockClear(); await render(KM, 2); expect(box.textContent).toBe(""); expect(api.newToastButtons).not.toHaveBeenCalled();
});
test("sales days that never came in are said, with or without buttons found, and never read as none", async () => {
  const days = ["2026-12-20", "2026-12-21"];
  api.newToastButtons.mockResolvedValueOnce({ store_id: "berts", available: true, days_not_read: days, buttons: [] }).mockResolvedValueOnce({ store_id: "berts", available: true, days_not_read: days, buttons: [button(0)] })
    .mockResolvedValueOnce({ store_id: "berts", available: false, reason: "behind", days_not_read: days }).mockResolvedValueOnce({ store_id: "berts", available: false, reason: "too_soon", days_not_read: days })
    .mockResolvedValueOnce({ store_id: "berts", available: false, reason: "history", days_not_read: [] }).mockResolvedValueOnce({ store_id: "berts", available: false, reason: "behind", days_not_read: [] });
  await render(GM); expect(box.textContent).toContain("Toast sales for 2 of the last 30 days haven't come in complete"); expect(box.textContent).not.toContain("no recipe");
  await render(GM, 1); expect(box.textContent).toContain("2 of the last 30 days"); expect(box.textContent).toContain("1 new Toast button has no recipe."); expect(box.textContent).not.toContain("could be older");
  for (const [round, text] of [[2, "new buttons can't be checked"], [3, "2 of the last 30 days haven't come in complete, so new buttons can't be checked"], [4, "Too much of the Toast sales history is missing"], [5, "No Toast sales came in"]]) { await render(GM, round); expect(box.textContent).toContain(text); }
});
test("a button found with earlier sales days missing may not be new, and it says so", async () => {
  api.newToastButtons.mockResolvedValueOnce({ store_id: "berts", available: true, days_not_read: [], earlier_days_not_read: 12, buttons: [button(0)] });
  await render(GM); expect(box.textContent).toContain("1 new Toast button has no recipe.Sales for 12 of the 70 days before aren't in, so one could be older.");
});
