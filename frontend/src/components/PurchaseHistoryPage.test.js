import React from "react";
import * as api from "../lib/api";
import { buyingServer } from "../testFixtures/buyingServer";
import { page } from "../testFixtures/page";
import { PurchaseHistoryPage } from "./PurchaseHistoryPage";
jest.mock("../lib/api", () => jest.createMockFromModule("../lib/api"));
let server, p, opened;
beforeEach(() => { opened = []; server = buyingServer({ day: "2026-12-23" }); Object.entries(server).forEach(([k, f]) => typeof f === "function" && api[k]?.mockImplementation?.(f)); p = page(); });
afterEach(() => p.close());
const show = () => p.show(<PurchaseHistoryPage rid="berts" onOpen={id => opened.push(id)} />);

test("purchases are grouped by invoice, under the supplier's name, with what they add up to", async () => { await show(); expect(p.text()).toContain("US Foods SAMPLE-477"); expect(p.text()).toContain("$406.25"); expect(p.text()).toContain("Tuesday, Dec 22, 100 lb"); await p.press("Invoices"); expect(opened).toEqual(["invoices"]); });
test("looking for something shows only what matches, and says the total is only for that", async () => { await show(); await p.type("Find a purchase", "fries"); expect(p.text()).toContain("$93.75"); expect(p.text()).toContain("Only the lines that match"); expect(p.text()).not.toContain("SAMPLE CHEESE"); await p.type("Find a purchase", "us foods"); expect(p.text()).toContain("SAMPLE CHEESE"); await p.type("Find a purchase", "nothing"); expect(p.text()).toContain("Nothing matches."); });
test("a correction shows what was taken back and what replaced it", async () => { const f = server.state.history[0]; server.state.history.push({ ...f, fact_id: "r", fact_kind: "reversal", base_quantity: "-100", inventory_cost_amount: "-312.50" }, { ...f, fact_id: "n", fact_kind: "replacement", base_quantity: "80", inventory_cost_amount: "250.00" }); await show(); expect(p.text()).toContain("−100 lb"); expect(p.text()).toContain("Taken back by a correction"); expect(p.text()).toContain("Put right by a correction"); expect(p.text()).toContain("$343.75"); });
test("a read that fails or comes back short is said, not shown as no purchases", async () => { api.purchaseHistory.mockRejectedValueOnce(new Error("Offline")); await show(); expect(p.text()).toContain("Couldn't read what was bought: Offline"); expect(p.text()).not.toContain("Nothing has been"); await p.press("Try again"); expect(p.text()).toContain("SAMPLE-477"); api.purchaseHistory.mockResolvedValueOnce([{ line_id: "x" }]); await p.press("Refresh"); expect(p.text()).toContain("The answer wasn't complete."); });
test("the names of suppliers failing to load leaves the purchases readable", async () => { api.purchaseVendors.mockRejectedValue(new Error("Offline")); await show(); expect(p.text()).toContain("us-foods SAMPLE-477"); });
test("a credit with an invoice's number is its own card, and says it's a credit", async () => { const f = server.state.history[0]; server.state.history.unshift({ ...f, fact_id: "c", document_id: "other", document_type: "credit", base_quantity: "-40", inventory_cost_amount: "-125.00" }); await show(); expect(p.text()).toContain("US Foods credit SAMPLE-477"); expect(p.text()).toContain("-$125.00"); expect(p.text()).toContain("$406.25"); });
