import React, { useState } from "react";
import * as api from "../lib/api";
import { page } from "../testFixtures/page";
import { setupServer } from "../testFixtures/setupServer";
import { StoreSetupPage } from "./StoreSetupPage";
jest.mock("../lib/api", () => ({ ...jest.createMockFromModule("../lib/api"), orderWorkflowEnabled: true, prepPlanningEnabled: true }));
jest.mock("./BulkParMode", () => ({ BulkParMode: () => "bulk par choice" }));
let server, p, opened; const calendar = more => ({ store_id: "berts", installed: true, on_order: [], schedule: { ready: true, can_edit: true, vendors: [{ id: "us_foods", name: "US Foods" }], upcoming: [], days: [{ order_weekday: 0, count_due: "12:00", order_due: "15:00", count_due_label: "noon", order_due_label: "3 PM", delivery_weekday: 2, vendor_ids: ["us_foods"] }] }, ...more });
beforeEach(() => { opened = []; server = setupServer({ bought: [{ name: "Sample cheddar", area: "Walk-in" }] }); api.orderCalendar.mockResolvedValue(calendar()); p = page(); });
afterEach(() => p.close());
function Host() { const [s, set] = useState({ items: server.state.items, areas: server.state.areas }); return <StoreSetupPage rid="berts" items={s.items} areas={s.areas} pages={["nightCount", "counts", "stations", "prepItems"]} onOpen={id => opened.push(id)} onRefresh={async () => { const n = await server.store.refresh(); set(n); return n; }} onSaveAreas={async (list, r) => { const a = await server.store.saveAreas(list, r); set(x => ({ ...x, areas: server.state.areas })); return a; }} />; }
const show = () => p.show(<Host />);

test("each setting shows what it's set to, and the rest opens its own page", async () => {
  await show(); expect(p.text()).toContain("Walk-in 1 item, item numbers start with WI"); expect(p.text()).toContain("Monday: count by noon, order by 3 PM, delivered Wednesday. US Foods"); expect(p.text()).toContain("bulk par choice"); await p.press("Open Nightly count"); await p.press("Open Stations"); expect(opened).toEqual(["nightCount", "stations"]);
});
test("a new area keeps one someone else just added, and only an empty area comes off", async () => {
  await show(); server.state.areas.push({ name: "Shed", prefix: "SH" }); server.state.revision += 1; await p.press("Add an area"); await p.type("New area", "Freezer"); await p.type("Letters for its item numbers", "wi"); await p.press("Add it"); expect(p.text()).toContain("Walk-in already uses WI"); await p.type("Letters for its item numbers", "fz"); await p.press("Add it"); expect(server.state.areas.map(a => a.name)).toEqual(["Walk-in", "Dry storage", "Shed", "Freezer"]); expect(p.button("Take off Walk-in")).toBeUndefined(); await p.press("Take off Dry storage"); expect(server.state.areas.map(a => a.name)).toEqual(["Walk-in", "Shed", "Freezer"]);
});
test("order days that can't be read, or aren't set up, say so and leave the rest", async () => {
  api.orderCalendar.mockResolvedValue(calendar({ store_id: "rudds" })); await show(); expect(p.text()).toContain("another store"); expect(p.text()).toContain("Storage areas"); api.orderCalendar.mockResolvedValue({ store_id: "berts", installed: false }); await p.press("Refresh"); expect(p.text()).toContain("aren't set up on this server yet");
});
test("an area something was just moved into stays, and a failed refresh keeps the order days on screen", async () => {
  await show(); server.bought("Sample cheddar").storageArea = "Dry storage"; server.state.revision += 1; await p.press("Take off Dry storage"); expect(p.text()).toContain("Something is kept in Dry storage now, so it stays."); expect(server.state.areas).toHaveLength(2); api.orderCalendar.mockRejectedValue(new Error("Network Error")); await p.press("Refresh"); expect(p.text()).toContain("may be out of date"); expect(p.text()).toContain("Monday: count by noon");
});
