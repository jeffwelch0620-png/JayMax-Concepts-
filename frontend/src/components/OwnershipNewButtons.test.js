import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { OwnershipHome } from "./OwnershipHome";
import * as api from "../lib/api";

// Invented figures for all three stores.
jest.mock("../lib/api", () => ({ __esModule: true, analyticsEnabled: true, nativePurchasesEnabled: true, ownerOrders: jest.fn(), ownerSummary: jest.fn(), analyticsSummary: jest.fn(), newToastButtons: jest.fn(), nightCountStatus: jest.fn(), bulkSupply: jest.fn(), prepProgress: jest.fn() }));

const pg = rid => rid === "papa_leonis" ? "papa" : rid;
const flow = (track, more = {}) => ({ track, status: "submitted", items_in_scope: 3, count: { counted_by: "Invented closer", performed_at: "2026-12-22 02:04:00+00:00", lines: 3, not_counted: [] }, ...more });
const sales = (store_id, more = {}) => ({ store_id, sales: { available: true, net_sales: "12500", before_net_sales: "10000", compared_days: 7, days: 7, range_days: 7, ...more }, waste: { available: true, entries: 1, items: 1 } });
let root, container;
const find = id => container.querySelector(`[data-testid="${id}"]`);
beforeEach(() => {
  global.IS_REACT_ACT_ENVIRONMENT = true;
  api.ownerOrders.mockResolvedValue([]);
  api.ownerSummary.mockResolvedValue({ inventoryBasis: "native_received_purchases_and_explicit_counts", stores: ["berts", "rudds", "papa_leonis"].map(id => ({ id, spend30: 100 })), totals: {} });
  api.analyticsSummary.mockResolvedValue({ start: "2026-12-15", end: "2026-12-21", stores: ["berts", "rudds", "papa"].map(id => sales(id)) });
  api.nightCountStatus.mockImplementation(rid => Promise.resolve({ store_id: pg(rid), flows: [flow("bulk"), flow("daily")] }));
  api.bulkSupply.mockResolvedValue({ store_id: "berts", requests: [] }); api.newToastButtons.mockImplementation(rid => Promise.resolve({ store_id: pg(rid), available: true, buttons: [] }));
  api.prepProgress.mockImplementation((rid, asked, track) => Promise.resolve({ store_id: pg(rid), prep_date: asked, track, dated: { items: [] }, bulk_run: null }));
  root = createRoot(container = document.createElement("div")); document.body.appendChild(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); });
const render = props => act(async () => root.render(<OwnershipHome onOpenLocation={() => {}} onOpenOrder={() => {}} {...props} />));

test("new Toast buttons with no recipe show on that store's card, and a failed check is named", async () => {
  api.newToastButtons.mockImplementation(rid => rid === "papa_leonis" ? Promise.reject(new Error("down")) : Promise.resolve({ store_id: pg(rid), available: true, buttons: rid === "rudds" ? [{ kind: "modifier", guid: "g", name: "Large", quantity: "4" }] : [] }));
  await render();
  expect(find("store-card-rudds").textContent).toContain("New Toast buttons1 with no recipe"); expect(find("store-card-berts").textContent).not.toContain("New Toast buttons");
  expect(find("store-card-papa_leonis").textContent).toContain("New Toast buttonsCouldn't read");
});

test("gaps in the sales are said beside the number, and a check that can't be made is said", async () => {
  const says = { berts: { available: true, days_not_read: ["2026-12-20"], earlier_days_not_read: 5, buttons: [{ kind: "item", guid: "g", name: "Plate", quantity: "4" }] }, rudds: { available: true, days_not_read: ["2026-12-20", "2026-12-21"], buttons: [] }, papa_leonis: { available: false, reason: "too_soon" } };
  api.newToastButtons.mockImplementation(rid => Promise.resolve({ store_id: pg(rid), ...says[rid] }));
  await render();
  for (const [id, text] of [["berts", "1 with no recipe, maybe more, may not all be new"], ["rudds", "Can't be sure, 2 days of sales missing"], ["papa_leonis", "Can't check, sales history missing"]]) expect(find(`store-card-${id}`).textContent).toContain(`New Toast buttons${text}`);
});
