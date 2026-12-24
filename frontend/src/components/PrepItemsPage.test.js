import React, { act } from "react";
import * as api from "../lib/api";
import { page } from "../testFixtures/page";
import { setupServer } from "../testFixtures/setupServer";
import { PrepItemsPage } from "./PrepItemsPage";
jest.mock("../lib/api");
let server, p, drafts;
const PREP = [{ name: "Sample pizza sauce", base: "fl_oz", units: { qt: "32", bucket: "512", batch: "640" }, batch: ["1", "batch"], uses: [["raw", "Sample tomatoes", "50", "lb"]], plan: { unit: "bucket", track: "bulk", weekday_par: "2", weekend_par: "3", daily_pars: ["0", "0", "0", "0", "0", "0", "0"] } },
  { name: "Sample diced ham", units: { lb: "1", "third pan": "5" }, batch: ["15", "lb"], uses: [["raw", "Sample ham", "15", "lb"]], plan: { unit: "third pan", weekday_par: "4", weekend_par: "6" } },
  { name: "Sample ham salad", units: { lb: "1" }, batch: ["10", "lb"], uses: [["prepared", "Sample diced ham", "1", "third pan"]], plan: { unit: "lb", schedule: "recurring", recur_days: [0, 3], fixed_quantity: "8" } },
  { name: "Sample old dip", units: { lb: "1" }, batch: ["5", "lb"], uses: [["raw", "Sample ham", "1", "lb"]], plan: { unit: "lb" }, off: true }];
const start = more => { server = setupServer({ prep: PREP, bought: [{ name: "Sample tomatoes", native: "lb", size: "40" }, { name: "Sample ham", native: "lb", size: "12" }, { name: "Sample unset", native: null }], ...more }); Object.entries(server).forEach(([k, f]) => typeof f === "function" && api[k]?.mockImplementation?.(f)); };
beforeEach(() => { drafts = new Map(); start(); p = page(); });
afterEach(() => p.close());
const show = (rid = "berts") => p.show(<PrepItemsPage rid={rid} drafts={drafts} />), look = () => p.box.querySelector('[aria-label="Needs a look"]')?.textContent || "";
const wrote = () => server.state.calls.filter(c => c.startsWith("save"));

test("the list groups items by prep list with their par and batch size", async () => {
  await show(); const s = n => p.box.querySelector(`section[aria-label="${n}"]`).textContent;
  expect(s("Bulk")).toContain("Tuesday run 2, Friday run 3 buckets"); expect(s("Bulk")).toContain("A batch makes 20 qt"); expect(s("Daily")).toContain("Weekday 4, weekend 6 third pans"); expect(s("Daily")).toContain("8 lb every Mon, Thu"); expect(p.text()).toContain("Not on a prep list: 1"); expect(look()).toBe("");
  await p.type("Find an item", "ham"); expect(p.box.querySelector('section[aria-label="Bulk"]')).toBeNull();
});
test("a new par saves one record and nothing else", async () => {
  await show(); await p.press("Open Sample diced ham"); expect(p.button("Save").disabled).toBe(true); await p.type("Par, Monday to Thursday", "5"); await p.press("Save"); expect(p.text()).toContain("Sample diced ham is saved."); expect(wrote()).toEqual(["savePrepPlan"]); expect(server.planOf("Sample diced ham")).toMatchObject({ weekday_par: "5", weekend_par: "6", track: "daily", active: true }); expect(drafts.size).toBe(0);
});
test("a new container size keeps the batch the same size and saves the batch and pars again", async () => {
  await show(); await p.press("Open Sample diced ham"); await p.type("How much a third pan holds", "6"); await p.press("Save");
  expect(wrote()).toEqual(["saveNativePrepProfile", "savePrepPlan"]); expect(server.unitOf("Sample diced ham", "third pan").base_units_per_source_unit).toBe("6"); expect(server.planOf("Sample diced ham")).toMatchObject({ weekday_par: "4", unit_profile_id: server.unitOf("Sample diced ham", "third pan").id }); expect(server.recipeOf("Sample diced ham").usable_base_yield).toBe("15");
  // The ham salad uses that pan, so it waits, and one tap clears it.
  expect(look()).toContain("Sample ham salad"); expect(look()).toContain("A third pan of Sample diced ham holds 6 lb now, not 5 lb."); await p.press("Sample ham salad is still right"); expect(look()).toBe(""); expect(server.planOf("Sample ham salad").recipe_version_id).toBe(server.recipeOf("Sample ham salad").id);
});
test("a new batch size moves the container called batch with it", async () => {
  await show(); await p.press("Open Sample pizza sauce"); expect(p.field("One batch makes").value).toBe("20"); await p.type("One batch makes", "16"); await p.press("Save"); expect(server.unitOf("Sample pizza sauce", "batch").base_units_per_source_unit).toBe("512"); expect(server.recipeOf("Sample pizza sauce")).toMatchObject({ entered_yield: "1", usable_base_yield: "512" }); expect(server.planOf("Sample pizza sauce")).toMatchObject({ weekday_par: "2", recipe_version_id: server.recipeOf("Sample pizza sauce").id });
  expect(wrote()).toEqual(["saveNativePrepProfile", "saveNativePrepRecipe", "savePrepPlan"]);
});
test("a new name brings every container, the batch and the pars along", async () => {
  await show(); await p.press("Open Sample pizza sauce"); await p.type("Item name", "Sample red sauce"); await p.press("Save"); expect(p.text()).toContain("Sample red sauce is saved."); for (const [u, f] of [["qt", "32"], ["bucket", "512"], ["batch", "640"]]) expect(server.unitOf("Sample red sauce", u).base_units_per_source_unit).toBe(f); expect(look()).toBe(""); expect(p.text()).toContain("Tuesday run 2, Friday run 3 buckets"); expect(p.text()).not.toContain("Sample pizza sauce");
});
test.each(["saveNativePrepProduct", "saveNativePrepProfile", "saveNativePrepRecipe", "savePrepPlan"])("an answer lost on %s carries on from there, with nothing saved twice", async lost => {
  await show(); await p.press("Open Sample pizza sauce"); await p.type("Item name", "Sample red sauce"); await p.type("One batch makes", "16"); server.state.lose.push(lost); await p.press("Save"); expect(p.text()).toContain("No answer came back while saving"); expect(p.text()).toContain("Press Save again"); await p.press("Save"); expect(p.text()).toContain("Sample red sauce is saved.");
  expect(wrote()).toEqual(["saveNativePrepProduct", "saveNativePrepProfile", "saveNativePrepProfile", "saveNativePrepProfile", "saveNativePrepRecipe", "savePrepPlan"]); expect(look()).toBe("");
});
test("after a lost answer the form keeps exactly what was sent; opened again, another new name doesn't lose a container", async () => {
  await show(); await p.press("Open Sample diced ham"); await p.type("Item name", "Sample ham dice"); server.state.lose.push("saveNativePrepProduct"); await p.press("Save"); expect(p.field("Item name").disabled).toBe(true); await p.press("Back to the list"); expect(p.text()).toContain("What was saved so far stays."); await p.press("Leave it there");
  await p.press("Open Sample ham dice"); await p.type("Item name", "Sample ham cubes"); await p.press("Save"); expect(p.text()).toContain("Sample ham cubes is saved."); expect(server.unitOf("Sample ham cubes", "third pan").base_units_per_source_unit).toBe("5"); expect(p.text()).toContain("Weekday 4, weekend 6 third pan");
});
test("a renamed purchased item puts what's made with it up for a look, and still right clears it", async () => {
  server.bought("Sample ham").name = "Sample smoked ham"; await show(); expect(look()).toContain("Needs a look: 2"); expect(look()).toContain("Sample ham is called Sample smoked ham now."); expect(look()).toContain("Something in one of its ingredients was changed."); await p.press("Sample ham salad is still right"); expect(p.text()).toContain("Sample diced ham goes into this and needs a look first."); await p.press("Sample diced ham is still right"); await p.press("Sample ham salad is still right"); expect(look()).toBe("");
});
test("someone else's change to the same part is never written over; a change to another part is kept", async () => {
  await show(); await p.press("Open Sample diced ham"); await p.type("Par, Monday to Thursday", "5"); const plan = server.planOf("Sample diced ham"), body = { action: "save", recipe_version_id: plan.recipe_version_id, unit_profile_id: plan.unit_profile_id, track: "daily", schedule: "daily", weekday_par: "9", weekend_par: "6", recur_days: [], fixed_quantity: null, daily_pars: null };
  await server.savePrepPlan("berts", plan.product_id, body, 1, "other"); await p.press("Save"); expect(p.text()).toContain("Someone else changed the pars"); expect(server.planOf("Sample diced ham").weekday_par).toBe("9"); await p.press("Back to the list"); await p.press("Leave without saving"); await p.press("Refresh"); expect(p.text()).toContain("Weekday 9");
  await p.press("Open Sample diced ham"); await p.type("How much a third pan holds", "6"); await server.savePrepPlan("berts", plan.product_id, { ...body, weekday_par: "7" }, 2, "again"); await p.press("Save"); expect(p.text()).toContain("is saved"); expect(server.planOf("Sample diced ham").weekday_par).toBe("7");
});
test("another unit for the par starts the numbers empty, and Save says what's missing", async () => {
  await show(); await p.press("Open Sample diced ham"); await p.type("Par unit", "lb"); expect(p.field("Par, Monday to Thursday").value).toBe(""); await p.press("Save"); expect(p.text()).toContain("Type the par for Monday to Thursday."); expect(wrote()).toEqual([]); await p.type("Par unit", "third pan"); expect(p.field("Par, Monday to Thursday").value).toBe("4"); expect(p.button("Save").disabled).toBe(true);
});
test("a store on daily Bulk pars gets seven boxes, and all seven are needed", async () => {
  start({ mode: "daily" }); await show(); await p.press("Open Sample pizza sauce"); await p.type("Par, Tue", ""); await p.press("Save"); expect(p.text()).toContain("Type the par for Tue."); await p.type("Par, Tue", "1.5"); await p.press("Save"); expect(server.planOf("Sample pizza sauce").daily_pars).toEqual(["0", "1.5", "0", "0", "0", "0", "0"]); expect(p.text()).toContain("Mon 0, Tue 1.5");
});
test("taking an item off its list keeps the rest, and putting it back uses its batch", async () => {
  await show(); await p.press("Open Sample diced ham"); await p.tick("On a prep list"); await p.press("Save"); expect(server.planOf("Sample diced ham").active).toBe(false); expect(p.text()).toContain("Not on a prep list: 2"); await p.press("Open Sample diced ham"); await p.tick("On a prep list"); await p.press("Save"); expect(server.planOf("Sample diced ham")).toMatchObject({ active: true, weekday_par: "4" });
});
test("a new item saves its name, measures, container, batch and par; a lost first answer doesn't make two", async () => {
  await show(); await p.press("Add a prep item"); await p.press("Save"); expect(p.text()).toContain("Type a name."); await p.type("Item name", "Sample slaw"); await p.press("Save"); expect(p.text()).toContain("Type how much one batch makes."); await p.type("One batch makes", "12.5"); await p.press("Add an ingredient"); expect([...p.field("Ingredient 1").options].map(o => o.text)).not.toContain("Sample unset"); await p.type("Ingredient 1", `raw:${server.bought("Sample ham").itemCode}`); await p.type("Amount of ingredient 1", "40"); await p.type("Measure for ingredient 1", "oz");
  await p.press("Add a container"); await p.type("Container 1 name", "Half Pan"); await p.type("How much a Half Pan holds", "9.5"); await p.type("Par unit", "half pan"); await p.type("Par, Monday to Thursday", "2"); await p.type("Par, Friday to Sunday", "0"); server.state.lose.push("saveNativePrepProduct"); await p.press("Save"); await p.press("Save");
  expect(p.text()).toContain("Sample slaw is saved."); expect(server.state.products.filter(x => x.name === "Sample slaw")).toHaveLength(1); expect(server.unitOf("Sample slaw", "half pan").base_units_per_source_unit).toBe("9.5"); expect(server.recipeOf("Sample slaw")).toMatchObject({ usable_base_yield: "12.5" }); expect(server.recipeOf("Sample slaw").review_snapshot.lines[0]).toMatchObject({ source_unit: "oz", quantity: "40", factor: "0.0625" }); expect(server.planOf("Sample slaw")).toMatchObject({ weekday_par: "2", weekend_par: "0" });
});
test.each(["saveNativePrepProfile", "saveNativePrepRecipe", "savePrepPlan"])("a new item whose %s answer is lost keeps what was typed and finishes", async lost => {
  await show(); await p.press("Add a prep item"); await p.type("Item name", "Sample slaw"); await p.type("One batch makes", "12"); await p.press("Add an ingredient"); await p.type("Ingredient 1", `raw:${server.bought("Sample ham").itemCode}`); await p.type("Amount of ingredient 1", "3"); await p.type("Par, Monday to Thursday", "2"); await p.type("Par, Friday to Sunday", "3"); server.state.lose.push(lost); await p.press("Save"); expect(p.field("Par, Friday to Sunday").value).toBe("3"); await p.press("Save");
  expect(p.text()).toContain("Sample slaw is saved."); expect(server.planOf("Sample slaw")).toMatchObject({ weekday_par: "2", weekend_par: "3" }); expect(wrote()).toEqual(["saveNativePrepProduct", "saveNativePrepProfile", "saveNativePrepRecipe", "savePrepPlan"]); expect(drafts.size).toBe(0);
});
test("putting a number back after a half-finished save puts the server back too", async () => {
  await show(); await p.press("Open Sample diced ham"); await p.type("One batch makes", "20"); await p.type("Par, Monday to Thursday", "9"); server.state.lose.push("savePrepPlan"); await p.press("Save"); await p.press("Back to the list"); await p.press("Leave it there"); await p.press("Open Sample diced ham"); expect(p.field("One batch makes").value).toBe("20"); await p.type("One batch makes", "15"); await p.type("Par, Monday to Thursday", "4"); await p.press("Save"); expect(server.recipeOf("Sample diced ham").usable_base_yield).toBe("15"); expect(server.planOf("Sample diced ham").weekday_par).toBe("4");
});
test("a batch size nobody finished saving goes back to what a batch really makes", async () => {
  await show(); await p.press("Open Sample pizza sauce"); await p.type("One batch makes", "16"); server.state.lose.push("saveNativePrepProfile"); await p.press("Save"); await p.press("Back to the list"); await p.press("Leave it there"); expect(look()).toContain("The container called batch holds 16 qt, but a batch makes 20 qt."); await p.press("Sample pizza sauce is still right"); expect(server.unitOf("Sample pizza sauce", "batch").base_units_per_source_unit).toBe("640"); expect(server.recipeOf("Sample pizza sauce").usable_base_yield).toBe("640"); expect(look()).toBe("");
});
test("an item off its list, with a container resized since, starts its par empty instead of changing the unit under the number", async () => {
  await show(); await p.press("Open Sample diced ham"); await p.tick("On a prep list"); await p.press("Save"); await p.press("Open Sample diced ham"); await p.type("How much a third pan holds", "6"); await p.press("Save"); await p.press("Open Sample diced ham"); await p.tick("On a prep list"); expect(p.field("Par unit").value).toBe("third pan"); await p.press("Save"); expect(server.planOf("Sample diced ham")).toMatchObject({ weekday_par: "4", unit_profile_id: server.unitOf("Sample diced ham", "third pan").id });
});
test("a store on daily pars keeps the run pars it isn't using, and asks for them again in another unit", async () => {
  start({ mode: "daily" }); await show(); await p.press("Open Sample pizza sauce"); expect(() => p.field("Par, Tuesday run")).toThrow(); await p.type("Par, Mon", "1"); await p.press("Save"); expect(server.planOf("Sample pizza sauce")).toMatchObject({ weekday_par: "2", weekend_par: "3" });
  await p.press("Open Sample pizza sauce"); await p.type("Par unit", "qt"); await p.press("Save"); expect(p.text()).toContain("Type the par for Tuesday run."); await p.type("Par, Tuesday run", "32"); await p.type("Par, Friday run", "48"); for (const d of ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]) await p.type(`Par, ${d}`, "0"); await p.press("Save"); expect(server.planOf("Sample pizza sauce")).toMatchObject({ weekday_par: "32", weekend_par: "48" });
});
test("a name another item has is refused, and an odd-sized batch doesn't block other changes", async () => {
  server.state.recipes.find(r => r.product_id === server.item("Sample diced ham").product_id).usable_base_yield = "9.9208018009810000001"; await show(); await p.press("Open Sample diced ham"); await p.type("Item name", "sample ham salad"); await p.press("Save"); expect(p.text()).toContain("sample ham salad is on the list already."); await p.type("Item name", "Sample diced ham"); await p.type("Par, Monday to Thursday", "5"); await p.press("Save"); expect(server.planOf("Sample diced ham").weekday_par).toBe("5");
});
test("what was typed stays when another page was opened, and leaving asks first", async () => {
  await show(); await p.press("Open Sample diced ham"); await p.type("Par, Friday to Sunday", "8"); await p.close(); p = page(); await show(); expect(p.field("Par, Friday to Sunday").value).toBe("8"); await p.press("Back to the list"); expect(p.text()).toContain("What you changed isn't saved."); await p.press("Leave without saving"); expect(p.text()).toContain("Weekday 4, weekend 6"); expect(drafts.size).toBe(0);
});
test("salad bar is offered only at the store that has it, and another store's answer is never shown", async () => {
  await show(); expect([...p.field("Which list").options].map(o => o.text)).toContain("Salad Bar"); await p.close(); p = page(); await show("rudds"); expect(p.text()).toContain("another store"); expect(p.text()).not.toContain("Sample diced ham");
});

// A save still going when the person opens another page: answer() lets the held call through.
const holdNext = name => { let go; const f = server[name]; api[name].mockImplementationOnce(async (...a) => { await new Promise(r => { go = r; }); return f(...a); }); return () => go(); };
test("a save that ends while another page is open is finished when the page is opened again, and so is one that fails", async () => {
  await show(); await p.press("Open Sample diced ham"); await p.type("Par, Monday to Thursday", "9"); let answer = holdNext("savePrepPlan"); await p.press("Save"); await p.show(<div />); await show(); expect(p.text()).toContain("Saving"); expect(p.button("Saving…").disabled).toBe(true); expect(p.field("Par, Monday to Thursday").disabled).toBe(true);
  await act(async () => { answer(); }); expect(drafts.size).toBe(0); expect(p.text()).toContain("Weekday 9, weekend 6 third pans");
  await p.press("Open Sample diced ham"); await p.type("Par, Monday to Thursday", "5"); server.state.lose.push("savePrepPlan"); answer = holdNext("savePrepPlan"); await p.press("Save"); await p.show(<div />); await show(); await act(async () => { answer(); }); expect(p.text()).toContain("Press Save again to finish it"); await p.press("Save"); expect(p.text()).toContain("Sample diced ham is saved."); expect(drafts.size).toBe(0); expect(server.planOf("Sample diced ham").weekday_par).toBe("5");
});
test("a new item whose first answer was lost is finished after another page was opened", async () => {
  await show(); await p.press("Add a prep item"); await p.type("Item name", "Sample slaw"); await p.tick("On a prep list"); server.state.lose.push("saveNativePrepProduct"); await p.press("Save"); await p.show(<div />); await show(); await p.press("Save"); expect(p.text()).toContain("Sample slaw is saved."); expect(server.state.products.filter(x => x.name === "Sample slaw")).toHaveLength(1);
});
test("an item comes off its list even while an ingredient needs a look, and its recipe isn't confirmed by that", async () => {
  server.bought("Sample ham").name = "Sample smoked ham"; await show(); const recipes = server.state.recipes.length; for (const n of ["Sample ham salad", "Sample diced ham"]) { await p.press(`Open ${n}`); await p.tick("On a prep list"); await p.press("Save"); expect(server.planOf(n).active).toBe(false); } expect(server.state.recipes).toHaveLength(recipes);
});
test("nothing made with an item can go into it, however far up", async () => {
  start({ prep: [...PREP, { name: "Sample plate", units: { lb: "1" }, batch: ["5", "lb"], uses: [["prepared", "Sample ham salad", "1", "lb"]] }] }); await show(); await p.press("Open Sample diced ham"); await p.press("Add an ingredient"); const names = [...p.field("Ingredient 2").options].map(o => o.text).join(); expect(names).toContain("Sample pizza sauce"); expect(names).not.toMatch(/Sample plate|Sample ham salad/);
});
