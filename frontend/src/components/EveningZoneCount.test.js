import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { EveningZoneCount, ZoneCountForm, ZoneLayoutForm, countStamp, lineUnit } from "./EveningZoneCount";
import * as api from "../lib/api";

jest.mock("../lib/api", () => ({ __esModule: true, nativePrepObservationSetup: jest.fn(), saveNativePrepZones: jest.fn(), previewNativePrepObservation: jest.fn(), saveNativePrepObservation: jest.fn(),
  staffNightCountSetup: jest.fn(), staffNightCountPreview: jest.fn(), staffNightCountSave: jest.fn() }));
const products = [{ id: "v-cuc", product_id: "cuc", name: "Sliced cucumbers" }, { id: "v-ranch", product_id: "ranch", name: "Ranch dressing" }];
const profiles = [{ id: "u-cuc", product_version_id: "v-cuc", source_unit: "quarter pan" }, { id: "u-ranch", product_version_id: "v-ranch", source_unit: "quart" }];
const layout = { header: { id: "layout-1", revision: 1 }, zones: [
  { zone_code: "walk-in", name: "Walk-in", walk_position: 1, product_ids: ["cuc", "ranch"] },
  { zone_code: "salad-station", name: "Salad station", walk_position: 2, product_ids: ["cuc"] }] };
const setup = { products, profiles, policy: null, zoneLayout: layout, proposedZoneLayout: { zones: layout.zones } };
let root, container;
beforeEach(() => {
  window.localStorage.clear();
  global.IS_REACT_ACT_ENVIRONMENT = true; Object.defineProperty(global, "crypto", { configurable: true, value: { randomUUID: () => "stable-key" } });
  root = createRoot(container = document.createElement("div")); document.body.appendChild(container); jest.clearAllMocks();
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); });
const render = el => act(async () => root.render(el));
const click = el => act(async () => el.click());
const button = text => [...container.querySelectorAll("button")].find(b => b.textContent === text);
async function choose(label, value) { const el = container.querySelector(`[aria-label="${label}"]`); await act(async () => { Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set.call(el, value); el.dispatchEvent(new Event("change", { bubbles: true })); }); }
async function input(label, value) { const el = container.querySelector(`[aria-label="${label}"]`); await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, value); el.dispatchEvent(new Event("input", { bubbles: true })); }); }
const now = () => new Date("2026-10-06T01:30:00Z");

test("count stamp uses the store's own calendar day and offset", () => {
  expect(countStamp("America/New_York", now())).toEqual({ performed_at: "2026-10-05T21:30:00-04:00", business_date: "2026-10-05", timezone_name: "America/New_York" });
  expect(countStamp("America/New_York", new Date("2026-12-01T03:00:00Z")).performed_at).toBe("2026-11-30T22:00:00-05:00");
});

test("zone count walks zones in order, totals multi-zone items and sends zone quantities", async () => {
  const preview = jest.fn().mockResolvedValue({ reviewHash: "a".repeat(64), review: { lines: [{ product_id: "cuc", quantity: "3.5" }, { product_id: "ranch", quantity: "2" }] } });
  const save = jest.fn().mockResolvedValue({ event: { id: "count-1" } });
  await render(<ZoneCountForm setup={setup} onPreview={preview} onSave={save} now={now} />);
  expect([...container.querySelectorAll("h4")].map(h => h.textContent)).toEqual(["1. Walk-in", "2. Salad station"]);
  await input("Count Sliced cucumbers in Walk-in", "2"); expect(container.textContent).toContain("Total incomplete quarter pan across 2 zones");
  await input("Count Sliced cucumbers in Salad station", "1.5"); expect(container.textContent).toContain("Total 3.5 quarter pan across 2 zones");
  expect(button("Review totals").disabled).toBe(true);
  await input("Count Ranch dressing in Walk-in", "0"); await input("Evening count note", "Closing count, invented manager");
  await click(button("Review totals"));
  expect(preview.mock.calls[0][0]).toMatchObject({ zone_layout_id: "layout-1", business_date: "2026-10-05", timezone_name: "America/New_York", calendar_date_confirmed: true, complete_scope_confirmed: true,
    lines: [{ product_version_id: "v-cuc", profile_id: "u-cuc", zones: [{ zone_code: "walk-in", quantity: "2" }, { zone_code: "salad-station", quantity: "1.5" }] },
            { product_version_id: "v-ranch", profile_id: "u-ranch", zones: [{ zone_code: "walk-in", quantity: "0" }] }] });
  expect(preview.mock.calls[0][0].lines[0]).not.toHaveProperty("quantity");
  expect(container.textContent).toContain("Sliced cucumbers 3.5");
  await click(button("Save evening count"));
  expect(save.mock.calls[0][0]).toEqual({ body: preview.mock.calls[0][0], expected_review_hash: "a".repeat(64), reviewed: true });
  expect(container.textContent).toContain("Evening prep count saved for 2026-10-05");
});

test("interrupted save retries the identical request", async () => {
  const preview = jest.fn().mockResolvedValue({ reviewHash: "b".repeat(64), review: { lines: [] } });
  const save = jest.fn().mockRejectedValueOnce(new Error("Network")).mockResolvedValue({ event: { id: "count-1" } });
  await render(<ZoneCountForm setup={setup} onPreview={preview} onSave={save} now={now} />);
  for (const [l, v] of [["Count Sliced cucumbers in Walk-in", "1"], ["Count Sliced cucumbers in Salad station", "1"], ["Count Ranch dressing in Walk-in", "1"], ["Evening count note", "Invented"]]) await input(l, v);
  await click(button("Review totals")); await click(button("Save evening count"));
  expect(container.textContent).toContain("Network"); await click(button("Retry same count save"));
  expect(save.mock.calls[1]).toEqual(save.mock.calls[0]);
});

test("items outside every zone block the count", async () => {
  await render(<ZoneCountForm setup={{ ...setup, zoneLayout: { ...layout, zones: [{ ...layout.zones[1] }] } }} onPreview={jest.fn()} onSave={jest.fn()} now={now} />);
  expect(container.textContent).toContain("Not in any zone yet: Ranch dressing");
});

test("zone setup requires every item placed and saves zones in walk order", async () => {
  const save = jest.fn().mockResolvedValue(undefined);
  await render(<ZoneLayoutForm products={products} proposal={{ zones: [{ name: "Walk-in", product_ids: ["cuc"] }] }} onSave={save} />);
  await click(button("Save count zones")); expect(container.textContent).toContain("Place every prepared item in a zone: Ranch dressing");
  await input("New zone name", "Salad station"); await click(button("Add zone"));
  await click(container.querySelector('[aria-label="Ranch dressing in zone 1"]')); await click(container.querySelector('[aria-label="Sliced cucumbers in zone 2"]'));
  await click(container.querySelector('[aria-label="Move zone 2 up"]'));
  await click(button("Save count zones"));
  expect(save.mock.calls[0][0].zones).toEqual([{ name: "Salad station", product_ids: ["cuc"] }, { name: "Walk-in", product_ids: ["cuc", "ranch"] }]);
});

test("first visit offers zone setup from the proposal", async () => {
  api.nativePrepObservationSetup.mockResolvedValue({ ...setup, zoneLayout: null });
  await render(<EveningZoneCount rid="berts" />);
  expect(container.textContent).toContain("Set up evening count zones");
  expect(container.querySelector('[aria-label="Zone name 1"]').value).toBe("Walk-in");
});

// The tablet sheet: peppers in a bucket in back and a third pan on the line.
const pepper = [{ id: "v-pep", product_id: "pep", name: "Julienne peppers" }];
const pepperUnits = [{ id: "u-bucket", product_version_id: "v-pep", source_unit: "bucket", base_units_per_source_unit: "15" },
  { id: "u-lb", product_version_id: "v-pep", source_unit: "lb", base_units_per_source_unit: "1" },
  { id: "u-third", product_version_id: "v-pep", source_unit: "third pan", base_units_per_source_unit: "2.5" }];
const sheet = { products: pepper, profiles: pepperUnits, policy: null, zoneLayout: { header: { id: "layout-2", revision: 2 }, zones: [
  { zone_code: "backup", name: "Backup", walk_position: 1, product_ids: ["pep"] }, { zone_code: "line", name: "Line", walk_position: 2, product_ids: ["pep"] }] } };

test("line unit: one unit for every zone keeps it; mixed units count each zone in its own and keep the line in the smallest", () => {
  expect(lineUnit(pepperUnits, ["u-bucket", "u-bucket"])).toEqual({ profile_id: "u-bucket", perZone: false });
  expect(lineUnit(pepperUnits, ["u-bucket", "u-third"])).toEqual({ profile_id: "u-lb", perZone: true });
});

test("line unit: a smallest unit the containers don't divide into evenly is passed over, so no total is refused at save", () => {
  const u = (id, size) => ({ id, source_unit: id, base_units_per_source_unit: size });
  const pork = [u("bag", "0.375"), u("lb", "1"), u("half pan", "10"), u("bucket", "20")];
  // 20 lb is 53.333... bags. The line is kept in pounds instead, whatever was typed.
  expect(lineUnit(pork, ["bucket", "half pan"])).toEqual({ profile_id: "lb", perZone: true });
  expect(lineUnit(pork, ["bag", "half pan"])).toEqual({ profile_id: "lb", perZone: true });
  expect(lineUnit(pork, ["bag", "bag"])).toEqual({ profile_id: "bag", perZone: false });
  // Units that do divide evenly keep the smallest one, as before.
  expect(lineUnit([u("portion", "0.3125"), u("lb", "1"), u("half pan", "10")], ["lb", "half pan"]).profile_id).toBe("portion");
  expect(lineUnit([u("qt", "32"), u("half pan", "272"), u("bucket", "320")], ["bucket", "half pan"]).profile_id).toBe("qt");
  expect(lineUnit([u("each", 1), u("half pan", 15)], ["each", "half pan"]).profile_id).toBe("each");   // sizes sent as numbers
  // A larger unit can be the one that fits: a 1.5 lb pan is three quarters of a 2 lb pack, but a pack is 1.333... pans.
  expect(lineUnit([u("pan", "1.5"), u("pack", "2")], ["pan", "pack"]).profile_id).toBe("pack");
  // With no unit that fits, it stays the smallest, and the server decides whether that night's total is exact.
  expect(lineUnit([u("pan", "1.5"), u("tub", "3.5")], ["pan", "tub"])).toEqual({ profile_id: "pan", perZone: true });
});

test("each zone takes its own container, sends its unit, and the choice is kept for the next count", async () => {
  const preview = jest.fn().mockResolvedValue({ reviewHash: "c".repeat(64), review: { lines: [{ product_id: "pep", profile_id: "u-lb", quantity: "35" }] } });
  await render(<ZoneCountForm setup={sheet} onPreview={preview} onSave={jest.fn()} now={now} />);
  await choose("Unit Julienne peppers in Line", "u-third");
  await input("Count Julienne peppers in Backup", "2"); await input("Count Julienne peppers in Line", "2");
  expect(container.textContent).toContain("Counted in 2 zones in different units; the total shows when you review");
  await input("Evening count note", "Closing count, invented manager");
  await click(button("Review totals"));
  expect(preview.mock.calls[0][0].lines).toEqual([{ product_version_id: "v-pep", profile_id: "u-lb", evidence: "Counted by zone: Closing count, invented manager",
    zones: [{ zone_code: "backup", quantity: "2", profile_id: "u-bucket" }, { zone_code: "line", quantity: "2", profile_id: "u-third" }] }]);
  expect(container.textContent).toContain("Julienne peppers 35 lb");
  await act(async () => root.render(<div />));
  await render(<ZoneCountForm setup={sheet} onPreview={preview} onSave={jest.fn()} now={now} />);
  expect(container.querySelector('[aria-label="Unit Julienne peppers in Line"]').value).toBe("u-third");
  expect(container.querySelector('[aria-label="Unit Julienne peppers in Backup"]').value).toBe("u-bucket");
});

test("a kept unit that no longer belongs to the item falls back to its first unit", async () => {
  window.localStorage.setItem("jm.zoneUnit.pep.line", "u-retired");
  await render(<ZoneCountForm setup={sheet} onPreview={jest.fn()} onSave={jest.fn()} now={now} />);
  expect(container.querySelector('[aria-label="Unit Julienne peppers in Line"]').value).toBe("u-bucket");
});

test("Bert's and Rudd's count on the Bulk sheet once the layout has Backup and Line; other layouts keep the zone form", async () => {
  api.nativePrepObservationSetup.mockResolvedValue(sheet);
  await render(<EveningZoneCount rid="berts" />);
  expect(container.textContent).toContain("BERT'S HOMETOWN GRILL | BULK PREP COUNT");
  await act(async () => root.render(<div />));
  await render(<EveningZoneCount rid="papa" />);
  expect(container.textContent).toContain("Evening prep count by zone");
  api.nativePrepObservationSetup.mockResolvedValue(setup);
  await act(async () => root.render(<div />));
  await render(<EveningZoneCount rid="rudds" />);
  expect(container.textContent).toContain("Evening prep count by zone");
  expect(container.textContent).toContain("Print paper backup");
});

test("the evening count follows the chosen prep flow: Bulk gets the sheet, Daily and Salad Bar count their own items", async () => {
  // Julienne peppers counted as a Daily item here, cucumbers as Bulk (invented flows).
  const flows = { ...sheet, products: [...sheet.products, products[0]], profiles: [...sheet.profiles, profiles[0]], tracks: { pep: "daily", cuc: "bulk" },
    zoneLayout: { ...sheet.zoneLayout, zones: sheet.zoneLayout.zones.map(z => z.zone_code === "backup" ? { ...z, product_ids: [...z.product_ids, "cuc"] } : z) } };
  const daily = sheet.products[0];
  api.nativePrepObservationSetup.mockResolvedValue(flows);
  await render(<EveningZoneCount rid="berts" track="bulk" />);
  expect(container.textContent).toContain("BERT'S HOMETOWN GRILL | BULK PREP COUNT");
  await act(async () => root.render(<div />));
  await render(<EveningZoneCount rid="berts" track="daily" />);
  expect(container.textContent).toContain("Evening prep count by zone");
  expect(container.textContent).not.toContain("BULK PREP COUNT"); expect(container.textContent).not.toContain("Print paper backup");
  const counted = [...container.querySelectorAll('input[aria-label^="Count "]')].map(i => i.getAttribute("aria-label"));
  expect(counted.length).toBeGreaterThan(0); expect(counted.every(l => l.startsWith(`Count ${daily.name} in `))).toBe(true);
  api.previewNativePrepObservation.mockResolvedValue({ reviewHash: "b".repeat(64), review: { lines: [] } });
  for (const l of counted) await input(l, "1");
  for (const sel of container.querySelectorAll("select")) expect(sel.value).not.toBe("");
  await input("Evening count note", "Closing count, invented manager");
  await click(button("Review totals"));
  const body = api.previewNativePrepObservation.mock.calls[0][2];
  expect(body.track).toBe("daily"); expect(body.lines.map(l => l.product_version_id)).toEqual([daily.id]);
  await act(async () => root.render(<div />));
  await render(<EveningZoneCount rid="berts" track="salad" />);
  expect(container.textContent).toContain("No items are in this prep flow yet");
});

test("a night manager signed in with a PIN counts and saves with their own sign-in and can't change zones", async () => {
  api.staffNightCountSetup.mockResolvedValue(setup);
  api.staffNightCountPreview.mockResolvedValue({ reviewHash: "c".repeat(64), review: { lines: [] } });
  api.staffNightCountSave.mockResolvedValue({ event: { id: "count-night" } });
  await render(<EveningZoneCount rid="berts" track="bulk" staff />);
  expect(api.staffNightCountSetup).toHaveBeenCalledWith("berts");
  expect(api.nativePrepObservationSetup).not.toHaveBeenCalled();
  expect(button("Change zones")).toBeUndefined();
  for (const [l, v] of [["Count Sliced cucumbers in Walk-in", "1"], ["Count Sliced cucumbers in Salad station", "1"], ["Count Ranch dressing in Walk-in", "1"], ["Evening count note", "Closing count, invented night manager"]]) await input(l, v);
  await click(button("Review totals"));
  expect(api.staffNightCountPreview.mock.calls[0][0]).toBe("berts");
  await click(button("Save evening count"));
  expect(api.staffNightCountSave.mock.calls[0]).toEqual(["berts", { body: api.staffNightCountPreview.mock.calls[0][1], expected_review_hash: "c".repeat(64), reviewed: true }, "stable-key"]);
  expect(api.previewNativePrepObservation).not.toHaveBeenCalled(); expect(api.saveNativePrepObservation).not.toHaveBeenCalled();
  expect(container.textContent).toContain("Evening prep count saved");
});

test("a night manager sees the Bulk sheet, and is sent to a manager when the zones aren't set up yet", async () => {
  api.staffNightCountSetup.mockResolvedValue(sheet);
  await render(<EveningZoneCount rid="rudds" track="bulk" staff />);
  expect(container.textContent).toContain("RUDD'S PIES & FRIES | BULK PREP COUNT");
  expect(button("Change zones")).toBeUndefined();
  api.staffNightCountSetup.mockResolvedValue({ ...setup, zoneLayout: null });
  await act(async () => root.render(<div />));
  await render(<EveningZoneCount rid="berts" track="bulk" staff />);
  expect(container.textContent).toContain("Ask a manager to set them up");
  expect(container.textContent).not.toContain("Set up evening count zones");
  api.staffNightCountSetup.mockRejectedValue(new Error("Your sign-in has ended. Sign in again with your name and PIN."));
  await act(async () => root.render(<div />));
  await render(<EveningZoneCount rid="berts" track="bulk" staff />);
  expect(container.textContent).toContain("Your sign-in has ended");
});

test("the nightly walkthrough counts every flow in one visit, Bulk first, each saved as its own flow", async () => {
  // Invented flows: cucumbers Bulk, the sheet's first item Daily; Bert's also runs Salad Bar (nothing planned on it here).
  const flows = { ...sheet, products: [...sheet.products, products[0]], profiles: [...sheet.profiles, profiles[0]], tracks: { [sheet.products[0].product_id]: "daily", cuc: "bulk" },
    zoneLayout: { ...sheet.zoneLayout, zones: sheet.zoneLayout.zones.map(z => z.zone_code === "backup" ? { ...z, product_ids: [...z.product_ids, "cuc"] } : z) } };
  api.staffNightCountSetup.mockResolvedValue(flows);
  api.staffNightCountPreview.mockResolvedValue({ reviewHash: "d".repeat(64), review: { lines: [] } });
  await render(<EveningZoneCount rid="berts" track="all" staff />);
  expect([...container.querySelectorAll("h3")].map(h => h.textContent).filter(t => / of /.test(t))).toEqual(["1 of 2: Bulk Prep", "2 of 2: Daily Prep"]);
  expect(container.textContent).toContain("BERT'S HOMETOWN GRILL | BULK PREP COUNT");
  const daily = container.querySelector('[aria-label="Nightly count: Daily Prep"]');
  const counted = [...daily.querySelectorAll('input[aria-label^="Count "]')].map(i => i.getAttribute("aria-label"));
  expect(counted.length).toBeGreaterThan(0);
  for (const l of counted) await input(l, "1");
  await input("Evening count note", "Closing count, invented night manager");
  await click([...daily.querySelectorAll("button")].find(b => b.textContent === "Review totals"));
  expect(api.staffNightCountPreview.mock.calls[0][1].track).toBe("daily");
});

test("without flows from the server the walkthrough is the one whole-store count, as before", async () => {
  api.nativePrepObservationSetup.mockResolvedValue(setup);
  await render(<EveningZoneCount rid="rudds" track="all" />);
  expect(container.textContent).toContain("Evening prep count by zone");
  expect(container.textContent).not.toContain(" of ");
});
