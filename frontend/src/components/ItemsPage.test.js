import React, { useState } from "react";
import * as api from "../lib/api";
import { page } from "../testFixtures/page";
import { setupServer } from "../testFixtures/setupServer";
import { ItemsPage } from "./ItemsPage";
jest.mock("../lib/api", () => ({ ...jest.createMockFromModule("../lib/api"), prepSetupEnabled: true, catalogMappingEnabled: true }));
jest.mock("./SharedCatalogLink", () => ({ SharedCatalogLink: () => "shared catalog form" }));
let server, p, drafts; const owner = { role: "owner" };
beforeEach(() => { drafts = new Map(); server = setupServer({ bought: [
  { name: "Sample cheddar", native: "lb", area: "Walk-in", size: "20", par: "4", skus: [{ vendor: "US Foods", number: "1001", pack: ["4", "5", "lb"], price: 62.5, set: "20" }, { vendor: "PFG", number: "77", pack: ["2", "10", "lb"], price: 60 }] },
  { name: "Sample fry oil", area: "Dry storage", base: "fl_oz", countUnit: "jug" }, { name: "Sample shared mozzarella", native: "lb", area: "Walk-in", size: "30", shared: true, skus: [{ vendor: "US Foods", number: "2002", pack: ["6", "5", "lb"], price: 80, set: "30" }] }, { name: "Sample old mix", active: false }] });
  Object.entries(server).forEach(([k, f]) => typeof f === "function" && api[k]?.mockImplementation?.(f)); p = page(); });
afterEach(() => p.close());
// The part App.js plays: it holds the items and hands on what a read brings.
function Host({ user }) { const [items, setItems] = useState(() => JSON.parse(JSON.stringify(server.state.items))); return <ItemsPage rid="berts" user={user} items={items} areas={server.state.areas} drafts={drafts} onRefresh={async () => { const s = await server.store.refresh(); setItems(s.items); return s; }} onSave={server.store.save} />; }
const show = (user = owner) => p.show(<Host user={user} />), code = n => server.bought(n).itemCode, wrote = () => server.state.calls.filter(c => /^(items|save|review)/.test(c)), sku = (n, v) => server.bought(n).vendorSkus.find(x => x.vendor === v);

test("areas are folded until something is looked for, and what's missing is counted", async () => {
  await show(); expect([...p.box.querySelectorAll("summary")].map(s => s.textContent)).toEqual(["Walk-in: 2", "Dry storage: 1", "Not used here now: 1"]); expect([...p.field("Show").options].map(o => o.text)).toEqual(["Everything", "How it's counted isn't set: 1", "No par: 2", "No supplier: 1", "A supplier's pack size isn't set: 1"]);
  await p.type("Find an item", "2002"); expect(p.text()).toContain("1 item"); expect(p.text()).toContain("Sample shared mozzarella"); await p.type("Find an item", ""); await p.type("Show", "par"); expect(p.text()).toContain("2 items"); expect(p.text()).not.toContain("Sample cheddar");
});
test("a par saves by itself, against how it's counted now", async () => {
  await show(); await p.press("Open Sample cheddar"); expect(p.button("Save").disabled).toBe(true); await p.type("Par", "6"); await p.press("Save"); expect(p.text()).toContain("Sample cheddar is saved."); expect(wrote()).toEqual(["reviewInventoryPar"]); expect(server.parOf(code("Sample cheddar"))).toMatchObject({ quantity: "6", source_unit: "case", confirmed: true });
  await p.press("Open Sample cheddar"); await p.type("Par", ""); await p.press("Save"); expect(server.parOf(code("Sample cheddar")).confirmed).toBe(false);
});
test("a new counted size carries the par and the packs that were right over to it", async () => {
  await show(); await p.press("Open Sample cheddar"); await p.type("Counted by", "bag"); await p.press("Save"); expect(p.text()).toContain("Type how much one bag holds."); await p.type("How much one holds", "5"); await p.press("Save"); expect(p.text()).toContain("The par was 4 cases. Type it in bags."); await p.type("Par", "16"); await p.press("Save"); expect(p.text()).toContain("is saved"); expect(wrote()).toEqual(["items", "saveNativeUnitProfile", "saveNativeUnitProfile", "reviewInventoryPar"]); expect(server.bought("Sample cheddar")).toMatchObject({ countUnit: "bag", basePerCountUnit: "5" }); expect((await server.nativeUnitSetup()).profiles.some(u => u.stale)).toBe(false); expect(server.parOf(code("Sample cheddar"))).toMatchObject({ quantity: "16", source_unit: "bag", unit_profile_id: server.sizeOf(code("Sample cheddar")).id });
});
test("a first size sets what the item is measured in, and a par needs it", async () => {
  await show(); await p.press("Open Sample fry oil"); await p.type("Par", "2"); await p.press("Save"); expect(p.text()).toContain("Type how much one jug holds before setting a par."); await p.type("How much one holds", "35"); await p.type("Measured in", "lb"); await p.press("Save"); expect(server.sizeOf(code("Sample fry oil"))).toMatchObject({ base_unit: "lb", base_units_per_source_unit: "35", source_unit: "jug" });
  await p.press("Open Sample fry oil"); expect([...p.field("Measured in").options].map(o => o.value)).toEqual(["lb", "oz"]);
});
test("a new pack clears its price, saves what it holds, and asks for the new price", async () => {
  await show(); await p.press("Open Sample cheddar"); await p.type("Size of each pack in US Foods 1001", "6"); expect(p.field("Price of US Foods 1001").disabled).toBe(true); await p.press("Save"); expect(p.text()).toContain("Open it again to type the new pack's price."); expect(sku("Sample cheddar", "US Foods")).toMatchObject({ unitQty: "6", price: null, basePerPurchaseUnit: "24", packDescription: "4 x 6 lb" }); expect(server.sizeOf(code("Sample cheddar"), sku("Sample cheddar", "US Foods").id).base_units_per_source_unit).toBe("24"); expect(sku("Sample cheddar", "PFG").price).toBe(60);
  await p.press("Open Sample cheddar"); await p.type("Price of US Foods 1001", "70.25"); await p.press("Save"); expect(sku("Sample cheddar", "US Foods").price).toBe("70.25");
});
test("another supplier goes on with its pack, and only one is first", async () => {
  await show(); await p.press("Open Sample cheddar"); await p.press("Add a supplier"); await p.press("Save"); expect(p.text()).toContain("Fill in the new supplier line, or take it off."); await p.type("Supplier 1", "Sysco"); await p.type("Item number 1", "S-9"); await p.type("Packs in new supplier 1", "8"); await p.type("Size of each pack in new supplier 1", "40"); await p.type("Pack measure in new supplier 1", "oz"); await p.tick("Buy it from new supplier 1 first"); expect(p.field("Buy it from US Foods 1001 first").checked).toBe(false); await p.press("Save");
  expect(server.sizeOf(code("Sample cheddar"), sku("Sample cheddar", "Sysco").id).base_units_per_source_unit).toBe("20"); expect(server.bought("Sample cheddar").vendorSkus.filter(v => v.preferred).map(v => v.vendor)).toEqual(["Sysco"]);
});
test("an item another store buys keeps its name and packs", async () => {
  await show(); await p.press("Open Sample shared mozzarella"); expect(p.field("Item name").disabled).toBe(true); expect(p.field("Packs in US Foods 2002").disabled).toBe(true); expect(p.field("Price of US Foods 2002").disabled).toBe(false); await p.type("Where it's kept", "Dry storage"); await p.press("Save"); expect(server.bought("Sample shared mozzarella").storageArea).toBe("Dry storage");
});
test.each(["items", "saveNativeUnitProfile", "reviewInventoryPar"])("an answer lost on %s carries on from there", async lost => {
  await show(); await p.press("Open Sample cheddar"); await p.type("Counted by", "bag"); await p.type("How much one holds", "5"); await p.type("Par", "16"); server.state.lose.push(lost); await p.press("Save"); expect(p.text()).toContain("Press Save again to finish it"); await p.press("Save"); expect(p.text()).toContain("Sample cheddar is saved."); expect(drafts.size).toBe(0); expect(wrote()).toEqual(["items", "saveNativeUnitProfile", "saveNativeUnitProfile", "reviewInventoryPar"]);
});
const packIs = async (size, name = "Sample cheddar") => { const v = sku(name, "US Foods"), i = (await server.nativeUnitSetup()).items.find(x => x.code === code(name)); await server.saveNativeUnitProfile("berts", { item_code: code(name), profile_kind: "purchase", vendor_item_id: v.id, base_unit: "lb", base_units_per_source_unit: size, expected_source_hash: i.supplierProducts.find(x => x.id === v.id).hash }, `pack-${size}`); server.state.calls.length = 0; return () => server.sizeOf(code(name), v.id).base_units_per_source_unit; };
test("a pack weighed at another size than its label keeps it, through a new price and through a new counted size with a lost answer", async () => {
  const held = await packIs("19.25"); await show(); await p.press("Open Sample cheddar"); await p.type("Price of US Foods 1001", "61"); await p.press("Save"); expect(wrote()).toEqual(["items"]); expect(held()).toBe("19.25"); await p.press("Open Sample cheddar"); await p.type("How much one holds", "18"); server.state.lose.push("saveNativeUnitProfile"); await p.press("Save"); await p.press("Save"); expect(p.text()).toContain("is saved"); expect(held()).toBe("19.25"); expect((await server.nativeUnitSetup()).profiles.some(u => u.stale)).toBe(false);
});
test("a pack nobody confirmed is confirmed only when someone says so", async () => {
  await show(); await p.press("Open Sample cheddar"); await p.type("Price of PFG 77", "58"); await p.press("Save"); const v = sku("Sample cheddar", "PFG"); expect(server.sizeOf(code("Sample cheddar"), v.id)).toBeNull(); await p.press("Open Sample cheddar"); await p.press("This pack is right"); await p.press("Save"); expect(server.sizeOf(code("Sample cheddar"), v.id).base_units_per_source_unit).toBe("20");
});
test("the old price never lands on a new pack, even after a lost answer", async () => {
  await show(); await p.press("Open Sample cheddar"); await p.type("Size of each pack in US Foods 1001", "6"); server.state.lose.push("saveNativeUnitProfile"); await p.press("Save"); await p.press("Save"); expect(p.text()).toContain("is saved"); expect(sku("Sample cheddar", "US Foods")).toMatchObject({ unitQty: "6", price: null });
});
test("a new supplier and a par finish after a lost answer, and a line someone else added meanwhile does no harm", async () => {
  await show(); await p.press("Open Sample cheddar"); await p.type("Par", "6"); await p.press("Add a supplier"); await p.type("Item number 1", "999"); await p.type("Packs in new supplier 1", "2"); await p.type("Size of each pack in new supplier 1", "5"); server.state.lose.push("reviewInventoryPar"); await p.press("Save"); server.bought("Sample cheddar").vendorSkus.push({ id: "other", vendor: "Sysco", vendorSku: "5", purchaseUnit: "case", packCount: "1", unitQty: "1", unitUOM: "lb", price: null, available: true, preferred: false }); server.state.revision += 1; await p.press("Save");
  expect(p.text()).toContain("is saved"); expect(server.parOf(code("Sample cheddar")).quantity).toBe("6"); expect(server.bought("Sample cheddar").vendorSkus.map(v => [v.vendorSku, v.price == null ? null : String(v.price)])).toEqual([["1001", "62.5"], ["77", "60"], ["999", null], ["5", null]]);
});
test("putting something back after a half-finished save puts the server back too", async () => {
  await show(); await p.press("Open Sample cheddar"); await p.type("Where it's kept", "Dry storage"); await p.type("Par", "9"); server.state.lose.push("reviewInventoryPar"); await p.press("Save"); await p.press("Back to the list"); await p.press("Leave it there"); await p.press("Open Sample cheddar"); expect(p.field("Par").value).toBe("9"); await p.type("Where it's kept", "Walk-in"); await p.type("Par", "4"); await p.press("Save"); expect(server.bought("Sample cheddar").storageArea).toBe("Walk-in"); expect(server.parOf(code("Sample cheddar")).quantity).toBe("4");
});
test("moving an item never sets how it's counted; an item counted by each can still weigh something", async () => {
  Object.assign(server.bought("Sample fry oil"), { countUnit: "each", baseUnit: "lb" }); await show(); await p.press("Open Sample fry oil"); await p.type("Where it's kept", "Walk-in"); await p.press("Save"); expect(p.text()).toContain("is saved"); expect(server.state.bases[code("Sample fry oil")]).toBeUndefined(); await p.press("Open Sample fry oil"); await p.type("How much one holds", "14"); await p.type("Par", "2"); await p.press("Save"); expect(server.sizeOf(code("Sample fry oil"))).toMatchObject({ source_unit: "each", base_unit: "lb", base_units_per_source_unit: "14" }); expect(p.text()).toContain("Sample fry oil is saved.");
});
test("something counted by the pound is confirmed with one tap, and stays unconfirmed until then", async () => {
  server.bought("Sample fry oil").countUnit = "lb"; await show(); await p.press("Open Sample fry oil"); expect(p.button("Save").disabled).toBe(true); await p.press("Yes, it's counted by the lb"); await p.press("Save"); expect(server.sizeOf(code("Sample fry oil"))).toMatchObject({ base_unit: "lb", base_units_per_source_unit: "1" });
});
test("a catalog kept in an odd unit still saves", async () => {
  Object.assign(server.bought("Sample fry oil"), { baseUnit: "qt" }); await show(); await p.press("Open Sample fry oil"); await p.type("How much one holds", "4"); await p.type("Measured in", "gal"); await p.press("Save"); expect(p.text()).toContain("is saved"); expect(server.bought("Sample fry oil").basePerCountUnit).toBe("16"); expect(server.sizeOf(code("Sample fry oil"))).toMatchObject({ base_unit: "fl_oz", base_units_per_source_unit: "512" });
});
test("marked for a look says so and clears only when someone looked", async () => {
  server.bought("Sample cheddar").needsReview = true; await show(); await p.press("Open Sample cheddar"); await p.type("Par", "5"); await p.press("Save"); expect(server.bought("Sample cheddar").needsReview).toBe(true); await p.press("Open Sample cheddar"); await p.press("I looked, it's right"); await p.press("Save"); expect(server.bought("Sample cheddar").needsReview).toBe(false);
});
test("someone else's change to the same thing isn't written over", async () => {
  await show(); await p.press("Open Sample cheddar"); await p.type("Item name", "Sample sharp cheddar"); server.bought("Sample cheddar").name = "Sample mild cheddar"; server.state.revision += 1; await p.press("Save"); expect(p.text()).toContain("Someone else changed the name"); expect(server.bought("Sample mild cheddar")).toBeDefined(); expect(wrote()).toEqual([]);
});
test("a new item saves once, even when its first answer is lost, and a name already there is refused", async () => {
  await show(); await p.press("Add an item"); await p.type("Item name", "sample CHEDDAR"); await p.type("How much one holds", "10"); await p.press("Save"); expect(p.text()).toContain("Sample cheddar is already on the list."); await p.type("Item name", "Sample butter"); await p.type("Par", "3"); server.state.lose.push("items"); await p.press("Save"); await p.press("Save"); expect(p.text()).toContain("Sample butter is saved."); expect(server.state.items.filter(i => i.name === "Sample butter")).toHaveLength(1); expect(server.bought("Sample butter")).toMatchObject({ controlNumber: "WI-001", storageArea: "Walk-in", vendorSkus: [] }); expect(server.parOf(code("Sample butter")).quantity).toBe("3");
});
test("turning an item off takes it off orders and keeps it, and it can come back", async () => {
  await show(); await p.press("Open Sample cheddar"); await p.press("Stop using it here"); await p.press("Save"); expect(server.bought("Sample cheddar")).toMatchObject({ active: false, orderEnabled: false }); expect(p.text()).toContain("Not used here now: 2"); await p.press("Open Sample cheddar"); await p.press("Use it here again"); await p.press("Save"); expect(server.bought("Sample cheddar").active).toBe(true);
});
test("a General Manager looks and changes nothing", async () => {
  await show({ role: "manager", position: "GM" }); expect(p.button("Add an item")).toBeUndefined(); await p.press("Open Sample cheddar"); expect(p.field("Par").disabled).toBe(true); expect(p.field("Par").value).toBe("4"); expect(p.button("Save")).toBeUndefined(); expect(p.button("Stop using it here")).toBeUndefined();
});

test("the size a pack was weighed at is said, and selling it by the box keeps it", async () => {
  const held = await packIs("19.25"); await show(); await p.press("Open Sample cheddar"); expect(p.text()).toContain("Saved as holding 19.25 lb, not what the pack says."); await p.type("How US Foods 1001 is sold", "box"); await p.press("Save"); expect(held()).toBe("19.25"); expect(sku("Sample cheddar", "US Foods")).toMatchObject({ purchaseUnit: "box", price: null });
});
test("a new counted unit by someone else stops a par typed for the old one, and so does a pack they weighed", async () => {
  await show(); await p.press("Open Sample cheddar"); await p.type("Par", "6"); server.bought("Sample cheddar").countUnit = "bag"; server.state.revision += 1; await p.press("Save"); expect(p.text()).toContain("Someone else changed what it's counted by"); expect(server.parOf(code("Sample cheddar")).quantity).toBe("4");
  server.bought("Sample cheddar").countUnit = "case"; await p.press("Back to the list"); await p.press("Leave without saving"); await p.press("Refresh"); await p.press("Open Sample cheddar"); await p.press("This pack is right"); const v = sku("Sample cheddar", "PFG"), i = (await server.nativeUnitSetup()).items.find(x => x.code === code("Sample cheddar")); await server.saveNativeUnitProfile("berts", { item_code: code("Sample cheddar"), profile_kind: "purchase", vendor_item_id: v.id, base_unit: "lb", base_units_per_source_unit: "18.6", expected_source_hash: i.supplierProducts.find(x => x.id === v.id).hash }, "weighed"); await p.press("Save"); expect(p.text()).toContain("Someone else changed PFG's pack size"); expect(server.sizeOf(code("Sample cheddar"), v.id).base_units_per_source_unit).toBe("18.6");
});
test("a supplier's number that another item has is named", async () => {
  await show(); await p.press("Open Sample cheddar"); await p.press("Add a supplier"); await p.type("Item number 1", "2002"); await p.type("Packs in new supplier 1", "1"); await p.type("Size of each pack in new supplier 1", "5"); await p.press("Save"); expect(p.text()).toContain("US Foods 2002 is Sample shared mozzarella's number."); expect(wrote()).toEqual([]);
});
test("another counted unit empties the size and the par, and the first one brings them back", async () => {
  await show(); await p.press("Open Sample cheddar"); await p.type("Counted by", "bag"); expect([p.field("How much one holds").value, p.field("Par").value]).toEqual(["", ""]); await p.type("How much one holds", "5"); await p.type("Par", "16"); await p.type("Counted by", "case"); expect([p.field("How much one holds").value, p.field("Par").value]).toEqual(["20", "4"]); expect(p.button("Save").disabled).toBe(true);
});

test("a repack left halfway offers what the pack says now beside the size it had", async () => {
  await show(); await p.press("Open Sample cheddar"); await p.type("Size of each pack in US Foods 1001", "6"); api.saveNativeUnitProfile.mockRejectedValueOnce(new Error("Network Error")); await p.press("Save"); await p.press("Back to the list"); await p.press("Leave it there"); await p.press("Open Sample cheddar"); expect(p.button("20 lb is right")).toBeDefined(); await p.press("It holds 24 lb"); await p.press("Save"); const v = sku("Sample cheddar", "US Foods"); expect(server.sizeOf(code("Sample cheddar"), v.id).base_units_per_source_unit).toBe("24"); expect((await server.nativeUnitSetup()).profiles.some(u => u.stale)).toBe(false);
});
test("a size and a par set for another counted unit are asked for again, never carried over", async () => {
  server.bought("Sample cheddar").countUnit = "bag"; await show(); await p.press("Open Sample cheddar"); expect([p.field("How much one holds").value, p.field("Par").value]).toEqual(["", ""]); expect(p.text()).toContain("This was set when it was counted by the case."); expect(p.button("This size is right")).toBeUndefined(); expect(p.button("Save")?.disabled).toBe(true);
  await p.type("How much one holds", "5"); await p.press("Save"); expect(p.text()).toContain("The par was 4 cases. Type it in bags."); await p.type("Par", "16"); await p.press("Save"); expect(p.text()).toContain("Sample cheddar is saved."); expect(server.parOf(code("Sample cheddar"))).toMatchObject({ quantity: "16", source_unit: "bag" });
});
test("moving an item with a par from another counted unit leaves that par alone", async () => {
  server.bought("Sample cheddar").countUnit = "bag"; await show(); await p.press("Open Sample cheddar"); await p.type("Where it's kept", "Dry storage"); await p.press("Save"); expect(wrote()).toEqual(["items"]); expect(server.parOf(code("Sample cheddar"))).toMatchObject({ quantity: "4", source_unit: "case", confirmed: true });
});
test("a pack someone else changed isn't confirmed by a save about something else", async () => {
  await show(); await p.press("Open Sample cheddar"); await p.type("Par", "6"); await p.type("How much one holds", "18"); Object.assign(sku("Sample cheddar", "US Foods"), { unitQty: "6", price: null }); server.state.revision += 1; await p.press("Save"); expect(p.text()).toContain("is saved"); const v = sku("Sample cheddar", "US Foods").id; expect((await server.nativeUnitSetup()).profiles.find(u => u.vendor_item_id === v).stale).toBe(true);
});
