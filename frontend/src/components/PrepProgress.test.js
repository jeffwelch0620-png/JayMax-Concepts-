import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { PrepProgress, plain, shownAmount } from "./PrepProgress";

// Invented names and numbers only.
const DAY = "2026-12-22";
let root, container, api, onOpenPrep;
const button = text => [...container.querySelectorAll("button")].find(b => b.textContent === text);
const render = (props = {}) => act(async () => root.render(<PrepProgress rid="rudds" day={DAY} track="bulk" readApi={api} onOpenPrep={onOpenPrep} {...props}/>));
const lb = (base, quantity = null, unit = null) => ({ base_quantity: base, base_unit: "lb", quantity, unit });

const makerRead = () => ({
  store_id: "rudds", prep_date: DAY, track: "bulk", bulk_made_at: null, makes_bulk_for: ["berts"],
  dated: { available: true, has_plan: false, status: null, revision: 0, message: null, items: [], comments: [],
    exceptions: [{ code: "no_plan", text: "No dated plan is saved for this day." }] },
  bulk_run: { available: true, run_day: true, copy: null,
    own: { message: null, not_on_sheet: [], lines: [
      { product_id: "p1", name: "TEST Chili", state: "made_short", need: lb("30.000000000000"), batches: "1", made: lb("20"), short: lb("10"),
        exceptions: [{ code: "made_short", text: "Made short of what was needed." }],
        comments: [{ source: "Production note", text: "Bulk prep sheet: Invented Cook made 1 batch\nComment: beans ran out", at: "2026-12-22 15:00:00+00:00", by: "tester" }] },
      { product_id: "p2", name: "TEST Slaw", state: "made", need: lb("5"), batches: "1", made: lb("12"), exceptions: [], comments: [] }] },
    made_for: [{ store_id: "berts", maker_store_id: "rudds", message: null, request: { id: "r1", status: "sent" }, exceptions: [],
      comments: [{ source: "Signed off as made (delivered)", text: "Bulk prep sheet: made by Invented Cook\nTEST Chili: made 15 of 18", at: null, by: "tester" }],
      lines: [{ ordinal: 1, name: "TEST Chili", state: "sent", requested: lb("18"), made: lb("15"), sent: lb("12"), held: lb("3"), short: lb("3"), packaging: "3 bags",
        exceptions: [{ code: "made_short", text: "Made short of what was requested." }, { code: "held_back", text: "Part was kept at the making store." }],
        comments: [{ source: "Sign-off comment", text: "made 15 of 18", at: null, by: "tester" }] }] }] },
  other_production: [],
});

beforeEach(() => {
  global.IS_REACT_ACT_ENVIRONMENT = true;
  api = { prepDayTasksEnabled: true, prepProgress: jest.fn(() => Promise.resolve(makerRead())), saveState: jest.fn(), signBulkStep: jest.fn() };
  onOpenPrep = jest.fn();
  container = document.createElement("div"); document.body.appendChild(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); });

test("amounts read as exact decimals", () => {
  expect(plain("30.000000000000")).toBe("30"); expect(plain("2.50")).toBe("2.5"); expect(plain("12")).toBe("12");
  expect(shownAmount(lb("32", "1", "qt"))).toBe("1 qt"); expect(shownAmount(lb("7.5"))).toBe("7.5 lb"); expect(shownAmount(null)).toBe("—");
});

test("the making store sees its own Bulk and the other store's part with exceptions and comments, and opens the workflows", async () => {
  await render();
  expect(api.prepProgress).toHaveBeenCalledWith("rudds", DAY, "bulk");
  const text = container.textContent;
  expect(text).toContain("2 items with exceptions.");
  expect(text).toContain("TEST Chili · Made short"); expect(text).toContain("Need: 30 lb"); expect(text).toContain("Short: 10 lb");
  expect(text).toContain("Bert's Bulk made at Rudd's"); expect(text).toContain("Kept at the making store: 3 lb");
  expect(text).toContain("Exception: Made short of what was requested."); expect(text).toContain("made 15 of 18");
  expect(text).toContain("No dated plan is saved for this day.");
  // Only items with exceptions: the slaw (made in full) is hidden.
  const only = container.querySelector('[aria-label="Only items with exceptions"]');
  await act(async () => only.click());
  expect(container.textContent).not.toContain("TEST Slaw");
  await act(async () => button("Open the Bulk prep sheet").click());
  expect(onOpenPrep).toHaveBeenLastCalledWith({ rid: "rudds", day: DAY, track: "bulk", sub: "sheet" });
  await act(async () => button("Open the acceptance queue").click());
  expect(onOpenPrep).toHaveBeenLastCalledWith({ rid: "rudds", day: DAY, track: "bulk", sub: "accept" });
  expect(button("Open Bulk requests (send and accept)")).toBeUndefined();
  expect(api.saveState).not.toHaveBeenCalled(); expect(api.signBulkStep).not.toHaveBeenCalled();
});

test("the requesting store gets a read-only copy and no Bulk prep sheet", async () => {
  const run = makerRead().bulk_run;
  api.prepProgress.mockResolvedValue({ ...makerRead(), store_id: "berts", bulk_made_at: "rudds", makes_bulk_for: [],
    dated: { ...makerRead().dated, exceptions: [], message: "This store's Bulk is made at rudds; its part of the run is shown below." },
    bulk_run: { available: true, run_day: true, own: null, made_for: [], copy: { ...run.made_for[0], maker_store_id: "rudds" } } });
  await render({ rid: "berts" });
  expect(container.textContent).toContain("Bert's Bulk made at Rudd's (read-only copy)");
  expect(container.textContent).toContain("The Bulk work happens at Rudd's");
  expect(container.textContent).toContain("Bulk for Bert's is made at Rudd's, so there is no dated Bulk list here.");
  expect(container.textContent).not.toContain("No dated plan is saved");
  expect(container.querySelectorAll("input:not([type=checkbox]), textarea, select").length).toBe(0);
  expect(button("Open the Bulk prep sheet")).toBeUndefined();
  await act(async () => button("Open Bulk requests (send and accept)").click());
  expect(onOpenPrep).toHaveBeenLastCalledWith({ rid: "berts", day: DAY, track: "bulk", sub: "list" });
});

test("a read for another store or day is not shown, and a disabled workflow says so", async () => {
  api.prepProgress.mockResolvedValue({ ...makerRead(), prep_date: "2026-12-19" });
  await render();
  expect(container.textContent).toContain("was not confirmed"); expect(container.textContent).not.toContain("TEST Chili");
  api.prepDayTasksEnabled = false; await render({ generation: 1 });
  expect(container.textContent).toContain("not enabled here");
});

test("dated tasks show planned, made, remaining and the plan's comments", async () => {
  api.prepProgress.mockResolvedValue({ store_id: "rudds", prep_date: DAY, track: "daily", bulk_made_at: null, makes_bulk_for: ["berts"], bulk_run: null,
    dated: { available: true, has_plan: true, status: "released", revision: 3, message: null, exceptions: [],
      comments: [{ source: "Released the plan", text: "Invented release note", at: null, by: "tester" }],
      items: [{ task_id: "t1", name: "TEST Onions", state: "finished_short", planned: lb("4"), made: lb("3"), remaining: lb("1"), above_plan: null,
        exceptions: [{ code: "finished_short", text: "Finished with a shortfall." }],
        comments: [{ source: "Shortage reported (out of an ingredient)", text: "Invented: no onions left", at: null, by: "Invented Cook" }] }] },
    other_production: [{ product_id: "p9", name: "TEST Peppers", made: lb("2"), linked: false, comments: [] }] });
  await render({ track: "daily" });
  const text = container.textContent;
  expect(text).toContain("Released plan · revision 3");
  expect(text).toContain("TEST Onions · Finished short"); expect(text).toContain("Planned: 4 lb · Made (reviewed): 3 lb · Remaining: 1 lb");
  expect(text).toContain("Invented: no onions left"); expect(text).toContain("Invented release note");
  expect(text).toContain("TEST Peppers · Recorded, on no plan today");
  expect(button("Open the Bulk prep sheet")).toBeUndefined();
});
