import React from "react";
import * as api from "../lib/api";
import { page } from "../testFixtures/page";
import { ItemCosts } from "./ItemCosts";
jest.mock("../lib/api", () => jest.createMockFromModule("../lib/api"));

const item = (code, name, over) => ({ code, name, category: null, unit: "lb", cost: "2.272727", why: null, quantity: "110", amount: "250.00", last: { day: "2026-12-06", cost: "5.000000" },
  products: [{ vendor_id: "pfg", sku: "BIG-1", description: "SAMPLE CHEESE", pack: "6/5 LB", quantity: "100", amount: "200.00", cost: "2.000000", receipts: 1, last_day: "2026-12-04" },
    { vendor_id: "us_foods", sku: "SMALL-2", description: "SAMPLE CHEESE SHRED", pack: "2/5 LB", quantity: "10", amount: "50.00", cost: "5.000000", receipts: 1, last_day: "2026-12-06" }], ...over });
const answer = over => ({ available: true, store_id: "berts", start: "2026-09-26", end: "2026-12-25", waiting_invoices: 0, items: [item("cheese", "Sample cheese"),
  item("spice", "Sample spice", { cost: null, why: "not_bought", quantity: "0", amount: "0", products: [], last: { day: "2026-08-02", cost: "0.041300" }, unit: "oz" }),
  item("salt", "Sample salt", { cost: null, why: "no_unit", quantity: "0", amount: "0", products: [], last: null, unit: null })], ...over });
let p;
beforeEach(() => { jest.useFakeTimers({ now: new Date("2026-12-26T02:00:00Z"), doNotFake: ["setTimeout", "queueMicrotask"] }); api.itemCosts.mockReset(); api.itemCosts.mockResolvedValue(answer()); p = page(); });
afterEach(async () => { await p.close(); jest.useRealTimers(); });
const row = code => p.box.querySelector(`[data-testid="item-cost-${code}"]`).textContent;

test("an item has one cost from all its products, with what was paid behind it", async () => {
  await p.show(<ItemCosts rid="berts" />);
  expect(api.itemCosts).toHaveBeenCalledWith("berts", "2026-09-26", "2026-12-25");   // 13 weeks to the store's day, not the next one
  expect(row("cheese")).toContain("$2.27 a lb"); expect(row("cheese")).toContain("$250.00 paid for 110 lb. Last paid $5.00 a lb on Dec 6, 2026.");
  expect(row("cheese")).toContain("2 products under it"); expect(row("cheese")).toContain("PFG, BIG-1, 6/5 LB"); expect(row("cheese")).toContain("US Foods, SMALL-2");
  expect(p.text()).toContain("1 of 3 items have a cost, with food bought Sep 26, 2026 to Dec 25, 2026");
});
test("an item with no cost says why and never shows zero", async () => {
  await p.show(<ItemCosts rid="berts" />);
  expect(row("spice")).toBe("Sample spiceNo costNot bought in these dates. Last paid $0.0413 an oz on Aug 2, 2026.");
  expect(row("salt")).toBe("Sample saltNo costNever matched to an invoice yet."); expect(p.text()).not.toContain("$0.00");
  await p.type("Which items to show", "missing"); expect(p.text()).not.toContain("Sample cheese"); expect(p.text()).toContain("Sample spice");
  await p.type("Which items to show", "all"); await p.type("Find an item cost", "small-2"); expect(p.text()).toContain("Sample cheese"); expect(p.text()).not.toContain("Sample spice");
});
test("a case billed but never received, made good for free, has a cost and no last price", async () => {
  api.itemCosts.mockResolvedValue(answer({ items: [item("fish", "Sample fish", { cost: "3.000000", quantity: "10", amount: "30.00", last: null }), item("ham", "Sample ham", { cost: null, why: "none_came", quantity: "0", amount: "30.00", last: null })] }));
  await p.show(<ItemCosts rid="berts" />);
  expect(row("fish")).toContain("$30.00 paid for 10 lb.2 products"); expect(row("ham")).toContain("It was billed, but none of it came in.");
});
test("other dates are asked for once both days are picked", async () => {
  await p.show(<ItemCosts rid="berts" />); await p.type("Dates for the cost", "28"); expect(api.itemCosts).toHaveBeenLastCalledWith("berts", "2026-11-28", "2026-12-25");
  await p.type("Dates for the cost", "dates"); expect(p.text()).toContain("Pick the first and last day."); await p.type("First day", "2026-10-01"); expect(api.itemCosts).toHaveBeenCalledTimes(2);
  await p.type("Last day", "2026-10-31"); expect(api.itemCosts).toHaveBeenLastCalledWith("berts", "2026-10-01", "2026-10-31");
});
test("invoices still waiting, a server without costs, and a failed read are each said", async () => {
  api.itemCosts.mockResolvedValueOnce(answer({ waiting_invoices: 2 })); await p.show(<ItemCosts rid="berts" />); expect(p.text()).toContain("2 invoices from these dates, or with no date, aren't on the record yet");
  api.itemCosts.mockResolvedValueOnce({ available: false, store_id: "berts" }); await p.type("Dates for the cost", "28"); expect(p.text()).toContain("aren't set up on this server yet");
  api.itemCosts.mockRejectedValueOnce(new Error("Offline")); await p.type("Dates for the cost", "91"); expect(p.text()).toContain("Couldn't read the costs: Offline"); await p.press("Try again"); expect(p.text()).toContain("Sample cheese");
});

const PREP = "11111111-1111-4111-8111-111111111111", PLATE = "22222222-2222-4222-8222-222222222222", TEA = "33333333-3333-4333-8333-333333333333";
const costed = over => ({ available: true, store_id: "berts", start: "2026-09-26", end: "2026-12-25", waiting_invoices: 0,
  preps: [{ product_id: PREP, name: "Sample steak", unit: "lb", makes: "8.59", batch_cost: "88.000000", cost: "10.244470", missing: [], lines: [{ kind: "item", key: "butt", name: "Sample butt", quantity: "10", unit: "lb", cost: "88.000000", known: true }] },
    { product_id: "x", name: "Sample sauce", unit: "fl_oz", makes: "320", batch_cost: null, cost: null, missing: [{ kind: "item", key: "spice", name: "Sample spice", why: "not_bought" }], lines: [{ kind: "item", key: "spice", name: "Sample spice", quantity: "2", unit: "oz", cost: null, known: false }] },
    { product_id: "y", name: "Sample slaw", unit: "lb", makes: null, batch_cost: null, cost: null, missing: [{ kind: "prep", key: "y", name: "Sample slaw", why: "no_recipe" }], lines: [] }],
  buttons: [{ kind: "item", guid: PLATE, name: "Sample plate", cost: "5.122235", missing: [], lines: [{ kind: "prep", key: PREP, name: "Sample steak", quantity: "0.5", unit: "lb", cost: "5.122235", known: true }] },
    { kind: "item", guid: "half", name: "Sample half", cost: null, so_far: "2.500000", missing: [{ kind: "button", key: "half", name: "Sample half", why: "not_all" }], lines: [{ kind: "prep", key: PREP, name: "Sample sauce", quantity: "0.25", unit: "lb", cost: "2.500000", known: true }] },
    { kind: "item", guid: TEA, name: "Sample tea", cost: null, missing: [{ kind: "button", key: TEA, name: "Sample tea", why: "no_portions" }], lines: [] }], ...over });
const cost = id => p.box.querySelector(`[data-testid="cost-${id}"]`).textContent;

test("prep items and menu items are costed over the same dates, and each names what it is missing", async () => {
  api.menuCosts.mockReset(); api.menuCosts.mockResolvedValue(costed());
  await p.show(<ItemCosts rid="berts" />); await p.type("Dates for the cost", "28"); await p.press("Prep items");
  expect(api.menuCosts).toHaveBeenCalledWith("berts", "2026-11-28", "2026-12-25");
  expect(cost(PREP)).toContain("$10.24 a lb"); expect(cost(PREP)).toContain("$88.00 goes in, 8.59 lb can be used."); expect(cost(PREP)).toContain("10 lb Sample butt$88.00");
  expect(cost("x")).toContain("No cost"); expect(cost("x")).toContain("Sample spice wasn't bought in these dates."); expect(cost("y")).toContain("It has no approved recipe.");
  api.menuCosts.mockResolvedValue(costed()); await p.press("Menu items"); expect(cost(PLATE)).toContain("$5.12"); expect(cost(PLATE)).toContain("0.5 lb Sample steak"); expect(cost(TEA)).toContain("No cost"); expect(cost(TEA)).toContain("only that it uses no tracked prep");
  expect(cost("half")).toContain("$2.50 so far"); expect(cost("half")).toContain("Nobody has said this is everything on it");
  await p.type("Which items to show", "known"); expect(p.text()).not.toContain("Sample half"); await p.type("Which items to show", "all");
  expect(p.text()).not.toContain("$0.00"); expect(p.text()).toContain("1 of 3 menu items have a full cost");
  await p.type("Find an item cost", "steak"); expect(p.text()).toContain("Sample plate"); expect(p.text()).not.toContain("Sample tea");
});
test("a store with no menu portions table or no buttons set up says which", async () => {
  api.menuCosts.mockReset(); api.menuCosts.mockResolvedValueOnce(costed({ buttons: null })).mockResolvedValue(costed({ buttons: [] }));
  await p.show(<ItemCosts rid="berts" />); await p.press("Menu items"); expect(p.text()).toContain("Menu portions aren't set up on this server yet.");
  await p.type("Dates for the cost", "28"); expect(p.text()).toContain("No Toast button has portions yet.");
});
