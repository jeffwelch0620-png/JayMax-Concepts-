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
  policy: null, tracks: { gp: "bulk", rib: "bulk", cuc: "daily" }, lastCounts: { rib: { business_date: "2026-12-20", base_quantity: "24" } }, pars: {},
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
const bulk = async () => { await press("2", "Add ½", "Next", "3", "Next", "2", "4", "Next"); };

test("counts box by box, saves once, and only calls the night done when every part is saved", async () => {
  await render();
  expect(status()).toBe("Not finished: Bulk and Daily are not saved yet");
  expect(unit()).toBe("bucket");
  await press("2", "Add ½"); expect(number()).toBe("2½");
  await click("Next"); expect(unit()).toBe("third pan");
  await press("3", "Next", "2", "4", "Next");
  expect(part().textContent).toContain("Ready to save Bulk");
  expect(part().textContent).toContain("2 counted + 0 can't count + 0 not reached = 2");
  await click("Save Bulk count");
  const [rid, sent, key] = api.staffNightCountSave.mock.calls[0];
  expect([rid, key, sent.reviewed, sent.expected_review_hash]).toEqual(["berts", "key-1", true, "a".repeat(64)]);
  expect(sent.body).toMatchObject({ track: "bulk", note: "Nightly count by Invented closer" });
  expect(sent.body.lines[0].zones.map(z => z.quantity)).toEqual(["2.5", "3"]);
  expect(sent.body.not_counted).toBeUndefined();
  // One part saved is not the night done.
  expect(status()).toBe("Not finished: Daily is not saved yet");
  await click("Next: Daily count"); await press("Count in quarter pan", "4", "Next", "Save Daily count");
  expect(status()).toBe("Tonight's count is done. All 2 parts are saved.");
});

test("last night's number is not on the page before the closer types, and an odd one gets a second look", async () => {
  await render();
  await press("1", "Next", "1", "Next");
  expect(part().textContent).toContain("Ribeye"); expect(part().textContent).not.toContain("24");
  await press("3", "Next");
  expect(part().querySelector('[role="alert"]').textContent).toContain("comes to 3 each. The last count was 24 each.");
  await press("Change it", "2", "0", "Next");
  expect(part().textContent).toContain("Ready to save Bulk");
});

test("a confirmed odd number is not asked about again", async () => {
  await render();
  await press("1", "Next", "1", "Next", "3", "Next", "Yes, that's right");
  expect(part().textContent).toContain("Ready to save Bulk");
  await click("Save Bulk count");
  expect(api.staffNightCountSave).toHaveBeenCalledTimes(1);
});

test("can't count needs a reason and sends no number", async () => {
  await render();
  await press("Can't count", "Couldn't find it");
  expect(part().textContent).toContain("Ribeye");
  await press("2", "4", "Next"); expect(part().textContent).toContain("1 counted + 1 can't count + 0 not reached = 2");
  await click("Save Bulk count");
  expect(api.staffNightCountSave.mock.calls[0][1].body).toMatchObject({ lines: [{ product_version_id: "v-rib" }], not_counted: [{ product_version_id: "v-gp", reason: "not_found" }] });
  expect(part().textContent).toContain("the prep sheet will say to check it first");
});

test("Save with a line left goes to that line and doesn't save", async () => {
  await render();
  await press("2", "Next", "Skip for now", "2", "4", "Next");   // the pan box comes round again
  await click("Skip for now");
  expect(part().textContent).toContain("1 line left");
  await click("Go to the first line left");
  expect(unit()).toBe("third pan");
  expect(api.staffNightCountPreview).not.toHaveBeenCalled(); expect(api.staffNightCountSave).not.toHaveBeenCalled();
});

test("a count with nothing counted is not sent", async () => {
  await render();
  await press("Can't count", "Couldn't get to it", "Can't count", "Couldn't get to it", "Save Bulk count");
  expect(part().querySelector('[role="alert"]').textContent).toContain("At least one item needs a number");
  expect(api.staffNightCountPreview).not.toHaveBeenCalled();
});

test("a reload restores numbers, reasons and checks for the same closer only", async () => {
  await render();
  await press("2", "Add ½", "Next", "1", "Next", "3", "Next", "Yes, that's right");
  await act(async () => root.render(<div />)); await render();
  expect(part().textContent).toContain("The numbers you typed earlier are still here.");
  await click("Review and saveNot saved yet");
  expect(part().textContent).toContain("Backup: 2½ bucket"); expect(part().textContent).toContain("Ready to save Bulk");
  await act(async () => root.render(<div />));
  api.currentStaffSession.mockReturnValue({ staff_member_id: "m-b", name: "Another invented closer" });
  await render();
  expect(number()).toBe("–"); expect(part().textContent).not.toContain("still here");
});

test("a lost reply retries with the same key and the same count", async () => {
  await render(); await bulk();
  api.staffNightCountSave.mockRejectedValueOnce(Object.assign(new Error("Network Error"), { request: {} }));
  await click("Save Bulk count");
  expect(part().textContent).toContain("No answer from the server"); expect(status()).toContain("Bulk and Daily are not saved yet");
  await click("Save Bulk count again");
  const [first, second] = api.staffNightCountSave.mock.calls;
  expect(second).toEqual(first); expect(api.staffNightCountPreview).toHaveBeenCalledTimes(1);
  expect(status()).toBe("Not finished: Daily is not saved yet");
});

test("a part saved earlier tonight says so after a reload, and a late count says how it is dated", async () => {
  api.staffNightCountSetup.mockResolvedValue({ ...setup, lastCounts: { cuc: { business_date: "2026-12-21", performed_at: "2026-12-22 02:10:00+00:00", base_quantity: "4" } } });
  await render(() => new Date("2026-12-22T05:20:00Z"));
  expect(status()).toBe("Not finished: Bulk is not saved yet");
  expect(container.textContent).toContain("a count saved now is dated 2026-12-22");
});

test("fixing a number after saving is not saved again until it is", async () => {
  await render(); await bulk(); await click("Save Bulk count"); await click("Fix a number");
  expect(status()).toBe("Not finished: Daily is not saved yet");
  await press("Change Ribeye, cut (14 oz)", "2", "2", "Next");
  expect(status()).toBe("Not finished: Bulk and Daily are not saved yet");
  await click("Save Bulk count");
  expect(api.staffNightCountSave.mock.calls.map(c => c[2])).toEqual(["key-1", "key-2"]);
});

test("nothing can be changed while a save is on its way", async () => {
  await render(); await bulk();
  let answer; api.staffNightCountSave.mockReturnValueOnce(new Promise(done => { answer = done; }));
  await click("Save Bulk count");
  expect(part().querySelector("fieldset").disabled).toBe(true); expect(part().querySelector('[aria-label="Notes for prep"]').matches(":disabled")).toBe(true);
  await act(async () => answer({ event: { id: "count-1" } }));
  expect(status()).toBe("Not finished: Daily is not saved yet");
});

test("a typed amount comes back in the container it was counted in, whatever the tablet used since", async () => {
  api.staffNightCountSetup.mockResolvedValue({ ...setup, tracks: { cuc: "daily" }, products: [setup.products[2]], profiles: [...setup.profiles, { id: "u-cuc-lb", product_version_id: "v-cuc", source_unit: "lb", base_units_per_source_unit: "1" }] });
  window.localStorage.setItem("jm.zoneUnit.cuc.walk-in", "u-cuc");
  await render(); expect(unit()).toBe("quarter pan"); await press("3");
  await act(async () => root.render(<div />)); window.localStorage.setItem("jm.zoneUnit.cuc.walk-in", "u-cuc-lb"); await render();
  await click("Review and saveNot saved yet"); expect(part().textContent).toContain("Walk-in: 3 quarter pan");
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
  await click("Save Bulk count");
  const { body } = api.staffNightCountSave.mock.calls[0][1];
  expect(body.lines.map(l => l.product_version_id)).toEqual(["v-rib"]); expect(body.not_counted).toEqual([{ product_version_id: "v-r", reason: "no_container" }]);
});

test("picking the bucket on the line is a choice, and is still asked about", async () => {
  api.staffNightCountSetup.mockResolvedValue({ ...setup, products: [setup.products[0]], tracks: { gp: "bulk" }, profiles: [setup.profiles[0]] });
  await render(); await press("1", "Next", "Count in bucket", "3", "Next");
  expect(part().textContent).toContain("3 full bucket on the line?"); expect(part().textContent).toContain("This item's pan isn't set up yet");
  await click("Yes, that's right"); await click("Save Bulk count");
  expect(api.staffNightCountSave.mock.calls[0][1].body.lines[0].zones.map(z => z.quantity)).toEqual(["1", "3"]);
});
