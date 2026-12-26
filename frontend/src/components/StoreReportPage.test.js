import React from "react";
import * as api from "../lib/api";
import { page } from "../testFixtures/page";
import { StoreReportPage } from "./StoreReportPage";
jest.mock("../lib/api", () => jest.createMockFromModule("../lib/api"));

// Every item, amount and name here is invented. "Today" is Wednesday, Nov 11; the report opens on Tuesday, a Bulk run day.
const DAY = "2026-11-10", TODAY = "2026-11-11", NOON = "2026-11-10 17:00:00.123456+00:00", EVENING = "2026-11-11 02:10:00.123456+00:00";
const flow = (track, more = {}) => ({ track, status: "submitted", items_in_scope: 3, count: { event_id: `count-${track}`, counted_by: "Sample closer", performed_at: EVENING, lines: 3, not_counted: [], checks: [], counted_later: [], corrected: false }, ...more });
const missing = track => ({ track, status: "missing", items_in_scope: 3, count: null });
const night = (flows, store_id = "berts", on = DAY) => ({ store_id, night: on, flows });
const amount = (base, factor = 4, unit = "pan") => ({ base_quantity: String(base), base_unit: "qt", quantity: String(base / factor), unit });
const item = (name, planned, made, state, more = {}) => ({ product_id: name, name, state, planned: amount(planned), made: amount(made), exceptions: [], comments: [], ...more });
const list = (items, more = {}) => ({ available: true, has_plan: true, status: "released", items, exceptions: [], ...more });
const none = () => ({ available: true, has_plan: false, items: [], exceptions: [{ code: "no_plan", text: "No dated plan is saved for this day." }] });
const progress = (store_id, prep_date, track, dated, bulk_run = null, other_production = []) => ({ store_id, prep_date, track, dated, bulk_run, other_production });
const line = (ordinal, name, asked, sent, got, more = {}) => ({ ordinal, product_id: name, name, base_unit: "fl_oz", source_unit: "bucket", factor: "640", requested_base_quantity: String(asked * 640), sent_base_quantity: sent == null ? null : String(sent * 640), held_base_quantity: sent == null ? null : "0", accepted_base_quantity: got == null ? null : String(got * 640), still_there_base_quantity: got == null ? null : "0", ...more });
const step = (action, created_at) => ({ action, created_at });
const request = (status, lines, more = {}) => ({ id: "run-1", store_id: "berts", maker_store_id: "rudds", run_date: DAY, kind: "scheduled", status, lines, events: [...(status === "requested" ? [] : [step("fulfill", "2026-11-10 22:20:00+00:00")]), ...(status === "accepted" ? [step("accept", "2026-11-10 22:37:00+00:00")] : [])], ...more });
const supply = (requests, more = {}) => ({ store_id: "berts", requests, open_shortfalls: [], made_not_received: { lots: [], recent: [] }, ...more });
const copy = (more = {}) => ({ run_day: true, own: null, made_for: [], copy: { maker_store_id: "rudds", lines: [], exceptions: [], ...more } });

let p, opened, days;
// The server names the day it was asked for.
const bulkGives = answer => api.bulkSupply.mockImplementation(async (rid, since, day) => ({ ...answer, day }));
beforeEach(() => {
  jest.useFakeTimers({ now: new Date(`${TODAY}T15:00:00Z`), doNotFake: ["nextTick", "setImmediate", "queueMicrotask"] });
  opened = []; days = { daily: list([item("Sample slaw", 24, 24, "finished"), item("Sample lettuce", 20, 8, "finished_short")]), salad: none(), bulk: none() };
  api.nightCountStatus.mockImplementation(async (rid, on) => night([flow("bulk"), flow("daily")], rid, on));
  bulkGives(supply([request("accepted", [line(1, "Sample sauce", 2, 2, 2)])]));
  api.prepProgress.mockImplementation(async (rid, day, track) => progress(rid, day, track, days[track], track === "bulk" ? copy() : null));
  p = page();
});
afterEach(async () => { await p.close(); jest.useRealTimers(); jest.clearAllMocks(); });
const show = (props = {}) => p.show(<StoreReportPage rid="berts" onOpen={id => opened.push(id)} pages={["managerOverview", "stock", "bulk", "foodCost"]} {...props} />);
const at = id => p.box.querySelector(`[data-testid="${id}"]`)?.textContent || "", flags = () => p.all("report-flag").map(f => f.textContent), tiles = () => p.all("report-tile").map(t => t.textContent);
const rowOf = name => p.all("report-item").find(r => r.textContent.includes(name))?.textContent;

test("it opens on yesterday, with that night's own closing count", async () => {
  await show();
  expect(at("report-day")).toBe("Tuesday, Nov 10"); expect(api.nightCountStatus).toHaveBeenCalledWith("berts", DAY); expect(api.prepProgress).toHaveBeenCalledWith("berts", DAY, "daily");
  expect(at("report-count-bulk")).toContain("Sample closer, 9:10 PM. 3 of 3 counted."); expect(tiles()).toEqual(["Closing countAll counted", "Prep made1 of 2", "Bulk receivedChecked in", "Worth a look1 thing"]);
});
test("each prep item shows what was needed, what was made and how short it was", async () => {
  await show();
  expect(rowOf("Sample slaw")).toBe("Sample slawNeeded: 6 panMade: 6 panResult: Made"); expect(rowOf("Sample lettuce")).toBe("Sample lettuceNeeded: 5 panMade: 2 panResult: Short 3 pan"); expect(at("report-prep-daily")).toContain("1 of 2 made");
  expect(flags()).toEqual(["Sample lettuce came up short5 pan needed, 2 pan saved."]); expect(at("report-prep-salad")).toContain("No prep list was made for this day.");
});
test("nothing recorded is said in words, never as a zero", async () => {
  days.daily = list([item("Sample slaw", 24, 0, "open"), item("Sample chili", 8, 0, "unconfirmed", { made: null }), item("Sample onion", 0, 0, "finished")]); await show();
  expect(rowOf("Sample slaw")).toBe("Sample slawNeeded: 6 panMade: None savedResult: No production saved"); expect(rowOf("Sample chili")).toContain("Made: Not confirmed"); expect(rowOf("Sample onion")).toBeUndefined(); expect(at("report-prep-daily")).toContain("1 other item needed nothing.");
  expect(p.text()).not.toMatch(/\b0 (pan|qt|bucket)/); expect(flags()).toEqual(["Daily prep isn't confirmedWhat was made of Sample chili isn't known.", "Sample slaw: no production saved6 pan needed."]);
});
test("prep whose progress couldn't be read is never none made, all made or all clear", async () => {
  const unread = name => item(name, 24, 0, "unconfirmed", { made: null }), message = "Task progress is not set up in this database; made amounts are not confirmed.";
  days.daily = list([unread("Sample slaw"), unread("Sample chili")], { message }); await show();
  expect(tiles()[1]).toBe("Prep madeNot confirmed"); expect(tiles()[3]).toBe("Worth a look1 thing"); expect(flags()).toEqual([`Daily prep isn't confirmedWhat was made of Sample slaw and Sample chili isn't known. ${message}`]);
  expect(at("report-prep-daily")).toContain(message); expect(at("report-prep-daily")).not.toMatch(/0 of 2/); expect(at("report-empty")).toBe("");
  await p.press("Day after"); expect(tiles()[1]).toBe("Prep madeNot confirmed"); expect(flags()).toHaveLength(1);
  days.daily = list([item("Sample slaw", 24, 24, "finished"), { ...unread("Sample chili"), not_linked: amount(8), exceptions: [{ code: "not_linked", text: "x" }] }]); await p.press("Day before");
  expect(tiles()[1]).toBe("Prep made1 of 2, not all confirmed"); expect(rowOf("Sample chili")).toContain("Not confirmed, 2 pan recorded"); expect(at("report-prep-daily")).toContain("1 of 2 made, 1 not confirmed");
});
test("an older night is judged by what was planned then, not by today's plans", async () => {
  days.daily = none();
  api.nightCountStatus.mockImplementation(async (rid, on) => night([flow("bulk", { items_in_scope: 9, items_planned_then: 3 }), { ...missing("daily"), items_in_scope: 0, items_planned_then: 2 }], rid, on)); await show();
  await p.press("Day before");
  expect(tiles()[0]).toBe("Closing count1 of 2 parts"); expect(at("report-count-bulk")).toContain("3 of 3 counted."); expect(at("report-count-daily")).toContain("Nobody saved this part."); expect(flags()).toContain("Daily wasn't countedNobody saved this part of the count that night.");
  api.nightCountStatus.mockImplementation(async (rid, on) => night([flow("bulk"), { ...missing("daily"), items_in_scope: 2, items_planned_then: 0 }], rid, on)); await p.press("Refresh");
  expect(tiles()[0]).toBe("Closing countAll counted"); expect(at("report-count-daily")).toBe(""); expect(flags()).toEqual([]);
});
test("what was made and never tied to the list isn't called missing", async () => {
  days.daily = list([item("Sample slaw", 24, 0, "open", { not_linked: amount(24), exceptions: [{ code: "not_linked", text: "x" }] })]); await show();
  expect(rowOf("Sample slaw")).toContain("6 pan more recorded, not tied to the list"); expect(flags()).toEqual(["Sample slaw isn't tied to the prep list6 pan needed, none tied to the list, 6 pan more recorded."]);
});
test("a part nobody counted, an item with no count and an odd number are each worth a look", async () => {
  const count = { ...flow("bulk").count, not_counted: [{ product_id: "h", name: "Sample ham", reason: "not_found" }], checks: [{ product_id: "s", name: "Sample sauce", asked: "possible", counted: "1664", compared_with: "976", base_unit: "fl_oz", answer: "right" }] };
  days.daily = list([item("Sample slaw", 24, 24, "finished")]); api.nightCountStatus.mockResolvedValue(night([flow("bulk", { count }), missing("daily")])); await show();
  expect(flags()).toEqual(["Sample ham has no countIt couldn't be found.", "Check the number for Sample sauce52 qt counted, and there could be 30.5 qt at most. Marked as right.", "Daily wasn't countedNobody saved this part of the count that night."]);
  expect(tiles()[0]).toBe("Closing count1 of 2 parts"); expect(at("report-count-daily")).toContain("Nobody saved this part.");
});
test("a count of the whole store is on every part, and what is wrong with it is said once", async () => {
  const count = { ...flow("bulk").count, event_id: "whole", whole_store: true, not_counted: [{ product_id: "h", name: "Sample ham", reason: "not_reached" }] };
  days.daily = list([item("Sample slaw", 24, 24, "finished")]); api.nightCountStatus.mockResolvedValue(night([flow("bulk", { count }), flow("daily", { count })])); await show(); expect(flags()).toHaveLength(1); expect(tiles()[0]).toBe("Closing count1 item missed"); expect(at("report-count-daily")).toContain("3 counted in the whole store.");
});
test("Bulk says what was asked for, sent and received, and what went missing", async () => {
  days.daily = none(); const lines = [line(1, "Sample sauce", 3, 2, 2), line(2, "Sample ham", 2, 2, 1), line(3, "Sample peppers", 2, 1, 1, { held_base_quantity: "640" }), line(4, "Sample onion", 0, 0, 0)];
  bulkGives(supply([request("accepted", lines)], { open_shortfalls: [{ request_id: "run-1", product_id: "Sample sauce" }, { request_id: "run-1", product_id: "Sample ham" }] })); await show(); const bulk = at("report-bulk");
  expect(bulk).toContain("The run for Tuesday, Nov 10. Signed off 5:20 PM. Checked in 5:37 PM."); expect(rowOf("Sample sauce")).toContain("Made 1 bucket short."); expect(rowOf("Sample ham")).toContain("1 bucket sent and not received."); expect(rowOf("Sample peppers")).toContain("Kept at Rudd's: 1 bucket"); expect(rowOf("Sample onion")).toBeUndefined();
  expect(flags()).toEqual(["Rudd's made less than was askedSample sauce: 1 bucket short.", "Less came than was sentSample ham: 1 bucket didn't come."]);
});
test("a shortage a later delivery made up stays on the record and isn't open any more", async () => {
  days.daily = none(); bulkGives(supply([request("accepted", [line(1, "Sample sauce", 3, 2, 2)])])); await show(); expect(rowOf("Sample sauce")).toContain("Made 1 bucket short."); expect(flags()).toEqual([]); expect(p.text()).toContain("Nothing stands out in what was recorded.");
});
test("Bulk still on its way, never signed off or never asked for is worth a look", async () => {
  days.daily = none(); bulkGives(supply([request("sent", [line(1, "Sample sauce", 2, 2)])])); await show(); expect(rowOf("Sample sauce")).toContain("Received: Not checked in"); expect(flags()).toEqual(["Bulk from Rudd's isn't checked inSigned off at 5:20 PM. Check in what arrived."]);
  bulkGives(supply([request("sent", [line(1, "Sample sauce", 2, 0, null, { held_base_quantity: "1280" })])])); await p.press("Refresh"); expect(rowOf("Sample sauce")).toContain("Sent: None"); expect(flags()).toEqual(["Bulk from Rudd's isn't checked inNone of it was sent. Rudd's kept it all there."]);
  bulkGives(supply([request("requested", [line(1, "Sample sauce", 2)])])); await p.press("Refresh"); expect(rowOf("Sample sauce")).toContain("Sent: Not signed off"); expect(flags()).toEqual(["Bulk from Rudd's isn't signed off yetUntil it is, nothing can be checked in."]);
  bulkGives(supply([])); api.prepProgress.mockImplementation(async (rid, day, track) => progress(rid, day, track, none(), track === "bulk" ? copy({ exceptions: [{ code: "not_requested", text: "x" }] }) : null)); await p.press("Refresh"); expect(at("report-bulk")).toContain("The Bulk count was never sent to Rudd's for this run."); expect(flags()).toEqual(["No Bulk was asked for on a run dayThe Bulk count was never sent to Rudd's for this run."]);
});
test("a delivery belongs to the days it was asked for, sent and checked in, on the store's own clock", async () => {
  // 1 AM on Nov 11 in Greenwich is 8 PM on Nov 10 at the store.
  bulkGives(supply([request("accepted", [line(1, "Late sauce", 1, 1, 1)], { run_date: "2026-11-06", events: [step("fulfill", "2026-11-06 22:00:00+00:00"), step("accept", "2026-11-11 01:00:00+00:00")] }), request("accepted", [line(1, "Old sauce", 1, 1, 1)], { id: "old", run_date: "2026-11-06", events: [step("fulfill", "2026-11-06 22:00:00+00:00"), step("accept", "2026-11-07 01:00:00+00:00")] })]));
  await show(); expect(p.all("report-bulk-move")).toHaveLength(1); expect(at("report-bulk-move")).toContain("Signed off Nov 6, 5:00 PM. Checked in 8:00 PM."); expect(p.text()).not.toContain("Old sauce");
});
test("Bulk is asked for by the report's own day, so an old run checked in that day is found", async () => {
  bulkGives(supply([request("accepted", [line(1, "Old sauce", 1, 1, 1)], { run_date: "2026-09-01", events: [step("fulfill", "2026-09-01 22:20:00+00:00"), step("accept", NOON)] })])); await show();
  expect(api.bulkSupply).toHaveBeenLastCalledWith("berts", TODAY, DAY); expect(tiles()[2]).toBe("Bulk receivedChecked in"); expect(at("report-bulk")).toContain("Checked in 12:00 PM.");
  await p.type("Day", "2025-10-20"); expect(api.bulkSupply).toHaveBeenLastCalledWith("berts", TODAY, "2025-10-20"); expect(tiles()[2]).toBe("Bulk receivedNone this day");
  api.bulkSupply.mockResolvedValue(supply([])); await p.press("Refresh"); expect(tiles()[2]).toBe("Bulk receivedNot read");
});
test("what came later from the Bulk kitchen's hold shows on its day, however long ago", async () => {
  bulkGives(supply([], { made_not_received: { lots: [{ name: "Sample ranch", past_date: true }], recent: [], on_day: [{ id: "m1", name: "Sample ranch", action: "received", base_quantity: "640", base_unit: "fl_oz", source_unit: "bucket", factor: "640", performed_at: NOON }] } })); await show();
  expect(at("report-bulk")).toContain("Sample ranch: 1 bucket received."); expect(flags()).toContain("Sample ranch at the Bulk kitchen is past its dateMade for this store and never received. Have it thrown out and record it.");
  await p.type("Day", "2026-10-20"); expect(at("report-bulk")).toContain("Sample ranch: 1 bucket received."); expect(at("report-bulk")).not.toContain("None was due"); expect(tiles()[2]).toBe("Bulk received1 item picked up"); expect(flags().join()).not.toContain("past its date");
});
test("Rudd's: what it made for Bert's is apart from its own prep, with nothing it still holds", async () => {
  const own = [{ product_id: "m", name: "Sample mac sauce", state: "made", need: amount(16, 16, "bucket"), made: amount(32, 16, "bucket"), exceptions: [], comments: [{ source: "Production note", text: "Bulk prep sheet: made 1 batch (1 bucket)\nComment: Extra for the weekend\nRun note: slow oven" }] }, { product_id: "x", name: "Sample cavatappi", state: "review_required", need: null, made: amount(0), exceptions: [{ code: "review_required", text: "No par is saved." }], comments: [] }];
  bulkGives({ ...supply([request("sent", [line(1, "Sample ranch", 2, 1, null, { held_base_quantity: "640" })])]), store_id: "rudds" });
  api.prepProgress.mockImplementation(async (rid, day, track) => progress(rid, day, track, none(), track === "bulk" ? { run_day: true, copy: null, own: { message: null, lines: own }, made_for: [{ store_id: "berts", lines: [{ product_id: "r", name: "Sample ranch", exceptions: [{ code: "review_required", text: "x" }] }] }] } : null, track === "daily" ? [{ product_id: "d", name: "Sample taco meat", made: { base_quantity: "10", base_unit: "lb" }, comments: [] }] : []));
  await show({ rid: "rudds" }); const prep = at("report-prep"), bulk = at("report-bulk");
  expect(prep).toContain("1 of 2 made"); expect(rowOf("Sample mac sauce")).toContain("Needed: 1 bucketMade: 2 bucketResult: Made, with extra"); expect(rowOf("Sample mac sauce")).toContain("Extra for the weekend."); expect(prep).not.toMatch(/Bulk prep sheet|slow oven/); expect(rowOf("Sample cavatappi")).toContain("Needed: Not worked out"); expect(prep).toContain("Made, with no need on recordSample taco meat: 10 lb"); expect(prep).not.toContain("Sample ranch");
  expect(bulk).toContain("Bulk sent to other stores"); expect(bulk).toContain("This is Bert's stock, so it's in none of this store's numbers."); expect(bulk).toContain("Sent: 1 bucket"); expect(bulk).not.toMatch(/Kept at|short/); expect(flags()).toEqual(["Sample cavatappi needs a lookNo par is saved."]);
});
test("a read that failed is named and never passes for a good day", async () => {
  api.nightCountStatus.mockRejectedValue(new Error("Offline")); await show();
  expect(p.text()).toContain("Couldn't read the count: Offline"); expect(tiles()[0]).toBe("Closing countNot read"); expect(tiles()[3]).toContain("not all read"); expect(at("report-count")).toContain("Couldn't be read.");
  api.nightCountStatus.mockResolvedValue(night([flow("bulk")], "berts", "2026-11-09")); await p.press("Refresh"); expect(p.text()).toContain("That answer was for another store or day.");
  api.nightCountStatus.mockResolvedValue(night([flow("bulk")])); api.bulkSupply.mockRejectedValue(new Error("Offline")); api.prepProgress.mockResolvedValue(progress("rudds", DAY, "daily", none())); await p.press("Refresh"); expect(tiles().slice(1, 3)).toEqual(["Prep madeNot all read", "Bulk receivedNot read"]); expect(p.text()).not.toContain("Nothing stands out");
});
test("a day with nothing recorded asks whether the store was closed", async () => {
  api.nightCountStatus.mockImplementation(async (rid, on) => night([missing("bulk"), missing("daily")], rid, on)); bulkGives(supply([])); days.daily = none(); await show();
  expect(at("report-empty")).toBe("No count, prep or Bulk work is saved for this day. If Bert's was closed, that's right. If it was open, nobody saved any."); expect(flags()).toEqual([]); expect(tiles()[3]).toBe("Worth a lookSee above");
});
test("a closed run day still shows the request nobody signed off, and not everything else as missed", async () => {
  api.nightCountStatus.mockImplementation(async (rid, on) => night([missing("bulk"), missing("daily")], rid, on)); days.daily = list([item("Sample slaw", 24, 0, "open")]); bulkGives(supply([request("requested", [line(1, "Sample sauce", 2)])])); await show();
  expect(at("report-empty")).toContain("If Bert's was closed"); expect(flags()).toEqual(["Bulk from Rudd's isn't signed off yetUntil it is, nothing can be checked in."]);
  bulkGives(supply([], { made_not_received: { lots: [], recent: [], on_day: [{ id: "m", name: "Sample ranch", action: "received", base_quantity: "640", base_unit: "fl_oz", source_unit: "bucket", factor: "640", performed_at: NOON }] } })); await p.press("Refresh"); expect(at("report-empty")).toBe(""); expect(flags()).toHaveLength(3);
});
test("a run whose amounts couldn't be worked out says why once, at either store", async () => {
  days.daily = none(); bulkGives(supply([])); const message = "No Bulk count from the night before this run, and no Bulk request sent yet.";
  api.prepProgress.mockImplementation(async (rid, day, track) => progress(rid, day, track, none(), track === "bulk" ? copy({ message }) : null)); await show(); expect(flags()).toEqual([`No Bulk was asked for on a run day${message}`]); expect(at("report-bulk")).toContain(message);
  const own = name => ({ product_id: name, name, state: "review_required", need: null, made: amount(name === "Sample ranch" ? 16 : 0, 16, "bucket"), exceptions: [{ code: "review_required", text: "Not in last night's Bulk count; a missing count is not zero" }], comments: [] });
  bulkGives({ ...supply([]), store_id: "rudds" }); api.prepProgress.mockImplementation(async (rid, day, track) => progress(rid, day, track, none(), track === "bulk" ? { run_day: true, copy: null, made_for: [], own: { message: "No Bulk count from the night before this run. Count Bulk items first.", lines: [own("Sample ranch"), own("Sample ham"), own("Sample pork")] } } : null)); await show({ rid: "rudds" });
  expect(flags()).toEqual(["Bulk amounts couldn't be worked outNo Bulk count from the night before this run. Count Bulk items first."]); expect(rowOf("Sample ranch")).toContain("Needed: None on recordMade: 1 bucketResult: Made"); expect(rowOf("Sample ham")).toBeUndefined(); expect(tiles()[1]).toBe("Prep madeNone on record");
});
test("a cook's report on a run item is found, and what the server says of last night is said of the right night", async () => {
  bulkGives({ ...supply([]), store_id: "rudds" }); const line = (name, exceptions, state = "open") => ({ product_id: name, name, state, need: state === "open" ? amount(16) : null, made: amount(0), exceptions, comments: [] }), look = text => [{ code: "review_required", text }];
  const own = [line("Sample ranch", []), line("Sample ham", look("Check before prep: last night's closer couldn't find it."), "review_required"), line("Sample pork", look("Not in last night's Bulk count; a missing count is not zero"), "review_required")];
  api.prepProgress.mockImplementation(async (rid, day, track) => progress(rid, day, track, track === "bulk" ? list([item("Sample ranch", 16, 0, "in_progress", { exceptions: [{ code: "waiting_acceptance", text: "x" }] })]) : none(), track === "bulk" ? { run_day: true, copy: null, made_for: [], own: { message: null, lines: own } } : null)); await show({ rid: "rudds" });
  expect(flags()).toEqual(["2 Bulk items need a lookSample ham: The closer the night before couldn't find it. Sample pork: Not in the Bulk count from the night before; a missing count is not zero.", "Accept or send back what was made: Sample ranchA cook's report is waiting in Approvals."]);
});
test("a note saved with what was made says why it came up short, without the app's own wording", async () => {
  const note = text => ({ source: "Production note", text }), short = comments => list([item("Sample slaw", 24, 12, "finished_short", { comments })]);
  days.daily = short([note("Ran out of cabbage")]); await show(); expect(rowOf("Sample slaw")).toContain("Ran out of cabbage."); expect(flags().join()).toContain("Ran out of cabbage.");
  days.daily = short([note("Cook reported 2 pan"), note("Reported from My shift"), note("Bulk prep sheet 2026-10-21: Sample cook made 2 pan"), note("Bulk prep sheet 2026-10-21: Sample cook made 1 pan\nComment: Case was bad\nMore comes Friday\nRun note: slow oven")]); await p.press("Refresh");
  expect(rowOf("Sample slaw")).toMatch(/Case was bad\s+More comes Friday\./); expect(p.text()).not.toMatch(/Cook reported|My shift|Bulk prep sheet 2026|slow oven/);
});
test("a batch corrected after it was put on the list isn't shown as none made", async () => {
  days.daily = list([item("Sample slaw", 24, 0, "review_required", { exceptions: [{ code: "review_required", text: "Production changed after it was recorded against this task; a manager reviews it." }] })]); await show(); expect(rowOf("Sample slaw")).toContain("Made: Changed since"); expect(flags()).toHaveLength(1);
});
test("many items with nothing saved are one line, and a list finished short today is said today", async () => {
  days.daily = list([item("Sample slaw", 24, 0, "open"), item("Sample chili", 8, 0, "open")]); await show(); expect(flags()).toEqual(["2 Daily items: no production savedSample slaw, 6 pan needed. Sample chili, 2 pan needed."]);
  days.daily = list([item("Sample slaw", 24, 8, "finished_short"), item("Sample chili", 8, 0, "open")]); api.nightCountStatus.mockImplementation(async (rid, on) => night([missing("daily")], rid, on)); await p.press("Day after"); expect(flags()).toEqual(["Sample slaw came up short6 pan needed, 2 pan saved."]);
});
test("the day is the stores' own, whatever clock the device is on", async () => {
  jest.setSystemTime(new Date("2026-11-12T01:30:00Z")); await show(); expect(at("report-day")).toBe("Tuesday, Nov 10");   // 8:30 PM on Nov 11 at the store
});
test("an older run says its needs come from today's pars", async () => {
  bulkGives({ ...supply([]), store_id: "rudds" }); api.prepProgress.mockImplementation(async (rid, day, track) => progress(rid, day, track, none(), track === "bulk" ? { run_day: true, copy: null, made_for: [], own: { message: null, lines: [{ product_id: "m", name: "Sample mac sauce", state: "made", need: amount(16), made: amount(16), exceptions: [], comments: [] }] } } : null));
  await show({ rid: "rudds" }); expect(p.text()).not.toContain("today's pars"); await p.press("Day before"); expect(p.text()).toContain("Needs are worked out from today's pars and recipes");
});
test("what a cook reported is said even when the item itself can't be worked out", async () => {
  bulkGives({ ...supply([]), store_id: "rudds" }); api.nightCountStatus.mockImplementation(async (rid, on) => night([missing("bulk")], rid, on));
  const own = { message: "No Bulk count from the night before this run. Count Bulk items first.", lines: [{ product_id: "Sample ranch", name: "Sample ranch", state: "review_required", need: null, made: amount(0), exceptions: [{ code: "review_required", text: "x" }], comments: [] }] };
  api.prepProgress.mockImplementation(async (rid, day, track) => progress(rid, day, track, track === "bulk" ? list([item("Sample ranch", 16, 0, "in_progress", { exceptions: [{ code: "waiting_acceptance", text: "x" }, { code: "shortage_reported", text: "x" }], comments: [{ source: "Shortage reported (equipment)", text: "Kettle was down" }] })]) : none(), track === "bulk" ? { run_day: true, copy: null, made_for: [], own } : null)); await show({ rid: "rudds" });
  expect(at("report-empty")).toBe(""); expect(flags()).toEqual(expect.arrayContaining(["Accept or send back what was made: Sample ranchA cook's report is waiting in Approvals.", "A cook reported Sample ranch shortKettle was down."]));
});
test("what was made on an item the list needed none of still shows", async () => {
  days.daily = list([item("Sample slaw", 0, 0, "open", { not_linked: amount(24), exceptions: [{ code: "not_linked", text: "x" }] })]); await show(); expect(rowOf("Sample slaw")).toContain("Needed: None"); expect(flags()).toEqual(["Sample slaw isn't tied to the prep listNone needed, none tied to the list, 6 pan more recorded."]);
});
test("a batch by the name of another store's Bulk item is shown and asked about, never dropped", async () => {
  bulkGives({ ...supply([]), store_id: "rudds" }); const made_for = [{ store_id: "berts", lines: [{ product_id: "b1", name: "Sample ranch" }, { product_id: "b2", name: "Sample onion" }] }];
  api.prepProgress.mockImplementation(async (rid, day, track) => progress(rid, day, track, track === "bulk" ? list([item("Sample onion", 16, 0, "open")]) : none(), track === "bulk" ? { run_day: true, copy: null, made_for, own: { message: null, lines: [] } } : null, track === "bulk" ? [{ product_id: "r", name: "Sample ranch", made: amount(16, 16, "bucket"), comments: [] }] : [])); await show({ rid: "rudds" });
  expect(at("report-prep-bulk")).toContain("Sample ranch: 1 bucket. Another store's Bulk has an item by this name. Check whose this is."); expect(p.text()).not.toContain("Sample onion");
});
test("whether Bulk was due isn't guessed when the run couldn't be read, was cancelled, or isn't over", async () => {
  days.daily = none(); bulkGives(supply([])); api.prepProgress.mockImplementation(async (rid, day, track) => { if (track === "bulk") throw new Error("Offline"); return progress(rid, day, track, days[track]); }); await show(); expect(at("report-bulk")).toContain("Couldn't tell whether any was asked for"); expect(tiles()[2]).toBe("Bulk receivedNot read");
  const unasked = copy({ exceptions: [{ code: "not_requested", text: "x" }] }); api.prepProgress.mockImplementation(async (rid, day, track) => progress(rid, day, track, none(), track === "bulk" ? unasked : null)); bulkGives(supply([request("cancelled", [line(1, "Sample sauce", 2)])])); await p.press("Refresh"); expect(at("report-bulk")).toContain("The request for this run was cancelled, and no other was sent.");
  bulkGives(supply([])); await p.press("Day after"); expect(at("report-bulk")).toContain("The Bulk count hasn't been sent to Rudd's for this run yet."); expect(flags()).toEqual([]);
});
test("extra Bulk that went missing is said, and so is a task finished today with none made", async () => {
  days.daily = none(); bulkGives(supply([request("accepted", [line(1, "Sample sauce", 2, 3, 2)])])); await show(); expect(flags()).toEqual(["Less came than was sentSample sauce: 1 bucket didn't come."]);
  bulkGives(supply([])); days.daily = list([item("Sample slaw", 24, 0, "finished_short")]); await p.press("Day after"); expect(flags()).toEqual(["Sample slaw: no production saved6 pan needed."]);
});
test("today is still going, so what isn't in yet isn't missed", async () => {
  await show(); expect(p.button("Day after").disabled).toBe(false); days.daily = list([item("Sample slaw", 24, 8, "in_progress"), item("Sample lettuce", 20, 0, "open")]); api.nightCountStatus.mockResolvedValue(night([missing("bulk"), missing("daily")], "berts", TODAY)); bulkGives(supply([])); await p.press("Day after");
  expect(at("report-day")).toBe("Wednesday, Nov 11, so far"); expect(p.button("Day after").disabled).toBe(true); expect(tiles()[0]).toBe("Closing countNot in yet"); expect(rowOf("Sample slaw")).toContain("Not finished"); expect(rowOf("Sample lettuce")).toContain("Not started"); expect(flags()).toEqual([]);
  await p.press("Day before"); expect(at("report-day")).toBe("Tuesday, Nov 10");
});
test("a cook's report waiting for a yes, and one that said short, are worth a look", async () => {
  days.daily = list([item("Sample slaw", 24, 0, "in_progress", { exceptions: [{ code: "waiting_acceptance", text: "x" }] }), item("Sample lettuce", 20, 20, "finished", { exceptions: [{ code: "shortage_reported", text: "x" }], comments: [{ source: "Shortage reported (out of an ingredient)", text: "Ran out at six" }, { source: "Plan note", text: "Made by Sample GM" }] })]); await show();
  expect(flags()).toEqual(["Accept or send back what was made: Sample slawA cook's report is waiting in Approvals.", "A cook reported Sample lettuce shortRan out at six."]); expect(p.text()).not.toContain("Made by Sample GM");
});
test("it links to the pages this login has and changes nothing", async () => {
  await show(); for (const t of ["Open the store dashboard", "See the latest numbers", "Open Bulk", "Weekly food cost"]) await p.press(t); expect(opened).toEqual(["managerOverview", "stock", "bulk", "foodCost"]); expect(p.button("Sales and prep")).toBeUndefined();
  await show({ pages: [] }); expect(p.button("Open Bulk")).toBeUndefined();
  for (const [name, fn] of Object.entries(api)) if (typeof fn === "function" && fn.mock?.calls.length) expect(["nightCountStatus", "bulkSupply", "prepProgress"]).toContain(name);
});
test("Papa's, with no Bulk from another store, has no Bulk part", async () => {
  api.prepProgress.mockImplementation(async (rid, day, track) => progress("papa", day, track, none())); api.nightCountStatus.mockResolvedValue(night([flow("daily")], "papa")); await show({ rid: "papa_leonis" }); expect(p.all("report-bulk")).toHaveLength(0); expect(api.bulkSupply).not.toHaveBeenCalled(); expect(tiles()).toHaveLength(3);
});
