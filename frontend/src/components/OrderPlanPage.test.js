import React, { act } from "react";
import * as api from "../lib/api";
import { buyingServer } from "../testFixtures/buyingServer";
import { page } from "../testFixtures/page";
import { OrderPlanPage, estimate } from "./OrderPlanPage";
jest.mock("../lib/api", () => jest.createMockFromModule("../lib/api"));
let server, p, drafts, made;
beforeEach(() => { drafts = new Map(); made = []; server = buyingServer({ day: "2026-12-23" }); Object.entries(server).forEach(([k, f]) => typeof f === "function" && api[k]?.mockImplementation?.(f)); p = page(); });
afterEach(() => p.close());
const show = (items = server.state.items) => p.show(<OrderPlanPage rid="berts" items={items} drafts={drafts} onMade={id => made.push(id)} showToast={() => {}} />), created = () => server.sentAs("createVersionedOrder");

test("one supplier at a time, with the par and the last count beside each box and no number filled in", async () => {
  await show(); expect(p.text()).toContain("Sample fryer oil"); expect(p.text()).toContain("No price"); await p.press("US Foods"); expect(p.text()).toContain("Par 8 cases, counted 3.5 cases"); expect(p.text()).toContain("No par, counted 2 cases"); expect(p.field("How many Sample shredded cheese").value).toBe(""); expect(p.text()).toContain("Last full count: Sunday, Dec 20");
  expect(p.text()).toContain("No supplier to buy this from: Sample flour."); expect(p.text()).not.toContain("Sample fryer oil");
});
test("an order is looked over, then saved once as a draft with exactly what was typed", async () => {
  await show(); await p.press("US Foods"); await p.type("How many Sample shredded cheese", "4"); await p.type("How many Sample fries", "1.5"); expect(p.text()).toContain("US Foods: 2 items, about $296.88"); await p.press("Look over the US Foods order"); expect(created()).toHaveLength(0);
  expect(p.text()).toContain("About $296.88"); await p.type("Order note", " Holiday week "); await p.press("Save this order as a draft"); expect(created()).toEqual([expect.objectContaining({ vendor: "US Foods", vendorId: "us-foods", note: "Holiday week", lines: [expect.objectContaining({ name: "Sample fries", qty: "1.5", unitCost: "31.25", purchaseUnit: "case" }), expect.objectContaining({ name: "Sample shredded cheese", qty: "4", vendorSku: "1001" })] })]); expect(made).toHaveLength(1);
});
test("a draft whose answer is lost shows what was sent, and sending it again makes no second order", async () => {
  await show(); await p.press("US Foods"); await p.type("How many Sample fries", "2"); server.state.lose.push("createVersionedOrder"); await p.press("Look over the US Foods order"); await p.press("Save this order as a draft"); expect(made).toHaveLength(0); expect(p.text()).toContain("No answer came back for this order"); expect(p.button("Change it")).toBeUndefined();
  await p.close(); p = page(); await show(); expect(p.text()).toContain("No answer came back for this order"); await p.press("Send the same order again"); expect(made).toHaveLength(1); expect(server.state.orders.filter(o => o.status === "draft" && o.vendor === "US Foods")).toHaveLength(1);
});
test("an order that lands while the page was left and opened again isn't offered a second time", async () => {
  let land; const real = api.createVersionedOrder.getMockImplementation(); api.createVersionedOrder.mockImplementation((...a) => new Promise(r => { land = () => r(real(...a)); })); await show(); await p.type("How many Sample fryer oil", "1"); await p.press("US Foods"); await p.type("How many Sample fries", "2"); await p.press("Look over the US Foods order"); await p.press("Save this order as a draft");
  await p.close(); p = page(); global.crypto.randomUUID = () => "another-key"; await show(); expect(p.text()).toContain("No answer came back for this order"); await act(async () => land()); expect(p.text()).not.toContain("No answer came back"); expect(p.field("How many Sample fryer oil").value).toBe("1"); await p.press("US Foods"); expect(p.field("How many Sample fries").value).toBe(""); expect(server.state.orders.filter(o => o.status === "draft" && o.vendor === "US Foods")).toHaveLength(1);
});
test("an order that is refused while the page was left is never said to be saved", async () => {
  let no; api.createVersionedOrder.mockImplementation(() => new Promise((_, r) => { no = () => r(Object.assign(new Error("no"), { response: { status: 409, data: { detail: "Changed" } } })); })); await show(); await p.press("US Foods"); await p.type("How many Sample fries", "2"); await p.press("Look over the US Foods order"); await p.press("Save this order as a draft"); await p.close(); p = page(); await show(); await act(async () => no()); await p.press("Send the same order again");
  expect(p.text()).toContain("isn't waiting any more. Look under Orders"); expect(api.createVersionedOrder).toHaveBeenCalledTimes(1); await p.press("US Foods (1)"); expect(p.field("How many Sample fries").value).toBe("2");
});
test("an order never confirmed is still offered after its supplier's items were turned off", async () => {
  await show(); await p.press("US Foods"); await p.type("How many Sample fries", "2"); api.createVersionedOrder.mockRejectedValueOnce(new Error("Network Error")); await p.press("Look over the US Foods order"); await p.press("Save this order as a draft"); await p.close(); p = page(); global.crypto.randomUUID = () => "another-key";
  await show(server.state.items.map(i => ({ ...i, vendorSkus: i.vendorSkus.filter(v => v.vendor !== "US Foods") }))); expect(p.text()).toContain("Your US Foods order"); await p.press("Send the same order again"); expect(api.createVersionedOrder.mock.calls[1]).toEqual(api.createVersionedOrder.mock.calls[0]); expect(made).toHaveLength(1);
});
test("numbers for another supplier stay when one order is saved, and changing supplier clears that item's number", async () => {
  await show(); await p.press("US Foods"); await p.type("How many Sample fries", "2"); await p.press("PFG"); await p.type("How many Sample fryer oil", "1"); await p.press("Look over the PFG order"); expect(p.text()).toContain("plus 1 item with no price"); await p.press("Save this order as a draft"); await p.press("US Foods (1)"); expect(p.field("How many Sample fries").value).toBe("2");
  await p.type("How many Sample shredded cheese", "3"); await p.type("Supplier for Sample shredded cheese", server.state.items[0].vendorSkus[1].id); await p.press("PFG"); expect(p.field("How many Sample shredded cheese").value).toBe("");
});
test("a wrong number or an item with no supplier number says so and nothing is sent", async () => {
  const items = JSON.parse(JSON.stringify(server.state.items)); items[1].vendorSkus[0].vendorSku = ""; await show(items); await p.press("US Foods"); await p.type("How many Sample shredded cheese", "0"); await p.press("Look over the US Foods order"); expect(p.text()).toContain("Type Sample shredded cheese as a number more than zero"); await p.type("How many Sample shredded cheese", "1"); await p.type("How many Sample fries", "1"); await p.press("Look over the US Foods order"); expect(p.text()).toContain("Sample fries has no item number or unit from US Foods"); expect(created()).toHaveLength(0);
});
test("a count that can't be read is said, and planning still works", async () => { api.nativeOperatingSummary.mockRejectedValue(new Error("Offline")); await show(); expect(p.text()).toContain("Couldn't read the last count: Offline"); await p.press("US Foods"); await p.type("How many Sample fries", "1"); await p.press("Look over the US Foods order"); expect(p.text()).toContain("Your US Foods order"); });
test("an estimate counts the lines with no price instead of treating them as free", () => expect(estimate([{ cost: "2.5" }, { cost: null }, { cost: "1" }])).toEqual({ total: 3.5, missing: 1 }));
