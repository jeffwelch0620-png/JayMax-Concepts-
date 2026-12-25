import React, { act } from "react";
import * as api from "../lib/api";
import { todayISO } from "../lib/calc";
import { countServer, cid } from "../testFixtures/countServer";
import { page } from "../testFixtures/page";
import { fixWith, fixedBatch, heldBecause, noFix } from "../lib/stock";
import { StockPage } from "./StockPage";
// On hand, what was made and how to correct it, on an invented store.
jest.mock("../lib/api");
let server, p, drafts, onOpen; const day = todayISO();
beforeEach(() => { server = countServer({ store: "rudds", day }); Object.entries(server).forEach(([k, f]) => typeof f === "function" && api[k]?.mockImplementation?.(f)); drafts = new Map(); onOpen = jest.fn(); p = page(); });
afterEach(() => p.close());
const show = () => p.show(<StockPage rid="rudds" drafts={drafts} onOpen={onOpen} />);
const label = (name, amount) => [...p.box.querySelectorAll("button")].map(b => b.getAttribute("aria-label")).find(l => l?.startsWith(`Fix ${name}, ${amount}`));
const row = name => p.all("stock-row").find(r => r.textContent.startsWith(name)).textContent, fixes = () => server.state.sent.filter(([n]) => n === "saveFix").map(([, b]) => b.change);

test("on hand is the last count in the container it was counted in, with what was made since beside it and never added up", async () => {
  await show();
  expect(row("Sample ranch")).toMatch(/Counted .*\. 2 bucket made since2 bucketHighest par 4 bucket/);
  expect(row("Sample bar cucumbers")).toContain("Not counted yet"); expect(row("Sample bar cucumbers")).not.toContain("made since");
  expect(p.text()).not.toContain("came in since"); expect(api.bulkSupply).not.toHaveBeenCalled();   // Rudd's makes its own Bulk
});
test("a wrong amount is corrected once, with its recipe amounts moved, and the prep list it was on is named", async () => {
  await show(); await p.press(label("Sample diced onion", "4 third pan"));
  await p.press("The amount is wrong"); expect(p.button("Save 4 third pan").disabled).toBe(true);
  await p.type("Sample diced onion really made", "3"); await p.press("Typed the wrong amount"); await p.press("Save 3 third pan");
  const [change] = fixes(); expect(change).toMatchObject({ kind: "replacement", reason: "Typed the wrong amount", replacement: { output_quantity: "3", planned_batches: "3", performed_at: server.state.batches[1].review_snapshot.batch.performed_at, inputs: [{ quantity: "6" }] } });
  expect(p.text()).toContain("Sample diced onion is now 3 third pan instead of 4."); expect(p.text()).toContain("now asks you to confirm the change");
  expect(p.text()).toContain("Corrected: Typed the wrong amount"); await p.press("Open that prep list"); expect(onOpen).toHaveBeenCalledWith({ day, track: "daily" });
});
test("a batch that shouldn't be there is taken back, and stays on the page as taken back", async () => {
  await show(); await p.press(label("Sample ranch", "2 bucket")); await p.press("It shouldn't be here"); expect(p.button("Take back 2 bucket").disabled).toBe(true);
  await p.press("Recorded twice"); await p.press("Take back 2 bucket"); expect(fixes()).toEqual([{ kind: "void", reason: "Recorded twice", replacement: null }]);
  expect(p.text()).toContain("Taken back: Recorded twice"); expect(row("Sample ranch")).not.toContain("made since"); expect(label("Sample ranch", "2 bucket")).toBeUndefined();
});
test("a lost answer is sent again as the same save", async () => {
  await show(); await p.press(label("Sample ranch", "2 bucket")); await p.press("It shouldn't be here"); await p.press("Wrong item"); server.state.lose.push("saveFix");
  await p.press("Take back 2 bucket"); expect(p.text()).toContain("This wasn't confirmed"); await p.press("Take back 2 bucket");
  expect(p.text()).toContain("Sample ranch: 2 bucket taken back."); expect(server.state.batches.filter(b => b.kind === "void")).toHaveLength(1);
});
test("a batch something else used says why it can't change, and one whose recipe waits for a review sends them to an owner", async () => {
  server.state.held = "containers"; await show(); await p.press(label("Sample ranch", "2 bucket")); expect(p.text()).toContain("Some of it is in containers. Empty or take those back under Prep, More prep, Containers."); expect(p.button("The amount is wrong")).toBeUndefined(); await p.press("Close");
  server.state.held = "batch"; await p.press(label("Sample ranch", "2 bucket")); expect(p.text()).toContain("It was used to make Sample marinara."); expect(p.text()).not.toContain("in containers"); await p.press("Close");
  server.state.held = null; const setup = await server.nativePrepBatchSetup(); setup.recipes[0].reviewNeeded = true; api.nativePrepBatchSetup.mockResolvedValue(setup);
  await p.press("Refresh"); await p.press(label("Sample ranch", "2 bucket")); expect(p.button("The amount is wrong").disabled).toBe(true); expect(p.text()).toContain("An owner reviews it under Setup, Items and pars"); expect(p.button("It shouldn't be here").disabled).toBe(false);
});
test("a change someone else made first is refused and the page can be refreshed", async () => {
  await show(); await p.press(label("Sample ranch", "2 bucket")); await p.press("It shouldn't be here"); await p.press("Wrong item");
  await server.saveNativePrepBatchChange("rudds", cid(80), { change: { kind: "void", reason: "Other manager" } }, "other"); await p.press("Take back 2 bucket");
  expect(p.text()).toContain("Someone already changed this one"); await p.press("Refresh the page"); expect(p.text()).toContain("Taken back: Other manager");
});
test("older batches wait behind a button, and a search narrows both parts", async () => {
  await show(); expect(label("Sample ranch", "5 bucket")).toBeUndefined(); await p.press("Show 1 older"); expect(label("Sample ranch", "5 bucket")).toBeDefined();
  await p.type("Find an item", "onion"); expect(p.all("stock-row")).toHaveLength(1); expect(p.all("made-row")).toHaveLength(1); await p.type("Find an item", ""); await p.press("Bulk"); expect(p.all("stock-row")).toHaveLength(1);
});
test("a store whose Bulk comes from another kitchen sees what came in since its count, or that it couldn't be read", async () => {
  server = countServer({ store: "berts", day }); Object.entries(server).forEach(([k, f]) => typeof f === "function" && api[k]?.mockImplementation?.(f));
  api.bulkSupply.mockResolvedValueOnce({ store_id: "berts", requests: [{ store_id: "berts", status: "accepted", events: [{ action: "accept", created_at: `${day} 16:00:00+00:00` }], lines: [{ product_id: cid(10), accepted_base_quantity: "32" }] }, { store_id: "berts", status: "sent", events: [], lines: [{ product_id: cid(10), accepted_base_quantity: null }] }] });
  await p.show(<StockPage rid="berts" />); expect(row("Sample ranch")).toContain("2 bucket came in since"); api.bulkSupply.mockRejectedValueOnce(new Error("no")); await p.press("Refresh"); expect(p.text()).toContain("anything that came in since the count, or is still at the Bulk kitchen, isn't shown"); expect(row("Sample ranch")).toContain("2 bucket");
});

test("a batch made on an older recipe is corrected on the item's recipe as it is now, in the unit it was recorded in", async () => {
  const setup = await server.nativePrepBatchSetup(); setup.recipes[0] = { ...setup.recipes[0], id: cid(990), outputUnit: "qt", entered_yield: "8", usable_base_yield: "8", lines: [{ id: cid(991), source_kind: "raw", source_unit: "lb", factor: "1", entered_quantity: "3" }] }; api.nativePrepBatchSetup.mockResolvedValue(setup);
  await show(); await p.press(label("Sample ranch", "2 bucket")); await p.press("The amount is wrong"); expect(p.text()).toContain("follow the recipe as it is now"); await p.type("Sample ranch really made", "3"); await p.press("Counted it again"); await p.press("Save 3 bucket");
  expect(fixes()[0].replacement).toMatchObject({ recipe_version_id: cid(990), output_quantity: "48", planned_batches: "6", inputs: [{ recipe_line_id: cid(991), quantity: "18", measurement_basis: "recipe_estimate", source_batch_id: null }] });   // 3 buckets of 16 qt
});
test("weighed ingredients and the batches they were for stay as they were", () => {
  const e = server.state.batches[0]; e.review_snapshot.batch.inputs[0].measurement_basis = "measured"; const b = fixedBatch(e, [{ id: cid(60), product_id: cid(10), reviewNeeded: false, lines: [] }], "3"); expect(b).toMatchObject({ planned_batches: "2", output_quantity: "3", inputs: [{ quantity: "4" }] });
});
test("nothing else on the page moves while a fix is on its way, and its answer is shown", async () => {
  await show(); await p.press(label("Sample ranch", "2 bucket")); await p.press("It shouldn't be here"); await p.press("Wrong item"); let answer; api.saveNativePrepBatchChange.mockImplementationOnce(() => new Promise((ok, no) => { answer = no; }));
  await p.press("Take back 2 bucket"); expect(p.field("Find an item").disabled).toBe(true); expect(p.button(label("Sample ranch", "2 bucket")).disabled).toBe(true); await act(async () => answer(Object.assign(new Error("x"), { response: { status: 403, data: { detail: "Not allowed" } } }))); expect(p.text()).toContain("Not allowed"); expect(p.field("Find an item").disabled).toBe(false);
});
test("a list is only named when this batch was on it, and an item on no prep flow isn't called uncounted", async () => {
  const setup = await server.nativePrepObservationSetup(); delete setup.tracks[cid(13)]; api.nativePrepObservationSetup.mockResolvedValue(setup); await show(); expect(p.all("stock-row")).toHaveLength(3);
  await p.press(label("Sample ranch", "2 bucket")); await p.press("It shouldn't be here"); await p.press("Wrong item"); await p.press("Take back 2 bucket"); expect(p.text()).toContain("taken back."); expect(p.text()).not.toContain("asks you to confirm"); await p.press("What it said before"); expect(p.text()).toContain("Before: 2 bucket.");
});
test("a fix that landed without an answer is forgotten once the page shows it", async () => {
  await show(); await p.press(label("Sample ranch", "2 bucket")); await p.press("It shouldn't be here"); await p.press("Wrong item"); server.state.lose.push("saveFix"); await p.press("Take back 2 bucket"); expect(drafts.size).toBe(1); await p.press("Refresh"); expect(p.text()).toContain("Taken back: Wrong item"); expect(drafts.size).toBe(0);
});
test("closing the panel while its save is on its way frees the page, and a recipe with another prep item says so", async () => {
  await show(); await p.press(label("Sample ranch", "2 bucket")); await p.press("It shouldn't be here"); await p.press("Wrong item"); api.saveNativePrepBatchChange.mockReturnValueOnce(new Promise(() => {})); await p.press("Take back 2 bucket"); expect(p.field("Find an item").disabled).toBe(true); await p.show(<StockPage rid="rudds" key="again" drafts={drafts} />); expect(p.field("Find an item").disabled).toBe(false);
  const e = server.state.batches[0], prepared = [{ id: "new", product_id: cid(10), reviewNeeded: false, entered_yield: "1", usable_base_yield: "16", lines: [{ source_kind: "prepared" }] }]; expect(fixWith(e, prepared)).toBeNull(); expect(noFix(e, prepared)).toContain("now uses another prep item"); expect(noFix(e, [{ ...prepared[0], reviewNeeded: true }])).toContain("waiting for a review");
});
test("waste out of a container is taken back under Containers, and other waste by an owner", () => {
  const e = server.state.batches[0], review = { gate: { reason: "Prep or waste uses this output." }, wasteHistory: [{ id: "w1", source_batch_id: e.id, current: true, kind: "initial" }], containers: [{ fill: { source_batch_id: e.id }, allocated: "0", voided: false, waste_history: [{ event: { id: "w1" } }] }] };
  expect(heldBecause(review, e)).toBe("This can't be changed yet. Some of it was thrown out of a container. Take that back under Prep, More prep, Containers."); expect(heldBecause({ ...review, containers: [] }, e)).toContain("An owner takes that back");
});
test("two in the walk-in and one made, not received read as two and one, and it is received from here", async () => {
  server = countServer({ store: "berts", day }); Object.entries(server).forEach(([k, f]) => typeof f === "function" && api[k]?.mockImplementation?.(f));
  const lot = { request_id: "r1", ordinal: 1, product_id: cid(10), name: "Sample ranch", base_unit: "qt", source_unit: "bucket", factor: "16", made_on: day, last_day: day, day: 1, past_date: false, signed_at: `${day} 00:00:00+00:00`, movable_base_quantity: "16", waiting_base_quantity: "0" };
  api.bulkSupply.mockResolvedValue({ store_id: "berts", requests: [], made_not_received: { last_count_at: null, lots: [lot], holding: [], recent: [{ id: "m", product_id: cid(10), name: "Sample ranch", action: "received", base_quantity: "16", base_unit: "qt", source_unit: "bucket", factor: "16", performed_at: `${day} 16:00:00+00:00`, recorded_at: `${day} 16:00:00+00:00` }] } });
  await p.show(<StockPage rid="berts" />); expect(row("Sample ranch")).toContain("1 bucket made, not received"); expect(row("Sample ranch")).toMatch(/1 bucket came in since.*2 bucket/); expect(p.button("Receive Sample ranch")).toBeDefined();
});
