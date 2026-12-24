import React, { act } from "react";
import * as api from "../lib/api";
import { todayISO } from "../lib/calc";
import { countServer } from "../testFixtures/countServer";
import { page } from "../testFixtures/page";
import { carry, startCount } from "../lib/itemCount";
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
  expect(line(body, "cheese")).toMatchObject({ counted_quantity: null, inventory_value: null, confirmed: false, locations: [{ counted_quantity: "2" }, { counted_quantity: null }] }); expect(line(body, "fries").locations).toEqual([{ location_code: "freezer", counted_quantity: "1" }]);
});
test.each([["numbers typed after leaving and coming back stay", true], ["an untouched count is done with", false]])("when a save that was on its way lands, %s", async (_, more) => {
  let land; api.actualSaveCount.mockImplementationOnce((...a) => new Promise(r => { land = () => r(server.actualSaveCount(...a)); })); await show(); await walk(); await p.press("Save it, not finished"); await p.show(<div />); await show(); if (more) { await p.press("Keep counting"); await fill("Walk-in", { "Sample shredded cheese": "9" }); }
  await act(async () => land()); await p.show(<div />); await show(); expect(p.text().includes("You have a count started")).toBe(more); if (more) { await p.press("Keep counting"); expect(p.field("Sample shredded cheese in Walk-in").value).toBe("9"); }
});
test("changing a typed size says which other areas it also measures, and keeps their numbers", async () => {
  const size = "lb in one Sample shredded cheese container", says = "This size is used for Sample shredded cheese in Walk-in too."; await show(); await p.press("Start the count"); await p.type("What Sample shredded cheese is counted in", "other"); await p.type("Name of the Sample shredded cheese container", "tub"); await p.type(size, "5"); expect(p.text()).not.toContain("This size is used"); await fill("Walk-in", { "Sample shredded cheese": "3" });
  await p.press("Next: Freezer"); await fill("Freezer", { "Sample shredded cheese": "1" }); expect(p.text()).not.toContain(says); await p.type(size, "10"); expect(p.text()).toContain(says); expect(p.text()).toContain("Total: 4 tub"); await p.press("Next: Dry storage"); expect(p.text()).not.toContain(says);
});
test("what was typed is still there after leaving or a reload, and only for the same login", async () => {
  await show(); await p.press("Start the count"); await fill("Walk-in", { "Sample shredded cheese": "7" }); await p.press("Stop for now"); expect(p.text()).toContain("You have a count started"); await p.show(<div />); await show(); await p.press("Keep counting"); expect(p.field("Sample shredded cheese in Walk-in").value).toBe("7");
  api.currentSession.mockReturnValue({ user: { id: "login-2", name: "Someone else" } }); await p.show(<div />); await show(); expect(p.text()).not.toContain("You have a count started");
});
test("a lost answer is sent again as the same count", async () => {
  await show(); await walk(); server.state.lose.push("saveItems"); await p.press("Save it, not finished"); expect(p.text()).toContain("This wasn't confirmed"); await p.press("Save it again"); expect(server.state.counts).toHaveLength(1); expect(p.text()).toContain("saved, not finished");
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
const row = n => p.all("count-row")[n], open = async n => act(async () => row(n).querySelector("button").click()), finish = async () => act(async () => tick().click());
test("finishing a count keeps the unit an unfinished item was counted in", async () => {
  await show(); await p.press("Start the count"); await p.type("What Sample shredded cheese is counted in", "1"); await fill("Walk-in", { "Sample shredded cheese": "2" }); await p.press("Dry storage0 of 3"); await fill("Dry storage", { "Sample flour": "1" }); await p.press("Values and save0 of 5"); await p.press("Save it, not finished"); expect(line(saves()[0], "cheese")).toMatchObject({ counted_unit: "lb", base_units_per_counted_unit: "1" });
  await open(0); await p.press("Freezer0 of 2"); await fill("Freezer", { "Sample shredded cheese": "1" }); await p.press("Values and save0 of 5"); expect(p.text()).toContain("3 lb"); expect(p.text()).not.toContain("60 lb");
  const old = server.state.full[server.state.counts[0].id].lines.find(l => l.item_code === "cheese"); expect(startCount({ scope: server.scope, walk: { areas: [] }, profiles: [], recount: { header: {}, lines: [{ ...old, counted_unit: "tub", base_units_per_counted_unit: null }] } }).units.cheese).toEqual({ unit: "tub", per: "" });
});
test("a new amount needs its value again, none on hand never carries one, and each item's own source stays", async () => {
  await show(); await walk(); await price(); await p.press("Last invoice prices"); await finish(); await p.press("Save the count"); await open(0); expect(p.text()).toContain("Its note: Counted by Sample manager"); await p.press("Values and save5 of 5"); expect(p.field("Value of Sample flour").value).toBe("22.50");
  await p.press("Dry storage3 of 3"); await fill("Dry storage", { "Sample flour": "500", "Sample fryer oil": "6" }); await p.press("Values and save3 of 5"); expect(p.field("Value of Sample flour").value).toBe(""); expect(p.field("Value of Sample fryer oil").value).toBe("");
  await p.type("Value of Sample flour", "225"); await p.type("Value of Sample fryer oil", "40"); await finish(); expect(p.button("Save the count").disabled).toBe(true); await p.press("Price on the case"); await finish(); await p.press("Save the count"); const b = saves()[1]; expect([line(b, "flour"), line(b, "fries")].map(l => [l.inventory_value, l.note])).toEqual([["225", "Price on the case"], ["96.40", "Last invoice prices"]]);
});
test("a new walk order keeps what was typed, and names an item whose area is gone", async () => {
  await show(); await p.press("Start the count"); await fill("Walk-in", { "Sample shredded cheese": "2" }); await p.press("Dry storage0 of 3"); await fill("Dry storage", { "Sample flour": "9" }); await p.press("Stop for now");
  server.state.layout = { header: { id: "new-layout", scope_id: server.scope.header.id, revision: 2 }, locations: [{ location_code: "cooler", name: "Cooler", items: ["cheese", "fries"] }, { location_code: "back-room", name: "Back room", items: ["cheese"] }, { location_code: "dry-storage", name: "Dry storage", items: ["flour", "oil", "boxes"] }] };
  await p.press("Refresh"); await p.press("Keep counting"); expect(p.text()).toContain("Count these again: Sample shredded cheese."); await p.press("Dry storage1 of 3"); expect(p.field("Sample flour in Dry storage").value).toBe("9");
});
test("a day that already has a count takes the new numbers onto it, unless a closed period uses it, and a count can be started over", async () => {
  await show(); await walk(); await p.press("Save it, not finished"); await p.press("Start the count"); await fill("Walk-in", { "Sample shredded cheese": "8" }); await p.press("Open that count"); expect(p.field("Sample shredded cheese in Walk-in").value).toBe("8"); await p.press("Freezer1 of 2"); expect(p.field("Sample fries in Freezer").value).toBe("3.5"); expect(p.field("Sample shredded cheese in Freezer").value).toBe("");
  await p.press("Start over"); await p.press("Yes, start over"); expect(p.field("Sample shredded cheese in Walk-in").value).toBe("2"); await p.press("Stop for now"); expect(p.text()).not.toContain("You have a count started");
  api.actualClosed.mockResolvedValue([{ period_status: "closed", opening_snapshot_id: server.state.counts[0].id, closing_snapshot_id: "x" }]); await p.press("Refresh"); await p.press("Start the count"); expect(p.text()).toContain("a closed food cost period uses it"); expect(p.button("Open that count")).toBeUndefined();
});
test("a number cleared from a count being finished stays cleared, and opening a count that can't be read says so", async () => {
  await show(); await walk(); await p.press("Save it, not finished"); await open(0); await fill("Walk-in", { "Sample shredded cheese": "" }); await p.press("Stop for now"); expect(row(0).textContent).toContain("Keep counting"); await open(0); expect(p.field("Sample shredded cheese in Walk-in").value).toBe("");
  await p.press("Stop for now"); await p.press("Start the count"); api.actualCount.mockRejectedValueOnce(new Error("Server is away")); await p.press("Open that count"); expect(p.text()).toContain("Server is away");
});
test("another unit clears what the item had in its other areas and says so, and a size typed for one count doesn't", async () => {
  await show(); await p.press("Start the count"); await fill("Walk-in", { "Sample shredded cheese": "2" }); await p.press("Next: Freezer"); expect(p.text()).toContain("Total: not finished"); await fill("Freezer", { "Sample shredded cheese": "10" }); expect(p.text()).toContain("Total: 12 case");
  await p.type("What Sample shredded cheese is counted in", "1"); expect(p.text()).toContain("is counted in lb now, so its number in Walk-in was cleared. Count it there again."); expect(p.field("Sample shredded cheese in Freezer").value).toBe("10"); await p.press("Walk-in0 of 1"); expect(p.field("Sample shredded cheese in Walk-in").value).toBe(""); await fill("Walk-in", { "Sample shredded cheese": "40" }); expect(p.text()).toContain("Total: 50 lb");
  await p.type("What Sample shredded cheese is counted in", "other"); await fill("Walk-in", { "Sample shredded cheese": "3" }); await p.press("Next: Freezer"); await fill("Freezer", { "Sample shredded cheese": "1" }); await p.type("Name of the Sample shredded cheese container", "tub"); await p.type("lb in one Sample shredded cheese container", "5"); await p.press("Walk-in1 of 1"); expect(p.field("Sample shredded cheese in Walk-in").value).toBe("3");
});
test("numbers from a new count go on top of what was already typed to finish that day's count", async () => {
  await show(); await walk(); await p.press("Save it, not finished"); await open(0); await p.press("Freezer2 of 2"); await fill("Freezer", { "Sample fries": "7" }); await p.press("Stop for now"); await p.press("Start the count"); await p.press("Dry storage0 of 3"); await fill("Dry storage", { "Sample flour": "3" }); await p.press("Open that count");
  await p.press("Freezer2 of 2"); expect(p.field("Sample fries in Freezer").value).toBe("7"); await p.press("Dry storage3 of 3"); expect(p.field("Sample flour in Dry storage").value).toBe("3"); expect(p.field("Sample to-go boxes in Dry storage").value).toBe("200");
});
test("a count that landed without an answer is finished with once the page is opened again, unless it was changed after", async () => {
  await show(); await walk(); server.state.lose.push("saveItems"); await p.press("Save it, not finished"); await p.press("Stop for now"); expect(p.text()).toContain("did save"); expect(p.text()).not.toContain("You have a count started"); expect(drafts.size).toBe(0);
  await open(0); server.state.lose.push("saveItems"); await p.press("Values and save1 of 5"); await p.press("Save it, not finished"); await p.press("Walk-in1 of 1"); await fill("Walk-in", { "Sample shredded cheese": "9" }); await p.press("Stop for now"); expect(row(1).textContent).toContain("Replaced");
});
test("one of an item's two areas never becomes its whole total when the areas change", () => {
  const scope = { items: [{ item_code: "cheese", base_unit: "lb" }] }, two = { areas: [{ code: "a", items: ["cheese"] }, { code: "b", items: ["cheese"] }] }, one = { areas: [{ code: "c", items: ["cheese"] }] }, start = walk => startCount({ scope, walk, profiles: [], today: day });
  expect(carry({ ...start(two), qty: { "cheese|a": "2" } }, start(one), scope, one)).toMatchObject({ lost: ["cheese"], count: { qty: {} } }); expect(carry({ ...start(one), qty: { "cheese|c": "2" } }, start({ areas: [{ code: "d", items: ["cheese"] }] }), scope, { areas: [{ code: "d", items: ["cheese"] }] })).toMatchObject({ lost: [], count: { qty: { "cheese|d": "2" } } });
});
test("a number cleared by another unit doesn't come back in that unit after leaving, and its notice stays", async () => {
  await show(); await p.press("Start the count"); await p.press("Freezer0 of 2"); await fill("Freezer", { "Sample shredded cheese": "2", "Sample fries": "1" }); await p.press("Values and save0 of 5"); await p.press("Save it, not finished"); await open(0);
  await p.type("What Sample shredded cheese is counted in", "1"); await p.type("What Sample shredded cheese is counted in", "0"); expect(p.text()).toContain("its number in Freezer was cleared"); await p.type("What Sample shredded cheese is counted in", "1"); await p.press("Stop for now"); await open(0);
  expect(p.field("What Sample shredded cheese is counted in").value).toBe("1"); await p.press("Freezer1 of 2"); expect(p.field("Sample shredded cheese in Freezer").value).toBe(""); expect(p.field("Sample fries in Freezer").value).toBe("1");
});
