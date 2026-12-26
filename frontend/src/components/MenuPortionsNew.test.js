import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { MenuPortions } from "./MenuPortions";
import * as api from "../lib/api";

jest.mock("../lib/api", () => ({ menuPortions: jest.fn(), menuPortionHistory: jest.fn(), saveMenuPortion: jest.fn(), newToastButtons: jest.fn() }));
beforeEach(() => api.newToastButtons.mockReset().mockResolvedValue({ store_id: "berts", available: true, buttons: [] }));

const FRIES = "11111111-1111-4111-8111-111111111111", PLATE = "22222222-2222-4222-8222-222222222222", TEA = "33333333-3333-4333-8333-333333333333";
const menu = canEdit => ({ available: true, days: 90, can_edit: canEdit, store_id: "berts",
  products: [{ product_id: FRIES, name: "Invented fries", base_unit: "lb", track: "daily" }],
  sold: [{ kind: "item", guid: PLATE, name: "Invented Plate", quantity: "20", amount: "200.00", no_prep: false, lines: [], status: "missing", changes: 0 },
         { kind: "item", guid: TEA, name: "Invented Tea", quantity: "30", amount: "60.00", no_prep: true, lines: [], status: "no_prep", changes: 1 }] });

let keys = 0;
async function render(ui) {
  global.IS_REACT_ACT_ENVIRONMENT = true;
  Object.defineProperty(global, "crypto", { configurable: true, value: { randomUUID: () => `key-${++keys}` } });
  const container = document.createElement("div"); document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => root.render(ui));
  return { container, done: async () => { await act(async () => root.unmount()); container.remove(); } };
}

test("new buttons are named first, items and add-ons together, and leave once they are matched", async () => {
  const SIZE = "44444444-4444-4444-8444-444444444444", data = menu(true);
  data.sold.push({ kind: "modifier", guid: SIZE, name: "Invented Large", quantity: "9", amount: "0", no_prep: false, lines: [], status: "missing", changes: 0 });
  const found = buttons => ({ store_id: "berts", available: true, days: 30, since: "2026-11-26", buttons });
  api.menuPortions.mockResolvedValue(data); api.menuPortionHistory.mockResolvedValue({ available: true, changes: [] }); api.saveMenuPortion.mockReset().mockResolvedValue({ saved: 1 });
  api.newToastButtons.mockResolvedValueOnce(found([{ kind: "modifier", guid: SIZE }, { kind: "item", guid: PLATE }])).mockResolvedValue(found([{ kind: "item", guid: PLATE }]));
  const { container, done } = await render(<MenuPortions rid="berts" />), at = id => container.querySelector(`[data-testid="${id}"]`);
  try {
    expect(at("portion-new").textContent).toContain("2 new Toast buttons have no recipe"); expect(api.newToastButtons).toHaveBeenCalledTimes(1);
    await act(async () => at("portion-show-new").click());
    expect(at("portion-list").textContent).toContain("Invented Large (add-on)"); expect(at("portion-list").textContent).toContain("Invented Plate"); expect(at("portion-list").textContent).not.toContain("Invented Tea");
    await act(async () => at(`portion-edit-${SIZE}`).click()); await act(async () => at("portion-no-prep").click()); await act(async () => at("portion-save").click());
    expect(at("portion-new").textContent).toContain("1 new Toast button has no recipe"); expect(at("portion-list").textContent).not.toContain("Invented Large");
  } finally { await done(); }
});

test("when new buttons can't be told apart it says why instead of showing none", async () => {
  api.menuPortions.mockResolvedValue(menu(true));
  for (const [answer, text] of [[() => Promise.reject(new Error("down")), "Couldn't check which buttons are new"], [() => Promise.resolve({ store_id: "berts", available: false, reason: "too_soon" }), "enough earlier sales history"], [() => Promise.resolve({ store_id: "rudds", available: true, buttons: [] }), "Couldn't check"],
    [() => Promise.resolve({ store_id: "berts", available: false, reason: "behind", days_not_read: ["2026-12-20"] }), "new buttons can't be checked"], [() => Promise.resolve({ store_id: "berts", available: true, days_not_read: ["2026-12-20"], buttons: [] }), "Toast sales for 1 of the last 30 days haven't come in complete"]]) {
    api.newToastButtons.mockImplementation(answer);
    const { container, done } = await render(<MenuPortions rid="berts" />);
    try { expect(container.textContent).toContain(text); expect(container.querySelector('[data-testid="portion-new"]')).toBeNull(); } finally { await done(); }
  }
});
