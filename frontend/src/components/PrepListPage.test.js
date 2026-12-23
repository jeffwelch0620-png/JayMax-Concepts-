import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { PrepListPage, listTracks } from "./PrepListPage";
import * as api from "../lib/api";
import * as cook from "../testFixtures/cookReport";
import { releasedRows } from "../lib/prepList";
import { prepServer, uid } from "../testFixtures/prepServer";

// The new prep list on an invented server, from last night's count to done.
const calls = ["staffProductionReviewSetup", "prepDayDraft", "previewPrepDayDraft", "savePrepDayDraft", "prepExecution", "previewPrepExecution", "savePrepExecution", "staffPrepTaskSetup", "previewStaffPrepAssignment", "saveStaffPrepAssignment", "nativePrepBatchSetup", "previewNativePrepBatch", "saveNativePrepBatch"];
jest.mock("../lib/api", () => ({ __esModule: true, staffPrepTasksEnabled: true, staffPrepProductionEnabled: true, currentSession: jest.fn(), ...Object.fromEntries(["staffProductionReviewSetup", "prepDayDraft", "previewPrepDayDraft", "savePrepDayDraft", "prepExecution", "previewPrepExecution", "savePrepExecution", "staffPrepTaskSetup", "previewStaffPrepAssignment", "saveStaffPrepAssignment", "nativePrepBatchSetup", "previewNativePrepBatch", "saveNativePrepBatch"].map(n => [n, jest.fn()])) }));
const day = "2026-12-22", items = [{ name: "Coleslaw", unit: "pan", par: 6, have: 1, batch: 2, factor: 4 }, { name: "Diced tomato", unit: "pan", par: 4, have: 4, batch: 2 }, { name: "Taco meat", unit: "pan", par: 2, batch: 1, off: true }];
let root, container, server, drafts, keys, onOpen;
function serve(options = {}) { server = prepServer({ day, items, ...options }); calls.forEach(n => api[n].mockImplementation(server[n])); }
beforeEach(() => {
  global.IS_REACT_ACT_ENVIRONMENT = true; keys = 0; Object.defineProperty(global, "crypto", { configurable: true, value: { randomUUID: () => `key-${keys += 1}` } });
  api.currentSession.mockReturnValue({ user: { id: "u", name: "Sample manager", role: "manager", position: "GM", locations: ["berts"] } }); drafts = new Map(); onOpen = jest.fn(); serve();
  root = createRoot(container = document.createElement("div")); document.body.appendChild(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); });
const render = (key = "a") => act(async () => root.render(<PrepListPage key={key} rid="berts" initialContext={{ rid: "berts", day, track: "daily" }} drafts={drafts} onOpen={onOpen} />));
const button = t => [...container.querySelectorAll("button")].find(b => b.textContent === t || b.getAttribute("aria-label") === t);
const press = async t => { const b = button(t); if (!b) throw new Error(`No button "${t}" in: ${container.textContent}`); await act(async () => b.click()); };
const type = (label, value) => { const e = container.querySelector(`[aria-label="${label}"]`); return act(async () => { Object.getOwnPropertyDescriptor(Object.getPrototypeOf(e), "value").set.call(e, value); e.dispatchEvent(new Event(e.tagName === "SELECT" ? "change" : "input", { bubbles: true })); }); };
const lines = () => [...container.querySelectorAll('[data-testid="released-line"]')].map(x => [x.querySelector("b").textContent, x.dataset.state]);
const text = () => container.textContent;

test("Bulk isn't on this page: it has its own", () => { expect(listTracks("berts").map(t => t.id)).toEqual(["daily", "salad"]); expect(listTracks("rudds").map(t => t.id)).toEqual(["daily"]); });

test("the list shows what to make and the math, and one press saves it and releases it", async () => {
  await render();
  expect(text()).toContain("To make: 1 item"); expect(text()).toContain("Par 6, have 1 pan. Short 5 pan, so 3 batches of 2 pan."); expect(text()).toContain("6 pan"); expect(text()).toContain("Enough on hand: 1"); expect(text()).toContain("Not on this list: 1");
  await press("Release to the kitchen");
  expect(server.state.saved).toBe(1); expect(server.state.phase).toBe("released"); expect(text()).toContain("0 of 1 done"); expect(lines()).toEqual([["Coleslaw", "open"]]); expect(drafts.size).toBe(0);
});

test("weekday or weekend pars are asked for when they differ, and never guessed", async () => {
  serve({ items: [{ ...items[0], weekend: 10 }] }); await render();
  expect(text()).toContain("Pick weekday or weekend"); expect(api.previewPrepDayDraft).not.toHaveBeenCalled(); expect(button("Release to the kitchen")).toBeUndefined();
  await press("Weekend"); expect(text()).toContain("Par 10"); expect(text()).toContain("10 pan");
});

test("a changed amount needs a reason, shows it, and is what gets saved", async () => {
  await render(); await press("Change Coleslaw"); await press("More Coleslaw to make"); expect(button("Use this amount").disabled).toBe(true);
  await press("Busier than usual"); await press("Use this amount"); expect(text()).toContain("Set by a manager: Busier than usual"); expect(text()).toContain("8 pan");
  await press("Save for later"); expect(server.state.phase).toBe("draft"); expect(server.state.list.review_snapshot.inputs.overrides).toEqual([{ planning_version_id: server.plans[0].id, kind: "fixed_quantity", quantity: "8", reason: "Busier than usual" }]);
  expect(text()).toContain("The kitchen can't see it until you release it"); expect(button("Saved, not released").disabled).toBe(true);
  await press("Release to the kitchen"); expect(server.state.saved).toBe(1); expect(server.state.phase).toBe("released");   // the saved list is released as it is
});

test("a release that fails after the save says the list is saved and not out yet", async () => {
  await render(); api.savePrepExecution.mockRejectedValueOnce({ response: { status: 409, data: { detail: "Prep execution changed." } } }); await press("Release to the kitchen");
  expect(server.state.saved).toBe(1); expect(server.state.phase).toBe("draft"); expect(text()).toContain("The list is saved, but the kitchen can't see it yet."); expect(text()).toContain("Prep execution changed.");
  await press("Release to the kitchen"); expect(server.state.phase).toBe("released");   // worked out and saved again, since the server may have refused the saved one for good
});

test("an item nobody counted holds the list until it has an amount", async () => {
  serve({ items: [{ ...items[0], have: undefined }] }); await render();
  expect(text()).toContain("Not counted last night. Count it, or set the amount to make."); expect(button("Release to the kitchen").disabled).toBe(true);
  await press("Set it Coleslaw"); await type("Coleslaw to make", "4"); await type("Reason for Coleslaw", "Counted it this morning"); await press("Use this amount");
  expect(button("Release to the kitchen").disabled).toBe(false);
});

test("with no count the page says so and opens the count", async () => {
  serve({ count: false }); await render(); expect(text()).toContain("Nobody counted the night before"); await press("Open the count"); expect(onOpen).toHaveBeenCalledWith({ track: "daily", day, sub: "count" });
});

test("a list that changed behind the page is refused, shown again, and keeps the manager's change", async () => {
  await render(); await press("Change Coleslaw"); await press("More Coleslaw to make"); await press("Busier than usual"); await press("Use this amount");
  items[1].have = 0; try { await press("Release to the kitchen"); } finally { items[1].have = 4; }
  expect(server.state.saved).toBe(0); expect(server.state.phase).toBe("draft"); expect(text()).toContain("Review a fresh preview"); expect(text()).toContain("Set by a manager: Busier than usual");
});

test("a save the server never answered is repeated with the same key", async () => {
  await render(); api.savePrepDayDraft.mockRejectedValueOnce(new Error("Network Error")); await press("Release to the kitchen"); expect(text()).toContain("This wasn't confirmed");
  await press("Release to the kitchen"); const [a, b] = api.savePrepDayDraft.mock.calls; expect(b[4]).toBe(a[4]); expect(b[2]).toEqual(a[2]); expect(server.state.phase).toBe("released");
});

test("a change made after an unanswered save is what the kitchen gets", async () => {
  for (const landed of [false, true]) {
    serve(); drafts = new Map(); await render(`c${landed}`); if (landed) server.state.lose.push("savePrepDayDraft"); else api.savePrepDayDraft.mockRejectedValueOnce(new Error("Network Error")); await press("Release to the kitchen"); expect(text()).toContain("This wasn't confirmed"); expect(server.state.phase).toBe("draft");
    await press("Change Coleslaw"); await type("Coleslaw to make", "10"); await press("Busier than usual"); await press("Use this amount"); await press("Release to the kitchen");
    expect(server.state.phase).toBe("released"); expect(server.tasks()[0].planned_quantity).toBe("10");
  }
});

test("another manager's saved list is shown with these changes on top, and nothing goes out until one is picked", async () => {
  const other = async (overrides, key) => { const version = server.state.versions, draft = { track: "daily", day_group: "weekday", count_event_id: uid(90), note: "Made by another", overrides }, p = await server.previewPrepDayDraft("berts", day, draft, version); await server.savePrepDayDraft("berts", day, { draft, expected_review_hash: p.reviewHash }, version, key); };
  const theirs = { planning_version_id: uid(101), kind: "fixed_quantity", quantity: "12", reason: "Catering order" }, change = async n => { await press("Change Coleslaw"); await type("Coleslaw to make", n); await press("Busier than usual"); await press("Use this amount"); };
  await render(); await change("8"); await other([theirs], "o1"); await press("Release to the kitchen"); expect(server.state.phase).toBe("draft"); expect(text()).toContain("Someone saved this list after you started your changes."); expect(text()).toContain("12 pan"); expect(text()).toContain("8 pan"); expect(button("Release to the kitchen").disabled).toBe(true);
  await press("Keep my changes"); await press("Release to the kitchen"); expect(server.state.phase).toBe("released"); expect(server.tasks().map(t => t.planned_quantity)).toEqual(["8", "12", "0"]); expect(drafts.size).toBe(0);
  serve(); await render("b"); await change("8"); await other([theirs], "o2"); await press("Refresh"); await press("Use the saved list"); expect(text()).not.toContain("8 pan"); await press("Release to the kitchen"); expect(server.tasks().map(t => t.planned_quantity)).toEqual(["6", "12", "0"]);
});

test("a saved list the server won't release as it is gets saved again", async () => {
  await render(); await press("Save for later"); expect(button("Saved, not released").disabled).toBe(true); api.previewPrepExecution.mockRejectedValueOnce({ response: { status: 409, data: { detail: "Draft sources changed. Save and review a fresh dated draft before release" } } });
  await press("Release to the kitchen"); expect(text()).toContain("Draft sources changed"); await press("Release to the kitchen"); expect(server.state.saved).toBe(2); expect(server.state.phase).toBe("released");
});

test("changes that missed someone else's release are said, not dropped in silence", async () => {
  await render(); await press("Change Coleslaw"); await type("Coleslaw to make", "8"); await press("Busier than usual"); await press("Use this amount");
  const draft = { track: "daily", day_group: "weekday", count_event_id: uid(90), note: "Made by another", overrides: [] }, p = await server.previewPrepDayDraft("berts", day, draft, 0); await server.savePrepDayDraft("berts", day, { draft, expected_review_hash: p.reviewHash }, 0, "o1"); await server.savePrepExecution("berts", day, "daily", { command: { action: "release" } }, 0, "o2");
  await press("Release to the kitchen"); expect(lines()).toEqual([["Coleslaw", "open"]]); expect(server.tasks()[0].planned_quantity).toBe("6"); expect(text()).toContain("Someone released this list without your changes."); expect(drafts.size).toBe(0);
});

test("an item someone else finished meanwhile isn't recorded again", async () => {
  await render(); await press("Release to the kitchen"); await press("Record Coleslaw"); server.state.closed[server.tasks()[0].id] = true; await press("Save, it's finished"); expect(server.state.batches).toHaveLength(0); expect(text()).toContain("Someone finished or changed this item since."); expect(lines()).toEqual([["Coleslaw", "done"]]);
});

test("a change that is still open holds the release until it is used or closed", async () => {
  await render(); await press("Change Coleslaw"); expect(button("Release to the kitchen").disabled).toBe(true); expect(text()).toContain("Coleslaw is open above."); await press("Close"); expect(button("Release to the kitchen").disabled).toBe(false);
});

test("a login that can't change pars sees and releases a list with changes, and is never stuck", async () => {
  await render(); await press("Change Coleslaw"); await type("Coleslaw to make", "8"); await press("Busier than usual"); await press("Use this amount"); await press("Save for later");
  api.currentSession.mockReturnValue({ user: { name: "Sample kitchen manager", role: "manager", position: "KM" } }); server.state.may.change = false; await render("km");
  expect(text()).toContain("Set by a manager: Busier than usual"); expect(button("Change Coleslaw")).toBeUndefined(); server.state.list.source_changed = true; await press("Refresh"); expect(text()).toContain("needs sign-off"); await press("Use the suggested amounts"); expect(text()).toContain("6 pan");
  server.state.list.source_changed = false; drafts = new Map(); await render("km2"); await press("Release to the kitchen"); expect(server.state.phase).toBe("released"); expect(server.tasks()[0].planned_quantity).toBe("8");
});

test("an item whose setup needs a review is named and can be left off", async () => {
  serve({ items: [items[0], { ...items[1], review: true }] }); await render(); expect(text()).toContain("Setup needs a look"); await press("Leave Diced tomato off today"); expect(text()).toContain("To make: 1 item"); await press("Release to the kitchen"); expect(server.state.phase).toBe("released");
});

test("an item is given to someone, recorded in one step and finished", async () => {
  await render(); await press("Release to the kitchen"); await type("Who makes Coleslaw", uid(72)); expect(Object.values(server.state.assignments)[0].staff_member_id).toBe(uid(72)); expect(text()).toContain("Coleslaw: Sample prep lead.");
  await press("Record Coleslaw"); await press("Save, it's finished");
  expect(server.state.batches[0].review_snapshot.batch).toMatchObject({ output_quantity: "6", planned_batches: "3", business_date: day }); expect(server.state.events.map(e => e.action)).toEqual(["release", "complete"]);
  expect(lines()).toEqual([["Coleslaw", "done"]]); expect(text()).toContain("1 of 1 done"); expect(button("Change the list")).toBeUndefined();   // made items pin the list
});

test("part of an item is recorded now and the rest later", async () => {
  await render(); await press("Release to the kitchen"); await press("Record Coleslaw"); await press("Less Coleslaw made"); await press("Save, more to come");
  expect(text()).toContain("6 pan planned, 4 made"); expect(lines()).toEqual([["Coleslaw", "started"]]); await press("Record Coleslaw"); expect(container.querySelector('[aria-label="Coleslaw made"]').value).toBe("2");
  await press("Save, it's finished"); expect(server.state.events.map(e => e.action)).toEqual(["release", "link", "link", "finish"]); expect(lines()).toEqual([["Coleslaw", "done"]]); expect(server.state.batches).toHaveLength(2);
});

test("an amount that was recorded but not put on the list is offered, never recorded twice", async () => {
  await render(); await press("Release to the kitchen"); await press("Record Coleslaw"); api.savePrepExecution.mockRejectedValueOnce({ response: { status: 409, data: { detail: "Prep execution changed." } } });
  await press("Save, it's finished"); expect(server.state.batches).toHaveLength(1); expect(text()).toContain("6 pan is recorded for today but isn't on this list yet"); expect(button("Record Coleslaw")).toBeUndefined();
  expect(button("Save, it's finished")).toBeUndefined();   // the form is closed: pressing it again would record a second batch
  await press("Add it, finished"); expect(server.state.batches).toHaveLength(1); expect(lines()).toEqual([["Coleslaw", "done"]]);
});

test("a record whose answer was lost after it landed is shown as recorded, not sent again", async () => {
  await render(); await press("Release to the kitchen"); await press("Record Coleslaw"); server.state.lose.push("saveNativePrepBatch"); await press("Save, it's finished");
  expect(server.state.batches).toHaveLength(1); expect(text()).toContain("6 pan is recorded for today but isn't on this list yet"); expect(button("Save, it's finished")).toBeUndefined(); expect(drafts.size).toBe(0);
  server.state.lose.push("savePrepExecution"); await press("Add it, more to come"); expect(lines()).toEqual([["Coleslaw", "started"]]);   // landed, though its answer was lost
  await press("Record Coleslaw"); await type("Coleslaw made", "1"); await press("Save, it's finished"); expect(server.state.batches).toHaveLength(2); expect(server.state.links).toHaveLength(2); expect(lines()).toEqual([["Coleslaw", "done"]]);
});

test("a record that never landed isn't sent on top of one made elsewhere, and can be let go", async () => {
  await render(); await press("Release to the kitchen"); await press("Record Coleslaw"); api.saveNativePrepBatch.mockRejectedValueOnce(new Error("Network Error")); await press("Save, more to come");
  const { event } = await server.saveNativePrepBatch("berts", { batch: { recipe_version_id: uid(300), business_date: day, output_quantity: "4" } }, "other-manager"), command = { action: "link", task_id: server.tasks()[0].id, batch_event_id: event.id }; await server.savePrepExecution("berts", day, "daily", { command }, 1, "other-link");
  await render("b"); await press("Record Coleslaw"); await press("Save, it's finished"); expect(server.state.batches).toHaveLength(1); expect(text()).toContain("More was recorded for this item since."); expect(drafts.size).toBe(1);
  await press("Don't send it"); expect(drafts.size).toBe(0); await press("Record Coleslaw"); expect(container.querySelector('[aria-label="Coleslaw made"]').value).toBe("2"); await press("Save, it's finished"); expect(server.state.batches).toHaveLength(2); expect(lines()).toEqual([["Coleslaw", "done"]]);
});

test("leaving while a record is being prepared sends nothing, and one recorded elsewhere is seen first", async () => {
  await render(); await press("Release to the kitchen"); await press("Record Coleslaw"); let answer; api.previewNativePrepBatch.mockImplementationOnce(() => new Promise(r => { answer = r; }));
  await press("Save, it's finished"); await render("b"); await act(async () => answer({ reviewHash: "a".repeat(64), review: {} })); expect(server.state.batches).toHaveLength(0); expect(drafts.size).toBe(0);
  await press("Record Coleslaw"); await server.saveNativePrepBatch("berts", { batch: { recipe_version_id: uid(300), business_date: day, output_quantity: "2" } }, "other-manager");
  await press("Save, it's finished"); expect(server.state.batches).toHaveLength(1); expect(text()).toContain("Something was just recorded for this item."); expect(text()).toContain("2 pan is recorded for today but isn't on this list yet");
});

test("an item a cook already reported waits for that decision", async () => {
  await render(); await press("Release to the kitchen"); const task = server.tasks()[0].id, event = { id: uid(950), root_id: uid(950), task_id: task, kind: "submit" };
  api.staffProductionReviewSetup.mockRejectedValue(new Error("down")); await press("Refresh"); expect(text()).toContain("Couldn't check whether a cook already reported an item"); expect(button("Record Coleslaw")).toBeUndefined();   // unknown is not "none"
  api.staffProductionReviewSetup.mockImplementation(server.staffProductionReviewSetup); await press("Refresh"); await press("Record Coleslaw"); api.staffProductionReviewSetup.mockRejectedValueOnce(new Error("Couldn't check what cooks reported."));
  await press("Save, it's finished"); expect(server.state.batches).toHaveLength(0); expect(text()).toContain("Couldn't check what cooks reported.");
  expect(releasedRows(server.execution(), [], [], [event])[0].reports).toEqual([event]);
  const report = JSON.parse(JSON.stringify(cook.state()).replaceAll(cook.day, day).replaceAll(cook.task.id, task));
  api.staffProductionReviewSetup.mockResolvedValue(report); await press("Save, it's finished");   // it came in while the form was open
  expect(server.state.batches).toHaveLength(0); expect(text()).toContain("A cook just reported this one."); expect(button("Record Coleslaw")).toBeUndefined(); await press("Refresh"); expect(text()).toContain("A cook reported this one. Accept it or send it back first");
});

test("an amount that doesn't fit three decimals is recorded exactly as planned", async () => {
  serve({ items: [{ name: "Ranch", unit: "bucket", par: 0.78125, have: 0, batch: 0.78125, factor: 16 }] }); await render(); await press("Release to the kitchen"); await press("Record Ranch"); expect(container.querySelector('[aria-label="Ranch made"]').value).toBe("0.781");
  await press("Save, it's finished"); expect(server.state.batches[0].review_snapshot.batch.output_quantity).toBe("0.78125");
});

test("a person who changed on the staff list can be picked again", async () => {
  await render(); await press("Release to the kitchen"); await type("Who makes Coleslaw", uid(71)); server.state.changedPeople = [uid(71)]; await press("Refresh"); expect(text()).toContain("changed on the staff list. Pick a name again."); expect(container.querySelector("select").value).toBe("again");
  await type("Who makes Coleslaw", uid(71)); expect(Object.values(server.state.assignments)[0].revision).toBe(2);
});

test("a name picked after an unanswered one is the name that is saved", async () => {
  await render(); await press("Release to the kitchen"); server.state.lose.push("saveStaffPrepAssignment"); await type("Who makes Coleslaw", uid(71)); await type("Who makes Coleslaw", uid(72));
  expect(Object.values(server.state.assignments)[0].staff_member_id).toBe(uid(72)); expect(text()).toContain("Coleslaw: Sample prep lead.");
});

test("an unanswered record is kept over a page change and repeats the same save", async () => {
  await render(); await press("Release to the kitchen"); await press("Record Coleslaw"); api.saveNativePrepBatch.mockRejectedValueOnce(new Error("Network Error")); await press("Save, it's finished"); expect(drafts.size).toBe(1);
  await render("b"); await press("Record Coleslaw"); expect(text()).not.toContain("Note (optional)"); await press("Save, it's finished");
  const [a, b] = api.saveNativePrepBatch.mock.calls; expect(b[2]).toBe(a[2]); expect(b[1]).toEqual(a[1]); expect(server.state.batches).toHaveLength(1); expect(drafts.size).toBe(0);
});

test("a corrected or taken back amount asks what to do with the item", async () => {
  await render(); await press("Release to the kitchen"); await press("Record Coleslaw"); await press("Save, it's finished"); const made = server.state.batches[0];
  server.state.batches.push({ ...made, id: uid(901), kind: "replacement", review_snapshot: { usableBaseOutput: "8" } }); await press("Refresh"); expect(lines()).toEqual([["Coleslaw", "changed"]]); expect(text()).toContain("corrected to 2 pan");
  await press("That's right, more to make"); expect(lines()).toEqual([["Coleslaw", "started"]]);
  server.state.batches.push({ ...made, id: uid(902), kind: "void", review_snapshot: { usableBaseOutput: null } }); await press("Refresh"); expect(text()).toContain("was taken back"); expect(button("That's right, finished")).toBeUndefined(); await press("Open it again"); expect(lines()).toEqual([["Coleslaw", "open"]]);
});

test("a recipe that uses another prep item asks which batch was used", async () => {
  serve({ items: [{ ...items[0], uses: "Sample dressing" }] }); await render(); await press("Release to the kitchen"); await press("Record Coleslaw"); expect(button("Save, it's finished").disabled).toBe(true); expect(text()).toContain("Which batch of Sample dressing was used?"); expect(text()).toContain("9 qt left"); expect(text()).not.toContain("0 qt left");
  const select = container.querySelector('[aria-label="What was made: Coleslaw"] select'); await act(async () => { select.value = uid(700); select.dispatchEvent(new Event("change", { bubbles: true })); });
  await press("Save, it's finished"); expect(server.state.batches[0].review_snapshot.batch.inputs[0].source_batch_id).toBe(uid(700));
});

test("the list can be taken back until something is made", async () => {
  await render(); await press("Release to the kitchen"); await press("Change the list"); expect(server.state.phase).toBe("released"); await press("Take the list back"); expect(server.state.phase).toBe("draft"); expect(button("Release to the kitchen")).toBeTruthy();
});

test("another store's answer never shows, and a failed read says so", async () => {
  api.prepDayDraft.mockResolvedValue({ ...await server.prepDayDraft(), store_id: "rudds" }); await render(); expect(text()).toContain("That answer was for another store or day."); expect(button("Release to the kitchen")).toBeUndefined();
});
