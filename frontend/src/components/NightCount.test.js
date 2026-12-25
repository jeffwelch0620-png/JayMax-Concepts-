import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { NightCount } from "./NightCount";
import * as api from "../lib/api";

// The new nightly count, one box at a time, on invented people, items and counts.
jest.mock("../lib/api", () => ({ __esModule: true, staffNightCountSetup: jest.fn(), staffNightCountPreview: jest.fn(), staffNightCountSave: jest.fn(), currentStaffSession: jest.fn(), currentSession: jest.fn() }));

const setup = {
  products: [{ id: "v-gp", product_id: "gp", name: "Chopped green pepper", base_unit: "lb" }, { id: "v-rib", product_id: "rib", name: "Ribeye 14 oz", base_unit: "each" }, { id: "v-cuc", product_id: "cuc", name: "Sliced cucumbers", base_unit: "lb" }],
  profiles: [{ id: "u-bucket", product_version_id: "v-gp", source_unit: "bucket", base_units_per_source_unit: "17.5" }, { id: "u-third", product_version_id: "v-gp", source_unit: "third pan", base_units_per_source_unit: "2.5" },
    { id: "u-each", product_version_id: "v-rib", source_unit: "each", base_units_per_source_unit: "1" }, { id: "u-cuc", product_version_id: "v-cuc", source_unit: "quarter pan", base_units_per_source_unit: "2" }],
  policy: null, tracks: { gp: "bulk", rib: "bulk", cuc: "daily" }, lastCounts: { rib: { business_date: "2026-12-20", base_quantity: "24" } }, possible: { rib: { most: "24", last: "20", last_night: "2026-12-20", added: "4" } }, pars: {},
  zoneLayout: { header: { id: "layout-1" }, zones: [{ zone_code: "backup", name: "Backup", product_ids: ["gp"] }, { zone_code: "line", name: "Line", product_ids: ["gp", "rib"] }, { zone_code: "walk-in", name: "Walk-in", product_ids: ["cuc"] }] },
};
const now = () => new Date("2026-12-22T02:30:00Z");
let root, container, keys;
beforeEach(() => {
  window.localStorage.clear(); global.IS_REACT_ACT_ENVIRONMENT = true; keys = 0;
  Object.defineProperty(global, "crypto", { configurable: true, value: { randomUUID: () => `key-${keys += 1}` } });
  api.staffNightCountSetup.mockResolvedValue(setup);
  api.staffNightCountPreview.mockResolvedValue({ reviewHash: "a".repeat(64), review: { lines: [] } });
  api.staffNightCountSave.mockResolvedValue({ event: { id: "count-1" } });
  api.currentStaffSession.mockReturnValue({ staff_member_id: "m-a", name: "Invented closer" });
  root = createRoot(container = document.createElement("div")); document.body.appendChild(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); });
const render = (at = now) => act(async () => root.render(<NightCount rid="berts" now={at} />));
const part = () => container.querySelector("section:not([hidden])");
const click = async text => { const b = [...container.querySelectorAll("button")].find(x => !x.closest("[hidden]") && (x.textContent === text || x.getAttribute("aria-label") === text)); if (!b) throw new Error(`No button "${text}"`); await act(async () => b.click()); };
const press = async (...all) => { for (const k of all) await click(k); };
const status = () => container.querySelector('[data-testid="night-status"]').textContent;
const number = () => part().querySelector('[data-testid="night-number"]').textContent;
const unit = () => part().querySelector('[data-testid="night-unit"]').textContent;
// The cooler (green pepper, cucumbers), then the line (green pepper, ribeye).
const walk = async () => { await press("2", "Add ½", "Next", "Count in quarter pan", "4", "Next", "3", "Next", "2", "4", "Next"); };
const sent = () => api.staffNightCountSave.mock.calls.map(c => c[1].body), SAVE = "Save tonight's count";

test("one walk through the cooler and the line, one save, and a count for each prep list", async () => {
  await render();
  expect(status()).toBe("Not saved yet. 0 of 3 done."); expect([...part().querySelectorAll('nav b')].map(b => b.textContent)).toEqual(["Walk-in cooler", "Line", "Review and save"]);
  expect(unit()).toBe("bucket"); expect(part().textContent).toContain("Daily prep"); expect(part().textContent).not.toContain("Ribeye");
  await press("2", "Add ½"); expect(number()).toBe("2½");
  await press("Next", "Count in quarter pan", "4", "Next"); expect(unit()).toBe("third pan"); expect(part().textContent).toContain("Ribeye"); expect(part().textContent).not.toContain("cucumbers");
  await press("3", "Next", "2", "4", "Next");
  expect(part().textContent).toContain("Ready to save"); expect(part().textContent).toContain("3 counted + 0 can't count + 0 not reached = 3");
  expect(part().textContent).toContain("Green pepper, chopped: 51.25 lbWalk-in cooler: 2½ bucketChangeOn the line: 3 third panChange");
  await click(SAVE);
  expect(sent().map(b => [b.track, b.lines.map(l => l.product_version_id)])).toEqual([["bulk", ["v-gp", "v-rib"]], ["daily", ["v-cuc"]]]);
  expect(sent().map(b => b.performed_at)).toEqual(["2026-12-21T21:29:59-05:00", "2026-12-21T21:30:00-05:00"]);   // the server keeps one count per second
  expect(sent()[0]).toMatchObject({ note: "Nightly count by Invented closer" }); expect(sent()[0].lines[0].zones.map(z => z.quantity)).toEqual(["2.5", "3"]); expect(sent()[0].not_counted).toBeUndefined();
  expect(api.staffNightCountSave.mock.calls.map(c => [c[0], c[2], c[1].reviewed, c[1].expected_review_hash])).toEqual([["berts", "key-1", true, "a".repeat(64)], ["berts", "key-2", true, "a".repeat(64)]]);
  expect(status()).toBe("Tonight's count is done and saved.");
});

test("Salad Bar is left off the walk for now", async () => {
  api.staffNightCountSetup.mockResolvedValue({ ...setup, tracks: { ...setup.tracks, cuc: "salad" } }); await render();
  expect(status()).toBe("Not saved yet. 0 of 2 done."); expect(part().textContent).not.toContain("cucumbers");
});

test("last night's number is not on the page before the closer types, and an odd one gets a second look", async () => {
  await render(); await press("1", "Next", "Count in quarter pan", "1", "Next", "1", "Next");
  expect(part().textContent).toContain("Ribeye"); expect(part().textContent).not.toContain("24");
  await press("3", "2", "Next");
  expect(part().querySelector('[role="alert"]').textContent).toContain("comes to 32 each. There could be 24 each at most.20 each was counted on Sun, Dec 20, and 4 each was made or delivered since. Take a second look.");
  await press("Change it", "3", "Next");
  expect(part().textContent).toContain("Ready to save");
});

test("the total is only looked at once every place is counted, and a confirmed odd number is not asked about again", async () => {
  api.staffNightCountSetup.mockResolvedValue({ ...setup, keepsAnswers: true, possible: { gp: { most: "10", last: "10", last_night: "2026-12-20", added: "0" } } }); await render();
  await press("4", "Next"); expect(part().querySelector('[role="alert"]')).toBeNull();   // the cooler alone isn't the total
  await press("Count in quarter pan", "1", "Next", "1", "Next"); expect(part().querySelector('[role="alert"]').textContent).toContain("comes to 72.5 lb. There could be 10 lb at most.10 lb was counted on Sun, Dec 20, and nothing made or delivered since is in the app.");
  expect(part().querySelector('[role="alert"]').textContent).toContain("Walk-in cooler: 4 bucket · On the line: 1 third pan");
  await press("It's right. A delivery isn't in the app", "2", "4", "Next"); expect(part().textContent).toContain("Ready to save");
  await click(SAVE); expect(api.staffNightCountSave).toHaveBeenCalledTimes(2);
  expect(sent().map(x => x.answers)).toEqual([[{ product_version_id: "v-gp", asked: "possible", answer: "delivery_missing", compared_with: "10" }], undefined]);
});

test("an answer keeps what the closer was asked when the setup changes before a second save", async () => {
  const at = (most, added) => ({ gp: { most, last: "10", last_night: "2026-12-20", added } }), first = { ...setup, keepsAnswers: true, possible: at("10", "0") };
  api.staffNightCountSetup.mockResolvedValue(first); await render();
  await press("4", "Next", "Count in quarter pan", "1", "Next", "1", "Next", "It's right. A delivery isn't in the app", "2", "4", "Next");
  // Signed out and in again after a manager entered that delivery: possible now, and still more than double par, which nobody has asked about yet.
  api.staffNightCountSetup.mockResolvedValue({ ...first, possible: at("90", "80"), pars: { gp: "30" } });
  await act(async () => root.unmount()); root = createRoot(container); await render(); await press("Next");
  expect(part().querySelector('[role="alert"]').textContent).toContain("Par is 30 lb"); await press("Yes, that's right", SAVE);
  expect(sent()[0].answers).toEqual([{ product_version_id: "v-gp", asked: "possible", answer: "delivery_missing", compared_with: "10" }, { product_version_id: "v-gp", asked: "par", answer: "right", compared_with: "30" }]);
});

test("a server put back to an older version still gets the count, without the answers", async () => {
  api.staffNightCountSetup.mockResolvedValue({ ...setup, keepsAnswers: true, pars: { gp: "30" } }); await render();
  await press("4", "Next", "Count in quarter pan", "1", "Next", "1", "Next", "Yes, that's right", "2", "4", "Next");
  const was = api.staffNightCountPreview.getMockImplementation();
  api.staffNightCountPreview.mockImplementation((rid, body) => body.answers ? Promise.reject({ response: { status: 422, data: { detail: "Extra inputs are not permitted" } } }) : was(rid, body));
  await click(SAVE); expect(status()).toBe("Tonight's count is done and saved."); expect(sent().map(b => b.answers)).toEqual([undefined, undefined]);
});

test("can't count needs a reason, sends no number, and says it takes the other places off too", async () => {
  await render(); await press("2", "Next", "Skip for now", "Can't count");
  expect(part().textContent).toContain("This leaves the whole item off the count, the other places too. If there's just none here, go back and enter 0.");
  await click("Couldn't find it"); expect(part().textContent).toContain("Ribeye"); await press("2", "4", "Next", "Count in quarter pan", "1", "Next");
  expect(part().textContent).toContain("2 counted + 1 can't count + 0 not reached = 3");
  await click(SAVE);
  expect(sent()[0]).toMatchObject({ lines: [{ product_version_id: "v-rib" }], not_counted: [{ product_version_id: "v-gp", reason: "not_found" }] });
  expect(part().textContent).toContain("the prep sheet will say to check it first");
});

test("Save with a line left goes to that line and doesn't save", async () => {
  await render();
  await press("2", "Next", "Count in quarter pan", "1", "Next", "Skip for now", "2", "4", "Next");   // the pan box comes round again
  await click("Skip for now");
  expect(part().textContent).toContain("1 line left");
  await click("Go to the first line left");
  expect(unit()).toBe("third pan");
  expect(api.staffNightCountPreview).not.toHaveBeenCalled(); expect(api.staffNightCountSave).not.toHaveBeenCalled();
});

test("a count with nothing counted is not sent, and a list with nothing counted doesn't hold up the other", async () => {
  await render();
  await press("Can't count", "Couldn't get to it", "Can't count", "Couldn't get to it", "Can't count", "Couldn't get to it", SAVE);
  expect(part().querySelector('[role="alert"]').textContent).toContain("At least one item needs a number"); expect(api.staffNightCountPreview).not.toHaveBeenCalled();
  await press("Count Ribeye, cut (14 oz)", "2", "4", "Next", SAVE);
  expect(sent().map(b => b.track)).toEqual(["bulk"]); expect(part().querySelector('[role="alert"]').textContent).toBe("Bulk is saved. Nothing on Daily was counted, so there's no count to save for it. Tell a manager.");
  expect(status()).toBe("Not finished: Daily is not saved yet.");
});

test("a reload restores numbers, reasons and checks for the same closer only", async () => {
  await render();
  await press("2", "Add ½", "Next", "Count in quarter pan", "4", "Next", "1", "Next", "3", "2", "Next", "Yes, that's right");
  await act(async () => root.render(<div />)); await render();
  expect(part().textContent).toContain("The numbers you typed earlier are still here.");
  await click("Review and saveNot saved yet");
  expect(part().textContent).toContain("Walk-in cooler: 2½ bucket"); expect(part().textContent).toContain("Ready to save");
  await act(async () => root.render(<div />));
  api.currentStaffSession.mockReturnValue({ staff_member_id: "m-b", name: "Another invented closer" });
  await render();
  expect(number()).toBe("–"); expect(part().textContent).not.toContain("still here");
});

test("a lost reply retries with the same key and the same count, and the part that was in is not sent again", async () => {
  await render(); await walk();
  api.staffNightCountSave.mockResolvedValueOnce({ event: { id: "count-1" } }).mockRejectedValueOnce(Object.assign(new Error("Network Error"), { request: {} }));
  await click(SAVE);
  expect(part().querySelector('[role="alert"]').textContent).toContain("Bulk is saved. Daily isn't: No answer from the server"); expect(status()).toBe("Not finished: Daily is not saved yet.");
  await click(`${SAVE} again`);
  const [, first, second] = api.staffNightCountSave.mock.calls;
  expect(second).toEqual(first); expect(sent().map(b => b.track)).toEqual(["bulk", "daily", "daily"]); expect(api.staffNightCountPreview).toHaveBeenCalledTimes(2);
  expect(status()).toBe("Tonight's count is done and saved.");
});

test("after a reload only the part that failed is sent, and a changed one is sent again", async () => {
  await render(); await walk();
  api.staffNightCountSave.mockResolvedValueOnce({ event: { id: "count-1" } }).mockRejectedValueOnce(Object.assign(new Error("Refused"), { response: { status: 422, data: { detail: "Cucumbers changed" } } }));
  await click(SAVE); expect(part().textContent).toContain("Daily isn't: Cucumbers changed");
  await act(async () => root.render(<div />)); await render(); expect(status()).toBe("Not finished: Daily is not saved yet.");
  await press("Review and saveNot saved yet", "Change Ribeye, cut (14 oz)", "2", "2", "Next"); expect(status()).toBe("Not saved yet. 3 of 3 done.");
  await click(SAVE); expect(sent().slice(2).map(b => [b.track, b.lines.at(-1).zones[0].quantity])).toEqual([["bulk", "22"], ["daily", "4"]]);
  await act(async () => root.render(<div />)); await render(); expect(part().textContent).not.toContain("still here"); expect(status()).toBe("Not saved yet. 0 of 3 done.");   // all in, so nothing is kept
});

test("a part saved earlier tonight can be left alone, and a late count says how it is dated", async () => {
  api.staffNightCountSetup.mockResolvedValue({ ...setup, lastCounts: { gp: { business_date: "2026-12-21", performed_at: "2026-12-22 02:10:00+00:00", base_quantity: "40" } } });
  await render(() => new Date("2026-12-22T05:20:00Z"));
  expect(status()).toBe("Not finished: Daily is not saved yet."); expect(part().textContent).toContain("Bulk was already saved tonight.");
  expect(container.textContent).toContain("a count saved now is dated 2026-12-22");
  await press("Count in quarter pan", "4", "Next"); expect(part().textContent).toContain("1 counted + 0 can't count + 0 not reached = 1");
  await click(SAVE); expect(sent().map(b => b.track)).toEqual(["daily"]); expect(status()).toBe("Tonight's count is done and saved.");
});

test("counting a saved part again asks for all of it", async () => {
  api.staffNightCountSetup.mockResolvedValue({ ...setup, lastCounts: { gp: { performed_at: "2026-12-22 02:10:00+00:00", base_quantity: "40" }, cuc: { performed_at: "2026-12-22 02:10:00+00:00", base_quantity: "8" } } });
  await render(); expect(status()).toBe("Tonight's count is done and saved."); await press("2"); expect(status()).toBe("Not finished: Bulk is not saved yet.");
  await press("Next", "3", "Next", "2", "4", "Next"); expect(part().textContent).toContain("2 counted + 0 can't count + 0 not reached = 2");
  await click(SAVE); expect(sent().map(b => b.track)).toEqual(["bulk"]);
});

test("fixing a number after saving is not saved again until it is", async () => {
  await render(); await walk(); await click(SAVE); await click("Fix a number"); expect(status()).toBe("Tonight's count is done and saved.");
  await press("Change Ribeye, cut (14 oz)", "2", "2", "Next"); expect(status()).toBe("Not finished: Bulk is not saved yet.");
  await click(SAVE); expect(sent().map(b => b.track)).toEqual(["bulk", "daily", "bulk"]); expect(api.staffNightCountSave.mock.calls.map(c => c[2])).toEqual(["key-1", "key-2", "key-3"]);
});

test("the review opens each place on its own, and an odd total lets the closer pick which place to fix", async () => {
  api.staffNightCountSetup.mockResolvedValue({ ...setup, possible: { gp: { most: "20", last: "0", last_night: "2026-12-20", added: "20" } } }); await render();
  await press("4", "Next", "Count in quarter pan", "1", "Next", "1", "Next"); expect(part().querySelector('[role="alert"]').textContent).toContain("None was counted on Sun, Dec 20, and 20 lb was made or delivered since."); await press("Change the walk-in cooler"); expect(unit()).toBe("bucket"); expect(number()).toBe("4");
  await press("1", "Next", "2", "4", "Next"); expect(part().textContent).toContain("Ready to save");
  await click("Change Green pepper, chopped, On the line"); expect(unit()).toBe("third pan"); await click(`Review and saveNot saved yet`);
  await click("Change Green pepper, chopped, Walk-in cooler"); expect(unit()).toBe("bucket");
});

test("a list that's in is marked on the walk, takes no label until it's counted again, and has nothing new to save", async () => {
  const at = "2026-12-22 02:10:00+00:00"; api.staffNightCountSetup.mockResolvedValue({ ...setup, lastCounts: { gp: { performed_at: at, base_quantity: "40" }, cuc: { performed_at: at, base_quantity: "8" } } });
  await render(); expect(part().textContent).toContain("Saved tonight"); expect(part().textContent).toContain("count it again"); expect([...part().querySelectorAll("button")].some(b => b.textContent === "Running low")).toBe(false);
  await click("Review and saveSaved"); expect(part().textContent).toContain("Tonight's count is saved"); expect([...part().querySelectorAll("button")].find(b => b.textContent === "Nothing new to save").disabled).toBe(true); expect(part().querySelector('[aria-label="Thrown out"]').disabled).toBe(true);
  await click("Walk-in cooler0 of 2"); await press("2"); expect([...part().querySelectorAll("button")].some(b => b.textContent === "Running low")).toBe(true);
});

test("a list that landed is remembered even if the page closes before the next one answers", async () => {
  await render(); await walk(); api.staffNightCountSave.mockResolvedValueOnce({ event: { id: "count-1" } }).mockReturnValueOnce(new Promise(() => {}));
  await click(SAVE); await act(async () => root.unmount()); root = createRoot(container); await render();
  expect(status()).toBe("Not finished: Daily is not saved yet."); await press("Review and saveNot saved yet", `${SAVE} again`); expect(api.staffNightCountSave.mock.calls.map(c => c[2])).toEqual(["key-1", "key-2", "key-2"]);
});

test("a save whose answer was lost keeps its key and its time through a reload", async () => {
  let at = "2026-12-22T02:30:00Z"; const clock = () => new Date(at); await render(clock); await walk(); api.staffNightCountSave.mockRejectedValueOnce(Object.assign(new Error("Network Error"), { request: {} }));
  await click(SAVE); at = "2026-12-22T02:41:00Z"; await act(async () => root.unmount()); root = createRoot(container); await render(clock);
  await press("Review and saveNot saved yet", `${SAVE} again`); const [first, again, daily] = api.staffNightCountSave.mock.calls;
  expect(again).toEqual(first); expect([daily[1].body.track, daily[2]]).toEqual(["daily", "key-2"]); expect(status()).toBe("Tonight's count is done and saved.");
});

test("a save that finishes after the closer left and came back doesn't undo what was typed since", async () => {
  await render(); await walk(); let bulk; api.staffNightCountSave.mockReturnValueOnce(new Promise(done => { bulk = done; }));
  await click(SAVE); await act(async () => root.render(<div />)); await render(); await press("Review and saveNot saved yet", "Change Ribeye, cut (14 oz)", "2", "2");
  await act(async () => bulk({ event: { id: "count-1" } }));   // both lists land, with the 24 typed before
  await act(async () => root.render(<div />)); await render(); await click("Review and saveNot saved yet");
  expect(part().textContent).toContain("Walk-in and line: 22 each"); expect(status()).toBe("Not finished: Bulk is not saved yet.");
});

test("nothing can be changed while a save is on its way", async () => {
  await render(); await walk();
  let answer; api.staffNightCountSave.mockReturnValueOnce(new Promise(done => { answer = done; }));
  await click(SAVE);
  expect(part().querySelector("fieldset").disabled).toBe(true); expect(part().querySelector('[aria-label="Notes for prep"]').matches(":disabled")).toBe(true);
  await act(async () => answer({ event: { id: "count-1" } }));
  expect(status()).toBe("Tonight's count is done and saved.");
});

test("a typed amount comes back in the container it was counted in, whatever the tablet used since", async () => {
  api.staffNightCountSetup.mockResolvedValue({ ...setup, tracks: { cuc: "daily" }, products: [setup.products[2]], profiles: [...setup.profiles, { id: "u-cuc-lb", product_version_id: "v-cuc", source_unit: "lb", base_units_per_source_unit: "1" }] });
  window.localStorage.setItem("jm.zoneUnit.cuc.walk-in", "u-cuc");
  await render(); expect(unit()).toBe("quarter pan"); await press("3");
  await act(async () => root.render(<div />)); window.localStorage.setItem("jm.zoneUnit.cuc.walk-in", "u-cuc-lb"); await render();
  await click("Review and saveNot saved yet"); expect(part().textContent).toContain("Walk-in cooler: 3 quarter pan");
});

test("a line with no pan set up asks for the container before a number, and is never saved as a bucket by default", async () => {
  // Ranch at Bert's on Dec 21: 3 pans on the line, only a bucket set up.
  api.staffNightCountSetup.mockResolvedValue({ ...setup, products: [{ id: "v-r", product_id: "r", name: "Ranch (Bert's)", base_unit: "fl_oz" }, setup.products[1]], tracks: { r: "bulk", rib: "bulk" }, lastCounts: {},
    profiles: [{ id: "u-r", product_version_id: "v-r", source_unit: "bucket", base_units_per_source_unit: "512" }, setup.profiles[2]],
    zoneLayout: { header: { id: "layout-1" }, zones: [{ zone_code: "backup", name: "Backup", product_ids: ["r"] }, { zone_code: "line", name: "Line", product_ids: ["r", "rib"] }] } });
  await render(); expect(unit()).toBe("bucket"); await press("1", "Next");
  expect(part().querySelector('[data-testid="pick-container"]').textContent).toContain("What is it in?");
  expect(part().querySelector('[data-testid="night-number"]')).toBeNull();
  await act(async () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "3" })));   // an attached keyboard can't get past it either
  await click("Skip for now"); await press("2", "4", "Next");
  expect(part().querySelector('[data-testid="pick-container"]')).not.toBeNull();   // back to the one left
  await press("Can't count", "Its container isn't listed");
  await click(SAVE);
  const { body } = api.staffNightCountSave.mock.calls[0][1];
  expect(body.lines.map(l => l.product_version_id)).toEqual(["v-rib"]); expect(body.not_counted).toEqual([{ product_version_id: "v-r", reason: "no_container" }]);
});

test("picking the bucket on the line is a choice, and is still asked about", async () => {
  api.staffNightCountSetup.mockResolvedValue({ ...setup, products: [setup.products[0]], tracks: { gp: "bulk" }, profiles: [setup.profiles[0]] });
  await render(); await press("1", "Next", "Count in bucket", "3", "Next");
  expect(part().textContent).toContain("3 full bucket on the line?"); expect(part().textContent).toContain("This item's pan isn't set up yet");
  await click("Yes, that's right"); await click(SAVE);
  expect(api.staffNightCountSave.mock.calls[0][1].body.lines[0].zones.map(z => z.quantity)).toEqual(["1", "3"]);
});
