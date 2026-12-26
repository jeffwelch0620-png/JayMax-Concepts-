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
const change = (el, value) => {
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value").set;
  setter.call(el, value); el.dispatchEvent(new Event(el.tagName === "SELECT" ? "change" : "input", { bubbles: true }));
};

test("an owner sets a portion from the start and a retry keeps the same key", async () => {
  api.menuPortions.mockResolvedValue(menu(true));
  api.menuPortionHistory.mockResolvedValue({ available: true, changes: [] });
  api.saveMenuPortion.mockRejectedValueOnce({ response: { data: { detail: "Network error" } } }).mockResolvedValue({ saved: 1, replayed: false });
  const onChanged = jest.fn();
  const { container, done } = await render(<MenuPortions rid="berts" onChanged={onChanged} />);
  try {
    expect(container.textContent).toContain("1 are missing");
    expect(container.querySelector('[data-testid="portion-list"]').textContent).not.toContain("Invented Tea");   // filter: missing
    await act(async () => container.querySelector(`[data-testid="portion-edit-${PLATE}"]`).click());
    await act(async () => container.querySelector('[data-testid="portion-add-line"]').click());
    await act(async () => change(container.querySelector('[data-testid="portion-product-0"]'), FRIES));
    await act(async () => change(container.querySelector('[data-testid="portion-quantity-0"]'), "1.5"));
    expect(container.querySelector('[data-testid="portion-editor"]').textContent).toContain("lb");
    await act(async () => container.querySelector('[data-testid="portion-save"]').click());
    expect(container.querySelector('[role="alert"]').textContent).toContain("Network error");
    await act(async () => container.querySelector('[data-testid="portion-save"]').click());
    const [first, second] = api.saveMenuPortion.mock.calls;
    expect(first[1]).toEqual({ sold_kind: "item", sold_guid: PLATE, sold_name: "Invented Plate", no_prep: false, reason: "", effective_from: null,
      lines: [{ product_id: FRIES, base_quantity: "1.5" }] });
    expect(second[2]).toBe(first[2]);
    expect(onChanged).toHaveBeenCalled();
  } finally { await done(); }
});

test("a dated change needs its date, and a General Manager only reads", async () => {
  api.menuPortions.mockResolvedValue(menu(true));
  api.menuPortionHistory.mockResolvedValue({ available: true, changes: [] });
  api.saveMenuPortion.mockClear();
  let view = await render(<MenuPortions rid="berts" />);
  try {
    await act(async () => view.container.querySelector(`[data-testid="portion-edit-${PLATE}"]`).click());
    await act(async () => view.container.querySelector('[data-testid="portion-no-prep"]').click());
    await act(async () => change(view.container.querySelector('[data-testid="portion-applies"]'), "date"));
    await act(async () => view.container.querySelector('[data-testid="portion-save"]').click());
    expect(view.container.querySelector('[role="alert"]').textContent).toContain("Choose the date");
    expect(api.saveMenuPortion).not.toHaveBeenCalled();
  } finally { await view.done(); }
  api.menuPortions.mockResolvedValue(menu(false));
  view = await render(<MenuPortions rid="berts" />);
  try {
    expect(view.container.textContent).toContain("Only an owner or the Operations & Integration Lead");
    expect(view.container.querySelector(`[data-testid="portion-edit-${PLATE}"]`)).toBeNull();
  } finally { await view.done(); }
});

test("cheese straight from the case is typed in ounces and saved exactly in pounds, with no prep item needed", async () => {
  const data = menu(true); data.purchased = [{ item_code: "cheese", name: "Invented cheese", base_unit: "lb" }];
  data.sold[1] = { ...data.sold[1], status: "mapped", no_prep: true, items: [{ item_code: "cheese", base_quantity: "0.5" }] };
  api.menuPortions.mockResolvedValue(data); api.menuPortionHistory.mockResolvedValue({ available: true, changes: [{ id: "h", item_code: "cheese", item_name: "Invented cheese", base_unit: "lb", base_quantity: "0.5", recorded_at: "2026-12-25T10:00:00", recorded_by: "x" }] });
  api.saveMenuPortion.mockReset(); api.saveMenuPortion.mockResolvedValue({ saved: 2, replayed: false });
  const { container, done } = await render(<MenuPortions rid="berts" />), at = id => container.querySelector(`[data-testid="${id}"]`);
  try {
    await act(async () => at(`portion-edit-${PLATE}`).click());
    await act(async () => at("portion-add-item").click());
    await act(async () => change(at("portion-item-0"), "cheese")); await act(async () => at("portion-save").click());
    expect(container.querySelector('[role="alert"]').textContent).toContain("needs an amount above zero"); expect(api.saveMenuPortion).not.toHaveBeenCalled();
    await act(async () => at("portion-everything").click()); expect(at("portion-everything").checked).toBe(true);
    await act(async () => change(at("portion-item-quantity-0"), "4.2")); await act(async () => change(at("portion-item-unit-0"), "oz"));
    await act(async () => at("portion-save").click());
    expect(api.saveMenuPortion.mock.calls[0][1]).toMatchObject({ lines: [], no_prep: false, items: [{ item_code: "cheese", base_quantity: "0.2625" }], everything: true, seen: null });
    await act(async () => change(at("portion-filter"), "mapped"));
    expect(at("portion-list").textContent).toContain("Invented cheese 0.5 lb");
    await act(async () => at(`portion-edit-${TEA}`).click()); expect(at("portion-editor").textContent).toContain("Invented cheese: 0.5 lb");
    expect(at("portion-item-quantity-0").value).toBe("0.5");
    api.saveMenuPortion.mockClear(); expect(at("portion-no-prep").checked).toBe(false);
    await act(async () => [...at("portion-items").querySelectorAll("button")].find(b => b.textContent === "Remove").click()); await act(async () => at("portion-save").click());
    expect(api.saveMenuPortion.mock.calls[0][1]).toMatchObject({ no_prep: false, lines: [], items: [], everything: false });   // missing again, not "uses no prep"
  } finally { await done(); }
});

test("a server without items from the case is never sent any", async () => {
  api.menuPortions.mockResolvedValue(menu(true)); api.menuPortionHistory.mockResolvedValue({ available: true, changes: [] }); api.saveMenuPortion.mockReset(); api.saveMenuPortion.mockResolvedValue({ saved: 1 });
  const { container, done } = await render(<MenuPortions rid="berts" />), at = id => container.querySelector(`[data-testid="${id}"]`);
  try {
    await act(async () => at(`portion-edit-${PLATE}`).click()); expect(at("portion-items")).toBeNull(); expect(at("portion-everything")).toBeNull();
    await act(async () => at("portion-no-prep").click()); await act(async () => at("portion-save").click());
    expect(api.saveMenuPortion.mock.calls[0][1]).not.toHaveProperty("items"); expect(api.saveMenuPortion.mock.calls[0][1]).not.toHaveProperty("everything");
  } finally { await done(); }
});

test("everything on it is said about these lines: changing them takes it off, and an unfinished line is refused", async () => {
  const data = menu(true); data.purchased = [{ item_code: "cheese", name: "Invented cheese", base_unit: "lb" }];
  data.sold[0] = { ...data.sold[0], status: "mapped", everything: true, last_changed_at: "2026-12-25T10:00:00.123456+00:00", lines: [{ product_id: FRIES, base_quantity: "0.5" }], items: [{ item_code: "cheese", base_quantity: "0.25" }] };
  api.menuPortions.mockResolvedValue(data); api.menuPortionHistory.mockResolvedValue({ available: true, changes: [] }); api.saveMenuPortion.mockReset(); api.saveMenuPortion.mockResolvedValue({ saved: 3 });
  const { container, done } = await render(<MenuPortions rid="berts" />), at = id => container.querySelector(`[data-testid="${id}"]`), on = () => at("portion-everything").checked;
  const click = id => act(async () => at(id).click()), remove = () => act(async () => [...at("portion-items").querySelectorAll("button")].find(b => b.textContent === "Remove").click());
  try {
    await act(async () => change(at("portion-filter"), "mapped")); await click(`portion-edit-${PLATE}`); expect(on()).toBe(true);
    await act(async () => change(at("portion-quantity-0"), "0.6")); expect(on()).toBe(true);
    await click("portion-no-prep"); expect(on()).toBe(false); await click("portion-no-prep"); expect(on()).toBe(false);
    await click("portion-everything"); await remove(); expect(on()).toBe(false);
    // The bun isn't on the list: its line is left unchosen, and that is never saved as everything.
    await click("portion-add-item"); await click("portion-everything"); await click("portion-save");
    expect(container.querySelector('[role="alert"]').textContent).toContain("Choose the item on each line"); expect(api.saveMenuPortion).not.toHaveBeenCalled();
    await click("portion-everything"); await act(async () => change(at("portion-item-quantity-0"), "1")); await click("portion-save"); expect(api.saveMenuPortion).not.toHaveBeenCalled();
    await remove(); await click("portion-everything"); await click("portion-save");
    expect(api.saveMenuPortion.mock.calls[0][1]).toMatchObject({ everything: true, items: [], lines: [{ product_id: FRIES, base_quantity: "0.6" }], seen: "2026-12-25T10:00:00.123456+00:00" });
    // A change already set for later isn't on these lines, so it is said, and the mark starts off.
    expect(at("portion-next")).toBeNull(); data.sold[0].next_change = "2027-01-01"; await click(`portion-edit-${PLATE}`);
    expect(at("portion-next").textContent).toContain("from 2027-01-01"); expect(on()).toBe(false);
  } finally { await done(); }
});
