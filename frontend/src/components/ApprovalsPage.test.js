import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { ApprovalsPage, bulkEntries } from "./ApprovalsPage";
import * as api from "../lib/api";
import { todayISO } from "../lib/calc";
import { decisionAck, decisionReview, day, state, stored } from "../testFixtures/cookReport";

// Invented work waiting at Bert's: a cook's report, a Bulk delivery and an order.
jest.mock("../lib/calc", () => ({ ...jest.requireActual("../lib/calc"), todayISO: () => "2026-10-08" }));   // the report's own day, a Thursday
jest.mock("../lib/api", () => ({ __esModule: true, verifiedStaff: () => false, currentSession: jest.fn(), acceptanceQueue: jest.fn(), staffProductionReviewSetup: jest.fn(), previewStaffProductionDecision: jest.fn(), decideStaffProduction: jest.fn(), bulkSupply: jest.fn(), signBulkStep: jest.fn(), ownerOrders: jest.fn(), bulkPrepSheet: jest.fn(), prepProgress: jest.fn() }));
jest.mock("./StaffPrepCounts", () => ({ StaffPrepCountReview: () => <p>TEST ONLY count sheets</p> }));
const queue = (asked, more = {}) => ({ store_id: "berts", day: asked, can_accept: true, can_send_back: true, waiting: { output: 0, prep_counts: 0, nightly_counts: 0 }, output: [], shortages: [], ...more });
const report = { id: stored.id, root_id: stored.root_id, track: "daily", staff_name: "Cook A", task_name: "Sauce", identity_verified: false, recorded_at: "2026-10-08T15:00:00Z" };
let root, container, keys, onOpen, onOpenOrder;
beforeEach(() => {
  global.IS_REACT_ACT_ENVIRONMENT = true; keys = 40; onOpen = jest.fn(); onOpenOrder = jest.fn(); Object.defineProperty(global, "crypto", { configurable: true, value: { randomUUID: () => `00000000-0000-4000-8000-${String(keys += 1).padStart(12, "0")}` } });
  api.currentSession.mockReturnValue({ user: { name: "Sample manager" } }); api.acceptanceQueue.mockImplementation((rid, asked) => Promise.resolve(queue(asked, asked === day ? { waiting: { output: 1, prep_counts: 0, nightly_counts: 0 }, output: [report] } : {})));
  api.staffProductionReviewSetup.mockResolvedValue(state()); api.bulkSupply.mockResolvedValue({ store_id: "berts", requests: [] }); api.ownerOrders.mockResolvedValue([]);
  api.previewStaffProductionDecision.mockImplementation((r, d, t, b) => Promise.resolve(decisionReview(b)));
  api.decideStaffProduction.mockImplementation((r, d, t, { reviewed, expected_review_hash, ...b }, k) => Promise.resolve(decisionAck(decisionReview(b), k)));
  root = createRoot(container = document.createElement("div")); document.body.appendChild(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); });
const render = (props = {}) => act(async () => root.render(<ApprovalsPage rid="berts" user={{ role: "manager", name: "Sample manager" }} drafts={new Map()} onOpen={onOpen} onOpenOrder={onOpenOrder} {...props} />));
const button = t => [...container.querySelectorAll("button")].find(b => b.textContent === t);
const press = async t => { const b = button(t); if (!b) throw new Error(`No button "${t}" in: ${container.textContent}`); await act(async () => b.click()); };
const text = () => container.textContent, summary = () => container.querySelector('[data-testid="approvals-summary"]').textContent;

test("nothing waiting says so", async () => { api.acceptanceQueue.mockImplementation((r, d) => Promise.resolve(queue(d))); await render(); expect(todayISO()).toBe(day); expect(summary()).toBe("Nothing is waiting"); expect(api.acceptanceQueue).toHaveBeenCalledTimes(7); });

test("a cook's report shows the amount against the plan and is accepted in one press", async () => {
  await render(); expect(summary()).toBe("1 thing waiting"); expect(text()).toContain("Cook A made it today"); expect(text()).toContain("2 bag"); expect(text()).toContain("of 4 bag planned"); expect(text()).toContain("Sent with a shared PIN"); expect(text()).toContain("Weighed or measured by the cook: 3 lb");
  api.acceptanceQueue.mockImplementation((r, d) => Promise.resolve(queue(d))); await press("Accept, it's finished");
  expect(api.decideStaffProduction.mock.calls[0][3]).toMatchObject({ submission_id: stored.id, decision: "accepted", task_complete: true, note: "Accepted by Sample manager", reviewed: true }); expect(summary()).toBe("Nothing is waiting"); expect(text()).toContain("Sauce: 2 bag accepted, finished.");
});

test("sending a report back needs a reason, and only a login that may sees it", async () => {
  await render(); await press("Send it back"); expect([...container.querySelectorAll("button")].filter(b => b.textContent === "Send it back")[0].disabled).toBe(true); await press("The amount looks wrong"); await press("Send it back");
  expect(api.decideStaffProduction.mock.calls[0][3]).toMatchObject({ decision: "rejected", task_complete: false, note: "The amount looks wrong" });
  api.acceptanceQueue.mockImplementation((r, d) => Promise.resolve(queue(d, { can_send_back: false, output: d === day ? [report] : [] }))); await act(async () => root.render(null)); await render(); expect(button("Send it back")).toBeUndefined();
  api.acceptanceQueue.mockImplementation((r, d) => Promise.resolve(queue(d, { can_accept: false, can_send_back: false, output: d === day ? [report] : [] }))); await act(async () => root.render(null)); await render(); expect(button("Accept, it's finished")).toBeUndefined(); expect(text()).toContain("needs a BOH Shift Leader or above");
});

test("an answer that isn't this report's is never taken as saved, and repeats the same request", async () => {
  api.decideStaffProduction.mockResolvedValueOnce({ decision: {} }); await render(); await press("Accept, more to come"); expect(text()).toContain("This wasn't confirmed"); expect(button("Accept, it's finished")).toBeUndefined();
  await press("Send it again"); const [a, b] = api.decideStaffProduction.mock.calls; expect(b[4]).toBe(a[4]); expect(b[3]).toEqual(a[3]);
  expect(text()).toContain("Sauce: 2 bag accepted."); expect(text()).not.toContain("went back");
});

test("a delivery, count sheets and an owner's order are on the same list", async () => {
  api.acceptanceQueue.mockImplementation((r, d) => Promise.resolve(queue(d, { waiting: { output: 0, prep_counts: 1, nightly_counts: 2 } })));
  api.bulkSupply.mockResolvedValue({ store_id: "berts", requests: [{ id: "b1", store_id: "berts", maker_store_id: "rudds", run_date: day, status: "sent", lines: [{ ordinal: 1, name: "Ranch", base_unit: "qt", source_unit: "bucket", factor: "16", sent_base_quantity: "32" }] }] });
  api.ownerOrders.mockResolvedValue([{ id: "po-1", restaurantId: "berts", vendor: "Invented Foods", lines: [{}], total: 50 }, { id: "po-2", restaurantId: "rudds", vendor: "Other", lines: [], total: 1 }]);
  await render({ user: { role: "owner", name: "Sample owner" } }); expect(summary()).toBe("5 things waiting"); expect(text()).toContain("TEST ONLY count sheets"); expect(text()).not.toContain("Other order");
  await press("Review order"); expect(onOpenOrder).toHaveBeenCalledWith("berts", "po-1"); await press("Open counts"); expect(onOpen).toHaveBeenCalledWith({ page: "counts" }); expect(button("It all came")).toBeTruthy();
});

test("opened from an older list, that day is checked too", async () => {
  api.acceptanceQueue.mockImplementation((r, d) => Promise.resolve(queue(d))); await render({ initialDay: "2026-09-20" }); expect(api.acceptanceQueue).toHaveBeenCalledTimes(8); expect(api.acceptanceQueue).toHaveBeenCalledWith("berts", "2026-09-20"); expect(text()).toContain("for the last 7 days and Sunday, Sep 20.");
});

test("a part that couldn't be read is named, and never reads as nothing waiting", async () => {
  api.acceptanceQueue.mockRejectedValue(new Error("down")); await render(); expect(summary()).toBe("Not everything could be checked"); expect(text()).toContain("Couldn't read what cooks reported: down"); expect(text()).not.toContain("Nothing is waiting");
});

test("Bulk entered on the prep tablet counts only what no manager has saved", () => {
  const l = (product_id, more = {}) => ({ product_id, store_id: "rudds", name: product_id, batch_base_yield: "4", source_unit: "qt", entry: { made: "2", made_in: "batches", batch_base_yield: "4", entered_by: "Sample cook" }, ...more });
  const s = { sections: [{ kind: "own", lines: [l("a"), l("b", { entry: null })] }, { kind: "made_for", request: { status: "requested" }, lines: [l("c", { ordinal: 1 })] }] };
  expect(bulkEntries({ s, p: {} })).toEqual({ n: 2, who: "Sample cook" }); s.sections[1].request.status = "sent"; expect(bulkEntries({ s, p: {} }).n).toBe(1);
});
