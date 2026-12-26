import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { OwnershipHome } from "./OwnershipHome";
import * as api from "../lib/api";
import { todayISO } from "../lib/calc";

// Invented figures for all three stores.
jest.mock("../lib/api", () => ({ __esModule: true, analyticsEnabled: true, nativePurchasesEnabled: true, foodCostEnabled: true, foodCostSummary: jest.fn(), ownerOrders: jest.fn(), ownerSummary: jest.fn(), analyticsSummary: jest.fn(), nightCountStatus: jest.fn(), bulkSupply: jest.fn(), prepProgress: jest.fn() }));

const day = todayISO(), pg = rid => rid === "papa_leonis" ? "papa" : rid;
const flow = (track, more = {}) => ({ track, status: "submitted", items_in_scope: 3, count: { counted_by: "Invented closer", performed_at: "2026-12-22 02:04:00+00:00", lines: 3, not_counted: [] }, ...more });
const sales = (store_id, more = {}) => ({ store_id, sales: { available: true, net_sales: "12500", before_net_sales: "10000", compared_days: 7, days: 7, range_days: 7, ...more }, waste: { available: true, entries: 1, items: 1 } });
let root, container;
const find = id => container.querySelector(`[data-testid="${id}"]`);
beforeEach(() => {
  global.IS_REACT_ACT_ENVIRONMENT = true;
  api.ownerOrders.mockResolvedValue([]);
  api.ownerSummary.mockResolvedValue({ inventoryBasis: "native_received_purchases_and_explicit_counts", stores: ["berts", "rudds", "papa_leonis"].map(id => ({ id, spend30: 100 })), totals: {} });
  api.analyticsSummary.mockResolvedValue({ start: "2026-12-15", end: "2026-12-21", stores: ["berts", "rudds", "papa"].map(id => sales(id)) });
  api.foodCostSummary.mockResolvedValue({ stores: ["berts", "rudds"].map(store_id => ({ store_id, available: true, average: { weeks: 4, end: "2026-12-20", skipped: 0, food_percent: "30.6" } })) });
  api.nightCountStatus.mockImplementation(rid => Promise.resolve({ store_id: pg(rid), flows: [flow("bulk"), flow("daily")] }));
  api.bulkSupply.mockResolvedValue({ store_id: "berts", requests: [] });
  api.prepProgress.mockImplementation((rid, asked, track) => Promise.resolve({ store_id: pg(rid), prep_date: asked, track, dated: { items: [] }, bulk_run: null }));
  root = createRoot(container = document.createElement("div")); document.body.appendChild(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); });
const render = props => act(async () => root.render(<OwnershipHome onOpenLocation={() => {}} onOpenOrder={() => {}} {...props} />));

test("each store shows its sales, count and food received, and opens", async () => {
  const onOpenLocation = jest.fn(); await render({ onOpenLocation });
  for (const id of ["berts", "rudds", "papa_leonis"]) {
    const card = find(`store-card-${id}`).textContent;
    expect(card).toContain("$12,500"); expect(card).toContain("+25% against the 7 days before"); expect(card).toContain("Counted"); expect(card).toContain("$100.00"); expect(card).toContain("1 record");
    expect(find(`store-head-${id}`).textContent).toBe("Nothing needs a manager");
  }
  expect(find("store-card-berts").textContent).toContain("Bulk from Rudd'sNone this week"); expect(find("store-card-rudds").textContent).not.toContain("Bulk from");
  await act(async () => find("open-location-rudds").click()); expect(onOpenLocation).toHaveBeenCalledWith("rudds");
});

test("each store opens yesterday's report where the build has it", async () => {
  await render(); expect(find("open-report-rudds")).toBeNull();
  const onOpenReport = jest.fn(); await render({ onOpenReport }); await act(async () => find("open-report-rudds").click()); expect(onOpenReport).toHaveBeenCalledWith("rudds"); expect(find("open-report-rudds").getAttribute("aria-label")).toBe("Rudd's daily report");
});

test("an uncounted part shows on its own store only", async () => {
  api.nightCountStatus.mockImplementation(rid => Promise.resolve({ store_id: pg(rid), flows: [flow("bulk", rid === "rudds" ? { status: "missing", count: null } : {}), flow("daily")] }));
  await render();
  expect(find("store-card-rudds").textContent).toContain("1 of 2 parts counted"); expect(find("store-head-rudds").textContent).toBe("1 thing needs a manager");
  expect(find("store-actions-rudds").textContent).toBe("Bulk wasn't counted last night"); expect(find("store-head-berts").textContent).toBe("Nothing needs a manager");
});

test("sales with no Toast days never read as zero dollars", async () => {
  api.analyticsSummary.mockResolvedValue({ stores: ["berts", "rudds", "papa"].map(id => sales(id, { net_sales: "0", days: 0, stale: true, latest_day: "2026-11-11" })) });
  await render();
  expect(find("store-card-berts").textContent).toContain("No sales yet"); expect(find("store-card-berts").textContent).toContain("Toast sync is behind (newest day 2026-11-11)"); expect(find("store-card-berts").textContent).not.toContain("$0");
});

test("a read that failed is named, and never shows as nothing to do", async () => {
  api.ownerOrders.mockRejectedValue(new Error("down")); api.ownerSummary.mockResolvedValue({ stores: [], inventoryBasis: "other" }); api.analyticsSummary.mockRejectedValue(new Error("down"));
  api.nightCountStatus.mockRejectedValue(new Error("down"));
  await render();
  expect(container.textContent).toContain("Couldn't read the orders waiting for approval: down"); expect(container.textContent).not.toContain("No orders are waiting");
  const card = find("store-card-papa_leonis").textContent;
  expect(card).toContain("Couldn't read sales."); expect(card).toContain("Not everything could be checked"); expect(card).toContain("Last night's countCouldn't read"); expect(card).toContain("Food received, 30 daysCouldn't read");
});

test("an order with a price missing says so instead of $0.00, and Bulk still to check in shows before a newer run", async () => {
  api.ownerOrders.mockResolvedValue([{ id: "po-2", restaurantId: "berts", restaurantName: "Bert's", vendor: "Invented Foods", lines: [{}], total: null }]);
  const run = (id, status, run_date) => ({ id, store_id: "berts", maker_store_id: "rudds", status, run_date, lines: [{ ordinal: 1, name: "Ranch", sent_base_quantity: "1", factor: "1", base_unit: "qt" }] });
  api.bulkSupply.mockResolvedValue({ store_id: "berts", requests: [run("a", "requested", "2026-12-25"), run("b", "sent", "2026-12-22")] });
  await render();
  expect(find("owner-po-po-2").textContent).toContain("a price is missing, so no total"); expect(find("owner-po-po-2").textContent).not.toContain("$0.00");
  expect(find("store-card-berts").textContent).toMatch(/Bulk from Rudd'sSent, not checked in, .*22/);
});

test("an order waiting for approval opens, and Refresh reads every store again", async () => {
  api.ownerOrders.mockResolvedValue([{ id: "po-1", restaurantId: "berts", restaurantName: "Bert's", vendor: "Invented Foods", lines: [{}, {}], total: 40 }]);
  const onOpenOrder = jest.fn(); await render({ onOpenOrder });
  expect(find("owner-po-po-1").textContent).toContain("Bert's: Invented Foods order2 lines, $40.00");
  await act(async () => find("owner-po-po-1").querySelector("button").click()); expect(onOpenOrder).toHaveBeenCalledWith("berts", "po-1");
  const before = api.nightCountStatus.mock.calls.length; await act(async () => find("owner-refresh").click());
  expect(api.nightCountStatus.mock.calls.length).toBe(before + 3); expect(api.nightCountStatus.mock.calls.every(([, night]) => night < day)).toBe(true);
});

test("an odd number on a count shows on that store's card only", async () => {
  const checks = [{ product_id: "s", name: "Invented sauce", asked: "possible", counted: "1664", compared_with: "976", base_unit: "fl_oz", answer: "right" }];
  api.nightCountStatus.mockImplementation(rid => Promise.resolve({ store_id: pg(rid), flows: [flow("bulk", rid === "berts" ? { count: { ...flow("bulk").count, checks } } : {}), flow("daily")] }));
  await render();
  expect(find("store-card-berts").textContent).toContain("Counted, 1 number to check"); expect(find("store-actions-berts").textContent).toBe("Check last night's number for Invented sauce");
  expect(find("store-head-rudds").textContent).toBe("Nothing needs a manager"); expect(find("store-card-rudds").textContent).not.toContain("Invented sauce");
});

test("food cost shows for the stores that have it, and a failed or thin one says so", async () => {
  await render(); const line = id => find(`store-card-${id}`).textContent;
  expect(line("berts")).toContain("Food cost, last 4 whole weeks30.6%, to Dec 20"); expect(line("papa_leonis")).not.toContain("Food cost");
  api.foodCostSummary.mockResolvedValue({ stores: [{ store_id: "berts", available: true, average: null }, { store_id: "rudds", available: true, average: { weeks: 2, end: "2026-11-01", skipped: 7, food_percent: "28.0" } }] }); await act(async () => find("owner-refresh").click());
  expect(line("berts")).toContain("No whole week in yet"); expect(line("rudds")).toContain("28.0%, only 2 weeks in, to Nov 1, 7 weeks left out");
  api.foodCostSummary.mockRejectedValue(new Error("down")); await act(async () => find("owner-refresh").click()); expect(line("berts")).toContain("Food cost, last 4 whole weeksCouldn't read");
});
