
// A closer's typed count is kept on the tablet until it is saved, so an ended sign-in (30 minutes
// without a request) or a page reload doesn't lose it. Invented people, items and sessions only.
jest.mock("../lib/api", () => ({ __esModule: true, nativePrepObservationSetup: jest.fn(), saveNativePrepZones: jest.fn(), previewNativePrepObservation: jest.fn(), saveNativePrepObservation: jest.fn(),
  staffNightCountSetup: jest.fn(), staffNightCountPreview: jest.fn(), staffNightCountSave: jest.fn(), currentStaffSession: jest.fn(), currentSession: jest.fn() }));

const products = [{ id: "v-cuc", product_id: "cuc", name: "Sliced cucumbers" }, { id: "v-ranch", product_id: "ranch", name: "Ranch dressing" }];
const profiles = [{ id: "u-cuc", product_version_id: "v-cuc", source_unit: "quarter pan" }, { id: "u-ranch", product_version_id: "v-ranch", source_unit: "quart" }];
const zoneSetup = { products, profiles, policy: null, zoneLayout: { header: { id: "layout-1", revision: 1 }, zones: [
  { zone_code: "walk-in", name: "Walk-in", walk_position: 1, product_ids: ["cuc", "ranch"] },
  { zone_code: "salad-station", name: "Salad station", walk_position: 2, product_ids: ["cuc"] }] } };
// Bert's Bulk sheet: green pepper in Backup and Line, an item not on the paper in Line.
const sheetSetup = { products: [{ id: "v-gp", product_id: "gp", name: "Chopped green pepper" }, { id: "v-rom", product_id: "rom", name: "Chopped romaine" }],
  profiles: [{ id: "u-gp-bucket", product_version_id: "v-gp", source_unit: "bucket", base_units_per_source_unit: "15" },
    { id: "u-gp-lb", product_version_id: "v-gp", source_unit: "lb", base_units_per_source_unit: "1" },
    { id: "u-gp-third", product_version_id: "v-gp", source_unit: "third pan", base_units_per_source_unit: "2.5" },
    { id: "u-rom-qp", product_version_id: "v-rom", source_unit: "quarter pan", base_units_per_source_unit: "1" }],
  policy: null, zoneLayout: { header: { id: "layout-9", revision: 9 }, zones: [
    { zone_code: "backup", name: "Backup", walk_position: 1, product_ids: ["gp"] },
    { zone_code: "line", name: "Line", walk_position: 2, product_ids: ["gp", "rom"] }] } };

// Store clock: 9:30 PM on Dec 21 at the store (Eastern), the same night at 12:20 AM, and the next night.
const tonight = () => new Date("2026-12-22T02:30:00Z");
const afterMidnight = () => new Date("2026-12-22T05:20:00Z");
const nextNight = () => new Date("2026-12-23T02:30:00Z");
const closerA = { token: "t-a", rid: "berts", staff_member_id: "m-closer-a", name: "Invented closer A", duty: "night_manager" };
const closerB = { token: "t-b", rid: "berts", staff_member_id: "m-closer-b", name: "Invented closer B", duty: "night_manager" };

// Each test loads the page's code afresh (see the reload test), so React, the screen and the mocked
// api all come from the same load.
let root, container, EveningZoneCount, api, act, createRoot;
beforeEach(() => {
  window.localStorage.clear();
  global.IS_REACT_ACT_ENVIRONMENT = true; Object.defineProperty(global, "crypto", { configurable: true, value: { randomUUID: () => "stable-key" } });
  jest.resetModules();
  ({ act } = require("react")); ({ createRoot } = require("react-dom/client"));
  api = require("../lib/api"); ({ EveningZoneCount } = require("./EveningZoneCount"));
  api.staffNightCountSetup.mockResolvedValue(zoneSetup);
  api.nativePrepObservationSetup.mockResolvedValue(zoneSetup);
  api.currentStaffSession.mockReturnValue(closerA);
  api.currentSession.mockReturnValue(null);
  root = createRoot(container = document.createElement("div")); document.body.appendChild(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); });
const render = el => act(async () => root.render(el));
// The count screen goes away (sign-in ended, or the page was reloaded) and comes back.
const away = () => act(async () => root.render(<div />));
const click = el => act(async () => el.click());
const q = label => container.querySelector(`[aria-label="${label}"]`);
const button = text => [...container.querySelectorAll("button")].find(b => b.textContent === text);
async function input(label, value) { const el = q(label); const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement : HTMLInputElement;
  await act(async () => { Object.getOwnPropertyDescriptor(proto.prototype, "value").set.call(el, value); el.dispatchEvent(new Event("input", { bubbles: true })); }); }
const RESTORED = "Restored the numbers you typed earlier";

test("typed numbers come back after the sign-in ends, and a blank box stays blank", async () => {
  await render(<EveningZoneCount rid="berts" track="bulk" staff now={tonight} />);
  expect(container.textContent).not.toContain(RESTORED);
  await input("Count Sliced cucumbers in Walk-in", "2.5");
  await input("Count Ranch dressing in Walk-in", "0");
  await input("Evening count note", "Closing count, invented closer A");
  await away();
  await render(<EveningZoneCount rid="berts" track="bulk" staff now={afterMidnight} />);
  expect(container.textContent).toContain(RESTORED);
  expect(q("Count Sliced cucumbers in Walk-in").value).toBe("2.5");
  expect(q("Count Ranch dressing in Walk-in").value).toBe("0");
  expect(q("Count Sliced cucumbers in Salad station").value).toBe("");
  expect(q("Evening count note").value).toBe("Closing count, invented closer A");
  expect(button("Review totals").disabled).toBe(true); // the blank box still blocks review
});

test("a reload (fresh page code, same tablet) still offers the typed count", async () => {
  await render(<EveningZoneCount rid="berts" track="bulk" staff now={tonight} />);
  await input("Count Sliced cucumbers in Salad station", "1");
  // A reload starts the page's code over; only the tablet's storage is left.
  await act(async () => root.unmount());
  jest.resetModules();
  ({ act } = require("react")); ({ createRoot } = require("react-dom/client"));
  api = require("../lib/api"); ({ EveningZoneCount } = require("./EveningZoneCount"));
  api.staffNightCountSetup.mockResolvedValue(zoneSetup); api.currentStaffSession.mockReturnValue(closerA);
  root = createRoot(container);
  await render(<EveningZoneCount rid="berts" track="bulk" staff now={tonight} />);
  expect(q("Count Sliced cucumbers in Salad station").value).toBe("1");
  expect(q("Count Sliced cucumbers in Walk-in").value).toBe("");
  expect(container.textContent).toContain(RESTORED);
});

test("another closer on the same tablet, or another store or flow, sees no draft", async () => {
  await render(<EveningZoneCount rid="berts" track="bulk" staff now={tonight} />);
  await input("Count Sliced cucumbers in Walk-in", "3");
  await away();
  api.currentStaffSession.mockReturnValue(closerB);
  await render(<EveningZoneCount rid="berts" track="bulk" staff now={tonight} />);
  expect(q("Count Sliced cucumbers in Walk-in").value).toBe("");
  expect(container.textContent).not.toContain(RESTORED);
  await away();
  api.currentStaffSession.mockReturnValue({ ...closerA, rid: "rudds" });
  await render(<EveningZoneCount rid="rudds" track="bulk" staff now={tonight} />);
  expect(q("Count Sliced cucumbers in Walk-in").value).toBe("");
  await away();
  api.currentStaffSession.mockReturnValue(closerA);
  await render(<EveningZoneCount rid="berts" track="daily" staff now={tonight} />);
  expect(q("Count Sliced cucumbers in Walk-in").value).toBe("");
  await away();
  await render(<EveningZoneCount rid="berts" track="bulk" staff now={tonight} />);
  expect(q("Count Sliced cucumbers in Walk-in").value).toBe("3");
  const stored = Object.keys(window.localStorage).filter(k => k.startsWith("jm.countDraft."));
  expect(stored.length).toBe(1);
  expect(window.localStorage.getItem(stored[0])).not.toContain("t-a"); // no sign-in token kept
});

test("last night's draft is not offered the next night, and is removed", async () => {
  await render(<EveningZoneCount rid="berts" track="bulk" staff now={tonight} />);
  await input("Count Sliced cucumbers in Walk-in", "4");
  await away();
  await render(<EveningZoneCount rid="berts" track="bulk" staff now={nextNight} />);
  expect(q("Count Sliced cucumbers in Walk-in").value).toBe("");
  expect(container.textContent).not.toContain(RESTORED);
  expect(Object.keys(window.localStorage).filter(k => k.startsWith("jm.countDraft."))).toEqual([]);
});

test("a typed amount comes back in its own unit, even after another closer changes the tablet's unit", async () => {
  const twoUnits = { ...zoneSetup, profiles: [...profiles, { id: "u-ranch-gal", product_version_id: "v-ranch", source_unit: "gallon" }] };
  api.staffNightCountSetup.mockResolvedValue(twoUnits);
  await render(<EveningZoneCount rid="berts" track="bulk" staff now={tonight} />);
  expect(q("Unit Ranch dressing in Walk-in").value).toBe("u-ranch");
  await input("Count Ranch dressing in Walk-in", "2");
  await away();
  // Closer B uses the tablet meanwhile and switches Ranch to gallons (remembered on the device).
  api.currentStaffSession.mockReturnValue(closerB);
  await render(<EveningZoneCount rid="berts" track="bulk" staff now={tonight} />);
  const select = q("Unit Ranch dressing in Walk-in");
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set.call(select, "u-ranch-gal"); select.dispatchEvent(new Event("change", { bubbles: true })); });
  await away();
  api.currentStaffSession.mockReturnValue(closerA);
  await render(<EveningZoneCount rid="berts" track="bulk" staff now={afterMidnight} />);
  expect(q("Count Ranch dressing in Walk-in").value).toBe("2");
  expect(q("Unit Ranch dressing in Walk-in").value).toBe("u-ranch"); // 2 quarts, never 2 gallons
});

test("the draft is cleared once the count is saved", async () => {
  api.staffNightCountPreview.mockResolvedValue({ reviewHash: "c".repeat(64), review: { lines: [] } });
  api.staffNightCountSave.mockResolvedValue({ event: { id: "count-night" } });
  await render(<EveningZoneCount rid="berts" track="bulk" staff now={tonight} />);
  for (const [l, v] of [["Count Sliced cucumbers in Walk-in", "1"], ["Count Sliced cucumbers in Salad station", "1"], ["Count Ranch dressing in Walk-in", "1"], ["Evening count note", "Closing count, invented closer A"]]) await input(l, v);
  await click(button("Review totals"));
  expect(Object.keys(window.localStorage).filter(k => k.startsWith("jm.countDraft.")).length).toBe(1);
  await click(button("Save evening count"));
  expect(container.textContent).toContain("Evening prep count saved");
  expect(Object.keys(window.localStorage).filter(k => k.startsWith("jm.countDraft."))).toEqual([]);
  await away();
  await render(<EveningZoneCount rid="berts" track="bulk" staff now={tonight} />);
  expect(q("Count Sliced cucumbers in Walk-in").value).toBe("");
});

test("a failed save keeps the draft", async () => {
  api.staffNightCountPreview.mockResolvedValue({ reviewHash: "c".repeat(64), review: { lines: [] } });
  api.staffNightCountSave.mockRejectedValue(Object.assign(new Error("Network Error"), { response: undefined }));
  await render(<EveningZoneCount rid="berts" track="bulk" staff now={tonight} />);
  for (const [l, v] of [["Count Sliced cucumbers in Walk-in", "1"], ["Count Sliced cucumbers in Salad station", "1"], ["Count Ranch dressing in Walk-in", "1"], ["Evening count note", "Closing count"]]) await input(l, v);
  await click(button("Review totals")); await click(button("Save evening count"));
  expect(container.textContent).not.toContain("Evening prep count saved");
  expect(Object.keys(window.localStorage).filter(k => k.startsWith("jm.countDraft.")).length).toBe(1);
});

test("on the Bulk sheet every box comes back as typed: partial, oldest made, Low?, who counted, which count, thrown out, notes", async () => {
  api.staffNightCountSetup.mockResolvedValue(sheetSetup);
  await render(<EveningZoneCount rid="berts" track="bulk" staff now={tonight} />);
  expect(container.textContent).toContain("BULK PREP COUNT");
  await input("Chopped green pepper Bulk backup", "2"); await click(q("Partial ½ Green pepper, chopped"));
  await input("Oldest made Green pepper, chopped", "12/19"); await click(q("Low Green pepper, chopped"));
  await act(async () => { const el = q("Unit Chopped green pepper On the line"); el.value = "u-gp-lb"; el.dispatchEvent(new Event("change", { bubbles: true })); });
  await input("Counted by", "Invented closer A"); await click(button("Thu close (for Fri run)"));
  await input("Thrown out", "Ranch 1/6 pan expired"); await input("Quality issues and notes", "Invented note");
  await away();
  await render(<EveningZoneCount rid="berts" track="bulk" staff now={afterMidnight} />);
  expect(container.textContent).toContain(RESTORED);
  expect(q("Chopped green pepper Bulk backup").value).toBe("2");
  expect(q("Partial ½ Green pepper, chopped").getAttribute("aria-checked")).toBe("true");
  expect(q("Chopped green pepper On the line").value).toBe("");
  expect(q("Unit Chopped green pepper On the line").value).toBe("u-gp-lb");
  expect(q("Chopped romaine Line").value).toBe("");
  expect(q("Oldest made Green pepper, chopped").value).toBe("12/19");
  expect(q("Low Green pepper, chopped").checked).toBe(true);
  expect(q("Counted by").value).toBe("Invented closer A");
  expect(button("Thu close (for Fri run)").getAttribute("aria-checked")).toBe("true");
  expect(q("Thrown out").value).toBe("Ranch 1/6 pan expired");
  expect(q("Quality issues and notes").value).toBe("Invented note");
});

test("a manager's email login keeps its own draft, apart from other logins and from PIN sign-ins", async () => {
  api.currentStaffSession.mockReturnValue(null);
  api.currentSession.mockReturnValue({ token: "t-mgr", user: { id: "usr_mgr_one", role: "manager" } });
  await render(<EveningZoneCount rid="berts" track="bulk" now={tonight} />);
  await input("Count Ranch dressing in Walk-in", "6");
  await away();
  api.currentSession.mockReturnValue({ token: "t-mgr2", user: { id: "usr_mgr_two", role: "manager" } });
  await render(<EveningZoneCount rid="berts" track="bulk" now={tonight} />);
  expect(q("Count Ranch dressing in Walk-in").value).toBe("");
  await away();
  api.currentSession.mockReturnValue({ token: "t-mgr", user: { id: "usr_mgr_one", role: "manager" } });
  await render(<EveningZoneCount rid="berts" track="bulk" now={tonight} />);
  expect(q("Count Ranch dressing in Walk-in").value).toBe("6");
  expect(container.textContent).toContain(RESTORED);
});

test("with no one signed in nothing is kept", async () => {
  api.currentStaffSession.mockReturnValue(null);
  await render(<EveningZoneCount rid="berts" track="bulk" now={tonight} />);
  await input("Count Ranch dressing in Walk-in", "6");
  expect(Object.keys(window.localStorage).filter(k => k.startsWith("jm.countDraft."))).toEqual([]);
});
