import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { BulkCountSheet, PrintableCountSheet } from "./BulkCountSheet";
import { matchSheet, storeSheet } from "../lib/bulkCountSheet";

// Invented counts on Bert's staging item names and containers.
const products = [
  { id: "v-gp", product_id: "gp", name: "Chopped green pepper" }, { id: "v-rib", product_id: "rib", name: "Ribeye 14 oz" },
  { id: "v-ham", product_id: "ham", name: "Sliced deli ham" }, { id: "v-rom", product_id: "rom", name: "Chopped romaine" }];
const profiles = [
  { id: "u-gp-bucket", product_version_id: "v-gp", source_unit: "bucket", base_units_per_source_unit: "15" },
  { id: "u-gp-lb", product_version_id: "v-gp", source_unit: "lb", base_units_per_source_unit: "1" },
  { id: "u-gp-third", product_version_id: "v-gp", source_unit: "third pan", base_units_per_source_unit: "2.5" },
  { id: "u-rib-each", product_version_id: "v-rib", source_unit: "each", base_units_per_source_unit: "1" },
  { id: "u-rib-half", product_version_id: "v-rib", source_unit: "half pan", base_units_per_source_unit: "9" },
  { id: "u-ham-lb", product_version_id: "v-ham", source_unit: "lb", base_units_per_source_unit: "1" },
  { id: "u-ham-sixth", product_version_id: "v-ham", source_unit: "sixth pan", base_units_per_source_unit: "1.5" },
  { id: "u-rom-qp", product_version_id: "v-rom", source_unit: "quarter pan", base_units_per_source_unit: "1" }];
const layout = { header: { id: "layout-5", revision: 5 }, zones: [
  { zone_code: "backup", name: "Backup", walk_position: 1, product_ids: ["gp", "ham"] },
  { zone_code: "line", name: "Line", walk_position: 2, product_ids: ["gp", "rib", "ham"] },
  { zone_code: "salad-station", name: "Salad station", walk_position: 3, product_ids: ["rom"] }] };
const setup = { products, profiles, policy: null, zoneLayout: layout };
const flows = { ...setup, products: [...products, { id: "v-mac", product_id: "mac", name: "Mac sauce (Bert's)" }], profiles: [...profiles, { id: "u-mac-qt", product_version_id: "v-mac", source_unit: "qt", base_units_per_source_unit: "32" }], tracks: { gp: "bulk", rib: "bulk", ham: "bulk", rom: "salad", mac: "bulk" },
  zoneLayout: { ...layout, zones: layout.zones.map(z => z.zone_code === "line" ? { ...z, product_ids: [...z.product_ids, "mac"] } : z) } };
let root, container;
beforeEach(() => {
  window.localStorage.clear(); global.IS_REACT_ACT_ENVIRONMENT = true;
  Object.defineProperty(global, "crypto", { configurable: true, value: { randomUUID: () => "stable-key" } });
  root = createRoot(container = document.createElement("div")); document.body.appendChild(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); });
const render = el => act(async () => root.render(el));
const click = el => act(async () => el.click());
const q = label => container.querySelector(`[aria-label="${label}"]`);
const button = text => [...container.querySelectorAll("button")].find(b => b.textContent === text);
async function input(label, value) { const el = q(label); const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement : HTMLInputElement;
  await act(async () => { Object.getOwnPropertyDescriptor(proto.prototype, "value").set.call(el, value); el.dispatchEvent(new Event("input", { bubbles: true })); }); }
const now = () => new Date("2026-12-22T03:30:00Z");

test("the sheet keeps paper order and names, and items not on it are still counted", () => {
  const { sections, others } = matchSheet("BRT", products);
  expect(sections.map(s => s.title)).toEqual(["SAUCES & DRESSINGS", "VEGETABLES & ONIONS", "PASTA (cooked)", "STEAKS & CHOPS: COUNT EVERY PIECE (walk-in + line). NO PANS.", "OTHER MEATS", "SEASONING"]);
  expect(sections[1].items[0]).toMatchObject({ name: "Green pepper, chopped", product: products[0] });
  expect(others.map(p => p.name)).toEqual(["Chopped romaine"]);
  expect(storeSheet("RUD").flatMap(s => s.items).length).toBe(11);
  expect(storeSheet("BRT").flatMap(s => s.items).length).toBe(21);
});

test("a count follows the sheet: bulk containers plus the partial one, pans on the line, pieces, oldest and low", async () => {
  const preview = jest.fn().mockResolvedValue({ reviewHash: "d".repeat(64), review: { lines: [{ product_id: "gp", profile_id: "u-gp-lb", quantity: "42.5" }] } });
  const save = jest.fn().mockResolvedValue({ event: { id: "count-1" } });
  await render(<BulkCountSheet code="BRT" setup={setup} onPreview={preview} onSave={save} now={now} />);
  expect(container.textContent).toContain("BERT'S HOMETOWN GRILL | BULK PREP COUNT");
  expect(q("Unit Chopped green pepper Bulk backup").value).toBe("u-gp-bucket");
  expect(q("Unit Chopped green pepper On the line").value).toBe("u-gp-third");
  expect(q("Unit Sliced deli ham On the line").value).toBe("u-ham-sixth");
  expect(container.textContent).toContain("Pieces");
  await input("Chopped green pepper Bulk backup", "2"); await click(q("Partial ½ Green pepper, chopped")); await input("Chopped green pepper On the line", "3");
  await input("Oldest made Green pepper, chopped", "12/19"); await click(q("Low Green pepper, chopped"));
  await input("Ribeye 14 oz Pieces", "24"); await input("Sliced deli ham Bulk backup", "4"); await input("Sliced deli ham On the line", "1");
  expect(button("Review totals").disabled).toBe(true);
  await click(button("Enter 0 for every other item"));
  await click(button("Review totals")); expect(container.textContent).toContain("Write who counted.");
  await input("Counted by", "Invented closer"); await click(button("Review totals")); expect(container.textContent).toContain("Pick which count this is.");
  await click(button("Mon close (for Tue run)"));
  await input("Thrown out", "Ranch 1/6 pan 12/15 expired"); await input("Quality issues and notes", "Walk-in door sticks");
  await click(button("Review totals"));
  const body = preview.mock.calls[0][0];
  expect(body.note).toBe("Counted by Invented closer · Mon close (for Tue run) · Thrown out: Ranch 1/6 pan 12/15 expired · Notes: Walk-in door sticks");
  expect(body.lines.find(l => l.product_version_id === "v-gp")).toEqual({ product_version_id: "v-gp", profile_id: "u-gp-lb",
    evidence: "Bulk count sheet: Invented closer (oldest made 12/19; low before the next delivery)",
    zones: [{ zone_code: "backup", quantity: "2.5", profile_id: "u-gp-bucket" }, { zone_code: "line", quantity: "3", profile_id: "u-gp-third" }] });
  expect(body.lines.find(l => l.product_version_id === "v-rib")).toEqual({ product_version_id: "v-rib", profile_id: "u-rib-each", evidence: "Bulk count sheet: Invented closer", zones: [{ zone_code: "line", quantity: "24" }] });
  expect(body.lines.find(l => l.product_version_id === "v-rom")).toMatchObject({ evidence: "Counted by zone: Invented closer", zones: [{ zone_code: "salad-station", quantity: "0" }] });
  expect(container.textContent).toContain("Chopped green pepper 42.5 lb");
  await click(button("Save Bulk count"));
  expect(save.mock.calls[0][0]).toEqual({ body, expected_review_hash: "d".repeat(64), reviewed: true });
  expect(container.textContent).toContain("Bulk count saved for 2026-12-21");
});

test("the paper backup prints the store's sheet blank, with the print button", async () => {
  const print = jest.spyOn(window, "print").mockImplementation(() => {});
  await render(<BulkCountSheet code="BRT" setup={setup} onPreview={jest.fn()} onSave={jest.fn()} now={now} />);
  await click(button("Print paper backup")); expect(print).toHaveBeenCalled();
  print.mockRestore();
  // Bert's ham has no 2-lb bag size in the app, so the paper asks for pounds, as the screen does.
  await render(<PrintableCountSheet code="BRT" setup={setup} />);
  const bert = container.querySelector(".count-print-sheet");
  const ham = [...bert.querySelectorAll("tr")].find(r => r.textContent.startsWith("Ham, deli-sliced"));
  expect(ham.textContent).toContain("write lb"); expect(ham.textContent).not.toContain("2-lb bag");
  expect(ham.textContent).toContain("1/6 pan");
  const pepper = [...bert.querySelectorAll("tr")].find(r => r.textContent.startsWith("Green pepper, chopped"));
  expect(pepper.textContent).toContain("5-gal bucket = 17.5 lb");
  await render(<BulkCountSheet code="BRT" setup={setup} onPreview={jest.fn()} onSave={jest.fn()} now={now} />);
  expect(q("Count Ham, deli-sliced").textContent).toContain("The app has no 2-lb bag size for this item yet");
  expect(q("Count Green pepper, chopped").textContent).not.toContain("The app has no");
  await render(<PrintableCountSheet code="RUD" />);
  const sheet = container.querySelector(".count-print-sheet");
  expect(sheet.textContent).toContain("RUDD'S PIES & FRIES | BULK PREP COUNT");
  expect(sheet.textContent).toContain("Mac sauce"); expect(sheet.textContent).not.toContain("Ribeye");
  expect(sheet.textContent).toContain("Pulled pork on the line: count 5-oz portions.");
  expect(sheet.textContent).toContain("11 items");
});

test("with flows from the server the Bulk count covers Bulk items only: salad items stay off, other Bulk items stay on", async () => {
  const preview = jest.fn().mockResolvedValue({ reviewHash: "e".repeat(64), review: { lines: [] } });
  await render(<BulkCountSheet code="BRT" setup={flows} onPreview={preview} onSave={jest.fn()} now={now} />);
  expect(container.textContent).not.toContain("Chopped romaine");
  expect(container.textContent).toContain("OTHER BULK ITEMS");
  for (const [l, v] of [["Chopped green pepper Bulk backup", "1"], ["Chopped green pepper On the line", "0"], ["Ribeye 14 oz Pieces", "10"],
    ["Sliced deli ham Bulk backup", "2"], ["Sliced deli ham On the line", "1"], ["Mac sauce (Bert's) Line", "0"], ["Counted by", "Invented closer"]]) await input(l, v);
  await click(button("Mon close (for Tue run)")); await click(button("Review totals"));
  const body = preview.mock.calls[0][0];
  expect(body.track).toBe("bulk");
  expect(body.lines.map(l => l.product_version_id).sort()).toEqual(["v-gp", "v-ham", "v-mac", "v-rib"]);
});

test("paper items start in the paper's units every night, so the printed backup and the tablet match", async () => {
  // A closer switched green pepper backup to pounds on an earlier count.
  window.localStorage.setItem("jm.zoneUnit.gp.backup", "u-gp-lb");
  await render(<BulkCountSheet code="BRT" setup={flows} onPreview={jest.fn()} onSave={jest.fn()} now={now} />);
  const backup = [...container.querySelectorAll("select")].find(s => s.getAttribute("aria-label").startsWith("Unit Chopped green pepper") && s.getAttribute("aria-label").includes("backup"));
  expect(backup.value).toBe("u-gp-bucket");
  await act(async () => { backup.value = "u-gp-lb"; backup.dispatchEvent(new Event("change", { bubbles: true })); });
  expect(backup.value).toBe("u-gp-lb");
  expect(window.localStorage.getItem("jm.zoneUnit.gp.backup")).toBe("u-gp-lb"); // unchanged: the sheet item isn't remembered
  window.localStorage.removeItem("jm.zoneUnit.gp.backup");
  await act(async () => { backup.value = "u-gp-lb"; backup.dispatchEvent(new Event("change", { bubbles: true })); });
  expect(window.localStorage.getItem("jm.zoneUnit.gp.backup")).toBeNull();
  await render(<PrintableCountSheet code="BRT" setup={flows} />);
  const pepper = [...container.querySelectorAll(".count-print-sheet tr")].find(r => r.textContent.startsWith("Green pepper, chopped"));
  expect(pepper.textContent).toContain("5-gal bucket = 17.5 lb");
});

test("partial-container chips show only while backup is counted in the paper's container; in pounds the whole amount is entered", async () => {
  const preview = jest.fn().mockResolvedValue({ reviewHash: "e".repeat(64), review: { lines: [] } });
  await render(<BulkCountSheet code="BRT" setup={setup} onPreview={preview} onSave={jest.fn()} now={now} />);
  await click(q("Partial ½ Green pepper, chopped")); expect(q("Partial ½ Green pepper, chopped").getAttribute("aria-checked")).toBe("true");
  const unitBox = q("Unit Chopped green pepper Bulk backup");
  await act(async () => { unitBox.value = "u-gp-lb"; unitBox.dispatchEvent(new Event("change", { bubbles: true })); });
  expect(q("Partial bulk Green pepper, chopped")).toBeNull();
  await input("Chopped green pepper Bulk backup", "37.5"); await input("Chopped green pepper On the line", "3");
  await input("Ribeye 14 oz Pieces", "24"); await input("Sliced deli ham Bulk backup", "4"); await input("Sliced deli ham On the line", "1");
  await click(button("Enter 0 for every other item")); await input("Counted by", "Invented closer"); await click(button("Mon close (for Tue run)"));
  await click(button("Review totals"));
  const gp = preview.mock.calls[0][0].lines.find(l => l.product_version_id === "v-gp");
  expect(gp.zones[0]).toMatchObject({ zone_code: "backup", quantity: "37.5" });
  // Back in buckets, the chips return with nothing picked: the earlier ½ was cleared.
  await act(async () => { unitBox.value = "u-gp-bucket"; unitBox.dispatchEvent(new Event("change", { bubbles: true })); });
  expect(q("Partial bulk Green pepper, chopped")).not.toBeNull();
  expect(q("Partial ½ Green pepper, chopped").getAttribute("aria-checked")).toBe("false");
  // With no bucket size in the app, the paper asks for pounds and prints no fractions for it.
  const noBucket = { ...setup, profiles: profiles.filter(u => u.id !== "u-gp-bucket") };
  await render(<PrintableCountSheet code="BRT" setup={noBucket} />);
  const pepper = [...container.querySelectorAll(".count-print-sheet tr")].find(r => r.textContent.startsWith("Green pepper, chopped"));
  expect(pepper.textContent).toContain("write lb"); expect(pepper.textContent).not.toContain("¼");
});

test("an item in two backup areas has one opened container, and each box says where it is", async () => {
  const two = { ...setup, zoneLayout: { ...layout, zones: [...layout.zones, { zone_code: "cooler", name: "Walk In Cooler", walk_position: 4, product_ids: ["gp"] }] } }, preview = jest.fn().mockResolvedValue({ reviewHash: "e".repeat(64), review: { lines: [] } });
  await render(<BulkCountSheet code="BRT" setup={two} onPreview={preview} onSave={jest.fn()} now={now} />);
  expect(container.querySelectorAll('[aria-label="Partial bulk Green pepper, chopped"]')).toHaveLength(1);
  await input("Chopped green pepper Backup", "1"); await input("Chopped green pepper Walk In Cooler", "0"); await input("Chopped green pepper On the line", "0"); await input("Ribeye 14 oz Pieces", "24"); await input("Sliced deli ham Bulk backup", "4"); await input("Sliced deli ham On the line", "1"); await click(q("Partial ½ Green pepper, chopped"));
  const other = q("Unit Chopped green pepper Walk In Cooler"); await act(async () => { other.value = "u-gp-lb"; other.dispatchEvent(new Event("change", { bubbles: true })); });   // the opened bucket is in the other area
  await click(button("Enter 0 for every other item")); await input("Counted by", "Invented closer"); await click(button("Mon close (for Tue run)")); await click(button("Review totals"));
  expect(preview.mock.calls[0][0].lines.find(l => l.product_version_id === "v-gp").zones.map(z => [z.zone_code, z.quantity])).toEqual([["backup", "1.5"], ["line", "0"], ["cooler", "0"]]);
});
