import React, { act } from "react";
import * as api from "../lib/api";
import { todayISO } from "../lib/calc";
import { countServer } from "../testFixtures/countServer";
import { page } from "../testFixtures/page";
import { ItemCountPage } from "./ItemCountPage";
jest.mock("../lib/api");
let server, p, drafts; const day = todayISO();
beforeEach(() => { server = countServer({ store: "berts", day }); Object.entries(server).forEach(([k, f]) => typeof f === "function" && api[k]?.mockImplementation?.(f)); api.currentSession.mockReturnValue({ user: { id: "login-1", name: "Sample manager" } }); drafts = new Map(); p = page(); });
afterEach(() => p.close());
const show = () => p.show(<ItemCountPage rid="berts" drafts={drafts} />), saves = () => server.state.sent.filter(([n]) => n === "saveItems").map(([, b]) => b), line = (b, code) => b.lines.find(l => l.item_code === code), tick = () => p.box.querySelector('input[type="checkbox"]');
const fill = async (area, amounts) => { for (const [name, v] of Object.entries(amounts)) await p.type(`${name} in ${area}`, v); };
async function walk() { await p.press("Start the count"); await fill("Walk-in", { "Sample shredded cheese": "2" }); await p.press("Next: Freezer"); await fill("Freezer", { "Sample fries": "3.5", "Sample shredded cheese": "1" }); await p.press("Next: Dry storage"); await fill("Dry storage", { "Sample flour": "50", "Sample fryer oil": "0", "Sample to-go boxes": "200" }); await p.press("Next: values"); }
const price = async () => { for (const [n, v] of [["Sample shredded cheese", "180"], ["Sample fries", "96.40"], ["Sample flour", "22.5"], ["Sample to-go boxes", "31"]]) await p.type(`Value of ${n}`, v); };

test("one area at a time, an item in two areas is added up, and a finished count is saved with its values", async () => {
  await show(); await walk(); expect(p.text()).toContain("5 counted + 0 not counted = 5 items"); expect(p.text()).toContain("3 case × 20 = 60 lb"); expect(p.box.querySelector('[aria-label="Value of Sample fryer oil"]')).toBeNull();   // none on hand is worth nothing
  await price(); expect(p.text()).toContain("$329.90"); expect(p.button("Save the count").disabled).toBe(true);
  await p.press("Last invoice prices"); await act(async () => tick().click()); await p.press("Save the count");
  const [body] = saves(); expect(body).toMatchObject({ scope_id: server.scope.header.id, layout_id: server.state.layout.header.id, count_date: day, timing: "before_receipts", corrects_snapshot_id: null, note: "Counted by Sample manager" });
  expect(line(body, "cheese")).toEqual({ item_code: "cheese", counted_quantity: null, counted_unit: "case", base_units_per_counted_unit: "20", inventory_value: "180", confirmed: true, note: "Last invoice prices", locations: [{ location_code: "walk-in", counted_quantity: "2" }, { location_code: "freezer", counted_quantity: "1" }] });
  expect(line(body, "oil")).toMatchObject({ inventory_value: "0", confirmed: true }); expect(p.text()).toContain("The food cost report can use it."); expect(p.all("count-row")[0].textContent).toContain("Finished"); expect(p.button("Start the count")).toBeDefined();
});
test("a count can be saved without values and finished later, on the same day's count", async () => {
  await show(); await walk(); await p.press("Save it, not finished"); expect(p.text()).toContain("saved, not finished"); expect(saves()[0].lines.every(l => !l.confirmed)).toBe(true);
  await p.press("Start the count"); expect(p.text()).toContain("already has a count"); await p.press("Stop for now");
  await p.press([...p.box.querySelectorAll("button")].find(b => b.textContent === "Finish it").getAttribute("aria-label")); expect(p.field("Sample shredded cheese in Walk-in").value).toBe("2");
  await p.press("Values and save4 of 5".replace("4", "1")); await price(); await p.type("Somewhere else the values come from", "Case labels"); await act(async () => tick().click()); await p.press("Save the count");
  expect(saves()[1]).toMatchObject({ corrects_snapshot_id: server.state.counts[1].id, count_date: day }); expect(p.all("count-row").map(r => /Replaced|Finished/.exec(r.textContent)[0])).toEqual(["Finished", "Replaced"]);
});
test("a blank is never sent as zero, and an item missing one of its areas isn't counted", async () => {
  await show(); await p.press("Start the count"); await fill("Walk-in", { "Sample shredded cheese": "2" }); await p.press("Values and save0 of 5"); expect(p.button("Save it, not finished").disabled).toBe(true); await p.press("Freezer0 of 2"); await fill("Freezer", { "Sample fries": "1." }); await p.press("Values and save0 of 5");
  expect(p.text()).toContain("Not counted: Sample shredded cheese, Sample flour, Sample fryer oil, Sample to-go boxes"); await p.press("Save it, not finished"); const [body] = saves();
  expect(line(body, "cheese")).toMatchObject({ base_units_per_counted_unit: null, inventory_value: null, confirmed: false, locations: [{ counted_quantity: "2" }, { counted_quantity: null }] }); expect(line(body, "fries").locations).toEqual([{ location_code: "freezer", counted_quantity: "1" }]);
});
test("what was typed is still there after leaving or a reload, and only for the same login", async () => {
  await show(); await p.press("Start the count"); await fill("Walk-in", { "Sample shredded cheese": "7" }); await p.press("Stop for now"); expect(p.text()).toContain("You have a count started"); await p.show(<div />); await show(); await p.press("Keep counting"); expect(p.field("Sample shredded cheese in Walk-in").value).toBe("7");
  api.currentSession.mockReturnValue({ user: { id: "login-2", name: "Someone else" } }); await p.show(<div />); await show(); expect(p.text()).not.toContain("You have a count started");
});
test("a lost answer is sent again as the same count", async () => {
  await show(); await walk(); server.state.lose.push("saveItems"); await p.press("Save it, not finished"); expect(p.text()).toContain("Network Error"); await p.press("Save it again"); expect(server.state.counts).toHaveLength(1); expect(p.text()).toContain("saved, not finished");
});
test("a size typed for one count goes with it, and has to say how much it holds", async () => {
  await show(); await p.press("Start the count"); await p.press("Dry storage0 of 3"); await p.type("What Sample flour is counted in", "other"); await p.type("Name of the Sample flour container", "bag"); await fill("Dry storage", { "Sample flour": "3" }); await p.press("Values and save0 of 5"); expect(p.text()).toContain("Say how big one is for Sample flour"); expect(p.button("Save it, not finished").disabled).toBe(true);
  await p.press("Dry storage1 of 3"); await p.type("lb in one Sample flour container", "25"); await p.press("Values and save0 of 5"); expect(p.text()).toContain("3 bag × 25 = 75 lb"); await p.press("Save it, not finished"); expect(line(saves()[0], "flour")).toMatchObject({ counted_unit: "bag", base_units_per_counted_unit: "25" });
});
test("without a saved walk order, items go by the storage area they have, and totals are sent for the item", async () => {
  server.state.layout = null; await show(); await p.press("Start the count"); expect(p.text()).toContain("No area set"); await fill("Walk-in", { "Sample shredded cheese": "2" }); await p.press("Values and save0 of 5"); await p.press("Save it, not finished"); const [body] = saves(); expect(body.layout_id).toBeUndefined(); expect(line(body, "cheese")).toMatchObject({ counted_quantity: "2" }); expect(line(body, "cheese").locations).toBeUndefined();
});
test("a count a closed food cost period stands on can't be counted again", async () => {
  await show(); await walk(); await p.press("Save it, not finished"); api.actualClosed.mockResolvedValue([{ period_status: "closed", opening_snapshot_id: server.state.counts[0].id, closing_snapshot_id: "x" }]); await p.press("Refresh"); expect(p.all("count-row")[0].textContent).toContain("Locked"); expect(p.all("count-row")[0].querySelector("button")).toBeNull();
});
