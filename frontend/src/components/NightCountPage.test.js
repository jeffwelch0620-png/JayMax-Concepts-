import React from "react";
import * as api from "../lib/api";
import { countNight } from "../lib/countDraft";
import { DEFAULT_TIMEZONE } from "../lib/zoneCount";
import { countServer } from "../testFixtures/countServer";
import { page } from "../testFixtures/page";
import { NightCountPage, shift } from "./NightCountPage";
jest.mock("../lib/api", () => ({ ...jest.createMockFromModule("../lib/api"), staffPrepCountsEnabled: false }));
let server, p; const noon = new Date("2026-12-23T23:30:00Z"), day = countNight(DEFAULT_TIMEZONE, noon), now = () => noon;
beforeEach(() => { server = countServer({ store: "berts", day }); Object.entries(server).forEach(([k, f]) => typeof f === "function" && api[k]?.mockImplementation?.(f)); api.currentSession.mockReturnValue({ user: { id: "login-1", name: "Sample manager" } }); p = page(); });
afterEach(() => p.close());
// Ranch in the cooler, then the two Daily items; the second of them is at the station too.
const WALK = ["Count in bucket", "4", "Next", "Count in third pan", "2", "Next", "Count in half pan", "1", "Next", "Count in third pan", "3", "Next"];
const show = props => p.show(<NightCountPage rid="berts" now={now} {...props} />), part = f => p.all(`night-${f}`)[0].textContent;

test("shows who counted each part tonight before anyone counts again", async () => {
  server.state.night[day] = { bulk: { event_id: "e", counted_by: "Sample closer", performed_at: `${day} 22:10:00+00:00`, lines: 11, corrected: false, not_counted: [] } };
  await show(); expect(p.text()).toContain("Not counted yet: Daily"); expect(p.text()).not.toContain("Salad Bar"); expect(part("bulk")).toContain("Sample closer"); expect(part("daily")).toContain("Nobody has saved this part"); expect(p.button("Count now")).toBeDefined();
});
test("a manager counts on the closers' new screen, with their own login and never a staff one", async () => {
  await show(); await p.press("Count now"); expect(p.text()).toContain("Not saved yet. 0 of 3 done."); expect(api.nativePrepObservationSetup).toHaveBeenCalledWith("berts"); expect(api.staffNightCountSetup).not.toHaveBeenCalled(); expect(p.box.querySelector('[data-testid="night-count"]')).not.toBeNull();
  const pick = async n => p.press(n); for (const b of WALK) await pick(b); expect(p.text()).toContain("Ready to save"); await pick("Save tonight's count");
  expect(api.saveNativePrepObservation).toHaveBeenCalledWith("berts", "count", expect.objectContaining({ reviewed: true, body: expect.objectContaining({ track: "bulk", business_date: day }) }), expect.any(String)); expect(api.staffNightCountSave).not.toHaveBeenCalled(); expect(p.text()).toContain("by Sample manager"); expect(api.currentStaffSession).not.toHaveBeenCalled();
  await p.press("Back to who counted"); expect(part("bulk")).toContain("Sample manager"); expect(part("daily")).toContain("Sample manager");
});
test("a prep day opens on the night before it, and a day still to come opens on tonight", async () => {
  await show({ initialDay: day }); expect(api.nightCountStatus.mock.calls[0]).toEqual(["berts", shift(day, -1)]); expect(part("bulk")).toContain("Sample pulled pork couldn't be found"); expect(p.button("Count now")).toBeUndefined(); await p.press("Next night"); expect(p.text()).toContain("Tonight");
  await p.show(<div />); await show({ initialDay: shift(day, 5) }); expect(api.nightCountStatus).toHaveBeenLastCalledWith("berts", day);
});
test("an answer for another store is never shown", async () => { api.nightCountStatus.mockResolvedValue({ store_id: "rudds", night: day, flows: [] }); await show(); expect(p.text()).toContain("another store or night"); expect(p.button("Count now")).toBeUndefined(); });
test("the count areas can be changed from here", async () => {
  api.saveNativePrepZones.mockResolvedValue({ header: { id: "z2" } }); await show(); await p.press("▸ Count areas and paper copy"); expect(p.button("Print a blank count")).toBeDefined(); expect(p.all("count-walk-paper")[0].textContent).toContain("WALK-IN COOLER"); expect(p.field("Zone name 1").value).toBe("Walk-in"); await p.type("Zone name 1", "Big walk-in"); await p.press("Save count zones"); expect(api.saveNativePrepZones.mock.calls[0][1].zones[0].name).toBe("Big walk-in"); expect(p.text()).toContain("Count areas saved.");
});
const saved = (at, who = "Sample closer") => ({ event_id: `e-${at}`, counted_by: who, performed_at: at, lines: 9, corrected: false, not_counted: [{ product_id: "x", name: "Sample slaw", reason: "not_reached" }], checks: [{ product_id: "y", name: "Sample sauce", asked: "last", counted: "52", compared_with: "14.5", base_unit: "qt", answer: "right" }] });
test("a count saved after midnight is that night's, says which day it's dated, and isn't taken for the next night's", async () => {
  server.state.night[shift(day, 1)] = { bulk: saved("2026-12-24 05:30:00+00:00"), daily: saved("2026-12-24 14:00:00+00:00", "Sample manager") };   // 12:30 AM and 9 AM at the store
  await show({ now: () => new Date("2026-12-24T05:40:00Z") }); expect(part("bulk")).toContain("Sample closer"); expect(part("bulk")).toContain("Sample sauce: 52 qt counted, and the last count was 14.5 qt. Marked as right."); expect(part("bulk")).toContain("Saved after midnight, so it's dated"); expect(p.text()).toContain("Not counted yet: Daily"); expect(p.button("Count what was missed")).toBeDefined();
  await p.show(<div />); await show({ now: () => new Date("2026-12-25T01:00:00Z") }); expect(p.text()).toContain("Not counted yet: Bulk, Daily"); expect(part("daily")).toContain("Not counted tonight. Sample manager counted it at"); expect(p.button("Count now")).toBeDefined();
});
test("last night's uncounted parts say that a count now won't reach this morning's prep", async () => { await show({ initialDay: day }); expect(p.text()).toContain("so this morning's prep won't read it"); });
test("a part that landed without an answer isn't sent again, and the part that was never sent still is", async () => {
  const drafts = new Map(); await show({ drafts }); await p.press("Count now"); for (const b of WALK) await p.press(b); server.state.lose.push("saveCount"); await p.press("Save tonight's count"); expect(p.text()).toContain("Network Error"); expect(drafts.size).toBe(1);
  await p.press("Back to who counted"); expect(part("bulk")).toContain("Sample manager"); await p.press("Count now"); expect(drafts.size).toBe(0); expect(p.text()).toContain("Not finished: Daily is not saved yet"); expect(p.text()).toContain("The numbers you typed earlier are still here");
  await p.press("Review and saveNot saved yet"); await p.press("Save tonight's count"); expect(p.text()).toContain("Tonight's count is done and saved"); expect(api.saveNativePrepObservation.mock.calls.map(c => c[2].body.track)).toEqual(["bulk", "daily"]);
});
test("a night that has passed says when its only count was early, and a landed save isn't asked for again", async () => {
  server.state.night[shift(day, -1)] = { bulk: saved(`${shift(day, -1)} 14:00:00+00:00`), daily: saved(`${day} 02:00:00+00:00`) }; await show({ initialDay: day }); expect(part("bulk")).toContain("That was before 3 PM, so nobody counted that night"); expect(p.text()).toContain("Not counted: Bulk"); expect(part("daily")).not.toContain("before 3 PM");
});
test("numbers typed in any order are still the same count, and a count from another night is never sent again", async () => {
  const drafts = new Map(); await show({ drafts }); await p.press("Count now");
  await p.press("Station0 of 1"); for (const b of ["Count in third pan", "3", "Next"]) await p.press(b); for (const b of WALK.slice(0, 9)) await p.press(b);
  api.saveNativePrepObservation.mockRejectedValueOnce(new Error("Network Error")); await p.press("Save tonight's count"); expect(p.text()).toContain("Network Error"); const [key] = drafts.keys(); expect(key).toContain(day);
  await p.press("Back to who counted"); await p.press("Count now"); await p.press("Review and saveNot saved yet"); await p.press("Save tonight's count again"); const calls = api.saveNativePrepObservation.mock.calls; expect(calls[1].slice(2)).toEqual(calls[0].slice(2));
});
