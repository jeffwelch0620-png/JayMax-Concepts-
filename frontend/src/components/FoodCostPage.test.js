import React from "react";
import * as api from "../lib/api";
import { page } from "../testFixtures/page";
import { FoodCostPage } from "./FoodCostPage";
jest.mock("../lib/api", () => jest.createMockFromModule("../lib/api"));

// Every invoice, price and sale here is invented.
const none = { sales_days: [], no_sales: false, deliveries: [], unread: [], short: [], twice: [] }, quiet = { held: [], discounts: [], review_days: [], elsewhere: [] };
const week = (week_start, week_end, more = {}) => ({ week_start, week_end, state: "complete", sales: "10000", food: "3000", drinks: "200", supplies: "300", fees: "0", moved: "0", bought: "3500", food_percent: "30.0", bought_percent: "35.0", invoices: 4, ...more, missing: { ...none, ...more.missing }, notes: { ...quiet, ...more.notes } });
const late = { state: "incomplete", food: "900", bought: "900", food_percent: null, bought_percent: null };
const report = more => ({ store_id: "berts", available: true, today: "2026-11-25", undated: 0,
  average: { weeks: 4, start: "2026-10-19", end: "2026-11-15", food: "12240", bought: "14000", sales: "40000", food_percent: "30.6", bought_percent: "35.0", skipped: 0, before: { food_percent: "31.8", bought_percent: "36.0", start: "2026-09-21", end: "2026-10-18" } },
  weeks: [week("2026-11-02", "2026-11-08"), week("2026-11-09", "2026-11-15", { food_percent: "26.4" }), week("2026-11-16", "2026-11-22", { ...late, missing: { deliveries: [{ vendor_id: "pfg", name: "PFG", days: 1, usual: 2 }] } }),
    week("2026-11-23", "2026-11-29", { ...late, state: "running", sales: "2500" })], ...more });
const detail = { store_id: "berts", week_start: "2026-11-09", lines: [{ kind: "food", vendor: "US Foods", name: "SAMPLE CHEESE", amount: "1200" }, { kind: "supplies", vendor: "PFG", name: "SAMPLE NAPKIN", amount: "300" }],
  invoices: [{ vendor: "PFG", number: "SAMPLE-1", type: "invoice", date: "2026-11-09", posted: false, amount: "300" }] };
let p, opened;
beforeEach(() => { opened = []; api.foodCost.mockResolvedValue(report()); api.foodCostWeek.mockResolvedValue(detail); p = page(); });
afterEach(() => p.close());
const show = (props = {}) => p.show(<FoodCostPage rid="berts" onOpen={id => opened.push(id)} canOpenInvoices {...props} />);
const row = start => p.box.querySelector(`[data-testid="week-${start}"]`)?.textContent || "";

test("the headline is the last four whole weeks, with its math and how it compares", async () => {
  await show(); const top = p.box.querySelector('[data-testid="food-cost-average"]').textContent;
  expect(top).toContain("30.6%"); expect(top).toContain("Oct 19 to Nov 15"); expect(top).toContain("$12,240 of food ÷ $40,000 of sales"); expect(top).toContain("1.2 points lower than the 4 weeks before (31.8%)"); expect(top).toContain("With drinks and supplies35.0%");
});
test("each week shows its percent and its math, newest first", async () => {
  await show(); const order = [...p.box.querySelectorAll('[data-testid^="week-"]')].map(x => x.dataset.testid);
  expect(order).toEqual(["week-2026-11-23", "week-2026-11-16", "week-2026-11-09", "week-2026-11-02"]); expect(row("2026-11-09")).toContain("26.4%"); expect(row("2026-11-09")).toContain("$3,000 of food ÷ $10,000 of sales");
});
test("a week with a delivery missing has no percent, says what is missing and leads to the invoices", async () => {
  await show(); const late = row("2026-11-16"); expect(late).not.toMatch(/\d%/); expect(late).toContain("Something is missing"); expect(late).toContain("PFG usually delivers on 2 days or more. Invoices for 1 are in."); await p.press("Bring in an invoice"); expect(opened).toEqual(["invoices"]);
});
test("this week is still going, so it has dollars and no percent", async () => { await show(); const now = row("2026-11-23"); expect(now).toContain("Still going"); expect(now).toContain("$900 of food so far"); expect(now).not.toMatch(/\d%/); expect(now).not.toContain("missing"); });
test("every other reason for no percent is said in words", async () => {
  api.foodCost.mockResolvedValue(report({ undated: 1, weeks: [week("2026-11-02", "2026-11-08", { ...late, missing: { sales_days: ["2026-11-07", "2026-11-08"], no_sales: true, unread: [{ name: "PFG", number: "S-1" }], short: [{ name: "PFG", number: "S-4", difference: "600.00" }], twice: [{ name: "US Foods", number: "S-2", posted: false }, { name: "US Foods", number: "S-5", posted: true }] } })] })); await show(); const t = p.text();
  expect(t).toContain("No Toast sales for Saturday, Nov 7 and Sunday, Nov 8."); expect(t).toContain("PFG invoice S-1 has a line with no amount."); expect(t).toContain("PFG invoice S-4 says $600.00 more than its lines add up to. A line may be missing."); expect(t).toContain("US Foods invoice S-2 was brought in twice. Put it on the record at the store that bought it"); expect(t).toContain("US Foods invoice S-5 is on the record twice. Only one of them can be right."); expect(t).toContain("1 invoice has no date, so it isn't in any week.");
});
test("what a manager should know about a week that still counts is under it", async () => {
  api.foodCost.mockResolvedValue(report({ weeks: [week("2026-11-02", "2026-11-08", { fees: "41.5", moved: "-25", notes: { held: [{ name: "PFG", number: "S-3", difference: "-3.00" }, { name: "PFG", number: "S-6", difference: null }], discounts: [{ name: "PFG", number: "S-7", amount: "60" }], review_days: ["2026-11-03"], elsewhere: [{ name: "SAMPLE KITCHEN", food: "80" }] } })] })); await show(); let t = p.text();
  expect(t).toContain("PFG invoice S-3 is off by $3.00. It counts as its lines read."); expect(t).toContain("PFG invoice S-6 couldn't be checked against its total."); expect(t).toContain("PFG invoice S-7 has $60.00 off the whole invoice, which isn't taken off here."); expect(t).toContain("Toast marked 1 day for a check. Its sales still count."); expect(t).not.toContain("SAMPLE KITCHEN"); expect(t).toContain("$25 of stock went to another store, so it's taken off.");
  api.foodCostWeek.mockResolvedValue({ ...detail, week_start: "2026-11-02" }); await p.press("What was bought the week of Nov 2"); t = p.text(); expect(t).toContain("$80 of this food was delivered to SAMPLE KITCHEN. It counts here because this store bought it."); expect(t).toContain("$42 of supplier fees and tax isn't in these numbers.");
});
test("a week opens to what was bought, by kind, and its invoices", async () => {
  await show(); await p.press("What was bought the week of Nov 9"); expect(api.foodCostWeek).toHaveBeenCalledWith("berts", "2026-11-09"); const w = row("2026-11-09");
  expect(w).toContain("Food$1,200"); expect(w).toContain("SAMPLE CHEESE"); expect(w).toContain("Supplies$300"); expect(w).toContain("PFG SAMPLE-1");
  await p.press("What was bought the week of Nov 9"); expect(row("2026-11-09")).not.toContain("SAMPLE CHEESE");
  api.foodCostWeek.mockRejectedValueOnce(new Error("Offline")); await p.press("What was bought the week of Nov 2"); expect(row("2026-11-02")).toContain("Couldn't read this week: Offline");
});
test("a store with no invoices in says so, with no wall of empty weeks", async () => {
  api.foodCost.mockResolvedValue(report({ average: null, weeks: [week("2026-11-16", "2026-11-22", { ...late, invoices: 0 }), week("2026-11-23", "2026-11-29", { ...late, state: "running", invoices: 0 })] })); await show();
  expect(p.text()).toContain("No supplier invoices are in for this store yet."); expect(p.all("food-cost-weeks")).toHaveLength(0);
});
test("weeks before the first invoice are left off, and too few whole weeks says so", async () => {
  api.foodCost.mockResolvedValue(report({ average: null, weeks: [week("2026-11-02", "2026-11-08", { ...late, invoices: 0 }), week("2026-11-09", "2026-11-15", late)] })); await show();
  expect(row("2026-11-02")).toBe(""); expect(row("2026-11-09")).not.toBe(""); expect(p.text()).toContain("No whole week is in yet");
  api.foodCost.mockResolvedValue(report({ average: { ...report().average, weeks: 1, skipped: 2, before: null } })); await p.press("Refresh"); expect(p.text()).toContain("Only 1 whole week is in"); expect(p.text()).toContain("2 weeks with something missing are left out.");
});
test("a read that failed or can't be done is said, never shown as zero", async () => {
  api.foodCost.mockRejectedValueOnce(new Error("Offline")); await show(); expect(p.text()).toContain("Couldn't read food cost: Offline"); expect(p.text()).not.toContain("$0"); await p.press("Try again"); expect(p.text()).toContain("30.6%");
  for (const [reason, words] of [["link", "Couldn't read Toast sales just now."], ["store", "supplier invoices don't come into this app yet"], ["invoices", "Invoices aren't set up here yet."], [undefined, "Sales aren't set up for this store yet."]]) { api.foodCost.mockResolvedValueOnce({ store_id: "berts", available: false, reason }); await p.press("Refresh"); expect(p.text()).toContain(words); }
  api.foodCost.mockResolvedValueOnce({ store_id: "rudds", available: true, weeks: [] }); await p.press("Refresh"); expect(p.text()).toContain("The answer wasn't complete.");
});
test("a login that can't open invoices isn't sent there", async () => { await show({ canOpenInvoices: false }); expect(p.button("Bring in an invoice")).toBeUndefined(); });
