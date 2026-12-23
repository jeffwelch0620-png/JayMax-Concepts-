import React, { act } from "react";
import * as api from "../lib/api";
import { buyingServer } from "../testFixtures/buyingServer";
import { page } from "../testFixtures/page";
import { confirmedOrder, OrdersPage } from "./OrdersPage";
jest.mock("../lib/api", () => jest.createMockFromModule("../lib/api"));
let server, p, drafts, opened, toasts; const GM = { id: "sample-manager", role: "manager", position: "GM" };
const start = options => { server = buyingServer({ day: "2026-12-23", ...options }); Object.entries(server).forEach(([k, f]) => typeof f === "function" && api[k]?.mockImplementation?.(f)); };
beforeEach(() => { drafts = new Map(); opened = []; toasts = []; start(); p = page(); });
afterEach(() => p.close());
const show = (user = GM, focusOrder = null) => p.show(<OrdersPage rid="berts" user={user} focusOrder={focusOrder} drafts={drafts} onOpen={id => opened.push(id)} showToast={t => toasts.push(t)} />);
const open = async id => { const b = p.all(`order-${id}`)[0].querySelector("button"); await act(async () => b.click()); }, status = id => server.order(id).status, commands = () => server.sentAs("orderCommand");

test("orders sit under what they wait for", async () => {
  await show(); expect([...p.box.querySelectorAll("h2")].map(h => h.textContent)).toEqual(["Order day is today", "Waiting for approval (2)", "Approved, not placed yet (1)", "On the way (1)", "Drafts (1)"]);
  expect(p.all("order-po_wait")[0].textContent).toContain("2 items, about $437.50"); expect(p.all("order-po_draft")[0].textContent).toContain("no total, a price is missing"); await p.press("Plan an order"); expect(opened).toEqual(["order"]);
});
test("a General Manager approves someone else's order, against the version on screen", async () => { await show(); await open("po_wait"); await p.press("Approve this order"); expect(status("po_wait")).toBe("approved"); expect(commands()).toEqual([["po_wait", { action: "approve", note: "" }, 1]]); expect(toasts).toEqual(["Order approved."]); expect(p.text()).toContain("Place this order with US Foods the way you do now"); await p.press("I placed this order"); expect(status("po_wait")).toBe("sent"); });
test("nobody approves their own order, and sending one back needs a reason", async () => {
  await show(); await open("po_mine"); expect(p.button("Approve this order")).toBeUndefined(); expect(p.text()).toContain("someone else has to approve it"); expect(p.button("Send it back").disabled).toBe(true); await p.type("Why it's sent back", "Too many"); await p.press("Send it back"); expect(server.order("po_mine")).toMatchObject({ status: "rejected", rejectedReason: "Too many" });
  expect(p.text()).toContain("Sent back because: Too many"); await p.press("Make it a draft again"); expect(status("po_mine")).toBe("draft");
});
test("a kitchen manager can't approve; a shift leader can only look", async () => {
  await show({ id: "km", role: "manager", position: "KM" }); await open("po_wait"); expect(p.text()).toContain("A General Manager or an owner approves it."); expect(p.button("Approve this order")).toBeUndefined();
  await p.close(); p = page(); await show({ id: "sl", role: "manager", position: "SL-BOH" }); expect(p.button("Plan an order")).toBeUndefined(); await open("po_draft"); expect(p.button("Send for approval")).toBeUndefined(); expect(p.button("Order the same again")).toBeUndefined();
});
test("a late order asks why, and the reason goes with it", async () => { start({ late: true }); await show(); await open("po_draft"); await p.press("Send for approval"); expect(p.text()).toContain("This order is late: PFG orders were due by 2:00 PM"); expect(status("po_draft")).toBe("draft"); await p.type("Note for this order", "Truck was late"); await p.press("Send for approval"); expect(status("po_draft")).toBe("pending"); });
test("a lost answer is sent again as the same command", async () => { server.state.lose.push("orderCommand"); await show(); await open("po_draft"); await p.press("Send for approval"); expect(p.text()).toContain("wasn't confirmed"); await p.press("Send for approval"); expect(status("po_draft")).toBe("pending"); expect(server.order("po_draft").orderVersion).toBe(2); expect(toasts).toHaveLength(1); });
test("an order that moved on elsewhere is shown as it is now", async () => { await show(); await open("po_wait"); await server.orderCommand("berts", "po_wait", { action: "reject", note: "Wrong day" }, 1, "other"); await p.press("Approve this order"); expect(p.text()).toContain("Here is the order as it is now."); expect(p.text()).toContain("Sent back because: Wrong day"); expect(p.button("Approve this order")).toBeUndefined(); });
test("ordering the same again makes one new draft, and putting an order away asks first", async () => {
  await show(); await open("po_way"); await p.press("Order the same again"); const fresh = server.state.orders[0]; expect(fresh).toMatchObject({ status: "draft", vendor: "US Foods" }); expect(p.text()).toContain("Send for approval"); expect(status("po_way")).toBe("sent");
  await p.press("Put it away"); expect(fresh.archivedAt).toBeNull(); await p.press("Keep it"); await p.press("Put it away"); await p.press("Yes, put it away"); expect(fresh.archivedAt).not.toBeNull(); expect(p.all(`order-${fresh.id}`)).toHaveLength(0); expect(p.all("order-po_way")).toHaveLength(1);
});
test("another page can open one order, and one that's gone is said", async () => { await show(GM, { id: "po_ok", nonce: 1 }); expect(p.text()).toContain("PFG order"); expect(p.button("I placed this order")).toBeTruthy(); await show(GM, { id: "po_none", nonce: 2 }); expect(p.text()).toContain("That order isn't on this store's list any more"); });

test("a delivery is compared with its invoice, short or over, before it is checked in", async () => {
  await show(); await open("po_way"); await p.type("Invoice for this delivery", server.doc("SAMPLE-477").id); expect(p.text()).toContain("SAMPLE FRIES 3/8"); await p.press("Compare with the order"); expect(p.text()).toContain("Say whether more of this order is still coming.");
  await p.press("No, that's all of it"); await p.press("Compare with the order"); expect(p.text()).toContain("as ordered"); expect(p.text()).toContain("30 lb short"); expect(p.button("Check it in").disabled).toBe(true); await p.press("Go back"); await p.type("What happened with the delivery", "One case of fries missing"); await p.press("Compare with the order"); await p.press("Check it in");
  expect(status("po_way")).toBe("received"); expect(server.sentAs("linkNativeOrderReceipt")).toHaveLength(1); expect(server.state.receipts[0]).toMatchObject({ note: "One case of fries missing" }); expect(p.text()).toContain("What was delivered");
});
test("a lost check in is sent again as the same one, and more to come keeps the order open", async () => {
  await show(); await open("po_way"); await p.type("Invoice for this delivery", server.doc("SAMPLE-477").id); await p.press("Yes, more is coming"); await p.type("What happened with the delivery", "Fries on Friday"); await p.press("Compare with the order"); server.state.lose.push("linkNativeOrderReceipt"); await p.press("Check it in"); expect(p.text()).toContain("wasn't confirmed"); expect(p.button("Go back").disabled).toBe(true); await p.press("Check it in"); expect(server.state.receipts).toHaveLength(1); expect(status("po_way")).toBe("receiving"); expect(p.text()).toContain("There's no posted invoice from US Foods");
});
test("an invoice that changed after it was compared isn't checked in, and the page says so", async () => {
  await show(); await open("po_way"); await p.type("Invoice for this delivery", server.doc("SAMPLE-477").id); await p.press("Yes, more is coming"); await p.type("What happened with the delivery", "Short"); await p.press("Compare with the order"); expect(p.text()).toContain("The order stays open for the rest."); server.order("po_way").orderVersion += 1; await p.press("Check it in"); expect(p.text()).toContain("Something changed since you compared them, so it isn't checked in."); expect(status("po_way")).toBe("sent");
});
test("an invoice someone else checked in first is said, even with no other invoice to pick", async () => {
  await show(); await open("po_way"); const id = server.doc("SAMPLE-477").id, d = server.doc("SAMPLE-477"); await p.type("Invoice for this delivery", id); await p.press("Yes, more is coming"); await p.type("What happened with the delivery", "Short"); await p.press("Compare with the order"); const { lines } = await server.nativeOrderReceiptSetup("berts", "po_way");
  const body = { document_version_id: id, lines: d.lines.map((l, i) => ({ source_line_id: l.id, po_line_id: lines[i].id, verified: true })), complete_order: false, variances_reviewed: true, note: "First" }, plan = await server.previewNativeOrderReceipt("berts", "po_way", body); await server.linkNativeOrderReceipt("berts", "po_way", { ...body, expected_plan_hash: plan.planHash }, "theirs");
  await p.press("Check it in"); expect(p.text()).toContain("so it isn't checked in"); expect(p.text()).toContain("There's no posted invoice from US Foods");
});
test("a check in that never arrived doesn't lock the page when it's compared again differently", async () => {
  await show(); await open("po_way"); const pick = async () => { await p.type("Invoice for this delivery", server.doc("SAMPLE-477").id); await p.press("Yes, more is coming"); }; await pick(); await p.type("What happened with the delivery", "Short"); await p.press("Compare with the order"); api.linkNativeOrderReceipt.mockRejectedValueOnce(new Error("Network Error")); await p.press("Check it in"); await p.press("Back to all orders"); await open("po_way"); await pick(); await p.press("Compare with the order"); expect(p.button("Check it in").disabled).toBe(true); expect(p.button("Go back").disabled).toBe(false);
});
test("nothing over or short stays nothing, however the server writes zero", async () => {
  const real = server.previewNativeOrderReceipt; api.previewNativeOrderReceipt.mockImplementation(async (...a) => { const r = await real(...a); return { ...r, comparison: r.comparison.map(c => ({ ...c, differenceBase: "0E-7" })) }; }); await show(); await open("po_way"); await p.type("Invoice for this delivery", server.doc("SAMPLE-477").id); await p.press("No, that's all of it"); await p.press("Compare with the order"); expect(p.text()).not.toContain("over"); expect(p.button("Check it in").disabled).toBe(false);
});
test("an answer for another order, version or store isn't this command's", () => {
  const a = { ref: "x", version: 3, key: "k", body: { action: "approve", note: "" } }, o = { id: "x", restaurantId: "berts", orderVersion: 4, status: "approved", lines: [] }, r = { request_key: "k", order: o, current_order: o, replayed: false };
  expect(confirmedOrder(r, a, "berts")).toBe(true); for (const bad of [{ request_key: "other" }, { order: { ...o, orderVersion: 3 } }, { order: { ...o, status: "pending" } }, { order: { ...o, restaurantId: "rudds" } }, { order: { ...o, id: "y" } }]) expect(confirmedOrder({ ...r, ...bad }, a, "berts")).toBe(false);
  expect(confirmedOrder({ ...r, current_order: undefined, replayed: true }, a, "berts")).toBe(false);
});
