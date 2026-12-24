import React, { act } from "react";
import * as api from "../lib/api";
import { page } from "../testFixtures/page";
import { LoadForecast, SalesForecast, dayText } from "./BulkForecast";
jest.mock("../lib/api", () => jest.createMockFromModule("../lib/api"));

// Invented amounts, days and items.
let p; beforeEach(() => { p = page(); }); afterEach(() => p.close());
const day = (date, status, more) => ({ date, status, factor: "1", difference: null, ...more });
const days = [day("2026-10-09", "own"), day("2026-10-10", "toast", { factor: "1.15", difference: 30 }), day("2026-10-11", "closed", { factor: "0" }), day("2026-10-12", "close", { difference: 4 })];
const item = { product_id: "a", name: "Sauce", need: "32.50", unit: "qt", short: "20.50", make: "3", cover_days: null, issue: null };
const section = more => ({ store_id: "berts", lines: [{ store_id: "berts", product_id: "a", name: "Sauce", source_unit: "qt", batches: "2" }], forecast: { sales_through: "2026-10-08", issue: null, days, items: [item] }, ...more });
const row = n => [...p.box.querySelectorAll("tbody tr")][n].textContent;

test("each day that isn't the store's own average says why", () => {
  expect(days.map(dayText)).toEqual([null, "Saturday: Toast is 30% above your average, so amounts go up 15%, halfway between the two.", "Sunday: closed, so nothing is added for it.", null]);
  expect(dayText(day("2026-10-09", "typed", { factor: "0.88", difference: -24 }))).toBe("Friday: The forecast entered in Planning is 24% below your average, so amounts go down 12%, halfway between the two.");
  expect(dayText(day("2026-10-09", "check", { difference: 900 }))).toContain("isn't used. Check it.");
});
test("what sales say stands beside what the pars say", async () => {
  await p.show(<SalesForecast section={section()} />);
  expect(row(0)).toBe("Sauce32.5 qt3 batches2 batches"); expect(p.text()).toContain("To compare only."); expect(p.text()).toContain("sales through Oct 8, for Friday to Monday");
});
test("steaks read in pieces and say when they're made for fewer days", async () => {
  const name = "Ribeye 14 oz", steak = { ...item, product_id: "r", name, need: "30.40", unit: "each", short: "18.004000", make: "2", cover_days: 3 };
  await p.show(<SalesForecast section={section({ lines: [{ store_id: "berts", product_id: "r", name, source_unit: "each", batches: "1", need_quantity: "16" }], forecast: { ...section().forecast, items: [steak] } })} />);
  expect(row(0)).toBe("Ribeye 14 oz30.4 each, 3 days only19 pieces16 pieces");
});
test("no count, a changed unit and old sales are said, not guessed", async () => {
  const f = section().forecast;
  await p.show(<SalesForecast section={section({ lines: [], forecast: { ...f, issue: "Load newer ones.", items: [{ ...item, make: null, short: null }, { ...item, product_id: "b", name: "Other", make: null, short: null, issue: "Its unit changed." }] } })} />);
  expect(row(0)).toBe("Sauce32.5 qtCount it first—"); expect(row(1)).toContain("Its unit changed."); expect(p.text()).toContain("Load newer ones.");
});
test("an item with no amount says why", async () => {
  const none = { ...item, short: null, make: null }, l = section().lines[0];
  await p.show(<SalesForecast section={section({ count: { id: "c" }, lines: [{ ...l, issue: "Review this Bulk plan" }, { ...l, product_id: "b" }], forecast: { ...section().forecast, items: [none, { ...none, product_id: "b", short: "4" }, { ...none, product_id: "gone" }] } })} />);
  expect([0, 1, 2].map(row)).toEqual(["Sauce32.5 qtReview this Bulk plan2 batches", "Sauce32.5 qtNo batch size set2 batches", "Sauce32.5 qtNot on this run's sheet—"]);
  expect(dayText(day("2026-10-11", "check"))).toBe("Sunday: there's a forecast, but no average for that day. Check it.");
});
test("nothing shows until amounts are loaded", async () => { await p.show(<SalesForecast section={{ store_id: "berts", lines: [] }} />); expect(p.text()).toBe(""); });

const pick = async text => { const f = p.field("File of amounts from sales"); Object.defineProperty(f, "files", { configurable: true, value: [{ name: "amounts.json", text: async () => text }] }); await act(async () => { f.dispatchEvent(new Event("change", { bubbles: true })); }); };
const file = { sales_through: "2026-10-08", toast: { "2026-10-10": "5", "2026-10-11": "5" }, items: [{ name: "Sauce" }, { name: "Gone" }] };
test("a file is read back before it's loaded, and what didn't match is named", async () => {
  api.loadBulkForecast.mockImplementation(async (rid, body, key) => ({ request_key: key, loaded: ["Sauce"], skipped: [{ name: "Gone", why: "isn't on this store's Bulk list" }], replayed: false }));
  await p.show(<LoadForecast rid="berts" />); await pick(JSON.stringify(file));
  expect(p.text()).toContain("2 items, sales through Oct 8, 2 days of Toast's forecast."); expect(api.loadBulkForecast).not.toHaveBeenCalled();
  await p.press("Load these amounts");
  expect(api.loadBulkForecast).toHaveBeenCalledWith("berts", file, expect.any(String)); expect(p.text()).toContain("Loaded 1 item. Not loaded: Gone isn't on this store's Bulk list.");
});
test("a file that isn't one is refused here, and the server's refusal is shown", async () => {
  await p.show(<LoadForecast rid="berts" />); await pick("not json"); expect(p.text()).toContain("isn't a file of amounts from sales"); expect(p.button("Load these amounts")).toBeUndefined();
  api.loadBulkForecast.mockRejectedValue({ response: { status: 422, data: { detail: "Nothing was loaded." } } });
  await pick(JSON.stringify(file)); await p.press("Load these amounts"); expect(p.text()).toContain("Nothing was loaded.");
});
