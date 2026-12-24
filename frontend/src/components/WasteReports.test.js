import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { WasteReports, storeInstant } from "./WasteReports";
import { PrepTab } from "./PrepTab";
import * as api from "../lib/api";

// Invented reports, names and items only.
jest.mock("../lib/api", () => ({ __esModule: true, wasteReports: jest.fn(), recordWasteReport: jest.fn(), decideWasteReport: jest.fn(),
  nativePrepObservationSetup: jest.fn(), previewNativePrepObservation: jest.fn(), listPrepItems: jest.fn(), prepDayDraft: jest.fn(),
  prepDayTasksEnabled: true, wasteIntakeEnabled: true, currentSession: jest.fn() }));

const report = changes => ({ id: "r1", entry_id: "invented-1", store_id: "berts", logged_at_local: "2026-12-20T21:15:30-05:00", business_date: "2026-12-20", timezone_name: "America/New_York",
  logged_by: "Invented Cook", item: "chkn tenders", amount: "2.5", unit: "pans", reason: "dropped", note: null, photo_ref: null, photo_url: null, revision: 0, details: 0, details_after_review: false, state: "waiting",
  decision: null, close_reason: null, review_note: null, record_voided: false, recorded: null, ...changes });
const list = (...reports) => ({ store: "berts", day: null, waiting: reports.filter(r => r.state === "waiting").length, reports });
const setup = { policy: { timezone_name: "America/New_York" }, rawItems: [{ code: "tenders", name: "Invented tenders", base_unit: "lb" }, { code: "x", name: "Invented unverified", base_unit: null }],
  products: [{ id: "v1", product_id: "p1", name: "Invented pork" }], profiles: [{ id: "u1", product_version_id: "v1", source_unit: "qt", base_units_per_source_unit: "2" }],
  lots: [{ id: "l1", product_id: "p1", sourceKind: "production", performed_at: "2026-12-20 14:00:00+00:00", remainingRecordedQuantity: "20", base_unit: "lb" }] };

let root, container, keys = 0;
beforeEach(() => {
  jest.resetAllMocks(); global.IS_REACT_ACT_ENVIRONMENT = true;
  Object.defineProperty(global, "crypto", { configurable: true, value: { randomUUID: () => `key-${++keys}` } });
  api.nativePrepObservationSetup.mockResolvedValue(setup); api.listPrepItems.mockResolvedValue([]); api.prepDayDraft.mockReturnValue(new Promise(() => {}));
  container = document.createElement("div"); document.body.appendChild(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); });
const q = id => container.querySelector(`[data-testid="${id}"]`);
const click = id => act(async () => q(id).click());
const type = (id, value) => act(async () => {
  const el = q(id); Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value").set.call(el, value);
  el.dispatchEvent(new Event(el.tagName === "SELECT" ? "change" : "input", { bubbles: true }));
});
const open = () => act(async () => root.render(<WasteReports rid="berts" />));
async function fill() {
  await click("waste-match-r1");
  await type("match-raw", "tenders"); await type("match-quantity", "4.5"); await type("match-category", "service_discard"); await type("match-note", "Weighed");
}

test("an entry shows as typed, and matching it saves the measured amount once even after a lost reply", async () => {
  api.wasteReports.mockResolvedValue(list(report()));
  api.previewNativePrepObservation.mockResolvedValue({ reviewHash: "h".repeat(64), review: { baseQuantity: "4.5", base_unit: "lb", business_date: "2026-12-20" } });
  api.recordWasteReport.mockRejectedValueOnce(new Error("Network Error")).mockResolvedValue({ report: report({ state: "recorded" }), replayed: true });
  await open();
  expect(q("waste-report-r1").textContent).toContain("chkn tenders · 2.5 pans · dropped");
  expect(q("waste-view-waiting").textContent).toBe("Waiting (1)");
  await fill();
  await click("match-preview");
  expect(container.querySelector('[role="alert"]').textContent).toContain("not already counted");
  expect(api.previewNativePrepObservation).not.toHaveBeenCalled();
  await click("match-separate");
  await click("match-preview");
  const [rid, purpose, body] = api.previewNativePrepObservation.mock.calls[0];
  expect([rid, purpose]).toEqual(["berts", "waste"]);
  // What staff typed is never used as the amount, item or unit.
  expect(body).toMatchObject({ source_kind: "raw", raw_item_code: "tenders", quantity: "4.5", source_unit: "lb", factor: "1", category: "service_discard", already_included_in_batch: false,
    performed_at: "2026-12-20T21:15:30-05:00", business_date: "2026-12-20", timezone_name: "America/New_York", note: "Weighed" });
  expect(q("match-review").textContent).toContain("4.5 lb of Invented tenders");
  await click("match-save");
  expect(container.querySelector('[role="alert"]').textContent).toContain("will not be recorded twice");
  api.wasteReports.mockResolvedValue(list());
  await click("match-save");
  const [first, second] = api.recordWasteReport.mock.calls;
  expect(first[2]).toEqual({ body, expected_review_hash: "h".repeat(64), reviewed: true, expected_revision: 0, expected_details: 0 });
  expect(second).toEqual(first);
  expect(container.textContent).toContain("Recorded as waste in Inventory.");
  expect(container.textContent).toContain("No waste reports are waiting.");
});

test("prepared food needs its unit and batch, and a corrected time stays on the logged day", async () => {
  api.wasteReports.mockResolvedValue(list(report()));
  api.previewNativePrepObservation.mockReturnValue(new Promise(() => {}));
  await open(); await fill();
  await type("match-kind", "prepared"); await type("match-product", "v1"); await type("match-profile", "u1"); await click("match-separate"); await click("match-preview");
  expect(container.querySelector('[role="alert"]').textContent).toContain("batch");
  await type("match-lot", "l1"); await type("match-time", "20:40"); await click("match-preview");
  expect(api.previewNativePrepObservation.mock.calls[0][2]).toMatchObject({ source_kind: "prepared", raw_item_code: null, product_version_id: "v1", profile_id: "u1", source_batch_id: "l1",
    source_unit: "qt", factor: "2", performed_at: "2026-12-21T01:40:00.000Z" });
});

test("a corrected time follows the store's clock on daylight-saving days", () => {
  const at = (day, time) => storeInstant(day, time, "America/New_York");
  expect([at("2026-12-20", "20:40"), at("2026-07-04", "20:40")]).toEqual(["2026-12-21T01:40:00.000Z", "2026-07-05T00:40:00.000Z"]);
  expect([at("2026-11-01", "00:30"), at("2026-11-01", "03:00")]).toEqual(["2026-11-01T04:30:00.000Z", "2026-11-01T08:00:00.000Z"]);   // clocks go back at 2 AM
  expect([at("2026-03-08", "01:30"), at("2026-03-08", "03:30")]).toEqual(["2026-03-08T06:30:00.000Z", "2026-03-08T07:30:00.000Z"]);   // clocks go forward at 2 AM
});

test("a report someone else reviewed says so and leaves the list", async () => {
  api.wasteReports.mockResolvedValueOnce(list(report())).mockResolvedValue(list());
  api.decideWasteReport.mockRejectedValue({ response: { status: 409, data: { detail: "This waste report changed since you opened it. Refresh and look again." } } });
  await open(); await click("waste-close-r1"); await type("close-reason", "duplicate"); await type("decide-note", "Same tray"); await click("decide-save");
  expect(api.decideWasteReport.mock.calls[0][2]).toEqual({ decision: "closed", close_reason: "duplicate", note: "Same tray", expected_revision: 0, expected_details: 0 });
  expect(container.querySelector('[role="status"]').textContent).toContain("changed since you opened it");
  expect(q("waste-report-r1")).toBeNull();
});

test("the daily log shows each outcome, and only a trusted photo address is a link", async () => {
  const link = "https://companion.example.invalid/waste/photos/a1";
  api.wasteReports.mockResolvedValue(list(
    report({ state: "recorded", revision: 1, recorded: { name: "Invented tenders", quantity: "4.5", unit: "lb", category: "service_discard" }, photo_ref: link, photo_url: link }),
    report({ id: "r2", state: "closed", revision: 1, close_reason: "duplicate", review_note: "Same tray", photo_ref: "https://elsewhere.example.invalid/p" }),
    report({ id: "r3", item: null, amount: null, unit: null, reason: null, photo_ref: "photo-3" })));
  await open(); await click("waste-view-day");
  expect(api.wasteReports.mock.calls[1][1]).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  expect(q("waste-report-r1").textContent).toContain("Recorded: 4.5 lb of Invented tenders");
  expect(q("waste-report-r1").querySelector("a").getAttribute("href")).toBe(link);
  expect(q("waste-report-r2").textContent).toContain("Closed without recording: Logged twice · Same tray");
  expect(q("waste-report-r2").querySelector("a")).toBeNull();
  expect(q("waste-reopen-r2")).not.toBeNull();
  expect(q("waste-report-r3").textContent).toContain("Photo only");
});

test("an entry with nothing filled in can still be matched, and details that arrive meanwhile start the form again", async () => {
  const blank = { item: null, amount: null, unit: null, reason: null };
  api.wasteReports.mockResolvedValueOnce(list(report(blank))).mockResolvedValue(list(report({ ...blank, item: "tendrs", details: 1 })));
  api.previewNativePrepObservation.mockResolvedValue({ reviewHash: "h".repeat(64), review: { baseQuantity: "4.5", base_unit: "lb", business_date: "2026-12-20" } });
  api.recordWasteReport.mockRejectedValue({ response: { status: 409, data: { detail: "This waste report changed since you opened it. Refresh and look again." } } });
  await open();
  expect(q("waste-report-r1").textContent).toContain("No details sent yet");
  await fill(); await click("match-separate"); await click("match-preview");
  expect(api.previewNativePrepObservation.mock.calls[0][2]).toMatchObject({ raw_item_code: "tenders", quantity: "4.5", source_unit: "lb" });
  await click("match-save");
  expect(api.recordWasteReport.mock.calls[0][2]).toMatchObject({ expected_revision: 0, expected_details: 0 });
  expect(container.querySelector('[role="status"]').textContent).toContain("changed since you opened it");
  expect(q("waste-report-r1").textContent).toContain("tendrs");
  expect(q("match-quantity").value).toBe("");
});

test("details that came after a review are pointed out", async () => {
  api.wasteReports.mockResolvedValue(list(
    report({ revision: 1, details: 1, decision: "closed", close_reason: "not_enough_detail", review_note: "Dark photo", details_after_review: true }),
    report({ id: "r2", state: "recorded", revision: 1, details: 1, decision: "recorded", recorded: { name: "Invented tenders", quantity: "4.5", unit: "lb", category: "other" }, details_after_review: true }),
    report({ id: "r3", details: 1 })));
  await open(); await click("waste-view-day");
  expect(q("waste-report-r1").textContent).toContain("closed for too little detail. The Companion has since sent more.");
  expect(q("waste-match-r1")).not.toBeNull();
  expect(q("waste-report-r2").textContent).toContain("sent more detail after this was reviewed");
  expect(q("waste-report-r3").textContent).not.toContain("sent more");
});

test("a slow reply for one view never replaces a newer one", async () => {
  let slow; api.wasteReports.mockReturnValueOnce(new Promise(r => { slow = r; })).mockResolvedValue(list(report({ id: "r2" })));
  await open(); await click("waste-view-day");
  await act(async () => slow(list(report())));
  expect(q("waste-report-r2")).not.toBeNull();
  expect(q("waste-report-r1")).toBeNull();
});

test("the Prep tab offers waste reports only to the positions that review them", async () => {
  api.wasteReports.mockResolvedValue(list());
  const tab = () => act(async () => root.render(<PrepTab rid="berts" items={[]} dishes={[]} prepStock={[]} prepLogs={[]} drafts={new Map()} />));
  api.currentSession.mockReturnValue({ user: { role: "manager", position: "SL-BOH" } });
  await tab(); expect(q("prep-subtab-waste")).toBeNull();
  api.currentSession.mockReturnValue({ user: { role: "manager", position: "KM" } });
  await tab(); await click("prep-subtab-waste");
  expect(q("waste-reports")).not.toBeNull();
  // In the new menu the same list is under Prep, More prep.
  await act(async () => root.render(<PrepTab key="more" tools rid="berts" items={[]} dishes={[]} prepStock={[]} prepLogs={[]} drafts={new Map()} />));
  await click("prep-subtab-waste");
  expect(q("waste-reports")).not.toBeNull();
});
